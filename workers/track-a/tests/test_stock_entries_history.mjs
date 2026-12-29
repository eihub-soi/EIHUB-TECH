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
const SIGNING_KEY = "dev-stock-entry-hmac-key-00000000000000";

const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync(mig("0001_track_a_local_schema.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0004_multi_item_requests_partial_returns.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0006_departments_and_academic_years.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0009_batch_management.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0011_components_is_active.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0012_stock_entries_history.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0013_stock_entries_grouping.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0014_single_institution_cleanup.sql"), "utf8"));
db.exec(fs.readFileSync(mig("0017_drop_stock_entries_table.sql"), "utf8"));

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

let reqSeq = 0;
async function callWorker(method, path, token, body) {
  reqSeq++;
  const pathname = path.split("?")[0];
  const headers = {
    ...edgeHeaders(method, pathname),
    Authorization: `Bearer ${token}`,
    "cf-connecting-ip": `10.0.${Math.floor(reqSeq / 250)}.${(reqSeq % 250) + 1}`,
  };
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
  "INSERT INTO components (id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
).run("legacy_comp_1", "Legacy Uno R3", "Microcontrollers", 25, 25, "Lab A, Shelf 1", "2026-07-22T10:00:00Z", "2026-07-22T10:00:00Z");
db.prepare(
  "INSERT INTO components (id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
).run("legacy_comp_2", "Legacy HC-SR04", "Sensors", 5, 5, "Lab B, Shelf 1", "2026-11-07T10:00:00Z", "2026-11-07T10:00:00Z");

db.prepare(
  "INSERT INTO purchase_orders (id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'delivered', ?, ?)",
).run("legacy_po_1", "EH-INV-LEGACY-01", "ElectroHub", "legacy_comp_1", "Legacy Uno R3", "Microcontrollers", 10, 500, 5000, "prof_adm", "Admin One", "2026-11-07T10:00:00Z", "2026-11-07T10:00:00Z");
db.prepare(
  "INSERT INTO purchase_orders (id, po_number, supplier_name, component_id, component_name, component_category, quantity, unit_cost, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'delivered', ?, ?)",
).run("legacy_po_2", "EH-INV-LEGACY-01", "ElectroHub", "legacy_comp_2", "Legacy HC-SR04", "Sensors", 5, 100, 500, "prof_adm", "Admin One", "2026-11-07T10:00:00Z", "2026-11-07T10:00:00Z");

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

// 5. Verify unified list directly from purchase_orders + components (no stock_entries table):
// Confirm stock_entries table is dropped
const seTbl = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='stock_entries'").get();
assert.equal(seTbl, undefined, "stock_entries table must not exist");

const admList = await callWorker("GET", "/api/stock-entries?limit=20", admToken);
assert.equal(admList.status, 200);
assert.ok(admList.json.total >= 6);

const multiPo = admList.json.items.find((e) => e.reference === "PO-MULTI-99");
assert.ok(multiPo);
assert.equal(multiPo.entry_type, "purchase");
assert.equal(multiPo.total_components, 2);
assert.equal(multiPo.total_quantity, 12);
assert.equal(multiPo.items.length, 2);
assert.ok(multiPo.purchase_order_id);
assert.equal(multiPo.can_edit, true);
assert.equal(multiPo.can_delete, true);

const manualStm = admList.json.items.find((e) => e.entry_type === "manual" && e.items.some((i) => i.component_name === "STM32 Nucleo"));
assert.ok(manualStm);
assert.equal(manualStm.total_quantity, 15); // 10 initial + 5 restock (excluding 8 from PO-MULTI-99)

// 6. Searching for a component inside a multi-component PO returns its parent transaction row with ALL components
const searchComp = await callWorker("GET", "/api/stock-entries?search=PO-MULTI-99", facToken);
assert.equal(searchComp.status, 200);
assert.equal(searchComp.json.total, 1);
assert.equal(searchComp.json.items[0].id, multiPo.id);
assert.equal(searchComp.json.items[0].items.length, 2);

// 7. Single-transaction Eye details endpoint
const details = await callWorker("GET", `/api/stock-entries/${encodeURIComponent(multiPo.id)}`, facToken);
assert.equal(details.status, 200);
assert.equal(details.json.reference, "PO-MULTI-99");
assert.equal(details.json.items.length, 2);

// 8. Deleting a CSV import batch removes it from Stock Entry History while preserving audit logs & unrelated entries
const bulkCommitRes = await callWorker("POST", "/api/imports/components/commit", facToken, {
  filename: "stock_entry_del_test.csv",
  idempotency_key: "stock_entry_del_test_key_1",
  rows: [
    { name: "ESP8266 NodeMCU", category: "Microcontrollers", quantity: 6, unit: "pcs", unit_cost: 120, selected: true },
  ],
});
assert.equal(bulkCommitRes.status, 200);
const bulkJobId = bulkCommitRes.json.job_id;
assert.ok(bulkJobId);

