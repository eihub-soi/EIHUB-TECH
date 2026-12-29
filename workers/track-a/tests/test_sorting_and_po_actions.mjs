import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const __workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mig = (f) => path.join(__workerDir, "migrations", f);
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";
const SIGNING_KEY = "dev-sort-po-hmac-key-0000000000000000";

const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync(mig("0001_track_a_local_schema.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0004_multi_item_requests_partial_returns.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0006_departments_and_academic_years.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0009_batch_management.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0011_components_is_active.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0012_stock_entries_history.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0013_stock_entries_grouping.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0014_single_institution_cleanup.sql"), "utf8"));

const tsIso = "2026-01-01T00:00:00Z";
const insertProfile = db.prepare(
  "INSERT OR REPLACE INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
);
insertProfile.run("prof_adm", "uid_adm", "adm@kgkite.ac.in", "Admin One", "admin", 1, tsIso, tsIso);
insertProfile.run("prof_fac", "uid_fac", "fac@kgkite.ac.in", "Faculty One", "faculty", 1, tsIso, tsIso);
insertProfile.run("prof_stu", "uid_stu", "stu@kgkite.ac.in", "Student One", "student", 1, tsIso, tsIso);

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
jwk.kid = "sort-po-kid";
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
  return { "x-edge-host": host, "x-edge-timestamp": String(ts), "x-edge-nonce": nonce, "x-edge-signature": sig };
}

