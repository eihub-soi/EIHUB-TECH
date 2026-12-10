import assert from "node:assert/strict";
import crypto from "node:crypto";
import { authenticateRequest, clearJwksCache } from "../src/auth.ts";
import { assertScopedSql, TenantScopedDB, verifyEdgeTenantSignature } from "../src/tenant.ts";

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "sec-kid-1";
const jwksJson = JSON.stringify({ keys: [jwk] });
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const PROJECT_ID = "synthetic-track-a-dev";
const tenantCtx = { tenantId: "tenant_kgisl_eihub", slug: "kgisl", status: "active", hostname: "staging-eihub.test" };

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function signToken(claims, headerOverride = null, signKey = privPem) {
  const h = b64u(headerOverride ?? { alg: "RS256", typ: "JWT", kid: "sec-kid-1" });
  const p = b64u(claims);
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(signKey).toString("base64url");
  return `${h}.${p}.${s}`;
}

class MockDB {
  constructor(profile = null) {
    this.profile = profile;
  }
  prepare(sql) {
    const self = this;
    return {
      bind() {
        return this;
      },
      async first() {
        if (sql.includes("FROM profiles")) return self.profile;
        return null;
      },
      async all() {
        if (sql.includes("FROM profiles") && self.profile) return { results: [self.profile] };
        return { results: [] };
      },
      async run() {
        return { meta: { changes: 1 } };
      },
    };
  }
}

const now = Math.floor(Date.now() / 1000);
const baseClaims = {
  iss: `https://securetoken.google.com/${PROJECT_ID}`,
  aud: PROJECT_ID,
  uid: "uid_1",
  sub: "uid_1",
  email: "u@synthetic.local",
  iat: now,
  exp: now + 3600,
};

const activeProfile = { id: "prof_1", firebase_uid: "uid_1", email: "u@synthetic.local", full_name: "U", role: "student", is_active: 1 };
const inactiveProfile = { ...activeProfile, is_active: 0 };

// Phase 1: Fail-closed Firebase-disabled & missing-config modes (503)
{
  const req = new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken(baseClaims)}` } });
  const db = new MockDB(activeProfile);
  const tdb = new TenantScopedDB(tenantCtx.tenantId, db);
  await assert.rejects(
    () => authenticateRequest(req, tenantCtx, tdb, db, { FIREBASE_PROJECT_ID: PROJECT_ID, FIREBASE_AUTH_DISABLED: "true", DEV_JWKS_JSON: jwksJson }),
    (e) => e.status === 503,
  );
  await assert.rejects(
    () => authenticateRequest(req, tenantCtx, tdb, db, { FIREBASE_PROJECT_ID: "REPLACE_WITH_STAGING_FIREBASE_PROJECT_ID", DEV_JWKS_JSON: jwksJson }),
    (e) => e.status === 503,
  );
  await assert.rejects(
    () => authenticateRequest(req, tenantCtx, tdb, db, { FIREBASE_PROJECT_ID: "", DEV_JWKS_JSON: jwksJson }),
    (e) => e.status === 503,
  );
  // Production guard: DEV_JWKS_JSON and FIREBASE_AUTH_DISABLED are ignored in production
  // (token signed with synthetic dev key cannot verify against real Google JWKS -> 401/503)
  await assert.rejects(
    () => authenticateRequest(req, tenantCtx, tdb, db, { ENVIRONMENT: "production", FIREBASE_PROJECT_ID: PROJECT_ID, FIREBASE_AUTH_DISABLED: "true", DEV_JWKS_JSON: jwksJson }),
    (e) => e.status === 401 || e.status === 503,
  );
}

// Phase 2: All 10 token & profile failure modes
{
  const db = new MockDB(activeProfile);
  const tdb = new TenantScopedDB(tenantCtx.tenantId, db);
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID, DEV_JWKS_JSON: jwksJson };

  const cases = [
    [new Request("https://local/api/auth/me"), db, 401], // missing token
    [new Request("https://local/api/auth/me", { headers: { authorization: "Bearer not.a.jwt" } }), db, 401], // malformed
    [new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken(baseClaims).slice(0, -4)}AAAA` } }), db, 401], // invalid sig
    [new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken({ ...baseClaims, exp: now - 10 })}` } }), db, 401], // expired
    [new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken({ ...baseClaims, iss: "https://evil.example" })}` } }), db, 401], // wrong issuer
    [new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken({ ...baseClaims, aud: "wrong-proj" })}` } }), db, 401], // wrong audience
    [new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken({ ...baseClaims, uid: "", sub: "" })}` } }), db, 401], // missing uid
    [new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken(baseClaims)}` } }), new MockDB(null), 403], // unknown uid / missing profile
    [new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken(baseClaims)}` } }), new MockDB(inactiveProfile), 403], // inactive profile
  ];

  for (const [req, mockDb, expectedStatus] of cases) {
    const scoped = new TenantScopedDB(tenantCtx.tenantId, mockDb);
    await assert.rejects(() => authenticateRequest(req, tenantCtx, scoped, mockDb, env), (e) => e.status === expectedStatus);
  }
}

