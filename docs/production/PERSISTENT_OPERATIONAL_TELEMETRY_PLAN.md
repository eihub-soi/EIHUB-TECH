# EI HUB TECH — Persistent Operational Telemetry Audit & Implementation Plan

**Audit Date (UTC / IST):** `2026-12-29T09:50:00Z` (`2026-12-29 15:20:00 IST`)  
**Scope:** Read-Only Audit & Implementation Plan for `eihub-track-a-worker-production` (`18803fd` / deployed version `0fbc610d-9bf1-4743-a72c-e36006f0808e`)  
**Status:** **NOT ACTIVATED** (`persistence_mode: "isolate_memory_only"`) — *No infrastructure, bindings, or source files modified.*

---

## 1. Current Telemetry Architecture (Read-Only Audit)

- **`workers/track-a/src/ops_monitor.ts`:**
  - `recordApiTelemetry()` & `getOpsMetricsSnapshot()` store request counts (`total_requests`, `s2xx_3xx`, `s401`, `s403`, `s429`, `s500–s504`, `auth_failures`, `worker_exceptions`, `db_failures`) and a 200-sample latency buffer in **isolate-local JS variables**. These counters **do not survive Worker restarts or isolate recycling** and are not aggregated across Cloudflare PoPs.
  - `emitPersistentTelemetry()` (`ops_monitor.ts:94`) & `normalizeRouteGroup()` (`ops_monitor.ts`) are already implemented and wired at:
    - HTTP response completion (`workers/track-a/src/index.ts:2539`)
    - Scheduled cron completion (`workers/track-a/src/index.ts:2589`)
    - Email delivery outcomes (`workers/track-a/src/ops_monitor.ts:421`, called from `email.ts`)
  - `saveCronRunRecord()` & `sendOpsAlertEmail()` use `env.FILES_KV` for `ops:cron:last`, `ops:backup:last`, and 15-minute alert cooldowns (`ops:alert:cooldown:<alertKey>`).
- **`workers/track-a/src/index.ts:2436–2465` (`GET /api/admin/ops-status`):**
  - Strictly Admin-gated (`if (!isAdmin) throw new HttpError(403, "Admin privileges required.");`), `cache-control: no-store`.
  - Reports `persistence_mode: env.OPS_ANALYTICS ? "analytics_engine" : "isolate_memory_only"`.

---

## 2. Why `OPS_ANALYTICS` Is Unbound

- `workers/track-a/wrangler.production.jsonc` currently defines only `DB` (`ei-hub-soi`) and `FILES_KV` (`7073212fd6c74fdbbb8d3a7b27cc0b48`), with **no `[[analytics_engine_datasets]]` binding**.
- `OPS_ANALYTICS?: AnalyticsEngineDataset` (`index.ts:58`, `worker-types.d.ts:57`) was intentionally kept optional until explicit Production binding approval, so `emitPersistentTelemetry()` safely no-ops (`return false`) in Production.

---

## 3. Recommended Persistent Architecture

- **Storage Mechanism:** **Cloudflare Workers Analytics Engine** (`OPS_ANALYTICS` binding → dataset `ei_hub_ops_telemetry`).
  - **Why:** Non-blocking `writeDataPoint()` calls (~microseconds, zero D1 row writes, zero D1 lock contention), automatic **90-day (3-month) retention**, included on Workers Free Plan (**100,000 data points/day**, **10,000 SQL read queries/day**; Paid plan: 10M writes/mo, 1M reads/mo).
  - **Survives Restarts / Isolates:** Yes—data points are ingested asynchronously into Cloudflare's global Analytics Engine store independent of Worker isolate lifecycle.
- **Event Schema (Data-Minimized, Zero Student Tracking):**
  - `indexes[0]`: `category` (`api_request`, `api_5xx`, `auth_401`, `auth_403`, `rate_limit_429`, `worker_exception`, `db_failure`, `cron_run`, `cron_failure`, `email_delivery`, `email_failure`)
  - `blobs[0..2]`: `[normalizedRouteGroup, method, environment]` (e.g., `/api/requests/:id`, `GET`, `production`)
  - `doubles[0..6]`: `[status, latencyMs, is5xx, isException, isDbFailure, cronFailed, emailFailed]`
