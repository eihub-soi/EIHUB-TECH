import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const __workerDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const resolveFromWorker = (rel) => path.resolve(__workerDir, rel);

const sqlite = new DatabaseSync(":memory:");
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
  "../migrations/0016_request_approval_audit_fields.sql",
]) {
  sqlite.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = new Date().toISOString();
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("stu-1", "stu-1", "stu@kgkite.ac.in", "Student", "student", "ECE", now, now);
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("adm-1", "adm-1", "admin@kgkite.ac.in", "Admin", "admin", "ECE", now, now);
sqlite.prepare(`INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, 5, 5, 1, ?, ?)`).run("c1", "=cmd|'/C calc'!A0", "Sensors", now, now);

class D1Mock {
  constructor(db) { this.db = db; }
  prepare(sql) {
    const db = this.db;
    return {
      _p: [],
      bind(...args) { this._p = args; return this; },
      async first() { return db.prepare(sql).get(...this._p) ?? null; },
      async all() { return { results: db.prepare(sql).all(...this._p) }; },
      async run() {
        const info = db.prepare(sql).run(...this._p);
        return { meta: { changes: Number(info?.changes ?? 0) } };
      },
    };
  }
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  }
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const SIGNING_KEY = "test-edge-signing-key-00000000000000000000000000000000";

function b64u(obj) { return Buffer.from(JSON.stringify(obj)).toString("base64url"); }
function makeJwt(uid, email) {
  const n = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "test-kid" });
  const p = b64u({ iss: "https://securetoken.google.com/test-proj", aud: "test-proj", sub: uid, user_id: uid, email, email_verified: true, iat: n, exp: n + 3600 });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function makeSignedHeaders(method, reqPath, token) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const host = "localhost";
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${reqPath}|${host}|${ts}|${nonce}`).digest("hex");
  return {
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
}

const env = {
  DB: new D1Mock(sqlite),
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: "test-proj",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
};

const stuTok = makeJwt("stu-1", "stu@kgkite.ac.in");
const admTok = makeJwt("adm-1", "admin@kgkite.ac.in");

for (const [ep, tok] of [
  ["/api/requests/submit", stuTok],
  ["/api/components", admTok],
  ["/api/profiles/sync", stuTok],
]) {
  const res = await worker.fetch(
    new Request(`http://localhost${ep}`, {
      method: "POST",
      headers: { ...makeSignedHeaders("POST", ep, tok), "content-type": "application/json" },
      body: "{malformed",
    }),
    env,
  );
  const bodyTxt = await res.text();
  assert.equal(res.status, 400, `${ep} malformed JSON should return 400, got ${res.status}: ${bodyTxt}`);
}
console.log("PASS: 1. Malformed JSON returns 400 instead of 500");

const csvRes = await worker.fetch(
  new Request("http://localhost/api/admin/reports/download-csv?reportType=Inventory%20Report", {
    method: "GET",
    headers: makeSignedHeaders("GET", "/api/admin/reports/download-csv", admTok),
  }),
  env,
);
assert.equal(csvRes.status, 200);
const csvText = await csvRes.text();
assert.ok(csvText.includes(`"'=cmd|'/C calc'!A0"`), "CSV export must neutralize leading '=' formula injection");
console.log("PASS: 2. CSV export neutralizes formula injection");

const vercelCfg = JSON.parse(fs.readFileSync(resolveFromWorker("../../vercel.json"), "utf8"));
assert.ok(Array.isArray(vercelCfg.headers) && vercelCfg.headers.length > 0, "vercel.json must configure security headers");
const headerKeys = new Set(vercelCfg.headers[0].headers.map((h) => h.key.toLowerCase()));
assert.ok(headerKeys.has("x-content-type-options"));
assert.ok(headerKeys.has("x-frame-options"));
assert.ok(headerKeys.has("referrer-policy"));
console.log("PASS: 3. vercel.json security headers verified");

const viteCfg = fs.readFileSync(resolveFromWorker("../../frontend/vite.config.ts"), "utf8");
assert.ok(viteCfg.includes("globIgnores"), "vite.config.ts must configure globIgnores for heavy OCR/PDF binaries");
assert.ok(viteCfg.includes("vendor-ocr"), "vite.config.ts must split tesseract into vendor-ocr");
assert.ok(viteCfg.includes("vendor-pdfjs"), "vite.config.ts must split pdfjs-dist into vendor-pdfjs");
console.log("PASS: 4. vite.config.ts PWA & bundle split verified");

