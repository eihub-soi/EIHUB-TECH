# EI HUB TECH — Disaster Recovery, Backup Design & Monitoring Report

**Backup Status:** **PASS** (Manual export & restore verified) | **Scheduled Backup Automation:** **NOT VERIFIED** (Not yet configured; design ready below)

## 1. Current State & Scheduled D1 Backup Design (`PENDING OWNER APPROVAL`)

- **Verified Existing Backup:** `backups/eihub-d1-backup-2026-12-04.sql` (**138,219 bytes**, restore-tested in `:memory:` SQLite).
- **Existing Scheduling:** **None** (`.github/workflows/` does not exist).
- **Proposed Scheduled Backup Workflow (Do not activate without owner approval):**
  - **Trigger:** Daily cron (`0 2 * * *`) in GitHub Actions (using repo secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`).
  - **Export:** `npx wrangler d1 export ei-hub-soi --remote --output=d1-backup-$(date +%F).sql`
  - **Integrity Check:** Load exported `.sql` into `sqlite3 :memory:` and assert `SELECT COUNT(*) FROM schema_migrations` == `4` and `SELECT COUNT(*) FROM profiles` > `0`.
  - **Retention & Storage:** Upload as encrypted/private artifact or R2 bucket with **30-day retention**; alert owner on workflow failure.

## 2. Monitoring, Logging & Incident Response

- **Current Monitoring:** Render `/api/health` healthcheck (`healthCheckPath: /api/health`) and structured stdout request/error logging (without secrets).
- **Missing External Services (Owner Setup Optional):** External uptime monitor (e.g., UptimeRobot/BetterStack pinging `/api/health`) and centralized error alerting (e.g., Sentry) are not currently configured.
- **Incident Response:**
  1. Suspected credential leak -> revoke & rotate compromised secret in Render/Cloudflare/Firebase/Brevo dashboards.
  2. Backend crash/startup schema mismatch -> inspect Render logs for `[Lifespan Error]`; roll back container if code regression.
  3. D1 data corruption -> freeze writes, export current state, and restore `backups/eihub-d1-backup-2026-12-04.sql` (or latest daily backup) with owner approval.
