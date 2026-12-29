import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const SIGNING_KEY = "dev-crud-del-key-00000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "crud-del-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "crud-del-kid" });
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
  CREATE TABLE requests (id TEXT PRIMARY KEY, student_id TEXT, component_id TEXT, quantity INTEGER, status TEXT, created_at TEXT);
  CREATE TABLE request_items (id TEXT PRIMARY KEY, request_id TEXT, component_id TEXT, quantity INTEGER);
  CREATE TABLE stock_transactions (id TEXT PRIMARY KEY, component_id TEXT, transaction_type TEXT, quantity_delta INTEGER, balance_before INTEGER, balance_after INTEGER, unit_cost REAL, reference_type TEXT, reference_id TEXT, notes TEXT, actor_id TEXT, actor_name TEXT, created_at TEXT);
  CREATE TABLE purchase_orders (id TEXT PRIMARY KEY, po_number TEXT NOT NULL UNIQUE, supplier_name TEXT NOT NULL, component_id TEXT, component_name TEXT, component_category TEXT, quantity INTEGER NOT NULL, unit_cost REAL DEFAULT 0, total_cost REAL NOT NULL, purchased_by TEXT, purchased_by_name TEXT, status TEXT NOT NULL, purchased_at TEXT NOT NULL, created_at TEXT NOT NULL);
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES
    ('p_adm', 'uid_adm', 'admin@kgkite.ac.in', 'Admin User', 'admin', 1, '2026-01-01', '2026-01-01'),
    ('p_fac', 'uid_fac', 'faculty@kgkite.ac.in', 'Faculty User', 'faculty', 1, '2026-01-01', '2026-01-01'),
    ('p_stu', 'uid_stu', 'student@kgkite.ac.in', 'Student User', 'student', 1, '2026-01-01', '2026-01-01');
  INSERT INTO components (id, name, category, total_stock, available_stock, unit, is_active, created_at, updated_at) VALUES
    ('comp_pre_1', 'Existing Capacitor 100uF', 'Passives', 10, 10, 'pcs', 1, '2026-01-01', '2026-01-01');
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
  RATE_LIMIT_MAX: "1000",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const admTok = makeJwt("uid_adm", "admin@kgkite.ac.in");
const facTok = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const stuTok = makeJwt("uid_stu", "student@kgkite.ac.in");

let ipSeq = 30;
async function callApi(method, path, token, body) {
  ipSeq++;
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "cf-connecting-ip": `203.0.116.${ipSeq}`,
        ...signEdge(method, path.split("?")[0]),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
}

// 1. Commit a 3-item Excel import (1 existing + 2 newly created)
const cRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  filename: "batch_crud.xlsx",
  import_hash: "hash_crud_1",
  idempotency_key: "idem_crud_1",
  rows: [
    { row_number: 1, existing_id: "comp_pre_1", data: { name: "Existing Capacitor 100uF", category: "Passives", total_stock: 5, location: "Rack B" } },
    { row_number: 2, data: { name: "New Temp Sensor DS18B20", category: "Sensors", hsn_code: "9025", total_stock: 4, unit: "pcs", unit_cost: 85, location: "Rack C" } },
    { row_number: 3, data: { name: "New OLED 0.96", category: "Displays", total_stock: 2, unit: "pcs", location: "Rack D" } },
  ],
});
assert.equal(cRes.status, 200);

// 2. Search/filter/sort/paginate Import History & RBAC check
assert.equal((await callApi("GET", "/api/imports/history", stuTok)).status, 403);
const hRes = await callApi("GET", "/api/imports/history?type=excel&search=batch_crud", facTok);
assert.equal(hRes.status, 200);
const hJson = await hRes.json();
assert.equal(hJson.items.length, 1);
const batchId = hJson.items[0].id;
assert.equal(hJson.items[0].import_type_label, "Excel");

