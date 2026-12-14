"""
Tenant-Scoped File Storage & Management (/api/storage/*).
Zero-cost (₹0) implementation using tenant-isolated local storage namespaces
and D1/SQLite `tenant_files` metadata with strict MIME, magic-byte, size,
path-traversal, quota, and ownership enforcement.
"""
from __future__ import annotations

import os
import uuid
from datetime import datetime, timezone
from typing import Dict, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from app.tenant import TenantContext, TenantScopedDB

router = APIRouter(prefix="/api/storage", tags=["Tenant Storage"])

MAX_UPLOAD_BYTES = 2 * 1024 * 1024  # 2 MB (safe for Vercel 4.5 MB & Render 512 MB RAM)
ALLOWED_MIME_TYPES: Dict[str, str] = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/webp": ".webp",
    "application/pdf": ".pdf",
}


def _storage_root() -> str:
    root = os.environ.get("TENANT_STORAGE_ROOT") or os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))),
        "storage",
        "tenants",
    )
    return os.path.realpath(root)


def _tenant_dir(tenant_id: str) -> str:
    safe_tid = "".join(c for c in tenant_id if c.isalnum() or c in ("_", "-"))
    if not safe_tid or safe_tid != tenant_id:
        raise HTTPException(status_code=400, detail="Invalid tenant namespace.")
    root = _storage_root()
    target = os.path.realpath(os.path.join(root, safe_tid))
    if not target.startswith(root + os.sep) and target != root:
        raise HTTPException(status_code=403, detail="Storage namespace traversal denied.")
    os.makedirs(target, exist_ok=True)
    return target


def _verify_magic_bytes(data: bytes, mime_type: str) -> bool:
    if mime_type == "image/png":
        return data.startswith(b"\x89PNG\r\n\x1a\n")
    if mime_type == "image/jpeg":
        return data.startswith(b"\xff\xd8\xff")
    if mime_type == "image/webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    if mime_type == "application/pdf":
        return data.startswith(b"%PDF-")
    return False


def _auth_dep():
    from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

    bearer = HTTPBearer(auto_error=False)

    async def _dep(credentials: Optional[HTTPAuthorizationCredentials] = Depends(bearer)):
        from app.main import app, get_current_user

        override = app.dependency_overrides.get(get_current_user)
        if override is not None:
            import inspect

            res = override()
            return await res if inspect.isawaitable(res) else res
        return await get_current_user(credentials)

    return _dep


storage_user_dep = _auth_dep()


def _ctx_dep() -> TenantContext:
    from app.main import _CURRENT_TENANT_CTX

    ctx = _CURRENT_TENANT_CTX.get()
    if not isinstance(ctx, TenantContext) or not ctx.tenant_id:
        raise HTTPException(status_code=403, detail="Tenant context missing.")
    return ctx


def _tdb_dep(tenant_ctx: TenantContext = Depends(_ctx_dep)) -> TenantScopedDB:
    from app.main import db_execute, db_query

    return TenantScopedDB(tenant_ctx.tenant_id, db_query, db_execute)


