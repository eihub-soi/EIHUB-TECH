import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { verifySqlDumpInIsolatedDb } from "./d1_backup_and_verify.mjs";
import { runInventoryConsistencyAudit } from "../../workers/track-a/src/inventory_audit.ts";

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const BACKUP_PATH = path.join(REPO_ROOT, "backups/ei-hub-soi-2026-12-29-pre-release.sql");

assert.ok(fs.existsSync(BACKUP_PATH), `Expected backup file at ${BACKUP_PATH}`);

// 1. Verify via d1_backup_and_verify.mjs isolated :memory: restore
const report = await verifySqlDumpInIsolatedDb(BACKUP_PATH);
assert.equal(report.integrity_check, "ok");
assert.equal(report.fk_violations, 0);
assert.equal(report.worker_health.database_connected, true);
assert.ok(report.table_count >= 17, `Expected >= 17 tables, got ${report.table_count}`);

// 2. Restore into a disposable on-disk SQLite file, verify record counts & read-only inventory audit
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eihub-restore-test-"));
const tmpDbPath = path.join(tmpDir, "restored.sqlite");
try {
  const sql = fs.readFileSync(BACKUP_PATH, "utf8");
  const sanitizedSql = sql
    .split(/\r?\n/)
    .filter((line) => !/^DELETE FROM sqlite_sequence;/i.test(line.trim()))
    .filter((line) => !/^INSERT INTO "?sqlite_sequence"?/i.test(line.trim()))
    .join("\n");

  const diskDb = new DatabaseSync(tmpDbPath);
  diskDb.exec(sanitizedSql);

  const integrity = diskDb.prepare("PRAGMA integrity_check;").get();
  assert.equal(integrity.integrity_check, "ok");
  const fk = diskDb.prepare("PRAGMA foreign_key_check;").all();
  assert.equal(fk.length, 0);

  const tables = diskDb
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => r.name);
  for (const t of tables) {
    const c = diskDb.prepare(`SELECT COUNT(*) AS c FROM "${t}"`).get().c;
    assert.equal(c, report.counts[t], `Row count mismatch for table ${t}`);
  }

  // Run read-only Phase 6 inventory consistency audit against the restored local backup
  const appDb = {
    async all(q, p = []) { return diskDb.prepare(q).all(...p); },
    async first(q, p = []) { const r = diskDb.prepare(q).get(...p); return r === undefined ? null : r; },
    async getById(table, id) { const r = diskDb.prepare(`SELECT * FROM "${table}" WHERE id = ?`).get(id); return r === undefined ? null : r; },
    async run() { throw new Error("Read-only audit attempted write!"); },
  };
  const invAudit = await runInventoryConsistencyAudit(appDb);
  assert.equal(invAudit.read_only, true);

  diskDb.close();
  console.log(
    JSON.stringify(
      {
        status: "PASS",
        backup_file: report.file,
        bytes: report.bytes,
        table_count: report.table_count,
        integrity_check: report.integrity_check,
        fk_violations: report.fk_violations,
        counts: report.counts,
        inventory_audit_summary: invAudit.summary,
        reconciliation_status: invAudit.reconciliation_status,
      },
      null,
      2,
    ),
  );
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
