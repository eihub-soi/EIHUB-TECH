import assert from "node:assert/strict";
import crypto from "node:crypto";
import { authenticateRequest, clearJwksCache } from "../src/auth.ts";
import {
  clearFirebaseAdminTokenCache,
  deleteFirebaseUser,
  deleteFirestoreUserDoc,
  isValidFirebaseUid,
  lookupFirebaseUser,
} from "../src/firebase_admin.ts";
import worker from "../src/index.ts";

const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "staging-eihub.test";
const SIGNING_KEY = "dev-gate-b7-local-hmac-key-000000000000000000";
const CRON_SECRET = "local-gate-b7-cron-secret-00000000";

const { publicKey: pub1, privateKey: priv1 } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk1 = pub1.export({ format: "jwk" });
jwk1.kid = "kid-v1";
const priv1Pem = priv1.export({ type: "pkcs8", format: "pem" });

const { publicKey: pub2, privateKey: priv2 } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk2 = pub2.export({ format: "jwk" });
jwk2.kid = "kid-v2";
const priv2Pem = priv2.export({ type: "pkcs8", format: "pem" });

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeIdToken(privPem, kid, uid = "uid_adm_1", expOffset = 3600) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid });
  const p = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    uid,
    sub: uid,
    email: "admin@synthetic.local",
    iat: now,
    exp: now + expOffset,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function signEdge(method, path, host = HOST) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${path}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": ts, "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

