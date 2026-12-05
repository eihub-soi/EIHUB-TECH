# EI HUB TECH — Phase A Remediation Report

**Date:** 2026-12-05  
**Budget Compliance:** ₹0 (Zero billing — free tiers & open-source only)  
**Production Safety:** Zero production D1 migrations, zero Firebase/Firestore rule or data writes, zero deployments, zero secret exposures, zero git commits/pushes.  
**Final Decision:** **APPROVED FOR INDEPENDENT RE-AUDIT**

---

## 1. Summary of Remediations

### `GAP-PA-01` — API Tenant Isolation & Membership Verification
- **Identity & Membership (`backend/app/main.py`):**
  - `_extract_profile_dict()` now populates `tenant_id` from `profiles`.
  - `resolve_profile_by_identity()` and `_verify_token_identity()` scope all `profiles` queries and `firebase_uid` bindings by `tenant_id` (via `_CURRENT_TENANT_CTX` / `get_active_tenant_id()`).
  - Replaced hardcoded `@kgkite.ac.in` checks in `_verify_token_identity()`, `send_otp()`, `sync_profile()`, and `update_profile()` with `_get_allowed_email_domains_for_tenant()` reading `tenant_settings.allowed_email_domains_json` (while preserving strict `@kgkite.ac.in` rules for `DEFAULT_TENANT_ID`).
  - `verify_tenant_membership(user, tenant_ctx)` fails closed (HTTP 403) when `user.tenant_id` mismatches `tenant_ctx.tenant_id`, when `user.tenant_id` is missing on non-default tenants, or when `user.tenant_id` is missing in production runtime.
- **Complete Route Coverage (`backend/app/main.py` & `backend/app/api/routes/import_data.py`):**
  - Scoped all tenant-owned routes with `get_tenant_context`, `get_tenant_db`, and `verify_tenant_membership`:
    - Auth/OTP/Reset: `POST /api/auth/reset-link`, `POST /api/auth/otp`, `POST /api/auth/otp/verify`
    - Components: `GET/POST/PUT/DELETE /api/components*`
    - Requests: `GET /api/requests`, `GET /api/requests/verify/{requestCode}`, `POST /api/requests/submit`, `POST /api/requests/{id}/approve|reject|return-request|return-process`
    - Profiles & Account Deletions: `GET /api/profiles`, `POST /api/profiles/sync`, `GET /api/auth/me`, `GET /api/admin/profiles`, `GET/PUT/DELETE /api/profiles/{id}`, `GET /api/account-deletions`, `POST /api/account-deletions/{op_id}/retry`, `POST /api/account-deletions/process-pending`, `POST /api/profiles/{id}/retry-sync`
    - Activity Logs & Notifications: `POST/GET /api/activity-logs`, `GET /api/notifications`, `POST/PUT /api/notifications/{id}/read`, `POST/PUT /api/notifications/read-all`
    - Purchase Orders: `GET/POST/PUT/DELETE /api/purchase-orders*`
    - Reports & Overview: `GET /api/admin/system-overview`, `GET /api/admin/reports/preview-pdf|download-csv|download-sql`, `POST /api/admin/reports/email-pdf`
    - Imports: `POST /api/admin/components/import/preview|confirm`, `POST /api/purchases/import/preview|confirm`, and all `/api/imports/*` routes in `import_data.py`
    - Cron: `check_reminders` joins `components` and `profiles` with `AND c.tenant_id = r.tenant_id AND s.tenant_id = r.tenant_id`.

### `GAP-PA-02` — SQL Isolation & `TenantScopedDB`
- Integrated `TenantScopedDB` (`get_tenant_db` and `tenant_batch`) across all tenant-owned `SELECT`, `INSERT`, `UPDATE`, `DELETE`, and `JOIN` operations in `backend/app/main.py` and `backend/app/api/routes/import_data.py`.
- Added `TenantScopedDB.assert_statements()` in `backend/app/tenant.py` so every batched SQL statement is verified to reference `tenant_id`.
- Tagged `in_memory_activity_logs` and `in_memory_notifications` entries with `tenant_id` and filtered fallback reads/updates by `tenant_ctx.tenant_id`.

