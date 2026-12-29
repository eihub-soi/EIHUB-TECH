# EI HUB TECH — Phase 3: Production Reliability & Monitoring Implementation Plan

**Baseline Release:** `c3dbe13c22f9306303ac7312bfa116f8022dcb90` (`main`)  
**Production Resources:** Vercel `eihub` (`https://ei-hub.vercel.app`) | Worker `eihub-track-a-worker-production` (`ab96d14c-bb70-44e4-8fcc-f6a2cda6c1ee`) | D1 `ei-hub-soi` (`ecf93e46-708d-44ca-885f-ffc169f0fce5`) | Firebase `ei-hub-9a4a2` | KV `FILES_KV` | Brevo  
**Status:** Audit & Implementation Plan Only (No code, config, schema, or Production changes applied)

---

## 1. Current-State Audit

- **Production Health & Guards:** `/api/health` (`HTTP 200`, `database_connected: true`), direct unsigned Worker (`/api/health` -> `403`), and unauthenticated `/api/profiles` (`401`) are active.
- **Telemetry Storage:** `workers/track-a/src/ops_monitor.ts` (`lines 59-108`) stores `totalRequests`, `s2xx3xx`, `s401`, `s403`, `s429`, `s500–504`, `authFailures`, `workerExceptions`, `dbFailures`, and `latencySamples` in **isolate-local JavaScript variables**. These counters **do not survive Worker isolate termination** and are not aggregated across Cloudflare PoPs.
- **Cron & Retention:** `wrangler.production.jsonc` runs `0 9 * * *` and `0 10 * * *`, invoking `cleanup.ts` (90-day retention) and `reminders.ts` (with `saveCronRunRecord` in `FILES_KV`).
- **Backups & Workflows:** `.github/workflows/d1-daily-backup.yml` runs `scripts/ops/d1_backup_and_verify.mjs` + `scripts/ops/health_monitor.mjs` once daily (`02:00 UTC`). `.github/workflows/deploy-and-verify.yml` is manual (`workflow_dispatch`).

---

## 2. Existing Monitoring Capabilities (Verified)

| Capability | Source | Verified? |
| --- | --- | --- |
| Synthetic probe (`/`, `/api/health`, `/api/public/academic-options`, `/api/auth/me`, direct Worker `403`) + Brevo failure alert | `scripts/ops/health_monitor.mjs` | **Verified** |
| Daily D1 export + isolated SQLite `PRAGMA foreign_key_check` + 16-table check | `scripts/ops/d1_backup_and_verify.mjs`, `.github/workflows/d1-daily-backup.yml` | **Script verified locally; GitHub Actions run unverified here** |
| In-isolate API counters + deduplicated Brevo alert email (`sendOpsAlertEmail`) | `workers/track-a/src/ops_monitor.ts`, `/api/ops/*` (`index.ts:2414-2445`) | **Unit-tested; ephemeral per isolate** |

---

## 3. External Uptime Monitoring Design (P1)

- **Requirement:** Checks at `<= 5 minute` intervals covering `/` (Frontend), `/api/health` (Worker + D1 `database_connected` + latency), `/api/public/academic-options` (`200`), `/api/auth/me` (`401`), direct Worker `/api/health` (`403`), SSL/domain availability, alert deduplication, and recovery notification.
- **Evaluated Options:**
  1. **GitHub Actions `on: schedule: '*/5 * * * *'` (`health_monitor.mjs`):** Uses existing `scripts/ops/health_monitor.mjs` + Brevo (`eihubsoi@gmail.com`) without introducing a new cloud project. *Limitation:* GitHub Actions cron can experience queue delays during peak load and consumes Actions minutes on private repos (2,000–3,000 free mins/mo on GitHub Free; `*/5` = ~8,640 runs/mo × ~0.5 min = ~4,320 mins/mo, so **15-minute** or **external** is needed on private Free tier, whereas public repos are free).
  2. **Dedicated External Uptime Provider (e.g., UptimeRobot / Better Stack / Cloudflare Health Checks):** Provides true 1–5 min multi-region probes, built-in recovery alerts, and zero GitHub Actions minute burn; requires third-party account & webhook/Brevo setup (approval required).