const env = {
  ENVIRONMENT: "development",
  DB: wrapD1(db),
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_SIGNING_KEY: SIGNING_KEY,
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

// 1. Alphabetical sorting test (case-insensitive, trimmed)
for (const name of ["Ultrasonic Sensor", "servo Motor", "ESP32 DevKit", "arduino Uno"]) {
  const r = await callWorker("POST", "/api/components", facToken, {
    name,
    category: "Electronics",
    total_stock: 5,
    available_stock: 5,
  });
  assert.equal(r.status, 201);
}

const listAll = await callWorker("GET", "/api/components", facToken);
assert.equal(listAll.status, 200);
assert.deepEqual(
  listAll.json.items.map((c) => c.name),
  ["arduino Uno", "ESP32 DevKit", "servo Motor", "Ultrasonic Sensor"],
);

const listPaged = await callWorker("GET", "/api/components?page=1&limit=10", admToken);
assert.equal(listPaged.status, 200);
assert.deepEqual(
  listPaged.json.items.map((c) => c.name),
  ["arduino Uno", "ESP32 DevKit", "servo Motor", "Ultrasonic Sensor"],
);

const targetComp = listAll.json.items.find((c) => c.name === "ESP32 DevKit");
assert.ok(targetComp);

// 2. Faculty creates a PO (+10 -> stock becomes 15)
const po = await callWorker("POST", "/api/purchase-orders", facToken, {
  po_number: "PO-2026-100",
  supplier_name: "Initial Vendor",
  component_id: targetComp.id,
  component_name: targetComp.name,
  component_category: targetComp.category,
  quantity: 10,
  unit_cost: 200,
});
assert.equal(po.status, 201);
const poId = po.json.id;

// 3. Student cannot edit or delete PO
const stuEdit = await callWorker("PUT", `/api/purchase-orders/${poId}`, stuToken, { supplier_name: "Hacked" });
assert.equal(stuEdit.status, 403);
const stuDel = await callWorker("DELETE", `/api/purchase-orders/${poId}`, stuToken);
assert.equal(stuDel.status, 403);

// 4. Faculty edits PO quantity from 10 to 14 (+4 diff -> stock becomes 19, not 5+14+10!)
const facEdit = await callWorker("PUT", `/api/purchase-orders/${poId}`, facToken, {
  po_number: "PO-2026-100-REV",
  supplier_name: "Updated Vendor",
  quantity: 14,
  unit_cost: 250,
});
assert.equal(facEdit.status, 200, JSON.stringify(facEdit.json));
assert.equal(facEdit.json.supplier_name, "Updated Vendor");
assert.equal(facEdit.json.po_number, "PO-2026-100-REV");
assert.equal(facEdit.json.quantity, 14);

const compAfterEdit = await callWorker("GET", `/api/components/${targetComp.id}`, facToken);
assert.equal(compAfterEdit.status, 200);
assert.equal(compAfterEdit.json.total_stock, 19);

// 5. Simulate borrowed units preventing deletion (reduce available_stock below 14)
db.prepare("UPDATE components SET available_stock = 10 WHERE id = ?").run(targetComp.id);
const blockedDel = await callWorker("DELETE", `/api/purchase-orders/${poId}`, facToken);
assert.equal(blockedDel.status, 400);

// 6. Restore available_stock to 19 and delete PO -> stock safely reverses by 14 back to 5
db.prepare("UPDATE components SET available_stock = 19 WHERE id = ?").run(targetComp.id);
const facDel = await callWorker("DELETE", `/api/purchase-orders/${poId}`, facToken);
assert.equal(facDel.status, 200);
assert.equal(facDel.json.deleted, true);

const compAfterDel = await callWorker("GET", `/api/components/${targetComp.id}`, facToken);
assert.equal(compAfterDel.json.total_stock, 5);
assert.equal(compAfterDel.json.available_stock, 5);

// 7. Availability-first A-Z sorting (Available > 0 A-Z, then Out of Stock <= 0 A-Z) across full list, pagination, search, category, and borrow transition
db.prepare("DELETE FROM components").run();
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run("c_z_avail", "Zebra Sensor", "Sensors", 1, 1, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run("c_a_oos", "Alpha Capacitor", "Passives", 0, 0, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run("c_b_avail", "Beta Board", "Sensors", 5, 5, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)").run("c_m_oos", "Micro Relay", "Sensors", 0, 0, "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z");

const fullListRes = await callWorker("GET", "/api/components", facToken);
assert.equal(fullListRes.status, 200);
assert.deepEqual(
  fullListRes.json.items.map((c) => c.name),
  ["Beta Board", "Zebra Sensor", "Alpha Capacitor", "Micro Relay"],
);

// Pagination preserves availability-first A-Z across page 1 and page 2
const page1Res = await callWorker("GET", "/api/components?page=1&limit=2", facToken);
const page2Res = await callWorker("GET", "/api/components?page=2&limit=2", facToken);
assert.deepEqual(page1Res.json.items.map((c) => c.name), ["Beta Board", "Zebra Sensor"]);
assert.deepEqual(page2Res.json.items.map((c) => c.name), ["Alpha Capacitor", "Micro Relay"]);

// Category filter preserves availability-first A-Z
const catRes = await callWorker("GET", "/api/components?page=1&limit=10&category=Sensors", facToken);
assert.deepEqual(catRes.json.items.map((c) => c.name), ["Beta Board", "Zebra Sensor", "Micro Relay"]);

// Active approved borrow request on Zebra Sensor (qty 1 -> available_stock = 0) moves it to Out of Stock group (after Alpha Capacitor, before nothing)
db.prepare("INSERT INTO requests (id, request_code, student_id, component_id, quantity, status, created_at, updated_at) VALUES ('req_z1', 'REQ-Z1', 'prof_stu', 'c_z_avail', 1, 'approved', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z')").run();
const afterBorrowRes = await callWorker("GET", "/api/components", facToken);
assert.deepEqual(
  afterBorrowRes.json.items.map((c) => c.name),
  ["Beta Board", "Alpha Capacitor", "Micro Relay", "Zebra Sensor"],
);
assert.equal(afterBorrowRes.json.items.find((c) => c.id === "c_z_avail").available_stock, 0);

// Returning Zebra Sensor restores available_stock = 1 and moves it back to Available group
db.prepare("UPDATE requests SET status = 'returned', returned_at = '2026-01-03T00:00:00Z' WHERE id = 'req_z1'").run();
const afterReturnRes = await callWorker("GET", "/api/components", facToken);
assert.deepEqual(
  afterReturnRes.json.items.map((c) => c.name),
  ["Beta Board", "Zebra Sensor", "Alpha Capacitor", "Micro Relay"],
);
assert.equal(afterReturnRes.json.items.find((c) => c.id === "c_z_avail").available_stock, 1);

// 8. Deleting a PO whose component was created exclusively by that PO must remove the orphaned 0-stock component
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES ('c_po_orphan', 'PO Only Orphan', 'Sensors', 0, 0, 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')").run();
const orphanPo = await callWorker("POST", "/api/purchase-orders", facToken, {
  po_number: "PO-ORPHAN-1",
  supplier_name: "Orphan Supplier",
  component_id: "c_po_orphan",
  component_name: "PO Only Orphan",
  component_category: "Sensors",
  quantity: 4,
  unit_cost: 50,
});
assert.equal(orphanPo.status, 201);
const delOrphanPo = await callWorker("DELETE", `/api/purchase-orders/${orphanPo.json.id}`, facToken);
assert.equal(delOrphanPo.status, 200);
const checkOrphanComp = await callWorker("GET", "/api/components/c_po_orphan", facToken);
assert.equal(checkOrphanComp.status, 404, "Orphaned component created solely for deleted PO must be cleaned up");

// 9. Deleting a component with historical borrow records returns 400 can_archive:true; archiving hides it from active listing
const delWithHist = await callWorker("DELETE", "/api/components/c_z_avail", facToken);
assert.equal(delWithHist.status, 400);
assert.equal(delWithHist.json.can_archive, true);
const archiveRes = await callWorker("PUT", "/api/components/c_z_avail", facToken, { is_active: false });
assert.equal(archiveRes.status, 200);
const activeListing = await callWorker("GET", "/api/components?status=enabled", facToken);
assert.ok(!activeListing.json.items.some((c) => c.id === "c_z_avail"), "Archived component must not appear in active listing");

console.log("PASS: A-Z sorting and Faculty/Admin PO edit/delete stock accuracy verified");
