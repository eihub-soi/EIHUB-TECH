# EI HUB TECH — Production Operations & Maintenance Manual

**Institution:** KGISL Institute of Technology — School of Innovation  
**Application:** EI HUB TECH (*Innoventry* — *Innovate • Invent • Inspire*)  
**Baseline Release:** `c3dbe13c22f9306303ac7312bfa116f8022dcb90` (`main`)  
**Worker:** `eihub-track-a-worker-production` (`ab96d14c-bb70-44e4-8fcc-f6a2cda6c1ee`)  
**Frontend:** `eihub` (`https://ei-hub.vercel.app`, `dpl_FwzjfoGEsXvceMKsYfLpyaFDLgvL`)  
**Database:** Cloudflare D1 `ei-hub-soi` (`ecf93e46-708d-44ca-885f-ffc169f0fce5`)  
**Auth / Storage / Email:** Firebase `ei-hub-9a4a2` / KV `FILES_KV` / Brevo (`eihubsoi@gmail.com`)

---

## 1. Current Monitoring Inventory (Verified in Repository)

| Capability | Implementation | Status |
| --- | --- | --- |
| **Synthetic Health Probe** | `scripts/ops/health_monitor.mjs` (checks `/`, `/api/health`, `database_connected`, `db_latency_ms <= 2000`, `/api/public/academic-options`, `/api/auth/me` `401`, direct Worker `403`; alerts via Brevo to `eihubsoi@gmail.com`) | **Implemented & Verified** (runs daily via `d1-daily-backup.yml` and on `deploy-and-verify.yml`) |
| **Daily D1 Backup & Restore Test** | `.github/workflows/d1-daily-backup.yml` (`02:00 UTC` / `07:30 IST`) + `scripts/ops/d1_backup_and_verify.mjs` (exports `ei-hub-soi`, verifies `PRAGMA foreign_key_check`, 16 required tables, Worker compatibility, 14-day artifact retention) | **Implemented** (verified locally via `backups/ei-hub-soi-2026-12-29-pre-release.sql`; GitHub Actions execution depends on repo secrets) |
| **In-Worker Telemetry & Ops Alerts** | `workers/track-a/src/ops_monitor.ts` (`recordApiTelemetry`, `checkAndAlertTelemetry`, `recordEmailDeliveryOutcome`, `saveCronRunRecord`, `sendOpsAlertEmail`) + Admin `/api/ops/*` (`index.ts:2414-2445`) | **Implemented & Unit-Tested** (`test_ops_alerts.mjs`, `test_ops_monitoring.mjs`) |
| **Scheduled D1 Retention & Reminders** | `wrangler.production.jsonc` crons `0 9 * * *` & `0 10 * * *` -> `cleanup.ts` (90-day retention on `edge_nonces`, `notifications`, `email_logs`, `otp_verifications`, `audit_logs`) & `reminders.ts` | **Implemented** |

---

## 2. Missing Monitoring Capabilities

1. **Sub-5-Minute External Uptime Monitoring:** `health_monitor.mjs` currently runs once daily (`02:00 UTC`); there is no 1–5 minute external uptime probe.
2. **Cross-Isolate Persistent Metrics / Log Sink:** `recordApiTelemetry` in `ops_monitor.ts` is isolate-local memory; Cloudflare Logpush or Workers Analytics Engine is not configured for persistent `401`/`403`/`429`/`500` aggregation across all PoPs.
3. **Automated Inventory Reconciliation Check:** No scheduled read-only job currently checks `components.available_stock` vs. `total_stock - SUM(active_borrowed)` or `stock_transactions` deltas.
4. **Purchase Import & OCR Failure Telemetry:** Client-side OCR failures (`purchaseOcr.ts`) are surfaced in UI only, not aggregated centrally.

---

## 3. Database Maintenance Plan (`ei-hub-soi`)