// 3. View batch details -> all 3 items with unit_cost, location, action_type
const dRes = await callApi("GET", `/api/imports/history/${batchId}`, facTok);
assert.equal(dRes.status, 200);
const dJson = await dRes.json();
assert.equal(dJson.items.length, 3);
const oledItem = dJson.items.find((i) => i.component_name === "New OLED 0.96");
const dsItem = dJson.items.find((i) => i.component_name === "New Temp Sensor DS18B20");
const preItem = dJson.items.find((i) => i.component_name === "Existing Capacitor 100uF");

// 4. Edit imported item (New OLED 0.96 qty 2 -> 5, update location)
assert.equal((await callApi("PUT", `/api/imports/history/${batchId}/items/${oledItem.id}`, stuTok, { quantity_added: 5 })).status, 403);
const editRes = await callApi("PUT", `/api/imports/history/${batchId}/items/${oledItem.id}`, facTok, {
  component_name: "New OLED 0.96 I2C",
  quantity_added: 5,
  location: "Rack D2",
});
assert.equal(editRes.status, 200);
const oledComp = sqlite.prepare("SELECT name, total_stock, available_stock, location FROM components WHERE id = ?").get(oledItem.component_id);
assert.equal(oledComp.name, "New OLED 0.96 I2C");
assert.equal(Number(oledComp.total_stock), 5);
assert.equal(oledComp.location, "Rack D2");

// 5. Single item deletion (New OLED 0.96 I2C) -> deletes newly created component
const delItemRes = await callApi("DELETE", `/api/imports/history/${batchId}/items/${oledItem.id}`, admTok);
assert.equal(delItemRes.status, 200);
const delItemJson = await delItemRes.json();
assert.equal(delItemJson.stock_reversed, 5);
assert.equal(delItemJson.component_deleted, true);
assert.equal(sqlite.prepare("SELECT * FROM components WHERE id = ?").get(oledItem.component_id), undefined);

// Duplicate single item delete is idempotent
const dupDelItemRes = await callApi("DELETE", `/api/imports/history/${batchId}/items/${oledItem.id}`, admTok);
assert.equal(dupDelItemRes.status, 200);
assert.equal((await dupDelItemRes.json()).already_deleted, true);

// 6. Dependent transaction blocks batch deletion (borrow request on dsItem.component_id)
sqlite.prepare("INSERT INTO requests (id, student_id, component_id, quantity, status, created_at) VALUES ('req_dep_1', 'p_stu', ?, 1, 'approved', '2026-02-01')").run(dsItem.component_id);
const blockedDelRes = await callApi("DELETE", `/api/imports/history/${batchId}`, admTok);
assert.equal(blockedDelRes.status, 409);
const blockedJson = await blockedDelRes.json();
assert.equal(blockedJson.code, "UNSAFE_TO_DELETE_DEPENDENT_TRANSACTIONS");
assert.equal(blockedJson.can_archive, true);
// Existing Capacitor 100uF stock must remain untouched (15) when batch deletion is blocked!
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_pre_1'").get().total_stock), 15);

// 7. Safe Archive alternative succeeds without deleting components
const archRes = await callApi("POST", `/api/imports/history/${batchId}/archive`, facTok);
assert.equal(archRes.status, 200);
assert.equal((await archRes.json()).status, "archived");

// 8. Clean batch deletion (no dependent transactions) reverses existing component stock & deletes new component
const c2Res = await callApi("POST", "/api/imports/components/commit", facTok, {
  filename: "clean_del.csv",
  import_hash: "hash_clean_del",
  idempotency_key: "idem_clean_del",
  rows: [
    { row_number: 1, existing_id: "comp_pre_1", data: { name: "Existing Capacitor 100uF", category: "Passives", total_stock: 3 } },
    { row_number: 2, data: { name: "Temp Clean Part", category: "Passives", total_stock: 7 } },
  ],
});
assert.equal(c2Res.status, 200);
const h2Json = await (await callApi("GET", "/api/imports/history?search=clean_del", facTok)).json();
const cleanBatchId = h2Json.items[0].id;
const d2Json = await (await callApi("GET", `/api/imports/history/${cleanBatchId}`, facTok)).json();
const tempCleanCompId = d2Json.items.find((i) => i.component_name === "Temp Clean Part").component_id;
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_pre_1'").get().total_stock), 18);

