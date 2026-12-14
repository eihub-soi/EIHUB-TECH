"""
Tenant Admin Dashboard, Website Creation/Management & Public Website routes.
Strictly scoped to the resolved TenantContext + verified tenant membership.
"""
from __future__ import annotations

import json
import re
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.tenant import TenantContext, TenantScopedDB

router = APIRouter(tags=["Tenant Admin & Websites"])

_HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
_HTML_TAG_RE = re.compile(r"<[^>]+>")
_DANGEROUS_PROTO_RE = re.compile(r"(?i)(javascript:|data:text/html|vbscript:|on\w+\s*=)")

WEBSITE_TEMPLATES = [
    {
        "key": "academic_lab",
        "name": "Academic Innovation Lab",
        "description": "Clean institutional portal for hardware labs, component lending, and student projects.",
        "default_primary_color": "#0B1F4A",
        "default_secondary_color": "#1E40AF",
        "default_accent_color": "#0EA5E9",
    },
    {
        "key": "research_portal",
        "name": "Research & Prototyping Hub",
        "description": "Focused layout for research groups, equipment reservations, and procurement tracking.",
        "default_primary_color": "#0F172A",
        "default_secondary_color": "#334155",
        "default_accent_color": "#10B981",
    },
    {
        "key": "engineering_dept",
        "name": "Engineering Department Portal",
        "description": "Structured departmental portal with faculty approvals, inventory, and student access.",
        "default_primary_color": "#1E1B4B",
        "default_secondary_color": "#4338CA",
        "default_accent_color": "#F59E0B",
    },
    {
        "key": "campus_hub",
        "name": "Campus Makerspace Hub",
        "description": "Modern makerspace theme highlighting tools, kits, and quick borrow workflows.",
        "default_primary_color": "#14532D",
        "default_secondary_color": "#15803D",
        "default_accent_color": "#22C55E",
    },
]


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_json_loads(raw: Optional[str], default: Any) -> Any:
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


def _sanitize_text(val: Optional[str], max_len: int = 1000) -> str:
    if not val:
        return ""
    cleaned = _HTML_TAG_RE.sub("", str(val))
    cleaned = _DANGEROUS_PROTO_RE.sub("", cleaned)
    return cleaned.strip()[:max_len]


def _sanitize_url(val: Optional[str]) -> Optional[str]:
    if not val:
        return None
    s = str(val).strip()
    if not s:
        return None
    if _DANGEROUS_PROTO_RE.search(s):
        raise HTTPException(status_code=400, detail="Unsafe URL scheme rejected.")
    if not (s.startswith("https://") or s.startswith("http://") or s.startswith("/")):
        raise HTTPException(status_code=400, detail="URL must start with https://, http://, or /.")
    return s[:512]


def _deps():
    from app.main import (
        db_query,
        get_current_user,
        get_tenant_context,
        get_tenant_db,
        require_admin,
        verify_tenant_membership,
    )

    return db_query, get_current_user, get_tenant_context, get_tenant_db, require_admin, verify_tenant_membership


async def _require_tenant_admin(
    current_user: dict = Depends(lambda: None),
):
    # Placeholder replaced by wrapper below
    return current_user


