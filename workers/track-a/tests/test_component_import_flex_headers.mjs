import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const SIGNING_KEY = "dev-import-hmac-key-00000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "imp-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "imp-test-kid" });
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
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES
    ('p_adm', 'uid_adm', 'admin@kgkite.ac.in', 'Admin User', 'admin', 1, '2026-01-01', '2026-01-01');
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

async function callCsvAnalyze(endpoint, csvText, filename = "test.csv") {
  const form = new FormData();
  form.append("file", new File([csvText], filename, { type: "text/csv" }));
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${endpoint}`, {
      method: "POST",
      headers: { authorization: `Bearer ${admTok}`, ...signEdge("POST", endpoint) },
      body: form,
    }),
    env,
  );
}

async function callJson(endpoint, body) {
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${endpoint}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${admTok}`,
        ...signEdge("POST", endpoint),
      },
      body: JSON.stringify(body),
    }),
    env,
  );
}

// 1. All required name variants + UTF-8 BOM
for (const col of ["Component Name", "Name", "Item Name", "COMPONENT", "Component_Name", "\uFEFFProduct Name"]) {
  const res = await callCsvAnalyze(
    "/api/imports/components/analyze",
    `${col},Component Category,Available Quantity,Storage Location,Measurement Unit,Reorder Level,Specifications\nServo Motor SG90,Actuator,10,Lab B,pcs,2,9g micro servo\n`,
  );
  assert.equal(res.status, 200, `Failed for heading '${col}'`);
  const data = await res.json();
  assert.equal(data.success, true);
  assert.equal(data.missing_required.length, 0);
  assert.equal(data.stats.valid_components, 1);
  assert.equal(data.rows[0].data.name, "Servo Motor SG90");
  assert.equal(data.rows[0].data.category, "Actuator");
  assert.equal(data.rows[0].data.total_stock, 10);
  assert.equal(data.rows[0].data.location, "Lab B");
  assert.equal(data.rows[0].data.unit, "pcs");
  assert.equal(data.rows[0].data.minimum_stock, 2);
  assert.equal(data.rows[0].data.description, "9g micro servo");
}

// 2. Validation, duplicate merging, and never discarding invalid rows
const mixedCsv = [
  "Component_Name,Type,Qty",
  "DHT22 Sensor,Sensor,5",
  "DHT22 Sensor,Sensor,3",
  ",Sensor,4",
  "Bad Stock Part,Sensor,-2",
].join("\n");
const mixedRes = await callCsvAnalyze("/api/imports/components/analyze", mixedCsv);
assert.equal(mixedRes.status, 200);
const mixedData = await mixedRes.json();
assert.equal(mixedData.stats.total_rows, 4);
assert.equal(mixedData.stats.valid_components, 1);
assert.equal(mixedData.stats.duplicates_merged, 1);
assert.equal(mixedData.stats.invalid_rows, 2);
const dhtRow = mixedData.rows.find((r) => r.data.name === "DHT22 Sensor");
assert.equal(dhtRow.data.total_stock, 8, "Duplicates within file must combine quantities");
const invalidRows = mixedData.rows.filter((r) => r.status === "error");
assert.equal(invalidRows.length, 2, "Invalid rows must be preserved with error details");

// Analyze must NOT modify D1
const compsBefore = sqlite.prepare("SELECT name FROM components WHERE name = ?").all("DHT22 Sensor");
assert.equal(compsBefore.length, 0, "Analyze must not insert into D1");

// 3. Verify & Commit + duplicate file hash prevention
const verifyRes = await callJson("/api/imports/components/verify", { rows: mixedData.rows });
assert.equal(verifyRes.status, 200);
const verifyData = await verifyRes.json();
assert.equal(verifyData.stats.selected_rows, 1);
assert.equal(verifyData.stats.new_components, 1);

const commitRes = await callJson("/api/imports/components/commit", {
  rows: verifyData.rows,
  filename: "mixed.csv",
  import_hash: "sha256_test_hash_001",
});
assert.equal(commitRes.status, 200);
const commitData = await commitRes.json();
assert.equal(commitData.metrics.imported, 1);
assert.equal(commitData.metrics.stock_units_added, 8);

const compsAfter = sqlite.prepare("SELECT name, total_stock, available_stock FROM components WHERE name = ?").all("DHT22 Sensor");
assert.equal(compsAfter.length, 1);
assert.equal(compsAfter[0].total_stock, 8);
assert.equal(compsAfter[0].available_stock, 8);

// Re-submitting exact same file hash without a new idempotency_key is idempotent (200, no stock change)
const idemDupRes = await callJson("/api/imports/components/commit", {
  rows: verifyData.rows,
  filename: "mixed.csv",
  import_hash: "sha256_test_hash_001",
});
assert.equal(idemDupRes.status, 200);
const idemDupData = await idemDupRes.json();
assert.equal(idemDupData.already_committed, true);

// Re-submitting exact same file hash with a fresh idempotency_key is blocked with 409
clearRateLimitBucketsForTests();
const dupCommitRes = await callJson("/api/imports/components/commit", {
  rows: verifyData.rows,
  filename: "mixed.csv",
  import_hash: "sha256_test_hash_001",
  idempotency_key: "fresh_key_002",
});
assert.equal(dupCommitRes.status, 409);

const compsFinal = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE name = ?").all("DHT22 Sensor");
assert.equal(compsFinal[0].total_stock, 8);

console.log("ALL COMPONENT IMPORT FLEXIBLE HEADERS & D1 WORKFLOW TESTS PASSED");
