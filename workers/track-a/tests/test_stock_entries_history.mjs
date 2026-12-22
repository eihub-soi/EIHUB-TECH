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

// 0. Pre-existing legacy PO with 2 components sharing the same po_number = 1 grouped row
db.prepare(
  "INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
).run("legacy_comp_1", "tenant_kgisl_eihub", "Legacy Uno R3", "Microcontrollers", 25, 25, "Lab A, Shelf 1", "2026-07-22T10:00:00Z", "2026-07-22T10:00:00Z");
db.prepare(
  "INSERT INTO components (id, tenant_id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
).run("legacy_comp_2", "tenant_kgisl_eihub", "Legacy HC-SR04", "Sensors", 5, 5, "Lab B, Shelf 1", "2026-11-07T10:00:00Z", "2026-11-07T10:00:00Z");

db.prepare(
  "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'delivered', ?, ?)",
).run("legacy_po_1", "tenant_kgisl_eihub", "EH-INV-LEGACY-01", "ElectroHub", "legacy_comp_1", "Legacy Uno R3", "Microcontrollers", 10, 500, 5000, "prof_adm", "Admin One", "2026-11-07T10:00:00Z", "2026-11-07T10:00:00Z");
db.prepare(
  "INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'delivered', ?, ?)",
).run("legacy_po_2", "tenant_kgisl_eihub", "EH-INV-LEGACY-01", "ElectroHub", "legacy_comp_2", "Legacy HC-SR04", "Sensors", 5, 100, 500, "prof_adm", "Admin One", "2026-11-07T10:00:00Z", "2026-11-07T10:00:00Z");

const legacyList = await callWorker("GET", "/api/stock-entries?limit=20", admToken);
assert.equal(legacyList.status, 200, JSON.stringify(legacyList.json));
// 2 rows: 1 grouped PO (EH-INV-LEGACY-01 with 2 components) + 1 legacy initial manual (Legacy Uno R3 initial 15)
assert.equal(legacyList.json.total, 2);
const legacyPoRow = legacyList.json.items.find((e) => e.reference === "EH-INV-LEGACY-01");
assert.ok(legacyPoRow);
assert.equal(legacyPoRow.total_components, 2);
assert.equal(legacyPoRow.total_quantity, 15);
assert.equal(legacyPoRow.items.length, 2);

// 1. Two separate manual operations = 2 separate rows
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

const restocked = await callWorker("PUT", `/api/components/${compId}`, facToken, { stock_delta: 5 });
assert.equal(restocked.status, 200);

// 2. Separate purchase with 2 items sharing PO-MULTI-99 = 1 row
const po1 = await callWorker("POST", "/api/purchase-orders", admToken, {
  po_number: "PO-MULTI-99",
  supplier_name: "RoboKit India",
  component_id: compId,
  component_name: "STM32 Nucleo",
  component_category: "Microcontrollers",
  quantity: 8,
  unit_cost: 1200,
});
assert.equal(po1.status, 201);

const po2 = await callWorker("POST", "/api/purchase-orders", admToken, {
  po_number: "PO-MULTI-99",
  supplier_name: "RoboKit India",
  component_id: "legacy_comp_2",
  component_name: "Legacy HC-SR04",
  component_category: "Sensors",
  quantity: 4,
  unit_cost: 100,
});
assert.equal(po2.status, 201);

// 3. One CSV/Excel import batch with 3 new components = 1 grouped row
const imp = await callWorker("POST", "/api/admin/components/import/confirm", admToken, {
  filename: "lab_batch_2026.csv",
  items: [
    { name: "DHT22 Sensor", category: "Sensors", total_stock: 20, location: "Lab C, Shelf 1" },
    { name: "BMP280", category: "Sensors", total_stock: 10, location: "Lab C, Shelf 2" },
    { name: "OLED 0.96", category: "Displays", total_stock: 5, location: "Lab C, Shelf 3" },
  ],
});
assert.equal(imp.status, 200);
assert.equal(imp.json.imported, 3);

// 4. Student cannot access stock entries
const stuRes = await callWorker("GET", "/api/stock-entries", stuToken);
assert.equal(stuRes.status, 403);

// 5. Verify grouped list:
//    2 legacy + 2 manual (STM32 create + STM32 restock) + 1 purchase (PO-MULTI-99) + 1 import batch = 6 transaction rows!
const admList = await callWorker("GET", "/api/stock-entries?limit=20", admToken);
assert.equal(admList.status, 200);
assert.equal(admList.json.total, 6);

const multiPo = admList.json.items.find((e) => e.reference === "PO-MULTI-99");
assert.ok(multiPo);
assert.equal(multiPo.total_components, 2);
assert.equal(multiPo.total_quantity, 12);
assert.equal(multiPo.items.length, 2);

const importBatch = admList.json.items.find((e) => e.entry_type === "import");
assert.ok(importBatch);
assert.equal(importBatch.total_components, 3);
assert.equal(importBatch.total_quantity, 35);
assert.equal(importBatch.import_filename, "lab_batch_2026.csv");
assert.equal(importBatch.items.length, 3);

// 6. Searching for a component inside a multi-component batch returns its parent transaction row with ALL components
const searchComp = await callWorker("GET", "/api/stock-entries?search=BMP280", facToken);
assert.equal(searchComp.status, 200);
assert.equal(searchComp.json.total, 1);
assert.equal(searchComp.json.items[0].id, importBatch.id);
assert.equal(searchComp.json.items[0].items.length, 3);

// 7. Single-transaction Eye details endpoint
const details = await callWorker("GET", `/api/stock-entries/${encodeURIComponent(multiPo.id)}`, facToken);
assert.equal(details.status, 200);
assert.equal(details.json.reference, "PO-MULTI-99");
assert.equal(details.json.items.length, 2);

console.log("PASS: grouped stock entry transactions (purchase, manual, import) verified");
