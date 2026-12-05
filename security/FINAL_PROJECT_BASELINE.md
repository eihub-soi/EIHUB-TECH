# EI HUB TECH — Final Project Baseline

**Date:** 2026-12-05  
**Scope:** Complete repository inspection prior to Gate 1 (Phase A R5 remediation) and Phase B multi-tenant platform implementation.  
**Budget Constraint:** ₹0 (Zero billing — free tiers & open-source only).  
**Production Safety:** Production D1 (`ei-hub-soi`), Firebase, Render, and Vercel were **not** modified or deployed.

---

## 1. Current Architecture

| Layer | Technology & Entrypoint | Current Implementation Status |
|---|---|---|
| **Edge / Routing** | Vercel Hobby + `middleware.ts` + `vercel.json` | `middleware.ts` signs `X-Tenant-Host`, `X-Tenant-Host-Ts`, `X-Tenant-Host-Nonce`, `X-Tenant-Host-Sig` (HMAC-SHA256) and enforces a 4.5 MB body limit before proxying `/api/*` to Render (`RENDER_BACKEND_URL`). Local Node test passes; live Vercel Hobby runtime unverified (`R5-03`). |
| **Frontend SPA** | React 18 + TypeScript + Vite 5 + TailwindCSS + React Query (`frontend/src/`) | Single-tenant institutional UI (Student, Faculty, Admin portals) plus `TenantContext.tsx` fetching `/api/public/tenant-config` and clearing tenant-sensitive local/session storage on tenant switch. `LandingPage.tsx` exists in `pages/` but is not routed in `AppRoutes.tsx`. |
| **Backend API** | Python 3.13 + FastAPI (`backend/app/main.py`, `backend/app/api/routes/import_data.py`, `backend/app/tenant.py`) | Monolithic `main.py` (~8,000+ lines) + `import_data.py` router. Enforces Firebase JWT auth, HMAC edge verification, `AtomicNonceStore`, `TenantScopedDB`, and `(tenant_id, uid)` cache keys. |
| **Database** | Cloudflare D1 (`wrangler.toml`: `ei-hub-soi`, ID `ecf93e46-708d-44ca-885f-ffc169f0fce5`) / local SQLite for isolated tests | Migrations `001`–`007` implemented. `005`–`007` add multi-tenant platform tables, seed `tenant_kgisl_eihub`, rebuild `profiles` with `tenant_id`, and add composite tenant indexes. |
| **Authentication** | Firebase Auth (`frontend/src/firebase/client.ts`, `firebase-admin` in backend) + `firestore.rules` | Firebase ID token verification + D1 `profiles` membership lookup. Firestore rules enforce strict owner/admin checks (`isOfficialDomain` currently hardcoded to `kgkite.ac.in|kgisl.com`). |
| **Email** | Brevo HTTP API (`backend/app/services/email_service.py`) | Transactional emails for OTP, password reset links, reminders, and PDF report emails. |
| **Hosting Config** | `vercel.json` (frontend + crons) & `render.yaml` (backend Docker) | **Note:** `render.yaml` currently specifies `plan: starter` (paid); must be documented/adjusted to `free` for ₹0 compliance. |

---

## 2. Implemented Features (Verified in Code)

- **Authentication & Accounts:** Login, registration, OTP verification (`/api/auth/otp`, `/api/auth/otp/verify`), password reset (`/api/auth/reset-link`), profile sync (`/api/profiles/sync`), `/api/auth/me`, account deletion job queue (`/api/account-deletions/*`, `/api/cron/process-account-deletions`).
- **Student Portal:** Dashboard, Browse Components, Cart, My Requests, Return Portal, Notifications, Profile, Receipt Verification (`/verify-receipt/:requestCode`).
- **Faculty Portal:** Dashboard, Pending Requests (approve/reject), Return Approvals, Approval History, Inventory Management, Purchase Orders, Reports & Analytics, Email Sending, Import Manager.
- **Admin Portal:** Admin Dashboard, User Management (`/api/admin/profiles`, `/api/profiles/{id}` CRUD), System Settings, System Overview (`/api/admin/system-overview`), Reports (PDF/CSV/SQL preview & download, email PDF), Bulk Component & Purchase Imports (`import_data.py`).
- **Phase A Multi-Tenant Foundation:** `TenantContext`, `AtomicNonceStore`, `verify_edge_tenant_signature`, `TenantScopedDB`, `D1ClientRegistry`, `/api/public/tenant-config`, migrations `005`–`007`.

---

