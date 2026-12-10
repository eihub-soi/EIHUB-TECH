import type { AuthenticatedUser } from "./auth.ts";
import { sendTrackAEmail, type EmailAttachment } from "./email.ts";
import { deleteFirebaseUser, deleteFirestoreUserDoc, isValidFirebaseUid, lookupFirebaseUser, parseServiceAccount } from "./firebase_admin.ts";
import { generateReportPdfBytes } from "./pdf.ts";
import { DEFAULT_TENANT_ID, HttpError, TenantScopedDB, type TenantContext } from "./tenant.ts";

const EMAIL_RE = /^[a-z0-9_.+-]+@[a-z0-9-]+\.[a-z0-9-.]+$/;
const OTP_RE = /^\d{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CSV_BYTES = 5 * 1024 * 1024;

function sanitizeText(val: unknown, maxLen = 200): string {
  return String(val ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/(?:javascript|vbscript|data:text\/html)\s*:/gi, "")
    .trim()
    .slice(0, maxLen);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hmacOtpHex(secret: string, tenantId: string, email: string, code: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${tenantId}:${email}:${code}`));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getOtpHmacSecret(env: Record<string, string | undefined>): string {
  const s = (env.OTP_HMAC_SECRET || "").trim();
  if (!s || s.length < 16 || s.startsWith("REPLACE_WITH_")) {
    throw new HttpError(503, "OTP_HMAC_SECRET is not configured or invalid (fail-closed).");
  }
  return s;
}

function generateSecure6DigitOtp(): string {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String((arr[0] % 900000) + 100000);
}

function sqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return "NULL";
  if (typeof val === "number") return Number.isFinite(val) ? String(val) : "NULL";
  return `'${String(val).replace(/'/g, "''")}'`;
}

function sanitizeAttachmentName(raw: string): string {
  const base = raw.split(/[/\\]/).pop() || "attachment";
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
  return cleaned || "attachment";
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ByteLength(b64: string): number {
  const clean = b64.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(clean) || clean.length % 4 !== 0) {
    throw new HttpError(400, "Invalid base64 encoding for attachment.");
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  return (clean.length * 3) / 4 - padding;
}

function validateDateRange(fromRaw: string | null, toRaw: string | null): { fromDate: string | null; toDate: string | null } {
  const clean = (v: string | null) => (!v || v === "null" || v === "undefined" ? null : v.trim());
  const fromDate = clean(fromRaw);
  const toDate = clean(toRaw);
  if (fromDate && (!DATE_RE.test(fromDate) || Number.isNaN(Date.parse(`${fromDate}T00:00:00Z`)))) {
    throw new HttpError(400, "Invalid from_date format. Expected YYYY-MM-DD.");
  }
  if (toDate && (!DATE_RE.test(toDate) || Number.isNaN(Date.parse(`${toDate}T00:00:00Z`)))) {
    throw new HttpError(400, "Invalid to_date format. Expected YYYY-MM-DD.");
  }
  if (fromDate && toDate && fromDate > toDate) {
    throw new HttpError(400, "from_date cannot be later than to_date.");
  }
  return { fromDate, toDate };
}

interface ReportComponentRow {
  id: string;
  tenant_id: string;
  name: string;
  category: string;
  total_stock: number;
  available_stock: number;
  location?: string;
  created_at: string;
}

interface ReportRequestRow {
  id: string;
  tenant_id: string;
  request_code: string;
  status: string;
  quantity: number;
  purpose?: string;
  created_at: string;
}

async function fetchFilteredReportData(
  tdb: TenantScopedDB,
  reportType: string,
  fromDate: string | null,
  toDate: string | null,
): Promise<{
  normalizedType: string;
  components: ReportComponentRow[];
  requests: ReportRequestRow[];
}> {
  const normalized = reportType === "Transaction Report" ? "Transaction Log" : reportType || "Inventory Report";
  const dateClauses: string[] = [];
  const dateParams: string[] = [];
  if (fromDate) {
    dateClauses.push("created_at >= ?");
    dateParams.push(`${fromDate}T00:00:00`);
  }
  if (toDate) {
    dateClauses.push("created_at <= ?");
    dateParams.push(`${toDate}T23:59:59.999`);
  }
  const dateSql = dateClauses.length ? ` AND ${dateClauses.join(" AND ")}` : "";

  let compSql = `SELECT id, tenant_id, name, category, total_stock, available_stock, location, created_at FROM components WHERE tenant_id = ?${dateSql}`;
  if (normalized === "Low Stock" || normalized === "Low Stock Report") {
    compSql += " AND available_stock <= 5";
  }
  compSql += " ORDER BY name ASC LIMIT 500";

  const components = await tdb.all<ReportComponentRow>(compSql, [tdb.tenantId, ...dateParams]);
  const requests = await tdb.all<ReportRequestRow>(
    `SELECT id, tenant_id, request_code, status, quantity, notes AS purpose, created_at FROM requests WHERE tenant_id = ?${dateSql} ORDER BY created_at DESC LIMIT 500`,
    [tdb.tenantId, ...dateParams],
  );
  return { normalizedType: normalized, components, requests };
}

function sniffCsvDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] || "";
  const counts = [
    { d: ",", c: (firstLine.match(/,/g) || []).length },
    { d: ";", c: (firstLine.match(/;/g) || []).length },
    { d: "\t", c: (firstLine.match(/\t/g) || []).length },
  ].sort((a, b) => b.c - a.c);
  return counts[0].c > 0 ? counts[0].d : ",";
}

function parseCsvRecords(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  const delim = sniffCsvDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((cell) => cell.length > 0)) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((cell) => cell.length > 0)) rows.push(row);
  return rows;
}

const CSV_HEADER_MAP: Record<string, string> = {
  component_id: "component_id",
  id: "component_id",
  "item code": "component_id",
  code: "component_id",
  "component name": "name",
  component_name: "name",
  name: "name",
  "item name": "name",
  title: "name",
  category: "category",
  type: "category",
  group: "category",
  quantity: "total_stock",
  qty: "total_stock",
  stock: "total_stock",
  total_stock: "total_stock",
  count: "total_stock",
  "available quantity": "available_stock",
  available: "available_stock",
  "available stock": "available_stock",
  available_stock: "available_stock",
  unit: "unit",
  "unit type": "unit",
  uom: "unit",
  cabinet: "location",
  location: "location",
  shelf: "location",
  rack: "location",
  manufacturer: "manufacturer",
  brand: "manufacturer",
  supplier: "supplier",
  vendor: "supplier",
  "unit price": "unit_cost",
  price: "unit_cost",
  cost: "unit_cost",
  unit_cost: "unit_cost",
  "reorder level": "reorder_level",
  "minimum stock": "reorder_level",
  reorder_level: "reorder_level",
  description: "description",
  desc: "description",
  notes: "description",
};

/**
 * Unauthenticated tenant-scoped Auth routes (matching FastAPI /api/auth/otp*, /api/auth/reset-link).
 */
