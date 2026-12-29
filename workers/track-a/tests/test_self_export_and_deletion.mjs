import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import worker from "../src/index.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";
import { claimAndRunDeletionJob } from "../src/routes_workflows.ts";
import { AppDB } from "../src/db.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(__dirname, "../migrations");

const db = new DatabaseSync(":memory:");
for (const file of fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
  const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
  for (const stmt of sql.split(/;\s*\n/).map((s) => s.trim()).filter(Boolean)) {
    try {
      db.exec(stmt);
    } catch (err) {
      if (!String(err?.message || "").includes("duplicate column name")) throw err;
    }
  }
}

const d1 = {
  prepare(sql) {
    let bound = [];
    return {
      bind(...args) { bound = args; return this; },
      async first() { const r = db.prepare(sql).get(...bound); return r === undefined ? null : r; },
      async all() { return { results: db.prepare(sql).all(...bound), success: true, meta: { changes: 0 } }; },
      async run() { const i = db.prepare(sql).run(...bound); return { success: true, meta: { changes: i.changes ?? 0 } }; },
    };
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
const kid = "test-kid-32";
const signingKey = "test-edge-key-32-0123456789abcdef";
const projectId = "eihub-track-a-staging";
const nowSec = Math.floor(Date.now() / 1000);

function makeJwt(uid, email) {
  const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const header = b64u({ alg: "RS256", typ: "JWT", kid });
  const payload = b64u({
    iss: `https://securetoken.google.com/${projectId}`,
    aud: projectId,
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), privateKey).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

const saPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const env = {
  DB: d1,
  ENVIRONMENT: "staging",
  FIREBASE_PROJECT_ID: projectId,
  FIREBASE_API_KEY: "test-firebase-api-key",
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
    type: "service_account",
    project_id: projectId,
    private_key_id: "sa-kid-1",
    private_key: saPem,
    client_email: `firebase-adminsdk@${projectId}.iam.gserviceaccount.com`,
    token_uri: "https://oauth2.googleapis.com/token",
  }),
  ALLOWED_ORIGINS: "http://localhost:5173",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: signingKey,
  R2_ENABLED: "false",
};

const now = new Date().toISOString();
// Seed 2 students, 1 component, 1 returned request + request_items + return_request + return_request_items for Student A, plus 1 request for Student B
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'EIE', 1, ?, ?)").run("stu_a", "fb_uid_stu_a_0001", "stua@kgkite.ac.in", "Student A", now, now);
db.prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 'student', 'EIE', 1, ?, ?)").run("stu_b", "fb_uid_stu_b_0002", "stub@kgkite.ac.in", "Student B Secret", now, now);
db.prepare("INSERT INTO components (id, name, category, total_stock, available_stock, created_at, updated_at) VALUES ('cmp_1', 'Oscilloscope', 'Lab', 10, 10, ?, ?)").run(now, now);
db.prepare("INSERT INTO requests (id, request_code, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES ('req_a', 'REQ-A1', 'stu_a', 'cmp_1', 2, 'returned', 'Lab test', ?, ?)").run(now, now);
db.prepare("INSERT INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES ('ri_a1', 'req_a', 'cmp_1', 2, 2, 2, 'returned', ?, ?)").run(now, now);
db.prepare("INSERT INTO return_requests (id, return_code, original_request_id, original_request_code, student_id, status, condition, student_remarks, submitted_at, created_at, updated_at) VALUES ('ret_a', 'RET-A1', 'req_a', 'REQ-A1', 'stu_a', 'approved', 'Good', 'All good', ?, ?, ?)").run(now, now, now);
db.prepare("INSERT INTO return_request_items (id, return_request_id, request_item_id, component_id, return_qty, approved_qty, created_at) VALUES ('rri_a1', 'ret_a', 'ri_a1', 'cmp_1', 2, 2, ?)").run(now);
db.prepare("INSERT INTO notifications (id, user_id, title, message, is_read, created_at) VALUES ('not_a1', 'stu_a', 'Returned', 'Done', 0, ?)").run(now);

// Student B's private request & notification
db.prepare("INSERT INTO requests (id, request_code, student_id, component_id, quantity, status, notes, requested_at, created_at) VALUES ('req_b', 'REQ-B1', 'stu_b', 'cmp_1', 1, 'pending', 'Private B', ?, ?)").run(now, now);
db.prepare("INSERT INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at) VALUES ('ri_b1', 'req_b', 'cmp_1', 1, 0, 0, 'pending', ?, ?)").run(now, now);

let firebaseDeleteCalledFor = [];
let simulateFirebaseDown = false;
const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  if (url.includes("googleapis.com") && url.includes("jwk")) {
    return new Response(JSON.stringify({ keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] }), {
      status: 200,
      headers: { "cache-control": "public, max-age=3600" },
    });
  }
  if (url === "https://oauth2.googleapis.com/token") {
    return new Response(JSON.stringify({ access_token: "mock-sa-token", expires_in: 3600 }), { status: 200 });
  }
  if (url.includes("identitytoolkit.googleapis.com") && url.includes("accounts:lookup")) {
    return new Response(
      JSON.stringify({ users: [{ localId: "fb_uid_stu_a_0001", validSince: String(nowSec - 100) }] }),
      { status: 200 },
    );
  }
  if (url.includes("identitytoolkit.googleapis.com") && url.includes("accounts:delete")) {
    if (simulateFirebaseDown) return new Response("Firebase down", { status: 503 });
    const body = JSON.parse(init.body);
    firebaseDeleteCalledFor.push(body.localId);
    return new Response(JSON.stringify({ kind: "identitytoolkit#DeleteAccountResponse" }), { status: 200 });
  }
  throw new Error(`Unexpected fetch: ${url}`);
};

