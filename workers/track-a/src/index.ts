import { authenticateRequest } from "./auth.ts";
import {
  fetchRealtimeEventsForUser,
  inferRealtimeEventFromRoute,
  publishRealtimeEvent,
} from "./realtime.ts";
import { runScheduledD1Cleanup } from "./cleanup.ts";
import {
  AppDB,
  enrichPurchaseOrdersWithItems,
  ensurePurchaseOrderItemsTable,
  getComponentsColumnSet,
  HttpError,
  parseJsonBody,
  sanitizeText,
  verifyEdgeSignature,
} from "./db.ts";
import { sendTrackAEmail } from "./email.ts";
import {
  enrichNotificationsWithMetadata,
  getLastPushDeliveryResult,
  getNotificationQuotaStatus,
  getStaffRecipientsForDepartment,
  getUserNotificationPrefs,
  listUserPushSubscriptions,
  notifyUsers,
  removeUserPushSubscription,
  saveUserNotificationPrefs,
  sendTestWebPush,
  upsertUserPushSubscription,
} from "./notifications.ts";
import { getIstDateString, processComponentReturnReminders } from "./reminders.ts";
import {
  buildTimestampCursor,
  parseTimestampPagination,
} from "./pagination.ts";
import {
  checkAuthenticatedRateLimit,
  checkPreAuthRateLimitPersistent,
  recordAuthFailure,
} from "./rate_limit.ts";
import { handlePublicAuthRoute, handleWorkflowRoute, processPendingAccountDeletions } from "./routes_workflows.ts";
import { handleStockEntriesRoute } from "./stock_entries.ts";
import {
  checkAndAlertTelemetry,
  emitPersistentTelemetry,
  getOpsMetricsSnapshot,
  readOpsKvRecord,
  recordApiTelemetry,
  saveCronRunRecord,
  sendOpsAlertEmail,
  type CronRunRecord,
} from "./ops_monitor.ts";

export interface Env {
  DB: D1Database;
  FILES_KV?: KVNamespace;
  OPS_ANALYTICS?: AnalyticsEngineDataset;
  ENVIRONMENT?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_API_KEY?: string;
  FIREBASE_AUTH_DISABLED?: string;
  ALLOWED_ORIGINS?: string;
  EDGE_REQUIRE_SIGNATURE?: string;
  EDGE_SIGNING_KEY?: string;
  EDGE_SIGNING_KEY_PREV?: string;
  R2_ENABLED?: string;
  KV_STORAGE_LIMIT_BYTES?: string;
  BREVO_API_KEY?: string;
  BREVO_SENDER_EMAIL?: string;
  DISABLE_EMAIL_SENDING?: string;
  OTP_HMAC_SECRET?: string;
  FIREBASE_SERVICE_ACCOUNT_JSON?: string;
  CRON_SECRET?: string;
  RATE_LIMIT_MAX?: string;
  AUTH_RATE_LIMIT_MAX?: string;
  NAT_IP_CEILING?: string;
  AUTH_FAIL_LIMIT?: string;
  DEV_JWKS_JSON?: string;
  DEV_REVOKED_UIDS?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  NOTIFICATION_RETENTION_DAYS?: string;
  EMAIL_LOG_RETENTION_DAYS?: string;
  OTP_RETENTION_DAYS?: string;
  AUDIT_LOG_RETENTION_DAYS?: string;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_REQUEST_BYTES = 2 * 1024 * 1024 + 64 * 1024; // 2 MiB file + multipart boundary overhead

function timingSafeStringEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  const len = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < len; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

function jsonResponse(data: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json",
      "content-security-policy": "default-src 'self'; frame-ancestors 'none'; object-src 'none'",
      "strict-transport-security": "max-age=31536000; includeSubDomains; preload",
      "x-content-type-options": "nosniff",
      "x-frame-options": "DENY",
      "referrer-policy": "strict-origin-when-cross-origin",
      "cache-control": "no-store, no-cache, must-revalidate, private",
      vary: "Origin",
      ...extraHeaders,
    },
  });
}

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("origin") || "";
  const allowed = (env.ALLOWED_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "*");
  if (origin && allowed.includes(origin)) {
    return {
      "access-control-allow-origin": origin,
      "access-control-allow-credentials": "true",
      "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
      "access-control-allow-headers":
        "Authorization,Content-Type,X-Idempotency-Key,X-Edge-Host,X-Edge-Timestamp,X-Edge-Nonce,X-Edge-Signature",
    };
  }
  return {};
}

async function writeAuditLog(
  appDb: AppDB,
  userId: string,
  action: string,
  entityType: string,
  entityId: string | null = null,
): Promise<void> {
  const id = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const now = new Date().toISOString();
  const details = JSON.stringify({ entity_type: entityType, entity_id: entityId });
  await appDb.run(
    "INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?)",
    [id, userId, action, details, now],
  );
}

const componentsActiveColumnEnsured = new WeakSet<object>();

const EXTENDED_COMPONENT_COLUMNS: Array<[string, string]> = [
  ["is_active", "INTEGER NOT NULL DEFAULT 1"],
  ["sku", "TEXT DEFAULT ''"],
  ["manufacturer", "TEXT DEFAULT ''"],
  ["model_number", "TEXT DEFAULT ''"],
  ["part_number", "TEXT DEFAULT ''"],
  ["technical_specs", "TEXT DEFAULT ''"],
  ["datasheet_url", "TEXT DEFAULT ''"],
  ["min_stock", "INTEGER NOT NULL DEFAULT 5"],
  ["max_stock", "INTEGER NOT NULL DEFAULT 0"],
  ["reorder_level", "INTEGER NOT NULL DEFAULT 5"],
  ["unit_cost", "REAL NOT NULL DEFAULT 0"],
  ["stock_condition", "TEXT DEFAULT 'New'"],
  ["supplier_name", "TEXT DEFAULT ''"],
  ["supplier_contact", "TEXT DEFAULT ''"],
  ["purchase_date", "TEXT DEFAULT ''"],
  ["po_number", "TEXT DEFAULT ''"],
  ["invoice_number", "TEXT DEFAULT ''"],
  ["warranty_period", "TEXT DEFAULT ''"],
  ["building", "TEXT DEFAULT ''"],
  ["department", "TEXT DEFAULT ''"],
  ["room_number", "TEXT DEFAULT ''"],
  ["cabinet", "TEXT DEFAULT ''"],
  ["shelf", "TEXT DEFAULT ''"],
  ["storage_position", "TEXT DEFAULT ''"],
  ["qr_code", "TEXT DEFAULT ''"],
  ["barcode", "TEXT DEFAULT ''"],
  ["created_by", "TEXT DEFAULT ''"],
  ["updated_by", "TEXT DEFAULT ''"],
];

