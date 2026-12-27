import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearFirebaseAdminTokenCache } from "../src/firebase_admin.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const { privateKey: jwtPriv, publicKey: jwtPub } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = jwtPub.export({ format: "jwk" });
jwk.kid = "test-kid";
jwk.alg = "RS256";
jwk.use = "sig";

const { privateKey: saPriv } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const saPem = saPriv.export({ format: "pem", type: "pkcs8" }).toString();

const SIGNING_KEY = "test_edge_signing_secret_32_bytes_ok";

function b64u(input) {
  return Buffer.from(input).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function makeJwt(uid, email) {
  const header = b64u(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-kid" }));
  const now = Math.floor(Date.now() / 1000);
  const payload = b64u(JSON.stringify({ iss: "https://securetoken.google.com/ei-hub-9a4a2", aud: "ei-hub-9a4a2", sub: uid, email, iat: now, exp: now + 3600 }));
  const data = `${header}.${payload}`;
  const sig = crypto.sign("RSA-SHA256", Buffer.from(data), jwtPriv);
  return `${data}.${b64u(sig)}`;
}

function signEdge(method, path, host = "testcase-ei.vercel.app") {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`${method.toUpperCase()}|${path}|${host}|${ts}|${nonce}`)
    .digest("hex");
  return { "x-edge-host": host, "x-edge-timestamp": ts, "x-edge-nonce": nonce, "x-edge-signature": sig };
}

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE profiles (id TEXT PRIMARY KEY, firebase_uid TEXT, email TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, department TEXT, batch_id TEXT, batch_name TEXT, is_active INTEGER DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE audit_logs (id VARCHAR(255) PRIMARY KEY, user_id VARCHAR(255), actor_id TEXT, action VARCHAR(255), entity_type TEXT, entity_id TEXT, details TEXT, details_json TEXT, created_at VARCHAR(255));
  CREATE TABLE notifications (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT, message TEXT, is_read INTEGER DEFAULT 0, created_at TEXT NOT NULL);
  CREATE TABLE requests (id TEXT PRIMARY KEY, student_id TEXT, component_id TEXT, quantity INTEGER, status TEXT, return_requested_at TEXT, returned_at TEXT, reviewed_by TEXT, return_reviewed_by TEXT, created_at TEXT);
  CREATE TABLE return_requests (id TEXT PRIMARY KEY, student_id TEXT, reviewed_by TEXT, status TEXT, created_at TEXT);
  CREATE TABLE purchase_orders (id TEXT PRIMARY KEY, po_number TEXT NOT NULL UNIQUE, supplier_name TEXT NOT NULL, component_id TEXT, component_name TEXT, quantity INTEGER NOT NULL, total_cost REAL NOT NULL, purchased_by TEXT, purchased_by_name TEXT, status TEXT NOT NULL, purchased_at TEXT NOT NULL, created_at TEXT NOT NULL);
  CREATE TABLE components (id TEXT PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL, total_stock INTEGER NOT NULL, available_stock INTEGER NOT NULL, is_active INTEGER DEFAULT 1, created_at TEXT, updated_at TEXT);
  CREATE TABLE account_deletion_jobs (profile_id TEXT, op_id TEXT PRIMARY KEY, firebase_uid TEXT, deletion_mode TEXT, requires_auth_cleanup INTEGER, requires_firestore_cleanup INTEGER, auth_done INTEGER, firestore_done INTEGER, status TEXT, attempts INTEGER, max_attempts INTEGER, created_at TEXT, updated_at TEXT);

  INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES
    ('p_adm', 'uid_adm', 'admin@kgkite.ac.in', 'Admin User', 'admin', 'CSE', 1, '2026-01-01', '2026-01-01'),
    ('p_fac', 'uid_fac', 'faculty@kgkite.ac.in', 'Faculty User', 'faculty', 'ECE', 1, '2026-01-01', '2026-01-01'),
    ('p_stu', 'uid_stu', 'student@kgkite.ac.in', 'Student Target', 'student', 'ECE', 1, '2026-01-01', '2026-01-01'),
    ('p_loan', 'uid_loan', 'loan@kgkite.ac.in', 'Borrowed Student', 'student', 'ECE', 0, '2026-01-01', '2026-01-01');
  INSERT INTO notifications (id, user_id, title, message, created_at) VALUES ('n_1', 'p_stu', 'Welcome', 'Hello', '2026-01-01');
  INSERT INTO components (id, name, category, total_stock, available_stock, is_active, created_at, updated_at) VALUES ('c_1', 'ESP32', 'MCU', 10, 10, 1, '2026-01-01', '2026-01-01');
  INSERT INTO purchase_orders (id, po_number, supplier_name, component_id, component_name, quantity, total_cost, purchased_by, purchased_by_name, status, purchased_at, created_at) VALUES ('po_1', 'PO-1', 'Majestronics', 'c_1', 'ESP32', 10, 1000, 'p_stu', 'Student Target', 'received', '2026-01-01', '2026-01-01');
  INSERT INTO requests (id, student_id, component_id, quantity, status, created_at) VALUES ('req_active', 'p_loan', 'c_1', 1, 'approved', '2026-01-01');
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
    async batch(stmts) {
      sqlite.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        sqlite.exec("COMMIT");
        return out;
      } catch (e) {
        sqlite.exec("ROLLBACK");
        throw e;
      }
    },
  },
  FIREBASE_PROJECT_ID: "ei-hub-9a4a2",
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: "sa@ei-hub-9a4a2.iam.gserviceaccount.com", private_key: saPem }),
  EDGE_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const fbCalls = [];
