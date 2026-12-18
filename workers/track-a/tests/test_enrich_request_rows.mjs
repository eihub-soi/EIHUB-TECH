import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { enrichRequestRowsForTenant } from "../src/index.ts";
import { HttpError, TenantScopedDB } from "../src/tenant.ts";

function makeD1Adapter(sqliteDb) {
  return {
    prepare(sql) {
      return {
        bind(...params) {
          const runAll = async () => {
            const stmt = sqliteDb.prepare(sql);
            const results = stmt.all(...params);
            return { results };
          };
          return {
            all: runAll,
            first: async () => {
              const { results } = await runAll();
              return results[0] ?? null;
            },
            run: async () => {
              const info = sqliteDb.prepare(sql).run(...params);
              return { meta: { changes: Number(info.changes ?? 0) } };
            },
          };
        },
        all: async () => {
          const results = sqliteDb.prepare(sql).all();
          return { results };
        },
      };
    },
    async batch(stmts) {
      return Promise.all(stmts.map((s) => s.all()));
    },
  };
}

function createBaseSchema(sqliteDb, { includeRequestItems = true, includeReturnRequests = true, includeReturnRequestItems = true } = {}) {
  sqliteDb.exec(`
    CREATE TABLE profiles (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      full_name TEXT,
      register_number TEXT,
      email TEXT,
      department TEXT,
      year_of_study TEXT,
      phone TEXT,
      roll_number TEXT,
      institution TEXT
    );
    CREATE TABLE components (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      name TEXT,
      category TEXT,
      image_url TEXT,
      available_stock INTEGER
    );
  `);
  if (includeRequestItems) {
    sqliteDb.exec(`
      CREATE TABLE request_items (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        component_id TEXT NOT NULL,
        requested_qty INTEGER DEFAULT 1,
        approved_qty INTEGER DEFAULT 0,
        returned_qty INTEGER DEFAULT 0,
        status TEXT DEFAULT 'pending',
        created_at TEXT DEFAULT ''
      );
    `);
  }
  if (includeReturnRequests) {
    sqliteDb.exec(`
      CREATE TABLE return_requests (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        original_request_id TEXT NOT NULL,
        reviewed_by TEXT,
        status TEXT DEFAULT 'pending',
        submitted_at TEXT DEFAULT ''
      );
    `);
  }
  if (includeReturnRequestItems) {
    sqliteDb.exec(`
      CREATE TABLE return_request_items (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        return_request_id TEXT NOT NULL,
        request_item_id TEXT,
        component_id TEXT NOT NULL,
        return_qty INTEGER DEFAULT 1,
        created_at TEXT DEFAULT ''
      );
    `);
  }
}

// ============================================================
// PART B: Migration Compatibility (7 database states)
// ============================================================