@router.get("/files")
async def list_tenant_files(
    user: dict = Depends(storage_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    rows = await tenant_db.query(
        "SELECT id, tenant_id, uploaded_by_uid, original_filename, mime_type, size_bytes, purpose, created_at FROM tenant_files WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100",
        [tenant_ctx.tenant_id],
    )
    total_bytes = sum(int(r.get("size_bytes") or 0) for r in rows)
    return {"items": rows, "total_bytes": total_bytes}


@router.post("/upload", status_code=201)
async def upload_tenant_file(
    file: UploadFile = File(...),
    purpose: str = Form(default="general"),
    user: dict = Depends(storage_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import db_query, verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    clean_purpose = "".join(c for c in purpose if c.isalnum() or c in ("_", "-"))[:64] or "general"
    is_public_asset = clean_purpose in ("website_logo", "website_asset")
    if is_public_asset:
        role = (user.get("role") or "").strip().lower()
        if role not in ("admin", "super_admin"):
            raise HTTPException(status_code=403, detail="Only tenant admins can upload public website assets.")

    mime = (file.content_type or "").strip().lower()
    if mime not in ALLOWED_MIME_TYPES:
        raise HTTPException(status_code=400, detail="Unsupported file type. Allowed: PNG, JPEG, WEBP, PDF.")

    data = await file.read(MAX_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(status_code=400, detail="Empty file upload rejected.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 2 MB per-file upload limit.")
    if not _verify_magic_bytes(data, mime):
        raise HTTPException(status_code=400, detail="File content does not match declared MIME type.")

    # Check tenant quota
    used_rows = await tenant_db.query("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tenant_files WHERE tenant_id = ?", [tid])
    used_bytes = int(used_rows[0]["total"])
    plan_rows = await db_query(
        "SELECT p.max_storage_mb FROM tenants t JOIN tenant_plans p ON t.plan_id = p.id WHERE t.id = ? LIMIT 1",
        [tid],
    )
    max_mb = int(plan_rows[0]["max_storage_mb"]) if plan_rows else 2048
    if used_bytes + len(data) > max_mb * 1024 * 1024:
        raise HTTPException(status_code=413, detail="Tenant storage quota exceeded.")

    t_dir = _tenant_dir(tid)
    file_id = f"file_{uuid.uuid4().hex[:16]}"
    ext = ALLOWED_MIME_TYPES[mime]
    stored_name = f"{file_id}{ext}"
    abs_path = os.path.realpath(os.path.join(t_dir, stored_name))
    if not abs_path.startswith(t_dir + os.sep):
        raise HTTPException(status_code=403, detail="Unsafe file path rejected.")

    with open(abs_path, "wb") as f:
        f.write(data)

    orig_name = os.path.basename(file.filename or stored_name)[:200]
    now = datetime.now(timezone.utc).isoformat()
    uid = (user.get("uid") or user.get("firebase_uid") or "").strip()

    await tenant_db.execute(
        """
        INSERT INTO tenant_files (
            id, tenant_id, uploaded_by_uid, original_filename, stored_filename,
            storage_path, mime_type, size_bytes, purpose, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        [file_id, tid, uid, orig_name, stored_name, abs_path, mime, len(data), clean_purpose, now],
    )
    return {
        "id": file_id,
        "tenant_id": tid,
        "original_filename": orig_name,
        "mime_type": mime,
        "size_bytes": len(data),
        "purpose": clean_purpose,
        "url": f"/api/storage/public/{file_id}" if is_public_asset else f"/api/storage/files/{file_id}",
    }


@router.get("/public/{file_id}")
async def get_public_website_asset(
    file_id: str,
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    """Serve ONLY public website image assets for a published tenant website."""
    tid = tenant_ctx.tenant_id
    site_rows = await tenant_db.query("SELECT status FROM tenant_websites WHERE tenant_id = ? LIMIT 1", [tid])
    if not site_rows or site_rows[0].get("status") != "published":
        raise HTTPException(status_code=404, detail="Website asset not publicly available.")
    rows = await tenant_db.query(
        "SELECT * FROM tenant_files WHERE id = ? AND tenant_id = ? AND purpose IN ('website_logo', 'website_asset') AND mime_type IN ('image/png', 'image/jpeg', 'image/webp') LIMIT 1",
        [file_id, tid],
    )
    if not rows:
        raise HTTPException(status_code=404, detail="Public website asset not found.")
    rec = rows[0]
    t_dir = _tenant_dir(tid)
    abs_path = os.path.realpath(rec["storage_path"])
    if not abs_path.startswith(t_dir + os.sep) or not os.path.isfile(abs_path):
        raise HTTPException(status_code=404, detail="Stored file unavailable.")
    return FileResponse(abs_path, media_type=rec["mime_type"], filename=rec["original_filename"])


@router.get("/files/{file_id}")
async def download_tenant_file(
    file_id: str,
    user: dict = Depends(storage_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    rows = await tenant_db.query("SELECT * FROM tenant_files WHERE id = ? AND tenant_id = ? LIMIT 1", [file_id, tid])
    if not rows:
        raise HTTPException(status_code=404, detail="File not found.")
    rec = rows[0]
    t_dir = _tenant_dir(tid)
    abs_path = os.path.realpath(rec["storage_path"])
    if not abs_path.startswith(t_dir + os.sep) or not os.path.isfile(abs_path):
        raise HTTPException(status_code=404, detail="Stored file unavailable.")
    return FileResponse(abs_path, media_type=rec["mime_type"], filename=rec["original_filename"])


@router.delete("/files/{file_id}")
async def delete_tenant_file(
    file_id: str,
    user: dict = Depends(storage_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    tid = tenant_ctx.tenant_id
    rows = await tenant_db.query("SELECT * FROM tenant_files WHERE id = ? AND tenant_id = ? LIMIT 1", [file_id, tid])
    if not rows:
        raise HTTPException(status_code=404, detail="File not found.")
    rec = rows[0]
    role = (user.get("role") or "").strip().lower()
    uid = (user.get("uid") or user.get("firebase_uid") or "").strip()
    if role not in ("admin", "super_admin") and rec.get("uploaded_by_uid") != uid:
        raise HTTPException(status_code=403, detail="Only file owner or tenant admin can delete this file.")

    abs_path = os.path.realpath(rec["storage_path"])
    t_dir = _tenant_dir(tid)
    if abs_path.startswith(t_dir + os.sep) and os.path.isfile(abs_path):
        os.remove(abs_path)
    await tenant_db.execute("DELETE FROM tenant_files WHERE id = ? AND tenant_id = ?", [file_id, tid])
    return {"status": "deleted", "id": file_id}


@router.post("/cleanup-orphans")
async def cleanup_orphan_files(
    user: dict = Depends(storage_user_dep),
    tenant_ctx: TenantContext = Depends(_ctx_dep),
    tenant_db: TenantScopedDB = Depends(_tdb_dep),
):
    from app.main import verify_tenant_membership

    verify_tenant_membership(user, tenant_ctx)
    if (user.get("role") or "").strip().lower() not in ("admin", "super_admin"):
        raise HTTPException(status_code=403, detail="Admin privileges required.")
    tid = tenant_ctx.tenant_id
    t_dir = _tenant_dir(tid)
    rows = await tenant_db.query("SELECT stored_filename FROM tenant_files WHERE tenant_id = ?", [tid])
    known = {r["stored_filename"] for r in rows}
    removed = 0
    for fname in os.listdir(t_dir):
        if fname not in known:
            fpath = os.path.realpath(os.path.join(t_dir, fname))
            if fpath.startswith(t_dir + os.sep) and os.path.isfile(fpath):
                os.remove(fpath)
                removed += 1
    return {"status": "cleaned", "removed_orphans": removed}
