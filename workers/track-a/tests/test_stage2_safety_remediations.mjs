import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";
import { buildTimestampCursor, parseTimestampPagination } from "../src/pagination.ts";
import { assertScopedSql, TenantScopedDB } from "../src/tenant.ts";

const SIGNING_KEY = "dev-stage2-remed-hmac-key-000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST_A = "stage2-a.test";
const HOST_B = "stage2-b.test";
const ORIGIN = "https://testcase-ei.vercel.app";

const db = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
]) {
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = "2026-12-18T12:00:00Z";
for (const [id, slug, host] of [
  ["tenant_a", "ta", HOST_A],
  ["tenant_b", "tb", HOST_B],
]) {
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)").run(id, slug, slug, now, now);
  db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, 'tok', ?, ?)").run(`dom_${id}`, id, host, now, now);
}

db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_adm_a", "tenant_a", "uid_adm_a", "adm@kgkite.ac.in", "Admin A", "admin", now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_fac_a", "tenant_a", "uid_fac_a", "fac@kgkite.ac.in", "Faculty A", "faculty", now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_stu_a", "tenant_a", "uid_stu_a", "stu@kgkite.ac.in", "Student A", "student", now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_stu_b", "tenant_b", "uid_stu_b", "stub@kgkite.ac.in", "Student B", "student", now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_del_target", "tenant_a", "uid_del_target_12345", "del@kgkite.ac.in", "Del Target", "student", now, now,
);

// KV mock & shared/private files
const kvStore = new Map();
const kvMock = {
  async put(k, v) { kvStore.set(k, v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v); },
  async get(k) { return kvStore.get(k) ?? null; },
  async delete(k) { kvStore.delete(k); },
};
const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
kvStore.set("tenant_a/file_comp_img.png", pngBytes.buffer.slice(0));
kvStore.set("tenant_a/file_priv_gen.png", pngBytes.buffer.slice(0));
db.prepare("INSERT INTO tenant_files (id, tenant_id, uploaded_by_uid, original_filename, stored_filename, storage_path, mime_type, size_bytes, purpose, created_at) VALUES (?, ?, ?, ?, ?, ?, 'image/png', 9, 'component_image', ?)").run(
  "file_comp_img", "tenant_a", "uid_adm_a", "comp.png", "file_comp_img.png", "tenant_a/file_comp_img.png", now,
);
db.prepare("INSERT INTO tenant_files (id, tenant_id, uploaded_by_uid, original_filename, stored_filename, storage_path, mime_type, size_bytes, purpose, created_at) VALUES (?, ?, ?, ?, ?, ?, 'image/png', 9, 'general', ?)").run(
  "file_priv_gen", "tenant_a", "uid_adm_a", "priv.png", "file_priv_gen.png", "tenant_a/file_priv_gen.png", now,
);

// Seed 3 POs, 3 audit_logs, 3 account_deletion_jobs, 3 email_logs for pagination tests
for (let i = 1; i <= 3; i++) {
  const ts = `2026-12-18T11:00:0${i}Z`;
  db.prepare("INSERT INTO purchase_orders (id, tenant_id, po_number, supplier_name, quantity, total_cost, status, created_at) VALUES (?, 'tenant_a', ?, 'Sup', 1, 10, 'delivered', ?)").run(`po_${i}`, `PO-${i}`, ts);
  db.prepare("INSERT INTO audit_logs (id, tenant_id, user_id, action, created_at) VALUES (?, 'tenant_a', 'prof_adm_a', 'act', ?)").run(`aud_${i}`, ts);
  db.prepare("INSERT INTO account_deletion_jobs (tenant_id, profile_id, op_id, firebase_uid, status, created_at, updated_at) VALUES ('tenant_a', 'p', ?, 'uid_x', 'pending', ?, ?)").run(`op_${i}`, ts, ts);
  db.prepare("INSERT INTO email_logs (id, tenant_id, recipient_email, subject, status, created_at) VALUES (?, 'tenant_a', 'a@kgkite.ac.in', 'Sub', 'sent', ?)").run(`eml_${i}`, ts);
}

