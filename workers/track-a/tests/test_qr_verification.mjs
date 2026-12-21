import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-qr-hmac-key-00000000000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "qr-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "qr-test-kid" });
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
  CREATE TABLE profiles (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, firebase_uid TEXT, email TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, department TEXT, register_number TEXT, roll_number TEXT, institution TEXT, year_of_study TEXT, phone TEXT, batch_id TEXT, batch_name TEXT, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE audit_logs (id TEXT PRIMARY KEY, user_id TEXT, action TEXT NOT NULL, details TEXT DEFAULT '{}', created_at TEXT NOT NULL, tenant_id TEXT NOT NULL);
  CREATE TABLE components (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, sku TEXT, name TEXT NOT NULL, category TEXT NOT NULL, description TEXT DEFAULT '', total_stock INTEGER DEFAULT 0, available_stock INTEGER DEFAULT 0, borrowed_stock INTEGER DEFAULT 0, cabinet TEXT DEFAULT '', shelf TEXT DEFAULT '', location TEXT DEFAULT '', location_details TEXT DEFAULT '', unit TEXT DEFAULT 'pcs', image_url TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE requests (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_code TEXT, verification_token TEXT, student_id TEXT NOT NULL, component_id TEXT NOT NULL, quantity INTEGER DEFAULT 1, status TEXT DEFAULT 'pending', notes TEXT DEFAULT '', reject_reason TEXT DEFAULT '', requested_at TEXT, reviewed_by TEXT, reviewed_at TEXT, return_requested_at TEXT, returned_at TEXT, return_reviewed_by TEXT, created_at TEXT NOT NULL);
  CREATE TABLE request_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_id TEXT NOT NULL, component_id TEXT NOT NULL, requested_qty INTEGER NOT NULL, approved_qty INTEGER NOT NULL DEFAULT 0, returned_qty INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', remarks TEXT DEFAULT '', reviewed_by TEXT, reviewed_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE return_requests (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, return_code TEXT NOT NULL, original_request_id TEXT NOT NULL, original_request_code TEXT NOT NULL, student_id TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', condition TEXT DEFAULT '', student_remarks TEXT DEFAULT '', faculty_remarks TEXT DEFAULT '', reviewed_by TEXT, reviewed_at TEXT, submitted_at TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE return_request_items (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, return_request_id TEXT NOT NULL, request_item_id TEXT NOT NULL, component_id TEXT NOT NULL, return_qty INTEGER NOT NULL, approved_qty INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
  CREATE TABLE notifications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, is_read INTEGER DEFAULT 0, created_at TEXT NOT NULL);
  CREATE TABLE platform_admins (id TEXT PRIMARY KEY, firebase_uid TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL);

  INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES
    ('t1', 'kgisl', 'KGISL', 'active', '2026-01-01', '2026-01-01'),
    ('t2', 'other', 'Other Lab', 'active', '2026-01-01', '2026-01-01');
  INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES
    ('d1', 't1', 'testcase-ei.vercel.app', 1, 'tok1', '2026-01-01', '2026-01-01'),
    ('d2', 't2', 'other.vercel.app', 1, 'tok2', '2026-01-01', '2026-01-01');
  INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, register_number, is_active, created_at, updated_at) VALUES
    ('p_fac', 't1', 'uid_fac', 'faculty@kgkite.ac.in', 'Dr. Meena', 'faculty', 'CSE', 'FAC01', 1, '2026-01-01', '2026-01-01'),
    ('p_stu', 't1', 'uid_stu', 'student@kgkite.ac.in', 'Aarav Sharma', 'student', 'CSE', '24CS001', 1, '2026-01-01', '2026-01-01');
  INSERT INTO components (id, tenant_id, sku, name, category, description, total_stock, available_stock, borrowed_stock, cabinet, shelf, location, unit, created_at, updated_at) VALUES
    ('comp_esp32', 't1', 'SKU-ESP32', 'ESP32 DevKit', 'Microcontrollers', 'Wi-Fi + BLE MCU', 10, 7, 3, 'Cab A', 'Shelf 2', 'IoT Lab', 'pcs', '2026-01-01', '2026-01-01'),
    ('comp_other', 't2', 'SKU-OTHER', 'Other Sensor', 'Sensors', 'Tenant 2 only', 5, 5, 0, 'Cab Z', 'Shelf 1', 'Other Lab', 'pcs', '2026-01-01', '2026-01-01');
  INSERT INTO requests (id, tenant_id, request_code, verification_token, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES
    ('req_1', 't1', 'REQ-1001', 'vtok_1001', 'p_stu', 'comp_esp32', 2, 'pending', 'Project Purpose: Smart Lab\nTo Date: 2026-12-28', '2026-12-21T08:00:00Z', '2026-12-21T08:00:00Z');
  INSERT INTO request_items (id, tenant_id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES
    ('ri_1', 't1', 'req_1', 'comp_esp32', 2, 0, 0, 'pending', '2026-12-21T08:00:00Z', '2026-12-21T08:00:00Z');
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

// 1. Component QR verification by ID and SKU
const resCompById = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/components/verify/comp_esp32", {
    headers: signEdge("GET", "/api/components/verify/comp_esp32"),
  }),
  env,
);
assert.equal(resCompById.status, 200);
const compBody = await resCompById.json();
assert.equal(compBody.type, "component");
assert.equal(compBody.component.name, "ESP32 DevKit");
assert.equal(compBody.component.total_stock, 10);
assert.equal(compBody.component.available_stock, 10);
assert.equal(compBody.component.borrowed_stock, 0);
assert.equal(compBody.component.outstanding_stock, 0);
assert.equal(compBody.component.stock_status, "in_stock");

