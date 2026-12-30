import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { clearJwksCache } from "../src/auth.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const SIGNING_KEY = "dev-otp-reg-hmac-key-0000000000000000";
const OTP_SECRET = "dev-otp-hmac-secret-0000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const HOST = "127.0.0.1";
const ALLOWED_ORIGIN = "https://ei-hub.vercel.app";

const db = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
  "../migrations/0011_components_is_active.sql",
  "../migrations/0012_stock_entries_history.sql",
  "../migrations/0013_stock_entries_grouping.sql",
  "../migrations/0014_single_institution_cleanup.sql",
  "../migrations/0015_consolidate_schema_migrations.sql",
  "../migrations/0024_profile_suspension_metadata.sql",
]) {
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = "2026-12-30T07:00:00Z";
db.prepare("INSERT OR IGNORE INTO departments (id, name, normalized_name, is_active) VALUES (?, ?, ?, 1)").run(
  "dept_cse", "CSE", "cse",
);
db.prepare("INSERT OR IGNORE INTO academic_years (id, name, normalized_name, display_order, is_active) VALUES (?, ?, ?, 1, 1)").run(
  "yr_1", "1st Year", "1st year",
);
const yrRow = db.prepare("SELECT id FROM academic_years WHERE normalized_name = '1st year' LIMIT 1").get();
db.prepare("INSERT INTO batches (id, start_year, end_year, name, normalized_name, department_id, department_name, is_active, created_at, updated_at) VALUES (?, 2025, 2029, ?, ?, ?, ?, 1, ?, ?)").run(
  "batch_25", "2025–2029", "2025–2029", "dept_cse", "CSE", now, now,
);

const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "otp-reg-kid";
const jwksJson = JSON.stringify({ keys: [jwk] });

function makeJwt(uid, email, emailVerified = false) {
  const b64 = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const hdr = b64({ alg: "RS256", typ: "JWT", kid: "otp-reg-kid" });
  const pay = b64({
    sub: uid,
    user_id: uid,
    email,
    email_verified: emailVerified,
    aud: PROJECT_ID,
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    iat: nowSec - 60,
    exp: nowSec + 3600,
    auth_time: nowSec - 60,
  });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${hdr}.${pay}`), privateKey).toString("base64url");
  return `${hdr}.${pay}.${sig}`;
}

const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    let params = [];
    const api = {
      bind(...args) { params = args; return api; },
      async first() { return stmt.get(...params) ?? null; },
      async all() { return { results: stmt.all(...params) }; },
      async run() {
        const info = stmt.run(...params);
        return { meta: { changes: Number(info.changes ?? 0) } };
      },
    };
    return api;
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

const env = {
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  DEV_JWKS_JSON: jwksJson,
  ALLOWED_ORIGINS: ALLOWED_ORIGIN,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  OTP_HMAC_SECRET: OTP_SECRET,
  R2_ENABLED: "false",
  DISABLE_EMAIL_SENDING: "true",
  DB: d1,
};

async function callApi(method, pathAndQuery, { rawAuth, token, body } = {}) {
  const pathOnly = pathAndQuery.split("?")[0];
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${pathOnly}|${HOST}|${ts}|${nonce}`).digest("hex");
  const headers = new Headers({
    "x-edge-host": HOST,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
    origin: ALLOWED_ORIGIN,
  });
  if (rawAuth) headers.set("authorization", rawAuth);
  else if (token) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  const req = new Request(`https://${HOST}${pathAndQuery}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env, { waitUntil() {} });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, json, text };
}

clearJwksCache();
clearRateLimitBucketsForTests();

const stuEmail = "new.student@kgkite.ac.in";
const stuUid = "uid_new_stu_1";

// 1. Seed a valid OTP hash (simulating /api/auth/otp) and verify wrong OTP fails, then valid OTP succeeds
const validCode = "482913";
const otpHash = crypto.createHmac("sha256", OTP_SECRET).update(`${stuEmail}:${validCode}`).digest("hex");
const futureIso = new Date(Date.now() + 600_000).toISOString();
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, ?, ?, 0, 0, ?, ?)").run(
  "otp_test_1", stuEmail, otpHash, futureIso, now,
);

// Wrong OTP
const badOtpRes = await callApi("POST", "/api/auth/otp/verify", { body: { email: stuEmail, code: "111111" } });
assert.equal(badOtpRes.status, 400);
assert.equal(badOtpRes.json.code, "INVALID_OTP");

// Correct OTP (even if a stale/malformed Authorization header were sent, public OTP verify is public)
const okOtpRes = await callApi("POST", "/api/auth/otp/verify", { body: { email: stuEmail, code: validCode } });
assert.equal(okOtpRes.status, 200);
assert.equal(okOtpRes.json.success, true);
assert.ok(okOtpRes.json.otp_verification_token, "OTP verify must return signed otp_verification_token");

// Reusing the same OTP must fail with OTP_USED
const reuseOtpRes = await callApi("POST", "/api/auth/otp/verify", { body: { email: stuEmail, code: validCode } });
assert.equal(reuseOtpRes.status, 400);
assert.equal(reuseOtpRes.json.code, "OTP_USED");

// Expired OTP must fail with OTP_EXPIRED
const expiredCode = "654321";
const expiredHash = crypto.createHmac("sha256", OTP_SECRET).update(`${stuEmail}:${expiredCode}`).digest("hex");
db.prepare("INSERT INTO otp_verifications (id, email, otp_hash, attempts, is_used, expires_at, created_at) VALUES (?, ?, ?, 0, 0, ?, ?)").run(
  "otp_test_exp", stuEmail, expiredHash, "2020-01-01T00:00:00Z", now,
);
const expOtpRes = await callApi("POST", "/api/auth/otp/verify", { body: { email: stuEmail, code: expiredCode } });
assert.equal(expOtpRes.status, 400);
assert.equal(expOtpRes.json.code, "OTP_EXPIRED");

// 2. Malformed / concatenated JWT on /api/profiles/sync must fail with 401
const jwtUnverified = makeJwt(stuUid, stuEmail, false);
const malformedSync = await callApi("POST", "/api/profiles/sync", {
  rawAuth: `Bearer ${jwtUnverified}, Bearer ${jwtUnverified}`,
  body: { id: stuUid, email: stuEmail, full_name: "New Student", otp_verification_token: okOtpRes.json.otp_verification_token },
});
assert.equal(malformedSync.status, 401);
assert.equal(malformedSync.json.detail, "Malformed JWT token.");

// 3. Unverified email_verified=false WITHOUT otp_verification_token must fail with 403
const noProofSync = await callApi("POST", "/api/profiles/sync", {
  token: jwtUnverified,
  body: { id: stuUid, email: stuEmail, full_name: "New Student" },
});
assert.equal(noProofSync.status, 403);

// 4. Tampered otp_verification_token must fail with 403
const tamperedSync = await callApi("POST", "/api/profiles/sync", {
  token: jwtUnverified,
  body: { id: stuUid, email: stuEmail, full_name: "New Student", otp_verification_token: `${okOtpRes.json.otp_verification_token}x` },
});
assert.equal(tamperedSync.status, 403);

// 5. Valid registration: email_verified=false + valid otp_verification_token -> 200 & profile created
const validSync = await callApi("POST", "/api/profiles/sync", {
  token: jwtUnverified,
  body: {
    id: stuUid,
    firebase_uid: stuUid,
    email: stuEmail,
    full_name: "New Student",
    role: "student",
    department: "CSE",
    department_id: "dept_cse",
    year_of_study: "1st Year",
    academic_year_id: yrRow.id,
    batch_id: "batch_25",
    batch_name: "2025–2029",
    phone: "9876543210",
    register_number: "711725104001",
    roll_number: "25CSE001",
    otp_verification_token: okOtpRes.json.otp_verification_token,
  },
});
assert.equal(validSync.status, 200);
assert.equal(validSync.json.email, stuEmail);
assert.equal(validSync.json.role, "student");

// 6. Newly registered student can now authenticate normally on GET /api/profiles
const profileMe = await callApi("GET", "/api/profiles", { token: jwtUnverified });
assert.equal(profileMe.status, 200);
assert.equal(profileMe.json.id, stuUid);

console.log("ALL OTP REGISTRATION & JWT AUTH REGRESSION TESTS PASSED (6/6)");