// 5. Student mobile number visibility (Admin/Faculty only, hidden from Students)
sqlite.prepare(`UPDATE profiles SET phone = '+91 9876543210' WHERE id = 'stu-1'`).run();
sqlite.prepare(`INSERT OR IGNORE INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("fac-1", "fac-1", "faculty@kgkite.ac.in", "Faculty", "faculty", "ECE", now, now);
sqlite.prepare(`INSERT INTO requests (id, request_code, verification_token, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES ('req-phone-1', 'REQ-PH-01', 'tok-ph-1', 'stu-1', 'c1', 1, 'pending', 'Phone test', ?, ?)`).run(now, now);
sqlite.prepare(`INSERT INTO return_requests (id, return_code, original_request_id, original_request_code, student_id, status, submitted_at, created_at, updated_at) VALUES ('ret-phone-1', 'RET-PH-01', 'req-phone-1', 'REQ-PH-01', 'stu-1', 'pending', ?, ?, ?)`).run(now, now, now);

const facTok = makeJwt("fac-1", "faculty@kgkite.ac.in");

for (const [roleLabel, tok, expectVisible] of [
  ["Admin", admTok, true],
  ["Faculty", facTok, true],
  ["Student", stuTok, false],
]) {
  const reqRes = await worker.fetch(
    new Request("http://localhost/api/requests/req-phone-1", {
      method: "GET",
      headers: makeSignedHeaders("GET", "/api/requests/req-phone-1", tok),
    }),
    env,
  );
  assert.equal(reqRes.status, 200);
  const reqData = await reqRes.json();
  if (expectVisible) {
    assert.equal(reqData.student_phone, "+91 9876543210", `${roleLabel} must see student_phone on request detail`);
  } else {
    assert.equal(reqData.student_phone, undefined, `${roleLabel} must NOT see student_phone on request detail`);
  }

  const retRes = await worker.fetch(
    new Request("http://localhost/api/return-requests", {
      method: "GET",
      headers: makeSignedHeaders("GET", "/api/return-requests", tok),
    }),
    env,
  );
  assert.equal(retRes.status, 200);
  const retData = await retRes.json();
  const retRow = (retData.items || []).find((r) => r.id === "ret-phone-1");
  assert.ok(retRow, "Return request row must exist");
  if (expectVisible) {
    assert.equal(retRow.student_phone, "+91 9876543210", `${roleLabel} must see student_phone on return requests`);
  } else {
    assert.equal(retRow.student_phone, undefined, `${roleLabel} must NOT see student_phone on return requests`);
  }
}

// Verify UI wiring for clickable tel: link and "Not Provided" fallback
const phoneLinkSrc = fs.readFileSync(resolveFromWorker("../../frontend/src/components/common/StudentPhoneLink.tsx"), "utf8");
assert.ok(phoneLinkSrc.includes("tel:") && phoneLinkSrc.includes("Not Provided"), "StudentPhoneLink must render tel: and Not Provided");
for (const rel of [
  "../../frontend/src/components/common/RequestDetailsModal.tsx",
  "../../frontend/src/pages/faculty/ApprovalHistory.tsx",
  "../../frontend/src/components/common/ReturnRequestsPanel.tsx",
  "../../frontend/src/pages/VerifyReceipt.tsx",
]) {
  const src = fs.readFileSync(resolveFromWorker(rel), "utf8");
  assert.ok(src.includes("StudentPhoneLink"), `${rel} must render StudentPhoneLink`);
}
console.log("PASS: 5. Student mobile number RBAC visibility & UI tel: wiring verified");

// 6. Return Approval Details identity, role, ID, timestamp, remarks & rejection persistence
sqlite.prepare(`UPDATE requests SET status = 'approved', reviewed_by = 'fac-1', reviewed_at = ? WHERE id = 'req-phone-1'`).run(now);
sqlite.prepare(`INSERT OR IGNORE INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES ('ri-ph-1', 'req-phone-1', 'c1', 1, 1, 0, 'approved', ?, ?)`).run(now, now);
sqlite.prepare(`INSERT OR IGNORE INTO return_request_items (id, return_request_id, request_item_id, component_id, return_qty, approved_qty, created_at) VALUES ('rri-ph-1', 'ret-phone-1', 'ri-ph-1', 'c1', 1, 0, ?)`).run(now);

const appRetRes = await worker.fetch(
  new Request("http://localhost/api/return-requests/ret-phone-1/approve", {
    method: "POST",
    headers: { ...makeSignedHeaders("POST", "/api/return-requests/ret-phone-1/approve", facTok), "content-type": "application/json" },
    body: JSON.stringify({ remarks: "Verified hardware intact", restock: true }),
  }),
  env,
);
assert.equal(appRetRes.status, 200);
const appRetJson = await appRetRes.json();
assert.equal(appRetJson.reviewed_by, "fac-1");
assert.equal(appRetJson.reviewed_by_name, "Faculty");
assert.equal(appRetJson.reviewed_by_role, "faculty");
assert.ok(appRetJson.reviewed_at);
assert.equal(appRetJson.faculty_remarks, "Verified hardware intact");

// Verify persisted return approval details on GET /api/requests/:id and GET /api/return-requests
const reqAfterApp = await (await worker.fetch(
  new Request("http://localhost/api/requests/req-phone-1", {
    method: "GET",
    headers: makeSignedHeaders("GET", "/api/requests/req-phone-1", stuTok),
  }),
  env,
)).json();
assert.equal(reqAfterApp.return_reviewed_by_name, "Faculty");
assert.equal(reqAfterApp.return_reviewed_by_role, "faculty");
assert.equal(reqAfterApp.return_reviewed_by_faculty_id, "fac-1");
assert.equal(reqAfterApp.return_history[0].reviewed_by_name, "Faculty");
assert.equal(reqAfterApp.return_history[0].reviewed_by_role, "faculty");
assert.equal(reqAfterApp.return_history[0].faculty_remarks, "Verified hardware intact");

// Verify ReturnApprovalInfoSection wiring
const retAppSecSrc = fs.readFileSync(resolveFromWorker("../../frontend/src/components/common/ReturnApprovalInfoSection.tsx"), "utf8");
assert.ok(retAppSecSrc.includes("Return Approval Details") && retAppSecSrc.includes("Awaiting Faculty Approval"));
for (const rel of [
  "../../frontend/src/components/common/RequestDetailsModal.tsx",
  "../../frontend/src/pages/faculty/ApprovalHistory.tsx",
  "../../frontend/src/components/common/ReturnRequestsPanel.tsx",
  "../../frontend/src/pages/VerifyReceipt.tsx",
]) {
  const src = fs.readFileSync(resolveFromWorker(rel), "utf8");
  assert.ok(src.includes("ReturnApprovalInfoSection"), `${rel} must render ReturnApprovalInfoSection`);
}
console.log("PASS: 6. Return Approval Details API, persistence & UI wiring verified");