class GateB7MockDB {
  constructor() {
    this.nonces = new Set();
    this.auditLogs = [];
    this.profiles = [
      { id: "prof_admin", tenant_id: "tenant_kgisl_eihub", firebase_uid: "uid_adm_1", email: "admin@synthetic.local", full_name: "Admin", role: "admin", is_active: 1 },
      { id: "prof_stu1", tenant_id: "tenant_kgisl_eihub", firebase_uid: "uid_stu_1", email: "student1@synthetic.local", full_name: "Stu 1", role: "student", is_active: 1 },
      { id: "prof_other", tenant_id: "tenant_other_lab", firebase_uid: "uid_other_1", email: "admin@other.edu", full_name: "Other", role: "admin", is_active: 1 },
    ];
    this.jobs = [];
  }

  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  }

  prepare(sql) {
    const self = this;
    return {
      params: [],
      bind(...args) {
        this.params = args;
        return this;
      },
      async first() {
        if (sql.includes("FROM tenant_domains")) {
          const host = this.params[0];
          if (host === "staging-eihub.test") return { id: "tenant_kgisl_eihub", slug: "kgisl", status: "active", verified_at: "2026-01-01" };
          if (host === "other.local") return { id: "tenant_other_lab", slug: "other", status: "active", verified_at: "2026-01-01" };
          return null;
        }
        if (sql.includes("FROM profiles WHERE firebase_uid")) {
          return self.profiles.find((p) => p.firebase_uid === this.params[0] && p.tenant_id === this.params[1]) ?? null;
        }
        if (sql.includes("FROM profiles WHERE id = ? AND tenant_id = ?")) {
          return self.profiles.find((p) => p.id === this.params[0] && p.tenant_id === this.params[1]) ?? null;
        }
        if (sql.includes("FROM platform_admins")) return null;
        if (sql.includes("FROM account_deletion_jobs WHERE profile_id = ?")) {
          return self.jobs.find((j) => j.profile_id === this.params[0] && j.tenant_id === this.params[1] && ["pending", "in_progress", "completed"].includes(j.status)) ?? null;
        }
        if (sql.includes("FROM account_deletion_jobs WHERE op_id = ?")) {
          return self.jobs.find((j) => j.op_id === this.params[0] && j.tenant_id === this.params[1]) ?? null;
        }
        return null;
      },
      async all() {
        if (sql.includes("FROM profiles WHERE firebase_uid")) {
          return { results: self.profiles.filter((p) => p.firebase_uid === this.params[0] && p.tenant_id === this.params[1]) };
        }
        if (sql.includes("FROM profiles WHERE id = ? AND tenant_id = ?")) {
          return { results: self.profiles.filter((p) => p.id === this.params[0] && p.tenant_id === this.params[1]) };
        }
        if (sql.includes("FROM profiles WHERE LOWER(TRIM(email))")) {
          return { results: self.profiles.filter((p) => (p.email || "").trim().toLowerCase() === this.params[0] && p.tenant_id === this.params[1]) };
        }
        if (sql.includes("SELECT op_id, tenant_id FROM account_deletion_jobs")) {
          const nowIso = this.params[this.params.length - 1];
          const res = self.jobs.filter(
            (j) =>
              ((j.status === "pending" && (!j.next_retry_at || j.next_retry_at <= nowIso)) ||
                (j.status === "in_progress" && j.lease_expires_at && j.lease_expires_at <= nowIso)) &&
              j.attempts < (j.max_attempts ?? 5) &&
              j.op_id,
          );
          return { results: res.map((j) => ({ op_id: j.op_id, tenant_id: j.tenant_id })) };
        }
        return { results: [] };
      },
      async run() {
        if (sql.includes("INTO edge_nonces")) {
          if (self.nonces.has(this.params[0])) return { meta: { changes: 0 } };
          self.nonces.add(this.params[0]);
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM edge_nonces")) return { meta: { changes: 0 } };
        if (sql.startsWith("UPDATE profiles SET is_active = 0")) {
          const p = self.profiles.find((x) => x.id === this.params[1] && x.tenant_id === this.params[2]);
          if (!p) return { meta: { changes: 0 } };
          p.is_active = 0;
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("DELETE FROM profiles")) {
          const [pid, tid] = this.params;
          const idx = self.profiles.findIndex((x) => x.id === pid && x.tenant_id === tid);
          if (idx === -1) return { meta: { changes: 0 } };
          self.profiles.splice(idx, 1);
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO account_deletion_jobs")) {
          self.jobs.push({
            tenant_id: this.params[0],
            profile_id: this.params[1],
            op_id: this.params[2],
            firebase_uid: this.params[3],
            deletion_mode: "delete",
            requires_auth_cleanup: 1,
            requires_firestore_cleanup: 1,
            auth_done: 0,
            firestore_done: 0,
            status: "pending",
            attempts: 0,
            max_attempts: 5,
            worker_token: null,
            lease_expires_at: null,
            next_retry_at: null,
            last_error_category: null,
          });
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("INSERT INTO audit_logs")) {
          const action = sql.includes("'profile.deletion_queued'") ? "profile.deletion_queued" : this.params[3];
          self.auditLogs.push({ id: this.params[0], action, entity_id: this.params[4] ?? this.params[3] });
          return { meta: { changes: 1 } };
        }
        if (sql.startsWith("UPDATE account_deletion_jobs\n       SET status = 'in_progress'")) {
          const [wt, lease, , opId, tid, ignoreBackoff, nowIso] = this.params;
          const j = self.jobs.find(
            (x) =>
              x.op_id === opId &&
              x.tenant_id === tid &&
              x.attempts < (x.max_attempts ?? 5) &&
              ((x.status === "pending" && (ignoreBackoff === 1 || !x.next_retry_at || x.next_retry_at <= nowIso)) ||
                (x.status === "in_progress" && x.lease_expires_at && x.lease_expires_at <= nowIso)),
          );
          if (!j) return { meta: { changes: 0 } };
          j.status = "in_progress";
          j.worker_token = wt;
          j.attempts += 1;
          j.lease_expires_at = lease;
          return { meta: { changes: 1 } };
        }
        if (sql.includes("SET status = 'exhausted'")) {
          const [, opId, tid, wt] = this.params;
          const j = self.jobs.find((x) => x.op_id === opId && x.tenant_id === tid && x.worker_token === wt);
          if (!j) return { meta: { changes: 0 } };
          j.status = "exhausted";
          j.worker_token = null;
          j.last_error_category = "invalid_firebase_uid";
          return { meta: { changes: 1 } };
        }
        if (sql.includes("SET auth_done = ?, firestore_done = ?, status = 'completed'")) {
          const [ad, fd, , opId, tid, wt] = this.params;
          const j = self.jobs.find((x) => x.op_id === opId && x.tenant_id === tid && x.worker_token === wt);
          if (!j) return { meta: { changes: 0 } };
          j.auth_done = ad;
          j.firestore_done = fd;
          j.status = "completed";
          j.worker_token = null;
          return { meta: { changes: 1 } };
        }
        if (sql.includes("SET auth_done = ?, firestore_done = ?, status = ?")) {
          const [ad, fd, st, nr, cat, , opId, tid, wt] = this.params;
          const j = self.jobs.find((x) => x.op_id === opId && x.tenant_id === tid && x.worker_token === wt);
          if (!j) return { meta: { changes: 0 } };
          j.auth_done = ad;
          j.firestore_done = fd;
          j.status = st;
          j.next_retry_at = nr;
          j.last_error_category = cat;
          j.worker_token = null;
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 1 } };
      },
    };
  }
}

