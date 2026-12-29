import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import worker from "../src/index.ts";
import { clearJwksCache, clearRevocationCache } from "../src/auth.ts";
import { clearIsolateEdgeNonceCache } from "../src/db.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../..");
const SIGNING_KEY = "scalability-sec-test-hmac-key-00000000000";
const PROJECT_ID = "ei-hub-9a4a2";
const HOST = "ei-hub.vercel.app";

const sqlite = new DatabaseSync(":memory:");
for (const mig of [
  "0001_track_a_local_schema.sql",
  "0004_multi_item_requests_partial_returns.sql",
  "0006_departments_and_academic_years.sql",
  "0009_batch_management.sql",
  "0011_components_is_active.sql",
  "0012_stock_entries_history.sql",
  "0013_stock_entries_grouping.sql",
  "0014_single_institution_cleanup.sql",
  "0017_drop_stock_entries_table.sql",
  "0018_component_extended_fields.sql",
  "0019_purchase_order_items.sql",
  "0020_categories_and_units.sql",
  "0020_import_job_items.sql",
  "0021_import_crud_tracking.sql",
  "0022_purchase_order_full_fields.sql",
  "0023_realtime_events.sql",
]) {
  sqlite.exec(fs.readFileSync(path.join(rootDir, "workers/track-a/migrations", mig), "utf8"));
}

const nowIso = new Date().toISOString();
for (const [id, uid, email, role] of [
  ["prof_s1", "uid_s1", "s1@kgkite.ac.in", "student"],
  ["prof_f1", "uid_f1", "f1@kgkite.ac.in", "faculty"],
  ["prof_a1", "uid_a1", "a1@kgkite.ac.in", "admin"],
]) {
  sqlite
    .prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)")
    .run(id, uid, email, role.toUpperCase(), role, nowIso, nowIso);
}
sqlite
  .prepare("INSERT INTO components (id, name, category, description, total_stock, available_stock, location, unit, is_active, created_at, updated_at) VALUES ('comp_1', 'Resistor 10k', 'Passive', '10k', 5, 5, 'A1', 'pcs', 1, ?, ?)")
  .run(nowIso, nowIso);

const dbAdapter = {
  prepare(sql) {
    return {
      _p: [],
      bind(...args) { this._p = args.map((v) => (v === undefined ? null : v)); return this; },
      async first() { return sqlite.prepare(sql).get(...this._p) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this._p), success: true }; },
      async run() {
        const info = sqlite.prepare(sql).run(...this._p);
        return { success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
      },
    };
  },
  async batch(stmts) {
    sqlite.exec("BEGIN");
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      sqlite.exec("COMMIT");
      return out;
    } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  },
};

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "sec-kid-1"; jwk.alg = "RS256"; jwk.use = "sig";

let lookupCalls = 0;
let revokedUids = new Set();
globalThis.fetch = async (url, init) => {
  const s = String(url);
  if (s.includes("googleapis.com/service_accounts")) {
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (s.includes("identitytoolkit.googleapis.com")) {
    lookupCalls += 1;
    const body = JSON.parse(String(init?.body || "{}"));
    const payload = JSON.parse(Buffer.from(String(body.idToken).split(".")[1], "base64url").toString("utf8"));
    const isRevoked = revokedUids.has(payload.sub);
    return new Response(JSON.stringify({ users: [{ validSince: isRevoked ? String(Math.floor(Date.now() / 1000) + 60) : "0", disabled: isRevoked }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }
  throw new Error(`Unexpected fetch: ${s}`);
};

function mintJwt(uid, email, opts = {}) {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const h = b64({ alg: "RS256", typ: "JWT", kid: jwk.kid });
  const p = b64({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: opts.aud || PROJECT_ID,
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    iat: opts.iat ?? now - 10,
    auth_time: opts.authTime ?? now - 10,
    exp: opts.expired ? now - 60 : now + 3600,
  });
  const sig = opts.badSig
    ? "invalid-sig"
    : crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url");
  return `${h}.${p}.${sig}`;
}

function edgeHeaders(method, pathname, opts = {}) {
  const ts = String(opts.ts ?? Math.floor(Date.now() / 1000));
  const nonce = opts.nonce ?? crypto.randomUUID();
  const sig = opts.badSig
    ? "0".repeat(64)
    : crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${pathname}|${HOST}|${ts}|${nonce}`).digest("hex");
  return {
    origin: `https://${HOST}`,
    "x-edge-host": HOST,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
}

const env = {
  DB: dbAdapter,
  ENVIRONMENT: "production",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  FIREBASE_API_KEY: "sec-test-api-key",
  ALLOWED_ORIGINS: `https://${HOST}`,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  DISABLE_EMAIL_SENDING: "true",
  RATE_LIMIT_MAX: "25",
};
const ctx = { waitUntil() {}, passThroughOnException() {} };

clearJwksCache();
clearRevocationCache();
clearIsolateEdgeNonceCache();

const stuTok = mintJwt("uid_s1", "s1@kgkite.ac.in");
const facTok = mintJwt("uid_f1", "f1@kgkite.ac.in");
const admTok = mintJwt("uid_a1", "a1@kgkite.ac.in");

// 1. HMAC valid signature
let r = await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: edgeHeaders("GET", "/api/health") }), env, ctx);
assert.equal(r.status, 200);

// 2. Invalid signature
r = await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: edgeHeaders("GET", "/api/health", { badSig: true }) }), env, ctx);
assert.equal(r.status, 403);