const beforeDelList = await callWorker("GET", "/api/stock-entries?limit=50", admToken);
assert.equal(beforeDelList.status, 200);
const impEntryBefore = beforeDelList.json.items.find(
  (e) => e.entry_type === "import" && e.import_job_id === bulkJobId,
);
assert.ok(impEntryBefore, "Committed bulk CSV import must appear in stock entries before deletion");

const histRes = await callWorker("GET", "/api/imports/history?page=1&limit=20", admToken);
assert.equal(histRes.status, 200);
const impHistRow = histRes.json.items.find((h) => h.filename === "stock_entry_del_test.csv");
assert.ok(impHistRow, "stock_entry_del_test.csv must appear in import history");

const delImpRes = await callWorker("DELETE", `/api/imports/history/${encodeURIComponent(impHistRow.id)}`, admToken);
assert.equal(delImpRes.status, 200);
assert.equal(delImpRes.json.deleted, true);

const afterDelList = await callWorker("GET", "/api/stock-entries?limit=50", facToken);
assert.equal(afterDelList.status, 200);
assert.equal(
  afterDelList.json.items.some((e) => e.import_job_id === impEntryBefore.import_job_id || e.entry_code === impEntryBefore.entry_code),
  false,
  "Deleted import batch must NOT appear in active stock entry history",
);
assert.ok(afterDelList.json.items.some((e) => e.reference === "PO-MULTI-99"), "Unrelated purchase order must remain");
assert.ok(
  afterDelList.json.items.some((e) => e.entry_type === "manual" && e.items.some((i) => i.component_name === "STM32 Nucleo")),
  "Unrelated manual entry must remain",
);
const delAudit = db.prepare("SELECT action FROM audit_logs WHERE action = 'import.batch.delete' AND entity_id = ?").get(impHistRow.id);
assert.ok(delAudit, "Audit log for deleted import batch must be preserved");

// 9. Purchase Bill OCR import (with idempotency_key -> pojob_*) must NOT create duplicate IMP-POJOB_* entry,
//    and deleting the PO must mark pojob_* as deleted and remove it from stock entries
const poOcrRes = await callWorker("POST", "/api/purchases/import/confirm", admToken, {
  idempotency_key: "ocr_idem_test_991",
  metadata: {
    supplier_name: "Majestronics",
    po_number: "PO-OCR-DEL-1",
    invoice_number: "INV-OCR-DEL-1",
    invoice_date: "2026-12-27",
    calculated_grand_total: 250,
  },
  items: [
    { name: "OCR Test Relay", category: "Modules", quantity: 5, unit: "pcs", unit_price: 50, total: 250 },
  ],
});
assert.equal(poOcrRes.status, 200);
const poOcrId = poOcrRes.json.po_id;
assert.ok(poOcrId);

const afterPoOcrList = await callWorker("GET", "/api/stock-entries?limit=50", admToken);
assert.equal(afterPoOcrList.status, 200);
assert.equal(
  afterPoOcrList.json.items.some((e) => e.entry_type === "import" && String(e.import_job_id || "").startsWith("pojob_")),
  false,
  "Purchase Bill OCR pojob_* must never appear as a duplicate import entry in stock entry history",
);
assert.ok(
  afterPoOcrList.json.items.some((e) => e.entry_type === "purchase" && e.reference === "PO-OCR-DEL-1"),
  "Purchase Bill OCR entry must appear as purchase entry",
);

const delPoRes = await callWorker("DELETE", `/api/purchase-orders/${encodeURIComponent(poOcrId)}`, admToken);
assert.equal(delPoRes.status, 200);

const poJobRow = db.prepare("SELECT status FROM import_jobs WHERE id LIKE 'pojob_%' AND import_hash = ?").get("PO-OCR-DEL-1");
assert.equal(poJobRow?.status, "deleted", "Deleting PO must mark its pojob_* import_jobs row as deleted");

const afterPoDelList = await callWorker("GET", "/api/stock-entries?limit=50", facToken);
assert.equal(afterPoDelList.status, 200);
assert.equal(
  afterPoDelList.json.items.some((e) => e.reference === "PO-OCR-DEL-1" || String(e.import_job_id || "").startsWith("pojob_")),
  false,
  "Deleted Purchase Bill OCR entry must not appear in stock entry history",
);

