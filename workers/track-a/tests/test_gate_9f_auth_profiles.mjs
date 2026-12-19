import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-gate9f-hmac-key-0000000000000000000000";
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

// Seed two tenants + domains
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_kgisl_eihub",
  "kgisl",
  "KGISL Synthetic",
  "active",
  "2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00Z",
);
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_kgisl",
  "tenant_kgisl_eihub",
  HOST,
  "tok_kgisl",
  "2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00Z",
);
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_other",
  "other",
  "Other Synthetic",
  "active",
  "2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00Z",
);
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_other",
  "tenant_other",
  OTHER_HOST,
  "tok_other",
  "2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00Z",
);

const nowIso = new Date().toISOString();
const insertProfile = db.prepare(
  "INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
);

// 4 roles + inactive + legacy missing firebase_uid + ambiguous + cross-tenant
insertProfile.run("prof_stu", "tenant_kgisl_eihub", "uid_stu", "stu@kgkite.ac.in", "Student One", "student", 1, nowIso, nowIso);
insertProfile.run("prof_fac", "tenant_kgisl_eihub", "uid_fac", "fac@kgkite.ac.in", "Faculty One", "faculty", 1, nowIso, nowIso);
insertProfile.run("prof_adm", "tenant_kgisl_eihub", "uid_adm", "adm@kgkite.ac.in", "Admin One", "admin", 1, nowIso, nowIso);
insertProfile.run("prof_inact", "tenant_kgisl_eihub", "uid_inact", "inact@kgkite.ac.in", "Inactive User", "student", 0, nowIso, nowIso);
insertProfile.run("prof_legacy_nouid", "tenant_kgisl_eihub", null, "legacy@kgkite.ac.in", "Legacy No UID", "student", 1, nowIso, nowIso);
insertProfile.run("prof_ambig_1", "tenant_kgisl_eihub", "uid_ambig", "ambig_a@kgkite.ac.in", "Ambig A", "student", 1, nowIso, nowIso);
insertProfile.run("prof_ambig_2", "tenant_kgisl_eihub", "uid_other_bound", "ambig_b@kgkite.ac.in", "Ambig B", "student", 1, nowIso, nowIso);
insertProfile.run("prof_other_tenant", "tenant_other", "uid_other_t", "other@other.edu", "Other Tenant", "admin", 1, nowIso, nowIso);

db.prepare("INSERT INTO platform_admins (id, firebase_uid, email, is_active, created_at) VALUES (?, ?, ?, 1, ?)").run(
  "pa_1",
  "uid_plat",
  "platform@kgkite.ac.in",
  nowIso,
);

