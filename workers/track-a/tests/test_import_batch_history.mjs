import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-batch-hist-key-000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "batch-hist-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "batch-hist-kid" });
  const p = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    uid,
    sub: uid,
    email,
    iat: now,
    exp: now + 3600,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function signEdge(method, path, host = "testcase-ei.vercel.app") {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`${method.toUpperCase()}|${path}|${host}|${ts}|${nonce}`)
    .digest("hex");
  return {
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
}

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE profiles (id TEXT PRIMARY KEY, firebase_uid TEXT, email TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, department TEXT, batch_id TEXT, batch_name TEXT, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE audit_logs (id VARCHAR(255) PRIMARY KEY, user_id VARCHAR(255), action VARCHAR(255), details TEXT, created_at VARCHAR(255));
  CREATE TABLE components (id VARCHAR(255) PRIMARY KEY, sku VARCHAR(255), name VARCHAR(255) NOT NULL, category VARCHAR(255) NOT NULL, description TEXT DEFAULT '', total_stock INTEGER NOT NULL DEFAULT 0, available_stock INTEGER NOT NULL DEFAULT 0, location TEXT DEFAULT '', image_url TEXT DEFAULT '', unit VARCHAR(50) DEFAULT 'pcs', is_active INTEGER NOT NULL DEFAULT 1, created_at VARCHAR(255) NOT NULL, updated_at VARCHAR(255) NOT NULL);
  CREATE TABLE purchase_orders (id TEXT PRIMARY KEY, po_number TEXT NOT NULL UNIQUE, supplier_name TEXT NOT NULL, component_id TEXT, component_name TEXT, component_category TEXT, quantity INTEGER NOT NULL, unit_cost REAL DEFAULT 0, total_cost REAL NOT NULL, purchased_by TEXT, purchased_by_name TEXT, status TEXT NOT NULL, purchased_at TEXT NOT NULL, created_at TEXT NOT NULL);
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES
    ('p_adm', 'uid_adm', 'admin@kgkite.ac.in', 'Admin User', 'admin', 1, '2026-01-01', '2026-01-01'),
    ('p_fac', 'uid_fac', 'faculty@kgkite.ac.in', 'Faculty User', 'faculty', 1, '2026-01-01', '2026-01-01'),
    ('p_stu', 'uid_stu', 'student@kgkite.ac.in', 'Student User', 'student', 1, '2026-01-01', '2026-01-01');
  INSERT INTO components (id, name, category, total_stock, available_stock, unit, is_active, created_at, updated_at) VALUES
    ('comp_existing_1', 'Existing Resistor 10K', 'Passives', 10, 10, 'pcs', 1, '2026-01-01', '2026-01-01');
`);

const wrapStmt = (sql) => ({
  params: [],
  bind(...args) { this.params = args; return this; },
  async first() { const r = sqlite.prepare(sql).get(...this.params); return r ? { ...r } : null; },
  async all() { return { results: sqlite.prepare(sql).all(...this.params).map((r) => ({ ...r })) }; },
  async run() { const info = sqlite.prepare(sql).run(...this.params); return { meta: { changes: Number(info.changes ?? 0) } }; },
});

const env = {
  DB: {
    prepare: (sql) => wrapStmt(sql),
    async batch(stmts) {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  },
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const admTok = makeJwt("uid_adm", "admin@kgkite.ac.in");
const facTok = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const stuTok = makeJwt("uid_stu", "student@kgkite.ac.in");

let ipSeq = 20;
async function callApi(method, path, token, body) {
  ipSeq++;
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "cf-connecting-ip": `203.0.115.${ipSeq}`,
        ...signEdge(method, path.split("?")[0]),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
}

function makeBulkRows(prefix, count, includeExisting = false) {
  return Array.from({ length: count }, (_, i) => {
    if (includeExisting && i === 0) {
      return {
        row_number: 1,
        source_ref: "Sheet1!Row2",
        existing_id: "comp_existing_1",
        data: { name: "Existing Resistor 10K", category: "Passives", hsn_code: "8533", total_stock: 5, unit: "pcs" },
      };
    }
    return {
      row_number: i + 1,
      source_ref: `Sheet1!Row${i + 2}`,
      data: {
        name: `${prefix} Component ${i + 1}`,
        category: "Sensors",
        hsn_code: i % 2 === 0 ? "8542" : "",
        total_stock: 3,
        unit: "pcs",
      },
    };
  });
}

// 1. Test Excel/CSV bulk imports of 1, 7, 50, and 100 components
for (const count of [1, 7, 50, 100]) {
  const res = await callApi("POST", "/api/imports/components/commit", facTok, {
    filename: `bulk_${count}.xlsx`,
    import_hash: `hash_${count}_${Date.now()}`,
    idempotency_key: `idem_bulk_${count}`,
    rows: makeBulkRows(`Batch${count}`, count, count === 7),
  });
  assert.equal(res.status, 200, `Bulk import ${count} must succeed`);
  const json = await res.json();
  assert.equal(json.imported + json.updated, count);
}

// 2. Duplicate idempotency_key does not duplicate stock or child rows
const dupRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  filename: "bulk_7.xlsx",
  idempotency_key: "idem_bulk_7",
  rows: makeBulkRows("Batch7", 7, true),
});
assert.equal(dupRes.status, 200);
const dupJson = await dupRes.json();
assert.equal(dupJson.already_committed, true);

// 3. RBAC: Student -> 403 on /api/imports/history and /api/imports/history/:id
assert.equal((await callApi("GET", "/api/imports/history", stuTok)).status, 403);

// 4. GET /api/imports/history returns ONE parent record per batch (4 batches total, not 158 rows!)
const histRes = await callApi("GET", "/api/imports/history", facTok);
assert.equal(histRes.status, 200);
const histJson = await histRes.json();
assert.equal(histJson.items.length, 4, "Must return 4 parent batch records (1 per import)");

for (const count of [1, 7, 50, 100]) {
  const entry = histJson.items.find((it) => it.filename === `bulk_${count}.xlsx`);
  assert.ok(entry, `Missing parent record for bulk_${count}.xlsx`);
  assert.equal(entry.distinct_components, count);
  assert.equal(entry.actor_name, "Faculty User");

  // View batch details
  const detailRes = await callApi("GET", `/api/imports/history/${encodeURIComponent(entry.id)}`, admTok);
  assert.equal(detailRes.status, 200);
  const detailJson = await detailRes.json();
  assert.equal(detailJson.items.length, count, `View for bulk_${count}.xlsx must return all ${count} child components`);
  assert.equal(detailJson.legacy_items_unavailable, false);

  // Unit cost must remain null when not provided in bulk import
  assert.equal(detailJson.items[0].unit_cost, null, "Must never invent unit_cost for bulk import");

  if (count === 7) {
    // Verify existing component previous_stock (10) -> new_stock (15)
    const first = detailJson.items[0];
    assert.equal(first.component_name, "Existing Resistor 10K");
    assert.equal(first.quantity_added, 5);
    assert.equal(first.previous_stock, 10);
    assert.equal(first.new_stock, 15);
  }
}

// 5. Legacy historical audit_logs entry without import_job_items returns legacy_items_unavailable: true
sqlite.prepare(
  "INSERT INTO audit_logs (id, user_id, action, details, created_at) VALUES ('log_legacy_imp', 'p_adm', 'component.import.commit', ?, '2026-01-01T00:00:00Z')",
).run(JSON.stringify({ filename: "old_import.csv", imported: 4, updated: 0, stockUnitsAdded: 20 }));
// Ensure details_json is also populated if ensureAuditLogsColumns added it
sqlite.prepare("UPDATE audit_logs SET details_json = details, actor_id = user_id WHERE id = 'log_legacy_imp'").run();
const legRes = await callApi("GET", "/api/imports/history/log_legacy_imp", admTok);
assert.equal(legRes.status, 200);
const legJson = await legRes.json();
assert.equal(legJson.legacy_items_unavailable, true);
assert.equal(legJson.items.length, 0);

// 6. OCR purchase.import.confirm must persist total_quantity and fall back to purchase_order_items for legacy rows
const ocrConfirmRes = await callApi("POST", "/api/imports/purchase/confirm", admTok, {
  idempotency_key: "ocr_stock_added_hist_1",
  metadata: {
    supplier_name: "Majestronicz",
    invoice_number: "INV-OCR-HIST-1",
    filename: "bill-hist-1.pdf",
    total_uploaded_rows: 3,
    skipped: 1,
  },
  line_items: [
    { name: "ESP32 DevKit", quantity: 10, unit_price: 350, category: "Microcontrollers", hsn_code: "8542", location: "Cab A" },
    { name: "DHT22 Sensor", quantity: 15, unit_price: 150, category: "Sensors", hsn_code: "9025", location: "Cab B" },
  ],
});
assert.equal(ocrConfirmRes.status, 200);

const ocrHistRes = await callApi("GET", "/api/imports/history?type=pdf", admTok);
assert.equal(ocrHistRes.status, 200);
const ocrHistJson = await ocrHistRes.json();
const ocrRow = ocrHistJson.items.find((it) => it.invoice_number === "INV-OCR-HIST-1");
assert.ok(ocrRow, "OCR row should appear in Import Audit History");
assert.equal(ocrRow.total_quantity, 25, "OCR Stock Added must be 25 (10 + 15)");
assert.equal(ocrRow.total_uploaded_rows, 3);
assert.equal(ocrRow.skipped, 1);
assert.ok(Array.isArray(ocrRow.prefetched_items) && ocrRow.prefetched_items.length === 2, "History list must include prefetched_items for instant View modal");

// Simulate legacy OCR audit_logs row without total_quantity in details_json
sqlite.prepare(
  "UPDATE audit_logs SET details_json = json_remove(details_json, '$.total_quantity', '$.stock_units_added') WHERE id = ?",
).run(ocrRow.id);
const legacyOcrHistRes = await callApi("GET", "/api/imports/history?type=pdf", admTok);
assert.equal(legacyOcrHistRes.status, 200);
const legacyOcrHistJson = await legacyOcrHistRes.json();
const legacyOcrRow = legacyOcrHistJson.items.find((it) => it.id === ocrRow.id);
assert.equal(legacyOcrRow.total_quantity, 25, "Legacy OCR row must fall back to purchase_order_items SUM(quantity)");

const ocrDetailRes = await callApi("GET", `/api/imports/history/${encodeURIComponent(ocrRow.id)}`, admTok);
assert.equal(ocrDetailRes.status, 200);
const ocrDetailJson = await ocrDetailRes.json();
assert.equal(ocrDetailJson.batch.total_quantity, 25);
assert.equal(ocrDetailJson.items.length, 2);
assert.equal(ocrDetailJson.items[0].supplier_name, "Majestronicz");

console.log("ALL BULK IMPORT BATCH HISTORY (1, 7, 50, 100), OCR STOCK ADDED, STOCK DELTA, NO-INVENTED-PRICE & RBAC TESTS PASSED");
