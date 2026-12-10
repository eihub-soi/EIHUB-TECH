# MASTER PROJECT INVENTORY — EI HUB TECH (Phases 11–19 Baseline)

**Generated:** 2026-12-09  
**Workspace:** `D:\EI HUB TECH`  
**Official URL (Track A):** `https://testcase-ei.vercel.app/` (Preserved; untouched)  
**Production Safety:** Zero production database writes, migrations, deployments, DNS changes, or billing activations performed.

---

## 1. Two Independent Project Tracks

| Track | Location | Stack | Auth & Email | Deployment Model |
| :--- | :--- | :--- | :--- | :--- |
| **Track A (Existing EI HUB App)** | Root (`backend/`, `frontend/`, `api/`, `database/`, `middleware.ts`) | React 18 + Vite + TypeScript frontend; Python 3.13 / FastAPI backend; Cloudflare D1 (`ei-hub-soi`) | Firebase Auth + Brevo HTTP API | Vercel (`testcase-ei.vercel.app`) + Render (`eihub-tech.onrender.com`) |
| **Track B (Independent Commercial Multi-Tenant SaaS)** | `experiments/commercial-saas/` (`worker/`, `frontend/`, `migrations/`, `tests/`) | Cloudflare Workers (TS) + Cloudflare Pages + Pages Function (`[[path]].ts`) + React 18 + Vite + Cloudflare D1 (`eihub-saas-dev-db`) | Firebase RS256 JWKS + Identity Toolkit Revocation + Brevo HTTP API | Cloudflare Pages + Cloudflare Workers (₹0 Free Tier; isolated from Track A) |

> **Isolation Rule:** Track A and Track B share no database, no Worker, no `wrangler` config, and no runtime credentials.

---

## 2. Track A Inventory

### 2.1 Entry Points & Configuration
- **Frontend SPA:** `frontend/index.html` → `frontend/src/main.tsx` → `frontend/src/App.tsx` → `frontend/src/routes/AppRoutes.tsx`
- **Edge Signing Middleware:** `middleware.ts` (Vercel Routing Middleware matching `/api/:path*`, signing `x-tenant-host*` via `EDGE_TENANT_SIGNING_KEY`, failing closed `503` if unset, 4.5 MB body cap)
- **Vercel Config:** `vercel.json` (rewrites `/api/:path*` → `https://eihub-tech.onrender.com/api/:path*`; daily crons `/api/cron/check-reminders` and `/api/cron/process-account-deletions`)
- **Render Config:** `render.yaml` (`eihub-backend`, Docker `docker/backend.Dockerfile`, `plan: free`, `healthCheckPath: /api/health`, `ALLOWED_ORIGINS: https://testcase-ei.vercel.app`)
- **Backend FastAPI Entry:** `backend/app/main.py` (8,182 lines) + `api/index.py` (Vercel serverless wrapper)
- **Tenant Module:** `backend/app/tenant.py` (917 lines: `TenantContext`, `AtomicNonceStore`, `verify_edge_tenant_signature`, `TenantScopedDB`, `D1ClientRegistry`)

### 2.2 Backend API Routes (`backend/app/main.py` & `backend/app/api/routes/`)
- **Core / Health / Public:** `GET /api/health`, `GET /api/public/tenant-config`
- **Auth & Profiles:** `POST /api/auth/reset-link`, `POST /api/auth/otp`, `POST /api/auth/otp/verify`, `GET /api/auth/me`, `GET/POST /api/profiles`, `POST /api/profiles/sync`, `GET /api/admin/profiles`, `GET/PUT/DELETE /api/profiles/{id}`, `GET /api/account-deletions`, `POST /api/account-deletions/{op_id}/retry`, `POST /api/account-deletions/process-pending`, `POST /api/profiles/{id}/retry-sync`
- **Components & Requests:** `GET/POST /api/components`, `PUT/DELETE /api/components/{id}`, `GET /api/requests`, `GET /api/requests/verify/{requestCode}`, `POST /api/requests/submit`, `POST /api/requests/{id}/approve`, `POST /api/requests/{id}/reject`, `POST /api/requests/{id}/return-request`, `POST /api/requests/{id}/return-process`
- **Purchase Orders & Imports:** `GET/POST /api/purchase-orders`, `PUT/DELETE /api/purchase-orders/{po_id}`, `GET /api/admin/components/import/template`, `POST /api/admin/components/import/preview|confirm`, `POST /api/purchases/import/preview|confirm`, `import_data.py` (`/components/analyze|verify|commit`, `/purchase/ocr|verify|confirm`)
- **Logs, Notifications & Reports:** `GET/POST /api/activity-logs`, `GET /api/notifications`, `POST/PUT /api/notifications/{id}/read`, `POST/PUT /api/notifications/read-all`, `GET /api/admin/system-overview`, `GET /api/admin/reports/preview-pdf|download-csv|download-sql`, `POST /api/admin/reports/email-pdf`
- **Multi-Tenant Platform (`platform.py`):** `/overview`, `/tenants` (CRUD, activate, suspend, reactivate, archive, restore), `/plans`, `/settings`, `/audit-logs`, `/security-events`, `/jobs`
- **Tenant Admin (`tenant_admin.py`):** `/api/tenant-admin/overview|settings|website|website/publish|suspend|restore|preview|roles|audit-logs|email-logs|export`, `GET /api/public/website`
- **Tenant Storage (`storage.py`):** `GET /api/storage/files`, `POST /api/storage/upload`, `GET /api/storage/public/{file_id}`, `GET/DELETE /api/storage/files/{file_id}`, `POST /api/storage/cleanup-orphans`

