# EI HUB TECH — Phase A Independent Implementation Audit

**Audit Date:** 2026-12-04  
**Scope:** Independent verification of Phase A multi-tenant implementation (local development only; zero production changes).  
**Final Decision:** **NOT APPROVED** (for Phase B multi-tenant rollout / production enablement until `GAP-PA-01` through `GAP-PA-05` are resolved).

---

## Executive Summary
While the Phase A database schema (`005`–`007`), `backend/app/tenant.py` cryptographic primitives, and `GET` scoping on 4 endpoints work as unit-tested, **the application does not yet enforce tenant isolation end-to-end**:
1. **40+ API endpoints** (all writes/mutations, admin profile listings, reports, imports, OTP, password reset, notifications, activity logs, and reminder crons) remain completely unscoped by `tenant_id`, and `TenantScopedDB` is used by **0 endpoints**.
2. **`verify_tenant_membership()` is a no-op for real authenticated users** because `_extract_profile_dict()` and `resolve_profile_by_identity()` do not load `tenant_id` onto `current_user`.
3. **Vercel Edge Middleware (`frontend/middleware.ts`) cannot be verified to execute** in the current root `vercel.json` + Vite SPA (`frontend/dist`) deployment and does not forward modified headers to Vercel's `rewrite` destination.
4. **Migration runner idempotency fails** on a second run of `apply_phase_a_tenant_migrations_sqlite()` because `007` drops `idx_requests_verification_token_unique` which `_verify_sqlite_001_schema()` still asserts.

---

## Section-by-Section Audit Findings

### 1. Complete API Tenant Coverage — **FAIL**
See [PHASE_A_API_TENANT_COVERAGE.md](file:///d:/EI%20HUB%20TECH/security/PHASE_A_API_TENANT_COVERAGE.md) for the full 54-route inventory.
- **Scoped (5):** `GET /api/public/tenant-config` (**PASS**), `GET /api/components` (**PARTIAL**), `GET /api/requests` (**PARTIAL**), `GET /api/profiles` (**PARTIAL**), `GET /api/purchase-orders` (**PARTIAL**).
- **Unscoped / Vulnerable (~49):** All `POST`/`PUT`/`DELETE` routes on components, requests, profiles, purchase orders, plus `GET /api/admin/profiles`, `GET /api/profiles/{id}`, `GET /api/requests/verify/{requestCode}`, `GET /api/notifications*`, `GET/POST /api/activity-logs`, `GET /api/account-deletions*`, `GET/POST /api/admin/reports/*`, `POST /api/admin/components/import/*`, `POST /api/imports/*`, `POST /api/auth/otp*`, `POST /api/auth/reset-link`, `GET/POST /api/cron/check-reminders`.

### 2. SQL Isolation Audit — **FAIL**
See [PHASE_A_SQL_ISOLATION_AUDIT.md](file:///d:/EI%20HUB%20TECH/security/PHASE_A_SQL_ISOLATION_AUDIT.md).
- `TenantScopedDB` / `get_tenant_db` is unused across all endpoints.
- All non-`GET` domain mutations and admin/report/import queries filter solely by `id` or `email` without `tenant_id`, enabling cross-tenant IDORs (proven by `test_gap_admin_profiles_leaks_cross_tenant_profiles` and `test_gap_update_component_cross_tenant_idor`).

### 3. Vercel Middleware Verification — **NOT VERIFIED (FAIL)**
- `vercel.json` is at the repository root (`outputDirectory: "frontend/dist"`) and builds a Vite SPA (`frontend/package.json` has `vite`, no Next.js or `@vercel/edge` runtime).
- `frontend/middleware.ts` is inside `frontend/`, is not bundled into `frontend/dist`, and uses `return fetch(new Request(request, { headers }))` rather than Vercel Routing Middleware header-forwarding semantics.
- Furthermore, if `VITE_API_BASE_URL` is configured in `frontend/src/utils/api.ts`, the browser calls Render directly and bypasses Vercel altogether.
- **Status:** **NOT VERIFIED** (cannot execute in current Vite/Vercel config).

### 4. Edge Security (`backend/app/tenant.py` & `main.py`) — **PARTIAL**
- **PASS:** HMAC-SHA256 canonicalization (`METHOD|path|clean_host|ts|nonce`), host normalization (lowercase, port stripped), 30-second timestamp window, `EDGE_TENANT_SIGNING_KEY_PREV` key rotation, shared `AtomicNonceStore` backed by `edge_nonces`, `X-Tenant-ID`/`X-Tenant-Slug` rejection (HTTP 403), and direct Render request rejection (HTTP 403) **when `EDGE_TENANT_SIGNING_KEY` is configured**.
- **PARTIAL:** When `EDGE_TENANT_SIGNING_KEY` is unset, `tenant.py` L103 only checks `ENVIRONMENT == "production"` (ignoring `ENV == "production"` used elsewhere in `main.py`).

### 5. Migration Safety (`005`–`007` & `migrate.py`) — **PARTIAL**
- **PASS:** Tested on an isolated in-memory copy of `backups/eihub-d1-backup-2026-12-04.sql`: preserves all 178 `profiles`, 1 `requests`, and 1 `password_resets` row under `tenant_kgisl_eihub`; enforces composite `(tenant_id, LOWER(email))` and `(tenant_id, firebase_uid)` uniqueness while allowing the same email across distinct tenants.
- **PARTIAL / FAIL:**
  - `apply_phase_a_tenant_migrations_sqlite()` is **not idempotent** (`test_migration_005_to_007_idempotency_via_runner` fails on 2nd run with `RuntimeError: Migration 001 verification failed: idx_requests_verification_token_unique is missing`).
  - `006_add_tenant_id_and_rebuild_profiles.sql` omits `username` from `INSERT INTO profiles_new (...) SELECT ...`.
  - No automated rollback (`down`) script is provided; rollback relies on D1 backup restore.

### 6. Frontend Caching & Tenant Switching — **PARTIAL**
- **PASS:** `frontend/vite.config.ts` sets `urlPattern: /\/api\/.*/i, handler: 'NetworkOnly'` so Workbox PWA does not cache `/api/*` responses. `TenantContext` fetches `/api/public/tenant-config` on mount.
- **PARTIAL:** `AuthContext.tsx` `localStorage` keys and React Query `queryClient` are not keyed/cleared by `tenant_id` (mitigated across distinct custom domains by browser same-origin isolation, but unsafe if same-origin host switches tenants).

### 7. Testing Summary
- **Backend (`python -m pytest -q --tb=short`):** `215 passed, 3 xfailed, 1 warning in 55.48s` (`BACKEND_EXIT=0`) — includes `test_phase_a_multi_tenant.py` and `test_phase_a_audit_negative.py` (with 3 `xfailed` gap proofs: `test_migration_005_to_007_idempotency_via_runner`, `test_gap_admin_profiles_leaks_cross_tenant_profiles`, and `test_gap_update_component_cross_tenant_idor`).
- **Frontend (`npm run lint; npm test; npx tsc --noEmit; npm run build`):** `LINT=0`, `TEST=0`, `TSC=0`, `BUILD=0` (2863 modules, 55 precache entries).

---

## Final Decision: **NOT APPROVED**
Phase A provides a solid schema and cryptographic helper foundation, but **must not** proceed to Phase B multi-tenant onboarding or production deployment until `GAP-PA-01` through `GAP-PA-05` in [PHASE_A_FINAL_GAP_REGISTER.md](file:///d:/EI%20HUB%20TECH/security/PHASE_A_FINAL_GAP_REGISTER.md) are fixed and re-verified.
