import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/**
 * Render-to-KV File Migration Tool (Local / Staging Preparation).
 * Supports: inventory, file count, file size, SHA-256 checksum, backup,
 * transfer, verification, duplicate detection, failed transfer recovery, and reconciliation.
 */
export function buildInventory(sourceRoot) {
  const entries = [];
  if (!fs.existsSync(sourceRoot)) return entries;

  const walk = (dir, tenantId = null) => {
    for (const dirent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, dirent.name);
      if (dirent.isDirectory()) {
        walk(full, tenantId ?? dirent.name);
      } else if (dirent.isFile()) {
        const buf = fs.readFileSync(full);
        const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
        const tid = tenantId || "tenant_kgisl_eihub";
        entries.push({
          tenantId: tid,
          filename: dirent.name,
          sourcePath: full,
          kvKey: `${tid}/${dirent.name}`,
          sizeBytes: buf.byteLength,
          sha256,
        });
      }
    }
  };
  walk(sourceRoot);
  return entries;
}

export function createBackup(entries, backupDir) {
  fs.mkdirSync(backupDir, { recursive: true });
  for (const item of entries) {
    const destDir = path.join(backupDir, item.tenantId);
    fs.mkdirSync(destDir, { recursive: true });
    fs.copyFileSync(item.sourcePath, path.join(destDir, item.filename));
  }
  const manifestPath = path.join(backupDir, "backup_manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ createdAt: new Date().toISOString(), count: entries.length, entries }, null, 2),
    "utf8",
  );
  return manifestPath;
}

export async function runMigration(entries, targetKv, options = {}) {
  const maxRetries = options.maxRetries ?? 2;
  const seenChecksums = new Map();
  const transferred = [];
  const duplicates = [];
  const failed = [];

  for (const item of entries) {
    const dedupKey = `${item.tenantId}:${item.sha256}`;
    if (seenChecksums.has(dedupKey)) {
      duplicates.push({ ...item, duplicateOf: seenChecksums.get(dedupKey) });
      continue;
    }

    const buf = fs.readFileSync(item.sourcePath);
    let ok = false;
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        await targetKv.put(item.kvKey, buf, {
          metadata: { tenant_id: item.tenantId, sha256: item.sha256, size_bytes: item.sizeBytes },
        });
        const readBack = await targetKv.get(item.kvKey, "arrayBuffer");
        if (!readBack) throw new Error("Verification read-back returned null");
        const verifyHash = crypto.createHash("sha256").update(Buffer.from(readBack)).digest("hex");
        if (verifyHash !== item.sha256) throw new Error(`Checksum mismatch: ${verifyHash} !== ${item.sha256}`);
        ok = true;
        break;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
      }
    }

    if (ok) {
      seenChecksums.set(dedupKey, item.kvKey);
      transferred.push(item);
    } else {
      failed.push({ ...item, error: lastErr });
    }
  }

  return {
    totalScanned: entries.length,
    totalBytes: entries.reduce((s, e) => s + e.sizeBytes, 0),
    transferredCount: transferred.length,
    duplicateCount: duplicates.length,
    failedCount: failed.length,
    transferred,
    duplicates,
    failed,
    reconciled: failed.length === 0 && transferred.length + duplicates.length === entries.length,
  };
}
