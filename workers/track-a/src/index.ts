import { authenticateRequest } from "./auth.ts";
import { sendTrackAEmail } from "./email.ts";
import {
  enrichNotificationsWithMetadata,
  getStaffRecipientsForDepartment,
  getUserNotificationPrefs,
  listUserPushSubscriptions,
  notifyUsers,
  removeUserPushSubscription,
  saveUserNotificationPrefs,
  upsertUserPushSubscription,
} from "./notifications.ts";
import { getIstDateString, processComponentReturnReminders } from "./reminders.ts";
import {
  handleKvCleanupOrphans,
  handleKvDelete,
  handleKvDownload,
  handleKvUpload,
  KV_FREE_STORAGE_LIMIT_BYTES,
} from "./kv_storage.ts";
import {
  buildTimestampCursor,
  parseTimestampPagination,
} from "./pagination.ts";
import {
  checkAuthenticatedRateLimit,
  checkPreAuthRateLimit,
  recordAuthFailure,
} from "./rate_limit.ts";
import { handlePlatformRoute, handleTenantAdminRoute } from "./routes_platform_and_tenant.ts";
import { handlePublicAuthRoute, handleWorkflowRoute, processPendingAccountDeletions } from "./routes_workflows.ts";
import { buildStockEntryInsertStmt, ensureStockEntriesTable, handleStockEntriesRoute } from "./stock_entries.ts";
import {
  HttpError,
  TenantScopedDB,
  resolveTenantByHost,
  sanitizeText,
  verifyEdgeTenantSignature,
} from "./tenant.ts";

export interface Env {
  DB: D1Database;
  FILES_KV?: KVNamespace;
  ENVIRONMENT?: string;
  FIREBASE_PROJECT_ID?: string;
  FIREBASE_API_KEY?: string;
  FIREBASE_AUTH_DISABLED?: string;
  ALLOWED_ORIGINS?: string;
  EDGE_REQUIRE_SIGNATURE?: string;
  EDGE_TENANT_SIGNING_KEY?: string;
  EDGE_TENANT_SIGNING_KEY_PREV?: string;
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
        "Authorization,Content-Type,X-Tenant-Host,X-Tenant-Host-Ts,X-Tenant-Host-Nonce,X-Tenant-Host-Sig",
    };
  }
  return {};
}

