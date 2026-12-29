# Full-Stack Playwright E2E Regression Guide

`frontend/src/test_full_e2e_playwright.mjs` is the permanent local full-stack browser regression suite for **EI HUB TECH**. It exercises all 11 end-to-end user journeys across Student, Faculty, and Admin roles against an isolated local stack with zero production dependencies.

## Architecture & Isolation

- **Frontend:** Local Vite dev server (`127.0.0.1:14181` by default, configurable via `E2E_VITE_PORT`).
- **Backend Worker:** Local Wrangler dev server (`127.0.0.1:18787` by default, configurable via `E2E_WORKER_PORT`).
- **Database:** Isolated local Miniflare D1 SQLite state (`workers/track-a/.wrangler/state`) initialized fresh from migrations `0001`–`0023` and seeded with disposable `@kgkite.ac.in` test accounts and `E2E-ESP32-Board` (initial stock `10`).
- **Authentication & Edge Signing:** Ephemeral in-memory RS256 JWKS (`DEV_JWKS_JSON`) + Playwright `context.route` interception for Firebase Auth and local HMAC `X-Edge-*` signing. Any pre-existing `workers/track-a/.dev.vars` is backed up before the run and restored in `finally`.
- **Artifacts:** Screenshots are saved to `test-results/e2e-fullstack/` by default (gitignored), or to `E2E_SCREENSHOT_DIR` when set.

## Prerequisites

1. Node.js 20+ installed.
2. Root and frontend dependencies installed (`npm install` in repo root and `frontend/`).
3. Playwright Chromium browser installed (`npx playwright install chromium`).
4. Local ports `18787` and `14181` free (or overridden with `E2E_WORKER_PORT` / `E2E_VITE_PORT`).

## Run Command

From the repository root:

```bash
npm run test:e2e:fullstack
```

Or from `frontend/`:

```bash
npm run test:e2e:fullstack
```

> Ordinary unit tests (`npm test`) do not start Vite, Wrangler, or Playwright and remain independent.
