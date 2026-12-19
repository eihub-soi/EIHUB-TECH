import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-req-na-hmac-key-00000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";
const OTHER_HOST = "other.local";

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

const tsIso = "2026-01-01T00:00:00Z";
db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_kgisl_eihub", "kgisl", "KGISL Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_kgisl", "tenant_kgisl_eihub", HOST, "tok_kgisl", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_other", "other", "Other Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_other", "tenant_other", OTHER_HOST, "tok_other", tsIso, tsIso,
);

const insertProfile = db.prepare(
  "INSERT OR REPLACE INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, register_number, department, year_of_study, phone, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
);
insertProfile.run("prof_stu1", "tenant_kgisl_eihub", "uid_stu1", "stu1@kgkite.ac.in", "Student One", "student", "711722106001", "ECE", "3rd Year", "9998887771", tsIso, tsIso);
insertProfile.run("prof_stu2", "tenant_kgisl_eihub", "uid_stu2", "stu2@kgkite.ac.in", "Student Two", "student", "711722106002", "CSE", "2nd Year", "9998887772", tsIso, tsIso);
insertProfile.run("prof_fac", "tenant_kgisl_eihub", "uid_fac", "fac@kgkite.ac.in", "Faculty Reviewer", "faculty", null, "ECE", null, "9998887773", tsIso, tsIso);
insertProfile.run("prof_adm", "tenant_kgisl_eihub", "uid_adm", "adm@kgkite.ac.in", "Admin Reviewer", "admin", null, "SOI", null, "9998887774", tsIso, tsIso);
insertProfile.run("prof_other_stu", "tenant_other", "uid_other_stu", "ostu@other.edu", "Other Student", "student", "999001", "EEE", "1st Year", "1112223334", tsIso, tsIso);

db.prepare(
  "INSERT OR REPLACE INTO components (id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
).run("comp_s201", "tenant_kgisl_eihub", "Raspberry Pi 5", "SBC", "8GB RAM", 10, 10, "Lab A", "https://cdn.example.org/rpi5.png", tsIso, tsIso);
db.prepare(
  "INSERT OR REPLACE INTO components (id, tenant_id, name, category, description, total_stock, available_stock, location, image_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
).run("comp_other", "tenant_other", "Other Board", "MCU", "Other", 5, 5, "Lab Z", "", tsIso, tsIso);

// Legacy request with missing/deleted component & profile (must remain readable)
db.prepare(
  "INSERT OR REPLACE INTO requests (id, tenant_id, request_code, verification_token, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
).run("req_legacy_orphan", "tenant_kgisl_eihub", "REQ-LEG-1", "tok_leg_1", "deleted_stu", "deleted_comp", 2, "Legacy lab note", tsIso, tsIso);

function wrapD1(sqliteDb) {
  return {
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
    prepare(sql) {
      const stmt = sqliteDb.prepare(sql);
      return {
        args: [],
        bind(...params) {
          this.args = params.map((p) => (p === undefined ? null : p));
          return this;
        },
        async first() { return stmt.get(...this.args) ?? null; },
        async all() { return { results: stmt.all(...this.args) }; },
        async run() { return { meta: { changes: stmt.run(...this.args).changes } }; },
      };
    },
  };
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "req-na-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

function signJwt(claims) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "req-na-kid" });
  const p = b64u({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, iat: now, exp: now + 3600, ...claims });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function edgeHeaders(method, urlPath, host = HOST) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${urlPath}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": String(ts), "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

// Replicate PendingRequests.tsx parseRequestDetails() to verify end-to-end parsing
function parseRequestDetails(purposeStr) {
  if (!purposeStr) return { purpose: "", fromDate: "", toDate: "", projectGuide: "", description: "" };
  const result = { purpose: "", fromDate: "", toDate: "", projectGuide: "", description: "" };
  for (const line of purposeStr.split("\n")) {
    if (line.startsWith("Project Purpose:")) result.purpose = line.replace("Project Purpose:", "").trim();
    else if (line.startsWith("From Date:")) result.fromDate = line.replace("From Date:", "").trim();
    else if (line.startsWith("To Date:")) result.toDate = line.replace("To Date:", "").trim();
    else if (line.startsWith("Project Guide:")) result.projectGuide = line.replace("Project Guide:", "").trim();
    else if (line.startsWith("Description:")) result.description = line.replace("Description:", "").trim();
  }
  return result;
}

