import assert from "node:assert/strict";
import proxyWorker from "../worker/index.ts";
import { verifyEdgeTenantSignature } from "../../workers/track-a/src/tenant.ts";

const TEST_KEY = "test-edge-signing-secret-0123456789";

// Minimal in-memory edge_nonces table for replay verification
const seenNonces = new Set();
const mockDb = {
  prepare(sql) {
    return {
      bind(...args) {
        return {
          run: async () => {
            if (sql.includes("INSERT OR IGNORE INTO edge_nonces")) {
              const key = `${args[0]}:${args[1]}`;
              if (seenNonces.has(key)) return { meta: { changes: 0 } };
              seenNonces.add(key);
              return { meta: { changes: 1 } };
            }
            return { meta: { changes: 0 } };
          },
        };
      },
    };
  },
};

const mockAssets = {
  fetch: async (req) => new Response(`ASSET:${new URL(req.url).pathname}`, { status: 200 }),
};

// 1. Non-API request routes to ASSETS
{
  const res = await proxyWorker.fetch(
    new Request("https://eihub-tech-staging.eihubsoi.workers.dev/admin/settings"),
    { ASSETS: mockAssets, BACKEND_WORKER_URL: "https://backend.example.com", EDGE_TENANT_SIGNING_KEY: TEST_KEY },
  );
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "ASSET:/admin/settings");
}

// 2. Fails closed (503) when EDGE_TENANT_SIGNING_KEY is absent
{
  const res = await proxyWorker.fetch(
    new Request("https://eihub-tech-staging.eihubsoi.workers.dev/api/departments"),
    { ASSETS: mockAssets, BACKEND_WORKER_URL: "https://backend.example.com" },
  );
  assert.equal(res.status, 503);
}

// 3. Strips spoofed tenant/sig headers, signs with server key, passes backend verifyEdgeTenantSignature, and blocks replay
let capturedForwardReq = null;
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  capturedForwardReq = new Request(url, init);
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};

try {
  const clientReq = new Request("https://eihub-tech-staging.eihubsoi.workers.dev/api/departments?active_only=true", {
    method: "POST",
    headers: {
      host: "eihub-tech-staging.eihubsoi.workers.dev",
      authorization: "Bearer fb-test-token",
      "x-tenant-id": "spoofed-tenant",
      "x-tenant-slug": "spoofed",
      "x-tenant-host-sig": "bad-sig",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Robotics" }),
  });

  const proxyRes = await proxyWorker.fetch(clientReq, {
    ASSETS: mockAssets,
    BACKEND_WORKER_URL: "https://eihub-track-a-worker-staging.eihubsoi.workers.dev",
    EDGE_TENANT_SIGNING_KEY: TEST_KEY,
  });
  assert.equal(proxyRes.status, 200);
  assert.ok(capturedForwardReq, "Expected proxied fetch request");
  assert.equal(capturedForwardReq.headers.has("x-tenant-id"), false);
  assert.equal(capturedForwardReq.headers.has("x-tenant-slug"), false);
  assert.equal(capturedForwardReq.headers.get("authorization"), "Bearer fb-test-token");
  assert.equal(capturedForwardReq.headers.get("x-tenant-host"), "eihub-tech-staging.eihubsoi.workers.dev");

  // Backend signature verification passes
  const verifiedHost = await verifyEdgeTenantSignature(capturedForwardReq, mockDb, {
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_TENANT_SIGNING_KEY: TEST_KEY,
  });
  assert.equal(verifiedHost, "eihub-tech-staging.eihubsoi.workers.dev");

  // Replay with same nonce is rejected (403)
  await assert.rejects(
    () =>
      verifyEdgeTenantSignature(capturedForwardReq, mockDb, {
        EDGE_REQUIRE_SIGNATURE: "true",
        EDGE_TENANT_SIGNING_KEY: TEST_KEY,
      }),
    /replay detected/i,
  );
} finally {
  globalThis.fetch = origFetch;
}

console.log("ALL EDGE-SIGNING PROXY & REPLAY PROTECTION TESTS PASSED");
