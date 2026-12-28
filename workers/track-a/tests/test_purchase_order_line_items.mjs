import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-poi-hmac-key-0000000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "poi-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "poi-test-kid" });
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

let ipSeq = 10;
async function callApi(method, path, token, body) {
  ipSeq++;
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "cf-connecting-ip": `203.0.114.${ipSeq}`,
        ...signEdge(method, path.split("?")[0]),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
}

// 1. PO with 1 component
const po1Res = await callApi("POST", "/api/imports/purchase/confirm", admTok, {
  idempotency_key: "key_po1",
  metadata: { supplier_name: "Robocraze", invoice_number: "PO-SINGLE-1", calculated_grand_total: 450 },
  line_items: [{ item_name: "Arduino Uno", category: "Microcontrollers", hsn_code: "8542", quantity: 1, unit: "pcs", unit_price: 450, total: 450 }],
});
assert.equal(po1Res.status, 200);
const po1Json = await po1Res.json();

// 2. PO with 10 components (MZCBE26-27/3598: 54 units, ₹1,676.00)
const tenItems = [
  { item_name: "12V - 2AMP - ADAPTER", category: "Power", quantity: 1, unit: "pcs", unit_price: 149, total: 149 },
  { item_name: "M-F JUMPER", category: "Connectors", quantity: 40, unit: "pcs", unit_price: 1.5, total: 60 },
  { item_name: "NRF 24L01 MODULE WITH ANTENNA", category: "Communication", quantity: 2, unit: "pcs", unit_price: 199, total: 398 },
  { item_name: "ESP32 WROOM - WIFI MODULE (38 PIN) TYPE C", category: "Microcontrollers", quantity: 1, unit: "pcs", unit_price: 425, total: 425 },
  { item_name: "ESP32 WROOM - WIFI MODULE (30 PIN)", category: "Microcontrollers", quantity: 1, unit: "pcs", unit_price: 375, total: 375 },
  { item_name: "PIR MOTION SENSOR", category: "Sensors", quantity: 1, unit: "pcs", unit_price: 79, total: 79 },
  { item_name: "DHT22 - TEMPERATURE & HUMIDITY SENSOR MODULE", category: "Sensors", quantity: 1, unit: "pcs", unit_price: 150, total: 150 },
  { item_name: "18650 - 1 CELL HOLDER BIG", category: "Power", quantity: 1, unit: "pcs", unit_price: 16, total: 16 },
  { item_name: "4 PIN TACTILE PUSH BUTTON SWITCH", category: "Switches", quantity: 3, unit: "pcs", unit_price: 3, total: 9 },
  { item_name: "RGB LED (4 TERMINAL)", category: "Displays", quantity: 3, unit: "pcs", unit_price: 5, total: 15 },
];
const po10Res = await callApi("POST", "/api/imports/purchase/confirm", admTok, {
  idempotency_key: "key_po10",
  metadata: { supplier_name: "MAJESTRONICZ COIMBATORE", invoice_number: "MZCBE26-27/3598", calculated_grand_total: 1676 },
  line_items: tenItems,
});
assert.equal(po10Res.status, 200);
const po10Json = await po10Res.json();

// 3. PO with 50 components
const fiftyItems = Array.from({ length: 50 }, (_, i) => ({
  item_name: `Bulk Part ${i + 1}`,
  category: "Passives",
  hsn_code: "8533",
  quantity: 2,
  unit: "pcs",
  unit_price: 10,
  total: 20,
}));
const po50Res = await callApi("POST", "/api/imports/purchase/confirm", admTok, {
  idempotency_key: "key_po50",
  metadata: { supplier_name: "Bulk Vendor", invoice_number: "PO-FIFTY-50", calculated_grand_total: 1000 },
  line_items: fiftyItems,
});
assert.equal(po50Res.status, 200);
const po50Json = await po50Res.json();