export async function handlePublicAuthRoute(
  path: string,
  method: string,
  request: Request,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  db: D1Database,
  env: Record<string, string | undefined>,
  json: (data: unknown, status?: number) => Response,
): Promise<Response | null> {
  if (path === "/api/auth/reset-link" && method === "POST") {
    const body = (await request.json().catch(() => ({}))) as { email?: string };
    const emailClean = String(body.email || "").trim().toLowerCase();
    if (!emailClean || !EMAIL_RE.test(emailClean)) {
      throw new HttpError(400, "Valid lowercase email address is required.");
    }

    const generic = {
      status: "success",
      message: "If an authorized account exists for this email, a password reset link has been sent.",
    };

    const profile = await tdb.first<{ email: string; is_active: number }>(
      "SELECT email, is_active FROM profiles WHERE LOWER(email) = ? AND tenant_id = ? LIMIT 1",
      [emailClean, tenantCtx.tenantId],
    );
    if (!profile || Number(profile.is_active) === 0) {
      return json(generic, 200);
    }

    if (env.DISABLE_EMAIL_SENDING === "true" || !env.FIREBASE_API_KEY) {
      await sendTrackAEmail(
        tdb,
        db,
        env,
        emailClean,
        "EI HUB - Password Reset",
        "<p>Password reset requested (Firebase OOB unavailable in sandbox/disabled mode).</p>",
        "password_reset",
      );
      return json(generic, 200);
    }

    let resp: Response;
    try {
      resp = await fetch(
        `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ requestType: "PASSWORD_RESET", email: emailClean }),
        },
      );
    } catch {
      console.warn("[reset-link] upstream_oob_network_error");
      throw new HttpError(502, "Unable to dispatch password reset request.");
    }
    if (!resp.ok) {
      console.warn(`[reset-link] upstream_oob_failed status=${resp.status}`);
      throw new HttpError(502, "Unable to dispatch password reset request.");
    }

    return json(generic, 200);
  }

  if (path === "/api/auth/otp" && method === "POST") {
    const otpSecret = getOtpHmacSecret(env);
    const body = (await request.json().catch(() => ({}))) as { email?: string };
    const emailClean = String(body.email || "").trim().toLowerCase();
    if (!emailClean || !EMAIL_RE.test(emailClean)) {
      throw new HttpError(400, "Valid email address is required.");
    }

    const settings = await tdb.first<{ allowed_email_domains_json?: string }>(
      "SELECT allowed_email_domains_json FROM tenant_settings WHERE tenant_id = ? LIMIT 1",
      [tenantCtx.tenantId],
    );
    let allowedDomains: string[] = [];
    if (settings?.allowed_email_domains_json) {
      try {
        const parsed = JSON.parse(settings.allowed_email_domains_json);
        if (Array.isArray(parsed)) allowedDomains = parsed.map((d) => String(d).trim().toLowerCase()).filter(Boolean);
      } catch {
        allowedDomains = [];
      }
    }
    if (tenantCtx.tenantId === DEFAULT_TENANT_ID && !allowedDomains.includes("kgkite.ac.in")) {
      allowedDomains.push("kgkite.ac.in");
    }
    if (allowedDomains.length > 0 && !allowedDomains.some((dom) => emailClean.endsWith(`@${dom}`))) {
      throw new HttpError(400, "Registration verification is restricted to authorized institutional emails.");
    }

    const nowMs = Date.now();
    const cooldownIso = new Date(nowMs - 60_000).toISOString();
    const hourIso = new Date(nowMs - 3_600_000).toISOString();
    const code = generateSecure6DigitOtp();
    const otpHash = await hmacOtpHex(otpSecret, tenantCtx.tenantId, emailClean, code);
    const otpId = `otp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + 10 * 60_000).toISOString();

    // Atomic single-statement cooldown (60s) + hourly cap (5/hr) guard in D1/SQLite (explicit tenant_id scoped)
    const insRes = await db
      .prepare(
        `INSERT INTO otp_verifications (id, tenant_id, email, otp_hash, attempts, is_used, expires_at, created_at)
       SELECT ?, ?, ?, ?, 0, 0, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM otp_verifications WHERE tenant_id = ? AND email = ? AND created_at > ?
       ) AND (
         SELECT COUNT(*) FROM otp_verifications WHERE tenant_id = ? AND email = ? AND created_at > ?
       ) < 5`,
      )
      .bind(
        otpId,
        tenantCtx.tenantId,
        emailClean,
        otpHash,
        expiresAt,
        nowIso,
        tenantCtx.tenantId,
        emailClean,
        cooldownIso,
        tenantCtx.tenantId,
        emailClean,
        hourIso,
      )
      .run();
    const inserted = insRes.meta?.changes ?? 0;

    if (inserted !== 1) {
      throw new HttpError(429, "Please wait 60 seconds or try again later (OTP rate limit exceeded).");
    }

    const html = `<p>Welcome to EI HUB! Your 6-digit verification OTP is <strong>${code}</strong>. Valid for 10 minutes.</p>`;
    const mailRes = await sendTrackAEmail(tdb, db, env, emailClean, "EI HUB - Student Verification OTP Code", html, "otp");
    if (!mailRes.sent) {
      await tdb.run("DELETE FROM otp_verifications WHERE id = ? AND tenant_id = ?", [otpId, tenantCtx.tenantId]);
      throw new HttpError(502, "Failed to deliver verification email.");
    }

    return json({ status: "success", message: "Verification code sent to your student email." }, 200);
  }

  if (path === "/api/auth/otp/verify" && method === "POST") {
    const otpSecret = getOtpHmacSecret(env);
    const body = (await request.json().catch(() => ({}))) as { email?: string; code?: string; otp?: string };
    const emailClean = String(body.email || "").trim().toLowerCase();
    const codeClean = String(body.code ?? body.otp ?? "").trim();
    if (!emailClean || !codeClean) {
      throw new HttpError(400, "Email and verification code are required.");
    }
    if (!OTP_RE.test(codeClean)) {
      throw new HttpError(400, "Invalid OTP code format. Must be a 6-digit numeric code.");
    }

    const rec = await tdb.first<{
      id: string;
      otp_hash: string;
      attempts: number;
      expires_at: string;
      is_used: number;
    }>(
      "SELECT id, otp_hash, attempts, expires_at, is_used FROM otp_verifications WHERE tenant_id = ? AND email = ? AND is_used = 0 ORDER BY created_at DESC LIMIT 1",
      [tenantCtx.tenantId, emailClean],
    );
    if (!rec) {
      throw new HttpError(400, "No active verification code found for this email. Please request a new code.");
    }

    const nowIso = new Date().toISOString();
    if (rec.expires_at && rec.expires_at < nowIso) {
      throw new HttpError(400, "Verification code has expired. Please request a new code.");
    }
    if (Number(rec.attempts) >= 5) {
      throw new HttpError(400, "Too many invalid attempts. This verification code has been invalidated.");
    }

    const submittedHash = await hmacOtpHex(otpSecret, tenantCtx.tenantId, emailClean, codeClean);
    if (!timingSafeHexEqual(submittedHash, rec.otp_hash || "")) {
      await tdb.run(
        "UPDATE otp_verifications SET attempts = attempts + 1 WHERE id = ? AND tenant_id = ? AND is_used = 0 AND attempts < 5",
        [rec.id, tenantCtx.tenantId],
      );
      throw new HttpError(400, "Invalid verification code. Please check and try again.");
    }

    const updated = await tdb.run(
      "UPDATE otp_verifications SET is_used = 1 WHERE id = ? AND tenant_id = ? AND is_used = 0 AND attempts < 5 AND expires_at >= ?",
      [rec.id, tenantCtx.tenantId, nowIso],
    );
    if (updated !== 1) {
      throw new HttpError(400, "Verification code has already been used or expired.");
    }

    return json({ status: "success", message: "Email verified successfully." }, 200);
  }

  return null;
}

interface DeletionJobRow {
  op_id: string;
  profile_id?: string;
  firebase_uid: string;
  requires_auth_cleanup?: number;
  requires_firestore_cleanup?: number;
  auth_done?: number;
  firestore_done?: number;
  status: string;
  attempts: number;
  max_attempts?: number;
}

export async function claimAndRunDeletionJob(
  opId: string,
  ignoreBackoff: boolean,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  db: D1Database,
  env: Record<string, string | undefined>,
): Promise<Record<string, unknown>> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseIso = new Date(nowMs + 120_000).toISOString();
  const workerToken = crypto.randomUUID();

  // Atomic lease claim explicitly scoped by tenant_id = ?
  const claimRes = await db
    .prepare(
      `UPDATE account_deletion_jobs
       SET status = 'in_progress', worker_token = ?, attempts = attempts + 1, lease_expires_at = ?, updated_at = ?
       WHERE op_id = ? AND tenant_id = ? AND attempts < COALESCE(max_attempts, 5)
         AND (
           (status = 'pending' AND (? = 1 OR next_retry_at IS NULL OR next_retry_at <= ?))
           OR (status = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
         )`,
    )
    .bind(workerToken, leaseIso, nowIso, opId, tenantCtx.tenantId, ignoreBackoff ? 1 : 0, nowIso, nowIso)
    .run();
  const claimed = claimRes.meta?.changes ?? 0;

  const cur = await tdb.first<DeletionJobRow>(
    "SELECT op_id, profile_id, firebase_uid, requires_auth_cleanup, requires_firestore_cleanup, auth_done, firestore_done, status, attempts, max_attempts FROM account_deletion_jobs WHERE op_id = ? AND tenant_id = ? LIMIT 1",
    [opId, tenantCtx.tenantId],
  );

  if (claimed === 0) {
    if (!cur) throw new HttpError(404, "Account deletion job not found.");
    if (cur.status === "completed") {
      return {
        op_id: opId,
        profile_id: cur.profile_id ?? null,
        status: "completed",
        auth_done: true,
        firestore_done: true,
        idempotent: true,
      };
    }
    const maxAttempts = Number(cur.max_attempts ?? 5);
    if (cur.status === "exhausted" || Number(cur.attempts) >= maxAttempts) {
      throw new HttpError(429, "Maximum account deletion retry attempts exceeded.");
    }
    if (cur.status === "in_progress") {
      throw new HttpError(409, "Account deletion cleanup is already in progress.");
    }
    throw new HttpError(409, "Account deletion retry backoff has not elapsed yet.");
  }

  if (!cur) throw new HttpError(404, "Account deletion job not found.");
  if (!isValidFirebaseUid(cur.firebase_uid)) {
    await tdb.run(
      "UPDATE account_deletion_jobs SET status = 'exhausted', worker_token = NULL, lease_expires_at = NULL, last_error_category = 'invalid_firebase_uid', updated_at = ? WHERE op_id = ? AND tenant_id = ? AND worker_token = ?",
      [new Date().toISOString(), opId, tenantCtx.tenantId, workerToken],
    );
    throw new HttpError(400, "Account deletion job has invalid or missing firebase_uid.");
  }
  const reqAuth = Number(cur.requires_auth_cleanup ?? 1) !== 0;
  const reqFirestore = Number(cur.requires_firestore_cleanup ?? 0) !== 0;
  let authDone = Number(cur.auth_done ?? 0) !== 0;
  let firestoreDone = Number(cur.firestore_done ?? 0) !== 0;
  const attempts = Number(cur.attempts ?? 1);
  const maxAttempts = Number(cur.max_attempts ?? 5);

  let errorCategory = "unknown_error";
  try {
    const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    if (reqAuth && !authDone) {
      errorCategory = "firebase_auth_error";
      await deleteFirebaseUser(env.FIREBASE_PROJECT_ID || "", cur.firebase_uid, sa);
      authDone = true;
    }
    if (reqFirestore && !firestoreDone) {
      errorCategory = "firestore_cleanup_error";
      await deleteFirestoreUserDoc(env.FIREBASE_PROJECT_ID || "", cur.firebase_uid, sa);
      firestoreDone = true;
    }

    if ((!reqAuth || authDone) && (!reqFirestore || firestoreDone)) {
      const doneCh = await tdb.run(
        "UPDATE account_deletion_jobs SET auth_done = ?, firestore_done = ?, status = 'completed', worker_token = NULL, lease_expires_at = NULL, last_error_category = NULL, updated_at = ? WHERE op_id = ? AND tenant_id = ? AND worker_token = ?",
        [authDone ? 1 : 0, firestoreDone ? 1 : 0, new Date().toISOString(), opId, tenantCtx.tenantId, workerToken],
      );
      if (doneCh !== 1) {
        throw new HttpError(409, "Account deletion lease ownership lost before completion.");
      }
      return {
        op_id: opId,
        profile_id: cur.profile_id ?? null,
        status: "completed",
        auth_done: authDone,
        firestore_done: firestoreDone,
      };
    }
    throw new HttpError(503, "Account deletion cleanup incomplete.");
  } catch (err) {
    const finalStatus = attempts >= maxAttempts ? "exhausted" : "pending";
    const backoffSec = Math.min(3600, 30 * Math.pow(2, attempts));
    const nextRetry = new Date(Date.now() + backoffSec * 1000).toISOString();
    const cat = err instanceof HttpError && err.status === 503 ? "config_missing" : errorCategory;
    await tdb.run(
      "UPDATE account_deletion_jobs SET auth_done = ?, firestore_done = ?, status = ?, worker_token = NULL, lease_expires_at = NULL, next_retry_at = ?, last_error_category = ?, updated_at = ? WHERE op_id = ? AND tenant_id = ? AND worker_token = ?",
      [authDone ? 1 : 0, firestoreDone ? 1 : 0, finalStatus, nextRetry, cat, new Date().toISOString(), opId, tenantCtx.tenantId, workerToken],
    );
    throw err;
  }
}

