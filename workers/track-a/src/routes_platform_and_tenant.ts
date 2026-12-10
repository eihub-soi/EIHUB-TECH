import type { AuthenticatedUser } from "./auth.ts";
import { HttpError, type TenantContext, type TenantScopedDB } from "./tenant.ts";

function sanitizeText(val: unknown, maxLen = 200): string {
  return String(val ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/(?:javascript|vbscript|data:text\/html)\s*:/gi, "")
    .trim()
    .slice(0, maxLen);
}

export async function handlePlatformRoute(
  path: string,
  method: string,
  request: Request,
  url: URL,
  user: AuthenticatedUser,
  db: D1Database,
  json: (data: unknown, status?: number) => Response,
): Promise<Response | null> {
  if (!path.startsWith("/api/platform")) return null;
  if (!user.is_platform_admin) throw new HttpError(403, "Platform admin privileges required.");

  if (path === "/api/platform/overview" && method === "GET") {
    const tCnt = await db.prepare("SELECT COUNT(*) AS cnt FROM tenants").first<{ cnt: number }>();
    const uCnt = await db.prepare("SELECT COUNT(*) AS cnt FROM profiles").first<{ cnt: number }>();
    const rCnt = await db.prepare("SELECT COUNT(*) AS cnt FROM requests").first<{ cnt: number }>();
    return json({ tenants: tCnt?.cnt ?? 0, users: uCnt?.cnt ?? 0, requests: rCnt?.cnt ?? 0 }, 200);
  }

  if (path === "/api/platform/tenants" && method === "GET") {
    const statusFilter = url.searchParams.get("status");
    const rows = statusFilter
      ? await db.prepare("SELECT id, slug, name, status, plan_id, created_at FROM tenants WHERE status = ? ORDER BY created_at DESC").bind(statusFilter).all()
      : await db.prepare("SELECT id, slug, name, status, plan_id, created_at FROM tenants ORDER BY created_at DESC").all();
    return json({ items: rows.results ?? [] }, 200);
  }

  if (path === "/api/platform/tenants" && method === "POST") {
    const body = (await request.json()) as { slug?: string; name?: string; hostname?: string; plan_id?: string };
    const slug = (body.slug || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/.test(slug)) throw new HttpError(400, "Invalid tenant slug.");
    const tid = `tenant_${slug}`;
    const name = sanitizeText(body.name || slug, 120);
    const now = new Date().toISOString();
    await db.prepare("INSERT INTO tenants (id, slug, name, status, plan_id, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?)")
      .bind(tid, slug, name, sanitizeText(body.plan_id || "starter", 32), now, now).run();
    await db.prepare("INSERT INTO tenant_settings (tenant_id, brand_name, updated_at) VALUES (?, ?, ?)")
      .bind(tid, name, now).run();
    await db.prepare("INSERT INTO tenant_websites (tenant_id, site_title, updated_at) VALUES (?, ?, ?)")
      .bind(tid, name, now).run();
    if (body.hostname) {
      await db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, verification_token, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(`dom_${slug}`, tid, sanitizeText(body.hostname, 120).toLowerCase(), crypto.randomUUID(), now).run();
    }
    await db.prepare("INSERT INTO platform_audit_logs (id, actor_uid, action, target_tenant_id, created_at) VALUES (?, ?, 'tenant.create', ?, ?)")
      .bind(`paud_${crypto.randomUUID().slice(0, 12)}`, user.firebase_uid, tid, now).run();
    return json({ id: tid, slug, name, status: "active" }, 201);
  }

  if (path === "/api/platform/plans" && method === "GET") {
    const rows = await db.prepare("SELECT * FROM tenant_plans ORDER BY name ASC").all();
    return json({ items: rows.results ?? [] }, 200);
  }

  if (path === "/api/platform/settings" && method === "GET") {
    const rows = await db.prepare("SELECT * FROM platform_settings").all();
    return json({ items: rows.results ?? [] }, 200);
  }

  if (path === "/api/platform/settings" && method === "PUT") {
    const body = (await request.json()) as { key?: string; value?: unknown };
    if (!body.key) throw new HttpError(400, "Setting key required.");
    await db.prepare("INSERT OR REPLACE INTO platform_settings (key, value_json, updated_at) VALUES (?, ?, ?)")
      .bind(sanitizeText(body.key, 120), JSON.stringify(body.value ?? {}), new Date().toISOString()).run();
    return json({ updated: true, key: body.key }, 200);
  }

  if (path === "/api/platform/audit-logs" && method === "GET") {
    const rows = await db.prepare("SELECT * FROM platform_audit_logs ORDER BY created_at DESC LIMIT 100").all();
    return json({ items: rows.results ?? [] }, 200);
  }

  if ((path === "/api/platform/security-events" || path === "/api/platform/jobs") && method === "GET") {
    return json({ items: [] }, 200);
  }

  const parts = path.slice("/api/platform/tenants/".length).split("/").filter(Boolean);
  if (parts.length === 1) {
    const tid = parts[0];
    if (method === "GET") {
      const tenant = await db.prepare("SELECT * FROM tenants WHERE id = ? LIMIT 1").bind(tid).first();
      if (!tenant) throw new HttpError(404, "Tenant not found.");
      const domains = await db.prepare("SELECT * FROM tenant_domains WHERE tenant_id = ?").bind(tid).all();
      return json({ tenant, domains: domains.results ?? [] }, 200);
    }
    if (method === "PATCH") {
      const body = (await request.json()) as { name?: string; support_notes?: string };
      const res = await db.prepare("UPDATE tenants SET name = COALESCE(?, name), support_notes = COALESCE(?, support_notes), updated_at = ? WHERE id = ?")
        .bind(body.name ? sanitizeText(body.name, 120) : null, body.support_notes ? sanitizeText(body.support_notes, 500) : null, new Date().toISOString(), tid).run();
      if ((res.meta?.changes ?? 0) === 0) throw new HttpError(404, "Tenant not found.");
      return json({ id: tid, updated: true }, 200);
    }
    if (method === "DELETE") {
      const confirmSlug = url.searchParams.get("confirm_slug");
      const t = await db.prepare("SELECT slug FROM tenants WHERE id = ? LIMIT 1").bind(tid).first<{ slug: string }>();
      if (!t) throw new HttpError(404, "Tenant not found.");
      if (confirmSlug !== t.slug) throw new HttpError(400, "confirm_slug mismatch.");
      await db.prepare("UPDATE tenants SET status = 'archived', archived_at = ?, updated_at = ? WHERE id = ?")
        .bind(new Date().toISOString(), new Date().toISOString(), tid).run();
      return json({ id: tid, status: "archived" }, 200);
    }
  }

  if (parts.length === 2 && method === "POST") {
    const [tid, action] = parts;
    const statusMap: Record<string, string> = {
      activate: "active",
      suspend: "suspended",
      reactivate: "active",
      archive: "archived",
      restore: "active",
    };
    const nextStatus = statusMap[action];
    if (nextStatus) {
      const res = await db.prepare("UPDATE tenants SET status = ?, updated_at = ? WHERE id = ?")
        .bind(nextStatus, new Date().toISOString(), tid).run();
      if ((res.meta?.changes ?? 0) === 0) throw new HttpError(404, "Tenant not found.");
      await db.prepare("INSERT INTO platform_audit_logs (id, actor_uid, action, target_tenant_id, created_at) VALUES (?, ?, ?, ?, ?)")
        .bind(`paud_${crypto.randomUUID().slice(0, 12)}`, user.firebase_uid, `tenant.${action}`, tid, new Date().toISOString()).run();
      return json({ id: tid, status: nextStatus }, 200);
    }
  }

  return null;
}

