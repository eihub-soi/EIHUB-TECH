# EI HUB — Disaster Recovery Plan

**Last Verified:** 2026-12-22  
**Production Website:** `https://testcase-ei.vercel.app` (Vercel project `ei-hub/testcase-ei`)  
**Production Worker:** `eihub-track-a-worker-production` (`https://eihub-track-a-worker-production.eihubsoi.workers.dev`)  
**Production D1 Database:** `ei-hub-soi` (`ecf93e46-708d-44ca-885f-ffc169f0fce5`, `APAC`)  
**Authentication:** Firebase Authentication (`ei-hub-9a4a2`)  

---

## 1. Recovery Objectives (Verified Capabilities)

| Component | Mechanism | RPO | RTO | Notes |
|---|---|---|---|---|
| **Cloudflare D1 (`ei-hub-soi`)** | D1 Time Travel (`wrangler d1 time-travel`) | **~1 minute** | **5–15 minutes** | 7-day retention on Free tier (30-day on Paid). |
| **Cloudflare D1 (SQL Export)** | `scripts/ops/d1_backup_and_verify.mjs` | **24 hours** (or 0 before migrations) | **10–20 minutes** | Verified in isolated SQLite + Worker boot before retention. |
| **Cloudflare Worker** | `wrangler rollback <version-id>` | **0** (stateless) | **< 2 minutes** | Instant traffic shift to previous version. |
| **Vercel Frontend & Edge Middleware** | `vercel rollback <deployment-id>` | **0** (immutable builds) | **< 2 minutes** | Instant alias restoration. |
| **Firebase Authentication** | Google-managed Auth service | **0** | **Managed by Google** | User profiles synced to D1 via `/api/profiles/sync`. |

---

## 2. Service Outage Response

1. Run `node scripts/ops/health_monitor.mjs` to isolate whether the failure is:
   - **Frontend/Vercel Edge (`502`/`504` from `middleware.ts`)**
   - **Cloudflare Worker (`500` or unreachable)**
   - **D1 Database (`503` degraded from `/api/health`)**
2. Check Admin Ops telemetry (`GET /api/admin/ops-status`) when authenticated, or Cloudflare Worker logs (`npx wrangler tail --config workers/track-a/wrangler.production.jsonc`).

---

## 3. Worker Rollback Procedure

```powershell
cd "d:\EI HUB TECH\workers\track-a"
npx wrangler deployments list --config wrangler.production.jsonc
npx wrangler rollback <PREVIOUS_VERSION_ID> --config wrangler.production.jsonc
```
Verify:
- `https://testcase-ei.vercel.app/api/health` returns HTTP `200` with `"database_connected": true`.

---

## 4. Vercel Rollback Procedure

```powershell
cd "d:\EI HUB TECH"
npx vercel ls
npx vercel rollback <PREVIOUS_DEPLOYMENT_ID>
```
Verify:
- `https://testcase-ei.vercel.app/` returns HTTP `200` and `/api/health` returns HTTP `200`.

---

## 5. D1 Backup Restoration Procedure

### Option A — Point-in-Time Recovery (Preferred for accidental deletes/bad writes within 7 days)
```powershell
cd "d:\EI HUB TECH\workers\track-a"
npx wrangler d1 time-travel info ei-hub-soi --config wrangler.production.jsonc
# Or restore to a timestamp before the incident:
npx wrangler d1 time-travel restore ei-hub-soi --timestamp="YYYY-MM-DDTHH:MM:SSZ" --config wrangler.production.jsonc
```

### Option B — SQL Export Restoration (From `backups/daily/*.sql`)
1. Always take a pre-restore snapshot first:
   ```powershell
   node scripts/ops/d1_backup_and_verify.mjs
   ```
2. Verify the target `.sql` backup in an isolated database before touching production:
   ```powershell
   node scripts/ops/d1_backup_and_verify.mjs --verify-latest
   ```
3. Restore to D1 (requires explicit owner approval):
   ```powershell
   npx wrangler d1 execute ei-hub-soi --remote --config wrangler.production.jsonc --file="<PATH_TO_VERIFIED_SQL>"
   ```

---

## 6. Firebase Authentication Recovery

- Firebase Auth is managed by Google Cloud (`ei-hub-9a4a2`).
- If a D1 profile row is missing or out of sync with Firebase Auth, `POST /api/profiles/sync` (on login or Admin User Management) re-links the Firebase UID to D1.
- If a user's `sync_status` is pending, use `POST /api/profiles/:id/retry-sync` (Admin).

---

## 7. Cron Recovery

- Schedules in `workers/track-a/wrangler.production.jsonc`: `0 9 * * *` and `0 10 * * *` UTC.
- Each cron job (`d1_cleanup`, `account_deletions`, `return_reminders`) runs in an isolated `try/catch` block and records its status in `FILES_KV` (`ops:cron:last`).
- Manual recovery trigger (requires `CRON_SECRET`):
  - `GET /api/cron/check-reminders`
  - `GET /api/cron/process-account-deletions`

---

## 8. Post-Recovery Verification Checklist

1. `npx wrangler d1 execute ei-hub-soi --remote --config workers/track-a/wrangler.production.jsonc --command "PRAGMA foreign_key_check;"` → `results: []`.
2. `node scripts/ops/health_monitor.mjs` → `"status": "healthy"`.
3. Verify Student, Faculty, and Admin login + `/api/auth/me` (`200`), `/api/components` (`200`), and unsigned direct Worker access (`403`).