function wrapD1(sqliteDb) {
  return {
    prepare(sql) {
      const stmt = sqliteDb.prepare(sql);
      return {
        args: [],
        bind(...params) {
          this.args = params.map((p) => (p === undefined ? null : p));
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

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "gate9f-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function signJwt(claims) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "gate9f-kid" });
  const p = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    iat: now,
    exp: now + 3600,
    ...claims,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function edgeHeaders(method, urlPath, host = HOST) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${urlPath}|${host}|${ts}|${nonce}`).digest("hex");
  return {
    "x-tenant-host": host,
    "x-tenant-host-ts": String(ts),
    "x-tenant-host-nonce": nonce,
    "x-tenant-host-sig": sig,
  };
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

// 1. All 4 roles on GET /api/profiles return flat profile object (NOT { items: [...] })
for (const tc of [
  { role: "student", uid: "uid_stu", email: "stu@kgkite.ac.in", expectedId: "prof_stu", expectedRole: "student", pa: false },
  { role: "faculty", uid: "uid_fac", email: "fac@kgkite.ac.in", expectedId: "prof_fac", expectedRole: "faculty", pa: false },
  { role: "admin", uid: "uid_adm", email: "adm@kgkite.ac.in", expectedId: "prof_adm", expectedRole: "admin", pa: false },
  { role: "platform_admin", uid: "uid_plat", email: "platform@kgkite.ac.in", expectedId: "pa_1", expectedRole: "admin", pa: true },
]) {
  const tok = signJwt({ uid: tc.uid, sub: tc.uid, email: tc.email, email_verified: true });
  const res = await worker.fetch(
    new Request(`https://${HOST}/api/profiles`, {
      headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${tok}` },
    }),
    env,
  );
  assert.equal(res.status, 200, `Expected 200 for ${tc.role}, got ${res.status}: ${await res.clone().text()}`);
  const body = await res.json();
  assert.equal(body.items, undefined, `GET /api/profiles must not return { items } for ${tc.role}`);
  assert.equal(body.id, tc.expectedId);
  assert.equal(body.role, tc.expectedRole);
  assert.equal(body.is_active, true);
  assert.equal(body.is_platform_admin, tc.pa);
  assert.ok(body.full_name);
  assert.ok(body.email);
  assert.ok(body.firebase_uid);
}

// 2. Preserve list endpoint behavior on GET /api/admin/profiles
const stuTok = signJwt({ uid: "uid_stu", sub: "uid_stu", email: "stu@kgkite.ac.in", email_verified: true });
const admTok = signJwt({ uid: "uid_adm", sub: "uid_adm", email: "adm@kgkite.ac.in", email_verified: true });
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/admin/profiles`, { headers: { ...edgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${stuTok}` } }), env)).status,
  403,
);
const rList = await worker.fetch(
  new Request(`https://${HOST}/api/admin/profiles`, { headers: { ...edgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${admTok}` } }),
  env,
);
assert.equal(rList.status, 200);
const listBody = await rList.json();
assert.ok(Array.isArray(listBody.items) && listBody.items.length >= 4);
assert.equal(listBody.total, listBody.items.length);
assert.equal(listBody.has_more, false);
assert.equal(listBody.next_offset, null);

// 2b. Verify tenant-scoped pagination on GET /api/admin/profiles
const rPage1 = await worker.fetch(
  new Request(`https://${HOST}/api/admin/profiles?limit=2&offset=0`, {
    headers: { ...edgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${admTok}` },
  }),
  env,
);
assert.equal(rPage1.status, 200);
const page1 = await rPage1.json();
assert.equal(page1.items.length, 2);
assert.equal(page1.has_more, true);
assert.equal(page1.next_offset, 2);

const rPage2 = await worker.fetch(
  new Request(`https://${HOST}/api/admin/profiles?limit=2&offset=2`, {
    headers: { ...edgeHeaders("GET", "/api/admin/profiles"), authorization: `Bearer ${admTok}` },
  }),
  env,
);
assert.equal(rPage2.status, 200);
const page2 = await rPage2.json();
assert.equal(page2.items.length, 2);
assert.equal(page1.total, page2.total);
const combinedIds = new Set([...page1.items, ...page2.items].map((p) => p.id));
assert.equal(combinedIds.size, 4, "Paginated pages must not overlap");

// 3. POST /api/profiles/sync returns flat profile object
const rSync = await worker.fetch(
  new Request(`https://${HOST}/api/profiles/sync`, {
    method: "POST",
    headers: { ...edgeHeaders("POST", "/api/profiles/sync"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
    body: JSON.stringify({ full_name: "Student One Updated" }),
  }),
  env,
);
assert.equal(rSync.status, 200);
const syncBody = await rSync.json();
assert.equal(syncBody.profile, undefined);
assert.equal(syncBody.id, "prof_stu");
assert.equal(syncBody.full_name, "Student One Updated");
assert.equal(syncBody.is_active, true);

// 4. Missing profile & inactive profile
const missingTok = signJwt({ uid: "uid_missing", sub: "uid_missing", email: "missing@kgkite.ac.in", email_verified: true });
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${missingTok}` } }), env)).status,
  403,
);
const inactTok = signJwt({ uid: "uid_inact", sub: "uid_inact", email: "inact@kgkite.ac.in", email_verified: true });
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${inactTok}` } }), env)).status,
  403,
);

// 5. Legacy profile with missing firebase_uid: verified email succeeds, unverified email rejected
const legacyVerifiedTok = signJwt({ uid: "uid_new_legacy_fb", sub: "uid_new_legacy_fb", email: "  LEGACY@kgkite.ac.in ", email_verified: true });
const rLegacyOk = await worker.fetch(
  new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${legacyVerifiedTok}` } }),
  env,
);
assert.equal(rLegacyOk.status, 200);
const legacyBody = await rLegacyOk.json();
assert.equal(legacyBody.id, "prof_legacy_nouid");
assert.equal(legacyBody.role, "student");

const legacyUnverifiedTok = signJwt({ uid: "uid_new_legacy_fb", sub: "uid_new_legacy_fb", email: "legacy@kgkite.ac.in", email_verified: false });
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${legacyUnverifiedTok}` } }), env)).status,
  403,
);

// 6. Duplicate / ambiguous identity match -> 409, and ownership mismatch -> 403
const ambigTok = signJwt({ uid: "uid_ambig", sub: "uid_ambig", email: "ambig_b@kgkite.ac.in", email_verified: true });
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${ambigTok}` } }), env)).status,
  409,
);

const mismatchTok = signJwt({ uid: "uid_attacker", sub: "uid_attacker", email: "ambig_b@kgkite.ac.in", email_verified: true });
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${mismatchTok}` } }), env)).status,
  403,
);

// 7. Cross-tenant profile lookup rejection
const otherTenantTok = signJwt({ uid: "uid_other_t", sub: "uid_other_t", email: "other@other.edu", email_verified: true });
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles", HOST), authorization: `Bearer ${otherTenantTok}` } }), env)).status,
  403,
);
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles/prof_other_tenant`, { headers: { ...edgeHeaders("GET", "/api/profiles/prof_other_tenant", HOST), authorization: `Bearer ${admTok}` } }), env)).status,
  404,
);
assert.equal(
  (await worker.fetch(new Request(`https://${HOST}/api/profiles/prof_adm`, { headers: { ...edgeHeaders("GET", "/api/profiles/prof_adm", HOST), authorization: `Bearer ${stuTok}` } }), env)).status,
  403,
);

console.log("ALL GATE 9F AUTH & PROFILE REGRESSION TESTS PASSED");