async function ensureComponentsActiveColumn(db: D1Database): Promise<void> {
  if (!db || componentsActiveColumnEnsured.has(db)) return;
  try {
    const info = await db.prepare("PRAGMA table_info(components)").all<{ name?: string }>();
    const existingCols = new Set((info.results || []).map((col) => String(col.name || "").toLowerCase()));
    for (const [colName, colDef] of EXTENDED_COMPONENT_COLUMNS) {
      if (!existingCols.has(colName)) {
        await db.prepare(`ALTER TABLE components ADD COLUMN ${colName} ${colDef}`).run();
      }
    }
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS stock_transactions (
          id TEXT PRIMARY KEY,
          component_id TEXT NOT NULL,
          transaction_type TEXT NOT NULL,
          quantity_delta INTEGER NOT NULL,
          balance_before INTEGER NOT NULL,
          balance_after INTEGER NOT NULL,
          unit_cost REAL NOT NULL DEFAULT 0,
          reference_type TEXT DEFAULT '',
          reference_id TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          actor_id TEXT NOT NULL,
          actor_name TEXT DEFAULT '',
          created_at TEXT NOT NULL
        )`,
      )
      .run();
    componentsActiveColumnEnsured.add(db);
  } catch {
    // Ignore concurrent duplicate column errors if two requests race during cold start
    componentsActiveColumnEnsured.add(db);
  }
}

interface StoredIdempotentResponse {
  status: number;
  bodyText: string;
  contentType: string;
  expiresAt: number;
}

const IDEMPOTENCY_TTL_MS = 5 * 60 * 1000;
const IDEMPOTENCY_CACHE_MAX = 2000;
const completedIdempotencyCache = new Map<string, StoredIdempotentResponse>();
const inFlightIdempotencyCache = new Map<string, Promise<StoredIdempotentResponse>>();

export function clearIdempotencyCacheForTests(): void {
  completedIdempotencyCache.clear();
  inFlightIdempotencyCache.clear();
}

export default {
  async fetch(request: Request, env: Env, ctx?: ExecutionContext): Promise<Response> {
    const reqStart = Date.now();
    const requestId = crypto.randomUUID().slice(0, 8);
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    let isUnhandledException = false;
    let exceptionMessage = "";
    let authedUserIdForRealtime: string | null = null;
    let appDbForRealtime: AppDB | null = null;
    const response = await (async (): Promise<Response> => {
    try {
      const rl = await checkPreAuthRateLimitPersistent(request, env);
      if (!rl.allowed) {
        return jsonResponse(
          { detail: `Too many requests. Please try again in ${rl.retryAfter} seconds.`, retry_after: rl.retryAfter },
          429,
          {
            ...cors,
            "retry-after": String(rl.retryAfter),
            ...(rl.limit ? { "x-ratelimit-limit": String(rl.limit) } : {}),
            "x-ratelimit-remaining": "0",
          },
        );
      }

      const url = new URL(request.url);
      const path = url.pathname;
      const bodyLimit = path === "/api/storage/upload" ? MAX_UPLOAD_REQUEST_BYTES : MAX_BODY_BYTES;

      const contentLen = request.headers.get("content-length");
      if (contentLen) {
        const len = Number(contentLen);
        if (!Number.isFinite(len) || len < 0) throw new HttpError(400, "Invalid Content-Length.");
        if (len > bodyLimit) throw new HttpError(413, "Payload exceeds 2 MB limit.");
      }

      if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase()) && request.body) {
        const reader = request.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > bodyLimit) {
              await reader.cancel().catch(() => {});
              throw new HttpError(413, "Payload exceeds 2 MB limit.");
            }
            chunks.push(value);
          }
        }
        const merged = new Uint8Array(totalBytes);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        request = new Request(request.url, {
          method: request.method,
          headers: request.headers,
          body: merged,
        });
      }

      try {
        await verifyEdgeSignature(request, env, env.DB);
      } catch (err) {
        if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
          await recordAuthFailure(request, env);
        }
        throw err;
      }
      const appDb = new AppDB(env.DB);

      // Unauthenticated endpoints
      if (path === "/api/health" && request.method === "GET") {
        let dbConnected = false;
        const startedAt = Date.now();
        try {
          const probe = await appDb.first<{ ok: number }>("SELECT 1 AS ok", []);
          dbConnected = Number(probe?.ok) === 1;
        } catch {
          dbConnected = false;
        }
        const latencyMs = Date.now() - startedAt;
        return jsonResponse(
          {
            status: dbConnected ? "ok" : "degraded",
            healthy: dbConnected,
            runtime: "cloudflare-workers-ts",
            database_connected: dbConnected,
            db_latency_ms: latencyMs,
            r2_enabled: env.R2_ENABLED === "true",
          },
          dbConnected ? 200 : 503,
          {
            ...cors,
            "cache-control": "no-store",
          },
        );
      }

      if (path === "/api/public/academic-options" && request.method === "GET") {
        try {
          const cacheKey = "cache:public:academic-options";
          if (env.FILES_KV) {
            try {
              const cached = await env.FILES_KV.get(cacheKey, "json");
              if (cached && typeof cached === "object") {
                return jsonResponse(cached, 200, {
                  ...cors,
                  "cache-control": "public, max-age=60, stale-while-revalidate=300",
                });
              }
            } catch {
              // Fall back to live D1 query on KV read failure
            }
          }
          const [depts, years, batches] = await Promise.all([
            appDb.all<{ id: string; name: string }>(
              "SELECT id, name FROM departments WHERE is_active = 1 ORDER BY name ASC",
              [],
            ),
            appDb.all<{ id: string; name: string; display_order: number }>(
              "SELECT id, name, display_order FROM academic_years WHERE is_active = 1 ORDER BY display_order ASC, name ASC",
              [],
            ),
            appDb
              .all<{
                id: string;
                start_year: number;
                end_year: number;
                name: string;
                department_id: string | null;
                department_name: string | null;
              }>(
                "SELECT id, start_year, end_year, name, department_id, department_name FROM batches WHERE is_active = 1 ORDER BY start_year DESC, end_year DESC, name ASC",
                [],
              )
              .catch(() => []),
          ]);
          const payload = { departments: depts, academic_years: years, batches };
          if (env.FILES_KV) {
            await env.FILES_KV.put(cacheKey, JSON.stringify(payload), { expirationTtl: 300 }).catch(() => {});
          }
          return jsonResponse(
            payload,
            200,
            {
              ...cors,
              "cache-control": "public, max-age=60, stale-while-revalidate=300",
            },
          );
        } catch {
          throw new HttpError(503, "Academic options database temporarily unavailable.");
        }
      }

      if ((path.startsWith("/api/requests/verify/") || path.startsWith("/api/components/verify/")) && request.method === "GET") {
        const isComponentVerifyRoute = path.startsWith("/api/components/verify/");
        const rawCode = path.slice(
          isComponentVerifyRoute ? "/api/components/verify/".length : "/api/requests/verify/".length,
        );
        let codeOrToken = "";
        try {
          codeOrToken = decodeURIComponent(rawCode).trim();
        } catch {
          codeOrToken = rawCode.trim();
        }
        if (!codeOrToken) throw new HttpError(400, "Verification reference is required.");

        const hasAuthHeader = Boolean(request.headers.get("authorization"));
        const caller = hasAuthHeader
          ? await authenticateRequest(request, appDb, env).catch(() => null)
          : null;
        const isCallerStaff = caller?.role === "faculty" || caller?.role === "admin";

        if (!isComponentVerifyRoute) {
          let row = await appDb.first<Record<string, unknown>>(
            "SELECT * FROM requests WHERE verification_token = ? LIMIT 1",
            [codeOrToken],
          );
          if (!row) {
            row = await appDb.first<Record<string, unknown>>(
              "SELECT * FROM requests WHERE request_code = ? LIMIT 1",
              [codeOrToken],
            );
          }
          if (row) {
            const [enriched] = await enrichRequestRowsWithItems(env.DB, appDb, [row]);
            const isCallerOwner = Boolean(caller && caller.id === enriched.student_id);
            const canViewPii = isCallerStaff || isCallerOwner;
            const payload = canViewPii
              ? {
                  ...enriched,
                  student_phone: isCallerStaff ? enriched.student_phone : undefined,
                }
              : {
                  ...enriched,
                  student_id: "",
                  student_name: "Protected (Sign in to view)",
                  student_register_no: "Protected",
                  student_email: "Protected",
                  student_roll_no: undefined,
                  student_phone: undefined,
                  student_department: enriched.student_department ? "Protected" : undefined,
                  purpose: "Protected (Sign in to view)",
                  notes: "Protected (Sign in to view)",
                };
            return jsonResponse(
              {
                verified: true,
                type: "request",
                viewer_role: caller?.role ?? null,
                can_update_status: isCallerStaff,
                request: payload,
              },
              200,
              cors,
            );
          }
        }

        // Component QR lookup (by id or sku, avoiding OR predicate for AppDB)
        await ensureComponentsActiveColumn(env.DB);
        let comp = await appDb.first<Record<string, unknown>>(
          "SELECT id, sku, name, category, description, total_stock, available_stock, borrowed_stock, cabinet, shelf, location, location_details, unit, image_url, is_active, created_at, updated_at FROM components WHERE id = ? LIMIT 1",
          [codeOrToken],
        );
        if (!comp) {
          comp = await appDb.first<Record<string, unknown>>(
            "SELECT id, sku, name, category, description, total_stock, available_stock, borrowed_stock, cabinet, shelf, location, location_details, unit, image_url, is_active, created_at, updated_at FROM components WHERE LOWER(COALESCE(sku, '')) = LOWER(?) LIMIT 1",
            [codeOrToken],
          );
        }
        if (!comp) {
          throw new HttpError(404, isComponentVerifyRoute ? "Component not found." : "Receipt or component not found.");
        }
        if (!isCallerStaff && Number(comp.is_active ?? 1) === 0) {
          throw new HttpError(403, "This component is currently disabled and unavailable.");
        }
        const outstandingMap = await computeOutstandingByComponent(appDb);
        const total = Math.max(0, Number(comp.total_stock ?? 0));
        const outstanding = outstandingMap.get(String(comp.id)) ?? 0;
        const available = Math.max(0, total - outstanding);
        const stockStatus = available <= 0 ? "out_of_stock" : available <= 5 ? "low_stock" : "in_stock";
        return jsonResponse(
          {
            verified: true,
            type: "component",
            viewer_role: caller?.role ?? null,
            can_update_status: false,
            component: {
              ...comp,
              sku: comp.sku || comp.id,
              is_active: Number(comp.is_active ?? 1) !== 0,
              total_stock: total,
              available_stock: available,
              borrowed_stock: outstanding,
              outstanding_stock: outstanding,
              stock_status: stockStatus,
            },
          },
          200,
          cors,
        );
      }

      const jsonWithCors = (data: unknown, status = 200) => jsonResponse(data, status, cors);
      const pubAuthRes = await handlePublicAuthRoute(
        path,
        request.method,
        request,
        appDb,
        env.DB,
        env as unknown as Record<string, string | undefined>,
        jsonWithCors,
      );
      if (pubAuthRes) return pubAuthRes;

      // Cron endpoints (CRON_SECRET protected, constant-time verified)
      if (path === "/api/cron/check-reminders" || path === "/api/cron/process-account-deletions") {
        const secret = (env.CRON_SECRET || "").trim();
        if (!secret) throw new HttpError(500, "CRON_SECRET configuration missing.");
        const auth = request.headers.get("authorization") || "";
        const provided = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
        if (!provided || !timingSafeStringEqual(provided, secret)) {
          throw new HttpError(401, "Unauthorized cron trigger.");
        }
        if (path === "/api/cron/process-account-deletions") {
          const summary = await processPendingAccountDeletions(
            env.DB,
            env as unknown as Record<string, string | undefined>,
          );
          return jsonResponse({ status: "ok", job: path, ...summary, ran_at: new Date().toISOString() }, 200, cors);
        }
        const reminderSummary = await processComponentReturnReminders(env.DB, env);
        return jsonResponse({ status: "ok", job: path, ...reminderSummary, ran_at: new Date().toISOString() }, 200, cors);
      }

      // Authenticated endpoints
      let user;
      try {
        user = await authenticateRequest(request, appDb, env, {
          allowUnprovisionedSync: path === "/api/profiles/sync" && request.method === "POST",
        });
      } catch (err) {
        if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
          recordAuthFailure(request, env);
        }
        throw err;
      }
      const authRl = await checkAuthenticatedRateLimit(request, "ei-hub", user.id, env);
      if (!authRl.allowed) {
        return jsonResponse(
          { detail: `Too many requests. Please try again in ${authRl.retryAfter} seconds.`, retry_after: authRl.retryAfter },
          429,
          {
            ...cors,
            "retry-after": String(authRl.retryAfter),
            ...(authRl.limit ? { "x-ratelimit-limit": String(authRl.limit) } : {}),
            "x-ratelimit-remaining": "0",
          },
        );
      }
      const isFacultyOrAdmin = user.role === "faculty" || user.role === "admin";
      const isAdmin = user.role === "admin";
      authedUserIdForRealtime = user.id;
      appDbForRealtime = appDb;

      const isMutationMethod = ["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase());
      const rawIdemKey = sanitizeText(request.headers.get("x-idempotency-key") || "", 128);
      const idemScopeKey =
        isMutationMethod && rawIdemKey && !path.startsWith("/api/realtime/")
          ? `${user.id}|${user.role}|${request.method.toUpperCase()}|${path}|${rawIdemKey}`
          : "";

      const buildReplayResponse = (entry: StoredIdempotentResponse) =>
        new Response(entry.bodyText, {
          status: entry.status,
          headers: {
            ...cors,
            "content-type": entry.contentType || "application/json",
            "x-idempotent-replay": "true",
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
            "referrer-policy": "strict-origin-when-cross-origin",
            "strict-transport-security": "max-age=63072000; includeSubDomains; preload",
            "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
            "cache-control": "no-store, no-cache, must-revalidate, private",
            vary: "Origin",
          },
        });

      if (idemScopeKey) {
        const nowMs = Date.now();
        const memHit = completedIdempotencyCache.get(idemScopeKey);
        if (memHit && memHit.expiresAt > nowMs) {
          return buildReplayResponse(memHit);
        }
        if (memHit) completedIdempotencyCache.delete(idemScopeKey);

        const inFlight = inFlightIdempotencyCache.get(idemScopeKey);
        if (inFlight) {
          const settled = await inFlight;
          return buildReplayResponse(settled);
        }

        if (env.FILES_KV) {
          try {
            const kvRaw = await env.FILES_KV.get(`idem:${idemScopeKey}`);
            if (kvRaw) {
              const parsed = JSON.parse(kvRaw) as StoredIdempotentResponse;
              if (parsed && typeof parsed.status === "number" && parsed.expiresAt > nowMs) {
                if (completedIdempotencyCache.size >= IDEMPOTENCY_CACHE_MAX) {
                  const oldest = completedIdempotencyCache.keys().next().value;
                  if (oldest) completedIdempotencyCache.delete(oldest);
                }
                completedIdempotencyCache.set(idemScopeKey, parsed);
                return buildReplayResponse(parsed);
              }
            }
          } catch {
            // Non-fatal KV read error; continue to authoritative handler & D1 checks
          }
        }
      }

      const executeAuthedRoute = async (): Promise<Response> => {

      if (path === "/api/realtime/events" && request.method === "GET") {
        const sinceRaw = new URL(request.url).searchParams.get("since") || "0";
        const sinceSeq = Math.max(0, Number.parseInt(sinceRaw, 10) || 0);
        const feed = await fetchRealtimeEventsForUser(appDb, user, sinceSeq);
        return jsonResponse(feed, 200, { ...cors, "cache-control": "no-store" });
      }

      if (path === "/api/auth/me" && request.method === "GET") {
        return jsonResponse({ ...user, is_active: true, user }, 200, cors);
      }

      // Profiles: GET /api/profiles returns the authenticated caller's own flat profile object
      // (matching backend/app/main.py & frontend AuthContext). List view is GET /api/admin/profiles.
      if (path === "/api/profiles" && request.method === "GET") {
        const self = await appDb.getById<Record<string, unknown>>("profiles", user.id);
        if (!self) {
          throw new HttpError(404, "Profile not found in inventory system");
        }
        return jsonResponse(
          {
            ...self,
            is_active: self.is_active === 1 || self.is_active === true,
          },
          200,
          cors,
        );
      }

      if (path.startsWith("/api/profiles/") && path !== "/api/profiles/me/export" && request.method === "GET") {
        const pid = path.slice("/api/profiles/".length);
        if (!isFacultyOrAdmin && pid !== user.id) {
          throw new HttpError(403, "Access denied to another user's profile.");
        }
        const row = await appDb.getById("profiles", pid);
        if (!row) throw new HttpError(404, "Profile not found.");
        return jsonResponse(row, 200, cors);
      }

function sanitizeImageUrl(val: unknown): string {
  const raw = String(val ?? "").trim();
  if (!raw) return "";
  if (raw.length > 500 || /[\x00-\x1f\x7f\s]/.test(raw) || raw.startsWith("//")) {
    throw new HttpError(400, "Invalid image_url format.");
  }
  if (raw.startsWith("/api/storage/files/")) {
    const rest = raw.slice("/api/storage/files/".length);
    if (!rest || rest.includes("..") || rest.includes("//")) {
      throw new HttpError(400, "Invalid storage image_url path.");
    }
    return raw;
  }
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new HttpError(400, "Invalid image_url format.");
  }
  if (parsed.protocol !== "https:" || !parsed.hostname || parsed.username || parsed.password) {
    throw new HttpError(400, "Invalid or unsupported image_url. Only HTTPS URLs or /api/storage/files/ paths are allowed.");
  }
  return raw;
}

      function composeComponentLocation(
        body: { location?: string; building?: string; department?: string; room_number?: string; cabinet?: string; shelf?: string; storage_position?: string },
        fallback = "Lab A, Shelf 1",
      ): string {
        const rawLoc = typeof body.location === "string" ? body.location.trim() : "";
        if (rawLoc) return sanitizeText(rawLoc, 160);
        const parts = [body.building, body.department, body.room_number, body.cabinet, body.shelf, body.storage_position]
          .map((v) => (typeof v === "string" ? sanitizeText(v, 50) : ""))
          .filter(Boolean);
        if (parts.length > 0) return parts.join(", ");
        return fallback;
      }

      const COMPONENT_SELECT_COLS =
        "id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, sku, manufacturer, model_number, part_number, technical_specs, datasheet_url, min_stock, max_stock, reorder_level, unit_cost, stock_condition, supplier_name, supplier_contact, purchase_date, po_number, invoice_number, warranty_period, building, department, room_number, cabinet, shelf, storage_position, qr_code, barcode, created_by, updated_by, created_at, updated_at";

      function formatComponentRow(
        row: Record<string, unknown>,
        outstandingByComp?: Map<string, number>,
      ): Record<string, unknown> {
        const loc = String(row.location ?? "");
        const tot = Math.max(0, Number(row.total_stock ?? 0));
        const compId = String(row.id ?? "");
        const outstanding = outstandingByComp
          ? (outstandingByComp.get(compId) ?? 0)
          : Math.max(0, tot - Number(row.available_stock ?? 0));
        const avail = outstandingByComp
          ? Math.max(0, tot - outstanding)
          : Math.max(0, Math.min(tot, Number(row.available_stock ?? 0)));
        const parts = loc.split(",");
        const sku = String(row.sku || `COMP-${compId.slice(0, 4).toUpperCase()}`);
        const reorderLevel = Math.max(0, Number(row.reorder_level ?? row.min_stock ?? 5));
        const minStock = Math.max(0, Number(row.min_stock ?? 5));
        return {
          ...row,
          total_stock: tot,
          available_stock: avail,
          borrowed_stock: outstanding,
          outstanding_stock: outstanding,
          sku,
          cabinet: String(row.cabinet || (loc.includes(",") ? parts[0].trim() : loc || "Lab A")),
          shelf: String(row.shelf || (loc.includes(",") ? parts.slice(1).join(",").trim() : "Shelf 1")),
          unit: String(row.unit || "pcs"),
          unit_cost: Number(row.unit_cost ?? 0),
          min_stock: minStock,
          min_threshold: minStock,
          max_stock: Math.max(0, Number(row.max_stock ?? 0)),
          reorder_level: reorderLevel,
          stock_condition: String(row.stock_condition || "New"),
          qr_code: String(row.qr_code || `EIHUB:COMP:${sku}:${compId}`),
          barcode: String(row.barcode || sku.replace(/[^A-Z0-9-]/gi, "")),
          low_stock_alert: avail <= reorderLevel,
          is_active: row.is_active === undefined || row.is_active === null ? true : Boolean(Number(row.is_active)),
        };
      }

      // KV File Upload & Retrieval for Component Images & Datasheets
      if (path === "/api/storage/upload" && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        if (!env.FILES_KV) throw new HttpError(503, "Storage service unavailable.");
        const form = await request.formData();
        const fileEntry = form.get("file");
        if (!fileEntry || typeof fileEntry === "string") throw new HttpError(400, "Missing file upload.");
        const fileObj = fileEntry as File;
        if (fileObj.size <= 0 || fileObj.size > MAX_UPLOAD_REQUEST_BYTES) {
          throw new HttpError(400, "File must be between 1 byte and 2 MiB.");
        }
        const ab = await fileObj.arrayBuffer();
        const b = new Uint8Array(ab);
        const isPng = b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
        const isJpg = b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
        const isWebp = b.length >= 12 && String.fromCharCode(b[0], b[1], b[2], b[3]) === "RIFF" && String.fromCharCode(b[8], b[9], b[10], b[11]) === "WEBP";
        const isPdf = b.length >= 5 && String.fromCharCode(b[0], b[1], b[2], b[3], b[4]) === "%PDF-";
        const detectedMime = isPng ? "image/png" : isJpg ? "image/jpeg" : isWebp ? "image/webp" : isPdf ? "application/pdf" : "";
        if (!detectedMime) throw new HttpError(400, "Unsupported file type. Only PNG, JPEG, WEBP, or PDF files are allowed.");
        const ext = detectedMime === "application/pdf" ? "pdf" : detectedMime.split("/")[1];
        const key = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}.${ext}`;
        await env.FILES_KV.put(`file:${key}`, ab, { metadata: { contentType: detectedMime } });
        return jsonResponse({ url: `/api/storage/files/${key}`, contentType: detectedMime, size: fileObj.size }, 201, cors);
      }

      if (path.startsWith("/api/storage/files/") && request.method === "GET") {
        if (!env.FILES_KV) throw new HttpError(404, "File not found.");
        const key = path.slice("/api/storage/files/".length).trim();
        if (!key || key.includes("..") || key.includes("/")) throw new HttpError(400, "Invalid file key.");
        const res = await env.FILES_KV.getWithMetadata<{ contentType?: string }>(`file:${key}`, "arrayBuffer");
        if (!res.value) throw new HttpError(404, "File not found.");
        const headers = new Headers(cors);
        headers.set("content-type", res.metadata?.contentType || "application/octet-stream");
        headers.set("x-content-type-options", "nosniff");
        headers.set("cache-control", "public, max-age=86400");
        return new Response(res.value, { status: 200, headers });
      }

      // Components
      if (path === "/api/components" && request.method === "GET") {
        await ensureComponentsActiveColumn(env.DB);
        const search = (url.searchParams.get("search") || "").trim();
        const category = (url.searchParams.get("category") || "").trim();
        const statusParam = (url.searchParams.get("status") || "").trim().toLowerCase();
        const activeSqlFilter = !isFacultyOrAdmin
          ? "COALESCE(is_active, 1) = 1"
          : statusParam === "enabled" || statusParam === "active"
            ? "COALESCE(is_active, 1) = 1"
            : statusParam === "disabled" || statusParam === "inactive"
              ? "COALESCE(is_active, 1) = 0"
              : "";
        const sortComponentsAvailabilityFirst = (list: Array<Record<string, unknown>>) => {
          return list.sort((a, b) => {
            const aAvail = Number(a.available_stock ?? 0) > 0 ? 0 : 1;
            const bAvail = Number(b.available_stock ?? 0) > 0 ? 0 : 1;
            if (aAvail !== bAvail) return aAvail - bAvail;
            const nameA = String(a.name ?? "").trim().toLowerCase();
            const nameB = String(b.name ?? "").trim().toLowerCase();
            const nameCmp = nameA.localeCompare(nameB, "en", { sensitivity: "base" });
            if (nameCmp !== 0) return nameCmp;
            const idA = String(a.id ?? "");
            const idB = String(b.id ?? "");
            return idA < idB ? -1 : idA > idB ? 1 : 0;
          });
        };

        const pageParam = Number(url.searchParams.get("page"));
        if (Number.isInteger(pageParam) && pageParam >= 1) {
          const rawLimit = Number(url.searchParams.get("limit"));
          const pageLimit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
          const offset = (pageParam - 1) * pageLimit;
          const whereParts: string[] = [];
          if (activeSqlFilter) {
            whereParts.push(activeSqlFilter);
          }
          const params: unknown[] = [];
          if (search) {
            whereParts.push("(LOWER(name) LIKE ? OR LOWER(category) LIKE ?)");
            params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`);
          }
          if (category && category.toLowerCase() !== "all") {
            whereParts.push("LOWER(category) = ?");
            params.push(category.toLowerCase());
          }
          const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
          const [allRows, outstandingMap] = await Promise.all([
            appDb.all<Record<string, unknown>>(
              `SELECT ${COMPONENT_SELECT_COLS} FROM components ${whereClause} ORDER BY LOWER(TRIM(name)) ASC, id ASC`,
              params,
            ),
            computeOutstandingByComponent(appDb),
          ]);
          const sortedAll = sortComponentsAvailabilityFirst(
            allRows.map((r) => formatComponentRow(r, outstandingMap)),
          );
          const total = sortedAll.length;
          const totalPages = Math.max(1, Math.ceil(total / pageLimit));
          const pageItems = sortedAll.slice(offset, offset + pageLimit);
          return jsonResponse(
            {
              items: pageItems,
              page: pageParam,
              limit: pageLimit,
              total,
              total_pages: totalPages,
              has_more: pageParam < totalPages,
              hasMore: pageParam < totalPages,
            },
            200,
            cors,
          );
        }

        const hasPaginationParam = url.searchParams.has("limit") || url.searchParams.has("cursor");
        if (hasPaginationParam) {
          const { limit, cursor } = await parseTimestampPagination(
            url,
            `components:${search.toLowerCase()}`,
            env,
            200,
            500,
          );
          const whereParts: string[] = [];
          if (activeSqlFilter) {
            whereParts.push(activeSqlFilter);
          }
          const params: unknown[] = [];
          if (search) {
            whereParts.push("name LIKE ?");
            params.push(`%${search}%`);
          }
          if (cursor) {
            whereParts.push("(COALESCE(created_at, ''), id) < (?, ?)");
            params.push(cursor.ts, cursor.id);
          }
          const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
          const [fetched, outstandingMap] = await Promise.all([
            appDb.all<Record<string, unknown>>(
              `SELECT ${COMPONENT_SELECT_COLS} FROM components ${whereClause} ORDER BY created_at DESC, id DESC LIMIT ?`,
              [...params, limit + 1],
            ),
            computeOutstandingByComponent(appDb),
          ]);
          const hasMore = fetched.length > limit;
          const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
          const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
          const nextCursor =
            hasMore && lastRow
              ? await buildTimestampCursor(
                  `components:${search.toLowerCase()}`,
                  String(lastRow.created_at ?? ""),
                  String(lastRow.id ?? ""),
                  env,
                )
              : null;
          return jsonResponse(
            {
              items: pageRows.map((r) => formatComponentRow(r, outstandingMap)),
              next_cursor: nextCursor,
              nextCursor,
              has_more: hasMore,
              hasMore,
              limit,
            },
            200,
            cors,
          );
        }

        const activeWhere = activeSqlFilter ? ` WHERE ${activeSqlFilter}` : "";
        const searchAndActive = activeSqlFilter
          ? ` WHERE ${activeSqlFilter} AND name LIKE ?`
          : " WHERE name LIKE ?";
        const [rows, outstandingMap] = await Promise.all([
          search
            ? appDb.all<Record<string, unknown>>(
                `SELECT ${COMPONENT_SELECT_COLS} FROM components${searchAndActive} ORDER BY LOWER(TRIM(name)) ASC, id ASC`,
                [`%${search}%`],
              )
            : appDb.all<Record<string, unknown>>(
                `SELECT ${COMPONENT_SELECT_COLS} FROM components${activeWhere} ORDER BY LOWER(TRIM(name)) ASC, id ASC`,
                [],
              ),
          computeOutstandingByComponent(appDb),
        ]);
        const sortedItems = sortComponentsAvailabilityFirst(
          rows.map((r) => formatComponentRow(r, outstandingMap)),
        );
        return jsonResponse({ items: sortedItems }, 200, cors);
      }

      if (path === "/api/components" && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        await ensureComponentsActiveColumn(env.DB);
        const body = (await parseJsonBody(request)) as Record<string, unknown>;
        const name = sanitizeText(body.name, 120);
        const category = sanitizeText(body.category || "General", 80);
        if (!name || !category) throw new HttpError(400, "name and category are required.");
        const dup = await appDb.first<{ id: string }>(
          "SELECT id FROM components WHERE LOWER(name) = LOWER(?) LIMIT 1",
          [name],
        );
        if (dup) throw new HttpError(400, "A component with this name already exists.");

        const id = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const catPrefix = category.replace(/[^A-Za-z0-9]/g, "").slice(0, 4).toUpperCase() || "GEN";
        const rawSku = sanitizeText(body.sku, 48).toUpperCase();
        const sku = rawSku || `EIH-${catPrefix}-${id.slice(-4).toUpperCase()}`;
        const dupSku = await appDb.first<{ id: string }>(
          "SELECT id FROM components WHERE LOWER(sku) = LOWER(?) AND sku != '' LIMIT 1",
          [sku],
        );
        if (dupSku) throw new HttpError(400, "A component with this SKU already exists.");

        const stock = Number(body.total_stock ?? 0);
        const avail = body.available_stock !== undefined ? Number(body.available_stock) : stock;
        const minStock = Number(body.min_stock ?? 5);
        const maxStock = Number(body.max_stock ?? 0);
        const reorderLevel = Number(body.reorder_level ?? minStock);
        const unitCost = Number(body.unit_cost ?? 0);
        if (!Number.isInteger(stock) || !Number.isInteger(avail) || stock < 0 || avail < 0) {
          throw new HttpError(400, "Stock values must be non-negative integers.");
        }
        if (avail > stock) throw new HttpError(400, "Available stock cannot exceed total stock.");
        if (!Number.isInteger(minStock) || minStock < 0 || !Number.isInteger(maxStock) || maxStock < 0 || !Number.isInteger(reorderLevel) || reorderLevel < 0) {
          throw new HttpError(400, "Minimum, maximum, and reorder stock levels must be non-negative integers.");
        }
        if (maxStock > 0 && minStock > maxStock) {
          throw new HttpError(400, "Minimum stock level cannot exceed maximum stock level.");
        }
        if (!Number.isFinite(unitCost) || unitCost < 0) {
          throw new HttpError(400, "Unit cost must be a non-negative number.");
        }

        const description = sanitizeText(body.description, 1000);
        const location = composeComponentLocation(body as any);
        const unit = sanitizeText(body.unit || "Pieces", 40) || "Pieces";
        const imageUrl = sanitizeImageUrl(body.image_url);
        const datasheetUrl = sanitizeImageUrl(body.datasheet_url);
        const isActive = body.is_active === false || body.is_active === 0 ? 0 : 1;
        const manufacturer = sanitizeText(body.manufacturer, 120);
        const modelNumber = sanitizeText(body.model_number, 80);
        const partNumber = sanitizeText(body.part_number, 80);
        const technicalSpecs = sanitizeText(body.technical_specs, 2000);
        const stockCondition = sanitizeText(body.stock_condition || "New", 40) || "New";
        const supplierName = sanitizeText(body.supplier_name, 120);
        const supplierContact = sanitizeText(body.supplier_contact, 120);
        const purchaseDate = sanitizeText(body.purchase_date, 32);
        const poNumber = sanitizeText(body.po_number, 64);
        const invoiceNumber = sanitizeText(body.invoice_number, 64);
        const warrantyPeriod = sanitizeText(body.warranty_period, 64);
        const building = sanitizeText(body.building, 64);
        const department = sanitizeText(body.department, 80);
        const roomNumber = sanitizeText(body.room_number, 48);
        const cabinet = sanitizeText(body.cabinet, 64);
        const shelf = sanitizeText(body.shelf, 64);
        const storagePosition = sanitizeText(body.storage_position, 64);
        const qrCode = sanitizeText(body.qr_code, 160) || `EIHUB:COMP:${sku}:${id}`;
        const barcode = sanitizeText(body.barcode, 80) || sku.replace(/[^A-Z0-9-]/gi, "");
        const actorLabel = sanitizeText(user.email || user.full_name || user.id, 120);
        const now = new Date().toISOString();

        const stmts: Array<{ sql: string; params: unknown[] }> = [
          {
            sql: `INSERT INTO components (
              id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active,
              sku, manufacturer, model_number, part_number, technical_specs, datasheet_url,
              min_stock, max_stock, reorder_level, unit_cost, stock_condition,
              supplier_name, supplier_contact, purchase_date, po_number, invoice_number, warranty_period,
              building, department, room_number, cabinet, shelf, storage_position,
              qr_code, barcode, created_by, updated_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            params: [
              id, name, category, description, stock, avail, location, imageUrl, unit, isActive,
              sku, manufacturer, modelNumber, partNumber, technicalSpecs, datasheetUrl,
              minStock, maxStock, reorderLevel, unitCost, stockCondition,
              supplierName, supplierContact, purchaseDate, poNumber, invoiceNumber, warrantyPeriod,
              building, department, roomNumber, cabinet, shelf, storagePosition,
              qrCode, barcode, actorLabel, actorLabel, now, now,
            ],
          },
        ];

        if (stock > 0) {
          stmts.push({
            sql: `INSERT INTO stock_transactions (
              id, component_id, transaction_type, quantity_delta, balance_before, balance_after,
              unit_cost, reference_type, reference_id, notes, actor_id, actor_name, created_at
            ) VALUES (?, ?, 'initial_stock', ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
            params: [
              `stx_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
              id,
              stock,
              stock,
              unitCost,
              poNumber ? "purchase_order" : invoiceNumber ? "invoice" : "component_create",
              poNumber || invoiceNumber || id,
              `Initial stock recorded on component creation (${stockCondition})`,
              user.id,
              actorLabel,
              now,
            ],
          });
        }

        await appDb.batch(stmts);
        await writeAuditLog(appDb, user.id, "component.create", "component", id);
        return jsonResponse(
          formatComponentRow({
            id, name, category, description, total_stock: stock, available_stock: avail, location, image_url: imageUrl, unit, is_active: isActive,
            sku, manufacturer, model_number: modelNumber, part_number: partNumber, technical_specs: technicalSpecs, datasheet_url: datasheetUrl,
            min_stock: minStock, max_stock: maxStock, reorder_level: reorderLevel, unit_cost: unitCost, stock_condition: stockCondition,
            supplier_name: supplierName, supplier_contact: supplierContact, purchase_date: purchaseDate, po_number: poNumber, invoice_number: invoiceNumber, warranty_period: warrantyPeriod,
            building, department, room_number: roomNumber, cabinet, shelf, storage_position: storagePosition,
            qr_code: qrCode, barcode, created_by: actorLabel, updated_by: actorLabel, created_at: now, updated_at: now,
          }),
          201,
          cors,
        );
      }

      if (path.startsWith("/api/components/") && path.endsWith("/transactions") && request.method === "GET") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        await ensureComponentsActiveColumn(env.DB);
        const compId = path.slice("/api/components/".length, -"/transactions".length).trim();
        if (!compId) throw new HttpError(400, "Component id is required.");
        const rows = await appDb.all<Record<string, unknown>>(
          "SELECT id, component_id, transaction_type, quantity_delta, balance_before, balance_after, unit_cost, reference_type, reference_id, notes, actor_id, actor_name, created_at FROM stock_transactions WHERE component_id = ? ORDER BY created_at DESC LIMIT 100",
          [compId],
        );
        return jsonResponse({ items: rows }, 200, cors);
      }

      if (path.startsWith("/api/components/") && !path.startsWith("/api/components/verify/") && request.method === "GET") {
        await ensureComponentsActiveColumn(env.DB);
        const compId = path.slice("/api/components/".length).trim();
        const comp = await appDb.first<Record<string, unknown>>(
          `SELECT ${COMPONENT_SELECT_COLS} FROM components WHERE id = ?`,
          [compId],
        );
        if (!comp) throw new HttpError(404, "Component not found.");
        if (!isFacultyOrAdmin && Number(comp.is_active ?? 1) === 0) {
          throw new HttpError(403, "This component is currently disabled and unavailable.");
        }
        const outstandingMap = await computeOutstandingByComponent(appDb);
        return jsonResponse(formatComponentRow(comp, outstandingMap), 200, cors);
      }

      if (path.startsWith("/api/components/") && path.endsWith("/status") && request.method === "PATCH") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        await ensureComponentsActiveColumn(env.DB);
        const compId = path.slice("/api/components/".length, -"/status".length).trim();
        if (!compId) throw new HttpError(400, "Component id is required.");
        const existingComp = await appDb.first<Record<string, unknown>>(
          "SELECT id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE id = ?",
          [compId],
        );
        if (!existingComp) throw new HttpError(404, "Component not found.");

        const body = (await parseJsonBody(request)) as { is_active?: boolean | number };
        if (body.is_active === undefined || (typeof body.is_active !== "boolean" && body.is_active !== 0 && body.is_active !== 1)) {
          throw new HttpError(400, "is_active boolean is required.");
        }
        const nextActive = body.is_active === true || body.is_active === 1 ? 1 : 0;
        const now = new Date().toISOString();
        await appDb.run(
          "UPDATE components SET is_active = ?, updated_at = ? WHERE id = ?",
          [nextActive, now, compId],
        );
        await writeAuditLog(appDb, user.id, nextActive === 1 ? "component.enable" : "component.disable", "component", compId);
        const [updated, outstandingMap] = await Promise.all([
          appDb.first<Record<string, unknown>>(
            "SELECT id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE id = ?",
            [compId],
          ),
          computeOutstandingByComponent(appDb),
        ]);
        return jsonResponse({ ...formatComponentRow(updated ?? { id: compId, is_active: nextActive }, outstandingMap), updated: true }, 200, cors);
      }

      if (path.startsWith("/api/components/") && request.method === "PUT") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        await ensureComponentsActiveColumn(env.DB);
        const compId = path.slice("/api/components/".length);
        const existingComp = await appDb.first<Record<string, unknown>>(
          `SELECT ${COMPONENT_SELECT_COLS} FROM components WHERE id = ?`,
          [compId],
        );
        if (!existingComp) throw new HttpError(404, "Component not found.");

        const body = (await parseJsonBody(request)) as Record<string, any>;
        const curTot = Number(existingComp.total_stock ?? 0);
        const curAvail = Number(existingComp.available_stock ?? curTot);
        const borrowedUnits = Math.max(0, curTot - curAvail);

        let nextTot = curTot;
        let nextAvail = curAvail;
        let stockDelta: number | null = null;
        if (body.stock_delta !== undefined) {
          stockDelta = Number(body.stock_delta);
          if (!Number.isInteger(stockDelta)) throw new HttpError(400, "stock_delta must be an integer.");
          nextTot = curTot + stockDelta;
          nextAvail = curAvail + stockDelta;
          if (nextTot < borrowedUnits || nextAvail < 0) {
            throw new HttpError(400, "Insufficient stock for stock adjustment.");
          }
        } else if (body.total_stock !== undefined || body.available_stock !== undefined) {
          nextTot = body.total_stock !== undefined ? Number(body.total_stock) : curTot;
          nextAvail = body.available_stock !== undefined ? Number(body.available_stock) : nextTot - borrowedUnits;
          if (!Number.isInteger(nextTot) || !Number.isInteger(nextAvail) || nextTot < 0 || nextAvail < 0) {
            throw new HttpError(400, "Stock values must be non-negative integers.");
          }
          if (nextAvail > nextTot) throw new HttpError(400, "Available stock cannot exceed total stock.");
          if (nextTot < borrowedUnits) {
            throw new HttpError(400, `Cannot reduce total stock to ${nextTot}: ${borrowedUnits} units are currently borrowed.`);
          }
        }

        const hasImageUrl = body.image_url !== undefined && body.image_url !== null;
        const imageUrlParam = hasImageUrl ? sanitizeImageUrl(body.image_url) : String(existingComp.image_url ?? "");
        const hasDatasheetUrl = body.datasheet_url !== undefined && body.datasheet_url !== null;
        const datasheetUrlParam = hasDatasheetUrl ? sanitizeImageUrl(body.datasheet_url) : String(existingComp.datasheet_url ?? "");
        const nextName = body.name !== undefined ? sanitizeText(body.name, 120) : String(existingComp.name ?? "");
        if (!nextName) throw new HttpError(400, "Component name cannot be empty.");
        if (nextName.toLowerCase() !== String(existingComp.name ?? "").toLowerCase()) {
          const dupComp = await appDb.first<{ id: string }>(
            "SELECT id FROM components WHERE LOWER(name) = LOWER(?) AND id != ? LIMIT 1",
            [nextName, compId],
          );
          if (dupComp) throw new HttpError(400, "A component with this name already exists.");
        }
        const nextSku = body.sku !== undefined ? sanitizeText(body.sku, 48).toUpperCase() : String(existingComp.sku ?? "");
        if (nextSku && nextSku.toLowerCase() !== String(existingComp.sku ?? "").toLowerCase()) {
          const dupSku = await appDb.first<{ id: string }>(
            "SELECT id FROM components WHERE LOWER(sku) = LOWER(?) AND id != ? AND sku != '' LIMIT 1",
            [nextSku, compId],
          );
          if (dupSku) throw new HttpError(400, "A component with this SKU already exists.");
        }
        const nextCat = body.category !== undefined ? sanitizeText(body.category, 80) : String(existingComp.category ?? "General");
        const nextDesc = body.description !== undefined ? sanitizeText(body.description, 1000) : String(existingComp.description ?? "");
        const nextLoc = composeComponentLocation(body, String(existingComp.location ?? "Lab A, Shelf 1"));
        const nextUnit = body.unit !== undefined ? sanitizeText(body.unit, 40) || "pcs" : String(existingComp.unit ?? "pcs");
        const nextActive =
          body.is_active !== undefined
            ? (body.is_active === true || body.is_active === 1 ? 1 : 0)
            : Number(existingComp.is_active ?? 1);
        const nextMinStock = body.min_stock !== undefined ? Number(body.min_stock) : Number(existingComp.min_stock ?? 5);
        const nextMaxStock = body.max_stock !== undefined ? Number(body.max_stock) : Number(existingComp.max_stock ?? 0);
        const nextReorderLevel = body.reorder_level !== undefined ? Number(body.reorder_level) : Number(existingComp.reorder_level ?? nextMinStock);
        const nextUnitCost = body.unit_cost !== undefined ? Number(body.unit_cost) : Number(existingComp.unit_cost ?? 0);
        if (!Number.isInteger(nextMinStock) || nextMinStock < 0 || !Number.isInteger(nextMaxStock) || nextMaxStock < 0 || !Number.isInteger(nextReorderLevel) || nextReorderLevel < 0) {
          throw new HttpError(400, "Minimum, maximum, and reorder stock levels must be non-negative integers.");
        }
        if (nextMaxStock > 0 && nextMinStock > nextMaxStock) {
          throw new HttpError(400, "Minimum stock level cannot exceed maximum stock level.");
        }
        if (!Number.isFinite(nextUnitCost) || nextUnitCost < 0) {
          throw new HttpError(400, "Unit cost must be a non-negative number.");
        }
        const actorLabel = sanitizeText(user.email || user.full_name || user.id, 120);
        const now = new Date().toISOString();
        const stockAdded = nextTot - curTot;
        const updateStmt = stockDelta !== null
          ? {
              sql: `UPDATE components SET
                name = ?, category = ?, description = ?, total_stock = total_stock + ?, available_stock = available_stock + ?,
                location = ?, image_url = ?, datasheet_url = ?, unit = ?, is_active = ?,
                sku = ?, manufacturer = ?, model_number = ?, part_number = ?, technical_specs = ?,
                min_stock = ?, max_stock = ?, reorder_level = ?, unit_cost = ?, stock_condition = ?,
                supplier_name = ?, supplier_contact = ?, purchase_date = ?, po_number = ?, invoice_number = ?, warranty_period = ?,
                building = ?, department = ?, room_number = ?, cabinet = ?, shelf = ?, storage_position = ?,
                updated_by = ?, updated_at = ?
              WHERE id = ? AND total_stock + ? >= 0 AND available_stock + ? >= 0`,
              params: [
                nextName, nextCat, nextDesc, stockDelta, stockDelta,
                nextLoc, imageUrlParam, datasheetUrlParam, nextUnit, nextActive,
                nextSku,
                body.manufacturer !== undefined ? sanitizeText(body.manufacturer, 120) : String(existingComp.manufacturer ?? ""),
                body.model_number !== undefined ? sanitizeText(body.model_number, 80) : String(existingComp.model_number ?? ""),
                body.part_number !== undefined ? sanitizeText(body.part_number, 80) : String(existingComp.part_number ?? ""),
                body.technical_specs !== undefined ? sanitizeText(body.technical_specs, 2000) : String(existingComp.technical_specs ?? ""),
                nextMinStock, nextMaxStock, nextReorderLevel, nextUnitCost,
                body.stock_condition !== undefined ? sanitizeText(body.stock_condition, 40) : String(existingComp.stock_condition ?? "New"),
                body.supplier_name !== undefined ? sanitizeText(body.supplier_name, 120) : String(existingComp.supplier_name ?? ""),
                body.supplier_contact !== undefined ? sanitizeText(body.supplier_contact, 120) : String(existingComp.supplier_contact ?? ""),
                body.purchase_date !== undefined ? sanitizeText(body.purchase_date, 32) : String(existingComp.purchase_date ?? ""),
                body.po_number !== undefined ? sanitizeText(body.po_number, 64) : String(existingComp.po_number ?? ""),
                body.invoice_number !== undefined ? sanitizeText(body.invoice_number, 64) : String(existingComp.invoice_number ?? ""),
                body.warranty_period !== undefined ? sanitizeText(body.warranty_period, 64) : String(existingComp.warranty_period ?? ""),
                body.building !== undefined ? sanitizeText(body.building, 64) : String(existingComp.building ?? ""),
                body.department !== undefined ? sanitizeText(body.department, 80) : String(existingComp.department ?? ""),
                body.room_number !== undefined ? sanitizeText(body.room_number, 48) : String(existingComp.room_number ?? ""),
                body.cabinet !== undefined ? sanitizeText(body.cabinet, 64) : String(existingComp.cabinet ?? ""),
                body.shelf !== undefined ? sanitizeText(body.shelf, 64) : String(existingComp.shelf ?? ""),
                body.storage_position !== undefined ? sanitizeText(body.storage_position, 64) : String(existingComp.storage_position ?? ""),
                actorLabel, now, compId, stockDelta, stockDelta,
              ],
            }
          : {
              sql: `UPDATE components SET
                name = ?, category = ?, description = ?, total_stock = ?, available_stock = ?,
                location = ?, image_url = ?, datasheet_url = ?, unit = ?, is_active = ?,
                sku = ?, manufacturer = ?, model_number = ?, part_number = ?, technical_specs = ?,
                min_stock = ?, max_stock = ?, reorder_level = ?, unit_cost = ?, stock_condition = ?,
                supplier_name = ?, supplier_contact = ?, purchase_date = ?, po_number = ?, invoice_number = ?, warranty_period = ?,
                building = ?, department = ?, room_number = ?, cabinet = ?, shelf = ?, storage_position = ?,
                updated_by = ?, updated_at = ?
              WHERE id = ?`,
              params: [
                nextName, nextCat, nextDesc, nextTot, nextAvail,
                nextLoc, imageUrlParam, datasheetUrlParam, nextUnit, nextActive,
                nextSku,
                body.manufacturer !== undefined ? sanitizeText(body.manufacturer, 120) : String(existingComp.manufacturer ?? ""),
                body.model_number !== undefined ? sanitizeText(body.model_number, 80) : String(existingComp.model_number ?? ""),
                body.part_number !== undefined ? sanitizeText(body.part_number, 80) : String(existingComp.part_number ?? ""),
                body.technical_specs !== undefined ? sanitizeText(body.technical_specs, 2000) : String(existingComp.technical_specs ?? ""),
                nextMinStock, nextMaxStock, nextReorderLevel, nextUnitCost,
                body.stock_condition !== undefined ? sanitizeText(body.stock_condition, 40) : String(existingComp.stock_condition ?? "New"),
                body.supplier_name !== undefined ? sanitizeText(body.supplier_name, 120) : String(existingComp.supplier_name ?? ""),
                body.supplier_contact !== undefined ? sanitizeText(body.supplier_contact, 120) : String(existingComp.supplier_contact ?? ""),
                body.purchase_date !== undefined ? sanitizeText(body.purchase_date, 32) : String(existingComp.purchase_date ?? ""),
                body.po_number !== undefined ? sanitizeText(body.po_number, 64) : String(existingComp.po_number ?? ""),
                body.invoice_number !== undefined ? sanitizeText(body.invoice_number, 64) : String(existingComp.invoice_number ?? ""),
                body.warranty_period !== undefined ? sanitizeText(body.warranty_period, 64) : String(existingComp.warranty_period ?? ""),
                body.building !== undefined ? sanitizeText(body.building, 64) : String(existingComp.building ?? ""),
                body.department !== undefined ? sanitizeText(body.department, 80) : String(existingComp.department ?? ""),
                body.room_number !== undefined ? sanitizeText(body.room_number, 48) : String(existingComp.room_number ?? ""),
                body.cabinet !== undefined ? sanitizeText(body.cabinet, 64) : String(existingComp.cabinet ?? ""),
                body.shelf !== undefined ? sanitizeText(body.shelf, 64) : String(existingComp.shelf ?? ""),
                body.storage_position !== undefined ? sanitizeText(body.storage_position, 64) : String(existingComp.storage_position ?? ""),
                actorLabel, now, compId,
              ],
            };

        const changes = await appDb.run(updateStmt.sql, updateStmt.params);
        if (changes === 0) throw new HttpError(400, "Component update rejected due to concurrent stock change.");
        if (stockAdded !== 0) {
          await appDb.run(
            `INSERT INTO stock_transactions (
              id, component_id, transaction_type, quantity_delta, balance_before, balance_after,
              unit_cost, reference_type, reference_id, notes, actor_id, actor_name, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'component_update', ?, ?, ?, ?, ?)`,
            [
              `stx_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`,
              compId,
              stockAdded > 0 ? "restock" : "adjustment",
              stockAdded,
              curTot,
              nextTot,
              nextUnitCost,
              compId,
              sanitizeText(body.notes || (stockAdded > 0 ? "Stock increased via component edit" : "Stock adjusted via component edit"), 200),
              user.id,
              actorLabel,
              now,
            ],
          );
        }
        await writeAuditLog(appDb, user.id, "component.update", "component", compId);
        const updated = await appDb.first<Record<string, unknown>>(
          `SELECT ${COMPONENT_SELECT_COLS} FROM components WHERE id = ?`,
          [compId],
        );
        return jsonResponse({ ...formatComponentRow(updated ?? { id: compId }), updated: true }, 200, cors);
      }

      if (path.startsWith("/api/components/") && request.method === "DELETE") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const compId = decodeURIComponent(path.slice("/api/components/".length)).trim();
        if (!compId) throw new HttpError(400, "Component ID is required.");

        const [compRow, linkedReq, linkedItem, linkedRet, linkedPo, linkedPoItem, linkedStx, linkedImp] =
          await Promise.all([
            appDb.first<{ id: string }>("SELECT id FROM components WHERE id = ? LIMIT 1", [compId]),
            appDb.first<{ status: string }>(
              "SELECT status FROM requests WHERE component_id = ? ORDER BY CASE WHEN status NOT IN ('returned', 'rejected') THEN 0 ELSE 1 END LIMIT 1",
              [compId],
            ),
            appDb.first<{ id: string }>("SELECT id FROM request_items WHERE component_id = ? LIMIT 1", [compId]),
            appDb.first<{ id: string }>("SELECT id FROM return_request_items WHERE component_id = ? LIMIT 1", [compId]),
            appDb.first<{ id: string }>("SELECT id FROM purchase_orders WHERE component_id = ? LIMIT 1", [compId]),
            appDb.first<{ id: string }>("SELECT id FROM purchase_order_items WHERE component_id = ? LIMIT 1", [compId]).catch(() => null),
            appDb
              .first<{ id: string }>("SELECT id FROM stock_transactions WHERE component_id = ? AND transaction_type = 'manual_entry' LIMIT 1", [compId])
              .catch(() => null),
            appDb
              .first<{ id: string }>("SELECT id FROM import_job_items WHERE component_id = ? AND COALESCE(status, 'active') != 'deleted' LIMIT 1", [compId])
              .catch(() => null),
          ]);

        if (!compRow) throw new HttpError(404, "Component not found.");
        if (linkedReq && linkedReq.status !== "returned" && linkedReq.status !== "rejected") {
          return jsonResponse(
            {
              detail: "Cannot delete component: Component is referenced by active or pending borrow requests.",
              code: "COMPONENT_ACTIVE_BORROW",
              can_archive: false,
            },
            400,
            cors,
          );
        }
        if (linkedItem || linkedReq || linkedRet) {
          return jsonResponse(
            {
              detail: "Cannot delete component: Component has historical borrow or return transaction records. Archive it instead to hide it from active inventory.",
              code: "COMPONENT_HAS_HISTORY",
              can_archive: true,
            },
            400,
            cors,
          );
        }
        if (linkedPo || linkedPoItem) {
          return jsonResponse(
            {
              detail: "Cannot delete component: Component is referenced by purchase order history. Archive it instead to hide it from active inventory.",
              code: "COMPONENT_HAS_HISTORY",
              can_archive: true,
            },
            400,
            cors,
          );
        }
        if (linkedStx) {
          return jsonResponse(
            {
              detail: "Cannot delete component: Component has active stock entry transactions. Archive it instead to hide it from active inventory.",
              code: "COMPONENT_HAS_HISTORY",
              can_archive: true,
            },
            400,
            cors,
          );
        }
        if (linkedImp) {
          return jsonResponse(
            {
              detail: "Cannot delete component: Component is referenced by active import history. Archive it instead to hide it from active inventory.",
              code: "COMPONENT_HAS_HISTORY",
              can_archive: true,
            },
            400,
            cors,
          );
        }

        const audId = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
        const nowIso = new Date().toISOString();
        const details = JSON.stringify({ entity_type: "component", entity_id: compId });
        await appDb.batch([
          { sql: "DELETE FROM components WHERE id = ?", params: [compId] },
          {
            sql: "INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES (?, ?, 'component.delete', ?, ?)",
            params: [audId, user.id, details, nowIso],
          },
        ]);
        return jsonResponse({ id: compId, deleted: true }, 200, cors);
      }

      // Requests (IDOR protected)
      const enrichRequestRows = (rows: Record<string, unknown>[]) =>
        enrichRequestRowsWithItems(env.DB, appDb, rows, { includePhone: isFacultyOrAdmin });

      if (path === "/api/requests" && request.method === "GET") {
        const pageParam = Number(url.searchParams.get("page"));
        if (Number.isInteger(pageParam) && pageParam >= 1) {
          const rawLimit = Number(url.searchParams.get("limit"));
          const pageLimit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
          const offset = (pageParam - 1) * pageLimit;
          const statusParam = (url.searchParams.get("status") || "").trim().toLowerCase();
          const whereParts: string[] = isFacultyOrAdmin ? [] : ["student_id = ?"];
          const baseParams: unknown[] = isFacultyOrAdmin ? [] : [user.id];
          if (statusParam && statusParam !== "all") {
            whereParts.push("LOWER(COALESCE(status, 'pending')) = ?");
            baseParams.push(statusParam);
          }
          const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
          const [countRow, pageRows] = await Promise.all([
            appDb.first<{ total: number }>(
              `SELECT COUNT(*) AS total FROM requests ${whereClause}`,
              baseParams,
            ),
            appDb.all<Record<string, unknown>>(
              `SELECT * FROM requests ${whereClause} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
              [...baseParams, pageLimit, offset],
            ),
          ]);
          const total = Number(countRow?.total ?? pageRows.length);
          const totalPages = Math.max(1, Math.ceil(total / pageLimit));
          return jsonResponse(
            {
              items: await enrichRequestRows(pageRows),
              page: pageParam,
              limit: pageLimit,
              total,
              total_pages: totalPages,
              has_more: pageParam < totalPages,
              hasMore: pageParam < totalPages,
            },
            200,
            cors,
          );
        }

        const { limit, cursor } = await parseTimestampPagination(
          url,
          isFacultyOrAdmin ? "requests:all" : `requests:stu:${user.id}`,
          env,
          200,
          500,
        );
        const whereParts: string[] = isFacultyOrAdmin ? [] : ["student_id = ?"];
        const baseParams: unknown[] = isFacultyOrAdmin ? [] : [user.id];
        if (cursor) {
          whereParts.push("(COALESCE(created_at, ''), id) < (?, ?)");
        }
        const whereClause = whereParts.length > 0 ? `WHERE ${whereParts.join(" AND ")}` : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await appDb.all<Record<string, unknown>>(
          `SELECT * FROM requests ${whereClause} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [...baseParams, ...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                isFacultyOrAdmin ? "requests:all" : `requests:stu:${user.id}`,
                String(lastRow.created_at ?? ""),
                String(lastRow.id ?? ""),
                env,
              )
            : null;
        return jsonResponse(
          {
            items: await enrichRequestRows(pageRows),
            next_cursor: nextCursor,
            nextCursor,
            has_more: hasMore,
            hasMore,
            limit,
          },
          200,
          cors,
        );
      }

      if (path === "/api/requests/submit" && request.method === "POST") {
        const body = (await parseJsonBody(request)) as {
          student_id?: string;
          component_id?: string;
          quantity?: number;
          notes?: string;
          purpose?: string;
          items?: Array<{ component_id?: string; quantity?: number }>;
        };
        const rawItems = Array.isArray(body.items) && body.items.length > 0
          ? body.items
          : [{ component_id: body.component_id, quantity: body.quantity }];

        const merged = new Map<string, number>();
        const orderedCids: string[] = [];
        for (const it of rawItems) {
          const cid = String(it?.component_id ?? "").trim();
          const qty = Number(it?.quantity ?? 1);
          if (!cid || cid === "none") throw new HttpError(400, "component_id is required.");
          if (!Number.isInteger(qty) || qty < 1) throw new HttpError(400, "quantity must be a positive integer.");
          if (!merged.has(cid)) {
            orderedCids.push(cid);
            merged.set(cid, 0);
          }
          merged.set(cid, (merged.get(cid) ?? 0) + qty);
        }

        await ensureComponentsActiveColumn(env.DB);
        for (const cid of orderedCids) {
          const comp = await appDb.getById<{ id: string; name?: string; available_stock?: number; is_active?: number }>("components", cid);
          if (!comp) throw new HttpError(400, "Component not found.");
          if (Number(comp.is_active ?? 1) === 0) {
            throw new HttpError(400, `${comp.name || cid} is currently disabled and cannot be requested.`);
          }
          const need = merged.get(cid) ?? 0;
          if (Number(comp.available_stock ?? 0) < need) {
            throw new HttpError(400, `Insufficient stock for ${comp.name || cid}.`);
          }
        }

        const submitIdemKey = sanitizeText(request.headers.get("x-idempotency-key") || "", 128);
        let id = `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        if (submitIdemKey) {
          const digest = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(`${user.id}|${submitIdemKey}`),
          );
          const hex = Array.from(new Uint8Array(digest))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
          id = `req_${hex.slice(0, 24)}`;
          const existingReq = await appDb.first<{
            id: string;
            request_code: string;
            status: string;
            component_id: string;
            quantity: number;
            notes: string;
          }>("SELECT id, request_code, status, component_id, quantity, notes FROM requests WHERE id = ? LIMIT 1", [id]);
          if (existingReq) {
            return jsonResponse(existingReq, 201, { ...cors, "x-idempotent-replay": "true" });
          }
        }
        const code = `REQ-${Date.now().toString().slice(-6)}`;
        const now = new Date().toISOString();
        const rawNotes = body.notes !== undefined ? body.notes : body.purpose;
        const notesText = sanitizeText(rawNotes, 4000);
        const primaryCid = orderedCids[0];
        const totalQty = Array.from(merged.values()).reduce((a, b) => a + b, 0);

        const stmts: Array<{ sql: string; params: unknown[] }> = [
          {
            sql: "INSERT INTO requests (id, request_code, verification_token, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
            params: [id, code, crypto.randomUUID(), user.id, primaryCid, totalQty, notesText, now, now],
          },
        ];
        const createdItems: Array<Record<string, unknown>> = [];
        for (const cid of orderedCids) {
          const riId = `ri_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
          const qty = merged.get(cid) ?? 1;
          stmts.push({
            sql: "INSERT INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, remarks, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 'pending', '', ?, ?)",
            params: [riId, id, cid, qty, now, now],
          });
          createdItems.push({ id: riId, request_id: id, component_id: cid, requested_qty: qty, status: "pending" });
        }
        try {
          await appDb.batch(stmts);
        } catch (batchErr) {
          if (submitIdemKey && /unique|primary key/i.test(batchErr instanceof Error ? batchErr.message : String(batchErr))) {
            const existingReq = await appDb.first<{
              id: string;
              request_code: string;
              status: string;
              component_id: string;
              quantity: number;
              notes: string;
            }>("SELECT id, request_code, status, component_id, quantity, notes FROM requests WHERE id = ? LIMIT 1", [id]);
            if (existingReq) {
              return jsonResponse(existingReq, 201, { ...cors, "x-idempotent-replay": "true" });
            }
          }
          throw batchErr;
        }
        await writeAuditLog(appDb, user.id, "request.submit", "request", id);

        const dispatchSubmitNotifications = async () => {
          try {
            const stuProf = await appDb
              .getById<{ full_name?: string; department?: string }>("profiles", user.id)
              .catch(() => null);
            const staffRecipients = await getStaffRecipientsForDepartment(appDb, stuProf?.department);
            await Promise.allSettled([
              notifyUsers({
                appDb,
                env,
                recipients: [{ userId: user.id, link: `/student/requests?requestId=${encodeURIComponent(id)}` }],
                title: "Request Submitted",
                message: `Your component request ${code} has been submitted successfully.`,
                type: "info",
                eventType: "request_submitted",
                category: "request",
                defaultLink: `/student/requests?requestId=${encodeURIComponent(id)}`,
                requestId: id,
                dedupKey: `req_submit:${id}`,
                waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
              }),
              staffRecipients.length > 0
                ? notifyUsers({
                  appDb,
                  env,
                  recipients: staffRecipients.map((s) => ({
                    userId: s.id,
                    link: s.role === "admin" ? "/admin/pending-requests" : "/faculty/pending-requests",
                  })),
                  title: "New Component Request",
                  message: `${stuProf?.full_name || "A student"} submitted request ${code} (${totalQty} unit${totalQty === 1 ? "" : "s"}).`,
                  type: "info",
                  eventType: "request_awaiting_approval",
                  category: "request",
                  defaultLink: "/faculty/pending-requests",
                  requestId: id,
                  dedupKey: `req_staff:${id}`,
                  waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
                })
                : Promise.resolve(),
            ]);
          } catch {
            // Non-fatal notification failure
          }
        };
        if (ctx?.waitUntil) {
          ctx.waitUntil(dispatchSubmitNotifications());
        } else {
          await dispatchSubmitNotifications();
        }

        return jsonResponse({ id, request_code: code, status: "pending", component_id: primaryCid, quantity: totalQty, notes: notesText, items: createdItems }, 201, cors);
      }

      if (path.startsWith("/api/requests/") && path.endsWith("/approve") && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const reqId = path.slice("/api/requests/".length, -"/approve".length);
        const body = (await request.json().catch(() => ({}))) as {
          notes?: string;
          item_decisions?: Array<{ item_id?: string; action?: string; remarks?: string }>;
        };
        const remark = sanitizeText(body.notes || "", 500);
        const reqRow = await appDb.first<{ id: string; component_id: string; quantity: number; status: string }>(
          "SELECT id, component_id, quantity, status FROM requests WHERE id = ? LIMIT 1",
          [reqId],
        );
        if (!reqRow) throw new HttpError(404, "Request not found.");
        if ((reqRow.status || "").toLowerCase() !== "pending") {
          throw new HttpError(400, "Only pending requests can be approved.");
        }
        const nowIso = new Date().toISOString();
        const riRows = await appDb.all<{ id: string; component_id: string; requested_qty: number }>(
          "SELECT id, component_id, requested_qty FROM request_items WHERE request_id = ?",
          [reqId],
        ).catch(() => []);

        if (riRows.length > 0) {
          const decMap = new Map(
            (Array.isArray(body.item_decisions) ? body.item_decisions : [])
              .filter((d) => d && d.item_id)
              .map((d) => [String(d.item_id), d]),
          );
          const approvedItems: Array<{ id: string; component_id: string; requested_qty: number; remarks: string }> = [];
          const rejectedItems: Array<{ id: string; remarks: string }> = [];
          for (const ri of riRows) {
            const d = decMap.get(ri.id);
            const act = String(d?.action || "approve").toLowerCase();
            if (act === "reject") {
              rejectedItems.push({ id: ri.id, remarks: sanitizeText(d?.remarks || remark, 300) });
            } else {
              const comp = await appDb.getById<{ available_stock: number; name?: string }>("components", ri.component_id);
              if (!comp || Number(comp.available_stock) < Number(ri.requested_qty)) {
                throw new HttpError(400, `Cannot approve ${comp?.name || ri.component_id}: stock depleted.`);
              }
              approvedItems.push({ id: ri.id, component_id: ri.component_id, requested_qty: Number(ri.requested_qty), remarks: sanitizeText(d?.remarks || remark, 300) });
            }
          }
          const nextParentStatus = approvedItems.length > 0 ? "approved" : "rejected";
          const nextApprovalStatus = nextParentStatus === "approved" ? "Approved" : "Rejected";
          const requiredByComp = new Map<string, number>();
          for (const ai of approvedItems) {
            requiredByComp.set(ai.component_id, (requiredByComp.get(ai.component_id) ?? 0) + ai.requested_qty);
          }
          const stockGuardsSql = Array.from(requiredByComp.keys())
            .map(() => "AND COALESCE((SELECT available_stock FROM components WHERE id = ?), -1) >= ?")
            .join(" ");
          const stockGuardParams: unknown[] = [];
          for (const [compId, totalQty] of requiredByComp.entries()) {
            stockGuardParams.push(compId, totalQty);
          }
          const pendingItemCount = riRows.length;
          const stmts: Array<{ sql: string; params: unknown[] }> = [
            {
              sql: `UPDATE requests
                    SET status = ?, reviewed_by = ?, reviewed_at = ?, reject_reason = ?,
                        approved_by_id = ?, approved_by_name = ?, approved_by_email = ?,
                        approved_at = ?, approval_status = ?, approval_remarks = ?
                    WHERE id = ? AND status = 'pending' ${stockGuardsSql}`,
              params: [
                nextParentStatus,
                user.id,
                nowIso,
                remark,
                user.id,
                user.full_name,
                user.email,
                nowIso,
                nextApprovalStatus,
                remark,
                reqId,
                ...stockGuardParams,
              ],
            },
          ];
          const compUpdateIndices: number[] = [];
          for (const ai of approvedItems) {
            compUpdateIndices.push(stmts.length);
            stmts.push({
              sql: `UPDATE components
                    SET available_stock = available_stock - ?, updated_at = ?
                    WHERE id = ? AND available_stock >= ?
                      AND (SELECT status FROM requests WHERE id = ?) = ?
                      AND (SELECT COUNT(*) FROM request_items WHERE request_id = ? AND status = 'pending') = ?`,
              params: [
                ai.requested_qty,
                nowIso,
                ai.component_id,
                ai.requested_qty,
                reqId,
                nextParentStatus,
                reqId,
                pendingItemCount,
              ],
            });
          }
          for (const ai of approvedItems) {
            stmts.push({
              sql: `UPDATE request_items
                    SET status = 'approved', approved_qty = ?, remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
                    WHERE id = ? AND status = 'pending'
                      AND (SELECT status FROM requests WHERE id = ?) = ?`,
              params: [ai.requested_qty, ai.remarks, user.id, nowIso, nowIso, ai.id, reqId, nextParentStatus],
            });
          }
          for (const rji of rejectedItems) {
            stmts.push({
              sql: `UPDATE request_items
                    SET status = 'rejected', approved_qty = 0, remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
                    WHERE id = ? AND status = 'pending'
                      AND (SELECT status FROM requests WHERE id = ?) = ?`,
              params: [rji.remarks, user.id, nowIso, nowIso, rji.id, reqId, nextParentStatus],
            });
          }
          const batchRes = await appDb.batch(stmts);
          if ((batchRes?.[0]?.meta?.changes ?? 0) === 0) {
            const latestReq = await appDb.first<{ status: string }>("SELECT status FROM requests WHERE id = ? LIMIT 1", [reqId]);
            if (latestReq && latestReq.status !== "pending") {
              throw new HttpError(400, "Cannot approve: request already processed.");
            }
            throw new HttpError(409, "Cannot approve: insufficient stock for one or more requested components.");
          }
          for (const idx of compUpdateIndices) {
            if ((batchRes?.[idx]?.meta?.changes ?? 0) === 0) {
              throw new HttpError(409, "Cannot approve: component stock changed concurrently.");
            }
          }
          await writeAuditLog(appDb, user.id, "request.approve", "request", reqId);

          const dispatchApproveNotifications = async () => {
            try {
              const fullReq = await appDb
                .first<{ student_id: string; request_code?: string; notes?: string }>(
                  "SELECT student_id, request_code, notes FROM requests WHERE id = ? LIMIT 1",
                  [reqId],
                )
                .catch(() => null);
              if (fullReq?.student_id) {
                const reqCode = fullReq.request_code || reqId;
                const dueMatch = String(fullReq.notes || "").match(/(?:^|\r?\n)\s*To Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
                const dueText = dueMatch ? ` Due Date: ${dueMatch[1]}.` : "";
                const isPartialApp = rejectedItems.length > 0;
                await notifyUsers({
                  appDb,
                  env,
                  recipients: [{ userId: fullReq.student_id, link: `/student/requests?requestId=${encodeURIComponent(reqId)}` }],
                  title: isPartialApp ? "Request Partially Approved" : "Request Approved",
                  message: isPartialApp
                    ? `Your request ${reqCode} has been partially approved.${dueText} Please check your request details.`
                    : `Your request ${reqCode} has been approved.${dueText} Please check your request details.`,
                  type: "success",
                  eventType: isPartialApp ? "request_partially_approved" : "request_approved",
                  category: "request",
                  defaultLink: `/student/requests?requestId=${encodeURIComponent(reqId)}`,
                  requestId: reqId,
                  dedupKey: `req_approve:${reqId}`,
                  waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
                });
              }

              // Low-stock / out-of-stock alerts after stock decrement
              const affectedCids = Array.from(new Set(approvedItems.map((a) => a.component_id)));
              const todayIst = getIstDateString();
              const allStaff = await getStaffRecipientsForDepartment(appDb);
              for (const cid of affectedCids) {
                const comp = await appDb
                  .getById<{ id: string; name?: string; available_stock?: number }>("components", cid)
                  .catch(() => null);
                if (!comp) continue;
                const avail = Number(comp.available_stock ?? 0);
                if (avail <= 5 && allStaff.length > 0) {
                  const isOut = avail <= 0;
                  await notifyUsers({
                    appDb,
                    env,
                    recipients: allStaff.map((s) => ({
                      userId: s.id,
                      link: s.role === "admin" ? "/admin/inventory" : "/faculty/inventory",
                    })),
                    title: isOut ? "Out of Stock Alert" : "Low Stock Alert",
                    message: isOut
                      ? `${comp.name || cid} is now out of stock (0 available).`
                      : `${comp.name || cid} is running low (${avail} available).`,
                    type: "warning",
                    eventType: isOut ? "out_of_stock" : "low_stock",
                    category: "inventory",
                    defaultLink: "/faculty/inventory",
                    componentName: comp.name || cid,
                    dedupKey: `stock_alert:${cid}:${isOut ? "out" : "low"}:${todayIst}`,
                    waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
                  });
                }
              }
            } catch {
              // Non-fatal notification failure
            }
          };
          if (ctx?.waitUntil) {
            ctx.waitUntil(dispatchApproveNotifications());
          } else {
            await dispatchApproveNotifications();
          }

          return jsonResponse(
            {
              id: reqId,
              status: nextParentStatus,
              approved_by_id: user.id,
              approved_by: user.id,
              approved_by_name: user.full_name,
              approved_by_email: user.email,
              approver_name: user.full_name,
              approved_at: nowIso,
              approval_status: nextApprovalStatus,
              approval_remarks: remark,
            },
            200,
            cors,
          );
        }

        const batchRes = await env.DB.batch([
          env.DB.prepare(
            `UPDATE requests
             SET status = 'approved', reviewed_by = ?, reviewed_at = ?, reject_reason = ?,
                 approved_by_id = ?, approved_by_name = ?, approved_by_email = ?,
                 approved_at = ?, approval_status = 'Approved', approval_remarks = ?
             WHERE id = ? AND status = 'pending' AND (
               SELECT available_stock FROM components WHERE id = requests.component_id
             ) >= quantity`,
          ).bind(user.id, nowIso, remark, user.id, user.full_name, user.email, nowIso, remark, reqId),
          env.DB.prepare(
            `UPDATE components
             SET available_stock = available_stock - ?, updated_at = ?
             WHERE id = ? AND available_stock >= ? AND EXISTS (
               SELECT 1 FROM requests WHERE id = ? AND status = 'approved' AND reviewed_at = ?
             )`,
          ).bind(reqRow.quantity, nowIso, reqRow.component_id, reqRow.quantity, reqId, nowIso),
        ]);
        if ((batchRes?.[0]?.meta?.changes ?? 0) === 0) {
          throw new HttpError(400, "Cannot approve: stock depleted or request already processed.");
        }
        await writeAuditLog(appDb, user.id, "request.approve", "request", reqId);
        const fullSingleReq = await appDb
          .first<{ student_id: string; request_code?: string; notes?: string }>(
            "SELECT student_id, request_code, notes FROM requests WHERE id = ? LIMIT 1",
            [reqId],
          )
          .catch(() => null);
        if (fullSingleReq?.student_id) {
          const reqCode = fullSingleReq.request_code || reqId;
          const dueMatch = String(fullSingleReq.notes || "").match(/(?:^|\r?\n)\s*To Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
          const dueText = dueMatch ? ` Due Date: ${dueMatch[1]}.` : "";
          await notifyUsers({
            appDb,
            env,
            recipients: [{ userId: fullSingleReq.student_id, link: `/student/requests?requestId=${encodeURIComponent(reqId)}` }],
            title: "Request Approved",
            message: `Your request ${reqCode} has been approved.${dueText} Please check your request details.`,
            type: "success",
            eventType: "request_approved",
            category: "request",
            defaultLink: `/student/requests?requestId=${encodeURIComponent(reqId)}`,
            requestId: reqId,
            dedupKey: `req_approve:${reqId}`,
            waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
          });
        }
        return jsonResponse(
          {
            id: reqId,
            status: "approved",
            approved_by_id: user.id,
            approved_by: user.id,
            approved_by_name: user.full_name,
            approved_by_email: user.email,
            approver_name: user.full_name,
            approved_at: nowIso,
            approval_status: "Approved",
            approval_remarks: remark,
          },
          200,
          cors,
        );
      }

      if (path.startsWith("/api/requests/") && path.endsWith("/reject") && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const reqId = path.slice("/api/requests/".length, -"/reject".length);
        let reason = "";
        try {
          const body = (await request.json()) as { reason?: string; reject_reason?: string; rejection_reason?: string };
          reason = sanitizeText(body.reason ?? body.reject_reason ?? body.rejection_reason, 1000);
        } catch {
          reason = "";
        }
        const nowIso = new Date().toISOString();
        const changes = await appDb.run(
          `UPDATE requests
           SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ?,
               approved_by_id = ?, approved_by_name = ?, approved_by_email = ?,
               approved_at = ?, approval_status = 'Rejected', approval_remarks = ?
           WHERE id = ? AND status = 'pending'`,
          [reason, user.id, nowIso, user.id, user.full_name, user.email, nowIso, reason, reqId],
        );
        if (changes === 0) throw new HttpError(400, "Request not found or already processed.");
        await appDb.run(
          "UPDATE request_items SET status = 'rejected', approved_qty = 0, remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE request_id = ? AND status = 'pending'",
          [reason, user.id, nowIso, nowIso, reqId],
        ).catch(() => 0);
        await writeAuditLog(appDb, user.id, "request.reject", "request", reqId);
        const rejReq = await appDb
          .first<{ student_id: string; request_code?: string }>(
            "SELECT student_id, request_code FROM requests WHERE id = ? LIMIT 1",
            [reqId],
          )
          .catch(() => null);
        if (rejReq?.student_id) {
          const reqCode = rejReq.request_code || reqId;
          await notifyUsers({
            appDb,
            env,
            recipients: [{ userId: rejReq.student_id, link: `/student/requests?requestId=${encodeURIComponent(reqId)}` }],
            title: "Request Rejected",
            message: `Your request ${reqCode} has been rejected. Reason: ${reason || "Rejected by lab staff"}.`,
            type: "error",
            eventType: "request_rejected",
            category: "request",
            defaultLink: `/student/requests?requestId=${encodeURIComponent(reqId)}`,
            requestId: reqId,
            dedupKey: `req_reject:${reqId}`,
            waitUntil: ctx?.waitUntil ? (p) => ctx.waitUntil(p) : undefined,
          });
        }
        return jsonResponse(
          {
            id: reqId,
            status: "rejected",
            reject_reason: reason,
            rejection_reason: reason,
            approved_by_id: user.id,
            approved_by: user.id,
            approved_by_name: user.full_name,
            approved_by_email: user.email,
            approver_name: user.full_name,
            approved_at: nowIso,
            approval_status: "Rejected",
            approval_remarks: reason,
          },
          200,
          cors,
        );
      }

      if (path.startsWith("/api/requests/") && request.method === "GET") {
        const reqId = path.slice("/api/requests/".length);
        const row = await appDb.getById<Record<string, unknown>>("requests", reqId);
        if (!row) throw new HttpError(404, "Request not found.");
        if (!isFacultyOrAdmin && row.student_id !== user.id) {
          throw new HttpError(403, "Access denied to another user's request.");
        }
        const [enriched] = await enrichRequestRows([row]);
        return jsonResponse(enriched, 200, cors);
      }

      // Purchase Orders (authoritative D1 purchase_orders table only; never reintroduce deleted orders from stock_entries)
      if (path === "/api/purchase-orders" && request.method === "GET") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const pageParam = Number(url.searchParams.get("page"));
        if (Number.isInteger(pageParam) && pageParam >= 1) {
          const rawLimit = Number(url.searchParams.get("limit"));
          const pageLimit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
          const offset = (pageParam - 1) * pageLimit;
          const [countRow, pageRows] = await Promise.all([
            appDb.first<{ total: number }>(
              "SELECT COUNT(*) AS total FROM purchase_orders",
              [],
            ),
            appDb.all<Record<string, unknown>>(
              "SELECT * FROM purchase_orders ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
              [pageLimit, offset],
            ),
          ]);
          const total = Number(countRow?.total ?? pageRows.length);
          const totalPages = Math.max(1, Math.ceil(total / pageLimit));
          const enrichedItems = await enrichPurchaseOrdersWithItems(appDb, env.DB, pageRows);
          return jsonResponse(
            {
              items: enrichedItems,
              page: pageParam,
              limit: pageLimit,
              total,
              total_pages: totalPages,
              has_more: pageParam < totalPages,
              hasMore: pageParam < totalPages,
            },
            200,
            cors,
          );
        }

        const { limit, cursor } = await parseTimestampPagination(
          url,
          "purchase_orders",
          env,
          200,
          500,
        );
        const cursorSql = cursor ? " WHERE (COALESCE(created_at, ''), id) < (?, ?)" : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await appDb.all<Record<string, unknown>>(
          `SELECT * FROM purchase_orders${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                "purchase_orders",
                String(lastRow.created_at ?? ""),
                String(lastRow.id ?? ""),
                env,
              )
            : null;
        const enrichedItems = await enrichPurchaseOrdersWithItems(appDb, env.DB, pageRows);
        return jsonResponse({ items: enrichedItems, next_cursor: nextCursor, nextCursor, has_more: hasMore, hasMore, limit }, 200, cors);
      }

      if (path === "/api/purchase-orders" && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        type PoLineInput = {
          component_id?: string;
          component_name?: string;
          component_category?: string;
          description?: string;
          image_url?: string;
          quantity?: number;
          unit_cost?: number;
          total_cost?: number;
          cabinet?: string;
          shelf?: string;
          location?: string;
        };
        const body = (await parseJsonBody(request)) as {
          po_number?: string;
          supplier_name?: string;
          invoice_number?: string;
          invoice_ref?: string;
          purchased_at?: string;
          purchase_date?: string;
          idempotency_key?: string;
          items?: PoLineInput[];
          component_id?: string;
          component_name?: string;
          component_category?: string;
          description?: string;
          image_url?: string;
          quantity?: number;
          unit_cost?: number;
          total_cost?: number;
          total_amount?: number;
          cabinet?: string;
          shelf?: string;
          location?: string;
        };
        const supplier = sanitizeText(body.supplier_name, 120);
        if (!supplier) throw new HttpError(400, "supplier_name is required.");
        const idempotencyKey = sanitizeText(body.idempotency_key || "", 100);
        if (idempotencyKey) {
          const existingAud = await appDb
            .first<{ entity_id: string }>(
              "SELECT entity_id FROM audit_logs WHERE action = 'po.create' AND (CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.idempotency_key') END = ? OR CASE WHEN json_valid(details) THEN json_extract(details, '$.idempotency_key') END = ?) LIMIT 1",
              [idempotencyKey, idempotencyKey],
            )
            .catch(() => null);
          if (existingAud?.entity_id) {
            const prevPo = await appDb.getById<Record<string, unknown>>("purchase_orders", existingAud.entity_id);
            if (prevPo) {
              const enrichedPrev = (await enrichPurchaseOrdersWithItems(appDb, env.DB, [prevPo]))[0];
              return jsonResponse({ ...(enrichedPrev ?? prevPo), already_committed: true }, 200, cors);
            }
          }
        }

        const rawLines: PoLineInput[] =
          Array.isArray(body.items) && body.items.length > 0
            ? body.items
            : [
                {
                  component_id: body.component_id,
                  component_name: body.component_name,
                  component_category: body.component_category,
                  description: body.description,
                  image_url: body.image_url,
                  quantity: body.quantity,
                  unit_cost: body.unit_cost,
                  total_cost: body.total_cost,
                  cabinet: body.cabinet,
                  shelf: body.shelf,
                  location: body.location,
                },
              ];

        const poNum = sanitizeText(body.po_number, 64) || `PO-${new Date().getUTCFullYear()}-${String(Date.now()).slice(-4)}`;
        const invoiceRef = sanitizeText(body.invoice_number || body.invoice_ref || "", 64) || poNum;
        const rawDate = sanitizeText(body.purchased_at || body.purchase_date || "", 32);
        const now = new Date().toISOString();
        const purchasedAt = rawDate ? (rawDate.length === 10 ? `${rawDate}T00:00:00.000Z` : rawDate) : now;

        const validatePoImageUrl = (rawVal: unknown): string => {
          const raw = typeof rawVal === "string" ? rawVal.trim() : "";
          if (!raw) return "";
          if (raw.length > 500 || /[\x00-\x1f\x7f\s]/.test(raw) || raw.startsWith("//")) {
            throw new HttpError(400, "Invalid image_url format.");
          }
          if (raw.startsWith("/api/storage/files/")) return raw;
          let parsed: URL;
          try {
            parsed = new URL(raw);
          } catch {
            throw new HttpError(400, "Invalid image_url format.");
          }
          if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname || parsed.username || parsed.password) {
            throw new HttpError(400, "Invalid image_url: must use HTTP or HTTPS.");
          }
          return raw;
        };

        await ensurePurchaseOrderItemsTable(env.DB);
        const poId = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const compCols = await getComponentsColumnSet(env.DB);
        const hasCabinetCol = compCols.has("cabinet");
        const hasShelfCol = compCols.has("shelf");
        const hasUnitCostCol = compCols.has("unit_cost");

        const stmts: Array<{ sql: string; params: unknown[] }> = [];
        const createdCompCache = new Map<string, { id: string; location: string; category: string }>();
        const existingCompDelta = new Map<string, { qty: number; unitCost: number; desc: string; img: string; cab: string; shf: string; loc: string }>();
        const lineInsertStmts: Array<{ sql: string; params: unknown[] }> = [];
        let totalQtyAll = 0;
        let grandTotalAll = 0;
        let firstCompId = "";
        let firstCompName = "";
        let firstCompCat = "Electronics";

        for (let idx = 0; idx < rawLines.length; idx++) {
          const line = rawLines[idx];
          const compName = sanitizeText(line.component_name, 120);
          if (!compName) throw new HttpError(400, `Line #${idx + 1}: component_name is required.`);
          const quantity = Number(line.quantity ?? 1);
          const unitCost = Number(line.unit_cost ?? 0);
          if (!Number.isInteger(quantity) || quantity <= 0) {
            throw new HttpError(400, `Line #${idx + 1} (${compName}): quantity must be a positive integer.`);
          }
          if (!Number.isFinite(unitCost) || unitCost < 0) {
            throw new HttpError(400, `Line #${idx + 1} (${compName}): unit_cost cannot be negative.`);
          }

          const category = sanitizeText(line.component_category || "Electronics", 80) || "Electronics";
          const desc = sanitizeText(line.description || "", 1500);
          const imgUrl = validatePoImageUrl(line.image_url);
          const cab = sanitizeText(line.cabinet || "", 64);
          const shf = sanitizeText(line.shelf || "", 64);
          const explicitLoc = sanitizeText(line.location || "", 120);
          const loc = explicitLoc || composeComponentLocation({ cabinet: cab, shelf: shf });
          const lineSubtotal = Number((quantity * unitCost).toFixed(2));
          totalQtyAll += quantity;
          grandTotalAll += lineSubtotal;

          let targetCompId = sanitizeText(line.component_id || "", 80);
          let compResolvedLoc = loc;
          let compResolvedCat = category;
          let resolvedCompName = compName;

          if (targetCompId) {
            const existing = await appDb.getById<{ id: string; name?: string; image_url?: string; description?: string; location?: string; cabinet?: string; shelf?: string; category?: string }>("components", targetCompId);
            if (!existing) throw new HttpError(404, `Referenced component not found for line #${idx + 1}.`);
            resolvedCompName = String(existing.name || compName);
            compResolvedCat = String(existing.category || category);
            compResolvedLoc = explicitLoc || (cab || shf ? loc : String(existing.location || loc));
            const prevAcc = existingCompDelta.get(targetCompId) || { qty: 0, unitCost: 0, desc: "", img: "", cab: "", shf: "", loc: "" };
            existingCompDelta.set(targetCompId, {
              qty: prevAcc.qty + quantity,
              unitCost: unitCost > 0 ? unitCost : prevAcc.unitCost,
              desc: desc || prevAcc.desc,
              img: imgUrl || prevAcc.img,
              cab: cab || prevAcc.cab,
              shf: shf || prevAcc.shf,
              loc: cab || shf || explicitLoc ? compResolvedLoc : prevAcc.loc,
            });
          } else {
            const nameKey = compName.toLowerCase();
            const cachedNew = createdCompCache.get(nameKey);
            if (cachedNew) {
              targetCompId = cachedNew.id;
              compResolvedLoc = cachedNew.location;
              compResolvedCat = cachedNew.category;
              const prevAcc = existingCompDelta.get(targetCompId) || { qty: 0, unitCost: 0, desc: "", img: "", cab: "", shf: "", loc: "" };
              existingCompDelta.set(targetCompId, {
                qty: prevAcc.qty + quantity,
                unitCost: unitCost > 0 ? unitCost : prevAcc.unitCost,
                desc: desc || prevAcc.desc,
                img: imgUrl || prevAcc.img,
                cab: cab || prevAcc.cab,
                shf: shf || prevAcc.shf,
                loc: cab || shf || explicitLoc ? compResolvedLoc : prevAcc.loc,
              });
            } else {
              const byName = await appDb.first<{ id: string; name?: string; location?: string; category?: string }>(
                "SELECT id, name, location, category FROM components WHERE LOWER(name) = LOWER(?) LIMIT 1",
                [compName],
              );
              if (byName) {
                targetCompId = byName.id;
                resolvedCompName = String(byName.name || compName);
                compResolvedCat = String(byName.category || category);
                compResolvedLoc = explicitLoc || (cab || shf ? loc : String(byName.location || loc));
                const prevAcc = existingCompDelta.get(targetCompId) || { qty: 0, unitCost: 0, desc: "", img: "", cab: "", shf: "", loc: "" };
                existingCompDelta.set(targetCompId, {
                  qty: prevAcc.qty + quantity,
                  unitCost: unitCost > 0 ? unitCost : prevAcc.unitCost,
                  desc: desc || prevAcc.desc,
                  img: imgUrl || prevAcc.img,
                  cab: cab || prevAcc.cab,
                  shf: shf || prevAcc.shf,
                  loc: cab || shf || explicitLoc ? compResolvedLoc : prevAcc.loc,
                });
              } else {
                targetCompId = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
                createdCompCache.set(nameKey, { id: targetCompId, location: loc, category });
                const cols = ["id", "name", "category", "description", "total_stock", "available_stock", "location", "image_url", "unit", "created_at", "updated_at"];
                const vals: unknown[] = [targetCompId, compName, category, desc, quantity, quantity, loc, imgUrl, "pcs", now, now];
                if (hasCabinetCol) { cols.push("cabinet"); vals.push(cab); }
                if (hasShelfCol) { cols.push("shelf"); vals.push(shf); }
                if (hasUnitCostCol) { cols.push("unit_cost"); vals.push(unitCost); }
                stmts.push({
                  sql: `INSERT INTO components (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`,
                  params: vals,
                });
              }
            }
          }

          if (idx === 0) {
            firstCompId = targetCompId;
            firstCompName = resolvedCompName;
            firstCompCat = compResolvedCat;
          }

          const poItemId = `poi_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
          lineInsertStmts.push({
            sql: "INSERT INTO purchase_order_items (id, purchase_order_id, po_number, line_index, component_id, component_name, component_category, description, hsn_code, quantity, unit, unit_cost, discount, tax_rate, gst_amount, total_cost, location, cabinet, shelf, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '', ?, 'pcs', ?, 0, 0, 0, ?, ?, ?, ?, ?, ?)",
            params: [poItemId, poId, poNum, idx + 1, targetCompId, resolvedCompName, compResolvedCat, desc, quantity, unitCost, lineSubtotal, compResolvedLoc, cab, shf, now, now],
          });
        }

        for (const [compId, acc] of existingCompDelta.entries()) {
          const setParts = ["total_stock = total_stock + ?", "available_stock = available_stock + ?", "updated_at = ?"];
          const setParams: unknown[] = [acc.qty, acc.qty, now];
          if (acc.desc) { setParts.push("description = ?"); setParams.push(acc.desc); }
          if (acc.img) { setParts.push("image_url = ?"); setParams.push(acc.img); }
          if (acc.loc) { setParts.push("location = ?"); setParams.push(acc.loc); }
          if (hasCabinetCol && acc.cab) { setParts.push("cabinet = ?"); setParams.push(acc.cab); }
          if (hasShelfCol && acc.shf) { setParts.push("shelf = ?"); setParams.push(acc.shf); }
          if (hasUnitCostCol && acc.unitCost > 0) { setParts.push("unit_cost = ?"); setParams.push(acc.unitCost); }
          setParams.push(compId);
          stmts.push({
            sql: `UPDATE components SET ${setParts.join(", ")} WHERE id = ?`,
            params: setParams,
          });
        }

        grandTotalAll = Number(grandTotalAll.toFixed(2));
        const parentUnitCost = rawLines.length === 1 ? Number(rawLines[0].unit_cost ?? 0) : totalQtyAll > 0 ? Number((grandTotalAll / totalQtyAll).toFixed(2)) : 0;
        const parentCompName = rawLines.length > 1 ? `${firstCompName} (+${rawLines.length - 1} more)` : firstCompName;

        stmts.unshift({
          sql: "INSERT INTO purchase_orders (id, po_number, supplier_name, invoice_number, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'delivered', ?, ?)",
          params: [poId, poNum, supplier, invoiceRef, firstCompId, parentCompName, firstCompCat, totalQtyAll, parentUnitCost, grandTotalAll, user.id, user.full_name, purchasedAt, now],
        });
        stmts.push(...lineInsertStmts);
        const poAuditDetails = JSON.stringify({
          po_id: poId,
          po_number: poNum,
          supplier_name: supplier,
          invoice_number: invoiceRef,
          line_count: rawLines.length,
          total_quantity: totalQtyAll,
          total_cost: grandTotalAll,
          idempotency_key: idempotencyKey || undefined,
        });
        stmts.push({
          sql: "INSERT INTO audit_logs (id, user_id, actor_id, action, entity_type, entity_id, details, details_json, created_at) VALUES (?, ?, ?, 'po.create', 'purchase_order', ?, ?, ?, ?)",
          params: [`aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`, user.id, user.id, poId, poAuditDetails, poAuditDetails, now],
        });

        await appDb.batch(stmts);
        const created = await appDb.getById<Record<string, unknown>>("purchase_orders", poId);
        const enriched = created ? (await enrichPurchaseOrdersWithItems(appDb, env.DB, [created]))[0] : null;
        return jsonResponse(enriched ?? { id: poId, po_number: poNum, component_id: firstCompId, status: "delivered" }, 201, cors);
      }

      const stockEntriesRes = await handleStockEntriesRoute({
        path,
        method: request.method,
        url,
        request,
        appDb,
        db: env.DB,
        user,
        isAdmin,
        isFacultyOrAdmin,
        cors,
      });
      if (stockEntriesRes) return stockEntriesRes;

      // Notifications & Push Subscriptions & Preferences
      if (path === "/api/notifications/vapid-public-key" && request.method === "GET") {
        const pub = String(env.VAPID_PUBLIC_KEY || "").trim();
        const priv = String(env.VAPID_PRIVATE_KEY || "").trim();
        return jsonResponse(
          {
            configured: Boolean(pub && priv),
            publicKey: pub || null,
          },
          200,
          cors,
        );
      }

      if (path === "/api/notifications/quota-status" && request.method === "GET") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const quota = await getNotificationQuotaStatus(env);
        return jsonResponse(quota, 200, cors);
      }

      if (path === "/api/notifications/push-status" && request.method === "GET") {
        const pub = String(env.VAPID_PUBLIC_KEY || "").trim();
        const priv = String(env.VAPID_PRIVATE_KEY || "").trim();
        const [subs, lastDelivery, quota] = await Promise.all([
          listUserPushSubscriptions(env, user.id),
          getLastPushDeliveryResult(env, user.id),
          getNotificationQuotaStatus(env),
        ]);
        console.info("[PushStatus]", { userId: user.id, subscriptionCount: subs.length, vapidConfigured: Boolean(pub && priv) });
        return jsonResponse(
          {
            vapid_configured: Boolean(pub && priv),
            subscription_count: subs.length,
            subscriptions: subs.map((s) => ({
              id: s.id,
              deviceLabel: s.deviceLabel,
              updatedAt: s.updatedAt,
            })),
            last_delivery: lastDelivery,
            quota,
          },
          200,
          cors,
        );
      }

      if (path === "/api/notifications/test-push" && request.method === "POST") {
        const result = await sendTestWebPush(appDb, env, user.id, user.role);
        console.info("[TestPush]", { userId: user.id, ok: result.ok, status: result.status, sent: result.sent, failed: result.failed, expired: result.expired });
        return jsonResponse(result, result.ok ? 200 : 400, cors);
      }

      if (path === "/api/notifications/preferences" && request.method === "GET") {
        const prefs = await getUserNotificationPrefs(env, user.id);
        return jsonResponse(prefs, 200, cors);
      }

      if (path === "/api/notifications/preferences" && (request.method === "PUT" || request.method === "POST")) {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const updated = await saveUserNotificationPrefs(env, user.id, body);
        return jsonResponse(updated, 200, cors);
      }

      if (path === "/api/notifications/push-subscriptions" && request.method === "GET") {
        const subs = await listUserPushSubscriptions(env, user.id);
        return jsonResponse(
          {
            items: subs.map((s) => ({
              id: s.id,
              endpoint: s.endpoint,
              deviceLabel: s.deviceLabel,
              createdAt: s.createdAt,
              updatedAt: s.updatedAt,
            })),
          },
          200,
          cors,
        );
      }

      if (path === "/api/notifications/push-subscribe" && request.method === "POST") {
        const body = (await request.json().catch(() => ({}))) as {
          endpoint?: string;
          keys?: { p256dh?: string; auth?: string };
          deviceLabel?: string;
        };
        const endpoint = String(body.endpoint || "").trim();
        const p256dh = String(body.keys?.p256dh || "").trim();
        const auth = String(body.keys?.auth || "").trim();
        if (!endpoint || !p256dh || !auth) {
          throw new HttpError(400, "Valid push subscription endpoint and keys are required.");
        }
        let endpointHost = "";
        try {
          const parsedUrl = new URL(endpoint);
          if (parsedUrl.protocol !== "https:") throw new Error("HTTPS required");
          endpointHost = parsedUrl.host;
        } catch {
          throw new HttpError(400, "Push subscription endpoint must be a valid HTTPS URL.");
        }
        const subs = await upsertUserPushSubscription(env, user.id, {
          endpoint,
          keys: { p256dh, auth },
          deviceLabel: sanitizeText(body.deviceLabel || "", 80) || undefined,
          userAgent: sanitizeText(request.headers.get("user-agent") || "", 160) || undefined,
        });
        console.info("[PushSubscribe]", { userId: user.id, endpointHost, deviceCount: subs.length });
        return jsonResponse({ subscribed: true, device_count: subs.length }, 200, cors);
      }

      if (
        (path === "/api/notifications/push-unsubscribe" && request.method === "POST") ||
        (path === "/api/notifications/push-subscribe" && request.method === "DELETE")
      ) {
        const body = (await request.json().catch(() => ({}))) as { endpoint?: string; id?: string };
        const target = String(body.endpoint || body.id || "").trim();
        if (!target) {
          throw new HttpError(400, "Subscription endpoint or id is required.");
        }
        const subs = await removeUserPushSubscription(env, user.id, target);
        return jsonResponse({ unsubscribed: true, device_count: subs.length }, 200, cors);
      }

      if (path === "/api/notifications" && request.method === "GET") {
        const pageParam = Number(url.searchParams.get("page"));
        if (Number.isInteger(pageParam) && pageParam >= 1) {
          const rawLimit = Number(url.searchParams.get("limit"));
          const pageLimit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
          const offset = (pageParam - 1) * pageLimit;
          const unreadOnly = url.searchParams.get("unread") === "true";
          const whereSql = unreadOnly
            ? "user_id = ? AND (is_read = 0 OR LOWER(CAST(is_read AS TEXT)) = 'false' OR is_read IS NULL)"
            : "user_id = ?";
          const [countRow, pageRows] = await Promise.all([
            appDb.first<{ total: number }>(
              `SELECT COUNT(*) AS total FROM notifications WHERE ${whereSql}`,
              [user.id],
            ),
            appDb.all<Record<string, unknown>>(
              `SELECT * FROM notifications WHERE ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
              [user.id, pageLimit, offset],
            ),
          ]);
          const enrichedRows = await enrichNotificationsWithMetadata(
            env,
            pageRows,
            user.role,
          );
          const total = Number(countRow?.total ?? pageRows.length);
          const totalPages = Math.max(1, Math.ceil(total / pageLimit));
          return jsonResponse(
            {
              items: enrichedRows,
              page: pageParam,
              limit: pageLimit,
              total,
              total_pages: totalPages,
              has_more: pageParam < totalPages,
              hasMore: pageParam < totalPages,
            },
            200,
            cors,
          );
        }

        const { limit, cursor } = await parseTimestampPagination(
          url,
          `notifications:${user.id}`,
          env,
          50,
          500,
        );
        const cursorSql = cursor
          ? " AND (COALESCE(created_at, ''), id) < (?, ?)"
          : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await appDb.all<Record<string, unknown>>(
          `SELECT * FROM notifications WHERE user_id = ?${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [user.id, ...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const enrichedRows = await enrichNotificationsWithMetadata(
          env,
          pageRows,
          user.role,
        );
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                `notifications:${user.id}`,
                String(lastRow.created_at ?? ""),
                String(lastRow.id ?? ""),
                env,
              )
            : null;
        return jsonResponse(
          {
            items: enrichedRows,
            next_cursor: nextCursor,
            nextCursor,
            has_more: hasMore,
            hasMore,
            limit,
          },
          200,
          cors,
        );
      }

      if (path === "/api/activity-logs" && request.method === "GET") {
        if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
        const { limit, cursor } = await parseTimestampPagination(
          url,
          "audit_logs",
          env,
          200,
          500,
        );
        const cursorSql = cursor ? " WHERE (COALESCE(created_at, ''), id) < (?, ?)" : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await appDb.all<Record<string, unknown>>(
          `SELECT * FROM audit_logs${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                "audit_logs",
                String(lastRow.created_at ?? ""),
                String(lastRow.id ?? ""),
                env,
              )
            : null;
        return jsonResponse({ items: pageRows, next_cursor: nextCursor, nextCursor, has_more: hasMore, hasMore, limit }, 200, cors);
      }

      // Admin Overview & CSV Export & Email
      if (path === "/api/admin/system-overview" && request.method === "GET") {
        if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
        const [compCount, reqCount, profCount] = await Promise.all([
          appDb.first<{ total: number }>("SELECT COUNT(*) AS total FROM components", []),
          appDb.first<{ total: number }>("SELECT COUNT(*) AS total FROM requests", []),
          appDb.first<{ total: number }>("SELECT COUNT(*) AS total FROM profiles", []),
        ]);
        return jsonResponse(
          {
            counts: {
              components: Number(compCount?.total ?? 0),
              requests: Number(reqCount?.total ?? 0),
              profiles: Number(profCount?.total ?? 0),
            },
          },
          200,
          cors,
        );
      }

      // Admin Ops Status & Monitoring Dashboard Endpoint
      if (path === "/api/admin/ops-status" && request.method === "GET") {
        if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
        let dbConnected = false;
        const dbStart = Date.now();
        try {
          const probe = await appDb.first<{ ok: number }>("SELECT 1 AS ok", []);
          dbConnected = Number(probe?.ok) === 1;
        } catch {
          dbConnected = false;
        }
        const dbLatencyMs = Date.now() - dbStart;
        const [lastCron, lastBackup] = await Promise.all([
          readOpsKvRecord<CronRunRecord>(env.FILES_KV, "ops:cron:last"),
          readOpsKvRecord<Record<string, unknown>>(env.FILES_KV, "ops:backup:last"),
        ]);
        return jsonResponse(
          {
            service_health: dbConnected ? "healthy" : "degraded",
            database_connected: dbConnected,
            db_latency_ms: dbLatencyMs,
            persistence_mode: env.OPS_ANALYTICS ? "analytics_engine" : "isolate_memory_only",
            metrics: getOpsMetricsSnapshot(),
            last_cron: lastCron,
            last_backup: lastBackup,
            checked_at: new Date().toISOString(),
          },
          200,
          { ...cors, "cache-control": "no-store" },
        );
      }

      // Delegated workflow routes
      const wfRes = await handleWorkflowRoute(path, request.method, request, user, appDb, env.DB, env as unknown as Record<string, string | undefined>, jsonWithCors, cors, ctx);
      if (wfRes) return wfRes;

      throw new HttpError(404, "Route not found.");
      };

      if (!idemScopeKey) {
        return await executeAuthedRoute();
      }

      let resolveInFlight!: (val: StoredIdempotentResponse) => void;
      let rejectInFlight!: (err: unknown) => void;
      const inFlightPromise = new Promise<StoredIdempotentResponse>((res, rej) => {
        resolveInFlight = res;
        rejectInFlight = rej;
      });
      inFlightIdempotencyCache.set(idemScopeKey, inFlightPromise);
      // Prevent unhandledRejection when no concurrent follower awaits inFlightPromise
      inFlightPromise.catch(() => {});

      try {
        const res = await executeAuthedRoute();
        const bodyText = await res.text();
        const contentType = res.headers.get("content-type") || "application/json";
        const stored: StoredIdempotentResponse = {
          status: res.status,
          bodyText,
          contentType,
          expiresAt: Date.now() + IDEMPOTENCY_TTL_MS,
        };
        if (res.status >= 200 && res.status < 300) {
          if (completedIdempotencyCache.size >= IDEMPOTENCY_CACHE_MAX) {
            const oldest = completedIdempotencyCache.keys().next().value;
            if (oldest) completedIdempotencyCache.delete(oldest);
          }
          completedIdempotencyCache.set(idemScopeKey, stored);
          if (env.FILES_KV) {
            const kvWrite = env.FILES_KV.put(`idem:${idemScopeKey}`, JSON.stringify(stored), {
              expirationTtl: 300,
            }).catch(() => {});
            if (ctx?.waitUntil) ctx.waitUntil(kvWrite);
            else await kvWrite;
          }
        }
        resolveInFlight(stored);
        const outHeaders = new Headers(res.headers);
        return new Response(bodyText, { status: res.status, headers: outHeaders });
      } catch (err) {
        rejectInFlight(err);
        throw err;
      } finally {
        inFlightIdempotencyCache.delete(idemScopeKey);
      }
    } catch (err) {
      if (err instanceof HttpError) {
        return jsonResponse({ detail: err.message }, err.status, cors);
      }
      isUnhandledException = true;
      const msg = err instanceof Error ? err.message : "Unknown worker exception";
      exceptionMessage = msg;
      console.error(`[WorkerException][req=${requestId}]`, msg);
      return jsonResponse({ detail: "Internal server error." }, 500, cors);
    }
    })();

    const reqPathForRt = new URL(request.url).pathname;
    if (response.status >= 500) {
      const alertPromise = checkAndAlertTelemetry(
        env as unknown as Record<string, string | undefined>,
        response.status,
        reqPathForRt,
        requestId,
        { isException: isUnhandledException, errorMessage: exceptionMessage },
      );
      if (ctx?.waitUntil) {
        ctx.waitUntil(alertPromise);
      } else {
        await alertPromise;
      }
    }
    if (
      authedUserIdForRealtime &&
      appDbForRealtime &&
      response.status >= 200 &&
      response.status < 300 &&
      ["POST", "PUT", "PATCH", "DELETE"].includes(request.method.toUpperCase())
    ) {
      const rtDesc = inferRealtimeEventFromRoute(reqPathForRt, request.method, authedUserIdForRealtime);
      if (rtDesc) {
        const rtPromise = publishRealtimeEvent(appDbForRealtime, {
          ...rtDesc,
          actorId: authedUserIdForRealtime,
        });
        if (ctx?.waitUntil) {
          ctx.waitUntil(rtPromise);
        } else {
          await rtPromise;
        }
      }
    }

    const reqLatencyMs = Date.now() - reqStart;
    const isDbFailure = response.status === 503 && reqPathForRt === "/api/health";
    recordApiTelemetry(response.status, reqLatencyMs, {
      isException: isUnhandledException,
      isDbFailure,
    });
    const telemetryCategory = isUnhandledException
      ? "worker_exception"
      : isDbFailure
        ? "db_failure"
        : response.status >= 500
          ? "api_5xx"
          : response.status === 429
            ? "rate_limit_429"
            : response.status === 401
              ? "auth_401"
              : response.status === 403
                ? "auth_403"
                : "api_request";
    emitPersistentTelemetry(env.OPS_ANALYTICS, {
      category: telemetryCategory,
      routeGroup: reqPathForRt,
      method: request.method,
      environment: env.ENVIRONMENT,
      status: response.status,
      latencyMs: reqLatencyMs,
      isException: isUnhandledException,
      isDbFailure,
    });
    return response;
  },

  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const startedAt = Date.now();
    const jobs: CronRunRecord["jobs"] = {};

    const runJob = async (name: string, fn: () => Promise<unknown>) => {
      const t0 = Date.now();
      try {
        await fn();
        jobs[name] = { ok: true, duration_ms: Date.now() - t0 };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        jobs[name] = { ok: false, duration_ms: Date.now() - t0, error: msg.slice(0, 200) };
        console.error(`[Cron:${name}] failed:`, msg);
      }
    };

    await runJob("d1_cleanup", () => runScheduledD1Cleanup(env.DB, env));
    await runJob("account_deletions", () =>
      processPendingAccountDeletions(env.DB, env as unknown as Record<string, string | undefined>),
    );
    await runJob("return_reminders", () => processComponentReturnReminders(env.DB, env));

    const failedJobs = Object.entries(jobs).filter(([, j]) => !j.ok);
    const status: CronRunRecord["status"] =
      failedJobs.length === 0
        ? "ok"
        : failedJobs.length === Object.keys(jobs).length
          ? "failed"
          : "partial_failure";

    const record: CronRunRecord = {
      ran_at: new Date().toISOString(),
      duration_ms: Date.now() - startedAt,
      status,
      jobs,
    };
    await saveCronRunRecord(env.FILES_KV, record);
    emitPersistentTelemetry(env.OPS_ANALYTICS, {
      category: failedJobs.length > 0 ? "cron_failure" : "cron_run",
      routeGroup: "/internal/cron/scheduled",
      method: "CRON",
      environment: env.ENVIRONMENT,
      status: failedJobs.length > 0 ? 500 : 200,
      latencyMs: record.duration_ms,
      cronFailed: failedJobs.length > 0,
    });

    if (failedJobs.length > 0) {
      await sendOpsAlertEmail(
        env as unknown as Record<string, string | undefined>,
        "cron_failure",
        `Scheduled Cron ${status.toUpperCase()}`,
        failedJobs.map(([name, j]) => `Job ${name} failed (${j.duration_ms}ms): ${j.error}`),
      );
    }
  },
};

