import { authenticateRequest } from "./auth.ts";
import { sendTrackAEmail } from "./email.ts";
import {
  handleKvCleanupOrphans,
  handleKvDelete,
  handleKvDownload,
  handleKvUpload,
  KV_FREE_STORAGE_LIMIT_BYTES,
} from "./kv_storage.ts";
import { handlePlatformRoute, handleTenantAdminRoute } from "./routes_platform_and_tenant.ts";
import { handlePublicAuthRoute, handleWorkflowRoute, processPendingAccountDeletions } from "./routes_workflows.ts";
import {
  HttpError,
  TenantScopedDB,
  resolveTenantByHost,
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
  DEV_JWKS_JSON?: string;
  DEV_REVOKED_UIDS?: string;
}

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_UPLOAD_REQUEST_BYTES = 2 * 1024 * 1024 + 64 * 1024; // 2 MiB file + multipart boundary overhead
const rateBuckets = new Map<string, { count: number; expiresAt: number }>();

function checkRateLimit(request: Request, env: Env): { allowed: boolean; retryAfter: number } {
  const maxReq = Math.max(5, Number(env.RATE_LIMIT_MAX || "100"));
  const windowSec = 60;
  const now = Math.floor(Date.now() / 1000);
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets.entries()) {
      if (now >= v.expiresAt) rateBuckets.delete(k);
    }
  }
  const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-forwarded-for") || "local";
  const key = `${ip}:${new URL(request.url).pathname.split("/").slice(0, 3).join("/")}`;
  const cur = rateBuckets.get(key);
  if (!cur || now >= cur.expiresAt) {
    rateBuckets.set(key, { count: 1, expiresAt: now + windowSec });
    return { allowed: true, retryAfter: 0 };
  }
  cur.count += 1;
  if (cur.count > maxReq) {
    return { allowed: false, retryAfter: Math.max(1, cur.expiresAt - now) };
  }
  return { allowed: true, retryAfter: 0 };
}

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

