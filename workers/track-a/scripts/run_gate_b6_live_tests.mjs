import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

const WORKER_URL = (process.env.STAGING_WORKER_URL || "https://eihub-track-a-worker-staging.eihubsoi.workers.dev").replace(/\/+$/, "");
const SIGNING_KEY = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();
const API_KEY = (process.env.FIREBASE_API_KEY || "").trim();
const SA_PATH = (process.env.FIREBASE_SA_PATH || "").trim();
const EXPECTED_PROJECT = "eihub-track-a-staging";

if (!SIGNING_KEY || !API_KEY || !SA_PATH) {
  console.error("FAIL: EDGE_TENANT_SIGNING_KEY, FIREBASE_API_KEY, and FIREBASE_SA_PATH are required in process memory.");
  process.exit(1);
}

const sa = JSON.parse(fs.readFileSync(SA_PATH, "utf8"));
if (sa.project_id !== EXPECTED_PROJECT || sa.client_email !== `firebase-adminsdk-fbsvc@${EXPECTED_PROJECT}.iam.gserviceaccount.com`) {
  console.error("FAIL: Service account JSON does not match eihub-track-a-staging.");
  process.exit(1);
}

function b64u(input) {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : Buffer.from(JSON.stringify(input), "utf8");
  return buf.toString("base64url");
}

function signEdgeHeaders(method, pathname, host, tsOffsetSec = 0, nonce = crypto.randomUUID(), key = SIGNING_KEY) {
  const ts = String(Math.floor(Date.now() / 1000) + tsOffsetSec);
  const canonical = `${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`;
  const sig = crypto.createHmac("sha256", key).update(canonical).digest("hex");
  return {
    "x-tenant-host": host,
    "x-tenant-host-ts": ts,
    "x-tenant-host-nonce": nonce,
    "x-tenant-host-sig": sig,
  };
}

async function mintStagingIdToken(uid) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u({ alg: "RS256", typ: "JWT" });
  const payload = b64u({
    iss: sa.client_email,
    sub: sa.client_email,
    aud: "https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit",
    iat: now,
    exp: now + 3600,
    uid,
  });
  const sig = crypto.createSign("RSA-SHA256").update(`${header}.${payload}`).sign(sa.private_key).toString("base64url");
  const customToken = `${header}.${payload}.${sig}`;

  const resp = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(API_KEY)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: customToken, returnSecureToken: true }),
  });
  if (!resp.ok) {
    throw new Error(`signInWithCustomToken failed (${resp.status}) for uid ${uid}`);
  }
  const data = await resp.json();
  if (!data.idToken) throw new Error("Missing idToken in Identity Toolkit response");
  return data.idToken;
}

const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
}

// Mint synthetic ID tokens in memory (read-only; zero user modifications)
const [tokPlatform, tokAdmin, tokFaculty, tokStudent1, tokOtherAdmin] = await Promise.all([
  mintStagingIdToken("33RauAx3M6ZaY9XHeRjZMjAlsV12"),
  mintStagingIdToken("w6HVHKfPezTMoWhuxiimrGae9k82"),
  mintStagingIdToken("6qAN9ZlgxMP0PHWgKWVquxgh3J93"),
  mintStagingIdToken("fDg2f6itGzXZIwIdGTRdBNvdN3W2"),
  mintStagingIdToken("oDC4XtqXXgX05Q24e1b97wDxsEN2"),
]);

