# EI HUB TECH — Post-Deployment Verification & Reliability Acceptance Audit

**Audit Timestamp (UTC / IST):** `2026-12-29T09:01:20Z` (`2026-12-29 14:31:20 IST`)  
**Target Release Commit:** `269c101d54a8ebbf1945a627fd436808a1a85326` (`main`)  
**Final Release Decision:** **PASS WITH WARNINGS** *(Frontend `269c101` is READY on Vercel; Production Worker remains on pre-`269c101` version `ab96d14c-bb70-44e4-8fcc-f6a2cda6c1ee`; persistent telemetry is `NOT ACTIVATED`; `Daily D1 Backup & Health Check` on GitHub Actions is `FAIL`.)*

---

## 1. Git Commit Verification — **PASS**

- `git ls-remote origin refs/heads/main`: `269c101d54a8ebbf1945a627fd436808a1a85326` (matches local `HEAD`).
- Commit message: `feat(ops): complete production reliability phases 5-9`.
- `git show --stat --oneline 269c101d54a8ebbf1945a627fd436808a1a85326`: verified **exactly 16 approved files** (`1147 insertions(+), 13 deletions(-)`), zero unrelated files, Track B untouched.

---

## 2. Vercel Production Deployment Verification — **PASS**

Verified via `npx vercel inspect dpl_8ChMo1mP6Keu2zuFUkZJ2BJJNRDF` and `npx vercel ls eihub`:
- **Deployment ID:** `dpl_8ChMo1mP6Keu2zuFUkZJ2BJJNRDF`
- **Project / Target / Status:** `eihub` / `production` / `● Ready` (`Production (Current)`)
- **Created:** `Tue Dec 29 2026 14:27:24 GMT+0530` (`1m 16s` build duration, `0` build errors)
- **URL:** `https://eihub-9iimuuar8-ei-hub.vercel.app`
- **Production Aliases:**
  - `https://ei-hub.vercel.app`
  - `https://testcase-ei.vercel.app`
  - `https://eihub-ei-hub.vercel.app`
  - `https://eihub-git-main-ei-hub.vercel.app`
- **Note:** Vercel `READY` confirms the frontend & Vercel edge middleware deployment for commit `269c101`; it does **not** deploy the Cloudflare Worker.

---

## 3. Public Frontend & Live API HTTP Checks — **PASS**

Executed read-only HTTP checks (`2026-12-29T09:00Z` / `09:01Z`):
- `GET https://ei-hub.vercel.app/`: **HTTP `200`** (`text/html; charset=utf-8`, `342.6ms` in dry-run)
- `GET https://testcase-ei.vercel.app/`: **HTTP `200`** (`text/html; charset=utf-8`)
- `GET https://ei-hub.vercel.app/api/health`: **HTTP `200`** (`application/json`, `{"status":"ok","healthy":true,"runtime":"cloudflare-workers-ts","database_connected":true,"db_latency_ms":98,"r2_enabled":false}`)
- `GET https://ei-hub.vercel.app/api/public/academic-options`: **HTTP `200`** (`537.8ms` in dry-run)
- `GET https://ei-hub.vercel.app/api/profiles` (unauthenticated): **HTTP `401`** (`{"detail":"Missing Bearer authorization token."}`)
- `GET https://ei-hub.vercel.app/api/auth/me` (unauthenticated): **HTTP `401`** (`272.9ms` in dry-run)
- `GET https://eihub-track-a-worker-production.eihubsoi.workers.dev/api/health` (unsigned): **HTTP `403`** (`{"detail":"Missing edge signature."}`)

*(Browser-console error inspection in a headless browser was not executed in this read-only audit; HTTP HTML/API responses and `vite build` passed cleanly.)*

---

## 4. Production Worker Deployment & Version Verification — **WARNING**

Verified via `npx wrangler deployments list --config wrangler.production.jsonc`:
- **Worker:** `eihub-track-a-worker-production`
- **Current Deployed Version ID:** `ab96d14c-bb70-44e4-8fcc-f6a2cda6c1ee` (`100%` traffic)
- **Deployed Timestamp:** `2026-12-29T07:46:45.413Z`
- **Finding:** Commit `269c101` (`~08:57Z`) modified Worker source files (`workers/track-a/src/index.ts`, `ops_monitor.ts`, `stock_entries.ts`, `worker-types.d.ts`, `inventory_audit.ts`). Those Worker changes are **NOT YET DEPLOYED** to Production (`ab96d14c` predates `269c101`).

---

## 5. Database Connectivity Checks — **PASS**

- Live `/api/health` through `https://ei-hub.vercel.app/api/health`: `database_connected: true`, `db_latency_ms: 97–98`.

---

## 6. Persistent Telemetry Activation Status — **NOT ACTIVATED**

- `workers/track-a/wrangler.production.jsonc` contains only `DB` (`ei-hub-soi`) and `FILES_KV` (`7073212fd6c74fdbbb8d3a7b27cc0b48`); `OPS_ANALYTICS` / `[[analytics_engine_datasets]]` is **absent**.
- The Production Worker currently uses **isolate-memory-only telemetry** (`ops_monitor.ts` counters reset on isolate recycle).
- **To activate (requires explicit approval):** Add `[[analytics_engine_datasets]]` (`binding = "OPS_ANALYTICS"`, `dataset = "ei_hub_ops_telemetry"`) to `workers/track-a/wrangler.production.jsonc` and deploy `eihub-track-a-worker-production`.

---

## 7. Inventory Consistency Audit — **PASS (Local Snapshot & Tests)**

