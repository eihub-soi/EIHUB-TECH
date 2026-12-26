import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-rf-hmac-key-00000000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "rf-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "rf-test-kid" });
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
  CREATE TABLE components (id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, stock_condition TEXT DEFAULT 'New', total_stock INTEGER DEFAULT 0, available_stock INTEGER DEFAULT 0, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE departments (id TEXT PRIMARY KEY, name TEXT NOT NULL, normalized_name TEXT NOT NULL, is_active INTEGER DEFAULT 1);
  CREATE TABLE requests (id TEXT PRIMARY KEY, request_code TEXT, component_id TEXT, component_name TEXT, component_category TEXT, student_id TEXT, student_name TEXT, student_department TEXT, approved_by_name TEXT, return_reviewed_by_name TEXT, status TEXT, quantity INTEGER DEFAULT 1, created_at TEXT NOT NULL);
  CREATE TABLE app_settings (key TEXT PRIMARY KEY, value_json TEXT);
  INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES
    ('p_adm', 'uid_adm', 'admin@kgkite.ac.in', 'Dr. Admin One', 'admin', 'ECE', 1, '2026-01-01', '2026-01-01'),
    ('p_fac', 'uid_fac', 'faculty@kgkite.ac.in', 'Prof. Faculty One', 'faculty', 'CSE', 1, '2026-01-01', '2026-01-01'),
    ('p_stu', 'uid_stu', 'student@kgkite.ac.in', 'Student Alpha', 'student', 'ECE', 1, '2026-01-01', '2026-01-01');
  INSERT INTO departments (id, name, normalized_name) VALUES ('d1', 'ECE', 'ece'), ('d2', 'CSE', 'cse');
  INSERT INTO app_settings (key, value_json) VALUES ('component_categories', '["Sensors","Microcontrollers","sensors"]');
  INSERT INTO requests (id, request_code, component_name, component_category, student_name, student_department, approved_by_name, status, created_at) VALUES
    ('r1', 'REQ-1', 'Component 0001', 'Sensors', 'Student Alpha', 'ECE', 'Prof. Faculty One', 'approved', '2026-12-01T10:00:00Z'),
    ('r2', 'REQ-2', 'Component 0002', 'Actuators', 'Student Alpha', 'ECE', 'Dr. Admin One', 'returned', '2026-12-02T10:00:00Z');
`);

// Seed 1,100 components and 1,100 students
const insComp = sqlite.prepare("INSERT INTO components (id, name, category, stock_condition, total_stock, available_stock, created_at, updated_at) VALUES (?, ?, ?, ?, 10, 10, '2026-01-01', '2026-01-01')");
const insStu = sqlite.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', ?, 1, '2026-01-01', '2026-01-01')");
for (let i = 1; i <= 1100; i++) {
  const num = String(i).padStart(4, "0");
  insComp.run(`c_${i}`, `Component ${num}`, i % 2 === 0 ? "Sensors" : "Actuators", i % 5 === 0 ? "Refurbished" : "New");
  if (i > 1) {
    insStu.run(`stu_${i}`, `uid_stu_${i}`, `stu${i}@kgkite.ac.in`, `Student ${num}`, i % 2 === 0 ? "ECE" : "CSE");
  }
}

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
const facTok = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const stuTok = makeJwt("uid_stu", "student@kgkite.ac.in");

async function getOpt(query, token) {
  const path = "/api/reports/filter-options";
  const url = `https://testcase-ei.vercel.app${path}?${query}`;
  return worker.fetch(
    new Request(url, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
        ...signEdge("GET", path),
      },
    }),
    env,
  );
}

// 1. RBAC: Student -> 403, Faculty -> 200, Admin -> 200
assert.equal((await getOpt("field=components", stuTok)).status, 403);
assert.equal((await getOpt("field=components", facTok)).status, 200);
assert.equal((await getOpt("field=components", admTok)).status, 200);

// 2. 1,100 components pagination + alphabetical order + search
const compPage1 = await (await getOpt("field=components&page=1&limit=50", facTok)).json();
assert.equal(compPage1.items.length, 50);
assert.equal(compPage1.total, 1100);
assert.equal(compPage1.has_more, true);
assert.equal(compPage1.items[0], "Component 0001");
assert.equal(compPage1.items[49], "Component 0050");

const compSearch = await (await getOpt("field=components&search=0999", admTok)).json();
assert.deepEqual(compSearch.items, ["Component 0999"]);
assert.equal(compSearch.has_more, false);

// 3. 1,100 students pagination + search + alphabetical order
const stuPage1 = await (await getOpt("field=students&page=1&limit=50", facTok)).json();
assert.equal(stuPage1.items.length, 50);
assert.equal(stuPage1.total, 1100); // 1099 numbered + Student Alpha
assert.equal(stuPage1.has_more, true);

const stuSearch = await (await getOpt("field=students&search=Student%200888", facTok)).json();
assert.deepEqual(stuSearch.items, ["Student 0888"]);

// 4. Deduplicated alphabetical categories, departments, faculty, statuses, stock_conditions
const cats = await (await getOpt("field=categories", facTok)).json();
assert.deepEqual(cats.items, ["Actuators", "Microcontrollers", "Sensors"]);

const depts = await (await getOpt("field=departments", facTok)).json();
assert.deepEqual(depts.items, ["CSE", "ECE"]);

const fac = await (await getOpt("field=faculty", facTok)).json();
assert.deepEqual(fac.items, ["Dr. Admin One", "Prof. Faculty One"]);

const statuses = await (await getOpt("field=statuses", facTok)).json();
assert.deepEqual(statuses.items, ["approved", "returned"]);

const conds = await (await getOpt("field=stock_conditions", facTok)).json();
assert.deepEqual(conds.items, ["Damaged / Repair", "New", "Refurbished", "Used - Good"]);

// 5. Invalid field -> 400
assert.equal((await getOpt("field=invalid_field", admTok)).status, 400);

console.log("ALL REPORT FILTER OPTIONS WORKER TESTS PASSED (1100+ COMPONENTS & STUDENTS)");
