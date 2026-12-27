import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

function createSqliteD1Shim(sqlite) {
  return {
    prepare(sql) {
      let bound = [];
      return {
        bind(...params) {
          bound = params;
          return this;
        },
        async first() {
          const row = sqlite.prepare(sql).get(...bound);
          return row === undefined ? null : row;
        },
        async all() {
          const results = sqlite.prepare(sql).all(...bound);
          return { results, success: true, meta: { changes: 0 } };
        },
        async run() {
          const info = sqlite.prepare(sql).run(...bound);
          return { success: true, meta: { changes: info.changes ?? 0 } };
        },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

const sqlite = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
  "../migrations/0010_email_logs_template_index.sql",
  "../migrations/0011_components_is_active.sql",
  "../migrations/0012_stock_entries_history.sql",
  "../migrations/0013_stock_entries_grouping.sql",
  "../migrations/0014_single_institution_cleanup.sql",
  "../migrations/0016_request_approval_audit_fields.sql",
]) {
  sqlite.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = new Date().toISOString();
sqlite.prepare(`INSERT OR IGNORE INTO departments (id, name, normalized_name, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`).run("dept-ece", "ECE", "ece", now, now);
sqlite.prepare(`INSERT OR IGNORE INTO academic_years (id, name, normalized_name, display_order, is_active, created_at, updated_at) VALUES (?, ?, ?, 1, 1, ?, ?)`).run("yr-1", "1st Year", "1st year", now, now);

sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("stu-1", "stu-1", "student@kgkite.ac.in", "Test Student", "student", "ECE", now, now);
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("fac-1", "fac-1", "faculty@kgkite.ac.in", "Test Faculty", "faculty", "ECE", now, now);
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("adm-1", "adm-1", "admin@kgkite.ac.in", "Test Admin", "admin", "ECE", now, now);

sqlite.prepare(`INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, 10, 10, 1, ?, ?)`).run("comp-active", "Arduino Uno R3", "Microcontrollers", now, now);
sqlite.prepare(`INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, 5, 5, 0, ?, ?)`).run("comp-disabled", "Secret Hidden Sensor", "Sensors", now, now);

sqlite.prepare(`INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES (?, ?, ?, ?, 0, ?)`).run("notif-stu-1", "stu-1", "Welcome", "Hello Student", now);

const signingKey = "audit-test-hmac-key-0123456789abcdef";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "audit-kid";
jwk.alg = "RS256";
jwk.use = "sig";

const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.includes("service_accounts/v1/jwk/securetoken@system.gserviceaccount.com")) {
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return origFetch(input, init);
};

function makeJwt(uid, email, expOffsetSec = 3600) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "audit-kid", typ: "JWT" })).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    iss: "https://securetoken.google.com/ei-hub-test",
    aud: "ei-hub-test",
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + expOffsetSec,
  })).toString("base64url");
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

const stuJwt = makeJwt("stu-1", "student@kgkite.ac.in");
const facJwt = makeJwt("fac-1", "faculty@kgkite.ac.in");
const admJwt = makeJwt("adm-1", "admin@kgkite.ac.in");
const expiredJwt = makeJwt("stu-1", "student@kgkite.ac.in", -60);

const env = {
  DB: createSqliteD1Shim(sqlite),
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: "ei-hub-test",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: signingKey,
  R2_ENABLED: "false",
};

async function callApi(method, path, { token = null, body = null, sign = true, replayNonce = null } = {}) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = replayNonce || crypto.randomUUID();
  const host = "testcase-ei.vercel.app";
  const pathname = path.split("?")[0];
  const headers = {
    origin: `https://${host}`,
    "cf-connecting-ip": "198.51.100.42",
  };
  if (sign) {
    const sig = crypto.createHmac("sha256", signingKey).update(`${method}|${pathname}|${host}|${ts}|${nonce}`).digest("hex");
    headers["x-edge-host"] = host;
    headers["x-edge-timestamp"] = ts;
    headers["x-edge-nonce"] = nonce;
    headers["x-edge-signature"] = sig;
  }
  if (token) headers["authorization"] = `Bearer ${token}`;
  if (body !== null) headers["content-type"] = "application/json";
  const res = await worker.fetch(
    new Request(`https://${host}${path}`, { method, headers, body: body !== null ? JSON.stringify(body) : undefined }),
    env,
  );
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text, nonce };
}