const cleanDelRes = await callApi("DELETE", `/api/imports/history/${cleanBatchId}`, admTok);
assert.equal(cleanDelRes.status, 200);
const cleanDelJson = await cleanDelRes.json();
assert.equal(cleanDelJson.stock_reversed, 10);
// Existing component preserved with restored stock (18 - 3 = 15), newly created component deleted!
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_pre_1'").get().total_stock), 15);
assert.equal(sqlite.prepare("SELECT * FROM components WHERE id = ?").get(tempCleanCompId), undefined);

// Duplicate batch delete is idempotent (no double stock reversal!)
const dupCleanDel = await callApi("DELETE", `/api/imports/history/${cleanBatchId}`, admTok);
assert.equal(dupCleanDel.status, 200);
assert.equal((await dupCleanDel.json()).already_deleted, true);
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_pre_1'").get().total_stock), 15);

// 8. Re-importing the exact same CSV/Excel file hash after deletion MUST succeed (while active duplicate still returns 409)
clearRateLimitBucketsForTests();
const reimportHash = "sha256_reimport_after_delete_test_001";
const firstHashImport = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "reimport_test.csv",
  import_hash: reimportHash,
  idempotency_key: "reimport_idem_1",
  rows: [
    { row_number: 1, data: { name: "Reimport Sensor X", category: "Sensors", total_stock: 4 } },
  ],
});
assert.equal(firstHashImport.status, 200);

// Active duplicate import with same import_hash must still be blocked with 409
const blockedDupImport = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "reimport_test.csv",
  import_hash: reimportHash,
  idempotency_key: "reimport_idem_2",
  rows: [
    { row_number: 1, data: { name: "Reimport Sensor X", category: "Sensors", total_stock: 4 } },
  ],
});
assert.equal(blockedDupImport.status, 409);

const reimportHist = await (await callApi("GET", "/api/imports/history?search=reimport_test", admTok)).json();
const reimportBatchId = reimportHist.items[0].id;
assert.ok(reimportBatchId);

// Permanent delete on an ACTIVE record must be rejected (400)
const permActiveFail = await callApi("DELETE", `/api/imports/history/${reimportBatchId}?permanent=true`, admTok);
assert.equal(permActiveFail.status, 400);

// Soft-delete the import batch first
const softDelReimport = await callApi("DELETE", `/api/imports/history/${reimportBatchId}`, admTok);
assert.equal(softDelReimport.status, 200);

// Stock Entry History must not show the deleted import
const seAfterSoftDel = await (await callApi("GET", "/api/stock-entries?limit=50", admTok)).json();
assert.equal(
  seAfterSoftDel.items.some((e) => e.entry_type === "import" && e.import_filename === "reimport_test.csv"),
  false,
);

// Student cannot permanently delete a deleted import record (403); Faculty has parity with Admin
const permStuFail = await callApi("DELETE", `/api/imports/history/${reimportBatchId}?permanent=true`, stuTok);
assert.equal(permStuFail.status, 403);

// Admin permanently deletes the Deleted import record
const permAdmOk = await callApi("DELETE", `/api/imports/history/${reimportBatchId}?permanent=true`, admTok);
assert.equal(permAdmOk.status, 200);
assert.equal((await permAdmOk.json()).permanently_deleted, true);

// Permanently deleted record must no longer appear in Import Audit History
const histAfterPerm = await (await callApi("GET", "/api/imports/history?search=reimport_test", admTok)).json();
assert.equal(histAfterPerm.items.length, 0);

