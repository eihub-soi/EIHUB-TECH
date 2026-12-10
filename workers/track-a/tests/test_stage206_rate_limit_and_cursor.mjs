import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const SCHEMA_PATH = new URL("../migrations/0001_track_a_local_schema.sql", import.meta.url);
const SIGNING_KEY = "dev-stage206-hmac-key-0000000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST_A = "tenant-a.test";
const HOST_B = "tenant-b.test";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "s206-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function signJwt(claims) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u({ alg: "RS256", kid: "s206-kid", typ: "JWT" });
  const payload = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    iat: now,
    exp: now + 3600,
    ...claims,
  });
  const sig = crypto.createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privPem).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

function edgeHeaders(method, urlPath, host = HOST_A, extra = {}) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${urlPath}|${host}|${ts}|${nonce}`).digest("hex");
  return {
    "x-tenant-host": host,
    "x-tenant-host-ts": String(ts),
    "x-tenant-host-nonce": nonce,
    "x-tenant-host-sig": sig,
    ...extra,
  };
}

function wrapD1(sqlite) {
  return {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async first() {
          return stmt.get(...this.args) ?? null;
        },
        async all() {
          return { results: stmt.all(...this.args) };
        },
        async run() {
          const info = stmt.run(...this.args);
          return { meta: { changes: info.changes } };
        },
      };
    },
  };
}

function setupDb() {
  const db = new DatabaseSync(":memory:");
  db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
  const now = new Date().toISOString();
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run("t_a", "ta", "Tenant A", "active", now, now);
  db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run("dom_a", "t_a", HOST_A, "tok_a", now, now);
  db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run("t_b", "tb", "Tenant B", "active", now, now);
  db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run("dom_b", "t_b", HOST_B, "tok_b", now, now);
  return db;
}

clearJwksCache();
clearRateLimitBucketsForTests();

// =========================================================================
// PART 1: SHARED-NAT & LAYERED RATE LIMITING TESTS
// =========================================================================
{
  const db = setupDb();
  const now = new Date().toISOString();
  const ins = db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)");
  ins.run("adm_a", "t_a", "uid_adm_a", "adma@ta.edu", "Admin A", "admin", now, now);
  ins.run("stu_a1", "t_a", "uid_stu_a1", "s1@ta.edu", "Stu A1", "student", now, now);
  ins.run("stu_a2", "t_a", "uid_stu_a2", "s2@ta.edu", "Stu A2", "student", now, now);
  ins.run("stu_b1", "t_b", "uid_stu_b1", "s1@tb.edu", "Stu B1", "student", now, now);

  const env = {
    ENVIRONMENT: "development",
    FIREBASE_PROJECT_ID: PROJECT_ID,
    EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
    DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
    RATE_LIMIT_MAX: "12",
    AUTH_RATE_LIMIT_MAX: "5",
    AUTH_FAIL_LIMIT: "20",
    NAT_IP_CEILING: "500",
    DB: wrapD1(db),
  };

  const tokA1 = signJwt({ uid: "uid_stu_a1", sub: "uid_stu_a1", email: "s1@ta.edu", email_verified: true });
  const tokA2 = signJwt({ uid: "uid_stu_a2", sub: "uid_stu_a2", email: "s2@ta.edu", email_verified: true });
  const tokB1 = signJwt({ uid: "uid_stu_b1", sub: "uid_stu_b1", email: "s1@tb.edu", email_verified: true });
  const sharedNatIp = "203.0.113.50";

  // 1. User A1 hits burst/minute limit on shared NAT IP -> 429, while User A2 on same IP still gets 200
  let a1Hit429 = false;
  for (let i = 0; i < 15; i++) {
    const res = await worker.fetch(
      new Request(`https://${HOST_A}/api/profiles`, {
        headers: {
          ...edgeHeaders("GET", "/api/profiles", sharedNatIp ? HOST_A : HOST_A, {
            "cf-connecting-ip": sharedNatIp,
            "x-user-id": "spoofed_a2",
          }),
          authorization: `Bearer ${tokA1}`,
        },
      }),
      env,
    );
    if (res.status === 429) {
      a1Hit429 = true;
      break;
    }
    assert.equal(res.status, 200, await res.clone().text());
  }
  assert.equal(a1Hit429, true, "User A1 exceeding individual allowance must receive 429");

  // User A2 on the exact same shared NAT IP must NOT be blocked by A1
  const resA2 = await worker.fetch(
    new Request(`https://${HOST_A}/api/profiles`, {
      headers: { ...edgeHeaders("GET", "/api/profiles", HOST_A, { "cf-connecting-ip": sharedNatIp }), authorization: `Bearer ${tokA2}` },
    }),
    env,
  );
  assert.equal(resA2.status, 200, "User A2 sharing NAT IP must not be blocked by User A1");

  // Different tenant B1 on the exact same shared NAT IP must NOT be blocked
  const resB1 = await worker.fetch(
    new Request(`https://${HOST_B}/api/profiles`, {
      headers: { ...edgeHeaders("GET", "/api/profiles", HOST_B, { "cf-connecting-ip": sharedNatIp }), authorization: `Bearer ${tokB1}` },
    }),
    env,
  );
  assert.equal(resB1.status, 200, "Tenant B1 sharing NAT IP must be isolated from Tenant A");

  // 2. Missing IP handled safely
  const resMissingIp = await worker.fetch(
    new Request(`https://${HOST_A}/api/health`, {
      headers: edgeHeaders("GET", "/api/health", HOST_A),
    }),
    env,
  );
  assert.equal(resMissingIp.status, 200);

  // 3. Unauthenticated sensitive endpoint abuse (/api/auth/reset-link) throttled tightly
  const attackerIp = "198.51.100.77";
  let authHit429 = false;
  for (let i = 0; i < 8; i++) {
    const res = await worker.fetch(
      new Request(`https://${HOST_A}/api/auth/reset-link`, {
        method: "POST",
        headers: { ...edgeHeaders("POST", "/api/auth/reset-link", HOST_A, { "cf-connecting-ip": attackerIp }), "content-type": "application/json" },
        body: JSON.stringify({ email: "s1@ta.edu" }),
      }),
      env,
    );
    if (res.status === 429) {
      authHit429 = true;
      break;
    }
  }
  assert.equal(authHit429, true, "Sensitive auth endpoint abuse must trigger 429");

  // 4. Repeated authentication failures trigger auth_failure throttle (cannot create unlimited identities)
  const failIp = "198.51.100.88";
  let failThrottled = false;
  for (let i = 0; i < 25; i++) {
    const res = await worker.fetch(
      new Request(`https://${HOST_A}/api/profiles`, {
        headers: {
          ...edgeHeaders("GET", "/api/profiles", HOST_A, { "cf-connecting-ip": failIp }),
          authorization: `Bearer invalid.jwt.${i}`,
        },
      }),
      env,
    );
    if (res.status === 429) {
      failThrottled = true;
      break;
    }
    assert.equal(res.status, 401);
  }
  assert.equal(failThrottled, true, "Repeated auth failures must throttle IP with 429");
}

