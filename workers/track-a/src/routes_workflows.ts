import type { AuthenticatedUser } from "./auth.ts";
import {
  AppDB,
  buildCategoryCode,
  buildComponentMetadataUpdate,
  enrichPurchaseOrdersWithItems,
  ensureImportJobItemsTable,
  ensureInventoryTaxonomyTables,
  ensurePurchaseOrderItemsTable,
  getComponentsColumnSet,
  HttpError,
  parseJsonBody,
  sanitizeText,
  timingSafeHexEqual,
} from "./db.ts";
import { sendTrackAEmail, type EmailAttachment } from "./email.ts";
import {
  createFirebaseAuthUser,
  deleteFirebaseUser,
  deleteFirestoreUserDoc,
  generateFirebasePasswordResetLink,
  isValidFirebaseUid,
  lookupFirebaseUser,
  parseServiceAccount,
  type ServiceAccountCreds,
  setFirebaseUserDisabled,
} from "./firebase_admin.ts";
import { getStaffRecipientsForDepartment, notifyUsers } from "./notifications.ts";
import { buildTimestampCursor, parseTimestampPagination } from "./pagination.ts";
import { generateReportPdfBytes } from "./pdf.ts";

const EMAIL_RE = /^[a-z0-9_.+-]+@[a-z0-9-]+\.[a-z0-9-.]+$/;
const OTP_RE = /^\d{6}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CSV_BYTES = 5 * 1024 * 1024;

const auditLogsEnsuredDbs = new WeakSet<object>();

/**
 * Returns the subset of `candidateIds` that have zero remaining active or historical
 * references across requests, returns, other purchase orders, manual stock entries,
 * or non-deleted import items. Safe to delete when their post-reversal stock is <= 0.
 */
async function findOrphanedComponents(
  appDb: AppDB,
  candidateIds: string[],
  opts?: { excludePoId?: string; excludeJobId?: string; excludeItemId?: string },
): Promise<Set<string>> {
  const uniqueIds = Array.from(new Set(candidateIds.filter(Boolean)));
  if (uniqueIds.length === 0) return new Set<string>();

  const referenced = new Set<string>();
  const collect = (rows: Array<{ component_id: string | null }> | null | undefined) => {
    for (const r of rows || []) {
      if (r?.component_id) referenced.add(r.component_id);
    }
  };

  for (let i = 0; i < uniqueIds.length; i += 80) {
    const chunk = uniqueIds.slice(i, i + 80);
    const ph = chunk.map(() => "?").join(", ");
    const poFilter = opts?.excludePoId ? " AND id != ?" : "";
    const poParams = opts?.excludePoId ? [...chunk, opts.excludePoId] : chunk;
    const poiFilter = opts?.excludePoId ? " AND purchase_order_id != ?" : "";
    const poiParams = opts?.excludePoId ? [...chunk, opts.excludePoId] : chunk;
    const impJobFilter = opts?.excludeJobId ? " AND job_id != ?" : "";
    const impItemFilter = opts?.excludeItemId ? " AND id != ?" : "";
    const impParams = [
      ...chunk,
      ...(opts?.excludeJobId ? [opts.excludeJobId] : []),
      ...(opts?.excludeItemId ? [opts.excludeItemId] : []),
    ];

    const [reqs, reqItems, retItems, pos, poItems, stxRows, impItems] = await Promise.all([
      appDb.all<{ component_id: string | null }>(`SELECT DISTINCT component_id FROM requests WHERE component_id IN (${ph})`, chunk).catch(() => []),
      appDb.all<{ component_id: string | null }>(`SELECT DISTINCT component_id FROM request_items WHERE component_id IN (${ph})`, chunk).catch(() => []),
      appDb.all<{ component_id: string | null }>(`SELECT DISTINCT component_id FROM return_request_items WHERE component_id IN (${ph})`, chunk).catch(() => []),
      appDb.all<{ component_id: string | null }>(`SELECT DISTINCT component_id FROM purchase_orders WHERE component_id IN (${ph})${poFilter}`, poParams).catch(() => []),
      appDb.all<{ component_id: string | null }>(`SELECT DISTINCT component_id FROM purchase_order_items WHERE component_id IN (${ph})${poiFilter}`, poiParams).catch(() => []),
      appDb.all<{ component_id: string | null }>(`SELECT DISTINCT component_id FROM stock_transactions WHERE component_id IN (${ph}) AND transaction_type IN ('manual_entry', 'stock_correction', 'manual_entry_corrected')`, chunk).catch(() => []),
      appDb.all<{ component_id: string | null }>(`SELECT DISTINCT component_id FROM import_job_items WHERE component_id IN (${ph}) AND COALESCE(status, 'active') != 'deleted'${impJobFilter}${impItemFilter}`, impParams).catch(() => []),
    ]);

    collect(reqs);
    collect(reqItems);
    collect(retItems);
    collect(pos);
    collect(poItems);
    collect(stxRows);
    collect(impItems);
  }

  return new Set(uniqueIds.filter((id) => !referenced.has(id)));
}
const importJobsEnsuredDbs = new WeakSet<object>();
const auditLogsHasTenantIdDbs = new WeakSet<object>();
const profileSuspensionEnsuredDbs = new WeakSet<object>();

async function ensureProfileSuspensionColumns(db: D1Database): Promise<void> {
  if (profileSuspensionEnsuredDbs.has(db)) return;
  try {
    const info = await db.prepare("PRAGMA table_info(profiles)").all<{ name: string }>();
    const cols = new Set((info.results || []).map((c) => String(c.name || "").toLowerCase()));
    const missingCols: Array<[string, string]> = [
      ["suspended_reason", "TEXT"],
      ["suspended_at", "TEXT"],
    ];
    for (const [col, def] of missingCols) {
      if (!cols.has(col)) {
        await db.prepare(`ALTER TABLE profiles ADD COLUMN ${col} ${def}`).run().catch(() => { });
      }
    }
    profileSuspensionEnsuredDbs.add(db);
  } catch (err) {
    console.error("[ensureProfileSuspensionColumns] failed:", err instanceof Error ? err.message : String(err));
  }
}

async function ensureAuditLogsColumns(db: D1Database): Promise<void> {
  if (auditLogsEnsuredDbs.has(db)) return;
  try {
    const info = await db.prepare("PRAGMA table_info(audit_logs)").all<{ name: string }>();
    const cols = new Set((info.results || []).map((c) => String(c.name || "").toLowerCase()));
    const missingCols: Array<[string, string]> = [
      ["actor_id", "TEXT NOT NULL DEFAULT ''"],
      ["entity_type", "TEXT DEFAULT 'system'"],
      ["entity_id", "TEXT"],
      ["details", "TEXT DEFAULT '{}'"],
      ["details_json", "TEXT DEFAULT '{}'"],
    ];
    for (const [col, def] of missingCols) {
      if (!cols.has(col)) {
        await db.prepare(`ALTER TABLE audit_logs ADD COLUMN ${col} ${def}`).run().catch(() => { });
      }
    }
    if (cols.has("tenant_id")) {
      auditLogsHasTenantIdDbs.add(db);
    }
    auditLogsEnsuredDbs.add(db);
  } catch (err) {
    console.error("[ensureAuditLogsColumns] failed:", err instanceof Error ? err.message : String(err));
  }
}

async function ensureImportJobsTable(db: D1Database): Promise<void> {
  if (importJobsEnsuredDbs.has(db)) return;
  await db
    .prepare(
      `CREATE TABLE IF NOT EXISTS import_jobs (
        id TEXT PRIMARY KEY,
        idempotency_key TEXT NOT NULL UNIQUE,
        import_hash TEXT DEFAULT '',
        actor_id TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'processing',
        total_rows INTEGER NOT NULL DEFAULT 0,
        imported_count INTEGER NOT NULL DEFAULT 0,
        updated_count INTEGER NOT NULL DEFAULT 0,
        skipped_count INTEGER NOT NULL DEFAULT 0,
        stock_units_added INTEGER NOT NULL DEFAULT 0,
        result_json TEXT DEFAULT '{}',
        error_message TEXT DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
    )
    .run();
  importJobsEnsuredDbs.add(db);
}

async function hmacOtpHex(secret: string, email: string, code: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(`${email}:${code}`));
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

async function signOtpRegistrationToken(
  secret: string,
  email: string,
  otpId: string,
  ttlSeconds = 900,
): Promise<string> {
  const payload = {
    typ: "otp_reg",
    email: email.trim().toLowerCase(),
    otp_id: otpId,
    exp: Math.floor(Date.now() / 1000) + ttlSeconds,
  };
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  const payloadB64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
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
}

async function verifyOtpRegistrationToken(
  secret: string,
  token: string,
  expectedEmail: string,
): Promise<{ otpId: string; email: string } | null> {
  const trimmed = String(token || "").trim();
  const dot = trimmed.indexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1) return null;
  const payloadB64 = trimmed.slice(0, dot);
  const sigHex = trimmed.slice(dot + 1);
  if (!/^[0-9a-f]{64}$/i.test(sigHex)) return null;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const expectedSig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payloadB64)));
  const expectedHex = Array.from(expectedSig).map((b) => b.toString(16).padStart(2, "0")).join("");
  if (!timingSafeHexEqual(sigHex.toLowerCase(), expectedHex)) return null;

  try {
    const b64 = payloadB64.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const parsed = JSON.parse(atob(padded)) as { typ?: string; email?: string; otp_id?: string; exp?: number };
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      parsed.typ !== "otp_reg" ||
      typeof parsed.email !== "string" ||
      parsed.email.trim().toLowerCase() !== expectedEmail.trim().toLowerCase() ||
      typeof parsed.otp_id !== "string" ||
      !parsed.otp_id ||
      typeof parsed.exp !== "number" ||
      parsed.exp < nowSec
    ) {
      return null;
    }
    return { otpId: parsed.otp_id, email: parsed.email.trim().toLowerCase() };
  } catch {
    return null;
  }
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

function csvCell(val: unknown): string {
  let s = val === null || val === undefined ? "" : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return `"${s.replace(/"/g, '""')}"`;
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
  name: string;
  category: string;
  total_stock: number;
  available_stock: number;
  location?: string;
  created_at: string;
}

interface ReportRequestRow {
  id: string;
  request_code: string;
  status: string;
  quantity: number;
  purpose?: string;
  created_at: string;
}