const env = {
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  DB: wrapD1(db),
  FILES_KV: { async get() { return null; }, async put() {}, async delete() {} },
};

clearJwksCache();

const stu1Tok = signJwt({ uid: "uid_stu1", sub: "uid_stu1", email: "stu1@kgkite.ac.in", email_verified: true });
const facTok = signJwt({ uid: "uid_fac", sub: "uid_fac", email: "fac@kgkite.ac.in", email_verified: true });
const admTok = signJwt({ uid: "uid_adm", sub: "uid_adm", email: "adm@kgkite.ac.in", email_verified: true });
const otherStuTok = signJwt({ uid: "uid_other_stu", sub: "uid_other_stu", email: "ostu@other.edu", email_verified: true });

const fullNotes = "Project Purpose: Autonomous Rover\nFrom Date: 2026-12-11\nTo Date: 2026-12-20\nTo Time: 05:00 PM\nProject Guide: Dr. Priya\nDescription: Testing obstacle avoidance sensors";

// 1, 3, 4, 5, 9: Student submits frontend payload (attempting to spoof student_id=prof_stu2 must use authenticated prof_stu1)
const rSub1 = await worker.fetch(
  new Request(`https://${HOST}/api/requests/submit`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", "/api/requests/submit"), authorization: `Bearer ${stu1Tok}`, "content-type": "application/json" },
    body: JSON.stringify({ student_id: "prof_stu2", component_id: "comp_s201", quantity: 3, notes: fullNotes }),
  }),
  env,
);
assert.equal(rSub1.status, 201);
const sub1 = await rSub1.json();
assert.equal(sub1.component_id, "comp_s201");
assert.equal(sub1.quantity, 3);
assert.equal(sub1.notes, fullNotes);

// 2: Backward-compatible submission using { purpose, items }
const rSub2 = await worker.fetch(
  new Request(`https://${HOST}/api/requests/submit`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", "/api/requests/submit"), authorization: `Bearer ${stu1Tok}`, "content-type": "application/json" },
    body: JSON.stringify({ purpose: "Legacy Items Payload", items: [{ component_id: "comp_s201", quantity: 2 }] }),
  }),
  env,
);
assert.equal(rSub2.status, 201);
const sub2 = await rSub2.json();
assert.equal(sub2.component_id, "comp_s201");
assert.equal(sub2.quantity, 2);

// 6, 7, 8: Missing component_id, invalid quantity, cross-tenant component rejection
for (const badBody of [
  { quantity: 1, notes: "Missing comp" },
  { component_id: "none", quantity: 1, notes: "None comp" },
  { component_id: "comp_other", quantity: 1, notes: "Cross-tenant comp" },
  { component_id: "comp_s201", quantity: 0, notes: "Zero qty" },
  { component_id: "comp_s201", quantity: -2, notes: "Neg qty" },
  { component_id: "comp_s201", quantity: 1.5, notes: "Float qty" },
]) {
  const rBad = await worker.fetch(
    new Request(`https://${HOST}/api/requests/submit`, {
      method: "POST",
      headers: { ...edgeHeaders("POST", "/api/requests/submit"), authorization: `Bearer ${stu1Tok}`, "content-type": "application/json" },
      body: JSON.stringify(badBody),
    }),
    env,
  );
  assert.equal(rBad.status, 400, `Expected 400 for ${JSON.stringify(badBody)}`);
}

