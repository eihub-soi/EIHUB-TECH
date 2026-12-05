# EI HUB TECH — Phase A API Tenant Coverage Inventory

Every route in `backend/app/main.py` and `backend/app/api/routes/import_data.py` was inspected for:
1. **Tenant Resolution** (`get_tenant_context` / `request.state.tenant`)
2. **Authentication** (`get_current_user` / `require_admin` / `require_faculty_or_admin` / `CRON_SECRET`)
3. **Tenant Membership Verification** (`verify_tenant_membership` + DB `tenant_id` check)
4. **Tenant-Scoped DB Access** (`TenantScopedDB` or explicit `tenant_id` filtering)
5. **Authorization & Cross-Tenant IDOR Protection**

> **Critical Systemic Finding:** `_extract_profile_dict()` and `resolve_profile_by_identity()` in `backend/app/main.py` do **not** select or populate `tenant_id` on `current_user`. Because `verify_tenant_membership(user, tenant_ctx)` only raises HTTP 403 `if user_tenant and user_tenant != tenant_ctx.tenant_id`, membership verification is a **no-op for all real Firebase-authenticated users** (only effective when tests inject `tenant_id` into `dependency_overrides`). Additionally, `TenantScopedDB` (`get_tenant_db`) is imported and defined in `main.py`, but **0 endpoints** use it.

---

## Complete Endpoint Inventory