// 10. Complete Stock Entry CRUD (Add -> Idempotency -> Edit Delta -> RBAC -> Source Guard -> Delete Reversal)
const stmBefore = db.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(compId);
const addEntryRes = await callWorker("POST", "/api/stock-entries", facToken, {
  component_id: compId,
  quantity: 50,
  reference_number: "MAN-CRUD-50",
  supplier_name: "Direct Lab Supply",
  invoice_number: "INV-MAN-50",
  entry_date: "2026-12-27",
  remarks: "Initial manual restock",
  idempotency_key: "stx_idem_test_50",
});
assert.equal(addEntryRes.status, 201);
const stxEntryId = addEntryRes.json.id;
assert.ok(stxEntryId.startsWith("stx:"));
assert.equal(addEntryRes.json.total_quantity, 50);

// Duplicate submission with same idempotency_key must not double-add stock
const dupAddRes = await callWorker("POST", "/api/stock-entries", facToken, {
  component_id: compId,
  quantity: 50,
  reference_number: "MAN-CRUD-50",
  idempotency_key: "stx_idem_test_50",
});
assert.equal(dupAddRes.status, 200);
assert.equal(dupAddRes.json.already_committed, true);
const stmAfterAdd = db.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(compId);
assert.equal(Number(stmAfterAdd.total_stock), Number(stmBefore.total_stock) + 50);

// Component deletion must be blocked while active manual_entry transaction exists
const delCompBlocked = await callWorker("DELETE", `/api/components/${compId}`, admToken);
assert.equal(delCompBlocked.status, 400);

// Student cannot edit or delete stock entries (403); Faculty has full parity with Admin
assert.equal((await callWorker("PUT", `/api/stock-entries/${encodeURIComponent(stxEntryId)}`, stuToken, { quantity: 70, reference_number: "MAN-CRUD-70" })).status, 403);
assert.equal((await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(stxEntryId)}`, stuToken)).status, 403);

// Purchase and Import entries cannot be unsafely edited/deleted via /api/stock-entries/:id
assert.equal((await callWorker("PUT", `/api/stock-entries/${encodeURIComponent(multiPo.id)}`, admToken, { quantity: 10, reference_number: "PO-X" })).status, 400);
assert.equal((await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(multiPo.id)}`, admToken)).status, 400);

// Admin edits quantity 50 -> 70 + full component metadata: only +20 delta is applied, original transaction updated
const editEntryRes = await callWorker("PUT", `/api/stock-entries/${encodeURIComponent(stxEntryId)}`, admToken, {
  quantity: 70,
  reference_number: "MAN-CRUD-70",
  supplier_name: "Updated Lab Supply",
  entry_date: "2026-12-27",
  remarks: "Adjusted to 70 units",
  sku: "STM32-NUC-70",
  manufacturer: "STMicroelectronics",
  model_number: "NUCLEO-F446RE",
  description: "ARM Cortex-M4 dev board",
  min_stock: 8,
  unit_cost: 950,
  location: "Cabinet B, Shelf 2",
  image_url: "https://example.com/stm32.png",
});
assert.equal(editEntryRes.status, 200);
assert.equal(editEntryRes.json.total_quantity, 70);
assert.equal(editEntryRes.json.items[0].manufacturer, "STMicroelectronics");
assert.equal(editEntryRes.json.items[0].model_number, "NUCLEO-F446RE");
assert.equal(editEntryRes.json.items[0].component_image_url, "https://example.com/stm32.png");
assert.equal(editEntryRes.json.items[0].min_stock, 8);

// Blank image_url on subsequent edit must preserve existing valid image_url
const editKeepImg = await callWorker("PUT", `/api/stock-entries/${encodeURIComponent(stxEntryId)}`, admToken, {
  quantity: 70,
  reference_number: "MAN-CRUD-70",
  image_url: "",
});
assert.equal(editKeepImg.status, 200);
assert.equal(editKeepImg.json.items[0].component_image_url, "https://example.com/stm32.png");
const stmAfterEdit = db.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(compId);
assert.equal(Number(stmAfterEdit.total_stock), Number(stmBefore.total_stock) + 70);
assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action = 'stock_entry.update' AND entity_id = ?").get(stxEntryId.slice(4)));