### 2.3 Frontend Pages (`frontend/src/pages/`)
- **Public/Auth:** `LoginPage.tsx`, `ForgotPasswordPage.tsx`, `ResetPasswordPage.tsx`, `VerifyReceipt.tsx`, `PublicWebsitePage.tsx`
- **Student:** `StudentDashboard.tsx`, `BrowseComponents.tsx`, `CartPage.tsx`, `MyRequests.tsx`, `ReturnPortal.tsx`, `StudentNotifications.tsx`, `StudentProfile.tsx`
- **Faculty:** `FacultyDashboard.tsx`, `PendingRequests.tsx`, `ReturnApprovals.tsx`, `ApprovalHistory.tsx`, `InventoryManagement.tsx`, `PurchaseOrders.tsx`
- **Admin & Platform:** `AdminDashboard.tsx`, `UserManagement.tsx`, `ReportsAnalytics.tsx`, `EmailSendingPage.tsx`, `SystemSettings.tsx`, `ImportManager.tsx`, `TenantWebsiteManager.tsx`, `PlatformDashboard.tsx`

### 2.4 Database & Migrations
- `backend/migrations/001` through `008` (`migrate.py` runner)
- `database/migrations/` (`initialize_production_d1.sql`, backups)
- `firestore.rules` + `tests/firestore.rules.test.js`

### 2.5 Test Suites (Observed Baseline Runs)
- `backend/`: `python -m pytest -q --tb=short` → **255 passed, 1 warning** (Exit 0)
- `frontend/`: `npm run lint` (`tsc --noEmit`) → **Exit 0**; `npm test` (`test_email_validation.js` + `test_auth_profile.mjs`) → **Exit 0**; `npm run build` → **Exit 0**

---

## 3. Track B Inventory (`experiments/commercial-saas/`)

### 3.1 Entry Points & Configuration
- **Worker:** `experiments/commercial-saas/worker/src/index.ts` (495 lines; `fetch` + `scheduled`)
- **Worker Modules:** `auth.ts` (RS256 JWKS + Firebase revocation), `tenant.ts` (HMAC + key rotation + atomic nonces + `TenantScopedDB` SQL guard), `email.ts` (Brevo + 300/day cap + sandbox)
- **Pages Edge Proxy:** `experiments/commercial-saas/frontend/functions/api/[[path]].ts` (112 lines)
- **Frontend SPA:** `experiments/commercial-saas/frontend/src/App.tsx` (280 lines), `utils/pdfReport.ts`, `utils/englishOcr.ts`
- **Self-Hosted OCR Assets:** `experiments/commercial-saas/frontend/public/ocr/` (14 files: `eng.traineddata.gz`, `worker.min.js`, `tesseract-core*.wasm*`)
- **Wrangler Config:** `experiments/commercial-saas/wrangler.jsonc` (`R2_ENABLED: "false"`, synthetic `database_id`, no `triggers.crons` yet)
- **Migrations:** `0001_saas_schema.sql` (13 tables), `0002_seed_synthetic.sql` (synthetic-only seed)

### 3.2 Test Suites (Observed Baseline Runs)
- `node tests/test_tenant_sql_unit.mjs` → **17/17 passed** (Exit 0)
- `node tests/test_pdf_and_ocr.mjs` → **2/2 passed** (Exit 0)
- `node tests/test_phase9_audit.mjs` → **3/3 passed** (Exit 0)
- `node tests/harness.mjs` (`workerd` + local D1) → **17/17 passed** (Exit 0)
- `experiments/commercial-saas/frontend/`: `npx tsc --noEmit && npm run build` → **Exit 0**

---

## 4. Initial Gaps / Discrepancies Identified for Phases 11–19
1. **Stale `security/REMAINING_BLOCKERS.md`:** Lists `BLK-6` as incomplete even though `[[path]].ts` and `App.tsx` were partially implemented in Phases 8–10.
2. **Track B `[[path]].ts` Edge Case:** `decodeURIComponent(rawPath)` can throw `URIError` on malformed `%` sequences before the `try/catch` block.
3. **Track B `App.tsx` Gaps (Phase 14):**
   - Defaults `apiBase` to `http://127.0.0.1:8789` instead of relative `""` (Pages Function proxy) when hosted on Pages.
   - Uses a client-side `role` dropdown on login instead of resolving authoritative role/tenant from `GET /api/auth/me`.
   - Missing UI controls/displays for: Website Backup & Restore, Tenant Settings, Audit Logs, Email Test, Public Website preview, and displaying fetched lists (users, tenants, components).
4. **Track B `worker/src/index.ts` Gaps (Phase 14–15):**
   - Missing `PATCH /api/platform/tenants/:id` (edit tenant) and `POST /api/platform/tenants/:id/domains/verify` (domain verification).
   - Missing `POST/PATCH /api/tenant-admin/users` (tenant user/role management) and `GET /api/tenant-admin/reports` (report summary).
   - `wrangler.jsonc` lacks `triggers.crons` for scheduled `edge_nonces` cleanup (`cron_runs` table exists, `scheduled()` exists).
   - `harness.mjs` wait loop (30s) can flake on cold `wrangler` startup on Windows (~24s).
5. **Track A Infrastructure / Commercial Eligibility (Phase 13 & 17):**
   - `vercel.json` / `render.yaml`: Vercel Hobby forbids commercial use; Render Free is not for production and sleeps on idle.
   - `backend/app/api/routes/storage.py`: Uses local filesystem (`TENANT_STORAGE_ROOT`), which is ephemeral on Render Free container restarts!
6. **Legacy `backend/.venv`:** `pytest` is installed in system Python (`C:\Users\sunda\AppData\Local\Programs\Python\Python313`), not in `backend\.venv`.