// Phase 3: TenantScopedDB blocks INSERT OR REPLACE / REPLACE INTO
assert.throws(
  () => assertScopedSql("INSERT OR REPLACE INTO profiles (id, tenant_id) VALUES (?, ?)", "tenant_kgisl_eihub", ["p1", "tenant_kgisl_eihub"]),
  (e) => e.status === 403,
);
assert.throws(
  () => assertScopedSql("REPLACE INTO profiles (id, tenant_id) VALUES (?, ?)", "tenant_kgisl_eihub", ["p1", "tenant_kgisl_eihub"]),
  (e) => e.status === 403,
);

// Phase 4: Edge HMAC missing key (503) & key rotation (EDGE_TENANT_SIGNING_KEY_PREV -> 200)
{
  const db = new MockDB();
  const reqNoKey = new Request("https://local/api/health");
  await assert.rejects(
    () => verifyEdgeTenantSignature(reqNoKey, db, { EDGE_REQUIRE_SIGNATURE: "true" }),
    (e) => e.status === 503,
  );

  const prevKey = "old-rotation-key-123456";
  const newKey = "new-rotation-key-654321";
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto.createHmac("sha256", prevKey).update(`GET|/api/health|staging-eihub.test|${ts}|${nonce}`).digest("hex");
  const reqPrev = new Request("https://local/api/health", {
    headers: { "x-tenant-host": "staging-eihub.test", "x-tenant-host-ts": ts, "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig },
  });
  const verifiedHost = await verifyEdgeTenantSignature(reqPrev, db, {
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_TENANT_SIGNING_KEY: newKey,
    EDGE_TENANT_SIGNING_KEY_PREV: prevKey,
  });
  assert.equal(verifiedHost, "staging-eihub.test");
}

// Phase 5: Live-mode revocation check fails closed (503) if FIREBASE_API_KEY is missing
{
  clearJwksCache();
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes("googleapis.com/service_accounts")) {
      return new Response(jwksJson, { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`Unexpected fetch to ${url}`);
  };
  try {
    const db = new MockDB(activeProfile);
    const tdb = new TenantScopedDB(tenantCtx.tenantId, db);
    const req = new Request("https://local/api/auth/me", { headers: { authorization: `Bearer ${signToken(baseClaims)}` } });
    await assert.rejects(
      () => authenticateRequest(req, tenantCtx, tdb, db, { ENVIRONMENT: "staging", FIREBASE_PROJECT_ID: PROJECT_ID }),
      (e) => e.status === 503,
    );
  } finally {
    globalThis.fetch = origFetch;
  }
}

console.log("ALL FIREBASE-INDEPENDENT SECURITY TESTS PASSED");
