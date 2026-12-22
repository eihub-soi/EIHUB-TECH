import type { AuthenticatedUser } from "./auth.ts";
import { sendTrackAEmail, type EmailAttachment } from "./email.ts";
import {
  deleteFirebaseUser,
  deleteFirestoreUserDoc,
  generateFirebasePasswordResetLink,
  isValidFirebaseUid,
  lookupFirebaseUser,
  parseServiceAccount,
} from "./firebase_admin.ts";
import { getStaffRecipientsForDepartment, notifyUsers } from "./notifications.ts";
import { buildTimestampCursor, parseTimestampPagination } from "./pagination.ts";
import { generateReportPdfBytes } from "./pdf.ts";
import { buildStockEntryInsertStmt, ensureStockEntriesTable } from "./stock_entries.ts";
import { DEFAULT_TENANT_ID, HttpError, TenantScopedDB, sanitizeText, timingSafeHexEqual, type TenantContext } from "./tenant.ts";

const EMAIL_RE = /^[a-z0-9_.+-]+@[a-z0-9-]+\.[a-z0-9-.]+$/;
const OTP_RE = /^\d{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CSV_BYTES = 5 * 1024 * 1024;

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

    if (env.DISABLE_EMAIL_SENDING === "true") {
      await sendTrackAEmail(
        tdb,
        db,
        env,
        emailClean,
        "EI HUB - Password Reset",
        "<p>Password reset requested (sandbox mode — live email disabled).</p>",
        "password_reset",
        { textContent: "Password reset requested (sandbox mode — live email disabled)." },
      );
      return json(generic, 200);
    }

    // Prevent accidental duplicate sends within a 60-second window
    const cooldownIso = new Date(Date.now() - 60_000).toISOString();
    const recentReset = await tdb
      .first<{ id: string }>(
        "SELECT id FROM email_logs WHERE tenant_id = ? AND recipient_email = ? AND template_type = 'password_reset' AND status IN ('sent', 'sandbox_logged') AND created_at > ? LIMIT 1",
        [tenantCtx.tenantId, emailClean, cooldownIso],
      )
      .catch(() => null);
    if (recentReset) {
      return json(generic, 200);
    }

    const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const continueUrl = tenantCtx.hostname
      ? `https://${tenantCtx.hostname}/reset-password`
      : undefined;

    let linkResult: { oobLink: string | null; emailNotFound: boolean };
    try {
      linkResult = await generateFirebasePasswordResetLink(
        env.FIREBASE_PROJECT_ID || "",
        emailClean,
        continueUrl,
        sa,
      );
    } catch (err) {
      console.warn("[reset-link] firebase_oob_link_failed", err instanceof Error ? err.message : String(err));
      throw new HttpError(502, "Unable to dispatch password reset request.");
    }

    // Do not reveal whether the email is registered in Firebase Auth
    if (linkResult.emailNotFound || !linkResult.oobLink) {
      return json(generic, 200);
    }

    const safeHref = linkResult.oobLink
      .replace(/&/g, "&amp;")
      .replace(/"/g, "&quot;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
    const htmlContent = `
      <div style="font-family: Arial, sans-serif; color: #111827; max-width: 560px; margin: 0 auto; line-height: 1.6;">
        <h2 style="color: #0B1F4A; margin-bottom: 12px;">EI HUB — Password Reset Request</h2>
        <p>We received a request to reset the password for your EI HUB account (<strong>${emailClean}</strong>).</p>
        <p style="margin: 20px 0;">
          <a href="${safeHref}" style="display: inline-block; background-color: #0B1F4A; color: #FFFFFF; text-decoration: none; padding: 10px 18px; border-radius: 6px; font-weight: 600;">
            Reset Your Password
          </a>
        </p>
        <p style="font-size: 13px; color: #4B5565;">If the button above does not work, copy and paste this link into your browser:</p>
        <p style="font-size: 12px; word-break: break-all; color: #1D4ED8;">${safeHref}</p>
        <p style="font-size: 12px; color: #6B7280; margin-top: 20px;">If you did not request a password reset, you can safely ignore this email.</p>
      </div>
    `.trim();
    const textContent = [
      "EI HUB — Password Reset Request",
      "",
      `We received a request to reset the password for your EI HUB account (${emailClean}).`,
      "",
      "Reset your password using the link below:",
      linkResult.oobLink,
      "",
      "If you did not request a password reset, you can safely ignore this email.",
    ].join("\n");

    const mailRes = await sendTrackAEmail(
      tdb,
      db,
      env,
      emailClean,
      "EI HUB — Password Reset Request",
      htmlContent,
      "password_reset",
      { textContent },
    );
    if (!mailRes.sent) {
      console.warn(`[reset-link] brevo_delivery_failed status=${mailRes.status}`);
      throw new HttpError(502, "Unable to deliver password reset email.");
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

    // Invalidate any previous unused OTPs for this email so only the newest OTP is valid
    await tdb.run(
      "UPDATE otp_verifications SET is_used = 1 WHERE tenant_id = ? AND email = ? AND id != ? AND is_used = 0",
      [tenantCtx.tenantId, emailClean, otpId],
    );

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
      const nextAttempts = Number(rec.attempts) + 1;
      await tdb.run(
        "UPDATE otp_verifications SET attempts = attempts + 1, is_used = CASE WHEN attempts + 1 >= 5 THEN 1 ELSE is_used END WHERE id = ? AND tenant_id = ? AND is_used = 0 AND attempts < 5",
        [rec.id, tenantCtx.tenantId],
      );
      if (nextAttempts >= 5) {
        throw new HttpError(400, "Too many invalid attempts. This verification code has been invalidated.");
      }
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
  cors: Record<string, string> = {},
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
    const body = (await request.json()) as {
      id?: string;
      user_id?: string;
      firebase_uid?: string;
      email?: string;
      full_name?: string;
      role?: string;
      department?: string;
      department_id?: string;
      phone?: string;
      mobile_number?: string;
      register_number?: string;
      roll_number?: string;
      institution?: string;
      year_of_study?: string;
      academic_year_id?: string;
      batch_id?: string;
      batch_name?: string;
      username?: string;
    };
    const requestedId = body.id ? sanitizeText(body.id, 128) : (body.user_id ? sanitizeText(body.user_id, 128) : "");
    if (!isAdmin && requestedId && requestedId !== user.id) {
      throw new HttpError(403, "Cannot synchronize profile for another user.");
    }
    if (!isAdmin && body.email && sanitizeText(body.email, 160).toLowerCase() !== (user.email || "").toLowerCase()) {
      throw new HttpError(403, "Cannot synchronize profile with a different email.");
    }
    const targetId = isAdmin && requestedId ? requestedId : user.id;
    const targetFbUid = isAdmin && body.firebase_uid ? sanitizeText(body.firebase_uid, 128) : user.firebase_uid;
    const roleToSet =
      isAdmin && (body.role === "student" || body.role === "faculty" || body.role === "admin")
        ? body.role
        : "student";

    let resolvedDept = body.department ? sanitizeText(body.department, 120) : null;
    let resolvedDeptId = body.department_id ? sanitizeText(body.department_id, 120) : null;
    if (resolvedDeptId) {
      const deptRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM departments WHERE id = ? AND tenant_id = ? LIMIT 1",
        [resolvedDeptId, tenantCtx.tenantId],
      );
      if (!deptRow) throw new HttpError(400, "Invalid department ID.");
      if (deptRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive department.");
      resolvedDept = deptRow.name;
    } else if (resolvedDept) {
      const deptRow = await tdb.first<{ id: string; name: string }>(
        "SELECT id, name FROM departments WHERE normalized_name = ? AND tenant_id = ? LIMIT 1",
        [resolvedDept.toLowerCase(), tenantCtx.tenantId],
      );
      if (deptRow) {
        resolvedDeptId = deptRow.id;
        resolvedDept = deptRow.name;
      }
    }

    let resolvedYear = body.year_of_study ? sanitizeText(body.year_of_study, 64) : null;
    let resolvedYearId = body.academic_year_id ? sanitizeText(body.academic_year_id, 120) : null;
    if (resolvedYearId) {
      const yrRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM academic_years WHERE id = ? AND tenant_id = ? LIMIT 1",
        [resolvedYearId, tenantCtx.tenantId],
      );
      if (!yrRow) throw new HttpError(400, "Invalid academic year ID.");
      if (yrRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive academic year.");
      resolvedYear = yrRow.name;
    } else if (resolvedYear) {
      const yrRow = await tdb.first<{ id: string; name: string }>(
        "SELECT id, name FROM academic_years WHERE normalized_name = ? AND tenant_id = ? LIMIT 1",
        [resolvedYear.toLowerCase(), tenantCtx.tenantId],
      );
      if (yrRow) {
        resolvedYearId = yrRow.id;
        resolvedYear = yrRow.name;
      }
    }

    let resolvedBatchName = body.batch_name ? sanitizeText(body.batch_name, 64) : null;
    let resolvedBatchId = body.batch_id ? sanitizeText(body.batch_id, 120) : null;
    if (resolvedBatchId) {
      const batchRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE id = ? AND tenant_id = ? LIMIT 1",
        [resolvedBatchId, tenantCtx.tenantId],
      );
      if (!batchRow) throw new HttpError(400, "Invalid batch ID.");
      if (batchRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive batch.");
      resolvedBatchName = batchRow.name;
    } else if (resolvedBatchName) {
      const batchRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE normalized_name = ? AND tenant_id = ? LIMIT 1",
        [resolvedBatchName.toLowerCase(), tenantCtx.tenantId],
      );
      if (!batchRow) throw new HttpError(400, "Invalid batch.");
      if (batchRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive batch.");
      resolvedBatchId = batchRow.id;
      resolvedBatchName = batchRow.name;
    }

    const nowIso = new Date().toISOString();
    const existingProf = await tdb.getById<Record<string, unknown>>("profiles", targetId);
    const rawPhone = body.phone !== undefined ? body.phone : body.mobile_number;
    if (existingProf) {
      await tdb.run(
        `UPDATE profiles SET
          full_name = COALESCE(?, full_name),
          department = COALESCE(?, department),
          department_id = COALESCE(?, department_id),
          phone = COALESCE(?, phone),
          register_number = COALESCE(?, register_number),
          roll_number = COALESCE(?, roll_number),
          institution = COALESCE(?, institution),
          year_of_study = COALESCE(?, year_of_study),
          academic_year_id = COALESCE(?, academic_year_id),
          batch_id = COALESCE(?, batch_id),
          batch_name = COALESCE(?, batch_name),
          username = COALESCE(?, username),
          updated_at = ?
        WHERE id = ? AND tenant_id = ?`,
        [
          body.full_name ? sanitizeText(body.full_name, 120) : null,
          resolvedDept,
          resolvedDeptId,
          rawPhone ? sanitizeText(rawPhone, 32) : null,
          body.register_number ? sanitizeText(body.register_number, 64) : null,
          body.roll_number ? sanitizeText(body.roll_number, 64) : null,
          body.institution ? sanitizeText(body.institution, 160) : null,
          resolvedYear,
          resolvedYearId,
          resolvedBatchId,
          resolvedBatchName,
          body.username ? sanitizeText(body.username, 120) : null,
          nowIso,
          targetId,
          tenantCtx.tenantId,
        ],
      );
    } else {
      const emailVal = isAdmin && body.email ? sanitizeText(body.email, 160).toLowerCase() : (user.email || "").toLowerCase();
      if (!emailVal) {
        throw new HttpError(403, "Verified email is required to provision profile.");
      }
      await tdb.run(
        `INSERT INTO profiles (
          id, tenant_id, firebase_uid, email, full_name, role, department, department_id, phone,
          register_number, roll_number, institution, year_of_study, academic_year_id,
          batch_id, batch_name, username, is_active, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [
          targetId,
          tenantCtx.tenantId,
          targetFbUid || null,
          emailVal,
          body.full_name ? sanitizeText(body.full_name, 120) : "User",
          roleToSet,
          resolvedDept || "Electronics & Communication Engineering",
          resolvedDeptId,
          rawPhone ? sanitizeText(rawPhone, 32) : "",
          body.register_number ? sanitizeText(body.register_number, 64) : null,
          body.roll_number ? sanitizeText(body.roll_number, 64) : null,
          body.institution ? sanitizeText(body.institution, 160) : "KGISL Institute of Technology",
          resolvedYear,
          resolvedYearId,
          resolvedBatchId,
          resolvedBatchName,
          body.username ? sanitizeText(body.username, 120) : emailVal,
          nowIso,
          nowIso,
        ],
      );
    }
    const updated = await tdb.getById<Record<string, unknown>>("profiles", targetId);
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
      department_id?: string | null;
      phone?: string;
      mobile_number?: string;
      register_number?: string | null;
      roll_number?: string | null;
      institution?: string;
      year_of_study?: string | null;
      academic_year_id?: string | null;
      batch_id?: string | null;
      batch_name?: string | null;
      faculty_id?: string | null;
      username?: string;
    };
    const currentProf = await tdb.getById<Record<string, unknown>>("profiles", pid);
    if (!currentProf) throw new HttpError(404, "Profile not found.");

    let resolvedDept = body.department !== undefined && body.department !== null ? sanitizeText(body.department, 120) : null;
    let resolvedDeptId = body.department_id !== undefined && body.department_id !== null ? sanitizeText(body.department_id, 120) : null;
    if (resolvedDeptId) {
      const deptRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM departments WHERE id = ? AND tenant_id = ? LIMIT 1",
        [resolvedDeptId, tenantCtx.tenantId],
      );
      if (!deptRow) throw new HttpError(400, "Invalid department ID.");
      if (deptRow.is_active === 0 && resolvedDeptId !== currentProf.department_id) {
        throw new HttpError(400, "Cannot assign an inactive department.");
      }
      resolvedDept = deptRow.name;
    } else if (resolvedDept) {
      const deptRow = await tdb.first<{ id: string; name: string }>(
        "SELECT id, name FROM departments WHERE normalized_name = ? AND tenant_id = ? LIMIT 1",
        [resolvedDept.toLowerCase(), tenantCtx.tenantId],
      );
      if (deptRow) {
        resolvedDeptId = deptRow.id;
        resolvedDept = deptRow.name;
      }
    }

    let resolvedYear = body.year_of_study !== undefined && body.year_of_study !== null ? sanitizeText(body.year_of_study, 64) : null;
    let resolvedYearId = body.academic_year_id !== undefined && body.academic_year_id !== null ? sanitizeText(body.academic_year_id, 120) : null;
    if (resolvedYearId) {
      const yrRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM academic_years WHERE id = ? AND tenant_id = ? LIMIT 1",
        [resolvedYearId, tenantCtx.tenantId],
      );
      if (!yrRow) throw new HttpError(400, "Invalid academic year ID.");
      if (yrRow.is_active === 0 && resolvedYearId !== currentProf.academic_year_id) {
        throw new HttpError(400, "Cannot assign an inactive academic year.");
      }
      resolvedYear = yrRow.name;
    } else if (resolvedYear) {
      const yrRow = await tdb.first<{ id: string; name: string }>(
        "SELECT id, name FROM academic_years WHERE normalized_name = ? AND tenant_id = ? LIMIT 1",
        [resolvedYear.toLowerCase(), tenantCtx.tenantId],
      );
      if (yrRow) {
        resolvedYearId = yrRow.id;
        resolvedYear = yrRow.name;
      }
    }

    let resolvedBatchName = body.batch_name !== undefined && body.batch_name !== null ? sanitizeText(body.batch_name, 64) : null;
    let resolvedBatchId = body.batch_id !== undefined && body.batch_id !== null ? sanitizeText(body.batch_id, 120) : null;
    if (resolvedBatchId) {
      const batchRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE id = ? AND tenant_id = ? LIMIT 1",
        [resolvedBatchId, tenantCtx.tenantId],
      );
      if (!batchRow) throw new HttpError(400, "Invalid batch ID.");
      if (batchRow.is_active === 0 && resolvedBatchId !== currentProf.batch_id) {
        throw new HttpError(400, "Cannot assign an inactive batch.");
      }
      resolvedBatchName = batchRow.name;
    } else if (resolvedBatchName) {
      const batchRow = await tdb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE normalized_name = ? AND tenant_id = ? LIMIT 1",
        [resolvedBatchName.toLowerCase(), tenantCtx.tenantId],
      );
      if (!batchRow) throw new HttpError(400, "Invalid batch.");
      if (batchRow.is_active === 0 && batchRow.id !== currentProf.batch_id) {
        throw new HttpError(400, "Cannot assign an inactive batch.");
      }
      resolvedBatchId = batchRow.id;
      resolvedBatchName = batchRow.name;
    }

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
        department_id = COALESCE(?, department_id),
        phone = COALESCE(?, phone),
        register_number = COALESCE(?, register_number),
        roll_number = COALESCE(?, roll_number),
        institution = COALESCE(?, institution),
        year_of_study = COALESCE(?, year_of_study),
        academic_year_id = COALESCE(?, academic_year_id),
        batch_id = COALESCE(?, batch_id),
        batch_name = COALESCE(?, batch_name),
        faculty_id = COALESCE(?, faculty_id),
        username = COALESCE(?, username),
        updated_at = ?
      WHERE id = ? AND tenant_id = ?`,
      [
        body.full_name ? sanitizeText(body.full_name, 120) : null,
        safeRole,
        safeActive,
        resolvedDept,
        resolvedDeptId,
        rawPhone !== undefined && rawPhone !== null ? sanitizeText(rawPhone, 32) : null,
        body.register_number !== undefined && body.register_number !== null ? sanitizeText(body.register_number, 64) : null,
        body.roll_number !== undefined && body.roll_number !== null ? sanitizeText(body.roll_number, 64) : null,
        body.institution !== undefined && body.institution !== null ? sanitizeText(body.institution, 160) : null,
        resolvedYear,
        resolvedYearId,
        resolvedBatchId,
        resolvedBatchName,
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
    if (pid === user.id) throw new HttpError(400, "You cannot delete your own profile.");
    const prof = await tdb.getById<{ id: string; firebase_uid: string }>("profiles", pid);
    if (!prof) throw new HttpError(404, "Profile not found.");
    const [activeLoansByStatus, activeLoansByReturnTs] = await Promise.all([
      tdb.first<{ id: string }>(
        "SELECT id FROM requests WHERE student_id = ? AND tenant_id = ? AND status IN ('pending', 'approved', 'overdue', 'partially-returned', 'return-pending', 'return-requested', 'return_requested', 'return-approved', 'return-rejected') LIMIT 1",
        [pid, tenantCtx.tenantId],
      ),
      tdb.first<{ id: string }>(
        "SELECT id FROM requests WHERE student_id = ? AND tenant_id = ? AND return_requested_at IS NOT NULL AND returned_at IS NULL AND status NOT IN ('returned', 'rejected') LIMIT 1",
        [pid, tenantCtx.tenantId],
      ),
    ]);
    const activeLoans = activeLoansByStatus || activeLoansByReturnTs;
    if (activeLoans) {
      throw new HttpError(400, "Cannot delete profile: User has active borrowed components or pending requests.");
    }
    const [histReqStu, histReqRev, histReqRetRev, histLog, histPo, histRetStu, histRetRev] = await Promise.all([
      tdb.first<{ id: string }>("SELECT id FROM requests WHERE tenant_id = ? AND student_id = ? LIMIT 1", [tenantCtx.tenantId, pid]),
      tdb.first<{ id: string }>("SELECT id FROM requests WHERE tenant_id = ? AND reviewed_by = ? LIMIT 1", [tenantCtx.tenantId, pid]),
      tdb.first<{ id: string }>("SELECT id FROM requests WHERE tenant_id = ? AND return_reviewed_by = ? LIMIT 1", [tenantCtx.tenantId, pid]),
      tdb.first<{ id: string }>("SELECT id FROM audit_logs WHERE tenant_id = ? AND user_id = ? LIMIT 1", [tenantCtx.tenantId, pid]),
      tdb.first<{ id: string }>("SELECT id FROM purchase_orders WHERE tenant_id = ? AND purchased_by = ? LIMIT 1", [tenantCtx.tenantId, pid]),
      tdb.first<{ id: string }>("SELECT id FROM return_requests WHERE tenant_id = ? AND student_id = ? LIMIT 1", [tenantCtx.tenantId, pid]),
      tdb.first<{ id: string }>("SELECT id FROM return_requests WHERE tenant_id = ? AND reviewed_by = ? LIMIT 1", [tenantCtx.tenantId, pid]),
    ]);
    const hasHistory = Boolean(histReqStu || histReqRev || histReqRetRev || histLog || histPo || histRetStu || histRetRev);
    const deletionMode = hasHistory ? "deactivate" : "delete";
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
    await tdb.batch([
      hasHistory
        ? { sql: "UPDATE profiles SET is_active = 0, updated_at = ? WHERE id = ? AND tenant_id = ?", params: [now, pid, tenantCtx.tenantId] }
        : { sql: "DELETE FROM profiles WHERE id = ? AND tenant_id = ?", params: [pid, tenantCtx.tenantId] },
      {
        sql: "INSERT INTO account_deletion_jobs (tenant_id, profile_id, op_id, firebase_uid, deletion_mode, requires_auth_cleanup, requires_firestore_cleanup, auth_done, firestore_done, status, attempts, max_attempts, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, 0, 0, 'pending', 0, 5, ?, ?)",
        params: [tenantCtx.tenantId, pid, opId, prof.firebase_uid, deletionMode, now, now],
      },
      {
        sql: "INSERT INTO audit_logs (id, tenant_id, user_id, action, details, created_at) VALUES (?, ?, ?, 'profile.deletion_queued', ?, ?)",
        params: [audId, tenantCtx.tenantId, user.id, JSON.stringify({ entity_type: "profile", entity_id: pid, deletion_mode: deletionMode }), now],
      },
    ]);
    return json({ id: pid, op_id: opId, status: "pending", deletion_mode: deletionMode, queued: true }, 202);
  }

  if (path === "/api/account-deletions" && method === "GET") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const url = new URL(request.url);
    const { limit, cursor } = await parseTimestampPagination(
      url,
      tenantCtx.tenantId,
      "account_deletion_jobs",
      env,
      100,
      500,
    );
    const cursorSql = cursor ? " AND (COALESCE(created_at, ''), op_id) < (?, ?)" : "";
    const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
    const fetched = await tdb.all<Record<string, unknown>>(
      `SELECT * FROM account_deletion_jobs WHERE tenant_id = ?${cursorSql} ORDER BY created_at DESC, op_id DESC LIMIT ?`,
      [tenantCtx.tenantId, ...cursorParams, limit + 1],
    );
    const hasMore = fetched.length > limit;
    const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
    const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
    const nextCursor =
      hasMore && lastRow
        ? await buildTimestampCursor(
            tenantCtx.tenantId,
            "account_deletion_jobs",
            String(lastRow.created_at ?? ""),
            String(lastRow.op_id ?? ""),
            env,
          )
        : null;
    return json({ items: pageRows, jobs: pageRows, next_cursor: nextCursor, nextCursor, has_more: hasMore, hasMore, limit }, 200);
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
  if (path === "/api/return-requests" && method === "GET") {
    const reqUrl = new URL(request.url);
    const statusFilter = (reqUrl.searchParams.get("status") || "").trim().toLowerCase();
    const scope = isFacultyOrAdmin
      ? `return-requests:all:${statusFilter || "all"}`
      : `return-requests:stu:${user.id}:${statusFilter || "all"}`;
    const pageParam = Number(reqUrl.searchParams.get("page"));
    const usePagePagination = Number.isInteger(pageParam) && pageParam >= 1;
    const rawPageLimit = Number(reqUrl.searchParams.get("limit"));
    const pageLimit = Number.isInteger(rawPageLimit) && rawPageLimit >= 1 && rawPageLimit <= 100 ? rawPageLimit : 10;
    const { limit, cursor } = usePagePagination
      ? { limit: pageLimit, cursor: null }
      : await parseTimestampPagination(
          reqUrl,
          tenantCtx.tenantId,
          scope,
          env,
          200,
          500,
        );
    const whereParts: string[] = [isFacultyOrAdmin ? "tenant_id = ?" : "tenant_id = ? AND student_id = ?"];
    const baseParams: unknown[] = isFacultyOrAdmin ? [tenantCtx.tenantId] : [tenantCtx.tenantId, user.id];
    if (statusFilter === "completed") {
      whereParts.push("LOWER(COALESCE(status, '')) IN ('approved', 'completed')");
    } else if (statusFilter === "rejected") {
      whereParts.push("LOWER(COALESCE(status, '')) = 'rejected'");
    } else if (statusFilter === "pending") {
      whereParts.push("LOWER(COALESCE(status, 'pending')) NOT IN ('approved', 'completed', 'rejected')");
    }
    if (cursor) {
      whereParts.push("(COALESCE(submitted_at, ''), id) < (?, ?)");
      baseParams.push(cursor.ts, cursor.id);
    }
    const offset = usePagePagination ? (pageParam - 1) * pageLimit : 0;
    const [countRow, fetched] = await Promise.all([
      usePagePagination
        ? tdb.first<{ total: number }>(
            `SELECT COUNT(*) AS total FROM return_requests WHERE ${whereParts.join(" AND ")}`,
            baseParams,
          ).catch(() => null)
        : Promise.resolve(null),
      tdb.all<Record<string, unknown>>(
        `SELECT * FROM return_requests WHERE ${whereParts.join(" AND ")} ORDER BY submitted_at DESC, id DESC LIMIT ?${usePagePagination ? " OFFSET ?" : ""}`,
        usePagePagination ? [...baseParams, pageLimit, offset] : [...baseParams, limit + 1],
      ).catch(() => []),
    ]);
    const total = usePagePagination ? Number(countRow?.total ?? fetched.length) : undefined;
    const totalPages = usePagePagination && total !== undefined ? Math.max(1, Math.ceil(total / pageLimit)) : undefined;
    const hasMore = usePagePagination ? pageParam < (totalPages ?? 1) : fetched.length > limit;
    const pageRows = usePagePagination ? fetched : hasMore ? fetched.slice(0, limit) : fetched;
    const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
    const nextCursor =
      hasMore && lastRow
        ? await buildTimestampCursor(
            tenantCtx.tenantId,
            scope,
            String(lastRow.submitted_at ?? ""),
            String(lastRow.id ?? ""),
            env,
          )
        : null;

    // Enrich with original requests, student/reviewer profiles, request_items, return_request_items, and components
    const retIds = pageRows.map((rr) => String(rr.id || "")).filter(Boolean);
    const origReqIds = Array.from(new Set(pageRows.map((rr) => String(rr.original_request_id || "")).filter(Boolean)));

    const origReqById = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < origReqIds.length; i += 80) {
      const chunk = origReqIds.slice(i, i + 80);
      const ph = chunk.map(() => "?").join(",");
      const rows = await tdb
        .all<Record<string, unknown>>(
          `SELECT id, request_code, student_id, component_id, quantity, status, notes, requested_at, reviewed_by, reviewed_at, returned_at, return_reviewed_by, created_at FROM requests WHERE tenant_id = ? AND id IN (${ph})`,
          [tenantCtx.tenantId, ...chunk],
        )
        .catch(() => []);
      for (const r of rows) origReqById.set(String(r.id), r);
    }

    const rriByRetId = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < retIds.length; i += 80) {
      const chunk = retIds.slice(i, i + 80);
      const ph = chunk.map(() => "?").join(",");
      const rows = await tdb
        .all<Record<string, unknown>>(
          `SELECT id, return_request_id, request_item_id, component_id, return_qty, approved_qty FROM return_request_items WHERE tenant_id = ? AND return_request_id IN (${ph})`,
          [tenantCtx.tenantId, ...chunk],
        )
        .catch(() => []);
      for (const rri of rows) {
        const rid = String(rri.return_request_id || "");
        const arr = rriByRetId.get(rid) ?? [];
        arr.push(rri);
        rriByRetId.set(rid, arr);
      }
    }

    const reqItemById = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < origReqIds.length; i += 80) {
      const chunk = origReqIds.slice(i, i + 80);
      const ph = chunk.map(() => "?").join(",");
      const rows = await tdb
        .all<Record<string, unknown>>(
          `SELECT id, request_id, component_id, requested_qty, approved_qty, returned_qty, status FROM request_items WHERE tenant_id = ? AND request_id IN (${ph})`,
          [tenantCtx.tenantId, ...chunk],
        )
        .catch(() => []);
      for (const ri of rows) reqItemById.set(String(ri.id), ri);
    }

    const profileIds = Array.from(
      new Set(
        [
          ...pageRows.map((rr) => String(rr.student_id || "")),
          ...pageRows.map((rr) => String(rr.reviewed_by || "")),
          ...Array.from(origReqById.values()).map((r) => String(r.student_id || "")),
          ...Array.from(origReqById.values()).map((r) => String(r.reviewed_by || "")),
        ].filter(Boolean),
      ),
    );
    const profById = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < profileIds.length; i += 80) {
      const chunk = profileIds.slice(i, i + 80);
      const ph = chunk.map(() => "?").join(",");
      const rows = await tdb
        .all<Record<string, unknown>>(
          `SELECT id, full_name, email, register_number, roll_number, department, year_of_study, batch_name FROM profiles WHERE tenant_id = ? AND id IN (${ph})`,
          [tenantCtx.tenantId, ...chunk],
        )
        .catch(() => []);
      for (const p of rows) profById.set(String(p.id), p);
    }

    const compIds = Array.from(
      new Set(
        [
          ...Array.from(rriByRetId.values()).flatMap((arr) => arr.map((rri) => String(rri.component_id || ""))),
          ...Array.from(origReqById.values()).map((r) => String(r.component_id || "")),
        ].filter(Boolean),
      ),
    );
    const compById = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < compIds.length; i += 80) {
      const chunk = compIds.slice(i, i + 80);
      const ph = chunk.map(() => "?").join(",");
      const rows = await tdb
        .all<Record<string, unknown>>(
          `SELECT id, name, category, image_url, location FROM components WHERE tenant_id = ? AND id IN (${ph})`,
          [tenantCtx.tenantId, ...chunk],
        )
        .catch(() => []);
      for (const c of rows) compById.set(String(c.id), c);
    }

    const extractDueFromNotes = (notesVal: unknown): string | null => {
      if (!notesVal) return null;
      const m = String(notesVal).match(/(?:^|\r?\n)\s*To Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
      return m ? m[1] : null;
    };

    const enriched = pageRows.map((rr) => {
      const rrId = String(rr.id || "");
      const orig = origReqById.get(String(rr.original_request_id || ""));
      const stuId = String(rr.student_id || orig?.student_id || "");
      const stu = profById.get(stuId);
      const retRev = rr.reviewed_by ? profById.get(String(rr.reviewed_by)) : undefined;
      const origApp = orig?.reviewed_by ? profById.get(String(orig.reviewed_by)) : undefined;
      const st = String(rr.status || "pending").toLowerCase();
      const retStatus = st === "approved" || st === "completed" ? "completed" : st === "rejected" ? "rejected" : "pending";

      const rawItems = rriByRetId.get(rrId) ?? [];
      const enrichedItems = rawItems.map((rri) => {
        const ri = reqItemById.get(String(rri.request_item_id || ""));
        const cid = String(rri.component_id || ri?.component_id || orig?.component_id || "");
        const comp = compById.get(cid);
        const issuedQty = Number(ri?.approved_qty ?? ri?.requested_qty ?? 0);
        const totalReturnedNow = Number(ri?.returned_qty ?? 0);
        const returnQty = Number(rri.return_qty ?? 0);
        const approvedHere = Number(rri.approved_qty ?? 0);
        const prevReturned =
          retStatus === "completed"
            ? Math.max(0, totalReturnedNow - (approvedHere || returnQty))
            : totalReturnedNow;
        const outstandingQty = Math.max(0, issuedQty - totalReturnedNow);
        return {
          ...rri,
          component_id: cid,
          component_name: comp?.name ?? "Lab Component",
          component_category: comp?.category ?? "Lab Hardware",
          component_image: comp?.image_url ?? "",
          issued_qty: issuedQty,
          previously_returned_qty: prevReturned,
          outstanding_qty: outstandingQty,
          return_qty: returnQty,
        };
      });

      const primaryCompId = String(enrichedItems[0]?.component_id || orig?.component_id || "");
      const primaryComp = compById.get(primaryCompId);
      const totalReturnQty = enrichedItems.reduce((s, it) => s + Number(it.return_qty || 0), 0) || Number(orig?.quantity ?? 1);
      const origNotes = String(orig?.notes || "");
      const dueDate = extractDueFromNotes(origNotes);

      return {
        ...rr,
        is_partial_return_record: true,
        return_record_id: rrId,
        return_record_status: String(rr.status || "pending").toLowerCase(),
        request_code: rr.original_request_code,
        student_id: stuId,
        student_name: stu?.full_name ?? "Student",
        student_register_no: stu?.register_number ?? stu?.roll_number ?? "",
        student_email: stu?.email ?? "",
        student_department: stu?.department ?? "",
        student_year: stu?.year_of_study ?? "",
        student_batch_name: stu?.batch_name ?? "",
        component_id: primaryCompId,
        component_name:
          enrichedItems.length > 1
            ? `${enrichedItems[0].component_name} (+${enrichedItems.length - 1} more)`
            : enrichedItems[0]?.component_name ?? primaryComp?.name ?? "Lab Component",
        component_category: enrichedItems[0]?.component_category ?? primaryComp?.category ?? "Lab Hardware",
        component_image: enrichedItems[0]?.component_image ?? primaryComp?.image_url ?? "",
        quantity: totalReturnQty,
        return_items: enrichedItems,
        requested_at: orig?.requested_at ?? orig?.created_at ?? null,
        approved_at: orig?.reviewed_at ?? null,
        approved_by_name: origApp?.full_name ?? "",
        expected_return_at: dueDate,
        returned_at: retStatus === "completed" ? (rr.reviewed_at ?? orig?.returned_at ?? null) : (orig?.returned_at ?? null),
        return_reviewed_by_name: retRev?.full_name ?? "",
        purpose: origNotes,
        notes: origNotes,
        return_status: retStatus,
        return_requested_at: rr.submitted_at,
        return_condition: rr.condition ?? "",
        return_description: rr.student_remarks ?? "",
        return_remarks: rr.faculty_remarks ?? "",
      };
    });
    return json(
      {
        items: enriched,
        next_cursor: nextCursor,
        nextCursor,
        has_more: hasMore,
        hasMore,
        limit,
        ...(usePagePagination ? { page: pageParam, total, total_pages: totalPages } : {}),
      },
      200,
    );
  }

  const approvePartialReturnById = async (
    retId: string,
    rem: string,
    options?: { restock?: boolean; condition?: string },
  ) => {
    const rr = await tdb.getById<{ id: string; original_request_id: string; original_request_code: string; return_code: string; status: string }>("return_requests", retId);
    if (!rr) return null;
    if ((rr.status || "").toLowerCase() !== "pending") throw new HttpError(400, "Return request already processed.");
    const rriRows = await tdb.all<{ id: string; request_item_id: string; component_id: string; return_qty: number }>(
      "SELECT id, request_item_id, component_id, return_qty FROM return_request_items WHERE return_request_id = ? AND tenant_id = ?",
      [retId, tenantCtx.tenantId],
    );
    const reqItemRows = await tdb.all<{ id: string; approved_qty: number; returned_qty: number; status: string }>(
      "SELECT id, approved_qty, returned_qty, status FROM request_items WHERE request_id = ? AND tenant_id = ?",
      [rr.original_request_id, tenantCtx.tenantId],
    );
    const reqItemMap = new Map(reqItemRows.map((ri) => [ri.id, ri]));
    for (const rri of rriRows) {
      const ri = reqItemMap.get(rri.request_item_id);
      if (ri) {
        const qty = Number(rri.return_qty ?? 0);
        const outstanding = Math.max(0, Number(ri.approved_qty ?? 0) - Number(ri.returned_qty ?? 0));
        if (!Number.isInteger(qty) || qty <= 0 || qty > outstanding) {
          throw new HttpError(400, "Return quantity exceeds remaining outstanding quantity.");
        }
      }
    }
    const condLower = String(options?.condition || rem || "").toLowerCase();
    const shouldRestock =
      options?.restock !== undefined
        ? options.restock
        : !(condLower.includes("damaged") || condLower.includes("lost") || condLower.includes("missing"));
    const nowIso = new Date().toISOString();
    const ch = await tdb.run(
      "UPDATE return_requests SET status = 'approved', faculty_remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND LOWER(COALESCE(status, 'pending')) = 'pending'",
      [rem, user.id, nowIso, nowIso, retId, tenantCtx.tenantId],
    );
    if (ch === 0) throw new HttpError(400, "Return request already processed.");

    const returnedDeltaByItem = new Map<string, number>();
    const atomicStmts: Array<{ sql: string; params: unknown[] }> = [];
    for (const rri of rriRows) {
      const qty = Number(rri.return_qty ?? 0);
      returnedDeltaByItem.set(rri.request_item_id, (returnedDeltaByItem.get(rri.request_item_id) ?? 0) + qty);
      atomicStmts.push(
        { sql: "UPDATE return_request_items SET approved_qty = ? WHERE id = ? AND tenant_id = ?", params: [qty, rri.id, tenantCtx.tenantId] },
        {
          sql: "UPDATE request_items SET returned_qty = returned_qty + ?, status = CASE WHEN returned_qty + ? >= approved_qty THEN 'returned' ELSE 'partially-returned' END, updated_at = ? WHERE id = ? AND tenant_id = ?",
          params: [qty, qty, nowIso, rri.request_item_id, tenantCtx.tenantId],
        },
      );
      if (shouldRestock) {
        atomicStmts.push({
          sql: "UPDATE components SET available_stock = MIN(total_stock, available_stock + ?), updated_at = ? WHERE id = ? AND tenant_id = ?",
          params: [qty, nowIso, rri.component_id, tenantCtx.tenantId],
        });
      }
    }

    const activeItems = reqItemRows.filter((ri) => String(ri.status || "").toLowerCase() !== "rejected");
    const totApp = activeItems.reduce((a, b) => a + Number(b.approved_qty ?? 0), 0);
    const totRet = activeItems.reduce(
      (a, b) => a + Number(b.returned_qty ?? 0) + (returnedDeltaByItem.get(b.id) ?? 0),
      0,
    );
    const nextParent = totApp > 0 && totRet >= totApp ? "returned" : totRet > 0 ? "partially-returned" : "approved";
    atomicStmts.push({
      sql: "UPDATE requests SET status = ?, returned_at = CASE WHEN ? = 'returned' THEN ? ELSE returned_at END, return_reviewed_by = ? WHERE id = ? AND tenant_id = ?",
      params: [nextParent, nextParent, nowIso, user.id, rr.original_request_id, tenantCtx.tenantId],
    });
    await tdb.batch(atomicStmts);

    const rrFull = await tdb
      .first<{ student_id: string; return_code: string }>(
        "SELECT student_id, return_code FROM return_requests WHERE id = ? AND tenant_id = ? LIMIT 1",
        [retId, tenantCtx.tenantId],
      )
      .catch(() => null);
    if (rrFull?.student_id) {
      const acceptedTotal = rriRows.reduce((s, r) => s + Number(r.return_qty ?? 0), 0);
      const remainingOut = Math.max(0, totApp - totRet);
      const isFullyCompleted = nextParent === "returned";
      const retCode = rrFull.return_code || retId;
      const msg = isFullyCompleted
        ? `Your component return (${retCode}) has been completed successfully.${shouldRestock ? " Inventory stock has been updated." : ""}`
        : remainingOut > 0
          ? `Your return (${retCode}) was partially accepted. Accepted: ${acceptedTotal} unit${acceptedTotal === 1 ? "" : "s"}. Remaining outstanding: ${remainingOut} unit${remainingOut === 1 ? "" : "s"}.`
          : `Your returned component (${retCode}) has been accepted. Accepted quantity: ${acceptedTotal}.`;
      await notifyUsers({
        tdb,
        env,
        tenantId: tenantCtx.tenantId,
        recipients: [{ userId: rrFull.student_id, link: `/student/returns?returnId=${encodeURIComponent(retId)}` }],
        title: isFullyCompleted ? "Return Completed" : remainingOut > 0 ? "Partial Return Accepted" : "Return Accepted",
        message: msg,
        type: "success",
        eventType: isFullyCompleted ? "return_completed" : remainingOut > 0 ? "return_partially_accepted" : "return_accepted",
        category: "return",
        defaultLink: `/student/returns?returnId=${encodeURIComponent(retId)}`,
        requestId: rr.original_request_id,
        returnId: retId,
        dedupKey: `ret_approve:${retId}`,
      });
    }

    return {
      id: retId,
      status: "approved",
      return_record_status: "approved",
      return_status: "completed",
      parent_status: nextParent,
      restocked: shouldRestock,
    };
  };

  if (path.startsWith("/api/return-requests/") && path.endsWith("/approve") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const retId = path.slice("/api/return-requests/".length, -"/approve".length);
    const body = (await request.json().catch(() => ({}))) as { remarks?: string; notes?: string; restock?: boolean; condition?: string };
    const rem = sanitizeText(body.remarks || body.notes || "Return approved & restocked", 500);
    const result = await approvePartialReturnById(retId, rem, { restock: body.restock, condition: body.condition });
    if (!result) throw new HttpError(404, "Return request not found.");
    return json(result, 200);
  }

  if (path.startsWith("/api/return-requests/") && path.endsWith("/reject") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const retId = path.slice("/api/return-requests/".length, -"/reject".length);
    const rr = await tdb.getById<{ id: string; original_request_id: string; status: string }>("return_requests", retId);
    if (!rr) throw new HttpError(404, "Return request not found.");
    if ((rr.status || "").toLowerCase() !== "pending") throw new HttpError(400, "Return request already processed.");
    const body = (await request.json().catch(() => ({}))) as { remarks?: string; reason?: string; notes?: string };
    const rem = sanitizeText(body.remarks || body.reason || body.notes || "Return request rejected", 500);
    const nowIso = new Date().toISOString();
    const ch = await tdb.run(
      "UPDATE return_requests SET status = 'rejected', faculty_remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND LOWER(COALESCE(status, 'pending')) = 'pending'",
      [rem, user.id, nowIso, nowIso, retId, tenantCtx.tenantId],
    );
    if (ch === 0) throw new HttpError(400, "Return request already processed.");
    const items = await tdb.all<{ returned_qty: number }>(
      "SELECT returned_qty FROM request_items WHERE request_id = ? AND tenant_id = ? AND status != 'rejected'",
      [rr.original_request_id, tenantCtx.tenantId],
    );
    const totRet = items.reduce((a, b) => a + Number(b.returned_qty ?? 0), 0);
    const nextParent = totRet > 0 ? "partially-returned" : "return-rejected";
    await tdb.run(
      "UPDATE requests SET status = ?, return_reviewed_by = ? WHERE id = ? AND tenant_id = ? AND LOWER(COALESCE(status, '')) IN ('return-pending', 'return-requested', 'return_requested')",
      [nextParent, user.id, rr.original_request_id, tenantCtx.tenantId],
    );
    const rrFull = await tdb
      .first<{ student_id: string; return_code: string }>(
        "SELECT student_id, return_code FROM return_requests WHERE id = ? AND tenant_id = ? LIMIT 1",
        [retId, tenantCtx.tenantId],
      )
      .catch(() => null);
    if (rrFull?.student_id) {
      await notifyUsers({
        tdb,
        env,
        tenantId: tenantCtx.tenantId,
        recipients: [{ userId: rrFull.student_id, link: `/student/returns?returnId=${encodeURIComponent(retId)}` }],
        title: "Return Request Rejected",
        message: `Your return request ${rrFull.return_code || retId} was rejected. Reason: ${rem || "Rejected during review"}.`,
        type: "error",
        eventType: "return_rejected",
        category: "return",
        defaultLink: `/student/returns?returnId=${encodeURIComponent(retId)}`,
        requestId: rr.original_request_id,
        returnId: retId,
        dedupKey: `ret_reject:${retId}`,
      });
    }
    return json({ id: retId, status: "rejected", return_record_status: "rejected", return_status: "rejected", parent_status: nextParent }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-request") && method === "POST") {
    const reqId = path.slice("/api/requests/".length, -"/return-request".length);
    const row = await tdb.getById<{ id: string; student_id: string; status: string; request_code?: string; component_id?: string; quantity?: number }>("requests", reqId);
    if (!row) throw new HttpError(404, "Request not found.");
    if (!isFacultyOrAdmin && row.student_id !== user.id) throw new HttpError(403, "Access denied.");
    if (!["approved", "overdue", "partially-returned", "return-rejected"].includes((row.status || "").toLowerCase())) {
      throw new HttpError(400, "Only approved requests can be requested for return.");
    }
    const existingReturn = await tdb
      .first<{ id: string; return_code: string; status: string }>(
        "SELECT id, return_code, status FROM return_requests WHERE tenant_id = ? AND original_request_id = ? AND LOWER(COALESCE(status, 'pending')) != 'rejected' LIMIT 1",
        [tenantCtx.tenantId, reqId],
      )
      .catch(() => null);
    if (existingReturn) {
      throw new HttpError(
        409,
        `A return request (${existingReturn.return_code}) has already been submitted for this original request.`,
      );
    }
    const body = (await request.json().catch(() => ({}))) as {
      condition?: string;
      description?: string;
      notes?: string;
      items?: Array<{ request_item_id?: string; component_id?: string; quantity?: number }>;
    };
    const nowIso = new Date().toISOString();
    if (Array.isArray(body.items) && body.items.length > 0) {
      let riRows = await tdb.all<{ id: string; component_id: string; approved_qty: number; returned_qty: number }>(
        "SELECT id, component_id, approved_qty, returned_qty FROM request_items WHERE request_id = ? AND tenant_id = ?",
        [reqId, tenantCtx.tenantId],
      );
      if (riRows.length === 0 && row.component_id) {
        const legacyQty = Math.max(1, Number(row.quantity ?? 1));
        const legacyRiId = `ri_${reqId}`;
        await tdb.run(
          "INSERT OR IGNORE INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)",
          [legacyRiId, tenantCtx.tenantId, reqId, row.component_id, legacyQty, legacyQty, (row.status || "approved").toLowerCase(), nowIso, nowIso],
        );
        riRows = await tdb.all<{ id: string; component_id: string; approved_qty: number; returned_qty: number }>(
          "SELECT id, component_id, approved_qty, returned_qty FROM request_items WHERE request_id = ? AND tenant_id = ?",
          [reqId, tenantCtx.tenantId],
        );
      }
      const byRi = new Map(riRows.map((x) => [x.id, x]));
      const byComp = new Map(riRows.map((x) => [x.component_id, x]));
      const validatedItems: Array<{ ri_id: string; component_id: string; qty: number }> = [];
      for (const it of body.items) {
        const ri = (it.request_item_id ? byRi.get(it.request_item_id) : undefined) || (it.component_id ? byComp.get(it.component_id) : undefined);
        if (!ri) throw new HttpError(400, "Component does not belong to this original request.");
        const q = Number(it.quantity ?? 0);
        const maxOut = Math.max(0, Number(ri.approved_qty) - Number(ri.returned_qty));
        if (!Number.isInteger(q) || q <= 0 || q > maxOut) {
          throw new HttpError(400, "Invalid return quantity.");
        }
        validatedItems.push({ ri_id: ri.id, component_id: ri.component_id, qty: q });
      }
      const retId = `ret_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const retCode = `RET-${Date.now().toString().slice(-4)}`;
      await tdb.run(
        "INSERT INTO return_requests (id, tenant_id, return_code, original_request_id, original_request_code, student_id, status, condition, student_remarks, faculty_remarks, submitted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, '', ?, ?, ?)",
        [retId, tenantCtx.tenantId, retCode, reqId, row.request_code || reqId, row.student_id, sanitizeText(body.condition || "Good Working Condition", 120), sanitizeText(body.description || body.notes || "", 500), nowIso, nowIso, nowIso],
      );
      for (const v of validatedItems) {
        await tdb.run(
          "INSERT INTO return_request_items (id, tenant_id, return_request_id, request_item_id, component_id, return_qty, approved_qty, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?)",
          [`rri_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, tenantCtx.tenantId, retId, v.ri_id, v.component_id, v.qty, nowIso],
        );
      }
      await tdb.run("UPDATE requests SET status = 'return-pending', return_requested_at = COALESCE(return_requested_at, ?) WHERE id = ? AND tenant_id = ?", [nowIso, reqId, tenantCtx.tenantId]);
      const stuProf = await tdb
        .getById<{ full_name?: string; department?: string }>("profiles", row.student_id)
        .catch(() => null);
      await notifyUsers({
        tdb,
        env,
        tenantId: tenantCtx.tenantId,
        recipients: [{ userId: row.student_id, link: `/student/returns?returnId=${encodeURIComponent(retId)}` }],
        title: "Return Request Submitted",
        message: `Your return request ${retCode} has been submitted and is awaiting inspection.`,
        type: "info",
        eventType: "return_submitted",
        category: "return",
        defaultLink: `/student/returns?returnId=${encodeURIComponent(retId)}`,
        requestId: reqId,
        returnId: retId,
        dedupKey: `ret_submit:${retId}`,
      });
      const staffRecs = await getStaffRecipientsForDepartment(tdb, tenantCtx.tenantId, stuProf?.department);
      if (staffRecs.length > 0) {
        await notifyUsers({
          tdb,
          env,
          tenantId: tenantCtx.tenantId,
          recipients: staffRecs.map((s) => ({
            userId: s.id,
            link: s.role === "admin" ? "/admin/return-approvals" : "/faculty/return-approvals",
          })),
          title: "Return Awaiting Inspection",
          message: `${stuProf?.full_name || "A student"} submitted return ${retCode} for ${row.request_code || reqId}.`,
          type: "info",
          eventType: "return_awaiting_inspection",
          category: "return",
          defaultLink: "/faculty/return-approvals",
          requestId: reqId,
          returnId: retId,
          dedupKey: `ret_staff:${retId}`,
        });
      }
      return json({ id: retId, return_code: retCode, original_request_id: reqId, original_request_code: row.request_code || reqId, status: "return-pending", return_status: "pending" }, 200);
    }

    const cond = sanitizeText(body.condition || "Good Working Condition", 120);
    const desc = sanitizeText(body.description || body.notes || "", 500);
    const note = desc ? `Condition reported by student: ${cond} | Description: ${desc}` : `Condition reported by student: ${cond}`;
    const ch = await tdb.run(
      "UPDATE requests SET status = 'return-requested', return_requested_at = ?, reject_reason = ?, return_reviewed_by = NULL, returned_at = NULL WHERE id = ? AND tenant_id = ? AND status IN ('approved', 'overdue', 'return-rejected')",
      [nowIso, note, reqId, tenantCtx.tenantId],
    );
    if (ch === 0) throw new HttpError(400, "Could not update request status to return-requested.");
    return json({ id: reqId, status: "return-requested", return_requested_at: nowIso }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-approve") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqId = path.slice("/api/requests/".length, -"/return-approve".length);
    const row = await tdb.getById<{ id: string; status: string; reject_reason?: string }>("requests", reqId);
    if (!row) throw new HttpError(404, "Request not found.");
    if (!["return-requested", "return_requested"].includes((row.status || "").toLowerCase())) {
      throw new HttpError(400, "Only pending return requests can be approved.");
    }
    const body = (await request.json().catch(() => ({}))) as { remarks?: string; notes?: string };
    const rem = sanitizeText(body.remarks || body.notes || "Return approved for physical inspection", 500);
    const base = row.reject_reason ? `${row.reject_reason} | Remarks: ${rem}` : `Remarks: ${rem}`;
    await tdb.run(
      "UPDATE requests SET status = 'return-approved', return_reviewed_by = ?, reject_reason = ? WHERE id = ? AND tenant_id = ? AND status IN ('return-requested', 'return_requested')",
      [user.id, base, reqId, tenantCtx.tenantId],
    );
    return json({ id: reqId, status: "return-approved" }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-reject") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqId = path.slice("/api/requests/".length, -"/return-reject".length);
    const row = await tdb.getById<{ id: string; status: string; reject_reason?: string }>("requests", reqId);
    if (!row) throw new HttpError(404, "Request not found.");
    if (!["return-requested", "return_requested", "return-approved"].includes((row.status || "").toLowerCase())) {
      throw new HttpError(400, "Only pending or approved return requests can be rejected.");
    }
    const body = (await request.json().catch(() => ({}))) as { remarks?: string; reason?: string; notes?: string };
    const rem = sanitizeText(body.remarks || body.reason || body.notes || "Return request rejected during review", 500);
    const base = row.reject_reason ? `${row.reject_reason} | Remarks: ${rem}` : `Remarks: ${rem}`;
    await tdb.run(
      "UPDATE requests SET status = 'return-rejected', return_reviewed_by = ?, reject_reason = ? WHERE id = ? AND tenant_id = ? AND status IN ('return-requested', 'return_requested', 'return-approved')",
      [user.id, base, reqId, tenantCtx.tenantId],
    );
    return json({ id: reqId, status: "return-rejected" }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-process") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqId = path.slice("/api/requests/".length, -"/return-process".length);
    const row = await tdb.getById<{ id: string; component_id: string; quantity: number; status: string; reject_reason?: string }>("requests", reqId);
    if (!row) {
      const body = (await request.json().catch(() => ({}))) as { remarks?: string; condition?: string };
      const rem = sanitizeText([body.condition ? `Condition: ${body.condition}` : "", body.remarks || "Return approved & restocked"].filter(Boolean).join(" | "), 500);
      const partialRes = await approvePartialReturnById(reqId, rem);
      if (partialRes) return json(partialRes, 200);
      throw new HttpError(404, "Request not found.");
    }
    const st = (row.status || "").toLowerCase();
    if (st === "returned") throw new HttpError(400, "Return already processed or invalid request status.");
    if (!["approved", "overdue", "return-requested", "return_requested", "return-approved"].includes(st)) {
      throw new HttpError(400, "Return already processed or invalid request status: only active loans can be returned.");
    }
    const nowIso = new Date().toISOString();
    const ch = await tdb.run(
      "UPDATE requests SET status = 'returned', returned_at = ?, return_reviewed_by = ? WHERE id = ? AND tenant_id = ? AND status IN ('approved', 'overdue', 'return-requested', 'return_requested', 'return-approved')",
      [nowIso, user.id, reqId, tenantCtx.tenantId],
    );
    if (ch === 0) throw new HttpError(400, "Return already processed or invalid request status.");
    await tdb.run(
      "UPDATE components SET available_stock = MIN(total_stock, available_stock + ?), updated_at = ? WHERE id = ? AND tenant_id = ?",
      [row.quantity, nowIso, row.component_id, tenantCtx.tenantId],
    );
    return json({ id: reqId, status: "returned" }, 200);
  }

  if (path.startsWith("/api/purchase-orders/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const poId = path.slice("/api/purchase-orders/".length);
    const po = await tdb.getById<{ id: string; po_number?: string; component_id?: string; component_name?: string; component_category?: string; quantity?: number; supplier_name?: string; unit_cost?: number; status?: string; purchased_at?: string }>(
      "purchase_orders",
      poId,
    );
    if (!po) throw new HttpError(404, "Purchase order not found.");

    const body = (await request.json()) as { po_number?: string; purchased_at?: string; status?: string; supplier_name?: string; quantity?: number; unit_cost?: number };
    const newQty = body.quantity !== undefined ? Number(body.quantity) : Number(po.quantity ?? 1);
    const newUnitCost = body.unit_cost !== undefined ? Number(body.unit_cost) : Number(po.unit_cost ?? 0);
    if (!Number.isInteger(newQty) || newQty <= 0) throw new HttpError(400, "Quantity must be a positive integer.");
    if (!Number.isFinite(newUnitCost) || newUnitCost < 0) throw new HttpError(400, "Unit cost cannot be negative.");
    const nextSupplier = body.supplier_name !== undefined ? sanitizeText(body.supplier_name, 120) : null;
    if (body.supplier_name !== undefined && !nextSupplier) throw new HttpError(400, "Supplier name cannot be empty.");
    const nextPoNumber = body.po_number !== undefined ? sanitizeText(body.po_number, 64) : null;
    if (body.po_number !== undefined && !nextPoNumber) throw new HttpError(400, "PO number cannot be empty.");
    const qtyDiff = newQty - Number(po.quantity ?? 0);
    const newTotalCost = newQty * newUnitCost;
    const nowIso = new Date().toISOString();

    const batchStmts: Array<{ sql: string; params: unknown[] }> = [];
    if (po.component_id && qtyDiff !== 0) {
      const comp = await tdb.getById<{ id: string; name?: string; category?: string; location?: string; image_url?: string; total_stock: number; available_stock: number }>("components", po.component_id);
      if (comp) {
        const borrowedUnits = Number(comp.total_stock) - Number(comp.available_stock);
        if (Number(comp.total_stock) + qtyDiff < borrowedUnits || Number(comp.available_stock) + qtyDiff < 0) {
          throw new HttpError(400, "Cannot reduce purchase order quantity: components are currently borrowed or available stock is insufficient.");
        }
        batchStmts.push({
          sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND total_stock + ? >= 0 AND available_stock + ? >= 0",
          params: [qtyDiff, qtyDiff, nowIso, po.component_id, tenantCtx.tenantId, qtyDiff, qtyDiff],
        });
        if (qtyDiff > 0) {
          await ensureStockEntriesTable(db);
          const se = buildStockEntryInsertStmt({
            tenantId: tenantCtx.tenantId,
            transactionId: `po:${nextPoNumber || po.po_number || poId}`,
            componentId: comp.id,
            componentName: String(comp.name || po.component_name || "Component"),
            componentCategory: String(comp.category || po.component_category || "General"),
            componentImageUrl: String(comp.image_url || ""),
            entryType: "purchase",
            quantityEntered: qtyDiff,
            previousStock: Number(comp.total_stock),
            updatedStock: Number(comp.total_stock) + qtyDiff,
            supplierName: nextSupplier || String(po.supplier_name || ""),
            purchaseOrderId: poId,
            purchaseReference: String(nextPoNumber || po.po_number || poId),
            invoiceNumber: String(nextPoNumber || po.po_number || ""),
            purchaseDate: String(body.purchased_at || po.purchased_at || nowIso),
            enteredBy: user.id,
            enteredByName: user.full_name,
            enteredByRole: user.role,
            unitCost: newUnitCost,
            totalCost: qtyDiff * newUnitCost,
            location: String(comp.location || ""),
            remarks: "Purchase order quantity increase",
            createdAt: nowIso,
          });
          batchStmts.push({ sql: se.sql, params: se.params });
        }
      }
    }

    batchStmts.push({
      sql: "UPDATE purchase_orders SET po_number = COALESCE(?, po_number), purchased_at = COALESCE(?, purchased_at), status = COALESCE(?, status), supplier_name = COALESCE(?, supplier_name), quantity = ?, unit_cost = ?, total_cost = ? WHERE id = ? AND tenant_id = ?",
      params: [
        nextPoNumber,
        body.purchased_at ? sanitizeText(body.purchased_at, 64) : null,
        body.status ? sanitizeText(body.status, 32) : null,
        nextSupplier,
        newQty,
        newUnitCost,
        newTotalCost,
        poId,
        tenantCtx.tenantId,
      ],
    });
    await tdb.batch(batchStmts);
    await tdb.run(
      "INSERT INTO audit_logs (id, tenant_id, actor_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, 'po.update', 'purchase_order', ?, ?, ?)",
      [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, tenantCtx.tenantId, user.id, poId, JSON.stringify({ qtyDiff, newQty, newUnitCost }), nowIso],
    );
    const updated = await tdb.getById<Record<string, unknown>>("purchase_orders", poId);
    return json({ ...(updated ?? { id: poId }), updated: true }, 200);
  }

  if (path.startsWith("/api/purchase-orders/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const poId = path.slice("/api/purchase-orders/".length);
    const po = await tdb.getById<{ id: string; po_number?: string; component_id?: string; quantity?: number }>("purchase_orders", poId);
    if (!po) throw new HttpError(404, "Purchase order not found.");
    const qty = Number(po.quantity ?? 0);
    const nowIso = new Date().toISOString();
    const batchStmts: Array<{ sql: string; params: unknown[] }> = [];
    if (po.component_id && qty > 0) {
      const comp = await tdb.getById<{ id: string; total_stock: number; available_stock: number }>("components", po.component_id);
      if (comp) {
        const borrowedUnits = Number(comp.total_stock) - Number(comp.available_stock);
        if (Number(comp.total_stock) - qty < borrowedUnits || Number(comp.available_stock) - qty < 0) {
          throw new HttpError(400, "Cannot delete purchase order: components are currently borrowed or stock is insufficient.");
        }
        batchStmts.push({
          sql: "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND total_stock >= ? AND available_stock >= ?",
          params: [qty, qty, nowIso, po.component_id, tenantCtx.tenantId, qty, qty],
        });
      }
    }
    batchStmts.push({
      sql: "DELETE FROM purchase_orders WHERE id = ? AND tenant_id = ?",
      params: [poId, tenantCtx.tenantId],
    });
    await tdb.batch(batchStmts);
    await tdb.run(
      "INSERT INTO audit_logs (id, tenant_id, actor_id, action, entity_type, entity_id, details_json, created_at) VALUES (?, ?, ?, 'po.delete', 'purchase_order', ?, ?, ?)",
      [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, tenantCtx.tenantId, user.id, poId, JSON.stringify({ po_number: po.po_number, reversed_qty: qty }), nowIso],
    );
    return json({ id: poId, deleted: true }, 200);
  }

  if (path === "/api/system-settings" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const key = `lab_settings:${tenantCtx.tenantId}`;
    const row = await db.prepare("SELECT value_json, updated_at FROM platform_settings WHERE key = ? LIMIT 1").bind(key).first<{ value_json?: string; updated_at?: string }>();
    const defaults = { max_borrow_days: 14, max_items_per_student: 3, auto_approve_consumables: true, email_alerts: true };
    if (row?.value_json) {
      try {
        const parsed = JSON.parse(row.value_json) as Record<string, unknown>;
        return json({
          max_borrow_days: Number(parsed.max_borrow_days ?? defaults.max_borrow_days),
          max_items_per_student: Number(parsed.max_items_per_student ?? defaults.max_items_per_student),
          auto_approve_consumables: Boolean(parsed.auto_approve_consumables ?? defaults.auto_approve_consumables),
          email_alerts: Boolean(parsed.email_alerts ?? defaults.email_alerts),
          tenant_id: tenantCtx.tenantId,
          updated_at: row.updated_at ?? null,
        }, 200);
      } catch {
        // Fallback to defaults if JSON is malformed
      }
    }
    return json({ ...defaults, tenant_id: tenantCtx.tenantId, updated_at: row?.updated_at ?? null }, 200);
  }

  if (path === "/api/system-settings" && method === "PUT") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const body = (await request.json()) as {
      max_borrow_days?: number;
      max_items_per_student?: number;
      auto_approve_consumables?: boolean;
      email_alerts?: boolean;
    };
    const maxDays = Number(body.max_borrow_days ?? 14);
    const maxItems = Number(body.max_items_per_student ?? 3);
    if (!Number.isInteger(maxDays) || maxDays < 1 || maxDays > 365) throw new HttpError(400, "max_borrow_days must be between 1 and 365.");
    if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 50) throw new HttpError(400, "max_items_per_student must be between 1 and 50.");
    const payload = {
      max_borrow_days: maxDays,
      max_items_per_student: maxItems,
      auto_approve_consumables: Boolean(body.auto_approve_consumables ?? true),
      email_alerts: Boolean(body.email_alerts ?? true),
    };
    const nowIso = new Date().toISOString();
    await db.prepare("INSERT OR REPLACE INTO platform_settings (key, value_json, updated_at) VALUES (?, ?, ?)")
      .bind(`lab_settings:${tenantCtx.tenantId}`, JSON.stringify(payload), nowIso)
      .run();
    return json({ ...payload, tenant_id: tenantCtx.tenantId, updated_at: nowIso }, 200);
  }

  if (path === "/api/departments" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqUrl = new URL(request.url);
    const search = (reqUrl.searchParams.get("search") || "").trim().toLowerCase();
    const activeOnly = reqUrl.searchParams.get("active_only") === "true";
    let sql = "SELECT * FROM departments WHERE tenant_id = ?";
    const params: unknown[] = [tenantCtx.tenantId];
    if (activeOnly) sql += " AND is_active = 1";
    if (search) {
      sql += " AND normalized_name LIKE ?";
      params.push(`%${search}%`);
    }
    sql += " ORDER BY name ASC";
    const [depts, stuCounts] = await Promise.all([
      tdb.all<Record<string, unknown>>(sql, params),
      tdb.all<{ department_id?: string; dept_norm: string; cnt: number }>(
        "SELECT department_id, LOWER(TRIM(COALESCE(department, ''))) AS dept_norm, COUNT(*) AS cnt FROM profiles WHERE tenant_id = ? AND role = 'student' GROUP BY department_id, LOWER(TRIM(COALESCE(department, '')))",
        [tenantCtx.tenantId],
      ),
    ]);
    return json(
      depts.map((d) => {
        const did = String(d.id || "");
        const dnorm = String(d.normalized_name || "").trim().toLowerCase();
        const studentCount = stuCounts
          .filter((s) => (s.department_id && s.department_id === did) || (!s.department_id && s.dept_norm === dnorm))
          .reduce((acc, s) => acc + Number(s.cnt ?? 0), 0);
        return { ...d, is_active: Boolean(d.is_active ?? 1), student_count: studentCount };
      }),
      200,
    );
  }

  if (path === "/api/departments" && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const body = (await request.json()) as { name?: string };
    const name = String(body.name || "").trim();
    if (name.length < 2) throw new HttpError(400, "Department name must be at least 2 characters.");
    const norm = name.toLowerCase();
    const dup = await tdb.first<{ id: string }>(
      "SELECT id FROM departments WHERE tenant_id = ? AND normalized_name = ? LIMIT 1",
      [tenantCtx.tenantId, norm],
    );
    if (dup) throw new HttpError(409, "Department already exists.");
    const deptId = `dept-${crypto.randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    await tdb.run(
      "INSERT INTO departments (id, tenant_id, name, normalized_name, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
      [deptId, tenantCtx.tenantId, name, norm, nowIso, nowIso, user.id, user.id],
    );
    return json({ id: deptId, name, normalized_name: norm, is_active: true, student_count: 0, created_at: nowIso, updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/departments/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const deptId = path.slice("/api/departments/".length);
    const cur = await tdb.first<Record<string, unknown>>(
      "SELECT * FROM departments WHERE id = ? AND tenant_id = ? LIMIT 1",
      [deptId, tenantCtx.tenantId],
    );
    if (!cur) throw new HttpError(404, "Department not found.");
    const body = (await request.json()) as { name?: string; is_active?: boolean };
    const oldNorm = String(cur.normalized_name || "");
    const newName = String(body.name !== undefined ? body.name : cur.name).trim();
    if (newName.length < 2) throw new HttpError(400, "Department name must be at least 2 characters.");
    const newNorm = newName.toLowerCase();
    if (newNorm !== oldNorm) {
      const dup = await tdb.first<{ id: string }>(
        "SELECT id FROM departments WHERE tenant_id = ? AND normalized_name = ? AND id != ? LIMIT 1",
        [tenantCtx.tenantId, newNorm, deptId],
      );
      if (dup) throw new HttpError(409, "Another department with this name already exists.");
    }
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(cur.is_active ?? 1);
    const nowIso = new Date().toISOString();
    await tdb.run(
      "UPDATE departments SET name = ?, normalized_name = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ? AND tenant_id = ?",
      [newName, newNorm, isActive, nowIso, user.id, deptId, tenantCtx.tenantId],
    );
    if (newName !== String(cur.name)) {
      await tdb.batch([
        {
          sql: "UPDATE profiles SET department = ?, department_id = ?, updated_at = ? WHERE tenant_id = ? AND department_id = ?",
          params: [newName, deptId, nowIso, tenantCtx.tenantId, deptId],
        },
        {
          sql: "UPDATE profiles SET department = ?, department_id = ?, updated_at = ? WHERE tenant_id = ? AND department_id IS NULL AND LOWER(TRIM(department)) = ?",
          params: [newName, deptId, nowIso, tenantCtx.tenantId, oldNorm],
        },
      ]);
    }
    return json({ id: deptId, name: newName, normalized_name: newNorm, is_active: Boolean(isActive), updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/departments/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const deptId = path.slice("/api/departments/".length);
    const cur = await tdb.first<{ normalized_name: string }>(
      "SELECT normalized_name FROM departments WHERE id = ? AND tenant_id = ? LIMIT 1",
      [deptId, tenantCtx.tenantId],
    );
    if (!cur) throw new HttpError(404, "Department not found.");
    const [refById, refByName] = await Promise.all([
      tdb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE tenant_id = ? AND department_id = ? LIMIT 1",
        [tenantCtx.tenantId, deptId],
      ),
      tdb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE tenant_id = ? AND LOWER(TRIM(department)) = ? LIMIT 1",
        [tenantCtx.tenantId, cur.normalized_name],
      ),
    ]);
    const ref = refById || refByName;
    if (ref) throw new HttpError(400, "Cannot delete department: existing user records reference it. Deactivate it instead.");
    await tdb.run("DELETE FROM departments WHERE id = ? AND tenant_id = ?", [deptId, tenantCtx.tenantId]);
    return json({ id: deptId, deleted: true }, 200);
  }

  if (path === "/api/academic-years" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const activeOnly = new URL(request.url).searchParams.get("active_only") === "true";
    const sql = `SELECT * FROM academic_years WHERE tenant_id = ?${activeOnly ? " AND is_active = 1" : ""} ORDER BY display_order ASC, name ASC`;
    const [years, stuCounts] = await Promise.all([
      tdb.all<Record<string, unknown>>(sql, [tenantCtx.tenantId]),
      tdb.all<{ academic_year_id?: string; yr_norm: string; cnt: number }>(
        "SELECT academic_year_id, LOWER(TRIM(COALESCE(year_of_study, ''))) AS yr_norm, COUNT(*) AS cnt FROM profiles WHERE tenant_id = ? AND role = 'student' GROUP BY academic_year_id, LOWER(TRIM(COALESCE(year_of_study, '')))",
        [tenantCtx.tenantId],
      ),
    ]);
    return json(
      years.map((y) => {
        const yid = String(y.id || "");
        const ynorm = String(y.normalized_name || "").trim().toLowerCase();
        const studentCount = stuCounts
          .filter((s) => (s.academic_year_id && s.academic_year_id === yid) || (!s.academic_year_id && s.yr_norm === ynorm))
          .reduce((acc, s) => acc + Number(s.cnt ?? 0), 0);
        return { ...y, is_active: Boolean(y.is_active ?? 1), student_count: studentCount };
      }),
      200,
    );
  }

  if (path === "/api/academic-years" && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const body = (await request.json()) as { name?: string; display_order?: number };
    const name = String(body.name || "").trim();
    if (name.length < 2) throw new HttpError(400, "Academic year name must be at least 2 characters.");
    const norm = name.toLowerCase();
    const dup = await tdb.first<{ id: string }>(
      "SELECT id FROM academic_years WHERE tenant_id = ? AND normalized_name = ? LIMIT 1",
      [tenantCtx.tenantId, norm],
    );
    if (dup) throw new HttpError(409, "Academic year already exists.");
    let displayOrder = Number(body.display_order || 0);
    if (!Number.isInteger(displayOrder) || displayOrder <= 0) {
      const mx = await tdb.first<{ mx: number }>("SELECT COALESCE(MAX(display_order), 0) AS mx FROM academic_years WHERE tenant_id = ?", [tenantCtx.tenantId]);
      displayOrder = Number(mx?.mx || 0) + 1;
    }
    const yrId = `yr-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    await tdb.run(
      "INSERT INTO academic_years (id, tenant_id, name, normalized_name, display_order, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)",
      [yrId, tenantCtx.tenantId, name, norm, displayOrder, nowIso, nowIso, user.id, user.id],
    );
    return json({ id: yrId, name, normalized_name: norm, display_order: displayOrder, is_active: true, student_count: 0, created_at: nowIso, updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/academic-years/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const yearId = path.slice("/api/academic-years/".length);
    const cur = await tdb.first<Record<string, unknown>>(
      "SELECT * FROM academic_years WHERE id = ? AND tenant_id = ? LIMIT 1",
      [yearId, tenantCtx.tenantId],
    );
    if (!cur) throw new HttpError(404, "Academic year not found.");
    const body = (await request.json()) as { name?: string; display_order?: number; is_active?: boolean };
    const oldNorm = String(cur.normalized_name || "");
    const newName = String(body.name !== undefined ? body.name : cur.name).trim();
    if (newName.length < 2) throw new HttpError(400, "Academic year name must be at least 2 characters.");
    const newNorm = newName.toLowerCase();
    if (newNorm !== oldNorm) {
      const dup = await tdb.first<{ id: string }>(
        "SELECT id FROM academic_years WHERE tenant_id = ? AND normalized_name = ? AND id != ? LIMIT 1",
        [tenantCtx.tenantId, newNorm, yearId],
      );
      if (dup) throw new HttpError(409, "Another academic year with this name already exists.");
    }
    const displayOrder = body.display_order !== undefined ? Number(body.display_order) : Number(cur.display_order ?? 0);
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(cur.is_active ?? 1);
    const nowIso = new Date().toISOString();
    await tdb.run(
      "UPDATE academic_years SET name = ?, normalized_name = ?, display_order = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ? AND tenant_id = ?",
      [newName, newNorm, displayOrder, isActive, nowIso, user.id, yearId, tenantCtx.tenantId],
    );
    if (newName !== String(cur.name)) {
      await tdb.batch([
        {
          sql: "UPDATE profiles SET year_of_study = ?, academic_year_id = ?, updated_at = ? WHERE tenant_id = ? AND academic_year_id = ?",
          params: [newName, yearId, nowIso, tenantCtx.tenantId, yearId],
        },
        {
          sql: "UPDATE profiles SET year_of_study = ?, academic_year_id = ?, updated_at = ? WHERE tenant_id = ? AND academic_year_id IS NULL AND LOWER(TRIM(year_of_study)) = ?",
          params: [newName, yearId, nowIso, tenantCtx.tenantId, oldNorm],
        },
      ]);
    }
    return json({ id: yearId, name: newName, normalized_name: newNorm, display_order: displayOrder, is_active: Boolean(isActive), updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/academic-years/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const yearId = path.slice("/api/academic-years/".length);
    const cur = await tdb.first<{ normalized_name: string }>(
      "SELECT normalized_name FROM academic_years WHERE id = ? AND tenant_id = ? LIMIT 1",
      [yearId, tenantCtx.tenantId],
    );
    if (!cur) throw new HttpError(404, "Academic year not found.");
    const [refById, refByName] = await Promise.all([
      tdb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE tenant_id = ? AND academic_year_id = ? LIMIT 1",
        [tenantCtx.tenantId, yearId],
      ),
      tdb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE tenant_id = ? AND LOWER(TRIM(year_of_study)) = ? LIMIT 1",
        [tenantCtx.tenantId, cur.normalized_name],
      ),
    ]);
    const ref = refById || refByName;
    if (ref) throw new HttpError(400, "Cannot delete academic year: existing student records reference it. Deactivate it instead.");
    await tdb.run("DELETE FROM academic_years WHERE id = ? AND tenant_id = ?", [yearId, tenantCtx.tenantId]);
    return json({ id: yearId, deleted: true }, 200);
  }

  if (path === "/api/batches" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const u = new URL(request.url);
    const activeOnly = u.searchParams.get("active_only") === "true";
    const deptFilter = u.searchParams.get("department_id")?.trim() || "";
    const whereParts = ["tenant_id = ?"];
    const params: unknown[] = [tenantCtx.tenantId];
    if (activeOnly) whereParts.push("is_active = 1");
    if (deptFilter) {
      whereParts.push("(department_id = ? OR department_id IS NULL)");
      params.push(deptFilter);
    }
    const sql = `SELECT * FROM batches WHERE ${whereParts.join(" AND ")} ORDER BY start_year DESC, end_year DESC, name ASC`;
    const [batches, stuCounts] = await Promise.all([
      tdb.all<Record<string, unknown>>(sql, params),
      tdb.all<{ batch_id?: string; cnt: number }>(
        "SELECT batch_id, COUNT(*) AS cnt FROM profiles WHERE tenant_id = ? AND role = 'student' AND batch_id IS NOT NULL GROUP BY batch_id",
        [tenantCtx.tenantId],
      ),
    ]);
    const countMap = new Map(stuCounts.map((s) => [String(s.batch_id || ""), Number(s.cnt ?? 0)]));
    return json(
      batches.map((b) => ({
        ...b,
        is_active: Boolean(b.is_active ?? 1),
        student_count: countMap.get(String(b.id || "")) ?? 0,
      })),
      200,
    );
  }

  if (path.startsWith("/api/batches/") && path.endsWith("/details") && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const batchId = path.slice("/api/batches/".length, -"/details".length);
    const batch = await tdb.first<Record<string, unknown>>(
      "SELECT * FROM batches WHERE id = ? AND tenant_id = ? LIMIT 1",
      [batchId, tenantCtx.tenantId],
    );
    if (!batch) throw new HttpError(404, "Batch not found.");
    const distRows = await tdb.all<{ department_name: string | null; cnt: number }>(
      `SELECT COALESCE(NULLIF(TRIM(department), ''), 'Unassigned') AS department_name, COUNT(*) AS cnt
       FROM profiles
       WHERE tenant_id = ? AND role = 'student' AND batch_id = ?
       GROUP BY COALESCE(NULLIF(TRIM(department), ''), 'Unassigned')
       ORDER BY cnt DESC, department_name ASC`,
      [tenantCtx.tenantId, batchId],
    );
    const departmentDistribution = distRows.map((r) => ({
      department_name: String(r.department_name || "Unassigned"),
      total_students: Number(r.cnt ?? 0),
    }));
    const totalStudents = departmentDistribution.reduce((sum, r) => sum + r.total_students, 0);
    return json(
      {
        batch: { ...batch, is_active: Boolean(batch.is_active ?? 1) },
        department_distribution: departmentDistribution,
        total_students: totalStudents,
      },
      200,
    );
  }

  if (path === "/api/batches" && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const body = (await request.json()) as {
      start_year?: number;
      end_year?: number;
      department_id?: string | null;
      is_active?: boolean;
    };
    const startYear = Number(body.start_year);
    const endYear = Number(body.end_year);
    if (!Number.isInteger(startYear) || !Number.isInteger(endYear) || startYear < 1990 || endYear > 2100) {
      throw new HttpError(400, "Batch start and end years must be valid years (1990–2100).");
    }
    if (endYear <= startYear || endYear - startYear > 10) {
      throw new HttpError(400, "Ending year must be greater than starting year (max 10-year span).");
    }
    let deptId: string | null = null;
    let deptName: string | null = null;
    if (body.department_id && String(body.department_id).trim()) {
      deptId = sanitizeText(String(body.department_id), 120);
      const deptRow = await tdb.first<{ id: string; name: string }>(
        "SELECT id, name FROM departments WHERE id = ? AND tenant_id = ? LIMIT 1",
        [deptId, tenantCtx.tenantId],
      );
      if (!deptRow) throw new HttpError(400, "Invalid department ID.");
      deptName = deptRow.name;
    }
    const name = `${startYear}–${endYear}`;
    const norm = name.toLowerCase();
    const dup = await tdb.first<{ id: string }>(
      "SELECT id FROM batches WHERE tenant_id = ? AND start_year = ? AND end_year = ? AND COALESCE(department_id, '') = ? LIMIT 1",
      [tenantCtx.tenantId, startYear, endYear, deptId || ""],
    );
    if (dup) throw new HttpError(409, "Batch already exists for this year range and department.");
    const batchId = `batch-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const isActive = body.is_active === false ? 0 : 1;
    await tdb.run(
      "INSERT INTO batches (id, tenant_id, start_year, end_year, name, normalized_name, department_id, department_name, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [batchId, tenantCtx.tenantId, startYear, endYear, name, norm, deptId, deptName, isActive, nowIso, nowIso, user.id, user.id],
    );
    return json(
      {
        id: batchId,
        start_year: startYear,
        end_year: endYear,
        name,
        normalized_name: norm,
        department_id: deptId,
        department_name: deptName,
        is_active: Boolean(isActive),
        student_count: 0,
        created_at: nowIso,
        updated_at: nowIso,
      },
      200,
    );
  }

  if (path.startsWith("/api/batches/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const batchId = path.slice("/api/batches/".length);
    const cur = await tdb.first<Record<string, unknown>>(
      "SELECT * FROM batches WHERE id = ? AND tenant_id = ? LIMIT 1",
      [batchId, tenantCtx.tenantId],
    );
    if (!cur) throw new HttpError(404, "Batch not found.");
    const body = (await request.json()) as {
      start_year?: number;
      end_year?: number;
      department_id?: string | null;
      is_active?: boolean;
    };
    const startYear = body.start_year !== undefined ? Number(body.start_year) : Number(cur.start_year);
    const endYear = body.end_year !== undefined ? Number(body.end_year) : Number(cur.end_year);
    if (!Number.isInteger(startYear) || !Number.isInteger(endYear) || startYear < 1990 || endYear > 2100) {
      throw new HttpError(400, "Batch start and end years must be valid years (1990–2100).");
    }
    if (endYear <= startYear || endYear - startYear > 10) {
      throw new HttpError(400, "Ending year must be greater than starting year (max 10-year span).");
    }
    let deptId: string | null = cur.department_id ? String(cur.department_id) : null;
    let deptName: string | null = cur.department_name ? String(cur.department_name) : null;
    if (body.department_id !== undefined) {
      if (body.department_id && String(body.department_id).trim()) {
        deptId = sanitizeText(String(body.department_id), 120);
        const deptRow = await tdb.first<{ id: string; name: string }>(
          "SELECT id, name FROM departments WHERE id = ? AND tenant_id = ? LIMIT 1",
          [deptId, tenantCtx.tenantId],
        );
        if (!deptRow) throw new HttpError(400, "Invalid department ID.");
        deptName = deptRow.name;
      } else {
        deptId = null;
        deptName = null;
      }
    }
    const name = `${startYear}–${endYear}`;
    const norm = name.toLowerCase();
    const dup = await tdb.first<{ id: string }>(
      "SELECT id FROM batches WHERE tenant_id = ? AND start_year = ? AND end_year = ? AND COALESCE(department_id, '') = ? AND id != ? LIMIT 1",
      [tenantCtx.tenantId, startYear, endYear, deptId || "", batchId],
    );
    if (dup) throw new HttpError(409, "Another batch with this year range and department already exists.");
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(cur.is_active ?? 1);
    const nowIso = new Date().toISOString();
    await tdb.run(
      "UPDATE batches SET start_year = ?, end_year = ?, name = ?, normalized_name = ?, department_id = ?, department_name = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ? AND tenant_id = ?",
      [startYear, endYear, name, norm, deptId, deptName, isActive, nowIso, user.id, batchId, tenantCtx.tenantId],
    );
    if (name !== String(cur.name)) {
      await tdb.run(
        "UPDATE profiles SET batch_name = ?, updated_at = ? WHERE tenant_id = ? AND batch_id = ?",
        [name, nowIso, tenantCtx.tenantId, batchId],
      );
    }
    return json(
      {
        id: batchId,
        start_year: startYear,
        end_year: endYear,
        name,
        normalized_name: norm,
        department_id: deptId,
        department_name: deptName,
        is_active: Boolean(isActive),
        updated_at: nowIso,
      },
      200,
    );
  }

  if (path.startsWith("/api/batches/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const batchId = path.slice("/api/batches/".length);
    const cur = await tdb.first<{ id: string }>(
      "SELECT id FROM batches WHERE id = ? AND tenant_id = ? LIMIT 1",
      [batchId, tenantCtx.tenantId],
    );
    if (!cur) throw new HttpError(404, "Batch not found.");
    const ref = await tdb.first<{ id: string }>(
      "SELECT id FROM profiles WHERE tenant_id = ? AND batch_id = ? LIMIT 1",
      [tenantCtx.tenantId, batchId],
    );
    if (ref) throw new HttpError(400, "Cannot delete batch: existing student records reference it. Deactivate it instead.");
    await tdb.run("DELETE FROM batches WHERE id = ? AND tenant_id = ?", [batchId, tenantCtx.tenantId]);
    return json({ id: batchId, deleted: true }, 200);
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
      `EI HUB - ${data.normalizedType}`,
      `Tenant: ${tenantCtx.slug} | Range: ${fromDate || "Start"} to ${toDate || "Now"}`,
      isTx ? ["ID", "Code", "Status", "Qty", "Created"] : ["ID", "Name", "Category", "Total", "Available"],
      isTx
        ? data.requests.map((r) => [r.id, r.request_code, r.status, String(r.quantity), r.created_at.slice(0, 10)])
        : data.components.map((c) => [c.id, c.name, c.category, String(c.total_stock), String(c.available_stock)]),
    );
    return new Response(pdfBytes.buffer as ArrayBuffer, {
      status: 200,
      headers: {
        ...cors,
        "content-type": "application/pdf",
        "content-disposition": "inline; filename=preview.pdf",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store, no-cache, must-revalidate, private",
      },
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
      headers: {
        ...cors,
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": "attachment; filename=report.csv",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store, no-cache, must-revalidate, private",
      },
    });
  }

  if (path === "/api/admin/reports/download-sql" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const url = new URL(request.url);
    const { fromDate, toDate } = validateDateRange(url.searchParams.get("from_date"), url.searchParams.get("to_date"));
    const data = await fetchFilteredReportData(tdb, sanitizeText(url.searchParams.get("reportType") || "Inventory Report", 64), fromDate, toDate);
    const lines = [
      `-- EI HUB Tenant SQL Export (${tenantCtx.tenantId})`,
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
      headers: {
        ...cors,
        "content-type": "application/sql; charset=utf-8",
        "content-disposition": "attachment; filename=report.sql",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store, no-cache, must-revalidate, private",
      },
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
        `EI HUB - ${data.normalizedType}`,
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
      headers: { ...cors, "content-type": "text/csv; charset=utf-8", "x-content-type-options": "nosniff" },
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
    const body = (await request.json().catch(() => ({}))) as { filename?: string; items?: Array<{ name?: string; category?: string; total_stock?: number; location?: string }> };
    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) throw new HttpError(400, "No items provided for import.");
    if (items.length > 100) {
      throw new HttpError(400, "Maximum 100 items allowed per component import batch. Please split into smaller batches.");
    }
    const now = new Date().toISOString();
    const existing = await tdb.all<{ id: string; name: string }>("SELECT id, name FROM components WHERE tenant_id = ?", [tenantCtx.tenantId]);
    const existingNames = new Set(existing.map((c) => c.name.trim().toLowerCase()));
    const stmts: Array<{ sql: string; params: unknown[] }> = [];
    let skipped = 0;
    let importedCount = 0;

    await ensureStockEntriesTable(db);
    const importBatchId = `IMP-${crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
    const importFilename = sanitizeText(body.filename || "", 180);
    for (const item of items) {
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
      const compId = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const loc = sanitizeText(item.location || "", 80);
      stmts.push({
        sql: "INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        params: [compId, tenantCtx.tenantId, name, cat, stock, stock, loc, now, now],
      });
      if (stock > 0) {
        const se = buildStockEntryInsertStmt({
          tenantId: tenantCtx.tenantId,
          transactionId: importBatchId,
          componentId: compId,
          componentName: name,
          componentCategory: cat,
          entryType: "import",
          quantityEntered: stock,
          previousStock: 0,
          updatedStock: stock,
          purchaseReference: importBatchId,
          enteredBy: user.id,
          enteredByName: user.full_name,
          enteredByRole: user.role,
          importFilename,
          itemStatus: "created",
          location: loc,
          remarks: "CSV/Excel component import",
          createdAt: now,
        });
        stmts.push({ sql: se.sql, params: se.params });
      }
      importedCount++;
    }
    if (stmts.length > 0) {
      await tdb.batch(stmts);
    }
    return json({ status: "success", imported: importedCount, skipped }, 200);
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
    if (!path.endsWith("/verify") && items.length > 100) {
      throw new HttpError(400, "Maximum 100 items allowed per purchase import batch. Please split into smaller batches.");
    }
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
    const cappedItems = items;
    const refIds = Array.from(new Set(cappedItems.map((it) => (it.component_id ? sanitizeText(it.component_id, 64) : "")).filter(Boolean)));
    const existingCompMap = new Map<string, { id: string; name: string; category: string; total_stock: number; location: string; image_url: string }>();
    if (refIds.length > 0) {
      const ph = refIds.map(() => "?").join(", ");
      const found = await tdb.all<{ id: string; name: string; category: string; total_stock: number; location: string; image_url: string }>(
        `SELECT id, name, category, total_stock, location, image_url FROM components WHERE tenant_id = ? AND id IN (${ph})`,
        [tenantCtx.tenantId, ...refIds],
      );
      for (const r of found) existingCompMap.set(r.id, r);
    }

    await ensureStockEntriesTable(db);
    const invoiceNum = sanitizeText(body.metadata?.invoice_number || poNum, 64);
    const stmts: Array<{ sql: string; params: unknown[] }> = [
      {
        sql: "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, component_id, quantity, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)",
        params: [poId, tenantCtx.tenantId, poNum, supplier, firstCompId, totalQty, totalCost, user.id, user.full_name, now, now],
      },
    ];

    const runningStock = new Map<string, number>();
    for (const [cid, c] of existingCompMap.entries()) {
      runningStock.set(cid, Number(c.total_stock ?? 0));
    }

    for (const it of cappedItems) {
      if (it.component_id) {
        const cid = sanitizeText(it.component_id, 64);
        const comp = existingCompMap.get(cid);
        if (!comp) {
          throw new HttpError(404, `Component '${cid}' not found in tenant.`);
        }
        const qty = Number(it.quantity ?? 0);
        const unitCost = Number(it.unit_cost ?? 0);
        const prev = runningStock.get(cid) ?? Number(comp.total_stock ?? 0);
        const next = prev + qty;
        runningStock.set(cid, next);
        stmts.push({
          sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
          params: [qty, qty, now, cid, tenantCtx.tenantId],
        });
        const se = buildStockEntryInsertStmt({
          tenantId: tenantCtx.tenantId,
          transactionId: `po:${poNum}`,
          componentId: cid,
          componentName: comp.name,
          componentCategory: comp.category,
          componentImageUrl: comp.image_url,
          entryType: "purchase",
          quantityEntered: qty,
          previousStock: prev,
          updatedStock: next,
          supplierName: supplier,
          purchaseOrderId: poId,
          purchaseReference: poNum,
          invoiceNumber: invoiceNum,
          purchaseDate: now,
          enteredBy: user.id,
          enteredByName: user.full_name,
          enteredByRole: user.role,
          unitCost,
          totalCost: qty * unitCost,
          itemStatus: "updated",
          location: comp.location,
          remarks: "Imported purchase bill",
          createdAt: now,
        });
        stmts.push({ sql: se.sql, params: se.params });
      }
    }

    await tdb.batch(stmts);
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
