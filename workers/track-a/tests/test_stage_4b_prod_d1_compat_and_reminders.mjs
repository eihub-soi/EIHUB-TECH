import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { claimAndRunDeletionJob } from "../src/routes_workflows.ts";
import { TenantScopedDB } from "../src/tenant.ts";

const SIGNING_KEY = "dev-stage4b-hmac-key-0000000000000000000000";
const CRON_SECRET = "dev-stage4b-cron-secret-00000000";
const PROJECT_ID = "synthetic-track-a-dev";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "stage4b-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "stage4b-kid" });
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
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${path}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": ts, "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

// D1-compatible wrapper around node:sqlite DatabaseSync using EXACT production ei-hub-soi account_deletion_jobs schema
function createProdCompatibleDb() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE tenants (id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', plan_id TEXT NOT NULL DEFAULT 'starter', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE tenant_domains (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, hostname TEXT UNIQUE NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0, verification_token TEXT NOT NULL, verified_at TEXT, ssl_status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL);
    CREATE TABLE profiles (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, firebase_uid TEXT, email TEXT NOT NULL, full_name TEXT NOT NULL, role TEXT NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, batch_id TEXT, batch_name TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE audit_logs (id TEXT PRIMARY KEY, user_id TEXT, action TEXT NOT NULL, details TEXT DEFAULT '{}', created_at TEXT NOT NULL, tenant_id TEXT NOT NULL);
    CREATE TABLE email_logs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, recipient_email TEXT NOT NULL, subject TEXT NOT NULL, template_type TEXT NOT NULL DEFAULT 'notification', status TEXT NOT NULL DEFAULT 'sent', created_at TEXT NOT NULL);
    CREATE TABLE notifications (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, title TEXT NOT NULL, message TEXT NOT NULL, is_read INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE TABLE reminder_logs (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_id TEXT, created_at TEXT NOT NULL);
    CREATE TABLE platform_admins (id TEXT PRIMARY KEY, firebase_uid TEXT UNIQUE NOT NULL, email TEXT UNIQUE NOT NULL, is_active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL);
    CREATE TABLE components (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, name TEXT);
    CREATE TABLE requests (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, request_code TEXT, student_id TEXT, component_id TEXT, quantity INTEGER, reviewed_by TEXT, return_reviewed_by TEXT, status TEXT, notes TEXT, return_requested_at TEXT, returned_at TEXT, created_at TEXT);
    CREATE TABLE purchase_orders (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, purchased_by TEXT, created_at TEXT);
    CREATE TABLE return_requests (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, student_id TEXT, reviewed_by TEXT, status TEXT);

    -- EXACT production ei-hub-soi account_deletion_jobs schema: op_id PK, NO id column, CHECK constraint on deletion_mode
    CREATE TABLE account_deletion_jobs (
      op_id VARCHAR(255) PRIMARY KEY,
      profile_id VARCHAR(255) NOT NULL,
      firebase_uid VARCHAR(255) NOT NULL DEFAULT '',
      deletion_mode VARCHAR(32) NOT NULL DEFAULT 'delete' CHECK (deletion_mode IN ('delete', 'deactivate')),
      requires_auth_cleanup INTEGER NOT NULL DEFAULT 1,
      requires_firestore_cleanup INTEGER NOT NULL DEFAULT 1,
      auth_done INTEGER NOT NULL DEFAULT 0,
      firestore_done INTEGER NOT NULL DEFAULT 0,
      status VARCHAR(32) NOT NULL DEFAULT 'pending',
      worker_token VARCHAR(255),
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 5,
      next_retry_at VARCHAR(255),
      lease_expires_at VARCHAR(255),
      last_error_category VARCHAR(128),
      created_at VARCHAR(255) NOT NULL,
      updated_at VARCHAR(255) NOT NULL,
      tenant_id VARCHAR(64) NOT NULL DEFAULT 'tenant_kgisl_eihub'
    );
    CREATE UNIQUE INDEX idx_account_deletion_jobs_active_profile ON account_deletion_jobs(profile_id, tenant_id) WHERE status IN ('pending', 'in_progress');

    INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES ('tenant_kgisl_eihub', 'kgisl', 'KGISL', 'active', '2026-01-01', '2026-01-01');
    INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES ('dom_prod', 'tenant_kgisl_eihub', 'testcase-ei.vercel.app', 1, 'tok', '2026-12-05T06:13:33Z', '2026-01-01');
    INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES
      ('prof_adm', 'tenant_kgisl_eihub', 'uid_adm', 'admin@kgkite.ac.in', 'Admin', 'admin', 1, '2026-01-01', '2026-01-01'),
      ('prof_del', 'tenant_kgisl_eihub', 'uid_del_1', 'del@kgkite.ac.in', 'Del User', 'student', 1, '2026-01-01', '2026-01-01');
  `);

  const wrapStmt = (sql) => ({
    params: [],
    bind(...args) {
      this.params = args;
      return this;
    },
    async first() {
      const row = sqlite.prepare(sql).get(...this.params);
      return row ? { ...row } : null;
    },
    async all() {
      const rows = sqlite.prepare(sql).all(...this.params);
      return { results: rows.map((r) => ({ ...r })) };
    },
    async run() {
      const info = sqlite.prepare(sql).run(...this.params);
      return { meta: { changes: Number(info.changes ?? 0) } };
    },
  });

  return {
    sqlite,
    prepare(sql) {
      return wrapStmt(sql);
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

const db = createProdCompatibleDb();
const { privateKey: saPriv } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const saJson = JSON.stringify({
  client_email: "firebase-adminsdk@synthetic.iam.gserviceaccount.com",
  private_key: saPriv.export({ type: "pkcs8", format: "pem" }),
});
const env = {
  DB: db,
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  FIREBASE_API_KEY: "test-api-key",
  FIREBASE_SERVICE_ACCOUNT_JSON: saJson,
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  EDGE_REQUIRE_SIGNATURE: "true",
  CRON_SECRET,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
};

const origFetch = globalThis.fetch;
let authDeleteCalls = 0;
let firestoreDeleteCalls = 0;
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (u.includes("oauth2.googleapis.com/token")) {
    return new Response(JSON.stringify({ access_token: "mock-google-token", expires_in: 3600 }), { status: 200 });
  }
  if (u.includes("accounts:lookup")) {
    return new Response(JSON.stringify({ users: [{ localId: "uid_adm", validSince: "1" }] }), { status: 200 });
  }
  if (u.includes("accounts:delete")) {
    authDeleteCalls++;
    return new Response(JSON.stringify({}), { status: 200 });
  }
  if (u.includes("firestore.googleapis.com")) {
    firestoreDeleteCalls++;
    return new Response(JSON.stringify({}), { status: 200 });
  }
  return origFetch(url, init);
};

try {
  // 1. Verify production CHECK constraint rejects invalid 'hard' mode
  assert.throws(() => {
    db.sqlite.prepare("INSERT INTO account_deletion_jobs (op_id, profile_id, firebase_uid, deletion_mode, created_at, updated_at) VALUES ('op_bad', 'prof_del', 'uid_del_1', 'hard', '2026-01-01', '2026-01-01')").run();
  }, /CHECK constraint failed/);

  // 2. Queue deletion via Worker DELETE /api/profiles/prof_del against exact prod schema (no id column, deletion_mode='delete')
  const tokAdm = makeJwt("uid_adm", "admin@kgkite.ac.in");
  const rDel = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/profiles/prof_del", {
      method: "DELETE",
      headers: { ...signEdge("DELETE", "/api/profiles/prof_del"), authorization: `Bearer ${tokAdm}` },
    }),
    env,
  );
  assert.equal(rDel.status, 202);
  const delBody = await rDel.json();
  assert.ok(delBody.op_id);

  const row = db.sqlite.prepare("SELECT op_id, deletion_mode, status FROM account_deletion_jobs WHERE op_id = ?").get(delBody.op_id);
  assert.equal(row.deletion_mode, "delete");
  assert.equal(row.status, "pending");

  // 3. Process 'delete' job via retry endpoint -> executes Firebase Auth + Firestore cleanup
  const rRetry = await worker.fetch(
    new Request(`https://testcase-ei.vercel.app/api/account-deletions/${delBody.op_id}/retry`, {
      method: "POST",
      headers: { ...signEdge("POST", `/api/account-deletions/${delBody.op_id}/retry`), authorization: `Bearer ${tokAdm}` },
    }),
    env,
  );
  assert.equal(rRetry.status, 200);
  const retryBody = await rRetry.json();
  assert.equal(retryBody.status, "completed");
  assert.equal(authDeleteCalls, 1);
  assert.equal(firestoreDeleteCalls, 1);

  // 4. Test 'deactivate' mode directly (requires_auth_cleanup=0, requires_firestore_cleanup=0)
  db.sqlite
    .prepare("INSERT INTO account_deletion_jobs (op_id, profile_id, firebase_uid, deletion_mode, requires_auth_cleanup, requires_firestore_cleanup, status, created_at, updated_at, tenant_id) VALUES ('op_deact_1', 'prof_del', 'uid_del_1', 'deactivate', 0, 0, 'pending', '2026-01-01', '2026-01-01', 'tenant_kgisl_eihub')")
    .run();
  const tdb = new TenantScopedDB("tenant_kgisl_eihub", db);
  const deactRes = await claimAndRunDeletionJob(
    "op_deact_1",
    true,
    { tenantId: "tenant_kgisl_eihub", slug: "kgisl", status: "active", hostname: "testcase-ei.vercel.app" },
    tdb,
    db,
    env,
  );
  assert.equal(deactRes.status, "completed");
  assert.equal(authDeleteCalls, 1);
  assert.equal(firestoreDeleteCalls, 1);

  // 5. Reminder cron verification (401 on bad secret, 200 status:'ok' on valid secret, 0 DB side effects when no eligible requests)
  const rRemBad = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/cron/check-reminders", {
      method: "GET",
      headers: { ...signEdge("GET", "/api/cron/check-reminders"), authorization: "Bearer wrong" },
    }),
    env,
  );
  assert.equal(rRemBad.status, 401);

  const rRemOk = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/cron/check-reminders", {
      method: "GET",
      headers: { ...signEdge("GET", "/api/cron/check-reminders"), authorization: `Bearer ${CRON_SECRET}` },
    }),
    env,
  );
  assert.equal(rRemOk.status, 200);
  const remBody = await rRemOk.json();
  assert.equal(remBody.status, "ok");
  assert.equal(remBody.job, "/api/cron/check-reminders");
  assert.equal(remBody.evaluated, 0);
  assert.equal(remBody.sent, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS c FROM email_logs").get().c, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS c FROM notifications").get().c, 0);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS c FROM reminder_logs").get().c, 0);

  console.log("PASS: Stage 4B production D1 schema compatibility, delete/deactivate modes, and reminder cron tests");
} finally {
  globalThis.fetch = origFetch;
  db.sqlite.close();
}
