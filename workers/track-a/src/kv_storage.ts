import type { AuthenticatedUser } from "./auth.ts";
import { HttpError, type TenantContext, type TenantScopedDB } from "./tenant.ts";

export const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // 2 MiB (matches storage.py)
export const KV_FREE_DAILY_WRITE_LIMIT = 1000;
export const KV_FREE_DAILY_DELETE_LIMIT = 1000;
export const KV_FREE_STORAGE_LIMIT_BYTES = 1024 * 1024 * 1024; // 1 GiB

export const ALLOWED_MIME_TYPES: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "application/pdf": ".pdf",
};

export function verifyMagicBytes(data: Uint8Array, mimeType: string): boolean {
  if (mimeType === "image/png") {
    return (
      data.length >= 8 &&
      data[0] === 0x89 &&
      data[1] === 0x50 &&
      data[2] === 0x4e &&
      data[3] === 0x47 &&
      data[4] === 0x0d &&
      data[5] === 0x0a &&
      data[6] === 0x1a &&
      data[7] === 0x0a
    );
  }
  if (mimeType === "image/jpeg") {
    return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
  }
  if (mimeType === "image/webp") {
    if (data.length < 12) return false;
    const riff = String.fromCharCode(data[0], data[1], data[2], data[3]);
    const webp = String.fromCharCode(data[8], data[9], data[10], data[11]);
    return riff === "RIFF" && webp === "WEBP";
  }
  if (mimeType === "application/pdf") {
    if (data.length < 5) return false;
    return String.fromCharCode(data[0], data[1], data[2], data[3], data[4]) === "%PDF-";
  }
  return false;
}

function sanitizeFilename(name: string, fallback: string): string {
  const base = name.split(/[/\\]/).pop() || fallback;
  const cleaned = base.replace(/[^\w.\- ]+/g, "_").trim();
  return (cleaned || fallback).slice(0, 200);
}

function tenantKvPrefix(tenantId: string): string {
  const safeTid = tenantId.replace(/[^a-zA-Z0-9_-]/g, "");
  if (!safeTid || safeTid !== tenantId) {
    throw new HttpError(400, "Invalid tenant namespace.");
  }
  return `${safeTid}/`;
}