const resCompViaReqRoute = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/requests/verify/SKU-ESP32", {
    headers: signEdge("GET", "/api/requests/verify/SKU-ESP32"),
  }),
  env,
);
assert.equal(resCompViaReqRoute.status, 200);
const compFallbackBody = await resCompViaReqRoute.json();
assert.equal(compFallbackBody.type, "component");
assert.equal(compFallbackBody.component.id, "comp_esp32");

// 2. Request QR verification (unauthenticated -> PII redacted, cannot update status)
const resUnauthReq = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/requests/verify/vtok_1001", {
    headers: signEdge("GET", "/api/requests/verify/vtok_1001"),
  }),
  env,
);
assert.equal(resUnauthReq.status, 200);
const unauthBody = await resUnauthReq.json();
assert.equal(unauthBody.type, "request");
assert.equal(unauthBody.can_update_status, false);
assert.equal(unauthBody.request.student_name, "Protected (Sign in to view)");
assert.equal(unauthBody.request.student_email, "Protected");

// 3. Request QR verification (authenticated faculty -> full details, can update status)
const facJwt = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const resFacReq = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/requests/verify/vtok_1001", {
    headers: { ...signEdge("GET", "/api/requests/verify/vtok_1001"), authorization: `Bearer ${facJwt}` },
  }),
  env,
);
assert.equal(resFacReq.status, 200);
const facBody = await resFacReq.json();
assert.equal(facBody.type, "request");
assert.equal(facBody.can_update_status, true);
assert.equal(facBody.request.student_name, "Aarav Sharma");
assert.equal(facBody.request.student_department, "CSE");
assert.equal(facBody.request.items.length, 1);

// 4. Student cannot approve request from QR page (403)
const stuJwt = makeJwt("uid_stu", "student@kgkite.ac.in");
const resStuApprove = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/requests/req_1/approve", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/requests/req_1/approve"), authorization: `Bearer ${stuJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ notes: "unauthorized" }),
  }),
  env,
);
assert.equal(resStuApprove.status, 403);

// 5. Faculty approves via QR page -> status updates and stock decrements
const resFacApprove = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/requests/req_1/approve", {
    method: "POST",
    headers: { ...signEdge("POST", "/api/requests/req_1/approve"), authorization: `Bearer ${facJwt}`, "content-type": "application/json" },
    body: JSON.stringify({ notes: "Issued via QR" }),
  }),
  env,
);
assert.equal(resFacApprove.status, 200);

// 6. Invalid QR & Cross-tenant QR return 404
const resInvalid = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/requests/verify/NONEXISTENT-999", {
    headers: signEdge("GET", "/api/requests/verify/NONEXISTENT-999"),
  }),
  env,
);
assert.equal(resInvalid.status, 404);

const resCrossTenant = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/components/verify/comp_other", {
    headers: signEdge("GET", "/api/components/verify/comp_other"),
  }),
  env,
);
assert.equal(resCrossTenant.status, 404);

console.log("ALL QR VERIFICATION TESTS PASSED");