let failReturnRequestsQuery = false;
const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    return {
      args: [],
      bind(...params) { this.args = params.map((p) => (p === undefined ? null : p)); return this; },
      async all() {
        if (failReturnRequestsQuery && sql.includes("FROM return_requests")) throw new Error("Simulated D1 error");
        return { results: stmt.all(...this.args) };
      },
      async first() {
        if (failReturnRequestsQuery && sql.includes("FROM return_requests")) throw new Error("Simulated D1 error");
        return stmt.get(...this.args) ?? null;
      },
      async run() {
        const info = stmt.run(...this.args);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "stage2-kid-1";
const env = {
  DB: d1,
  FILES_KV: kvMock,
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  ALLOWED_ORIGINS: ORIGIN,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  OTP_HMAC_SECRET: "stage2-otp-secret",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  DEV_REVOKED_UIDS: "",
};

function makeJwt(uid, email) {
  const nowSec = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "stage2-kid-1" })).toString("base64url");
  const p = Buffer.from(JSON.stringify({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, uid, sub: uid, email, email_verified: true, iat: nowSec, exp: nowSec + 3600 })).toString("base64url");
  const sig = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}

async function callApi(method, pathAndQuery, { host = HOST_A, token = "", body = undefined } = {}) {
  const pathOnly = pathAndQuery.split("?")[0];
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${pathOnly}|${host}|${ts}|${nonce}`).digest("hex");
  const headers = { "x-tenant-host": host, "x-tenant-host-ts": ts, "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig, origin: ORIGIN };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  return await worker.fetch(new Request(`https://${host}${pathAndQuery}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }), env);
}

clearJwksCache();
const tokAdmA = makeJwt("uid_adm_a", "adm@kgkite.ac.in");
const tokFacA = makeJwt("uid_fac_a", "fac@kgkite.ac.in");
const tokStuA = makeJwt("uid_stu_a", "stu@kgkite.ac.in");
const tokStuB = makeJwt("uid_stu_b", "stub@kgkite.ac.in");

// 1. HIGH-01: Shared component_image accessible to Student/Faculty in same tenant, denied cross-tenant, private general denied
assert.equal((await callApi("GET", "/api/storage/files/file_comp_img", { token: tokStuA })).status, 200);
assert.equal((await callApi("GET", "/api/storage/files/file_comp_img", { token: tokFacA })).status, 200);
assert.equal((await callApi("GET", "/api/storage/files/file_comp_img", { host: HOST_B, token: tokStuB })).status, 404);
assert.equal((await callApi("GET", "/api/storage/files/file_priv_gen", { token: tokStuA })).status, 403);
assert.equal((await callApi("GET", "/api/storage/files/file_priv_gen", { token: tokFacA })).status, 403);
assert.equal((await callApi("GET", "/api/storage/files/file_priv_gen", { token: tokAdmA })).status, 200);
console.log("PASS: HIGH-01 Shared component_image access & private general file protection");

// 2. HIGH-02: Failed D1 history check aborts DELETE /api/profiles/:id without deleting profile
failReturnRequestsQuery = true;
const delFailRes = await callApi("DELETE", "/api/profiles/prof_del_target", { token: tokAdmA });
assert.equal(delFailRes.status, 500);
failReturnRequestsQuery = false;
const stillExists = db.prepare("SELECT id FROM profiles WHERE id = 'prof_del_target'").get();
assert.ok(stillExists, "Profile must NOT be deleted when return_requests history query fails");
console.log("PASS: HIGH-02 Profile deletion aborts on D1 history check error");

// 3. HIGH-03: Cursor pagination for POs, activity logs, account deletions, tenant-admin audit & email logs
for (const ep of [
  "/api/purchase-orders",
  "/api/activity-logs",
  "/api/account-deletions",
  "/api/tenant-admin/audit-logs",
  "/api/tenant-admin/email-logs",
]) {
  const r1 = await callApi("GET", `${ep}?limit=2`, { token: tokAdmA });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.items.length, 2);
  assert.equal(j1.has_more, true);
  assert.ok(j1.next_cursor);
  const r2 = await callApi("GET", `${ep}?limit=2&cursor=${encodeURIComponent(j1.next_cursor)}`, { token: tokAdmA });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.items.length, 1);
  assert.equal(j2.has_more, false);
}
console.log("PASS: HIGH-03 Cursor pagination across POs, activity logs, deletions, and tenant logs");