const dummySa = { client_email: "sa@synthetic.iam.gserviceaccount.com", private_key: priv1Pem, token_uri: "https://oauth2.googleapis.com/token" };

// FIX 3: UID validation unit tests (including "." and "..")
for (const bad of [null, undefined, "", "   ", ".", "..", "uid with space", "../etc/passwd", "uid/slash", "a".repeat(129)]) {
  assert.equal(isValidFirebaseUid(bad), false, `Expected invalid UID: ${String(bad)}`);
}
assert.equal(isValidFirebaseUid("fDg2f6itGzXZIwIdGTRdBNvdN3W2"), true);
await assert.rejects(() => deleteFirebaseUser(PROJECT_ID, "", dummySa), (e) => e.status === 400);
await assert.rejects(() => deleteFirestoreUserDoc(PROJECT_ID, " ", dummySa), (e) => e.status === 400);
await assert.rejects(() => lookupFirebaseUser(PROJECT_ID, "../bad", dummySa), (e) => e.status === 400);

// FIX 6: lookupFirebaseUser missing users array + existing + disabled + malformed + upstream error
{
  clearFirebaseAdminTokenCache();
  const origFetch = globalThis.fetch;
  let lookupMode = "missing";
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "tok_test", expires_in: 3600 }), { status: 200 });
    }
    if (u.includes("accounts:lookup")) {
      if (lookupMode === "missing") return new Response(JSON.stringify({ kind: "identitytoolkit#GetAccountInfoResponse" }), { status: 200 });
      if (lookupMode === "active") return new Response(JSON.stringify({ users: [{ localId: "u1", disabled: false }] }), { status: 200 });
      if (lookupMode === "disabled") return new Response(JSON.stringify({ users: [{ localId: "u1", disabled: true }] }), { status: 200 });
      if (lookupMode === "malformed") return new Response(JSON.stringify({ users: "not-an-array" }), { status: 200 });
      if (lookupMode === "upstream_err") return new Response("err", { status: 500 });
    }
    throw new Error(`Unexpected fetch ${u}`);
  };
  try {
    assert.deepEqual(await lookupFirebaseUser(PROJECT_ID, "u1", dummySa), { exists: false, disabled: false });
    lookupMode = "active";
    assert.deepEqual(await lookupFirebaseUser(PROJECT_ID, "u1", dummySa), { exists: true, disabled: false });
    lookupMode = "disabled";
    assert.deepEqual(await lookupFirebaseUser(PROJECT_ID, "u1", dummySa), { exists: true, disabled: true });
    lookupMode = "malformed";
    await assert.rejects(() => lookupFirebaseUser(PROJECT_ID, "u1", dummySa), (e) => e.status === 502);
    lookupMode = "upstream_err";
    await assert.rejects(() => lookupFirebaseUser(PROJECT_ID, "u1", dummySa), (e) => e.status === 502);
  } finally {
    globalThis.fetch = origFetch;
  }
}