let failFirebaseDeleteCount = 0;
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (u.startsWith("https://oauth2.googleapis.com/token")) {
    return new Response(JSON.stringify({ access_token: "mock_goog_tok", expires_in: 3600 }), { status: 200 });
  }
  if (u.includes("identitytoolkit.googleapis.com")) {
    const body = init.body ? JSON.parse(String(init.body)) : {};
    if (u.endsWith("accounts:delete") && failFirebaseDeleteCount > 0) {
      failFirebaseDeleteCount--;
      return new Response("upstream error", { status: 500 });
    }
    fbCalls.push({ endpoint: u.split("/").pop(), body });
    return new Response(JSON.stringify({ localId: body.localId }), { status: 200 });
  }
  if (u.includes("firestore.googleapis.com")) {
    fbCalls.push({ endpoint: "firestore_delete", url: u });
    return new Response("{}", { status: 200 });
  }
  return origFetch(url, init);
};

const admTok = makeJwt("uid_adm", "admin@kgkite.ac.in");
const facTok = makeJwt("uid_fac", "faculty@kgkite.ac.in");
const stuTok = makeJwt("uid_stu", "student@kgkite.ac.in");

let ip = 10;
async function callApi(method, path, token, body) {
  ip++;
  return worker.fetch(
    new Request(`https://testcase-ei.vercel.app${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "cf-connecting-ip": `203.0.118.${ip}`,
        ...signEdge(method, path.split("?")[0]),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env,
  );
}

clearFirebaseAdminTokenCache();
clearRateLimitBucketsForTests();

// 1. Faculty & Student blocked (403) on suspend, activate, and permanent delete
assert.equal((await callApi("POST", "/api/profiles/p_stu/suspend", facTok)).status, 403);
assert.equal((await callApi("POST", "/api/profiles/p_stu/activate", facTok)).status, 403);
assert.equal((await callApi("DELETE", "/api/profiles/p_stu?permanent=true", facTok)).status, 403);
assert.equal((await callApi("POST", "/api/profiles/p_stu/activate", stuTok)).status, 403);

// 2. Active user cannot be activated again or permanently deleted while active (400)
assert.equal((await callApi("POST", "/api/profiles/p_stu/activate", admTok)).status, 400);
assert.equal((await callApi("DELETE", "/api/profiles/p_stu?permanent=true", admTok)).status, 400);

// 3. Admin suspends p_stu -> Firebase disabled + D1 is_active=0 + audit log
const suspRes = await callApi("POST", "/api/profiles/p_stu/suspend", admTok);
assert.equal(suspRes.status, 200);
assert.equal(sqlite.prepare("SELECT is_active FROM profiles WHERE id = 'p_stu'").get().is_active, 0);
assert.ok(fbCalls.some((c) => c.endpoint === "accounts:update" && c.body.localId === "uid_stu" && c.body.disableUser === true));
assert.ok(sqlite.prepare("SELECT id FROM audit_logs WHERE action = 'profile.suspend' AND entity_id = 'p_stu'").get());

// 4. Admin activates p_stu -> Firebase re-enabled + D1 is_active=1 + role/dept/UID preserved + audit log
const actRes = await callApi("POST", "/api/profiles/p_stu/activate", admTok);
assert.equal(actRes.status, 200);
const stuRow = sqlite.prepare("SELECT firebase_uid, role, department, is_active FROM profiles WHERE id = 'p_stu'").get();
assert.equal(stuRow.is_active, 1);
assert.equal(stuRow.firebase_uid, "uid_stu");
assert.equal(stuRow.role, "student");
assert.equal(stuRow.department, "ECE");
assert.ok(fbCalls.some((c) => c.endpoint === "accounts:update" && c.body.localId === "uid_stu" && c.body.disableUser === false));
assert.ok(sqlite.prepare("SELECT id FROM audit_logs WHERE action = 'profile.activate' AND entity_id = 'p_stu'").get());

// 5. Re-suspend p_stu, test Firebase failure guard (no false success), then permanent delete succeeds
assert.equal((await callApi("POST", "/api/profiles/p_stu/suspend", admTok)).status, 200);
failFirebaseDeleteCount = 2;
const fbFailRes = await callApi("DELETE", "/api/profiles/p_stu?permanent=true", admTok);
assert.equal(fbFailRes.status, 502);
assert.ok(sqlite.prepare("SELECT id FROM profiles WHERE id = 'p_stu'").get(), "Profile must remain in D1 if Firebase deletion fails");

// User with active borrowed component cannot be deleted
assert.equal((await callApi("DELETE", "/api/profiles/p_loan?permanent=true", admTok)).status, 400);

// Successful permanent delete removes Firebase Auth, Firestore doc, D1 profile & notifications, preserves shared PO & components
const permRes = await callApi("DELETE", "/api/profiles/p_stu?permanent=true", admTok);
assert.equal(permRes.status, 200);
const permJson = await permRes.json();
assert.equal(permJson.permanently_deleted, true);
assert.equal(permJson.firebase_deleted, true);
assert.equal(permJson.firestore_deleted, true);
assert.equal(sqlite.prepare("SELECT id FROM profiles WHERE id = 'p_stu'").get(), undefined);
assert.equal(sqlite.prepare("SELECT id FROM notifications WHERE user_id = 'p_stu'").get(), undefined);
assert.ok(fbCalls.some((c) => c.endpoint === "accounts:delete" && c.body.localId === "uid_stu"));
assert.ok(fbCalls.some((c) => c.endpoint === "firestore_delete" && c.url.includes("uid_stu")));
assert.ok(sqlite.prepare("SELECT id FROM components WHERE id = 'c_1'").get(), "Shared components must be preserved");
assert.ok(sqlite.prepare("SELECT id FROM purchase_orders WHERE id = 'po_1'").get(), "Historical PO must be preserved");
assert.ok(sqlite.prepare("SELECT id FROM audit_logs WHERE action = 'profile.permanent_delete' AND entity_id = 'p_stu'").get());

// Nonexistent user -> 404
assert.equal((await callApi("DELETE", "/api/profiles/p_stu?permanent=true", admTok)).status, 404);

console.log("ALL USER ACTIVATE, SUSPEND, FIREBASE+D1 PERMANENT DELETE & RBAC TESTS PASSED");