- **Migrations:** Never edit applied `.sql` files. Always run `npx wrangler d1 migrations list ei-hub-soi --config wrangler.production.jsonc --remote` before any release (`25/25` applied).
- **Retention Cleanup (`cleanup.ts`):** 90-day retention for `notifications`, `email_logs`, `otp_verifications`, `audit_logs`, plus expired `edge_nonces` (pruned daily + 5% probabilistic on request).
- **Growth & Index Review:** Monitor `edge_nonces` and `audit_logs` row growth monthly (`wrangler d1 info ei-hub-soi`). Confirm queries use existing indexes (`idx_requests_*`, `idx_components_sku_lower`, `idx_stock_tx_component`, `idx_realtime_events_seq_scope`).
- **Read-Only Consistency Queries:** Inspect `PRAGMA integrity_check;` and `PRAGMA foreign_key_check;` on exported SQLite snapshots—never directly mutate Production rows for cleanup.

---

## 4. Backup and Recovery Plan

- **Schedule:** Daily automated export at `02:00 UTC` (`07:30 IST`) via `.github/workflows/d1-daily-backup.yml` (14-day artifact retention) + manual pre-release export (`wrangler d1 export ei-hub-soi --config wrangler.production.jsonc --remote --output backups/ei-hub-soi-<date>.sql`).
- **Latest Verified Baseline Backup:** `backups/ei-hub-soi-2026-12-29-pre-release.sql` (`304,521` bytes, `integrity_check: ok`, `0` FK violations, `25` migrations).
- **Recovery Procedure (Requires Explicit Approval):**
  1. Export current damaged state first for forensics (`wrangler d1 export`).
  2. Verify target backup SQLite integrity locally (`verifySqlDumpInIsolatedDb` / `node:sqlite`).
  3. Restore via `wrangler d1 execute ei-hub-soi --config wrangler.production.jsonc --remote --file=<verified-backup>.sql` only after explicit incident approval.

---

## 5. Security Maintenance Plan

- **Firebase Auth (`auth.ts`):** RS256 + Google JWKS (`1h` cache, `10s` refresh cooldown) + SHA-256 full-token revocation cache (`60s` TTL, max `10,000` entries, raw JWTs never stored, fail-closed `503` on lookup outage). **60-second Firebase revocation window is expected and documented.**
- **D1 RBAC & Suspension (`auth.ts`):** `profiles.is_active` and `profiles.role` are queried fresh on every request (`0 ms` enforcement delay for Admin suspension/role changes).
- **Edge HMAC (`middleware.ts` & `db.ts`):** HMAC-SHA256 with `120s` skew window, `seenEdgeNonces` isolate fast-reject (`20,000` max) with rollback on D1 failure, and atomic D1 `edge_nonces` `INSERT OR IGNORE`.
- **Rate Limiting (`rate_limit.ts`):** Monitor `429` spikes and `AUTH_FAIL_LIMIT` (`60` failures/IP) via Cloudflare Workers dashboard.

---

## 6. Inventory Integrity Plan

- **Protections in Code:** Atomic `db.batch()` mutations on request approval, partial return approval, PO create/edit/delete, and manual stock entry/correction; negative-stock rejection; borrowed-stock deletion guards; `idempotency_key` + `import_hash` duplicate protection on `/api/imports/components/commit`.
- **Read-Only Reconciliation Check (Weekly):**
  - Compare `components.total_stock - components.available_stock` against active approved/unreturned `request_items` quantities.
  - Verify zero rows have `available_stock < 0` or `available_stock > total_stock`.

---

## 7. Email & Notification Reliability Plan

- **Provider:** Brevo (`BREVO_SENDER_EMAIL = eihubsoi@gmail.com`, `DISABLE_EMAIL_SENDING = false`).
- **Reminder Rules (`reminders.ts`):** 3 days before due date, daily during final 3 days, and overdue reminders after due date, deduplicated via `email_logs` and isolated from DB transaction failure (email failure never rolls back request/return D1 state).
- **Failure Visibility:** `recordEmailDeliveryOutcome` in `ops_monitor.ts` tracks delivery failures and alerts via `sendOpsAlertEmail`; inspect `email_logs WHERE status != 'sent'` weekly.