// 4. GET /api/purchase-orders returns complete line_items for all POs (1, 10, 50)
const listRes = await callApi("GET", "/api/purchase-orders?page=1&limit=10", admTok);
assert.equal(listRes.status, 200);
const listJson = await listRes.json();
const po10Listed = listJson.items.find((p) => p.po_number === "MZCBE26-27/3598");
const po50Listed = listJson.items.find((p) => p.po_number === "PO-FIFTY-50");
assert.equal(po10Listed.line_items.length, 10, "MZCBE26-27/3598 must return all 10 line items");
assert.equal(po10Listed.quantity, 54);
assert.equal(po10Listed.total_cost, 1676);
assert.equal(po50Listed.line_items.length, 50, "PO-FIFTY-50 must return all 50 line items");

// GET /api/purchase-orders/:id
const detailRes = await callApi("GET", `/api/purchase-orders/${po10Json.po_id}`, admTok);
assert.equal(detailRes.status, 200);
const detailJson = await detailRes.json();
assert.equal(detailJson.line_items.length, 10);

// 5. RBAC: Student -> 403 on PUT & DELETE /api/purchase-orders/:id (Faculty shares Admin parity)
assert.equal((await callApi("PUT", `/api/purchase-orders/${po10Json.po_id}`, stuTok, { supplier_name: "Hack" })).status, 403);
assert.equal((await callApi("DELETE", `/api/purchase-orders/${po10Json.po_id}`, stuTok)).status, 403);

// 6. Edit 1 component's quantity (+2 on M-F JUMPER: 40 -> 42) and unit_price on another (without changing its stock)
const jumperLine = detailJson.line_items.find((l) => l.component_name === "M-F JUMPER");
const adapterLine = detailJson.line_items.find((l) => l.component_name === "12V - 2AMP - ADAPTER");
const jumperBefore = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(jumperLine.component_id);
const adapterBefore = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(adapterLine.component_id);

const editRes = await callApi("PUT", `/api/purchase-orders/${po10Json.po_id}`, admTok, {
  po_number: "MZCBE26-27/3598",
  supplier_name: "MAJESTRONICZ COIMBATORE",
  line_items: [
    { id: jumperLine.id, quantity: 42, unit_cost: jumperLine.unit_cost },
    { id: adapterLine.id, quantity: 1, unit_cost: 155 }, // price changed, qty unchanged -> stock must not change!
  ],
});
assert.equal(editRes.status, 200);
const editJson = await editRes.json();
assert.equal(editJson.line_items.length, 10, "Editing 2 items must preserve all 10 items");
assert.equal(editJson.quantity, 56, "54 + 2 = 56");
assert.equal(editJson.total_cost, 1685, "1676 + 3 (2*1.5) + 6 (155-149) = 1685");

const jumperAfter = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(jumperLine.component_id);
const adapterAfter = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE id = ?").get(adapterLine.component_id);
assert.equal(jumperAfter.total_stock, jumperBefore.total_stock + 2, "Stock adjusted ONLY by +2 diff");
assert.equal(adapterAfter.total_stock, adapterBefore.total_stock, "Unit price edit must not alter stock");

// 7. Repeated identical save does NOT double-increment stock
const repeatEditRes = await callApi("PUT", `/api/purchase-orders/${po10Json.po_id}`, admTok, {
  po_number: "MZCBE26-27/3598",
  supplier_name: "MAJESTRONICZ COIMBATORE",
  line_items: [{ id: jumperLine.id, quantity: 42, unit_cost: jumperLine.unit_cost }],
});
assert.equal(repeatEditRes.status, 200);
const jumperAfterRepeat = sqlite.prepare("SELECT total_stock FROM components WHERE id = ?").get(jumperLine.component_id);
assert.equal(jumperAfterRepeat.total_stock, jumperBefore.total_stock + 2, "Repeated save must not double-increment stock");