// =========================================================================
// PART 2: KEYSET CURSOR PAGINATION & CONCURRENT MUTATIONS TESTS
// =========================================================================
async function fetchAllViaCursor(env, host, tok, limit = 250, role = "") {
  const all = [];
  let cursor = null;
  let totalFromServer = null;
  while (true) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set("cursor", cursor);
    if (role) qs.set("role", role);
    const res = await worker.fetch(
      new Request(`https://${host}/api/admin/profiles?${qs.toString()}`, {
        headers: { ...edgeHeaders("GET", "/api/admin/profiles", host), authorization: `Bearer ${tok}` },
      }),
      env,
    );
    assert.equal(res.status, 200, await res.clone().text());
    const body = await res.json();
    if (totalFromServer === null) totalFromServer = body.total;
    all.push(...body.items);
    if (!body.has_more || !body.next_cursor) break;
    cursor = body.next_cursor;
  }
  return { all, totalFromServer };
}

for (const count of [178, 750, 1200, 2000]) {
  clearRateLimitBucketsForTests();
  const db = setupDb();
  const now = new Date().toISOString();
  const ins = db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)");
  ins.run("adm_0000", "t_a", "uid_adm_0", "adm0@ta.edu", "Aardvark Admin", "admin", now, now);
  const roles = ["student", "faculty", "admin"];
  for (let i = 1; i < count; i++) {
    const num = String(count - i).padStart(4, "0");
    ins.run(`u_${num}`, "t_a", `uid_${num}`, `u${num}@ta.edu`, `Person ${num}`, roles[i % 3], now, now);
  }
  // Also seed Tenant B user that must never appear in Tenant A
  ins.run("other_b", "t_b", "uid_other_b", "b@tb.edu", "Tenant B User", "student", now, now);

  const env = {
    ENVIRONMENT: "development",
    FIREBASE_PROJECT_ID: PROJECT_ID,
    EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
    DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
    NAT_IP_CEILING: "5000",
    RATE_LIMIT_MAX: "500",
    DB: wrapD1(db),
  };
  const admTok = signJwt({ uid: "uid_adm_0", sub: "uid_adm_0", email: "adm0@ta.edu", email_verified: true });
  const { all, totalFromServer } = await fetchAllViaCursor(env, HOST_A, admTok, 250);
  assert.equal(totalFromServer, count);
  assert.equal(all.length, count, `Must retrieve all ${count} profiles without truncation`);
  assert.equal(all.some((p) => p.id === "other_b"), false, "Must enforce tenant isolation");
  assert.equal(all[0].full_name, "Aardvark Admin");
  assert.equal(all[1].full_name, "Person 0001");
  assert.equal(all[all.length - 1].full_name, `Person ${String(count - 1).padStart(4, "0")}`);

  if (count === 750) {
    const stuRes = await fetchAllViaCursor(env, HOST_A, admTok, 250, "student");
    const facRes = await fetchAllViaCursor(env, HOST_A, admTok, 250, "faculty");
    const admRes = await fetchAllViaCursor(env, HOST_A, admTok, 250, "admin");
    assert.equal(stuRes.all.length + facRes.all.length + admRes.all.length, 750);
    assert.equal(stuRes.all.every((p) => p.role === "student"), true);
    assert.equal(facRes.all.every((p) => p.role === "faculty"), true);
    assert.equal(admRes.all.every((p) => p.role === "admin"), true);
  }
}

