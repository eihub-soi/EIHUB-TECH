import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-batch-deact-hmac-key-000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "127.0.0.1";
const ALLOWED_ORIGIN = "https://testcase-ei.vercel.app";

const db = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
  "../migrations/0011_components_is_active.sql",
  "../migrations/0012_stock_entries_history.sql",
  "../migrations/0013_stock_entries_grouping.sql",
  "../migrations/0014_single_institution_cleanup.sql",
  "../migrations/0015_consolidate_schema_migrations.sql",
  "../migrations/0024_profile_suspension_metadata.sql",
]) {
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = "2026-12-29T10:00:00Z";
db.prepare("INSERT INTO departments (id, name, normalized_name, is_active) VALUES (?, ?, ?, 1)").run(
  "dept_ece", "ECE", "ece",
);
db.prepare("INSERT INTO batches (id, start_year, end_year, name, normalized_name, department_id, department_name, is_active, created_at, updated_at) VALUES (?, 2024, 2028, ?, ?, ?, ?, 1, ?, ?)").run(
  "batch_1", "2024–2028", "2024–2028", "dept_ece", "ECE", now, now,
);
db.prepare("INSERT INTO batches (id, start_year, end_year, name, normalized_name, department_id, department_name, is_active, created_at, updated_at) VALUES (?, 2025, 2029, ?, ?, ?, ?, 1, ?, ?)").run(
  "batch_2", "2025–2029", "2025–2029", "dept_ece", "ECE", now, now,
);
db.prepare("INSERT INTO batches (id, start_year, end_year, name, normalized_name, department_id, department_name, is_active, created_at, updated_at) VALUES (?, 2023, 2027, ?, ?, ?, ?, 1, ?, ?)").run(
  "batch_fail", "2023–2027", "2023–2027", "dept_ece", "ECE", now, now,
);

// Admin & Faculty (even if batch_id were set on a staff row, staff must never be suspended)
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'admin', 'ECE', 1, ?, ?)").run(
  "prof_adm", "uid_adm", "adm@kgkite.ac.in", "Admin User", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, batch_id, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'faculty', 'ECE', 'batch_1', 1, ?, ?)").run(
  "prof_fac", "uid_fac", "fac@kgkite.ac.in", "Faculty User", now, now,
);

// Students in batch_1 (2 active + 1 already manually suspended)
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, batch_id, batch_name, register_number, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'ECE', 'batch_1', '2024–2028', '711724106001', 1, ?, ?)").run(
  "stu_b1_1", "uid_stu_b1_1", "stu1@kgkite.ac.in", "Batch1 Student One", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, batch_id, batch_name, register_number, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'ECE', 'batch_1', '2024–2028', '711724106002', 1, ?, ?)").run(
  "stu_b1_2", "uid_stu_b1_2", "stu2@kgkite.ac.in", "Batch1 Student Two", now, now,
);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, batch_id, batch_name, register_number, is_active, suspended_reason, suspended_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'ECE', 'batch_1', '2024–2028', '711724106003', 0, 'Manual disciplinary suspension', '2026-12-01T09:00:00Z', ?, ?)").run(
  "stu_b1_manual", "uid_stu_b1_manual", "stumanual@kgkite.ac.in", "Batch1 Manual Susp", now, now,
);

// Student in batch_2 (other batch)
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, batch_id, batch_name, register_number, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'ECE', 'batch_2', '2025–2029', '711725106001', 1, ?, ?)").run(
  "stu_b2_1", "uid_stu_b2_1", "stub2@kgkite.ac.in", "Batch2 Student", now, now,
);

// Student in batch_fail (for atomic rollback test)
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, batch_id, batch_name, register_number, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'ECE', 'batch_fail', '2023–2027', '711723106001', 1, ?, ?)").run(
  "stu_fail_1", "uid_stu_fail_1", "stufail@kgkite.ac.in", "BatchFail Student", now, now,
);

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "batch-deact-kid";
const jwksJson = JSON.stringify({ keys: [jwk] });

function makeJwt(uid, email) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const hdr = b64({ alg: "RS256", typ: "JWT", kid: "batch-deact-kid" });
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