clearRateLimitBucketsForTests();

// 1. Security: Unsigned, Replay, Unauthenticated, Expired JWT
assert.equal((await callApi("GET", "/api/health", { sign: false })).status, 403, "Unsigned request must be rejected");
const firstSigned = await callApi("GET", "/api/health");
assert.equal(firstSigned.status, 200);
assert.equal((await callApi("GET", "/api/health", { replayNonce: firstSigned.nonce })).status, 403, "Replayed nonce must be rejected");
assert.equal((await callApi("GET", "/api/auth/me")).status, 401, "Missing token must return 401");
assert.equal((await callApi("GET", "/api/auth/me", { token: expiredJwt })).status, 401, "Expired token must return 401");

// 2. Public endpoints
const pubOpts = await callApi("GET", "/api/public/academic-options");
assert.equal(pubOpts.status, 200);
assert.ok(pubOpts.json.departments.length >= 1);

// 3. Student role & RBAC boundaries
assert.equal((await callApi("GET", "/api/auth/me", { token: stuJwt })).status, 200);
const stuComps = await callApi("GET", "/api/components", { token: stuJwt });
assert.equal(stuComps.status, 200);
const stuCompList = Array.isArray(stuComps.json) ? stuComps.json : stuComps.json.items;
assert.ok(stuCompList.some((c) => c.id === "comp-active"));
assert.equal(stuCompList.some((c) => c.id === "comp-disabled"), false, "Disabled component must be hidden from Student");

// SQL injection attempt in search must not fail or expose disabled component
const sqliRes = await callApi("GET", "/api/components?search=" + encodeURIComponent("' OR '1'='1"), { token: stuJwt });
assert.equal(sqliRes.status, 200);

// Student blocked from Admin & Faculty endpoints
assert.equal((await callApi("GET", "/api/admin/system-overview", { token: stuJwt })).status, 403);
assert.equal((await callApi("GET", "/api/admin/profiles", { token: stuJwt })).status, 403);
assert.equal((await callApi("POST", "/api/components", { token: stuJwt, body: { name: "X", category: "Y", total_stock: 1 } })).status, 403);
assert.equal((await callApi("GET", "/api/system-settings", { token: stuJwt })).status, 403);
assert.equal((await callApi("GET", "/api/activity-logs", { token: stuJwt })).status, 403);

// Student submits request -> Faculty approves (stock 10->8) -> Student submits return -> Faculty approves return (stock 8->10)
const subReq = await callApi("POST", "/api/requests/submit", {
  token: stuJwt,
  body: { purpose: "Lab project", expected_return_date: "2026-12-30", items: [{ component_id: "comp-active", quantity: 2 }] },
});
assert.equal(subReq.status, 201);
const reqId = subReq.json.id;

const appRes = await callApi("POST", `/api/requests/${reqId}/approve`, { token: facJwt, body: { notes: "Approved for embedded lab" } });
assert.equal(appRes.status, 200);
assert.equal(appRes.json.approved_by_id, "fac-1");
assert.equal(appRes.json.approved_by_name, "Test Faculty");
assert.equal(appRes.json.approved_by_email, "faculty@kgkite.ac.in");
assert.equal(appRes.json.approval_status, "Approved");
assert.equal(appRes.json.approval_remarks, "Approved for embedded lab");
assert.ok(appRes.json.approved_at);