// Test F: HMAC signature & nonce replay protection
{
  const hdrs = signEdgeHeaders("GET", "/api/health", "staging-eihub.test");
  const r1 = await fetch(`${WORKER_URL}/api/health`, { headers: hdrs });
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.database_connected, true);
  assert.equal(b1.r2_enabled, false);

  const rReplay = await fetch(`${WORKER_URL}/api/health`, { headers: hdrs });
  assert.equal(rReplay.status, 403);

  const rSpoof = await fetch(`${WORKER_URL}/api/health`, { headers: { ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test"), "x-tenant-id": "tenant_other_lab" } });
  assert.equal(rSpoof.status, 403);
  record("F", "HMAC signature, nonce replay & spoofing protection", "PASS", "200 valid, 403 replay, 403 spoof");
}

// Test A: Valid Firebase RS256 ID token
{
  const rMe = await fetch(`${WORKER_URL}/api/auth/me`, {
    headers: { ...signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test"), authorization: `Bearer ${tokStudent1}` },
  });
  assert.equal(rMe.status, 200);
  const bMe = await rMe.json();
  assert.equal(bMe.user.role, "student");
  assert.equal(bMe.user.tenant_id, "tenant_kgisl_eihub");
  record("A", "Valid Firebase RS256 ID token", "PASS", `200 role=${bMe.user.role}`);
}

// Test B: Invalid token rejection (401)
{
  const rMissing = await fetch(`${WORKER_URL}/api/auth/me`, { headers: signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test") });
  assert.equal(rMissing.status, 401);
  const rBad = await fetch(`${WORKER_URL}/api/auth/me`, { headers: { ...signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test"), authorization: "Bearer not.a.jwt" } });
  assert.equal(rBad.status, 401);
  const rTamper = await fetch(`${WORKER_URL}/api/auth/me`, { headers: { ...signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test"), authorization: `Bearer ${tokStudent1.slice(0, -4)}AAAA` } });
  assert.equal(rTamper.status, 401);
  record("B", "Invalid token rejection", "PASS", "401 missing/malformed/tampered JWT");
}

// Test C: Admin, Faculty, Student & Platform RBAC (read-only)
{
  const sAdm = await fetch(`${WORKER_URL}/api/admin/profiles`, { headers: { ...signEdgeHeaders("GET", "/api/admin/profiles", "staging-eihub.test"), authorization: `Bearer ${tokStudent1}` } });
  assert.equal(sAdm.status, 403);
  const fReq = await fetch(`${WORKER_URL}/api/requests`, { headers: { ...signEdgeHeaders("GET", "/api/requests", "staging-eihub.test"), authorization: `Bearer ${tokFaculty}` } });
  assert.equal(fReq.status, 200);
  const fAdm = await fetch(`${WORKER_URL}/api/admin/profiles`, { headers: { ...signEdgeHeaders("GET", "/api/admin/profiles", "staging-eihub.test"), authorization: `Bearer ${tokFaculty}` } });
  assert.equal(fAdm.status, 403);
  const aAdm = await fetch(`${WORKER_URL}/api/admin/profiles`, { headers: { ...signEdgeHeaders("GET", "/api/admin/profiles", "staging-eihub.test"), authorization: `Bearer ${tokAdmin}` } });
  assert.equal(aAdm.status, 200);
  const aPlat = await fetch(`${WORKER_URL}/api/platform/overview`, { headers: { ...signEdgeHeaders("GET", "/api/platform/overview", "staging-eihub.test"), authorization: `Bearer ${tokAdmin}` } });
  assert.equal(aPlat.status, 403);
  const pPlat = await fetch(`${WORKER_URL}/api/platform/overview`, { headers: { ...signEdgeHeaders("GET", "/api/platform/overview", "staging-eihub.test"), authorization: `Bearer ${tokPlatform}` } });
  assert.equal(pPlat.status, 200);
  record("C", "Admin, Faculty, Student & Platform RBAC", "PASS", "Student 403, Faculty 200/403, Admin 200/403, Platform 200");
}

// Test D: Cross-tenant read isolation
{
  const oOnKgisl = await fetch(`${WORKER_URL}/api/auth/me`, { headers: { ...signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test"), authorization: `Bearer ${tokOtherAdmin}` } });
  assert.equal(oOnKgisl.status, 403);
  const aOnOther = await fetch(`${WORKER_URL}/api/auth/me`, { headers: { ...signEdgeHeaders("GET", "/api/auth/me", "other.local"), authorization: `Bearer ${tokAdmin}` } });
  assert.equal(aOnOther.status, 403);
  const oReq = await fetch(`${WORKER_URL}/api/requests/req_k1`, { headers: { ...signEdgeHeaders("GET", "/api/requests/req_k1", "other.local"), authorization: `Bearer ${tokOtherAdmin}` } });
  assert.equal(oReq.status, 404);
  const oFile = await fetch(`${WORKER_URL}/api/storage/files/file_k1`, { headers: { ...signEdgeHeaders("GET", "/api/storage/files/file_k1", "other.local"), authorization: `Bearer ${tokOtherAdmin}` } });
  assert.equal(oFile.status, 404);
  record("D", "Cross-tenant read isolation", "PASS", "403 cross-tenant auth, 404 req_k1 & file_k1");
}

// Test E: Firebase token revocation checking (distinguishes active accounts:lookup from revoked-token rejection)
{
  const rActive = await fetch(`${WORKER_URL}/api/auth/me`, { headers: { ...signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test"), authorization: `Bearer ${tokAdmin}` } });
  assert.equal(rActive.status, 200);
  record("E_active", "Firebase revocation check (active user accounts:lookup)", "PASS", "accounts:lookup active=200");
  record("E_revoked", "Firebase revoked/disabled token rejection", "BLOCKED", "No pre-existing revoked/disabled synthetic user; modifying/disabling users prohibited");
}

console.log(JSON.stringify({ worker_url: WORKER_URL, results }, null, 2));