### `GAP-PA-03` — Vercel Edge Middleware & Zero-Cost Routing (`₹0`)
- **Architecture & Cost Verification:** Vercel Hobby (₹0 free tier) supports native Web-API Routing Middleware at the **repository root** (`middleware.ts`) with 1,000,000 free invocations/month when scoped via `config.matcher = ["/api/:path*"]`.
- **Implementation:**
  - Created repository-root [middleware.ts](file:///d:/EI%20HUB%20TECH/middleware.ts) signing `METHOD|pathname|clean_host|ts|nonce` with `EDGE_TENANT_SIGNING_KEY` and proxying directly to Render (`RENDER_BACKEND_URL` / `https://eihub-tech.onrender.com`), **failing closed with HTTP 503** when `EDGE_TENANT_SIGNING_KEY` is absent.
  - Replaced [frontend/middleware.ts](file:///d:/EI%20HUB%20TECH/frontend/middleware.ts) with a re-export of `../middleware` so no fail-open duplicate exists.
  - Updated `getApiBaseUrl()` in [api.ts](file:///d:/EI%20HUB%20TECH/frontend/src/utils/api.ts) to return `""` in production and non-localhost origins so `VITE_API_BASE_URL` cannot bypass Vercel Edge Middleware.
  - Updated `verify_edge_tenant_signature()` in [tenant.py](file:///d:/EI%20HUB%20TECH/backend/app/tenant.py) to check both `ENV` and `ENVIRONMENT` and fail closed (HTTP 503) in production runtime when `EDGE_TENANT_SIGNING_KEY` is missing.

### `GAP-PA-04` — Migration Safety (`005`–`007` & `migrate.py`)
- Updated [006_add_tenant_id_and_rebuild_profiles.sql](file:///d:/EI%20HUB%20TECH/backend/migrations/006_add_tenant_id_and_rebuild_profiles.sql) to include `username` in `INSERT INTO profiles_new (...) SELECT ...`.
- Updated `apply_phase_a_tenant_migrations_sqlite()` in [migrate.py](file:///d:/EI%20HUB%20TECH/backend/migrations/migrate.py) so re-running after `007` verifies the tenant-scoped composite indexes and returns `[]` idempotently.

### `GAP-PA-05` — Frontend Tenant Isolation
- Updated [TenantContext.tsx](file:///d:/EI%20HUB%20TECH/frontend/src/contexts/TenantContext.tsx) to clear `queryClient` and `clearTenantSensitiveStorage()` (`localStorage` auth keys + `sessionStorage`) whenever the resolved `tenant_id` changes.
- Updated [AuthContext.tsx](file:///d:/EI%20HUB%20TECH/frontend/src/contexts/AuthContext.tsx) to discard any cached `ei_hub_active_user_profile` whose `tenant_id` does not match `tenant.tenant_id`.
- Preserved `handler: 'NetworkOnly'` for `/api/*` in [vite.config.ts](file:///d:/EI%20HUB%20TECH/frontend/vite.config.ts).

---

## 2. Remaining Unresolved Risks (For Independent Re-Audit / Production Gate)
1. **Live Vercel Hobby Middleware Execution:** Root `middleware.ts` is syntactically verified and structured per Vercel Routing Middleware specification, but live execution on Vercel Hobby cannot be tested locally without deploying (prohibited under current restrictions).
2. **Production `EDGE_TENANT_SIGNING_KEY` & Firestore Lockdown:** Provisioning `EDGE_TENANT_SIGNING_KEY` on Vercel & Render, applying D1 migrations `005`–`007` to production, and locking down `firestore.rules` remain gated on separate owner authorization after independent re-audit.
3. **Cron Multi-Tenant Batching:** `/api/cron/check-reminders` and `/api/cron/process-account-deletions` process due records globally across tenants (while joining `components` and `profiles` with `tenant_id` matching); per-tenant Brevo sender branding (`tenant_settings.brevo_sender_name`) is deferred to Phase B.
