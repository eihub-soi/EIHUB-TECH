import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

const WORKER_URL = (process.env.STAGING_WORKER_URL || "https://eihub-track-a-worker-staging.eihubsoi.workers.dev").replace(/\/+$/, "");
const SIGNING_KEY = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();
const API_KEY = (process.env.FIREBASE_API_KEY || "").trim();
const SA_PATH = (process.env.FIREBASE_SA_PATH || "").trim();
const EXPECTED_PROJECT = "eihub-track-a-staging";
const TARGET_OP_ID = "op_9e8b1004a23a441a";
const TARGET_PROFILE_ID = "prof_deltest";
const TARGET_UID = "2BEKeuuLvuaXvEBo9c7NBinuxSA3";

if (!SIGNING_KEY || !API_KEY || !SA_PATH) {
  console.error("FAIL: EDGE_TENANT_SIGNING_KEY, FIREBASE_API_KEY, and FIREBASE_SA_PATH are required.");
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

function signEdgeHeaders(method, pathname, host, tsOffsetSec = 0, nonce = crypto.randomUUID()) {
  const ts = String(Math.floor(Date.now() / 1000) + tsOffsetSec);
  const canonical = `${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(canonical).digest("hex");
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
  if (!resp.ok) throw new Error(`signInWithCustomToken failed (${resp.status}) for uid ${uid}`);
  const data = await resp.json();
  if (!data.idToken) throw new Error("Missing idToken");
  return data.idToken;
}

const [tokAdmin, tokOtherAdmin] = await Promise.all([
  mintStagingIdToken("w6HVHKfPezTMoWhuxiimrGae9k82"),
  mintStagingIdToken("oDC4XtqXXgX05Q24e1b97wDxsEN2"),
]);

// Single controlled retry for op_9e8b1004a23a441a only
const rRetry = await fetch(`${WORKER_URL}/api/account-deletions/${TARGET_OP_ID}/retry`, {
  method: "POST",
  headers: {
    ...signEdgeHeaders("POST", `/api/account-deletions/${TARGET_OP_ID}/retry`, "staging-eihub.test"),
    authorization: `Bearer ${tokAdmin}`,
  },
});
const retryText = await rRetry.text();
if (rRetry.status !== 200) {
  console.error(JSON.stringify({ step: "single_retry", status: rRetry.status, body: retryText }, null, 2));
  process.exit(1);
}
const retryBody = JSON.parse(retryText);
assert.equal(retryBody.op_id, TARGET_OP_ID);
assert.equal(retryBody.profile_id, TARGET_PROFILE_ID);
assert.equal(retryBody.status, "completed");
assert.equal(retryBody.auth_done, true);
assert.equal(retryBody.firestore_done, true);

// Verify job listing & cross-tenant isolation
const rJobs = await fetch(`${WORKER_URL}/api/account-deletions`, {
  headers: {
    ...signEdgeHeaders("GET", "/api/account-deletions", "staging-eihub.test"),
    authorization: `Bearer ${tokAdmin}`,
  },
});
assert.equal(rJobs.status, 200);
const jobsBody = await rJobs.json();
const job = (jobsBody.items || []).find((j) => j.op_id === TARGET_OP_ID);
assert.ok(job);
assert.equal(job.status, "completed");

const rOtherJobs = await fetch(`${WORKER_URL}/api/account-deletions`, {
  headers: {
    ...signEdgeHeaders("GET", "/api/account-deletions", "other.local"),
    authorization: `Bearer ${tokOtherAdmin}`,
  },
});
assert.equal(rOtherJobs.status, 200);
const otherJobsBody = await rOtherJobs.json();
assert.equal((otherJobsBody.items || []).some((j) => j.op_id === TARGET_OP_ID), false);

const rHealth = await fetch(`${WORKER_URL}/api/health`, {
  headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test"),
});
assert.equal(rHealth.status, 200);

console.log(JSON.stringify({
  workerUrl: WORKER_URL,
  opId: TARGET_OP_ID,
  profileId: TARGET_PROFILE_ID,
  uid: TARGET_UID,
  retryResult: retryBody,
  jobState: {
    id: job.id,
    op_id: job.op_id,
    status: job.status,
    attempts: job.attempts,
    auth_done: job.auth_done,
    firestore_done: job.firestore_done,
    last_error_category: job.last_error_category,
  },
  crossTenantJobVisible: false,
  healthStatus: rHealth.status,
}, null, 2));