let forceAuditFailure = false;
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
        if (forceAuditFailure && sql.includes("INSERT INTO audit_logs")) {
          throw new Error("Simulated D1 audit write failure");
        }
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
    return api;
  },
  async batch(stmts) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      db.exec("COMMIT");
      return out;
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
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
    "x-edge-host": HOST,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
    origin: ALLOWED_ORIGIN,
  });
  if (token) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  const req = new Request(`https://${HOST}${pathAndQuery}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json, text };
}

clearJwksCache();
const admToken = makeJwt("uid_adm", "adm@kgkite.ac.in");
const facToken = makeJwt("uid_fac", "fac@kgkite.ac.in");
const stuB1Token = makeJwt("uid_stu_b1_1", "stu1@kgkite.ac.in");
const stuB2Token = makeJwt("uid_stu_b2_1", "stub2@kgkite.ac.in");

// 7. Unauthorized Student API calls rejected
const unauthDeact = await callApi("POST", "/api/batches/batch_1/deactivate", { token: stuB1Token });
assert.equal(unauthDeact.status, 403, "Student must not deactivate batch");
const unauthAct = await callApi("POST", "/api/batches/batch_1/activate", { token: stuB1Token });
assert.equal(unauthAct.status, 403, "Student must not activate batch");
const unauthPut = await callApi("PUT", "/api/batches/batch_1", { token: stuB1Token, body: { is_active: false } });
assert.equal(unauthPut.status, 403, "Student must not PUT deactivate batch");

// 1 & 2. Deactivate batch_1 containing multiple students (via Faculty)
const deactRes = await callApi("POST", "/api/batches/batch_1/deactivate", { token: facToken });
assert.equal(deactRes.status, 200);
assert.equal(deactRes.json.is_active, false);
assert.equal(deactRes.json.suspended_students_count, 2);

const stu1Row = db.prepare("SELECT is_active, suspended_reason, suspended_at FROM profiles WHERE id = 'stu_b1_1'").get();
const stu2Row = db.prepare("SELECT is_active, suspended_reason, suspended_at FROM profiles WHERE id = 'stu_b1_2'").get();
const stuManualRow = db.prepare("SELECT is_active, suspended_reason, suspended_at FROM profiles WHERE id = 'stu_b1_manual'").get();
assert.equal(stu1Row.is_active, 0);
assert.equal(stu1Row.suspended_reason, "Academic batch deactivated");
assert.ok(stu1Row.suspended_at, "stu1 suspended_at populated");
assert.equal(stu2Row.is_active, 0);
assert.equal(stu2Row.suspended_reason, "Academic batch deactivated");
assert.equal(stuManualRow.is_active, 0);
assert.equal(stuManualRow.suspended_reason, "Manual disciplinary suspension", "Existing manual reason must be preserved");
assert.equal(stuManualRow.suspended_at, "2026-12-01T09:00:00Z");

// 3 & 4. Other batch students + Faculty/Admin remain active
const stuB2Row = db.prepare("SELECT is_active, suspended_reason FROM profiles WHERE id = 'stu_b2_1'").get();
const facRow = db.prepare("SELECT is_active FROM profiles WHERE id = 'prof_fac'").get();
const admRow = db.prepare("SELECT is_active FROM profiles WHERE id = 'prof_adm'").get();
assert.equal(stuB2Row.is_active, 1);
assert.equal(stuB2Row.suspended_reason, null);
assert.equal(facRow.is_active, 1);
assert.equal(admRow.is_active, 1);

// 5. Affected students appear in Admin Suspended Users API
const adminProfilesRes = await callApi("GET", "/api/admin/profiles", { token: admToken });
assert.equal(adminProfilesRes.status, 200);
const listed = adminProfilesRes.json.items || adminProfilesRes.json;
const listedStu1 = listed.find((p) => p.id === "stu_b1_1");
assert.ok(listedStu1);
assert.equal(Boolean(listedStu1.is_active), false);
assert.equal(listedStu1.suspended_reason, "Academic batch deactivated");
assert.ok(listedStu1.suspended_at);

// Suspended student API call rejected, while batch_2 student still works
const suspCall = await callApi("GET", "/api/profiles", { token: stuB1Token });
assert.equal(suspCall.status, 403);
const activeB2Call = await callApi("GET", "/api/profiles", { token: stuB2Token });
assert.equal(activeB2Call.status, 200);

// 6. Repeated deactivation is idempotent and preserves timestamps/reasons
const firstSuspAt = stu1Row.suspended_at;
const repeatRes = await callApi("POST", "/api/batches/batch_1/deactivate", { token: admToken });
assert.equal(repeatRes.status, 200);
assert.equal(repeatRes.json.suspended_students_count, 0);
const stu1AfterRepeat = db.prepare("SELECT suspended_reason, suspended_at FROM profiles WHERE id = 'stu_b1_1'").get();
assert.equal(stu1AfterRepeat.suspended_reason, "Academic batch deactivated");
assert.equal(stu1AfterRepeat.suspended_at, firstSuspAt);

// 8. Atomic rollback on failure
forceAuditFailure = true;
const failRes = await callApi("POST", "/api/batches/batch_fail/deactivate", { token: admToken });
assert.equal(failRes.status, 500);
forceAuditFailure = false;
const failBatchRow = db.prepare("SELECT is_active FROM batches WHERE id = 'batch_fail'").get();
const failStuRow = db.prepare("SELECT is_active, suspended_reason FROM profiles WHERE id = 'stu_fail_1'").get();
assert.equal(failBatchRow.is_active, 1, "Batch must remain active after rollback");
assert.equal(failStuRow.is_active, 1, "Student must remain active after rollback");
assert.equal(failStuRow.suspended_reason, null);

// 9. Batch reactivation automatically reactivates ONLY batch-deactivated students, preserves manual suspensions & other batches, and rolls back atomically on failure
const reactRes = await callApi("POST", "/api/batches/batch_1/activate", { token: facToken });
assert.equal(reactRes.status, 200);
assert.equal(reactRes.json.is_active, true);
assert.equal(reactRes.json.reactivated_students_count, 2);

const stu1PostReact = db.prepare("SELECT is_active, suspended_reason, suspended_at FROM profiles WHERE id = 'stu_b1_1'").get();
const stu2PostReact = db.prepare("SELECT is_active, suspended_reason, suspended_at FROM profiles WHERE id = 'stu_b1_2'").get();
const stuManualPostReact = db.prepare("SELECT is_active, suspended_reason, suspended_at FROM profiles WHERE id = 'stu_b1_manual'").get();
assert.equal(stu1PostReact.is_active, 1, "Batch-deactivated student 1 must be automatically reactivated");
assert.equal(stu1PostReact.suspended_reason, null);
assert.equal(stu1PostReact.suspended_at, null);
assert.equal(stu2PostReact.is_active, 1, "Batch-deactivated student 2 must be automatically reactivated");
assert.equal(stu2PostReact.suspended_reason, null);
assert.equal(stu2PostReact.suspended_at, null);
assert.equal(stuManualPostReact.is_active, 0, "Manually suspended student must remain suspended");
assert.equal(stuManualPostReact.suspended_reason, "Manual disciplinary suspension");
assert.equal(stuManualPostReact.suspended_at, "2026-12-01T09:00:00Z");
assert.equal((await callApi("GET", "/api/profiles", { token: stuB1Token })).status, 200);

// Repeated activation is idempotent (0 additional reactivations)
const repeatActRes = await callApi("POST", "/api/batches/batch_1/activate", { token: admToken });
assert.equal(repeatActRes.status, 200);
assert.equal(repeatActRes.json.reactivated_students_count, 0);

// Suspended Users list now excludes reactivated students and still includes manually suspended student
const adminProfilesAfterReact = await callApi("GET", "/api/admin/profiles", { token: admToken });
assert.equal(adminProfilesAfterReact.status, 200);
const listedAfter = adminProfilesAfterReact.json.items || adminProfilesAfterReact.json;
assert.equal(Boolean(listedAfter.find((p) => p.id === "stu_b1_1").is_active), true);
assert.equal(Boolean(listedAfter.find((p) => p.id === "stu_b1_manual").is_active), false);

// Atomic rollback on activation failure (deactivate batch_fail first, then fail audit on activate)
assert.equal((await callApi("POST", "/api/batches/batch_fail/deactivate", { token: admToken })).status, 200);
forceAuditFailure = true;
const failActRes = await callApi("POST", "/api/batches/batch_fail/activate", { token: admToken });
assert.equal(failActRes.status, 500);
forceAuditFailure = false;
const failBatchAfterAct = db.prepare("SELECT is_active FROM batches WHERE id = 'batch_fail'").get();
const failStuAfterAct = db.prepare("SELECT is_active, suspended_reason FROM profiles WHERE id = 'stu_fail_1'").get();
assert.equal(failBatchAfterAct.is_active, 0, "Batch must remain inactive after activation rollback");
assert.equal(failStuAfterAct.is_active, 0, "Student must remain suspended after activation rollback");
assert.equal(failStuAfterAct.suspended_reason, "Academic batch deactivated");

console.log("ALL BATCH DEACTIVATION & STUDENT SUSPENSION TESTS PASSED (10/10)");