def make_tenant_admin_dep():
    from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

    bearer = HTTPBearer(auto_error=False)

    async def _dep(credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
        from app.main import app, get_current_user, get_tenant_context, verify_tenant_membership
        from fastapi import Request

        override = app.dependency_overrides.get(get_current_user)
        if override is not None:
            import inspect

            res = override()
            user = await res if inspect.isawaitable(res) else res
        else:
            user = await get_current_user(credentials)
        role = (user.get("role") or "").strip().lower()
        if role not in ("admin", "super_admin"):
            raise HTTPException(status_code=403, detail="Tenant Admin privileges required.")
        return user

    return _dep


tenant_admin_user_dep = make_tenant_admin_dep()


def _ctx_dep():
    from app.main import _CURRENT_TENANT_CTX

    ctx = _CURRENT_TENANT_CTX.get()
    if not isinstance(ctx, TenantContext) or not ctx.tenant_id:
        raise HTTPException(status_code=403, detail="Tenant context missing.")
    return ctx


def _tdb_dep(tenant_ctx: TenantContext = Depends(_ctx_dep)) -> TenantScopedDB:
    from app.main import db_execute, db_query

    return TenantScopedDB(tenant_ctx.tenant_id, db_query, db_execute)


class TenantSettingsUpdate(BaseModel):
    brand_name: Optional[str] = Field(default=None, min_length=2, max_length=200)
    logo_url: Optional[str] = Field(default=None, max_length=512)
    primary_color: Optional[str] = Field(default=None, max_length=32)
    template_key: Optional[str] = Field(default=None, max_length=64)
    allowed_email_domains: Optional[List[str]] = None
    brevo_sender_name: Optional[str] = Field(default=None, max_length=200)
    brevo_reply_to: Optional[str] = Field(default=None, max_length=255)


class WebsiteUpdatePayload(BaseModel):
    template_key: Optional[str] = Field(default=None, max_length=64)
    site_title: Optional[str] = Field(default=None, max_length=255)
    tagline: Optional[str] = Field(default=None, max_length=512)
    hero_title: Optional[str] = Field(default=None, max_length=255)
    hero_subtitle: Optional[str] = Field(default=None, max_length=2000)
    secondary_color: Optional[str] = Field(default=None, max_length=32)
    accent_color: Optional[str] = Field(default=None, max_length=32)
    navigation: Optional[List[Dict[str, str]]] = None
    sections: Optional[List[Dict[str, str]]] = None
    contact: Optional[Dict[str, str]] = None
    footer: Optional[Dict[str, str]] = None


class RolePayload(BaseModel):
    role_key: str = Field(..., min_length=2, max_length=64)
    display_name: str = Field(..., min_length=2, max_length=128)
    permissions: List[str] = Field(default_factory=list)


@router.get("/api/tenant-admin/overview")
async def get_tenant_admin_overview(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import db_query, verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id

    users_cnt = int((await tenant_db.query("SELECT COUNT(*) AS cnt FROM profiles WHERE tenant_id = ?", [tid]))[0]["cnt"])
    comp_cnt = int((await tenant_db.query("SELECT COUNT(*) AS cnt FROM components WHERE tenant_id = ?", [tid]))[0]["cnt"])
    req_cnt = int((await tenant_db.query("SELECT COUNT(*) AS cnt FROM requests WHERE tenant_id = ?", [tid]))[0]["cnt"])
    storage_bytes = int((await tenant_db.query("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tenant_files WHERE tenant_id = ?", [tid]))[0]["total"])
    emails_cnt = int((await tenant_db.query("SELECT COUNT(*) AS cnt FROM email_logs WHERE tenant_id = ?", [tid]))[0]["cnt"])

    tenant_rows = await db_query("SELECT id, slug, name, status, plan_id FROM tenants WHERE id = ? LIMIT 1", [tid])
    plan_id = tenant_rows[0]["plan_id"] if tenant_rows else "starter"
    plan_rows = await db_query("SELECT * FROM tenant_plans WHERE id = ? LIMIT 1", [plan_id])
    website_rows = await tenant_db.query("SELECT status, template_key, updated_at FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tid])

    return {
        "tenant": tenant_rows[0] if tenant_rows else {"id": tid, "slug": tenant_ctx.slug},
        "plan": plan_rows[0] if plan_rows else None,
        "website": website_rows[0] if website_rows else None,
        "usage": {
            "users": users_cnt,
            "components": comp_cnt,
            "requests": req_cnt,
            "storage_bytes": storage_bytes,
            "emails_sent": emails_cnt,
        },
    }


@router.get("/api/tenant-admin/settings")
async def get_tenant_admin_settings(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    rows = await tenant_db.query("SELECT * FROM tenant_settings WHERE tenant_id = ? LIMIT 1", [tid])
    domains = await tenant_db.query("SELECT id, hostname, is_primary, ssl_status, verified_at FROM tenant_domains WHERE tenant_id = ?", [tid])
    setting = rows[0] if rows else {}
    allowed_domains = _safe_json_loads(setting.get("allowed_email_domains_json"), [])
    return {
        "settings": {
            **setting,
            "allowed_email_domains": allowed_domains,
        },
        "domains": domains,
    }


@router.put("/api/tenant-admin/settings")
async def update_tenant_admin_settings(
    payload: TenantSettingsUpdate,
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    now = _utc_now()
    if payload.primary_color is not None and not _HEX_COLOR_RE.match(payload.primary_color):
        raise HTTPException(status_code=400, detail="Primary color must be a valid 6-digit hex color.")
    logo_url = _sanitize_url(payload.logo_url) if payload.logo_url is not None else None
    brand_name = _sanitize_text(payload.brand_name, 200) if payload.brand_name is not None else None
    sender_name = _sanitize_text(payload.brevo_sender_name, 200) if payload.brevo_sender_name is not None else None
    reply_to = _sanitize_text(payload.brevo_reply_to, 255).lower() if payload.brevo_reply_to is not None else None
    domains_json = (
        json.dumps([_sanitize_text(d, 128).lower().lstrip("@") for d in payload.allowed_email_domains if d.strip()])
        if payload.allowed_email_domains is not None
        else None
    )
    if payload.template_key is not None:
        valid_keys = {t["key"] for t in WEBSITE_TEMPLATES}
        if payload.template_key not in valid_keys:
            raise HTTPException(status_code=400, detail="Invalid website template key.")

    await tenant_db.execute(
        """
        UPDATE tenant_settings
        SET brand_name = COALESCE(?, brand_name),
            logo_url = COALESCE(?, logo_url),
            primary_color = COALESCE(?, primary_color),
            template_key = COALESCE(?, template_key),
            allowed_email_domains_json = COALESCE(?, allowed_email_domains_json),
            brevo_sender_name = COALESCE(?, brevo_sender_name),
            brevo_reply_to = COALESCE(?, brevo_reply_to),
            updated_at = ?
        WHERE tenant_id = ?
        """,
        [brand_name, logo_url, payload.primary_color, payload.template_key, domains_json, sender_name, reply_to, now, tid],
    )
    return {"status": "updated", "tenant_id": tid}


@router.get("/api/tenant-admin/website/templates")
async def list_website_templates(user: dict = Depends(tenant_admin_user_dep)):
    return {"items": WEBSITE_TEMPLATES}


@router.get("/api/tenant-admin/website")
async def get_tenant_website_admin(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    rows = await tenant_db.query("SELECT * FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tid])
    if not rows:
        return {"website": None}
    w = rows[0]
    return {
        "website": {
            "tenant_id": w["tenant_id"],
            "template_key": w["template_key"],
            "status": w["status"],
            "site_title": w["site_title"],
            "tagline": w["tagline"],
            "hero_title": w["hero_title"],
            "hero_subtitle": w["hero_subtitle"],
            "secondary_color": w["secondary_color"],
            "accent_color": w["accent_color"],
            "navigation": _safe_json_loads(w.get("navigation_json"), []),
            "sections": _safe_json_loads(w.get("sections_json"), []),
            "contact": _safe_json_loads(w.get("contact_json"), {}),
            "footer": _safe_json_loads(w.get("footer_json"), {}),
            "published_at": w.get("published_at"),
            "updated_at": w.get("updated_at"),
        }
    }


@router.put("/api/tenant-admin/website")
async def update_tenant_website(
    payload: WebsiteUpdatePayload,
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    now = _utc_now()
    if payload.template_key is not None and payload.template_key not in {t["key"] for t in WEBSITE_TEMPLATES}:
        raise HTTPException(status_code=400, detail="Invalid website template key.")
    for col in (payload.secondary_color, payload.accent_color):
        if col is not None and not _HEX_COLOR_RE.match(col):
            raise HTTPException(status_code=400, detail="Colors must be valid 6-digit hex values.")

    nav_json = None
    if payload.navigation is not None:
        nav_json = json.dumps([
            {"label": _sanitize_text(item.get("label"), 64), "href": _sanitize_url(item.get("href")) or "/"}
            for item in payload.navigation[:10]
        ])
    sec_json = None
    if payload.sections is not None:
        sec_json = json.dumps([
            {"title": _sanitize_text(item.get("title"), 150), "body": _sanitize_text(item.get("body"), 2000)}
            for item in payload.sections[:12]
        ])
    contact_json = None
    if payload.contact is not None:
        contact_json = json.dumps({
            k: _sanitize_text(v, 255) for k, v in list(payload.contact.items())[:10]
        })
    footer_json = None
    if payload.footer is not None:
        footer_json = json.dumps({
            k: _sanitize_text(v, 300) for k, v in list(payload.footer.items())[:10]
        })

    existing = await tenant_db.query("SELECT tenant_id FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tid])
    if not existing:
        await tenant_db.execute(
            """
            INSERT INTO tenant_websites (
                tenant_id, template_key, status, site_title, tagline, hero_title, hero_subtitle,
                secondary_color, accent_color, navigation_json, sections_json, contact_json, footer_json,
                published_at, updated_at
            ) VALUES (?, ?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
            """,
            [
                tid,
                payload.template_key or "academic_lab",
                _sanitize_text(payload.site_title or "Tenant Website", 255),
                _sanitize_text(payload.tagline, 512),
                _sanitize_text(payload.hero_title, 255),
                _sanitize_text(payload.hero_subtitle, 2000),
                payload.secondary_color or "#1E40AF",
                payload.accent_color or "#0EA5E9",
                nav_json or "[]",
                sec_json or "[]",
                contact_json or "{}",
                footer_json or "{}",
                now,
            ],
        )
    else:
        await tenant_db.execute(
            """
            UPDATE tenant_websites
            SET template_key = COALESCE(?, template_key),
                site_title = COALESCE(?, site_title),
                tagline = COALESCE(?, tagline),
                hero_title = COALESCE(?, hero_title),
                hero_subtitle = COALESCE(?, hero_subtitle),
                secondary_color = COALESCE(?, secondary_color),
                accent_color = COALESCE(?, accent_color),
                navigation_json = COALESCE(?, navigation_json),
                sections_json = COALESCE(?, sections_json),
                contact_json = COALESCE(?, contact_json),
                footer_json = COALESCE(?, footer_json),
                updated_at = ?
            WHERE tenant_id = ?
            """,
            [
                payload.template_key,
                _sanitize_text(payload.site_title, 255) if payload.site_title is not None else None,
                _sanitize_text(payload.tagline, 512) if payload.tagline is not None else None,
                _sanitize_text(payload.hero_title, 255) if payload.hero_title is not None else None,
                _sanitize_text(payload.hero_subtitle, 2000) if payload.hero_subtitle is not None else None,
                payload.secondary_color,
                payload.accent_color,
                nav_json,
                sec_json,
                contact_json,
                footer_json,
                now,
                tid,
            ],
        )
    return {"status": "updated", "tenant_id": tid}


@router.post("/api/tenant-admin/website/publish")
async def publish_tenant_website(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    now = _utc_now()
    await tenant_db.execute(
        "UPDATE tenant_websites SET status = 'published', published_at = ?, updated_at = ? WHERE tenant_id = ?",
        [now, now, tenant_ctx.tenant_id],
    )
    return {"status": "published"}


@router.post("/api/tenant-admin/website/suspend")
async def suspend_tenant_website(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    now = _utc_now()
    await tenant_db.execute(
        "UPDATE tenant_websites SET status = 'suspended', updated_at = ? WHERE tenant_id = ?",
        [now, tenant_ctx.tenant_id],
    )
    return {"status": "suspended"}


@router.post("/api/tenant-admin/website/restore")
async def restore_tenant_website(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    now = _utc_now()
    await tenant_db.execute(
        "UPDATE tenant_websites SET status = 'published', updated_at = ? WHERE tenant_id = ?",
        [now, tenant_ctx.tenant_id],
    )
    return {"status": "published"}


def _format_website_response(tenant_ctx: TenantContext, s: dict, w: Optional[dict]) -> Dict[str, Any]:
    tid = tenant_ctx.tenant_id
    if not w:
        return {
            "tenant_id": tid,
            "slug": tenant_ctx.slug,
            "status": "published",
            "template_key": s.get("template_key") or "academic_lab",
            "brand_name": s.get("brand_name") or "EI HUB TECH",
            "logo_url": s.get("logo_url"),
            "primary_color": s.get("primary_color") or "#0B1F4A",
            "secondary_color": "#1E40AF",
            "accent_color": "#0EA5E9",
            "site_title": s.get("brand_name") or "EI HUB TECH",
            "tagline": "",
            "hero_title": f"Welcome to {s.get('brand_name') or 'EI HUB TECH'}",
            "hero_subtitle": "",
            "navigation": [],
            "sections": [],
            "contact": {},
            "footer": {},
        }
    return {
        "tenant_id": tid,
        "slug": tenant_ctx.slug,
        "status": w.get("status"),
        "template_key": w.get("template_key"),
        "brand_name": s.get("brand_name") or w.get("site_title"),
        "logo_url": s.get("logo_url"),
        "primary_color": s.get("primary_color") or "#0B1F4A",
        "secondary_color": w.get("secondary_color") or "#1E40AF",
        "accent_color": w.get("accent_color") or "#0EA5E9",
        "site_title": w.get("site_title"),
        "tagline": w.get("tagline"),
        "hero_title": w.get("hero_title"),
        "hero_subtitle": w.get("hero_subtitle"),
        "navigation": json.loads(w.get("navigation_json") or "[]"),
        "sections": json.loads(w.get("sections_json") or "[]"),
        "contact": json.loads(w.get("contact_json") or "{}"),
        "footer": json.loads(w.get("footer_json") or "{}"),
    }


@router.get("/api/tenant-admin/website/preview")
async def preview_tenant_website(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    """Authenticated tenant-admin-only preview (supports draft and suspended websites)."""
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    settings_rows = await tenant_db.query(
        "SELECT brand_name, logo_url, primary_color, template_key FROM tenant_settings WHERE tenant_id = ? LIMIT 1",
        [tid],
    )
    site_rows = await tenant_db.query("SELECT * FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tid])
    s = settings_rows[0] if settings_rows else {}
    w = site_rows[0] if site_rows else None
    return _format_website_response(tenant_ctx, s, w)


@router.get("/api/public/website")
async def get_public_website(
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    """Publicly serve ONLY published website configuration for the resolved tenant."""
    tid = tenant_ctx.tenant_id
    settings_rows = await tenant_db.query(
        "SELECT brand_name, logo_url, primary_color, template_key FROM tenant_settings WHERE tenant_id = ? LIMIT 1",
        [tid],
    )
    site_rows = await tenant_db.query("SELECT * FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tid])
    s = settings_rows[0] if settings_rows else {}
    w = site_rows[0] if site_rows else None
    if w and w.get("status") == "suspended":
        raise HTTPException(status_code=503, detail="This tenant website is currently suspended.")
    if w and w.get("status") != "published":
        raise HTTPException(status_code=404, detail="Website is not published yet.")
    return _format_website_response(tenant_ctx, s, w)


@router.get("/api/tenant-admin/roles")
async def list_tenant_roles(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    rows = await tenant_db.query("SELECT * FROM tenant_roles WHERE tenant_id = ? ORDER BY is_system DESC, role_key ASC", [tenant_ctx.tenant_id])
    for r in rows:
        r["permissions"] = _safe_json_loads(r.get("permissions_json"), [])
    return {"items": rows}


@router.post("/api/tenant-admin/roles", status_code=201)
async def create_or_update_tenant_role(
    payload: RolePayload,
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    role_key = re.sub(r"[^a-z0-9_]", "", payload.role_key.strip().lower())
    if not role_key:
        raise HTTPException(status_code=400, detail="Invalid role_key.")
    now = _utc_now()
    perms_json = json.dumps([_sanitize_text(p, 64) for p in payload.permissions[:50]])
    existing = await tenant_db.query("SELECT id FROM tenant_roles WHERE tenant_id = ? AND role_key = ? LIMIT 1", [tid, role_key])
    if existing:
        await tenant_db.execute(
            "UPDATE tenant_roles SET display_name = ?, permissions_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
            [_sanitize_text(payload.display_name, 128), perms_json, now, existing[0]["id"], tid],
        )
        return {"id": existing[0]["id"], "role_key": role_key, "status": "updated"}
    rid = f"role_{uuid.uuid4().hex[:12]}"
    await tenant_db.execute(
        "INSERT INTO tenant_roles (id, tenant_id, role_key, display_name, permissions_json, is_system, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
        [rid, tid, role_key, _sanitize_text(payload.display_name, 128), perms_json, now, now],
    )
    return {"id": rid, "role_key": role_key, "status": "created"}


@router.get("/api/tenant-admin/audit-logs")
async def list_tenant_audit_logs(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    rows = await tenant_db.query(
        "SELECT * FROM audit_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?",
        [tenant_ctx.tenant_id, limit, offset],
    )
    return {"items": rows, "limit": limit, "offset": offset}


@router.get("/api/tenant-admin/email-logs")
async def list_tenant_email_logs(
    limit: int = Query(default=50, ge=1, le=200),
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    rows = await tenant_db.query(
        "SELECT * FROM email_logs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?",
        [tenant_ctx.tenant_id, limit],
    )
    return {"items": rows}


@router.get("/api/tenant-admin/export")
async def export_tenant_data(
    user: dict = Depends(tenant_admin_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    return {
        "tenant_id": tid,
        "exported_at": _utc_now(),
        "profiles": await tenant_db.query("SELECT id, email, full_name, role, department, is_active, created_at FROM profiles WHERE tenant_id = ?", [tid]),
        "components": await tenant_db.query("SELECT * FROM components WHERE tenant_id = ?", [tid]),
        "requests": await tenant_db.query("SELECT * FROM requests WHERE tenant_id = ?", [tid]),
        "purchase_orders": await tenant_db.query("SELECT * FROM purchase_orders WHERE tenant_id = ?", [tid]),
    }
