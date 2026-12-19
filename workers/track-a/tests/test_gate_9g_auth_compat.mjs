import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-gate9g-hmac-key-0000000000000000000000";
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

const tsIso = "2026-01-01T00:00:00Z";
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_kgisl_eihub", "kgisl", "KGISL Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_kgisl", "tenant_kgisl_eihub", HOST, "tok_kgisl", tsIso, tsIso,
);
db.prepare("INSERT INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_other", "other", "Other Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_other", "tenant_other", OTHER_HOST, "tok_other", tsIso, tsIso,
);

const insertProfile = db.prepare(
  "INSERT INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
insertProfile.run("prof_stu", "tenant_kgisl_eihub", "uid_stu", "stu@kgkite.ac.in", "Student One", "student", 1, tsIso, tsIso);
insertProfile.run("prof_fac", "tenant_kgisl_eihub", "uid_fac", "fac@kgkite.ac.in", "Faculty One", "faculty", 1, tsIso, tsIso);
insertProfile.run("prof_adm", "tenant_kgisl_eihub", "uid_adm", "adm@kgkite.ac.in", "Admin One", "admin", 1, tsIso, tsIso);
insertProfile.run("prof_rev", "tenant_kgisl_eihub", "uid_revoked", "rev@kgkite.ac.in", "Revoked User", "student", 1, tsIso, tsIso);
insertProfile.run("prof_inact", "tenant_kgisl_eihub", "uid_inact", "inact@kgkite.ac.in", "Inactive User", "student", 0, tsIso, tsIso);
insertProfile.run("prof_legacy", "tenant_kgisl_eihub", null, "legacy@kgkite.ac.in", "Legacy User", "student", 1, tsIso, tsIso);
insertProfile.run("prof_amb1", "tenant_kgisl_eihub", "uid_amb1", "amb1@kgkite.ac.in", "Amb 1", "student", 1, tsIso, tsIso);
insertProfile.run("prof_amb2", "tenant_kgisl_eihub", "uid_amb2", "amb2@kgkite.ac.in", "Amb 2", "student", 1, tsIso, tsIso);
insertProfile.run("prof_other", "tenant_other", "uid_other", "other@other.edu", "Other Admin", "admin", 1, tsIso, tsIso);

// Inactive platform_admin entry must be denied
db.prepare("INSERT INTO platform_admins (id, firebase_uid, email, is_active, created_at) VALUES (?, ?, ?, 0, ?)").run(
  "pa_inactive", "uid_pa_inactive", "painact@kgkite.ac.in", tsIso,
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
        async first() { return stmt.get(...this.args) ?? null; },
        async all() { return { results: stmt.all(...this.args) }; },
        async run() { return { meta: { changes: stmt.run(...this.args).changes } }; },
      };
    },
  };
}

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "gate9g-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

function signJwt(claims) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "gate9g-kid" });
  const p = b64u({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, iat: now, exp: now + 3600, ...claims });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function edgeHeaders(method, urlPath, host = HOST) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method}|${urlPath}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": String(ts), "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

const env = {
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  DEV_REVOKED_UIDS: "uid_revoked",
  DB: wrapD1(db),
  FILES_KV: { async get() { return null; }, async put() {}, async delete() {} },
};

clearJwksCache();

// 1. Student, Faculty, Admin login via /api/profiles & backward-compatible /api/auth/me
for (const tc of [
  { uid: "uid_stu", email: "stu@kgkite.ac.in", role: "student" },
  { uid: "uid_fac", email: "fac@kgkite.ac.in", role: "faculty" },
  { uid: "uid_adm", email: "adm@kgkite.ac.in", role: "admin" },
]) {
  const tok = signJwt({ uid: tc.uid, sub: tc.uid, email: tc.email, email_verified: true });
  const rProf = await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${tok}` } }), env);
  assert.equal(rProf.status, 200);
  const prof = await rProf.json();
  assert.equal(prof.role, tc.role);
  assert.equal(prof.is_active, true);
  assert.equal(prof.is_platform_admin, false);

  const rMe = await worker.fetch(new Request(`https://${HOST}/api/auth/me`, { headers: { ...edgeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${tok}` } }), env);
  assert.equal(rMe.status, 200);
  const me = await rMe.json();
  // Backward-compatible: flat profile fields AND { user, tenant }
  assert.equal(me.role, tc.role);
  assert.equal(me.is_active, true);
  assert.equal(me.is_platform_admin, false);
  assert.equal(me.user.role, tc.role);
  assert.equal(me.tenant.tenantId, "tenant_kgisl_eihub");
}

