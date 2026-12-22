import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";
const SIGNING_KEY = "dev-stock-entry-hmac-key-00000000000000";

const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync("migrations/0001_track_a_local_schema.sql", "utf8"));
db.exec(fs.readFileSync("migrations/0004_multi_item_requests_partial_returns.sql", "utf8"));
db.exec(fs.readFileSync("migrations/0009_batch_management.sql", "utf8"));

const tsIso = "2026-01-01T00:00:00Z";
db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_kgisl_eihub", "kgisl", "KGISL Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_kgisl", "tenant_kgisl_eihub", HOST, "tok_kgisl", tsIso, tsIso,
);

const insertProfile = db.prepare(
  "INSERT OR REPLACE INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
insertProfile.run("prof_adm", "tenant_kgisl_eihub", "uid_adm", "adm@kgkite.ac.in", "Admin One", "admin", 1, tsIso, tsIso);
insertProfile.run("prof_fac", "tenant_kgisl_eihub", "uid_fac", "fac@kgkite.ac.in", "Faculty One", "faculty", 1, tsIso, tsIso);
insertProfile.run("prof_stu", "tenant_kgisl_eihub", "uid_stu", "stu@kgkite.ac.in", "Student One", "student", 1, tsIso, tsIso);

function wrapD1(sqliteDb) {
  return {
    prepare(sql) {
      const stmt = sqliteDb.prepare(sql);
      return {
        args: [],
        bind(...params) {
          this.args = params.map((p) => (p === undefined ? null : p));
          return this;
        },
        async first() { return stmt.get(...this.args) ?? null; },
        async all() { return { results: stmt.all(...this.args) }; },
        async run() { return { meta: { changes: stmt.run(...this.args).changes } }; },
      };
    },
    async batch(statements) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
  };
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "stock-entry-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: jwk.kid })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: uid,
    uid,
    email,
    email_verified: true,
    iat: now,
    exp: now + 3600,
  })).toString("base64url");
  const data = `${header}.${payload}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(data), privPem).toString("base64url");
  return `${data}.${sig}`;
}

function edgeHeaders(method, urlPath, host = HOST) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${urlPath}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": String(ts), "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

const env = {
  ENVIRONMENT: "development",
  DB: wrapD1(db),
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  CURSOR_SIGNING_KEY: "dev-cursor-key-0000000000000000000000",
  DISABLE_EMAIL_SENDING: "true",
  FILES_KV: { async get() { return null; }, async put() {}, async delete() {} },
};

async function callWorker(method, path, token, body) {
  const pathname = path.split("?")[0];
  const headers = { ...edgeHeaders(method, pathname), Authorization: `Bearer ${token}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const req = new Request(`https://${HOST}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  return { status: res.status, json };
}

clearJwksCache();
const admToken = makeJwt("uid_adm", "adm@kgkite.ac.in");
const facToken = makeJwt("uid_fac", "fac@kgkite.ac.in");
const stuToken = makeJwt("uid_stu", "stu@kgkite.ac.in");

// 0. Seed pre-existing legacy component + purchase order BEFORE any stock_entries exist
db.prepare(
  "INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
).run("legacy_comp_1", "tenant_kgisl_eihub", "Legacy Uno R3", "Microcontrollers", 25, 25, "Lab A, Shelf 1", "2026-07-22T10:00:00Z", "2026-07-22T10:00:00Z");

db.prepare(
  "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'delivered', ?, ?)",
).run("legacy_po_1", "tenant_kgisl_eihub", "EH-INV-LEGACY-01", "ElectroHub", "legacy_comp_1", "Legacy Uno R3", "Microcontrollers", 10, 500, 5000, "prof_adm", "Admin One", "2026-11-07T10:00:00Z", "2026-11-07T10:00:00Z");

const legacyList = await callWorker("GET", "/api/stock-entries?limit=20", admToken);
assert.equal(legacyList.status, 200, JSON.stringify(legacyList.json));
assert.equal(legacyList.json.total, 2);
const legacyPoEntry = legacyList.json.items.find((e) => e.purchase_reference === "EH-INV-LEGACY-01");
const legacyInitEntry = legacyList.json.items.find((e) => e.entry_type === "manual");
assert.ok(legacyPoEntry);
assert.equal(legacyPoEntry.previous_stock, 15);
assert.equal(legacyPoEntry.quantity_entered, 10);
assert.equal(legacyPoEntry.updated_stock, 25);
assert.ok(legacyInitEntry);
assert.equal(legacyInitEntry.previous_stock, 0);
assert.equal(legacyInitEntry.quantity_entered, 15);
assert.equal(legacyInitEntry.updated_stock, 15);

// 1. Add a new component manually with initial stock 10
const created = await callWorker("POST", "/api/components", facToken, {
  name: "STM32 Nucleo",
  category: "Microcontrollers",
  total_stock: 10,
  available_stock: 10,
  cabinet: "Lab B",
  shelf: "Shelf 3",
});
assert.equal(created.status, 201);
const compId = created.json.id;

// 2. Restock existing component (+5)
const restocked = await callWorker("PUT", `/api/components/${compId}`, facToken, { stock_delta: 5 });
assert.equal(restocked.status, 200);
assert.equal(restocked.json.total_stock, 15);

// 3. Complete a stock purchase (+8)
const po = await callWorker("POST", "/api/purchase-orders", admToken, {
  po_number: "PO-2026-9901",
  supplier_name: "RoboKit India",
  component_id: compId,
  component_name: "STM32 Nucleo",
  component_category: "Microcontrollers",
  quantity: 8,
  unit_cost: 1200,
});
assert.equal(po.status, 201);

// 4. Import CSV/Excel (1 new component, 1 duplicate skipped)
const imp = await callWorker("POST", "/api/admin/components/import/confirm", admToken, {
  items: [
    { name: "DHT22 Sensor", category: "Sensors", total_stock: 20, location: "Lab C, Shelf 1" },
    { name: "STM32 Nucleo", category: "Microcontrollers", total_stock: 5 },
  ],
});
assert.equal(imp.status, 200);
assert.equal(imp.json.imported, 1);
assert.equal(imp.json.skipped, 1);

// 5. Verify Student cannot access stock entries
const stuRes = await callWorker("GET", "/api/stock-entries", stuToken);
assert.equal(stuRes.status, 403);

// 6. Verify Faculty & Admin see all 4 separate entries
const facList = await callWorker("GET", "/api/stock-entries?limit=20", facToken);
assert.equal(facList.status, 200);
assert.equal(facList.json.total, 6);

const admList = await callWorker("GET", "/api/stock-entries?limit=20", admToken);
assert.equal(admList.status, 200);
assert.equal(admList.json.total, 6);

const items = admList.json.items;
const importEntry = items.find((e) => e.entry_type === "import");
const purchaseEntry = items.find((e) => e.entry_type === "purchase");
const manualEntries = items.filter((e) => e.entry_type === "manual");

assert.ok(importEntry);
assert.equal(importEntry.component_name, "DHT22 Sensor");
assert.equal(importEntry.quantity_entered, 20);
assert.equal(importEntry.previous_stock, 0);
assert.equal(importEntry.updated_stock, 20);

assert.ok(purchaseEntry);
assert.equal(purchaseEntry.supplier_name, "RoboKit India");
assert.equal(purchaseEntry.purchase_reference, "PO-2026-9901");
assert.equal(purchaseEntry.quantity_entered, 8);
assert.equal(purchaseEntry.previous_stock, 15);
assert.equal(purchaseEntry.updated_stock, 23);

assert.equal(manualEntries.length, 3);
const restockEntry = manualEntries.find((e) => e.quantity_entered === 5);
const initEntry = manualEntries.find((e) => e.quantity_entered === 10 && e.component_id === compId);
assert.ok(restockEntry);
assert.equal(restockEntry.previous_stock, 10);
assert.equal(restockEntry.updated_stock, 15);
assert.ok(initEntry);
assert.equal(initEntry.previous_stock, 0);
assert.equal(initEntry.updated_stock, 10);

// 7. Single-entry details endpoint returns ONLY that entry
const single = await callWorker("GET", `/api/stock-entries/${purchaseEntry.id}`, facToken);
assert.equal(single.status, 200);
assert.equal(single.json.id, purchaseEntry.id);
assert.equal(single.json.purchase_reference, "PO-2026-9901");

// 8. Filter by entry_type=purchase (1 new + 1 legacy = 2)
const filtered = await callWorker("GET", "/api/stock-entries?entry_type=purchase", admToken);
assert.equal(filtered.status, 200);
assert.equal(filtered.json.total, 2);
assert.ok(filtered.json.items.some((e) => e.id === purchaseEntry.id));

console.log("PASS: all stock entry history flows and single-entry details verified");
