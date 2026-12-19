import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";

const SIGNING_KEY = "dev-put-profile-hmac-key-00000000000000000";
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
db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_kgisl_eihub", "kgisl", "KGISL Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_kgisl", "tenant_kgisl_eihub", HOST, "tok_kgisl", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").run(
  "tenant_other", "other", "Other Synthetic", "active", tsIso, tsIso,
);
db.prepare("INSERT OR IGNORE INTO tenant_domains (id, tenant_id, hostname, is_primary, verification_token, verified_at, created_at) VALUES (?, ?, ?, 1, ?, ?, ?)").run(
  "dom_other", "tenant_other", OTHER_HOST, "tok_other", tsIso, tsIso,
);

const insertProfile = db.prepare(
  "INSERT OR REPLACE INTO profiles (id, tenant_id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
);
insertProfile.run("prof_adm", "tenant_kgisl_eihub", "uid_adm", "adm@kgkite.ac.in", "Admin One", "admin", 1, tsIso, tsIso);
insertProfile.run("prof_stu", "tenant_kgisl_eihub", "uid_stu", "stu@kgkite.ac.in", "Student One", "student", 1, tsIso, tsIso);
insertProfile.run("prof_other", "tenant_other", "uid_other", "other@other.edu", "Other User", "student", 1, tsIso, tsIso);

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
jwk.kid = "put-prof-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
const b64u = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");

function signJwt(claims) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "put-prof-kid" });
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
  DB: wrapD1(db),
  FILES_KV: { async get() { return null; }, async put() {}, async delete() {} },
};

clearJwksCache();

const admTok = signJwt({ uid: "uid_adm", sub: "uid_adm", email: "adm@kgkite.ac.in", email_verified: true });
const stuTok = signJwt({ uid: "uid_stu", sub: "uid_stu", email: "stu@kgkite.ac.in", email_verified: true });

// 1. Admin updates student profile with full UserManagement.tsx payload (including boolean is_active)
const rAdmUpd = await worker.fetch(
  new Request(`https://${HOST}/api/profiles/prof_stu`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", "/api/profiles/prof_stu"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
    body: JSON.stringify({
      user_id: "prof_stu",
      email: "stu@kgkite.ac.in",
      full_name: "Student Updated",
      role: "faculty",
      department: "ECE",
      phone: "9876543210",
      mobile_number: "9876543210",
      register_number: "711722106001",
      roll_number: "22EC001",
      institution: "KGiSL Institute of Technology",
      year_of_study: "3rd Year",
      faculty_id: "FAC-101",
      is_active: false,
      username: "stu@kgkite.ac.in",
    }),
  }),
  env,
);
assert.equal(rAdmUpd.status, 200);
const updBody = await rAdmUpd.json();
assert.equal(updBody.success, true);
assert.equal(updBody.updated, true);
assert.equal(updBody.id, "prof_stu");
assert.ok(updBody.user);
assert.equal(updBody.user.user_id, "prof_stu");
assert.equal(updBody.user.full_name, "Student Updated");
assert.equal(updBody.user.role, "faculty");
assert.equal(updBody.user.department, "ECE");
assert.equal(updBody.user.phone, "9876543210");
assert.equal(updBody.user.mobile_number, "9876543210");
assert.equal(updBody.user.faculty_id, "FAC-101");
assert.equal(updBody.user.is_active, false);

// Re-activate student for remaining tests
const rReactivate = await worker.fetch(
  new Request(`https://${HOST}/api/profiles/prof_stu`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", "/api/profiles/prof_stu"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
    body: JSON.stringify({ role: "student", is_active: true }),
  }),
  env,
);
assert.equal(rReactivate.status, 200);
assert.equal((await rReactivate.json()).user.is_active, true);

// 2. Student cannot update another user's profile (403) and cannot escalate own role/is_active
assert.equal(
  (await worker.fetch(
    new Request(`https://${HOST}/api/profiles/prof_adm`, {
      method: "PUT",
      headers: { ...edgeHeaders("PUT", "/api/profiles/prof_adm"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
      body: JSON.stringify({ full_name: "Hacked" }),
    }),
    env,
  )).status,
  403,
);
const rSelf = await worker.fetch(
  new Request(`https://${HOST}/api/profiles/prof_stu`, {
    method: "PUT",
    headers: { ...edgeHeaders("PUT", "/api/profiles/prof_stu"), authorization: `Bearer ${stuTok}`, "content-type": "application/json" },
    body: JSON.stringify({ full_name: "Student Self", role: "admin", is_active: false }),
  }),
  env,
);
assert.equal(rSelf.status, 200);
const selfBody = await rSelf.json();
assert.equal(selfBody.user.full_name, "Student Self");
assert.equal(selfBody.user.role, "student");
assert.equal(selfBody.user.is_active, true);

// 3. Cross-tenant PUT /api/profiles/:id rejected with 404
assert.equal(
  (await worker.fetch(
    new Request(`https://${HOST}/api/profiles/prof_other`, {
      method: "PUT",
      headers: { ...edgeHeaders("PUT", "/api/profiles/prof_other"), authorization: `Bearer ${admTok}`, "content-type": "application/json" },
      body: JSON.stringify({ full_name: "Cross Tenant" }),
    }),
    env,
  )).status,
  404,
);

console.log("ALL PROFILE UPDATE COMPATIBILITY TESTS PASSED");
