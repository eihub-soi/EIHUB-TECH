import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";

const WORKER_URL = (process.env.STAGING_WORKER_URL || "https://eihub-track-a-worker-staging.eihubsoi.workers.dev").replace(/\/+$/, "");
const SIGNING_KEY = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();
const API_KEY = (process.env.FIREBASE_API_KEY || "").trim();
const CRON_SECRET = (process.env.CRON_SECRET || "").trim();
const SA_PATH = (process.env.FIREBASE_SA_PATH || "").trim();
const EXPECTED_PROJECT = "eihub-track-a-staging";

if (!SIGNING_KEY || !API_KEY || !CRON_SECRET || !SA_PATH) {
  console.error("FAIL: EDGE_TENANT_SIGNING_KEY, FIREBASE_API_KEY, CRON_SECRET, and FIREBASE_SA_PATH are required in process memory.");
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

const runId = `b7a_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
const probeEmail = `b7a-probe-${runId}@kgkite.ac.in`;
const probePoNumber = `PO-B7A-${runId}`;
const probeCompName = `B7A-Probe-Comp-${runId}`;

let compId = null;
let reqId = null;
let poId = null;
let fileId = null;

const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
}

const [tokAdmin, tokFaculty, tokStudent1, tokOtherAdmin] = await Promise.all([
  mintStagingIdToken("w6HVHKfPezTMoWhuxiimrGae9k82"),
  mintStagingIdToken("6qAN9ZlgxMP0PHWgKWVquxgh3J93"),
  mintStagingIdToken("fDg2f6itGzXZIwIdGTRdBNvdN3W2"),
  mintStagingIdToken("oDC4XtqXXgX05Q24e1b97wDxsEN2"),
]);

try {
  // A. Cron Authentication & Empty Queue
  {
    const rBad = await fetch(`${WORKER_URL}/api/cron/process-account-deletions`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/cron/process-account-deletions", "staging-eihub.test"),
        authorization: "Bearer invalid-cron-secret-probe",
      },
    });
    assert.equal(rBad.status, 401);

    const rGood = await fetch(`${WORKER_URL}/api/cron/process-account-deletions`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/cron/process-account-deletions", "staging-eihub.test"),
        authorization: `Bearer ${CRON_SECRET}`,
      },
    });
    assert.equal(rGood.status, 200);
    const body = await rGood.json();
    assert.equal(body.processed, 0);
    assert.equal(body.failed, 0);
    record("A", "Cron authentication & empty-queue execution", "PASS", `invalid=${rBad.status}, valid=${rGood.status}, processed=${body.processed}, failed=${body.failed}`);
  }

  // B. Reversible Borrow Workflow (create temp comp -> submit -> approve -> return-request -> return-process -> cross-tenant 404)
  {
    const rComp = await fetch(`${WORKER_URL}/api/components`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/components", "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ name: probeCompName, category: "Probe", total_stock: 5, location: "Staging-Probe" }),
    });
    assert.equal(rComp.status, 201);
    compId = (await rComp.json()).id;

    const rSub = await fetch(`${WORKER_URL}/api/requests/submit`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/requests/submit", "staging-eihub.test"),
        authorization: `Bearer ${tokStudent1}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ purpose: `Gate B7a reversible probe ${runId}`, items: [{ component_id: compId, quantity: 1 }] }),
    });
    assert.equal(rSub.status, 201);
    reqId = (await rSub.json()).id;

    const rApp = await fetch(`${WORKER_URL}/api/requests/${reqId}/approve`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", `/api/requests/${reqId}/approve`, "staging-eihub.test"),
        authorization: `Bearer ${tokFaculty}`,
      },
    });
    assert.equal(rApp.status, 200);

    const rRetReq = await fetch(`${WORKER_URL}/api/requests/${reqId}/return-request`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", `/api/requests/${reqId}/return-request`, "staging-eihub.test"),
        authorization: `Bearer ${tokStudent1}`,
      },
    });
    assert.equal(rRetReq.status, 200);

    const rRetProc = await fetch(`${WORKER_URL}/api/requests/${reqId}/return-process`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", `/api/requests/${reqId}/return-process`, "staging-eihub.test"),
        authorization: `Bearer ${tokFaculty}`,
      },
    });
    assert.equal(rRetProc.status, 200);

    const rCross = await fetch(`${WORKER_URL}/api/requests/${reqId}`, {
      headers: {
        ...signEdgeHeaders("GET", `/api/requests/${reqId}`, "other.local"),
        authorization: `Bearer ${tokOtherAdmin}`,
      },
    });
    assert.equal(rCross.status, 404);
    record("B", "Reversible borrow request workflow & cross-tenant isolation", "PASS", `comp=201, submit=201, approve=200, returnReq=200, returnProc=200, crossTenant=${rCross.status}`);
  }

  // C. Atomic Purchase Order Import & Duplicate Guard
  {
    const poPayload = {
      supplier_name: "B7a Probe Supplier",
      po_number: probePoNumber,
      items: [{ component_id: compId, quantity: 2, unit_cost: 50 }],
    };
    const rPo = await fetch(`${WORKER_URL}/api/purchases/import/confirm`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/purchases/import/confirm", "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(poPayload),
    });
    assert.ok(rPo.status === 200 || rPo.status === 201, `Unexpected PO status: ${rPo.status}`);
    const poBody = await rPo.json();
    poId = poBody.po_id || poBody.id || poBody.purchase_order_id || null;

    const rDup = await fetch(`${WORKER_URL}/api/purchases/import/confirm`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/purchases/import/confirm", "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(poPayload),
    });
    assert.equal(rDup.status, 409);

    let delStatus = "skipped";
    if (poId) {
      const rDel = await fetch(`${WORKER_URL}/api/purchase-orders/${poId}`, {
        method: "DELETE",
        headers: {
          ...signEdgeHeaders("DELETE", `/api/purchase-orders/${poId}`, "staging-eihub.test"),
          authorization: `Bearer ${tokAdmin}`,
        },
      });
      assert.equal(rDel.status, 200);
      delStatus = String(rDel.status);
      poId = null;
    }
    record("C", "Atomic purchase order import & duplicate 409 guard", "PASS", `create=${rPo.status}, duplicate=${rDup.status}, delete=${delStatus}`);
  }

  // D. OTP HMAC with DISABLE_EMAIL_SENDING=true
  {
    const rOtp = await fetch(`${WORKER_URL}/api/auth/otp`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/auth/otp", "staging-eihub.test"),
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: probeEmail }),
    });
    assert.equal(rOtp.status, 200);

    const rBadVerify = await fetch(`${WORKER_URL}/api/auth/otp/verify`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/auth/otp/verify", "staging-eihub.test"),
        "content-type": "application/json",
      },
      body: JSON.stringify({ email: probeEmail, code: "000000" }),
    });
    assert.ok(rBadVerify.status === 400 || rBadVerify.status === 401, `Unexpected OTP verify status: ${rBadVerify.status}`);
    record("D", "OTP HMAC flow with DISABLE_EMAIL_SENDING=true", "PASS", `send=${rOtp.status}, wrongCode=${rBadVerify.status}`);
  }

  // E. Binary PDF Preview
  {
    const rPdf = await fetch(`${WORKER_URL}/api/admin/reports/preview-pdf`, {
      headers: {
        ...signEdgeHeaders("GET", "/api/admin/reports/preview-pdf", "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
      },
    });
    assert.equal(rPdf.status, 200);
    const ct = rPdf.headers.get("content-type") || "";
    assert.ok(ct.includes("application/pdf"), `Expected application/pdf, got ${ct}`);
    const bytes = Buffer.from(await rPdf.arrayBuffer());
    assert.equal(bytes.subarray(0, 5).toString("utf8"), "%PDF-");
    record("E", "Binary PDF report preview", "PASS", `status=${rPdf.status}, bytes=${bytes.length}, header=%PDF-`);
  }

  // F. KV Storage Upload, Download, Cross-Tenant 404, Delete, 404
  {
    const tinyPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
    const form = new FormData();
    form.append("file", new Blob([tinyPng], { type: "image/png" }), `b7a-probe-${runId}.png`);
    form.append("entity_type", "probe");
    form.append("entity_id", runId);

    const rUp = await fetch(`${WORKER_URL}/api/storage/upload`, {
      method: "POST",
      headers: {
        ...signEdgeHeaders("POST", "/api/storage/upload", "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
      },
      body: form,
    });
    assert.equal(rUp.status, 201);
    fileId = (await rUp.json()).id;

    const rGet = await fetch(`${WORKER_URL}/api/storage/files/${fileId}`, {
      headers: {
        ...signEdgeHeaders("GET", `/api/storage/files/${fileId}`, "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
      },
    });
    assert.equal(rGet.status, 200);

    const rCrossGet = await fetch(`${WORKER_URL}/api/storage/files/${fileId}`, {
      headers: {
        ...signEdgeHeaders("GET", `/api/storage/files/${fileId}`, "other.local"),
        authorization: `Bearer ${tokOtherAdmin}`,
      },
    });
    assert.equal(rCrossGet.status, 404);

    const rDel = await fetch(`${WORKER_URL}/api/storage/files/${fileId}`, {
      method: "DELETE",
      headers: {
        ...signEdgeHeaders("DELETE", `/api/storage/files/${fileId}`, "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
      },
    });
    assert.equal(rDel.status, 200);

    const rAfter = await fetch(`${WORKER_URL}/api/storage/files/${fileId}`, {
      headers: {
        ...signEdgeHeaders("GET", `/api/storage/files/${fileId}`, "staging-eihub.test"),
        authorization: `Bearer ${tokAdmin}`,
      },
    });
    assert.equal(rAfter.status, 404);
    fileId = null;
    record("F", "KV storage upload, download, cross-tenant 404, delete, post-delete 404", "PASS", `upload=201, get=200, crossTenant=404, delete=200, afterDelete=404`);
  }

  // G. Security Regression Checks
  {
    const rNoAuth = await fetch(`${WORKER_URL}/api/auth/me`, {
      headers: signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test"),
    });
    assert.equal(rNoAuth.status, 401);

    const rStudPdf = await fetch(`${WORKER_URL}/api/admin/reports/preview-pdf`, {
      headers: {
        ...signEdgeHeaders("GET", "/api/admin/reports/preview-pdf", "staging-eihub.test"),
        authorization: `Bearer ${tokStudent1}`,
      },
    });
    assert.equal(rStudPdf.status, 403);

    const rSpoof = await fetch(`${WORKER_URL}/api/health`, {
      headers: {
        ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test"),
        "x-tenant-id": "tenant_other_lab",
      },
    });
    assert.equal(rSpoof.status, 403);
    record("G", "Auth, RBAC, and tenant spoofing regression", "PASS", `unauth=${rNoAuth.status}, studentPdf=${rStudPdf.status}, spoof=${rSpoof.status}`);
  }
} finally {
  // Best-effort API cleanup of synthetic resources
  if (fileId) {
    await fetch(`${WORKER_URL}/api/storage/files/${fileId}`, {
      method: "DELETE",
      headers: { ...signEdgeHeaders("DELETE", `/api/storage/files/${fileId}`, "staging-eihub.test"), authorization: `Bearer ${tokAdmin}` },
    }).catch(() => {});
  }
  if (poId) {
    await fetch(`${WORKER_URL}/api/purchase-orders/${poId}`, {
      method: "DELETE",
      headers: { ...signEdgeHeaders("DELETE", `/api/purchase-orders/${poId}`, "staging-eihub.test"), authorization: `Bearer ${tokAdmin}` },
    }).catch(() => {});
  }
  if (compId) {
    await fetch(`${WORKER_URL}/api/components/${compId}`, {
      method: "DELETE",
      headers: { ...signEdgeHeaders("DELETE", `/api/components/${compId}`, "staging-eihub.test"), authorization: `Bearer ${tokAdmin}` },
    }).catch(() => {});
  }
}

console.log(JSON.stringify({
  runId,
  workerUrl: WORKER_URL,
  cleanupMarkers: { compId, reqId, probeEmail, probePoNumber, probeCompName },
  results,
}, null, 2));