// Admin deletes stock entry: 70 units reversed, entry removed, audit log preserved, PO-MULTI-99 untouched
const delEntryRes = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(stxEntryId)}`, admToken);
assert.equal(delEntryRes.status, 200);
assert.equal(delEntryRes.json.stock_reversed, 70);
const stmAfterDel = db.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(compId);
assert.equal(Number(stmAfterDel.total_stock), Number(stmBefore.total_stock));
assert.ok(db.prepare("SELECT id FROM audit_logs WHERE action = 'stock_entry.delete' AND entity_id = ?").get(stxEntryId.slice(4)));

const afterCrudList = await callWorker("GET", "/api/stock-entries?limit=50", admToken);
assert.equal(afterCrudList.status, 200);
assert.equal(afterCrudList.json.items.some((e) => e.id === stxEntryId), false);
assert.ok(afterCrudList.json.items.some((e) => e.reference === "PO-MULTI-99"));

// 11. Purchase Order Edit (1->2, 2->1, 1->10, Component A->B, multiple items, two independent POs, idempotency)
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, location, image_url, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 'Cab A', '', ?, ?)").run("comp_edit_alpha", "EditItem Alpha", "Passives", tsIso, tsIso);
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, location, image_url, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 'Cab B', '', ?, ?)").run("comp_edit_beta", "EditItem Beta", "Sensors", tsIso, tsIso);
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, location, image_url, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 'Cab C', '', ?, ?)").run("comp_edit_gamma", "EditItem Gamma", "Modules", tsIso, tsIso);

const poEditARes = await callWorker("POST", "/api/purchases/import/confirm", admToken, {
  idempotency_key: "po_edit_5689_idem",
  metadata: {
    supplier_name: "Majestronics",
    po_number: "PO-5689",
    invoice_number: "5689",
    invoice_date: "2026-12-27",
    calculated_grand_total: 150,
  },
  items: [
    { component_id: "comp_edit_alpha", name: "EditItem Alpha", category: "Passives", quantity: 1, unit: "pcs", unit_price: 50, total: 50 },
    { component_id: "comp_edit_beta", name: "EditItem Beta", category: "Sensors", quantity: 1, unit: "pcs", unit_price: 100, total: 100 },
  ],
});
assert.equal(poEditARes.status, 200);
const po5689Id = poEditARes.json.po_id;

const poEditBRes = await callWorker("POST", "/api/purchases/import/confirm", admToken, {
  idempotency_key: "po_edit_other_idem",
  metadata: {
    supplier_name: "OtherSupplier",
    po_number: "PO-OTHER-10",
    invoice_number: "OTHER-10",
    invoice_date: "2026-12-27",
    calculated_grand_total: 200,
  },
  items: [
    { component_id: "comp_edit_gamma", name: "EditItem Gamma", category: "Modules", quantity: 2, unit: "pcs", unit_price: 100, total: 200 },
  ],
});
assert.equal(poEditBRes.status, 200);
const poOtherId = poEditBRes.json.po_id;

const getPo5689 = await callWorker("GET", `/api/stock-entries/${encodeURIComponent("po:PO-5689")}`, admToken);
assert.equal(getPo5689.status, 200);
const alphaLine = getPo5689.json.items.find((i) => i.component_name === "EditItem Alpha");
const betaLine = getPo5689.json.items.find((i) => i.component_name === "EditItem Beta");
assert.ok(alphaLine && betaLine);
const alphaCompId = alphaLine.component_id;
const betaCompId = betaLine.component_id;
const getPoOther = await callWorker("GET", `/api/stock-entries/${encodeURIComponent("po:PO-OTHER-10")}`, admToken);
assert.equal(getPoOther.status, 200);
const gammaLine = getPoOther.json.items.find((i) => i.component_name === "EditItem Gamma");
assert.ok(gammaLine);
const gammaCompRow = db.prepare("SELECT id, total_stock FROM components WHERE id = ?").get(gammaLine.component_id);
assert.ok(gammaCompRow);

// 11a. Quantity 1 -> 2 on Alpha (+1 delta), Beta stays 1
const upd12 = await callWorker("PUT", `/api/purchase-orders/${encodeURIComponent(po5689Id)}`, admToken, {
  idempotency_key: "upd_po5689_1_to_2",
  po_number: "PO-5689",
  supplier_name: "Majestronics",
  invoice_number: "5689",
  replace_line_items: true,
  line_items: [
    { id: alphaLine.id, component_id: alphaCompId, component_name: "EditItem Alpha", quantity: 2, unit_cost: 50 },
    { id: betaLine.id, component_id: betaCompId, component_name: "EditItem Beta", quantity: 1, unit_cost: 100 },
  ],
});
assert.equal(upd12.status, 200);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(alphaCompId).total_stock), 2);
assert.equal(Number(db.prepare("SELECT quantity FROM purchase_orders WHERE id = ?").get(po5689Id).quantity), 3);
assert.equal(Number(db.prepare("SELECT total_cost FROM purchase_orders WHERE id = ?").get(po5689Id).total_cost), 200);

// Repeated identical PUT with same idempotency_key must not double-adjust stock
const upd12Repeat = await callWorker("PUT", `/api/purchase-orders/${encodeURIComponent(po5689Id)}`, admToken, {
  idempotency_key: "upd_po5689_1_to_2",
  po_number: "PO-5689",
  supplier_name: "Majestronics",
  invoice_number: "5689",
  replace_line_items: true,
  line_items: [
    { id: alphaLine.id, component_id: alphaCompId, component_name: "EditItem Alpha", quantity: 2, unit_cost: 50 },
    { id: betaLine.id, component_id: betaCompId, component_name: "EditItem Beta", quantity: 1, unit_cost: 100 },
  ],
});
assert.equal(upd12Repeat.status, 200);
assert.equal(upd12Repeat.json.already_applied, true);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(alphaCompId).total_stock), 2);

// Verify Stock Entry History and Import History reflect updated totals (qty=3, amount=200) and PO-OTHER-10 is untouched
const seAfter12 = await callWorker("GET", "/api/stock-entries?limit=50", admToken);
const se5689After12 = seAfter12.json.items.find((e) => e.reference === "PO-5689");
const seOtherAfter12 = seAfter12.json.items.find((e) => e.reference === "PO-OTHER-10");
assert.equal(se5689After12.total_quantity, 3);
assert.equal(se5689After12.total_amount, 200);
assert.equal(seOtherAfter12.total_quantity, 2);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(gammaCompRow.id).total_stock), 2);

// 11b. Quantity 2 -> 1 on Alpha (-1 delta), and 1 -> 10 on Beta (+9 delta)
const updMulti = await callWorker("PUT", `/api/purchase-orders/${encodeURIComponent(po5689Id)}`, admToken, {
  idempotency_key: "upd_po5689_multi",
  po_number: "PO-5689",
  supplier_name: "Majestronics",
  invoice_number: "5689",
  replace_line_items: true,
  line_items: [
    { id: alphaLine.id, component_id: alphaCompId, component_name: "EditItem Alpha", quantity: 1, unit_cost: 50 },
    { id: betaLine.id, component_id: betaCompId, component_name: "EditItem Beta", quantity: 10, unit_cost: 100 },
  ],
});
assert.equal(updMulti.status, 200);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(alphaCompId).total_stock), 1);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(betaCompId).total_stock), 10);
const seAfterMulti = (await callWorker("GET", "/api/stock-entries?limit=50", admToken)).json.items.find((e) => e.reference === "PO-5689");
assert.equal(seAfterMulti.total_quantity, 11);
assert.equal(seAfterMulti.total_amount, 1050);

// 11c. Change component A (Alpha) -> component B (Gamma) on line 1 with qty 4: Alpha -1 -> 0, Gamma +4 -> 6
const updCompSwap = await callWorker("PUT", `/api/purchase-orders/${encodeURIComponent(po5689Id)}`, admToken, {
  idempotency_key: "upd_po5689_swap",
  po_number: "PO-5689",
  supplier_name: "Majestronics",
  invoice_number: "5689",
  replace_line_items: true,
  line_items: [
    { id: alphaLine.id, component_id: gammaCompRow.id, component_name: "EditItem Gamma", quantity: 4, unit_cost: 100 },
    { id: betaLine.id, component_id: betaCompId, component_name: "EditItem Beta", quantity: 10, unit_cost: 100 },
  ],
});
assert.equal(updCompSwap.status, 200);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(alphaCompId).total_stock), 0);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(gammaCompRow.id).total_stock), 6);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = ?").get(betaCompId).total_stock), 10);
const seAfterSwap = (await callWorker("GET", "/api/stock-entries?limit=50", admToken)).json.items.find((e) => e.reference === "PO-5689");
assert.equal(seAfterSwap.total_quantity, 14);
assert.equal(seAfterSwap.total_amount, 1400);

// 12. Manual Entry +0 prevention & multi-entry CRUD (1, 10, 100 -> edit 1->2, 10->5 -> delete 100)
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, location, image_url, created_at, updated_at) VALUES (?, ?, ?, 0, 0, 'Cab Z', '', ?, ?)").run("comp_zero_manual_test", "Zero Stock Catalog Item", "Passives", tsIso, tsIso);
const listWithZeroComp = await callWorker("GET", "/api/stock-entries?limit=100", admToken);
assert.equal(listWithZeroComp.status, 200);
assert.equal(
  listWithZeroComp.json.items.some((e) => e.id === "manual:comp_zero_manual_test" || Number(e.total_quantity) === 0),
  false,
  "Zero-stock catalog component must NOT appear as a phantom +0 Manual Entry",
);

const m1 = await callWorker("POST", "/api/stock-entries", admToken, {
  component_id: "comp_zero_manual_test",
  quantity: 1,
  reference_number: "MAN-QTY-1",
  idempotency_key: "man_qty_1_idem",
});
const m10 = await callWorker("POST", "/api/stock-entries", admToken, {
  component_id: "comp_zero_manual_test",
  quantity: 10,
  reference_number: "MAN-QTY-10",
  idempotency_key: "man_qty_10_idem",
});
const m100 = await callWorker("POST", "/api/stock-entries", admToken, {
  component_id: "comp_zero_manual_test",
  quantity: 100,
  reference_number: "MAN-QTY-100",
  idempotency_key: "man_qty_100_idem",
});
assert.equal(m1.status, 201);
assert.equal(m10.status, 201);
assert.equal(m100.status, 201);
assert.equal(m1.json.total_quantity, 1);
assert.equal(m10.json.total_quantity, 10);
assert.equal(m100.json.total_quantity, 100);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_zero_manual_test'").get().total_stock), 111);

// Edit 1 -> 2 (+1) and 10 -> 5 (-5) => net 107
const m1Edit = await callWorker("PUT", `/api/stock-entries/${encodeURIComponent(m1.json.id)}`, admToken, {
  quantity: 2,
  reference_number: "MAN-QTY-1",
});
const m10Edit = await callWorker("PUT", `/api/stock-entries/${encodeURIComponent(m10.json.id)}`, admToken, {
  quantity: 5,
  reference_number: "MAN-QTY-10",
});
assert.equal(m1Edit.status, 200);
assert.equal(m10Edit.status, 200);
assert.equal(m1Edit.json.total_quantity, 2);
assert.equal(m10Edit.json.total_quantity, 5);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_zero_manual_test'").get().total_stock), 107);

// Delete 100 -> reverses only 100 => 7 remaining
const m100Del = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(m100.json.id)}`, admToken);
assert.equal(m100Del.status, 200);
assert.equal(m100Del.json.stock_reversed, 100);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_zero_manual_test'").get().total_stock), 7);

