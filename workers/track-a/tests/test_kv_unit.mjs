import assert from "node:assert/strict";
import { handleKvUpload, handleKvDownload, handleKvDelete, handleKvCleanupOrphans } from "../src/kv_storage.ts";
import { TenantScopedDB } from "../src/tenant.ts";

// Mock KV with simulated eventual consistency + storage limit failure
class MockKV {
  constructor() {
    this.map = new Map();
    this.delayedKeys = new Set();
  }
  async get(key) {
    if (this.delayedKeys.has(key)) return null;
    const v = this.map.get(key);
    return v ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : null;
  }
  async put(key, val) {
    this.map.set(key, new Uint8Array(val));
  }
  async delete(key) {
    this.map.delete(key);
  }
  async list({ prefix = "" } = {}) {
    const keys = [];
    for (const k of this.map.keys()) {
      if (k.startsWith(prefix)) keys.push({ name: k });
    }
    return { keys, list_complete: true };
  }
}

class MockD1 {
  constructor(failInsert = false) {
    this.rows = [];
    this.failInsert = failInsert;
  }
  prepare(sql) {
    const self = this;
    let bound = [];
    return {
      bind(...args) {
        bound = args;
        return this;
      },
      async first() {
        if (sql.includes("SUM(size_bytes)") && sql.includes("WHERE tenant_id = ?")) {
          const tid = bound[0];
          return { total: self.rows.filter((r) => r.tenant_id === tid).reduce((s, r) => s + r.size_bytes, 0) };
        }
        if (sql.includes("SUM(size_bytes)")) {
          return { total: self.rows.reduce((s, r) => s + r.size_bytes, 0) };
        }
        if (sql.includes("max_storage_mb")) {
          return { max_storage_mb: 1024 };
        }
        if (sql.includes("FROM tenant_files WHERE id = ? AND tenant_id = ?")) {
          return self.rows.find((r) => r.id === bound[0] && r.tenant_id === bound[1]) || null;
        }
        return null;
      },
      async all() {
        if (sql.includes("FROM tenant_files WHERE tenant_id = ?")) {
          return { results: self.rows.filter((r) => r.tenant_id === bound[0]) };
        }
        return { results: [] };
      },
      async run() {
        if (sql.startsWith("INSERT INTO tenant_files")) {
          if (self.failInsert) throw new Error("D1 write failure");
          self.rows.push({
            id: bound[0],
            tenant_id: bound[1],
            uploaded_by_uid: bound[2],
            original_filename: bound[3],
            stored_filename: bound[4],
            storage_path: bound[5],
            mime_type: bound[6],
            size_bytes: bound[7],
            purpose: bound[8],
            created_at: bound[9],
          });
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM tenant_files")) {
          const before = self.rows.length;
          self.rows = self.rows.filter((r) => !(r.id === bound[0] && r.tenant_id === bound[1]));
          return { meta: { changes: before - self.rows.length } };
        }
        return { meta: { changes: 0 } };
      },
    };
  }
}

const tenant = { tenantId: "tenant_kgisl_eihub", slug: "kgisl", status: "active", hostname: "testcase-ei.vercel.app" };
const adminUser = { id: "prof_admin", firebase_uid: "uid_admin", email: "a@kgkite.ac.in", full_name: "Admin", role: "admin", is_platform_admin: false, tenant_id: tenant.tenantId };
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);

// 1. Storage-limit failure (507)
{
  const kv = new MockKV();
  const db = new MockD1();
  const tdb = new TenantScopedDB(tenant.tenantId, db);
  const fd = new FormData();
  fd.append("file", new Blob([png], { type: "image/png" }), "test.png");
  const req = new Request("https://local/api/storage/upload", { method: "POST", body: fd });
  await assert.rejects(() => handleKvUpload(req, adminUser, tenant, tdb, db, kv, 5), (e) => e.status === 507);
}

// 2. D1 failure rolls back KV put (prevents orphan)
{
  const kv = new MockKV();
  const db = new MockD1(true);
  const tdb = new TenantScopedDB(tenant.tenantId, db);
  const fd = new FormData();
  fd.append("file", new Blob([png], { type: "image/png" }), "test.png");
  const req = new Request("https://local/api/storage/upload", { method: "POST", body: fd });
  await assert.rejects(() => handleKvUpload(req, adminUser, tenant, tdb, db, kv));
  assert.equal(kv.map.size, 0);
}

// 3. Eventual consistency delay -> 503, then resolves -> 200, then delete -> 404
{
  const kv = new MockKV();
  const db = new MockD1();
  const tdb = new TenantScopedDB(tenant.tenantId, db);
  const fd = new FormData();
  fd.append("file", new Blob([png], { type: "image/png" }), "ec.png");
  const req = new Request("https://local/api/storage/upload", { method: "POST", body: fd });
  const created = await handleKvUpload(req, adminUser, tenant, tdb, db, kv);
  const kvKey = db.rows[0].storage_path;
  kv.delayedKeys.add(kvKey);
  await assert.rejects(() => handleKvDownload(created.id, tenant, tdb, kv), (e) => e.status === 503);
  kv.delayedKeys.delete(kvKey);
  const dl = await handleKvDownload(created.id, tenant, tdb, kv);
  assert.equal(dl.data.byteLength, png.length);

  // Orphan cleanup removes unreferenced KV key
  await kv.put(`${tenant.tenantId}/orphan_1.png`, png);
  const cleaned = await handleKvCleanupOrphans(adminUser, tenant, tdb, kv);
  assert.equal(cleaned.removed_orphans, 1);

  await handleKvDelete(created.id, adminUser, tenant, tdb, kv);
  await assert.rejects(() => handleKvDownload(created.id, tenant, tdb, kv), (e) => e.status === 404);
}

console.log("ALL KV UNIT & EVENTUAL CONSISTENCY TESTS PASSED");