// 3. Replayed nonce
const fixedNonce = "nonce-replay-check-1";
const h1 = edgeHeaders("GET", "/api/health", { nonce: fixedNonce });
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: h1 }), env, ctx)).status, 200);
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: h1 }), env, ctx)).status, 403);

// 4. Expired timestamp
r = await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: edgeHeaders("GET", "/api/health", { ts: Math.floor(Date.now() / 1000) - 300 }) }), env, ctx);
assert.equal(r.status, 403);

// 5. Concurrent identical signed requests -> exactly 1 succeeds, duplicates rejected 403
const dupHdr = edgeHeaders("GET", "/api/health", { nonce: "nonce-concurrent-dup-1" });
const dupResults = await Promise.all(
  Array.from({ length: 5 }, (_, i) =>
    worker
      .fetch(
        new Request(`https://${HOST}/api/health`, {
          headers: { ...dupHdr, "cf-connecting-ip": `10.9.9.${i + 1}` },
        }),
        env,
        ctx,
      )
      .then((x) => x.status),
  ),
);
assert.equal(dupResults.filter((s) => s === 200).length, 1, `Expected exactly 1 success, got ${JSON.stringify(dupResults)}`);
assert.equal(dupResults.filter((s) => s === 403).length, 4, `Expected 4 replay rejections, got ${JSON.stringify(dupResults)}`);

// 6. Firebase token validation (expired, invalid sig, wrong aud, valid + 60s revocation cache hit)
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${mintJwt("uid_s1", "s1@kgkite.ac.in", { expired: true })}` } }), env, ctx)).status, 401);
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${mintJwt("uid_s1", "s1@kgkite.ac.in", { badSig: true })}` } }), env, ctx)).status, 401);
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${mintJwt("uid_s1", "s1@kgkite.ac.in", { aud: "wrong-project" })}` } }), env, ctx)).status, 401);

const callsBefore = lookupCalls;
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuTok}` } }), env, ctx)).status, 200);
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuTok}` } }), env, ctx)).status, 200);
assert.equal(lookupCalls - callsBefore, 1, "Second request within 60s must use revocation cache");

// 7. Suspended account takes effect immediately (even within 60s revocation cache)
sqlite.prepare("UPDATE profiles SET is_active = 0 WHERE id = 'prof_s1'").run();
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuTok}` } }), env, ctx)).status, 403);
sqlite.prepare("UPDATE profiles SET is_active = 1 WHERE id = 'prof_s1'").run();

