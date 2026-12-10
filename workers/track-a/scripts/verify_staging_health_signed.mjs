import assert from "node:assert/strict";
import crypto from "node:crypto";

const WORKER_URL = (process.env.STAGING_WORKER_URL || "https://eihub-track-a-worker-staging.eihubsoi.workers.dev").replace(/\/+$/, "");
const TENANT_HOST = (process.env.TENANT_HOST || "staging-eihub.test").trim().toLowerCase();
const SIGNING_KEY = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();

if (!SIGNING_KEY) {
  console.error("FAIL: EDGE_TENANT_SIGNING_KEY environment variable is required (never hardcode or print secrets).");
  process.exit(1);
}

// 1. Confirm unsigned request is rejected (403)
const unsignedRes = await fetch(`${WORKER_URL}/api/health`);
const unsignedBody = await unsignedRes.json().catch(() => ({}));
assert.equal(unsignedRes.status, 403, `Expected 403 on unsigned /api/health, got ${unsignedRes.status}`);
assert.equal(unsignedBody.detail, "Missing edge tenant signature headers.");

// 2. Build exact HMAC-SHA256 signature matching workers/track-a/src/tenant.ts
const method = "GET";
const pathname = "/api/health";
const ts = String(Math.floor(Date.now() / 1000));
const nonce = crypto.randomUUID();
const canonical = `${method}|${pathname}|${TENANT_HOST}|${ts}|${nonce}`;
const sig = crypto.createHmac("sha256", SIGNING_KEY).update(canonical).digest("hex");

// 3. Send signed GET /api/health
const signedRes = await fetch(`${WORKER_URL}${pathname}`, {
  method,
  headers: {
    "x-tenant-host": TENANT_HOST,
    "x-tenant-host-ts": ts,
    "x-tenant-host-nonce": nonce,
    "x-tenant-host-sig": sig,
  },
});

const signedBody = await signedRes.json().catch(() => ({}));
assert.equal(signedRes.status, 200, `Expected 200 on signed /api/health, got ${signedRes.status}: ${JSON.stringify(signedBody)}`);
assert.equal(signedBody.status, "ok", "Expected status === 'ok'");
assert.equal(signedBody.healthy, true, "Expected healthy === true");
assert.equal(signedBody.database_connected, true, "Expected database_connected === true");
assert.equal(signedBody.r2_enabled, false, "Expected r2_enabled === false");
assert.ok(signedBody.tenant_id, "Expected tenant_id in response");

console.log(
  JSON.stringify(
    {
      result: "PASS",
      worker_url: WORKER_URL,
      tenant_host: TENANT_HOST,
      unsigned_status: unsignedRes.status,
      signed_status: signedRes.status,
      nonce_used: nonce,
      response: signedBody,
    },
    null,
    2,
  ),
);
