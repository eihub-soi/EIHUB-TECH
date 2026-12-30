# EI HUB TECH — Innoventry

Official hardware and component inventory management platform for **KGISL Institute of Technology — School of Innovation**.

**Production Frontend:** https://ei-hub.vercel.app

**Production API:** Cloudflare Worker (`eihub-track-a-worker-production`) proxied via Vercel `/api/*` rewrites

---

## Architecture & Tech Stack

| Layer | Technology | Details |
| :--- | :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite 5, Tailwind CSS | Hosted on Vercel (`frontend/`), built to `frontend/dist` |
| **Backend API** | Cloudflare Workers (TypeScript) | Single-institution API in `workers/track-a/src/` |
| **Database** | Cloudflare D1 (`ei-hub-soi`) | SQLite-backed D1 with 26 SQL migration files (`0001`–`0024`) in `workers/track-a/migrations/` |
| **Object/KV Storage** | Cloudflare KV (`FILES_KV`) | File/attachment metadata, taxonomy cache, and rate-limit state |
| **Authentication** | Firebase Auth (`ei-hub-9a4a2`) + Brevo OTP | Institutional `@kgkite.ac.in` email OTP verification, role-based access control, and HMAC-signed edge/OTP tokens |
| **Operations & CI** | GitHub Actions | Daily D1 backup & restore verification (`d1-daily-backup.yml`), 5-minute uptime monitor (`uptime-monitor.yml`), and deploy/verify (`deploy-and-verify.yml`) |

---

## Core Capabilities

### Student
- Browse and search component inventory, view availability, and manage cart requests (`/student/browse`, `/student/cart`).
- Submit component borrow requests, track approval status, and view history (`/student/requests`, `/student/history`).
- Submit component return requests and view notifications (`/student/return`, `/student/notifications`, `/student/profile`).

### Faculty
- Review and atomically approve/reject student borrow requests and return approvals (`/faculty/pending-requests`, `/faculty/return-approvals`, `/faculty/approval-history`).
- Inspect inventory, outstanding items, purchase orders, and stock entry history (`/faculty/inventory`, `/faculty/outstanding`, `/faculty/purchases`, `/faculty/stock-entry-history`).
- View reports and manage academic settings (`/faculty/reports`, `/faculty/settings`).

### Admin
- Full user lifecycle management, including active/suspended users, role management, and password reset (`/admin/users`).
- Academic batch management: deactivating a batch atomically suspends its active students (`Academic batch deactivated`), and reactivating a batch automatically reactivates batch-suspended students while preserving manually suspended accounts (`/admin/settings`).
- Smart CSV/Excel component import and Purchase Bill OCR/CSV import with reconciliation and confirmation checklist (`/admin/imports`, `/admin/purchases`).
- Inventory, outstanding tracking, approvals, email reports, and audit logs (`/admin/inventory`, `/admin/outstanding`, `/admin/pending-requests`, `/admin/return-approvals`, `/admin/reports`, `/admin/reports/email`).

---

## Repository Structure

```text
.
├── .github/workflows/          # Daily D1 backup, uptime monitoring, and CI/CD workflows
├── docs/                       # System docs and docs/production/ audit & ops guides
├── frontend/                   # React + Vite + Tailwind web application
│   ├── src/                    # Pages, components, contexts, services, and frontend tests
│   └── package.json            # Frontend build, lint, unit test, and Playwright E2E scripts
├── workers/track-a/            # Cloudflare Worker API & D1 backend
│   ├── migrations/             # D1 SQL migrations (0001 through 0024)
│   ├── src/                    # Worker TypeScript source
│   ├── tests/                  # Miniflare/D1 integration and regression tests
│   ├── wrangler.jsonc          # Local development Wrangler configuration
│   └── wrangler.production.jsonc # Production Wrangler configuration
├── .env.example                # Environment variable template
├── package.json                # Root workspace scripts delegating to frontend/
└── vercel.json                 # Vercel outputDirectory and /api/* rewrite configuration
```

---

## Local Development

### Prerequisites
- Node.js 20+ and npm
- Cloudflare Wrangler CLI (installed via `frontend/devDependencies` or `npx wrangler`)
- Optional for full-stack Playwright E2E: Playwright Chromium browser

### Setup

1. **Install dependencies**
   ```bash
   cd frontend
   npm install
   cd ..
   ```

2. **Configure environment variables**
   - Copy `.env.example` as needed for local frontend/Firebase variables.
   - Configure `workers/track-a/.dev.vars` for local Worker secrets (such as `BREVO_API_KEY`, `OTP_HMAC_SECRET`, and `EDGE_SIGNATURE_SECRET`) if testing authenticated/OTP flows locally.

3. **Run local dev servers** (Vite frontend + local Wrangler Worker on port `8787`)
   ```bash
   npm run dev
   ```
   The frontend runs via Vite and proxies `/api/*` requests to the local Wrangler Worker (`workers/track-a/wrangler.jsonc`).

---

## Testing & Verification

### Frontend Unit Tests, Lint & Build
Run from the repository root:
```bash
npm test       # Runs frontend unit & regression test suites
npm run lint   # TypeScript type-checking (tsc --noEmit)
npm run build  # Production TypeScript + Vite build (frontend/dist)
```

### Worker Integration & Regression Tests
Run individual or full Miniflare/D1 Worker suites from `workers/track-a/`:
```bash
node workers/track-a/tests/run_track_a_worker_tests.mjs
```
Targeted suites in `workers/track-a/tests/` include:
- `test_otp_registration_and_jwt.mjs` — OTP registration, JWT validation, and edge-signature checks
- `test_batch_deactivation_suspension.mjs` — Atomic batch deactivation suspension and automatic batch reactivation
- `test_idempotency_and_workflows_e2e.mjs` — Request, approval, return, and idempotency replay flows
- `test_audit_remediations_2026_12_29.mjs` — Multi-item stock atomicity, rate limiting, and security checks

### Isolated Full-Stack Playwright E2E Suite
Runs against isolated local Vite, local Wrangler Worker, and disposable local Miniflare D1 state (without touching Production):
```bash
npm run test:e2e:fullstack
```
See [docs/production/FULLSTACK_E2E_REGRESSION_GUIDE.md](docs/production/FULLSTACK_E2E_REGRESSION_GUIDE.md) for prerequisites and details.

---

## Production Operations & Deployment

- **Frontend (Vercel):** Automatically deploys from `main` using `vercel.json` (`frontend/dist`, `/api/:path*` rewrite to the Production Worker).
- **Backend Worker (Cloudflare):** Deployed from `workers/track-a/` using `wrangler.production.jsonc`.
- **Database Backup & Monitoring:**
  - `.github/workflows/d1-daily-backup.yml` exports Production D1 daily, restores into an isolated SQLite database, and verifies `PRAGMA integrity_check`, zero foreign-key violations, and inventory consistency.
  - `.github/workflows/uptime-monitor.yml` runs scheduled health probes against Production endpoints.

---

## Documentation

- [Architecture Overview](docs/architecture.md)
- [API Reference](docs/api.md)
- [Authentication Flow](docs/auth-flow.md)
- [Email & OTP Flow](docs/email-flow.md)
- [Deployment Guide](docs/deployment.md)
- [Full-Stack E2E Regression Guide](docs/production/FULLSTACK_E2E_REGRESSION_GUIDE.md)
- [Production Operations & Maintenance](docs/production/PRODUCTION_OPERATIONS_AND_MAINTENANCE.md)
- [Uptime Monitoring Guide](docs/production/UPTIME_MONITORING_GUIDE.md)
