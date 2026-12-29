# EI HUB TECH — Five-Minute Uptime Monitoring Guide

**Script:** `scripts/ops/health_monitor.mjs`  
**Workflow:** `.github/workflows/uptime-monitor.yml` (prepared locally; **not yet activated on GitHub**)  
**Tests:** `scripts/ops/test_health_monitor.mjs`

---

## 1. Monitoring Architecture

`health_monitor.mjs` executes five non-mutating probes every 5 minutes against Production (`https://ei-hub.vercel.app` and `https://eihub-track-a-worker-production.eihubsoi.workers.dev`) and maintains outage state across GitHub Actions runs via `actions/cache/restore@v4` + `actions/cache/save@v4` on `.uptime-state/state.json`.

## 2. Probe Definitions

| Probe | Target | Expected Result | Retry Policy |
| --- | --- | --- | --- |
| `frontend_root` | `GET https://ei-hub.vercel.app/` | `200`, contains `EI HUB` & `id="root"` | Up to 2 retries on `500/502/503/504`/network error |
| `api_health` | `GET https://ei-hub.vercel.app/api/health` | `200`, `status === "ok"`, `database_connected === true`, `db_latency_ms <= 2000` | Up to 2 retries on `500/502/503/504`/network error |
| `public_academic_options` | `GET /api/public/academic-options` | `200`, `departments` array | Up to 2 retries on `500/502/503/504`/network error |
| `auth_unauthenticated_guard` | `GET /api/auth/me` (no token) | `401` | No retries |
| `worker_edge_hmac_guard` | `GET https://eihub-track-a-worker-production.eihubsoi.workers.dev/api/health` (unsigned) | `403` | No retries |

## 3. Schedule, Thresholds & State Persistence

- **Schedule:** `*/5 * * * *` (minimum GitHub Actions cron interval; `eihub-soi/EIHUB-TECH` is a public repository so standard runners are free).
- **Failure Threshold:** `EIHUB_FAILURE_THRESHOLD = 2` consecutive failed runs (~10 min max detection) before firing an Outage Alert, preventing false pages on single transient blips.
- **Deduplication & Recovery:** While `in_outage: true`, duplicate outage alerts are suppressed. When all 5 probes pass again, 1 Recovery Alert is dispatched with UTC timestamps and calculated outage duration.
- **State Persistence (Best-Effort):** `.uptime-state/state.json` is restored and saved via `actions/cache/restore@v4` and `actions/cache/save@v4` (`key: uptime-state-${{ github.run_id }}-${{ github.run_attempt }}`, `restore-keys: uptime-state-`), requiring zero repo commits.
  - **Immutable Keys & Run Attempts:** GitHub Actions caches are immutable once written. Including `${{ github.run_attempt }}` ensures manual workflow re-runs (`run_attempt > 1`) receive a unique cache key instead of colliding with an earlier attempt's cache.
  - **Non-Blocking Cache Steps:** Both restore and save steps use `continue-on-error: true` so a GitHub Cache service outage never skips the 5 production health probes or erases probe results.

## 4. Required GitHub Secrets

- `BREVO_API_KEY`: Brevo SMTP/API key for sending `[EI HUB ALERT]` and `[EI HUB RECOVERY]` emails to `OPS_ALERT_EMAIL` (`eihubsoi@gmail.com`).
- No Firebase keys, D1 tokens, or `EDGE_SIGNING_KEY` are used or logged by `health_monitor.mjs`.

## 5. Cache States, Degraded Behavior & Limitations

- **GitHub Cache Is Best-Effort (Not Durable Storage):**
  - Entries expire after 7 days of inactivity (normally refreshed every 5 minutes, ~288 runs/day, unless the workflow is disabled).
  - Repositories share a 10 GB total cache quota with LRU eviction across all workflows.
  - `workflow_dispatch` on a non-`main` branch creates branch-scoped caches isolated from `main`.
- **Missing Previous Cache (`availability: "initialized"`):** `health_monitor.mjs` initializes default state (`consecutive_failures: 0, in_outage: false`) and explicitly reports `missing_cache` without claiming prior outage history was recovered.
- **Cache Restore Failure (`availability: "degraded"`):** If `actions/cache/restore@v4` fails (`EIHUB_CACHE_RESTORE_OUTCOME != "success"`), all 5 health probes still run, `state_availability.degraded` is set to `true`, alerts requiring historical state (duplicate suppression or recovery duration) are guarded (`degraded_alert_suppressed` / `degraded_no_history`), and the final workflow step emits `::warning::` + fails the job so degraded persistence is never mistaken for full monitoring success.
- **Cache Save Failure:** `actions/cache/save@v4` runs with `if: always()` and `continue-on-error: true`. If saving fails, `Report Status and Fail on Probe or Persistence Error` preserves the probe outcome in logs, emits `::warning::` that state may not survive to the next run, and exits non-zero so persistence failures remain visible.

## 6. Activation & Rollback Procedures

- **Activation (Requires Explicit Approval):**
  1. Confirm `BREVO_API_KEY` is configured in GitHub repository Secrets (`eihub-soi/EIHUB-TECH`).
  2. Commit and push `scripts/ops/health_monitor.mjs`, `scripts/ops/test_health_monitor.mjs`, `.github/workflows/uptime-monitor.yml`, and `docs/production/UPTIME_MONITORING_GUIDE.md` to `main`.
  3. Trigger `workflow_dispatch` once in GitHub Actions to verify state cache save/restore and probe pass.
- **Rollback:** Disable the `Production Uptime Monitor (5-Min)` workflow in GitHub Actions UI or revert `.github/workflows/uptime-monitor.yml`.