- **Recommended P1 Design:** Add a lightweight state-tracking wrapper around `scripts/ops/health_monitor.mjs` (alert on 2 consecutive failures, send `[RECOVERY]` alert when returning to `healthy`, never include secrets) and run via approved 5-minute scheduler (public/Team GitHub Actions or approved external monitor).

---

## 4. Persistent Security & API Telemetry Architecture (P2)

- **Comparison (Official Cloudflare Documentation):**

| Solution | Persistence & Cross-Isolate | Query & Retention | Plan / Cost | Operational Trade-off |
| --- | --- | --- | --- | --- |
| **Current `ops_monitor.ts` + `FILES_KV`** | **No** (isolate memory lost on recycle; KV only holds cron markers) | Snapshot only (`getOpsMetricsSnapshot`) | Free / existing | Cannot aggregate `401`/`403`/`429`/`500` across PoPs |
| **Workers Analytics Engine** | **Yes** (global, non-blocking `writeDataPoint`) | **90 days** retention; SQL API (`POST /analytics_engine/sql`, 20 blobs / 20 doubles / 1 index per point, 250 points/invocation) | Workers Paid (\$5/mo base) + flat per data point & per SQL query | **Recommended:** Zero D1 write contention, zero latency impact, safe for high-QPS telemetry |
| **Cloudflare Logpush (Workers Trace Events)** | **Yes** (streams raw trace events to R2/S3/etc.) | Depends on destination (e.g. R2) | **Workers Paid only** (10M req/mo included, \$0.05/additional million) | Higher cost + requires external log bucket (R2) |
| **D1 Telemetry Table** | **Yes** | SQL queries in `ei-hub-soi` | Included in D1 rows written | **Not recommended:** Adds serial D1 writes on every error/auth failure |

- **Recommended P2 Schema (Workers Analytics Engine):**
  - `index`: `event_category` (`auth_invalid_jwt`, `auth_expired_jwt`, `hmac_invalid`, `hmac_replay`, `rate_limit_429`, `rbac_403`, `api_5xx`, `d1_error`, `email_failed`, `cron_failed`).
  - `blobs`: `[route_group, method, error_code, role_or_anon]` — **NEVER** raw JWTs, passwords, API keys, `Authorization` headers, or user PII.
  - `doubles`: `[http_status, latency_ms, 1]`.
  - Non-blocking `try { env.TELEMETRY?.writeDataPoint(...) } catch {}` so telemetry failure never breaks business requests.

---

## 5. Automated Read-Only Inventory Reconciliation Specification (P3)

- **Verified Stock Semantics (`workers/track-a/src/stock_entries.ts:98-126`):**
  - `computeComponentBorrowedQty` calculates active borrowed quantity from `request_items` (`approved_qty - accepted_returned_qty`) for requests whose status is not in `('pending', 'rejected', 'cancelled', 'canceled')` (and legacy `requests` rows without `request_items`).
  - Importantly, `total_stock - available_stock` equals `borrowed_qty + unavailable_qty` (manual holds/damaged/archived allocations), **not** always `borrowed_qty` alone!
- **Read-Only Reconciliation Checks (Zero writes, zero notifications):**
  1. `available_stock < 0` or `total_stock < 0`.
  2. `available_stock > total_stock`.
  3. `total_stock - available_stock < active_borrowed_qty` (impossible over-allocation).
  4. Duplicate `stock_transactions` with identical `(reference_type, reference_id, component_id, transaction_type)` where non-correction.
  5. `purchase_orders` (`status = 'received'`) missing corresponding `purchase_order_items` or `stock_transactions`.
  6. `return_requests` (`status = 'approved'`) where `return_request_items` sum mismatches `request_items.returned_qty`.
- **Execution & Schedule:** Read-only Worker helper `runInventoryReconciliationReport(appDb)` exposed via Admin-only `GET /api/ops/reconcile-report` (read-only) and optional weekly cron summary saved to `FILES_KV` (`ops:reconcile:last`) + Brevo admin alert only if discrepancies > 0.

---

## 6. GitHub Actions Workflow Audit

