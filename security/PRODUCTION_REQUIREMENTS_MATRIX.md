# EI HUB TECH — Production Requirements Matrix (Reconciled)

| ID | Category | Applicability | Status | Severity | Evidence / Command / Missing Gap |
|---|---|---|---|---|---|
| REQ-01 | Auth: Firebase ID Token Verification | Applicable | **PASS** | Critical | `verify_id_token(..., check_revoked=True)` (`backend/app/main.py`); `pytest` 210 passed |
| REQ-02 | Auth: Role-Based Access Control | Applicable | **PASS** | Critical | `require_admin`, `require_faculty_or_admin` (`backend/app/main.py`); `test_security_hardening.py` |
| REQ-03 | Auth: Password Reset & OTP Verification | Applicable | **PASS** | High | OOB link + inactive user guard + SHA-256 HMAC OTP (`backend/app/main.py:2122-2263`) |
| REQ-04 | Auth: Production Mock Guard | Applicable | **PASS** | High | `import.meta.env.PROD` blocks `VITE_ENABLE_MOCK_ENGINE` (`api.ts:35`, `LoginPage.tsx:335`) |
| REQ-05 | D1: Database Identity & `wrangler.toml` Sync | Applicable | **PASS** | High | `wrangler.toml:6` updated to `ei-hub-soi`; `ecf93e46-708d-44ca-885f-ffc169f0fce5` verified |
| REQ-06 | D1: Migrations 001–004 Applied & Valid | Applicable | **PASS** | Critical | Read-only D1 check: `MIGRATIONS_COUNT: 4`, `verify_schema_compatibility()` `compatible: True` |
| REQ-07 | D1: Parameterized SQL & Zero SQLi | Applicable | **PASS** | Critical | All runtime queries parameterized `?`; Bandit 0 High, 4 Medium low-conf verified |
| REQ-08 | D1: Referential & Uniqueness Integrity | Applicable | **PASS** | High | Live D1 read-only check: `DUPS: 0`, `ORPHANS: 0` |
| REQ-09 | D1: SQLite Migration Postcondition Checks | Applicable | **PASS** | High | `backend/migrations/migrate.py` + `test_migration_runner.py` (`22 passed`) |
| REQ-10 | Firestore: Security Rules & Default-Deny | Applicable | **PARTIAL** | High | Local `firestore.rules` verified. *Missing:* live Firebase Console ruleset query (`firebase firestore:rules:get` requires owner approval). |
| REQ-11 | Brevo: API Key Isolation, CRLF & Log Sanitization | Applicable | **PASS** | Medium | `backend/app/services/email_service.py:6-99` (`_sanitize_email_subject`, safe logs) |
| REQ-12 | API: Security Headers & CSP | Applicable | **PASS** | High | `backend/app/main.py:1370-1410` (HSTS, CSP, X-Frame-Options: DENY, nosniff, no-store) |
| REQ-13 | API: CORS Strict Allowlist | Applicable | **PASS** | Medium | `backend/app/main.py:1325-1348` (`"*"` filtered, explicit methods/headers) |
| REQ-14 | API: Request Body Size Limit Middleware | Applicable | **PASS** | Medium | `backend/app/main.py:1350-1365` (2 MB API / 25 MB imports; HTTP 413 verified) |
| REQ-15 | API: Sliding-Window Rate Limiting | Applicable | **PASS** | High | `RateLimiter` + `rate_limit_middleware` (`backend/app/main.py:425,1415`) |
| REQ-16 | Uploads: Magic-Byte, Extension & Bounded Reads | Applicable | **PASS** | High | `backend/app/api/routes/import_data.py:61-140` (`_read_upload_bounded`, `_validate_ocr_upload`) |
| REQ-17 | Uploads: Safe Error Handling | Applicable | **PASS** | Medium | `import_data.py:393-397`, `1940-1945` (no raw `str(e)`) |
| REQ-18 | Dependencies: Python `pip-audit` | Applicable | **PASS** | High | `pip_audit -r backend/requirements.txt --timeout 15` -> `0` vulns (`PIPAUDIT_EXIT=0`) |
| REQ-19 | Dependencies: Synced `requirements.txt` | Applicable | **PASS** | Medium | `backend/requirements.txt` synced with root `requirements.txt` (`Pillow`, `numpy`, `pypdf`) |
| REQ-20 | Dependencies: Frontend `npm audit --omit=dev` | Applicable | **PARTIAL** | High | 6 remaining (`0` Critical): `@grpc/grpc-js` absent from `frontend/dist/*.js`; `react-router-dom@6.30.6` routes all static. *Missing:* v6->v7 PR. |
| REQ-21 | Secrets: No Secrets in Git or Frontend Bundle | Applicable | **PASS** | Critical | `git grep`, `git log --all`, and `frontend/dist` scan: 0 secrets found |
| REQ-22 | Performance: Startup, Health & API Latency | Applicable | **PASS** | Medium | App import `1051.2 ms`, `/api/health` avg `40.26 ms`, `/api/requests` avg `3.38 ms` |
| REQ-23 | Frontend: Code Splitting & Lazy Loading | Applicable | **PASS** | Medium | `frontend/src/routes/AppRoutes.tsx` lazy-loads 18 route modules; `vite build` `EXIT=0` |
| REQ-24 | Frontend: Lint, Unit Tests & TypeScript | Applicable | **PASS** | High | `npm run lint` (`0`), `npm test` (`0`), `npx tsc --noEmit` (`0`) |
| REQ-25 | Backend: Full Automated Test Suite | Applicable | **PASS** | Critical | `python -m pytest -q --tb=short` -> `210 passed, 1 warning` (`BACKEND_EXIT=0`) |
| REQ-26 | Deployment: Render & Vercel Config | Applicable | **PASS** | High | `render.yaml` & `vercel.json` verified (`ENVIRONMENT=production`, HTTPS proxy, `sync: false`) |
| REQ-27 | Deployment: Docker Build Verification | Applicable | **NOT VERIFIED** | Medium | `docker` CLI absent on Windows host. *Action:* Run `docker build -f docker/backend.Dockerfile -t eihub-backend:verify .` on Linux/CI. |
| REQ-28 | Deployment: Live Render/Vercel E2E Smoke Test | Applicable | **NOT VERIFIED** | High | Blocked by no-deploy rule (`PENDING OWNER APPROVAL`). *Action:* Execute Live E2E Test Plan post-deploy. |
| REQ-29 | DR: Backup Export & Isolated Restore Test | Applicable | **PASS** | Critical | `backups/eihub-d1-backup-2026-12-04.sql` (138,219 B) restored in `:memory:` |
| REQ-30 | Multi-Tenancy Isolation | **NOT APPLICABLE** | **NOT APPLICABLE** | Info | Single-institution deployment (`kgkite.ac.in`/`kgisl.com`) |