// 13. /api/activity-logs cursor pagination must return 200 (not 500 from missing WHERE)
const alPage1 = await callWorker("GET", "/api/activity-logs?limit=2", admToken);
assert.equal(alPage1.status, 200);
assert.ok(alPage1.json.next_cursor, "Expected next_cursor on /api/activity-logs?limit=2");
const alPage2 = await callWorker("GET", `/api/activity-logs?limit=2&cursor=${encodeURIComponent(alPage1.json.next_cursor)}`, admToken);
assert.equal(alPage2.status, 200);
assert.ok(Array.isArray(alPage2.json.items) && alPage2.json.items.length > 0);

console.log("PASS: unified stock entry history (purchase_orders + components without stock_entries table) verified");

// 14. Stock entry deletion & safe stock correction scenarios (3-unit manual entry regression)
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', 1, ?, ?)").run(
  "prof_adm2", "uid_adm2", "adm2@kgkite.ac.in", "Admin Two", "2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z",
);
const adm2Token = makeJwt("uid_adm2", "adm2@kgkite.ac.in");
db.prepare(
  "INSERT INTO components (id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
).run("comp_del_3u", "3-Unit Test Sensor", "Sensors", 0, 0, "Lab C, Rack 1", "2026-12-01T10:00:00Z", "2026-12-01T10:00:00Z");