## 3. Incomplete Features (Phase B+ Multi-Tenant Scope)

1. **Super Admin Control Plane:** No `/api/platform/*` endpoints, no `platform_admin` UI/portal, no tenant CRUD/lifecycle (create, activate, suspend, reactivate, archive/delete with recovery), no platform settings, no platform audit log viewer, no tenant quota/usage monitoring, no failed job / health monitoring UI.
2. **Tenant Admin Dashboard Enhancements:** No tenant website settings UI, no logo/branding/theme color editor, no website content/navigation/homepage/footer management, no role/permission management UI, no tenant storage usage or usage limits view, no tenant audit history view, no tenant email/domain settings UI.
3. **Website Provisioning & Public Tenant Websites:** No website template registry, no dynamic public website renderer (using `LandingPage` / templates with safe sanitized content), no preview/publish/suspend/restore workflow, no subdomain/free-domain routing config.
4. **Storage & File Management:** No tenant-scoped file storage namespace, upload validation/quotas, or orphan cleanup service.
5. **Dynamic Per-Tenant Email & Domain Rules:** `emailValidation.ts` and `firestore.rules` still have institutional domain assumptions (`kgkite.ac.in`, `kgisl.com`) that must support per-tenant `allowed_email_domains` while preserving EI HUB defaults.

---

## 4. Security Findings (Baseline)

| ID | Severity | Status | Location | Summary |
|---|---|---|---|---|
| `R5-01` | **HIGH** | **OPEN** | `backend/app/tenant.py` | Multi-row `INSERT ... VALUES (...), (...)` only validates `tenant_id` in the first tuple; subsequent tuples can insert another tenant's `tenant_id`. |
| `R5-02` | **HIGH** | **OPEN** | `backend/app/tenant.py` | `INSERT INTO ... (..., tenant_id, ...) SELECT ...` validates `WHERE` in `SELECT` but does not validate that the `SELECT` projection at `tid_col_pos` binds `self.tenant_id`. |
| `R5-03` | **HIGH (GATE)** | **DEFERRED (No Deploy)** | `middleware.ts`, `vercel.json` | Local Node/esbuild test passes; live Vercel Hobby runtime execution requires owner-approved Preview deploy. |
| `CFG-01` | **MEDIUM** | **OPEN** | `render.yaml` | `plan: starter` is a paid Render plan; must be `free` (or documented) to satisfy ₹0 constraint. |

---

## 5. Database & Migration Status

- **Migrations Present:** `001` through `007` in `backend/migrations/`.
- **Runner:** `backend/migrations/migrate.py` tracks applied versions in `schema_migrations`.
- **Current State:** Isolated SQLite migration tests pass; production D1 (`ei-hub-soi`) untouched.
- **Needed for Phase B+:** Migration `008+` for website templates, website pages/content, tenant roles/permissions, tenant storage metadata, and tenant usage/rate-limit tracking (all additive/preserving existing `tenant_kgisl_eihub` data).

---

## 6. Existing Test & Build Verification (Observed)

- **Backend (`python -m pytest backend/ -q --tb=short`):** `236 passed, 1 warning in 76.61s` (0 failed, 0 skipped).
- **Frontend Lint (`npm run lint`):** `tsc --noEmit` exited 0.
- **Frontend Tests (`npm test`):** `test_email_validation.js` (19/19) and `test_auth_profile.mjs` (8/8 static, 5/5 runtime) exited 0.
- **Frontend Build (`npm run build`):** `tsc && vite build` exited 0 (`dist/` generated in 9.40s).
- **Layerbase Scan:** `0` matches across backend, frontend, and root configs.

---

## 7. Free-Tier Constraints (₹0 Operating Budget)

- **Cloudflare D1 (Free):** 5M rows read/day, 100k rows written/day, 5 GB storage, max 10 databases. Nonce writes + API writes keep conservative signed `/api/*` ceiling around ~20,000 req/day.
- **Vercel (Hobby):** Free, non-commercial personal/hobby limits, 100 GB bandwidth/mo, 4.5 MB edge request body limit, 2 crons/day (note: `vercel.json` has `*/5 * * * *` cron which may be restricted on Hobby—needs verification).
- **Render (Free):** 750 instance hours/mo, sleeps after 15 minutes of inactivity (cold start ~30–50s), 512 MB RAM.
- **Firebase Auth (Spark):** 50,000 MAU free; Firestore 50k reads / 20k writes / 1 GB free.
- **Brevo (Free):** 300 emails/day free.
