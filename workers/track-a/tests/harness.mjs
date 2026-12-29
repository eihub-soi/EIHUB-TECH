import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

const cwd = process.cwd();
const wranglerBin = path.resolve(cwd, "../../node_modules/wrangler/bin/wrangler.js");

const localStateDir = path.join(cwd, ".wrangler", "state");
if (fs.existsSync(localStateDir)) {
  fs.rmSync(localStateDir, { recursive: true, force: true });
}

// Apply local synthetic schema and seed to Miniflare D1
for (const sqlFile of [
  "migrations/0001_track_a_local_schema.sql",
  "migrations/0002_track_a_synthetic_seed.sql",
  "migrations/0003_local_account_deletion_columns.sql",
  "migrations/0004_multi_item_requests_partial_returns.sql",
  "migrations/0005_dashboard_performance_indexes.sql",
  "migrations/0006_departments_and_academic_years.sql",
  "migrations/0007_schema_parity_and_indexes.sql",
  "migrations/0009_batch_management.sql",
  "migrations/0011_components_is_active.sql",
  "migrations/0012_stock_entries_history.sql",
  "migrations/0013_stock_entries_grouping.sql",
  "migrations/0014_single_institution_cleanup.sql",
  "migrations/0015_consolidate_schema_migrations.sql",
  "migrations/0016_request_approval_audit_fields.sql",
  "migrations/0017_drop_stock_entries_table.sql",
  "migrations/0018_component_extended_fields.sql",
  "migrations/0019_purchase_order_items.sql",
  "migrations/0020_categories_and_units.sql",
  "migrations/0020_import_job_items.sql",
  "migrations/0021_import_crud_tracking.sql",
  "migrations/0022_purchase_order_full_fields.sql",
  "migrations/0023_realtime_events.sql",
]) {
  const res = spawnSync("node", [wranglerBin, "d1", "execute", "DB", "--local", `--file=${sqlFile}`], {
    cwd,
    stdio: "inherit",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
  if (res.status !== 0) {
    console.error(`Failed applying ${sqlFile}`);
    process.exit(1);
  }
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "track-a-test-kid-1";
const jwksJson = JSON.stringify({ keys: [jwk] });
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const devVarsPath = path.join(cwd, ".dev.vars");
fs.writeFileSync(
  devVarsPath,
  `DEV_JWKS_JSON=${jwksJson}\nDEV_REVOKED_UIDS=uid_revoked_1\nCRON_SECRET=test-cron-secret-local\nOTP_HMAC_SECRET=local-dev-otp-hmac-secret-000000000000\n`,
  "utf8",
);

const wranglerProc = spawn("node", [wranglerBin, "dev", "--local", "--port", "8791"], {
  cwd,
  stdio: ["ignore", "inherit", "inherit"],
  env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
});

try {
  let ready = false;
  for (let i = 0; i < 120; i++) {
    try {
      const res = await fetch("http://127.0.0.1:8791/api/health");
      if (res.status === 403 || res.status === 200) {
        ready = true;
        break;
      }
    } catch {
      // wait for workerd
    }
    await sleep(500);
  }

  if (!ready) {
    console.error("Track A workerd failed to become ready on port 8791");
    process.exitCode = 1;
  } else {
    const testProc = spawn("node", ["tests/run_track_a_worker_tests.mjs"], {
      cwd,
      stdio: "inherit",
      env: { ...process.env, TEST_RSA_PRIV_PEM: privPem, TRACK_A_WORKER_URL: "http://127.0.0.1:8791" },
    });
    const exitCode = await new Promise((resolve) => testProc.on("close", resolve));
    process.exitCode = exitCode ?? 1;
  }
} finally {
  wranglerProc.kill();
  if (fs.existsSync(devVarsPath)) fs.unlinkSync(devVarsPath);
}