// Scenario A: All 3 units available -> delete succeeds, reverses 3, writes audit log, duplicate delete returns 404
const eAllAvail = await callWorker("POST", "/api/stock-entries", adm2Token, {
  component_id: "comp_del_3u",
  quantity: 3,
  reference_number: "MAN-3U-A",
  idempotency_key: "man_3u_a",
});
assert.equal(eAllAvail.status, 201);
const prevA = await callWorker("GET", `/api/stock-entries/${encodeURIComponent(eAllAvail.json.id)}/delete-preview`, adm2Token);
assert.equal(prevA.status, 200);
assert.equal(prevA.json.can_delete, true);
assert.equal(prevA.json.scenario, "all_available");
assert.equal(prevA.json.available_stock, 3);

const delA = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(eAllAvail.json.id)}`, adm2Token);
assert.equal(delA.status, 200);
assert.equal(delA.json.stock_reversed, 3);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 0);
assert.equal(Number(db.prepare("SELECT available_stock FROM components WHERE id = 'comp_del_3u'").get().available_stock), 0);

// Duplicate delete click -> 404, no negative stock
const delADup = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(eAllAvail.json.id)}`, adm2Token);
assert.equal(delADup.status, 404);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 0);

// Scenario B: All 3 units borrowed -> blocked with exact borrowed count; succeeds after return
const eBorrowed = await callWorker("POST", "/api/stock-entries", adm2Token, {
  component_id: "comp_del_3u",
  quantity: 3,
  reference_number: "MAN-3U-B",
  idempotency_key: "man_3u_b",
});
assert.equal(eBorrowed.status, 201);
db.prepare("UPDATE components SET available_stock = 0 WHERE id = 'comp_del_3u'").run();
db.prepare(
  "INSERT INTO requests (id, request_code, student_id, component_id, quantity, status, notes, created_at) VALUES (?, ?, ?, ?, ?, 'approved', 'Borrow all 3', ?)",
).run("req_3u_b", "REQ-3U-B", "prof_stu", "comp_del_3u", 3, "2026-12-02T10:00:00Z");

