import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-imp-hmac-key-0000000000000000000000000";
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

// Reproduces the exact production D1 audit_logs schema (without actor_id/entity_type/entity_id/details_json)
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE profiles (id TEXT PRIMARY KEY, firebase_uid TEXT, email TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, department TEXT, batch_id TEXT, batch_name TEXT, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE audit_logs (id VARCHAR(255) PRIMARY KEY, user_id VARCHAR(255), action VARCHAR(255), details TEXT, created_at VARCHAR(255));
  CREATE TABLE components (id VARCHAR(255) PRIMARY KEY, sku VARCHAR(255), name VARCHAR(255) NOT NULL, category VARCHAR(255) NOT NULL, description TEXT DEFAULT '', total_stock INTEGER NOT NULL DEFAULT 0, available_stock INTEGER NOT NULL DEFAULT 0, location TEXT DEFAULT '', image_url TEXT DEFAULT '', unit VARCHAR(50) DEFAULT 'pcs', is_active INTEGER NOT NULL DEFAULT 1, created_at VARCHAR(255) NOT NULL, updated_at VARCHAR(255) NOT NULL);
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

async function callApi(method, path, token, body) {
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        ...signEdge(method, path),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
}

// Build 99 components totaling exactly 11,724 units (98 * 118 + 160 = 11,564 + 160 = 11,724)
const make99Rows = (prefix) =>
  Array.from({ length: 99 }, (_, i) => ({
    selected: true,
    status: "valid",
    data: {
      name: `${prefix} Component ${String(i + 1).padStart(2, "0")}`,
      category: i % 2 === 0 ? "Sensors" : "Microcontrollers",
      total_stock: i === 98 ? 160 : 118,
      location: "Lab A",
      unit: "pcs",
    },
  }));

// 1. Student RBAC -> 403 on analyze, verify, commit, status
assert.equal((await callApi("POST", "/api/imports/components/analyze", stuTok, { rows: [{ name: "X", total_stock: 1 }] })).status, 403);
assert.equal((await callApi("POST", "/api/imports/components/verify", stuTok, { rows: [{ name: "X", total_stock: 1 }] })).status, 403);
assert.equal((await callApi("POST", "/api/imports/components/commit", stuTok, { rows: make99Rows("Stu") })).status, 403);
assert.equal((await callApi("GET", "/api/imports/components/status/imp_x", stuTok)).status, 403);

// 2. Faculty imports 99 new components (11,724 units) on legacy audit_logs schema
const facRows = make99Rows("Fac");
const facCommitRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  rows: facRows,
  filename: "faculty_99.csv",
  import_hash: "hash_fac_99",
  idempotency_key: "sess_fac_99",
});
assert.equal(facCommitRes.status, 200);
const facJson = await facCommitRes.json();
assert.equal(facJson.imported, 99);
assert.equal(facJson.updated, 0);
assert.equal(facJson.metrics.stock_units_added, 11724);

const dbAfterFac = sqlite.prepare("SELECT COUNT(*) AS cnt, SUM(total_stock) AS sum_tot, SUM(available_stock) AS sum_avail FROM components").get();
assert.equal(Number(dbAfterFac.cnt), 99);
assert.equal(Number(dbAfterFac.sum_tot), 11724);
assert.equal(Number(dbAfterFac.sum_avail), 11724);

// 3. Duplicate Confirm Import click with same idempotency_key -> recovers cached result without double stock!
const dupClickRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  rows: facRows,
  filename: "faculty_99.csv",
  import_hash: "hash_fac_99",
  idempotency_key: "sess_fac_99",
});
assert.equal(dupClickRes.status, 200);
const dupClickJson = await dupClickRes.json();
assert.equal(dupClickJson.already_committed, true);
assert.equal(dupClickJson.imported, 99);
const dbAfterDupClick = sqlite.prepare("SELECT COUNT(*) AS cnt, SUM(total_stock) AS sum_tot FROM components").get();
assert.equal(Number(dbAfterDupClick.cnt), 99);
assert.equal(Number(dbAfterDupClick.sum_tot), 11724);

// 4. Job status recovery endpoint
const statusRes = await callApi("GET", "/api/imports/components/status/sess_fac_99", facTok);
assert.equal(statusRes.status, 200);
const statusJson = await statusRes.json();
assert.equal(statusJson.job_status, "completed");
assert.equal(statusJson.stock_units_added, 11724);

// 5. Same import_hash in a new session -> 409 Conflict with previous_import details & zero stock change
const countBeforeDup = Number(sqlite.prepare("SELECT COUNT(*) as c FROM components").get().c);
const dupFileRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  rows: facRows,
  filename: "faculty_99.csv",
  import_hash: "hash_fac_99",
  idempotency_key: "sess_fac_99_new",
});
assert.equal(dupFileRes.status, 409);
const dupFileJson = await dupFileRes.json();
assert.equal(dupFileJson.code, "DUPLICATE_COMPLETED_IMPORT");
assert.equal(dupFileJson.already_imported, true);
assert.equal(dupFileJson.previous_import.imported, 99);
assert.equal(dupFileJson.previous_import.stock_units_added, 11724);
assert.ok(dupFileJson.previous_import.job_id);
assert.ok(dupFileJson.previous_import.imported_at);
assert.equal(Number(sqlite.prepare("SELECT COUNT(*) as c FROM components").get().c), countBeforeDup);