export async function handleKvUpload(
  request: Request,
  user: AuthenticatedUser,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  db: D1Database,
  kv: KVNamespace | undefined,
  maxKvStorageBytes = KV_FREE_STORAGE_LIMIT_BYTES,
): Promise<Record<string, unknown>> {
  if (!kv) {
    throw new HttpError(503, "KV storage binding not configured.");
  }

  const contentType = request.headers.get("content-type") || "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    throw new HttpError(400, "Expected multipart/form-data upload.");
  }

  const form = await request.formData();
  const fileEntry = form.get("file");
  if (!fileEntry || typeof fileEntry === "string") {
    throw new HttpError(400, "Missing file field.");
  }
  const file = fileEntry as File;
  const purposeRaw = String(form.get("purpose") || "general");
  const cleanPurpose = purposeRaw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || "general";

  if ((cleanPurpose === "website_logo" || cleanPurpose === "website_asset") && user.role !== "admin") {
    throw new HttpError(403, "Only tenant admins can upload public website assets.");
  }

  const mime = (file.type || "").trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES[mime]) {
    throw new HttpError(400, "Unsupported file type. Allowed: PNG, JPEG, WEBP, PDF.");
  }

  if (file.size === 0) {
    throw new HttpError(400, "Empty file upload rejected.");
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, "File exceeds 2 MB per-file upload limit.");
  }

  const buf = new Uint8Array(await file.arrayBuffer());
  if (buf.byteLength === 0) {
    throw new HttpError(400, "Empty file upload rejected.");
  }
  if (buf.byteLength > MAX_UPLOAD_BYTES) {
    throw new HttpError(413, "File exceeds 2 MB per-file upload limit.");
  }
  if (!verifyMagicBytes(buf, mime)) {
    throw new HttpError(400, "File content does not match declared MIME type.");
  }

  // Enforce global KV Free 1 GiB ceiling + per-tenant plan quota
  const globalRow = await db.prepare("SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tenant_files").first<{ total: number }>();
  const globalUsed = Number(globalRow?.total ?? 0);
  if (globalUsed + buf.byteLength > maxKvStorageBytes) {
    throw new HttpError(507, "KV free-tier storage limit reached.");
  }

  const usedRow = await tdb.first<{ total: number }>(
    "SELECT COALESCE(SUM(size_bytes), 0) AS total FROM tenant_files WHERE tenant_id = ?",
    [tenantCtx.tenantId],
  );
  const usedBytes = Number(usedRow?.total ?? 0);
  const planRow = await db
    .prepare("SELECT p.max_storage_mb FROM tenants t JOIN tenant_plans p ON t.plan_id = p.id WHERE t.id = ? LIMIT 1")
    .bind(tenantCtx.tenantId)
    .first<{ max_storage_mb: number }>();
  const maxMb = Number(planRow?.max_storage_mb ?? 1024);
  if (maxMb > 0 && usedBytes + buf.byteLength > maxMb * 1024 * 1024) {
    throw new HttpError(413, "Tenant storage quota exceeded.");
  }

  const fileId = `file_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const ext = ALLOWED_MIME_TYPES[mime];
  const storedName = `${fileId}${ext}`;
  const prefix = tenantKvPrefix(tenantCtx.tenantId);
  const kvKey = `${prefix}${storedName}`;
  const origName = sanitizeFilename(file.name || storedName, storedName);
  const now = new Date().toISOString();

  await kv.put(kvKey, buf, {
    metadata: {
      tenant_id: tenantCtx.tenantId,
      mime_type: mime,
      size_bytes: buf.byteLength,
      created_at: now,
    },
  });

  try {
    await tdb.run(
      "INSERT INTO tenant_files (id, tenant_id, uploaded_by_uid, original_filename, stored_filename, storage_path, mime_type, size_bytes, purpose, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [fileId, tenantCtx.tenantId, user.firebase_uid, origName, storedName, kvKey, mime, buf.byteLength, cleanPurpose, now],
    );
  } catch (err) {
    await kv.delete(kvKey).catch(() => {});
    throw err;
  }

  return {
    id: fileId,
    tenant_id: tenantCtx.tenantId,
    original_filename: origName,
    mime_type: mime,
    size_bytes: buf.byteLength,
    purpose: cleanPurpose,
    url: `/api/storage/files/${fileId}`,
  };
}

export async function handleKvDownload(
  fileId: string,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  kv: KVNamespace | undefined,
  user?: AuthenticatedUser,
): Promise<{ data: ArrayBuffer; mimeType: string; filename: string }> {
  if (!kv) {
    throw new HttpError(503, "KV storage binding not configured.");
  }
  const rec = await tdb.getById<{
    id: string;
    storage_path: string;
    mime_type: string;
    original_filename: string;
    uploaded_by_uid?: string;
    purpose?: string;
  }>("tenant_files", fileId);
  if (!rec) {
    throw new HttpError(404, "File not found.");
  }
  if (user && user.role !== "admin" && !user.is_platform_admin) {
    const isOwner = rec.uploaded_by_uid === user.firebase_uid || rec.uploaded_by_uid === user.id;
    const isSharedTenantAsset =
      rec.purpose === "website_asset" ||
      rec.purpose === "website_logo" ||
      rec.purpose === "component_image";
    if (!isOwner && !isSharedTenantAsset) {
      throw new HttpError(403, "Forbidden: you may only access your own uploaded files.");
    }
  }

  const prefix = tenantKvPrefix(tenantCtx.tenantId);
  if (!rec.storage_path.startsWith(prefix)) {
    throw new HttpError(403, "Storage namespace isolation violation.");
  }

  const data = await kv.get(rec.storage_path, "arrayBuffer");
  if (!data) {
    // Eventual consistency: D1 metadata exists, KV object still propagating or missing
    throw new HttpError(503, "File is temporarily unavailable (KV propagation delay). Please retry.");
  }

  return { data, mimeType: rec.mime_type, filename: rec.original_filename };
}

export async function handleKvDelete(
  fileId: string,
  user: AuthenticatedUser,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  kv: KVNamespace | undefined,
): Promise<{ status: string; id: string }> {
  if (!kv) {
    throw new HttpError(503, "KV storage binding not configured.");
  }
  const rec = await tdb.getById<{
    id: string;
    uploaded_by_uid: string;
    storage_path: string;
  }>("tenant_files", fileId);
  if (!rec) {
    throw new HttpError(404, "File not found.");
  }
  if (user.role !== "admin" && rec.uploaded_by_uid !== user.firebase_uid) {
    throw new HttpError(403, "Only file owner or tenant admin can delete this file.");
  }

  // Delete authoritative D1 metadata first so stale KV reads cannot authorize access
  await tdb.deleteById("tenant_files", fileId);
  const prefix = tenantKvPrefix(tenantCtx.tenantId);
  if (rec.storage_path.startsWith(prefix)) {
    await kv.delete(rec.storage_path);
  }
  return { status: "deleted", id: fileId };
}

export async function handleKvCleanupOrphans(
  user: AuthenticatedUser,
  tenantCtx: TenantContext,
  tdb: TenantScopedDB,
  kv: KVNamespace | undefined,
): Promise<{ status: string; removed_orphans: number }> {
  if (!kv) {
    throw new HttpError(503, "KV storage binding not configured.");
  }
  if (user.role !== "admin") {
    throw new HttpError(403, "Admin privileges required.");
  }
  const prefix = tenantKvPrefix(tenantCtx.tenantId);
  const rows = await tdb.all<{ storage_path: string }>(
    "SELECT storage_path FROM tenant_files WHERE tenant_id = ?",
    [tenantCtx.tenantId],
  );
  const known = new Set(rows.map((r) => r.storage_path));

  let removed = 0;
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix, limit: 1000, cursor });
    for (const key of page.keys) {
      if (!known.has(key.name)) {
        await kv.delete(key.name);
        removed += 1;
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  return { status: "cleaned", removed_orphans: removed };
}
