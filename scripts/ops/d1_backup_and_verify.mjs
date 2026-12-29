import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import worker from "../../workers/track-a/src/index.ts";
import { runInventoryConsistencyAudit } from "../../workers/track-a/src/inventory_audit.ts";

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

async function sendFailureAlert(subject, lines, dryRun = DRY_RUN) {
  if (dryRun) return;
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
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    // Non-fatal alert failure
  }
}

export function sanitizeDiagnosticMessage(raw) {
  return String(raw || "")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .replace(/xkeysib-[A-Za-z0-9-]+/gi, "[KEY_REDACTED]")
    .replace(/(CLOUDFLARE_API_TOKEN|BREVO_API_KEY)\s*=\s*\S+/gi, "$1=[REDACTED]")
    .slice(0, 500);
}

export async function verifySqlDumpInIsolatedDb(sqlFilePath) {
  assert.ok(sqlFilePath && fs.existsSync(sqlFilePath), `Backup SQL file does not exist: ${sqlFilePath}`);
  const stat = fs.statSync(sqlFilePath);
  assert.ok(stat.size > 0, `Backup SQL file is empty (0 bytes): ${sqlFilePath}`);
  const sql = fs.readFileSync(sqlFilePath, "utf8");
  assert.ok(sql.length > 500, `Backup SQL file is unexpectedly small (${sql.length} bytes)`);

  const isolated = new DatabaseSync(":memory:");
  try {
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

    const appDbShim = {
      async all(q, p = []) { return isolated.prepare(q).all(...p); },
      async first(q, p = []) { const r = isolated.prepare(q).get(...p); return r === undefined ? null : r; },
      async getById(table, id) { const r = isolated.prepare(`SELECT * FROM "${table}" WHERE id = ?`).get(id); return r === undefined ? null : r; },
      async run() { throw new Error("Read-only backup audit attempted write!"); },
    };
    const inventoryAudit = await runInventoryConsistencyAudit(appDbShim);
    assert.equal(
      inventoryAudit.reconciliation_status,
      "clean",
      `Inventory reconciliation failed on restored backup: ${inventoryAudit.summary.total_issues} issue(s)`,
    );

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
      inventory_audit: inventoryAudit.summary,
      worker_health: healthJson,
    };
  } finally {
    isolated.close();
  }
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
      if (process.env.GITHUB_ACTIONS === "true") {
        assert.ok(
          (process.env.CLOUDFLARE_API_TOKEN || "").trim().length > 0,
          "Missing CLOUDFLARE_API_TOKEN secret in GitHub Actions environment.",
        );
        assert.ok(
          (process.env.CLOUDFLARE_ACCOUNT_ID || "").trim().length > 0,
          "Missing CLOUDFLARE_ACCOUNT_ID secret in GitHub Actions environment.",
        );
      }
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      targetFile = path.join(BACKUP_DIR, `ei-hub-soi-${stamp()}.sql`);
      const relOut = path.relative(WORKER_DIR, targetFile);
      const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
      execFileSync(
        npxCmd,
        ["--yes", "wrangler", "d1", "export", "ei-hub-soi", "--remote", "--config", "wrangler.production.jsonc", "--output", relOut],
        { cwd: WORKER_DIR, stdio: "inherit", shell: process.platform === "win32" },
      );
      assert.ok(fs.existsSync(targetFile), `Wrangler export did not create output file: ${targetFile}`);
      assert.ok(fs.statSync(targetFile).size > 0, `Wrangler export produced empty file: ${targetFile}`);
    }

    const report = await verifySqlDumpInIsolatedDb(targetFile);
    const verifiedPayload = { status: "ok", verified_at: new Date().toISOString(), ...report };
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    fs.writeFileSync(path.join(BACKUP_DIR, "verify-report.json"), JSON.stringify(verifiedPayload, null, 2) + "\n", "utf8");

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

    console.log(JSON.stringify(verifiedPayload, null, 2));
  } catch (err) {
    const msg = sanitizeDiagnosticMessage(err instanceof Error ? err.message : String(err));
    console.error("BACKUP/RESTORE VERIFICATION FAILED:", msg);
    try {
      fs.mkdirSync(BACKUP_DIR, { recursive: true });
      fs.writeFileSync(
        path.join(BACKUP_DIR, "backup-diagnostics.json"),
        JSON.stringify(
          {
            status: "failed",
            failed_at: new Date().toISOString(),
            database: "ei-hub-soi",
            dry_run: DRY_RUN,
            target_file: targetFile ? path.basename(targetFile) : null,
            error: msg,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
    } catch {
      // Non-fatal diagnostic write error
    }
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

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await main();
}