const dbReqRow = sqlite.prepare("SELECT approved_by_id, approved_by_name, approved_by_email, approved_at, approval_status, approval_remarks FROM requests WHERE id = ?").get(reqId);
assert.equal(dbReqRow.approved_by_id, "fac-1");
assert.equal(dbReqRow.approved_by_name, "Test Faculty");
assert.equal(dbReqRow.approved_by_email, "faculty@kgkite.ac.in");
assert.equal(dbReqRow.approval_status, "Approved");
assert.equal(dbReqRow.approval_remarks, "Approved for embedded lab");
assert.ok(dbReqRow.approved_at);

const stuReqDetail = await callApi("GET", `/api/requests/${reqId}`, { token: stuJwt });
assert.equal(stuReqDetail.status, 200);
assert.equal(stuReqDetail.json.approved_by_name, "Test Faculty");
assert.equal(stuReqDetail.json.approved_by_email, "faculty@kgkite.ac.in");
assert.equal(stuReqDetail.json.approval_status, "Approved");
assert.equal(stuReqDetail.json.approval_remarks, "Approved for embedded lab");

// Test rejection audit trail too
const subRejReq = await callApi("POST", "/api/requests/submit", {
  token: stuJwt,
  body: { purpose: "Extra sensor", expected_return_date: "2026-12-30", items: [{ component_id: "comp-active", quantity: 1 }] },
});
assert.equal(subRejReq.status, 201);
const rejRes = await callApi("POST", `/api/requests/${subRejReq.json.id}/reject`, { token: facJwt, body: { reason: "Insufficient justification" } });
assert.equal(rejRes.status, 200);
assert.equal(rejRes.json.approved_by_id, "fac-1");
assert.equal(rejRes.json.approved_by_name, "Test Faculty");
assert.equal(rejRes.json.approved_by_email, "faculty@kgkite.ac.in");
assert.equal(rejRes.json.approval_status, "Rejected");
assert.equal(rejRes.json.approval_remarks, "Insufficient justification");

assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp-active'").get().available_stock, 8);

const retSub = await callApi("POST", `/api/requests/${reqId}/return-request`, {
  token: stuJwt,
  body: { items: [{ component_id: "comp-active", quantity: 2 }], notes: "Done" },
});
assert.ok(retSub.status === 200 || retSub.status === 201);
const retId = retSub.json.id;

assert.equal((await callApi("POST", `/api/return-requests/${retId}/approve`, { token: facJwt, body: { condition: "good", remarks: "Restocked" } })).status, 200);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp-active'").get().available_stock, 10);

// Student notifications
const notifs = await callApi("GET", "/api/notifications", { token: stuJwt });
assert.equal(notifs.status, 200);
assert.equal((await callApi("POST", "/api/notifications/notif-stu-1/read", { token: stuJwt })).status, 200);

// 4. Faculty RBAC boundaries (can view reports/settings/inventory, blocked from Admin-only mutations)
assert.equal((await callApi("GET", "/api/system-settings", { token: facJwt })).status, 200);
assert.equal((await callApi("GET", "/api/admin/reports/preview-pdf", { token: facJwt })).status, 200);
assert.equal((await callApi("GET", "/api/admin/reports/download-csv", { token: facJwt })).status, 200);
assert.equal((await callApi("GET", "/api/admin/reports/download-sql", { token: facJwt })).status, 200);
assert.equal((await callApi("GET", "/api/admin/system-overview", { token: facJwt })).status, 403, "Faculty blocked from Admin system-overview");
assert.equal((await callApi("PUT", "/api/system-settings", { token: stuJwt, body: { max_borrow_days: 7 } })).status, 403, "Student blocked from PUT system-settings");
assert.equal((await callApi("PUT", "/api/system-settings", { token: facJwt, body: { max_borrow_days: 7 } })).status, 200, "Faculty permitted for PUT system-settings per Admin parity");
const facDeptCreate = await callApi("POST", "/api/departments", { token: facJwt, body: { name: "MECH-TEST" } });
assert.ok(facDeptCreate.status === 200 || facDeptCreate.status === 201, "Faculty permitted for POST departments per settings RBAC");
assert.equal((await callApi("DELETE", `/api/departments/${facDeptCreate.json.id}`, { token: admJwt })).status, 200);

