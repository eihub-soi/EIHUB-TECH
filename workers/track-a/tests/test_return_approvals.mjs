import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-ret-hmac-key-00000000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "ret-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "ret-test-kid" });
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
    "x-tenant-host": host,
    "x-tenant-host-ts": ts,
    "x-tenant-host-nonce": nonce,
    "x-tenant-host-sig": sig,
  };
}

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE tenants (id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', plan_id TEXT NOT NULL DEFAULT 'starter', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE tenant_domains (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, hostname TEXT UNIQUE NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0, verification_token TEXT NOT NULL, verified_at TEXT, ssl_status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL);
  CREATE TABLE profiles (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, firebase_uid TEXT, email TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, department TEXT, register_number TEXT, roll_number TEXT, year_of_study TEXT, batch_id TEXT, batch_name TEXT, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE audit_logs (id TEXT PRIMARY KEY, user_id TEXT, action TEXT NOT NULL, details TEXT DEFAULT '{}', created_at TEXT NOT NULL, tenant_id TEXT NOT NULL);
  CREATE TABLE notifications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, is_read INTEGER DEFAULT 0, created_at TEXT NOT NULL);
  CREATE TABLE platform_admins (id TEXT PRIMARY KEY, firebase_uid TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL);
  CREATE TABLE components (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT, name TEXT NOT NULL, category TEXT NOT NULL, description TEXT DEFAULT '', total_stock INTEGER DEFAULT 0, available_stock INTEGER DEFAULT 0, borrowed_stock INTEGER DEFAULT 0, location TEXT DEFAULT '', image_url TEXT DEFAULT '', unit TEXT DEFAULT 'pcs', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE requests (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_code TEXT, verification_token TEXT, student_id TEXT NOT NULL, component_id TEXT NOT NULL, quantity INTEGER DEFAULT 1, status TEXT DEFAULT 'pending', notes TEXT DEFAULT '', reject_reason TEXT DEFAULT '', requested_at TEXT, reviewed_by TEXT, reviewed_at TEXT, return_requested_at TEXT, returned_at TEXT, return_reviewed_by TEXT, created_at TEXT NOT NULL);
  CREATE TABLE request_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_id TEXT NOT NULL, component_id TEXT NOT NULL, requested_qty INTEGER NOT NULL, approved_qty INTEGER NOT NULL DEFAULT 0, returned_qty INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', remarks TEXT DEFAULT '', reviewed_by TEXT, reviewed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE return_requests (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, return_code TEXT NOT NULL, original_request_id TEXT NOT NULL, original_request_code TEXT NOT NULL, student_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', condition TEXT DEFAULT '', student_remarks TEXT DEFAULT '', faculty_remarks TEXT DEFAULT '', reviewed_by TEXT, reviewed_at TEXT, submitted_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE return_request_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, return_request_id TEXT NOT NULL, request_item_id TEXT NOT NULL, component_id TEXT NOT NULL, return_qty INTEGER NOT NULL, approved_qty INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);

  INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES ('t1', 'kgisl', 'KGISL', 'active', '2026-01-01', '2026-01-01');
  INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES ('d1', 't1', 'testcase-ei.vercel.app', 1, 'tok1', '2026-01-01', '2026-01-01');
  INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, register_number, year_of_study, is_active, created_at, updated_at) VALUES
    ('p_adm', 't1', 'uid_adm', 'admin@kgkite.ac.in', 'Admin User', 'admin', 'SOI', 'ADM01', '', 1, '2026-01-01', '2026-01-01'),
    ('p_fac', 't1', 'uid_fac', 'faculty@kgkite.ac.in', 'Dr. Meena', 'faculty', 'CSE', 'FAC01', '', 1, '2026-01-01', '2026-01-01'),
    ('p_stu', 't1', 'uid_stu', 'student@kgkite.ac.in', 'Aarav Sharma', 'student', 'CSE', '24CS001', '2nd Year', 1, '2026-01-01', '2026-01-01');
  INSERT INTO components (id, tenant_id, sku, name, category, total_stock, available_stock, location, created_at, updated_at) VALUES
    ('c1', 't1', 'SKU-1', 'Arduino Uno R3', 'Microcontrollers', 10, 6, 'Lab A', '2026-01-01', '2026-01-01'),
    ('c2', 't1', 'SKU-2', 'DHT22 Sensor', 'Sensors', 10, 8, 'Lab A', '2026-01-01', '2026-01-01');
  INSERT INTO requests (id, tenant_id, request_code, verification_token, student_id, component_id, quantity, status, notes, requested_at, reviewed_by, reviewed_at, created_at) VALUES
    ('req_1', 't1', 'REQ-5001', 'vtok_5001', 'p_stu', 'c1', 6, 'approved', 'Project Purpose: IoT\nTo Date: 2026-12-30', '2026-12-18T08:00:00Z', 'p_fac', '2026-12-18T09:00:00Z', '2026-12-18T08:00:00Z');
  INSERT INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES
    ('ri_1', 't1', 'req_1', 'c1', 4, 4, 0, 'approved', '2026-12-18T08:00:00Z', '2026-12-18T09:00:00Z'),
    ('ri_2', 't1', 'req_1', 'c2', 2, 2, 0, 'approved', '2026-12-18T08:00:00Z', '2026-12-18T09:00:00Z');
  INSERT INTO return_requests (id, tenant_id, return_code, original_request_id, original_request_code, student_id, status, condition, student_remarks, submitted_at, created_at, updated_at) VALUES
    ('ret_1', 't1', 'RET-1001', 'req_1', 'REQ-5001', 'p_stu', 'pending', 'Good Working Condition', 'Returning 2 Arduino + 1 DHT22', '2026-12-21T10:00:00Z', '2026-12-21T10:00:00Z', '2026-12-21T10:00:00Z'),
    ('ret_2', 't1', 'RET-1002', 'req_1', 'REQ-5001', 'p_stu', 'pending', 'Damaged', '1 DHT22 damaged pin', '2026-12-21T11:00:00Z', '2026-12-21T11:00:00Z', '2026-12-21T11:00:00Z'),
    ('ret_3', 't1', 'RET-1003', 'req_1', 'REQ-5001', 'p_stu', 'pending', 'Good', 'Wrong submission', '2026-12-21T12:00:00Z', '2026-12-21T12:00:00Z', '2026-12-21T12:00:00Z'),
    ('ret_4', 't1', 'RET-1004', 'req_1', 'REQ-5001', 'p_stu', 'pending', 'Good', 'Remaining 2 Arduino', '2026-12-21T13:00:00Z', '2026-12-21T13:00:00Z', '2026-12-21T13:00:00Z'),
    ('ret_over', 't1', 'RET-1005', 'req_1', 'REQ-5001', 'p_stu', 'pending', 'Good', 'Over-quantity test', '2026-12-21T14:00:00Z', '2026-12-21T14:00:00Z', '2026-12-21T14:00:00Z');
  INSERT INTO return_request_items (id, tenant_id, return_request_id, request_item_id, component_id, return_qty, approved_qty, created_at) VALUES
    ('rri_1', 't1', 'ret_1', 'ri_1', 'c1', 2, 0, '2026-12-21T10:00:00Z'),
    ('rri_2', 't1', 'ret_1', 'ri_2', 'c2', 1, 0, '2026-12-21T10:00:00Z'),
    ('rri_3', 't1', 'ret_2', 'ri_2', 'c2', 1, 0, '2026-12-21T11:00:00Z'),
    ('rri_4', 't1', 'ret_3', 'ri_1', 'c1', 1, 0, '2026-12-21T12:00:00Z'),
    ('rri_5', 't1', 'ret_4', 'ri_1', 'c1', 2, 0, '2026-12-21T13:00:00Z'),
    ('rri_over', 't1', 'ret_over', 'ri_1', 'c1', 99, 0, '2026-12-21T14:00:00Z');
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
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const facJwt = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const admJwt = makeJwt("uid_adm", "admin@kgkite.ac.in");
const stuJwt = makeJwt("uid_stu", "student@kgkite.ac.in");