export async function handleWorkflowRoute(
  path: string,
  method: string,
  request: Request,
  user: AuthenticatedUser,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  db: D1Database,
  env: Record<string, string | undefined>,
  json: (data: unknown, status?: number) => Response,
): Promise<Response | null> {
  const isFacultyOrAdmin = user.role === "faculty" || user.role === "admin";
  const isAdmin = user.role === "admin";

  // Profiles & Account Deletions
  if (path === "/api/admin/profiles" && method === "GET") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const reqUrl = new URL(request.url);
    const rawLimit = Number(reqUrl.searchParams.get("limit"));
    const pageLimit =
      Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), 500) : 250;
    const rawOffset = Number(reqUrl.searchParams.get("offset"));
    const pageOffset =
      Number.isFinite(rawOffset) && rawOffset >= 0 ? Math.floor(rawOffset) : 0;
    const cursorRaw = reqUrl.searchParams.get("cursor");
    const roleParam = (reqUrl.searchParams.get("role") || "").trim().toLowerCase();
    const hasRoleFilter = roleParam === "student" || roleParam === "faculty" || roleParam === "admin";
    const expectedRole = hasRoleFilter ? roleParam : "";

    const cursorSecret = (env.OTP_HMAC_SECRET || env.EDGE_TENANT_SIGNING_KEY || "").trim();
    const prevCursorSecret = (env.EDGE_TENANT_SIGNING_KEY_PREV || "").trim();
    const signCursorWith = async (payloadB64: string, secret: string): Promise<string> => {
      if (!secret) return payloadB64;
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"],
      );
      const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)));
      const hex = Array.from(sig).map((b) => b.toString(16).padStart(2, "0")).join("");
      return `${payloadB64}.${hex}`;
    };

    let decodedCursor: { b: number; n: string; e: string; id: string } | null = null;
    if (cursorRaw !== null) {
      const trimmedCursor = cursorRaw.trim();
      if (!trimmedCursor) throw new HttpError(400, "Invalid pagination cursor.");
      const parts = trimmedCursor.split(".");
      if (cursorSecret && parts.length !== 2) throw new HttpError(400, "Invalid pagination cursor.");
      const payloadB64 = parts[0];
      if (cursorSecret) {
        const expectedPrimary = await signCursorWith(payloadB64, cursorSecret);
        const primaryOk = timingSafeHexEqual(trimmedCursor, expectedPrimary);
        let prevOk = false;
        if (!primaryOk && prevCursorSecret) {
          const expectedPrev = await signCursorWith(payloadB64, prevCursorSecret);
          prevOk = timingSafeHexEqual(trimmedCursor, expectedPrev);
        }
        if (!primaryOk && !prevOk) {
          throw new HttpError(400, "Invalid pagination cursor.");
        }
      }
      try {
        const b64 = payloadB64.replace(/-/g, "+").replace(/_/g, "/");
        const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
        const bin = atob(padded);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const obj = JSON.parse(new TextDecoder().decode(bytes)) as Record<string, unknown>;
        const nowSec = Math.floor(Date.now() / 1000);
        if (
          obj.v !== 1 ||
          obj.tid !== tenantCtx.tenantId ||
          obj.role !== expectedRole ||
          (obj.b !== 0 && obj.b !== 1) ||
          typeof obj.n !== "string" ||
          typeof obj.e !== "string" ||
          typeof obj.id !== "string" ||
          obj.id.length === 0 ||
          typeof obj.exp !== "number" ||
          obj.exp < nowSec
        ) {
          throw new Error("Bad or expired cursor fields");
        }
        decodedCursor = { b: obj.b, n: obj.n, e: obj.e, id: obj.id };
      } catch {
        throw new HttpError(400, "Invalid or expired pagination cursor.");
      }
    }

    const baseWhere = hasRoleFilter ? "tenant_id = ? AND role = ?" : "tenant_id = ?";
    const baseParams: unknown[] = hasRoleFilter ? [tenantCtx.tenantId, roleParam] : [tenantCtx.tenantId];

    const keysetSql = decodedCursor
      ? ` AND (
            CASE WHEN TRIM(COALESCE(full_name, '')) = '' THEN 1 ELSE 0 END,
            LOWER(TRIM(COALESCE(full_name, ''))),
            LOWER(TRIM(COALESCE(email, ''))),
            id
          ) > (?, ?, ?, ?)`
      : "";
    const keysetParams: unknown[] = decodedCursor
      ? [decodedCursor.b, decodedCursor.n, decodedCursor.e, decodedCursor.id]
      : [];

    const useOffsetFallback = !decodedCursor && pageOffset > 0;
    const [countRow, fetchedRows] = await Promise.all([
      tdb.first<{ total: number }>(
        `SELECT COUNT(*) AS total FROM profiles WHERE ${baseWhere}`,
        baseParams,
      ),
      tdb.all<Record<string, unknown>>(
        `SELECT *
           FROM profiles
          WHERE ${baseWhere}${keysetSql}
          ORDER BY CASE WHEN TRIM(COALESCE(full_name, '')) = '' THEN 1 ELSE 0 END ASC,
                   LOWER(TRIM(COALESCE(full_name, ''))) ASC,
                   LOWER(TRIM(COALESCE(email, ''))) ASC,
                   id ASC
          LIMIT ?${useOffsetFallback ? " OFFSET ?" : ""}`,
        useOffsetFallback
          ? [...baseParams, pageLimit + 1, pageOffset]
          : [...baseParams, ...keysetParams, pageLimit + 1],
      ),
    ]);

    const total = Number(countRow?.total ?? fetchedRows.length);
    const hasMore = fetchedRows.length > pageLimit;
    const rawRows = hasMore ? fetchedRows.slice(0, pageLimit) : fetchedRows;
    const rows = rawRows.map((row) => {
      const {
        password_hash: _ph,
        password: _pw,
        token: _tk,
        id_token: _it,
        refresh_token: _rt,
        secret: _sc,
        private_key: _pk,
        ...safeRow
      } = row;
      return {
        ...safeRow,
        is_active: row.is_active === 1 || row.is_active === true,
      };
    });

    let nextCursor: string | null = null;
    if (hasMore && rows.length > 0) {
      const last = rows[rows.length - 1] as Record<string, unknown>;
      const lastName = String(last.full_name ?? "").trim().toLowerCase();
      const lastEmail = String(last.email ?? "").trim().toLowerCase();
      const payload = {
        v: 1,
        tid: tenantCtx.tenantId,
        role: expectedRole,
        b: lastName.length === 0 ? 1 : 0,
        n: lastName,
        e: lastEmail,
        id: String(last.id ?? ""),
        exp: Math.floor(Date.now() / 1000) + 900,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      let bin = "";
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const payloadB64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      nextCursor = await signCursorWith(payloadB64, cursorSecret);
    }

    const nextOffset = useOffsetFallback ? pageOffset + rows.length : rows.length;
    return json(
      {
        items: rows,
        total,
        limit: pageLimit,
        offset: useOffsetFallback ? pageOffset : 0,
        has_more: hasMore,
        next_cursor: nextCursor,
        next_offset: hasMore ? nextOffset : null,
      },
      200,
    );
  }

  if (path === "/api/profiles/sync" && method === "POST") {
    const body = (await request.json()) as { full_name?: string; department?: string; roll_number?: string };
    await tdb.run(
      "UPDATE profiles SET full_name = COALESCE(?, full_name), department = COALESCE(?, department), roll_number = COALESCE(?, roll_number), updated_at = ? WHERE id = ? AND tenant_id = ?",
      [
        body.full_name ? sanitizeText(body.full_name, 120) : null,
        body.department ? sanitizeText(body.department, 64) : null,
        body.roll_number ? sanitizeText(body.roll_number, 64) : null,
        new Date().toISOString(),
        user.id,
        tenantCtx.tenantId,
      ],
    );
    const updated = await tdb.getById<Record<string, unknown>>("profiles", user.id);
    if (!updated) throw new HttpError(404, "Profile not found.");
    return json(
      {
        ...updated,
        is_active: updated.is_active === 1 || updated.is_active === true,
        is_platform_admin: user.is_platform_admin,
      },
      200,
    );
  }

  if (path.startsWith("/api/profiles/") && path.endsWith("/retry-sync") && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const pid = path.slice("/api/profiles/".length, -"/retry-sync".length);
    const prof = await tdb.getById<{ id: string; firebase_uid: string; auth_sync_status?: string }>("profiles", pid);
    if (!prof) throw new HttpError(404, "Profile not found.");
    if (prof.auth_sync_status === "synced") {
      return json({ status: "already_synced", profile_id: pid }, 200);
    }
    const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const res = await lookupFirebaseUser(env.FIREBASE_PROJECT_ID || "", prof.firebase_uid, sa);
    const newStatus = res.exists ? (res.disabled ? "disabled" : "synced") : "missing_in_firebase";
    await tdb.run("UPDATE profiles SET auth_sync_status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?", [
      newStatus,
      new Date().toISOString(),
      pid,
      tenantCtx.tenantId,
    ]);
    return json({ status: newStatus, profile_id: pid, firebase_exists: res.exists }, 200);
  }

  if (path.startsWith("/api/profiles/") && method === "PUT") {
    const pid = path.slice("/api/profiles/".length);
    if (!isAdmin && pid !== user.id) throw new HttpError(403, "Not authorized to update this profile.");
    const body = (await request.json()) as {
      full_name?: string;
      role?: string;
      is_active?: number | boolean;
      department?: string;
      phone?: string;
      mobile_number?: string;
      register_number?: string | null;
      roll_number?: string | null;
      institution?: string;
      year_of_study?: string | null;
      faculty_id?: string | null;
      username?: string;
    };
    const safeRole = isAdmin && (body.role === "student" || body.role === "faculty" || body.role === "admin") ? body.role : null;
    let safeActive: number | null = null;
    if (isAdmin && body.is_active !== undefined && body.is_active !== null) {
      if (body.is_active === true || body.is_active === 1) safeActive = 1;
      else if (body.is_active === false || body.is_active === 0) safeActive = 0;
    }
    const rawPhone = body.phone !== undefined ? body.phone : body.mobile_number;
    const ch = await tdb.run(
      `UPDATE profiles SET
        full_name = COALESCE(?, full_name),
        role = COALESCE(?, role),
        is_active = COALESCE(?, is_active),
        department = COALESCE(?, department),
        phone = COALESCE(?, phone),
        register_number = COALESCE(?, register_number),
        roll_number = COALESCE(?, roll_number),
        institution = COALESCE(?, institution),
        year_of_study = COALESCE(?, year_of_study),
        faculty_id = COALESCE(?, faculty_id),
        username = COALESCE(?, username),
        updated_at = ?
      WHERE id = ? AND tenant_id = ?`,
      [
        body.full_name ? sanitizeText(body.full_name, 120) : null,
        safeRole,
        safeActive,
        body.department !== undefined && body.department !== null ? sanitizeText(body.department, 120) : null,
        rawPhone !== undefined && rawPhone !== null ? sanitizeText(rawPhone, 32) : null,
        body.register_number !== undefined && body.register_number !== null ? sanitizeText(body.register_number, 64) : null,
        body.roll_number !== undefined && body.roll_number !== null ? sanitizeText(body.roll_number, 64) : null,
        body.institution !== undefined && body.institution !== null ? sanitizeText(body.institution, 160) : null,
        body.year_of_study !== undefined && body.year_of_study !== null ? sanitizeText(body.year_of_study, 64) : null,
        body.faculty_id !== undefined && body.faculty_id !== null ? sanitizeText(body.faculty_id, 64) : null,
        body.username !== undefined && body.username !== null ? sanitizeText(body.username, 120) : null,
        new Date().toISOString(),
        pid,
        tenantCtx.tenantId,
      ],
    );
    if (ch === 0) throw new HttpError(404, "Profile not found.");
    const updated = await tdb.getById<Record<string, unknown>>("profiles", pid);
    if (!updated) throw new HttpError(404, "Profile not found.");
    return json(
      {
        id: pid,
        updated: true,
        success: true,
        message: "Profile updated successfully.",
        user: {
          ...updated,
          user_id: updated.id,
          mobile_number: updated.phone ?? "",
          is_active: updated.is_active === 1 || updated.is_active === true,
        },
      },
      200,
    );
  }

  if (path.startsWith("/api/profiles/") && method === "DELETE") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const pid = path.slice("/api/profiles/".length);
    const prof = await tdb.getById<{ id: string; firebase_uid: string }>("profiles", pid);
    if (!prof) throw new HttpError(404, "Profile not found.");
    if (!isValidFirebaseUid(prof.firebase_uid)) {
      throw new HttpError(400, "Profile has invalid or missing firebase_uid for deletion.");
    }
    const existing = await tdb.first<{ op_id: string; status: string }>(
      "SELECT op_id, status FROM account_deletion_jobs WHERE profile_id = ? AND tenant_id = ? AND status IN ('pending', 'in_progress', 'completed') ORDER BY created_at DESC LIMIT 1",
      [pid, tenantCtx.tenantId],
    );
    if (existing) {
      return json({ id: pid, op_id: existing.op_id, status: existing.status, queued: true, idempotent: true }, 200);
    }
    const now = new Date().toISOString();
    const opId = `op_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const audId = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await db.batch([
      db
        .prepare("UPDATE profiles SET is_active = 0, updated_at = ? WHERE id = ? AND tenant_id = ?")
        .bind(now, pid, tenantCtx.tenantId),
      db
        .prepare(
          "INSERT INTO account_deletion_jobs (tenant_id, profile_id, op_id, firebase_uid, deletion_mode, requires_auth_cleanup, requires_firestore_cleanup, auth_done, firestore_done, status, attempts, max_attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 'delete', 1, 1, 0, 0, 'pending', 0, 5, ?, ?)",
        )
        .bind(tenantCtx.tenantId, pid, opId, prof.firebase_uid, now, now),
      db
        .prepare(
          "INSERT INTO audit_logs (id, tenant_id, user_id, action, details, created_at) VALUES (?, ?, ?, 'profile.deletion_queued', ?, ?)",
        )
        .bind(audId, tenantCtx.tenantId, user.id, JSON.stringify({ entity_type: "profile", entity_id: pid }), now),
    ]);
    return json({ id: pid, op_id: opId, status: "pending", queued: true }, 202);
  }

  if (path === "/api/account-deletions" && method === "GET") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const rows = await tdb.all("SELECT * FROM account_deletion_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 50", [tenantCtx.tenantId]);
    return json({ items: rows, jobs: rows }, 200);
  }

  if (path.startsWith("/api/account-deletions/") && path.endsWith("/retry") && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const opId = path.slice("/api/account-deletions/".length, -"/retry".length);
    const result = await claimAndRunDeletionJob(opId, true, tenantCtx, tdb, db, env);
    return json(result, 200);
  }

  if (path === "/api/account-deletions/process-pending" && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const result = await processPendingAccountDeletions(db, env, tenantCtx.tenantId);
    return json(result, 200);
  }

  // Request Returns & POs & Logs & Notifications
  if (path.startsWith("/api/requests/") && path.endsWith("/return-request") && method === "POST") {
    const reqId = path.slice("/api/requests/".length, -"/return-request".length);
    const row = await tdb.getById<{ id: string; student_id: string }>("requests", reqId);
    if (!row) throw new HttpError(404, "Request not found.");
    if (!isFacultyOrAdmin && row.student_id !== user.id) throw new HttpError(403, "Access denied.");
    await tdb.run("UPDATE requests SET status = 'return_requested', return_requested_at = ? WHERE id = ? AND tenant_id = ?", [new Date().toISOString(), reqId, tenantCtx.tenantId]);
    return json({ id: reqId, status: "return_requested" }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-process") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqId = path.slice("/api/requests/".length, -"/return-process".length);
    const ch = await tdb.run("UPDATE requests SET status = 'returned', returned_at = ?, return_reviewed_by = ? WHERE id = ? AND tenant_id = ?", [new Date().toISOString(), user.id, reqId, tenantCtx.tenantId]);
    if (ch === 0) throw new HttpError(404, "Request not found.");
    return json({ id: reqId, status: "returned" }, 200);
  }

  if (path.startsWith("/api/purchase-orders/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const poId = path.slice("/api/purchase-orders/".length);
    const body = (await request.json()) as { status?: string; supplier_name?: string };
    const ch = await tdb.run(
      "UPDATE purchase_orders SET status = COALESCE(?, status), supplier_name = COALESCE(?, supplier_name) WHERE id = ? AND tenant_id = ?",
      [body.status ? sanitizeText(body.status, 32) : null, body.supplier_name ? sanitizeText(body.supplier_name, 120) : null, poId, tenantCtx.tenantId],
    );
    if (ch === 0) throw new HttpError(404, "Purchase order not found.");
    return json({ id: poId, updated: true }, 200);
  }

  if (path.startsWith("/api/purchase-orders/") && method === "DELETE") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const poId = path.slice("/api/purchase-orders/".length);
    const ch = await tdb.deleteById("purchase_orders", poId);
    if (ch === 0) throw new HttpError(404, "Purchase order not found.");
    return json({ id: poId, deleted: true }, 200);
  }

  if (path === "/api/activity-logs" && method === "POST") {
    const body = (await request.json()) as { action?: string; entity_type?: string; entity_id?: string };
    const id = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const details = JSON.stringify({
      entity_type: sanitizeText(body.entity_type || "ui", 40),
      entity_id: body.entity_id ? sanitizeText(body.entity_id, 64) : null,
    });
    await tdb.run(
      "INSERT INTO audit_logs (id, tenant_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      [id, tenantCtx.tenantId, user.id, sanitizeText(body.action || "ui.event", 80), details, new Date().toISOString()],
    );
    return json({ id, logged: true }, 201);
  }

  if (path === "/api/notifications/read-all" && (method === "POST" || method === "PUT")) {
    await tdb.run("UPDATE notifications SET is_read = 1 WHERE tenant_id = ? AND user_id = ?", [tenantCtx.tenantId, user.id]);
    return json({ updated: true }, 200);
  }

  if (path.startsWith("/api/notifications/") && path.endsWith("/read") && (method === "POST" || method === "PUT")) {
    const nid = path.slice("/api/notifications/".length, -"/read".length);
    await tdb.run("UPDATE notifications SET is_read = 1 WHERE id = ? AND tenant_id = ? AND user_id = ?", [nid, tenantCtx.tenantId, user.id]);
    return json({ id: nid, is_read: 1 }, 200);
  }

  // Reports (Shared filtered report helper: Components, Transaction Log, Low Stock, from_date, to_date)
  if (path === "/api/admin/reports/preview-pdf" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const url = new URL(request.url);
    const { fromDate, toDate } = validateDateRange(url.searchParams.get("from_date"), url.searchParams.get("to_date"));
    const data = await fetchFilteredReportData(tdb, sanitizeText(url.searchParams.get("reportType") || "Inventory Report", 64), fromDate, toDate);
    const isTx = data.normalizedType === "Transaction Log";
    const pdfBytes = generateReportPdfBytes(
      `EI HUB TECH - ${data.normalizedType}`,
      `Tenant: ${tenantCtx.slug} | Range: ${fromDate || "Start"} to ${toDate || "Now"}`,
      isTx ? ["ID", "Code", "Status", "Qty", "Created"] : ["ID", "Name", "Category", "Total", "Available"],
      isTx
        ? data.requests.map((r) => [r.id, r.request_code, r.status, String(r.quantity), r.created_at.slice(0, 10)])
        : data.components.map((c) => [c.id, c.name, c.category, String(c.total_stock), String(c.available_stock)]),
    );
    return new Response(pdfBytes.buffer as ArrayBuffer, {
      status: 200,
      headers: { "content-type": "application/pdf", "content-disposition": "inline; filename=preview.pdf", "x-content-type-options": "nosniff" },
    });
  }

  if (path === "/api/admin/reports/download-csv" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const url = new URL(request.url);
    const { fromDate, toDate } = validateDateRange(url.searchParams.get("from_date"), url.searchParams.get("to_date"));
    const data = await fetchFilteredReportData(tdb, sanitizeText(url.searchParams.get("reportType") || "Inventory Report", 64), fromDate, toDate);
    const isTx = data.normalizedType === "Transaction Log";
    const lines = isTx
      ? ["id,request_code,status,quantity,created_at", ...data.requests.map((r) => `${r.id},${r.request_code},${r.status},${r.quantity},${r.created_at}`)]
      : ["id,name,category,total_stock,available_stock", ...data.components.map((c) => `${c.id},"${c.name.replace(/"/g, '""')}",${c.category},${c.total_stock},${c.available_stock}`)];
    return new Response(lines.join("\n"), {
      status: 200,
      headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": "attachment; filename=report.csv", "x-content-type-options": "nosniff" },
    });
  }

  if (path === "/api/admin/reports/download-sql" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const url = new URL(request.url);
    const { fromDate, toDate } = validateDateRange(url.searchParams.get("from_date"), url.searchParams.get("to_date"));
    const data = await fetchFilteredReportData(tdb, sanitizeText(url.searchParams.get("reportType") || "Inventory Report", 64), fromDate, toDate);
    const lines = [
      `-- EI HUB TECH Tenant SQL Export (${tenantCtx.tenantId})`,
      `-- Report: ${data.normalizedType} | Range: ${fromDate || "Start"}..${toDate || "Now"}`,
      ...data.components.map(
        (c) =>
          `INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, location) VALUES (${sqlLiteral(c.id)}, ${sqlLiteral(c.tenant_id)}, ${sqlLiteral(c.name)}, ${sqlLiteral(c.category)}, ${sqlLiteral(c.total_stock)}, ${sqlLiteral(c.available_stock)}, ${sqlLiteral(c.location ?? "")});`,
      ),
      ...data.requests.map(
        (r) =>
          `INSERT INTO requests (id, tenant_id, request_code, status, notes, created_at) VALUES (${sqlLiteral(r.id)}, ${sqlLiteral(r.tenant_id)}, ${sqlLiteral(r.request_code)}, ${sqlLiteral(r.status)}, ${sqlLiteral(r.purpose ?? "")}, ${sqlLiteral(r.created_at)});`,
      ),
    ];
    return new Response(lines.join("\n") + "\n", {
      status: 200,
      headers: { "content-type": "application/sql; charset=utf-8", "content-disposition": "attachment; filename=report.sql", "x-content-type-options": "nosniff" },
    });
  }

  if (path === "/api/admin/reports/email-pdf" && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const body = (await request.json().catch(() => ({}))) as {
      report_type?: string;
      from_date?: string | null;
      to_date?: string | null;
      to?: string[];
      to_email?: string;
      cc?: string[];
      bcc?: string[];
      subject?: string;
      message?: string;
      attachments?: Array<{ name?: string; content?: string }>;
    };
    const toList = Array.isArray(body.to)
      ? body.to.map((e) => sanitizeText(e, 160).toLowerCase()).filter((e) => EMAIL_RE.test(e))
      : body.to_email && EMAIL_RE.test(body.to_email.trim().toLowerCase())
        ? [body.to_email.trim().toLowerCase()]
        : [];
    if (toList.length === 0) throw new HttpError(400, "At least one valid recipient email is required.");

    const ccList = Array.isArray(body.cc)
      ? body.cc.map((e) => sanitizeText(e, 160).toLowerCase()).filter((e) => EMAIL_RE.test(e))
      : [];
    const bccList = Array.isArray(body.bcc)
      ? body.bcc.map((e) => sanitizeText(e, 160).toLowerCase()).filter((e) => EMAIL_RE.test(e))
      : [];

    const attachmentList: EmailAttachment[] = [];
    if (Array.isArray(body.attachments) && body.attachments.length > 0) {
      for (const att of body.attachments) {
        const b64 = String(att.content || "");
        const size = base64ByteLength(b64);
        if (size > 10 * 1024 * 1024) throw new HttpError(400, "Attachment exceeds 10MB limit.");
        attachmentList.push({ name: sanitizeAttachmentName(String(att.name || "attachment")), content: b64 });
      }
    } else {
      const { fromDate, toDate } = validateDateRange(body.from_date ?? null, body.to_date ?? null);
      const data = await fetchFilteredReportData(tdb, sanitizeText(body.report_type || "Inventory Report", 64), fromDate, toDate);
      const isTx = data.normalizedType === "Transaction Log";
      const pdfBytes = generateReportPdfBytes(
        `EI HUB TECH - ${data.normalizedType}`,
        `Tenant: ${tenantCtx.slug}`,
        isTx ? ["ID", "Code", "Status", "Qty", "Created"] : ["ID", "Name", "Category", "Total", "Available"],
        isTx
          ? data.requests.map((r) => [r.id, r.request_code, r.status, String(r.quantity), r.created_at.slice(0, 10)])
          : data.components.map((c) => [c.id, c.name, c.category, String(c.total_stock), String(c.available_stock)]),
      );
      attachmentList.push({ name: `${sanitizeAttachmentName(data.normalizedType)}.pdf`, content: bytesToBase64(pdfBytes) });
    }

    const html = sanitizeText(body.message || "Track A Report Summary", 4000).replace(/\n/g, "<br>");
    const res = await sendTrackAEmail(tdb, db, env, toList, body.subject || "EI HUB Report", `<p>${html}</p>`, "report_pdf", {
      cc: ccList,
      bcc: bccList,
      attachments: attachmentList,
    });
    if (!res.sent) throw new HttpError(502, `Failed to send email (${res.status}).`);
    return json({ ...res, delivery_status: res.status, status: "success", message: "Email sent" }, 200);
  }

  // Imports & Atomic Purchase Confirmations
  if (path === "/api/admin/components/import/template" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    return new Response("name,category,total_stock,location,unit\nESP32,Microcontrollers,10,Lab A,pcs\n", {
      status: 200,
      headers: { "content-type": "text/csv; charset=utf-8", "x-content-type-options": "nosniff" },
    });
  }

  if ((path === "/api/admin/components/import/preview" || path === "/api/imports/components/analyze" || path === "/api/imports/components/verify") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const existing = await tdb.all<{ id: string; name: string }>("SELECT id, name FROM components WHERE tenant_id = ?", [tenantCtx.tenantId]);
    const existingNames = new Map(existing.map((c) => [c.name.trim().toLowerCase(), c.id]));
    const existingIds = new Map(existing.map((c) => [c.id.trim(), c.id]));

    const ct = (request.headers.get("content-type") || "").toLowerCase();
    let rawObjects: Array<Record<string, unknown>> = [];

    if (ct.includes("multipart/form-data")) {
      const form = await request.formData();
      const fileEntry = form.get("file");
      if (!fileEntry || typeof fileEntry === "string") throw new HttpError(400, "CSV file is required.");
      const f = fileEntry as File;
      if (!f.name.toLowerCase().endsWith(".csv")) throw new HttpError(400, "Invalid file format. Please upload a CSV file.");
      if (f.size === 0) throw new HttpError(400, "CSV file is empty.");
      if (f.size > MAX_CSV_BYTES) throw new HttpError(413, "File too large. Maximum size is 5MB.");
      const text = await f.text();
      const parsedRows = parseCsvRecords(text);
      if (parsedRows.length < 2) throw new HttpError(400, "CSV must contain a header row and at least one data row.");
      if (parsedRows.length - 1 > 5000) throw new HttpError(400, "The file contains too many rows. Maximum limit is 5000 rows.");
      const rawHeaders = parsedRows[0].map((h) => CSV_HEADER_MAP[h.toLowerCase()] || "");
      if (!rawHeaders.includes("name")) throw new HttpError(400, "CSV missing required 'name' column.");
      for (let i = 1; i < parsedRows.length; i++) {
        const vals = parsedRows[i];
        const obj: Record<string, unknown> = {};
        rawHeaders.forEach((key, idx) => {
          if (key) obj[key] = vals[idx] ?? "";
        });
        rawObjects.push(obj);
      }
    } else {
      const body = (await request.json().catch(() => ({}))) as { items?: Array<Record<string, unknown>> };
      if (!Array.isArray(body.items) || body.items.length === 0) {
        throw new HttpError(400, "items array or CSV file is required for import preview.");
      }
      rawObjects = body.items;
    }

    const stats = { total_rows: 0, valid_rows: 0, invalid_rows: 0, duplicate_rows: 0, update_rows: 0 };
    const rows: Array<Record<string, unknown>> = [];
    for (let i = 0; i < rawObjects.length; i++) {
      stats.total_rows++;
      const r = rawObjects[i];
      const name = sanitizeText(r.name, 120);
      const category = sanitizeText(r.category || "General", 80);
      const compId = sanitizeText(r.component_id || "", 64);
      const totalStock = Number(r.total_stock ?? 0);
      const errors: string[] = [];
      if (!name) errors.push("Name is required");
      if (!Number.isFinite(totalStock) || totalStock < 0) errors.push("Stock must be >= 0");
      let status = "valid";
      let existingId: string | null = null;
      if (compId && existingIds.has(compId)) {
        status = "duplicate";
        existingId = existingIds.get(compId) ?? null;
        errors.push(`Component ID '${compId}' already exists`);
      } else if (name && existingNames.has(name.toLowerCase())) {
        status = "duplicate";
        existingId = existingNames.get(name.toLowerCase()) ?? null;
        errors.push(`Name '${name}' already exists`);
      }
      if (errors.length > 0 && status !== "duplicate") status = "invalid";
      if (status === "invalid") stats.invalid_rows++;
      else if (status === "duplicate") stats.duplicate_rows++;
      else stats.valid_rows++;
      if (rows.length < 100) {
        rows.push({ original_index: i + 1, data: { component_id: compId, name, category, total_stock: Math.max(0, totalStock) }, status, errors, existing_id: existingId });
      }
    }
    return json({ valid: stats.invalid_rows === 0, stats, rows }, 200);
  }

  if ((path === "/api/admin/components/import/confirm" || path === "/api/imports/components/commit") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const body = (await request.json().catch(() => ({}))) as { items?: Array<{ name?: string; category?: string; total_stock?: number; location?: string }> };
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) throw new HttpError(400, "No items provided for import.");
    const now = new Date().toISOString();
    const existing = await tdb.all<{ id: string; name: string }>("SELECT id, name FROM components WHERE tenant_id = ?", [tenantCtx.tenantId]);
    const existingNames = new Set(existing.map((c) => c.name.trim().toLowerCase()));
    const stmts: D1PreparedStatement[] = [];
    let skipped = 0;

    for (const item of items.slice(0, 100)) {
      const name = sanitizeText(item.name, 120);
      const cat = sanitizeText(item.category || "General", 80);
      const stock = Number(item.total_stock ?? 0);
      if (!name || !Number.isFinite(stock) || stock < 0) {
        throw new HttpError(400, "Every imported component must have a valid name and non-negative total_stock.");
      }
      if (existingNames.has(name.toLowerCase())) {
        skipped++;
        continue;
      }
      existingNames.add(name.toLowerCase());
      stmts.push(
        db
          .prepare("INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(`comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, tenantCtx.tenantId, name, cat, stock, stock, sanitizeText(item.location || "", 80), now, now),
      );
    }
    if (stmts.length > 0) {
      await db.batch(stmts);
    }
    return json({ status: "success", imported: stmts.length, skipped }, 200);
  }

  if ((path === "/api/imports/purchase/ocr" || path === "/api/purchases/import/preview") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    throw new HttpError(501, "Server-side Tesseract/Poppler OCR is not supported in Cloudflare Workers; use browser-side tesseract.js OCR.");
  }

  if ((path === "/api/purchases/import/confirm" || path === "/api/imports/purchase/verify" || path === "/api/imports/purchase/confirm") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const body = (await request.json().catch(() => ({}))) as {
      supplier_name?: string;
      po_number?: string;
      metadata?: { supplier_name?: string; po_number?: string; invoice_number?: string };
      items?: Array<{ component_id?: string; name?: string; quantity?: number; unit_cost?: number }>;
      line_items?: Array<{ component_id?: string; matched_component_id?: string; item_name?: string; name?: string; quantity?: number; unit_price?: number; unit_cost?: number }>;
    };
    const rawItems = Array.isArray(body.items) ? body.items : Array.isArray(body.line_items) ? body.line_items : [];
    const items = rawItems.map((it) => ({
      component_id: it.component_id ?? (it as { matched_component_id?: string }).matched_component_id,
      name: it.name ?? (it as { item_name?: string }).item_name,
      quantity: it.quantity,
      unit_cost: it.unit_cost ?? (it as { unit_price?: number }).unit_price ?? 0,
    }));
    if (items.length === 0) throw new HttpError(400, "At least one purchase item is required.");
    const supplier = sanitizeText(body.supplier_name || body.metadata?.supplier_name || "Imported Supplier", 120);
    const poNum = sanitizeText(body.po_number || body.metadata?.po_number || body.metadata?.invoice_number || `PO-${Date.now()}`, 64);

    let totalCost = 0;
    for (const it of items) {
      const qty = Number(it.quantity ?? 0);
      const cost = Number(it.unit_cost ?? 0);
      if (!Number.isFinite(qty) || qty <= 0) throw new HttpError(400, "Each item quantity must be > 0.");
      if (!Number.isFinite(cost) || cost < 0) throw new HttpError(400, "Each item unit_cost must be >= 0.");
      totalCost += qty * cost;
    }

    if (path.endsWith("/verify")) {
      const existing = await tdb.all<{ id: string; name: string }>("SELECT id, name FROM components WHERE tenant_id = ?", [tenantCtx.tenantId]);
      const byName = new Map(existing.map((c) => [c.name.trim().toLowerCase(), c.id]));
      const verifiedLineItems = Array.isArray(body.line_items)
        ? body.line_items.map((li) => {
            const nm = String(li.item_name ?? li.name ?? "").trim().toLowerCase();
            const matchedId = li.matched_component_id || li.component_id || (nm ? byName.get(nm) : undefined) || null;
            return { ...li, matched_component_id: matchedId };
          })
        : items;
      return json({ status: "ok", verified: true, items_count: items.length, total_cost: totalCost, line_items: verifiedLineItems }, 200);
    }

    const dupPo = await tdb.first<{ id: string }>(
      "SELECT id FROM purchase_orders WHERE tenant_id = ? AND po_number = ? LIMIT 1",
      [tenantCtx.tenantId, poNum],
    );
    if (dupPo) {
      throw new HttpError(409, `Duplicate purchase order number '${poNum}'.`);
    }

    const poId = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = new Date().toISOString();
    const firstCompId = items[0]?.component_id ? sanitizeText(items[0].component_id, 64) : null;
    const totalQty = items.reduce((sum, it) => sum + Math.max(0, Number(it.quantity ?? 0)), 0);
    const stmts: D1PreparedStatement[] = [
      db
        .prepare("INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, component_id, quantity, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)")
        .bind(poId, tenantCtx.tenantId, poNum, supplier, firstCompId, totalQty, totalCost, user.id, user.full_name, now, now),
    ];

    for (const it of items.slice(0, 100)) {
      if (it.component_id) {
        const cid = sanitizeText(it.component_id, 64);
        const existingComp = await tdb.getById<{ id: string }>("components", cid);
        if (!existingComp) {
          throw new HttpError(404, `Component '${cid}' not found in tenant.`);
        }
        const qty = Number(it.quantity ?? 0);
        stmts.push(
          db
            .prepare("UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
            .bind(qty, qty, now, cid, tenantCtx.tenantId),
        );
      }
    }

    await db.batch(stmts);
    return json(
      {
        status: "success",
        po_id: poId,
        po_number: poNum,
        items_count: items.length,
        total_cost: totalCost,
        metrics: { po_id: poId, po_number: poNum, supplier_name: supplier, items_processed: items.length, total_amount: totalCost },
      },
      200,
    );
  }

  return null;
}