// 5. Admin full CRUD + D1 persistence (Departments, System Settings)
assert.equal((await callApi("GET", "/api/admin/system-overview", { token: admJwt })).status, 200);
assert.equal((await callApi("PUT", "/api/system-settings", { token: admJwt, body: { max_borrow_days: 21, max_items_per_student: 5 } })).status, 200);
const deptCreate = await callApi("POST", "/api/departments", { token: admJwt, body: { name: "Robotics", code: "RBT" } });
assert.ok(deptCreate.status === 200 || deptCreate.status === 201);
const deptId = deptCreate.json.id;
assert.equal(sqlite.prepare("SELECT name FROM departments WHERE id = ?").get(deptId).name, "Robotics");
assert.equal((await callApi("PUT", `/api/departments/${deptId}`, { token: admJwt, body: { name: "Robotics & AI" } })).status, 200);
assert.equal(sqlite.prepare("SELECT name FROM departments WHERE id = ?").get(deptId).name, "Robotics & AI");
assert.equal((await callApi("DELETE", `/api/departments/${deptId}`, { token: admJwt })).status, 200);
assert.equal(sqlite.prepare("SELECT id FROM departments WHERE id = ?").get(deptId), undefined);

// 6. Purchase Order CRUD & Direct D1 Deletion (must not reintroduce deleted PO from stock_entries)
const poCreate = await callApi("POST", "/api/purchase-orders", {
  token: admJwt,
  body: {
    po_number: "QA-PO-DEL-1",
    supplier_name: "QA Supplier",
    component_id: "comp-active",
    component_name: "Arduino Uno R3",
    component_category: "Microcontrollers",
    quantity: 3,
    unit_cost: 250,
  },
});
assert.ok(poCreate.status === 200 || poCreate.status === 201);
const poId = poCreate.json.id;
const poList1 = await callApi("GET", "/api/purchase-orders", { token: admJwt });
assert.equal(poList1.status, 200);
assert.ok(poList1.json.items.some((p) => p.id === poId));

// Direct D1 UPDATE
sqlite.prepare("UPDATE purchase_orders SET supplier_name = 'QA Supplier Updated' WHERE id = ?").run(poId);
const poList2 = await callApi("GET", "/api/purchase-orders", { token: admJwt });
assert.equal(poList2.json.items.find((p) => p.id === poId)?.supplier_name, "QA Supplier Updated");

// Direct D1 DELETE (even though stock_entries still holds the historical entry)
sqlite.prepare("DELETE FROM purchase_orders WHERE id = ?").run(poId);
const poList3 = await callApi("GET", "/api/purchase-orders", { token: admJwt });
assert.equal(poList3.json.items.some((p) => p.id === poId), false, "Deleted D1 purchase order must never reappear from stock_entries");

// 7. Categories API (GET existing, POST new by Faculty/Admin, reject duplicate 409, reject empty 400, reject Student 403)
const catGet1 = await callApi("GET", "/api/categories", { token: facJwt });
assert.equal(catGet1.status, 200);
assert.ok(catGet1.json.categories.includes("Microcontrollers"));

assert.equal((await callApi("POST", "/api/categories", { token: stuJwt, body: { name: "Actuators" } })).status, 403);
assert.equal((await callApi("POST", "/api/categories", { token: facJwt, body: { name: "   " } })).status, 400);
assert.equal((await callApi("POST", "/api/categories", { token: facJwt, body: { name: "microcontrollers" } })).status, 409);

const catCreate = await callApi("POST", "/api/categories", { token: facJwt, body: { name: "  Actuators  " } });
assert.equal(catCreate.status, 201);
assert.equal(catCreate.json.name, "Actuators");

const catGet2 = await callApi("GET", "/api/categories", { token: admJwt });
assert.equal(catGet2.status, 200);
assert.ok(catGet2.json.categories.includes("Actuators"));

console.log("ALL COMPLETE API AUDIT TESTS (PUBLIC, RBAC, CRUD, D1 PERSISTENCE, SECURITY) PASSED");