export const EXCLUDED_OUTSTANDING_STATUSES = new Set(["pending", "rejected", "cancelled", "canceled"]);
const ACTIVE_OR_RETURNED_STATUSES = new Set([
  "approved",
  "overdue",
  "partially-returned",
  "return-pending",
  "return-requested",
  "return_requested",
  "return-approved",
  "return-rejected",
  "returned",
]);

async function computeOutstandingByComponent(
  appDb: AppDB,
): Promise<Map<string, number>> {
  const [reqRows, itemRows] = await Promise.all([
    appDb.all<{ id: string; component_id?: string; quantity?: number; status?: string; returned_at?: string | null }>(
      "SELECT id, component_id, quantity, status, returned_at FROM requests WHERE LOWER(COALESCE(status, '')) NOT IN ('pending', 'rejected', 'cancelled')",
      [],
    ),
    appDb
      .all<{ request_id: string; component_id?: string; approved_qty?: number; returned_qty?: number; status?: string }>(
        "SELECT ri.request_id, ri.component_id, ri.approved_qty, ri.returned_qty, ri.status FROM request_items ri INNER JOIN requests r ON r.id = ri.request_id WHERE LOWER(COALESCE(r.status, '')) NOT IN ('pending', 'rejected', 'cancelled')",
        [],
      )
      .catch(() => []),
  ]);

  const itemsByReq = new Map<string, typeof itemRows>();
  for (const it of itemRows) {
    const arr = itemsByReq.get(it.request_id) ?? [];
    arr.push(it);
    itemsByReq.set(it.request_id, arr);
  }

  const out = new Map<string, number>();
  const addQty = (cid: string | undefined, qty: number) => {
    if (!cid || qty <= 0) return;
    out.set(cid, (out.get(cid) ?? 0) + qty);
  };

  for (const r of reqRows) {
    const rStatus = String(r.status || "").toLowerCase();
    if (EXCLUDED_OUTSTANDING_STATUSES.has(rStatus) || !ACTIVE_OR_RETURNED_STATUSES.has(rStatus)) {
      continue;
    }
    const items = itemsByReq.get(r.id);
    if (items && items.length > 0) {
      for (const it of items) {
        const itStatus = String(it.status || rStatus).toLowerCase();
        if (EXCLUDED_OUTSTANDING_STATUSES.has(itStatus)) continue;
        const issued = Math.max(0, Number(it.approved_qty ?? 0));
        if (issued <= 0) continue;
        const rawRet = Math.max(0, Number(it.returned_qty ?? 0));
        const acceptedRet = rStatus === "returned" && rawRet === 0 ? issued : Math.min(issued, rawRet);
        addQty(it.component_id || r.component_id, Math.max(0, issued - acceptedRet));
      }
      continue;
    }
    const issued = Math.max(0, Number(r.quantity ?? 0));
    if (issued <= 0) continue;
    const acceptedRet = rStatus === "returned" || Boolean(r.returned_at) ? issued : 0;
    addQty(r.component_id, Math.max(0, issued - acceptedRet));
  }

  return out;
}