- Inspected `workers/track-a/src/inventory_audit.ts`: strictly read-only (`read_only: true`), reuses authoritative `computeComponentBorrowedQty()` from `stock_entries.ts`, uses deterministic `ORDER BY st.created_at ASC, st.rowid ASC`, and covers all 10 invariant/reference/reconciliation checks.
- **Restored Local Snapshot (`backups/ei-hub-soi-2026-12-29-pre-release.sql`, NOT live Production D1):** `14` components scanned, `0` issues, `reconciliation_status: "clean"`.
- **Live Production D1 Audit:** Not executed directly against Production to avoid unnecessary database load.

---

## 8. Backup & Recovery Verification — **FAIL (Scheduled GitHub Workflow) / PASS (Local Restore)**

- **GitHub Actions `Daily D1 Backup & Health Check`:** **FAIL** — Run `52486535534` (`head_sha: 269c101d54a8ebbf1945a627fd436808a1a85326`, `event: schedule`) and the 6 preceding scheduled runs all failed at Step 5 (`Export and Verify D1 Backup in Isolated SQLite`), skipping artifact upload and health monitor steps. Exact step logs require GitHub auth (`NOT VERIFIED` without `gh auth`).
- **Local Backup & Restore Verification (`node scripts/ops/test_backup_restore_verification.mjs`):** **PASS** — Restored `backups/ei-hub-soi-2026-12-29-pre-release.sql` (`304,521` bytes) into `:memory:` and a disposable temp SQLite file: `27` tables, `integrity_check: ok`, `fk_violations: 0`, Worker `/api/health` `200`. `d1_backup_and_verify.mjs` uses read-only `wrangler d1 export --remote` and suppresses Brevo alerts on `--dry-run`.

---

## 9. Uptime-Monitor Workflow Verification — **NOT VERIFIED (Remote) / PASS (Local)**

- Verified `.github/workflows/uptime-monitor.yml` and `scripts/ops/health_monitor.mjs`: 5 read-only probes, `8000ms` timeout, 2 retries on `500/502/503/504`/network errors, 2-consecutive-failure threshold, 1 outage + 1 recovery alert, `uptime-state-${{ github.run_id }}-${{ github.run_attempt }}` cache keys with `continue-on-error: true`, `--dry-run` sends 0 emails, `BREVO_API_KEY` accessed only via `${{ secrets.BREVO_API_KEY }}`.
- **Remote Execution:** `GET /actions/workflows/uptime-monitor.yml/runs` returned `UPTIME_RUNS_TOTAL=0` (`NOT VERIFIED` on GitHub-hosted runners yet).

---

## 10. Regression Test Results (Post-Deployment, Local) — **PASS**

| Check | Result |
| --- | --- |
| `tsc -p workers/track-a/tsconfig.json --noEmit` | **PASS** (`WORKER_TSC=0`) |
| Complete Worker `test_*.mjs` suite (`55` files) | **PASS** (`WORKER_TESTS_PASS=55`, `WORKER_TESTS_FAIL=0`) |
| `node scripts/ops/test_health_monitor.mjs` | **PASS** (`26/26` tests) |
| `node scripts/ops/test_backup_restore_verification.mjs` | **PASS** (`27` tables, `ok`, `0` FK errors, `clean` inventory) |
| `node scripts/ops/health_monitor.mjs --dry-run` | **PASS** (`status: "healthy"`, `5/5` probes, `0` emails) |
| `npm run build` in `frontend/` (`tsc && vite build`) | **PASS** (`FRONTEND_BUILD=0`, `3091` modules, `13.45s`) |
| Frontend unit tests (`src/test_*.mjs`, excluding browser/CLI) | **PASS** (`FRONTEND_UNIT_PASS=16`, `FRONTEND_UNIT_FAIL=0`) |

---

## 11. Final Acceptance Criteria Answers

1. **Is the frontend Production deployment serving commit `269c101`?** **PASS** — `dpl_8ChMo1mP6Keu2zuFUkZJ2BJJNRDF` is `Ready` (`Production (Current)`) and serving `https://ei-hub.vercel.app` and `https://testcase-ei.vercel.app` (`HTTP 200`).
2. **Is the Production Worker running the expected code?** **WARNING** — Production Worker `eihub-track-a-worker-production` is healthy on `ab96d14c-bb70-44e4-8fcc-f6a2cda6c1ee` (`2026-12-29T07:46:45Z`), which **predates** commit `269c101`. Phase 5–6 Worker code is not yet deployed.
3. **Are persistent telemetry and monitoring operational?** **NOT ACTIVATED / NOT VERIFIED** — `OPS_ANALYTICS` is not bound (`isolate_memory_only`), and `uptime-monitor.yml` has `0` remote runs so far (`local --dry-run` and `26/26` tests pass).
4. **Is the scheduled backup process demonstrably working?** **FAIL** — `Daily D1 Backup & Health Check` failed on run `52486535534` (`269c101`) at Step 5 (`Export and Verify D1 Backup in Isolated SQLite`), although local restore verification of `ei-hub-soi-2026-12-29-pre-release.sql` passes.
5. **Are all regression tests passing?** **PASS** — Worker `tsc` (`0`), `55/55` Worker tests, `26/26` uptime tests, backup restore test, Frontend `tsc && vite build`, and `16/16` frontend unit tests all pass.
6. **Are there unresolved risks or activation requirements?** **YES (BLOCKED / WARNING):**
   - Investigate/fix GitHub Secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BREVO_API_KEY`) for `Daily D1 Backup & Health Check`.
   - Deploy `eihub-track-a-worker-production` (with optional `OPS_ANALYTICS` binding) upon explicit approval.
   - Trigger `uptime-monitor.yml` via `workflow_dispatch` once GitHub Secrets are confirmed.
   - Note realistic capacity: single-D1 `edge_nonces` writes do **not** support `100K` concurrent users.
