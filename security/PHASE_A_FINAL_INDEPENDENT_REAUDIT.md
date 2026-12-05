# EI HUB TECH — Phase A Final Independent Security Re-Audit

**Audit Date:** 2026-12-05  
**Budget Constraint:** ₹0 (Zero billing)  
**Final Verdict:** **NOT APPROVED**

---

## Executive Summary
The Phase A remediation substantially improved tenant isolation in `backend/app/main.py`, fixed migration idempotency, and added frontend cache cleanup. However, independent code and runtime verification identified **1 CRITICAL**, **3 HIGH**, **2 MEDIUM**, and **1 LOW** findings that prevent approval for Phase B:
1. **`REAUDIT-05` (CRITICAL):** Live Vercel Hobby execution of root `middleware.ts` is **NOT VERIFIED** against an actual Vercel deployment, and `middleware.ts` L58 forwards `request.body` without `duplex: "half"` / buffering, risking `TypeError` on `POST`/`PUT`/`PATCH` requests.
2. **`REAUDIT-01` (HIGH):** All 6 routes in `backend/app/api/routes/import_data.py` (and the 2 `/api/purchases/import/*` wrappers in `main.py`) **omit `verify_tenant_membership(user, tenant_ctx)`**, allowing a Tenant B admin to access/modify Tenant A inventory on Tenant A's host.
3. **`REAUDIT-02` (HIGH):** `/api/cron/check-reminders` omits `tenant_id` when writing `reminder_logs` and `notifications`, misrouting Tenant B records into `tenant_kgisl_eihub`.
4. **`REAUDIT-06` (HIGH):** `AtomicNonceStore.consume_nonce` executes 2 D1 writes per `/api/*` request, which will exhaust Cloudflare D1's ₹0 Free-tier **100,000 rows written/day** limit at ~50,000 requests/day.

---

## Domain-by-Domain Independent Assessment

1. **API Tenant Isolation — PARTIAL (FAIL on `import_data.py` & `check_reminders`)**
   - `main.py` routes now resolve `tenant_ctx`, call `verify_tenant_membership`, and pass `tenant_db`.
   - However, `import_data.py`'s 6 routes omit `verify_tenant_membership` (`REAUDIT-01`) and `check_reminders` omits `tenant_id` on `reminder_logs` / `notifications` (`REAUDIT-02`).

2. **SQL Isolation — PARTIAL**
   - `import_data.py` has 0 raw `db_query`/`db_execute`/`db_batch` calls remaining, and `main.py` domain routes use `TenantScopedDB` except `GET /api/requests` (`REAUDIT-03`) and background/CAS profile helpers (`REAUDIT-07`).
   - `TenantScopedDB._assert_scoped()` can be bypassed by SQL comments containing `tenant_id` (`REAUDIT-04`).

3. **Vercel Routing — NOT VERIFIED (CRITICAL)**
   - Root [middleware.ts](file:///d:/EI%20HUB%20TECH/middleware.ts) exists with `matcher: ["/api/:path*"]`, fail-closed HTTP 503 when `EDGE_TENANT_SIGNING_KEY` is absent, and `getApiBaseUrl()` in [api.ts](file:///d:/EI%20HUB%20TECH/frontend/src/utils/api.ts) forces same-origin `/api/*` in production.
   - However, Vercel CLI is not installed locally (`VERCEL_CLI_EXIT=1`), live deployment is prohibited, and `middleware.ts` L58 lacks `duplex: "half"` / `arrayBuffer()` body buffering (`REAUDIT-05`).

4. **HMAC Security — PARTIAL**
   - Concurrent nonce uniqueness (1/10 succeeded), malformed header rejection (HTTP 403), key rotation, and production fail-closed HTTP 503 all passed in tests.
   - D1 Free-tier write-quota impact (2 writes per `/api/*` request) is a **HIGH** availability/DoS risk under ₹0 (`REAUDIT-06`).

5. **Migration Safety (`005`–`007`) — PASS**
   - Verified cell-for-cell preservation of all 178 `profiles` (16 original columns + `tenant_id` + `username`), `password_resets`, `requests`, idempotent re-run (`[]`), and backup-restore rollback.

6. **Frontend Isolation — PASS (with minor concurrency note)**
   - `TenantContext` clears `queryClient` and `localStorage`/`sessionStorage` on `tenant_id` change; `AuthContext` rejects mismatched `savedProfile.tenant_id`; Workbox `vite.config.ts` uses `NetworkOnly` for `/api/*`.

7. **Zero Billing (₹0) Free-Tier Limits**
   - **Cloudflare D1 Free:** 100,000 rows written/day, 5M rows read/day, 5 GB storage — directly threatened by `edge_nonces` (2 writes/request).
   - **Vercel Hobby:** 1M edge middleware/function invocations/month (`matcher: ["/api/:path*"]` mitigates static asset burn).
   - **Render Free:** Cold-start spin-down after 15m inactivity; 750 hours/month.
   - **Brevo Free:** 300 emails/day across all tenants combined.
   - **Firebase Spark:** Free auth tier; zero paid upgrades permitted.

---

## Final Verdict: **NOT APPROVED**
Remediate `REAUDIT-01`, `REAUDIT-02`, `REAUDIT-05` (including a verified Vercel Preview test once authorized), and `REAUDIT-06` before proceeding to Phase B. Detailed evidence and reproduction steps are in [PHASE_A_FINAL_REAUDIT_FINDINGS.md](file:///d:/EI%20HUB%20TECH/security/PHASE_A_FINAL_REAUDIT_FINDINGS.md) and [PHASE_A_FINAL_REAUDIT_TEST_RESULTS.md](file:///d:/EI%20HUB%20TECH/security/PHASE_A_FINAL_REAUDIT_TEST_RESULTS.md).