// Concurrent modification tests: deletion, insertion, name change, duplicate names, malformed/cross-tenant cursors
{
  clearRateLimitBucketsForTests();
  const db = setupDb();
  const now = new Date().toISOString();
  const ins = db.prepare("INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)");
  ins.run("adm_0", "t_a", "uid_adm", "adm@ta.edu", "Aaron Admin", "admin", now, now);
  ins.run("u_1", "t_a", "u1", "a@ta.edu", "Bella", "student", now, now);
  ins.run("u_2", "t_a", "u2", "b@ta.edu", "Charlie", "student", now, now);
  ins.run("u_3", "t_a", "u3", "c@ta.edu", "Charlie", "student", now, now); // duplicate name, different email
  ins.run("u_4", "t_a", "u4", "d@ta.edu", "David", "student", now, now);
  ins.run("u_5", "t_a", "u5", "e@ta.edu", "Eve", "student", now, now);
  ins.run("adm_b", "t_b", "uid_admb", "admb@tb.edu", "Beta Admin", "admin", now, now);

  const env = {
    ENVIRONMENT: "development",
    FIREBASE_PROJECT_ID: PROJECT_ID,
    EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
    DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
    RATE_LIMIT_MAX: "500",
    DB: wrapD1(db),
  };
  const admTok = signJwt({ uid: "uid_adm", sub: "uid_adm", email: "adm@ta.edu", email_verified: true });
  const admBTok = signJwt({ uid: "uid_admb", sub: "uid_admb", email: "admb@tb.edu", email_verified: true });

  // Page 1 (limit=2) -> Aaron Admin, Bella
  const p1Res = await worker.fetch(
    new Request(`https://${HOST_A}/api/admin/profiles?limit=2`, {
      headers: { ...edgeHeaders("GET", "/api/admin/profiles", HOST_A), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  const p1 = await p1Res.json();
  assert.deepEqual(p1.items.map((x) => x.id), ["adm_0", "u_1"]);
  assert.equal(p1.has_more, true);

  // Delete u_1 (from page 1) AND insert u_6 ("Frank") AND edit u_4 ("David" -> "Zelda") before fetching page 2
  db.prepare("DELETE FROM profiles WHERE id = ?").run("u_1");
  ins.run("u_6", "t_a", "u6", "f@ta.edu", "Frank", "student", now, now);
  db.prepare("UPDATE profiles SET full_name = ? WHERE id = ?").run("Zelda", "u_4");

  const p2Res = await worker.fetch(
    new Request(`https://${HOST_A}/api/admin/profiles?limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`, {
      headers: { ...edgeHeaders("GET", "/api/admin/profiles", HOST_A), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  const p2 = await p2Res.json();
  // Must NOT skip u_2! Both duplicate "Charlie" rows come in email order: b@ta.edu (u_2), c@ta.edu (u_3)
  assert.deepEqual(p2.items.map((x) => x.id), ["u_2", "u_3"]);

  const p3Res = await worker.fetch(
    new Request(`https://${HOST_A}/api/admin/profiles?limit=2&cursor=${encodeURIComponent(p2.next_cursor)}`, {
      headers: { ...edgeHeaders("GET", "/api/admin/profiles", HOST_A), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  const p3 = await p3Res.json();
  assert.deepEqual(p3.items.map((x) => x.id), ["u_5", "u_6"]); // Eve, Frank

  const p4Res = await worker.fetch(
    new Request(`https://${HOST_A}/api/admin/profiles?limit=2&cursor=${encodeURIComponent(p3.next_cursor)}`, {
      headers: { ...edgeHeaders("GET", "/api/admin/profiles", HOST_A), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  const p4 = await p4Res.json();
  assert.deepEqual(p4.items.map((x) => x.id), ["u_4"]); // Zelda
  assert.equal(p4.has_more, false);

  // Malformed, empty, and cross-tenant cursors must return 400
  for (const badCursor of ["", "not-base64", `${p1.next_cursor}tampered`]) {
    const rBad = await worker.fetch(
      new Request(`https://${HOST_A}/api/admin/profiles?limit=2&cursor=${encodeURIComponent(badCursor)}`, {
        headers: { ...edgeHeaders("GET", "/api/admin/profiles", HOST_A), authorization: `Bearer ${admTok}` },
      }),
      env,
    );
    assert.equal(rBad.status, 400, `Malformed cursor '${badCursor}' must return 400`);
  }

  // Tenant A cursor used on Tenant B must be rejected with 400
  const rCross = await worker.fetch(
    new Request(`https://${HOST_B}/api/admin/profiles?limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`, {
      headers: { ...edgeHeaders("GET", "/api/admin/profiles", HOST_B), authorization: `Bearer ${admBTok}` },
    }),
    env,
  );
  assert.equal(rCross.status, 400, "Cross-tenant cursor must be rejected");

  // Secret rotation compatibility: cursor signed with EDGE_TENANT_SIGNING_KEY_PREV is still accepted when primary rotates
  const rotatedEnv = {
    ...env,
    EDGE_TENANT_SIGNING_KEY: "new-rotated-signing-key-0000000000000000000",
    EDGE_TENANT_SIGNING_KEY_PREV: SIGNING_KEY,
  };
  const rotatedEdgeHeaders = (method, urlPath) => {
    const ts = Math.floor(Date.now() / 1000);
    const nonce = `n-${crypto.randomUUID()}`;
    const sig = crypto
      .createHmac("sha256", rotatedEnv.EDGE_TENANT_SIGNING_KEY)
      .update(`${method}|${urlPath}|${HOST_A}|${ts}|${nonce}`)
      .digest("hex");
    return { "x-tenant-host": HOST_A, "x-tenant-host-ts": String(ts), "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
  };
  const rRotated = await worker.fetch(
    new Request(`https://${HOST_A}/api/admin/profiles?limit=2&cursor=${encodeURIComponent(p1.next_cursor)}`, {
      headers: { ...rotatedEdgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${admTok}` },
    }),
    rotatedEnv,
  );
  assert.equal(rRotated.status, 200, "Cursor signed with previous key must remain valid during rotation");

  // Expired cursor must be rejected with 400
  const expiredPayload = b64u({ v: 1, tid: "t_a", role: "", b: 0, n: "bella", e: "a@ta.edu", id: "u_1", exp: Math.floor(Date.now() / 1000) - 60 });
  const expiredSig = crypto.createHmac("sha256", SIGNING_KEY).update(expiredPayload).digest("hex");
  const rExpired = await worker.fetch(
    new Request(`https://${HOST_A}/api/admin/profiles?limit=2&cursor=${encodeURIComponent(`${expiredPayload}.${expiredSig}`)}`, {
      headers: { ...edgeHeaders("GET", "/api/admin/profiles", HOST_A), authorization: `Bearer ${admTok}` },
    }),
    env,
  );
  assert.equal(rExpired.status, 400, "Expired cursor must be rejected with 400");
}

console.log("ALL STAGE 206 RATE-LIMIT & CURSOR PAGINATION TESTS PASSED");
