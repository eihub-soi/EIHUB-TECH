# EI HUB TECH — Post-Production-Deployment Verification Report

**Audit Date:** 2026-12-05T11:36:43+05:30  
**Audit Mode:** Strictly **READ-ONLY** (zero production writes, migrations, or config changes performed)  
**Production Verdict:** **DEGRADED / NOT OPERATIONAL** — Frontend SPA & Render `/api/health` are up, but **all `/api/*` endpoints via Vercel return `503`** and **Render domain/website endpoints return `500`** due to missing `EDGE_TENANT_SIGNING_KEY` and unapplied D1 migrations `005`–`008`.

---

## 1. Vercel Production Status
- **Project:** `ei-hub/testcase-ei`
- **Latest Production Deployment:** `https://testcase-lxnofr1uj-ei-hub.vercel.app` (`dpl_5Fi771gzwpLzb2MRvzcmuHjNkpQ7`, `target: production`, `status: ● Ready`, created `2026-12-05 11:33:15 IST`)
- **Deployed Git Commit SHA (`main` HEAD):** `4d864a2328a193c01fab6e1375cbaaaafe6c4c8d` (`4d864a2 chore: add database backup and patch files`, following `92f9fac`)
- **Configured Aliases:** `https://testcase-ei.vercel.app`, `https://www.test-ei.com`, `https://test-ei.com`, `https://testcase-ei-ei-hub.vercel.app`, `https://testcase-ei-git-main-ei-hub.vercel.app`
- **DNS Finding:** `https://www.test-ei.com` failed DNS resolution (`The remote name could not be resolved: 'www.test-ei.com'`).
- **Production Env Vars Finding (`vercel env ls production`):** `EDGE_TENANT_SIGNING_KEY` is **NOT configured** in Vercel Production. As a result, `middleware.ts` fails closed on every `/api/*` request with `HTTP 503 {"detail":"Edge tenant signing key not configured."}`.

---

## 2. Backend Health & API Compatibility (`https://eihub-tech.onrender.com`)
- `GET https://eihub-tech.onrender.com/api/health` → **`200 OK`** (`"status":"ok","healthy":true,"firebase_configured":true,"database_connected":true`, rate limiter in-memory).
- `GET https://eihub-tech.onrender.com/api/auth/me` (unauthenticated) → **`401 Unauthorized`** (Firebase token check active).
- `GET https://eihub-tech.onrender.com/api/public/tenant-config` → **`200 OK`** (falls back to default `tenant_kgisl_eihub` in `try/except`).
- `GET https://eihub-tech.onrender.com/api/public/website` → **`500 Internal Server Error`** (`tenant_settings` / `tenant_websites` tables missing on D1).
- `GET https://eihub-tech.onrender.com/api/components` → **`500 Internal Server Error`** (`components` table missing `tenant_id` column required by `TenantScopedDB`).
- **Edge Signing on Render:** Direct request to `https://eihub-tech.onrender.com/api/components` reached `TenantScopedDB` (500) rather than returning `403 Missing signed tenant-host assertion`, indicating `EDGE_TENANT_SIGNING_KEY` is not yet configured/enforced on Render either.

---

## 3. Cloudflare D1 Production Schema (`ei-hub-soi`, `ecf93e46-708d-44ca-885f-ffc169f0fce5`)
Read-only `wrangler d1 execute ei-hub-soi --remote` inspection:
- **Applied Migrations (`schema_migrations`):**
  - `001_add_request_verification_token` (`2026-12-04T17:03:05.029958+00:00`)
  - `002_backfill_request_verification_tokens_d1` (`2026-12-04T17:03:07.909879+00:00`)
  - `003_add_request_code_and_profile_sync_status` (`2026-12-04T17:03:09.667569+00:00`)
  - `004_add_account_deletion_recovery` (`2026-12-04T17:03:11.622202+00:00`)
