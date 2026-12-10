import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

const WORKER_URL = (process.env.STAGING_WORKER_URL || "https://eihub-track-a-worker-staging.eihubsoi.workers.dev").replace(/\/+$/, "");
const SIGNING_KEY = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();
const API_KEY = (process.env.FIREBASE_API_KEY || "").trim();
const SA_PATH = (process.env.FIREBASE_SA_PATH || "").trim();
const EXPECTED_PROJECT = "eihub-track-a-staging";

const TARGET_PROFILE_ID = "prof_deltest";
const TARGET_UID = "2BEKeuuLvuaXvEBo9c7NBinuxSA3";
const TARGET_EMAIL = "deltest@synthetic.local";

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
  if (!resp.ok) {
    throw new Error(`signInWithCustomToken failed (${resp.status}) for uid ${uid}`);
  }
  const data = await resp.json();
  if (!data.idToken) throw new Error("Missing idToken in Identity Toolkit response");
  return data.idToken;
}

const [tokAdmin, tokStudent, tokOtherAdmin] = await Promise.all([
  mintStagingIdToken("w6HVHKfPezTMoWhuxiimrGae9k82"),
  mintStagingIdToken("fDg2f6itGzXZIwIdGTRdBNvdN3W2"),
  mintStagingIdToken("oDC4XtqXXgX05Q24e1b97wDxsEN2"),
]);

const results = [];
function record(step, status, detail) {
  results.push({ step, status, detail });
}

// 1. Verify student cannot queue deletion (RBAC 403)
const rStud = await fetch(`${WORKER_URL}/api/profiles/${TARGET_PROFILE_ID}`, {
  method: "DELETE",
  headers: {
    ...signEdgeHeaders("DELETE", `/api/profiles/${TARGET_PROFILE_ID}`, "staging-eihub.test"),
    authorization: `Bearer ${tokStudent}`,
  },
});
assert.equal(rStud.status, 403);
record("1_rbac_student_delete_blocked", "PASS", `status=${rStud.status}`);

// 2. Verify cross-tenant admin gets 404 for prof_deltest
const rCrossDel = await fetch(`${WORKER_URL}/api/profiles/${TARGET_PROFILE_ID}`, {
  method: "DELETE",
  headers: {
    ...signEdgeHeaders("DELETE", `/api/profiles/${TARGET_PROFILE_ID}`, "other.local"),
    authorization: `Bearer ${tokOtherAdmin}`,
  },
});
assert.equal(rCrossDel.status, 404);
record("2_cross_tenant_delete_blocked", "PASS", `status=${rCrossDel.status}`);

// 3. Queue deletion via authorized admin DELETE /api/profiles/prof_deltest
const rQueue = await fetch(`${WORKER_URL}/api/profiles/${TARGET_PROFILE_ID}`, {
  method: "DELETE",
  headers: {
    ...signEdgeHeaders("DELETE", `/api/profiles/${TARGET_PROFILE_ID}`, "staging-eihub.test"),
    authorization: `Bearer ${tokAdmin}`,
  },
});
assert.equal(rQueue.status, 202);
const queueBody = await rQueue.json();
assert.equal(queueBody.id, TARGET_PROFILE_ID);
assert.equal(queueBody.status, "pending");
assert.equal(queueBody.queued, true);
assert.ok(queueBody.op_id);
const opId = queueBody.op_id;
record("3_queue_deletion", "PASS", `status=${rQueue.status}, op_id=${opId}, job_status=${queueBody.status}`);

// 4. Verify idempotent duplicate DELETE returns 200 with same op_id
const rDup = await fetch(`${WORKER_URL}/api/profiles/${TARGET_PROFILE_ID}`, {
  method: "DELETE",
  headers: {
    ...signEdgeHeaders("DELETE", `/api/profiles/${TARGET_PROFILE_ID}`, "staging-eihub.test"),
    authorization: `Bearer ${tokAdmin}`,
  },
});
assert.equal(rDup.status, 200);
const dupBody = await rDup.json();
assert.equal(dupBody.idempotent, true);
assert.equal(dupBody.op_id, opId);
record("4_idempotent_requeue", "PASS", `status=${rDup.status}, op_id=${dupBody.op_id}, idempotent=${dupBody.idempotent}`);