const prevB = await callWorker("GET", `/api/stock-entries/${encodeURIComponent(eBorrowed.json.id)}/delete-preview`, adm2Token);
assert.equal(prevB.status, 200);
assert.equal(prevB.json.can_delete, false);
assert.equal(prevB.json.scenario, "borrowed");
assert.equal(prevB.json.borrowed_quantity, 3);
assert.equal(prevB.json.available_stock, 0);
assert.equal(prevB.json.unavailable_quantity, 0);

const delBBlocked = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(eBorrowed.json.id)}`, adm2Token);
assert.equal(delBBlocked.status, 400);
assert.equal(delBBlocked.json.code, "STOCK_ENTRY_DELETE_BLOCKED");
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 3);

// Return all 3 units -> deletion now succeeds
db.prepare("UPDATE requests SET status = 'returned', returned_at = ? WHERE id = 'req_3u_b'").run("2026-12-03T10:00:00Z");
db.prepare("UPDATE components SET available_stock = 3 WHERE id = 'comp_del_3u'").run();
const delBAfterReturn = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(eBorrowed.json.id)}`, adm2Token);
assert.equal(delBAfterReturn.status, 200);
assert.equal(delBAfterReturn.json.stock_reversed, 3);

// Scenario D: Partial availability (3 units: 1 borrowed, 2 available) -> delete blocked, safe correction reverses 2 available units
const ePartial = await callWorker("POST", "/api/stock-entries", adm2Token, {
  component_id: "comp_del_3u",
  quantity: 3,
  reference_number: "MAN-3U-D",
  idempotency_key: "man_3u_d",
});
assert.equal(ePartial.status, 201);
db.prepare("UPDATE components SET available_stock = 2 WHERE id = 'comp_del_3u'").run();
db.prepare(
  "INSERT INTO requests (id, request_code, student_id, component_id, quantity, status, notes, created_at) VALUES (?, ?, ?, ?, ?, 'approved', 'Borrow 1', ?)",
).run("req_3u_d", "REQ-3U-D", "prof_stu", "comp_del_3u", 1, "2026-12-04T10:00:00Z");

const prevD = await callWorker("GET", `/api/stock-entries/${encodeURIComponent(ePartial.json.id)}/delete-preview`, adm2Token);
assert.equal(prevD.status, 200);
assert.equal(prevD.json.can_delete, false);
assert.equal(prevD.json.scenario, "partial");
assert.equal(prevD.json.borrowed_quantity, 1);
assert.equal(prevD.json.available_stock, 2);
assert.equal(prevD.json.reversible_quantity, 2);
assert.equal(prevD.json.can_correct_stock, true);

// Correction without reason must fail
const corrNoReason = await callWorker("POST", `/api/stock-entries/${encodeURIComponent(ePartial.json.id)}/correct`, adm2Token, {
  correction_type: "reverse_available",
  quantity: 2,
  reason: "   ",
});
assert.equal(corrNoReason.status, 400);

// Apply safe correction for the 2 available units
const corrD = await callWorker("POST", `/api/stock-entries/${encodeURIComponent(ePartial.json.id)}/correct`, adm2Token, {
  correction_type: "reverse_available",
  quantity: 2,
  reason: "Reverse 2 unborrowed units while 1 remains borrowed",
});
assert.equal(corrD.status, 200);
assert.equal(corrD.json.adjusted_quantity, 2);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 1);
assert.equal(Number(db.prepare("SELECT available_stock FROM components WHERE id = 'comp_del_3u'").get().available_stock), 0);

