# EI HUB TECH — Remaining Security Tasks & Manual Approval Items

## 1. Remaining Frontend Dependency Findings (`npm audit --omit=dev`)

After fixing `websocket-driver` (`0.7.5 -> 0.8.3`), removing unused `xlsx`, and upgrading `jspdf@^4.2.1` + `jspdf-autotable@^5.0.9`, **6 production findings (1 moderate, 5 high, 0 critical)** remain in `frontend/`:

1. **`react-router` / `react-router-dom` (`6.30.6`, High):**
   - Advisories: `GHSA-wrjc-x8rr-h8h6` (backslash in `<Link>`/`useNavigate`), `GHSA-337j-9hxr-rhxg` (SSR `deserializeErrors()` — not applicable, Vite SPA has no SSR), `GHSA-7m2v-44vx-v55w` (`redirect()` loader paths — not used), `GHSA-x8j4-g9rr-8j87` (`matchPath` ReDoS).
   - *Why not auto-upgraded:* `npm audit` requires a breaking major upgrade to `react-router-dom@7.18.7`.
   - *Mitigation:* All `<Link>` and `navigate()` targets in the SPA are static/internal routes; schedule a dedicated v6 -> v7 router migration PR with full route testing.
2. **`@grpc/grpc-js <= 1.13.5` via `firebase@12.19.0 -> @firebase/firestore@4.17.2` (High):**
   - Advisories: `GHSA-m9gg-hp2v-232j`, `GHSA-f596-whhp-79r4` (Node.js gRPC server/client transport).
   - *Why not auto-upgraded:* `npm audit fix --force` suggests *downgrading* `firebase` to `9.14.0` (breaking downgrade). Browser Vite bundles do not execute Node `@grpc/grpc-js` server transport.
   - *Mitigation:* Monitor `firebase` 13.x compatibility in a dedicated upgrade branch.
3. **Dev-only build tooling (`npm audit`, non-prod):** `esbuild <= 0.24.2` (via `vite@5.4.21`), `glob` / `minimatch` (via `workbox-build` / `vite-plugin-pwa`) affect local dev/build tooling only, not production runtime bundles.

---

## 2. Python Dependency Vulnerability Scan (`pip-audit`)

- Verified clean on 2026-12-04: `python -m pip_audit -r backend/requirements.txt --progress-spinner off --timeout 10` returned **`No known vulnerabilities found`** (`PIPAUDIT_EXIT=0`). Keep `pip-audit` enabled in CI for ongoing monitoring.

---

## 3. Tracked Local SQLite Artifacts in Git

- `git ls-files` shows `database/database.db` and `.wrangler/state/v3/d1/miniflare-D1DatabaseObject/5602aeb37374e5f05be713bc301c6ecb7e23ed8462e56ad7a86990b8aad8c179.sqlite` are tracked in Git.
- **Manual Action (Approval Required):** Confirm they contain only non-sensitive dev/seed data, then untrack with `git rm --cached` without rewriting Git history unless explicitly approved.

---

## 4. Production Deployment & Credential Checklist (Manual Approval Required)

1. Confirm all Render/Vercel secrets (`CLOUDFLARE_API_TOKEN`, `FIREBASE_CREDENTIALS`, `BREVO_API_KEY`, `CRON_SECRET`, `JWT_SECRET_KEY`) exist only in platform secret managers.
2. Rotate any shared credentials manually if any `.env` or service-account JSON was ever shared outside the owner's machine.
3. Take a Cloudflare D1 backup and run `apply_d1_migrations(..., expected_database_id=..., dry_run=True)` before any live migration.