async function writeAuditLog(
  tdb: TenantScopedDB,
  userId: string,
  action: string,
  entityType: string,
  entityId: string | null = null,
): Promise<void> {
  const id = `aud_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const now = new Date().toISOString();
  const details = JSON.stringify({ entity_type: entityType, entity_id: entityId });
  await tdb.run(
    "INSERT INTO audit_logs (id, tenant_id, user_id, action, details, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [id, tdb.tenantId, userId, action, details, now],
  );
}

const componentsActiveColumnEnsured = new WeakSet<object>();

async function ensureComponentsActiveColumn(db: D1Database): Promise<void> {
  if (!db || componentsActiveColumnEnsured.has(db)) return;
  try {
    const info = await db.prepare("PRAGMA table_info(components)").all<{ name?: string }>();
    const hasCol = (info.results || []).some((col) => String(col.name || "").toLowerCase() === "is_active");
    if (!hasCol) {
      await db.prepare("ALTER TABLE components ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1").run();
    }
    componentsActiveColumnEnsured.add(db);
  } catch {
    // Ignore concurrent duplicate column errors if two requests race during cold start
    componentsActiveColumnEnsured.add(db);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      const rl = checkPreAuthRateLimit(request, env);
      if (!rl.allowed) {
        return jsonResponse(
          { detail: "Too many requests. Please try again later." },
          429,
          { ...cors, "retry-after": String(rl.retryAfter) },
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

      let verifiedHost: string | null;
      try {
        verifiedHost = await verifyEdgeTenantSignature(request, env.DB, env);
      } catch (err) {
        if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
          recordAuthFailure(request, env);
        }
        throw err;
      }
      const tenantCtx = await resolveTenantByHost(env.DB, verifiedHost);
      const tdb = new TenantScopedDB(tenantCtx.tenantId, env.DB);

      // Unauthenticated tenant-scoped endpoints
      if (path === "/api/health" && request.method === "GET") {
        return jsonResponse(
          {
            status: "ok",
            healthy: true,
            runtime: "cloudflare-workers-ts",
            database_connected: true,
            tenant_id: tenantCtx.tenantId,
            r2_enabled: env.R2_ENABLED === "true",
          },
          200,
          cors,
        );
      }

      if (path === "/api/public/tenant-config" && request.method === "GET") {
        const settings = await tdb.first(
          "SELECT tenant_id, brand_name, primary_color, template_key FROM tenant_settings WHERE tenant_id = ? LIMIT 1",
          [tenantCtx.tenantId],
        );
        return jsonResponse({ tenant: tenantCtx, settings }, 200, cors);
      }

      if (path === "/api/public/website" && request.method === "GET") {
        const site = await tdb.first(
          "SELECT tenant_id, template_key, status, site_title, tagline, published_at FROM tenant_websites WHERE tenant_id = ? AND status = 'published' LIMIT 1",
          [tenantCtx.tenantId],
        );
        if (!site) throw new HttpError(404, "Published website not found.");
        return jsonResponse({ website: site }, 200, cors);
      }

      if (path === "/api/public/academic-options" && request.method === "GET") {
        try {
          const [depts, years, batches] = await Promise.all([
            tdb.all<{ id: string; name: string }>(
              "SELECT id, name FROM departments WHERE tenant_id = ? AND is_active = 1 ORDER BY name ASC",
              [tenantCtx.tenantId],
            ),
            tdb.all<{ id: string; name: string; display_order: number }>(
              "SELECT id, name, display_order FROM academic_years WHERE tenant_id = ? AND is_active = 1 ORDER BY display_order ASC, name ASC",
              [tenantCtx.tenantId],
            ),
            tdb
              .all<{
                id: string;
                start_year: number;
                end_year: number;
                name: string;
                department_id: string | null;
                department_name: string | null;
              }>(
                "SELECT id, start_year, end_year, name, department_id, department_name FROM batches WHERE tenant_id = ? AND is_active = 1 ORDER BY start_year DESC, end_year DESC, name ASC",
                [tenantCtx.tenantId],
              )
              .catch(() => []),
          ]);
          return jsonResponse(
            { departments: depts, academic_years: years, batches },
            200,
            {
              ...cors,
              "cache-control": "private, no-store",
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
          ? await authenticateRequest(request, tenantCtx, tdb, env.DB, env).catch(() => null)
          : null;
        const isCallerStaff = caller?.role === "faculty" || caller?.role === "admin";

        if (!isComponentVerifyRoute) {
          let row = await tdb.first<Record<string, unknown>>(
            "SELECT * FROM requests WHERE tenant_id = ? AND verification_token = ? LIMIT 1",
            [tenantCtx.tenantId, codeOrToken],
          );
          if (!row) {
            row = await tdb.first<Record<string, unknown>>(
              "SELECT * FROM requests WHERE tenant_id = ? AND request_code = ? LIMIT 1",
              [tenantCtx.tenantId, codeOrToken],
            );
          }
          if (row) {
            const [enriched] = await enrichRequestRowsForTenant(env.DB, tdb, tenantCtx.tenantId, [row]);
            const isCallerOwner = Boolean(caller && caller.id === enriched.student_id);
            const canViewPii = isCallerStaff || isCallerOwner;
            const payload = canViewPii
              ? enriched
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

        // Component QR lookup (by id or sku within active tenant, avoiding OR predicate for TenantScopedDB)
        await ensureComponentsActiveColumn(env.DB);
        let comp = await tdb.first<Record<string, unknown>>(
          "SELECT id, sku, name, category, description, total_stock, available_stock, borrowed_stock, cabinet, shelf, location, location_details, unit, image_url, is_active, created_at, updated_at FROM components WHERE tenant_id = ? AND id = ? LIMIT 1",
          [tenantCtx.tenantId, codeOrToken],
        );
        if (!comp) {
          comp = await tdb.first<Record<string, unknown>>(
            "SELECT id, sku, name, category, description, total_stock, available_stock, borrowed_stock, cabinet, shelf, location, location_details, unit, image_url, is_active, created_at, updated_at FROM components WHERE tenant_id = ? AND LOWER(COALESCE(sku, '')) = LOWER(?) LIMIT 1",
            [tenantCtx.tenantId, codeOrToken],
          );
        }
        if (!comp) {
          throw new HttpError(404, isComponentVerifyRoute ? "Component not found." : "Receipt or component not found.");
        }
        if (!isCallerStaff && Number(comp.is_active ?? 1) === 0) {
          throw new HttpError(403, "This component is currently disabled and unavailable.");
        }
        const outstandingMap = await computeTenantOutstandingByComponent(tdb, tenantCtx.tenantId);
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

      if (path.startsWith("/api/storage/public/") && request.method === "GET") {
        const fid = path.slice("/api/storage/public/".length).trim();
        if (!fid) throw new HttpError(404, "Public website asset not found.");
        if (!env.FILES_KV) throw new HttpError(503, "KV storage binding not configured.");
        const site = await tdb.first<{ status: string }>(
          "SELECT status FROM tenant_websites WHERE tenant_id = ? LIMIT 1",
          [tenantCtx.tenantId],
        );
        if (!site || site.status !== "published") {
          throw new HttpError(404, "Website asset not publicly available.");
        }
        const rec = await tdb.first<{
          id: string;
          storage_path: string;
          mime_type: string;
          original_filename: string;
        }>(
          "SELECT id, storage_path, mime_type, original_filename FROM tenant_files WHERE id = ? AND tenant_id = ? AND purpose IN ('website_logo', 'website_asset') AND mime_type IN ('image/png', 'image/jpeg', 'image/webp') LIMIT 1",
          [fid, tenantCtx.tenantId],
        );
        if (!rec) throw new HttpError(404, "Public website asset not found.");
        if (!rec.storage_path.startsWith(`${tenantCtx.tenantId}/`)) {
          throw new HttpError(403, "Storage namespace isolation violation.");
        }
        const data = await env.FILES_KV.get(rec.storage_path, "arrayBuffer");
        if (!data) throw new HttpError(404, "Stored file unavailable.");
        return new Response(data, {
          status: 200,
          headers: {
            "content-type": rec.mime_type,
            "content-disposition": `inline; filename="${rec.original_filename.replace(/"/g, "")}"`,
            "x-content-type-options": "nosniff",
            "cache-control": "public, max-age=3600",
            ...cors,
          },
        });
      }

      const jsonWithCors = (data: unknown, status = 200) => jsonResponse(data, status, cors);
      const pubAuthRes = await handlePublicAuthRoute(
        path,
        request.method,
        request,
        tenantCtx,
        tdb,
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
        user = await authenticateRequest(request, tenantCtx, tdb, env.DB, env, {
          allowUnprovisionedSync: path === "/api/profiles/sync" && request.method === "POST",
        });
      } catch (err) {
        if (err instanceof HttpError && (err.status === 401 || err.status === 403)) {
          recordAuthFailure(request, env);
        }
        throw err;
      }
      const authRl = await checkAuthenticatedRateLimit(request, tenantCtx.tenantId, user.id, env);
      if (!authRl.allowed) {
        return jsonResponse(
          { detail: "Too many requests. Please try again later." },
          429,
          { ...cors, "retry-after": String(authRl.retryAfter) },
        );
      }
      const isFacultyOrAdmin = user.role === "faculty" || user.role === "admin";
      const isAdmin = user.role === "admin";

      if (path === "/api/auth/me" && request.method === "GET") {
        return jsonResponse({ ...user, is_active: true, user, tenant: tenantCtx }, 200, cors);
      }

      // Profiles: GET /api/profiles returns the authenticated caller's own flat profile object
      // (matching backend/app/main.py & frontend AuthContext). List view is GET /api/admin/profiles.
      if (path === "/api/profiles" && request.method === "GET") {
        const self = await tdb.getById<Record<string, unknown>>("profiles", user.id);
        if (!self) {
          if (user.is_platform_admin) {
            return jsonResponse(
              {
                id: user.id,
                firebase_uid: user.firebase_uid,
                email: user.email,
                full_name: user.full_name,
                role: user.role,
                is_active: true,
                is_platform_admin: true,
                tenant_id: user.tenant_id,
              },
              200,
              cors,
            );
          }
          throw new HttpError(404, "Profile not found in inventory system");
        }
        return jsonResponse(
          {
            ...self,
            is_active: self.is_active === 1 || self.is_active === true,
            is_platform_admin: user.is_platform_admin,
          },
          200,
          cors,
        );
      }

      if (path.startsWith("/api/profiles/") && request.method === "GET") {
        const pid = path.slice("/api/profiles/".length);
        if (!isFacultyOrAdmin && pid !== user.id) {
          throw new HttpError(403, "Access denied to another user's profile.");
        }
        const row = await tdb.getById("profiles", pid);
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

      function composeComponentLocation(body: { location?: string; cabinet?: string; shelf?: string }, fallback = "Lab A, Shelf 1"): string {
        const rawLoc = typeof body.location === "string" ? body.location.trim() : "";
        if (rawLoc) return sanitizeText(rawLoc, 120);
        const cab = body.cabinet ? sanitizeText(body.cabinet, 60) : "";
        const shf = body.shelf ? sanitizeText(body.shelf, 60) : "";
        if (cab || shf) return [cab, shf].filter(Boolean).join(", ");
        return fallback;
      }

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
        return {
          ...row,
          total_stock: tot,
          available_stock: avail,
          borrowed_stock: outstanding,
          outstanding_stock: outstanding,
          sku: String(row.sku || `COMP-${compId.slice(0, 4).toUpperCase()}`),
          cabinet: loc.includes(",") ? parts[0].trim() : loc || "Lab A",
          shelf: loc.includes(",") ? parts.slice(1).join(",").trim() : "Shelf 1",
          unit: String(row.unit || "pcs"),
          unit_cost: Number(row.unit_cost ?? 0),
          is_active: row.is_active === undefined || row.is_active === null ? true : Boolean(Number(row.is_active)),
        };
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
        const pageParam = Number(url.searchParams.get("page"));
        if (Number.isInteger(pageParam) && pageParam >= 1) {
          const rawLimit = Number(url.searchParams.get("limit"));
          const pageLimit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
          const offset = (pageParam - 1) * pageLimit;
          const whereParts = ["tenant_id = ?"];
          if (activeSqlFilter) {
            whereParts.push(activeSqlFilter);
          }
          const params: unknown[] = [tenantCtx.tenantId];
          if (search) {
            whereParts.push("(LOWER(name) LIKE ? OR LOWER(category) LIKE ?)");
            params.push(`%${search.toLowerCase()}%`, `%${search.toLowerCase()}%`);
          }
          if (category && category.toLowerCase() !== "all") {
            whereParts.push("LOWER(category) = ?");
            params.push(category.toLowerCase());
          }
          const [countRow, pageRows, outstandingMap] = await Promise.all([
            tdb.first<{ total: number }>(
              `SELECT COUNT(*) AS total FROM components WHERE ${whereParts.join(" AND ")}`,
              params,
            ),
            tdb.all<Record<string, unknown>>(
              `SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE ${whereParts.join(" AND ")} ORDER BY LOWER(TRIM(name)) ASC, id ASC LIMIT ? OFFSET ?`,
              [...params, pageLimit, offset],
            ),
            computeTenantOutstandingByComponent(tdb, tenantCtx.tenantId),
          ]);
          const total = Number(countRow?.total ?? pageRows.length);
          const totalPages = Math.max(1, Math.ceil(total / pageLimit));
          return jsonResponse(
            {
              items: pageRows.map((r) => formatComponentRow(r, outstandingMap)),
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
            tenantCtx.tenantId,
            `components:${search.toLowerCase()}`,
            env,
            200,
            500,
          );
          const whereParts = ["tenant_id = ?"];
          if (activeSqlFilter) {
            whereParts.push(activeSqlFilter);
          }
          const params: unknown[] = [tenantCtx.tenantId];
          if (search) {
            whereParts.push("name LIKE ?");
            params.push(`%${search}%`);
          }
          if (cursor) {
            whereParts.push("(COALESCE(created_at, ''), id) < (?, ?)");
            params.push(cursor.ts, cursor.id);
          }
          const [fetched, outstandingMap] = await Promise.all([
            tdb.all<Record<string, unknown>>(
              `SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE ${whereParts.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ?`,
              [...params, limit + 1],
            ),
            computeTenantOutstandingByComponent(tdb, tenantCtx.tenantId),
          ]);
          const hasMore = fetched.length > limit;
          const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
          const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
          const nextCursor =
            hasMore && lastRow
              ? await buildTimestampCursor(
                  tenantCtx.tenantId,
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

        const activeClause = activeSqlFilter ? ` AND ${activeSqlFilter}` : "";
        const [rows, outstandingMap] = await Promise.all([
          search
            ? tdb.all<Record<string, unknown>>(
                `SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE tenant_id = ?${activeClause} AND name LIKE ? ORDER BY LOWER(TRIM(name)) ASC, id ASC`,
                [tenantCtx.tenantId, `%${search}%`],
              )
            : tdb.all<Record<string, unknown>>(
                `SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE tenant_id = ?${activeClause} ORDER BY LOWER(TRIM(name)) ASC, id ASC`,
                [tenantCtx.tenantId],
              ),
          computeTenantOutstandingByComponent(tdb, tenantCtx.tenantId),
        ]);
        return jsonResponse({ items: rows.map((r) => formatComponentRow(r, outstandingMap)) }, 200, cors);
      }

      if (path === "/api/components" && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        await ensureComponentsActiveColumn(env.DB);
        const body = (await request.json()) as {
          name?: string;
          category?: string;
          description?: string;
          total_stock?: number;
          available_stock?: number;
          location?: string;
          cabinet?: string;
          shelf?: string;
          unit?: string;
          image_url?: string;
          is_active?: boolean | number;
        };
        const name = sanitizeText(body.name, 120);
        const category = sanitizeText(body.category || "General", 80);
        if (!name || !category) throw new HttpError(400, "name and category are required.");
        const dup = await tdb.first<{ id: string }>(
          "SELECT id FROM components WHERE LOWER(name) = LOWER(?) AND tenant_id = ? LIMIT 1",
          [name, tenantCtx.tenantId],
        );
        if (dup) throw new HttpError(400, "A component with this name already exists.");
        const stock = Number(body.total_stock ?? 0);
        const avail = body.available_stock !== undefined ? Number(body.available_stock) : stock;
        if (!Number.isInteger(stock) || !Number.isInteger(avail) || stock < 0 || avail < 0) {
          throw new HttpError(400, "Stock values must be non-negative integers.");
        }
        if (avail > stock) throw new HttpError(400, "Available stock cannot exceed total stock.");
        const description = sanitizeText(body.description, 1000);
        const location = composeComponentLocation(body);
        const unit = sanitizeText(body.unit || "pcs", 40) || "pcs";
        const imageUrl = sanitizeImageUrl(body.image_url);
        const isActive = body.is_active === false || body.is_active === 0 ? 0 : 1;
        const id = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const now = new Date().toISOString();
        await ensureStockEntriesTable(env.DB);
        const compInsert = {
          sql: "INSERT INTO components (id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          params: [id, tenantCtx.tenantId, name, category, description, stock, avail, location, imageUrl, unit, isActive, now, now],
        };
        if (stock > 0) {
          const se = buildStockEntryInsertStmt({
            tenantId: tenantCtx.tenantId,
            componentId: id,
            componentName: name,
            componentCategory: category,
            componentImageUrl: imageUrl,
            entryType: "manual",
            quantityEntered: stock,
            previousStock: 0,
            updatedStock: stock,
            enteredBy: user.id,
            enteredByName: user.full_name,
            enteredByRole: user.role,
            itemStatus: "created",
            location,
            cabinet: body.cabinet,
            shelf: body.shelf,
            remarks: "Initial manual component entry",
            createdAt: now,
          });
          await tdb.batch([compInsert, { sql: se.sql, params: se.params }]);
        } else {
          await tdb.run(compInsert.sql, compInsert.params);
        }
        await writeAuditLog(tdb, user.id, "component.create", "component", id);
        return jsonResponse(
          formatComponentRow({
            id,
            tenant_id: tenantCtx.tenantId,
            name,
            category,
            description,
            total_stock: stock,
            available_stock: avail,
            location,
            image_url: imageUrl,
            unit,
            is_active: isActive,
            created_at: now,
            updated_at: now,
          }),
          201,
          cors,
        );
      }

      if (path.startsWith("/api/components/") && !path.startsWith("/api/components/verify/") && request.method === "GET") {
        await ensureComponentsActiveColumn(env.DB);
        const compId = path.slice("/api/components/".length).trim();
        const comp = await tdb.first<Record<string, unknown>>(
          "SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE id = ? AND tenant_id = ?",
          [compId, tenantCtx.tenantId],
        );
        if (!comp) throw new HttpError(404, "Component not found.");
        if (!isFacultyOrAdmin && Number(comp.is_active ?? 1) === 0) {
          throw new HttpError(403, "This component is currently disabled and unavailable.");
        }
        const outstandingMap = await computeTenantOutstandingByComponent(tdb, tenantCtx.tenantId);
        return jsonResponse(formatComponentRow(comp, outstandingMap), 200, cors);
      }

      if (path.startsWith("/api/components/") && path.endsWith("/status") && request.method === "PATCH") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        await ensureComponentsActiveColumn(env.DB);
        const compId = path.slice("/api/components/".length, -"/status".length).trim();
        if (!compId) throw new HttpError(400, "Component id is required.");
        const existingComp = await tdb.first<Record<string, unknown>>(
          "SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE id = ? AND tenant_id = ?",
          [compId, tenantCtx.tenantId],
        );
        if (!existingComp) throw new HttpError(404, "Component not found.");

        const body = (await request.json()) as { is_active?: boolean | number };
        if (body.is_active === undefined || (typeof body.is_active !== "boolean" && body.is_active !== 0 && body.is_active !== 1)) {
          throw new HttpError(400, "is_active boolean is required.");
        }
        const nextActive = body.is_active === true || body.is_active === 1 ? 1 : 0;
        const now = new Date().toISOString();
        await tdb.run(
          "UPDATE components SET is_active = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
          [nextActive, now, compId, tenantCtx.tenantId],
        );
        await writeAuditLog(tdb, user.id, nextActive === 1 ? "component.enable" : "component.disable", "component", compId);
        const [updated, outstandingMap] = await Promise.all([
          tdb.first<Record<string, unknown>>(
            "SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE id = ? AND tenant_id = ?",
            [compId, tenantCtx.tenantId],
          ),
          computeTenantOutstandingByComponent(tdb, tenantCtx.tenantId),
        ]);
        return jsonResponse({ ...formatComponentRow(updated ?? { id: compId, is_active: nextActive }, outstandingMap), updated: true }, 200, cors);
      }

      if (path.startsWith("/api/components/") && request.method === "PUT") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        await ensureComponentsActiveColumn(env.DB);
        const compId = path.slice("/api/components/".length);
        const existingComp = await tdb.first<Record<string, unknown>>(
          "SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE id = ? AND tenant_id = ?",
          [compId, tenantCtx.tenantId],
        );
        if (!existingComp) throw new HttpError(404, "Component not found.");

        const body = (await request.json()) as {
          name?: string;
          category?: string;
          description?: string;
          total_stock?: number;
          available_stock?: number;
          stock_delta?: number;
          location?: string;
          cabinet?: string;
          shelf?: string;
          unit?: string;
          image_url?: string | null;
          is_active?: boolean | number;
        };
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
        const nextName = body.name !== undefined ? sanitizeText(body.name, 120) : String(existingComp.name ?? "");
        if (!nextName) throw new HttpError(400, "Component name cannot be empty.");
        if (nextName.toLowerCase() !== String(existingComp.name ?? "").toLowerCase()) {
          const dupComp = await tdb.first<{ id: string }>(
            "SELECT id FROM components WHERE LOWER(name) = LOWER(?) AND tenant_id = ? AND id != ? LIMIT 1",
            [nextName, tenantCtx.tenantId, compId],
          );
          if (dupComp) throw new HttpError(400, "A component with this name already exists.");
        }
        const nextCat = body.category !== undefined ? sanitizeText(body.category, 80) : String(existingComp.category ?? "General");
        const nextDesc = body.description !== undefined ? sanitizeText(body.description, 1000) : String(existingComp.description ?? "");
        const nextLoc = composeComponentLocation(body, String(existingComp.location ?? "Lab A, Shelf 1"));
        const nextUnit = body.unit !== undefined ? sanitizeText(body.unit, 40) || "pcs" : String(existingComp.unit ?? "pcs");
        const nextActive =
          body.is_active !== undefined
            ? (body.is_active === true || body.is_active === 1 ? 1 : 0)
            : Number(existingComp.is_active ?? 1);
        const now = new Date().toISOString();
        const stockAdded = nextTot - curTot;
        const updateStmt = stockDelta !== null
          ? {
              sql: `UPDATE components SET
                name = ?, category = ?, description = ?, total_stock = total_stock + ?, available_stock = available_stock + ?,
                location = ?, image_url = ?, unit = ?, is_active = ?, updated_at = ?
              WHERE id = ? AND tenant_id = ? AND total_stock + ? >= 0 AND available_stock + ? >= 0`,
              params: [nextName, nextCat, nextDesc, stockDelta, stockDelta, nextLoc, imageUrlParam, nextUnit, nextActive, now, compId, tenantCtx.tenantId, stockDelta, stockDelta],
            }
          : {
              sql: `UPDATE components SET
                name = ?, category = ?, description = ?, total_stock = ?, available_stock = ?,
                location = ?, image_url = ?, unit = ?, is_active = ?, updated_at = ?
              WHERE id = ? AND tenant_id = ?`,
              params: [nextName, nextCat, nextDesc, nextTot, nextAvail, nextLoc, imageUrlParam, nextUnit, nextActive, now, compId, tenantCtx.tenantId],
            };

        if (stockAdded > 0) {
          await ensureStockEntriesTable(env.DB);
          const se = buildStockEntryInsertStmt({
            tenantId: tenantCtx.tenantId,
            componentId: compId,
            componentName: nextName,
            componentCode: String(existingComp.sku || `COMP-${compId.slice(0, 4).toUpperCase()}`),
            componentCategory: nextCat,
            componentImageUrl: imageUrlParam,
            entryType: "manual",
            quantityEntered: stockAdded,
            previousStock: curTot,
            updatedStock: nextTot,
            enteredBy: user.id,
            enteredByName: user.full_name,
            enteredByRole: user.role,
            itemStatus: "updated",
            location: nextLoc,
            cabinet: body.cabinet,
            shelf: body.shelf,
            remarks: stockDelta !== null ? "Manual stock restock" : "Manual stock increase",
            createdAt: now,
          });
          await tdb.batch([updateStmt, { sql: se.sql, params: se.params }]);
        } else {
          const changes = await tdb.run(updateStmt.sql, updateStmt.params);
          if (changes === 0) throw new HttpError(400, "Component update rejected due to concurrent stock change.");
        }
        await writeAuditLog(tdb, user.id, "component.update", "component", compId);
        const updated = await tdb.first<Record<string, unknown>>(
          "SELECT id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, is_active, created_at, updated_at FROM components WHERE id = ? AND tenant_id = ?",
          [compId, tenantCtx.tenantId],
        );
        return jsonResponse({ ...formatComponentRow(updated ?? { id: compId }), updated: true }, 200, cors);
      }

      if (path.startsWith("/api/components/") && request.method === "DELETE") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const compId = path.slice("/api/components/".length);
        const activeReq = await tdb.first<{ id: string }>(
          "SELECT id FROM requests WHERE component_id = ? AND tenant_id = ? AND status NOT IN ('returned', 'rejected') LIMIT 1",
          [compId, tenantCtx.tenantId],
        );
        if (activeReq) {
          throw new HttpError(400, "Cannot delete component: Component is referenced by active or pending borrow requests.");
        }
        const linkedItem = await tdb.first<{ id: string }>(
          "SELECT id FROM request_items WHERE component_id = ? AND tenant_id = ? LIMIT 1",
          [compId, tenantCtx.tenantId],
        );
        const linkedReq = await tdb.first<{ id: string }>(
          "SELECT id FROM requests WHERE component_id = ? AND tenant_id = ? LIMIT 1",
          [compId, tenantCtx.tenantId],
        );
        const linkedRet = await tdb.first<{ id: string }>(
          "SELECT id FROM return_request_items WHERE component_id = ? AND tenant_id = ? LIMIT 1",
          [compId, tenantCtx.tenantId],
        );
        if (linkedItem || linkedReq || linkedRet) {
          throw new HttpError(400, "Cannot delete component: Component has historical borrow or return transaction records.");
        }
        const linkedPo = await tdb.first<{ id: string }>(
          "SELECT id FROM purchase_orders WHERE component_id = ? AND tenant_id = ? LIMIT 1",
          [compId, tenantCtx.tenantId],
        );
        if (linkedPo) {
          throw new HttpError(400, "Cannot delete component: Component is referenced by purchase order history.");
        }
        const changes = await tdb.deleteById("components", compId);
        if (changes === 0) throw new HttpError(404, "Component not found.");
        await writeAuditLog(tdb, user.id, "component.delete", "component", compId);
        return jsonResponse({ id: compId, deleted: true }, 200, cors);
      }

      // Requests (IDOR protected)
      const enrichRequestRows = (rows: Record<string, unknown>[]) =>
        enrichRequestRowsForTenant(env.DB, tdb, tenantCtx.tenantId, rows);

      if (path === "/api/requests" && request.method === "GET") {
        const pageParam = Number(url.searchParams.get("page"));
        if (Number.isInteger(pageParam) && pageParam >= 1) {
          const rawLimit = Number(url.searchParams.get("limit"));
          const pageLimit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
          const offset = (pageParam - 1) * pageLimit;
          const statusParam = (url.searchParams.get("status") || "").trim().toLowerCase();
          const whereParts: string[] = [isFacultyOrAdmin ? "tenant_id = ?" : "tenant_id = ? AND student_id = ?"];
          const baseParams: unknown[] = isFacultyOrAdmin ? [tenantCtx.tenantId] : [tenantCtx.tenantId, user.id];
          if (statusParam && statusParam !== "all") {
            whereParts.push("LOWER(COALESCE(status, 'pending')) = ?");
            baseParams.push(statusParam);
          }
          const [countRow, pageRows] = await Promise.all([
            tdb.first<{ total: number }>(
              `SELECT COUNT(*) AS total FROM requests WHERE ${whereParts.join(" AND ")}`,
              baseParams,
            ),
            tdb.all<Record<string, unknown>>(
              `SELECT * FROM requests WHERE ${whereParts.join(" AND ")} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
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
          tenantCtx.tenantId,
          isFacultyOrAdmin ? "requests:all" : `requests:stu:${user.id}`,
          env,
          200,
          500,
        );
        const whereSql = isFacultyOrAdmin
          ? "tenant_id = ?"
          : "tenant_id = ? AND student_id = ?";
        const baseParams: unknown[] = isFacultyOrAdmin
          ? [tenantCtx.tenantId]
          : [tenantCtx.tenantId, user.id];
        const cursorSql = cursor
          ? " AND (COALESCE(created_at, ''), id) < (?, ?)"
          : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await tdb.all<Record<string, unknown>>(
          `SELECT * FROM requests WHERE ${whereSql}${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [...baseParams, ...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                tenantCtx.tenantId,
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
        const body = (await request.json()) as {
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
          const comp = await tdb.getById<{ id: string; name?: string; available_stock?: number; is_active?: number }>("components", cid);
          if (!comp) throw new HttpError(400, "Component not found in this tenant.");
          if (Number(comp.is_active ?? 1) === 0) {
            throw new HttpError(400, `${comp.name || cid} is currently disabled and cannot be requested.`);
          }
          const need = merged.get(cid) ?? 0;
          if (Number(comp.available_stock ?? 0) < need) {
            throw new HttpError(400, `Insufficient stock for ${comp.name || cid}.`);
          }
        }

        const id = `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const code = `REQ-${Date.now().toString().slice(-6)}`;
        const now = new Date().toISOString();
        const rawNotes = body.notes !== undefined ? body.notes : body.purpose;
        const notesText = sanitizeText(rawNotes, 4000);
        const primaryCid = orderedCids[0];
        const totalQty = Array.from(merged.values()).reduce((a, b) => a + b, 0);

        const stmts: Array<{ sql: string; params: unknown[] }> = [
          {
            sql: "INSERT INTO requests (id, tenant_id, request_code, verification_token, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
            params: [id, tenantCtx.tenantId, code, crypto.randomUUID(), user.id, primaryCid, totalQty, notesText, now, now],
          },
        ];
        const createdItems: Array<Record<string, unknown>> = [];
        for (const cid of orderedCids) {
          const riId = `ri_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
          const qty = merged.get(cid) ?? 1;
          stmts.push({
            sql: "INSERT INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, remarks, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, 0, 'pending', '', ?, ?)",
            params: [riId, tenantCtx.tenantId, id, cid, qty, now, now],
          });
          createdItems.push({ id: riId, request_id: id, component_id: cid, requested_qty: qty, status: "pending" });
        }
        await tdb.batch(stmts);
        await writeAuditLog(tdb, user.id, "request.submit", "request", id);

        const stuProf = await tdb
          .getById<{ full_name?: string; department?: string }>("profiles", user.id)
          .catch(() => null);
        const staffRecipients = await getStaffRecipientsForDepartment(tdb, tenantCtx.tenantId, stuProf?.department);
        await notifyUsers({
          tdb,
          env,
          tenantId: tenantCtx.tenantId,
          recipients: [{ userId: user.id, link: `/student/requests?requestId=${encodeURIComponent(id)}` }],
          title: "Request Submitted",
          message: `Your component request ${code} has been submitted successfully.`,
          type: "info",
          eventType: "request_submitted",
          category: "request",
          defaultLink: `/student/requests?requestId=${encodeURIComponent(id)}`,
          requestId: id,
          dedupKey: `req_submit:${id}`,
        });
        if (staffRecipients.length > 0) {
          await notifyUsers({
            tdb,
            env,
            tenantId: tenantCtx.tenantId,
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
          });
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
        const reqRow = await tdb.first<{ id: string; component_id: string; quantity: number; status: string }>(
          "SELECT id, component_id, quantity, status FROM requests WHERE id = ? AND tenant_id = ? LIMIT 1",
          [reqId, tenantCtx.tenantId],
        );
        if (!reqRow) throw new HttpError(404, "Request not found.");
        if ((reqRow.status || "").toLowerCase() !== "pending") {
          throw new HttpError(400, "Only pending requests can be approved.");
        }
        const nowIso = new Date().toISOString();
        const riRows = await tdb.all<{ id: string; component_id: string; requested_qty: number }>(
          "SELECT id, component_id, requested_qty FROM request_items WHERE request_id = ? AND tenant_id = ?",
          [reqId, tenantCtx.tenantId],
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
              const comp = await tdb.getById<{ available_stock: number; name?: string }>("components", ri.component_id);
              if (!comp || Number(comp.available_stock) < Number(ri.requested_qty)) {
                throw new HttpError(400, `Cannot approve ${comp?.name || ri.component_id}: stock depleted.`);
              }
              approvedItems.push({ id: ri.id, component_id: ri.component_id, requested_qty: Number(ri.requested_qty), remarks: sanitizeText(d?.remarks || remark, 300) });
            }
          }
          const nextParentStatus = approvedItems.length > 0 ? "approved" : "rejected";
          const stmts: Array<{ sql: string; params: unknown[] }> = [
            {
              sql: "UPDATE requests SET status = ?, reviewed_by = ?, reviewed_at = ?, reject_reason = ? WHERE id = ? AND tenant_id = ? AND status = 'pending'",
              params: [nextParentStatus, user.id, nowIso, remark, reqId, tenantCtx.tenantId],
            },
          ];
          for (const ai of approvedItems) {
            stmts.push(
              {
                sql: "UPDATE components SET available_stock = available_stock - ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND available_stock >= ?",
                params: [ai.requested_qty, nowIso, ai.component_id, tenantCtx.tenantId, ai.requested_qty],
              },
              {
                sql: "UPDATE request_items SET status = 'approved', approved_qty = ?, remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending'",
                params: [ai.requested_qty, ai.remarks, user.id, nowIso, nowIso, ai.id, tenantCtx.tenantId],
              },
            );
          }
          for (const rji of rejectedItems) {
            stmts.push({
              sql: "UPDATE request_items SET status = 'rejected', approved_qty = 0, remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending'",
              params: [rji.remarks, user.id, nowIso, nowIso, rji.id, tenantCtx.tenantId],
            });
          }
          const batchRes = await tdb.batch(stmts);
          if ((batchRes?.[0]?.meta?.changes ?? 0) === 0) {
            throw new HttpError(400, "Cannot approve: request already processed.");
          }
          await writeAuditLog(tdb, user.id, "request.approve", "request", reqId);

          const fullReq = await tdb
            .first<{ student_id: string; request_code?: string; notes?: string }>(
              "SELECT student_id, request_code, notes FROM requests WHERE id = ? AND tenant_id = ? LIMIT 1",
              [reqId, tenantCtx.tenantId],
            )
            .catch(() => null);
          if (fullReq?.student_id) {
            const reqCode = fullReq.request_code || reqId;
            const dueMatch = String(fullReq.notes || "").match(/(?:^|\r?\n)\s*To Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
            const dueText = dueMatch ? ` Due Date: ${dueMatch[1]}.` : "";
            const isPartialApp = rejectedItems.length > 0;
            await notifyUsers({
              tdb,
              env,
              tenantId: tenantCtx.tenantId,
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
            });
          }

          // Low-stock / out-of-stock alerts after stock decrement
          const affectedCids = Array.from(new Set(approvedItems.map((a) => a.component_id)));
          const todayIst = getIstDateString();
          const allStaff = await getStaffRecipientsForDepartment(tdb, tenantCtx.tenantId);
          for (const cid of affectedCids) {
            const comp = await tdb
              .getById<{ id: string; name?: string; available_stock?: number }>("components", cid)
              .catch(() => null);
            if (!comp) continue;
            const avail = Number(comp.available_stock ?? 0);
            if (avail <= 5 && allStaff.length > 0) {
              const isOut = avail <= 0;
              await notifyUsers({
                tdb,
                env,
                tenantId: tenantCtx.tenantId,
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
              });
            }
          }

          return jsonResponse({ id: reqId, status: nextParentStatus }, 200, cors);
        }

        const batchRes = await env.DB.batch([
          env.DB.prepare(
            `UPDATE requests
             SET status = 'approved', reviewed_by = ?, reviewed_at = ?, reject_reason = ?
             WHERE id = ? AND tenant_id = ? AND status = 'pending' AND (
               SELECT available_stock FROM components WHERE id = requests.component_id AND tenant_id = requests.tenant_id
             ) >= quantity`,
          ).bind(user.id, nowIso, remark, reqId, tenantCtx.tenantId),
          env.DB.prepare(
            `UPDATE components
             SET available_stock = available_stock - ?, updated_at = ?
             WHERE id = ? AND tenant_id = ? AND available_stock >= ? AND EXISTS (
               SELECT 1 FROM requests WHERE id = ? AND tenant_id = ? AND status = 'approved' AND reviewed_at = ?
             )`,
          ).bind(reqRow.quantity, nowIso, reqRow.component_id, tenantCtx.tenantId, reqRow.quantity, reqId, tenantCtx.tenantId, nowIso),
        ]);
        if ((batchRes?.[0]?.meta?.changes ?? 0) === 0) {
          throw new HttpError(400, "Cannot approve: stock depleted or request already processed.");
        }
        await writeAuditLog(tdb, user.id, "request.approve", "request", reqId);
        const fullSingleReq = await tdb
          .first<{ student_id: string; request_code?: string; notes?: string }>(
            "SELECT student_id, request_code, notes FROM requests WHERE id = ? AND tenant_id = ? LIMIT 1",
            [reqId, tenantCtx.tenantId],
          )
          .catch(() => null);
        if (fullSingleReq?.student_id) {
          const reqCode = fullSingleReq.request_code || reqId;
          const dueMatch = String(fullSingleReq.notes || "").match(/(?:^|\r?\n)\s*To Date:\s*(\d{4}-\d{2}-\d{2})\b/i);
          const dueText = dueMatch ? ` Due Date: ${dueMatch[1]}.` : "";
          await notifyUsers({
            tdb,
            env,
            tenantId: tenantCtx.tenantId,
            recipients: [{ userId: fullSingleReq.student_id, link: `/student/requests?requestId=${encodeURIComponent(reqId)}` }],
            title: "Request Approved",
            message: `Your request ${reqCode} has been approved.${dueText} Please check your request details.`,
            type: "success",
            eventType: "request_approved",
            category: "request",
            defaultLink: `/student/requests?requestId=${encodeURIComponent(reqId)}`,
            requestId: reqId,
            dedupKey: `req_approve:${reqId}`,
          });
        }
        return jsonResponse({ id: reqId, status: "approved" }, 200, cors);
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
        const changes = await tdb.run(
          "UPDATE requests SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending'",
          [reason, user.id, nowIso, reqId, tenantCtx.tenantId],
        );
        if (changes === 0) throw new HttpError(400, "Request not found or already processed.");
        await tdb.run(
          "UPDATE request_items SET status = 'rejected', approved_qty = 0, remarks = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE request_id = ? AND tenant_id = ? AND status = 'pending'",
          [reason, user.id, nowIso, nowIso, reqId, tenantCtx.tenantId],
        ).catch(() => 0);
        await writeAuditLog(tdb, user.id, "request.reject", "request", reqId);
        const rejReq = await tdb
          .first<{ student_id: string; request_code?: string }>(
            "SELECT student_id, request_code FROM requests WHERE id = ? AND tenant_id = ? LIMIT 1",
            [reqId, tenantCtx.tenantId],
          )
          .catch(() => null);
        if (rejReq?.student_id) {
          const reqCode = rejReq.request_code || reqId;
          await notifyUsers({
            tdb,
            env,
            tenantId: tenantCtx.tenantId,
            recipients: [{ userId: rejReq.student_id, link: `/student/requests?requestId=${encodeURIComponent(reqId)}` }],
            title: "Request Rejected",
            message: `Your request ${reqCode} has been rejected. Reason: ${reason || "Rejected by lab staff"}.`,
            type: "error",
            eventType: "request_rejected",
            category: "request",
            defaultLink: `/student/requests?requestId=${encodeURIComponent(reqId)}`,
            requestId: reqId,
            dedupKey: `req_reject:${reqId}`,
          });
        }
        return jsonResponse({ id: reqId, status: "rejected", reject_reason: reason, rejection_reason: reason }, 200, cors);
      }

      if (path.startsWith("/api/requests/") && request.method === "GET") {
        const reqId = path.slice("/api/requests/".length);
        const row = await tdb.getById<Record<string, unknown>>("requests", reqId);
        if (!row) throw new HttpError(404, "Request not found.");
        if (!isFacultyOrAdmin && row.student_id !== user.id) {
          throw new HttpError(403, "Access denied to another user's request.");
        }
        const [enriched] = await enrichRequestRows([row]);
        return jsonResponse(enriched, 200, cors);
      }

      // Purchase Orders
      if (path === "/api/purchase-orders" && request.method === "GET") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const pageParam = Number(url.searchParams.get("page"));
        if (Number.isInteger(pageParam) && pageParam >= 1) {
          const rawLimit = Number(url.searchParams.get("limit"));
          const pageLimit = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 100 ? rawLimit : 10;
          const offset = (pageParam - 1) * pageLimit;
          const [countRow, pageRows] = await Promise.all([
            tdb.first<{ total: number }>(
              "SELECT COUNT(*) AS total FROM purchase_orders WHERE tenant_id = ?",
              [tenantCtx.tenantId],
            ),
            tdb.all<Record<string, unknown>>(
              "SELECT * FROM purchase_orders WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",
              [tenantCtx.tenantId, pageLimit, offset],
            ),
          ]);
          const total = Number(countRow?.total ?? pageRows.length);
          const totalPages = Math.max(1, Math.ceil(total / pageLimit));
          return jsonResponse(
            {
              items: pageRows,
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
          tenantCtx.tenantId,
          "purchase_orders",
          env,
          200,
          500,
        );
        const cursorSql = cursor ? " AND (COALESCE(created_at, ''), id) < (?, ?)" : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await tdb.all<Record<string, unknown>>(
          `SELECT * FROM purchase_orders WHERE tenant_id = ?${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [tenantCtx.tenantId, ...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                tenantCtx.tenantId,
                "purchase_orders",
                String(lastRow.created_at ?? ""),
                String(lastRow.id ?? ""),
                env,
              )
            : null;
        return jsonResponse({ items: pageRows, next_cursor: nextCursor, nextCursor, has_more: hasMore, hasMore, limit }, 200, cors);
      }

      if (path === "/api/purchase-orders" && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const body = (await request.json()) as {
          po_number?: string;
          supplier_name?: string;
          component_id?: string;
          component_name?: string;
          component_category?: string;
          quantity?: number;
          unit_cost?: number;
          total_cost?: number;
          total_amount?: number;
          cabinet?: string;
          shelf?: string;
        };
        const supplier = sanitizeText(body.supplier_name, 120);
        const compName = sanitizeText(body.component_name, 120);
        if (!supplier || !compName) throw new HttpError(400, "supplier_name and component_name are required.");
        const quantity = Number(body.quantity ?? 1);
        const unitCost = Number(body.unit_cost ?? 0);
        if (!Number.isInteger(quantity) || quantity <= 0) throw new HttpError(400, "quantity must be a positive integer.");
        if (!Number.isFinite(unitCost) || unitCost < 0) throw new HttpError(400, "unit_cost cannot be negative.");

        const poNum = sanitizeText(body.po_number, 64) || `PO-${new Date().getUTCFullYear()}-${String(Date.now()).slice(-4)}`;
        const category = sanitizeText(body.component_category || "Electronics", 80) || "Electronics";
        const totalCost = Number.isFinite(Number(body.total_cost)) ? Number(body.total_cost) : quantity * unitCost;
        const loc = composeComponentLocation({ cabinet: body.cabinet, shelf: body.shelf });
        const now = new Date().toISOString();

        let targetCompId = sanitizeText(body.component_id || "", 80);
        let createComponent = false;
        let prevStock = 0;
        let compImgUrl = "";
        let compResolvedLoc = loc;
        let compResolvedCat = category;
        if (targetCompId) {
          const existing = await tdb.getById<{ id: string; total_stock?: number; image_url?: string; location?: string; category?: string }>("components", targetCompId);
          if (!existing) throw new HttpError(404, "Referenced component not found.");
          prevStock = Number(existing.total_stock ?? 0);
          compImgUrl = String(existing.image_url ?? "");
          compResolvedLoc = String(existing.location ?? loc);
          compResolvedCat = String(existing.category ?? category);
        } else {
          const byName = await tdb.first<{ id: string; total_stock?: number; image_url?: string; location?: string; category?: string }>(
            "SELECT id, total_stock, image_url, location, category FROM components WHERE LOWER(name) = LOWER(?) AND tenant_id = ? LIMIT 1",
            [compName, tenantCtx.tenantId],
          );
          if (byName) {
            targetCompId = byName.id;
            prevStock = Number(byName.total_stock ?? 0);
            compImgUrl = String(byName.image_url ?? "");
            compResolvedLoc = String(byName.location ?? loc);
            compResolvedCat = String(byName.category ?? category);
          } else {
            targetCompId = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
            createComponent = true;
          }
        }

        const id = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const compStmt = createComponent
          ? {
              sql: "INSERT INTO components (id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, unit, created_at, updated_at) VALUES (?, ?, ?, ?, '', ?, ?, ?, '', 'pcs', ?, ?)",
              params: [targetCompId, tenantCtx.tenantId, compName, category, quantity, quantity, loc, now, now],
            }
          : {
              sql: "UPDATE components SET total_stock = total_stock + ?, available_stock = available_stock + ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
              params: [quantity, quantity, now, targetCompId, tenantCtx.tenantId],
            };

        await ensureStockEntriesTable(env.DB);
        const se = buildStockEntryInsertStmt({
          tenantId: tenantCtx.tenantId,
          transactionId: `po:${poNum}`,
          componentId: targetCompId,
          componentName: compName,
          componentCategory: compResolvedCat,
          componentImageUrl: compImgUrl,
          entryType: "purchase",
          quantityEntered: quantity,
          previousStock: prevStock,
          updatedStock: prevStock + quantity,
          supplierName: supplier,
          purchaseOrderId: id,
          purchaseReference: poNum,
          invoiceNumber: poNum,
          purchaseDate: now,
          enteredBy: user.id,
          enteredByName: user.full_name,
          enteredByRole: user.role,
          unitCost,
          totalCost,
          location: compResolvedLoc,
          cabinet: body.cabinet,
          shelf: body.shelf,
          remarks: createComponent ? "Stock Purchase (New Component)" : "Stock Purchase",
          createdAt: now,
        });

        await tdb.batch([
          {
            sql: "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'delivered', ?, ?)",
            params: [id, tenantCtx.tenantId, poNum, supplier, targetCompId, compName, category, quantity, unitCost, totalCost, user.id, user.full_name, now, now],
          },
          compStmt,
          { sql: se.sql, params: se.params },
        ]);
        await writeAuditLog(tdb, user.id, "po.create", "purchase_order", id);
        const created = await tdb.getById<Record<string, unknown>>("purchase_orders", id);
        return jsonResponse(created ?? { id, po_number: poNum, component_id: targetCompId, status: "delivered" }, 201, cors);
      }

      const stockEntriesRes = await handleStockEntriesRoute({
        path,
        method: request.method,
        url,
        tdb,
        db: env.DB,
        tenantId: tenantCtx.tenantId,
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

      if (path === "/api/notifications/preferences" && request.method === "GET") {
        const prefs = await getUserNotificationPrefs(env, tenantCtx.tenantId, user.id);
        return jsonResponse(prefs, 200, cors);
      }

      if (path === "/api/notifications/preferences" && (request.method === "PUT" || request.method === "POST")) {
        const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
        const updated = await saveUserNotificationPrefs(env, tenantCtx.tenantId, user.id, body);
        return jsonResponse(updated, 200, cors);
      }

      if (path === "/api/notifications/push-subscriptions" && request.method === "GET") {
        const subs = await listUserPushSubscriptions(env, tenantCtx.tenantId, user.id);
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
        try {
          const parsedUrl = new URL(endpoint);
          if (parsedUrl.protocol !== "https:") throw new Error("HTTPS required");
        } catch {
          throw new HttpError(400, "Push subscription endpoint must be a valid HTTPS URL.");
        }
        const subs = await upsertUserPushSubscription(env, tenantCtx.tenantId, user.id, {
          endpoint,
          keys: { p256dh, auth },
          deviceLabel: sanitizeText(body.deviceLabel || "", 80) || undefined,
          userAgent: sanitizeText(request.headers.get("user-agent") || "", 160) || undefined,
        });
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
        const subs = await removeUserPushSubscription(env, tenantCtx.tenantId, user.id, target);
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
            ? "tenant_id = ? AND user_id = ? AND is_read = 0"
            : "tenant_id = ? AND user_id = ?";
          const [countRow, pageRows] = await Promise.all([
            tdb.first<{ total: number }>(
              `SELECT COUNT(*) AS total FROM notifications WHERE ${whereSql}`,
              [tenantCtx.tenantId, user.id],
            ),
            tdb.all<Record<string, unknown>>(
              `SELECT * FROM notifications WHERE ${whereSql} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
              [tenantCtx.tenantId, user.id, pageLimit, offset],
            ),
          ]);
          const enrichedRows = await enrichNotificationsWithMetadata(
            env,
            tenantCtx.tenantId,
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
          tenantCtx.tenantId,
          `notifications:${user.id}`,
          env,
          50,
          500,
        );
        const cursorSql = cursor
          ? " AND (COALESCE(created_at, ''), id) < (?, ?)"
          : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await tdb.all<Record<string, unknown>>(
          `SELECT * FROM notifications WHERE tenant_id = ? AND user_id = ?${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [tenantCtx.tenantId, user.id, ...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const enrichedRows = await enrichNotificationsWithMetadata(
          env,
          tenantCtx.tenantId,
          pageRows,
          user.role,
        );
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                tenantCtx.tenantId,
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
          tenantCtx.tenantId,
          "audit_logs",
          env,
          200,
          500,
        );
        const cursorSql = cursor ? " AND (COALESCE(created_at, ''), id) < (?, ?)" : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const fetched = await tdb.all<Record<string, unknown>>(
          `SELECT * FROM audit_logs WHERE tenant_id = ?${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
          [tenantCtx.tenantId, ...cursorParams, limit + 1],
        );
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                tenantCtx.tenantId,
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
          tdb.first<{ total: number }>("SELECT COUNT(*) AS total FROM components WHERE tenant_id = ?", [tenantCtx.tenantId]),
          tdb.first<{ total: number }>("SELECT COUNT(*) AS total FROM requests WHERE tenant_id = ?", [tenantCtx.tenantId]),
          tdb.first<{ total: number }>("SELECT COUNT(*) AS total FROM profiles WHERE tenant_id = ?", [tenantCtx.tenantId]),
        ]);
        return jsonResponse(
          {
            tenant: tenantCtx,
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

      // Storage (Local Workers KV Adapter — Zero-Card POC; D1 authoritative metadata)
      if (path === "/api/storage/files" && request.method === "GET") {
        const isStorageAdmin = user.role === "admin" || user.is_platform_admin;
        const scope = isStorageAdmin ? "storage:all" : `storage:usr:${user.id}`;
        const { limit, cursor } = await parseTimestampPagination(
          url,
          tenantCtx.tenantId,
          scope,
          env,
          100,
          500,
        );
        const whereSql = isStorageAdmin
          ? "tenant_id = ?"
          : "tenant_id = ? AND uploaded_by_uid IN (?, ?)";
        const baseParams: unknown[] = isStorageAdmin
          ? [tenantCtx.tenantId]
          : [tenantCtx.tenantId, user.firebase_uid, user.id];
        const cursorSql = cursor
          ? " AND (COALESCE(created_at, ''), id) < (?, ?)"
          : "";
        const cursorParams: unknown[] = cursor ? [cursor.ts, cursor.id] : [];
        const [sumRow, fetched] = await Promise.all([
          tdb.first<{ total_bytes: number }>(
            `SELECT COALESCE(SUM(size_bytes), 0) AS total_bytes FROM tenant_files WHERE ${whereSql}`,
            baseParams,
          ),
          tdb.all<Record<string, unknown>>(
            `SELECT id, tenant_id, uploaded_by_uid, original_filename, mime_type, size_bytes, purpose, created_at FROM tenant_files WHERE ${whereSql}${cursorSql} ORDER BY created_at DESC, id DESC LIMIT ?`,
            [...baseParams, ...cursorParams, limit + 1],
          ),
        ]);
        const hasMore = fetched.length > limit;
        const pageRows = hasMore ? fetched.slice(0, limit) : fetched;
        const lastRow = pageRows.length > 0 ? pageRows[pageRows.length - 1] : null;
        const nextCursor =
          hasMore && lastRow
            ? await buildTimestampCursor(
                tenantCtx.tenantId,
                scope,
                String(lastRow.created_at ?? ""),
                String(lastRow.id ?? ""),
                env,
              )
            : null;
        const totalBytes = Number(sumRow?.total_bytes ?? 0);
        return jsonResponse(
          {
            items: pageRows,
            total_bytes: totalBytes,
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

      if (path === "/api/storage/upload" && request.method === "POST") {
        const maxBytes = env.KV_STORAGE_LIMIT_BYTES ? Number(env.KV_STORAGE_LIMIT_BYTES) : KV_FREE_STORAGE_LIMIT_BYTES;
        const created = await handleKvUpload(request, user, tenantCtx, tdb, env.DB, env.FILES_KV, maxBytes);
        await writeAuditLog(tdb, user.id, "storage.upload", "tenant_file", String(created.id));
        return jsonResponse(created, 201, cors);
      }

      if (path.startsWith("/api/storage/files/") && request.method === "GET") {
        const fid = path.slice("/api/storage/files/".length);
        const downloaded = await handleKvDownload(fid, tenantCtx, tdb, env.FILES_KV, user);
        return new Response(downloaded.data, {
          status: 200,
          headers: {
            "content-type": downloaded.mimeType,
            "content-disposition": `attachment; filename="${downloaded.filename.replace(/"/g, "")}"`,
            "x-content-type-options": "nosniff",
            "cache-control": "no-store, no-cache, must-revalidate, private",
            ...cors,
          },
        });
      }

      if (path.startsWith("/api/storage/files/") && request.method === "DELETE") {
        const fid = path.slice("/api/storage/files/".length);
        const deleted = await handleKvDelete(fid, user, tenantCtx, tdb, env.FILES_KV);
        await writeAuditLog(tdb, user.id, "storage.delete", "tenant_file", fid);
        return jsonResponse(deleted, 200, cors);
      }

      if (path === "/api/storage/cleanup-orphans" && request.method === "POST") {
        const cleaned = await handleKvCleanupOrphans(user, tenantCtx, tdb, env.FILES_KV);
        await writeAuditLog(tdb, user.id, "storage.cleanup_orphans", "tenant_file", tenantCtx.tenantId);
        return jsonResponse(cleaned, 200, cors);
      }

      // Delegated workflow, tenant-admin, and platform routes
      const wfRes = await handleWorkflowRoute(path, request.method, request, user, tenantCtx, tdb, env.DB, env as unknown as Record<string, string | undefined>, jsonWithCors, cors);
      if (wfRes) return wfRes;

      const taRes = await handleTenantAdminRoute(path, request.method, request, user, tenantCtx, tdb, jsonWithCors, env as unknown as Record<string, string | undefined>);
      if (taRes) return taRes;

      const platRes = await handlePlatformRoute(path, request.method, request, url, user, env.DB, jsonWithCors);
      if (platRes) return platRes;

      throw new HttpError(404, "Route not found.");
    } catch (err) {
      if (err instanceof HttpError) {
        return jsonResponse({ detail: err.message }, err.status, cors);
      }
      return jsonResponse({ detail: "Internal server error." }, 500, cors);
    }
  },

  async scheduled(_event: ScheduledEvent, env: Env): Promise<void> {
    const nowSec = Math.floor(Date.now() / 1000);
    await env.DB.prepare("DELETE FROM edge_nonces WHERE expires_at < ?").bind(nowSec).run();
    await processPendingAccountDeletions(env.DB, env as unknown as Record<string, string | undefined>);
    await processComponentReturnReminders(env.DB, env);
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

async function computeTenantOutstandingByComponent(
  tdb: TenantScopedDB,
  tenantId: string,
): Promise<Map<string, number>> {
  const [reqRows, itemRows] = await Promise.all([
    tdb.all<{ id: string; component_id?: string; quantity?: number; status?: string; returned_at?: string | null }>(
      "SELECT id, component_id, quantity, status, returned_at FROM requests WHERE tenant_id = ?",
      [tenantId],
    ),
    tdb
      .all<{ request_id: string; component_id?: string; approved_qty?: number; returned_qty?: number; status?: string }>(
        "SELECT request_id, component_id, approved_qty, returned_qty, status FROM request_items WHERE tenant_id = ?",
        [tenantId],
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

async function enrichRequestRowsForTenant(
  db: D1Database,
  tdb: TenantScopedDB,
  tenantId: string,
  rows: Record<string, unknown>[],
): Promise<Record<string, unknown>[]> {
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
          tdb.all<Record<string, unknown>>(
            `SELECT * FROM request_items WHERE tenant_id = ? AND request_id IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at ASC`,
            [tenantId, ...chunk],
          ),
        ),
      ),
      Promise.all(
        reqChunks.map((chunk) =>
          tdb.all<Record<string, unknown>>(
            `SELECT * FROM return_requests WHERE tenant_id = ? AND original_request_id IN (${chunk.map(() => "?").join(",")}) ORDER BY submitted_at DESC`,
            [tenantId, ...chunk],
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
          tdb.all<Record<string, unknown>>(
            `SELECT * FROM return_request_items WHERE tenant_id = ? AND return_request_id IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at ASC`,
            [tenantId, ...chunk],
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
        tdb.all<{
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
        }>(
          `SELECT id, full_name, register_number, email, department, year_of_study, batch_id, batch_name, phone, roll_number, institution FROM profiles WHERE tenant_id = ? AND id IN (${chunk.map(() => "?").join(",")})`,
          [tenantId, ...chunk],
        ),
      ),
    ),
    Promise.all(
      compChunks.map((chunk) =>
        tdb.all<{ id: string; name?: string; category?: string; image_url?: string; available_stock?: number }>(
          `SELECT id, name, category, image_url, available_stock FROM components WHERE tenant_id = ? AND id IN (${chunk.map(() => "?").join(",")})`,
          [tenantId, ...chunk],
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
    const app = profMap.get(String(r.reviewed_by || ""));
    const retApp = profMap.get(String(r.return_reviewed_by || ""));
    const comp = compMap.get(String(r.component_id || ""));
    const items = riByReq.get(rid) ?? (
      r.component_id
        ? [{
            id: `ri_${rid}`,
            request_id: rid,
            component_id: r.component_id,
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
      student_phone: stu?.phone ?? r.student_phone ?? null,
      student_roll_no: stu?.roll_number ?? r.student_roll_no ?? null,
      student_institution: stu?.institution ?? r.student_institution ?? null,
      approver_name: app?.full_name ?? r.approver_name ?? null,
      return_reviewed_by_name: retApp?.full_name ?? r.return_reviewed_by_name ?? null,
      component_name: compDisplay,
      component_category: comp?.category ?? r.component_category ?? null,
      component_image: comp?.image_url ?? r.component_image ?? null,
      notes: r.notes ?? "",
      purpose: r.purpose || r.notes || "",
      reject_reason: r.reject_reason ?? "",
      rejection_reason: r.rejection_reason ?? r.reject_reason ?? "",
      approved_by: r.approved_by ?? r.reviewed_by ?? null,
      approved_at: r.approved_at ?? r.reviewed_at ?? null,
      approved_by_name: r.approved_by_name ?? app?.full_name ?? "",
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