export async function enrichRequestRowsWithItems(
  db: D1Database,
  appDb: AppDB,
  rows: Record<string, unknown>[],
  options: { includePhone?: boolean } = {},
): Promise<Record<string, unknown>[]> {
  const includePhone = options.includePhone !== false;
  if (rows.length === 0) return [];
  const reqIds = Array.from(new Set(rows.map((r) => String(r.id || "")).filter(Boolean)));
  const reqChunks: string[][] = [];
  for (let i = 0; i < reqIds.length; i += 80) {
    reqChunks.push(reqIds.slice(i, i + 80));
  }

  let riRows: Record<string, unknown>[] = [];
  let rrRows: Record<string, unknown>[] = [];
  let rriRows: Record<string, unknown>[] = [];
  try {
    const [riChunks, rrChunks] = await Promise.all([
      Promise.all(
        reqChunks.map((chunk) =>
          appDb.all<Record<string, unknown>>(
            `SELECT * FROM request_items WHERE request_id IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at ASC`,
            chunk,
          ),
        ),
      ),
      Promise.all(
        reqChunks.map((chunk) =>
          appDb.all<Record<string, unknown>>(
            `SELECT * FROM return_requests WHERE original_request_id IN (${chunk.map(() => "?").join(",")}) ORDER BY submitted_at DESC`,
            chunk,
          ),
        ),
      ),
    ]);
    riRows = riChunks.flat();
    rrRows = rrChunks.flat();
    const rrIds = Array.from(new Set(rrRows.map((rr) => String(rr.id || "")).filter(Boolean)));
    if (rrIds.length > 0) {
      const rrChunksIds: string[][] = [];
      for (let i = 0; i < rrIds.length; i += 80) {
        rrChunksIds.push(rrIds.slice(i, i + 80));
      }
      const rriChunks = await Promise.all(
        rrChunksIds.map((chunk) =>
          appDb.all<Record<string, unknown>>(
            `SELECT * FROM return_request_items WHERE return_request_id IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at ASC`,
            chunk,
          ),
        ),
      );
      rriRows = rriChunks.flat();
    }
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err || "");
    const correlationId = crypto.randomUUID();
    if (/no such table:\s*(request_items|return_requests|return_request_items)\b/i.test(errMsg)) {
      let existingOptionalTables = 0;
      try {
        const tableCheck = await db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('request_items', 'return_requests', 'return_request_items')",
          )
          .all<{ name: string }>();
        existingOptionalTables = (tableCheck.results || []).length;
      } catch (probeErr) {
        const probeMsg = probeErr instanceof Error ? probeErr.message : String(probeErr || "");
        console.error("[enrichRequestRows] Schema check failed", {
          correlationId,
          requestCount: rows.length,
          error: probeMsg.slice(0, 200),
        });
        throw new HttpError(503, "Database error while loading request details.");
      }
      if (existingOptionalTables === 0) {
        // Valid legacy schema: all three migration 0004 tables are absent
        riRows = [];
        rrRows = [];
        rriRows = [];
      } else {
        console.error("[enrichRequestRows] Partially migrated schema detected", {
          correlationId,
          requestCount: rows.length,
          existingOptionalTables,
        });
        throw new HttpError(503, "Database schema partially migrated while loading request details.");
      }
    } else {
      console.error("[enrichRequestRows] Unexpected D1 failure", {
        correlationId,
        requestCount: rows.length,
        error: errMsg.slice(0, 200),
      });
      throw new HttpError(503, "Database error while loading request details.");
    }
  }

  const neededProfileIds = Array.from(
    new Set(
      [
        ...rows.flatMap((r) => [r.student_id, r.reviewed_by, r.return_reviewed_by]),
        ...rrRows.map((rr) => rr.reviewed_by),
      ]
        .map((v) => String(v || "").trim())
        .filter(Boolean),
    ),
  );
  const neededCompIds = Array.from(
    new Set(
      [
        ...rows.map((r) => r.component_id),
        ...riRows.map((ri) => ri.component_id),
        ...rriRows.map((rri) => rri.component_id),
      ]
        .map((v) => String(v || "").trim())
        .filter(Boolean),
    ),
  );

  const profChunks: string[][] = [];
  for (let i = 0; i < neededProfileIds.length; i += 80) {
    profChunks.push(neededProfileIds.slice(i, i + 80));
  }
  const compChunks: string[][] = [];
  for (let i = 0; i < neededCompIds.length; i += 80) {
    compChunks.push(neededCompIds.slice(i, i + 80));
  }

  const [profResults, compResults] = await Promise.all([
    Promise.all(
      profChunks.map((chunk) =>
        appDb.all<{
          id: string;
          full_name?: string;
          register_number?: string;
          email?: string;
          department?: string;
          year_of_study?: string;
          batch_id?: string | null;
          batch_name?: string | null;
          phone?: string;
          roll_number?: string;
          institution?: string;
          role?: string;
          faculty_id?: string | null;
        }>(
          `SELECT id, full_name, register_number, email, department, year_of_study, batch_id, batch_name, phone, roll_number, institution, role, faculty_id FROM profiles WHERE id IN (${chunk.map(() => "?").join(",")})`,
          chunk,
        ),
      ),
    ),
    Promise.all(
      compChunks.map((chunk) =>
        appDb.all<{ id: string; sku?: string; name?: string; category?: string; image_url?: string; available_stock?: number }>(
          `SELECT * FROM components WHERE id IN (${chunk.map(() => "?").join(",")})`,
          chunk,
        ),
      ),
    ),
  ]);
  const profMap = new Map(profResults.flat().map((p) => [p.id, p]));
  const compMap = new Map(compResults.flat().map((c) => [c.id, c]));

  const riByReq = new Map<string, Record<string, unknown>[]>();
  const rrByReq = new Map<string, Record<string, unknown>[]>();
  const rriByRet = new Map<string, Record<string, unknown>[]>();
  const pendByItem = new Map<string, number>();
  const rrStatus = new Map(rrRows.map((rr) => [String(rr.id), String(rr.status || "").toLowerCase()]));
  for (const rri of rriRows) {
    const retId = String(rri.return_request_id || "");
    const c = compMap.get(String(rri.component_id || ""));
    const enrichedRri = {
      ...rri,
      component_sku: c?.sku ?? null,
      component_name: c?.name ?? "Component",
      component_category: c?.category ?? "Lab Hardware",
      component_image: c?.image_url ?? null,
    };
    const arr = rriByRet.get(retId) ?? [];
    arr.push(enrichedRri);
    rriByRet.set(retId, arr);
    if (rrStatus.get(retId) === "pending") {
      const riKey = String(rri.request_item_id || "");
      pendByItem.set(riKey, (pendByItem.get(riKey) ?? 0) + Number(rri.return_qty ?? 0));
    }
  }
  for (const rr of rrRows) {
    const origId = String(rr.original_request_id || "");
    const rev = profMap.get(String(rr.reviewed_by || ""));
    const arr = rrByReq.get(origId) ?? [];
    arr.push({
      ...rr,
      reviewed_by_name: rev?.full_name ?? null,
      reviewed_by_role: rev?.role ?? null,
      reviewed_by_faculty_id: (rev as { faculty_id?: string } | undefined)?.faculty_id ?? rev?.id ?? (rr.reviewed_by ? String(rr.reviewed_by) : null),
      reviewed_by_email: rev?.email ?? null,
      items: rriByRet.get(String(rr.id)) ?? [],
    });
    rrByReq.set(origId, arr);
  }
  for (const ri of riRows) {
    const rid = String(ri.request_id || "");
    const c = compMap.get(String(ri.component_id || ""));
    const appQty = Number(ri.approved_qty ?? 0);
    const retQty = Number(ri.returned_qty ?? 0);
    const arr = riByReq.get(rid) ?? [];
    arr.push({
      ...ri,
      component_sku: c?.sku ?? null,
      component_name: c?.name ?? "Component",
      component_category: c?.category ?? "Lab Hardware",
      component_image: c?.image_url ?? null,
      available_stock: Number(c?.available_stock ?? 0),
      pending_return_qty: pendByItem.get(String(ri.id)) ?? 0,
      outstanding_qty: Math.max(0, appQty - retQty),
    });
    riByReq.set(rid, arr);
  }

  return rows.map((r) => {
    const rid = String(r.id || "");
    const stu = profMap.get(String(r.student_id || ""));
    const app = profMap.get(String(r.approved_by_id || r.reviewed_by || ""));
    const retApp = profMap.get(String(r.return_reviewed_by || ""));
    const comp = compMap.get(String(r.component_id || ""));
    const items = riByReq.get(rid) ?? (
      r.component_id
        ? [{
            id: `ri_${rid}`,
            request_id: rid,
            component_id: r.component_id,
            component_sku: comp?.sku ?? null,
            component_name: comp?.name ?? "Component",
            component_category: comp?.category ?? "Lab Hardware",
            component_image: comp?.image_url ?? null,
            available_stock: Number(comp?.available_stock ?? 0),
            requested_qty: Number(r.quantity ?? 0),
            approved_qty: ["pending", "rejected"].includes(String(r.status || "").toLowerCase()) ? 0 : Number(r.quantity ?? 0),
            returned_qty: String(r.status || "").toLowerCase() === "returned" ? Number(r.quantity ?? 0) : 0,
            pending_return_qty: 0,
            outstanding_qty: String(r.status || "").toLowerCase() === "returned" ? 0 : (["pending", "rejected"].includes(String(r.status || "").toLowerCase()) ? 0 : Number(r.quantity ?? 0)),
            status: String(r.status || "pending"),
          }]
        : []
    );
    const totalReqQty = items.reduce((acc, i) => acc + Number(i.requested_qty ?? 0), 0);
    const totalAppQty = items.reduce((acc, i) => acc + Number(i.approved_qty ?? 0), 0);
    const totalRetQty = items.reduce((acc, i) => acc + Number(i.returned_qty ?? 0), 0);
    const totalOutQty = items.reduce((acc, i) => acc + Number(i.outstanding_qty ?? 0), 0);
    const compDisplay = items.length > 1
      ? `${String(items[0].component_name || "Component")} (+${items.length - 1} more)`
      : (comp?.name ?? r.component_name ?? null);
    const rawNotes = String(r.notes ?? "");
    const rawPurpose = String(r.purpose ?? "");
    const dueMatch = (rawNotes || rawPurpose).match(/(?:^|\r?\n)\s*To Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
    const expectedReturnAt = (r.expected_return_at as string | null | undefined) || (dueMatch ? dueMatch[1] : null);
    return {
      ...r,
      expected_return_at: expectedReturnAt,
      student_name: stu?.full_name ?? r.student_name ?? null,
      student_register_no: stu?.register_number ?? r.student_register_no ?? null,
      student_email: stu?.email ?? r.student_email ?? null,
      student_department: stu?.department ?? r.student_department ?? null,
      student_year: stu?.year_of_study ?? r.student_year ?? null,
      student_batch_id: stu?.batch_id ?? r.student_batch_id ?? null,
      student_batch_name: stu?.batch_name ?? r.student_batch_name ?? null,
      student_phone: includePhone ? (stu?.phone ?? r.student_phone ?? null) : undefined,
      student_roll_no: stu?.roll_number ?? r.student_roll_no ?? null,
      student_institution: stu?.institution ?? r.student_institution ?? null,
      approver_name: (r.approved_by_name as string | null | undefined) || app?.full_name || (r.approver_name as string | null | undefined) || null,
      return_reviewed_by_name: retApp?.full_name ?? r.return_reviewed_by_name ?? null,
      return_reviewed_by_role: retApp?.role ?? null,
      return_reviewed_by_faculty_id: (retApp as { faculty_id?: string } | undefined)?.faculty_id ?? retApp?.id ?? (r.return_reviewed_by ? String(r.return_reviewed_by) : null),
      return_reviewed_by_email: retApp?.email ?? null,
      component_name: compDisplay,
      component_sku: comp?.sku ?? (items[0]?.component_sku as string | null) ?? (r.component_sku as string | null) ?? null,
      component_category: comp?.category ?? r.component_category ?? null,
      component_image: comp?.image_url ?? r.component_image ?? null,
      notes: r.notes ?? "",
      purpose: r.purpose || r.notes || "",
      reject_reason: r.reject_reason ?? "",
      rejection_reason: r.rejection_reason ?? r.reject_reason ?? "",
      approved_by_id: (r.approved_by_id as string | null | undefined) ?? (r.reviewed_by as string | null | undefined) ?? null,
      approved_by: (r.approved_by_id as string | null | undefined) ?? r.approved_by ?? r.reviewed_by ?? null,
      approved_at: (r.approved_at as string | null | undefined) ?? r.reviewed_at ?? null,
      approved_by_name: (r.approved_by_name as string | null | undefined) || app?.full_name || "",
      approved_by_email: (r.approved_by_email as string | null | undefined) || app?.email || null,
      approval_status:
        (r.approval_status as string | null | undefined) ||
        (String(r.status || "").toLowerCase() === "rejected"
          ? "Rejected"
          : String(r.status || "").toLowerCase() === "pending"
            ? "Pending"
            : "Approved"),
      approval_remarks: (r.approval_remarks as string | null | undefined) ?? (r.reject_reason as string | null | undefined) ?? "",
      items,
      return_history: rrByReq.get(rid) ?? [],
      total_items: items.length,
      is_multi_item: items.length > 1,
      total_requested_qty: totalReqQty,
      total_approved_qty: totalAppQty,
      total_returned_qty: totalRetQty,
      total_outstanding_qty: totalOutQty,
    };
  });
}