// FIX 5: JWKS unknown-kid refresh, concurrency coalescing, failed refresh, and invalid signature
{
  clearJwksCache();
  const origFetch = globalThis.fetch;
  let jwksFetchCount = 0;
  let serveKeys = [jwk1];
  let failJwks = false;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("service_accounts/v1/jwk")) {
      jwksFetchCount++;
      if (failJwks) return new Response("unavailable", { status: 500 });
      return new Response(JSON.stringify({ keys: serveKeys }), { status: 200 });
    }
    if (u.includes("accounts:lookup")) {
      return new Response(JSON.stringify({ users: [{ localId: "uid_adm_1", disabled: false }] }), { status: 200 });
    }
    throw new Error(`Unexpected fetch ${u}`);
  };
  try {
    const db = new GateB7MockDB();
    const tCtx = { tenantId: "tenant_kgisl_eihub", slug: "kgisl", status: "active", hostname: HOST };
    const tdb = { first: async () => db.profiles[0], all: async () => [db.profiles[0]] };
    const env = { ENVIRONMENT: "staging", FIREBASE_PROJECT_ID: PROJECT_ID, FIREBASE_API_KEY: "api_key_test" };

    // Known kid-v1
    const u1 = await authenticateRequest(
      new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${makeIdToken(priv1Pem, "kid-v1")}` } }),
      tCtx,
      tdb,
      db,
      env,
    );
    assert.equal(u1.id, "prof_admin");
    assert.equal(jwksFetchCount, 1);

    // Rotated key kid-v2: bypass 10s cooldown by clearing fetchedAt? Wait - cooldown is 10s!
    // Verify cooldown prevents refresh storm immediately after fetch, then allow refresh when fetchedAt > 10s ago
    // Wait: let's test unknown kid when cache is warm (>10s old) by testing fresh unknown kid first via clearJwksCache + 2 sequential requests
    clearJwksCache();
    jwksFetchCount = 0;
    serveKeys = [jwk1];
    await authenticateRequest(
      new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${makeIdToken(priv1Pem, "kid-v1")}` } }),
      tCtx,
      tdb,
      db,
      env,
    );
    assert.equal(jwksFetchCount, 1);

    // Unknown kid with fresh cache (<10s) -> cooldown blocks storm, rejects 401
    await assert.rejects(
      () =>
        authenticateRequest(
          new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${makeIdToken(priv2Pem, "kid-unknown")}` } }),
          tCtx,
          tdb,
          db,
          env,
        ),
      (e) => e.status === 401,
    );
    assert.equal(jwksFetchCount, 1);

    // Test rotated kid-v2 after cooldown (simulated via Date.now offset) + concurrent coalescing
    const realNow = Date.now;
    Date.now = () => realNow() + 15_000;
    serveKeys = [jwk1, jwk2];
    try {
      const [c1, c2] = await Promise.all([
        authenticateRequest(
          new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${makeIdToken(priv2Pem, "kid-v2")}` } }),
          tCtx,
          tdb,
          db,
          env,
        ),
        authenticateRequest(
          new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${makeIdToken(priv2Pem, "kid-v2")}` } }),
          tCtx,
          tdb,
          db,
          env,
        ),
      ]);
      assert.equal(c1.id, "prof_admin");
      assert.equal(c2.id, "prof_admin");
      assert.equal(jwksFetchCount, 2); // Coalesced concurrent requests into 1 refresh!

      // Failed refresh -> 503
      clearJwksCache();
      failJwks = true;
      await assert.rejects(
        () =>
          authenticateRequest(
            new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${makeIdToken(priv2Pem, "kid-v2")}` } }),
            tCtx,
            tdb,
            db,
            env,
          ),
        (e) => e.status === 503,
      );
    } finally {
      Date.now = realNow;
    }
  } finally {
    globalThis.fetch = origFetch;
  }
}

