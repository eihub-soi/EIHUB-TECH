import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-comp-hmac-key-000000000000000000000000";
const PROJECT_ID = "synthetic-comp-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "comp-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "comp-test-kid" });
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
  CREATE TABLE components (id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, description TEXT DEFAULT '', total_stock INTEGER DEFAULT 0, available_stock INTEGER DEFAULT 0, location TEXT DEFAULT '', image_url TEXT DEFAULT '', unit TEXT DEFAULT 'pcs', is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE requests (id TEXT PRIMARY KEY, component_id TEXT, quantity INTEGER DEFAULT 1, status TEXT DEFAULT 'pending', items_json TEXT DEFAULT '[]');
  CREATE TABLE request_items (id TEXT PRIMARY KEY, request_id TEXT, component_id TEXT, quantity INTEGER DEFAULT 1, issued_quantity INTEGER DEFAULT 0, returned_quantity INTEGER DEFAULT 0, status TEXT DEFAULT 'pending');
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES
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
    async batch(stmts) { const out = []; for (const s of stmts) out.push(await s.run()); return out; },
  },
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const facTok = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const stuTok = makeJwt("uid_stu", "student@kgkite.ac.in");

async function callApi(method, path, token, body) {
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...signEdge(method, path.split("?")[0]),
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
    env,
  );
}

// 1. Create component with all 5 sections + initial_stock transaction
const createRes = await callApi("POST", "/api/components", facTok, {
  sku: "EIH-MIC-ESP-001",
  name: "ESP32-S3 DevKit",
  category: "Microcontrollers",
  manufacturer: "Espressif",
  model_number: "ESP32-S3-DEV",
  part_number: "MPN-S3-01",
  description: "Dual-core MCU with AI acceleration",
  technical_specs: "240MHz, 8MB Flash, USB-OTG",
  unit: "Pieces",
  total_stock: 4,
  min_stock: 5,
  max_stock: 50,
  reorder_level: 5,
  unit_cost: 480,
  stock_condition: "New",
  supplier_name: "Robocraze",
  supplier_contact: "9876543210",
  purchase_date: "2026-12-26",
  po_number: "PO-2026-09",
  invoice_number: "INV-2026-09",
  warranty_period: "12 Months",
  building: "SOI Block",
  department: "School of Innovation",
  room_number: "Lab 102",
  cabinet: "Rack A",
  shelf: "Shelf 2",
  storage_position: "Bin B-04",
});
assert.equal(createRes.status, 201);
const created = await createRes.json();
assert.equal(created.sku, "EIH-MIC-ESP-001");
assert.equal(created.manufacturer, "Espressif");
assert.equal(created.low_stock_alert, true);
assert.ok(created.qr_code.includes("EIH-MIC-ESP-001"));
assert.equal(created.created_by, "faculty@kgkite.ac.in");

// 2. Duplicate SKU must be rejected with 400
const dupSkuRes = await callApi("POST", "/api/components", facTok, {
  sku: "eih-mic-esp-001",
  name: "Another Board",
  category: "Microcontrollers",
  total_stock: 2,
});
assert.equal(dupSkuRes.status, 400);

// 3. Update stock via PUT -> records restock transaction in stock_transactions
const updRes = await callApi("PUT", `/api/components/${created.id}`, facTok, {
  stock_delta: 10,
  notes: "Added 10 units from PO-2026-09",
});
assert.equal(updRes.status, 200);
const updated = await updRes.json();
assert.equal(updated.total_stock, 14);
assert.equal(updated.low_stock_alert, false);

// 4. Fetch stock_transactions history
const txRes = await callApi("GET", `/api/components/${created.id}/transactions`, facTok);
assert.equal(txRes.status, 200);
const txJson = await txRes.json();
assert.equal(txJson.items.length, 2);
assert.equal(txJson.items[0].quantity_delta, 10);
assert.equal(txJson.items[0].balance_before, 4);
assert.equal(txJson.items[0].balance_after, 14);

// 5. Student cannot create or view stock transactions
const stuCreate = await callApi("POST", "/api/components", stuTok, {
  name: "Unauthorized Part",
  category: "General",
  total_stock: 1,
});
assert.equal(stuCreate.status, 403);
const stuTx = await callApi("GET", `/api/components/${created.id}/transactions`, stuTok);
assert.equal(stuTx.status, 403);

// 6. Category & Unit of Measurement Management CRUD + Reference Protection + RBAC
const stuCatFail = await callApi("POST", "/api/categories", stuTok, { name: "Unauthorized Cat" });
assert.equal(stuCatFail.status, 403);
const stuUnitFail = await callApi("POST", "/api/units", stuTok, { name: "Tube", symbol: "tube" });
assert.equal(stuUnitFail.status, 403);

const catCreateRes = await callApi("POST", "/api/categories", facTok, {
  name: "Optoelectronics",
  description: "LEDs, photodiodes, and IR sensors",
});
assert.equal(catCreateRes.status, 201);
const catCreated = await catCreateRes.json();
assert.ok(catCreated.code.startsWith("CAT-"));

const catEditRes = await callApi("PUT", `/api/categories/${catCreated.id}`, facTok, {
  name: "Opto Devices",
  description: "Updated opto description",
});
assert.equal(catEditRes.status, 200);

const unitCreateRes = await callApi("POST", "/api/units", facTok, {
  name: "Reels",
  symbol: "reel",
  description: "SMT component reels",
});
assert.equal(unitCreateRes.status, 201);
const unitCreated = await unitCreateRes.json();

const unitEditRes = await callApi("PUT", `/api/units/${unitCreated.id}`, facTok, {
  name: "SMD Reels",
  symbol: "sreel",
});
assert.equal(unitEditRes.status, 200);

// Create a component using the newly created category and unit
const taxCompRes = await callApi("POST", "/api/components", facTok, {
  name: "IR Emitter LED",
  category: "Opto Devices",
  unit: "sreel",
  total_stock: 5,
});
assert.equal(taxCompRes.status, 201);

// Deleting referenced category or unit must fail with 409
const delRefCat = await callApi("DELETE", `/api/categories/${catCreated.id}`, facTok);
assert.equal(delRefCat.status, 409);
const delRefUnit = await callApi("DELETE", `/api/units/${unitCreated.id}`, facTok);
assert.equal(delRefUnit.status, 409);

// Deactivating category hides it from active_only=true while preserving it in full list
const deactCat = await callApi("PUT", `/api/categories/${catCreated.id}`, facTok, { is_active: false });
assert.equal(deactCat.status, 200);
const activeCatsRes = await callApi("GET", "/api/categories?active_only=true", facTok);
const activeCatsJson = await activeCatsRes.json();
assert.ok(!activeCatsJson.categories.includes("Opto Devices"));

// Unreferenced category & unit can be deleted cleanly
const unusedCat = await (await callApi("POST", "/api/categories", facTok, { name: "Temp Cat" })).json();
const delUnusedCat = await callApi("DELETE", `/api/categories/${unusedCat.id}`, facTok);
assert.equal(delUnusedCat.status, 200);

const unusedUnit = await (await callApi("POST", "/api/units", facTok, { name: "Temp Unit", symbol: "tmp" })).json();
const delUnusedUnit = await callApi("DELETE", `/api/units/${unusedUnit.id}`, facTok);
assert.equal(delUnusedUnit.status, 200);

console.log("ALL EXTENDED COMPONENT & STOCK TRANSACTION TESTS PASSED");