// Accountability audit log for permanent deletion is preserved
const permAuditRow = sqlite.prepare("SELECT action FROM audit_logs WHERE action = 'import.batch.permanent_delete' AND entity_id = ?").get(reimportBatchId);
assert.ok(permAuditRow);

// Unrelated existing component remains untouched
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_pre_1'").get().total_stock), 15);

// Re-uploading the exact same file hash now succeeds and creates 1 valid stock transaction
const secondHashImport = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "reimport_test.csv",
  import_hash: reimportHash,
  idempotency_key: "reimport_idem_3",
  rows: [
    { row_number: 1, data: { name: "Reimport Sensor X", category: "Sensors", total_stock: 4 } },
  ],
});
assert.equal(secondHashImport.status, 200);
const secondHashImportJson = await secondHashImport.json();
const seAfterReimport = await (await callApi("GET", "/api/stock-entries?limit=50", admTok)).json();
const matchingReimports = seAfterReimport.items.filter((e) => e.entry_type === "import" && e.import_filename === "reimport_test.csv");
assert.equal(matchingReimports.length, 1);
assert.equal(matchingReimports[0].total_quantity, 4);

// 9. Active duplicate file: analyze returns previous_import, commit without confirm returns 409,
//    commit WITH confirm_duplicate_reimport: true succeeds once and idempotency prevents double-add
clearRateLimitBucketsForTests();
const analyzeDupRes = await callApi("POST", "/api/imports/components/analyze", admTok, {
  filename: "reimport_test.csv",
  import_hash: reimportHash,
  headers: ["Component Name", "Category", "Total Stock"],
  rows: [["Reimport Sensor X", "Sensors", "4"]],
});
assert.equal(analyzeDupRes.status, 200);
const analyzeDupJson = await analyzeDupRes.json();
assert.ok(analyzeDupJson.previous_import, "Analyze must surface previous_import for active duplicate file");
assert.equal(analyzeDupJson.previous_import.stock_units_added, 4);

const unconfirmedDup = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "reimport_test.csv",
  import_hash: reimportHash,
  idempotency_key: "reimport_idem_4_unconfirmed",
  rows: [
    { row_number: 1, data: { name: "Reimport Sensor X", category: "Sensors", total_stock: 4 } },
  ],
});
assert.equal(unconfirmedDup.status, 409);

const confirmedDup = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "reimport_test.csv",
  import_hash: reimportHash,
  idempotency_key: "reimport_idem_4_confirmed",
  confirm_duplicate_reimport: true,
  rows: [
    { row_number: 1, data: { name: "Reimport Sensor X", category: "Sensors", total_stock: 4 } },
  ],
});
assert.equal(confirmedDup.status, 200);
const confirmedDupJson = await confirmedDup.json();
assert.notEqual(confirmedDupJson.job_id, secondHashImportJson.job_id);
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE name = 'Reimport Sensor X'").get().total_stock), 8);

// Rapid repeated click with same idempotency_key must not double-add stock
const repeatClick = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "reimport_test.csv",
  import_hash: reimportHash,
  idempotency_key: "reimport_idem_4_confirmed",
  confirm_duplicate_reimport: true,
  rows: [
    { row_number: 1, data: { name: "Reimport Sensor X", category: "Sensors", total_stock: 4 } },
  ],
});
assert.equal(repeatClick.status, 200);
assert.equal((await repeatClick.json()).already_committed, true);
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE name = 'Reimport Sensor X'").get().total_stock), 8);

// 10. 99-component batch deletion (including repeated component updates) must complete fast without N+1 timeout,
//     reverse exact stock quantities, preserve unrelated stock, and handle concurrent duplicate delete safely.
clearRateLimitBucketsForTests();
const bulk99Rows = Array.from({ length: 99 }, (_, idx) => ({
  row_number: idx + 1,
  data: {
    name: idx === 98 ? "Existing Resistor 10K" : `Bulk99 DeletePart ${idx + 1}`,
    category: "Passives",
    total_stock: 5,
    location: "Cab Z",
  },
}));
// Ensure Existing Resistor 10K exists with stock 20 before the 99-row import
sqlite.prepare(
  "INSERT OR IGNORE INTO components (id, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES ('comp_res_99', 'Existing Resistor 10K', 'Passives', 20, 20, 'Cab Z', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
).run();
const beforeRes99Stock = Number(sqlite.prepare("SELECT total_stock FROM components WHERE name = 'Existing Resistor 10K'").get().total_stock);

