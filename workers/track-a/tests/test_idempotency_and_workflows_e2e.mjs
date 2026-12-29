import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker, { clearIdempotencyCacheForTests } from "../src/index.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

function createSqliteD1Shim(sqlite) {
  return {
    prepare(sql) {
      let bound = [];
      return {
        bind(...p) { bound = p; return this; },
        async first() { const r = sqlite.prepare(sql).get(...bound); return r === undefined ? null : r; },
        async all() { return { results: sqlite.prepare(sql).all(...bound), success: true, meta: { changes: 0 } }; },
        async run() { const i = sqlite.prepare(sql).run(...bound); return { success: true, meta: { changes: i.changes ?? 0 } }; },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

const kvStore = new Map();
const kvMock = {
  async get(k) { return kvStore.get(k) ?? null; },
  async put(k, v) { kvStore.set(k, v); },
};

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
  "../migrations/0018_component_extended_fields.sql",
  "../migrations/0019_purchase_order_items.sql",
  "../migrations/0023_realtime_events.sql",
]) {
  sqlite.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = new Date().toISOString();
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("stu-1", "stu-1", "s1@kgkite.ac.in", "Student One", "student", "ECE", now, now);
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("stu-2", "stu-2", "s2@kgkite.ac.in", "Student Two", "student", "ECE", now, now);
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("fac-1", "fac-1", "f1@kgkite.ac.in", "Faculty One", "faculty", "ECE", now, now);
sqlite.prepare(`INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).run("comp-1", "ESP32 DevKit", "Microcontrollers", 10, 10, now, now);

const signingKey = "idem-test-hmac-key-0123456789abcdef";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "idem-kid";

function makeJwt(uid, email) {
  const h = Buffer.from(JSON.stringify({ alg: "RS256", kid: "idem-kid", typ: "JWT" })).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const p = Buffer.from(JSON.stringify({
    iss: "https://securetoken.google.com/ei-hub-idem",
    aud: "ei-hub-idem",
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  })).toString("base64url");
  const s = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url");
  return `${h}.${p}.${s}`;
}

const stu1Tok = makeJwt("stu-1", "s1@kgkite.ac.in");
const stu2Tok = makeJwt("stu-2", "s2@kgkite.ac.in");
const facTok = makeJwt("fac-1", "f1@kgkite.ac.in");

const env = {
  DB: createSqliteD1Shim(sqlite),
  FILES_KV: kvMock,
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: "ei-hub-idem",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://ei-hub.vercel.app",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: signingKey,
  DISABLE_EMAIL_SENDING: "true",
  R2_ENABLED: "false",
};

async function callApi(method, path, token, body = undefined, idemKey = undefined) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const host = "ei-hub.vercel.app";
  const sig = crypto.createHmac("sha256", signingKey).update(`${method}|${path}|${host}|${ts}|${nonce}`).digest("hex");
  const headers = {
    origin: `https://${host}`,
    "cf-connecting-ip": "198.51.100.88",
    authorization: `Bearer ${token}`,
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
    "content-type": "application/json",
  };
  if (idemKey) headers["x-idempotency-key"] = idemKey;
  return worker.fetch(
    new Request(`https://${host}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    }),
    env,
  );
}

clearRateLimitBucketsForTests();
clearIdempotencyCacheForTests();

// 1. Concurrent & retry POST /api/requests with same X-Idempotency-Key creates only 1 request
const reqKey = crypto.randomUUID();
const reqBody = {
  student_id: "stu-1",
  items: [{ component_id: "comp-1", quantity: 3 }],
  purpose: "Idempotency E2E test",
};
const [c1, c2] = await Promise.all([
  callApi("POST", "/api/requests/submit", stu1Tok, reqBody, reqKey),
  callApi("POST", "/api/requests/submit", stu1Tok, reqBody, reqKey),
]);
assert.equal(c1.status, 201);
assert.equal(c2.status, 201);
const c1Json = await c1.json();
const c2Json = await c2.json();
assert.equal(c1Json.id, c2Json.id, "Concurrent duplicate request must return identical request ID");
assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS c FROM requests").get().c), 1);

// Retry after completion replays cached response cleanly
const c3 = await callApi("POST", "/api/requests/submit", stu1Tok, reqBody, reqKey);
assert.equal(c3.status, 201);
assert.equal(c3.headers.get("x-idempotent-replay"), "true");
assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS c FROM requests").get().c), 1);

// Cross-isolate simulation (empty isolate cache & empty KV): deterministic D1 PRIMARY KEY still prevents duplicate request
clearIdempotencyCacheForTests();
kvStore.clear();
const cCrossIsolate = await callApi("POST", "/api/requests/submit", stu1Tok, reqBody, reqKey);
assert.equal(cCrossIsolate.status, 201);
assert.equal(cCrossIsolate.headers.get("x-idempotent-replay"), "true");
assert.equal((await cCrossIsolate.json()).id, c1Json.id);
assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS c FROM requests").get().c), 1);

// Cross-user isolation: stu-2 using the same X-Idempotency-Key must NOT receive stu-1's response
const stu2Res = await callApi("POST", "/api/requests/submit", stu2Tok, { ...reqBody, student_id: "stu-2" }, reqKey);
assert.equal(stu2Res.status, 201);
assert.equal(stu2Res.headers.get("x-idempotent-replay"), null);
const stu2Json = await stu2Res.json();
assert.notEqual(stu2Json.id, c1Json.id);
assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS c FROM requests").get().c), 2);

// 2. Faculty approves request -> concurrent & repeated approvals decrement stock ONLY ONCE (10 -> 7)
const appKey = crypto.randomUUID();
const [a1, a2] = await Promise.all([
  callApi("POST", `/api/requests/${c1Json.id}/approve`, facTok, { reviewed_by: "fac-1", notes: "Approved" }, appKey),
  callApi("POST", `/api/requests/${c1Json.id}/approve`, facTok, { reviewed_by: "fac-1", notes: "Approved" }, appKey),
]);
assert.equal(a1.status, 200);
assert.equal(a2.status, 200);
assert.equal(Number(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp-1'").get().available_stock), 7);

// Different key on already-approved request must be rejected cleanly and NOT double-decrement
const aDupDiffKey = await callApi("POST", `/api/requests/${c1Json.id}/approve`, facTok, { reviewed_by: "fac-1", notes: "Second" }, crypto.randomUUID());
assert.ok(aDupDiffKey.status >= 400);
assert.equal(Number(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp-1'").get().available_stock), 7);

// 3. Student submits return -> concurrent/retry creates only 1 return_request
const reqItemRow = sqlite.prepare("SELECT id FROM request_items WHERE request_id = ?").get(c1Json.id);
const retKey = crypto.randomUUID();
const retBody = {
  student_id: "stu-1",
  condition: "Good Working Condition",
  description: "Returning all 3",
  items: [{ request_item_id: reqItemRow.id, component_id: "comp-1", quantity: 3 }],
};
const [r1, r2] = await Promise.all([
  callApi("POST", `/api/requests/${c1Json.id}/return-request`, stu1Tok, retBody, retKey),
  callApi("POST", `/api/requests/${c1Json.id}/return-request`, stu1Tok, retBody, retKey),
]);
assert.ok(r1.status >= 200 && r1.status < 300);
assert.ok(r2.status >= 200 && r2.status < 300);
assert.equal(Number(sqlite.prepare("SELECT COUNT(*) AS c FROM return_requests WHERE original_request_id = ?").get(c1Json.id).c), 1);
const retRow = sqlite.prepare("SELECT id FROM return_requests WHERE original_request_id = ?").get(c1Json.id);

// 4. Faculty approves return -> concurrent/repeated approvals restore stock ONLY ONCE (7 -> 10)
const retAppKey = crypto.randomUUID();
const [ra1, ra2] = await Promise.all([
  callApi("POST", `/api/return-requests/${retRow.id}/approve`, facTok, { remarks: "Restocked", restock: true }, retAppKey),
  callApi("POST", `/api/return-requests/${retRow.id}/approve`, facTok, { remarks: "Restocked", restock: true }, retAppKey),
]);
assert.equal(ra1.status, 200);
assert.equal(ra2.status, 200);
assert.equal(Number(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp-1'").get().available_stock), 10);

// Different key on already-approved return must NOT double-increment stock
const raDiff = await callApi("POST", `/api/return-requests/${retRow.id}/approve`, facTok, { remarks: "Again", restock: true }, crypto.randomUUID());
assert.ok(raDiff.status >= 400);
assert.equal(Number(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp-1'").get().available_stock), 10);

// 5. Reject second student's request -> stock remains 10
const rejRes = await callApi("POST", `/api/requests/${stu2Json.id}/reject`, facTok, { reviewed_by: "fac-1", reject_reason: "No stock" }, crypto.randomUUID());
assert.equal(rejRes.status, 200);
assert.equal(Number(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp-1'").get().available_stock), 10);

console.log("ALL END-TO-END WORKER IDEMPOTENCY, STOCK CONSISTENCY & WORKFLOW TESTS PASSED");