export async function processPendingAccountDeletions(
  db: D1Database,
  env: Record<string, string | undefined>,
  tenantIdFilter?: string,
): Promise<{ processed: number; failed: number }> {
  const nowIso = new Date().toISOString();
  const rows = tenantIdFilter
    ? await db
        .prepare(
          "SELECT op_id, tenant_id FROM account_deletion_jobs WHERE tenant_id = ? AND ((status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= ?)) OR (status = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)) AND attempts < COALESCE(max_attempts, 5) AND op_id IS NOT NULL LIMIT 20",
        )
        .bind(tenantIdFilter, nowIso, nowIso)
        .all<{ op_id: string; tenant_id: string }>()
    : await db
        .prepare(
          "SELECT op_id, tenant_id FROM account_deletion_jobs WHERE ((status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= ?)) OR (status = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)) AND attempts < COALESCE(max_attempts, 5) AND op_id IS NOT NULL LIMIT 20",
        )
        .bind(nowIso, nowIso)
        .all<{ op_id: string; tenant_id: string }>();

  const jobs = rows.results ?? [];
  if (jobs.length === 0) return { processed: 0, failed: 0 };

  let processed = 0;
  let failed = 0;
  for (const job of jobs) {
    try {
      const scopedDb = new TenantScopedDB(job.tenant_id, db);
      const ctx: TenantContext = { tenantId: job.tenant_id, slug: job.tenant_id, status: "active", hostname: "cron" };
      await claimAndRunDeletionJob(job.op_id, false, ctx, scopedDb, db, env);
      processed++;
    } catch {
      failed++;
    }
  }
  return { processed, failed };
}
