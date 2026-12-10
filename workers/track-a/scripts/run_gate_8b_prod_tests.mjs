import assert from "node:assert/strict";
import crypto from "node:crypto";

const WORKER_URL = "https://eihub-track-a-worker-production.eihubsoi.workers.dev";
const HOST = "testcase-ei.vercel.app";
const SIGNING_KEY = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();
const CRON_SECRET = (process.env.CRON_SECRET || "").trim();

if (!SIGNING_KEY || !CRON_SECRET) {
  console.error("FAIL: EDGE_TENANT_SIGNING_KEY and CRON_SECRET are required in process memory.");
  process.exit(1);
}

function signEdgeHeaders(method, pathname, host = HOST, tsOffsetSec = 0, nonce = crypto.randomUUID()) {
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

const results = [];
function record(id, name, status, detail) {
  results.push({ id, name, status, detail });
}

// 1. Signed /api/health
const healthHeaders = signEdgeHeaders("GET", "/api/health");
const rHealth = await fetch(`${WORKER_URL}/api/health`, { headers: healthHeaders });
assert.equal(rHealth.status, 200);
const healthBody = await rHealth.json();
assert.equal(healthBody.healthy, true);
assert.equal(healthBody.database_connected, true);
assert.equal(healthBody.tenant_id, "tenant_kgisl_eihub");
assert.equal(healthBody.r2_enabled, false);
record("1", "Signed production /api/health", "PASS", `status=${rHealth.status}, tenant=${healthBody.tenant_id}, r2=${healthBody.r2_enabled}`);

// 2. Unsigned, invalid, expired, and spoofed-tenant signature rejections
const rUnsigned = await fetch(`${WORKER_URL}/api/health`);
assert.equal(rUnsigned.status, 403);

const badSigHdr = signEdgeHeaders("GET", "/api/health");
badSigHdr["x-tenant-host-sig"] = "0".repeat(64);
const rBadSig = await fetch(`${WORKER_URL}/api/health`, { headers: badSigHdr });
assert.equal(rBadSig.status, 403);

const rExpired = await fetch(`${WORKER_URL}/api/health`, { headers: signEdgeHeaders("GET", "/api/health", HOST, -120) });
assert.equal(rExpired.status, 403);

const rSpoof = await fetch(`${WORKER_URL}/api/health`, {
  headers: { ...signEdgeHeaders("GET", "/api/health"), "x-tenant-id": "tenant_other_lab" },
});
assert.equal(rSpoof.status, 403);
record("2", "HMAC unsigned/invalid/expired/spoof rejection", "PASS", `unsigned=${rUnsigned.status}, badSig=${rBadSig.status}, expired=${rExpired.status}, spoof=${rSpoof.status}`);

// 3. Nonce replay rejection (re-use Test 1 headers)
const rReplay = await fetch(`${WORKER_URL}/api/health`, { headers: healthHeaders });
assert.equal(rReplay.status, 403);
record("3", "Nonce replay rejection", "PASS", `replay=${rReplay.status}`);

// 4. Missing & invalid Firebase JWT rejection
const rNoJwt = await fetch(`${WORKER_URL}/api/auth/me`, { headers: signEdgeHeaders("GET", "/api/auth/me") });
assert.equal(rNoJwt.status, 401);

const rBadJwt = await fetch(`${WORKER_URL}/api/auth/me`, {
  headers: { ...signEdgeHeaders("GET", "/api/auth/me"), authorization: "Bearer invalid.jwt.token" },
});
assert.equal(rBadJwt.status, 401);
record("4", "Missing & invalid Firebase JWT rejection", "PASS", `noJwt=${rNoJwt.status}, badJwt=${rBadJwt.status}`);

// 5. Unauthenticated RBAC & Cron authorization checks
const rAdmProf = await fetch(`${WORKER_URL}/api/admin/profiles`, { headers: signEdgeHeaders("GET", "/api/admin/profiles") });
assert.equal(rAdmProf.status, 401);

const rAdmDel = await fetch(`${WORKER_URL}/api/account-deletions`, { headers: signEdgeHeaders("GET", "/api/account-deletions") });
assert.equal(rAdmDel.status, 401);

const rCronBad = await fetch(`${WORKER_URL}/api/cron/check-reminders`, {
  method: "POST",
  headers: { ...signEdgeHeaders("POST", "/api/cron/check-reminders"), authorization: "Bearer invalid-cron-secret" },
});
assert.equal(rCronBad.status, 401);

const rCronOk = await fetch(`${WORKER_URL}/api/cron/check-reminders`, {
  method: "POST",
  headers: { ...signEdgeHeaders("POST", "/api/cron/check-reminders"), authorization: `Bearer ${CRON_SECRET}` },
});
assert.equal(rCronOk.status, 200);
const cronBody = await rCronOk.json();
assert.equal(cronBody.noop, true);
record("5", "Unauthenticated RBAC & Cron auth (no-op)", "PASS", `adminProfiles=${rAdmProf.status}, accountDel=${rAdmDel.status}, cronBad=${rCronBad.status}, cronOk=${rCronOk.status}, noop=${cronBody.noop}`);

// 6. Cross-tenant / unknown-host isolation rejection
const rUnknownHost = await fetch(`${WORKER_URL}/api/health`, {
  headers: signEdgeHeaders("GET", "/api/health", "unknown-tenant.local"),
});
assert.equal(rUnknownHost.status, 403);
record("6", "Cross-tenant / unknown-host isolation", "PASS", `unknownHost=${rUnknownHost.status}`);

// 7. Read-only public API checks
const rCfg = await fetch(`${WORKER_URL}/api/public/tenant-config`, { headers: signEdgeHeaders("GET", "/api/public/tenant-config") });
assert.equal(rCfg.status, 200);

const rWeb = await fetch(`${WORKER_URL}/api/public/website`, { headers: signEdgeHeaders("GET", "/api/public/website") });
assert.equal(rWeb.status, 200);
record("7", "Read-only public API checks", "PASS", `tenantConfig=${rCfg.status}, website=${rWeb.status}`);

console.log(JSON.stringify({ workerUrl: WORKER_URL, host: HOST, results }, null, 2));