| Method | Path | Tenant Resolution | Auth | Membership Check | DB Tenant Scope | Cross-Tenant IDOR / Gap Status |
|---|---|---|---|---|---|---|
| `GET` | `/api/public/tenant-config` | `get_tenant_context` | Public | N/A | `WHERE tenant_id = ?` | **PASS** (note: `except Exception: pass` falls back to default config) |
| `POST` | `/api/auth/reset-link` | None (middleware only) | Public | N/A | None (`LOWER(email) = ?`) | **FAIL** — unscoped `profiles` lookup; uses global `FRONTEND_URL` |
| `POST` | `/api/auth/otp` | None | Public | N/A | None (`otp_verifications`) | **FAIL** — hardcoded `@kgkite.ac.in`; `otp_verifications` missing `tenant_id` |
| `POST` | `/api/auth/otp/verify` | None | Public | N/A | None (`otp_verifications`) | **FAIL** — `otp_verifications` query/update missing `tenant_id` |
| `GET` | `/api/health` | None | Public | N/A | N/A | **PASS** (system health) |
| `GET` | `/api/components` | `get_tenant_context` | Public | None | `WHERE tenant_id = ?` + cache key | **PARTIAL** — read/cache scoped, no membership check (public catalog) |
| `POST` | `/api/components` | None | `require_admin` | None | None | **FAIL** — inserts without `tenant_id` (defaults to `tenant_kgisl_eihub`); global duplicate name check |
| `PUT` | `/api/components/{id}` | None | `require_admin` | None | None (`WHERE id = ?`) | **FAIL** — cross-tenant IDOR (`test_gap_update_component_cross_tenant_idor`) |
| `DELETE` | `/api/components/{id}` | None | `require_admin` | None | None (`WHERE id = ?`) | **FAIL** — cross-tenant IDOR |
| `GET` | `/api/requests` | `get_tenant_context` | `get_current_user` | `verify_tenant_membership` (no-op for real JWT) | `WHERE r.tenant_id = ?` + JOINs + cache key | **PARTIAL** — SQL & cache scoped, but real JWT `user` lacks `tenant_id` |
| `GET` | `/api/requests/verify/{requestCode}` | None | Optional `get_current_user` | None | None | **FAIL** — unscoped receipt lookup; hardcoded `"KGiSL Institute of Technology"` |
| `POST` | `/api/requests/submit` | None | `get_current_user` | None | None | **FAIL** — borrows from any tenant's `component_id`; inserts without `tenant_id` |
| `POST` | `/api/requests/{id}/approve` | None | `require_faculty_or_admin` | None | None (`WHERE r.id = ?`) | **FAIL** — cross-tenant IDOR |
| `POST` | `/api/requests/{id}/reject` | None | `require_faculty_or_admin` | None | None (`WHERE r.id = ?`) | **FAIL** — cross-tenant IDOR |
| `POST` | `/api/requests/{id}/return-request` | None | `get_current_user` | None | None (`WHERE r.id = ?`) | **FAIL** — cross-tenant IDOR for faculty/admin |
| `POST` | `/api/requests/{id}/return-process` | None | `require_faculty_or_admin` | None | None (`WHERE r.id = ?`) | **FAIL** — cross-tenant IDOR |
| `GET` | `/api/profiles` | `get_tenant_context` | `get_current_user` | `verify_tenant_membership` + row check | `profile_row["tenant_id"] != tenant_ctx.tenant_id` | **PARTIAL** — `resolve_profile_by_identity` itself is unscoped |
| `POST` | `/api/profiles/sync` | None | `get_sync_identity` | None | None | **FAIL** — unscoped lookup/insert/update; hardcoded institution fallback |
| `GET` | `/api/auth/me` | None | `get_current_user` | None | None (`WHERE id = ?` / `firebase_uid = ?`) | **FAIL** — unscoped |
| `GET` | `/api/admin/profiles` | None | `require_admin` | None | None (`SELECT * FROM profiles`) | **FAIL** — leaks all tenants' profiles (`test_gap_admin_profiles_leaks_cross_tenant_profiles`) |
| `GET` | `/api/profiles/{id}` | None | `get_current_user` | None | None (`resolve_target_profile`) | **FAIL** — cross-tenant IDOR for faculty/admin |
| `PUT` | `/api/profiles/{id}` | None | `get_current_user` | None | None (`resolve_target_profile`) | **FAIL** — cross-tenant IDOR for admin |
| `DELETE` | `/api/profiles/{id}` | None | `get_current_user` | None | None (`resolve_target_profile`) | **FAIL** — cross-tenant IDOR for admin |
| `GET` | `/api/account-deletions` | None | `require_admin` | None | None (`account_deletion_jobs`) | **FAIL** — lists all tenants' deletion jobs |
| `POST` | `/api/account-deletions/{op_id}/retry` | None | `require_admin` | None | None | **FAIL** — cross-tenant IDOR |
| `POST` | `/api/account-deletions/process-pending` | None | `require_admin` | None | None | **FAIL** — processes all tenants' jobs |
| `GET/POST` | `/api/cron/process-account-deletions` | None | `CRON_SECRET` | N/A (system) | Global job queue | **PARTIAL** — system cron, processes jobs globally |
| `POST` | `/api/profiles/{id}/retry-sync` | None | `require_admin` | None | None (`resolve_target_profile`) | **FAIL** — cross-tenant IDOR |
| `POST` | `/api/activity-logs` | None | `get_current_user` | None | None (`audit_logs` + global list) | **FAIL** — writes without `tenant_id` |
| `GET` | `/api/activity-logs` | None | `require_faculty_or_admin` | None | None (`SELECT * FROM audit_logs`) | **FAIL** — leaks all tenants' audit logs |
| `GET` | `/api/notifications` | None | `get_current_user` | None | None (`WHERE user_id = ?`) | **FAIL** — missing `tenant_id` filter + global `in_memory_notifications` |
| `POST/PUT` | `/api/notifications/{id}/read` | None | `get_current_user` | None | None (`WHERE id = ? AND user_id = ?`) | **FAIL** — missing `tenant_id` |
| `POST/PUT` | `/api/notifications/read-all` | None | `get_current_user` | None | None (`WHERE user_id = ?`) | **FAIL** — missing `tenant_id` |
| `GET` | `/api/purchase-orders` | `get_tenant_context` | `require_admin` | `verify_tenant_membership` (no-op for real JWT) | `WHERE tenant_id = ?` | **PARTIAL** — SQL scoped, real JWT `user` lacks `tenant_id` |
| `POST` | `/api/purchase-orders` | None | `require_admin` | None | None | **FAIL** — inserts without `tenant_id`; updates any tenant's `components` |
| `PUT` | `/api/purchase-orders/{po_id}` | None | `require_admin` | None | None (`WHERE id = ?`) | **FAIL** — cross-tenant IDOR |
| `DELETE` | `/api/purchase-orders/{po_id}` | None | `require_admin` | None | None (`WHERE id = ?`) | **FAIL** — cross-tenant IDOR |
| `GET/POST` | `/api/cron/check-reminders` | None | `CRON_SECRET` | N/A (system) | None | **FAIL** — reminder joins/logs omit `tenant_id` |
| `GET` | `/api/admin/system-overview` | None | `require_admin` | None | None | **FAIL** — aggregates `profiles` and `requests` across all tenants |
| `GET` | `/api/admin/reports/preview-pdf` | None | `require_faculty_or_admin` | None | None (`fetch_filtered_report_data`) | **FAIL** — exports all tenants' data |
| `GET` | `/api/admin/reports/download-csv` | None | `require_faculty_or_admin` | None | None (`fetch_filtered_report_data`) | **FAIL** — exports all tenants' data |
| `GET` | `/api/admin/reports/download-sql` | None | `require_faculty_or_admin` | None | None (`fetch_filtered_report_data`) | **FAIL** — exports all tenants' data |
| `POST` | `/api/admin/reports/email-pdf` | None | `require_faculty_or_admin` | None | None (`generate_report_pdf_bytes`) | **FAIL** — exports all tenants' data |
| `GET` | `/api/admin/components/import/template` | None | `require_admin` | None | N/A | **PASS** (static CSV template) |
| `POST` | `/api/admin/components/import/preview` | None | `require_admin` | None | None | **FAIL** — checks duplicates across all tenants |
| `POST` | `/api/admin/components/import/confirm` | None | `require_admin` | None | None | **FAIL** — inserts without `tenant_id`; updates any tenant's `existing_id` |
| `POST` | `/api/purchases/import/preview` | None | `require_admin` | None | None | **FAIL** — delegates to unscoped `import_data.purchase_ocr` |
| `POST` | `/api/purchases/import/confirm` | None | `require_admin` | None | None | **FAIL** — delegates to unscoped `import_data.purchase_confirm` |
| `POST` | `/api/imports/components/analyze` | None | `require_admin` | None | N/A | **PARTIAL** — no DB query, but no membership check |
| `POST` | `/api/imports/components/verify` | None | `require_admin` | None | None | **FAIL** — queries all `components` |
| `POST` | `/api/imports/components/commit` | None | `require_admin` | None | None | **FAIL** — updates/inserts `components` without `tenant_id` |
| `POST` | `/api/imports/purchase/ocr` | None | `require_admin` | None | None | **FAIL** — queries `purchase_invoices`, `purchase_orders`, `suppliers`, `components` unscoped |
| `POST` | `/api/imports/purchase/verify` | None | `require_admin` | None | None | **FAIL** — queries all `components` |
| `POST` | `/api/imports/purchase/confirm` | None | `require_admin` | None | None | **FAIL** — inserts/updates `purchase_invoices`, `purchase_invoice_items`, `purchase_orders`, `components` unscoped |