// 5b. Status recovery after simulated timeout (GET /api/imports/components/status/:key)
const statusRecRes = await callApi("GET", "/api/imports/components/status/sess_fac_99", facTok);
assert.equal(statusRecRes.status, 200);
const statusRecJson = await statusRecRes.json();
assert.equal(statusRecJson.job_status, "completed");
assert.equal(statusRecJson.imported, 99);
assert.equal(statusRecJson.stock_units_added, 11724);

// 5c. Case B: Duplicate request during 'processing' returns 202 and does not start a second job
sqlite.prepare(
  "INSERT INTO import_jobs (id, idempotency_key, import_hash, actor_id, status, total_rows, created_at, updated_at) VALUES ('imp_proc_1', 'sess_proc_1', 'hash_proc_test', 'p_fac', 'processing', 2, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
).run();
const procDupRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  rows: [{ selected: true, status: "valid", data: { name: "Proc Part", category: "Sensors", total_stock: 1 } }],
  filename: "proc.csv",
  import_hash: "hash_proc_test",
  idempotency_key: "sess_proc_2",
});
assert.equal(procDupRes.status, 202);
const procDupJson = await procDupRes.json();
assert.equal(procDupJson.job_status, "processing");
assert.equal(procDupJson.job_id, "imp_proc_1");

// 5d. Case C: Failed import job can safely recover on retry without duplicating records
sqlite.prepare(
  "INSERT INTO import_jobs (id, idempotency_key, import_hash, actor_id, status, total_rows, error_message, created_at, updated_at) VALUES ('imp_fail_1', 'sess_failed_rec', 'hash_failed_rec', 'p_fac', 'failed', 1, 'Transient D1 error', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
).run();
const recRetryRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  rows: [{ selected: true, status: "valid", data: { name: "Recovered Part X", category: "Sensors", total_stock: 5 } }],
  filename: "recovered.csv",
  import_hash: "hash_failed_rec",
  idempotency_key: "sess_failed_rec",
});
assert.equal(recRetryRes.status, 200);
const recRetryJson = await recRetryRes.json();
assert.equal(recRetryJson.imported, 1);
assert.equal(recRetryJson.metrics.stock_units_added, 5);

// 6. Admin imports 99 new components (11,724 units)
const admCommitRes = await callApi("POST", "/api/imports/components/commit", admTok, {
  rows: make99Rows("Adm"),
  filename: "admin_99.csv",
  import_hash: "hash_adm_99",
  idempotency_key: "sess_adm_99",
});
assert.equal(admCommitRes.status, 200);
const admJson = await admCommitRes.json();
assert.equal(admJson.imported, 99);
assert.equal(admJson.metrics.stock_units_added, 11724);

// 7. Faculty imports existing components with incremental stock (+10 each on 2 components)
const incRes = await callApi("POST", "/api/imports/components/commit", facTok, {
  rows: [
    { selected: true, status: "valid", data: { name: "Fac Component 01", category: "Sensors", total_stock: 10 } },
    { selected: true, status: "valid", data: { name: "Fac Component 02", category: "Microcontrollers", total_stock: 5 } },
  ],
  filename: "incremental.csv",
  import_hash: "hash_inc_2",
  idempotency_key: "sess_inc_2",
});
assert.equal(incRes.status, 200);
const incJson = await incRes.json();
assert.equal(incJson.updated, 2);
assert.equal(incJson.imported, 0);
assert.equal(incJson.metrics.stock_units_added, 15);
const c01 = sqlite.prepare("SELECT total_stock, available_stock FROM components WHERE name = 'Fac Component 01'").get();
assert.equal(Number(c01.total_stock), 128);
assert.equal(Number(c01.available_stock), 128);

// 8. Duplicate component names in uploaded file -> merged in analyze
const analyzeDupRes = await callApi("POST", "/api/imports/components/analyze", facTok, {
  headers: ["Component Name", "Category", "Quantity"],
  rows: [
    ["Unique Sensor Z", "Sensors", "4"],
    ["Unique Sensor Z", "Sensors", "6"],
  ],
});
assert.equal(analyzeDupRes.status, 200);
const analyzeDupJson = await analyzeDupRes.json();
assert.equal(analyzeDupJson.rows.length, 1);
assert.equal(analyzeDupJson.rows[0].data.total_stock, 10);
assert.equal(analyzeDupJson.stats.duplicates_merged, 1);

// 9. Multi-batch import (260 new components > 250 single batch threshold)
const rows260 = Array.from({ length: 260 }, (_, i) => ({
  selected: true,
  status: "valid",
  data: { name: `Bulk260 ${i + 1}`, category: "Passives", total_stock: 2 },
}));
const bulkRes = await callApi("POST", "/api/imports/components/commit", admTok, {
  rows: rows260,
  filename: "bulk_260.csv",
  import_hash: "hash_bulk_260",
  idempotency_key: "sess_bulk_260",
});
assert.equal(bulkRes.status, 200);
const bulkJson = await bulkRes.json();
assert.equal(bulkJson.imported, 260);
assert.equal(bulkJson.metrics.stock_units_added, 520);

// 10. Import history works on legacy audit_logs schema after ensureAuditLogsColumns
const histRes = await callApi("GET", "/api/imports/history", facTok);
assert.equal(histRes.status, 200);
const histJson = await histRes.json();
assert.ok(histJson.items.length >= 3);

console.log("ALL 99-ROW IMPORT, LEGACY AUDIT_LOGS COMPAT, RBAC, IDEMPOTENCY & MULTI-BATCH WORKER TESTS PASSED");