- **Missing Migrations:** **`005`, `006`, `007`, `008` are NOT applied.**
- **Missing Tables:** `tenants`, `tenant_domains`, `tenant_settings`, `tenant_plans`, `tenant_usage_metrics`, `platform_admins`, `platform_audit_logs`, `edge_nonces`, `tenant_websites`, `tenant_roles`, `tenant_files`, `email_logs`, `platform_settings`.
- **Missing Columns & Indexes:** `tenant_id` column and composite `(tenant_id, ...)` indexes are absent from `profiles`, `components`, `requests`, `purchase_orders`, `notifications`, `reminder_logs`, `audit_logs`, `otp_verifications`, `suppliers`, `purchase_invoices`, `purchase_invoice_items`, `account_deletion_jobs`, and `password_resets`.

---

## 4. Firebase Status
- Render `/api/health` reports `"firebase_configured": true`.
- Vercel Production has `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_APP_ID`, `FIREBASE_PROJECT_ID`, and `FIREBASE_CREDENTIALS` configured.
- Production Firebase rules and data were not modified.

---

## 5. Multi-Tenant & Application Verification Matrix

| Feature / Surface | Observed Status | Notes |
|---|---|---|
| Homepage (`https://testcase-ei.vercel.app/`) | **WORKING (`200 OK`)** | Vite SPA loads |
| Public Website SPA (`/site`) | **WORKING (`200 OK` HTML)** / **API `503` (Vercel) / `500` (Render)** | SPA shell loads, `/api/public/website` fails |
| Login / Password Recovery / Dashboards / Faculty & Student Management / Admin / Website Management | **FAILING ON API (`503` via Vercel / `500` on Render)** | Blocked by missing `EDGE_TENANT_SIGNING_KEY` in Vercel and missing D1 migrations `005`–`008` |
| Render `/api/health` | **WORKING (`200 OK`)** | Backend process & D1 connectivity healthy |
| Render `/api/auth/me` (unauth) | **WORKING (`401`)** | Auth middleware active |
| Multi-tenant resolution & isolation in prod | **NOT OPERATIONAL** | `tenant_domains`, `edge_nonces`, and `tenant_id` columns do not exist in prod D1 yet |

---

## 6. Immediate Production Risks
1. **CRITICAL — Complete API Outage on `testcase-ei.vercel.app` (`503`):** Missing `EDGE_TENANT_SIGNING_KEY` in Vercel Production blocks all `/api/*` requests.
2. **CRITICAL — Schema/Code Mismatch (`500`):** Deployed Render backend (`TenantScopedDB`) queries `tenant_id` and `005`–`008` tables that do not exist in production D1 (`001`–`004` only).
3. **HIGH — Sensitive Backup Committed to Git (`4d864a2`):** `backups/eihub-d1-backup-2026-12-04.sql` (429 lines), `firebase-debug.log`, `firestore-debug.log`, and `.patch` files were committed to `main` in `4d864a2`. If the repository is public or shared, the SQL backup should be scrubbed from Git history and `backups/` added to `.gitignore`.
4. **MEDIUM — Custom Domain DNS (`www.test-ei.com`):** DNS for `www.test-ei.com` does not resolve (`testcase-ei.vercel.app` resolves normally).
5. **MEDIUM — Render Rate Limiter:** Running in single-instance in-memory mode (`Upstash Redis` not configured, acceptable for single-instance Render Free).

---

## 7. Required Remediation Order (Awaiting Separate Owner Approval)
1. **Do NOT enable billing.** Keep Render Free & Vercel Hobby.
2. **Verify D1 backup** (`backups/eihub-d1-backup-2026-12-04.sql` or fresh `wrangler d1 export`) and **apply migrations `005` → `006` → `007` → `008`** to `ei-hub-soi` in strict order.
3. **Seed `platform_admins`** in production D1 with the owner's Firebase UID/email.
4. **Configure identical `EDGE_TENANT_SIGNING_KEY`** on **both** Vercel Production and Render Production (plus `RENDER_BACKEND_URL=https://eihub-tech.onrender.com` on Vercel Production and `EDGE_REQUIRE_SIGNATURE=true` on Render).
5. **Remove `backups/eihub-d1-backup-2026-12-04.sql`** from Git tracking/history and fix DNS for `www.test-ei.com` if used.
