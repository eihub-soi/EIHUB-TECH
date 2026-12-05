# EI HUB TECH — Deployment Readiness & Runbook Report

**Deployment Readiness:** **CONDITIONALLY READY** (`PENDING OWNER APPROVAL` for Render/Vercel deploy; `NOT VERIFIED` for local Docker build)

## 1. Verified Platform Configurations

- **Render (`render.yaml`, `docker/backend.Dockerfile`, `.dockerignore`):**
  - Build: Docker context `.` using `docker/backend.Dockerfile` (`python:3.11-slim`, `tesseract-ocr`, `poppler-utils`, `COPY requirements.txt .`, `pip install -r requirements.txt`).
  - Start: `uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-10000}` (no `--reload`).
  - Health Check: `GET /api/health`.
  - Required Secrets (`sync: false`): `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_D1_DATABASE_ID`, `FIREBASE_CREDENTIALS`, `JWT_SECRET_KEY`, `BREVO_API_KEY`, `CRON_SECRET`.
  - Env Vars: `ENVIRONMENT=production`, `PORT=10000`, `ALLOWED_ORIGINS=https://testcase-ei.vercel.app`.
- **Vercel (`vercel.json`):**
  - Output: `frontend/dist` (`npm run build`: `tsc && vite build`).
  - API Proxy: `/api/:path*` -> `https://eihub-tech.onrender.com/api/:path*` over HTTPS.
  - Exclusions: `backend/.venv/**`, `.git/**`, `*.db`, `*.sqlite`.

## 2. External Verification Required

- **Docker Build (`NOT VERIFIED` locally — `docker` CLI absent on Windows):**
  Run on Linux/CI: `docker build -f docker/backend.Dockerfile -t eihub-backend:verify .`

## 3. Approved Deployment & Rollback Steps

1. **Deploy:** Trigger Render deploy (`eihub-backend`) -> verify `GET https://eihub-tech.onrender.com/api/health` returns `200` -> trigger Vercel deploy (`frontend/dist`) -> execute Safe Live E2E Test Plan.
2. **Rollback:** Revert Render service to the previous healthy container revision and roll back Vercel to the previous production deployment. Do **not** roll back D1 unless data corruption occurs (in which case restore `backups/eihub-d1-backup-2026-12-04.sql` with owner approval).
