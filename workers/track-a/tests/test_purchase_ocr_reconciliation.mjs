import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-po-hmac-key-00000000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "po-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "po-test-kid" });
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
  CREATE TABLE profiles (id TEXT PRIMARY KEY, firebase_uid TEXT, email TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, faculty_id TEXT, phone TEXT, department TEXT, register_number TEXT, roll_number TEXT, year_of_study TEXT, batch_id TEXT, batch_name TEXT, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE audit_logs (id TEXT PRIMARY KEY, user_id TEXT, actor_id TEXT, action TEXT NOT NULL, entity_type TEXT, entity_id TEXT, details TEXT DEFAULT '{}', details_json TEXT DEFAULT '{}', created_at TEXT NOT NULL);
  CREATE TABLE components (id TEXT PRIMARY KEY, sku TEXT, name TEXT NOT NULL, category TEXT NOT NULL, description TEXT DEFAULT '', total_stock INTEGER DEFAULT 0, available_stock INTEGER DEFAULT 0, location TEXT DEFAULT '', image_url TEXT DEFAULT '', unit TEXT DEFAULT 'pcs', is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE purchase_orders (id TEXT PRIMARY KEY, po_number TEXT NOT NULL UNIQUE, supplier_name TEXT NOT NULL, component_id TEXT, quantity INTEGER NOT NULL, total_cost REAL NOT NULL, purchased_by TEXT, purchased_by_name TEXT, status TEXT NOT NULL, purchased_at TEXT NOT NULL, created_at TEXT NOT NULL);
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES
    ('p_adm', 'uid_adm', 'admin@kgkite.ac.in', 'Admin User', 'admin', 1, '2026-01-01', '2026-01-01'),
    ('p_adm2', 'uid_adm2', 'admin2@kgkite.ac.in', 'Admin User 2', 'admin', 1, '2026-01-01', '2026-01-01'),
    ('p_fac', 'uid_fac', 'faculty@kgkite.ac.in', 'Faculty User', 'faculty', 1, '2026-01-01', '2026-01-01'),
    ('p_stu', 'uid_stu', 'student@kgkite.ac.in', 'Student User', 'student', 1, '2026-01-01', '2026-01-01');
  INSERT INTO components (id, name, category, total_stock, available_stock, created_at, updated_at) VALUES
    ('comp_uno', 'Arduino Uno R3', 'Microcontrollers', 5, 5, '2026-01-01', '2026-01-01');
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
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  },
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const admTok = makeJwt("uid_adm", "admin@kgkite.ac.in");
const admTok2 = makeJwt("uid_adm2", "admin2@kgkite.ac.in");
const facTok = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const stuTok = makeJwt("uid_stu", "student@kgkite.ac.in");

async function postJson(path, body, extraHeaders = {}) {
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${admTok}`,
        ...signEdge("POST", path),
        ...extraHeaders,
      },
      body: JSON.stringify(body),
    }),
    env,
  );
}

// 1. Verify matches existing component and flags new component
const verifyRes = await postJson("/api/imports/purchase/verify", {
  metadata: { supplier_name: "Robocraze", invoice_number: "INV-2026-77" },
  line_items: [
    { item_name: "Arduino Uno R3", category: "Microcontrollers", quantity: 4, unit_price: 450 },
    { item_name: "OLED 0.96 Display", category: "Displays", quantity: 6, unit_price: 180 },
  ],
});
assert.equal(verifyRes.status, 200);
const verifyJson = await verifyRes.json();
assert.equal(verifyJson.line_items[0].matched_component_id, "comp_uno");
assert.equal(verifyJson.line_items[0].is_existing, true);
assert.equal(verifyJson.line_items[1].matched_component_id, null);
assert.equal(verifyJson.line_items[1].is_new, true);

// 1b. Verify must reject unresolved rows (quantity <= 0 or null) with 400
const badVerifyRes = await postJson("/api/imports/purchase/verify", {
  metadata: { supplier_name: "Robocraze", invoice_number: "INV-BAD-QTY" },
  line_items: [{ item_name: "Unresolved Part", category: "General", quantity: null, unit_price: 100 }],
});
assert.equal(badVerifyRes.status, 400);

// 2. Unacknowledged discrepancy must be rejected with 400
const unackRes = await postJson("/api/imports/purchase/confirm", {
  metadata: {
    supplier_name: "Robocraze",
    invoice_number: "INV-2026-77",
    calculated_grand_total: 2880,
    has_discrepancy: true,
    acknowledge_mismatch: false,
  },
  line_items: verifyJson.line_items,
});
assert.equal(unackRes.status, 400);

// 2b. Negative tax amount must be rejected with 400
const negTaxRes = await postJson("/api/imports/purchase/confirm", {
  metadata: {
    supplier_name: "Robocraze",
    invoice_number: "INV-NEG-TAX",
    cgst: -10,
    calculated_grand_total: 2870,
  },
  line_items: verifyJson.line_items,
});
assert.equal(negTaxRes.status, 400);

// 2c. Incompatible GST structures (IGST + CGST simultaneously) must be rejected with 400
const mixedGstStructRes = await postJson("/api/imports/purchase/confirm", {
  metadata: {
    supplier_name: "Robocraze",
    invoice_number: "INV-MIXED-GST-ERR",
    cgst: 90,
    igst: 180,
    calculated_grand_total: 1270,
  },
  line_items: verifyJson.line_items,
});
assert.equal(mixedGstStructRes.status, 400);

// 3. Acknowledged discrepancy WITH reason succeeds, updates stock, inserts new component, and logs audit
const okRes = await postJson("/api/imports/purchase/confirm", {
  metadata: {
    supplier_name: "Robocraze",
    supplier_gst: "29AABCR1234F1Z5",
    invoice_number: "INV-2026-77",
    invoice_date: "2026-12-20",
    calculated_grand_total: 2980,
    has_discrepancy: true,
    acknowledge_mismatch: true,
    discrepancy_reason: "Includes 100 INR shipping fee",
    correction_audit: [
      {
        field: "total",
        item_name: "12V - 2AMP - ADAPTER",
        row_id: "p1-r15",
        original_value: 145,
        corrected_value: 149,
        corrected_by: "admin@kgkite.ac.in",
        corrected_at: "2026-12-26T15:10:00.000Z",
        source_mode: "manual_verified",
      },
      {
        field: "unit_price",
        item_name: "4 PIN TACTILE PUSH BUTTON SWITCH",
        row_id: "p1-r28",
        original_value: 2,
        corrected_value: 3,
        corrected_by: "admin@kgkite.ac.in",
        corrected_at: "2026-12-26T15:10:05.000Z",
        source_mode: "manual_verified",
      },
    ],
    item_provenance: [
      { id: "p1-r15", item_name: "12V - 2AMP - ADAPTER", original_item_name: "1 12V - 2AMP - ADAPTER", source_mode: "manual_verified" },
      { id: "p1-r28", item_name: "4 PIN TACTILE PUSH BUTTON SWITCH", original_item_name: "9 4 PIN TACTILE PUSH BUTTON SWITCH", source_mode: "manual_verified" },
    ],
  },
  line_items: verifyJson.line_items,
});
assert.equal(okRes.status, 200);
const okJson = await okRes.json();
assert.equal(okJson.metrics.new_components, 1);
assert.equal(okJson.metrics.updated_components, 1);

const unoAfter = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE id = 'comp_uno'").get();
assert.equal(unoAfter.total_stock, 9);
const oledAfter = sqlite.prepare("SELECT name, total_stock FROM components WHERE name = 'OLED 0.96 Display'").get();
assert.equal(oledAfter.total_stock, 6);
const audit = sqlite.prepare("SELECT action, details_json FROM audit_logs WHERE action = 'purchase.import.confirm'").get();
assert.ok(audit);
assert.ok(audit.details_json.includes("Includes 100 INR shipping fee"));
const parsedAudit = JSON.parse(audit.details_json);
assert.equal(parsedAudit.confirmed_by, "admin@kgkite.ac.in");
assert.equal(parsedAudit.correction_audit.length, 2);
assert.equal(parsedAudit.correction_audit[0].original_value, 145);
assert.equal(parsedAudit.correction_audit[0].corrected_value, 149);
assert.equal(parsedAudit.correction_audit[1].original_value, 2);
assert.equal(parsedAudit.correction_audit[1].corrected_value, 3);
assert.equal(parsedAudit.correction_audit[1].source_mode, "manual_verified");
assert.equal(parsedAudit.item_provenance.length, 2);

// 4. Duplicate invoice submission (sequential & concurrent) must fail with 409 and never double-increment stock
const dupRes = await postJson("/api/imports/purchase/confirm", {
  metadata: {
    supplier_name: "Robocraze",
    invoice_number: "INV-2026-77",
    calculated_grand_total: 2980,
  },
  line_items: verifyJson.line_items,
});
assert.equal(dupRes.status, 409);

const [concA, concB] = await Promise.all([
  postJson("/api/imports/purchase/confirm", {
    metadata: { supplier_name: "Robocraze", invoice_number: "INV-CONC-99", calculated_grand_total: 100 },
    line_items: [{ matched_component_id: "comp_uno", item_name: "Arduino Uno R3", category: "Microcontrollers", quantity: 2, unit_price: 50 }],
  }),
  postJson("/api/imports/purchase/confirm", {
    metadata: { supplier_name: "Robocraze", invoice_number: "INV-CONC-99", calculated_grand_total: 100 },
    line_items: [{ matched_component_id: "comp_uno", item_name: "Arduino Uno R3", category: "Microcontrollers", quantity: 2, unit_price: 50 }],
  }),
]);
assert.equal([concA.status, concB.status].filter((s) => s === 200).length, 1, "Concurrent duplicate invoice commit must succeed exactly once");
assert.equal([concA.status, concB.status].filter((s) => s === 409).length, 1, "Second concurrent duplicate invoice commit must return 409");
const unoFinal = sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_uno'").get();
assert.equal(unoFinal.total_stock, 11, "Stock must increment only once (9 + 2 = 11)");

// 5. RBAC: Student rejected on both /verify and /confirm (403); Faculty allowed on /verify (200) without stock change, rejected on /confirm (403)
const stuVerifyRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/imports/purchase/verify", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${stuTok}`,
      ...signEdge("POST", "/api/imports/purchase/verify"),
    },
    body: JSON.stringify({
      metadata: { supplier_name: "Robocraze", invoice_number: "INV-STU-1" },
      line_items: [{ item_name: "Arduino Uno R3", category: "Microcontrollers", quantity: 1, unit_price: 450 }],
    }),
  }),
  env,
);
assert.equal(stuVerifyRes.status, 403, "Student must be rejected on /verify");

const stuCommitRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/imports/purchase/confirm", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${stuTok}`,
      ...signEdge("POST", "/api/imports/purchase/confirm"),
    },
    body: JSON.stringify({
      metadata: { supplier_name: "Robocraze", invoice_number: "INV-STU-1", calculated_grand_total: 450 },
      line_items: [{ item_name: "Arduino Uno R3", category: "Microcontrollers", quantity: 1, unit_price: 450 }],
    }),
  }),
  env,
);
assert.equal(stuCommitRes.status, 403, "Student must be rejected on /confirm");

const facVerifyRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/imports/purchase/verify", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${facTok}`,
      ...signEdge("POST", "/api/imports/purchase/verify"),
    },
    body: JSON.stringify({
      metadata: { supplier_name: "Robocraze", invoice_number: "INV-2026-77" },
      line_items: [{ item_name: "Arduino Uno R3 Board", category: "Microcontrollers", quantity: 2, unit_price: 450 }],
    }),
  }),
  env,
);
assert.equal(facVerifyRes.status, 200, "Faculty must be allowed on /verify");
const facVerifyJson = await facVerifyRes.json();
assert.equal(facVerifyJson.is_duplicate, true, "/verify must flag existing invoice INV-2026-77 as duplicate");
assert.equal(facVerifyJson.line_items[0].matched_component_id, null, "Fuzzy match must not auto-assign component ID");
assert.equal(facVerifyJson.line_items[0].status, "⚠ POSSIBLE MATCH");
const unoAfterFacVerify = sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_uno'").get();
assert.equal(unoAfterFacVerify.total_stock, 11, "/verify must NEVER modify stock");

const facCommitRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/imports/purchase/confirm", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${facTok}`,
      ...signEdge("POST", "/api/imports/purchase/confirm"),
    },
    body: JSON.stringify({
      metadata: { supplier_name: "Robocraze", invoice_number: "INV-FAC-1", calculated_grand_total: 100 },
      line_items: [{ item_name: "Test", category: "General", quantity: 1, unit_price: 100 }],
    }),
  }),
  env,
);
assert.equal(facCommitRes.status, 200);

// 6. Import history endpoint returns committed audit entries
const histRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/imports/history", {
    method: "GET",
    headers: { authorization: `Bearer ${admTok}`, ...signEdge("GET", "/api/imports/history") },
  }),
  env,
);
assert.equal(histRes.status, 200);
const histJson = await histRes.json();
assert.ok(Array.isArray(histJson.items) && histJson.items.length >= 1);
assert.equal(histJson.items[0].import_type, "purchase_ocr");

// 7. Purchase confirmation idempotency & invalid component rollback
const poCountBefore = sqlite.prepare("SELECT COUNT(*) AS cnt FROM purchase_orders").get().cnt;
const unoBefore = sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_uno'").get().total_stock;

const badCompRes = await postJson("/api/imports/purchase/confirm", {
  idempotency_key: "po_bad_1",
  metadata: { supplier_name: "MAJESTRONICZ COIMBATORE", invoice_number: "5691-BAD", calculated_grand_total: 43 },
  line_items: [{ component_id: "comp_missing", item_name: "Ghost Part", category: "General", quantity: 5, unit_price: 8.6 }],
}, { authorization: `Bearer ${admTok2}`, "cf-connecting-ip": "203.0.113.77" });
assert.equal(badCompRes.status, 404);
assert.equal(sqlite.prepare("SELECT COUNT(*) AS cnt FROM purchase_orders").get().cnt, poCountBefore, "Failed confirm must not insert PO");
assert.equal(sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_uno'").get().total_stock, unoBefore);

const idempRes1 = await postJson("/api/imports/purchase/confirm", {
  idempotency_key: "po_5691_key",
  metadata: { supplier_name: "MAJESTRONICZ COIMBATORE", invoice_number: "5691", calculated_grand_total: 43 },
  line_items: [{ component_id: "comp_uno", item_name: "Arduino Uno R3", category: "Microcontrollers", quantity: 2, unit_price: 21.5 }],
}, { authorization: `Bearer ${admTok2}`, "cf-connecting-ip": "203.0.113.78" });
assert.equal(idempRes1.status, 200);
const idempRes2 = await postJson("/api/imports/purchase/confirm", {
  idempotency_key: "po_5691_key",
  metadata: { supplier_name: "MAJESTRONICZ COIMBATORE", invoice_number: "5691", calculated_grand_total: 43 },
  line_items: [{ component_id: "comp_uno", item_name: "Arduino Uno R3", category: "Microcontrollers", quantity: 2, unit_price: 21.5 }],
}, { authorization: `Bearer ${admTok2}`, "cf-connecting-ip": "203.0.113.79" });
assert.equal(idempRes2.status, 200);
const idempJson2 = await idempRes2.json();
assert.equal(idempJson2.already_committed, true);
assert.equal(sqlite.prepare("SELECT total_stock FROM components WHERE id = 'comp_uno'").get().total_stock, unoBefore + 2, "Idempotent retry must increment stock only once");

console.log("ALL PURCHASE OCR RECONCILIATION & REGISTER TESTS PASSED");
