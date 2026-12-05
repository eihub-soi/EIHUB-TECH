# EI HUB TECH — Multi-Tenant Website & Lab Platform

## Project Overview
EI HUB TECH is a zero-cost (₹0), multi-tenant website and institutional lab operations platform. The original KGISL EI HUB institution (`tenant_kgisl_eihub`) is preserved as the first tenant alongside a central Super Admin Control Plane (`/platform/dashboard`), per-tenant Admin & Website Builder (`/admin/website`), and public tenant websites (`/site`).

## Architecture & Tech Stack (₹0 Free-Tier Compatible)
- **Edge & Frontend:** React 18, TypeScript, Vite 5, Tailwind CSS, Vercel Hobby + `middleware.ts` (HMAC-SHA256 tenant-host signing)
- **Backend API:** Python 3.13, FastAPI (`backend/app/main.py`, `tenant.py`, `api/routes/platform.py`, `tenant_admin.py`, `storage.py`) on Render Free (`plan: free`)
- **Database:** Cloudflare D1 (`ei-hub-soi`) / isolated SQLite for local dev & testing (migrations `001`–`008`)
- **Authentication:** Firebase Auth (Spark Free) + server-side `verify_tenant_membership`
- **Email:** Brevo Free HTTP API (`backend/app/services/email_service.py`)

## Quick Start (Local Development)

### 1. Environment Setup
Copy `.env.example` to `.env` and configure your local environment variables (see `security/FINAL_ENVIRONMENT_VARIABLES.md`). Never commit secrets.

### 2. Firebase Emulators (Optional Local Auth/Firestore)
```powershell
firebase emulators:start
```
Configured in `firebase.json` (Auth `:9099`, Firestore `:8080`, UI `:4000`).

### 3. Run Backend & Local D1/SQLite
```powershell
cd backend
python -m uvicorn app.main:app --reload --port 8000
```
For local D1 testing with Wrangler:
```powershell
npx wrangler d1 migrations list ei-hub-soi --local
```

### 4. Run Frontend
```powershell
cd frontend
npm install
npm run dev
```
Access the app at `http://localhost:5173`, public tenant site at `http://localhost:5173/site`, tenant website manager at `/admin/website`, and Super Admin at `/platform/dashboard`.

## Testing
```powershell
# Backend (full isolated suite)
python -m pytest backend/ -q --tb=short

# Frontend
cd frontend
npm run lint
npm test
npm run build
```

## Security & Operations Documentation
- [Final Architecture](security/FINAL_PROJECT_ARCHITECTURE.md)
- [Final Security Audit](security/FINAL_SECURITY_AUDIT.md)
- [Tenant Isolation Report](security/FINAL_TENANT_ISOLATION_REPORT.md)
- [Database Migration Guide](security/FINAL_DATABASE_MIGRATION_GUIDE.md)
- [Backup & Recovery Guide](security/FINAL_BACKUP_AND_RECOVERY_GUIDE.md)
- [Deployment Guide](security/FINAL_DEPLOYMENT_GUIDE.md)
- [Free-Tier Limits](security/FINAL_FREE_TIER_LIMITS.md)
- [Testing Guide](security/FINAL_TESTING_GUIDE.md)
- [Operations Guide](security/FINAL_OPERATIONS_GUIDE.md)
- [Rollback Guide](security/FINAL_ROLLBACK_GUIDE.md)
