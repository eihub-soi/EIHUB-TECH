import assert from "node:assert/strict";
import middleware from "../../middleware.ts";
import { verifyEdgeSignature } from "../../workers/track-a/src/db.ts";

const TEST_KEY = "test-edge-signing-key-32bytes-0000000000";
const seenNonces = new Set();
const mockDb = {
  prepare(sql) {
    let args = [];
    return {
      bind(...a) {
        args = a;
        return this;
      },
      async run() {
        if (sql.includes("INSERT OR IGNORE INTO edge_nonces")) {
          const nonce = args[0];
          if (seenNonces.has(nonce)) return { meta: { changes: 0 } };
          seenNonces.add(nonce);
          return { meta: { changes: 1 } };
        }
        return { meta: { changes: 0 } };
      },
    };
  },
};

// 1. Fails closed (503) when EDGE_SIGNING_KEY is absent
delete process.env.EDGE_SIGNING_KEY;
process.env.WORKER_BACKEND_URL = "https://backend.example.com";
const res503 = await middleware(new Request("https://testcase-ei.vercel.app/api/health"));
assert.equal(res503.status, 503);

// 2. Signs with EDGE_SIGNING_KEY + X-Edge-* headers, passes verifyEdgeSignature, and blocks replay
let capturedForwardReq = null;
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  capturedForwardReq = new Request(url, init);
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};

try {
  process.env.EDGE_SIGNING_KEY = TEST_KEY;
  const clientReq = new Request("https://testcase-ei.vercel.app/api/departments?active_only=true", {
    method: "POST",
    headers: {
      host: "testcase-ei.vercel.app",
      authorization: "Bearer fb-test-token",
      "x-edge-signature": "bad-sig",
      "content-type": "application/json",
    },
    body: JSON.stringify({ name: "Robotics" }),
  });

  const proxyRes = await middleware(clientReq);
  assert.equal(proxyRes.status, 200);
  assert.ok(capturedForwardReq, "Expected proxied fetch request");
  assert.equal(capturedForwardReq.headers.get("authorization"), "Bearer fb-test-token");
  assert.equal(capturedForwardReq.headers.get("x-edge-host"), "testcase-ei.vercel.app");
  assert.ok(capturedForwardReq.headers.get("x-edge-timestamp"));
  assert.ok(capturedForwardReq.headers.get("x-edge-nonce"));
  assert.ok(capturedForwardReq.headers.get("x-edge-signature"));

  // Backend signature verification passes
  await verifyEdgeSignature(
    capturedForwardReq,
    { EDGE_REQUIRE_SIGNATURE: "true", EDGE_SIGNING_KEY: TEST_KEY },
    mockDb,
  );

  // Replay with same nonce is rejected (403)
  await assert.rejects(
    () =>
      verifyEdgeSignature(
        capturedForwardReq,
        { EDGE_REQUIRE_SIGNATURE: "true", EDGE_SIGNING_KEY: TEST_KEY },
        mockDb,
      ),
    /replayed edge request/i,
  );
  console.log("PASS: Edge middleware signing, verification, and replay protection");
} finally {
  globalThis.fetch = origFetch;
  delete process.env.EDGE_SIGNING_KEY;
  delete process.env.WORKER_BACKEND_URL;
}