---

## 8. Performance Maintenance Plan

- **Frontend:** Monitor Vite bundle chunk sizes (`vendor-core`, `vendor-pdf`, `vendor-pdfjs` split cleanly; `dist/sw.js` Workbox `skipWaiting` + `NetworkOnly` for `/api/*`).
- **Backend & D1:** Every unique signed request performs 1 D1 `edge_nonces` write; **100K concurrent-user capacity is NOT established** (local simulator `100`–`1000` concurrent numbers are not Production capacity). Monitor `db_latency_ms` in `/api/health` (`< 500 ms` healthy, `> 2000 ms` alert).

---

## 9. Incident Response Procedures

### 9.1 Website Unavailable (`https://ei-hub.vercel.app`)
- **Symptoms:** Non-200 HTTP on `/` or DNS/TLS failure.
- **Evidence / Checks:** `curl -i https://ei-hub.vercel.app/`, Vercel dashboard (`eihub`), `vercel ls -p eihub`.
- **Safe Recovery:** Re-alias or roll back Vercel deployment in `eihub` (**requires approval**).
- **Verify:** `curl -I https://ei-hub.vercel.app/` -> `200`, Playwright `/login` -> `0` console errors.

### 9.2 Worker Unavailable (`eihub-track-a-worker-production`)
- **Symptoms:** `/api/*` returns `502`/`503`/`504` from `middleware.ts`.
- **Evidence / Checks:** `curl https://ei-hub.vercel.app/api/health`, `wrangler deployments list --config wrangler.production.jsonc`, Cloudflare Workers error logs.
- **Safe Recovery:** `wrangler rollback --config wrangler.production.jsonc --yes` (**requires approval**).
- **Verify:** `GET /api/health` -> `200` (`database_connected: true`).

### 9.3 D1 Connection Failure (`ei-hub-soi`)
- **Symptoms:** `/api/health` returns `database_connected: false` or `500` SQL errors.
- **Evidence / Checks:** Cloudflare D1 status, `wrangler d1 info ei-hub-soi`, `edge_nonces` write errors.
- **Safe Recovery:** Check Cloudflare status; avoid running migrations or writes until primary recovers.
- **Verify:** `/api/health` -> `database_connected: true`.

### 9.4 Authentication Failures (Spike in `401`/`503`)
- **Symptoms:** Users cannot sign in or receive `503 Firebase revocation check unavailable`.
- **Evidence / Checks:** Google Cloud Identity Toolkit status, `FIREBASE_API_KEY` secret presence, browser console on `/login`.
- **Safe Recovery:** Verify Firebase quota/billing on `ei-hub-9a4a2`; do **not** disable `isTokenRevoked` or JWKS checks.
- **Verify:** Test authorized sign-in -> `GET /api/profiles` -> `200`.

### 9.5 Suspicious API Activity / Replay Attempts (`403`/`429` Spikes)
- **Symptoms:** High `403 Invalid edge signature` / `Replayed edge request` / `429` rates.
- **Evidence / Checks:** Cloudflare security/analytics, `audit_logs`, `edge_nonces` counts.
- **Safe Recovery:** If `EDGE_SIGNING_KEY` compromise is suspected, rotate using `EDGE_SIGNING_KEY_PREV` + `EDGE_SIGNING_KEY` (**requires approval**).
- **Verify:** Direct unsigned Worker `/api/health` -> `403`, `/api/health` via Vercel -> `200`.