// 1. All three optional tables exist
{
  const sdb = new DatabaseSync(":memory:");
  createBaseSchema(sdb);
  sdb.prepare("INSERT INTO profiles (id, tenant_id, full_name) VALUES (?, ?, ?)").run("stu_1", "tenant_a", "Alice");
  sdb.prepare("INSERT INTO components (id, tenant_id, name, category, available_stock) VALUES (?, ?, ?, ?, ?)").run("comp_1", "tenant_a", "ESP32", "MCU", 10);
  sdb.prepare("INSERT INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run("ri_1", "tenant_a", "req_1", "comp_1", 2, 2, 0, "approved");
  sdb.prepare("INSERT INTO return_requests (id, tenant_id, original_request_id, status) VALUES (?, ?, ?, ?)").run("rr_1", "tenant_a", "req_1", "pending");
  sdb.prepare("INSERT INTO return_request_items (id, tenant_id, return_request_id, request_item_id, component_id, return_qty) VALUES (?, ?, ?, ?, ?, ?)").run("rri_1", "tenant_a", "rr_1", "ri_1", "comp_1", 1);

  const d1 = makeD1Adapter(sdb);
  const tdb = new TenantScopedDB("tenant_a", d1);
  const out = await enrichRequestRowsForTenant(d1, tdb, "tenant_a", [
    { id: "req_1", student_id: "stu_1", component_id: "comp_1", quantity: 2, status: "approved" },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].student_name, "Alice");
  assert.equal(out[0].items.length, 1);
  assert.equal(out[0].items[0].pending_return_qty, 1);
  assert.equal(out[0].return_history.length, 1);
}

// 2. All three optional tables are absent (supported legacy schema) -> preserves legacy single-item
{
  const sdb = new DatabaseSync(":memory:");
  createBaseSchema(sdb, { includeRequestItems: false, includeReturnRequests: false, includeReturnRequestItems: false });
  sdb.prepare("INSERT INTO profiles (id, tenant_id, full_name) VALUES (?, ?, ?)").run("stu_1", "tenant_a", "Legacy Student");
  sdb.prepare("INSERT INTO components (id, tenant_id, name, category, available_stock) VALUES (?, ?, ?, ?, ?)").run("comp_1", "tenant_a", "Arduino", "MCU", 5);

  const d1 = makeD1Adapter(sdb);
  const tdb = new TenantScopedDB("tenant_a", d1);
  const out = await enrichRequestRowsForTenant(d1, tdb, "tenant_a", [
    { id: "req_legacy", student_id: "stu_1", component_id: "comp_1", quantity: 3, status: "approved" },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].student_name, "Legacy Student");
  assert.equal(out[0].items.length, 1);
  assert.equal(out[0].items[0].id, "ri_req_legacy");
  assert.equal(out[0].items[0].requested_qty, 3);
  assert.equal(out[0].items[0].approved_qty, 3);
  assert.equal(out[0].return_history.length, 0);
}

// Capture console.error to verify safe diagnostic logging (no tenantId or student PII)
const origConsoleError = console.error;
const loggedPayloads = [];
console.error = (...args) => {
  loggedPayloads.push(JSON.stringify(args));
};

// 3. Only request_items is missing -> MUST reject with 503 (partial migration)
{
  const sdb = new DatabaseSync(":memory:");
  createBaseSchema(sdb, { includeRequestItems: false, includeReturnRequests: true, includeReturnRequestItems: true });
  const d1 = makeD1Adapter(sdb);
  const tdb = new TenantScopedDB("tenant_secret_id", d1);
  await assert.rejects(
    () => enrichRequestRowsForTenant(d1, tdb, "tenant_secret_id", [{ id: "req_1", student_id: "stu_pii" }]),
    (err) => err instanceof HttpError && err.status === 503 && /partially migrated/i.test(err.message),
  );
}

// 4. Only return_requests is missing -> MUST reject with 503 (partial migration)
{
  const sdb = new DatabaseSync(":memory:");
  createBaseSchema(sdb, { includeRequestItems: true, includeReturnRequests: false, includeReturnRequestItems: true });
  const d1 = makeD1Adapter(sdb);
  const tdb = new TenantScopedDB("tenant_secret_id", d1);
  await assert.rejects(
    () => enrichRequestRowsForTenant(d1, tdb, "tenant_secret_id", [{ id: "req_1", student_id: "stu_pii" }]),
    (err) => err instanceof HttpError && err.status === 503 && /partially migrated/i.test(err.message),
  );
}

// 5. Only return_request_items is missing -> MUST reject with 503 (partial migration)
{
  const sdb = new DatabaseSync(":memory:");
  createBaseSchema(sdb, { includeRequestItems: true, includeReturnRequests: true, includeReturnRequestItems: false });
  sdb.prepare("INSERT INTO return_requests (id, tenant_id, original_request_id, status) VALUES (?, ?, ?, ?)").run("rr_1", "tenant_secret_id", "req_1", "pending");
  const d1 = makeD1Adapter(sdb);
  const tdb = new TenantScopedDB("tenant_secret_id", d1);
  await assert.rejects(
    () => enrichRequestRowsForTenant(d1, tdb, "tenant_secret_id", [{ id: "req_1", student_id: "stu_pii" }]),
    (err) => err instanceof HttpError && err.status === 503 && /partially migrated/i.test(err.message),
  );
}

// 6. D1 timeout or connection failure -> MUST reject with 503 (never swallow)
{
  const failingD1 = {
    prepare() {
      return {
        bind() {
          return {
            all: async () => {
              throw new Error("D1_ERROR: Network connection lost / query timeout");
            },
          };
        },
      };
    },
  };
  const tdb = new TenantScopedDB("tenant_secret_id", failingD1);
  await assert.rejects(
    () => enrichRequestRowsForTenant(failingD1, tdb, "tenant_secret_id", [{ id: "req_1", student_id: "stu_pii" }]),
    (err) => err instanceof HttpError && err.status === 503 && /Database error/i.test(err.message),
  );
}

// 7. Unexpected SQL/schema error -> MUST reject with 503 (never swallow)
{
  const badSqlD1 = {
    prepare() {
      return {
        bind() {
          return {
            all: async () => {
              throw new Error("SQLITE_ERROR: no such column: corrupted_col");
            },
          };
        },
      };
    },
  };
  const tdb = new TenantScopedDB("tenant_secret_id", badSqlD1);
  await assert.rejects(
    () => enrichRequestRowsForTenant(badSqlD1, tdb, "tenant_secret_id", [{ id: "req_1", student_id: "stu_pii" }]),
    (err) => err instanceof HttpError && err.status === 503 && /Database error/i.test(err.message),
  );
}

console.error = origConsoleError;

// Verify Part D: Diagnostic logging uses correlationId and does NOT log tenantId or student PII
assert.ok(loggedPayloads.length >= 5);
for (const entry of loggedPayloads) {
  assert.ok(entry.includes("correlationId"), "Expected correlationId in error log");
  assert.ok(!entry.includes("tenant_secret_id"), "Must not log tenantId");
  assert.ok(!entry.includes("stu_pii"), "Must not log student PII");
}

// ============================================================
// PART C: Chunking & Cross-Tenant Isolation Tests
// ============================================================
for (const count of [0, 1, 80, 81, 175]) {
  const sdb = new DatabaseSync(":memory:");
  createBaseSchema(sdb);
  const d1 = makeD1Adapter(sdb);

  // Seed target tenant and other tenant records
  const insProf = sdb.prepare("INSERT INTO profiles (id, tenant_id, full_name) VALUES (?, ?, ?)");
  const insComp = sdb.prepare("INSERT INTO components (id, tenant_id, name, category, available_stock) VALUES (?, ?, ?, ?, ?)");
  const insRi = sdb.prepare("INSERT INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");

  const rows = [];
  for (let i = 0; i < count; i++) {
    const reqId = `req_${i}`;
    const stuId = `stu_${i}`;
    const compId = `comp_${i}`;
    insProf.run(stuId, "tenant_alpha", `Student ${i}`);
    insComp.run(compId, "tenant_alpha", `Part ${i}`, "Sensors", 10);
    insRi.run(`ri_${i}`, "tenant_alpha", reqId, compId, 1, 1, 0, "approved");
    rows.push({ id: reqId, student_id: stuId, component_id: compId, quantity: 1, status: "approved" });
  }

  // Cross-tenant rows that MUST NOT leak even if IDs collide or exist in DB
  insProf.run("stu_other_tenant", "tenant_beta", "Beta Student");
  insComp.run("comp_other_tenant", "tenant_beta", "Beta Part", "Secret", 99);
  insRi.run("ri_other_0", "tenant_beta", "req_0", "comp_other_tenant", 5, 5, 0, "approved");

  const tdbAlpha = new TenantScopedDB("tenant_alpha", d1);
  const out = await enrichRequestRowsForTenant(d1, tdbAlpha, "tenant_alpha", rows);
  assert.equal(out.length, count, `Expected ${count} enriched rows`);
  for (let i = 0; i < count; i++) {
    assert.equal(out[i].student_name, `Student ${i}`);
    assert.equal(out[i].items.length, 1);
    assert.equal(out[i].items[0].component_name, `Part ${i}`);
    assert.ok(!out[i].items.some((it) => it.component_name === "Beta Part"), "Cross-tenant item leaked!");
  }
}

console.log("ALL ENRICH_REQUEST_ROWS MIGRATION, CHUNKING & ISOLATION TESTS PASSED (12/12)");