// 1. Faculty and Admin see identical enriched student, multi-component, and Due Date fields
for (const jwt of [facJwt, admJwt]) {
  const res = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/return-requests", {
      headers: { ...signEdge("GET", "/api/return-requests"), authorization: `Bearer ${jwt}` },
    }),
    env,
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  const ret1 = body.items.find((x) => x.id === "ret_1");
  assert.ok(ret1);
  assert.equal(ret1.return_record_status, "pending");
  assert.equal(ret1.return_status, "pending");
  assert.equal(ret1.student_name, "Aarav Sharma");
  assert.equal(ret1.student_register_no, "24CS001");
  assert.equal(ret1.student_department, "CSE");
  assert.equal(ret1.student_year, "2nd Year");
  assert.equal(ret1.expected_return_at, "2026-12-30");
  assert.equal(ret1.approved_by_name, "Dr. Meena");
  assert.equal(ret1.return_items.length, 2);
  assert.equal(ret1.return_items[0].component_name, "Arduino Uno R3");
  assert.equal(ret1.return_items[0].issued_qty, 4);
  assert.equal(ret1.return_items[0].return_qty, 2);
  assert.equal(ret1.return_items[1].component_name, "DHT22 Sensor");
}

// 2. Student cannot approve return (403)
const stuTry = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/return-requests/ret_1/approve", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/return-requests/ret_1/approve"), authorization: `Bearer ${stuJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ remarks: "nope" }),
  }),
  env,
);
assert.equal(stuTry.status, 403);

// 3. Partial return approval (restock: true) restores c1 (+2 -> 8) & c2 (+1 -> 9), sets parent partially-returned, blocks duplicate
const appRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/return-requests/ret_1/approve", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/return-requests/ret_1/approve"), authorization: `Bearer ${facJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ remarks: "Verified good", restock: true }),
  }),
  env,
);
assert.equal(appRes.status, 200);
const appBody = await appRes.json();
assert.equal(appBody.parent_status, "partially-returned");
assert.equal(appBody.restocked, true);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'c1'").get().available_stock, 8);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'c2'").get().available_stock, 9);

const dupRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/return-requests/ret_1/approve", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/return-requests/ret_1/approve"), authorization: `Bearer ${admJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ remarks: "Duplicate" }),
  }),
  env,
);
assert.equal(dupRes.status, 400);

// 4. Damaged return (restock: false) accepts return on request_items without increasing c2 available_stock
const dmgRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/return-requests/ret_2/approve", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/return-requests/ret_2/approve"), authorization: `Bearer ${admJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ remarks: "Damaged pin", condition: "Damaged", restock: false }),
  }),
  env,
);
assert.equal(dmgRes.status, 200);
const dmgBody = await dmgRes.json();
assert.equal(dmgBody.restocked, false);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'c2'").get().available_stock, 9);
assert.equal(sqlite.prepare("SELECT returned_qty FROM request_items WHERE id = 'ri_2'").get().returned_qty, 2);

// 5. Reject return does NOT restore c1 stock
const rejRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/return-requests/ret_3/reject", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/return-requests/ret_3/reject"), authorization: `Bearer ${facJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ reason: "Wrong component returned" }),
  }),
  env,
);
assert.equal(rejRes.status, 200);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'c1'").get().available_stock, 8);
assert.equal(sqlite.prepare("SELECT status, faculty_remarks FROM return_requests WHERE id = 'ret_3'").get().status, "rejected");

// 6. Verify GET /api/return-requests now reflects approved/completed and rejected in return_record_status
const listAfterRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/return-requests", {
    headers: { ...signEdge("GET", "/api/return-requests"), authorization: `Bearer ${admJwt}` },
  }),
  env,
);
assert.equal(listAfterRes.status, 200);
const listAfter = await listAfterRes.json();
const ret1After = listAfter.items.find((x) => x.id === "ret_1");
const ret3After = listAfter.items.find((x) => x.id === "ret_3");
assert.equal(ret1After.return_record_status, "approved");
assert.equal(ret1After.return_status, "completed");
assert.equal(ret3After.return_record_status, "rejected");
assert.equal(ret3After.return_status, "rejected");

// 7. Over-quantity return request is rejected with 400 and does not alter stock
const overRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/return-requests/ret_over/approve", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/return-requests/ret_over/approve"), authorization: `Bearer ${admJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ remarks: "Should fail" }),
  }),
  env,
);
assert.equal(overRes.status, 400);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'c1'").get().available_stock, 8);

// 8. Concurrent Approve + Restock on ret_4: exactly 1 succeeds (200) and 1 fails (400), restoring stock once (+2 -> 10)
const [concA, concB] = await Promise.all([
  worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/return-requests/ret_4/approve", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/return-requests/ret_4/approve"), authorization: `Bearer ${facJwt}`, "content-type": "application/json" },
      body: JSON.stringify({ remarks: "Approve click" }),
    }),
    env,
  ),
  worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/return-requests/ret_4/approve", {
      method: "POST",
      headers: { ...signEdge("POST", "/api/return-requests/ret_4/approve"), authorization: `Bearer ${admJwt}`, "content-type": "application/json" },
      body: JSON.stringify({ remarks: "Restock click", restock: true }),
    }),
    env,
  ),
]);
const statuses = [concA.status, concB.status].sort((a, b) => a - b);
assert.deepEqual(statuses, [200, 400]);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'c1'").get().available_stock, 10);
assert.equal(sqlite.prepare("SELECT status FROM requests WHERE id = 'req_1'").get().status, "returned");

console.log("ALL RETURN APPROVAL TESTS PASSED");
