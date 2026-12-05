# EI HUB TECH — Final Storage Security Audit (Post-Remediation)

**Audit Date:** 2026-12-05  
**Scope:** `backend/app/api/routes/storage.py` (`/api/storage/*`).

---

## 1. Finding `AUDIT-03` — **RESOLVED**
- **ID:** `AUDIT-03`
- **Severity:** **MEDIUM**
- **Affected File & Function:** `backend/app/api/routes/storage.py` — `get_public_website_asset` (`/api/storage/public/{file_id}`) & `upload_tenant_file`; `TenantWebsiteManager.tsx`
- **Reproduction Steps:** Upload a `website_logo` PNG as tenant admin, then request `/api/storage/public/{id}` unauthenticated vs `/api/storage/files/{id}` (private) and `purpose = 'general'` on `/public/`.
- **Security Impact:** Previously, all uploaded files required Bearer auth, blocking public `/site` logos.
- **Evidence (Post-Fix):** Regression test `test_audit_03_public_website_assets_vs_private_files` **PASSED**:
  - Students cannot upload `website_logo` (`403`).
  - Unauthenticated `/api/storage/public/{logo_id}` returns `200` ONLY when `purpose IN ('website_logo', 'website_asset')`, MIME is PNG/JPEG/WEBP, and `tenant_websites.status == 'published'`.
  - Unauthenticated `/api/storage/public/{priv_id}` (`purpose='general'`) returns `404`.
  - Unauthenticated `/api/storage/files/{priv_id}` returns `401`; cross-tenant user returns `403`.
- **Recommended Remediation:** Separate `/api/storage/public/{file_id}` for published website image assets while keeping `/api/storage/files/{file_id}` authenticated and tenant-scoped. *(Applied)*
- **Retest Result:** **RESOLVED & VERIFIED**.