async function fetchFilteredReportData(
  appDb: AppDB,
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
  const dateSql = dateClauses.length ? ` WHERE ${dateClauses.join(" AND ")}` : "";
  const lowStockSql = normalized === "Low Stock" || normalized === "Low Stock Report"
    ? (dateSql ? " AND available_stock <= 5" : " WHERE available_stock <= 5")
    : "";

  const compSql = `SELECT id, name, category, total_stock, available_stock, location, created_at FROM components${dateSql}${lowStockSql} ORDER BY name ASC LIMIT 500`;

  const components = await appDb.all<ReportComponentRow>(compSql, [...dateParams]);
  const requests = await appDb.all<ReportRequestRow>(
    `SELECT id, request_code, status, quantity, notes AS purpose, created_at FROM requests${dateSql} ORDER BY created_at DESC LIMIT 500`,
    [...dateParams],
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

function normalizeCsvHeader(rawHeader: string): string {
  return String(rawHeader || "")
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

const CSV_HEADER_MAP: Record<string, string> = {
  "component id": "component_id",
  id: "component_id",
  "item code": "component_id",
  code: "component_id",
  sku: "component_id",
  "component name": "name",
  name: "name",
  "item name": "name",
  "product name": "name",
  component: "name",
  title: "name",
  category: "category",
  "component category": "category",
  type: "category",
  group: "category",
  quantity: "total_stock",
  qty: "total_stock",
  stock: "total_stock",
  "total stock": "total_stock",
  "available quantity": "total_stock",
  count: "total_stock",
  available: "available_stock",
  "available stock": "available_stock",
  unit: "unit",
  "measurement unit": "unit",
  "unit type": "unit",
  uom: "unit",
  cabinet: "location",
  location: "location",
  "storage location": "location",
  lab: "location",
  shelf: "location",
  rack: "location",
  manufacturer: "manufacturer",
  brand: "manufacturer",
  supplier: "supplier",
  vendor: "supplier",
  "unit price": "unit_cost",
  price: "unit_cost",
  cost: "unit_cost",
  "unit cost": "unit_cost",
  "reorder level": "minimum_stock",
  "minimum stock": "minimum_stock",
  "min stock": "minimum_stock",
  description: "description",
  details: "description",
  specifications: "description",
  specification: "description",
  desc: "description",
  notes: "description",
  "image url": "image_url",
  imageurl: "image_url",
  "photo url": "image_url",
  photourl: "image_url",
  image: "image_url",
  photo: "image_url",
};

/**
 * Unauthenticated public Auth routes (/api/auth/otp*, /api/auth/reset-link).
 */
export function buildOtpRegistrationEmail(
  code: string,
  expiryMinutes = 10,
): { subject: string; html: string; textContent: string } {
  const safeCode = String(code || "").padStart(6, "0").slice(0, 6);
  const digitBoxesHtml = safeCode
    .split("")
    .map(
      (d) =>
        `<td align="center" valign="middle" style="padding:0 3px;"><div style="width:40px;height:46px;line-height:46px;background-color:#FFFFFF;border:1px solid #CBD5E1;border-radius:10px;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:22px;font-weight:700;color:#0B1F4A;text-align:center;user-select:all;-webkit-user-select:all;">${d}</div></td>`,
    )
    .join("");

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Your OTP for Registration</title>
</head>
<body style="margin:0;padding:0;background-color:#F6F7F9;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F6F7F9;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:520px;background-color:#FFFFFF;border:1px solid #E5E7EB;border-radius:16px;overflow:hidden;">
          <tr>
            <td style="background-color:#0B1F4A;padding:20px 24px;text-align:center;">
              <div style="font-size:18px;font-weight:700;letter-spacing:0.5px;color:#FFFFFF;">EI HUB</div>
              <div style="font-size:11px;color:#CBD5E1;margin-top:2px;">Laboratory Operations &amp; Inventory</div>
            </td>
          </tr>
          <tr>
            <td style="padding:28px 20px 24px 20px;text-align:center;">
              <h1 style="margin:0 0 8px 0;font-size:20px;font-weight:700;color:#0B1F4A;">Code Requested</h1>
              <p style="margin:0 0 20px 0;font-size:14px;line-height:1.5;color:#4B5563;">
                Use the 6-digit verification code below to complete your EI HUB registration.
              </p>

              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F1F5F9;border:1px solid #E2E8F0;border-radius:14px;margin:0 auto 20px auto;">
                <tr>
                  <td align="center" style="padding:20px 10px;">
                    <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 auto;">
                      <tr>
                        ${digitBoxesHtml}
                      </tr>
                    </table>
                  </td>
                </tr>
              </table>

              <p style="margin:0 0 12px 0;font-size:14px;line-height:1.5;font-weight:600;color:#111827;">
                Welcome to EI HUB! Your 6-digit verification OTP is ${safeCode}. Valid for ${expiryMinutes} minutes.
              </p>
              <p style="margin:0 0 6px 0;font-size:13px;color:#4B5563;">
                Please do not share your OTP with anyone.
              </p>
              <p style="margin:0;font-size:12px;color:#6B7280;">
                If you did not request this verification code, please ignore this email.
              </p>
            </td>
          </tr>
          <tr>
            <td style="background-color:#F9FAFB;border-top:1px solid #E5E7EB;padding:14px 24px;text-align:center;font-size:11px;color:#6B7280;">
              EI HUB &bull; KGiSL Institute of Technology
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const textContent = [
    "Welcome to EI HUB!",
    "",
    `Your 6-digit verification OTP is: ${safeCode}`,
    "",
    `Valid for ${expiryMinutes} minutes.`,
    "",
    "Please do not share your OTP with anyone.",
    "If you did not request this verification code, please ignore this email.",
  ].join("\n");

  return { subject: "Your OTP for Registration", html, textContent };
}

export async function handlePublicAuthRoute(
  path: string,
  method: string,
  request: Request,
  appDb: AppDB,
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

    const profile = await appDb.first<{ email: string; is_active: number }>(
      "SELECT email, is_active FROM profiles WHERE LOWER(email) = ? LIMIT 1",
      [emailClean],
    );
    if (!profile || Number(profile.is_active) === 0) {
      return json(generic, 200);
    }

    if (env.DISABLE_EMAIL_SENDING === "true") {
      await sendTrackAEmail(appDb,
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
    const recentReset = await appDb
      .first<{ id: string }>(
        "SELECT id FROM email_logs WHERE recipient_email = ? AND template_type = 'password_reset' AND status IN ('sent', 'sandbox_logged') AND created_at > ? LIMIT 1",
        [emailClean, cooldownIso],
      )
      .catch(() => null);
    if (recentReset) {
      return json(generic, 200);
    }

    const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const reqUrl = new URL(request.url);
    const allowedOrigins = (env.ALLOWED_ORIGINS || "")
      .split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter((s) => s.startsWith("https://") || s.startsWith("http://"));
    const edgeHost = (
      request.headers.get("x-edge-host") ||
      request.headers.get("x-forwarded-host") ||
      ""
    )
      .trim()
      .toLowerCase()
      .split(":")[0];
    const edgeOrigin = edgeHost ? `https://${edgeHost}` : "";
    const resolvedOrigin =
      (edgeOrigin && allowedOrigins.includes(edgeOrigin) ? edgeOrigin : "") ||
      allowedOrigins[0] ||
      (reqUrl.hostname ? `https://${reqUrl.hostname}` : "");
    const continueUrl = resolvedOrigin ? `${resolvedOrigin}/reset-password` : undefined;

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

    const mailRes = await sendTrackAEmail(appDb,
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

    const allowedDomains = (env.ALLOWED_EMAIL_DOMAINS || "kgkite.ac.in")
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
    if (allowedDomains.length > 0 && !allowedDomains.some((dom) => emailClean.endsWith(`@${dom}`))) {
      throw new HttpError(400, "Registration verification is restricted to authorized institutional emails.");
    }

    const OTP_EXPIRY_MINUTES = 10;
    const nowMs = Date.now();
    const cooldownIso = new Date(nowMs - 60_000).toISOString();
    const hourIso = new Date(nowMs - 3_600_000).toISOString();
    const code = generateSecure6DigitOtp();
    const otpHash = await hmacOtpHex(otpSecret, emailClean, code);
    const otpId = `otp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const nowIso = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + OTP_EXPIRY_MINUTES * 60_000).toISOString();

    const insRes = await db
      .prepare(
        `INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at)
       SELECT ?, ?, ?, 0, 0, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM otp_verifications WHERE email = ? AND created_at > ?
       ) AND (
         SELECT COUNT(*) FROM otp_verifications WHERE email = ? AND created_at > ?
       ) < 5`,
      )
      .bind(
        otpId,
        emailClean,
        otpHash,
        expiresAt,
        nowIso,
        emailClean,
        cooldownIso,
        emailClean,
        hourIso,
      )
      .run();
    const inserted = insRes.meta?.changes ?? 0;

    if (inserted !== 1) {
      throw new HttpError(429, "Please wait 60 seconds or try again later (OTP rate limit exceeded).");
    }

    const { subject: otpSubject, html, textContent } = buildOtpRegistrationEmail(code, OTP_EXPIRY_MINUTES);

    const mailRes = await sendTrackAEmail(appDb, env, emailClean, otpSubject, html, "otp", {
      textContent,
    });
    if (!mailRes.sent) {
      await appDb.run("DELETE FROM otp_verifications WHERE id = ?", [otpId]);
      throw new HttpError(502, "Failed to deliver verification email.");
    }

    // Invalidate any previous unused OTPs for this email so only the newest OTP is valid
    await appDb.run(
      "UPDATE otp_verifications SET is_used = 1 WHERE email = ? AND id != ? AND is_used = 0",
      [emailClean, otpId],
    );

    return json({ status: "success", message: "Verification code sent to your student email." }, 200);
  }

  if (path === "/api/auth/otp/verify" && method === "POST") {
    const otpSecret = getOtpHmacSecret(env);
    const body = (await request.json().catch(() => ({}))) as { email?: string; code?: string; otp?: string };
    const emailClean = String(body.email || "").trim().toLowerCase();
    const codeClean = String(body.code ?? body.otp ?? "").trim();
    if (!emailClean || !codeClean) {
      return json(
        {
          success: false,
          code: "EMPTY_OTP",
          message: "Please enter the OTP.",
          detail: "Please enter the OTP.",
        },
        400,
      );
    }
    if (!OTP_RE.test(codeClean)) {
      return json(
        {
          success: false,
          code: "INCOMPLETE_OTP",
          message: "Please enter all 6 digits.",
          detail: "Please enter all 6 digits.",
        },
        400,
      );
    }

    const rec = await appDb.first<{
      id: string;
      otp_hash: string;
      attempts: number;
      expires_at: string;
      is_used: number;
    }>(
      "SELECT id, otp_hash, attempts, expires_at, is_used FROM otp_verifications WHERE email = ? AND is_used = 0 ORDER BY created_at DESC LIMIT 1",
      [emailClean],
    );
    if (!rec) {
      const latestAny = await appDb
        .first<{ is_used: number; attempts: number; expires_at: string }>(
          "SELECT is_used, attempts, expires_at FROM otp_verifications WHERE email = ? ORDER BY created_at DESC LIMIT 1",
          [emailClean],
        )
        .catch(() => null);
      if (latestAny && Number(latestAny.attempts) >= 5) {
        return json(
          {
            success: false,
            code: "TOO_MANY_ATTEMPTS",
            message: "Too many incorrect attempts. Please try again later.",
            detail: "Too many invalid attempts. Please try again later.",
          },
          400,
        );
      }
      if (latestAny && Number(latestAny.is_used) === 1) {
        return json(
          {
            success: false,
            code: "OTP_USED",
            message: "This OTP has already been used. Request a new OTP.",
            detail: "This OTP has already been used. Request a new OTP.",
          },
          400,
        );
      }
      return json(
        {
          success: false,
          code: "OTP_NOT_FOUND",
          message: "No active verification code found for this email. Please request a new code.",
          detail: "No active verification code found for this email. Please request a new code.",
        },
        400,
      );
    }

    const nowIso = new Date().toISOString();
    if (rec.expires_at && rec.expires_at < nowIso) {
      return json(
        {
          success: false,
          code: "OTP_EXPIRED",
          message: "Your OTP has expired. Please request a new OTP.",
          detail: "Your OTP has expired. Please request a new OTP.",
        },
        400,
      );
    }
    if (Number(rec.attempts) >= 5) {
      return json(
        {
          success: false,
          code: "TOO_MANY_ATTEMPTS",
          message: "Too many incorrect attempts. Please try again later.",
          detail: "Too many invalid attempts. This verification code has been invalidated.",
        },
        400,
      );
    }

    const submittedHash = await hmacOtpHex(otpSecret, emailClean, codeClean);
    if (!timingSafeHexEqual(submittedHash, rec.otp_hash || "")) {
      const nextAttempts = Number(rec.attempts) + 1;
      await appDb.run(
        "UPDATE otp_verifications SET attempts = attempts + 1, is_used = CASE WHEN attempts + 1 >= 5 THEN 1 ELSE is_used END WHERE id = ? AND is_used = 0 AND attempts < 5",
        [rec.id],
      );
      if (nextAttempts >= 5) {
        return json(
          {
            success: false,
            code: "TOO_MANY_ATTEMPTS",
            message: "Too many incorrect attempts. Please try again later.",
            detail: "Too many invalid attempts. This verification code has been invalidated.",
          },
          400,
        );
      }
      return json(
        {
          success: false,
          code: "INVALID_OTP",
          message: "Incorrect OTP! Please enter the correct 6-digit verification code.",
          detail: "Incorrect OTP! Please enter the correct 6-digit verification code.",
        },
        400,
      );
    }

    const updated = await appDb.run(
      "UPDATE otp_verifications SET is_used = 1 WHERE id = ? AND is_used = 0 AND attempts < 5 AND expires_at >= ?",
      [rec.id, nowIso],
    );
    if (updated !== 1) {
      return json(
        {
          success: false,
          code: "OTP_USED",
          message: "This OTP has already been used. Request a new OTP.",
          detail: "This OTP has already been used. Request a new OTP.",
        },
        400,
      );
    }

    const otpVerificationToken = await signOtpRegistrationToken(otpSecret, emailClean, rec.id);
    return json(
      {
        success: true,
        status: "success",
        message: "Email verified successfully.",
        otp_verification_token: otpVerificationToken,
      },
      200,
    );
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
  appDb: AppDB,
  db: D1Database,
  env: Record<string, string | undefined>,
): Promise<Record<string, unknown>> {
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseIso = new Date(nowMs + 120_000).toISOString();
  const workerToken = crypto.randomUUID();

  // Atomic lease claim by op_id
  const claimRes = await db
    .prepare(
      `UPDATE account_deletion_jobs
       SET status = 'in_progress', worker_token = ?, attempts = attempts + 1, lease_expires_at = ?, updated_at = ?
       WHERE op_id = ? AND attempts < COALESCE(max_attempts, 5)
         AND (
           (status = 'pending' AND (? = 1 OR next_retry_at IS NULL OR next_retry_at <= ?))
           OR (status = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
         )`,
    )
    .bind(workerToken, leaseIso, nowIso, opId, ignoreBackoff ? 1 : 0, nowIso, nowIso)
    .run();
  const claimed = claimRes.meta?.changes ?? 0;

  const cur = await appDb.first<DeletionJobRow>(
    "SELECT op_id, profile_id, firebase_uid, requires_auth_cleanup, requires_firestore_cleanup, auth_done, firestore_done, status, attempts, max_attempts FROM account_deletion_jobs WHERE op_id = ? LIMIT 1",
    [opId],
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
    await appDb.run(
      "UPDATE account_deletion_jobs SET status = 'exhausted', worker_token = NULL, lease_expires_at = NULL, last_error_category = 'invalid_firebase_uid', updated_at = ? WHERE op_id = ? AND worker_token = ?",
      [new Date().toISOString(), opId, workerToken],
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
      const doneCh = await appDb.run(
        "UPDATE account_deletion_jobs SET auth_done = ?, firestore_done = ?, status = 'completed', worker_token = NULL, lease_expires_at = NULL, last_error_category = NULL, updated_at = ? WHERE op_id = ? AND worker_token = ?",
        [authDone ? 1 : 0, firestoreDone ? 1 : 0, new Date().toISOString(), opId, workerToken],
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
    await appDb.run(
      "UPDATE account_deletion_jobs SET auth_done = ?, firestore_done = ?, status = ?, worker_token = NULL, lease_expires_at = NULL, next_retry_at = ?, last_error_category = ?, updated_at = ? WHERE op_id = ? AND worker_token = ?",
      [authDone ? 1 : 0, firestoreDone ? 1 : 0, finalStatus, nextRetry, cat, new Date().toISOString(), opId, workerToken],
    );
    throw err;
  }
}

const TAXONOMY_CACHE_TTL_SEC = 300;

async function readKvJson<T>(env: Record<string, string | undefined>, key: string): Promise<T | null> {
  const kv = (env as unknown as { FILES_KV?: KVNamespace }).FILES_KV;
  if (!kv) return null;
  try {
    const val = await kv.get(key, "json");
    return val && typeof val === "object" ? (val as T) : null;
  } catch {
    return null;
  }
}

async function writeKvJson(env: Record<string, string | undefined>, key: string, value: unknown): Promise<void> {
  const kv = (env as unknown as { FILES_KV?: KVNamespace }).FILES_KV;
  if (!kv) return;
  await kv.put(key, JSON.stringify(value), { expirationTtl: TAXONOMY_CACHE_TTL_SEC }).catch(() => {});
}

async function invalidateTaxonomyCache(env: Record<string, string | undefined>, keys: string[]): Promise<void> {
  const kv = (env as unknown as { FILES_KV?: KVNamespace }).FILES_KV;
  if (!kv || keys.length === 0) return;
  await Promise.all(keys.map((k) => kv.delete(k).catch(() => {})));
}

export async function handleWorkflowRoute(
  path: string,
  method: string,
  request: Request,
  user: AuthenticatedUser,
  appDb: AppDB,
  db: D1Database,
  env: Record<string, string | undefined>,
  json: (data: unknown, status?: number) => Response,
  cors: Record<string, string> = {},
  ctx?: { waitUntil(promise: Promise<unknown>): void },
): Promise<Response | null> {
  const isFacultyOrAdmin = user.role === "faculty" || user.role === "admin";
  const isAdmin = user.role === "admin";

  // Self-service personal data export (strictly scoped to authenticated user.id)
  if (path === "/api/profiles/me/export" && method === "GET") {
    const [profileRow, requestsRes, requestItemsRes, returnsRes, returnItemsRes, notifsRes] = await Promise.all([
      appDb.first(
        `SELECT id, email, full_name, username, role, department, register_number, roll_number, batch_name, faculty_id, phone, institution, is_active, created_at
         FROM profiles WHERE id = ? LIMIT 1`,
        [user.id],
      ),
      appDb.all(
        `SELECT id, request_code, component_id, quantity, status, notes, reject_reason, requested_at, reviewed_at, return_requested_at, returned_at, created_at
         FROM requests WHERE student_id = ? ORDER BY created_at DESC LIMIT 500`,
        [user.id],
      ),
      appDb.all(
        `SELECT ri.id, ri.request_id, ri.component_id, COALESCE(c.name, '') AS component_name, ri.requested_qty, ri.approved_qty, ri.returned_qty, ri.status, ri.remarks, ri.reviewed_at, ri.created_at, ri.updated_at
         FROM request_items ri
         LEFT JOIN components c ON c.id = ri.component_id
         WHERE ri.request_id IN (SELECT id FROM requests WHERE student_id = ?)
         ORDER BY ri.created_at DESC LIMIT 2000`,
        [user.id],
      ),
      appDb.all(
        `SELECT id, return_code, original_request_id, original_request_code, status, condition, student_remarks, faculty_remarks, reviewed_at, submitted_at, created_at, updated_at
         FROM return_requests WHERE student_id = ? ORDER BY submitted_at DESC LIMIT 500`,
        [user.id],
      ),
      appDb.all(
        `SELECT rri.id, rri.return_request_id, rri.request_item_id, rri.component_id, COALESCE(c.name, '') AS component_name, rri.return_qty, rri.approved_qty, rri.created_at
         FROM return_request_items rri
         LEFT JOIN components c ON c.id = rri.component_id
         WHERE rri.return_request_id IN (SELECT id FROM return_requests WHERE student_id = ?)
         ORDER BY rri.created_at DESC LIMIT 2000`,
        [user.id],
      ),
      appDb.all(
        `SELECT id, title, message, is_read, created_at
         FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 200`,
        [user.id],
      ),
    ]);

    return json({
      schema_version: "1.0",
      exported_at: new Date().toISOString(),
      profile: profileRow || null,
      requests: requestsRes || [],
      request_items: requestItemsRes || [],
      return_requests: returnsRes || [],
      return_request_items: returnItemsRes || [],
      notifications: notifsRes || [],
    });
  }

  // Self-service account deletion (idempotent & resumable via account_deletion_jobs)
  if ((path === "/api/profiles/me/delete" && method === "POST") || (path === "/api/profiles/me" && method === "DELETE")) {
    const body = (await parseJsonBody(request).catch(() => ({}))) as { confirm_text?: string };
    if (String(body.confirm_text || "").trim().toUpperCase() !== "DELETE") {
      throw new HttpError(400, "Explicit confirmation required. Type DELETE to confirm account deletion.");
    }

    const opId = `del_self_${user.id}`;
    const existingJob = await appDb.first<{ status?: string; auth_done?: number }>(
      "SELECT status, auth_done FROM account_deletion_jobs WHERE op_id = ? LIMIT 1",
      [opId],
    );
    if (existingJob?.status === "completed") {
      return json({
        deleted: true,
        idempotent: true,
        op_id: opId,
        status: "completed",
        d1_deleted: true,
        firebase_deleted: Boolean(existingJob.auth_done),
      });
    }

    const prof = await appDb.first<{ id: string; firebase_uid?: string; email?: string; role?: string }>(
      "SELECT id, firebase_uid, email, role FROM profiles WHERE id = ? LIMIT 1",
      [user.id],
    );

    if (!prof) {
      if (existingJob) {
        try {
          const jobRes = await claimAndRunDeletionJob(opId, true, appDb, db, env);
          return json({
            deleted: true,
            idempotent: true,
            op_id: opId,
            status: String(jobRes.status || "completed"),
            d1_deleted: true,
            firebase_deleted: Boolean(jobRes.auth_done),
          });
        } catch {
          return json({
            deleted: true,
            idempotent: true,
            op_id: opId,
            status: "pending_auth_cleanup",
            d1_deleted: true,
            firebase_deleted: false,
          });
        }
      }
      return json({ deleted: true, idempotent: true, op_id: opId, status: "completed", d1_deleted: true, firebase_deleted: true });
    }

    if (String(prof.role || "").toLowerCase() === "admin") {
      const otherAdmin = await appDb.first<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'admin' AND is_active = 1 AND id != ?",
        [user.id],
      );
      if (Number(otherAdmin?.cnt || 0) === 0) {
        throw new HttpError(409, "Cannot delete the last active administrator account.");
      }
    }

    const [activeLoansByStatus, activeLoansByReturnTs] = await Promise.all([
      appDb.first<{ id: string }>(
        "SELECT id FROM requests WHERE student_id = ? AND status IN ('pending', 'approved', 'overdue', 'partially-returned', 'return-pending', 'return-requested', 'return_requested', 'return-approved', 'return-rejected') LIMIT 1",
        [user.id],
      ),
      appDb.first<{ id: string }>(
        "SELECT id FROM requests WHERE student_id = ? AND return_requested_at IS NOT NULL AND returned_at IS NULL AND status NOT IN ('returned', 'rejected') LIMIT 1",
        [user.id],
      ),
    ]);
    if (activeLoansByStatus || activeLoansByReturnTs) {
      throw new HttpError(409, "Cannot delete account while you have active borrowed components or pending requests.");
    }

    const now = new Date().toISOString();
    const hasValidUid = isValidFirebaseUid(prof.firebase_uid);
    const hasFirebaseAdmin = Boolean(parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON) && env.FIREBASE_PROJECT_ID);
    const needsAuthCleanup = hasValidUid && hasFirebaseAdmin ? 1 : 0;
    const audDetails = JSON.stringify({
      actor_role: String(prof.role || ""),
      op_id: opId,
      self_service: true,
      deleted_at: now,
    });

    await appDb.batch([
      {
        sql: `INSERT OR IGNORE INTO account_deletion_jobs
              (op_id, profile_id, firebase_uid, requires_auth_cleanup, requires_firestore_cleanup, auth_done, firestore_done, status, attempts, max_attempts, created_at, updated_at)
              VALUES (?, ?, ?, ?, 0, ?, 1, ?, 0, 5, ?, ?)`,
        params: [
          opId,
          user.id,
          String(prof.firebase_uid || ""),
          needsAuthCleanup,
          needsAuthCleanup ? 0 : 1,
          needsAuthCleanup ? "pending" : "completed",
          now,
          now,
        ],
      },
      { sql: "DELETE FROM notifications WHERE user_id = ?", params: [user.id] },
      { sql: "DELETE FROM otp_verifications WHERE email = ?", params: [String(prof.email || "").toLowerCase()] },
      { sql: "DELETE FROM profiles WHERE id = ?", params: [user.id] },
      {
        sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'profile.self_delete', 'profile', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, user.id, audDetails, audDetails, now],
      },
    ]);

    let firebaseDeleted = !needsAuthCleanup;
    let finalStatus = needsAuthCleanup ? "pending_auth_cleanup" : "completed";
    if (needsAuthCleanup) {
      try {
        const jobRes = await claimAndRunDeletionJob(opId, true, appDb, db, env);
        firebaseDeleted = Boolean(jobRes.auth_done);
        finalStatus = String(jobRes.status || "completed");
      } catch {
        // D1 profile is already removed; cron processPendingAccountDeletions will retry Firebase deletion
        firebaseDeleted = false;
        finalStatus = "pending_auth_cleanup";
      }
    }

    return json({
      deleted: true,
      op_id: opId,
      status: finalStatus,
      d1_deleted: true,
      firebase_deleted: firebaseDeleted,
    });
  }

  // Profiles & Account Deletions
  if (path === "/api/admin/profiles" && method === "GET") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    await ensureProfileSuspensionColumns(db);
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

    const cursorSecret = (env.OTP_HMAC_SECRET || env.EDGE_SIGNING_KEY || "").trim();
    const prevCursorSecret = (env.EDGE_SIGNING_KEY_PREV || "").trim();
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

    const whereClause = hasRoleFilter ? " WHERE role = ?" : "";
    const baseParams: unknown[] = hasRoleFilter ? [roleParam] : [];

    const keysetSql = decodedCursor
      ? `${whereClause ? " AND" : " WHERE"} (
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
      appDb.first<{ total: number }>(
        `SELECT COUNT(*) AS total FROM profiles${whereClause}`,
        baseParams,
      ),
      appDb.all<Record<string, unknown>>(
        `SELECT *
           FROM profiles${whereClause}${keysetSql}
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
    const body = (await parseJsonBody(request)) as {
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
      password?: string;
      otp_verification_token?: string;
    };
    const requestedId = body.id ? sanitizeText(body.id, 128) : (body.user_id ? sanitizeText(body.user_id, 128) : "");
    if (!isAdmin && requestedId && requestedId !== user.id) {
      throw new HttpError(403, "Cannot synchronize profile for another user.");
    }
    if (!isAdmin && body.email && sanitizeText(body.email, 160).toLowerCase() !== (user.email || "").toLowerCase()) {
      throw new HttpError(403, "Cannot synchronize profile with a different email.");
    }
    if (!isAdmin) {
      const syncEmail = (sanitizeText(body.email || user.email || "", 160)).toLowerCase();
      let otpVerifiedProof = false;
      if (user.email_verified !== true && body.otp_verification_token) {
        const otpSecret = (env.OTP_HMAC_SECRET || "").trim();
        if (otpSecret.length >= 16) {
          const verifiedProof = await verifyOtpRegistrationToken(
            otpSecret,
            body.otp_verification_token,
            syncEmail,
          );
          if (verifiedProof) {
            const otpRow = await appDb
              .first<{ id: string }>(
                "SELECT id FROM otp_verifications WHERE id = ? AND email = ? AND is_used = 1 LIMIT 1",
                [verifiedProof.otpId, syncEmail],
              )
              .catch(() => null);
            otpVerifiedProof = Boolean(otpRow);
          }
        }
      }
      if (user.email_verified !== true && !otpVerifiedProof) {
        throw new HttpError(403, "Verified institutional email is required for profile provisioning.");
      }
      const allowedDomains = (env.ALLOWED_EMAIL_DOMAINS || "kgkite.ac.in")
        .split(",")
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
      if (allowedDomains.length > 0 && !allowedDomains.some((dom) => syncEmail.endsWith(`@${dom}`))) {
        throw new HttpError(403, "Profile provisioning is restricted to authorized institutional emails.");
      }
    }
    const targetId = isAdmin && requestedId ? requestedId : user.id;
    let targetFbUid: string | null = isAdmin
      ? (body.firebase_uid ? sanitizeText(body.firebase_uid, 128) : (targetId === user.id ? user.firebase_uid : null))
      : user.firebase_uid;
    const roleToSet =
      isAdmin && (body.role === "student" || body.role === "faculty" || body.role === "admin")
        ? body.role
        : "student";

    let resolvedDept = body.department ? sanitizeText(body.department, 120) : null;
    let resolvedDeptId = body.department_id ? sanitizeText(body.department_id, 120) : null;
    if (resolvedDeptId) {
      const deptRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM departments WHERE id = ? LIMIT 1",
        [resolvedDeptId],
      );
      if (!deptRow) throw new HttpError(400, "Invalid department ID.");
      if (deptRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive department.");
      resolvedDept = deptRow.name;
    } else if (resolvedDept) {
      const deptRow = await appDb.first<{ id: string; name: string }>(
        "SELECT id, name FROM departments WHERE normalized_name = ? LIMIT 1",
        [resolvedDept.toLowerCase()],
      );
      if (deptRow) {
        resolvedDeptId = deptRow.id;
        resolvedDept = deptRow.name;
      }
    }

    let resolvedYear = body.year_of_study ? sanitizeText(body.year_of_study, 64) : null;
    let resolvedYearId = body.academic_year_id ? sanitizeText(body.academic_year_id, 120) : null;
    if (resolvedYearId) {
      const yrRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM academic_years WHERE id = ? LIMIT 1",
        [resolvedYearId],
      );
      if (!yrRow) throw new HttpError(400, "Invalid academic year ID.");
      if (yrRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive academic year.");
      resolvedYear = yrRow.name;
    } else if (resolvedYear) {
      const yrRow = await appDb.first<{ id: string; name: string }>(
        "SELECT id, name FROM academic_years WHERE normalized_name = ? LIMIT 1",
        [resolvedYear.toLowerCase()],
      );
      if (yrRow) {
        resolvedYearId = yrRow.id;
        resolvedYear = yrRow.name;
      }
    }

    let resolvedBatchName = body.batch_name ? sanitizeText(body.batch_name, 64) : null;
    let resolvedBatchId = body.batch_id ? sanitizeText(body.batch_id, 120) : null;
    if (resolvedBatchId) {
      const batchRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE id = ? LIMIT 1",
        [resolvedBatchId],
      );
      if (!batchRow) throw new HttpError(400, "Invalid batch ID.");
      if (batchRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive batch.");
      resolvedBatchName = batchRow.name;
    } else if (resolvedBatchName) {
      const batchRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE normalized_name = ? LIMIT 1",
        [resolvedBatchName.toLowerCase()],
      );
      if (!batchRow) throw new HttpError(400, "Invalid batch.");
      if (batchRow.is_active === 0) throw new HttpError(400, "Cannot assign an inactive batch.");
      resolvedBatchId = batchRow.id;
      resolvedBatchName = batchRow.name;
    }

    const nowIso = new Date().toISOString();
    const existingProf = await appDb.getById<Record<string, unknown>>("profiles", targetId);
    const rawPhone = body.phone !== undefined ? body.phone : body.mobile_number;
    if (existingProf) {
      await appDb.run(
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
        WHERE id = ?`,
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
        ],
      );
    } else {
      const emailVal = isAdmin && body.email ? sanitizeText(body.email, 160).toLowerCase() : (user.email || "").toLowerCase();
      if (!emailVal) {
        throw new HttpError(403, "Verified email is required to provision profile.");
      }
      const dupEmail = await appDb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE LOWER(TRIM(email)) = ? LIMIT 1",
        [emailVal],
      );
      if (dupEmail) {
        throw new HttpError(409, "A profile with this email already exists.");
      }

      const fullNameVal = body.full_name ? sanitizeText(body.full_name, 120) : "User";
      let createdFbUid: string | null = null;
      let saForCreate: ServiceAccountCreds | null = null;
      if (isAdmin && !targetFbUid && body.password && env.FIREBASE_SERVICE_ACCOUNT_JSON && env.FIREBASE_PROJECT_ID) {
        saForCreate = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
        const createdAuth = await createFirebaseAuthUser(
          env.FIREBASE_PROJECT_ID,
          emailVal,
          String(body.password),
          fullNameVal,
          saForCreate,
        );
        createdFbUid = createdAuth.localId;
        targetFbUid = createdFbUid;
      }

      try {
        await appDb.run(
          `INSERT INTO profiles (
            id, firebase_uid, email, full_name, role, department, department_id, phone,
            register_number, roll_number, institution, year_of_study, academic_year_id,
            batch_id, batch_name, username, is_active, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
          [
            targetId,
            targetFbUid || null,
            emailVal,
            fullNameVal,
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
      } catch (dbErr) {
        if (createdFbUid && saForCreate && env.FIREBASE_PROJECT_ID) {
          await deleteFirebaseUser(env.FIREBASE_PROJECT_ID, createdFbUid, saForCreate).catch(() => { });
        }
        throw dbErr;
      }

      if (!isAdmin && roleToSet === "student") {
        const admins = await appDb
          .all<{ id: string }>("SELECT id FROM profiles WHERE LOWER(role) = 'admin' AND is_active = 1")
          .catch(() => []);
        if (admins.length > 0) {
          await notifyUsers({
            appDb,
            env,
            recipients: admins.map((a) => ({ userId: a.id, link: "/admin/users" })),
            title: "New Student Registered",
            message: `A new student account was registered in ${resolvedDept || "EI HUB"}.`,
            type: "info",
            eventType: "new_student_registration",
            category: "system",
            defaultLink: "/admin/users",
            dedupKey: `new_student:${targetId}`,
          });
        }
      }
    }
    const updated = await appDb.getById<Record<string, unknown>>("profiles", targetId);
    if (!updated) throw new HttpError(404, "Profile not found.");
    return json(
      {
        ...updated,
        is_active: updated.is_active === 1 || updated.is_active === true,
      },
      200,
    );
  }

  if (path.startsWith("/api/profiles/") && path.endsWith("/retry-sync") && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const pid = path.slice("/api/profiles/".length, -"/retry-sync".length);
    const prof = await appDb.getById<{ id: string; firebase_uid: string; auth_sync_status?: string }>("profiles", pid);
    if (!prof) throw new HttpError(404, "Profile not found.");
    if (prof.auth_sync_status === "synced") {
      return json({ status: "already_synced", profile_id: pid }, 200);
    }
    const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    const res = await lookupFirebaseUser(env.FIREBASE_PROJECT_ID || "", prof.firebase_uid, sa);
    const newStatus = res.exists ? (res.disabled ? "disabled" : "synced") : "missing_in_firebase";
    await appDb.run("UPDATE profiles SET auth_sync_status = ?, updated_at = ? WHERE id = ?", [
      newStatus,
      new Date().toISOString(),
      pid,
    ]);
    return json({ status: newStatus, profile_id: pid, firebase_exists: res.exists }, 200);
  }

  if (path.startsWith("/api/profiles/") && method === "PUT") {
    const pid = path.slice("/api/profiles/".length);
    if (!isAdmin && pid !== user.id) throw new HttpError(403, "Not authorized to update this profile.");
    const body = (await parseJsonBody(request)) as {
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
    const currentProf = await appDb.getById<Record<string, unknown>>("profiles", pid);
    if (!currentProf) throw new HttpError(404, "Profile not found.");

    let resolvedDept = body.department !== undefined && body.department !== null ? sanitizeText(body.department, 120) : null;
    let resolvedDeptId = body.department_id !== undefined && body.department_id !== null ? sanitizeText(body.department_id, 120) : null;
    if (resolvedDeptId) {
      const deptRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM departments WHERE id = ? LIMIT 1",
        [resolvedDeptId],
      );
      if (!deptRow) throw new HttpError(400, "Invalid department ID.");
      if (deptRow.is_active === 0 && resolvedDeptId !== currentProf.department_id) {
        throw new HttpError(400, "Cannot assign an inactive department.");
      }
      resolvedDept = deptRow.name;
    } else if (resolvedDept) {
      const deptRow = await appDb.first<{ id: string; name: string }>(
        "SELECT id, name FROM departments WHERE normalized_name = ? LIMIT 1",
        [resolvedDept.toLowerCase()],
      );
      if (deptRow) {
        resolvedDeptId = deptRow.id;
        resolvedDept = deptRow.name;
      }
    }

    let resolvedYear = body.year_of_study !== undefined && body.year_of_study !== null ? sanitizeText(body.year_of_study, 64) : null;
    let resolvedYearId = body.academic_year_id !== undefined && body.academic_year_id !== null ? sanitizeText(body.academic_year_id, 120) : null;
    if (resolvedYearId) {
      const yrRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM academic_years WHERE id = ? LIMIT 1",
        [resolvedYearId],
      );
      if (!yrRow) throw new HttpError(400, "Invalid academic year ID.");
      if (yrRow.is_active === 0 && resolvedYearId !== currentProf.academic_year_id) {
        throw new HttpError(400, "Cannot assign an inactive academic year.");
      }
      resolvedYear = yrRow.name;
    } else if (resolvedYear) {
      const yrRow = await appDb.first<{ id: string; name: string }>(
        "SELECT id, name FROM academic_years WHERE normalized_name = ? LIMIT 1",
        [resolvedYear.toLowerCase()],
      );
      if (yrRow) {
        resolvedYearId = yrRow.id;
        resolvedYear = yrRow.name;
      }
    }

    let resolvedBatchName = body.batch_name !== undefined && body.batch_name !== null ? sanitizeText(body.batch_name, 64) : null;
    let resolvedBatchId = body.batch_id !== undefined && body.batch_id !== null ? sanitizeText(body.batch_id, 120) : null;
    if (resolvedBatchId) {
      const batchRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE id = ? LIMIT 1",
        [resolvedBatchId],
      );
      if (!batchRow) throw new HttpError(400, "Invalid batch ID.");
      if (batchRow.is_active === 0 && resolvedBatchId !== currentProf.batch_id) {
        throw new HttpError(400, "Cannot assign an inactive batch.");
      }
      resolvedBatchName = batchRow.name;
    } else if (resolvedBatchName) {
      const batchRow = await appDb.first<{ id: string; name: string; is_active: number }>(
        "SELECT id, name, is_active FROM batches WHERE normalized_name = ? LIMIT 1",
        [resolvedBatchName.toLowerCase()],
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
    const prevActive = currentProf.is_active === 1 || currentProf.is_active === true ? 1 : 0;
    const fbUid = typeof currentProf.firebase_uid === "string" ? currentProf.firebase_uid.trim() : "";
    let saForDisable: ServiceAccountCreds | null = null;
    let syncedFirebaseDisabled = false;
    if (
      isAdmin &&
      safeActive !== null &&
      safeActive !== prevActive &&
      isValidFirebaseUid(fbUid) &&
      env.FIREBASE_SERVICE_ACCOUNT_JSON &&
      env.FIREBASE_PROJECT_ID
    ) {
      saForDisable = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      await setFirebaseUserDisabled(env.FIREBASE_PROJECT_ID, fbUid, safeActive === 0, saForDisable);
      syncedFirebaseDisabled = true;
    }

    const rawPhone = body.phone !== undefined ? body.phone : body.mobile_number;
    let ch = 0;
    try {
      ch = await appDb.run(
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
        WHERE id = ?`,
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
        ],
      );
    } catch (dbErr) {
      if (syncedFirebaseDisabled && saForDisable && env.FIREBASE_PROJECT_ID) {
        await setFirebaseUserDisabled(env.FIREBASE_PROJECT_ID, fbUid, prevActive === 0, saForDisable).catch(() => { });
      }
      throw dbErr;
    }
    if (ch === 0) throw new HttpError(404, "Profile not found.");
    const updated = await appDb.getById<Record<string, unknown>>("profiles", pid);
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

  if (path.startsWith("/api/profiles/") && path.endsWith("/activate") && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required to activate users.");
    await ensureAuditLogsColumns(db);
    await ensureProfileSuspensionColumns(db);
    const pid = sanitizeText(path.slice("/api/profiles/".length, -"/activate".length), 100);
    const prof = await appDb.getById<Record<string, unknown>>("profiles", pid);
    if (!prof) throw new HttpError(404, "User profile not found.");
    const curActive = prof.is_active === 1 || prof.is_active === true;
    if (curActive) throw new HttpError(400, "User account is already active.");

    const permDelJob = await appDb
      .first<{ op_id: string }>(
        "SELECT op_id FROM account_deletion_jobs WHERE profile_id = ? AND deletion_mode = 'delete' AND status IN ('pending', 'in_progress', 'completed') LIMIT 1",
        [pid],
      )
      .catch(() => null);
    if (permDelJob) {
      throw new HttpError(409, "Cannot activate an account scheduled for or marked as permanently deleted.");
    }

    const fbUid = typeof prof.firebase_uid === "string" ? prof.firebase_uid.trim() : "";
    let sa: ServiceAccountCreds | null = null;
    let syncedFirebase = false;
    if (isValidFirebaseUid(fbUid) && env.FIREBASE_SERVICE_ACCOUNT_JSON && env.FIREBASE_PROJECT_ID) {
      sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      await setFirebaseUserDisabled(env.FIREBASE_PROJECT_ID, fbUid, false, sa);
      syncedFirebase = true;
    }

    const now = new Date().toISOString();
    const audDetails = JSON.stringify({
      admin_id: user.id,
      admin_name: user.full_name,
      target_user_id: pid,
      target_email: String(prof.email || ""),
      action: "activate",
      firebase_synced: syncedFirebase,
      activated_at: now,
    });
    try {
      await appDb.batch([
        { sql: "UPDATE profiles SET is_active = 1, suspended_reason = NULL, suspended_at = NULL, updated_at = ? WHERE id = ?", params: [now, pid] },
        {
          sql: auditLogsHasTenantIdDbs.has(db)
            ? "INSERT INTO audit_logs (id, tenant_id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, 'default', ?, ?, 'profile.activate', 'profile', ?, ?, ?, ?)"
            : "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'profile.activate', 'profile', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, pid, audDetails, audDetails, now],
        },
      ]);
    } catch (err) {
      if (syncedFirebase && sa && env.FIREBASE_PROJECT_ID) {
        await setFirebaseUserDisabled(env.FIREBASE_PROJECT_ID, fbUid, true, sa).catch(() => {});
      }
      throw err;
    }

    const updated = await appDb.getById<Record<string, unknown>>("profiles", pid);
    return json(
      {
        id: pid,
        is_active: true,
        activated: true,
        firebase_synced: syncedFirebase,
        user: updated ? { ...updated, is_active: true } : { id: pid, is_active: true },
      },
      200,
    );
  }

  if (path.startsWith("/api/profiles/") && path.endsWith("/suspend") && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required to suspend users.");
    await ensureAuditLogsColumns(db);
    await ensureProfileSuspensionColumns(db);
    const pid = sanitizeText(path.slice("/api/profiles/".length, -"/suspend".length), 100);
    if (pid === user.id) throw new HttpError(400, "You cannot suspend your own profile.");
    const prof = await appDb.getById<Record<string, unknown>>("profiles", pid);
    if (!prof) throw new HttpError(404, "User profile not found.");
    const curActive = prof.is_active === 1 || prof.is_active === true;
    if (!curActive) throw new HttpError(400, "User account is already suspended.");
    const body = (await parseJsonBody(request).catch(() => ({}))) as { reason?: string };
    const suspendReason = sanitizeText(body?.reason || "Suspended by administrator", 200) || "Suspended by administrator";

    const fbUid = typeof prof.firebase_uid === "string" ? prof.firebase_uid.trim() : "";
    let sa: ServiceAccountCreds | null = null;
    let syncedFirebase = false;
    if (isValidFirebaseUid(fbUid) && env.FIREBASE_SERVICE_ACCOUNT_JSON && env.FIREBASE_PROJECT_ID) {
      sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
      await setFirebaseUserDisabled(env.FIREBASE_PROJECT_ID, fbUid, true, sa);
      syncedFirebase = true;
    }

    const now = new Date().toISOString();
    const audDetails = JSON.stringify({
      admin_id: user.id,
      admin_name: user.full_name,
      target_user_id: pid,
      target_email: String(prof.email || ""),
      action: "suspend",
      firebase_synced: syncedFirebase,
      suspended_at: now,
    });
    try {
      await appDb.batch([
        { sql: "UPDATE profiles SET is_active = 0, suspended_reason = ?, suspended_at = ?, updated_at = ? WHERE id = ?", params: [suspendReason, now, now, pid] },
        {
          sql: auditLogsHasTenantIdDbs.has(db)
            ? "INSERT INTO audit_logs (id, tenant_id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, 'default', ?, ?, 'profile.suspend', 'profile', ?, ?, ?, ?)"
            : "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'profile.suspend', 'profile', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, pid, audDetails, audDetails, now],
        },
      ]);
    } catch (err) {
      if (syncedFirebase && sa && env.FIREBASE_PROJECT_ID) {
        await setFirebaseUserDisabled(env.FIREBASE_PROJECT_ID, fbUid, false, sa).catch(() => {});
      }
      throw err;
    }

    const updated = await appDb.getById<Record<string, unknown>>("profiles", pid);
    return json(
      {
        id: pid,
        is_active: false,
        suspended: true,
        firebase_synced: syncedFirebase,
        user: updated ? { ...updated, is_active: false } : { id: pid, is_active: false },
      },
      200,
    );
  }

  if (path === "/api/profiles/bulk-delete" && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    await ensureAuditLogsColumns(db);
    const body = (await parseJsonBody(request)) as { user_ids?: unknown };
    const rawIds = Array.isArray(body?.user_ids) ? body.user_ids : [];
    const uniqueIds = Array.from(
      new Set(
        rawIds
          .map((id) => sanitizeText(id, 100))
          .filter((id) => id.length > 0),
      ),
    ).slice(0, 100);
    if (uniqueIds.length === 0) {
      throw new HttpError(400, "At least one user ID is required for bulk deletion.");
    }

    const sa =
      env.FIREBASE_SERVICE_ACCOUNT_JSON && env.FIREBASE_PROJECT_ID
        ? parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON)
        : null;

    const deleted: Array<{ id: string; email: string; full_name: string }> = [];
    const failed: Array<{ id: string; email?: string; full_name?: string; reason: string }> = [];

    for (const pid of uniqueIds) {
      if (pid === user.id) {
        failed.push({ id: pid, reason: "You cannot delete your own profile." });
        continue;
      }

      const prof = await appDb.getById<{
        id: string;
        firebase_uid: string;
        is_active: number | boolean;
        email?: string;
        full_name?: string;
        role?: string;
        is_platform_admin?: number | boolean;
      }>("profiles", pid);

      if (!prof) {
        failed.push({ id: pid, reason: "Profile not found." });
        continue;
      }

      const isCurActive = prof.is_active === 1 || prof.is_active === true;
      if (isCurActive) {
        failed.push({
          id: pid,
          email: prof.email,
          full_name: prof.full_name,
          reason: "Only suspended users can be deleted in bulk.",
        });
        continue;
      }

      if (prof.is_platform_admin === 1 || prof.is_platform_admin === true) {
        failed.push({
          id: pid,
          email: prof.email,
          full_name: prof.full_name,
          reason: "Protected administrator account cannot be deleted.",
        });
        continue;
      }

      const [activeLoansByStatus, activeLoansByReturnTs] = await Promise.all([
        appDb.first<{ id: string }>(
          "SELECT id FROM requests WHERE student_id = ? AND status IN ('pending', 'approved', 'overdue', 'partially-returned', 'return-pending', 'return-requested', 'return_requested', 'return-approved', 'return-rejected') LIMIT 1",
          [pid],
        ),
        appDb.first<{ id: string }>(
          "SELECT id FROM requests WHERE student_id = ? AND return_requested_at IS NOT NULL AND returned_at IS NULL AND status NOT IN ('returned', 'rejected') LIMIT 1",
          [pid],
        ),
      ]);
      if (activeLoansByStatus || activeLoansByReturnTs) {
        failed.push({
          id: pid,
          email: prof.email,
          full_name: prof.full_name,
          reason: "User has active borrowed components or pending requests.",
        });
        continue;
      }

      if (!isValidFirebaseUid(prof.firebase_uid)) {
        failed.push({
          id: pid,
          email: prof.email,
          full_name: prof.full_name,
          reason: "Profile has invalid or missing firebase_uid for deletion.",
        });
        continue;
      }

      try {
        let firebaseDeleted = false;
        let firestoreDeleted = false;
        if (sa && env.FIREBASE_PROJECT_ID) {
          const [authRes, fsRes] = await Promise.all([
            deleteFirebaseUser(env.FIREBASE_PROJECT_ID, prof.firebase_uid, sa),
            deleteFirestoreUserDoc(env.FIREBASE_PROJECT_ID, prof.firebase_uid, sa),
          ]);
          firebaseDeleted = Boolean(authRes.deleted);
          firestoreDeleted = Boolean(fsRes.deleted);
        }

        const now = new Date().toISOString();
        const audDetails = JSON.stringify({
          admin_id: user.id,
          admin_name: user.full_name,
          target_user_id: pid,
          target_role: String(prof.role || ""),
          firebase_deleted: firebaseDeleted,
          firestore_deleted: firestoreDeleted,
          deleted_at: now,
          bulk: true,
        });

        await appDb.batch([
          { sql: "DELETE FROM notifications WHERE user_id = ?", params: [pid] },
          { sql: "DELETE FROM account_deletion_jobs WHERE profile_id = ?", params: [pid] },
          { sql: "DELETE FROM profiles WHERE id = ?", params: [pid] },
          {
            sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'profile.bulk_permanent_delete', 'profile', ?, ?, ?, ?)",
            params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, pid, audDetails, audDetails, now],
          },
        ]);

        deleted.push({
          id: pid,
          email: prof.email || "",
          full_name: prof.full_name || "",
        });
      } catch (err) {
        failed.push({
          id: pid,
          email: prof.email,
          full_name: prof.full_name,
          reason: err instanceof Error ? err.message : "Failed to delete user.",
        });
      }
    }

    return json(
      {
        deleted,
        failed,
        deleted_ids: deleted.map((d) => d.id),
        deleted_count: deleted.length,
        failed_count: failed.length,
      },
      200,
    );
  }

  if (
    (path.startsWith("/api/profiles/") && method === "DELETE") ||
    (path.startsWith("/api/profiles/") && path.endsWith("/permanent-delete") && method === "POST")
  ) {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    await ensureAuditLogsColumns(db);
    const reqUrlObj = new URL(request.url);
    const isPermanentReq =
      path.endsWith("/permanent-delete") || reqUrlObj.searchParams.get("permanent") === "true";
    const pid = sanitizeText(
      path.endsWith("/permanent-delete")
        ? path.slice("/api/profiles/".length, -"/permanent-delete".length)
        : path.slice("/api/profiles/".length),
      100,
    );
    if (pid === user.id) throw new HttpError(400, "You cannot delete your own profile.");
    const prof = await appDb.getById<{ id: string; firebase_uid: string; is_active: number | boolean; email?: string; role?: string }>("profiles", pid);
    if (!prof) throw new HttpError(404, "Profile not found.");

    const [activeLoansByStatus, activeLoansByReturnTs] = await Promise.all([
      appDb.first<{ id: string }>(
        "SELECT id FROM requests WHERE student_id = ? AND status IN ('pending', 'approved', 'overdue', 'partially-returned', 'return-pending', 'return-requested', 'return_requested', 'return-approved', 'return-rejected') LIMIT 1",
        [pid],
      ),
      appDb.first<{ id: string }>(
        "SELECT id FROM requests WHERE student_id = ? AND return_requested_at IS NOT NULL AND returned_at IS NULL AND status NOT IN ('returned', 'rejected') LIMIT 1",
        [pid],
      ),
    ]);
    const activeLoans = activeLoansByStatus || activeLoansByReturnTs;
    if (activeLoans) {
      throw new HttpError(400, "Cannot delete profile: User has active borrowed components or pending requests.");
    }

    if (isPermanentReq) {
      const isCurActive = prof.is_active === 1 || prof.is_active === true;
      if (isCurActive) {
        throw new HttpError(400, "Only suspended users can be permanently deleted. Suspend the user first.");
      }
      if (!isValidFirebaseUid(prof.firebase_uid)) {
        throw new HttpError(400, "Profile has invalid or missing firebase_uid for deletion.");
      }
      let firebaseDeleted = false;
      let firestoreDeleted = false;
      if (env.FIREBASE_SERVICE_ACCOUNT_JSON && env.FIREBASE_PROJECT_ID) {
        const sa = parseServiceAccount(env.FIREBASE_SERVICE_ACCOUNT_JSON);
        const [authRes, fsRes] = await Promise.all([
          deleteFirebaseUser(env.FIREBASE_PROJECT_ID, prof.firebase_uid, sa),
          deleteFirestoreUserDoc(env.FIREBASE_PROJECT_ID, prof.firebase_uid, sa),
        ]);
        firebaseDeleted = Boolean(authRes.deleted);
        firestoreDeleted = Boolean(fsRes.deleted);
      }

      const now = new Date().toISOString();
      const audDetails = JSON.stringify({
        admin_id: user.id,
        admin_name: user.full_name,
        target_user_id: pid,
        target_role: String(prof.role || ""),
        firebase_deleted: firebaseDeleted,
        firestore_deleted: firestoreDeleted,
        deleted_at: now,
      });

      const batchStmts: Array<{ sql: string; params: unknown[] }> = [
        { sql: "DELETE FROM notifications WHERE user_id = ?", params: [pid] },
        { sql: "DELETE FROM account_deletion_jobs WHERE profile_id = ?", params: [pid] },
        { sql: "DELETE FROM profiles WHERE id = ?", params: [pid] },
        {
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'profile.permanent_delete', 'profile', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, pid, audDetails, audDetails, now],
        },
      ];
      await appDb.batch(batchStmts);
      return json(
        {
          id: pid,
          deleted: true,
          permanently_deleted: true,
          firebase_deleted: firebaseDeleted,
          firestore_deleted: firestoreDeleted,
        },
        200,
      );
    }
    const [histReqStu, histReqRev, histReqRetRev, histLog, histPo, histRetStu, histRetRev] = await Promise.all([
      appDb.first<{ id: string }>("SELECT id FROM requests WHERE student_id = ? LIMIT 1", [pid]),
      appDb.first<{ id: string }>("SELECT id FROM requests WHERE reviewed_by = ? LIMIT 1", [pid]),
      appDb.first<{ id: string }>("SELECT id FROM requests WHERE return_reviewed_by = ? LIMIT 1", [pid]),
      appDb.first<{ id: string }>("SELECT id FROM audit_logs WHERE user_id = ? LIMIT 1", [pid]),
      appDb.first<{ id: string }>("SELECT id FROM purchase_orders WHERE purchased_by = ? LIMIT 1", [pid]),
      appDb.first<{ id: string }>("SELECT id FROM return_requests WHERE student_id = ? LIMIT 1", [pid]),
      appDb.first<{ id: string }>("SELECT id FROM return_requests WHERE reviewed_by = ? LIMIT 1", [pid]),
    ]);
    const hasHistory = Boolean(histReqStu || histReqRev || histReqRetRev || histLog || histPo || histRetStu || histRetRev);
    const deletionMode = hasHistory ? "deactivate" : "delete";
    if (!isValidFirebaseUid(prof.firebase_uid)) {
      throw new HttpError(400, "Profile has invalid or missing firebase_uid for deletion.");
    }
    const existing = await appDb.first<{ op_id: string; status: string }>(
      "SELECT op_id, status FROM account_deletion_jobs WHERE profile_id = ? AND status IN ('pending', 'in_progress', 'completed') ORDER BY created_at DESC LIMIT 1",
      [pid],
    );
    if (existing) {
      return json({ id: pid, op_id: existing.op_id, status: existing.status, queued: true, idempotent: true }, 200);
    }
    const now = new Date().toISOString();
    const opId = `op_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const audId = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    await appDb.batch([
      hasHistory
        ? { sql: "UPDATE profiles SET is_active = 0, updated_at = ? WHERE id = ?", params: [now, pid] }
        : { sql: "DELETE FROM profiles WHERE id = ?", params: [pid] },
      {
        sql: "INSERT INTO account_deletion_jobs (profile_id, op_id, firebase_uid, deletion_mode, requires_auth_cleanup, requires_firestore_cleanup, auth_done, firestore_done, status, attempts, max_attempts, created_at, updated_at) VALUES (?, ?, ?, ?, 1, 1, 0, 0, 'pending', 0, 5, ?, ?)",
        params: [pid, opId, prof.firebase_uid, deletionMode, now, now],
      },
      {
        sql: "INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, ?, 'profile.deletion_queued', ?, ?)",
        params: [audId, user.id, JSON.stringify({ entity_type: "profile", entity_id: pid, deletion_mode: deletionMode }), now],
      },
    ]);
    return json({ id: pid, op_id: opId, status: "pending", deletion_mode: deletionMode, queued: true }, 202);
  }

  if (path === "/api/account-deletions" && method === "GET") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const url = new URL(request.url);
    const { limit, cursor } = await parseTimestampPagination(
      url,
      "account_deletion_jobs",
      env,
      100,
      500,
    );
    const cursorSql = cursor ? " WHERE (COALESCE(created_at, ''), op_id) < (?, ?)" : "";
    const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
    const fetched = await appDb.all<Record<string, unknown>>(
      `SELECT * FROM account_deletion_jobs${cursorSql} ORDER BY created_at DESC, op_id DESC LIMIT ?`,
      [...cursorParams, limit + 1],
    );
    const hasMore = fetched.length > limit;
    const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
    const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
    const nextCursor =
      hasMore && lastRow
        ? await buildTimestampCursor(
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
    const result = await claimAndRunDeletionJob(opId, true, appDb, db, env);
    return json(result, 200);
  }

  if (path === "/api/account-deletions/process-pending" && method === "POST") {
    if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
    const result = await processPendingAccountDeletions(db, env);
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
        scope,
        env,
        200,
        500,
      );
    const whereParts: string[] = isFacultyOrAdmin ? [] : ["student_id = ?"];
    const baseParams: unknown[] = isFacultyOrAdmin ? [] : [user.id];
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
    const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
    const offset = usePagePagination ? (pageParam - 1) * pageLimit : 0;
    const [countRow, fetched] = await Promise.all([
      usePagePagination
        ? appDb.first<{ total: number }>(
          `SELECT COUNT(*) AS total FROM return_requests ${whereClause}`,
          baseParams,
        ).catch(() => null)
        : Promise.resolve(null),
      appDb.all<Record<string, unknown>>(
        `SELECT * FROM return_requests ${whereClause} ORDER BY submitted_at DESC, id DESC LIMIT ?${usePagePagination ? " OFFSET ?" : ""}`,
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
      const rows = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, request_code, student_id, component_id, quantity, status, notes, requested_at, reviewed_by, reviewed_at, returned_at, return_reviewed_by, created_at FROM requests WHERE id IN (${ph})`,
          [...chunk],
        )
        .catch(() => []);
      for (const r of rows) origReqById.set(String(r.id), r);
    }

    const rriByRetId = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < retIds.length; i += 80) {
      const chunk = retIds.slice(i, i + 80);
      const ph = chunk.map(() => "?").join(",");
      const rows = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, return_request_id, request_item_id, component_id, return_qty, approved_qty FROM return_request_items WHERE return_request_id IN (${ph})`,
          [...chunk],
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
      const rows = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, request_id, component_id, requested_qty, approved_qty, returned_qty, status FROM request_items WHERE request_id IN (${ph})`,
          [...chunk],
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
      const rows = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, full_name, email, phone, role, faculty_id, register_number, roll_number, department, year_of_study, batch_name FROM profiles WHERE id IN (${ph})`,
          [...chunk],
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
      const rows = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, name, category, image_url, location FROM components WHERE id IN (${ph})`,
          [...chunk],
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
        student_phone: isFacultyOrAdmin ? (stu?.phone ?? null) : undefined,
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
        reviewed_at: rr.reviewed_at ?? null,
        return_reviewed_by: rr.reviewed_by ?? orig?.return_reviewed_by ?? null,
        return_reviewed_by_name: retRev?.full_name ?? null,
        return_reviewed_by_role: retRev?.role ?? null,
        return_reviewed_by_faculty_id: retRev?.faculty_id ?? retRev?.id ?? (rr.reviewed_by ? String(rr.reviewed_by) : null),
        return_reviewed_by_email: retRev?.email ?? null,
        faculty_remarks: rr.faculty_remarks ?? "",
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
    const rr = await appDb.getById<{ id: string; original_request_id: string; original_request_code: string; return_code: string; status: string }>("return_requests", retId);
    if (!rr) return null;
    if ((rr.status || "").toLowerCase() !== "pending") throw new HttpError(400, "Return request already processed.");
    const rriRows = await appDb.all<{ id: string; request_item_id: string; component_id: string; return_qty: number }>(
      "SELECT id, request_item_id, component_id, return_qty FROM return_request_items WHERE return_request_id = ?",
      [retId],
    );
    const reqItemRows = await appDb.all<{ id: string; approved_qty: number; returned_qty: number; status: string }>(
      "SELECT id, approved_qty, returned_qty, status FROM request_items WHERE request_id = ?",
      [rr.original_request_id],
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
    const ch = await appDb.run(
      "UPDATE return_requests SET status = 'approved', faculty_remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND LOWER(COALESCE(status, 'pending')) = 'pending'",
      [rem, user.id, nowIso, nowIso, retId],
    );
    if (ch === 0) throw new HttpError(400, "Return request already processed.");

    const returnedDeltaByItem = new Map<string, number>();
    const atomicStmts: Array<{ sql: string; params: unknown[] }> = [];
    for (const rri of rriRows) {
      const qty = Number(rri.return_qty ?? 0);
      returnedDeltaByItem.set(rri.request_item_id, (returnedDeltaByItem.get(rri.request_item_id) ?? 0) + qty);
      atomicStmts.push(
        { sql: "UPDATE return_request_items SET approved_qty = ? WHERE id = ?", params: [qty, rri.id] },
        {
          sql: "UPDATE request_items SET returned_qty = returned_qty + ?, status = CASE WHEN returned_qty + ? >= approved_qty THEN 'returned' ELSE 'partially-returned' END, updated_at = ? WHERE id = ?",
          params: [qty, qty, nowIso, rri.request_item_id],
        },
      );
      if (shouldRestock) {
        atomicStmts.push({
          sql: "UPDATE components SET available_stock = MIN(total_stock, available_stock + ?), updated_at = ? WHERE id = ?",
          params: [qty, nowIso, rri.component_id],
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
      sql: "UPDATE requests SET status = ?, returned_at = CASE WHEN ? = 'returned' THEN ? ELSE returned_at END, return_reviewed_by = ? WHERE id = ?",
      params: [nextParent, nextParent, nowIso, user.id, rr.original_request_id],
    });
    await appDb.batch(atomicStmts);

    const dispatchReturnApproveNotification = async () => {
      try {
        const rrFull = await appDb
          .first<{ student_id: string; return_code: string }>(
            "SELECT student_id, return_code FROM return_requests WHERE id = ? LIMIT 1",
            [retId],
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
            appDb,
            env,
            recipients: [{ userId: rrFull.student_id, link: `/student/return?returnId=${encodeURIComponent(retId)}` }],
            title: isFullyCompleted ? "Return Completed" : remainingOut > 0 ? "Partial Return Accepted" : "Return Accepted",
            message: msg,
            type: "success",
            eventType: isFullyCompleted ? "return_completed" : remainingOut > 0 ? "return_partially_accepted" : "return_accepted",
            category: "return",
            defaultLink: `/student/return?returnId=${encodeURIComponent(retId)}`,
            requestId: rr.original_request_id,
            returnId: retId,
            dedupKey: `ret_approve:${retId}`,
            waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
          });
        }
      } catch {
        // Non-fatal notification failure
      }
    };
    if (ctx?.waitUntil) {
      ctx.waitUntil(dispatchReturnApproveNotification());
    } else {
      await dispatchReturnApproveNotification();
    }

    return {
      id: retId,
      status: "approved",
      return_record_status: "approved",
      return_status: "completed",
      parent_status: nextParent,
      restocked: shouldRestock,
      reviewed_by: user.id,
      reviewed_by_name: user.full_name,
      reviewed_by_role: user.role,
      reviewed_at: nowIso,
      faculty_remarks: rem,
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
    const rr = await appDb.getById<{ id: string; original_request_id: string; status: string }>("return_requests", retId);
    if (!rr) throw new HttpError(404, "Return request not found.");
    if ((rr.status || "").toLowerCase() !== "pending") throw new HttpError(400, "Return request already processed.");
    const body = (await request.json().catch(() => ({}))) as { remarks?: string; reason?: string; notes?: string };
    const rem = sanitizeText(body.remarks || body.reason || body.notes || "Return request rejected", 500);
    const nowIso = new Date().toISOString();
    const ch = await appDb.run(
      "UPDATE return_requests SET status = 'rejected', faculty_remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND LOWER(COALESCE(status, 'pending')) = 'pending'",
      [rem, user.id, nowIso, nowIso, retId],
    );
    if (ch === 0) throw new HttpError(400, "Return request already processed.");
    const items = await appDb.all<{ returned_qty: number }>(
      "SELECT returned_qty FROM request_items WHERE request_id = ? AND status != 'rejected'",
      [rr.original_request_id],
    );
    const totRet = items.reduce((a, b) => a + Number(b.returned_qty ?? 0), 0);
    const nextParent = totRet > 0 ? "partially-returned" : "return-rejected";
    await appDb.run(
      "UPDATE requests SET status = ?, return_reviewed_by = ? WHERE id = ? AND LOWER(COALESCE(status, '')) IN ('return-pending', 'return-requested', 'return_requested')",
      [nextParent, user.id, rr.original_request_id],
    );
    const rrFull = await appDb
      .first<{ student_id: string; return_code: string }>(
        "SELECT student_id, return_code FROM return_requests WHERE id = ? LIMIT 1",
        [retId],
      )
      .catch(() => null);
    if (rrFull?.student_id) {
      await notifyUsers({
        appDb,
        env,
        recipients: [{ userId: rrFull.student_id, link: `/student/return?returnId=${encodeURIComponent(retId)}` }],
        title: "Return Request Rejected",
        message: `Your return request ${rrFull.return_code || retId} was rejected. Reason: ${rem || "Rejected during review"}.`,
        type: "error",
        eventType: "return_rejected",
        category: "return",
        defaultLink: `/student/return?returnId=${encodeURIComponent(retId)}`,
        requestId: rr.original_request_id,
        returnId: retId,
        dedupKey: `ret_reject:${retId}`,
        waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
      });
    }
    return json({
      id: retId,
      status: "rejected",
      return_record_status: "rejected",
      return_status: "rejected",
      parent_status: nextParent,
      reviewed_by: user.id,
      reviewed_by_name: user.full_name,
      reviewed_by_role: user.role,
      reviewed_at: nowIso,
      faculty_remarks: rem,
    }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-request") && method === "POST") {
    const reqId = path.slice("/api/requests/".length, -"/return-request".length);
    const row = await appDb.getById<{ id: string; student_id: string; status: string; request_code?: string; component_id?: string; quantity?: number }>("requests", reqId);
    if (!row) throw new HttpError(404, "Request not found.");
    if (!isFacultyOrAdmin && row.student_id !== user.id) throw new HttpError(403, "Access denied.");
    if (!["approved", "overdue", "partially-returned", "return-rejected"].includes((row.status || "").toLowerCase())) {
      throw new HttpError(400, "Only approved requests can be requested for return.");
    }
    const existingReturn = await appDb
      .first<{ id: string; return_code: string; status: string }>(
        "SELECT id, return_code, status FROM return_requests WHERE original_request_id = ? AND LOWER(COALESCE(status, 'pending')) = 'pending' LIMIT 1",
        [reqId],
      )
      .catch(() => null);
    if (existingReturn) {
      throw new HttpError(
        409,
        `A return request (${existingReturn.return_code}) is already pending approval for this request.`,
      );
    }
    const body = (await parseJsonBody(request)) as {
      condition?: string;
      description?: string;
      notes?: string;
      items?: Array<{ request_item_id?: string; component_id?: string; quantity?: number }>;
    };
    const nowIso = new Date().toISOString();
    if (Array.isArray(body.items) && body.items.length > 0) {
      let riRows = await appDb.all<{ id: string; component_id: string; approved_qty: number; returned_qty: number }>(
        "SELECT id, component_id, approved_qty, returned_qty FROM request_items WHERE request_id = ?",
        [reqId],
      );
      if (riRows.length === 0 && row.component_id) {
        const legacyQty = Math.max(1, Number(row.quantity ?? 1));
        const legacyRiId = `ri_${reqId}`;
        await appDb.run(
          "INSERT OR IGNORE INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)",
          [legacyRiId, reqId, row.component_id, legacyQty, legacyQty, (row.status || "approved").toLowerCase(), nowIso, nowIso],
        );
        riRows = await appDb.all<{ id: string; component_id: string; approved_qty: number; returned_qty: number }>(
          "SELECT id, component_id, approved_qty, returned_qty FROM request_items WHERE request_id = ?",
          [reqId],
        );
      }
      const byRi = new Map(riRows.map((x) => [x.id, x]));
      const byComp = new Map(riRows.map((x) => [x.component_id, x]));
      const pendingQtyRows = await appDb
        .all<{ request_item_id: string; pending_qty: number }>(
          `SELECT rri.request_item_id, SUM(rri.return_qty) AS pending_qty
           FROM return_request_items rri
           JOIN return_requests rr ON rr.id = rri.return_request_id
           WHERE rr.original_request_id = ? AND LOWER(COALESCE(rr.status, 'pending')) = 'pending'
           GROUP BY rri.request_item_id`,
          [reqId],
        )
        .catch(() => []);
      const pendingByRi = new Map(pendingQtyRows.map((p) => [p.request_item_id, Number(p.pending_qty ?? 0)]));
      const validatedItems: Array<{ ri_id: string; component_id: string; qty: number }> = [];
      for (const it of body.items) {
        const ri = (it.request_item_id ? byRi.get(it.request_item_id) : undefined) || (it.component_id ? byComp.get(it.component_id) : undefined);
        if (!ri) throw new HttpError(400, "Component does not belong to this original request.");
        const q = Number(it.quantity ?? 0);
        const pendingReserved = pendingByRi.get(ri.id) ?? 0;
        const maxOut = Math.max(0, Number(ri.approved_qty) - Number(ri.returned_qty) - pendingReserved);
        if (!Number.isInteger(q) || q <= 0 || q > maxOut) {
          throw new HttpError(400, "Invalid return quantity.");
        }
        validatedItems.push({ ri_id: ri.id, component_id: ri.component_id, qty: q });
      }
      const retId = `ret_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const retCode = `RET-${Date.now().toString().slice(-4)}`;
      const condText = sanitizeText(body.condition || "Good Working Condition", 120);
      const remarksText = sanitizeText(body.description || body.notes || "", 500);
      const batchStmts: Array<{ sql: string; params: unknown[] }> = [
        {
          sql: "INSERT INTO return_requests (id, return_code, original_request_id, original_request_code, student_id, status, condition, student_remarks, faculty_remarks, submitted_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, '', ?, ?, ?)",
          params: [retId, retCode, reqId, row.request_code || reqId, row.student_id, condText, remarksText, nowIso, nowIso, nowIso],
        },
        ...validatedItems.map((v) => ({
          sql: "INSERT INTO return_request_items (id, return_request_id, request_item_id, component_id, return_qty, approved_qty, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)",
          params: [`rri_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, retId, v.ri_id, v.component_id, v.qty, nowIso],
        })),
        {
          sql: "UPDATE requests SET status = 'return-pending', return_requested_at = COALESCE(return_requested_at, ?) WHERE id = ?",
          params: [nowIso, reqId],
        },
      ];
      try {
        await appDb.batch(batchStmts);
      } catch (dbErr) {
        console.error("[ReturnRequestError]", reqId, dbErr instanceof Error ? dbErr.message : String(dbErr));
        throw new HttpError(500, "Failed to save return request to database.");
      }

      const dispatchNotifications = async () => {
        try {
          const stuProf = await appDb
            .getById<{ full_name?: string; department?: string }>("profiles", row.student_id)
            .catch(() => null);
          const staffRecs = await getStaffRecipientsForDepartment(appDb, stuProf?.department);
          await Promise.allSettled([
            notifyUsers({
              appDb,
              env,
              recipients: [{ userId: row.student_id, link: `/student/return?returnId=${encodeURIComponent(retId)}` }],
              title: "Return Request Submitted",
              message: `Your return request ${retCode} has been submitted and is awaiting inspection.`,
              type: "info",
              eventType: "return_submitted",
              category: "return",
              defaultLink: `/student/return?returnId=${encodeURIComponent(retId)}`,
              requestId: reqId,
              returnId: retId,
              dedupKey: `ret_submit:${retId}`,
            }),
            staffRecs.length > 0
              ? notifyUsers({
                appDb,
                env,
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
              })
              : Promise.resolve(),
          ]);
        } catch (notifyErr) {
          console.error("[ReturnNotifyError]", retId, notifyErr instanceof Error ? notifyErr.message : String(notifyErr));
        }
      };

      if (ctx?.waitUntil) {
        ctx.waitUntil(dispatchNotifications());
      } else {
        await dispatchNotifications();
      }

      return json({ id: retId, return_code: retCode, original_request_id: reqId, original_request_code: row.request_code || reqId, status: "return-pending", return_status: "pending" }, 200);
    }

    const cond = sanitizeText(body.condition || "Good Working Condition", 120);
    const desc = sanitizeText(body.description || body.notes || "", 500);
    const note = desc ? `Condition reported by student: ${cond} | Description: ${desc}` : `Condition reported by student: ${cond}`;
    const ch = await appDb.run(
      "UPDATE requests SET status = 'return-requested', return_requested_at = ?, reject_reason = ?, return_reviewed_by = NULL, returned_at = NULL WHERE id = ? AND status IN ('approved', 'overdue', 'return-rejected')",
      [nowIso, note, reqId],
    );
    if (ch === 0) throw new HttpError(400, "Could not update request status to return-requested.");
    return json({ id: reqId, status: "return-requested", return_requested_at: nowIso }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-approve") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqId = path.slice("/api/requests/".length, -"/return-approve".length);
    const row = await appDb.getById<{ id: string; status: string; reject_reason?: string }>("requests", reqId);
    if (!row) throw new HttpError(404, "Request not found.");
    if (!["return-requested", "return_requested"].includes((row.status || "").toLowerCase())) {
      throw new HttpError(400, "Only pending return requests can be approved.");
    }
    const body = (await request.json().catch(() => ({}))) as { remarks?: string; notes?: string };
    const rem = sanitizeText(body.remarks || body.notes || "Return approved for physical inspection", 500);
    const base = row.reject_reason ? `${row.reject_reason} | Remarks: ${rem}` : `Remarks: ${rem}`;
    await appDb.run(
      "UPDATE requests SET status = 'return-approved', return_reviewed_by = ?, reject_reason = ? WHERE id = ? AND status IN ('return-requested', 'return_requested')",
      [user.id, base, reqId],
    );
    return json({ id: reqId, status: "return-approved" }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-reject") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqId = path.slice("/api/requests/".length, -"/return-reject".length);
    const row = await appDb.getById<{ id: string; status: string; reject_reason?: string }>("requests", reqId);
    if (!row) throw new HttpError(404, "Request not found.");
    if (!["return-requested", "return_requested", "return-approved"].includes((row.status || "").toLowerCase())) {
      throw new HttpError(400, "Only pending or approved return requests can be rejected.");
    }
    const body = (await request.json().catch(() => ({}))) as { remarks?: string; reason?: string; notes?: string };
    const rem = sanitizeText(body.remarks || body.reason || body.notes || "Return request rejected during review", 500);
    const base = row.reject_reason ? `${row.reject_reason} | Remarks: ${rem}` : `Remarks: ${rem}`;
    await appDb.run(
      "UPDATE requests SET status = 'return-rejected', return_reviewed_by = ?, reject_reason = ? WHERE id = ? AND status IN ('return-requested', 'return_requested', 'return-approved')",
      [user.id, base, reqId],
    );
    return json({ id: reqId, status: "return-rejected" }, 200);
  }

  if (path.startsWith("/api/requests/") && path.endsWith("/return-process") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqId = path.slice("/api/requests/".length, -"/return-process".length);
    const row = await appDb.getById<{ id: string; component_id: string; quantity: number; status: string; reject_reason?: string }>("requests", reqId);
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
    const ch = await appDb.run(
      "UPDATE requests SET status = 'returned', returned_at = ?, return_reviewed_by = ? WHERE id = ? AND status IN ('approved', 'overdue', 'return-requested', 'return_requested', 'return-approved')",
      [nowIso, user.id, reqId],
    );
    if (ch === 0) throw new HttpError(400, "Return already processed or invalid request status.");
    await appDb.run(
      "UPDATE components SET available_stock = MIN(total_stock, available_stock + ?), updated_at = ? WHERE id = ?",
      [row.quantity, nowIso, row.component_id],
    );
    return json({ id: reqId, status: "returned" }, 200);
  }

  if (path.startsWith("/api/purchase-orders/") && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const poId = sanitizeText(path.slice("/api/purchase-orders/".length), 80);
    const po = await appDb.getById<Record<string, unknown>>("purchase_orders", poId);
    if (!po) throw new HttpError(404, "Purchase order not found.");
    const [enriched] = await enrichPurchaseOrdersWithItems(appDb, db, [po]);
    return json(enriched, 200);
  }

  if (path.startsWith("/api/purchase-orders/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to edit purchase orders.");
    await ensurePurchaseOrderItemsTable(db);
    await ensureAuditLogsColumns(db);
    const poId = sanitizeText(path.slice("/api/purchase-orders/".length), 80);
    const body = (await parseJsonBody(request)) as {
      idempotency_key?: string;
      po_number?: string;
      purchased_at?: string;
      status?: string;
      supplier_name?: string;
      supplier_contact?: string;
      supplier_address?: string;
      supplier_gst?: string;
      invoice_ref?: string;
      invoice_number?: string;
      invoice_date?: string;
      due_date?: string;
      storage_location?: string;
      subtotal?: number | null;
      discount?: number | null;
      cgst?: number | null;
      sgst?: number | null;
      igst?: number | null;
      cess?: number | null;
      freight_charges?: number | null;
      packing_charges?: number | null;
      other_charges?: number | null;
      round_off?: number | null;
      quantity?: number;
      unit_cost?: number;
      replace_line_items?: boolean;
      line_items?: Array<{
        id?: string;
        component_id?: string | null;
        component_name?: string;
        description?: string;
        component_category?: string;
        hsn_code?: string;
        quantity?: number;
        unit?: string;
        unit_cost?: number;
        discount?: number;
        discount_amount?: number;
        tax_rate?: number;
        gst_amount?: number;
        additional_charges?: number;
        cabinet?: string;
        shelf?: string;
        location?: string;
        sku?: string;
        manufacturer?: string;
        model_number?: string;
        min_stock?: number;
        image_url?: string;
      }>;
    };

    const reqIdemKey = sanitizeText(body.idempotency_key || "", 80);
    if (reqIdemKey) {
      const existingUpd = await appDb
        .first<{ id: string }>(
          "SELECT id FROM audit_logs WHERE action = 'po.update' AND entity_id = ? AND CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.idempotency_key') END = ? LIMIT 1",
          [poId, reqIdemKey],
        )
        .catch(() => null);
      if (existingUpd) {
        const curPo = await appDb.getById<Record<string, unknown>>("purchase_orders", poId);
        const enrichedCur = curPo ? (await enrichPurchaseOrdersWithItems(appDb, db, [curPo]))[0] : { id: poId };
        return json({ ...enrichedCur, updated: true, already_applied: true }, 200);
      }
    }

    const po = await appDb.getById<{
      id: string;
      po_number?: string;
      component_id?: string;
      component_name?: string;
      component_category?: string;
      quantity?: number;
      supplier_name?: string;
      unit_cost?: number;
      total_cost?: number;
      status?: string;
      purchased_at?: string;
    }>("purchase_orders", poId);
    if (!po) throw new HttpError(404, "Purchase order not found.");

    const nextSupplier = body.supplier_name !== undefined ? sanitizeText(body.supplier_name, 120) : null;
    if (body.supplier_name !== undefined && !nextSupplier) throw new HttpError(400, "Supplier name cannot be empty.");
    const nextPoNumber = body.po_number !== undefined ? sanitizeText(body.po_number, 64) : null;
    if (body.po_number !== undefined && !nextPoNumber) throw new HttpError(400, "PO number cannot be empty.");
    if (nextPoNumber && nextPoNumber !== String(po.po_number || "")) {
      const dupPo = await appDb.first<{ id: string }>(
        "SELECT id FROM purchase_orders WHERE po_number = ? AND id != ? LIMIT 1",
        [nextPoNumber, poId],
      );
      if (dupPo) {
        throw new HttpError(409, `Duplicate purchase order number '${nextPoNumber}'.`);
      }
    }

    const nowIso = new Date().toISOString();
    const batchStmts: Array<{ sql: string; params: unknown[] }> = [];
    const existingLineItems = await appDb.all<{
      id: string;
      line_index: number;
      component_id: string | null;
      component_name: string;
      description: string;
      component_category: string;
      hsn_code: string;
      quantity: number;
      unit: string;
      unit_cost: number;
      discount: number;
      discount_amount: number;
      tax_rate: number;
      gst_amount: number;
      additional_charges: number;
      total_cost: number;
      cabinet: string;
      shelf: string;
      location: string;
    }>(
      "SELECT id, line_index, component_id, component_name, description, component_category, hsn_code, quantity, unit, unit_cost, discount, discount_amount, tax_rate, gst_amount, additional_charges, total_cost, cabinet, shelf, location FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY line_index ASC",
      [poId],
    );

    let finalTotalQty = 0;
    let finalSubtotal = 0;
    let finalTotalCost = 0;
    const stockDeltaByComp = new Map<string, number>();

    if (Array.isArray(body.line_items) && body.line_items.length > 0 && (existingLineItems.length > 0 || body.replace_line_items)) {
      const compCols = await getComponentsColumnSet(db);
      const existingLineById = new Map(existingLineItems.map((li) => [li.id, li]));
      const seenIds = new Set<string>();
      let nextLineIndex = 0;

      for (const reqItem of body.line_items) {
        nextLineIndex++;
        const rawLid = sanitizeText(reqItem.id || "", 80);
        const isLegacyFallbackLine = existingLineItems.length === 0 && rawLid === poId;
        const curLine = rawLid && !rawLid.startsWith("new_") && !isLegacyFallbackLine ? existingLineById.get(rawLid) : undefined;
        if (rawLid && !rawLid.startsWith("new_") && !isLegacyFallbackLine && !curLine) {
          throw new HttpError(400, `Line item '${rawLid}' does not belong to purchase order '${poId}'.`);
        }

        const nextName = reqItem.component_name !== undefined ? sanitizeText(reqItem.component_name, 120) : (curLine?.component_name || "");
        if (!nextName) throw new HttpError(400, "Component name is required for every line item.");
        const nextDesc = reqItem.description !== undefined ? sanitizeText(reqItem.description, 500) : (curLine?.description || "");
        const nextCat = reqItem.component_category !== undefined ? sanitizeText(reqItem.component_category, 80) || "General" : (curLine?.component_category || "General");
        const nextHsn = reqItem.hsn_code !== undefined ? sanitizeText(reqItem.hsn_code, 32) : (curLine?.hsn_code || "");
        const nextUnit = reqItem.unit !== undefined ? sanitizeText(reqItem.unit, 30) || "pcs" : (curLine?.unit || "pcs");
        const newQty = reqItem.quantity !== undefined ? Number(reqItem.quantity) : Number(curLine?.quantity ?? 1);
        const newUnitCost = reqItem.unit_cost !== undefined ? Number(reqItem.unit_cost) : Number(curLine?.unit_cost ?? 0);
        const nextDisc = reqItem.discount !== undefined ? Math.max(0, Math.min(100, Number(reqItem.discount) || 0)) : Number(curLine?.discount ?? 0);
        const nextTaxRate = reqItem.tax_rate !== undefined ? Math.max(0, Math.min(100, Number(reqItem.tax_rate) || 0)) : Number(curLine?.tax_rate ?? 0);
        const nextAddl = reqItem.additional_charges !== undefined ? Number(reqItem.additional_charges) || 0 : Number(curLine?.additional_charges ?? 0);
        const nextCab = reqItem.cabinet !== undefined ? sanitizeText(reqItem.cabinet, 40) : (curLine?.cabinet || "");
        const nextShelf = reqItem.shelf !== undefined ? sanitizeText(reqItem.shelf, 40) : (curLine?.shelf || "");
        const nextLoc =
          reqItem.location !== undefined
            ? sanitizeText(reqItem.location, 120)
            : (nextCab || nextShelf)
              ? [nextCab, nextShelf].filter(Boolean).join(", ")
              : (curLine?.location || "");

        if (!Number.isInteger(newQty) || newQty <= 0) {
          throw new HttpError(400, `Quantity for '${nextName}' must be a positive integer.`);
        }
        if (!Number.isFinite(newUnitCost) || newUnitCost < 0) {
          throw new HttpError(400, `Unit price for '${nextName}' cannot be negative.`);
        }

        const gross = newQty * newUnitCost;
        const discAmt = reqItem.discount_amount !== undefined ? Number(reqItem.discount_amount) || 0 : Number(((gross * nextDisc) / 100).toFixed(2));
        const taxable = Math.max(0, gross - discAmt);
        const gstAmt = reqItem.gst_amount !== undefined ? Number(reqItem.gst_amount) || 0 : Number(((taxable * nextTaxRate) / 100).toFixed(2));
        const lineTotal = Number((taxable + gstAmt + nextAddl).toFixed(2));

        finalTotalQty += newQty;
        finalSubtotal += Number(taxable.toFixed(2));
        finalTotalCost += lineTotal;

        if (curLine) {
          seenIds.add(curLine.id);
          const requestedCompId = reqItem.component_id !== undefined ? sanitizeText(reqItem.component_id || "", 64) : "";
          const targetCompId = requestedCompId || curLine.component_id || "";
          if (requestedCompId && curLine.component_id && requestedCompId !== curLine.component_id) {
            // Component changed from A -> B: reverse original contribution from A, add newQty to B
            stockDeltaByComp.set(
              curLine.component_id,
              (stockDeltaByComp.get(curLine.component_id) || 0) - Number(curLine.quantity),
            );
            stockDeltaByComp.set(
              requestedCompId,
              (stockDeltaByComp.get(requestedCompId) || 0) + newQty,
            );
          } else {
            const diff = newQty - Number(curLine.quantity);
            if (targetCompId && diff !== 0) {
              stockDeltaByComp.set(targetCompId, (stockDeltaByComp.get(targetCompId) || 0) + diff);
            }
          }
          batchStmts.push({
            sql: "UPDATE purchase_order_items SET po_number = COALESCE(?, po_number), line_index = ?, component_id = COALESCE(NULLIF(?, ''), component_id), component_name = ?, description = ?, component_category = ?, hsn_code = ?, quantity = ?, unit = ?, unit_cost = ?, discount = ?, discount_amount = ?, tax_rate = ?, gst_amount = ?, additional_charges = ?, total_cost = ?, cabinet = ?, shelf = ?, location = ?, updated_at = ? WHERE id = ? AND purchase_order_id = ?",
            params: [nextPoNumber, nextLineIndex, requestedCompId, nextName, nextDesc, nextCat, nextHsn, newQty, nextUnit, newUnitCost, nextDisc, discAmt, nextTaxRate, gstAmt, nextAddl, lineTotal, nextCab, nextShelf, nextLoc, nowIso, curLine.id, poId],
          });
          if (targetCompId) {
            const optSku = reqItem.sku !== undefined ? sanitizeText(reqItem.sku, 64) : null;
            const optMfg = reqItem.manufacturer !== undefined ? sanitizeText(reqItem.manufacturer, 120) : null;
            const optModel = reqItem.model_number !== undefined ? sanitizeText(reqItem.model_number, 80) : null;
            const optMinStock = reqItem.min_stock !== undefined ? Number(reqItem.min_stock) : null;
            if (optMinStock !== null && (!Number.isFinite(optMinStock) || optMinStock < 0)) {
              throw new HttpError(400, `Minimum stock for '${nextName}' cannot be negative.`);
            }
            const optImg = reqItem.image_url !== undefined ? sanitizeText(reqItem.image_url, 500) : null;
            if (optImg && !/^(https?:\/\/|data:image\/|\/)/i.test(optImg)) {
              throw new HttpError(400, "Image URL must start with https://, http://, /, or data:image/.");
            }
            batchStmts.push(
              buildComponentMetadataUpdate(compCols, {
                compId: targetCompId,
                name: nextName,
                sku: optSku,
                category: nextCat,
                description: nextDesc || null,
                manufacturer: optMfg,
                model_number: optModel,
                min_stock: optMinStock,
                image_url: optImg,
                unit: nextUnit,
                unit_cost: newUnitCost,
                location: nextLoc || null,
                updated_by: user.full_name,
                nowIso,
              }),
            );
          }
        } else {
          // New line item (or legacy PO migration) -> link/create component & apply delta
          let compId = reqItem.component_id ? sanitizeText(reqItem.component_id, 64) : "";
          const legacyDelta = isLegacyFallbackLine ? newQty - Number(po.quantity ?? 0) : newQty;
          if (compId) {
            if (isLegacyFallbackLine && po.component_id && compId !== po.component_id) {
              stockDeltaByComp.set(po.component_id, (stockDeltaByComp.get(po.component_id) || 0) - Number(po.quantity ?? 0));
              stockDeltaByComp.set(compId, (stockDeltaByComp.get(compId) || 0) + newQty);
            } else if (legacyDelta !== 0) {
              stockDeltaByComp.set(compId, (stockDeltaByComp.get(compId) || 0) + legacyDelta);
            }
          } else {
            const byName = await appDb.first<{ id: string }>("SELECT id FROM components WHERE LOWER(name) = LOWER(?) LIMIT 1", [nextName]);
            if (byName) {
              compId = byName.id;
              if (legacyDelta !== 0) stockDeltaByComp.set(compId, (stockDeltaByComp.get(compId) || 0) + legacyDelta);
            } else {
              compId = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
              batchStmts.push({
                sql: "INSERT INTO components (id, name, category, description, total_stock, available_stock, location, image_url, unit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?)",
                params: [compId, nextName, nextCat, nextDesc, newQty, newQty, nextLoc, nextUnit, nowIso, nowIso],
              });
            }
          }
          batchStmts.push({
            sql: "INSERT INTO purchase_order_items (id, purchase_order_id, po_number, line_index, component_id, component_name, description, component_category, hsn_code, quantity, unit, unit_cost, discount, discount_amount, tax_rate, gst_amount, additional_charges, total_cost, cabinet, shelf, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            params: [
              `poi_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
              poId,
              nextPoNumber || String(po.po_number || ""),
              nextLineIndex,
              compId,
              nextName,
              nextDesc,
              nextCat,
              nextHsn,
              newQty,
              nextUnit,
              newUnitCost,
              nextDisc,
              discAmt,
              nextTaxRate,
              gstAmt,
              nextAddl,
              lineTotal,
              nextCab,
              nextShelf,
              nextLoc,
              nowIso,
              nowIso,
            ],
          });
        }
      }

      if (body.replace_line_items) {
        // Remove omitted line items safely (reverse their stock, check dependent transactions)
        for (const curLine of existingLineItems) {
          if (!seenIds.has(curLine.id)) {
            if (curLine.component_id) {
              const reqRef = await appDb.first<{ id: string }>("SELECT id FROM requests WHERE component_id = ? LIMIT 1", [curLine.component_id]).catch(() => null);
              const reqItemRef = await appDb.first<{ id: string }>("SELECT id FROM request_items WHERE component_id = ? LIMIT 1", [curLine.component_id]).catch(() => null);
              if (reqRef || reqItemRef) {
                throw new HttpError(409, `Cannot remove '${curLine.component_name}': component has borrow/return transaction history.`);
              }
              stockDeltaByComp.set(curLine.component_id, (stockDeltaByComp.get(curLine.component_id) || 0) - Number(curLine.quantity));
            }
            batchStmts.push({
              sql: "DELETE FROM purchase_order_items WHERE id = ? AND purchase_order_id = ?",
              params: [curLine.id, poId],
            });
          }
        }
      } else {
        // Partial update mode: preserve unmodified line items in totals
        for (const curLine of existingLineItems) {
          if (!seenIds.has(curLine.id)) {
            finalTotalQty += Number(curLine.quantity);
            finalSubtotal += Number(curLine.total_cost);
            finalTotalCost += Number(curLine.total_cost);
            if (nextPoNumber) {
              batchStmts.push({
                sql: "UPDATE purchase_order_items SET po_number = ?, updated_at = ? WHERE id = ?",
                params: [nextPoNumber, nowIso, curLine.id],
              });
            }
          }
        }
      }

      const poExtraAdjustments =
        (Number(body.freight_charges ?? 0) || 0) +
        (Number(body.packing_charges ?? 0) || 0) +
        (Number(body.other_charges ?? 0) || 0) +
        (Number(body.cess ?? 0) || 0) +
        (Number(body.round_off ?? 0) || 0) -
        (Number(body.discount ?? 0) || 0);
      finalSubtotal = Number(finalSubtotal.toFixed(2));
      finalTotalCost = Number(Math.max(0, finalTotalCost + poExtraAdjustments).toFixed(2));
    } else {
      const newQty = body.quantity !== undefined ? Number(body.quantity) : Number(po.quantity ?? 1);
      const newUnitCost = body.unit_cost !== undefined ? Number(body.unit_cost) : Number(po.unit_cost ?? 0);
      if (!Number.isInteger(newQty) || newQty <= 0) throw new HttpError(400, "Quantity must be a positive integer.");
      if (!Number.isFinite(newUnitCost) || newUnitCost < 0) throw new HttpError(400, "Unit cost cannot be negative.");
      const qtyDiff = newQty - Number(po.quantity ?? 0);
      finalTotalQty = newQty;
      finalTotalCost = Number((newQty * newUnitCost).toFixed(2));
      if (po.component_id && qtyDiff !== 0) {
        stockDeltaByComp.set(po.component_id, qtyDiff);
      }
      if (existingLineItems.length === 1) {
        batchStmts.push({
          sql: "UPDATE purchase_order_items SET po_number = COALESCE(?, po_number), quantity = ?, unit_cost = ?, total_cost = ?, updated_at = ? WHERE id = ?",
          params: [nextPoNumber, newQty, newUnitCost, finalTotalCost, nowIso, existingLineItems[0].id],
        });
      } else if (nextPoNumber && existingLineItems.length > 0) {
        batchStmts.push({
          sql: "UPDATE purchase_order_items SET po_number = ?, updated_at = ? WHERE purchase_order_id = ?",
          params: [nextPoNumber, nowIso, poId],
        });
      }
    }

    for (const [compId, qtyDiff] of stockDeltaByComp.entries()) {
      if (qtyDiff === 0) continue;
      const comp = await appDb.getById<{ id: string; total_stock: number; available_stock: number }>("components", compId);
      if (comp) {
        const borrowedUnits = Number(comp.total_stock) - Number(comp.available_stock);
        if (Number(comp.total_stock) + qtyDiff < borrowedUnits || Number(comp.available_stock) + qtyDiff < 0) {
          throw new HttpError(400, "Cannot reduce purchase order quantity: components are currently borrowed or available stock is insufficient.");
        }
        batchStmts.push({
          sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ? AND total_stock + ? >= 0 AND available_stock + ? >= 0",
          params: [qtyDiff, qtyDiff, nowIso, compId, qtyDiff, qtyDiff],
        });
      }
    }

    batchStmts.push({
      sql: `UPDATE purchase_orders SET
        po_number = COALESCE(?, po_number),
        purchased_at = COALESCE(?, purchased_at),
        status = COALESCE(?, status),
        supplier_name = COALESCE(?, supplier_name),
        supplier_contact = COALESCE(?, supplier_contact),
        supplier_address = COALESCE(?, supplier_address),
        supplier_gst = COALESCE(?, supplier_gst),
        invoice_number = COALESCE(?, invoice_number),
        invoice_date = COALESCE(?, invoice_date),
        due_date = COALESCE(?, due_date),
        storage_location = COALESCE(?, storage_location),
        subtotal = COALESCE(?, subtotal),
        discount = COALESCE(?, discount),
        cgst = COALESCE(?, cgst),
        sgst = COALESCE(?, sgst),
        igst = COALESCE(?, igst),
        cess = COALESCE(?, cess),
        freight_charges = COALESCE(?, freight_charges),
        packing_charges = COALESCE(?, packing_charges),
        other_charges = COALESCE(?, other_charges),
        round_off = COALESCE(?, round_off),
        quantity = ?,
        unit_cost = ?,
        total_cost = ?
      WHERE id = ?`,
      params: [
        nextPoNumber,
        body.purchased_at ? sanitizeText(body.purchased_at, 64) : null,
        body.status ? sanitizeText(body.status, 32) : null,
        nextSupplier,
        body.supplier_contact !== undefined ? sanitizeText(body.supplier_contact, 64) : null,
        body.supplier_address !== undefined ? sanitizeText(body.supplier_address, 250) : null,
        body.supplier_gst !== undefined ? sanitizeText(body.supplier_gst, 32) : null,
        (body.invoice_number ?? body.invoice_ref) !== undefined ? sanitizeText((body.invoice_number ?? body.invoice_ref) || "", 64) : null,
        body.invoice_date !== undefined ? sanitizeText(body.invoice_date, 32) : null,
        body.due_date !== undefined ? sanitizeText(body.due_date, 32) : null,
        body.storage_location !== undefined ? sanitizeText(body.storage_location, 120) : null,
        finalSubtotal > 0 ? finalSubtotal : (body.subtotal !== undefined ? body.subtotal : null),
        body.discount !== undefined ? body.discount : null,
        body.cgst !== undefined ? body.cgst : null,
        body.sgst !== undefined ? body.sgst : null,
        body.igst !== undefined ? body.igst : null,
        body.cess !== undefined ? body.cess : null,
        body.freight_charges !== undefined ? body.freight_charges : null,
        body.packing_charges !== undefined ? body.packing_charges : null,
        body.other_charges !== undefined ? body.other_charges : null,
        body.round_off !== undefined ? body.round_off : null,
        finalTotalQty,
        existingLineItems.length <= 1 ? (body.unit_cost !== undefined ? Number(body.unit_cost) : Number(po.unit_cost ?? 0)) : Number(po.unit_cost ?? 0),
        finalTotalCost,
        poId,
      ],
    });

    const auditDetails = JSON.stringify({
      idempotency_key: reqIdemKey || undefined,
      po_number: nextPoNumber || po.po_number,
      finalTotalQty,
      finalTotalCost,
      stockDeltaByComp: Object.fromEntries(stockDeltaByComp),
    });
    batchStmts.push({
      sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'po.update', 'purchase_order', ?, ?, ?, ?)",
      params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, poId, auditDetails, auditDetails, nowIso],
    });

    // Keep linked import/purchase audit_logs metadata synchronized
    const linkedAudit = await appDb
      .first<{ id: string; details_json: string | null }>(
        "SELECT id, details_json FROM audit_logs WHERE action IN ('purchase.import.confirm', 'po.create') AND entity_id = ? LIMIT 1",
        [poId],
      )
      .catch(() => null);
    if (linkedAudit) {
      let prevDet: Record<string, unknown> = {};
      try {
        prevDet = linkedAudit.details_json ? (JSON.parse(linkedAudit.details_json) as Record<string, unknown>) : {};
      } catch { }
      const nextInv = (body.invoice_number ?? body.invoice_ref) !== undefined
        ? sanitizeText((body.invoice_number ?? body.invoice_ref) || "", 64)
        : prevDet.invoice_number;
      const nextLinkedDet = JSON.stringify({
        ...prevDet,
        po_number: nextPoNumber || po.po_number,
        supplier_name: nextSupplier || po.supplier_name,
        invoice_number: nextInv,
        total_quantity: finalTotalQty,
        stock_units_added: finalTotalQty,
        grand_total: finalTotalCost,
        items_count: Array.isArray(body.line_items) && body.replace_line_items ? body.line_items.length : prevDet.items_count,
      });
      batchStmts.push({
        sql: "UPDATE audit_logs SET details = ?, details_json = ? WHERE id = ?",
        params: [nextLinkedDet, nextLinkedDet, linkedAudit.id],
      });
    }

    await appDb.batch(batchStmts);
    const updated = await appDb.getById<Record<string, unknown>>("purchase_orders", poId);
    const enrichedUpdated = updated ? (await enrichPurchaseOrdersWithItems(appDb, db, [updated]))[0] : { id: poId };
    return json({ ...enrichedUpdated, updated: true }, 200);
  }

  if (path.startsWith("/api/purchase-orders/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to delete purchase orders.");
    await ensurePurchaseOrderItemsTable(db);
    await ensureImportJobsTable(db);
    await ensureAuditLogsColumns(db);
    const poId = sanitizeText(path.slice("/api/purchase-orders/".length), 80);
    const po = await appDb.getById<{ id: string; po_number?: string; component_id?: string; quantity?: number }>("purchase_orders", poId);
    if (!po) throw new HttpError(404, "Purchase order not found.");
    const poItems = await appDb.all<{ component_id: string | null; quantity: number }>(
      "SELECT component_id, quantity FROM purchase_order_items WHERE purchase_order_id = ?",
      [poId],
    );
    const nowIso = new Date().toISOString();
    const batchStmts: Array<{ sql: string; params: unknown[] }> = [];
    const reverseByComp = new Map<string, number>();

    if (poItems.length > 0) {
      for (const li of poItems) {
        if (li.component_id && Number(li.quantity) > 0) {
          reverseByComp.set(li.component_id, (reverseByComp.get(li.component_id) || 0) + Number(li.quantity));
        }
      }
    } else if (po.component_id && Number(po.quantity ?? 0) > 0) {
      reverseByComp.set(po.component_id, Number(po.quantity));
    }

    const zeroCandidates: string[] = [];
    const compMap = new Map<string, { id: string; total_stock: number; available_stock: number }>();
    for (const [compId, revQty] of reverseByComp.entries()) {
      const comp = await appDb.getById<{ id: string; total_stock: number; available_stock: number }>("components", compId);
      if (comp) {
        const borrowedUnits = Number(comp.total_stock) - Number(comp.available_stock);
        if (Number(comp.total_stock) - revQty < borrowedUnits || Number(comp.available_stock) - revQty < 0) {
          throw new HttpError(400, "Cannot delete purchase order: components are currently borrowed or stock is insufficient.");
        }
        compMap.set(compId, comp);
        if (Number(comp.total_stock) - revQty <= 0) {
          zeroCandidates.push(compId);
        }
      }
    }

    const orphanedIds = await findOrphanedComponents(appDb, zeroCandidates, { excludePoId: poId });
    const compsToDelete: string[] = [];
    for (const [compId, revQty] of reverseByComp.entries()) {
      if (!compMap.has(compId)) continue;
      if (orphanedIds.has(compId)) {
        compsToDelete.push(compId);
      } else {
        batchStmts.push({
          sql: "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND available_stock >= ?",
          params: [revQty, revQty, nowIso, compId, revQty, revQty],
        });
      }
    }
    for (let i = 0; i < compsToDelete.length; i += 80) {
      const chunk = compsToDelete.slice(i, i + 80);
      const ph = chunk.map(() => "?").join(", ");
      batchStmts.push({ sql: `DELETE FROM components WHERE id IN (${ph})`, params: chunk });
    }

    batchStmts.push({ sql: "DELETE FROM purchase_order_items WHERE purchase_order_id = ?", params: [poId] });
    batchStmts.push({ sql: "DELETE FROM purchase_orders WHERE id = ?", params: [poId] });
    const hasStockTxTable = await db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='stock_transactions' LIMIT 1")
      .first<{ name?: string }>()
      .catch(() => null);
    if (hasStockTxTable?.name) {
      batchStmts.push({
        sql: "DELETE FROM stock_transactions WHERE reference_id = ?",
        params: [poId],
      });
    }
    batchStmts.push({
      sql: "UPDATE import_jobs SET status = 'deleted', updated_at = ? WHERE (id LIKE 'pojob_%' OR COALESCE(idempotency_key, '') LIKE 'po_key_%') AND (import_hash = ? OR result_json LIKE ?)",
      params: [nowIso, String(po.po_number || ""), `%"po_id":"${poId}"%`],
    });
    const confirmAuditRow = await appDb
      .first<{ id: string; details_json: string | null; details: string | null }>(
        "SELECT id, details_json, details FROM audit_logs WHERE action = 'purchase.import.confirm' AND entity_id = ? LIMIT 1",
        [poId],
      )
      .catch(() => null);
    if (confirmAuditRow) {
      let prevDetails: Record<string, unknown> = {};
      try {
        prevDetails = JSON.parse(confirmAuditRow.details_json || confirmAuditRow.details || "{}") as Record<string, unknown>;
      } catch {}
      const nextConfirmDetails = JSON.stringify({
        ...prevDetails,
        status: "deleted",
        deleted_by: user.full_name,
        deleted_at: nowIso,
      });
      batchStmts.push({
        sql: "UPDATE audit_logs SET details = ?, details_json = ? WHERE id = ?",
        params: [nextConfirmDetails, nextConfirmDetails, confirmAuditRow.id],
      });
    }
    const delDetails = JSON.stringify({ po_number: po.po_number, reversed_by_component: Object.fromEntries(reverseByComp) });
    batchStmts.push({
      sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'po.delete', 'purchase_order', ?, ?, ?, ?)",
      params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, poId, delDetails, delDetails, nowIso],
    });
    await appDb.batch(batchStmts);
    return json({ id: poId, deleted: true }, 200);
  }

  if (path === "/api/system-settings" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const kv = (env as unknown as { FILES_KV?: KVNamespace }).FILES_KV;
    if (kv) {
      try {
        const cached = await kv.get("cache:system-settings", "json");
        if (cached && typeof cached === "object") {
          return json(cached, 200);
        }
      } catch {
        // Fall through to D1
      }
    }
    await db
      .prepare("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)")
      .run();
    const row = await db.prepare("SELECT value_json, updated_at FROM app_settings WHERE key = 'lab_settings' LIMIT 1").first<{ value_json?: string; updated_at?: string }>();
    const defaults = { max_borrow_days: 14, max_items_per_student: 3, auto_approve_consumables: true, email_alerts: true };
    let result: Record<string, unknown> = { ...defaults, updated_at: row?.updated_at ?? null };
    if (row?.value_json) {
      try {
        const parsed = JSON.parse(row.value_json) as Record<string, unknown>;
        result = {
          max_borrow_days: Number(parsed.max_borrow_days ?? defaults.max_borrow_days),
          max_items_per_student: Number(parsed.max_items_per_student ?? defaults.max_items_per_student),
          auto_approve_consumables: Boolean(parsed.auto_approve_consumables ?? defaults.auto_approve_consumables),
          email_alerts: Boolean(parsed.email_alerts ?? defaults.email_alerts),
          updated_at: row.updated_at ?? null,
        };
      } catch {
        // Fallback to defaults if JSON is malformed
      }
    }
    if (kv) {
      await kv.put("cache:system-settings", JSON.stringify(result), { expirationTtl: 300 }).catch(() => {});
    }
    return json(result, 200);
  }

  if (path === "/api/system-settings" && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await db
      .prepare("CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)")
      .run();
    const body = (await parseJsonBody(request)) as {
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
    await db.prepare("INSERT OR REPLACE INTO app_settings (key, value_json, updated_at) VALUES ('lab_settings', ?, ?)")
      .bind(JSON.stringify(payload), nowIso)
      .run();
    const kv = (env as unknown as { FILES_KV?: KVNamespace }).FILES_KV;
    if (kv) {
      await kv.delete("cache:system-settings").catch(() => {});
    }
    return json({ ...payload, updated_at: nowIso }, 200);
  }

  if (path === "/api/departments" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqUrl = new URL(request.url);
    const search = (reqUrl.searchParams.get("search") || "").trim().toLowerCase();
    const activeOnly = reqUrl.searchParams.get("active_only") === "true";
    const whereParts: string[] = [];
    const params: unknown[] = [];
    if (activeOnly) whereParts.push("is_active = 1");
    if (search) {
      whereParts.push("normalized_name LIKE ?");
      params.push(`%${search}%`);
    }
    const whereSql = whereParts.length > 0 ? ` WHERE ${whereParts.join(" AND ")}` : "";
    const sql = `SELECT * FROM departments${whereSql} ORDER BY name ASC`;
    const [depts, stuCounts] = await Promise.all([
      appDb.all<Record<string, unknown>>(sql, params),
      appDb.all<{ department_id?: string; dept_norm: string; cnt: number }>(
        "SELECT department_id, LOWER(TRIM(COALESCE(department, ''))) AS dept_norm, COUNT(*) AS cnt FROM profiles WHERE role = 'student' GROUP BY department_id, LOWER(TRIM(COALESCE(department, '')))",
        [],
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
    const body = (await parseJsonBody(request)) as { name?: string };
    const name = String(body.name || "").trim();
    if (name.length < 2) throw new HttpError(400, "Department name must be at least 2 characters.");
    const norm = name.toLowerCase();
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM departments WHERE normalized_name = ? LIMIT 1",
      [norm],
    );
    if (dup) throw new HttpError(409, "Department already exists.");
    const deptId = `dept-${crypto.randomUUID().slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    await appDb.run(
      "INSERT INTO departments (id, name, normalized_name, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, 1, ?, ?, ?, ?)",
      [deptId, name, norm, nowIso, nowIso, user.id, user.id],
    );
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json({ id: deptId, name, normalized_name: norm, is_active: true, student_count: 0, created_at: nowIso, updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/departments/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const deptId = path.slice("/api/departments/".length);
    const cur = await appDb.first<Record<string, unknown>>(
      "SELECT * FROM departments WHERE id = ? LIMIT 1",
      [deptId],
    );
    if (!cur) throw new HttpError(404, "Department not found.");
    const body = (await parseJsonBody(request)) as { name?: string; is_active?: boolean };
    const oldNorm = String(cur.normalized_name || "");
    const newName = String(body.name !== undefined ? body.name : cur.name).trim();
    if (newName.length < 2) throw new HttpError(400, "Department name must be at least 2 characters.");
    const newNorm = newName.toLowerCase();
    if (newNorm !== oldNorm) {
      const dup = await appDb.first<{ id: string }>(
        "SELECT id FROM departments WHERE normalized_name = ? AND id != ? LIMIT 1",
        [newNorm, deptId],
      );
      if (dup) throw new HttpError(409, "Another department with this name already exists.");
    }
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(cur.is_active ?? 1);
    const nowIso = new Date().toISOString();
    await appDb.run(
      "UPDATE departments SET name = ?, normalized_name = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ?",
      [newName, newNorm, isActive, nowIso, user.id, deptId],
    );
    if (newName !== String(cur.name)) {
      await appDb.batch([
        {
          sql: "UPDATE profiles SET department = ?, department_id = ?, updated_at = ? WHERE department_id = ?",
          params: [newName, deptId, nowIso, deptId],
        },
        {
          sql: "UPDATE profiles SET department = ?, department_id = ?, updated_at = ? WHERE department_id IS NULL AND LOWER(TRIM(department)) = ?",
          params: [newName, deptId, nowIso, oldNorm],
        },
      ]);
    }
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json({ id: deptId, name: newName, normalized_name: newNorm, is_active: Boolean(isActive), updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/departments/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const deptId = path.slice("/api/departments/".length);
    const cur = await appDb.first<{ normalized_name: string }>(
      "SELECT normalized_name FROM departments WHERE id = ? LIMIT 1",
      [deptId],
    );
    if (!cur) throw new HttpError(404, "Department not found.");
    const [refById, refByName] = await Promise.all([
      appDb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE department_id = ? LIMIT 1",
        [deptId],
      ),
      appDb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE LOWER(TRIM(department)) = ? LIMIT 1",
        [cur.normalized_name],
      ),
    ]);
    const ref = refById || refByName;
    if (ref) throw new HttpError(400, "Cannot delete department: existing user records reference it. Deactivate it instead.");
    await appDb.run("DELETE FROM departments WHERE id = ?", [deptId]);
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json({ id: deptId, deleted: true }, 200);
  }

  if (path === "/api/academic-years" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const activeOnly = new URL(request.url).searchParams.get("active_only") === "true";
    const sql = `SELECT * FROM academic_years${activeOnly ? " WHERE is_active = 1" : ""} ORDER BY display_order ASC, name ASC`;
    const [years, stuCounts] = await Promise.all([
      appDb.all<Record<string, unknown>>(sql, []),
      appDb.all<{ academic_year_id?: string; yr_norm: string; cnt: number }>(
        "SELECT academic_year_id, LOWER(TRIM(COALESCE(year_of_study, ''))) AS yr_norm, COUNT(*) AS cnt FROM profiles WHERE role = 'student' GROUP BY academic_year_id, LOWER(TRIM(COALESCE(year_of_study, '')))",
        [],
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
    const body = (await parseJsonBody(request)) as { name?: string; display_order?: number };
    const name = String(body.name || "").trim();
    if (name.length < 2) throw new HttpError(400, "Academic year name must be at least 2 characters.");
    const norm = name.toLowerCase();
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM academic_years WHERE normalized_name = ? LIMIT 1",
      [norm],
    );
    if (dup) throw new HttpError(409, "Academic year already exists.");
    let displayOrder = Number(body.display_order || 0);
    if (!Number.isInteger(displayOrder) || displayOrder <= 0) {
      const mx = await appDb.first<{ mx: number }>("SELECT COALESCE(MAX(display_order), 0) AS mx FROM academic_years", []);
      displayOrder = Number(mx?.mx || 0) + 1;
    }
    const yrId = `yr-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    await appDb.run(
      "INSERT INTO academic_years (id, name, normalized_name, display_order, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?)",
      [yrId, name, norm, displayOrder, nowIso, nowIso, user.id, user.id],
    );
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json({ id: yrId, name, normalized_name: norm, display_order: displayOrder, is_active: true, student_count: 0, created_at: nowIso, updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/academic-years/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const yearId = path.slice("/api/academic-years/".length);
    const cur = await appDb.first<Record<string, unknown>>(
      "SELECT * FROM academic_years WHERE id = ? LIMIT 1",
      [yearId],
    );
    if (!cur) throw new HttpError(404, "Academic year not found.");
    const body = (await parseJsonBody(request)) as { name?: string; display_order?: number; is_active?: boolean };
    const oldNorm = String(cur.normalized_name || "");
    const newName = String(body.name !== undefined ? body.name : cur.name).trim();
    if (newName.length < 2) throw new HttpError(400, "Academic year name must be at least 2 characters.");
    const newNorm = newName.toLowerCase();
    if (newNorm !== oldNorm) {
      const dup = await appDb.first<{ id: string }>(
        "SELECT id FROM academic_years WHERE normalized_name = ? AND id != ? LIMIT 1",
        [newNorm, yearId],
      );
      if (dup) throw new HttpError(409, "Another academic year with this name already exists.");
    }
    const displayOrder = body.display_order !== undefined ? Number(body.display_order) : Number(cur.display_order ?? 0);
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(cur.is_active ?? 1);
    const nowIso = new Date().toISOString();
    await appDb.run(
      "UPDATE academic_years SET name = ?, normalized_name = ?, display_order = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ?",
      [newName, newNorm, displayOrder, isActive, nowIso, user.id, yearId],
    );
    if (newName !== String(cur.name)) {
      await appDb.batch([
        {
          sql: "UPDATE profiles SET year_of_study = ?, academic_year_id = ?, updated_at = ? WHERE academic_year_id = ?",
          params: [newName, yearId, nowIso, yearId],
        },
        {
          sql: "UPDATE profiles SET year_of_study = ?, academic_year_id = ?, updated_at = ? WHERE academic_year_id IS NULL AND LOWER(TRIM(year_of_study)) = ?",
          params: [newName, yearId, nowIso, oldNorm],
        },
      ]);
    }
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json({ id: yearId, name: newName, normalized_name: newNorm, display_order: displayOrder, is_active: Boolean(isActive), updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/academic-years/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const yearId = path.slice("/api/academic-years/".length);
    const cur = await appDb.first<{ normalized_name: string }>(
      "SELECT normalized_name FROM academic_years WHERE id = ? LIMIT 1",
      [yearId],
    );
    if (!cur) throw new HttpError(404, "Academic year not found.");
    const [refById, refByName] = await Promise.all([
      appDb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE academic_year_id = ? LIMIT 1",
        [yearId],
      ),
      appDb.first<{ id: string }>(
        "SELECT id FROM profiles WHERE LOWER(TRIM(year_of_study)) = ? LIMIT 1",
        [cur.normalized_name],
      ),
    ]);
    const ref = refById || refByName;
    if (ref) throw new HttpError(400, "Cannot delete academic year: existing student records reference it. Deactivate it instead.");
    await appDb.run("DELETE FROM academic_years WHERE id = ?", [yearId]);
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json({ id: yearId, deleted: true }, 200);
  }

  if (path === "/api/batches" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const u = new URL(request.url);
    const activeOnly = u.searchParams.get("active_only") === "true";
    const deptFilter = u.searchParams.get("department_id")?.trim() || "";
    const whereParts: string[] = [];
    const params: unknown[] = [];
    if (activeOnly) whereParts.push("is_active = 1");
    if (deptFilter) {
      whereParts.push("(department_id = ? OR department_id IS NULL)");
      params.push(deptFilter);
    }
    const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
    const sql = `SELECT * FROM batches ${whereClause} ORDER BY start_year DESC, end_year DESC, name ASC`;
    const [batches, stuCounts, activeStuCounts] = await Promise.all([
      appDb.all<Record<string, unknown>>(sql, params),
      appDb.all<{ batch_id?: string; cnt: number }>(
        "SELECT batch_id, COUNT(*) AS cnt FROM profiles WHERE role = 'student' AND batch_id IS NOT NULL GROUP BY batch_id",
        [],
      ),
      appDb.all<{ batch_id?: string; cnt: number }>(
        "SELECT batch_id, COUNT(*) AS cnt FROM profiles WHERE role = 'student' AND batch_id IS NOT NULL AND COALESCE(is_active, 1) = 1 GROUP BY batch_id",
        [],
      ),
    ]);
    const countMap = new Map(stuCounts.map((s) => [String(s.batch_id || ""), Number(s.cnt ?? 0)]));
    const activeCountMap = new Map(activeStuCounts.map((s) => [String(s.batch_id || ""), Number(s.cnt ?? 0)]));
    return json(
      batches.map((b) => ({
        ...b,
        is_active: Boolean(b.is_active ?? 1),
        student_count: countMap.get(String(b.id || "")) ?? 0,
        active_student_count: activeCountMap.get(String(b.id || "")) ?? 0,
      })),
      200,
    );
  }

  if (path.startsWith("/api/batches/") && path.endsWith("/details") && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const batchId = path.slice("/api/batches/".length, -"/details".length);
    const batch = await appDb.first<Record<string, unknown>>(
      "SELECT * FROM batches WHERE id = ? LIMIT 1",
      [batchId],
    );
    if (!batch) throw new HttpError(404, "Batch not found.");
    const distRows = await appDb.all<{ department_name: string | null; cnt: number }>(
      `SELECT COALESCE(NULLIF(TRIM(department), ''), 'Unassigned') AS department_name, COUNT(*) AS cnt
       FROM profiles
       WHERE role = 'student' AND batch_id = ?
       GROUP BY COALESCE(NULLIF(TRIM(department), ''), 'Unassigned')
       ORDER BY cnt DESC, department_name ASC`,
      [batchId],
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
    const body = (await parseJsonBody(request)) as {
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
      const deptRow = await appDb.first<{ id: string; name: string }>(
        "SELECT id, name FROM departments WHERE id = ? LIMIT 1",
        [deptId],
      );
      if (!deptRow) throw new HttpError(400, "Invalid department ID.");
      deptName = deptRow.name;
    }
    const name = `${startYear}–${endYear}`;
    const norm = name.toLowerCase();
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM batches WHERE start_year = ? AND end_year = ? AND COALESCE(department_id, '') = ? LIMIT 1",
      [startYear, endYear, deptId || ""],
    );
    if (dup) throw new HttpError(409, "Batch already exists for this year range and department.");
    const batchId = `batch-${crypto.randomUUID().slice(0, 8)}`;
    const nowIso = new Date().toISOString();
    const isActive = body.is_active === false ? 0 : 1;
    await appDb.run(
      "INSERT INTO batches (id, start_year, end_year, name, normalized_name, department_id, department_name, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [batchId, startYear, endYear, name, norm, deptId, deptName, isActive, nowIso, nowIso, user.id, user.id],
    );
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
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

  if (path.startsWith("/api/batches/") && path.endsWith("/deactivate") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureAuditLogsColumns(db);
    await ensureProfileSuspensionColumns(db);
    const batchId = path.slice("/api/batches/".length, -"/deactivate".length);
    const cur = await appDb.first<Record<string, unknown>>(
      "SELECT * FROM batches WHERE id = ? LIMIT 1",
      [batchId],
    );
    if (!cur) throw new HttpError(404, "Batch not found.");
    const nowIso = new Date().toISOString();
    const activeCountRow = await appDb.first<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 1",
      [batchId],
    );
    const suspendedStudentsCount = Number(activeCountRow?.cnt ?? 0);
    const audDetails = JSON.stringify({
      actor_id: user.id,
      actor_name: user.full_name,
      batch_id: batchId,
      batch_name: String(cur.name || ""),
      department_name: String(cur.department_name || ""),
      suspended_students_count: suspendedStudentsCount,
      suspended_reason: "Academic batch deactivated",
      suspended_at: nowIso,
    });
    await appDb.batch([
      {
        sql: "UPDATE batches SET is_active = 0, updated_at = ?, updated_by = ? WHERE id = ?",
        params: [nowIso, user.id, batchId],
      },
      {
        sql: "UPDATE profiles SET is_active = 0, suspended_reason = 'Academic batch deactivated', suspended_at = ?, updated_at = ? WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 1",
        params: [nowIso, nowIso, batchId],
      },
      {
        sql: auditLogsHasTenantIdDbs.has(db)
          ? "INSERT INTO audit_logs (id, tenant_id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, 'default', ?, ?, 'batch.deactivate', 'batch', ?, ?, ?, ?)"
          : "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'batch.deactivate', 'batch', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, batchId, audDetails, audDetails, nowIso],
      },
    ]);
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json(
      {
        ...cur,
        is_active: false,
        suspended_students_count: suspendedStudentsCount,
        active_student_count: 0,
        updated_at: nowIso,
      },
      200,
    );
  }

  if (path.startsWith("/api/batches/") && path.endsWith("/activate") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureAuditLogsColumns(db);
    await ensureProfileSuspensionColumns(db);
    const batchId = path.slice("/api/batches/".length, -"/activate".length);
    const cur = await appDb.first<Record<string, unknown>>(
      "SELECT * FROM batches WHERE id = ? LIMIT 1",
      [batchId],
    );
    if (!cur) throw new HttpError(404, "Batch not found.");
    const nowIso = new Date().toISOString();
    const eligibleRow = await appDb.first<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 0 AND suspended_reason = 'Academic batch deactivated'",
      [batchId],
    );
    const reactivatedStudentsCount = Number(eligibleRow?.cnt ?? 0);
    const audDetails = JSON.stringify({
      actor_id: user.id,
      actor_name: user.full_name,
      batch_id: batchId,
      batch_name: String(cur.name || ""),
      department_name: String(cur.department_name || ""),
      reactivated_students_count: reactivatedStudentsCount,
      reactivated_at: nowIso,
    });
    await appDb.batch([
      {
        sql: "UPDATE batches SET is_active = 1, updated_at = ?, updated_by = ? WHERE id = ?",
        params: [nowIso, user.id, batchId],
      },
      {
        sql: "UPDATE profiles SET is_active = 1, suspended_reason = NULL, suspended_at = NULL, updated_at = ? WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 0 AND suspended_reason = 'Academic batch deactivated'",
        params: [nowIso, batchId],
      },
      {
        sql: auditLogsHasTenantIdDbs.has(db)
          ? "INSERT INTO audit_logs (id, tenant_id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, 'default', ?, ?, 'batch.activate', 'batch', ?, ?, ?, ?)"
          : "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'batch.activate', 'batch', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, batchId, audDetails, audDetails, nowIso],
      },
    ]);
    const activeAfterRow = await appDb.first<{ cnt: number }>(
      "SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 1",
      [batchId],
    );
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json(
      {
        ...cur,
        is_active: true,
        reactivated_students_count: reactivatedStudentsCount,
        active_student_count: Number(activeAfterRow?.cnt ?? 0),
        updated_at: nowIso,
      },
      200,
    );
  }

  if (path.startsWith("/api/batches/") && method === "PUT") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureAuditLogsColumns(db);
    await ensureProfileSuspensionColumns(db);
    const batchId = path.slice("/api/batches/".length);
    const cur = await appDb.first<Record<string, unknown>>(
      "SELECT * FROM batches WHERE id = ? LIMIT 1",
      [batchId],
    );
    if (!cur) throw new HttpError(404, "Batch not found.");
    const body = (await parseJsonBody(request)) as {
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
        const deptRow = await appDb.first<{ id: string; name: string }>(
          "SELECT id, name FROM departments WHERE id = ? LIMIT 1",
          [deptId],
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
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM batches WHERE start_year = ? AND end_year = ? AND COALESCE(department_id, '') = ? AND id != ? LIMIT 1",
      [startYear, endYear, deptId || "", batchId],
    );
    if (dup) throw new HttpError(409, "Another batch with this year range and department already exists.");
    const isActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : Number(cur.is_active ?? 1);
    const wasActive = Number(cur.is_active ?? 1) === 1;
    const isDeactivating = body.is_active === false || (wasActive && isActive === 0);
    const isReactivating = body.is_active === true || (!wasActive && isActive === 1);
    const nowIso = new Date().toISOString();
    let suspendedStudentsCount = 0;
    let reactivatedStudentsCount = 0;

    const batchStmts: Array<{ sql: string; params: unknown[] }> = [
      {
        sql: "UPDATE batches SET start_year = ?, end_year = ?, name = ?, normalized_name = ?, department_id = ?, department_name = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ?",
        params: [startYear, endYear, name, norm, deptId, deptName, isActive, nowIso, user.id, batchId],
      },
    ];
    if (name !== String(cur.name)) {
      batchStmts.push({
        sql: "UPDATE profiles SET batch_name = ?, updated_at = ? WHERE batch_id = ?",
        params: [name, nowIso, batchId],
      });
    }
    if (isDeactivating) {
      const activeCountRow = await appDb.first<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 1",
        [batchId],
      );
      suspendedStudentsCount = Number(activeCountRow?.cnt ?? 0);
      const audDetails = JSON.stringify({
        actor_id: user.id,
        actor_name: user.full_name,
        batch_id: batchId,
        batch_name: name,
        department_name: deptName || "",
        suspended_students_count: suspendedStudentsCount,
        suspended_reason: "Academic batch deactivated",
        suspended_at: nowIso,
      });
      batchStmts.push(
        {
          sql: "UPDATE profiles SET is_active = 0, suspended_reason = 'Academic batch deactivated', suspended_at = ?, updated_at = ? WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 1",
          params: [nowIso, nowIso, batchId],
        },
        {
          sql: auditLogsHasTenantIdDbs.has(db)
            ? "INSERT INTO audit_logs (id, tenant_id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, 'default', ?, ?, 'batch.deactivate', 'batch', ?, ?, ?, ?)"
            : "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'batch.deactivate', 'batch', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, batchId, audDetails, audDetails, nowIso],
        },
      );
    } else if (isReactivating) {
      const eligibleRow = await appDb.first<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM profiles WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 0 AND suspended_reason = 'Academic batch deactivated'",
        [batchId],
      );
      reactivatedStudentsCount = Number(eligibleRow?.cnt ?? 0);
      const audDetails = JSON.stringify({
        actor_id: user.id,
        actor_name: user.full_name,
        batch_id: batchId,
        batch_name: name,
        department_name: deptName || "",
        reactivated_students_count: reactivatedStudentsCount,
        reactivated_at: nowIso,
      });
      batchStmts.push(
        {
          sql: "UPDATE profiles SET is_active = 1, suspended_reason = NULL, suspended_at = NULL, updated_at = ? WHERE role = 'student' AND batch_id = ? AND COALESCE(is_active, 1) = 0 AND suspended_reason = 'Academic batch deactivated'",
          params: [nowIso, batchId],
        },
        {
          sql: auditLogsHasTenantIdDbs.has(db)
            ? "INSERT INTO audit_logs (id, tenant_id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, 'default', ?, ?, 'batch.activate', 'batch', ?, ?, ?, ?)"
            : "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'batch.activate', 'batch', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, batchId, audDetails, audDetails, nowIso],
        },
      );
    }
    await appDb.batch(batchStmts);
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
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
        suspended_students_count: isDeactivating ? suspendedStudentsCount : undefined,
        reactivated_students_count: isReactivating ? reactivatedStudentsCount : undefined,
        updated_at: nowIso,
      },
      200,
    );
  }

  if (path.startsWith("/api/batches/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const batchId = path.slice("/api/batches/".length);
    const cur = await appDb.first<{ id: string }>(
      "SELECT id FROM batches WHERE id = ? LIMIT 1",
      [batchId],
    );
    if (!cur) throw new HttpError(404, "Batch not found.");
    const ref = await appDb.first<{ id: string }>(
      "SELECT id FROM profiles WHERE batch_id = ? LIMIT 1",
      [batchId],
    );
    if (ref) throw new HttpError(400, "Cannot delete batch: existing student records reference it. Deactivate it instead.");
    await appDb.run("DELETE FROM batches WHERE id = ?", [batchId]);
    await invalidateTaxonomyCache(env, ["cache:public:academic-options"]);
    return json({ id: batchId, deleted: true }, 200);
  }

  if (path === "/api/activity-logs" && method === "POST") {
    const body = (await parseJsonBody(request)) as { action?: string; entity_type?: string; entity_id?: string };
    const id = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const details = JSON.stringify({
      entity_type: sanitizeText(body.entity_type || "ui", 40),
      entity_id: body.entity_id ? sanitizeText(body.entity_id, 64) : null,
    });
    await appDb.run(
      "INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?)",
      [id, user.id, sanitizeText(body.action || "ui.event", 80), details, new Date().toISOString()],
    );
    return json({ id, logged: true }, 201);
  }

  if (path === "/api/notifications/read-all" && (method === "POST" || method === "PUT")) {
    await appDb.run("UPDATE notifications SET is_read = 1 WHERE user_id = ?", [user.id]);
    return json({ updated: true }, 200);
  }

  if (path.startsWith("/api/notifications/") && path.endsWith("/read") && (method === "POST" || method === "PUT")) {
    const nid = path.slice("/api/notifications/".length, -"/read".length);
    await appDb.run("UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?", [nid, user.id]);
    return json({ id: nid, is_read: 1 }, 200);
  }

  // Paginated, searchable, deduplicated filter options for Admin & Faculty Reports & Analytics
  if (path === "/api/reports/filter-options" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const reqUrl = new URL(request.url);
    const field = sanitizeText(reqUrl.searchParams.get("field") || "", 32).toLowerCase();
    const search = sanitizeText(reqUrl.searchParams.get("search") || "", 100).toLowerCase();
    const rawPage = Number(reqUrl.searchParams.get("page"));
    const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
    const rawLimit = Number(reqUrl.searchParams.get("limit"));
    const limit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 50;
    const offset = (page - 1) * limit;

    const dedupeAndPage = (rawValues: Array<unknown>) => {
      const byLower = new Map<string, string>();
      for (const v of rawValues) {
        const clean = String(v ?? "").trim();
        if (!clean) continue;
        if (search && !clean.toLowerCase().includes(search)) continue;
        const key = clean.toLowerCase();
        if (!byLower.has(key)) byLower.set(key, clean);
      }
      const sorted = Array.from(byLower.values()).sort((a, b) =>
        a.localeCompare(b, undefined, { sensitivity: "base" }),
      );
      const total = sorted.length;
      const items = sorted.slice(offset, offset + limit);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return { field, items, total, page, limit, total_pages: totalPages, has_more: page < totalPages };
    };

    if (field === "categories") {
      const [compCats, settingsRow] = await Promise.all([
        appDb.all<{ val?: string }>(
          "SELECT DISTINCT TRIM(category) AS val FROM components WHERE TRIM(COALESCE(category, '')) != ''",
          [],
        ),
        db
          .prepare("SELECT value_json FROM app_settings WHERE key = 'component_categories' LIMIT 1")
          .first<{ value_json?: string }>()
          .catch(() => null),
      ]);
      const extra: string[] = [];
      if (settingsRow?.value_json) {
        try {
          const parsed = JSON.parse(settingsRow.value_json);
          if (Array.isArray(parsed)) parsed.forEach((v) => extra.push(String(v ?? "")));
        } catch {
          // Ignore malformed JSON
        }
      }
      return json(dedupeAndPage([...compCats.map((r) => r.val), ...extra]), 200);
    }

    if (field === "components") {
      const likePattern = `%${search}%`;
      const whereClause = search
        ? "WHERE TRIM(COALESCE(name, '')) != '' AND LOWER(name) LIKE ?"
        : "WHERE TRIM(COALESCE(name, '')) != ''";
      const params = search ? [likePattern] : [];
      const [countRow, rows] = await Promise.all([
        appDb.first<{ total: number }>(
          `SELECT COUNT(DISTINCT TRIM(name)) AS total FROM components ${whereClause}`,
          params,
        ),
        appDb.all<{ val?: string }>(
          `SELECT DISTINCT TRIM(name) AS val FROM components ${whereClause} ORDER BY LOWER(TRIM(name)) ASC LIMIT ? OFFSET ?`,
          [...params, limit, offset],
        ),
      ]);
      const items = rows.map((r) => String(r.val ?? "").trim()).filter(Boolean);
      const total = Number(countRow?.total ?? items.length);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return json({ field, items, total, page, limit, total_pages: totalPages, has_more: page < totalPages }, 200);
    }

    if (field === "departments") {
      const [deptRows, profRows, reqRows] = await Promise.all([
        appDb.all<{ val?: string }>("SELECT DISTINCT TRIM(name) AS val FROM departments WHERE TRIM(COALESCE(name, '')) != ''", []).catch(() => []),
        appDb.all<{ val?: string }>("SELECT DISTINCT TRIM(department) AS val FROM profiles WHERE TRIM(COALESCE(department, '')) != ''", []),
        appDb.all<{ val?: string }>("SELECT DISTINCT TRIM(student_department) AS val FROM requests WHERE TRIM(COALESCE(student_department, '')) != ''", []).catch(() => []),
      ]);
      return json(dedupeAndPage([...deptRows, ...profRows, ...reqRows].map((r) => r.val)), 200);
    }

    if (field === "students") {
      const likePattern = `%${search}%`;
      const profWhere = search
        ? "WHERE role = 'student' AND TRIM(COALESCE(full_name, '')) != '' AND LOWER(full_name) LIKE ?"
        : "WHERE role = 'student' AND TRIM(COALESCE(full_name, '')) != ''";
      const reqWhere = search
        ? "WHERE TRIM(COALESCE(student_name, '')) != '' AND LOWER(student_name) LIKE ?"
        : "WHERE TRIM(COALESCE(student_name, '')) != ''";
      const params = search ? [likePattern, likePattern] : [];
      const [countRow, rows] = await Promise.all([
        appDb.first<{ total: number }>(
          `SELECT COUNT(*) AS total FROM (SELECT TRIM(full_name) AS val FROM profiles ${profWhere} UNION SELECT TRIM(student_name) AS val FROM requests ${reqWhere})`,
          params,
        ),
        appDb.all<{ val?: string }>(
          `SELECT val FROM (SELECT TRIM(full_name) AS val FROM profiles ${profWhere} UNION SELECT TRIM(student_name) AS val FROM requests ${reqWhere}) ORDER BY LOWER(val) ASC LIMIT ? OFFSET ?`,
          [...params, limit, offset],
        ),
      ]);
      const items = rows.map((r) => String(r.val ?? "").trim()).filter(Boolean);
      const total = Number(countRow?.total ?? items.length);
      const totalPages = Math.max(1, Math.ceil(total / limit));
      return json({ field, items, total, page, limit, total_pages: totalPages, has_more: page < totalPages }, 200);
    }

    if (field === "faculty") {
      const [profRows, approvedRows, returnRows] = await Promise.all([
        appDb.all<{ val?: string }>(
          "SELECT DISTINCT TRIM(full_name) AS val FROM profiles WHERE role IN ('faculty', 'admin') AND TRIM(COALESCE(full_name, '')) != ''",
          [],
        ),
        appDb.all<{ val?: string }>(
          "SELECT DISTINCT TRIM(approved_by_name) AS val FROM requests WHERE TRIM(COALESCE(approved_by_name, '')) != ''",
          [],
        ).catch(() => []),
        appDb.all<{ val?: string }>(
          "SELECT DISTINCT TRIM(return_reviewed_by_name) AS val FROM requests WHERE TRIM(COALESCE(return_reviewed_by_name, '')) != ''",
          [],
        ).catch(() => []),
      ]);
      return json(dedupeAndPage([...profRows, ...approvedRows, ...returnRows].map((r) => r.val)), 200);
    }

    if (field === "statuses") {
      const rows = await appDb.all<{ val?: string }>(
        "SELECT DISTINCT LOWER(TRIM(status)) AS val FROM requests WHERE TRIM(COALESCE(status, '')) != ''",
        [],
      );
      return json(dedupeAndPage(rows.map((r) => r.val)), 200);
    }

    if (field === "stock_conditions") {
      const rows = await appDb
        .all<{ val?: string }>(
          "SELECT DISTINCT TRIM(COALESCE(NULLIF(stock_condition, ''), 'New')) AS val FROM components",
          [],
        )
        .catch(() => []);
      const defaults = ["New", "Refurbished", "Used - Good", "Damaged / Repair"];
      return json(dedupeAndPage([...defaults, ...rows.map((r) => r.val)]), 200);
    }

    throw new HttpError(400, "Invalid filter-options field.");
  }

  // Reports (Shared filtered report helper: Components, Transaction Log, Low Stock, from_date, to_date)
  if (path === "/api/admin/reports/preview-pdf" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const url = new URL(request.url);
    const { fromDate, toDate } = validateDateRange(url.searchParams.get("from_date"), url.searchParams.get("to_date"));
    const data = await fetchFilteredReportData(appDb, sanitizeText(url.searchParams.get("reportType") || "Inventory Report", 64), fromDate, toDate);
    const isTx = data.normalizedType === "Transaction Log";
    const pdfBytes = generateReportPdfBytes(
      `EI HUB - ${data.normalizedType}`,
      `Range: ${fromDate || "Start"} to ${toDate || "Now"}`,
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
    const data = await fetchFilteredReportData(appDb, sanitizeText(url.searchParams.get("reportType") || "Inventory Report", 64), fromDate, toDate);
    const isTx = data.normalizedType === "Transaction Log";
    const lines = isTx
      ? ["id,request_code,status,quantity,created_at", ...data.requests.map((r) => [r.id, r.request_code, r.status, r.quantity, r.created_at].map(csvCell).join(","))]
      : ["id,name,category,total_stock,available_stock", ...data.components.map((c) => [c.id, c.name, c.category, c.total_stock, c.available_stock].map(csvCell).join(","))];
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
    const data = await fetchFilteredReportData(appDb, sanitizeText(url.searchParams.get("reportType") || "Inventory Report", 64), fromDate, toDate);
    const lines = [
      `-- EI HUB SQL Export`,
      `-- Report: ${data.normalizedType} | Range: ${fromDate || "Start"}..${toDate || "Now"}`,
      ...data.components.map(
        (c) =>
          `INSERT INTO components (id, name, category, total_stock, available_stock, location) VALUES (${sqlLiteral(c.id)}, ${sqlLiteral(c.name)}, ${sqlLiteral(c.category)}, ${sqlLiteral(c.total_stock)}, ${sqlLiteral(c.available_stock)}, ${sqlLiteral(c.location ?? "")});`,
      ),
      ...data.requests.map(
        (r) =>
          `INSERT INTO requests (id, request_code, status, notes, created_at) VALUES (${sqlLiteral(r.id)}, ${sqlLiteral(r.request_code)}, ${sqlLiteral(r.status)}, ${sqlLiteral(r.purpose ?? "")}, ${sqlLiteral(r.created_at)});`,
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
      const data = await fetchFilteredReportData(appDb, sanitizeText(body.report_type || "Inventory Report", 64), fromDate, toDate);
      const isTx = data.normalizedType === "Transaction Log";
      const pdfBytes = generateReportPdfBytes(
        `EI HUB - ${data.normalizedType}`,
        `EI HUB — School Of Innovation`,
        isTx ? ["ID", "Code", "Status", "Qty", "Created"] : ["ID", "Name", "Category", "Total", "Available"],
        isTx
          ? data.requests.map((r) => [r.id, r.request_code, r.status, String(r.quantity), r.created_at.slice(0, 10)])
          : data.components.map((c) => [c.id, c.name, c.category, String(c.total_stock), String(c.available_stock)]),
      );
      attachmentList.push({ name: `${sanitizeAttachmentName(data.normalizedType)}.pdf`, content: bytesToBase64(pdfBytes) });
    }

    const html = sanitizeText(body.message || "Track A Report Summary", 4000).replace(/\n/g, "<br>");
    const res = await sendTrackAEmail(appDb, env, toList, body.subject || "EI HUB Report", `<p>${html}</p>`, "report_pdf", {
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

  if ((path === "/api/admin/components/import/preview" || path === "/api/imports/components/analyze") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const existing = await appDb.all<{ id: string; name: string; total_stock: number; available_stock: number }>(
      "SELECT id, name, total_stock, available_stock FROM components",
      [],
    );
    const existingByName = new Map(existing.map((c) => [c.name.trim().toLowerCase(), c]));
    const existingById = new Map(existing.map((c) => [c.id.trim(), c]));

    const ct = (request.headers.get("content-type") || "").toLowerCase();
    let rawObjects: Array<Record<string, unknown>> = [];
    let fileHeaders: string[] = [];
    let mappedHeaders: string[] = [];
    let analyzeImportHash = "";
    let analyzeFilename = "import.csv";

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
      fileHeaders = parsedRows[0].map((h) => String(h || "").replace(/^\uFEFF/, "").trim());
      mappedHeaders = fileHeaders.map((h) => CSV_HEADER_MAP[normalizeCsvHeader(h)] || "");
      if (!mappedHeaders.includes("name")) throw new HttpError(400, "CSV missing required 'name' column.");
      for (let i = 1; i < parsedRows.length; i++) {
        const vals = parsedRows[i];
        const obj: Record<string, unknown> = {};
        mappedHeaders.forEach((key, idx) => {
          if (key) obj[key] = vals[idx] ?? "";
        });
        rawObjects.push(obj);
      }
    } else {
      const body = (await request.json().catch(() => ({}))) as {
        items?: Array<Record<string, unknown>>;
        headers?: string[];
        rows?: unknown[][];
        mapping?: Record<string, string>;
        import_hash?: string;
        filename?: string;
      };
      analyzeImportHash = sanitizeText(body.import_hash || "", 128);
      analyzeFilename = sanitizeText(body.filename || "import.csv", 120) || "import.csv";
      if (Array.isArray(body.headers) && Array.isArray(body.rows)) {
        if (body.rows.length === 0) {
          throw new HttpError(400, "Uploaded file contains no data rows.");
        }
        if (body.rows.length > 5000) {
          throw new HttpError(400, "The file contains too many rows. Maximum limit is 5000 rows.");
        }
        fileHeaders = body.headers.map((h) => String(h || "").replace(/^\uFEFF/, "").trim());
        mappedHeaders = fileHeaders.map((h, idx) => {
          const explicit = body.mapping && typeof body.mapping[String(idx)] === "string"
            ? body.mapping[String(idx)].trim()
            : "";
          if (explicit) return explicit === "sku" ? "component_id" : explicit;
          return CSV_HEADER_MAP[normalizeCsvHeader(h)] || "";
        });
        if (!mappedHeaders.includes("name")) {
          throw new HttpError(400, "CSV missing required 'name' column.");
        }
        for (const vals of body.rows) {
          const obj: Record<string, unknown> = {};
          mappedHeaders.forEach((key, idx) => {
            if (key && Array.isArray(vals)) obj[key] = vals[idx] ?? "";
          });
          rawObjects.push(obj);
        }
      } else if (Array.isArray(body.items) && body.items.length > 0) {
        rawObjects = body.items;
      } else {
        throw new HttpError(400, "items array, mapped rows, or CSV file is required for import preview.");
      }
    }

    if (path === "/api/admin/components/import/preview") {
      const stats = { total_rows: 0, valid_rows: 0, invalid_rows: 0, duplicate_rows: 0, update_rows: 0 };
      const rows: Array<Record<string, unknown>> = [];
      for (let i = 0; i < rawObjects.length; i++) {
        stats.total_rows++;
        const r = rawObjects[i];
        const name = sanitizeText(r.name, 120);
        const category = sanitizeText(r.category || "General", 80);
        const compId = sanitizeText(r.component_id || "", 64);
        const totalStock = Number(r.total_stock === "" || r.total_stock === undefined ? 0 : r.total_stock);
        const errors: string[] = [];
        if (!name) errors.push("Name is required");
        if (!Number.isFinite(totalStock) || totalStock < 0) errors.push("Stock must be >= 0");
        let status = "valid";
        let existingId: string | null = null;
        if (compId && existingById.has(compId)) {
          status = "duplicate";
          existingId = existingById.get(compId)?.id ?? null;
          errors.push(`Component ID '${compId}' already exists`);
        } else if (name && existingByName.has(name.toLowerCase())) {
          status = "duplicate";
          existingId = existingByName.get(name.toLowerCase())?.id ?? null;
          errors.push(`Name '${name}' already exists`);
        }
        if (errors.length > 0 && status !== "duplicate") status = "invalid";
        if (status === "invalid") stats.invalid_rows++;
        else if (status === "duplicate") stats.duplicate_rows++;
        else stats.valid_rows++;
        if (rows.length < 100) {
          rows.push({
            original_index: i + 1,
            data: { component_id: compId, name, category, total_stock: Math.max(0, totalStock) },
            status,
            errors,
            existing_id: existingId,
          });
        }
      }
      return json({ valid: stats.invalid_rows === 0, stats, rows }, 200);
    }

    // Smart Import (/api/imports/components/analyze)
    const fieldDisplayNames: Array<{ key: string; label: string }> = [
      { key: "name", label: "Component Name" },
      { key: "category", label: "Category" },
      { key: "total_stock", label: "Total Stock" },
      { key: "description", label: "Description" },
      { key: "location", label: "Storage Location" },
      { key: "unit", label: "Unit" },
      { key: "minimum_stock", label: "Minimum Stock" },
      { key: "component_id", label: "SKU Code" },
    ];
    const mapping = fieldDisplayNames.map(({ key, label }) => {
      const idx = mappedHeaders.indexOf(key);
      return {
        systemField: label,
        excelColumn: idx >= 0 ? fileHeaders[idx] : "",
        isFound: idx >= 0,
      };
    });
    const missing_required = mappedHeaders.includes("name") ? [] : ["Component Name"];

    const analyzedRows: Array<Record<string, unknown>> = [];
    const seenValidByName = new Map<string, number>();
    let validComponents = 0;
    let invalidRows = 0;
    let duplicatesMerged = 0;

    for (let i = 0; i < rawObjects.length; i++) {
      const r = rawObjects[i];
      const name = sanitizeText(r.name, 120);
      const category = sanitizeText(r.category || "General", 80) || "General";
      const compId = sanitizeText(r.component_id || "", 64);
      const description = sanitizeText(r.description || "", 500);
      const location = sanitizeText(r.location || "", 80);
      const unit = sanitizeText(r.unit || "pcs", 30) || "pcs";
      const rawStock = r.total_stock === undefined || r.total_stock === null || String(r.total_stock).trim() === "" ? 0 : Number(r.total_stock);
      const rawMinStock = r.minimum_stock === undefined || r.minimum_stock === null || String(r.minimum_stock).trim() === "" ? 0 : Number(r.minimum_stock);
      const rawCost = r.unit_cost === undefined || r.unit_cost === null || String(r.unit_cost).trim() === "" ? 0 : Number(r.unit_cost);
      const imageUrl = sanitizeText(r.image_url || "", 500);

      const errors: string[] = [];
      const warnings: string[] = [];
      if (!name) errors.push("Component name is required");
      if (!Number.isFinite(rawStock) || rawStock < 0) errors.push("Quantity must be a non-negative number");
      if (!Number.isFinite(rawMinStock) || rawMinStock < 0) errors.push("Minimum stock must be a non-negative number");
      if (!Number.isFinite(rawCost) || rawCost < 0) errors.push("Unit cost must be a non-negative number");

      if (errors.length > 0) {
        invalidRows++;
        analyzedRows.push({
          __row_index: i,
          status: "error",
          errors,
          warnings,
          selected: false,
          is_new: true,
          is_existing: false,
          existing_id: null,
          data: {
            sku: compId,
            name,
            category,
            description,
            features: "",
            total_stock: Number.isFinite(rawStock) ? Math.max(0, Math.floor(rawStock)) : 0,
            unit_cost: Number.isFinite(rawCost) ? Math.max(0, rawCost) : 0,
            location,
            image_url: imageUrl,
            unit,
            minimum_stock: Number.isFinite(rawMinStock) ? Math.max(0, Math.floor(rawMinStock)) : 0,
          },
        });
        continue;
      }

      const normName = name.toLowerCase();
      const stockInt = Math.floor(rawStock);
      if (seenValidByName.has(normName)) {
        const targetIdx = seenValidByName.get(normName)!;
        const targetRow = analyzedRows[targetIdx];
        const targetData = targetRow.data as Record<string, unknown>;
        targetData.total_stock = Number(targetData.total_stock || 0) + stockInt;
        if (!targetData.description && description) targetData.description = description;
        if (!targetData.location && location) targetData.location = location;
        (targetRow.warnings as string[]).push(`Combined duplicate row #${i + 1} (+${stockInt})`);
        if (targetRow.status === "valid") targetRow.status = "warning";
        duplicatesMerged++;
        continue;
      }

      const existingComp = (compId && existingById.get(compId)) || existingByName.get(normName) || null;
      const isExisting = Boolean(existingComp);
      const oldStock = existingComp ? Number(existingComp.total_stock ?? 0) : 0;
      const oldAvail = existingComp ? Number(existingComp.available_stock ?? 0) : 0;

      validComponents++;
      seenValidByName.set(normName, analyzedRows.length);
      analyzedRows.push({
        __row_index: i,
        status: "valid",
        errors: [],
        warnings: [],
        selected: true,
        is_new: !isExisting,
        is_existing: isExisting,
        existing_id: existingComp?.id ?? null,
        old_stock: oldStock,
        old_available: oldAvail,
        new_stock_add: oldStock + stockInt,
        data: {
          sku: compId || existingComp?.id || "",
          name,
          category,
          description,
          features: "",
          total_stock: stockInt,
          unit_cost: Math.max(0, rawCost),
          location,
          image_url: imageUrl,
          unit,
          minimum_stock: Math.max(0, Math.floor(rawMinStock)),
        },
      });
    }

    let previousImportInfo: Record<string, unknown> | null = null;
    if (analyzeImportHash) {
      await ensureAuditLogsColumns(db);
      await ensureImportJobsTable(db);
      const [prevAudit, prevHashJob] = await Promise.all([
        appDb.first<{ id: string; details_json: string | null; created_at: string }>(
          "SELECT id, details_json, created_at FROM audit_logs WHERE action = 'component.import.commit' AND entity_id = ? ORDER BY created_at DESC LIMIT 1",
          [analyzeImportHash],
        ),
        appDb.first<{
          id: string;
          status: string;
          total_rows: number;
          imported_count: number;
          updated_count: number;
          skipped_count: number;
          stock_units_added: number;
          result_json: string;
          created_at: string;
          updated_at: string;
        }>(
          "SELECT id, status, total_rows, imported_count, updated_count, skipped_count, stock_units_added, result_json, created_at, updated_at FROM import_jobs WHERE import_hash = ? ORDER BY updated_at DESC LIMIT 1",
          [analyzeImportHash],
        ),
      ]);
      let auditDetails: Record<string, unknown> = {};
      let jobResult: Record<string, unknown> = {};
      try {
        auditDetails = prevAudit?.details_json ? (JSON.parse(prevAudit.details_json) as Record<string, unknown>) : {};
      } catch { }
      try {
        jobResult = prevHashJob?.result_json ? (JSON.parse(prevHashJob.result_json) as Record<string, unknown>) : {};
      } catch { }
      const isPrevAuditDeleted = String(auditDetails.status || "").toLowerCase() === "deleted";
      const isPrevJobDeleted = prevHashJob?.status === "deleted";
      const isActiveJob = Boolean(prevHashJob && (prevHashJob.status === "completed" || prevHashJob.status === "archived"));
      const isActiveAudit = Boolean(prevAudit && !isPrevAuditDeleted && !isPrevJobDeleted);
      if (isActiveJob || isActiveAudit) {
        previousImportInfo = {
          job_id: prevHashJob?.id || String(auditDetails.job_id || ""),
          audit_id: prevAudit?.id || "",
          filename: String(auditDetails.filename || analyzeFilename),
          imported_at: prevHashJob?.updated_at || prevHashJob?.created_at || prevAudit?.created_at || "",
          total_rows: Number(prevHashJob?.total_rows ?? auditDetails.total_uploaded_rows ?? rawObjects.length),
          imported: Number(prevHashJob?.imported_count ?? auditDetails.imported ?? jobResult.imported ?? 0),
          updated: Number(prevHashJob?.updated_count ?? auditDetails.updated ?? jobResult.updated ?? 0),
          skipped: Number(prevHashJob?.skipped_count ?? auditDetails.skipped ?? jobResult.skipped ?? 0),
          stock_units_added: Number(
            prevHashJob?.stock_units_added ?? auditDetails.stockUnitsAdded ?? jobResult.stock_units_added ?? 0,
          ),
          status: String(auditDetails.status || prevHashJob?.status || "completed"),
        };
      }
    }

    return json(
      {
        success: true,
        stats: {
          total_rows: rawObjects.length,
          valid_components: validComponents,
          invalid_rows: invalidRows,
          duplicates_merged: duplicatesMerged,
          new_components: analyzedRows.filter((r) => r.status !== "error" && r.is_new).length,
          updated_components: analyzedRows.filter((r) => r.status !== "error" && r.is_existing).length,
        },
        mapping,
        missing_required,
        rows: analyzedRows,
        previous_import: previousImportInfo,
      },
      200,
    );
  }

  if (path === "/api/imports/components/verify" && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    const body = (await request.json().catch(() => ({}))) as { rows?: Array<Record<string, unknown>> };
    const inputRows = Array.isArray(body.rows) ? body.rows : [];
    if (inputRows.length === 0) {
      throw new HttpError(400, "rows array is required for verification.");
    }
    const existing = await appDb.all<{ id: string; name: string; total_stock: number; available_stock: number }>(
      "SELECT id, name, total_stock, available_stock FROM components",
      [],
    );
    const existingByName = new Map(existing.map((c) => [c.name.trim().toLowerCase(), c]));
    const existingById = new Map(existing.map((c) => [c.id.trim(), c]));

    let newComponents = 0;
    let existingComponents = 0;
    let stockUnitsAdded = 0;
    const verifiedRows = inputRows.map((r, idx) => {
      const data = (r.data && typeof r.data === "object" ? r.data : r) as Record<string, unknown>;
      const name = sanitizeText(data.name, 120);
      const sku = sanitizeText(data.sku || data.component_id || "", 64);
      const qty = Math.max(0, Math.floor(Number(data.total_stock ?? 0) || 0));
      const matched = (sku && existingById.get(sku)) || (name && existingByName.get(name.toLowerCase())) || null;
      const isNew = !matched;
      const oldStock = matched ? Number(matched.total_stock ?? 0) : 0;
      const oldAvail = matched ? Number(matched.available_stock ?? 0) : 0;
      const selected = Boolean(r.selected) && r.status !== "error" && Boolean(name);
      if (selected) {
        if (isNew) newComponents++;
        else existingComponents++;
        stockUnitsAdded += qty;
      }
      return {
        ...r,
        __row_index: typeof r.__row_index === "number" ? r.__row_index : idx,
        selected,
        is_new: isNew,
        is_existing: !isNew,
        existing_id: matched?.id ?? null,
        action: isNew ? "ADD" : "UPDATE",
        old_stock: oldStock,
        old_available: oldAvail,
        new_stock_add: oldStock + qty,
      };
    });

    return json(
      {
        rows: verifiedRows,
        stats: {
          total_rows: verifiedRows.length,
          selected_rows: verifiedRows.filter((r) => r.selected).length,
          new_components: newComponents,
          existing_components: existingComponents,
          stock_units_added: stockUnitsAdded,
        },
      },
      200,
    );
  }

  if (path.startsWith("/api/imports/components/status/") && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureImportJobsTable(db);
    const jobKey = sanitizeText(decodeURIComponent(path.slice("/api/imports/components/status/".length)), 128);
    if (!jobKey) throw new HttpError(400, "Job identifier is required.");
    const job = await appDb.first<{
      id: string;
      idempotency_key: string;
      actor_id: string;
      status: string;
      total_rows: number;
      imported_count: number;
      updated_count: number;
      skipped_count: number;
      stock_units_added: number;
      result_json: string;
      error_message: string;
      created_at: string;
      updated_at: string;
    }>("SELECT * FROM import_jobs WHERE id = ? OR idempotency_key = ? LIMIT 1", [jobKey, jobKey]);
    if (!job) throw new HttpError(404, "Import job not found.");
    let parsedResult: Record<string, unknown> = {};
    try {
      parsedResult = job.result_json ? (JSON.parse(job.result_json) as Record<string, unknown>) : {};
    } catch { }
    return json(
      {
        job_id: job.id,
        idempotency_key: job.idempotency_key,
        job_status: job.status,
        status: job.status === "completed" ? "success" : job.status,
        imported: job.imported_count,
        updated: job.updated_count,
        skipped: job.skipped_count,
        stock_units_added: job.stock_units_added,
        error_message: job.error_message || undefined,
        ...parsedResult,
      },
      200,
    );
  }

  if ((path === "/api/admin/components/import/confirm" || path === "/api/imports/components/commit") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to commit imports.");
    await ensureAuditLogsColumns(db);
    await ensureImportJobsTable(db);
    await ensureImportJobItemsTable(db);
    await ensurePurchaseOrderItemsTable(db);

    const body = (await request.json().catch(() => ({}))) as {
      filename?: string;
      import_hash?: string;
      idempotency_key?: string;
      confirm_duplicate_reimport?: boolean;
      job_id?: string;
      items?: Array<{ name?: string; category?: string; total_stock?: number; location?: string }>;
      rows?: Array<Record<string, unknown>>;
    };

    if (Array.isArray(body.rows)) {
      const importHash = sanitizeText(body.import_hash || "", 128);
      const confirmDuplicateReimport = Boolean(body.confirm_duplicate_reimport);
      const idempotencyKey =
        sanitizeText(body.idempotency_key || body.job_id || "", 128) ||
        (!confirmDuplicateReimport && importHash ? `hash_${importHash}` : "");
      const now = new Date().toISOString();

      if (idempotencyKey) {
        const existingJob = await appDb.first<{
          id: string;
          status: string;
          result_json: string;
          error_message: string;
        }>("SELECT id, status, result_json, error_message FROM import_jobs WHERE idempotency_key = ? LIMIT 1", [idempotencyKey]);
        if (existingJob) {
          if (existingJob.status === "completed") {
            let parsedResult: Record<string, unknown> = {};
            try {
              parsedResult = existingJob.result_json ? (JSON.parse(existingJob.result_json) as Record<string, unknown>) : {};
            } catch { }
            return json({ ...parsedResult, already_committed: true, job_id: existingJob.id, job_status: "completed" }, 200);
          }
          if (existingJob.status === "processing") {
            return json(
              {
                status: "processing",
                job_status: "processing",
                job_id: existingJob.id,
                detail: "Import commit is currently in progress.",
              },
              202,
            );
          }
        }
      }

      if (importHash) {
        const [prevAudit, prevHashJob] = await Promise.all([
          appDb.first<{ id: string; details_json: string | null; created_at: string }>(
            "SELECT id, details_json, created_at FROM audit_logs WHERE action = 'component.import.commit' AND entity_id = ? ORDER BY created_at DESC LIMIT 1",
            [importHash],
          ),
          appDb.first<{
            id: string;
            status: string;
            total_rows: number;
            imported_count: number;
            updated_count: number;
            skipped_count: number;
            stock_units_added: number;
            result_json: string;
            created_at: string;
            updated_at: string;
          }>(
            "SELECT id, status, total_rows, imported_count, updated_count, skipped_count, stock_units_added, result_json, created_at, updated_at FROM import_jobs WHERE import_hash = ? ORDER BY updated_at DESC LIMIT 1",
            [importHash],
          ),
        ]);

        // Case B: Another commit for this exact file hash is currently processing
        if (prevHashJob && prevHashJob.status === "processing") {
          return json(
            {
              status: "processing",
              job_status: "processing",
              job_id: prevHashJob.id,
              detail: "Import commit for this exact file is currently in progress.",
            },
            202,
          );
        }

        let auditDetails: Record<string, unknown> = {};
        let jobResult: Record<string, unknown> = {};
        try {
          auditDetails = prevAudit?.details_json ? (JSON.parse(prevAudit.details_json) as Record<string, unknown>) : {};
        } catch { }
        try {
          jobResult = prevHashJob?.result_json ? (JSON.parse(prevHashJob.result_json) as Record<string, unknown>) : {};
        } catch { }

        const isPrevAuditDeleted = String(auditDetails.status || "").toLowerCase() === "deleted";
        const isPrevJobDeleted = prevHashJob?.status === "deleted";
        const isActiveJob = Boolean(prevHashJob && (prevHashJob.status === "completed" || prevHashJob.status === "archived"));
        const isActiveAudit = Boolean(prevAudit && !isPrevAuditDeleted && !isPrevJobDeleted);

        // Case A / E: Exact file was already imported and is still active (require explicit confirmation or block with 409)
        if ((isActiveJob || isActiveAudit) && !confirmDuplicateReimport) {
          return json(
            {
              detail: "This exact file has already been imported. Upload a modified file to avoid duplicate stock additions.",
              code: "DUPLICATE_COMPLETED_IMPORT",
              already_imported: true,
              previous_import: {
                job_id: prevHashJob?.id || String(auditDetails.job_id || ""),
                audit_id: prevAudit?.id || "",
                filename: String(auditDetails.filename || body.filename || "import.csv"),
                imported_at: prevHashJob?.updated_at || prevHashJob?.created_at || prevAudit?.created_at || "",
                total_rows: Number(prevHashJob?.total_rows ?? auditDetails.total_uploaded_rows ?? body.rows.length),
                imported: Number(prevHashJob?.imported_count ?? auditDetails.imported ?? jobResult.imported ?? 0),
                updated: Number(prevHashJob?.updated_count ?? auditDetails.updated ?? jobResult.updated ?? 0),
                skipped: Number(prevHashJob?.skipped_count ?? auditDetails.skipped ?? jobResult.skipped ?? 0),
                stock_units_added: Number(
                  prevHashJob?.stock_units_added ?? auditDetails.stockUnitsAdded ?? jobResult.stock_units_added ?? 0,
                ),
                status: String(auditDetails.status || prevHashJob?.status || "completed"),
              },
            },
            409,
          );
        }
      }

      const selectedRows = body.rows.filter((r) => r && r.selected !== false && r.status !== "error");
      if (selectedRows.length === 0) {
        throw new HttpError(400, "No valid selected rows provided for import.");
      }
      if (selectedRows.length > 500) {
        throw new HttpError(400, "Maximum 500 components allowed per import batch.");
      }

      const jobId = `imp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const effectiveKey = idempotencyKey || jobId;
      await appDb.run(
        `INSERT INTO import_jobs (id, idempotency_key, import_hash, actor_id, status, total_rows, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'processing', ?, ?, ?)
         ON CONFLICT(idempotency_key) DO UPDATE SET id = excluded.id, status = 'processing', error_message = '', updated_at = excluded.updated_at`,
        [jobId, effectiveKey, importHash, user.id, selectedRows.length, now, now],
      );

      try {
        const existing = await appDb.all<{ id: string; name: string; total_stock: number }>(
          "SELECT id, name, total_stock FROM components",
          [],
        );
        const existingByName = new Map(existing.map((c) => [c.name.trim().toLowerCase(), c.id]));
        const existingById = new Map(existing.map((c) => [c.id.trim(), c.id]));
        const stockById = new Map(existing.map((c) => [c.id.trim(), Number(c.total_stock ?? 0)]));
        const stmts: Array<{ sql: string; params: unknown[] }> = [];
        let imported = 0;
        let updated = 0;
        let stockUnitsAdded = 0;
        let skipped = 0;
        let rowSeq = 0;

        for (const r of selectedRows) {
          rowSeq++;
          const d = (r.data && typeof r.data === "object" ? r.data : r) as Record<string, unknown>;
          const name = sanitizeText(d.name, 120);
          const cat = sanitizeText(d.category || "General", 80) || "General";
          const desc = sanitizeText(d.description || "", 500);
          const loc = sanitizeText(d.location || "", 80);
          const unit = sanitizeText(d.unit || "pcs", 30) || "pcs";
          const imgUrl = sanitizeText(d.image_url || "", 500);
          if (imgUrl && !imgUrl.startsWith("/api/storage/files/")) {
            let validImg = false;
            try {
              const u = new URL(imgUrl);
              validImg = (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
            } catch {}
            if (!validImg) {
              throw new HttpError(400, `Row #${rowSeq} (${name || "Item"}): Image URL must be a valid HTTP or HTTPS URL.`);
            }
          }
          const sku = sanitizeText(d.sku || d.component_id || "", 64);
          const hsnCode = sanitizeText(d.hsn_code || d.hsn || "", 32);
          const rawUnitCost = d.unit_cost ?? d.unit_price ?? d.price;
          const parsedUnitCost =
            rawUnitCost !== undefined && rawUnitCost !== null && rawUnitCost !== "" && Number.isFinite(Number(rawUnitCost)) && Number(rawUnitCost) >= 0
              ? Number(rawUnitCost)
              : null;
          const rowNumber = Number.isInteger(Number(r.row_number ?? r.rowIndex)) && Number(r.row_number ?? r.rowIndex) > 0
            ? Number(r.row_number ?? r.rowIndex)
            : rowSeq;
          const sourceRef = sanitizeText(String(r.source_ref || d.source_ref || `Row #${rowNumber}`), 120);
          const stock = Number(d.total_stock ?? 0);
          if (!name || !Number.isFinite(stock) || stock < 0) {
            skipped++;
            continue;
          }
          const stockInt = Math.floor(stock);
          const matchedId =
            (r.existing_id ? existingById.get(String(r.existing_id)) : undefined) ||
            (sku ? existingById.get(sku) : undefined) ||
            existingByName.get(name.toLowerCase()) ||
            null;

          if (matchedId) {
            const prevStock = stockById.get(matchedId) ?? 0;
            const nextStock = prevStock + stockInt;
            stockById.set(matchedId, nextStock);
            if (imgUrl) {
              stmts.push({
                sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, image_url = ?, updated_at = ? WHERE id = ?",
                params: [stockInt, stockInt, imgUrl, now, matchedId],
              });
            } else {
              stmts.push({
                sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ?",
                params: [stockInt, stockInt, now, matchedId],
              });
            }
            stmts.push({
              sql: "INSERT INTO import_job_items (id, job_id, row_number, component_id, component_name, category, hsn_code, quantity_added, unit, unit_cost, previous_stock, new_stock, source_ref, action_type, description, location, status, updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'updated', ?, ?, 'active', ?, ?)",
              params: [
                `iji_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
                jobId,
                rowNumber,
                matchedId,
                name,
                cat,
                hsnCode,
                stockInt,
                unit,
                parsedUnitCost,
                prevStock,
                nextStock,
                sourceRef,
                desc,
                loc,
                now,
                now,
              ],
            });
            updated++;
            stockUnitsAdded += stockInt;
          } else {
            const compId = sku && !existingById.has(sku) ? sku : `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
            existingByName.set(name.toLowerCase(), compId);
            existingById.set(compId, compId);
            stockById.set(compId, stockInt);
            stmts.push({
              sql: "INSERT INTO components (id, name, category, description, total_stock, available_stock, location, image_url, unit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
              params: [compId, name, cat, desc, stockInt, stockInt, loc, imgUrl, unit, now, now],
            });
            stmts.push({
              sql: "INSERT INTO import_job_items (id, job_id, row_number, component_id, component_name, category, hsn_code, quantity_added, unit, unit_cost, previous_stock, new_stock, source_ref, action_type, description, location, status, updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created', ?, ?, 'active', ?, ?)",
              params: [
                `iji_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
                jobId,
                rowNumber,
                compId,
                name,
                cat,
                hsnCode,
                stockInt,
                unit,
                parsedUnitCost,
                0,
                stockInt,
                sourceRef,
                desc,
                loc,
                now,
                now,
              ],
            });
            imported++;
            stockUnitsAdded += stockInt;
          }
        }

        if (imported === 0 && updated === 0) {
          throw new HttpError(400, "No valid component rows remained after validation.");
        }

        const cleanFilename = sanitizeText(body.filename || "import.csv", 120);
        const lowerFile = cleanFilename.toLowerCase();
        const importTypeLabel = /\.(xlsx|xls|xlsm)$/i.test(lowerFile) ? "Excel" : "CSV";
        const detailsObj = {
          filename: cleanFilename,
          import_type: "components",
          import_type_label: importTypeLabel,
          batch_ref: jobId,
          actor_name: user.full_name,
          distinct_components: imported + updated,
          total_uploaded_rows: body.rows.length,
          failed_rows: Math.max(0, body.rows.length - selectedRows.length),
          total_quantity: stockUnitsAdded,
          imported,
          updated,
          skipped,
          stockUnitsAdded,
          job_id: jobId,
          status: "committed",
        };
        const detailsStr = JSON.stringify(detailsObj);

        const responsePayload = {
          status: "success",
          job_id: jobId,
          idempotency_key: effectiveKey,
          job_status: "completed",
          imported,
          updated,
          skipped,
          metrics: {
            imported,
            updated,
            stock_units_added: stockUnitsAdded,
            skipped,
          },
        };

        stmts.push({
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'component.import.commit', 'import', ?, ?, ?, ?)",
          params: [
            `log_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
            user.id,
            user.id,
            importHash || jobId,
            detailsStr,
            detailsStr,
            now,
          ],
        });

        stmts.push({
          sql: "UPDATE import_jobs SET status = 'completed', imported_count = ?, updated_count = ?, skipped_count = ?, stock_units_added = ?, result_json = ?, updated_at = ? WHERE id = ?",
          params: [imported, updated, skipped, stockUnitsAdded, JSON.stringify(responsePayload), now, jobId],
        });

        if (stmts.length <= 250) {
          await appDb.batch(stmts);
        } else {
          const CHUNK = 200;
          for (let i = 0; i < stmts.length; i += CHUNK) {
            await appDb.batch(stmts.slice(i, i + CHUNK));
          }
        }

        return json(responsePayload, 200);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error("[ComponentImportCommit] failed", {
          jobId,
          actorId: user.id,
          rowCount: selectedRows.length,
          error: msg,
        });
        await appDb
          .run("UPDATE import_jobs SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?", [
            sanitizeText(msg, 300),
            new Date().toISOString(),
            jobId,
          ])
          .catch(() => { });
        if (err instanceof HttpError) throw err;
        throw new HttpError(500, "Import commit failed due to an internal error.");
      }
    }

    const items = Array.isArray(body.items) ? body.items : [];
    if (items.length === 0) throw new HttpError(400, "No items provided for import.");
    if (items.length > 100) {
      throw new HttpError(400, "Maximum 100 items allowed per component import batch. Please split into smaller batches.");
    }
    const now = new Date().toISOString();
    const existing = await appDb.all<{ id: string; name: string }>("SELECT id, name FROM components", []);
    const existingNames = new Set(existing.map((c) => c.name.trim().toLowerCase()));
    const stmts: Array<{ sql: string; params: unknown[] }> = [];
    let skipped = 0;
    let importedCount = 0;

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
        sql: "INSERT INTO components (id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        params: [compId, name, cat, stock, stock, loc, now, now],
      });
      importedCount++;
    }
    if (stmts.length > 0) {
      await appDb.batch(stmts);
    }
    return json({ status: "success", imported: importedCount, skipped }, 200);
  }

  if ((path === "/api/imports/purchase/ocr" || path === "/api/purchases/import/preview") && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    throw new HttpError(501, "Server-side Tesseract/Poppler OCR is not supported in Cloudflare Workers; use browser-side tesseract.js OCR.");
  }

  if (path === "/api/imports/history" && method === "GET") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureAuditLogsColumns(db);
    await ensureImportJobsTable(db);
    await ensureImportJobItemsTable(db);
    await ensurePurchaseOrderItemsTable(db);

    const reqUrl = new URL(request.url);
    const searchQ = sanitizeText(reqUrl.searchParams.get("search") || "", 120).toLowerCase();
    const typeFilter = sanitizeText(reqUrl.searchParams.get("type") || "all", 32).toLowerCase();
    const statusFilter = sanitizeText(reqUrl.searchParams.get("status") || "all", 32).toLowerCase();
    const sortParam = sanitizeText(reqUrl.searchParams.get("sort") || "date_desc", 32).toLowerCase();
    const pageNum = Math.max(1, Number.parseInt(reqUrl.searchParams.get("page") || "1", 10) || 1);
    const limitNum = Math.min(200, Math.max(1, Number.parseInt(reqUrl.searchParams.get("limit") || "50", 10) || 50));

    const rows = await appDb.all<{
      id: string;
      actor_id: string | null;
      action: string;
      entity_type: string | null;
      entity_id: string | null;
      details_json: string | null;
      created_at: string;
    }>(
      "SELECT id, actor_id, action, entity_type, entity_id, details_json, created_at FROM audit_logs WHERE action IN ('component.import.commit', 'purchase.import.confirm', 'component.create', 'po.create') ORDER BY created_at DESC LIMIT 200",
      [],
    );
    const actorIds = Array.from(new Set(rows.map((r) => r.actor_id).filter(Boolean))) as string[];
    const actorNameById = new Map<string, string>();
    for (let i = 0; i < actorIds.length; i += 80) {
      const chunk = actorIds.slice(i, i + 80);
      const placeholders = chunk.map(() => "?").join(", ");
      const profs = await appDb.all<{ id: string; full_name: string }>(
        `SELECT id, full_name FROM profiles WHERE id IN (${placeholders})`,
        chunk,
      );
      for (const p of profs) actorNameById.set(p.id, p.full_name);
    }

    const jobStatuses = await appDb
      .all<{
        id: string;
        status: string;
        stock_units_added: number | null;
        imported_count: number | null;
        updated_count: number | null;
        skipped_count: number | null;
        total_rows: number | null;
      }>(
        "SELECT id, status, stock_units_added, imported_count, updated_count, skipped_count, total_rows FROM import_jobs ORDER BY updated_at DESC LIMIT 250",
        [],
      )
      .catch(() => []);
    const jobById = new Map(jobStatuses.map((j) => [j.id, j]));

    const parsedMetaByRowId = new Map<string, Record<string, unknown>>();
    const poIdsToQuery = new Set<string>();
    const jobIdsToQuery = new Set<string>();
    for (const r of rows) {
      let details: Record<string, unknown> = {};
      try {
        details = r.details_json ? (JSON.parse(r.details_json) as Record<string, unknown>) : {};
      } catch { }
      parsedMetaByRowId.set(r.id, details);
      if (r.action === "purchase.import.confirm" || r.action === "po.create") {
        const poId = String(details.po_id || r.entity_id || "").trim();
        if (poId) poIdsToQuery.add(poId);
      } else if (r.action === "component.import.commit") {
        const jobId = String(details.job_id || r.entity_id || "").trim();
        if (jobId) jobIdsToQuery.add(jobId);
      }
    }

    const poAggById = new Map<string, { item_count: number; total_qty: number }>();
    const poRowById = new Map<string, { quantity: number; status: string }>();
    const poIdList = Array.from(poIdsToQuery);
    for (let i = 0; i < poIdList.length; i += 80) {
      const chunk = poIdList.slice(i, i + 80);
      const placeholders = chunk.map(() => "?").join(", ");
      const aggRows = await appDb
        .all<{ purchase_order_id: string; item_count: number; total_qty: number }>(
          `SELECT purchase_order_id, COUNT(*) as item_count, COALESCE(SUM(quantity), 0) as total_qty FROM purchase_order_items WHERE purchase_order_id IN (${placeholders}) GROUP BY purchase_order_id`,
          chunk,
        )
        .catch(() => []);
      for (const a of aggRows) {
        poAggById.set(a.purchase_order_id, {
          item_count: Number(a.item_count ?? 0),
          total_qty: Number(a.total_qty ?? 0),
        });
      }
      const poRows = await appDb
        .all<{ id: string; quantity: number; status: string }>(
          `SELECT id, quantity, status FROM purchase_orders WHERE id IN (${placeholders})`,
          chunk,
        )
        .catch(() => []);
      for (const p of poRows) {
        poRowById.set(p.id, { quantity: Number(p.quantity ?? 0), status: String(p.status || "") });
      }
    }

    const jobItemAggById = new Map<string, { item_count: number; active_qty: number; total_qty: number }>();
    const jobIdList = Array.from(jobIdsToQuery);
    for (let i = 0; i < jobIdList.length; i += 80) {
      const chunk = jobIdList.slice(i, i + 80);
      const placeholders = chunk.map(() => "?").join(", ");
      const aggRows = await appDb
        .all<{ job_id: string; item_count: number; active_qty: number; total_qty: number }>(
          `SELECT job_id, COUNT(*) as item_count, COALESCE(SUM(CASE WHEN COALESCE(status, 'active') != 'deleted' THEN quantity_added ELSE 0 END), 0) as active_qty, COALESCE(SUM(quantity_added), 0) as total_qty FROM import_job_items WHERE job_id IN (${placeholders}) GROUP BY job_id`,
          chunk,
        )
        .catch(() => []);
      for (const a of aggRows) {
        jobItemAggById.set(a.job_id, {
          item_count: Number(a.item_count ?? 0),
          active_qty: Number(a.active_qty ?? 0),
          total_qty: Number(a.total_qty ?? 0),
        });
      }
    }

    let items = rows.map((r) => {
      const details = parsedMetaByRowId.get(r.id) || {};
      const isManual = r.action === "component.create" || r.action === "po.create";
      const isPurchase = r.action === "purchase.import.confirm" || r.action === "po.create";
      const importType = r.action === "purchase.import.confirm" ? "purchase_ocr" : isManual ? "manual" : "components";
      const filename = String(details.filename || details.invoice_number || details.po_number || (isManual ? `Manual Entry (${r.entity_id || r.id})` : "Batch Import"));
      const lowerName = filename.toLowerCase();
      const importTypeLabel = String(
        details.import_type_label ||
          (isManual
            ? "Manual"
            : importType === "purchase_ocr"
              ? (/\.pdf$/i.test(lowerName) ? "PDF" : "OCR")
              : (/\.(xlsx|xls|xlsm)$/i.test(lowerName) ? "Excel" : "CSV")),
      );
      const jobId = String(details.job_id || (!isPurchase && !isManual ? r.entity_id || "" : ""));
      const poId = String(details.po_id || (isPurchase ? r.entity_id || "" : ""));
      const jobRow = jobId ? jobById.get(jobId) : undefined;
      const poAgg = poId ? poAggById.get(poId) : undefined;
      const poRow = poId ? poRowById.get(poId) : undefined;
      const jobItemAgg = jobId ? jobItemAggById.get(jobId) : undefined;
      const jobSt = jobRow?.status;
      const effectiveStatus = String(
        details.status || (jobSt === "completed" ? "committed" : jobSt) || "committed",
      );
      const isDeleted = effectiveStatus.toLowerCase() === "deleted";

      const distinctComponents = Number(
        details.distinct_components ??
          details.items_count ??
          (isPurchase && poAgg ? poAgg.item_count : undefined) ??
          (!isPurchase && !isManual && jobItemAgg ? jobItemAgg.item_count : undefined) ??
          (isManual
            ? 1
            : Number(details.imported ?? 0) + Number(details.updated ?? 0) ||
              Number(details.new_components ?? 0) + Number(details.updated_components ?? 0)),
      );

      let totalQuantity = 0;
      if (isPurchase) {
        if (!isDeleted && poAgg) {
          totalQuantity = poAgg.total_qty;
        } else {
          totalQuantity = Number(
            details.total_quantity ??
              details.stockUnitsAdded ??
              details.stock_units_added ??
              details.total_qty ??
              poAgg?.total_qty ??
              poRow?.quantity ??
              jobRow?.stock_units_added ??
              0,
          );
        }
      } else if (isManual) {
        totalQuantity = Number(details.total_quantity ?? details.stockUnitsAdded ?? details.stock_units_added ?? 0);
      } else {
        if (!isDeleted && jobItemAgg) {
          totalQuantity = jobItemAgg.active_qty;
        } else {
          totalQuantity = Number(
            details.total_quantity ??
              details.stockUnitsAdded ??
              details.stock_units_added ??
              jobItemAgg?.total_qty ??
              jobRow?.stock_units_added ??
              0,
          );
        }
      }

      return {
        ...details,
        id: r.id,
        actor_id: r.actor_id,
        actor_name: String(details.actor_name || (r.actor_id ? actorNameById.get(r.actor_id) : "") || "System"),
        action: r.action,
        import_type: importType,
        import_type_label: importTypeLabel,
        entity_id: r.entity_id,
        filename,
        batch_ref: String(details.batch_ref || details.job_id || details.po_number || r.entity_id || r.id),
        distinct_components: distinctComponents,
        total_uploaded_rows: Number(details.total_uploaded_rows ?? jobRow?.total_rows ?? distinctComponents),
        imported: Number(details.imported ?? details.new_components ?? jobRow?.imported_count ?? (isManual ? 1 : 0)),
        updated: Number(details.updated ?? details.updated_components ?? jobRow?.updated_count ?? 0),
        skipped: Number(details.skipped ?? jobRow?.skipped_count ?? 0),
        failed_rows: Number(details.failed_rows ?? 0),
        total_quantity: totalQuantity,
        status: effectiveStatus,
        created_at: r.created_at,
      };
    });

    if (searchQ) {
      items = items.filter(
        (it) =>
          it.filename.toLowerCase().includes(searchQ) ||
          it.batch_ref.toLowerCase().includes(searchQ) ||
          it.actor_name.toLowerCase().includes(searchQ) ||
          it.id.toLowerCase().includes(searchQ),
      );
    }
    if (typeFilter !== "all") {
      items = items.filter((it) => it.import_type_label.toLowerCase() === typeFilter || it.import_type.toLowerCase() === typeFilter);
    }
    if (statusFilter !== "all") {
      items = items.filter((it) => it.status.toLowerCase() === statusFilter);
    }
    if (sortParam === "date_asc") {
      items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    } else if (sortParam === "name_asc") {
      items.sort((a, b) => a.filename.localeCompare(b.filename));
    } else if (sortParam === "qty_desc") {
      items.sort((a, b) => b.total_quantity - a.total_quantity);
    }

    const total = items.length;
    const startIdx = (pageNum - 1) * limitNum;
    const paged = items.slice(startIdx, startIdx + limitNum);

    // Batch-prefetch child component details for the visible page so View opens instantaneously without N+1 queries
    const pagedJobIds = Array.from(
      new Set(
        paged
          .filter((it) => it.action === "component.import.commit")
          .map((it) => String((it as any).job_id || it.entity_id || "").trim())
          .filter(Boolean),
      ),
    );
    const pagedPoIds = Array.from(
      new Set(
        paged
          .filter((it) => it.action === "purchase.import.confirm" || it.action === "po.create")
          .map((it) => String((it as any).po_id || it.entity_id || "").trim())
          .filter(Boolean),
      ),
    );
    const pagedManualCompIds = Array.from(
      new Set(
        paged
          .filter((it) => it.action === "component.create")
          .map((it) => String(it.entity_id || "").trim())
          .filter(Boolean),
      ),
    );

    const jobItemsByJobId = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < pagedJobIds.length; i += 80) {
      const chunk = pagedJobIds.slice(i, i + 80);
      const placeholders = chunk.map(() => "?").join(", ");
      const rowsChunk = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, job_id, row_number, component_id, component_name, category, hsn_code, quantity_added, unit, unit_cost, previous_stock, new_stock, source_ref, action_type, description, location, status, updated_at, created_at FROM import_job_items WHERE job_id IN (${placeholders}) ORDER BY row_number ASC, created_at ASC`,
          chunk,
        )
        .catch(() => []);
      for (const r of rowsChunk) {
        const jid = String(r.job_id || "");
        if (!jobItemsByJobId.has(jid)) jobItemsByJobId.set(jid, []);
        jobItemsByJobId.get(jid)!.push(r);
      }
    }

    const poItemsByPoId = new Map<string, Array<Record<string, unknown>>>();
    for (let i = 0; i < pagedPoIds.length; i += 80) {
      const chunk = pagedPoIds.slice(i, i + 80);
      const placeholders = chunk.map(() => "?").join(", ");
      const rowsChunk = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, purchase_order_id, line_index as row_number, component_id, component_name, description, component_category as category, hsn_code, quantity as quantity_added, unit, unit_cost, total_cost, cabinet, shelf, location, created_at FROM purchase_order_items WHERE purchase_order_id IN (${placeholders}) ORDER BY line_index ASC, created_at ASC`,
          chunk,
        )
        .catch(() => []);
      for (const r of rowsChunk) {
        const pid = String(r.purchase_order_id || "");
        if (!poItemsByPoId.has(pid)) poItemsByPoId.set(pid, []);
        poItemsByPoId.get(pid)!.push(r);
      }
    }

    const allCompIds = new Set<string>(pagedManualCompIds);
    for (const arr of jobItemsByJobId.values()) {
      for (const r of arr) {
        const cid = String(r.component_id || "").trim();
        if (cid) allCompIds.add(cid);
      }
    }
    for (const arr of poItemsByPoId.values()) {
      for (const r of arr) {
        const cid = String(r.component_id || "").trim();
        if (cid) allCompIds.add(cid);
      }
    }

    const compMetaById = new Map<string, Record<string, unknown>>();
    const allCompIdList = Array.from(allCompIds);
    for (let i = 0; i < allCompIdList.length; i += 80) {
      const chunk = allCompIdList.slice(i, i + 80);
      const placeholders = chunk.map(() => "?").join(", ");
      const comps = await appDb
        .all<Record<string, unknown>>(
          `SELECT id, name, category, description, unit, unit_cost, total_stock, location, image_url, sku FROM components WHERE id IN (${placeholders})`,
          chunk,
        )
        .catch(() => []);
      for (const c of comps) compMetaById.set(String(c.id), c);
    }

    const enrichedPaged = paged.map((entry) => {
      const supplierName = String((entry as any).supplier_name || "");
      if (entry.action === "component.import.commit") {
        const jid = String((entry as any).job_id || entry.entity_id || "").trim();
        const raw = jobItemsByJobId.get(jid) || [];
        const prefetched_items = raw.map((it) => {
          const cid = String(it.component_id || "").trim();
          const comp = cid ? compMetaById.get(cid) : undefined;
          return {
            ...it,
            description: String(it.description || comp?.description || ""),
            location: String(it.location || comp?.location || ""),
            image_url: it.image_url ?? comp?.image_url ?? null,
            sku: it.sku ?? comp?.sku ?? null,
            supplier_name: supplierName,
            total_cost:
              it.unit_cost !== null && it.unit_cost !== undefined
                ? Number((Number(it.unit_cost) * Number(it.quantity_added ?? 0)).toFixed(2))
                : null,
          };
        });
        return {
          ...entry,
          prefetched_items,
          legacy_items_unavailable: prefetched_items.length === 0,
        };
      }
      if (entry.action === "purchase.import.confirm" || entry.action === "po.create") {
        const pid = String((entry as any).po_id || entry.entity_id || "").trim();
        const poNumber = String((entry as any).po_number || "");
        const raw = poItemsByPoId.get(pid) || [];
        const prefetched_items = raw.map((it) => {
          const cid = String(it.component_id || "").trim();
          const comp = cid ? compMetaById.get(cid) : undefined;
          return {
            ...it,
            description: String(it.description || comp?.description || ""),
            location: String(it.location || [it.cabinet, it.shelf].filter(Boolean).join(" / ") || comp?.location || ""),
            image_url: it.image_url ?? comp?.image_url ?? null,
            sku: it.sku ?? comp?.sku ?? null,
            supplier_name: supplierName,
            action_type: "created",
            source_ref: poNumber || "Purchase Bill",
            status: "active",
          };
        });
        return {
          ...entry,
          prefetched_items,
          legacy_items_unavailable: prefetched_items.length === 0,
        };
      }
      // Manual component.create
      const comp = entry.entity_id ? compMetaById.get(String(entry.entity_id)) : undefined;
      const prefetched_items = comp
        ? [
            {
              id: `man_${comp.id}`,
              row_number: 1,
              component_id: comp.id,
              component_name: comp.name,
              category: comp.category || "General",
              description: comp.description || "",
              hsn_code: "",
              quantity_added: Number(comp.total_stock ?? 0),
              unit: comp.unit || "pcs",
              unit_cost: comp.unit_cost ?? null,
              total_cost:
                comp.unit_cost !== null && comp.unit_cost !== undefined
                  ? Number((Number(comp.unit_cost) * Number(comp.total_stock ?? 0)).toFixed(2))
                  : null,
              location: comp.location || "",
              image_url: comp.image_url ?? null,
              supplier_name: supplierName,
              previous_stock: 0,
              new_stock: Number(comp.total_stock ?? 0),
              action_type: "created",
              source_ref: "Manual Entry",
              status: String(entry.status || "active"),
              created_at: entry.created_at,
            },
          ]
        : [];
      return {
        ...entry,
        prefetched_items,
        legacy_items_unavailable: prefetched_items.length === 0,
      };
    });

    return json(
      {
        items: enrichedPaged,
        total,
        page: pageNum,
        limit: limitNum,
        total_pages: Math.max(1, Math.ceil(total / limitNum)),
      },
      200,
    );
  }

  // Shared helper for Import History item/batch lookup, safe deletion checks, edit, delete, and archive
  if (path.startsWith("/api/imports/history/")) {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureAuditLogsColumns(db);
    await ensureImportJobsTable(db);
    await ensureImportJobItemsTable(db);
    await ensurePurchaseOrderItemsTable(db);

    const subPath = path.slice("/api/imports/history/".length);
    const parts = subPath.split("/").filter(Boolean);
    const historyId = sanitizeText(decodeURIComponent(parts[0] || ""), 100);
    if (!historyId) throw new HttpError(400, "Import history ID is required.");

    const auditRow = await appDb.first<{
      id: string;
      actor_id: string | null;
      action: string;
      entity_type: string | null;
      entity_id: string | null;
      details_json: string | null;
      created_at: string;
    }>(
      "SELECT id, actor_id, action, entity_type, entity_id, details_json, created_at FROM audit_logs WHERE id = ? OR entity_id = ? LIMIT 1",
      [historyId, historyId],
    );
    if (!auditRow) throw new HttpError(404, "Import batch record not found.");
    let details: Record<string, unknown> = {};
    try {
      details = auditRow.details_json ? (JSON.parse(auditRow.details_json) as Record<string, unknown>) : {};
    } catch { }
    const actorProf = auditRow.actor_id
      ? await appDb.first<{ full_name: string }>("SELECT full_name FROM profiles WHERE id = ? LIMIT 1", [auditRow.actor_id])
      : null;
    const actorName = String(details.actor_name || actorProf?.full_name || "System");
    const isPurchaseBatch = auditRow.action === "purchase.import.confirm" || auditRow.action === "po.create";
    const isManualComp = auditRow.action === "component.create";
    const jobId = String(details.job_id || auditRow.entity_id || historyId);
    const poId = String(details.po_id || auditRow.entity_id || "");
    const poNum = String(details.po_number || "");

    type SafeReversalComp = { id: string; name: string; total_stock: number; available_stock: number };
    const fetchComponentsMap = async (compIds: string[]): Promise<Map<string, SafeReversalComp>> => {
      const compMap = new Map<string, SafeReversalComp>();
      for (let i = 0; i < compIds.length; i += 80) {
        const chunk = compIds.slice(i, i + 80);
        const placeholders = chunk.map(() => "?").join(", ");
        const rows = await appDb
          .all<SafeReversalComp>(
            `SELECT id, name, total_stock, available_stock FROM components WHERE id IN (${placeholders})`,
            chunk,
          )
          .catch(() => []);
        for (const c of rows) compMap.set(c.id, c);
      }
      return compMap;
    };

    const analyzeSafeReversal = async (
      targetItems: Array<{
        id: string;
        component_id: string | null;
        component_name: string;
        quantity_added: number;
        action_type?: string;
        created_at?: string;
      }>,
      excludeJobId?: string,
      excludePoId?: string,
      preloadedComps?: Map<string, SafeReversalComp>,
    ) => {
      const blockers: Array<{ component_id: string | null; component_name: string; reason: string }> = [];
      const sharedComponents: Array<{ component_id: string; component_name: string; reasons: string[] }> = [];
      const sharedCompIds = new Set<string>();
      const exclusiveCompIds = new Set<string>();
      const aggByComp = new Map<string, { qty: number; name: string; minCreatedAt: string; createdHere: boolean }>();
      let totalQty = 0;

      for (const item of targetItems) {
        const qty = Number(item.quantity_added ?? 0);
        totalQty += qty;
        if (!item.component_id) continue;
        const createdAt = item.created_at || auditRow.created_at;
        const existing = aggByComp.get(item.component_id);
        if (existing) {
          existing.qty += qty;
          if (createdAt < existing.minCreatedAt) existing.minCreatedAt = createdAt;
          if (item.action_type === "created") existing.createdHere = true;
        } else {
          aggByComp.set(item.component_id, {
            qty,
            name: item.component_name,
            minCreatedAt: createdAt,
            createdHere: item.action_type === "created",
          });
        }
      }

      const uniqueCompIds = Array.from(aggByComp.keys());
      if (uniqueCompIds.length === 0) {
        return { blockers, sharedComponents, sharedCompIds, exclusiveCompIds, totalQty };
      }

      const compMap = preloadedComps ?? (await fetchComponentsMap(uniqueCompIds));
      if (preloadedComps) {
        const missing = uniqueCompIds.filter((id) => !compMap.has(id));
        if (missing.length > 0) {
          const fetched = await fetchComponentsMap(missing);
          for (const [k, v] of fetched.entries()) compMap.set(k, v);
        }
      }

      const existingCompIds = uniqueCompIds.filter((id) => compMap.has(id));
      const reqBlockedIds = new Set<string>();
      const stxCompIds = new Set<string>();
      const otherPoRefIds = new Set<string>();
      const otherJobRefIds = new Set<string>();

      const chunkPromises: Promise<void>[] = [];
      for (let i = 0; i < existingCompIds.length; i += 80) {
        const chunk = existingCompIds.slice(i, i + 80);
        const placeholders = chunk.map(() => "?").join(", ");
        chunkPromises.push(
          appDb
            .all<{ component_id: string }>(`SELECT DISTINCT component_id FROM requests WHERE component_id IN (${placeholders})`, chunk)
            .then((rows) => { for (const r of rows) reqBlockedIds.add(r.component_id); })
            .catch(() => {}),
        );
        chunkPromises.push(
          appDb
            .all<{ component_id: string }>(`SELECT DISTINCT component_id FROM request_items WHERE component_id IN (${placeholders})`, chunk)
            .then((rows) => { for (const r of rows) reqBlockedIds.add(r.component_id); })
            .catch(() => {}),
        );
        chunkPromises.push(
          appDb
            .all<{ component_id: string }>(`SELECT DISTINCT component_id FROM stock_transactions WHERE component_id IN (${placeholders})`, chunk)
            .then((rows) => { for (const r of rows) stxCompIds.add(r.component_id); })
            .catch(() => {}),
        );
        chunkPromises.push(
          (excludePoId
            ? appDb.all<{ component_id: string }>(
                `SELECT DISTINCT component_id FROM purchase_order_items WHERE component_id IN (${placeholders}) AND purchase_order_id != ?`,
                [...chunk, excludePoId],
              )
            : appDb.all<{ component_id: string }>(
                `SELECT DISTINCT component_id FROM purchase_order_items WHERE component_id IN (${placeholders})`,
                chunk,
              )
          )
            .then((rows) => { for (const r of rows) otherPoRefIds.add(r.component_id); })
            .catch(() => {}),
        );
        chunkPromises.push(
          (excludeJobId
            ? appDb.all<{ component_id: string }>(
                `SELECT DISTINCT component_id FROM import_job_items WHERE component_id IN (${placeholders}) AND job_id != ? AND status != 'deleted'`,
                [...chunk, excludeJobId],
              )
            : appDb.all<{ component_id: string }>(
                `SELECT DISTINCT component_id FROM import_job_items WHERE component_id IN (${placeholders}) AND status != 'deleted'`,
                chunk,
              )
          )
            .then((rows) => { for (const r of rows) otherJobRefIds.add(r.component_id); })
            .catch(() => {}),
        );
      }

      await Promise.all(chunkPromises);

      for (const compId of existingCompIds) {
        const comp = compMap.get(compId)!;
        const info = aggByComp.get(compId)!;
        const qty = info.qty;

        if (qty > 0 && (Number(comp.total_stock) < qty || Number(comp.available_stock) < qty)) {
          blockers.push({
            component_id: comp.id,
            component_name: comp.name,
            reason: `Insufficient available stock (${comp.available_stock} available, ${qty} required to reverse). Some units may be currently borrowed.`,
          });
          continue;
        }
        if (reqBlockedIds.has(comp.id)) {
          blockers.push({
            component_id: comp.id,
            component_name: comp.name,
            reason: "Component has borrow/return request history.",
          });
          continue;
        }

        const reasons: string[] = [];
        if (otherPoRefIds.has(comp.id)) reasons.push("Referenced by another purchase order");
        if (otherJobRefIds.has(comp.id)) reasons.push("Referenced by another import batch");
        if (stxCompIds.has(comp.id)) reasons.push("Has independent stock adjustment transactions");
        if (!info.createdHere) reasons.push("Existed prior to this import");
        if (info.createdHere && Number(comp.total_stock) > qty) reasons.push("Has additional stock from other entries");

        if (reasons.length > 0) {
          sharedCompIds.add(comp.id);
          sharedComponents.push({
            component_id: comp.id,
            component_name: comp.name,
            reasons,
          });
        } else {
          exclusiveCompIds.add(comp.id);
        }
      }
      return { blockers, sharedComponents, sharedCompIds, exclusiveCompIds, totalQty };
    };

    const checkSafeReversal = async (
      targetItems: Array<{
        id: string;
        component_id: string | null;
        component_name: string;
        quantity_added: number;
        action_type?: string;
        created_at?: string;
      }>,
      excludeJobId?: string,
      excludePoId?: string,
      preloadedComps?: Map<string, SafeReversalComp>,
    ) => {
      const analysis = await analyzeSafeReversal(targetItems, excludeJobId, excludePoId, preloadedComps);
      return analysis.blockers;
    };

    // GET /api/imports/history/:id/delete-preview
    if (parts.length === 2 && parts[1] === "delete-preview" && method === "GET") {
      if (!isPurchaseBatch && !isManualComp) {
        const activeItems = await appDb.all<{
          id: string;
          component_id: string | null;
          component_name: string;
          quantity_added: number;
          action_type: string;
          created_at: string;
        }>(
          "SELECT id, component_id, component_name, quantity_added, action_type, created_at FROM import_job_items WHERE job_id = ? AND status != 'deleted'",
          [jobId],
        );
        const compIds = Array.from(new Set(activeItems.map((it) => it.component_id).filter(Boolean) as string[]));
        const compMap = await fetchComponentsMap(compIds);
        const analysis = await analyzeSafeReversal(activeItems, jobId, undefined, compMap);
        return json(
          {
            can_delete: analysis.blockers.length === 0,
            total_components: activeItems.length,
            stock_to_reverse: analysis.totalQty,
            shared_components: analysis.sharedComponents,
            exclusive_components_count: analysis.exclusiveCompIds.size,
            blockers: analysis.blockers,
          },
          200,
        );
      }
      return json(
        {
          can_delete: true,
          total_components: Number(details.distinct_components ?? details.items_count ?? 1),
          stock_to_reverse: Number(details.total_quantity ?? details.stockUnitsAdded ?? 0),
          shared_components: [],
          exclusive_components_count: 0,
          blockers: [],
        },
        200,
      );
    }

    // GET /api/imports/history/:id
    if (parts.length === 1 && method === "GET") {
      const enrichWithComponents = async (rawItems: Array<Record<string, unknown>>, defaultSupplier = "") => {
        const compIds = Array.from(
          new Set(rawItems.map((it) => String(it.component_id || "").trim()).filter(Boolean)),
        );
        const compById = new Map<string, { image_url: string | null; description: string | null; location: string | null; sku: string | null }>();
        for (let i = 0; i < compIds.length; i += 80) {
          const chunk = compIds.slice(i, i + 80);
          const placeholders = chunk.map(() => "?").join(", ");
          const comps = await appDb
            .all<{ id: string; image_url: string | null; description: string | null; location: string | null; sku: string | null }>(
              `SELECT id, image_url, description, location, sku FROM components WHERE id IN (${placeholders})`,
              chunk,
            )
            .catch(() => []);
          for (const c of comps) compById.set(c.id, c);
        }
        return rawItems.map((it) => {
          const cid = String(it.component_id || "").trim();
          const comp = cid ? compById.get(cid) : undefined;
          return {
            ...it,
            description: String(it.description || comp?.description || ""),
            location: String(it.location || comp?.location || ""),
            image_url: it.image_url ?? comp?.image_url ?? null,
            sku: it.sku ?? comp?.sku ?? null,
            supplier_name: String(it.supplier_name || defaultSupplier || ""),
          };
        });
      };

      if (!isPurchaseBatch && !isManualComp) {
        const childItems = await appDb.all<Record<string, unknown>>(
          "SELECT id, job_id, row_number, component_id, component_name, category, hsn_code, quantity_added, unit, unit_cost, previous_stock, new_stock, source_ref, action_type, description, location, status, updated_at, created_at FROM import_job_items WHERE job_id = ? ORDER BY row_number ASC, created_at ASC",
          [jobId],
        );
        const jobRow = await appDb
          .first<{ status: string; total_rows: number | null; imported_count: number | null; updated_count: number | null; skipped_count: number | null; stock_units_added: number | null }>(
            "SELECT status, total_rows, imported_count, updated_count, skipped_count, stock_units_added FROM import_jobs WHERE id = ? LIMIT 1",
            [jobId],
          )
          .catch(() => null);
        const effectiveStatus = String(
          details.status || (jobRow?.status === "completed" ? "committed" : jobRow?.status) || "committed",
        );
        const fname = String(details.filename || "import.csv");
        const isExcel = /\.(xlsx|xls|xlsm)$/i.test(fname);
        const enrichedItems = await enrichWithComponents(
          childItems.map((it) => ({
            ...it,
            total_cost:
              it.unit_cost !== null && it.unit_cost !== undefined
                ? Number((Number(it.unit_cost) * Number(it.quantity_added ?? 0)).toFixed(2))
                : null,
          })),
          String(details.supplier_name || ""),
        );
        const activeQtySum = enrichedItems
          .filter((it) => String((it as any).status || "active") !== "deleted")
          .reduce((s, it) => s + Number((it as any).quantity_added ?? 0), 0);
        return json(
          {
            batch: {
              id: auditRow.id,
              job_id: jobId,
              import_type: "components",
              import_type_label: String(details.import_type_label || (isExcel ? "Excel" : "CSV")),
              filename: fname,
              batch_ref: String(details.batch_ref || jobId),
              actor_name: actorName,
              created_at: auditRow.created_at,
              distinct_components: childItems.length > 0 ? childItems.length : Number(details.distinct_components ?? (Number(details.imported ?? 0) + Number(details.updated ?? 0))),
              total_uploaded_rows: Number(details.total_uploaded_rows ?? jobRow?.total_rows ?? childItems.length),
              imported: Number(details.imported ?? details.new_components ?? jobRow?.imported_count ?? 0),
              updated: Number(details.updated ?? details.updated_components ?? jobRow?.updated_count ?? 0),
              skipped: Number(details.skipped ?? jobRow?.skipped_count ?? 0),
              failed_rows: Number(details.failed_rows ?? 0),
              total_quantity: childItems.length > 0 ? activeQtySum : Number(details.total_quantity ?? details.stockUnitsAdded ?? jobRow?.stock_units_added ?? 0),
              status: effectiveStatus,
            },
            items: enrichedItems,
            legacy_items_unavailable: childItems.length === 0,
          },
          200,
        );
      } else if (isManualComp) {
        const comp = auditRow.entity_id
          ? await appDb.getById<Record<string, unknown>>("components", auditRow.entity_id)
          : null;
        const manualItems = comp
          ? [
              {
                id: `man_${comp.id}`,
                row_number: 1,
                component_id: comp.id,
                component_name: comp.name,
                category: comp.category || "General",
                description: comp.description || "",
                hsn_code: "",
                quantity_added: Number(comp.total_stock ?? 0),
                unit: comp.unit || "pcs",
                unit_cost: comp.unit_cost ?? null,
                total_cost: comp.unit_cost !== null && comp.unit_cost !== undefined ? Number((Number(comp.unit_cost) * Number(comp.total_stock ?? 0)).toFixed(2)) : null,
                location: comp.location || "",
                image_url: comp.image_url ?? null,
                supplier_name: String(comp.supplier_name || details.supplier_name || ""),
                previous_stock: 0,
                new_stock: Number(comp.total_stock ?? 0),
                action_type: "created",
                source_ref: "Manual Entry",
                status: String(details.status || "active"),
                created_at: auditRow.created_at,
              },
            ]
          : [];
        return json(
          {
            batch: {
              id: auditRow.id,
              import_type: "manual",
              import_type_label: "Manual",
              filename: String(comp?.name || `Manual Entry (${auditRow.entity_id || auditRow.id})`),
              batch_ref: String(auditRow.entity_id || auditRow.id),
              actor_name: actorName,
              created_at: auditRow.created_at,
              distinct_components: manualItems.length,
              total_uploaded_rows: manualItems.length,
              imported: manualItems.length,
              updated: 0,
              skipped: 0,
              failed_rows: 0,
              total_quantity: manualItems.reduce((s, it) => s + Number(it.quantity_added ?? 0), 0),
              status: String(details.status || "committed"),
            },
            items: manualItems,
            legacy_items_unavailable: manualItems.length === 0,
          },
          200,
        );
      } else {
        const poItems = poId
          ? await appDb.all<Record<string, unknown>>(
              "SELECT id, line_index as row_number, component_id, component_name, description, component_category as category, hsn_code, quantity as quantity_added, unit, unit_cost, total_cost, cabinet, shelf, location, created_at FROM purchase_order_items WHERE purchase_order_id = ? ORDER BY line_index ASC, created_at ASC",
              [poId],
            )
          : poNum
            ? await appDb.all<Record<string, unknown>>(
                "SELECT id, line_index as row_number, component_id, component_name, description, component_category as category, hsn_code, quantity as quantity_added, unit, unit_cost, total_cost, cabinet, shelf, location, created_at FROM purchase_order_items WHERE po_number = ? ORDER BY line_index ASC, created_at ASC",
                [poNum],
              )
            : [];
        const supplierName = String(details.supplier_name || "");
        const fname = String(details.filename || details.invoice_number || poNum || "Purchase Bill");
        const enrichedPoItems = await enrichWithComponents(
          poItems.map((it) => ({
            ...it,
            location: String(it.location || [it.cabinet, it.shelf].filter(Boolean).join(" / ") || ""),
            action_type: "created",
            source_ref: poNum || "Purchase Bill",
            status: "active",
          })),
          supplierName,
        );
        const poTotalQty =
          enrichedPoItems.length > 0
            ? enrichedPoItems.reduce((s, it) => s + Number((it as any).quantity_added ?? 0), 0)
            : Number(details.total_quantity ?? details.stockUnitsAdded ?? details.total_qty ?? 0);
        return json(
          {
            batch: {
              id: auditRow.id,
              po_id: poId,
              po_number: poNum,
              invoice_number: String(details.invoice_number || poNum || ""),
              import_type: auditRow.action === "po.create" ? "manual" : "purchase_ocr",
              import_type_label: auditRow.action === "po.create" ? "Manual" : (/\.pdf$/i.test(fname) ? "PDF" : "OCR"),
              filename: fname,
              supplier_name: supplierName,
              batch_ref: poNum || poId,
              actor_name: actorName,
              created_at: auditRow.created_at,
              distinct_components: poItems.length > 0 ? poItems.length : Number(details.items_count ?? 0),
              total_uploaded_rows: Number(details.total_uploaded_rows ?? (poItems.length > 0 ? poItems.length : Number(details.items_count ?? 0))),
              imported: Number(details.new_components ?? details.imported ?? 0),
              updated: Number(details.updated_components ?? details.updated ?? 0),
              skipped: Number(details.skipped ?? 0),
              failed_rows: Number(details.failed_rows ?? 0),
              total_quantity: poTotalQty,
              status: String(details.status || "committed"),
            },
            items: enrichedPoItems,
            legacy_items_unavailable: poItems.length === 0,
          },
          200,
        );
      }
    }

    // PUT /api/imports/history/:id/items/:itemId
    if (parts.length === 3 && parts[1] === "items" && method === "PUT") {
      if (isPurchaseBatch && !isAdmin) throw new HttpError(403, "Admin privileges required to edit purchase order items.");
      const itemId = sanitizeText(decodeURIComponent(parts[2] || ""), 100);
      const body = (await parseJsonBody(request)) as {
        component_name?: string;
        sku?: string;
        category?: string;
        description?: string;
        hsn_code?: string;
        manufacturer?: string;
        model_number?: string;
        min_stock?: number;
        image_url?: string;
        quantity_added?: number;
        unit?: string;
        unit_cost?: number | null;
        location?: string;
      };
      const nowIso = new Date().toISOString();

      if (!isPurchaseBatch && !isManualComp) {
        const curItem = await appDb.first<{
          id: string;
          job_id: string;
          component_id: string | null;
          component_name: string;
          category: string;
          hsn_code: string;
          quantity_added: number;
          unit: string;
          unit_cost: number | null;
          previous_stock: number;
          new_stock: number;
          description: string;
          location: string;
          status: string;
        }>("SELECT * FROM import_job_items WHERE id = ? AND job_id = ? LIMIT 1", [itemId, jobId]);
        if (!curItem || curItem.status === "deleted") throw new HttpError(404, "Imported item not found.");

        const nextName = body.component_name !== undefined ? sanitizeText(body.component_name, 120) : curItem.component_name;
        if (!nextName) throw new HttpError(400, "Component name cannot be empty.");
        const nextCat = body.category !== undefined ? sanitizeText(body.category, 80) || "General" : curItem.category;
        const nextDesc = body.description !== undefined ? sanitizeText(body.description, 500) : (curItem.description || "");
        const nextHsn = body.hsn_code !== undefined ? sanitizeText(body.hsn_code, 32) : (curItem.hsn_code || "");
        const nextUnit = body.unit !== undefined ? sanitizeText(body.unit, 30) || "pcs" : (curItem.unit || "pcs");
        const nextLoc = body.location !== undefined ? sanitizeText(body.location, 80) : (curItem.location || "");
        const nextSku = body.sku !== undefined ? sanitizeText(body.sku, 64) : null;
        const nextMfg = body.manufacturer !== undefined ? sanitizeText(body.manufacturer, 120) : null;
        const nextModel = body.model_number !== undefined ? sanitizeText(body.model_number, 80) : null;
        const nextMinStock = body.min_stock !== undefined ? Number(body.min_stock) : null;
        if (nextMinStock !== null && (!Number.isFinite(nextMinStock) || nextMinStock < 0)) {
          throw new HttpError(400, "Minimum stock cannot be negative.");
        }
        const nextImg = body.image_url !== undefined ? sanitizeText(body.image_url, 500) : null;
        if (nextImg && !/^(https?:\/\/|data:image\/|\/)/i.test(nextImg)) {
          throw new HttpError(400, "Image URL must start with https://, http://, /, or data:image/.");
        }
        const nextQty = body.quantity_added !== undefined ? Number(body.quantity_added) : Number(curItem.quantity_added);
        if (!Number.isInteger(nextQty) || nextQty <= 0) throw new HttpError(400, "Quantity must be a positive integer.");
        const nextCost =
          body.unit_cost === null
            ? null
            : body.unit_cost !== undefined
              ? Number(body.unit_cost)
              : curItem.unit_cost;
        if (nextCost !== null && (!Number.isFinite(nextCost) || nextCost < 0)) {
          throw new HttpError(400, "Unit price cannot be negative.");
        }

        const qtyDiff = nextQty - Number(curItem.quantity_added);
        const stmts: Array<{ sql: string; params: unknown[] }> = [];
        if (curItem.component_id) {
          const comp = await appDb.getById<{ id: string; total_stock: number; available_stock: number }>("components", curItem.component_id);
          if (comp) {
            const borrowed = Number(comp.total_stock) - Number(comp.available_stock);
            if (Number(comp.total_stock) + qtyDiff < borrowed || Number(comp.available_stock) + qtyDiff < 0) {
              throw new HttpError(400, "Cannot reduce quantity below currently borrowed units.");
            }
            const compCols = await getComponentsColumnSet(db);
            stmts.push(
              buildComponentMetadataUpdate(compCols, {
                compId: comp.id,
                qtyDelta: qtyDiff,
                borrowedUnits: borrowed,
                name: nextName,
                sku: nextSku,
                category: nextCat,
                description: nextDesc,
                manufacturer: nextMfg,
                model_number: nextModel,
                min_stock: nextMinStock,
                image_url: nextImg,
                location: nextLoc,
                unit: nextUnit,
                unit_cost: nextCost,
                updated_by: user.full_name,
                nowIso,
              }),
            );
          }
        }
        const nextNewStock = Number(curItem.previous_stock ?? 0) + nextQty;
        stmts.push({
          sql: "UPDATE import_job_items SET component_name = ?, category = ?, description = ?, hsn_code = ?, quantity_added = ?, unit = ?, unit_cost = ?, new_stock = ?, location = ?, updated_at = ? WHERE id = ?",
          params: [nextName, nextCat, nextDesc, nextHsn, nextQty, nextUnit, nextCost, nextNewStock, nextLoc, nowIso, itemId],
        });
        if (qtyDiff !== 0) {
          stmts.push({
            sql: "UPDATE import_jobs SET stock_units_added = MAX(0, COALESCE(stock_units_added, 0) + ?), updated_at = ? WHERE id = ?",
            params: [qtyDiff, nowIso, jobId],
          });
          const nextBatchTotal = Math.max(
            0,
            Number(details.total_quantity ?? details.stockUnitsAdded ?? 0) + qtyDiff,
          );
          const nextBatchDetails = JSON.stringify({
            ...details,
            total_quantity: nextBatchTotal,
            stockUnitsAdded: nextBatchTotal,
          });
          stmts.push({
            sql: "UPDATE audit_logs SET details = ?, details_json = ? WHERE id = ?",
            params: [nextBatchDetails, nextBatchDetails, auditRow.id],
          });
        }
        const updDetails = JSON.stringify({
          history_id: auditRow.id,
          item_id: itemId,
          component_id: curItem.component_id,
          component_name: nextName,
          qty_diff: qtyDiff,
          updated_by: user.full_name,
          updated_at: nowIso,
        });
        stmts.push({
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'import.item.update', 'import_job_item', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, itemId, updDetails, updDetails, nowIso],
        });
        await appDb.batch(stmts);
        return json({ updated: true, id: itemId, quantity_added: nextQty, new_stock: nextNewStock }, 200);
      }
      throw new HttpError(400, "Direct item edit is supported on bulk import batches; edit purchase orders via Stock Purchases.");
    }

    // DELETE /api/imports/history/:id/items/:itemId (single imported item safe delete)
    if (parts.length === 3 && parts[1] === "items" && method === "DELETE") {
      if (isPurchaseBatch && !isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to delete purchase order items.");
      const itemId = sanitizeText(decodeURIComponent(parts[2] || ""), 100);
      const nowIso = new Date().toISOString();

      if (isPurchaseBatch) throw new HttpError(400, "Delete purchase order batches directly via Stock Purchases or batch deletion.");
      if (isManualComp) throw new HttpError(400, "Delete the single-component entry at the batch level.");

      const curItem = await appDb.first<{
        id: string;
        job_id: string;
        component_id: string | null;
        component_name: string;
        quantity_added: number;
        action_type: string;
        status: string;
        created_at: string;
      }>("SELECT id, job_id, component_id, component_name, quantity_added, action_type, status, created_at FROM import_job_items WHERE id = ? AND job_id = ? LIMIT 1", [itemId, jobId]);
      if (!curItem) throw new HttpError(404, "Imported item not found.");
      if (curItem.status === "deleted") {
        return json({ deleted: true, already_deleted: true, stock_reversed: 0 }, 200);
      }

      const analysis = await analyzeSafeReversal([curItem], jobId, undefined);
      if (analysis.blockers.length > 0) {
        return json(
          {
            detail: analysis.blockers[0].reason,
            code: "UNSAFE_TO_DELETE_DEPENDENT_TRANSACTIONS",
            blockers: analysis.blockers,
            can_archive: true,
          },
          409,
        );
      }

      const stmts: Array<{ sql: string; params: unknown[] }> = [];
      const qty = Number(curItem.quantity_added ?? 0);
      let deletedComp = false;
      if (curItem.component_id) {
        const comp = await appDb.getById<{ id: string; total_stock: number; available_stock: number }>("components", curItem.component_id);
        if (comp) {
          const isOrphanAfterReversal =
            Number(comp.total_stock) <= qty &&
            !analysis.sharedCompIds.has(comp.id) &&
            (await findOrphanedComponents(appDb, [comp.id], { excludeJobId: jobId, excludeItemId: itemId })).has(comp.id);
          if (isOrphanAfterReversal) {
            stmts.push({ sql: "DELETE FROM components WHERE id = ?", params: [comp.id] });
            deletedComp = true;
          } else {
            stmts.push({
              sql: "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND available_stock >= ?",
              params: [qty, qty, nowIso, comp.id, qty, qty],
            });
          }
        }
      }
      stmts.push({
        sql: "UPDATE import_job_items SET status = 'deleted', updated_at = ? WHERE id = ?",
        params: [nowIso, itemId],
      });
      const delDetails = JSON.stringify({
        history_id: auditRow.id,
        item_id: itemId,
        component_id: curItem.component_id,
        component_name: curItem.component_name,
        stock_reversed: qty,
        component_deleted: deletedComp,
        shared_preserved: analysis.sharedCompIds.size > 0,
        deleted_by: user.full_name,
      });
      stmts.push({
        sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'import.item.delete', 'import_job_item', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, itemId, delDetails, delDetails, nowIso],
      });
      await appDb.batch(stmts);
      return json(
        {
          deleted: true,
          item_id: itemId,
          stock_reversed: qty,
          component_deleted: deletedComp,
          shared_components_preserved: analysis.sharedComponents.length,
        },
        200,
      );
    }

    // POST /api/imports/history/:id/archive (safe non-destructive alternative)
    if (parts.length === 2 && parts[1] === "archive" && method === "POST") {
      if (isPurchaseBatch && !isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to archive purchase batches.");
      const nowIso = new Date().toISOString();
      const nextDetails = JSON.stringify({ ...details, status: "archived", archived_by: user.full_name, archived_at: nowIso });
      const stmts: Array<{ sql: string; params: unknown[] }> = [
        { sql: "UPDATE audit_logs SET details = ?, details_json = ? WHERE id = ?", params: [nextDetails, nextDetails, auditRow.id] },
      ];
      if (!isPurchaseBatch && !isManualComp) {
        stmts.push({ sql: "UPDATE import_jobs SET status = 'archived', updated_at = ? WHERE id = ?", params: [nowIso, jobId] });
      }
      const archLog = JSON.stringify({ history_id: auditRow.id, archived_by: user.full_name, archived_at: nowIso });
      stmts.push({
        sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'import.batch.archive', 'import_batch', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, auditRow.id, archLog, archLog, nowIso],
      });
      await appDb.batch(stmts);
      return json({ archived: true, id: auditRow.id, status: "archived" }, 200);
    }

    // DELETE /api/imports/history/:id?permanent=true or DELETE /api/imports/history/:id/permanent
    const reqUrlObj = new URL(request.url);
    const isPermanentDelete =
      (parts.length === 2 && parts[1] === "permanent" && method === "DELETE") ||
      (parts.length === 1 && method === "DELETE" && reqUrlObj.searchParams.get("permanent") === "true");
    if (isPermanentDelete) {
      if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to permanently delete import records.");
      const jobRow =
        !isPurchaseBatch && !isManualComp
          ? await appDb.first<{ status: string }>("SELECT status FROM import_jobs WHERE id = ? LIMIT 1", [jobId]).catch(() => null)
          : null;
      const isAlreadyDeleted =
        String(details.status || "").toLowerCase() === "deleted" ||
        String(jobRow?.status || "").toLowerCase() === "deleted";
      if (!isAlreadyDeleted) {
        throw new HttpError(400, "Only deleted import records can be permanently deleted. Delete the active import first.");
      }

      const nowIso = new Date().toISOString();
      const stmts: Array<{ sql: string; params: unknown[] }> = [];
      if (!isPurchaseBatch && !isManualComp) {
        stmts.push({ sql: "DELETE FROM import_job_items WHERE job_id = ? AND status = 'deleted'", params: [jobId] });
        stmts.push({ sql: "DELETE FROM import_jobs WHERE id = ? AND status = 'deleted'", params: [jobId] });
      } else if (isPurchaseBatch) {
        stmts.push({
          sql: "DELETE FROM import_jobs WHERE (id LIKE 'pojob_%' OR COALESCE(idempotency_key, '') LIKE 'po_key_%') AND status = 'deleted' AND (import_hash = ? OR result_json LIKE ?)",
          params: [poNum, `%"po_id":"${poId}"%`],
        });
      }
      stmts.push({ sql: "DELETE FROM audit_logs WHERE id = ?", params: [auditRow.id] });
      const permLog = JSON.stringify({
        history_id: auditRow.id,
        job_id: !isPurchaseBatch && !isManualComp ? jobId : undefined,
        po_id: isPurchaseBatch ? poId : undefined,
        filename: String(details.filename || details.po_number || auditRow.entity_id || auditRow.id),
        deleted_by: user.full_name,
        deleted_at: nowIso,
      });
      stmts.push({
        sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'import.batch.permanent_delete', 'import_batch', ?, ?, ?, ?)",
        params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, auditRow.id, permLog, permLog, nowIso],
      });
      await appDb.batch(stmts);
      return json({ permanently_deleted: true, deleted: true, id: auditRow.id }, 200);
    }

    // DELETE /api/imports/history/:id (entire import batch safe delete; ?purge=true performs atomic permanent purge)
    if (parts.length === 1 && method === "DELETE") {
      if (isPurchaseBatch && !isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required to delete purchase batches.");
      const isPurge = reqUrlObj.searchParams.get("purge") === "true";
      const nowIso = new Date().toISOString();
      if (details.status === "deleted" && !isPurge) {
        return json({ deleted: true, already_deleted: true, stock_reversed: 0 }, 200);
      }

      if (!isPurchaseBatch && !isManualComp) {
        const activeItems = await appDb.all<{
          id: string;
          component_id: string | null;
          component_name: string;
          quantity_added: number;
          action_type: string;
          status: string;
          created_at: string;
        }>(
          "SELECT id, component_id, component_name, quantity_added, action_type, status, created_at FROM import_job_items WHERE job_id = ? AND status != 'deleted'",
          [jobId],
        );

        const compIds = Array.from(new Set(activeItems.map((it) => it.component_id).filter(Boolean) as string[]));
        const compMap = await fetchComponentsMap(compIds);
        const analysis = await analyzeSafeReversal(activeItems, jobId, undefined, compMap);
        if (analysis.blockers.length > 0) {
          return json(
            {
              detail: `Cannot safely delete batch: ${analysis.blockers[0].component_name} — ${analysis.blockers[0].reason}`,
              code: "UNSAFE_TO_DELETE_DEPENDENT_TRANSACTIONS",
              blockers: analysis.blockers,
              can_archive: true,
            },
            409,
          );
        }

        const stmts: Array<{ sql: string; params: unknown[] }> = [];
        // Group reversals per component_id in case multiple rows touched the same component
        const reverseByComp = new Map<string, { qty: number; createdHere: boolean }>();
        let totalReversed = 0;
        for (const item of activeItems) {
          const qty = Number(item.quantity_added ?? 0);
          totalReversed += qty;
          if (item.component_id) {
            const cur = reverseByComp.get(item.component_id) || { qty: 0, createdHere: false };
            cur.qty += qty;
            if (item.action_type === "created") cur.createdHere = true;
            reverseByComp.set(item.component_id, cur);
          }
        }

        const zeroCandidates: string[] = [];
        for (const [compId, info] of reverseByComp.entries()) {
          const comp = compMap.get(compId);
          if (!comp) continue;
          if (Number(comp.total_stock) <= info.qty && !analysis.sharedCompIds.has(compId)) {
            zeroCandidates.push(compId);
          }
        }
        const orphanedIds = await findOrphanedComponents(appDb, zeroCandidates, { excludeJobId: jobId });
        const compsToDelete: string[] = [];
        for (const [compId, info] of reverseByComp.entries()) {
          const comp = compMap.get(compId);
          if (!comp) continue;
          // Only delete components that are exclusively owned / orphaned after reversal; preserve shared components!
          if (orphanedIds.has(compId) && Number(comp.total_stock) <= info.qty) {
            compsToDelete.push(compId);
          } else {
            stmts.push({
              sql: "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND available_stock >= ?",
              params: [info.qty, info.qty, nowIso, compId, info.qty, info.qty],
            });
          }
        }
        for (let i = 0; i < compsToDelete.length; i += 80) {
          const chunk = compsToDelete.slice(i, i + 80);
          const placeholders = chunk.map(() => "?").join(", ");
          stmts.push({ sql: `DELETE FROM components WHERE id IN (${placeholders})`, params: chunk });
        }

        if (isPurge) {
          const hasStockTxTable = await db
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='stock_transactions' LIMIT 1")
            .first<{ name?: string }>()
            .catch(() => null);
          if (hasStockTxTable?.name) {
            stmts.push({
              sql: "DELETE FROM stock_transactions WHERE reference_id IN (?, ?)",
              params: [jobId, auditRow.id],
            });
          }
          stmts.push({ sql: "DELETE FROM import_job_items WHERE job_id = ?", params: [jobId] });
          stmts.push({ sql: "DELETE FROM import_jobs WHERE id = ?", params: [jobId] });
          stmts.push({ sql: "DELETE FROM audit_logs WHERE id = ?", params: [auditRow.id] });
          const delLog = JSON.stringify({
            history_id: auditRow.id,
            job_id: jobId,
            filename: String(details.filename || auditRow.entity_id || auditRow.id),
            items_affected: activeItems.length,
            stock_reversed: totalReversed,
            components_deleted: compsToDelete.length,
            shared_components_preserved: analysis.sharedComponents.length,
            deleted_by: user.full_name,
            deleted_at: nowIso,
          });
          stmts.push({
            sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'import.batch.permanent_delete', 'import_batch', ?, ?, ?, ?)",
            params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, auditRow.id, delLog, delLog, nowIso],
          });
        } else {
          stmts.push({ sql: "UPDATE import_job_items SET status = 'deleted', updated_at = ? WHERE job_id = ?", params: [nowIso, jobId] });
          stmts.push({ sql: "UPDATE import_jobs SET status = 'deleted', updated_at = ? WHERE id = ?", params: [nowIso, jobId] });
          const nextDetails = JSON.stringify({ ...details, status: "deleted", deleted_by: user.full_name, deleted_at: nowIso });
          stmts.push({ sql: "UPDATE audit_logs SET details = ?, details_json = ? WHERE id = ?", params: [nextDetails, nextDetails, auditRow.id] });
          const delLog = JSON.stringify({
            history_id: auditRow.id,
            job_id: jobId,
            items_affected: activeItems.length,
            stock_reversed: totalReversed,
            components_deleted: compsToDelete.length,
            shared_components_preserved: analysis.sharedComponents.length,
            deleted_by: user.full_name,
          });
          stmts.push({
            sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'import.batch.delete', 'import_batch', ?, ?, ?, ?)",
            params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, auditRow.id, delLog, delLog, nowIso],
          });
        }
        await appDb.batch(stmts);
        return json(
          {
            deleted: true,
            id: auditRow.id,
            items_affected: activeItems.length,
            stock_reversed: totalReversed,
            components_deleted: compsToDelete.length,
            shared_components_preserved: analysis.sharedComponents.length,
            shared_components: analysis.sharedComponents,
          },
          200,
        );
      }

      if (isManualComp && auditRow.entity_id) {
        const comp = await appDb.getById<{ id: string; name: string; total_stock: number; available_stock: number }>("components", auditRow.entity_id);
        const qty = comp ? Number(comp.total_stock ?? 0) : 0;
        const blockers = comp
          ? await checkSafeReversal([{ id: auditRow.id, component_id: comp.id, component_name: comp.name, quantity_added: qty, action_type: "created", created_at: auditRow.created_at }])
          : [];
        if (blockers.length > 0) {
          return json(
            {
              detail: blockers[0].reason,
              code: "UNSAFE_TO_DELETE_DEPENDENT_TRANSACTIONS",
              blockers,
              can_archive: true,
            },
            409,
          );
        }
        const stmts: Array<{ sql: string; params: unknown[] }> = [];
        if (comp) stmts.push({ sql: "DELETE FROM components WHERE id = ?", params: [comp.id] });
        const nextDetails = JSON.stringify({ ...details, status: "deleted", deleted_by: user.full_name, deleted_at: nowIso });
        stmts.push({ sql: "UPDATE audit_logs SET details = ?, details_json = ? WHERE id = ?", params: [nextDetails, nextDetails, auditRow.id] });
        await appDb.batch(stmts);
        return json({ deleted: true, id: auditRow.id, items_affected: comp ? 1 : 0, stock_reversed: qty }, 200);
      }

      if (isPurchaseBatch && poId) {
        const poItems = await appDb.all<{
          id: string;
          component_id: string | null;
          component_name: string;
          quantity: number;
          created_at: string;
        }>("SELECT id, component_id, component_name, quantity, created_at FROM purchase_order_items WHERE purchase_order_id = ?", [poId]);
        const blockers = await checkSafeReversal(
          poItems.map((it) => ({
            id: it.id,
            component_id: it.component_id,
            component_name: it.component_name,
            quantity_added: Number(it.quantity ?? 0),
            action_type: "updated",
            created_at: it.created_at,
          })),
          undefined,
          poId,
        );
        if (blockers.length > 0) {
          return json(
            {
              detail: `Cannot safely delete purchase batch: ${blockers[0].component_name} — ${blockers[0].reason}`,
              code: "UNSAFE_TO_DELETE_DEPENDENT_TRANSACTIONS",
              blockers,
              can_archive: true,
            },
            409,
          );
        }
        const stmts: Array<{ sql: string; params: unknown[] }> = [];
        const reverseByComp = new Map<string, number>();
        let totalReversed = 0;
        for (const it of poItems) {
          const qty = Number(it.quantity ?? 0);
          totalReversed += qty;
          if (it.component_id && qty > 0) {
            reverseByComp.set(it.component_id, (reverseByComp.get(it.component_id) || 0) + qty);
          }
        }
        const poCompIds = Array.from(reverseByComp.keys());
        const poCompMap = await fetchComponentsMap(poCompIds);
        const zeroCandidates: string[] = [];
        for (const [compId, qty] of reverseByComp.entries()) {
          const comp = poCompMap.get(compId);
          if (comp && Number(comp.total_stock) - qty <= 0) {
            zeroCandidates.push(compId);
          }
        }
        const orphanedIds = await findOrphanedComponents(appDb, zeroCandidates, { excludePoId: poId });
        const poCompsToDelete: string[] = [];
        for (const [compId, qty] of reverseByComp.entries()) {
          if (orphanedIds.has(compId)) {
            poCompsToDelete.push(compId);
          } else {
            stmts.push({
              sql: "UPDATE components SET total_stock = total_stock - ?, available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND total_stock >= ? AND available_stock >= ?",
              params: [qty, qty, nowIso, compId, qty, qty],
            });
          }
        }
        for (let i = 0; i < poCompsToDelete.length; i += 80) {
          const chunk = poCompsToDelete.slice(i, i + 80);
          const ph = chunk.map(() => "?").join(", ");
          stmts.push({ sql: `DELETE FROM components WHERE id IN (${ph})`, params: chunk });
        }
        stmts.push({ sql: "DELETE FROM purchase_order_items WHERE purchase_order_id = ?", params: [poId] });
        stmts.push({ sql: "DELETE FROM purchase_orders WHERE id = ?", params: [poId] });
        stmts.push({
          sql: "UPDATE import_jobs SET status = 'deleted', updated_at = ? WHERE (id LIKE 'pojob_%' OR COALESCE(idempotency_key, '') LIKE 'po_key_%') AND (import_hash = ? OR result_json LIKE ?)",
          params: [nowIso, poNum, `%"po_id":"${poId}"%`],
        });
        const nextDetails = JSON.stringify({ ...details, status: "deleted", deleted_by: user.full_name, deleted_at: nowIso });
        stmts.push({ sql: "UPDATE audit_logs SET details = ?, details_json = ? WHERE id = ?", params: [nextDetails, nextDetails, auditRow.id] });
        const delLog = JSON.stringify({ history_id: auditRow.id, po_id: poId, po_number: poNum, items_affected: poItems.length, stock_reversed: totalReversed, deleted_by: user.full_name });
        stmts.push({
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'import.batch.delete', 'import_batch', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, auditRow.id, delLog, delLog, nowIso],
        });
        await appDb.batch(stmts);
        return json({ deleted: true, id: auditRow.id, items_affected: poItems.length, stock_reversed: totalReversed }, 200);
      }

      throw new HttpError(404, "Target import batch cannot be resolved.");
    }
  }

  if ((path === "/api/purchases/import/confirm" || path === "/api/imports/purchase/verify" || path === "/api/imports/purchase/confirm") && method === "POST") {
    if (!isFacultyOrAdmin) {
      throw new HttpError(403, "Faculty or admin privileges required.");
    }
    const body = (await request.json().catch(() => ({}))) as {
      supplier_name?: string;
      po_number?: string;
      metadata?: {
        supplier_name?: string;
        supplier_gst?: string;
        po_number?: string;
        invoice_number?: string;
        invoice_date?: string;
        due_date?: string;
        taxable_amount?: number;
        cgst?: number;
        sgst?: number;
        igst?: number;
        gst_tax?: number;
        calculated_grand_total?: number;
        printed_grand_total?: number;
        has_discrepancy?: boolean;
        acknowledge_mismatch?: boolean;
        discrepancy_reason?: string;
        allow_duplicate?: boolean;
        idempotency_key?: string;
        correction_audit?: unknown[];
        item_provenance?: unknown[];
      };
      items?: Array<{ component_id?: string; name?: string; quantity?: number; unit_cost?: number }>;
      line_items?: Array<{
        component_id?: string;
        matched_component_id?: string;
        item_name?: string;
        name?: string;
        category?: string;
        description?: string;
        hsn_code?: string;
        unit?: string;
        quantity?: number;
        unit_price?: number;
        unit_cost?: number;
        discount?: number;
        tax_rate?: number;
      }>;
    };
    const isLineItemsMode = Array.isArray(body.line_items) && !Array.isArray(body.items);
    const rawItems = Array.isArray(body.items) ? body.items : Array.isArray(body.line_items) ? body.line_items : [];
    const items = rawItems.map((it) => ({
      component_id: it.component_id ?? (it as { matched_component_id?: string }).matched_component_id,
      name: it.name ?? (it as { item_name?: string }).item_name,
      category: (it as { category?: string }).category || "General",
      description: (it as { description?: string }).description || "",
      unit: (it as { unit?: string }).unit || "pcs",
      hsn_code: (it as { hsn_code?: string }).hsn_code || "",
      quantity: it.quantity,
      unit_cost: it.unit_cost ?? (it as { unit_price?: number }).unit_price ?? 0,
      discount: Number((it as { discount?: number }).discount ?? 0),
      tax_rate: Number((it as { tax_rate?: number }).tax_rate ?? 0),
      gst_amount: Number((it as { gst_amount?: number }).gst_amount ?? 0),
      total: (it as { total?: number }).total,
      location: (it as { location?: string }).location || "",
    }));
    if (items.length === 0) throw new HttpError(400, "At least one purchase item is required.");
    if (!path.endsWith("/verify") && items.length > 250) {
      throw new HttpError(400, "Maximum 250 items allowed per purchase import batch. Please split into smaller batches.");
    }
    const supplier = sanitizeText(body.supplier_name || body.metadata?.supplier_name || "Imported Supplier", 120);
    const poNum = sanitizeText(body.po_number || body.metadata?.po_number || body.metadata?.invoice_number || `PO-${Date.now()}`, 64);

    let totalCost = 0;
    for (const it of items) {
      const qty = Number(it.quantity ?? 0);
      const cost = Number(it.unit_cost ?? 0);
      const disc = Number(it.discount ?? 0);
      if (!Number.isFinite(qty) || qty <= 0) throw new HttpError(400, "Each item quantity must be > 0.");
      if (!Number.isFinite(cost) || cost < 0) throw new HttpError(400, "Each item unit_cost must be >= 0.");
      totalCost += qty * cost * (1 - Math.max(0, Math.min(100, disc)) / 100);
    }

    if (path.endsWith("/verify")) {
      const existing = await appDb.all<{ id: string; name: string; total_stock: number; available_stock: number }>(
        "SELECT id, name, total_stock, available_stock FROM components",
        [],
      );
      const byName = new Map(existing.map((c) => [c.name.trim().toLowerCase(), c]));
      const byId = new Map(existing.map((c) => [c.id, c]));

      const invOrPo = sanitizeText(body.metadata?.invoice_number || body.metadata?.po_number || body.po_number || "", 64);
      const dupPo = invOrPo
        ? await appDb.first<{ id: string; po_number: string; supplier_name: string; created_at: string }>(
          "SELECT id, po_number, supplier_name, created_at FROM purchase_orders WHERE po_number = ? LIMIT 1",
          [invOrPo],
        )
        : null;

      const supName = sanitizeText(body.metadata?.supplier_name || body.supplier_name || "", 120);
      const supMatch = supName
        ? await appDb.first<{ supplier_name: string }>(
          "SELECT supplier_name FROM purchase_orders WHERE LOWER(supplier_name) = ? LIMIT 1",
          [supName.toLowerCase()],
        )
        : null;

      const poRef = sanitizeText(body.metadata?.po_number || body.po_number || "", 64);
      const poMatch = poRef
        ? await appDb.first<{ id: string; po_number: string; quantity: number; status: string }>(
          "SELECT id, po_number, quantity, status FROM purchase_orders WHERE po_number = ? LIMIT 1",
          [poRef],
        )
        : null;

      const tokenize = (s: string) =>
        s
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, " ")
          .trim()
          .split(/\s+/)
          .filter((t) => t.length >= 2);

      const verifiedLineItems = Array.isArray(body.line_items)
        ? body.line_items.map((li) => {
          const explicitId = li.matched_component_id || li.component_id || null;
          const nm = String(li.item_name ?? li.name ?? "").trim().toLowerCase();
          const matched = (explicitId ? byId.get(explicitId) : undefined) || (nm ? byName.get(nm) : undefined) || null;
          const matchedId = matched?.id || explicitId || null;
          const qty = Math.max(0, Number(li.quantity ?? 0));

          let possibleMatch: { id: string; name: string; similarity: number } | null = null;
          if (!matchedId && nm) {
            const liTokens = new Set(tokenize(nm));
            if (liTokens.size > 0) {
              let bestScore = 0;
              let bestComp: { id: string; name: string } | null = null;
              for (const c of existing) {
                const cTokens = new Set(tokenize(c.name));
                if (cTokens.size === 0) continue;
                let overlap = 0;
                for (const t of liTokens) {
                  if (cTokens.has(t)) overlap++;
                }
                const unionSize = new Set([...liTokens, ...cTokens]).size;
                const score = Math.round((overlap / Math.max(1, unionSize)) * 100);
                if (score > bestScore) {
                  bestScore = score;
                  bestComp = c;
                }
              }
              if (bestComp && bestScore >= 60) {
                possibleMatch = { id: bestComp.id, name: bestComp.name, similarity: bestScore };
              }
            }
          }

          return {
            ...li,
            matched_component_id: matchedId,
            is_existing: Boolean(matchedId),
            is_new: !matchedId,
            possible_match: possibleMatch,
            status: matchedId
              ? "✓ VERIFIED EXISTING"
              : possibleMatch
                ? "⚠ POSSIBLE MATCH"
                : "✓ VERIFIED NEW",
            old_stock: matched ? Number(matched.total_stock ?? 0) : 0,
            new_stock: (matched ? Number(matched.total_stock ?? 0) : 0) + Math.round(qty),
          };
        })
        : items;
      return json(
        {
          status: "ok",
          verified: true,
          items_count: items.length,
          total_cost: totalCost,
          is_duplicate: Boolean(dupPo),
          duplicate_info: dupPo
            ? {
              invoice_number: dupPo.po_number,
              supplier_name: dupPo.supplier_name,
              existing_id: dupPo.id,
              created_at: dupPo.created_at,
            }
            : null,
          supplier_match: supMatch
            ? { id: supMatch.supplier_name, name: supMatch.supplier_name, gstin: "", is_existing: true }
            : null,
          po_match: poMatch || null,
          line_items: verifiedLineItems,
        },
        200,
      );
    }

    if (body.metadata?.has_discrepancy) {
      const reason = sanitizeText(body.metadata.discrepancy_reason || "", 300);
      if (!body.metadata.acknowledge_mismatch || !reason) {
        throw new HttpError(400, "Financial discrepancy must be acknowledged with a reason before confirming.");
      }
    }

    const metaCgst = Number(body.metadata?.cgst ?? 0);
    const metaSgst = Number(body.metadata?.sgst ?? 0);
    const metaIgst = Number(body.metadata?.igst ?? 0);
    const metaTaxable = Number(body.metadata?.taxable_amount ?? totalCost);
    if (
      !Number.isFinite(metaCgst) || metaCgst < 0 ||
      !Number.isFinite(metaSgst) || metaSgst < 0 ||
      !Number.isFinite(metaIgst) || metaIgst < 0 ||
      !Number.isFinite(metaTaxable) || metaTaxable < 0
    ) {
      throw new HttpError(400, "Tax and taxable amounts cannot be negative.");
    }
    if (metaIgst > 0 && (metaCgst > 0 || metaSgst > 0)) {
      throw new HttpError(400, "Incompatible GST structures: cannot apply IGST simultaneously with CGST/SGST.");
    }

    await ensureAuditLogsColumns(db);
    await ensureImportJobsTable(db);
    await ensureImportJobItemsTable(db);
    await ensurePurchaseOrderItemsTable(db);

    const reqIdempotencyKey = sanitizeText(
      (body as any).idempotency_key || body.metadata?.idempotency_key || "",
      128,
    );
    const effectivePurchaseKey = reqIdempotencyKey ? `po_key_${reqIdempotencyKey}` : "";
    const now = new Date().toISOString();

    if (effectivePurchaseKey) {
      const prevJob = await appDb.first<{ id: string; status: string; result_json: string }>(
        "SELECT id, status, result_json FROM import_jobs WHERE idempotency_key = ? LIMIT 1",
        [effectivePurchaseKey],
      );
      if (prevJob) {
        if (prevJob.status === "completed") {
          let parsedRes: Record<string, unknown> = {};
          try {
            parsedRes = prevJob.result_json ? (JSON.parse(prevJob.result_json) as Record<string, unknown>) : {};
          } catch { }
          return json({ ...parsedRes, already_committed: true, job_id: prevJob.id, job_status: "completed" }, 200);
        }
        if (prevJob.status === "processing") {
          return json(
            { status: "processing", job_status: "processing", job_id: prevJob.id, detail: "Purchase confirmation is in progress." },
            202,
          );
        }
      }
    }

    const dupPo = await appDb.first<{ id: string }>(
      "SELECT id FROM purchase_orders WHERE po_number = ? LIMIT 1",
      [poNum],
    );
    if (dupPo) {
      throw new HttpError(409, `Duplicate purchase order / invoice number '${poNum}'.`);
    }

    const poId = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const purchaseJobId = `pojob_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    if (effectivePurchaseKey) {
      await appDb.run(
        `INSERT INTO import_jobs (id, idempotency_key, import_hash, actor_id, status, total_rows, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'processing', ?, ?, ?)
         ON CONFLICT(idempotency_key) DO UPDATE SET id = excluded.id, status = 'processing', error_message = '', updated_at = excluded.updated_at`,
        [purchaseJobId, effectivePurchaseKey, poNum, user.id, items.length, now, now],
      );
    }

    const existingAll = await appDb.all<{ id: string; name: string }>("SELECT id, name FROM components", []);
    const existingById = new Map(existingAll.map((r) => [r.id, r]));
    const existingByName = new Map(existingAll.map((r) => [r.name.trim().toLowerCase(), r]));

    const firstCompId = items[0]?.component_id ? sanitizeText(items[0].component_id, 64) : null;
    const totalQty = items.reduce((sum, it) => sum + Math.max(0, Number(it.quantity ?? 0)), 0);
    const grandTotalForPo = Number(body.metadata?.calculated_grand_total ?? totalCost) || totalCost;
    const poMeta = body.metadata as Record<string, any> | undefined;

    const stmts: Array<{ sql: string; params: unknown[] }> = [
      {
        sql: `INSERT INTO purchase_orders (
          id, po_number, supplier_name, supplier_contact, supplier_address, supplier_gst,
          invoice_number, invoice_date, due_date, subtotal, discount, cgst, sgst, igst, cess,
          freight_charges, packing_charges, other_charges, round_off,
          component_id, quantity, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)`,
        params: [
          poId,
          poNum,
          supplier,
          sanitizeText(poMeta?.supplier_phone || poMeta?.supplier_contact || "", 64),
          sanitizeText(poMeta?.supplier_address || "", 250),
          sanitizeText(poMeta?.supplier_gst || "", 32),
          sanitizeText(poMeta?.invoice_number || poNum, 64),
          sanitizeText(poMeta?.invoice_date || "", 32),
          sanitizeText(poMeta?.due_date || "", 32),
          Number(poMeta?.taxable_amount ?? totalCost),
          Number(poMeta?.discount ?? 0),
          metaCgst,
          metaSgst,
          metaIgst,
          Number(poMeta?.cess ?? 0),
          Number(poMeta?.freight_charges ?? 0),
          Number(poMeta?.packing_charges ?? 0),
          Number(poMeta?.other_charges ?? 0),
          Number(poMeta?.round_off ?? 0),
          firstCompId,
          totalQty,
          grandTotalForPo,
          user.id,
          user.full_name,
          now,
          now,
        ],
      },
    ];

    let newCompsCreated = 0;
    let existingCompsUpdated = 0;
    let lineIndex = 0;

    for (const it of items) {
      lineIndex++;
      const qty = Number(it.quantity ?? 0);
      const unitCostVal = Number(it.unit_cost ?? (it as any).unit_price ?? 0);
      const hsnVal = sanitizeText((it as any).hsn_code || "", 32);
      const unitVal = sanitizeText(it.unit || "pcs", 30) || "pcs";
      const discVal = Number((it as any).discount ?? 0) || 0;
      const taxRateVal = Number((it as any).tax_rate ?? 0) || 0;
      const gstAmtVal = Number((it as any).gst_amount ?? 0) || 0;
      const discountedBase = qty * unitCostVal * (1 - Math.max(0, Math.min(100, discVal)) / 100);
      const rawLineTotal = (it as any).total !== undefined && (it as any).total !== null ? Number((it as any).total) : discountedBase + gstAmtVal;
      const lineTotalVal = Number.isFinite(rawLineTotal) ? Number(rawLineTotal.toFixed(2)) : Number(discountedBase.toFixed(2));
      const catVal = sanitizeText(it.category || "General", 80) || "General";
      const locVal = sanitizeText((it as any).location || "", 80);

      let resolvedCompId: string | null = null;
      let resolvedCompName = sanitizeText(it.name || "", 120);
      let resolvedCompCat = catVal;

      if (it.component_id) {
        const cid = sanitizeText(it.component_id, 64);
        const comp = existingById.get(cid);
        if (!comp) {
          if (effectivePurchaseKey) {
            await appDb.run("UPDATE import_jobs SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?", [
              `Component '${cid}' not found.`,
              new Date().toISOString(),
              purchaseJobId,
            ]).catch(() => { });
          }
          throw new HttpError(404, `Component '${cid}' not found.`);
        }
        resolvedCompId = cid;
        resolvedCompName = resolvedCompName || comp.name;
        const rawItemImg = sanitizeText((it as any).image_url || "", 500);
        if (rawItemImg && !rawItemImg.startsWith("/api/storage/files/")) {
          let validImg = false;
          try {
            const u = new URL(rawItemImg);
            validImg = (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
          } catch {}
          if (!validImg) {
            throw new HttpError(400, `Line #${lineIndex} (${resolvedCompName || "Item"}): Image URL must be a valid HTTP or HTTPS URL.`);
          }
        }
        if (rawItemImg) {
          stmts.push({
            sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, image_url = ?, updated_at = ? WHERE id = ?",
            params: [qty, qty, rawItemImg, now, cid],
          });
        } else {
          stmts.push({
            sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ?",
            params: [qty, qty, now, cid],
          });
        }
        existingCompsUpdated++;
      } else if (isLineItemsMode && it.name) {
        const cleanName = sanitizeText(it.name, 120);
        const rawItemImg = sanitizeText((it as any).image_url || "", 500);
        if (rawItemImg && !rawItemImg.startsWith("/api/storage/files/")) {
          let validImg = false;
          try {
            const u = new URL(rawItemImg);
            validImg = (u.protocol === "http:" || u.protocol === "https:") && Boolean(u.hostname);
          } catch {}
          if (!validImg) {
            throw new HttpError(400, `Line #${lineIndex} (${cleanName || "Item"}): Image URL must be a valid HTTP or HTTPS URL.`);
          }
        }
        const matchedByName = existingByName.get(cleanName.toLowerCase());
        if (matchedByName) {
          resolvedCompId = matchedByName.id;
          resolvedCompName = matchedByName.name;
          if (rawItemImg) {
            stmts.push({
              sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, image_url = ?, updated_at = ? WHERE id = ?",
              params: [qty, qty, rawItemImg, now, matchedByName.id],
            });
          } else {
            stmts.push({
              sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ?",
              params: [qty, qty, now, matchedByName.id],
            });
          }
          existingCompsUpdated++;
        } else {
          const newCompId = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
          const desc = sanitizeText(it.description || "", 500);
          existingByName.set(cleanName.toLowerCase(), { id: newCompId, name: cleanName });
          existingById.set(newCompId, { id: newCompId, name: cleanName });
          resolvedCompId = newCompId;
          resolvedCompName = cleanName;
          stmts.push({
            sql: "INSERT INTO components (id, name, category, description, total_stock, available_stock, location, image_url, unit, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?)",
            params: [newCompId, cleanName, catVal, desc, qty, qty, rawItemImg, unitVal, now, now],
          });
          newCompsCreated++;
        }
      }

      if (resolvedCompName) {
        const itemDesc = sanitizeText(it.description || "", 500);
        const itemDiscAmt = Number(((qty * unitCostVal * Math.max(0, Math.min(100, discVal))) / 100).toFixed(2));
        const itemCab = sanitizeText((it as any).cabinet || "", 40);
        const itemShelf = sanitizeText((it as any).shelf || "", 40);
        stmts.push({
          sql: "INSERT INTO purchase_order_items (id, purchase_order_id, po_number, line_index, component_id, component_name, description, component_category, hsn_code, quantity, unit, unit_cost, discount, discount_amount, tax_rate, gst_amount, additional_charges, total_cost, cabinet, shelf, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)",
          params: [
            `poi_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
            poId,
            poNum,
            lineIndex,
            resolvedCompId,
            resolvedCompName,
            itemDesc,
            resolvedCompCat,
            hsnVal,
            qty,
            unitVal,
            unitCostVal,
            discVal,
            itemDiscAmt,
            taxRateVal,
            gstAmtVal,
            lineTotalVal,
            itemCab,
            itemShelf,
            locVal,
            now,
            now,
          ],
        });
      }
    }

    const purchaseDetailsObj = {
      po_number: poNum,
      invoice_number: sanitizeText(body.metadata?.invoice_number || poNum, 64),
      invoice_date: sanitizeText(body.metadata?.invoice_date || "", 32),
      due_date: sanitizeText(body.metadata?.due_date || "", 32),
      supplier_name: supplier,
      supplier_gst: sanitizeText(body.metadata?.supplier_gst || "", 20),
      taxable_amount: Number(body.metadata?.taxable_amount ?? totalCost),
      cgst: Number(body.metadata?.cgst ?? 0),
      sgst: Number(body.metadata?.sgst ?? 0),
      igst: Number(body.metadata?.igst ?? 0),
      grand_total: grandTotalForPo,
      discrepancy_acknowledged: Boolean(body.metadata?.acknowledge_mismatch),
      discrepancy_reason: sanitizeText(body.metadata?.discrepancy_reason || "", 300),
      confirmed_by: sanitizeText(user.email || user.id, 120),
      confirmed_at: now,
      correction_audit: Array.isArray(body.metadata?.correction_audit)
        ? body.metadata.correction_audit.slice(0, 100).map((c: any) => ({
          field: sanitizeText(c?.field || "", 40),
          item_name: sanitizeText(c?.item_name || "", 120),
          row_id: sanitizeText(c?.row_id || "", 64),
          original_value: c?.original_value ?? null,
          corrected_value: c?.corrected_value ?? null,
          corrected_by: sanitizeText(c?.corrected_by || user.email || user.id, 120),
          corrected_at: sanitizeText(c?.corrected_at || now, 40),
          source_mode: c?.source_mode === "manual_verified" ? "manual_verified" : "ocr",
        }))
        : [],
      item_provenance: Array.isArray(body.metadata?.item_provenance)
        ? body.metadata.item_provenance.slice(0, 100).map((p: any) => ({
          id: sanitizeText(p?.id || "", 64),
          item_name: sanitizeText(p?.item_name || "", 120),
          original_item_name: sanitizeText(p?.original_item_name || "", 160),
          source_mode: p?.source_mode === "manual_verified" ? "manual_verified" : "ocr",
        }))
        : [],
      po_id: poId,
      job_id: effectivePurchaseKey ? purchaseJobId : undefined,
      filename: sanitizeText(poMeta?.filename || poMeta?.invoice_number || poNum, 160),
      items_count: items.length,
      total_uploaded_rows: Number(poMeta?.total_uploaded_rows ?? items.length),
      new_components: newCompsCreated,
      updated_components: existingCompsUpdated,
      skipped: Number(poMeta?.skipped ?? 0),
      failed_rows: Number(poMeta?.failed_rows ?? 0),
      total_quantity: totalQty,
      stock_units_added: totalQty,
    };
    const purchaseDetailsStr = JSON.stringify(purchaseDetailsObj);

    stmts.push({
      sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'purchase.import.confirm', 'purchase_order', ?, ?, ?, ?)",
      params: [
        `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
        user.id,
        user.id,
        poId,
        purchaseDetailsStr,
        purchaseDetailsStr,
        now,
      ],
    });

    const purchaseResultPayload = {
      status: "success",
      po_id: poId,
      po_number: poNum,
      items_count: items.length,
      total_cost: grandTotalForPo,
      metrics: {
        po_id: poId,
        po_number: poNum,
        supplier_name: supplier,
        items_processed: items.length,
        new_components: newCompsCreated,
        updated_components: existingCompsUpdated,
        stock_units_added: totalQty,
        total_amount: grandTotalForPo,
      },
    };

    if (effectivePurchaseKey) {
      stmts.push({
        sql: "UPDATE import_jobs SET status = 'completed', imported_count = ?, updated_count = ?, stock_units_added = ?, result_json = ?, updated_at = ? WHERE id = ?",
        params: [newCompsCreated, existingCompsUpdated, totalQty, JSON.stringify(purchaseResultPayload), now, purchaseJobId],
      });
    }

    try {
      await appDb.batch(stmts);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error("[PurchaseImportConfirm] failed", {
        poNum,
        actorId: user.id,
        itemCount: items.length,
        error: msg,
      });
      if (effectivePurchaseKey) {
        await appDb
          .run("UPDATE import_jobs SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?", [
            sanitizeText(msg, 300),
            new Date().toISOString(),
            purchaseJobId,
          ])
          .catch(() => { });
      }
      if (/unique/i.test(msg) && /po_number|purchase_orders/i.test(msg)) {
        throw new HttpError(409, `Duplicate purchase order / invoice number '${poNum}'.`);
      }
      throw new HttpError(500, "Purchase confirmation failed. No inventory stock was modified. Please review and retry.");
    }
    return json(purchaseResultPayload, 200);
  }

  if (path === "/api/categories" && method === "GET") {
    const reqUrl = new URL(request.url);
    const activeOnly = reqUrl.searchParams.get("active_only") === "true";
    const search = (reqUrl.searchParams.get("search") || "").trim().toLowerCase();
    const cacheKey = activeOnly ? "cache:categories:active" : "cache:categories:all";
    if (!search) {
      const cached = await readKvJson<Record<string, unknown>>(env, cacheKey);
      if (cached) return json(cached, 200);
    }
    await ensureInventoryTaxonomyTables(db);
    const [catRows, compCounts] = await Promise.all([
      appDb.all<{
        id: string;
        name: string;
        normalized_name: string;
        code: string;
        description: string;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>("SELECT * FROM inventory_categories ORDER BY LOWER(name) ASC", []),
      appDb
        .all<{ norm_cat: string; cnt: number }>(
          "SELECT LOWER(TRIM(COALESCE(category, ''))) AS norm_cat, COUNT(*) AS cnt FROM components WHERE TRIM(COALESCE(category, '')) != '' GROUP BY LOWER(TRIM(COALESCE(category, '')))",
          [],
        )
        .catch(() => []),
    ]);
    const countMap = new Map(compCounts.map((r) => [r.norm_cat, Number(r.cnt ?? 0)]));
    const records = catRows
      .filter((r) => (!activeOnly || Number(r.is_active ?? 1) === 1))
      .filter((r) => !search || r.name.toLowerCase().includes(search) || r.code.toLowerCase().includes(search))
      .map((r) => ({
        id: r.id,
        name: r.name,
        code: r.code,
        description: r.description || "",
        is_active: Number(r.is_active ?? 1) === 1,
        component_count: countMap.get(r.normalized_name) ?? 0,
        created_at: r.created_at,
        updated_at: r.updated_at,
      }));
    const categories = records.map((r) => r.name);
    const payload = { items: categories, categories, records };
    if (!search) {
      await writeKvJson(env, cacheKey, payload);
    }
    return json(payload, 200);
  }

  if (path === "/api/categories" && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureInventoryTaxonomyTables(db);
    const body = (await parseJsonBody(request)) as {
      name?: string;
      code?: string;
      description?: string;
      is_active?: boolean;
    };
    const name = sanitizeText(body.name, 80);
    if (!name || name.length < 2) throw new HttpError(400, "Category name must be at least 2 characters.");
    const norm = name.toLowerCase();
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM inventory_categories WHERE normalized_name = ? LIMIT 1",
      [norm],
    );
    if (dup) throw new HttpError(409, `Category "${name}" already exists.`);

    const code = sanitizeText(body.code || "", 32).toUpperCase() || buildCategoryCode(name);
    const dupCode = await appDb.first<{ id: string }>(
      "SELECT id FROM inventory_categories WHERE UPPER(code) = UPPER(?) LIMIT 1",
      [code],
    );
    if (dupCode) throw new HttpError(409, `Category code "${code}" already exists.`);

    const description = sanitizeText(body.description || "", 300);
    const isActive = body.is_active === false ? 0 : 1;
    const id = `cat_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    await appDb.run(
      "INSERT INTO inventory_categories (id, name, normalized_name, code, description, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, name, norm, code, description, isActive, nowIso, nowIso, user.id, user.id],
    );
    await appDb
      .run(
        "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'category.create', 'category', ?, ?, ?, ?)",
        [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, id, JSON.stringify({ name, code }), JSON.stringify({ name, code }), nowIso],
      )
      .catch(() => 0);

    const allCats = await appDb.all<{ name: string; is_active: number }>(
      "SELECT name, is_active FROM inventory_categories WHERE is_active = 1 ORDER BY LOWER(name) ASC",
      [],
    );
    const categories = allCats.map((c) => c.name);
    await invalidateTaxonomyCache(env, ["cache:categories:active", "cache:categories:all"]);
    return json(
      {
        id,
        name,
        code,
        description,
        is_active: isActive === 1,
        component_count: 0,
        created_at: nowIso,
        updated_at: nowIso,
        categories,
        items: categories,
      },
      201,
    );
  }

  if (path.startsWith("/api/categories/") && (method === "PUT" || method === "PATCH")) {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureInventoryTaxonomyTables(db);
    const catId = decodeURIComponent(path.slice("/api/categories/".length)).trim();
    const existing = await appDb.getById<{ id: string; name: string; code: string; description: string; is_active: number }>("inventory_categories", catId);
    if (!existing) throw new HttpError(404, "Category not found.");

    const body = (await parseJsonBody(request)) as {
      name?: string;
      code?: string;
      description?: string;
      is_active?: boolean;
    };
    const nextName = body.name !== undefined ? sanitizeText(body.name, 80) : existing.name;
    if (!nextName || nextName.length < 2) throw new HttpError(400, "Category name must be at least 2 characters.");
    const nextNorm = nextName.toLowerCase();
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM inventory_categories WHERE normalized_name = ? AND id != ? LIMIT 1",
      [nextNorm, catId],
    );
    if (dup) throw new HttpError(409, `Category "${nextName}" already exists.`);

    const nextCode = body.code !== undefined ? (sanitizeText(body.code, 32).toUpperCase() || existing.code) : existing.code;
    const dupCode = await appDb.first<{ id: string }>(
      "SELECT id FROM inventory_categories WHERE UPPER(code) = UPPER(?) AND id != ? LIMIT 1",
      [nextCode, catId],
    );
    if (dupCode) throw new HttpError(409, `Category code "${nextCode}" already exists.`);

    const nextDesc = body.description !== undefined ? sanitizeText(body.description, 300) : existing.description;
    const nextActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;
    const nowIso = new Date().toISOString();
    await appDb.run(
      "UPDATE inventory_categories SET name = ?, normalized_name = ?, code = ?, description = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ?",
      [nextName, nextNorm, nextCode, nextDesc, nextActive, nowIso, user.id, catId],
    );
    await appDb
      .run(
        "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'category.update', 'category', ?, ?, ?, ?)",
        [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, catId, JSON.stringify({ name: nextName, code: nextCode, is_active: nextActive === 1 }), JSON.stringify({ name: nextName, code: nextCode, is_active: nextActive === 1 }), nowIso],
      )
      .catch(() => 0);

    await invalidateTaxonomyCache(env, ["cache:categories:active", "cache:categories:all"]);
    return json({ id: catId, name: nextName, code: nextCode, description: nextDesc, is_active: nextActive === 1, updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/categories/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureInventoryTaxonomyTables(db);
    const catId = decodeURIComponent(path.slice("/api/categories/".length)).trim();
    const existing = await appDb.getById<{ id: string; name: string; normalized_name: string }>("inventory_categories", catId);
    if (!existing) throw new HttpError(404, "Category not found.");

    const [compRef, poRef, impRef] = await Promise.all([
      appDb.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM components WHERE LOWER(TRIM(COALESCE(category, ''))) = ?", [existing.normalized_name]).catch(() => ({ cnt: 0 })),
      appDb.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM purchase_order_items WHERE LOWER(TRIM(COALESCE(component_category, ''))) = ?", [existing.normalized_name]).catch(() => ({ cnt: 0 })),
      appDb.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM import_job_items WHERE COALESCE(status, 'active') != 'deleted' AND LOWER(TRIM(COALESCE(category, ''))) = ?", [existing.normalized_name]).catch(() => ({ cnt: 0 })),
    ]);
    const totalRefs = Number(compRef?.cnt ?? 0) + Number(poRef?.cnt ?? 0) + Number(impRef?.cnt ?? 0);
    if (totalRefs > 0) {
      throw new HttpError(
        409,
        `Cannot delete category "${existing.name}": it is referenced by ${totalRefs} existing component or transaction record(s). Deactivate it instead.`,
      );
    }

    const nowIso = new Date().toISOString();
    await appDb.run("DELETE FROM inventory_categories WHERE id = ?", [catId]);
    await appDb
      .run(
        "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'category.delete', 'category', ?, ?, ?, ?)",
        [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, catId, JSON.stringify({ name: existing.name }), JSON.stringify({ name: existing.name }), nowIso],
      )
      .catch(() => 0);
    await invalidateTaxonomyCache(env, ["cache:categories:active", "cache:categories:all"]);
    return json({ deleted: true, id: catId }, 200);
  }

  if (path === "/api/units" && method === "GET") {
    const reqUrl = new URL(request.url);
    const activeOnly = reqUrl.searchParams.get("active_only") === "true";
    const search = (reqUrl.searchParams.get("search") || "").trim().toLowerCase();
    const cacheKey = activeOnly ? "cache:units:active" : "cache:units:all";
    if (!search) {
      const cached = await readKvJson<Record<string, unknown>>(env, cacheKey);
      if (cached) return json(cached, 200);
    }
    await ensureInventoryTaxonomyTables(db);
    const [unitRows, compCounts] = await Promise.all([
      appDb.all<{
        id: string;
        name: string;
        normalized_name: string;
        symbol: string;
        normalized_symbol: string;
        description: string;
        is_active: number;
        created_at: string;
        updated_at: string;
      }>("SELECT * FROM inventory_units ORDER BY LOWER(name) ASC", []),
      appDb
        .all<{ norm_unit: string; cnt: number }>(
          "SELECT LOWER(TRIM(COALESCE(unit, ''))) AS norm_unit, COUNT(*) AS cnt FROM components WHERE TRIM(COALESCE(unit, '')) != '' GROUP BY LOWER(TRIM(COALESCE(unit, '')))",
          [],
        )
        .catch(() => []),
    ]);
    const countMap = new Map(compCounts.map((r) => [r.norm_unit, Number(r.cnt ?? 0)]));
    const records = unitRows
      .filter((r) => (!activeOnly || Number(r.is_active ?? 1) === 1))
      .filter((r) => !search || r.name.toLowerCase().includes(search) || r.symbol.toLowerCase().includes(search))
      .map((r) => ({
        id: r.id,
        name: r.name,
        symbol: r.symbol,
        description: r.description || "",
        is_active: Number(r.is_active ?? 1) === 1,
        component_count: (countMap.get(r.normalized_symbol) ?? 0) + (countMap.get(r.normalized_name) ?? 0),
        created_at: r.created_at,
        updated_at: r.updated_at,
      }));
    const units = records.map((r) => r.symbol);
    const payload = { items: records, records, units };
    if (!search) {
      await writeKvJson(env, cacheKey, payload);
    }
    return json(payload, 200);
  }

  if (path === "/api/units" && method === "POST") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureInventoryTaxonomyTables(db);
    const body = (await parseJsonBody(request)) as {
      name?: string;
      symbol?: string;
      description?: string;
      is_active?: boolean;
    };
    const name = sanitizeText(body.name, 60);
    const symbol = sanitizeText(body.symbol, 24);
    if (!name) throw new HttpError(400, "Unit name is required.");
    if (!symbol) throw new HttpError(400, "Unit symbol / abbreviation is required.");

    const normName = name.toLowerCase();
    const normSym = symbol.toLowerCase();
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM inventory_units WHERE normalized_name = ? OR normalized_symbol = ? LIMIT 1",
      [normName, normSym],
    );
    if (dup) throw new HttpError(409, `Unit "${name}" or symbol "${symbol}" already exists.`);

    const description = sanitizeText(body.description || "", 300);
    const isActive = body.is_active === false ? 0 : 1;
    const id = `unit_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
    const nowIso = new Date().toISOString();
    await appDb.run(
      "INSERT INTO inventory_units (id, name, normalized_name, symbol, normalized_symbol, description, is_active, created_at, updated_at, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, name, normName, symbol, normSym, description, isActive, nowIso, nowIso, user.id, user.id],
    );
    await appDb
      .run(
        "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'unit.create', 'unit', ?, ?, ?, ?)",
        [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, id, JSON.stringify({ name, symbol }), JSON.stringify({ name, symbol }), nowIso],
      )
      .catch(() => 0);

    await invalidateTaxonomyCache(env, ["cache:units:active", "cache:units:all"]);
    return json({ id, name, symbol, description, is_active: isActive === 1, component_count: 0, created_at: nowIso, updated_at: nowIso }, 201);
  }

  if (path.startsWith("/api/units/") && (method === "PUT" || method === "PATCH")) {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureInventoryTaxonomyTables(db);
    const unitId = decodeURIComponent(path.slice("/api/units/".length)).trim();
    const existing = await appDb.getById<{ id: string; name: string; symbol: string; description: string; is_active: number }>("inventory_units", unitId);
    if (!existing) throw new HttpError(404, "Unit not found.");

    const body = (await parseJsonBody(request)) as {
      name?: string;
      symbol?: string;
      description?: string;
      is_active?: boolean;
    };
    const nextName = body.name !== undefined ? sanitizeText(body.name, 60) : existing.name;
    const nextSym = body.symbol !== undefined ? sanitizeText(body.symbol, 24) : existing.symbol;
    if (!nextName) throw new HttpError(400, "Unit name is required.");
    if (!nextSym) throw new HttpError(400, "Unit symbol / abbreviation is required.");

    const normName = nextName.toLowerCase();
    const normSym = nextSym.toLowerCase();
    const dup = await appDb.first<{ id: string }>(
      "SELECT id FROM inventory_units WHERE (normalized_name = ? OR normalized_symbol = ?) AND id != ? LIMIT 1",
      [normName, normSym, unitId],
    );
    if (dup) throw new HttpError(409, `Unit "${nextName}" or symbol "${nextSym}" already exists.`);

    const nextDesc = body.description !== undefined ? sanitizeText(body.description, 300) : existing.description;
    const nextActive = body.is_active !== undefined ? (body.is_active ? 1 : 0) : existing.is_active;
    const nowIso = new Date().toISOString();
    await appDb.run(
      "UPDATE inventory_units SET name = ?, normalized_name = ?, symbol = ?, normalized_symbol = ?, description = ?, is_active = ?, updated_at = ?, updated_by = ? WHERE id = ?",
      [nextName, normName, nextSym, normSym, nextDesc, nextActive, nowIso, user.id, unitId],
    );
    await appDb
      .run(
        "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'unit.update', 'unit', ?, ?, ?, ?)",
        [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, unitId, JSON.stringify({ name: nextName, symbol: nextSym, is_active: nextActive === 1 }), JSON.stringify({ name: nextName, symbol: nextSym, is_active: nextActive === 1 }), nowIso],
      )
      .catch(() => 0);

    await invalidateTaxonomyCache(env, ["cache:units:active", "cache:units:all"]);
    return json({ id: unitId, name: nextName, symbol: nextSym, description: nextDesc, is_active: nextActive === 1, updated_at: nowIso }, 200);
  }

  if (path.startsWith("/api/units/") && method === "DELETE") {
    if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
    await ensureInventoryTaxonomyTables(db);
    const unitId = decodeURIComponent(path.slice("/api/units/".length)).trim();
    const existing = await appDb.getById<{ id: string; name: string; symbol: string; normalized_name: string; normalized_symbol: string }>("inventory_units", unitId);
    if (!existing) throw new HttpError(404, "Unit not found.");

    const [compRef, poRef, impRef] = await Promise.all([
      appDb.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM components WHERE LOWER(TRIM(COALESCE(unit, ''))) IN (?, ?)", [existing.normalized_symbol, existing.normalized_name]).catch(() => ({ cnt: 0 })),
      appDb.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM purchase_order_items WHERE LOWER(TRIM(COALESCE(unit, ''))) IN (?, ?)", [existing.normalized_symbol, existing.normalized_name]).catch(() => ({ cnt: 0 })),
      appDb.first<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM import_job_items WHERE COALESCE(status, 'active') != 'deleted' AND LOWER(TRIM(COALESCE(unit, ''))) IN (?, ?)", [existing.normalized_symbol, existing.normalized_name]).catch(() => ({ cnt: 0 })),
    ]);
    const totalRefs = Number(compRef?.cnt ?? 0) + Number(poRef?.cnt ?? 0) + Number(impRef?.cnt ?? 0);
    if (totalRefs > 0) {
      throw new HttpError(
        409,
        `Cannot delete unit "${existing.name} (${existing.symbol})": it is referenced by ${totalRefs} existing component or transaction record(s). Deactivate it instead.`,
      );
    }

    const nowIso = new Date().toISOString();
    await appDb.run("DELETE FROM inventory_units WHERE id = ?", [unitId]);
    await appDb
      .run(
        "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'unit.delete', 'unit', ?, ?, ?, ?)",
        [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, unitId, JSON.stringify({ name: existing.name, symbol: existing.symbol }), JSON.stringify({ name: existing.name, symbol: existing.symbol }), nowIso],
      )
      .catch(() => 0);
    await invalidateTaxonomyCache(env, ["cache:units:active", "cache:units:all"]);
    return json({ deleted: true, id: unitId }, 200);
  }

  return null;
}

export async function processPendingAccountDeletions(
  db: D1Database,
  env: Record<string, string | undefined>,
): Promise<{ processed: number; failed: number }> {
  const nowIso = new Date().toISOString();
  const rows = await db
    .prepare(
      "SELECT op_id FROM account_deletion_jobs WHERE ((status = 'pending' AND (next_retry_at IS NULL OR next_retry_at <= ?)) OR (status = 'in_progress' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)) AND attempts < COALESCE(max_attempts, 5) AND op_id IS NOT NULL LIMIT 20",
    )
    .bind(nowIso, nowIso)
    .all<{ op_id: string }>();

  const jobs = rows.results ?? [];
  if (jobs.length === 0) return { processed: 0, failed: 0 };

  let processed = 0;
  let failed = 0;
  const appDb = new AppDB(db);
  for (const job of jobs) {
    try {
      await claimAndRunDeletionJob(job.op_id, false, appDb, db, env);
      processed++;
    } catch {
      failed++;
    }
  }
  return { processed, failed };
}