// 2. Inactive, invalid, and revoked token rejection
const inactTok = signJwt({ uid: "uid_inact", sub: "uid_inact", email: "inact@kgkite.ac.in", email_verified: true });
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/auth/me`, { headers: { ...edgeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${inactTok}` } }), env)).status, 403);

assert.equal((await worker.fetch(new Request(`https://${HOST}/api/auth/me`, { headers: { ...edgeHeaders("GET", "/api/auth/me"), authorization: "Bearer invalid.jwt.token" } }), env)).status, 401);

const revTok = signJwt({ uid: "uid_revoked", sub: "uid_revoked", email: "rev@kgkite.ac.in", email_verified: true });
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/auth/me`, { headers: { ...edgeHeaders("GET", "/api/auth/me"), authorization: `Bearer ${revTok}` } }), env)).status, 401);

// 3. Verified vs unverified email on missing-UID legacy profile + ambiguous 409
const legVerified = signJwt({ uid: "uid_new_fb", sub: "uid_new_fb", email: "legacy@kgkite.ac.in", email_verified: true });
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${legVerified}` } }), env)).status, 200);

const legUnverified = signJwt({ uid: "uid_new_fb", sub: "uid_new_fb", email: "legacy@kgkite.ac.in", email_verified: false });
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${legUnverified}` } }), env)).status, 403);

const ambigTok = signJwt({ uid: "uid_amb1", sub: "uid_amb1", email: "amb2@kgkite.ac.in", email_verified: true });
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles`, { headers: { ...edgeHeaders("GET", "/api/profiles"), authorization: `Bearer ${ambigTok}` } }), env)).status, 409);

// 4. First-time unregistered user on POST /api/profiles/sync provisions as student only and cannot escalate to admin
const newGoogleTok = signJwt({ uid: "uid_brand_new", sub: "uid_brand_new", email: "newstudent@kgkite.ac.in", email_verified: true });
const rNewSync = await worker.fetch(new Request(`https://${HOST}/api/profiles/sync`, {
  method: "POST",
  headers: { ...edgeHeaders("POST", "/api/profiles/sync"), authorization: `Bearer ${newGoogleTok}`, "content-type": "application/json" },
  body: JSON.stringify({ full_name: "New User", role: "admin" }),
}), env);
assert.equal(rNewSync.status, 200);
const newSyncBody = await rNewSync.json();
assert.equal(newSyncBody.role, "student", "New user sync must never escalate to admin");
assert.equal(db.prepare("SELECT role FROM profiles WHERE firebase_uid = 'uid_brand_new'").get().role, "student");

// 5. Platform Admin denial without active authorization (ordinary admin, student, inactive platform_admin)
const admTok = signJwt({ uid: "uid_adm", sub: "uid_adm", email: "adm@kgkite.ac.in", email_verified: true });
const stuTok = signJwt({ uid: "uid_stu", sub: "uid_stu", email: "stu@kgkite.ac.in", email_verified: true });
const paInactTok = signJwt({ uid: "uid_pa_inactive", sub: "uid_pa_inactive", email: "painact@kgkite.ac.in", email_verified: true });

for (const tok of [admTok, stuTok, paInactTok]) {
  assert.equal((await worker.fetch(new Request(`https://${HOST}/api/platform/overview`, { headers: { ...edgeHeaders("GET", "/api/platform/overview"), authorization: `Bearer ${tok}` } }), env)).status, 403);
  assert.equal((await worker.fetch(new Request(`https://${HOST}/api/platform/tenants`, { headers: { ...edgeHeaders("GET", "/api/platform/tenants"), authorization: `Bearer ${tok}` } }), env)).status, 403);
}

// 6. Cross-tenant isolation
const otherTok = signJwt({ uid: "uid_other", sub: "uid_other", email: "other@other.edu", email_verified: true });
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/auth/me`, { headers: { ...edgeHeaders("GET", "/api/auth/me", HOST), authorization: `Bearer ${otherTok}` } }), env)).status, 403);
assert.equal((await worker.fetch(new Request(`https://${HOST}/api/profiles/prof_other`, { headers: { ...edgeHeaders("GET", "/api/profiles/prof_other", HOST), authorization: `Bearer ${admTok}` } }), env)).status, 404);

console.log("ALL GATE 9G AUTH COMPATIBILITY & SECURITY TESTS PASSED");