// Return the last borrowed unit and delete the remaining 1-unit entry
db.prepare("UPDATE requests SET status = 'returned', returned_at = ? WHERE id = 'req_3u_d'").run("2026-12-05T10:00:00Z");
db.prepare("UPDATE components SET available_stock = 1 WHERE id = 'comp_del_3u'").run();
const delDAfterReturn = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(ePartial.json.id)}`, adm2Token);
assert.equal(delDAfterReturn.status, 200);
assert.equal(delDAfterReturn.json.stock_reversed, 1);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 0);

// Scenario C: Issued/otherwise unavailable (no active borrow request, available_stock < total_stock) -> reconcile_unavailable
const eUnavail = await callWorker("POST", "/api/stock-entries", adm2Token, {
  component_id: "comp_del_3u",
  quantity: 3,
  reference_number: "MAN-3U-C",
  idempotency_key: "man_3u_c",
});
assert.equal(eUnavail.status, 201);
db.prepare("UPDATE components SET available_stock = 0 WHERE id = 'comp_del_3u'").run();
const prevC = await callWorker("GET", `/api/stock-entries/${encodeURIComponent(eUnavail.json.id)}/delete-preview`, adm2Token);
assert.equal(prevC.status, 200);
assert.equal(prevC.json.can_delete, false);
assert.equal(prevC.json.scenario, "unavailable");
assert.equal(prevC.json.unavailable_quantity, 3);
assert.equal(prevC.json.can_correct_stock, true);

const corrC = await callWorker("POST", `/api/stock-entries/${encodeURIComponent(eUnavail.json.id)}/correct`, adm2Token, {
  correction_type: "reconcile_unavailable",
  quantity: 3,
  reason: "Units consumed in lab workshop",
});
assert.equal(corrC.status, 200);
assert.equal(corrC.json.adjusted_quantity, 3);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 0);

// Concurrent delete test: firing two DELETE requests concurrently must reverse stock only once
const eConc = await callWorker("POST", "/api/stock-entries", adm2Token, {
  component_id: "comp_del_3u",
  quantity: 3,
  reference_number: "MAN-3U-CONC",
  idempotency_key: "man_3u_conc",
});
assert.equal(eConc.status, 201);
const [conc1, conc2] = await Promise.all([
  callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(eConc.json.id)}`, adm2Token),
  callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(eConc.json.id)}`, adm2Token),
]);
const concStatuses = [conc1.status, conc2.status].sort((a, b) => a - b);
assert.deepEqual(concStatuses, [200, 404]);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 0);

// Audit log & stock_correction preservation check
const corrLogs = db.prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'stock_entry.correct'").get().cnt;
const delLogs = db.prepare("SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = 'stock_entry.delete'").get().cnt;
const corrTx = db.prepare("SELECT COUNT(*) AS cnt FROM stock_transactions WHERE transaction_type = 'stock_correction'").get().cnt;
assert.ok(corrLogs >= 2, "Expected stock_entry.correct audit logs");
assert.ok(delLogs >= 4, "Expected stock_entry.delete audit logs");
assert.ok(corrTx >= 2, "Expected immutable stock_correction rows in stock_transactions");

// Multi-entry manual deletion check: two manual entries on same component; deleting one must preserve the other
const mOne = await callWorker("POST", "/api/stock-entries", adm2Token, {
  component_id: "comp_del_3u",
  quantity: 4,
  reference_number: "MAN-MULTI-1",
  idempotency_key: "man_multi_1",
});
const mTwo = await callWorker("POST", "/api/stock-entries", adm2Token, {
  component_id: "comp_del_3u",
  quantity: 6,
  reference_number: "MAN-MULTI-2",
  idempotency_key: "man_multi_2",
});
assert.equal(mOne.status, 201);
assert.equal(mTwo.status, 201);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 10);

const delMOne = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(mOne.json.id)}`, adm2Token);
assert.equal(delMOne.status, 200);
const mOneTxId = String(mOne.json.id).replace(/^stx:/, "");
const mTwoTxId = String(mTwo.json.id).replace(/^stx:/, "");
assert.equal(db.prepare("SELECT id FROM stock_transactions WHERE id = ?").get(mOneTxId), undefined);
assert.ok(db.prepare("SELECT id FROM stock_transactions WHERE id = ?").get(mTwoTxId), "Second manual entry must remain untouched");
const compAfterMOne = db.prepare("SELECT total_stock, available_stock FROM components WHERE id = 'comp_del_3u'").get();
assert.equal(Number(compAfterMOne.total_stock), 6);
assert.equal(Number(compAfterMOne.available_stock), 6);

const delMTwo = await callWorker("DELETE", `/api/stock-entries/${encodeURIComponent(mTwo.json.id)}`, adm2Token);
assert.equal(delMTwo.status, 200);
assert.equal(Number(db.prepare("SELECT total_stock FROM components WHERE id = 'comp_del_3u'").get().total_stock), 0);

// Large history benchmark (250 entries)
for (let i = 0; i < 250; i++) {
  db.prepare(
    "INSERT INTO stock_transactions (id, component_id, transaction_type, quantity_delta, balance_before, balance_after, unit_cost, reference_type, reference_id, notes, actor_id, actor_name, created_at) VALUES (?, 'comp_del_3u', 'manual_entry', 1, ?, ?, 0, 'manual_stock_entry', ?, '{}', 'prof_adm2', 'Admin Two', ?)",
  ).run(`stx_perf_${i}`, i, i + 1, `MAN-PERF-${i}`, `2026-12-10T10:00:${String(i % 60).padStart(2, "0")}Z`);
}
const tStart = performance.now();
const largeList = await callWorker("GET", "/api/stock-entries?limit=50", adm2Token);
const largeMs = performance.now() - tStart;
assert.equal(largeList.status, 200);
assert.ok(largeList.json.total >= 250);
assert.ok(largeMs < 1000, `Expected <1000ms for 250+ stock entries, got ${largeMs.toFixed(1)}ms`);

console.log(`PASS: 10-scenario stock entry deletion & safe correction verified (250+ entries in ${largeMs.toFixed(1)}ms)`);