const commit99Res = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "bulk_99_delete_test.csv",
  import_hash: "sha256_bulk_99_delete_test_001",
  idempotency_key: "bulk_99_delete_idem_1",
  rows: bulk99Rows,
});
assert.equal(commit99Res.status, 200);
assert.equal(
  Number(sqlite.prepare("SELECT total_stock FROM components WHERE name = 'Existing Resistor 10K'").get().total_stock),
  beforeRes99Stock + 5,
);

const hist99 = await (await callApi("GET", "/api/imports/history?search=bulk_99_delete_test", admTok)).json();
const batch99Id = hist99.items[0]?.id;
assert.ok(batch99Id);

const t0 = Date.now();
const [del99First, del99Concurrent] = await Promise.all([
  callApi("DELETE", `/api/imports/history/${batch99Id}`, admTok),
  callApi("DELETE", `/api/imports/history/${batch99Id}`, admTok),
]);
const del99Ms = Date.now() - t0;
assert.equal(del99First.status, 200);
assert.equal(del99Concurrent.status, 200);
const del99FirstJson = await del99First.json();
const del99ConcJson = await del99Concurrent.json();
const del99Results = [del99FirstJson, del99ConcJson];
const winner = del99Results.find((r) => r.deleted === true && !r.already_deleted);
const loser = del99Results.find((r) => r.already_deleted === true);
assert.ok(winner, "Exactly one concurrent delete must succeed as the primary delete");
assert.ok(loser, "Exactly one concurrent delete must see already_deleted=true");
assert.equal(winner.stock_reversed, 99 * 5);
assert.equal(loser.stock_reversed, 0);
assert.ok(del99Ms < 5000, `99-item batch delete took too long: ${del99Ms}ms`);

// Pre-existing component stock must be restored to exact pre-import stock (not deleted or negative)
assert.equal(
  Number(sqlite.prepare("SELECT total_stock FROM components WHERE name = 'Existing Resistor 10K'").get().total_stock),
  beforeRes99Stock,
);
// Newly created components in the 99-item batch must be removed cleanly
assert.equal(
  Number(sqlite.prepare("SELECT COUNT(*) as cnt FROM components WHERE name LIKE 'Bulk99 DeletePart %'").get().cnt),
  0,
);

// 11. Dependency-aware shared component preservation:
//     A newly created component referenced by another PO, another import batch, or stock_transactions
//     must NOT block batch deletion; it must be preserved with its other contributions intact while only
//     the selected batch's stock contribution is reversed.
clearRateLimitBucketsForTests();
const sharedBatchCommit = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "shared_dep_batch.csv",
  import_hash: "sha256_shared_dep_batch_001",
  idempotency_key: "shared_dep_batch_idem_1",
  rows: [
    { row_number: 1, data: { name: "Cable For Arduino UNO/MEGA (USB A to B) - 50 cm", category: "Cables", total_stock: 10 } },
    { row_number: 2, data: { name: "Shared Import Part Y", category: "Passives", total_stock: 8 } },
    { row_number: 3, data: { name: "Shared Stx Part Z", category: "Passives", total_stock: 6 } },
    { row_number: 4, data: { name: "Exclusive Temp Part W", category: "Passives", total_stock: 4 } },
  ],
});
assert.equal(sharedBatchCommit.status, 200);