- **Aggregation & Admin Dashboard Access:**
  - Queryable via Cloudflare Analytics Engine SQL API (`POST https://api.cloudflare.com/client/v4/accounts/8b560d649a4b30ce52bac42cba269182/analytics_engine/sql`) using a read-only `Account | Account Analytics | Read` secret (`CF_ANALYTICS_READ_TOKEN`), or optionally proxied through Admin-only `GET /api/admin/ops-status` (with `503`/`degraded` graceful fallback if SQL API is unreachable).
- **Failure Handling & Duplicate Protection:**
  - `emitPersistentTelemetry()` wraps `writeDataPoint()` in `try/catch` so telemetry failures never fail business requests.
  - Because `emitPersistentTelemetry()` runs once per request/cron/email outcome, duplicate events are avoided; optional `requestId` is not needed in blobs (keeping cardinality low and PII-free).

---

## 4. Security & Privacy Review

- **Zero PII / Credentials:** `normalizeRouteGroup()` strips query strings and collapses UUIDs, numeric IDs, and long tokens (`>= 24` chars) into `:id` / `:token`; `sanitizeAlertLine()` redacts `Bearer` tokens, emails, and Brevo keys. No user IDs, student emails, JWTs, passwords, or request bodies are ever passed to `writeDataPoint()`.
- **Access Control:** `/api/admin/ops-status` enforces Firebase RS256 + D1 `role === 'admin'` + `is_active === 1` + HMAC edge signature (`401`/`403` otherwise).
- **Backup/Recovery Impact:** Analytics Engine telemetry is operational time-series data with built-in 90-day retention; D1 backups (`ei-hub-soi`) remain unaffected and clean.

---

## 5. Exact Required Changes (Pending Explicit Approval)

1. **`workers/track-a/wrangler.production.jsonc`:** Add:
   ```jsonc
   "analytics_engine_datasets": [
     {
       "binding": "OPS_ANALYTICS",
       "dataset": "ei_hub_ops_telemetry"
     }
   ]
   ```
2. *(Optional Phase 2 enhancement for historical charts in `/api/admin/ops-status`)*: Add a read-only Analytics Engine SQL API helper in `ops_monitor.ts` using a `CF_ANALYTICS_READ_TOKEN` Worker secret (`Account | Account Analytics | Read`).
3. **Database Migrations:** None (`0` D1 schema changes).
4. **Tests to Add Before Activation:**
   - Multi-isolate / restart persistence simulation (writing to mock `AnalyticsEngineDataset` across `resetOpsMetricsForTests()`).
   - Concurrent `writeDataPoint()` calls (`Promise.all`), storage-throw resilience, 90-day retention query window (`WHERE timestamp >= NOW() - INTERVAL '90' DAY`), Admin-only `401`/`403` checks, PII/JWT redaction assertions, and compatibility with `d1_backup_and_verify.mjs` and `health_monitor.mjs`.
5. **Rollback Procedure:** Remove `analytics_engine_datasets` from `wrangler.production.jsonc` and run `npx wrangler deploy --config workers/track-a/wrangler.production.jsonc` (or `wrangler rollback 0fbc610d-9bf1-4743-a72c-e36006f0808e`).

---

## 6. Approvals Required Before Activation

1. Approval to add `analytics_engine_datasets` (`OPS_ANALYTICS` → `ei_hub_ops_telemetry`) to `workers/track-a/wrangler.production.jsonc` (no manual Cloudflare Dashboard setup is required; the dataset is created automatically on first `writeDataPoint()`).
2. Approval to deploy `eihub-track-a-worker-production` with the new binding.
3. *(Optional / Not Required for Activation)* Approval to add `CF_ANALYTICS_READ_TOKEN` (`Account | Account Analytics | Read`) only if you also want `GET /api/admin/ops-status` to query historical SQL API aggregates in-app.