// 5. Execute deletion processor via authorized admin endpoint (/api/account-deletions/process-pending)
const rProc = await fetch(`${WORKER_URL}/api/account-deletions/process-pending`, {
  method: "POST",
  headers: {
    ...signEdgeHeaders("POST", "/api/account-deletions/process-pending", "staging-eihub.test"),
    authorization: `Bearer ${tokAdmin}`,
  },
});
assert.equal(rProc.status, 200);
const procBody = await rProc.json();
assert.equal(procBody.processed, 1);
assert.equal(procBody.failed, 0);
record("5_process_pending_deletion", "PASS", `status=${rProc.status}, processed=${procBody.processed}, failed=${procBody.failed}`);

// 6. Verify second process-pending run processes 0 jobs
const rProc2 = await fetch(`${WORKER_URL}/api/account-deletions/process-pending`, {
  method: "POST",
  headers: {
    ...signEdgeHeaders("POST", "/api/account-deletions/process-pending", "staging-eihub.test"),
    authorization: `Bearer ${tokAdmin}`,
  },
});
assert.equal(rProc2.status, 200);
const procBody2 = await rProc2.json();
assert.equal(procBody2.processed, 0);
assert.equal(procBody2.failed, 0);
record("6_second_run_empty", "PASS", `status=${rProc2.status}, processed=${procBody2.processed}, failed=${procBody2.failed}`);

// 7. Verify job state via GET /api/account-deletions
const rJobs = await fetch(`${WORKER_URL}/api/account-deletions`, {
  headers: {
    ...signEdgeHeaders("GET", "/api/account-deletions", "staging-eihub.test"),
    authorization: `Bearer ${tokAdmin}`,
  },
});
assert.equal(rJobs.status, 200);
const jobsBody = await rJobs.json();
const job = (jobsBody.items || []).find((j) => j.op_id === opId);
assert.ok(job, "Completed deletion job must appear in GET /api/account-deletions");
assert.equal(job.profile_id, TARGET_PROFILE_ID);
assert.equal(job.firebase_uid, TARGET_UID);
assert.equal(job.status, "completed");
assert.equal(Number(job.auth_done), 1);
assert.equal(Number(job.firestore_done), 1);
assert.equal(Number(job.attempts), 1);
record("7_job_terminal_state", "PASS", `status=${job.status}, auth_done=${job.auth_done}, firestore_done=${job.firestore_done}, attempts=${job.attempts}`);

// 8. Verify cross-tenant admin cannot see the deletion job
const rOtherJobs = await fetch(`${WORKER_URL}/api/account-deletions`, {
  headers: {
    ...signEdgeHeaders("GET", "/api/account-deletions", "other.local"),
    authorization: `Bearer ${tokOtherAdmin}`,
  },
});
assert.equal(rOtherJobs.status, 200);
const otherJobsBody = await rOtherJobs.json();
assert.equal((otherJobsBody.items || []).some((j) => j.op_id === opId), false);
record("8_cross_tenant_job_isolation", "PASS", "other_tenant_cannot_see_job=true");

// 9. Verify staging health endpoint
const rHealth = await fetch(`${WORKER_URL}/api/health`, {
  headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test"),
});
assert.equal(rHealth.status, 200);
record("9_staging_health", "PASS", `status=${rHealth.status}`);

console.log(JSON.stringify({
  workerUrl: WORKER_URL,
  target: { profileId: TARGET_PROFILE_ID, uid: TARGET_UID, email: TARGET_EMAIL, opId },
  results,
}, null, 2));