// 8. Legacy PO without purchase_order_items remains readable
sqlite.prepare(
  "INSERT INTO purchase_orders (id, po_number, supplier_name, component_id, quantity, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES ('po_legacy', 'PO-LEG-1', 'Legacy Vendor', NULL, 5, 500, 'p_adm', 'Admin', 'received', '2026-01-01', '2026-01-01')",
).run();
const legacyRes = await callApi("GET", "/api/purchase-orders/po_legacy", admTok);
assert.equal(legacyRes.status, 200);
const legacyJson = await legacyRes.json();
assert.equal(legacyJson.legacy_line_items_unavailable, true);

// 9. DELETE multi-line PO reverses stock for all components
const delRes = await callApi("DELETE", `/api/purchase-orders/${po1Json.po_id}`, admTok);
assert.equal(delRes.status, 200);
const unoComp = sqlite.prepare("SELECT total_stock FROM components WHERE name = 'Arduino Uno'").get();
assert.equal(unoComp, undefined, "Orphaned component created exclusively by deleted PO must be cleaned up");

// 10. Multi-component POST /api/purchase-orders with description, image_url, cabinet, shelf & idempotency
const badImgPo = await callApi("POST", "/api/purchase-orders", admTok, {
  po_number: "PO-MULTI-BADIMG",
  supplier_name: "Mouser",
  items: [
    {
      component_name: "Bad Img Sensor",
      quantity: 2,
      unit_cost: 50,
      image_url: "ftp://invalid.example.com/img.png",
    },
  ],
});
assert.equal(badImgPo.status, 400);

const multiCreateRes = await callApi("POST", "/api/purchase-orders", admTok, {
  po_number: "PO-MULTI-CREATE-1",
  supplier_name: "Element14",
  invoice_number: "INV-EL14-99",
  purchase_date: "2026-12-28",
  idempotency_key: "po_create_idem_1",
  items: [
    {
      component_id: jumperBefore.id,
      component_name: "M-M Jumper",
      component_category: "Cables",
      quantity: 5,
      unit_cost: 3,
      cabinet: "Cab Z",
      shelf: "Shelf 9",
      description: "Updated M-M jumper spec",
      image_url: "https://example.com/jumper.png",
    },
    {
      component_name: "Raspberry Pi Pico W",
      component_category: "Microcontrollers",
      quantity: 4,
      unit_cost: 550,
      cabinet: "Cab A",
      shelf: "Shelf 1",
      description: "RP2040 with CYW43439 Wi-Fi",
      image_url: "https://example.com/pico-w.png",
    },
  ],
});
assert.equal(multiCreateRes.status, 201);
const multiCreateJson = await multiCreateRes.json();
assert.equal(multiCreateJson.quantity, 9);
assert.equal(multiCreateJson.total_cost, 2215);
assert.equal(multiCreateJson.line_items.length, 2);

// Idempotency repeat does not double-add stock
const multiRepeatRes = await callApi("POST", "/api/purchase-orders", admTok, {
  po_number: "PO-MULTI-CREATE-1",
  supplier_name: "Element14",
  idempotency_key: "po_create_idem_1",
  items: [
    { component_name: "Raspberry Pi Pico W", quantity: 4, unit_cost: 550 },
  ],
});
assert.equal(multiRepeatRes.status, 200);
const multiRepeatJson = await multiRepeatRes.json();
assert.equal(multiRepeatJson.already_committed, true);

const picoRow = sqlite.prepare("SELECT total_stock, available_stock, description, image_url, location FROM components WHERE name = 'Raspberry Pi Pico W'").get();
assert.equal(picoRow.total_stock, 4);
assert.equal(picoRow.available_stock, 4);
assert.equal(picoRow.description, "RP2040 with CYW43439 Wi-Fi");
assert.equal(picoRow.image_url, "https://example.com/pico-w.png");
assert.equal(picoRow.location, "Cab A, Shelf 1");

console.log("ALL MULTI-LINE PURCHASE ORDER STORAGE, VIEW, EDIT, STOCK DELTA & RBAC TESTS PASSED");
