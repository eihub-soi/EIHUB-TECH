import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildInventory, createBackup, runMigration } from "../scripts/migrate_files_to_kv.mjs";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "eihub-kv-mig-"));
const srcDir = path.join(tmpDir, "source");
const bakDir = path.join(tmpDir, "backup");

try {
  // Create synthetic tenant files (including 1 duplicate content file)
  const t1 = path.join(srcDir, "tenant_kgisl_eihub");
  const t2 = path.join(srcDir, "tenant_other_lab");
  fs.mkdirSync(t1, { recursive: true });
  fs.mkdirSync(t2, { recursive: true });

  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  fs.writeFileSync(path.join(t1, "file_a.png"), pngBytes);
  fs.writeFileSync(path.join(t1, "file_a_dup.png"), pngBytes); // duplicate within same tenant
  fs.writeFileSync(path.join(t2, "file_b.pdf"), Buffer.from("%PDF-1.4\nsynthetic\n"));

  const inv = buildInventory(srcDir);
  assert.equal(inv.length, 3);

  const manifest = createBackup(inv, bakDir);
  assert.ok(fs.existsSync(manifest));

  // Mock KV that fails first write for file_b.pdf to test retry recovery
  let failOnce = true;
  const store = new Map();
  const mockKv = {
    async put(key, val) {
      if (failOnce && key.includes("file_b.pdf")) {
        failOnce = false;
        throw new Error("Simulated transient KV write error");
      }
      store.set(key, Buffer.from(val));
    },
    async get(key) {
      const b = store.get(key);
      return b ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : null;
    },
  };

  const report = await runMigration(inv, mockKv, { maxRetries: 2 });
  assert.equal(report.totalScanned, 3);
  assert.equal(report.transferredCount, 2);
  assert.equal(report.duplicateCount, 1);
  assert.equal(report.failedCount, 0);
  assert.equal(report.reconciled, true);

  console.log("ALL FILE MIGRATION TOOL TESTS PASSED (inventory, backup, SHA-256, dedup, retry recovery, reconciliation)");
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
