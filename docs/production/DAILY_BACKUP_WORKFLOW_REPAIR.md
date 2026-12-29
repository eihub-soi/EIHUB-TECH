# EI HUB TECH — Daily D1 Backup Workflow Repair

**Date:** `2026-12-29`  
**Target Workflow:** `.github/workflows/d1-daily-backup.yml` (`Daily D1 Backup & Health Check`)  
**Target Script:** `scripts/ops/d1_backup_and_verify.mjs`  
**Decision:** **PASS WITH WARNINGS** *(Locally verified with 13/13 backup regression tests; remote GitHub Actions logs for run `52486535534` are `403 Forbidden` without GitHub auth, so remote `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` secret validity can only be confirmed on the next approved GitHub Actions run.)*

---

## 1. Failed Workflow Evidence & Root Cause Analysis

- **Observed Failure (GitHub REST API):**
  - Run `52486535534` (`head_sha: 269c101d54a8ebbf1945a627fd436808a1a85326`, `event: schedule`, `2026-12-29T08:59:07Z` -> `08:59:48Z`, `41s` total).
  - Steps 1–4 (`Set up job`, `checkout@v4`, `setup-node@v4`, `Install Wrangler`) succeeded.
  - Step 5 (`Export and Verify D1 Backup in Isolated SQLite`) failed within ~5–15 seconds, causing Steps 6 (`Upload Private Backup Artifact`) and 7 (`Run Synthetic Production Health Monitor`) to be skipped.
  - All 6 preceding scheduled backup runs in the API history also failed at Step 5.
- **Log Access Limitation:** `/actions/runs/52486535534/logs` returned `403 Forbidden` without GitHub authentication (`gh` unauthenticated locally), so exact remote stderr could not be downloaded.
- **Verified Local vs. Remote Findings:**
  1. Local restoration of `backups/ei-hub-soi-2026-12-29-pre-release.sql` (`304,521` bytes, `27` tables) passes `PRAGMA integrity_check` (`ok`), `PRAGMA foreign_key_check` (`0`), Worker `/api/health` (`200`), and read-only inventory reconciliation (`clean`). Thus **SQLite restoration logic is NOT broken**.
  2. Code inspection of `.github/workflows/d1-daily-backup.yml` and `scripts/ops/d1_backup_and_verify.mjs` identified concrete reliability gaps:
     - Unpinned `npm install -g wrangler` (floating `latest`).
     - No CI pre-flight check or clear error message for `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ACCOUNT_ID` in `GITHUB_ACTIONS=true`.
     - No `permissions: contents: read`, `concurrency`, job/step `timeout-minutes`, or failure-diagnostic artifact upload (`if: failure()`), leaving zero diagnostic output when Step 5 fails.
     - No post-export file-existence / non-zero size check before reading SQL, and no `runInventoryConsistencyAudit()` check on the restored copy.

---

## 2. Files Changed

- [`.github/workflows/d1-daily-backup.yml`](file:///d:/EI%20HUB%20TECH/.github/workflows/d1-daily-backup.yml)
- [`scripts/ops/d1_backup_and_verify.mjs`](file:///d:/EI%20HUB%20TECH/scripts/ops/d1_backup_and_verify.mjs)
- [`scripts/ops/test_backup_restore_verification.mjs`](file:///d:/EI%20HUB%20TECH/scripts/ops/test_backup_restore_verification.mjs)
- [`docs/production/DAILY_BACKUP_WORKFLOW_REPAIR.md`](file:///d:/EI%20HUB%20TECH/docs/production/DAILY_BACKUP_WORKFLOW_REPAIR.md)

---

## 3. Exact Fixes Implemented

1. **Workflow Hardening (`.github/workflows/d1-daily-backup.yml`):**
   - Pinned `wrangler@4.170.0` (matching the verified local version).
   - Added `permissions: contents: read`, `concurrency: { group: ei-hub-daily-d1-backup, cancel-in-progress: false }`, job `timeout-minutes: 15`, and step `timeout-minutes: 10` with explicit `working-directory: .`.
   - Kept `schedule: - cron: '0 2 * * *'` and `workflow_dispatch:` unchanged.
   - Artifact upload (`if: success()`, 14-day retention) uploads `backups/daily/*.sql` and `backups/daily/verify-report.json` with `if-no-files-found: error`.
   - Added `Upload Failure Diagnostics (No Secrets)` (`if: failure()`, 7-day retention) uploading `backups/daily/backup-diagnostics.json`.
   - Updated synthetic health monitor step (`if: success()`) to run `node scripts/ops/health_monitor.mjs --dry-run`.
2. **Script Hardening (`scripts/ops/d1_backup_and_verify.mjs`):**
   - Validates `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` presence when `GITHUB_ACTIONS=true` (without logging secret values).
   - Ensures `backups/daily/` exists before export, runs `npx --yes wrangler d1 export ei-hub-soi --remote --config wrangler.production.jsonc --output ...`, and verifies output file existence and `size > 0`.
   - Runs `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, 17+ required-table checks, `runInventoryConsistencyAudit()` (read-only), and Worker `/api/health` + `/api/public/academic-options` against the isolated `:memory:` DB, closing it in `finally`.
   - Writes `verify-report.json` on success and secret-sanitized `backup-diagnostics.json` on failure.

---

## 4. Production Read-Only Safety & Local Verification Results

- **Production D1 (`ei-hub-soi`):** Completely untouched. Export uses read-only `wrangler d1 export --remote`; all restoration tests run in `:memory:` or disposable temp files deleted in `finally`.
- **Commands Executed Locally:**
  - `node --check scripts/ops/d1_backup_and_verify.mjs`: **PASS**
  - `node --check scripts/ops/test_backup_restore_verification.mjs`: **PASS**
  - `python -c "import yaml; yaml.safe_load(open('.github/workflows/d1-daily-backup.yml'))"`: **PASS** (`BACKUP_YAML_OK`)
  - `node scripts/ops/test_backup_restore_verification.mjs`: **PASS** (`13/13` cases: valid restore, missing file, empty file, invalid SQL, FK violation, missing table, inventory audit failure, secret sanitization, dry-run zero-email check, temp cleanup)
  - `node scripts/ops/test_health_monitor.mjs`: **PASS** (`26/26`)
  - `node workers/track-a/tests/test_inventory_consistency_audit.mjs`: **PASS**

---

## 5. Remaining Risks & Next Execution Instructions

- **Operational Distinction:** Local verification (`PASS`) proves the script and restore checks work; remote GitHub Actions execution (`NOT VERIFIED`) still depends on valid `CLOUDFLARE_API_TOKEN` (with `D1:Read`), `CLOUDFLARE_ACCOUNT_ID`, and `BREVO_API_KEY` in GitHub repository Secrets.
- **Before Pushing / Running Next Scheduled Backup:**
  1. Review and approve committing & pushing the 4 files above to `main`.
  2. Verify `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in `eihub-soi/EIHUB-TECH` → **Settings → Secrets and variables → Actions**.
  3. On the next `02:00 UTC` (`07:30 IST`) run—or an approved `workflow_dispatch`—confirm either `ei-hub-soi-d1-backup-<run_id>` succeeds or `ei-hub-soi-d1-backup-diagnostics-<run_id>` identifies the exact CI error.