async function callApi(method, pathStr, token, bodyObj) {
  const urlObj = new URL(`http://localhost:5173${pathStr}`);
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const host = "localhost";
  const sig = crypto.createHmac("sha256", signingKey).update(`${method}|${urlObj.pathname}|${host}|${ts}|${nonce}`).digest("hex");
  const headers = {
    origin: "http://localhost:5173",
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
    "content-type": "application/json",
  };
  if (token) headers.authorization = `Bearer ${token}`;
  return worker.fetch(
    new Request(urlObj.toString(), {
      method,
      headers,
      body: bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined,
    }),
    env,
  );
}

try {
  clearRateLimitBucketsForTests();
  const tokA = makeJwt("fb_uid_stu_a_0001", "stua@kgkite.ac.in");

  // 1. Unauthenticated export rejected (401)
  const unauth = await callApi("GET", "/api/profiles/me/export");
  assert.equal(unauth.status, 401);

  // 2. Student A exports complete data (query-param tampering ignored; includes request_items & return_request_items, excludes Student B)
  const expRes = await callApi("GET", "/api/profiles/me/export?user_id=stu_b&id=stu_b", tokA);
  if (expRes.status !== 200) {
    throw new Error(`Expected 200, got ${expRes.status}: ${await expRes.text()}`);
  }
  const exp = await expRes.json();
  assert.equal(exp.schema_version, "1.0");
  assert.equal(exp.profile.id, "stu_a");
  assert.equal(exp.requests.length, 1);
  assert.equal(exp.requests[0].id, "req_a");
  assert.equal(exp.request_items.length, 1);
  assert.equal(exp.request_items[0].id, "ri_a1");
  assert.equal(exp.request_items[0].component_name, "Oscilloscope");
  assert.equal(exp.return_requests.length, 1);
  assert.equal(exp.return_requests[0].id, "ret_a");
  assert.equal(exp.return_request_items.length, 1);
  assert.equal(exp.return_request_items[0].id, "rri_a1");
  assert.equal(exp.notifications.length, 1);
  assert.ok(!JSON.stringify(exp).includes("stu_b"), "Must never leak Student B data");
  assert.ok(!JSON.stringify(exp).includes("REQ-B1"), "Must never leak Student B requests");

  // 3. Deletion requires explicit DELETE confirmation
  const badConfirm = await callApi("POST", "/api/profiles/me/delete", tokA, { confirm_text: "yes" });
  assert.equal(badConfirm.status, 400);

  // 4. Active request blocks deletion (409)
  db.prepare("UPDATE requests SET status = 'approved' WHERE id = 'req_a'").run();
  const activeBlock = await callApi("POST", "/api/profiles/me/delete", tokA, { confirm_text: "DELETE" });
  assert.equal(activeBlock.status, 409);
  db.prepare("UPDATE requests SET status = 'returned' WHERE id = 'req_a'").run();

  // 5. Interrupted Firebase deletion -> D1 profile deleted, job pending, then safely resumes!
  simulateFirebaseDown = true;
  const delPending = await callApi("POST", "/api/profiles/me/delete", tokA, { confirm_text: "DELETE" });
  assert.equal(delPending.status, 200);
  const delPendingJson = await delPending.json();
  assert.equal(delPendingJson.d1_deleted, true);
  assert.equal(delPendingJson.firebase_deleted, false);
  assert.equal(delPendingJson.status, "pending_auth_cleanup");

  // Deleted user cannot access /api/profiles/me/export anymore!
  const afterDelAccess = await callApi("GET", "/api/profiles/me/export", tokA);
  assert.equal(afterDelAccess.status, 403);

  // Resume interrupted job via claimAndRunDeletionJob
  simulateFirebaseDown = false;
  const appDb = new AppDB(d1);
  const resumed = await claimAndRunDeletionJob("del_self_stu_a", true, appDb, d1, env);
  assert.equal(resumed.status, "completed");
  assert.equal(resumed.auth_done, true);
  assert.deepEqual(firebaseDeleteCalledFor, ["fb_uid_stu_a_0001"]);

  // Idempotent repeat call to claimAndRunDeletionJob returns completed without calling Firebase again
  const repeatJob = await claimAndRunDeletionJob("del_self_stu_a", true, appDb, d1, env);
  assert.equal(repeatJob.idempotent, true);
  assert.equal(firebaseDeleteCalledFor.length, 1);

  // Verify shared inventory & Student B & institutional request history remain intact
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM components WHERE id = 'cmp_1'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE id = 'stu_b'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM requests WHERE id = 'req_a'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM request_items WHERE id = 'ri_a1'").get().c, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM notifications WHERE user_id = 'stu_a'").get().c, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM profiles WHERE id = 'stu_a'").get().c, 0);

  console.log("ALL #32 DATA EXPORT & SELF-SERVICE DELETION TESTS PASSED (13/13)");
} finally {
  globalThis.fetch = origFetch;
}