- **`.github/workflows/d1-daily-backup.yml`:**
  - *Trigger:* `0 2 * * *` (`07:30 IST`) + `workflow_dispatch`.
  - *Secrets:* `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BREVO_API_KEY`.
  - *Behavior:* Exports `ei-hub-soi`, verifies SQLite FK/tables/Worker compat, uploads `14`-day artifact, runs `health_monitor.mjs`.
  - *Audit Note:* **Source-verified only**; actual remote GitHub Actions run history/secret presence was **not** triggered or verified in this read-only phase.
- **`.github/workflows/deploy-and-verify.yml`:**
  - *Trigger:* `workflow_dispatch` (manual only).
  - *Behavior:* Deploys `wrangler.production.jsonc`, runs `health_monitor.mjs`, runs `wrangler rollback --config wrangler.production.jsonc --yes` `if: failure()`.
  - *Audit Note:* **Source-verified only**; rollback path was previously tested on staging, not executed on Production.

---

## 7. Incident Response Scenarios (Summary Matrix)

| Scenario | Detection | Severity | Immediate Safe Response | Approval Needed |
| --- | --- | --- | --- | --- |
| Website / Worker down | `health_monitor.mjs` (`!= 200`) | **Critical** | Inspect Vercel/Cloudflare logs; `wrangler rollback` or Vercel re-alias | **Yes** (rollback) |
| D1 unavailable | `/api/health` (`database_connected: false`) | **Critical** | Halt writes/migrations; check Cloudflare D1 status | **Yes** (restore) |
| Telemetry unavailable | `writeDataPoint` catch / missing SQL API data | **Low** | Business requests continue unaffected; check Analytics Engine token | No |
| Alert failure | Brevo API non-200 | **Medium** | Check `BREVO_API_KEY` / quota; log locally | **Yes** (key rotate) |
| Inventory discrepancy | Weekly reconciliation report (`discrepancies > 0`) | **High** | Export read-only evidence; never auto-repair | **Yes** (stock fix) |
| Backup / Actions failure | Brevo `[EI HUB BACKUP ALERT]` | **High** | Run manual `wrangler d1 export` + `verifySqlDumpInIsolatedDb` | No (read-only export) |

---

## 8–12. Implementation Roadmap, Costs, Acceptance Criteria & Approvals

| Phase | Files Expected to Change | Infra Dependencies | Rollback | Approval Required? |
| --- | --- | --- | --- | --- |
| **P1: External Uptime (<=5m)** | `scripts/ops/health_monitor.mjs`, `.github/workflows/uptime-monitor.yml` (or external monitor config) | GitHub Actions minutes (or external monitor) | Disable workflow / monitor | **Yes** |
| **P2: Persistent Telemetry** | `workers/track-a/src/ops_monitor.ts`, `workers/track-a/src/index.ts`, `wrangler.production.jsonc` (`analytics_engine_datasets`) | Workers Paid (\$5/mo) + Analytics Engine binding | Remove binding & redeploy Worker | **Yes** |
| **P3: Read-Only Reconciliation** | `workers/track-a/src/reconcile.ts`, `workers/track-a/src/index.ts` (`GET /api/ops/reconcile-report`), `test_reconcile.mjs` | Existing D1 + `FILES_KV` | Revert route & redeploy Worker | **Yes** |
| **P4: GitHub Actions Verification** | None (run read-only `workflow_dispatch` on `d1-daily-backup.yml` & inspect logs) | Existing GitHub Secrets (`CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `BREVO_API_KEY`) | N/A | **Yes** |

- **Acceptance Criteria:**
  - **P1:** Simulated failure triggers deduplicated alert within `<= 5 min` and sends recovery alert on restoration.
  - **P2:** `writeDataPoint` records `401`/`403`/`429`/`500` across isolates with **0** PII/JWTs and **0** D1 writes; failure in telemetry never fails business requests.
  - **P3:** Read-only reconciliation detects injected negative stock, `available > total`, and active-loan mismatches in isolated tests with **0** DB writes.
  - **P4:** `d1-daily-backup.yml` completes green in GitHub Actions and produces a verified 14-day artifact.