export async function handleTenantAdminRoute(
  path: string,
  method: string,
  request: Request,
  user: AuthenticatedUser,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  json: (data: unknown, status?: number) => Response,
): Promise<Response | null> {
  if (!path.startsWith("/api/tenant-admin")) return null;
  if (user.role !== "admin" && !user.is_platform_admin) {
    throw new HttpError(403, "Tenant admin privileges required.");
  }

  if (path === "/api/tenant-admin/overview" && method === "GET") {
    const [compCount, reqCount, profCount] = await Promise.all([
      tdb.first<{ total: number }>("SELECT COUNT(*) AS total FROM components WHERE tenant_id = ?", [tenantCtx.tenantId]),
      tdb.first<{ total: number }>("SELECT COUNT(*) AS total FROM requests WHERE tenant_id = ?", [tenantCtx.tenantId]),
      tdb.first<{ total: number }>("SELECT COUNT(*) AS total FROM profiles WHERE tenant_id = ?", [tenantCtx.tenantId]),
    ]);
    return json(
      {
        tenant: tenantCtx,
        counts: {
          components: Number(compCount?.total ?? 0),
          requests: Number(reqCount?.total ?? 0),
          users: Number(profCount?.total ?? 0),
        },
      },
      200,
    );
  }

  if (path === "/api/tenant-admin/settings" && method === "GET") {
    const settings = await tdb.first("SELECT * FROM tenant_settings WHERE tenant_id = ? LIMIT 1", [tenantCtx.tenantId]);
    return json({ settings }, 200);
  }

  if (path === "/api/tenant-admin/settings" && method === "PUT") {
    const body = (await request.json()) as { brand_name?: string; primary_color?: string; brevo_sender_name?: string };
    const color = /^#[0-9a-fA-F]{6}$/.test(body.primary_color || "") ? body.primary_color! : "#0B1F4A";
    await tdb.run(
      "UPDATE tenant_settings SET brand_name = ?, primary_color = ?, brevo_sender_name = ?, updated_at = ? WHERE tenant_id = ?",
      [sanitizeText(body.brand_name || "EI HUB", 120), color, sanitizeText(body.brevo_sender_name || "EI HUB", 120), new Date().toISOString(), tenantCtx.tenantId],
    );
    return json({ updated: true }, 200);
  }

  if (path === "/api/tenant-admin/website/templates" && method === "GET") {
    return json({ items: [{ key: "academic_lab", name: "Academic Hardware Lab" }, { key: "research_center", name: "Research Center" }] }, 200);
  }

  if ((path === "/api/tenant-admin/website" || path === "/api/tenant-admin/website/preview") && method === "GET") {
    const website = await tdb.first("SELECT * FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tenantCtx.tenantId]);
    return json({ website }, 200);
  }

  if (path === "/api/tenant-admin/website" && method === "PUT") {
    const body = (await request.json()) as { site_title?: string; tagline?: string; template_key?: string };
    await tdb.run(
      "UPDATE tenant_websites SET site_title = ?, tagline = ?, template_key = ?, updated_at = ? WHERE tenant_id = ?",
      [sanitizeText(body.site_title || "EI HUB", 120), sanitizeText(body.tagline || "", 240), sanitizeText(body.template_key || "academic_lab", 40), new Date().toISOString(), tenantCtx.tenantId],
    );
    return json({ updated: true }, 200);
  }

  if ((path === "/api/tenant-admin/website/publish" || path === "/api/tenant-admin/website/suspend" || path === "/api/tenant-admin/website/restore") && method === "POST") {
    const nextStatus = path.endsWith("/publish") ? "published" : path.endsWith("/suspend") ? "suspended" : "draft";
    await tdb.run("UPDATE tenant_websites SET status = ?, updated_at = ? WHERE tenant_id = ?", [nextStatus, new Date().toISOString(), tenantCtx.tenantId]);
    return json({ status: nextStatus }, 200);
  }

  if (path === "/api/tenant-admin/roles" && method === "GET") {
    const roles = await tdb.listByTenant("tenant_roles");
    return json({ items: roles }, 200);
  }

  if (path === "/api/tenant-admin/roles" && method === "POST") {
    const body = (await request.json()) as { role_key?: string; display_name?: string; permissions?: string[] };
    const roleKey = sanitizeText(body.role_key, 40).toLowerCase();
    if (!roleKey) throw new HttpError(400, "role_key required.");
    const id = `role_${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    await tdb.run(
      "INSERT INTO tenant_roles (id, tenant_id, role_key, display_name, permissions_json, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
      [id, tenantCtx.tenantId, roleKey, sanitizeText(body.display_name || roleKey, 80), JSON.stringify(body.permissions ?? []), now, now],
    );
    return json({ id, role_key: roleKey }, 201);
  }

  if (path === "/api/tenant-admin/audit-logs" && method === "GET") {
    const items = await tdb.listByTenant("audit_logs", 50);
    return json({ items }, 200);
  }

  if (path === "/api/tenant-admin/email-logs" && method === "GET") {
    const items = await tdb.listByTenant("email_logs", 50);
    return json({ items }, 200);
  }

  if (path === "/api/tenant-admin/export" && method === "GET") {
    const settings = await tdb.first("SELECT * FROM tenant_settings WHERE tenant_id = ? LIMIT 1", [tenantCtx.tenantId]);
    const website = await tdb.first("SELECT * FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tenantCtx.tenantId]);
    return json({ exported_at: new Date().toISOString(), tenant: tenantCtx, settings, website }, 200);
  }

  return null;
}