// 10-17, 21, 22: Faculty and Admin retrieve complete request (student, component, notes/purpose aliases, parsed details, legacy orphan)
for (const tok of [facTok, admTok]) {
  const rList = await worker.fetch(
    new Request(`https://${HOST}/api/requests`, { headers: { ...edgeHeaders("GET", "/api/requests"), authorization: `Bearer ${tok}` } }),
    env,
  );
  assert.equal(rList.status, 200, `Expected 200, got ${rList.status}: ${await rList.clone().text()}`);
  const { items } = await rList.json();
  const found = items.find((x) => x.id === sub1.id);
  assert.ok(found, "Submitted request must be visible");
  assert.equal(found.student_id, "prof_stu1");
  assert.equal(found.student_name, "Student One");
  assert.equal(found.student_register_no, "711722106001");
  assert.equal(found.component_name, "Raspberry Pi 5");
  assert.equal(found.component_category, "SBC");
  assert.equal(found.component_image, "https://cdn.example.org/rpi5.png");
  assert.equal(found.quantity, 3);
  assert.equal(found.notes, fullNotes);
  assert.equal(found.purpose, fullNotes);
  const parsed = parseRequestDetails(found.purpose);
  assert.equal(parsed.purpose, "Autonomous Rover");
  assert.equal(parsed.fromDate, "2026-12-11");
  assert.equal(parsed.toDate, "2026-12-20");
  assert.equal(parsed.projectGuide, "Dr. Priya");
  assert.equal(parsed.description, "Testing obstacle avoidance sensors");

  // 13: Legacy orphan request remains readable
  const orphan = items.find((x) => x.id === "req_legacy_orphan");
  assert.ok(orphan);
  assert.equal(orphan.notes, "Legacy lab note");
  assert.equal(orphan.purpose, "Legacy lab note");
}

// 19: Faculty approves sub1 -> preserves student_id, component_id, quantity, notes; returns approver_name
const rApp = await worker.fetch(
  new Request(`https://${HOST}/api/requests/${sub1.id}/approve`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", `/api/requests/${sub1.id}/approve`), authorization: `Bearer ${facTok}` },
  }),
  env,
);
assert.equal(rApp.status, 200);
const rDetail1 = await worker.fetch(
  new Request(`https://${HOST}/api/requests/${sub1.id}`, { headers: { ...edgeHeaders("GET", `/api/requests/${sub1.id}`), authorization: `Bearer ${admTok}` } }),
  env,
);
assert.equal(rDetail1.status, 200);
const d1 = await rDetail1.json();
assert.equal(d1.status, "approved");
assert.equal(d1.approver_name, "Faculty Reviewer");
assert.equal(d1.approved_by_name, "Faculty Reviewer");
assert.equal(d1.student_id, "prof_stu1");
assert.equal(d1.component_id, "comp_s201");
assert.equal(d1.quantity, 3);
assert.equal(d1.notes, fullNotes);

// 18 & 20: Admin rejects sub2 with reject_reason -> saved, returned, original student details preserved
const rRej = await worker.fetch(
  new Request(`https://${HOST}/api/requests/${sub2.id}/reject`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", `/api/requests/${sub2.id}/reject`), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
    body: JSON.stringify({ reject_reason: "Lab maintenance window" }),
  }),
  env,
);
assert.equal(rRej.status, 200);
const rejBody = await rRej.json();
assert.equal(rejBody.reject_reason, "Lab maintenance window");
assert.equal(rejBody.rejection_reason, "Lab maintenance window");

const rDetail2 = await worker.fetch(
  new Request(`https://${HOST}/api/requests/${sub2.id}`, { headers: { ...edgeHeaders("GET", `/api/requests/${sub2.id}`), authorization: `Bearer ${facTok}` } }),
  env,
);
const d2 = await rDetail2.json();
assert.equal(d2.status, "rejected");
assert.equal(d2.reject_reason, "Lab maintenance window");
assert.equal(d2.rejection_reason, "Lab maintenance window");
assert.equal(d2.approver_name, "Admin Reviewer");
assert.equal(d2.notes, "Legacy Items Payload");
assert.equal(d2.component_id, "comp_s201");
assert.equal(d2.quantity, 2);

// 23 & 24: Tenant isolation & unauthorized access
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/requests`, { headers: edgeHeaders("GET", "/api/requests") }), env)).status,
  401,
);
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/requests/${sub1.id}/approve`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", `/api/requests/${sub1.id}/approve`), authorization: `Bearer ${stu1Tok}` },
  }), env)).status,
  403,
);
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/requests/${sub1.id}`, {
    headers: { ...edgeHeaders("GET", `/api/requests/${sub1.id}`, HOST), authorization: `Bearer ${otherStuTok}` },
  }), env)).status,
  403,
);

console.log("ALL STAGE 201 REQUEST DETAILS N/A REGRESSION TESTS PASSED");
