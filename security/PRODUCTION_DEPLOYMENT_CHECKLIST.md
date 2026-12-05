# EI HUB TECH — Production Deployment Checklist (Phase 4)

**Generated:** 2026-12-04  
**Overall Deployment Gate:** **PENDING OWNER APPROVAL** (All code, builds, local suites, and read-only D1 dry-run preflight are **READY**; live D1 migration execution, Render/Vercel deploy, and Git cleanup await explicit owner approval.)

---

## 1. Cloudflare D1 Database Readiness

| Item | Classification | Evidence / Details |
|---|---|---|
| Production D1 Identity Verified | **READY** | Verified via `npx wrangler d1 list`: live database name **`ei-hub-soi`**, `database_id = "ecf93e46-708d-44ca-885f-ffc169f0fce5"` (`ENV_ID_MATCHES_APPROVED: True`; `wrangler.toml` lists `database_name = "ei-hub-db"` for the same UUID). |
| D1 Read-Only Dry-Run Preflight | **READY** | `apply_d1_migrations(..., expected_database_id='ecf93e46-708d-44ca-885f-ffc169f0fce5', dry_run=True)` exited `0` (`DRYRUN_EXIT=0`). |
| Production D1 Backup | **READY** | Exported to `backups/eihub-d1-backup-2026-12-04.sql` (138,219 bytes); restored cleanly in isolated `:memory:` SQLite (`12` tables, `178` profiles, `1` request). |
| Execute Live D1 Migrations (`001`–`004`) | **READY (COMPLETED)** | Owner-approved execution completed (`D1_APPLY_EXIT=0`): `applied_now: ['001_add_request_verification_token', '002_backfill_request_verification_tokens_d1', '003_add_request_code_and_profile_sync_status', '004_add_account_deletion_recovery']`, `pending_migrations: []`, `missing_tokens: 0`, `profiles: 178`, `requests: 1`, `verify_schema_compatibility()` -> `compatible: True, tables: 15`. |

---

## 2. Render & Vercel Production Configuration

| Item | Classification | Evidence / Details |
|---|---|---|
| Render Service Config (`render.yaml`) | **READY** | `ENVIRONMENT=production`, `PORT=10000`, `ALLOWED_ORIGINS=https://testcase-ei.vercel.app`, `healthCheckPath: /api/health`. All 7 secrets (`CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_D1_DATABASE_ID`, `FIREBASE_CREDENTIALS`, `JWT_SECRET_KEY`, `BREVO_API_KEY`, `CRON_SECRET`) configured with `sync: false`. |
| Vercel Config (`vercel.json`) | **READY** | Rewrites `/api/:path*` over HTTPS to `https://eihub-tech.onrender.com/api/:path*`; excludes `backend/.venv/**`, `.git/**`, `*.db`, and `*.sqlite` from serverless functions. |
| Frontend Bundle Secret Scan (`frontend/dist`) | **READY** | Scanned all `.js`/`.html` assets in `frontend/dist` for `CLOUDFLARE_API_TOKEN`, `BREVO_API_KEY`, `xkeysib-`, `PRIVATE KEY`, `CRON_SECRET`, `JWT_SECRET_KEY`: **0 matches**. |
| Live Render/Vercel Dashboard Secret Sync | **PENDING OWNER APPROVAL** | Confirm Render & Vercel dashboards hold current production secrets without modifying them here. |

---

## 3. Firebase Authentication & Firestore Rules

| Item | Classification | Evidence / Details |
|---|---|---|
| Firebase Admin Initialization | **READY** | Verified `Firebase Admin initialized: True (via FIREBASE_CREDENTIALS, project_id=ei-hub-9a4a2)`. |
| Token Verification & RBAC | **READY** | Backend enforces `verify_id_token(..., check_revoked=True)`, `require_admin`, `require_faculty_or_admin`, and D1-authoritative role resolution (`209 passed` in backend pytest). |
| Firestore Security Rules (`firestore.rules`) | **READY** | Default-deny (`match /{document=**}`), `profiles` create/delete denied to clients, authority fields immutable, `activity_logs` client writes denied. |
| Live Firestore Rules Deployment Check | **NOT VERIFIED** | Rules file verified locally; live deployed ruleset in Firebase Console not queried/modified without approval. |

---

## 4. Git Cleanup (Tracked Local SQLite Files)

| File | Classification | Required for Prod? | Action |
|---|---|---|---|
| `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/...sqlite` | **PENDING OWNER APPROVAL** | **No** (local Wrangler miniflare dev state) | Keep until owner approves `git rm --cached` |
| `database/database.db` | **PENDING OWNER APPROVAL** | **No** (local dev SQLite; Render uses Cloudflare D1) | Keep until owner approves `git rm --cached` |
| `database/migrations/*.sql` | **READY** | Reference SQL scripts | Keep in repository |

---

## 5. Deployment Preparation, Build & Rollback

| Item | Classification | Evidence / Details |
|---|---|---|
| Frontend Production Build | **READY** | `npm run lint` (`0`), `npm test` (`0`), `npx tsc --noEmit` (`0`), `npm run build` (`0`, 2862 modules, 55 precache entries). |
| Backend Test Suite & Security Scans | **READY** | `pytest -q --tb=short`: `209 passed, 1 warning` (`BACKEND_EXIT=0`); `pip-audit`: `0` vulnerabilities (`PIPAUDIT_EXIT=0`); `bandit`: `0 High`. |
| API Health Check (`/api/health`) | **READY** | Configured in `render.yaml` and `backend/app/main.py:2265`; verifies OCR binaries and logs startup errors without leaking secrets. |
| Local Docker Build (`docker/backend.Dockerfile`) | **NOT VERIFIED** | `docker` CLI is not installed on this Windows host; Render builds `docker/backend.Dockerfile` (`python:3.11-slim`, `tesseract-ocr`, `poppler-utils`, `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000}`). |
| Live Production Deploy (Render + Vercel) | **PENDING OWNER APPROVAL** | Execute only after D1 backup + migration `001`–`004` succeed. |

### Deployment & Rollback Runbook (For Approved Cutover)
1. **Pre-Deploy Backup:** `npx wrangler d1 export ei-hub-db --remote --output=backups/ei_hub_pre_4_43.sql`
2. **Apply D1 Migrations:** Run `apply_d1_migrations(client, expected_database_id="ecf93e46-708d-44ca-885f-ffc169f0fce5", dry_run=False)` and confirm `safe_to_apply=True` and `pending_migrations=[]`.
3. **Deploy Backend (Render) & Frontend (Vercel):** Trigger Render deploy of `eihub-backend` and Vercel deploy of `frontend/dist`. Verify `GET /api/health` returns `200` and startup logs report `[Lifespan] Read-only D1 schema compatibility verified.`
4. **Rollback Plan:**
   - **Code Rollback:** Redeploy the previous Render container revision and previous Vercel deployment.
   - **Database Rollback (only if corrupted):** Restore from `backups/ei_hub_pre_4_43.sql` via `npx wrangler d1 execute ei-hub-db --remote --file=backups/ei_hub_pre_4_43.sql` (requires explicit owner approval).
