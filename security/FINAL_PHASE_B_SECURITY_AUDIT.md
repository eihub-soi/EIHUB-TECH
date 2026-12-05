# EI HUB TECH — Final Phase B Security Audit (Post-Remediation)

**Audit Date:** 2026-12-05  
**Scope:** `/api/platform/*`, `/api/tenant-admin/*`, `/api/public/website`, `PublicWebsitePage.tsx`, `PlatformDashboard.tsx`, `TenantWebsiteManager.tsx`, and migrations `005`–`008`.

---

## 1. Finding `AUDIT-01` — **RESOLVED**
- **ID:** `AUDIT-01`
- **Severity:** **MEDIUM**
- **Affected File & Function:** `backend/app/api/routes/tenant_admin.py` — `get_public_website` & `preview_tenant_website`; `PublicWebsitePage.tsx`; `TenantWebsiteManager.tsx`
- **Reproduction Steps:** Set `tenant_websites.status = 'draft'` and call unauthenticated `GET /api/public/website`.
- **Security Impact:** Previously exposed draft content publicly (`200`).
- **Evidence (Post-Fix):** Probe output: `AUDIT-01_DRAFT_HTTP: 404 HERO: None`. Regression test `test_audit_01_draft_website_hidden_publicly_and_tenant_admin_preview_isolated` **PASSED** (unauthenticated `/api/public/website` returns `404`, authenticated Tenant A admin `/api/tenant-admin/website/preview` returns `200`, Tenant B admin returns `403`).
- **Recommended Remediation:** Restrict `/api/public/website` to `status == "published"` and provide authenticated `/api/tenant-admin/website/preview`. *(Applied)*
- **Retest Result** | **RESOLVED & VERIFIED**.

## 2. Finding `AUDIT-04` — **RESOLVED**
- **ID:** `AUDIT-04`
- **Severity:** **LOW**
- **Affected File & Function:** `backend/app/api/routes/platform.py` — `delete_tenant`
- **Reproduction Steps:** Simulate DB failure during `DELETE FROM profiles WHERE tenant_id = ?`.
- **Security Impact:** Previously swallowed per-table `DELETE` exceptions before deleting `tenants`.
- **Evidence (Post-Fix):** Regression test `test_audit_04_delete_tenant_aborts_on_table_delete_failure` **PASSED** (returns HTTP `500` and preserves `tenants` row).
- **Recommended Remediation:** Check `sqlite_master` for existing tables and raise HTTP `500` on any `DELETE` failure before deleting `tenants`. *(Applied)*
- **Retest Result:** **RESOLVED & VERIFIED**.
