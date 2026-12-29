# EI HUB TECH — Phase 5: Persistent Production Monitoring

**Baseline Release:** `eababd0` (`main`)  
**Audited Modules:**
- `workers/track-a/src/ops_monitor.ts`
- `workers/track-a/src/index.ts`
- `workers/track-a/src/worker-types.d.ts`
- `scripts/ops/health_monitor.mjs`
- `.github/workflows/uptime-monitor.yml`
- `docs/production/UPTIME_MONITORING_GUIDE.md`

---

## 1. Existing Monitoring Audit

1. **API Status & Latency Tracking:** `recordApiTelemetry()` and `getOpsMetricsSnapshot()` in `workers/track-a/src/ops_monitor.ts` track `total_requests`, `s2xx_3xx`, `s401`, `s403`, `s429`, `s500–s504`, `auth_failures`, `worker_exceptions`, `db_failures`, `avg_latency_ms`, and `p95_latency_ms` (bounded 200-sample ring buffer) in **isolate-local JavaScript memory**.
2. **Cron Execution Monitoring:** `scheduled()` in `workers/track-a/src/index.ts` isolates `d1_cleanup`, `account_deletions`, and `return_reminders`, persists the latest run summary to `FILES_KV` (`ops:cron:last`), and sends a Brevo ops alert (`cron_failure`) if any job fails.
3. **Email Delivery & Alert Deduplication:** `recordEmailDeliveryOutcome()` tracks consecutive email delivery failures (threshold `3`) and triggers `sendOpsAlertEmail()` with a 15-minute cooldown backed by both isolate memory (`alertCooldowns`) and `FILES_KV` (`ops:alert:cooldown:<alertKey>`).
4. **External Uptime Monitoring:** `scripts/ops/health_monitor.mjs` + `.github/workflows/uptime-monitor.yml` (committed in `eababd0`) probe 5 read-only endpoints every 5 minutes with `actions/cache@v4` state tracking and degraded-state guards.

### Metrics Lost on Worker Isolate Termination
- All counters in `ops_monitor.ts` (`totalRequests`, `s2xx3xx`, `s401`, `s403`, `s429`, `s500–s504`, `authFailures`, `workerExceptions`, `dbFailures`, `latencySamples`, `recent5xxTimestamps`, `consecutiveEmailFailures`) reset to zero whenever Cloudflare recycles or scales a Worker isolate.
- `FILES_KV` only stores the single latest cron/backup snapshot (`ops:cron:last`, `ops:backup:last`) and 15-minute alert cooldowns—not time-series request metrics.

---

## 2. Official Cloudflare Workers Analytics Engine Evaluation

Verified against official Cloudflare Developers documentation:

- **Plan & Pricing:**
  - **Workers Free Plan:** Includes **100,000 data points written/day** and **10,000 SQL read queries/day**.
  - **Workers Paid Plan (\$5/mo):** Includes **10M data points/month** (+ \$0.25/million) and **1M SQL read queries/month** (+ \$1.00/million).
- **Limits & Retention:**
  - Up to **20 blobs** (16 KB total payload per data point), **20 doubles**, **1 index** (<= 96 bytes), max **250 data points per invocation**, **3-month (90-day) retention**.
  - Non-blocking `writeDataPoint()` calls incur zero D1 write contention.
- **Query API:** `POST https://api.cloudflare.com/client/v4/accounts/<account_id>/analytics_engine/sql` authenticated with a read-only `Account | Account Analytics | Read` API token.

---

## 3. Local Implementation Completed (Pending Binding Approval)

- Added `AnalyticsEngineDataset` interface to `workers/track-a/src/worker-types.d.ts` and optional `OPS_ANALYTICS?: AnalyticsEngineDataset` to `Env` in `workers/track-a/src/index.ts`.
- Added `normalizeRouteGroup()` and `emitPersistentTelemetry()` in `workers/track-a/src/ops_monitor.ts`:
  - **Zero PII / JWTs:** Collapses UUIDs, numeric IDs, and long tokens into `:id` / `:token`; sanitizes strings via `sanitizeAlertLine()`.
  - **Zero D1 writes:** Writes exclusively via non-blocking `OPS_ANALYTICS.writeDataPoint(...)` wrapped in `try/catch`.
  - **Metrics Covered:** `category` index (`api_request`, `api_5xx`, `auth_401`, `auth_403`, `rate_limit_429`, `worker_exception`, `db_failure`, `cron_run`, `cron_failure`, `email_delivery`, `email_failure`), blobs (`routeGroup`, `method`, `environment`), doubles (`status`, `latencyMs`, `is5xx`, `isException`, `isDbFailure`, `cronFailed`, `emailFailed`).
- Updated `/api/admin/ops-status` in `workers/track-a/src/index.ts` to report `persistence_mode: "analytics_engine" | "isolate_memory_only"`.

---

## 4. Verification & Activation Requirements

- **Tests:** `node workers/track-a/tests/test_ops_monitoring.mjs` (**PASS**), `node workers/track-a/tests/test_ops_alerts.mjs` (**PASS**, 9/9), `node scripts/ops/test_health_monitor.mjs` (**PASS**, 26/26).
- **Pending Approval to Activate Persistent Telemetry:**
  1. Add `[[analytics_engine_datasets]]` (`binding = "OPS_ANALYTICS"`, `dataset = "ei_hub_ops_telemetry"`) to `workers/track-a/wrangler.production.jsonc`.
  2. Deploy `eihub-track-a-worker-production` (requires explicit deployment approval).
  3. Confirm `BREVO_API_KEY` in GitHub Secrets and run `workflow_dispatch` on `Production Uptime Monitor (5-Min)`.