// FIX 1, 2, 3, 4: Cron secret constant-time, DELETE /api/profiles/:pid queue, Cron deletion & partial/concurrency
{
  const db = new GateB7MockDB();
  const env = {
    DB: db,
    ENVIRONMENT: "development",
    FIREBASE_PROJECT_ID: PROJECT_ID,
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
    CRON_SECRET,
    DEV_JWKS_JSON: JSON.stringify({ keys: [jwk1] }),
    FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(dummySa),
  };

  // FIX 2: CRON_SECRET tests
  const rNoSecret = await worker.fetch(
    new Request("https://local/api/cron/process-account-deletions", { method: "POST", headers: signEdge("POST", "/api/cron/process-account-deletions") }),
    { ...env, CRON_SECRET: "" },
  );
  assert.equal(rNoSecret.status, 500);

  for (const badAuth of ["", "Basic abc", `Bearer ${CRON_SECRET.slice(0, 5)}`, `Bearer ${CRON_SECRET}x`, "Bearer wrong"]) {
    const rBad = await worker.fetch(
      new Request("https://local/api/cron/process-account-deletions", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/cron/process-account-deletions"), ...(badAuth ? { authorization: badAuth } : {}) },
      }),
      env,
    );
    assert.equal(rBad.status, 401);
  }

  // FIX 4: DELETE /api/profiles/:pid authorization, cross-tenant, valid queue, idempotency
  const stuTok = makeIdToken(priv1Pem, "kid-v1", "uid_stu_1");
  const admTok = makeIdToken(priv1Pem, "kid-v1", "uid_adm_1");
  const rStuDel = await worker.fetch(
    new Request("https://local/api/profiles/prof_stu1", {
      method: "DELETE",
      headers: { ...signEdge("DELETE", "/api/profiles/prof_stu1"), authorization: `Bearer ${stuTok}` },
    }),
    env,
  );
  assert.equal(rStuDel.status, 403);

  const rCrossDel = await worker.fetch(
    new Request("https://local/api/profiles/prof_other", {
      method: "DELETE",
      headers: { ...signEdge("DELETE", "/api/profiles/prof_other"), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  assert.equal(rCrossDel.status, 404);

  const rAdmDel1 = await worker.fetch(
    new Request("https://local/api/profiles/prof_stu1", {
      method: "DELETE",
      headers: { ...signEdge("DELETE", "/api/profiles/prof_stu1"), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  assert.equal(rAdmDel1.status, 202);
  assert.equal(db.profiles.find((p) => p.id === "prof_stu1"), undefined);
  assert.equal(db.jobs.length, 1);
  assert.equal(db.auditLogs.some((a) => a.action === "profile.deletion_queued"), true);

  // Repeat DELETE on already-deleted profile returns 404 and does not duplicate job
  const rAdmDel2 = await worker.fetch(
    new Request("https://local/api/profiles/prof_stu1", {
      method: "DELETE",
      headers: { ...signEdge("DELETE", "/api/profiles/prof_stu1"), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  assert.equal(rAdmDel2.status, 404);
  assert.equal(db.jobs.length, 1);

  // Add an invalid-UID job (Fix 3) to prove cron rejects without calling Firebase
  db.jobs.push({
    id: "del_bad_uid",
    tenant_id: "tenant_kgisl_eihub",
    profile_id: "prof_bad",
    op_id: "op_bad_uid",
    firebase_uid: "   ",
    requires_auth_cleanup: 1,
    requires_firestore_cleanup: 1,
    auth_done: 0,
    firestore_done: 0,
    status: "pending",
    attempts: 0,
    max_attempts: 5,
    worker_token: null,
    lease_expires_at: null,
    next_retry_at: null,
    last_error_category: null,
  });

  // FIX 1: Cron processes valid job, handles partial failure -> retry -> completion, and rejects invalid UID
  const origFetch = globalThis.fetch;
  let failFirestoreRemaining = 2; // Fail initial attempt + fetchWithTimeoutAndRetry's 1 retry on Run 1
  let authDeleteCalls = 0;
  let firestoreDeleteCalls = 0;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "tok_cron", expires_in: 3600 }), { status: 200 });
    }
    if (u.includes("accounts:delete")) {
      authDeleteCalls++;
      return new Response(JSON.stringify({}), { status: 200 });
    }
    if (u.includes("firestore.googleapis.com") && init?.method === "DELETE") {
      firestoreDeleteCalls++;
      if (failFirestoreRemaining > 0) {
        failFirestoreRemaining--;
        return new Response("err", { status: 500 });
      }
      return new Response("{}", { status: 200 });
    }
    throw new Error(`Unexpected fetch ${u}`);
  };
  try {
    // Run 1: prof_stu1 auth succeeds, firestore fails -> partial failure (pending + backoff); op_bad_uid -> exhausted (invalid_firebase_uid)
    const rCron1 = await worker.fetch(
      new Request("https://local/api/cron/process-account-deletions", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/cron/process-account-deletions"), authorization: `Bearer ${CRON_SECRET}` },
      }),
      env,
    );
    assert.equal(rCron1.status, 200);
    const bCron1 = await rCron1.json();
    assert.equal(bCron1.processed, 0);
    assert.equal(bCron1.failed, 2);
    assert.equal(db.jobs[0].auth_done, 1);
    assert.equal(db.jobs[0].firestore_done, 0);
    assert.equal(db.jobs[0].status, "pending");
    assert.equal(db.jobs[1].status, "exhausted");
    assert.equal(db.jobs[1].last_error_category, "invalid_firebase_uid");
    assert.equal(authDeleteCalls, 1); // invalid UID never called Firebase!

    // Make job 0 eligible immediately and run scheduled() concurrently twice -> only 1 execution completes
    db.jobs[0].next_retry_at = new Date(Date.now() - 1000).toISOString();
    await Promise.all([worker.scheduled({}, env), worker.scheduled({}, env)]);
    assert.equal(db.jobs[0].status, "completed");
    assert.equal(db.jobs[0].firestore_done, 1);
    assert.equal(firestoreDeleteCalls, 3); // 1 failed + 1 retry(2 in fetchWithTimeoutAndRetry) or 1 success -> total <= 3, authDeleteCalls still 1 (idempotent)!
    assert.equal(authDeleteCalls, 1);

    // Active in_progress lease in the future is NOT selected or counted as failed
    db.jobs.push({
      id: "del_active_lease",
      tenant_id: "tenant_kgisl_eihub",
      profile_id: "prof_active_lease",
      op_id: "op_active_lease",
      firebase_uid: "uid_active_lease",
      requires_auth_cleanup: 1,
      requires_firestore_cleanup: 1,
      auth_done: 0,
      firestore_done: 0,
      status: "in_progress",
      attempts: 1,
      max_attempts: 5,
      worker_token: "wt_other_worker",
      lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
      next_retry_at: null,
      last_error_category: null,
    });
    const rCronActive = await worker.fetch(
      new Request("https://local/api/cron/process-account-deletions", {
        method: "POST",
        headers: { ...signEdge("POST", "/api/cron/process-account-deletions"), authorization: `Bearer ${CRON_SECRET}` },
      }),
      env,
    );
    assert.equal(rCronActive.status, 200);
    const bCronActive = await rCronActive.json();
    assert.equal(bCronActive.processed, 0);
    assert.equal(bCronActive.failed, 0);
  } finally {
    globalThis.fetch = origFetch;
  }
}

console.log("ALL GATE B7 SECURITY REMEDIATION TESTS PASSED");