// 8. Role change takes effect immediately on next request
sqlite.prepare("UPDATE profiles SET role = 'faculty' WHERE id = 'prof_s1'").run();
const promoted = await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuTok}` } }), env, ctx);
assert.equal((await promoted.json()).role, "faculty");
sqlite.prepare("UPDATE profiles SET role = 'student' WHERE id = 'prof_s1'").run();

// 9. Student access restrictions
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/admin/profiles`, { headers: { ...edgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${stuTok}` } }), env, ctx)).status, 403);

// 10. Faculty access restrictions
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/admin/profiles`, { headers: { ...edgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${facTok}` } }), env, ctx)).status, 403);

// 11. Admin permissions
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/admin/profiles`, { headers: { ...edgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${admTok}` } }), env, ctx)).status, 200);

// 12. Rate-limit behavior (burst > 9 for RATE_LIMIT_MAX=25 triggers 429)
let got429 = false;
for (let i = 0; i < 15; i++) {
  const rlRes = await worker.fetch(new Request(`https://${HOST}/api/components`, { headers: { ...edgeHeaders("GET", "/api/components"), authorization: `Bearer ${facTok}` } }), env, ctx);
  if (rlRes.status === 429) { got429 = true; break; }
}
assert.ok(got429, "Authenticated rate limiter must enforce 429 on burst");

// 13 & 14. D1 transaction integrity + No negative inventory
const badReq = await worker.fetch(new Request(`https://${HOST}/api/requests`, {
  method: "POST",
  headers: { ...edgeHeaders("POST", "/api/requests"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
  body: JSON.stringify({ component_id: "comp_1", quantity: 99, purpose: "Over-request" }),
}), env, ctx);
assert.ok(badReq.status >= 400 && badReq.status < 500, `Expected 4xx for over-request, got ${badReq.status}: ${await badReq.text()}`);
assert.equal(sqlite.prepare("SELECT available_stock FROM components WHERE id = 'comp_1'").get().available_stock, 5);

// 15. Purchase confirmation idempotency
const impBody = JSON.stringify({
  filename: "sec_test.xlsx",
  import_hash: "sec_hash_1",
  idempotency_key: "sec_idem_1",
  rows: [{ name: "Cap 10uF", category: "Passive", quantity: 10, unit: "pcs", unit_cost: 2 }],
});
const imp1 = await worker.fetch(new Request(`https://${HOST}/api/imports/components/commit`, {
  method: "POST",
  headers: { ...edgeHeaders("POST", "/api/imports/components/commit"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
  body: impBody,
}), env, ctx);
assert.equal(imp1.status, 200);
const imp2 = await worker.fetch(new Request(`https://${HOST}/api/imports/components/commit`, {
  method: "POST",
  headers: { ...edgeHeaders("POST", "/api/imports/components/commit"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
  body: impBody,
}), env, ctx);
assert.equal(imp2.status, 200);
assert.equal((await imp2.json()).already_committed, true);

// 16. Firebase revocation-cache expiry (60s TTL) & explicit cache invalidation
const stuRevokeTok = mintJwt("uid_s1", "s1@kgkite.ac.in");
clearRevocationCache();
// Warm cache with valid token
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuRevokeTok}` } }), env, ctx)).status, 200);
// Revoke in Firebase: still accepted within 60s window (documented max 60s delay)
revokedUids.add("uid_s1");
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuRevokeTok}` } }), env, ctx)).status, 200);
// Simulate 61s elapsed -> cache entry expires and triggers fresh accounts:lookup -> 401
const realDateNow = Date.now;
try {
  Date.now = () => realDateNow() + 61_000;
  assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuRevokeTok}` } }), env, ctx)).status, 401);
} finally {
  Date.now = realDateNow;
}
// Explicit cache invalidation also forces immediate re-lookup -> 401
revokedUids.delete("uid_s1");
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuRevokeTok}` } }), env, ctx)).status, 200);
revokedUids.add("uid_s1");
clearRevocationCache();
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${stuRevokeTok}` } }), env, ctx)).status, 401);
revokedUids.delete("uid_s1");

// 17. Two different tokens with identical uid and iat must NOT share a revocation cache entry
clearRevocationCache();
const sharedIat = Math.floor(Date.now() / 1000) - 5;
const tokA = mintJwt("uid_s1", "s1@kgkite.ac.in", { iat: sharedIat, authTime: sharedIat - 10 });
const tokB = mintJwt("uid_s1", "s1@kgkite.ac.in", { iat: sharedIat, authTime: sharedIat });
assert.notEqual(tokA, tokB);
const callsBeforeAB = lookupCalls;
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${tokA}` } }), env, ctx)).status, 200);
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${tokB}` } }), env, ctx)).status, 200);
assert.equal(lookupCalls - callsBeforeAB, 2, "Distinct tokens with same uid+iat must each perform their own lookup");

// 18. Transient D1 edge_nonces insert failure fails closed and allows retry with same nonce
clearIsolateEdgeNonceCache();
const retryNonce = "nonce-transient-d1-retry-1";
const retryHdr = edgeHeaders("GET", "/api/health", { nonce: retryNonce });
let failNextNonceInsert = true;
const flakyDb = {
  prepare(sql) {
    const inner = dbAdapter.prepare(sql);
    return {
      bind(...args) { inner.bind(...args); return this; },
      first: () => inner.first(),
      all: () => inner.all(),
      async run() {
        if (failNextNonceInsert && sql.includes("INSERT OR IGNORE INTO edge_nonces")) {
          failNextNonceInsert = false;
          throw new Error("Transient D1 write timeout");
        }
        return inner.run();
      },
    };
  },
  batch: (stmts) => dbAdapter.batch(stmts),
};
const flakyEnv = { ...env, DB: flakyDb };
const failRes = await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: retryHdr }), flakyEnv, ctx);
assert.equal(failRes.status, 500, "Transient D1 failure must fail closed");
const retryRes = await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: retryHdr }), flakyEnv, ctx);
assert.equal(retryRes.status, 200, "Legitimate retry after transient D1 failure must succeed");
const replayAfterOk = await worker.fetch(new Request(`https://${HOST}/api/health`, { headers: retryHdr }), flakyEnv, ctx);
assert.equal(replayAfterOk.status, 403, "Replay after successful D1 insert must still be rejected");

console.log("PASS: All 18 scalability, auth, RBAC, revocation-cache, nonce-retry, and D1 integrity tests passed.");