function sanitizeText(val: unknown, maxLen = 200): string {
  return String(val ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/(?:javascript|vbscript|data:text\/html)\s*:/gi, "")
    .trim()
    .slice(0, maxLen);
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const cors = corsHeaders(request, env);
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: cors });
    }

    try {
      const rl = checkRateLimit(request, env);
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

      const verifiedHost = await verifyEdgeTenantSignature(request, env.DB, env);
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

      if (path.startsWith("/api/requests/verify/") && request.method === "GET") {
        const code = path.slice("/api/requests/verify/".length);
        const row = await tdb.first(
          "SELECT id, request_code, status, notes AS purpose, created_at FROM requests WHERE tenant_id = ? AND request_code = ? LIMIT 1",
          [tenantCtx.tenantId, code],
        );
        if (!row) throw new HttpError(404, "Receipt not found.");
        return jsonResponse({ verified: true, request: row }, 200, cors);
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
      // Note: /api/cron/check-reminders is intentionally a documented no-op (no reminder emails sent or jobs created).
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
        // Intentionally no-op: return 200 status without sending reminders or mutating DB state.
        return jsonResponse({ status: "ok", job: path, noop: true, ran_at: new Date().toISOString() }, 200, cors);
      }

      // Authenticated endpoints
      const user = await authenticateRequest(request, tenantCtx, tdb, env.DB, env);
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

      // Components
      if (path === "/api/components" && request.method === "GET") {
        const search = (url.searchParams.get("search") || "").trim();
        const rows = search
          ? await tdb.all(
              "SELECT id, tenant_id, name, category, total_stock, available_stock, location FROM components WHERE tenant_id = ? AND name LIKE ? ORDER BY name ASC",
              [tenantCtx.tenantId, `%${search}%`],
            )
          : await tdb.all(
              "SELECT id, tenant_id, name, category, total_stock, available_stock, location FROM components WHERE tenant_id = ? ORDER BY name ASC",
              [tenantCtx.tenantId],
            );
        return jsonResponse({ items: rows }, 200, cors);
      }

      if (path === "/api/components" && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const body = (await request.json()) as { name?: string; category?: string; total_stock?: number; location?: string };
        const name = sanitizeText(body.name, 120);
        const category = sanitizeText(body.category, 80);
        if (!name || !category) throw new HttpError(400, "name and category are required.");
        const stock = Math.max(0, Number(body.total_stock ?? 0));
        const id = `comp_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const now = new Date().toISOString();
        await tdb.run(
          "INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          [id, tenantCtx.tenantId, name, category, stock, stock, sanitizeText(body.location, 120), now, now],
        );
        await writeAuditLog(tdb, user.id, "component.create", "component", id);
        return jsonResponse({ id, tenant_id: tenantCtx.tenantId, name, category, total_stock: stock, available_stock: stock }, 201, cors);
      }

      if (path.startsWith("/api/components/") && request.method === "PUT") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const compId = path.slice("/api/components/".length);
        const body = (await request.json()) as { name?: string; available_stock?: number };
        const now = new Date().toISOString();
        const changes = await tdb.run(
          "UPDATE components SET name = COALESCE(?, name), available_stock = COALESCE(?, available_stock), updated_at = ? WHERE id = ? AND tenant_id = ?",
          [body.name ? sanitizeText(body.name, 120) : null, body.available_stock ?? null, now, compId, tenantCtx.tenantId],
        );
        if (changes === 0) throw new HttpError(404, "Component not found.");
        await writeAuditLog(tdb, user.id, "component.update", "component", compId);
        return jsonResponse({ id: compId, updated: true }, 200, cors);
      }

      if (path.startsWith("/api/components/") && request.method === "DELETE") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const compId = path.slice("/api/components/".length);
        const changes = await tdb.deleteById("components", compId);
        if (changes === 0) throw new HttpError(404, "Component not found.");
        await writeAuditLog(tdb, user.id, "component.delete", "component", compId);
        return jsonResponse({ id: compId, deleted: true }, 200, cors);
      }

      // Requests (IDOR protected)
      if (path === "/api/requests" && request.method === "GET") {
        const rows = isFacultyOrAdmin
          ? await tdb.listByTenant("requests")
          : await tdb.all("SELECT * FROM requests WHERE tenant_id = ? AND student_id = ? ORDER BY created_at DESC", [
              tenantCtx.tenantId,
              user.id,
            ]);
        return jsonResponse({ items: rows }, 200, cors);
      }

      if (path === "/api/requests/submit" && request.method === "POST") {
        const body = (await request.json()) as { purpose?: string; items?: Array<{ component_id?: string; quantity?: number }> };
        const items = Array.isArray(body.items) ? body.items : [];
        const firstCompId = String(items[0]?.component_id || "none");
        const firstQty = Math.max(1, Number(items[0]?.quantity ?? 1));
        const id = `req_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const code = `REQ-${Date.now().toString().slice(-6)}`;
        const now = new Date().toISOString();
        const purposeText = sanitizeText(body.purpose, 240);
        const notesValue = items.length > 1 ? JSON.stringify({ purpose: purposeText, items }) : purposeText;
        await tdb.run(
          "INSERT INTO requests (id, tenant_id, request_code, verification_token, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
          [id, tenantCtx.tenantId, code, crypto.randomUUID(), user.id, firstCompId, firstQty, notesValue, now, now],
        );
        await writeAuditLog(tdb, user.id, "request.submit", "request", id);
        return jsonResponse({ id, request_code: code, status: "pending" }, 201, cors);
      }

      if (path.startsWith("/api/requests/") && path.endsWith("/approve") && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const reqId = path.slice("/api/requests/".length, -"/approve".length);
        const changes = await tdb.run(
          "UPDATE requests SET status = 'approved', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND tenant_id = ?",
          [user.id, new Date().toISOString(), reqId, tenantCtx.tenantId],
        );
        if (changes === 0) throw new HttpError(404, "Request not found.");
        await writeAuditLog(tdb, user.id, "request.approve", "request", reqId);
        return jsonResponse({ id: reqId, status: "approved" }, 200, cors);
      }

      if (path.startsWith("/api/requests/") && path.endsWith("/reject") && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const reqId = path.slice("/api/requests/".length, -"/reject".length);
        const changes = await tdb.run(
          "UPDATE requests SET status = 'rejected', reviewed_by = ?, reviewed_at = ? WHERE id = ? AND tenant_id = ?",
          [user.id, new Date().toISOString(), reqId, tenantCtx.tenantId],
        );
        if (changes === 0) throw new HttpError(404, "Request not found.");
        await writeAuditLog(tdb, user.id, "request.reject", "request", reqId);
        return jsonResponse({ id: reqId, status: "rejected" }, 200, cors);
      }

      if (path.startsWith("/api/requests/") && request.method === "GET") {
        const reqId = path.slice("/api/requests/".length);
        const row = await tdb.getById<{ id: string; student_id: string }>("requests", reqId);
        if (!row) throw new HttpError(404, "Request not found.");
        if (!isFacultyOrAdmin && row.student_id !== user.id) {
          throw new HttpError(403, "Access denied to another user's request.");
        }
        return jsonResponse(row, 200, cors);
      }

      // Purchase Orders
      if (path === "/api/purchase-orders" && request.method === "GET") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const pos = await tdb.listByTenant("purchase_orders");
        return jsonResponse({ items: pos }, 200, cors);
      }

      if (path === "/api/purchase-orders" && request.method === "POST") {
        if (!isFacultyOrAdmin) throw new HttpError(403, "Faculty or admin privileges required.");
        const body = (await request.json()) as { po_number?: string; supplier_name?: string; total_amount?: number };
        const poNum = sanitizeText(body.po_number, 64);
        const supplier = sanitizeText(body.supplier_name, 120);
        if (!poNum || !supplier) throw new HttpError(400, "po_number and supplier_name are required.");
        const id = `po_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const now = new Date().toISOString();
        await tdb.run(
          "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, status, total_cost, purchased_by, purchased_by_name, purchased_at, created_at) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)",
          [id, tenantCtx.tenantId, poNum, supplier, Number(body.total_amount ?? 0), user.id, user.full_name, now, now],
        );
        await writeAuditLog(tdb, user.id, "po.create", "purchase_order", id);
        return jsonResponse({ id, po_number: poNum, status: "draft" }, 201, cors);
      }

      // Notifications & Audit Logs
      if (path === "/api/notifications" && request.method === "GET") {
        const rows = await tdb.all(
          "SELECT * FROM notifications WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT 50",
          [tenantCtx.tenantId, user.id],
        );
        return jsonResponse({ items: rows }, 200, cors);
      }

      if (path === "/api/activity-logs" && request.method === "GET") {
        if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
        const logs = await tdb.listByTenant("audit_logs", 100);
        return jsonResponse({ items: logs }, 200, cors);
      }

      // Admin Overview & CSV Export & Email
      if (path === "/api/admin/system-overview" && request.method === "GET") {
        if (!isAdmin) throw new HttpError(403, "Admin privileges required.");
        const comps = await tdb.listByTenant("components");
        const reqs = await tdb.listByTenant("requests");
        const profs = await tdb.listByTenant("profiles");
        return jsonResponse(
          { tenant: tenantCtx, counts: { components: comps.length, requests: reqs.length, profiles: profs.length } },
          200,
          cors,
        );
      }

      // Storage (Local Workers KV Adapter — Zero-Card POC; D1 authoritative metadata)
      if (path === "/api/storage/files" && request.method === "GET") {
        const rows = await tdb.all<{ size_bytes: number }>(
          "SELECT id, tenant_id, uploaded_by_uid, original_filename, mime_type, size_bytes, purpose, created_at FROM tenant_files WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100",
          [tenantCtx.tenantId],
        );
        const totalBytes = rows.reduce((acc, r) => acc + Number(r.size_bytes || 0), 0);
        return jsonResponse({ items: rows, total_bytes: totalBytes }, 200, cors);
      }

      if (path === "/api/storage/upload" && request.method === "POST") {
        const maxBytes = env.KV_STORAGE_LIMIT_BYTES ? Number(env.KV_STORAGE_LIMIT_BYTES) : KV_FREE_STORAGE_LIMIT_BYTES;
        const created = await handleKvUpload(request, user, tenantCtx, tdb, env.DB, env.FILES_KV, maxBytes);
        await writeAuditLog(tdb, user.id, "storage.upload", "tenant_file", String(created.id));
        return jsonResponse(created, 201, cors);
      }

      if (path.startsWith("/api/storage/files/") && request.method === "GET") {
        const fid = path.slice("/api/storage/files/".length);
        const downloaded = await handleKvDownload(fid, tenantCtx, tdb, env.FILES_KV);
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
      const wfRes = await handleWorkflowRoute(path, request.method, request, user, tenantCtx, tdb, env.DB, env as unknown as Record<string, string | undefined>, jsonWithCors);
      if (wfRes) return wfRes;

      const taRes = await handleTenantAdminRoute(path, request.method, request, user, tenantCtx, tdb, jsonWithCors);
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
  },
};
