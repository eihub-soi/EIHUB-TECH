import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-batch-mgmt-hmac-key-0000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "tenant-batch.test";
const ALLOWED_ORIGIN = "https://testcase-ei.vercel.app";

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

const now = "2026-12-19T10:00:00Z";
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)").run(
  "tenant_a", "ta", "Tenant A", now, now,
);
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, 'tok', ?, ?)").run(
  "dom_a", "tenant_a", HOST, now, now,
);
db.prepare("INSERT INTO departments (id, tenant_id, name, normalized_name, is_active) VALUES (?, ?, ?, ?, 1)").run(
  "dept_cse", "tenant_a", "Computer Science & Engineering (CSE)", "computer science & engineering (cse)",
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_adm", "tenant_a", "uid_adm", "adm@kgkite.ac.in", "Admin", "admin", "CSE", now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_fac", "tenant_a", "uid_fac", "fac@kgkite.ac.in", "Faculty", "faculty", "CSE", now, now,
);
db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)").run(
  "prof_stu", "tenant_a", "uid_stu", "stu@kgkite.ac.in", "Student", "student", "CSE", now, now,
);

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "batch-kid-1";
const jwksJson = JSON.stringify({ keys: [jwk] });

function makeJwt(uid, email) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const hdr = b64({ alg: "RS256", typ: "JWT", kid: "batch-kid-1" });
  const pay = b64({
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    auth_time: nowSec - 60,
  });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${hdr}.${pay}`), privateKey).toString("base64url");
  return `${hdr}.${pay}.${sig}`;
}

const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    let params = [];
    const api = {
      bind(...args) {
        params = args;
        return api;
      },
      async first() {
        return stmt.get(...params) ?? null;
      },
      async all() {
        return { results: stmt.all(...params) };
      },
      async run() {
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
    return api;
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const env = {
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  DEV_JWKS_JSON: jwksJson,
  ALLOWED_ORIGINS: ALLOWED_ORIGIN,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  R2_ENABLED: "false",
  DISABLE_EMAIL_SENDING: "true",
  DB: d1,
};

async function callApi(method, pathAndQuery, { token, body } = {}) {
  const pathOnly = pathAndQuery.split("?")[0];
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${pathOnly}|${HOST}|${ts}|${nonce}`).digest("hex");
  const headers = new Headers({
    host: HOST,
    origin: ALLOWED_ORIGIN,
    "x-edge-host": HOST,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  });
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  const req = new Request(`https://${HOST}${pathAndQuery}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  return worker.fetch(req, env, { waitUntil() {}, passThroughOnException() {} });
}

clearJwksCache();
const tokAdm = makeJwt("uid_adm", "adm@kgkite.ac.in");
const tokFac = makeJwt("uid_fac", "fac@kgkite.ac.in");
const tokStu = makeJwt("uid_stu", "stu@kgkite.ac.in");

// 1. Student has no access to /api/batches
assert.equal((await callApi("GET", "/api/batches", { token: tokStu })).status, 403);
assert.equal((await callApi("POST", "/api/batches", { token: tokStu, body: { start_year: 2024, end_year: 2028 } })).status, 403);

// 2. Year range validation & duplicate prevention
assert.equal((await callApi("POST", "/api/batches", { token: tokAdm, body: { start_year: 2028, end_year: 2024 } })).status, 400);
assert.equal((await callApi("POST", "/api/batches", { token: tokAdm, body: { start_year: 2024, end_year: 2040 } })).status, 400);

const createRes1 = await callApi("POST", "/api/batches", {
  token: tokFac,
  body: { start_year: 2024, end_year: 2028, department_id: "dept_cse" },
});
assert.equal(createRes1.status, 200);
const b1 = await createRes1.json();
assert.equal(b1.name, "2024–2028");
assert.equal(b1.department_id, "dept_cse");
assert.equal(b1.is_active, true);

// Duplicate batch blocked
assert.equal(
  (await callApi("POST", "/api/batches", { token: tokAdm, body: { start_year: 2024, end_year: 2028, department_id: "dept_cse" } })).status,
  409,
);

// Create second inactive batch & test public academic-options returns only active batches
const createRes2 = await callApi("POST", "/api/batches", {
  token: tokAdm,
  body: { start_year: 2025, end_year: 2029, is_active: false },
});
assert.equal(createRes2.status, 200);
const b2 = await createRes2.json();
assert.equal(b2.is_active, false);

const pubOpts = await (await callApi("GET", "/api/public/academic-options")).json();
assert.equal(pubOpts.batches.length, 1);
assert.equal(pubOpts.batches[0].id, b1.id);

// 3. Profile batch validation: reject invalid or inactive batch
assert.equal(
  (await callApi("PUT", "/api/profiles/prof_stu", { token: tokAdm, body: { batch_id: "batch-nonexistent" } })).status,
  400,
);
assert.equal(
  (await callApi("PUT", "/api/profiles/prof_stu", { token: tokAdm, body: { batch_id: b2.id } })).status,
  400,
);

// Assign active batch to student
const assignRes = await callApi("PUT", "/api/profiles/prof_stu", {
  token: tokAdm,
  body: { batch_id: b1.id },
});
assert.equal(assignRes.status, 200);

// Verify student_count on GET /api/batches
const listBatches = await (await callApi("GET", "/api/batches", { token: tokFac })).json();
const b1Listed = listBatches.find((x) => x.id === b1.id);
assert.equal(b1Listed.student_count, 1);

// 4. Batch details endpoint: department-wise student distribution
const detRes = await callApi("GET", `/api/batches/${b1.id}/details`, { token: tokFac });
assert.equal(detRes.status, 200);
const detJson = await detRes.json();
assert.equal(detJson.total_students, 1);
assert.equal(detJson.department_distribution.length, 1);
assert.equal(detJson.department_distribution[0].department_name, "CSE");
assert.equal(detJson.department_distribution[0].total_students, 1);

// 5. Batch deactivation blocks student login/authenticated access, keeps Admin/Faculty active, and reactivation restores access
assert.equal((await callApi("GET", "/api/auth/me", { token: tokStu })).status, 200);
assert.equal((await callApi("PUT", `/api/batches/${b1.id}`, { token: tokAdm, body: { is_active: false } })).status, 200);

const blockedMe = await callApi("GET", "/api/auth/me", { token: tokStu });
assert.equal(blockedMe.status, 403);
const blockedBody = await blockedMe.json();
assert.equal(blockedBody.detail, "User account is inactive.");
assert.equal((await callApi("GET", "/api/profiles", { token: tokStu })).status, 403);

// Admin & Faculty are never blocked by student batch deactivation
assert.equal((await callApi("GET", "/api/auth/me", { token: tokAdm })).status, 200);
assert.equal((await callApi("GET", "/api/auth/me", { token: tokFac })).status, 200);

// Reactivating the batch does NOT automatically unsuspend students; Admin must explicitly reactivate them
assert.equal((await callApi("PUT", `/api/batches/${b1.id}`, { token: tokFac, body: { is_active: true } })).status, 200);
assert.equal((await callApi("GET", "/api/auth/me", { token: tokStu })).status, 403);
assert.equal((await callApi("POST", "/api/profiles/prof_stu/activate", { token: tokAdm })).status, 200);
assert.equal((await callApi("GET", "/api/auth/me", { token: tokStu })).status, 200);

// 6. Editing batch updates student's batch_name
const editRes = await callApi("PUT", `/api/batches/${b1.id}`, {
  token: tokAdm,
  body: { start_year: 2024, end_year: 2027 },
});
assert.equal(editRes.status, 200);
const stuRow = db.prepare("SELECT batch_id, batch_name FROM profiles WHERE id = 'prof_stu'").get();
assert.equal(stuRow.batch_id, b1.id);
assert.equal(stuRow.batch_name, "2024–2027");

// 7. Department & Academic Year CRUD + Delete protection
const deptCreate = await callApi("POST", "/api/departments", { token: tokAdm, body: { name: "Biomedical Engineering" } });
assert.equal(deptCreate.status, 200);
const createdDept = await deptCreate.json();
assert.equal((await callApi("PUT", `/api/departments/${createdDept.id}`, { token: tokFac, body: { is_active: false } })).status, 200);
assert.equal((await callApi("DELETE", `/api/departments/${createdDept.id}`, { token: tokAdm })).status, 200);

const yrCreate = await callApi("POST", "/api/academic-years", { token: tokFac, body: { name: "5th Year" } });
assert.equal(yrCreate.status, 200);
const createdYr = await yrCreate.json();
assert.equal((await callApi("PUT", `/api/academic-years/${createdYr.id}`, { token: tokAdm, body: { is_active: false } })).status, 200);
assert.equal((await callApi("DELETE", `/api/academic-years/${createdYr.id}`, { token: tokFac })).status, 200);

// 8. Delete protection when referenced by student; unreferenced batch deletes cleanly
assert.equal((await callApi("DELETE", `/api/batches/${b1.id}`, { token: tokAdm })).status, 400);
assert.equal((await callApi("DELETE", `/api/batches/${b2.id}`, { token: tokAdm })).status, 200);

console.log("ALL BATCH MANAGEMENT & STUDENT INTEGRATION TESTS PASSED");
