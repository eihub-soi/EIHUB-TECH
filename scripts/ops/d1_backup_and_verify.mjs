import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../../workers/track-a/src/index.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const WORKER_DIR = path.join(REPO_ROOT, "workers/track-a");
const BACKUP_DIR = path.join(REPO_ROOT, "backups/daily");
const RETENTION_COUNT = Number(process.env.D1_BACKUP_RETENTION_COUNT || "14");
const DRY_RUN = process.argv.includes("--dry-run");
const SKIP_EXPORT = process.argv.includes("--verify-latest");

fs.mkdirSync(BACKUP_DIR, { recursive: true });

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

async function sendFailureAlert(subject, lines) {
  const apiKey = (process.env.BREVO_API_KEY || "").trim();
  const recipient = (process.env.OPS_ALERT_EMAIL || "eihubsoi@gmail.com").trim();
  if (!apiKey || !recipient) return;
  try {
    await fetch("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        sender: { name: "EI HUB Backup Monitor", email: recipient },
        to: [{ email: recipient }],
        subject: `[EI HUB BACKUP ALERT] ${subject}`,
        textContent: lines.join("\n"),
      }),
    });
  } catch {
    // Non-fatal alert failure
  }
}

export async function verifySqlDumpInIsolatedDb(sqlFilePath) {
  const sql = fs.readFileSync(sqlFilePath, "utf8");
  assert.ok(sql.length > 500, `Backup SQL file is unexpectedly small (${sql.length} bytes)`);

  const isolated = new DatabaseSync(":memory:");
  // Strip SQLite-internal D1 export statements that :memory: cannot re-insert directly
  const sanitizedSql = sql
    .split(/\r?\n/)
    .filter((line) => !/^DELETE FROM sqlite_sequence;/i.test(line.trim()))
    .filter((line) => !/^INSERT INTO "?sqlite_sequence"?/i.test(line.trim()))
    .join("\n");

  isolated.exec(sanitizedSql);

  const integrityRows = isolated.prepare("PRAGMA integrity_check;").all();
  const integrityOk = integrityRows.length === 1 && String(integrityRows[0]?.integrity_check || "").toLowerCase() === "ok";
  assert.ok(integrityOk, `SQLite integrity_check failed: ${JSON.stringify(integrityRows)}`);

  const fkViolations = isolated.prepare("PRAGMA foreign_key_check;").all();
  assert.equal(fkViolations.length, 0, `Foreign key violations found: ${JSON.stringify(fkViolations)}`);

  const tables = isolated
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);

  const requiredTables = [
    "profiles",
    "components",
    "requests",
    "request_items",
    "return_requests",
    "return_request_items",
    "notifications",
    "stock_transactions",
    "purchase_orders",
    "purchase_order_items",
    "import_jobs",
    "departments",
    "academic_years",
    "batches",
    "audit_logs",
    "email_logs",
    "otp_verifications",
  ];
  for (const t of requiredTables) {
    assert.ok(tables.includes(t), `Missing required table in restored DB: ${t}`);
  }

  const counts = {};
  for (const t of tables) {
    counts[t] = isolated.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c;
  }

  // Verify the restored database is usable by the Worker runtime
  const d1Shim = {
    prepare(q) {
      let bound = [];
      return {
        bind(...p) { bound = p; return this; },
        async first() { const r = isolated.prepare(q).get(...bound); return r === undefined ? null : r; },
        async all() { return { results: isolated.prepare(q).all(...bound), success: true, meta: { changes: 0 } }; },
        async run() { const i = isolated.prepare(q).run(...bound); return { success: true, meta: { changes: i.changes ?? 0 } }; },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };

  const signingKey = "restore-verify-hmac-key-0123456789";
  const env = {
    DB: d1Shim,
    ENVIRONMENT: "test",
    ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_SIGNING_KEY: signingKey,
    R2_ENABLED: "false",
  };

  const signReq = (pathStr) => {
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = crypto.randomUUID();
    const host = "testcase-ei.vercel.app";
    const sig = crypto.createHmac("sha256", signingKey).update(`GET|${pathStr}|${host}|${ts}|${nonce}`).digest("hex");
    return new Request(`https://${host}${pathStr}`, {
      method: "GET",
      headers: {
        origin: `https://${host}`,
        "x-edge-host": host,
        "x-edge-timestamp": ts,
        "x-edge-nonce": nonce,
        "x-edge-signature": sig,
      },
    });
  };

  const healthRes = await worker.fetch(signReq("/api/health"), env);
  assert.equal(healthRes.status, 200, "Restored DB failed Worker /api/health");
  const healthJson = await healthRes.json();
  assert.equal(healthJson.database_connected, true);

  const optsRes = await worker.fetch(signReq("/api/public/academic-options"), env);
  assert.equal(optsRes.status, 200, "Restored DB failed Worker /api/public/academic-options");

  const sha256 = crypto.createHash("sha256").update(sql).digest("hex");
  return {
    file: path.basename(sqlFilePath),
    bytes: Buffer.byteLength(sql, "utf8"),
    sha256,
    integrity_check: "ok",
    table_count: tables.length,
    fk_violations: fkViolations.length,
    counts,
    worker_health: healthJson,
  };
}

async function main() {
  let targetFile = "";
  try {
    if (SKIP_EXPORT || DRY_RUN) {
      const existing = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => f.endsWith(".sql"))
        .sort()
        .reverse();
      if (existing.length > 0) {
        targetFile = path.join(BACKUP_DIR, existing[0]);
      } else {
        const fallback = path.join(REPO_ROOT, "backups/ei-hub-soi_pre_single_tenant_2026-12-22.sql");
        assert.ok(fs.existsSync(fallback), "No SQL backup file found to verify.");
        targetFile = fallback;
      }
    } else {
      targetFile = path.join(BACKUP_DIR, `ei-hub-soi-${stamp()}.sql`);
      const relOut = path.relative(WORKER_DIR, targetFile);
      const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
      execFileSync(
        npxCmd,
        ["wrangler", "d1", "export", "ei-hub-soi", "--remote", "--config", "wrangler.production.jsonc", "--output", relOut],
        { cwd: WORKER_DIR, stdio: "inherit", shell: process.platform === "win32" },
      );
    }

    const report = await verifySqlDumpInIsolatedDb(targetFile);

    // Enforce retention policy on backups/daily/*.sql
    if (!DRY_RUN) {
      const allDaily = fs
        .readdirSync(BACKUP_DIR)
        .filter((f) => f.endsWith(".sql"))
        .sort()
        .reverse();
      for (const oldFile of allDaily.slice(RETENTION_COUNT)) {
        fs.unlinkSync(path.join(BACKUP_DIR, oldFile));
      }
    }

    console.log(JSON.stringify({ status: "ok", verified_at: new Date().toISOString(), ...report }, null, 2));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("BACKUP/RESTORE VERIFICATION FAILED:", msg);
    if (!DRY_RUN) {
      await sendFailureAlert("D1 Backup or Restore Verification Failed", [
        `Database: ei-hub-soi`,
        `Error: ${msg}`,
        `Timestamp: ${new Date().toISOString()}`,
      ]);
    }
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("d1_backup_and_verify.mjs")) {
  await main();
}
