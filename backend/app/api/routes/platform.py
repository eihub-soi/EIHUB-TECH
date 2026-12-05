"""
Super Admin Control Plane routes (/api/platform/*).
Strictly requires an active record in `platform_admins` (distinct from tenant `admin` role).
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.tenant import DEFAULT_TENANT_ID

router = APIRouter(prefix="/api/platform", tags=["Platform Super Admin"])

_SLUG_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$")
_RESERVED_SLUGS = {"platform", "admin", "api", "www", "localhost", "root", "system", "super-admin"}
_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _main_helpers():
    from app.main import db_execute, db_query, get_current_user

    return db_query, db_execute, get_current_user


async def _get_current_user_dep(credentials=None):
    # Resolved dynamically via FastAPI dependency wrapper below
    pass


async def require_platform_admin() -> Dict[str, Any]:
    raise RuntimeError("require_platform_admin must be overridden or called via dependency")


def make_require_platform_admin():
    from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

    bearer = HTTPBearer(auto_error=False)

    async def _dep(credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer)) -> Dict[str, Any]:
        from app.main import app, db_query, get_current_user

        override = app.dependency_overrides.get(get_current_user)
        if override is not None:
            import inspect

            res = override()
            user = await res if inspect.isawaitable(res) else res
        else:
            user = await get_current_user(credentials)

        uid = (user.get("firebase_uid") or user.get("uid") or "").strip()
        email = (user.get("email") or "").strip().lower()
        if not uid and not email:
            raise HTTPException(status_code=403, detail="Platform Super Admin privileges required.")

        rows = await db_query(
            "SELECT id, firebase_uid, email, is_active FROM platform_admins WHERE (firebase_uid = ? OR LOWER(email) = ?) AND is_active = 1 LIMIT 1",
            [uid, email],
        )
        if not rows:
            raise HTTPException(status_code=403, detail="Platform Super Admin privileges required.")
        return {**user, "is_platform_admin": True, "platform_admin_id": rows[0]["id"]}

    return _dep


require_platform_admin_dep = make_require_platform_admin()


async def _log_platform_action(
    actor_uid: str,
    action: str,
    target_tenant_id: Optional[str] = None,
    metadata: Optional[Dict[str, Any]] = None,
) -> None:
    db_query, db_execute, _ = _main_helpers()
    await db_execute(
        "INSERT INTO platform_audit_logs (id, actor_uid, action, target_tenant_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)",
        [
            f"paud_{uuid.uuid4().hex[:16]}",
            actor_uid or "system",
            action,
            target_tenant_id,
            json.dumps(metadata or {}),
            _utc_now(),
        ],
    )


class TenantCreatePayload(BaseModel):
    slug: str = Field(..., min_length=3, max_length=48)
    name: str = Field(..., min_length=2, max_length=200)
    plan_id: str = Field(default="starter", max_length=64)
    brand_name: Optional[str] = Field(default=None, max_length=200)
    primary_color: str = Field(default="#0B1F4A")
    template_key: str = Field(default="academic_lab", max_length=64)
    allowed_email_domains: List[str] = Field(default_factory=list)
    hostname: Optional[str] = Field(default=None, max_length=255)
    admin_email: Optional[str] = Field(default=None, max_length=255)
    admin_name: Optional[str] = Field(default=None, max_length=150)
    support_notes: str = Field(default="", max_length=2000)


class TenantUpdatePayload(BaseModel):
    name: Optional[str] = Field(default=None, min_length=2, max_length=200)
    plan_id: Optional[str] = Field(default=None, max_length=64)
    support_notes: Optional[str] = Field(default=None, max_length=2000)
    brand_name: Optional[str] = Field(default=None, max_length=200)
    primary_color: Optional[str] = Field(default=None, max_length=32)
    allowed_email_domains: Optional[List[str]] = None


class PlatformSettingsPayload(BaseModel):
    settings: Dict[str, Any]


@router.get("/overview")
async def get_platform_overview(admin: dict = Depends(require_platform_admin_dep)):
    db_query, _, _ = _main_helpers()
    status_rows = await db_query("SELECT status, COUNT(*) AS cnt FROM tenants GROUP BY status", [])
    counts = {"total": 0, "active": 0, "suspended": 0, "archived": 0, "provisioning": 0}
    for r in status_rows:
        st = r.get("status") or "active"
        c = int(r.get("cnt") or 0)
        counts["total"] += c
        if st in counts:
            counts[st] = c

    users_cnt = int((await db_query("SELECT COUNT(*) AS cnt FROM profiles", []))[0]["cnt"])
    comp_cnt = int((await db_query("SELECT COUNT(*) AS cnt FROM components", []))[0]["cnt"])
    req_cnt = int((await db_query("SELECT COUNT(*) AS cnt FROM requests", []))[0]["cnt"])
    failed_jobs = int(
        (await db_query("SELECT COUNT(*) AS cnt FROM account_deletion_jobs WHERE status IN ('pending', 'exhausted')", []))[0]["cnt"]
    )
    audit_cnt = int((await db_query("SELECT COUNT(*) AS cnt FROM platform_audit_logs", []))[0]["cnt"])

    return {
        "tenants": counts,
        "totals": {
            "users": users_cnt,
            "components": comp_cnt,
            "requests": req_cnt,
            "pending_or_failed_jobs": failed_jobs,
            "audit_events": audit_cnt,
        },
        "health": {
            "status": "healthy",
            "zero_billing_mode": True,
            "d1_daily_write_ceiling": 100000,
            "signed_api_daily_ceiling": 20000,
            "brevo_daily_email_ceiling": 300,
        },
    }


@router.get("/tenants")
async def list_tenants(
    q: str = Query(default="", max_length=100),
    status: str = Query(default="", max_length=32),
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    admin: dict = Depends(require_platform_admin_dep),
):
    db_query, _, _ = _main_helpers()
    clauses: List[str] = []
    params: List[Any] = []
    if status.strip():
        clauses.append("t.status = ?")
        params.append(status.strip().lower())
    if q.strip():
        like = f"%{q.strip().lower()}%"
        clauses.append("(LOWER(t.name) LIKE ? OR LOWER(t.slug) LIKE ? OR LOWER(t.id) LIKE ?)")
        params.extend([like, like, like])
    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    sql = f"""
        SELECT t.*, ts.brand_name, ts.template_key, ts.primary_color,
               (SELECT d.hostname FROM tenant_domains d WHERE d.tenant_id = t.id AND d.is_primary = 1 LIMIT 1) AS primary_hostname,
               (SELECT COUNT(*) FROM profiles p WHERE p.tenant_id = t.id) AS user_count,
               (SELECT COUNT(*) FROM components c WHERE c.tenant_id = t.id) AS component_count
        FROM tenants t
        LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id
        {where_sql}
        ORDER BY t.created_at DESC
        LIMIT ? OFFSET ?
    """
    rows = await db_query(sql, [*params, limit, offset])
    return {"items": rows, "limit": limit, "offset": offset}


@router.post("/tenants", status_code=201)
async def create_tenant(payload: TenantCreatePayload, admin: dict = Depends(require_platform_admin_dep)):
    db_query, db_execute, _ = _main_helpers()
    slug = payload.slug.strip().lower()
    if not _SLUG_RE.match(slug) or slug in _RESERVED_SLUGS:
        raise HTTPException(status_code=400, detail="Invalid or reserved tenant slug.")
    if not _HEX_COLOR_RE.match(payload.primary_color):
        raise HTTPException(status_code=400, detail="Primary color must be a valid 6-digit hex color.")

    existing = await db_query("SELECT id FROM tenants WHERE slug = ? LIMIT 1", [slug])
    if existing:
        raise HTTPException(status_code=409, detail="Tenant slug already exists.")

    plan_rows = await db_query("SELECT id FROM tenant_plans WHERE id = ? LIMIT 1", [payload.plan_id])
    if not plan_rows:
        raise HTTPException(status_code=400, detail="Unknown tenant plan_id.")

    tenant_id = f"tenant_{slug.replace('-', '_')}"
    hostname = (payload.hostname or f"{slug}.testcase-ei.vercel.app").strip().lower()
    dom_exists = await db_query("SELECT id FROM tenant_domains WHERE hostname = ? LIMIT 1", [hostname])
    if dom_exists:
        raise HTTPException(status_code=409, detail="Hostname already assigned to another tenant.")

    now = _utc_now()
    brand = (payload.brand_name or payload.name).strip()
    domains_json = json.dumps([d.strip().lower().lstrip("@") for d in payload.allowed_email_domains if d.strip()])

    await db_execute(
        "INSERT INTO tenants (id, slug, name, status, plan_id, d1_database_id, support_notes, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, NULL, ?, ?, ?)",
        [tenant_id, slug, payload.name.strip(), payload.plan_id, payload.support_notes, now, now],
    )
    await db_execute(
        "INSERT INTO tenant_settings (tenant_id, template_key, brand_name, logo_url, primary_color, allowed_email_domains_json, brevo_sender_name, updated_at) VALUES (?, ?, ?, NULL, ?, ?, ?, ?)",
        [tenant_id, payload.template_key, brand, payload.primary_color, domains_json, f"{brand} Support", now],
    )
    await db_execute(
        "INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, ssl_status, created_at) VALUES (?, ?, ?, 1, ?, ?, 'active', ?)",
        [f"dom_{uuid.uuid4().hex[:12]}", tenant_id, hostname, f"verified-{uuid.uuid4().hex[:8]}", now, now],
    )
    await db_execute(
        """
        INSERT INTO tenant_websites (
            tenant_id, template_key, status, site_title, tagline, hero_title, hero_subtitle,
            secondary_color, accent_color, navigation_json, sections_json, contact_json, footer_json,
            published_at, updated_at
        ) VALUES (?, ?, 'published', ?, ?, ?, ?, '#1E40AF', '#0EA5E9', '[]', '[]', '{}', ?, ?, ?)
        """,
        [
            tenant_id,
            payload.template_key,
            brand,
            f"{brand} Innovation & Resource Portal",
            f"Welcome to {brand}",
            "Manage hardware inventory, lab requests, and member approvals in one place.",
            json.dumps({"copyright": f"© {brand}"}),
            now,
            now,
        ],
    )
    for r_key, r_name, perms in (
        ("student", "Student", '["components:read","requests:create","requests:read_own"]'),
        ("faculty", "Faculty", '["components:read","components:write","requests:approve","reports:read"]'),
        ("admin", "Tenant Admin", '["*"]'),
    ):
        await db_execute(
            "INSERT INTO tenant_roles (id, tenant_id, role_key, display_name, permissions_json, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)",
            [f"role_{uuid.uuid4().hex[:12]}", tenant_id, r_key, r_name, perms, now, now],
        )

    if payload.admin_email and payload.admin_email.strip():
        admin_email = payload.admin_email.strip().lower()
        await db_execute(
            "INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at) VALUES (?, ?, NULL, ?, ?, 'admin', 1, ?)",
            [f"prof_{uuid.uuid4().hex[:12]}", tenant_id, admin_email, (payload.admin_name or "Tenant Admin").strip(), now],
        )

    await _log_platform_action(admin.get("uid", "platform_admin"), "tenant.create", tenant_id, {"slug": slug, "hostname": hostname})
    return {"id": tenant_id, "slug": slug, "name": payload.name.strip(), "status": "active", "hostname": hostname}


@router.get("/tenants/{tenant_id}")
async def get_tenant_detail(tenant_id: str, admin: dict = Depends(require_platform_admin_dep)):
    db_query, _, _ = _main_helpers()
    rows = await db_query("SELECT * FROM tenants WHERE id = ? LIMIT 1", [tenant_id])
    if not rows:
        raise HTTPException(status_code=404, detail="Tenant not found.")
    tenant = rows[0]
    settings_rows = await db_query("SELECT * FROM tenant_settings WHERE tenant_id = ? LIMIT 1", [tenant_id])
    domains = await db_query("SELECT * FROM tenant_domains WHERE tenant_id = ?", [tenant_id])
    website = await db_query("SELECT * FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tenant_id])
    plan_rows = await db_query("SELECT * FROM tenant_plans WHERE id = ? LIMIT 1", [tenant.get("plan_id", "starter")])
    usage = {
        "users": int((await db_query("SELECT COUNT(*) AS cnt FROM profiles WHERE tenant_id = ?", [tenant_id]))[0]["cnt"]),
        "components": int((await db_query("SELECT COUNT(*) AS cnt FROM components WHERE tenant_id = ?", [tenant_id]))[0]["cnt"]),
        "requests": int((await db_query("SELECT COUNT(*) AS cnt FROM requests WHERE tenant_id = ?", [tenant_id]))[0]["cnt"]),
        "storage_bytes": int((await db_query("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tenant_files WHERE tenant_id = ?", [tenant_id]))[0]["total"]),
        "emails_sent": int((await db_query("SELECT COUNT(*) AS cnt FROM email_logs WHERE tenant_id = ?", [tenant_id]))[0]["cnt"]),
    }
    return {
        "tenant": tenant,
        "settings": settings_rows[0] if settings_rows else None,
        "domains": domains,
        "website": website[0] if website else None,
        "plan": plan_rows[0] if plan_rows else None,
        "usage": usage,
    }


@router.patch("/tenants/{tenant_id}")
async def update_tenant(tenant_id: str, payload: TenantUpdatePayload, admin: dict = Depends(require_platform_admin_dep)):
    db_query, db_execute, _ = _main_helpers()
    rows = await db_query("SELECT * FROM tenants WHERE id = ? LIMIT 1", [tenant_id])
    if not rows:
        raise HTTPException(status_code=404, detail="Tenant not found.")
    now = _utc_now()
    if payload.name is not None or payload.plan_id is not None or payload.support_notes is not None:
        if payload.plan_id is not None:
            p_rows = await db_query("SELECT id FROM tenant_plans WHERE id = ? LIMIT 1", [payload.plan_id])
            if not p_rows:
                raise HTTPException(status_code=400, detail="Unknown tenant plan_id.")
        await db_execute(
            "UPDATE tenants SET name = COALESCE(?, name), plan_id = COALESCE(?, plan_id), support_notes = COALESCE(?, support_notes), updated_at = ? WHERE id = ?",
            [payload.name, payload.plan_id, payload.support_notes, now, tenant_id],
        )
    if payload.brand_name is not None or payload.primary_color is not None or payload.allowed_email_domains is not None:
        if payload.primary_color is not None and not _HEX_COLOR_RE.match(payload.primary_color):
            raise HTTPException(status_code=400, detail="Primary color must be a valid 6-digit hex color.")
        domains_json = (
            json.dumps([d.strip().lower().lstrip("@") for d in payload.allowed_email_domains if d.strip()])
            if payload.allowed_email_domains is not None
            else None
        )
        await db_execute(
            "UPDATE tenant_settings SET brand_name = COALESCE(?, brand_name), primary_color = COALESCE(?, primary_color), allowed_email_domains_json = COALESCE(?, allowed_email_domains_json), updated_at = ? WHERE tenant_id = ?",
            [payload.brand_name, payload.primary_color, domains_json, now, tenant_id],
        )
    await _log_platform_action(admin.get("uid", "platform_admin"), "tenant.update", tenant_id, payload.model_dump(exclude_none=True))
    return {"status": "updated", "tenant_id": tenant_id}


async def _set_tenant_status(tenant_id: str, new_status: str, admin: dict, action: str):
    db_query, db_execute, _ = _main_helpers()
    rows = await db_query("SELECT * FROM tenants WHERE id = ? LIMIT 1", [tenant_id])
    if not rows:
        raise HTTPException(status_code=404, detail="Tenant not found.")
    if tenant_id == DEFAULT_TENANT_ID and new_status in ("suspended", "archived"):
        raise HTTPException(status_code=400, detail="Primary institutional tenant cannot be suspended or archived.")
    now = _utc_now()
    archived_at = now if new_status == "archived" else None
    await db_execute(
        "UPDATE tenants SET status = ?, archived_at = ?, updated_at = ? WHERE id = ?",
        [new_status, archived_at, now, tenant_id],
    )
    await _log_platform_action(admin.get("uid", "platform_admin"), action, tenant_id, {"status": new_status})
    return {"tenant_id": tenant_id, "status": new_status}


@router.post("/tenants/{tenant_id}/activate")
async def activate_tenant(tenant_id: str, admin: dict = Depends(require_platform_admin_dep)):
    return await _set_tenant_status(tenant_id, "active", admin, "tenant.activate")


@router.post("/tenants/{tenant_id}/suspend")
async def suspend_tenant(tenant_id: str, admin: dict = Depends(require_platform_admin_dep)):
    return await _set_tenant_status(tenant_id, "suspended", admin, "tenant.suspend")


@router.post("/tenants/{tenant_id}/reactivate")
async def reactivate_tenant(tenant_id: str, admin: dict = Depends(require_platform_admin_dep)):
    return await _set_tenant_status(tenant_id, "active", admin, "tenant.reactivate")


@router.post("/tenants/{tenant_id}/archive")
async def archive_tenant(tenant_id: str, admin: dict = Depends(require_platform_admin_dep)):
    return await _set_tenant_status(tenant_id, "archived", admin, "tenant.archive")


@router.post("/tenants/{tenant_id}/restore")
async def restore_tenant(tenant_id: str, admin: dict = Depends(require_platform_admin_dep)):
    return await _set_tenant_status(tenant_id, "active", admin, "tenant.restore")


@router.delete("/tenants/{tenant_id}")
async def delete_tenant(
    tenant_id: str,
    confirm_slug: str = Query(..., min_length=1),
    admin: dict = Depends(require_platform_admin_dep),
):
    db_query, db_execute, _ = _main_helpers()
    if tenant_id == DEFAULT_TENANT_ID:
        raise HTTPException(status_code=400, detail="Primary institutional tenant cannot be deleted.")
    rows = await db_query("SELECT * FROM tenants WHERE id = ? LIMIT 1", [tenant_id])
    if not rows:
        raise HTTPException(status_code=404, detail="Tenant not found.")
    tenant = rows[0]
    if tenant.get("status") != "archived":
        raise HTTPException(status_code=400, detail="Tenant must be archived before permanent deletion (recovery protection).")
    if confirm_slug.strip().lower() != (tenant.get("slug") or "").lower():
        raise HTTPException(status_code=400, detail="Confirmation slug does not match tenant slug.")

    existing_tables_rows = await db_query("SELECT name FROM sqlite_master WHERE type = 'table'", [])
    existing_tables = {str(r.get("name")) for r in existing_tables_rows}

    for tbl in (
        "tenant_files", "email_logs", "tenant_roles", "tenant_websites",
        "tenant_domains", "tenant_settings", "tenant_usage_metrics",
        "notifications", "reminder_logs", "audit_logs", "otp_verifications",
        "requests", "components", "purchase_orders", "suppliers",
        "purchase_invoices", "purchase_invoice_items", "account_deletion_jobs",
        "password_resets", "profiles",
    ):
        if tbl not in existing_tables:
            continue
        try:
            await db_execute(f"DELETE FROM {tbl} WHERE tenant_id = ?", [tenant_id])
        except Exception as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Tenant deletion aborted: failed to purge table '{tbl}'.",
            ) from exc
    await db_execute("DELETE FROM tenants WHERE id = ?", [tenant_id])
    await _log_platform_action(admin.get("uid", "platform_admin"), "tenant.delete", tenant_id, {"slug": tenant.get("slug")})
    return {"status": "deleted", "tenant_id": tenant_id}


@router.get("/plans")
async def list_plans(admin: dict = Depends(require_platform_admin_dep)):
    db_query, _, _ = _main_helpers()
    return {"items": await db_query("SELECT * FROM tenant_plans ORDER BY max_users ASC", [])}


@router.get("/settings")
async def get_platform_settings(admin: dict = Depends(require_platform_admin_dep)):
    db_query, _, _ = _main_helpers()
    rows = await db_query("SELECT key, value_json, updated_at FROM platform_settings", [])
    out: Dict[str, Any] = {}
    for r in rows:
        try:
            out[r["key"]] = json.loads(r["value_json"])
        except Exception:
            out[r["key"]] = r["value_json"]
    return {"settings": out}


@router.put("/settings")
async def update_platform_settings(payload: PlatformSettingsPayload, admin: dict = Depends(require_platform_admin_dep)):
    _, db_execute, _ = _main_helpers()
    now = _utc_now()
    for k, v in payload.settings.items():
        clean_key = re.sub(r"[^a-zA-Z0-9_.-]", "", str(k))[:128]
        if not clean_key:
            continue
        await db_execute(
            "INSERT INTO platform_settings (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at",
            [clean_key, json.dumps(v), now],
        )
    await _log_platform_action(admin.get("uid", "platform_admin"), "platform.settings.update", None, {"keys": list(payload.settings.keys())})
    return {"status": "updated"}


@router.get("/audit-logs")
async def list_platform_audit_logs(
    target_tenant_id: str = Query(default="", max_length=64),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    admin: dict = Depends(require_platform_admin_dep),
):
    db_query, _, _ = _main_helpers()
    if target_tenant_id.strip():
        rows = await db_query(
            "SELECT * FROM platform_audit_logs WHERE target_tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
            [target_tenant_id.strip(), limit, offset],
        )
    else:
        rows = await db_query(
            "SELECT * FROM platform_audit_logs ORDER BY created_at DESC LIMIT ? OFFSET ?",
            [limit, offset],
        )
    return {"items": rows, "limit": limit, "offset": offset}


@router.get("/security-events")
async def list_security_events(
    limit: int = Query(default=50, ge=1, le=200),
    admin: dict = Depends(require_platform_admin_dep),
):
    db_query, _, _ = _main_helpers()
    rows = await db_query(
        "SELECT * FROM platform_audit_logs WHERE action LIKE 'tenant.%' OR action LIKE 'security.%' OR action LIKE 'platform.%' ORDER BY created_at DESC LIMIT ?",
        [limit],
    )
    return {"items": rows}


@router.get("/jobs")
async def list_platform_jobs(admin: dict = Depends(require_platform_admin_dep)):
    db_query, _, _ = _main_helpers()
    deletion_jobs = await db_query(
        "SELECT op_id, tenant_id, profile_id, deletion_mode, status, attempts, last_error_category, updated_at FROM account_deletion_jobs ORDER BY updated_at DESC LIMIT 50",
        [],
    )
    failed_emails = await db_query(
        "SELECT id, tenant_id, recipient_email, subject, template_type, status, error_detail, created_at FROM email_logs WHERE status != 'sent' ORDER BY created_at DESC LIMIT 50",
        [],
    )
    return {"account_deletion_jobs": deletion_jobs, "failed_emails": failed_emails}