// 4. HIGH-04: 100-item import accepted, 101-item import rejected with 400 before DB writes
const comp100 = Array.from({ length: 100 }, (_, i) => ({ name: `ImpComp-${i}`, category: "MCU", total_stock: 5 }));
const comp101 = Array.from({ length: 101 }, (_, i) => ({ name: `OverComp-${i}`, category: "MCU", total_stock: 5 }));
assert.equal((await callApi("POST", "/api/admin/components/import/confirm", { token: tokAdmA, body: { items: comp101 } })).status, 400);
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM components WHERE tenant_id = 'tenant_a'").get().c, 0);
assert.equal((await callApi("POST", "/api/admin/components/import/confirm", { token: tokAdmA, body: { items: comp100 } })).status, 200);
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM components WHERE tenant_id = 'tenant_a'").get().c, 100);

const po101 = Array.from({ length: 101 }, (_, i) => ({ name: `Item-${i}`, quantity: 1, unit_cost: 10 }));
const poBefore = db.prepare("SELECT COUNT(*) AS c FROM purchase_orders WHERE tenant_id = 'tenant_a'").get().c;
assert.equal((await callApi("POST", "/api/purchases/import/confirm", { token: tokAdmA, body: { po_number: "PO-101", supplier_name: "S", items: po101 } })).status, 400);
assert.equal(db.prepare("SELECT COUNT(*) AS c FROM purchase_orders WHERE tenant_id = 'tenant_a'").get().c, poBefore);
const po100 = Array.from({ length: 100 }, (_, i) => ({ name: `Item-${i}`, quantity: 1, unit_cost: 10 }));
assert.equal((await callApi("POST", "/api/purchases/import/confirm", { token: tokAdmA, body: { po_number: "PO-100", supplier_name: "S", items: po100 } })).status, 200);
console.log("PASS: HIGH-04 100-item acceptance & 101-item 400 rejection without DB writes");

// 5. MED-01: pagination.ts fails closed in production if secret missing
await assert.rejects(
  () => parseTimestampPagination(new URL("https://x.test/api/requests"), "tenant_a", "requests", { ENVIRONMENT: "production" }),
  /Cursor signing secret not configured/,
);
await assert.rejects(
  () => buildTimestampCursor("tenant_a", "requests", now, "id1", { ENVIRONMENT: "production" }),
  /Cursor signing secret not configured/,
);
console.log("PASS: MED-01 pagination.ts fails closed in production without secret");

// 6. MED-02: Positional tenant_id placeholder verification in assertScopedSql & tdb.batch
assert.throws(
  () => assertScopedSql("SELECT * FROM components WHERE id = ? AND tenant_id = ?", "tenant_a", ["tenant_a", "wrong_tid"]),
  /Placeholder parameter at tenant_id/,
);
assert.throws(
  () => assertScopedSql("INSERT INTO components (id, tenant_id, name) VALUES (?, ?, ?)", "tenant_a", ["tenant_a", "wrong_tid", "X"]),
  /Scoped INSERT tenant_id parameter/,
);
const tdbA = new TenantScopedDB("tenant_a", d1);
await assert.rejects(
  () => tdbA.batch([
    { sql: "UPDATE components SET available_stock = 1 WHERE id = ? AND tenant_id = ?", params: ["c1", "tenant_a"] },
    { sql: "UPDATE components SET available_stock = 1 WHERE id = ? AND tenant_id = ?", params: ["tenant_a", "tenant_b"] },
  ]),
  /Placeholder parameter at tenant_id/,
);
console.log("PASS: MED-02 Positional tenant_id SQL guard & mixed-tenant batch rejection");

console.log("ALL STAGE 2 SAFETY REMEDIATION BACKEND TESTS PASSED");