### 9.6 Inventory Inconsistency
- **Symptoms:** `available_stock < 0` or mismatch with active loans.
- **Evidence / Checks:** Read-only query on `components`, `requests`, `return_requests`, `stock_transactions`, `audit_logs`.
- **Safe Recovery:** Reconcile via authorized Stock Correction API (`/api/stock-entries/:id/correct`) with audit trail (**requires approval**).

### 9.7 Purchase Import Failure
- **Symptoms:** OCR/Excel import fails or duplicate invoice rejected (`409`).
- **Evidence / Checks:** `import_jobs` (`status`, `error_message`), browser console, file MIME/size.
- **Safe Recovery:** Confirm no partial stock change occurred; re-upload clean PDF/XLSX/CSV.

### 9.8 Email Delivery Failure
- **Symptoms:** Brevo `email_logs` showing `failed` or missing OTP/reminder emails.
- **Evidence / Checks:** `email_logs`, Brevo dashboard/quota, `BREVO_API_KEY` secret.
- **Safe Recovery:** Replenish Brevo quota or update key (**requires approval**); DB transactions remain intact.

### 9.9 Accidental Deployment
- **Symptoms:** Unexpected Worker version or Vercel deployment active.
- **Evidence / Checks:** `wrangler deployments list`, `vercel ls -p eihub`, `git log -n 5`.
- **Safe Recovery:** Roll back Worker (`wrangler rollback`) or promote previous Vercel deployment (**requires approval**).

### 9.10 Database Recovery
- **Symptoms:** Data corruption or accidental deletion.
- **Evidence / Checks:** Export current DB; verify latest `backups/daily/*.sql` in isolated SQLite.
- **Safe Recovery:** Restore verified SQL dump (**requires explicit approval**).

---

## 10. Daily, Weekly, and Monthly Maintenance Checklists

- **Daily:** Run/check `d1-daily-backup.yml` & `health_monitor.mjs` (`/api/health` `200`, `database_connected: true`); review `ops_monitor` alert emails; check `email_logs` failures.
- **Weekly:** Verify latest D1 backup restores cleanly (`node scripts/ops/d1_backup_and_verify.mjs --verify-latest`); check `db_latency_ms` trend; run read-only inventory/stock consistency check; review `401`/`403`/`429`/`500` patterns.
- **Monthly:** Run `npm audit` (frontend/root); run full `54` Worker + `18` security + `16` frontend + Playwright E2E suites; review `ei-hub-soi` table growth; review recovery & rollback steps.

---

## 11. Risk Register

| Risk | Severity | Current Mitigation | Recommended Action (Requires Approval) |
| --- | --- | --- | --- |
| Serial D1 `edge_nonces` writes limit concurrency | **High** | Isolate fast-reject `seenEdgeNonces` + daily cleanup | Migrate nonce replay store to 256-shard Durable Objects |
| 60s Firebase-only revocation window | **Medium** | SHA-256 full-token cache + immediate `0 ms` D1 `is_active` check | Acceptable; document or use D1 suspension for immediate revoke |
| Daily-only synthetic health check | **Medium** | `d1-daily-backup.yml` + `ops_monitor.ts` | Add 1–5 min external uptime check |
| Live Production write/email workflows untested | **Medium** | Verified in 54 isolated tests + Playwright E2E | Run approved isolated-record Production write smoke test |
| `scripts/load/local_concurrency_bench.mjs` uncommitted locally | **Low** | Preserved untouched in working tree | Commit separately if desired |

---

## 12. Explicit Approval Requirements

Obtain explicit approval before executing any of the following:
1. Any Cloudflare Worker or Vercel Production deployment/rollback.
2. Any D1 schema migration, data fix, or backup restore.
3. Rotating `EDGE_SIGNING_KEY`, `BREVO_API_KEY`, or `FIREBASE_API_KEY`.
4. Provisioning Durable Objects, D1 Read Replication, or upgrading Cloudflare/Vercel/Firebase billing plans.
5. Running live Production write tests or high-volume Production load tests.