const sharedHist = await (await callApi("GET", "/api/imports/history?search=shared_dep_batch", admTok)).json();
const sharedBatchId = sharedHist.items[0]?.id;
assert.ok(sharedBatchId);
const sharedDetail = await (await callApi("GET", `/api/imports/history/${sharedBatchId}`, admTok)).json();
const cableCompId = sharedDetail.items.find((i) => i.component_name.includes("Cable For Arduino"))?.component_id;
const partYCompId = sharedDetail.items.find((i) => i.component_name === "Shared Import Part Y")?.component_id;
const partZCompId = sharedDetail.items.find((i) => i.component_name === "Shared Stx Part Z")?.component_id;
const partWCompId = sharedDetail.items.find((i) => i.component_name === "Exclusive Temp Part W")?.component_id;
assert.ok(cableCompId && partYCompId && partZCompId && partWCompId);

// 11a. Another Purchase Order references Cable (+5 units -> total 15)
const otherPoRes = await callApi("POST", "/api/purchases/import/confirm", admTok, {
  idempotency_key: "shared_cable_po_idem",
  metadata: { supplier_name: "OtherVendor", po_number: "PO-SHARED-CABLE", invoice_number: "INV-SC-1", calculated_grand_total: 250 },
  line_items: [{ component_id: cableCompId, name: "Cable For Arduino UNO/MEGA (USB A to B) - 50 cm", quantity: 5, unit_price: 50 }],
});
assert.equal(otherPoRes.status, 200);

// 11b. Another Import Batch references Shared Import Part Y (+3 units -> total 11)
const otherImpRes = await callApi("POST", "/api/imports/components/commit", admTok, {
  filename: "other_shared_imp.csv",
  import_hash: "sha256_other_shared_imp_001",
  idempotency_key: "other_shared_imp_idem",
  rows: [{ row_number: 1, existing_id: partYCompId, data: { name: "Shared Import Part Y", category: "Passives", total_stock: 3 } }],
});
assert.equal(otherImpRes.status, 200);

// 11c. Manual stock_transaction references Shared Stx Part Z (+2 units -> total 8)
const otherStxRes = await callApi("POST", "/api/stock-entries", admTok, {
  component_id: partZCompId,
  quantity: 2,
  reference_number: "MAN-SHARED-Z",
  idempotency_key: "man_shared_z_idem",
});
assert.equal(otherStxRes.status, 201);

// Preview must report can_delete: true, 3 shared components retained, 1 exclusive component eligible for removal
const previewRes = await callApi("GET", `/api/imports/history/${sharedBatchId}/delete-preview`, admTok);
assert.equal(previewRes.status, 200);
const previewJson = await previewRes.json();
assert.equal(previewJson.can_delete, true);
assert.equal(previewJson.total_components, 4);
assert.equal(previewJson.stock_to_reverse, 28);
assert.equal(previewJson.shared_components.length, 3);
assert.equal(previewJson.exclusive_components_count, 1);

// Batch deletion must SUCCEED (200), preserving all 3 shared components with their exact non-batch stock!
const delSharedRes = await callApi("DELETE", `/api/imports/history/${sharedBatchId}`, admTok);
assert.equal(delSharedRes.status, 200);
const delSharedJson = await delSharedRes.json();
assert.equal(delSharedJson.deleted, true);
assert.equal(delSharedJson.stock_reversed, 28);
assert.equal(delSharedJson.components_deleted, 1);
assert.equal(delSharedJson.shared_components_preserved, 3);

// Verify exact remaining stock on shared components and removal of exclusive component W
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = ?").get(cableCompId).total_stock), 5);
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = ?").get(partYCompId).total_stock), 3);
assert.equal(Number(sqlite.prepare("SELECT total_stock FROM components WHERE id = ?").get(partZCompId).total_stock), 2);
assert.equal(sqlite.prepare("SELECT * FROM components WHERE id = ?").get(partWCompId), undefined);

console.log("ALL IMPORT CRUD, SAFE STOCK-REVERSAL DELETION, BLOCKER, ARCHIVE, IDEMPOTENCY & RBAC TESTS PASSED");
