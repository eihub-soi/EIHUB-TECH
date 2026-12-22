import assert from "node:assert/strict";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import middleware from "../../../middleware.ts";
import worker from "../src/index.ts";

function createSqliteD1Shim(sqlite) {
  return {
    prepare(sql) {
      let bound = [];
      return {
        bind(...params) {
          bound = params;
          return this;
        },
        async first() {
          const stmt = sqlite.prepare(sql);
          const row = stmt.get(...bound);
          return row === undefined ? null : row;
        },
        async all() {
          const stmt = sqlite.prepare(sql);
          const results = stmt.all(...bound);
          return { results, success: true, meta: { changes: 0 } };
        },
        async run() {
          const stmt = sqlite.prepare(sql);
          const info = stmt.run(...bound);
          return { success: true, meta: { changes: info.changes ?? 0 } };
        },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

// 1. Worker /api/health deep D1 probe (200 healthy, 503 degraded)
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
  CREATE TABLE edge_nonces (nonce TEXT PRIMARY KEY, host TEXT NOT NULL, expires_at INTEGER NOT NULL);
  CREATE TABLE profiles (id TEXT PRIMARY KEY, email TEXT, name TEXT, role TEXT, is_active INTEGER DEFAULT 1);
`);

const signingKey = "test-ha-signing-key-0123456789abcdef";
const workerEnv = {
  DB: createSqliteD1Shim(sqlite),
  ENVIRONMENT: "test",
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: signingKey,
  R2_ENABLED: "false",
};

function makeSignedRequest(method, path, clientIp = "203.0.113.10") {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const host = "testcase-ei.vercel.app";
  const sig = crypto
    .createHmac("sha256", signingKey)
    .update(`${method}|${path}|${host}|${ts}|${nonce}`)
    .digest("hex");
  return new Request(`https://${host}${path}`, {
    method,
    headers: {
      origin: `https://${host}`,
      "cf-connecting-ip": clientIp,
      "x-edge-host": host,
      "x-edge-timestamp": ts,
      "x-edge-nonce": nonce,
      "x-edge-signature": sig,
    },
  });
}

const healthRes = await worker.fetch(makeSignedRequest("GET", "/api/health"), workerEnv);
assert.equal(healthRes.status, 200);
const healthJson = await healthRes.json();
assert.equal(healthJson.status, "ok");
assert.equal(healthJson.database_connected, true);
assert.equal(typeof healthJson.db_latency_ms, "number");

// Simulate D1 outage on /api/health (bypass edge_nonces by disabling signature for DB outage probe)
const brokenDb = {
  prepare() {
    return {
      bind() { return this; },
      async first() { throw new Error("D1 unavailable"); },
      async all() { throw new Error("D1 unavailable"); },
      async run() { throw new Error("D1 unavailable"); },
    };
  },
  async batch() { throw new Error("D1 unavailable"); },
};
const degradedRes = await worker.fetch(
  new Request("https://testcase-ei.vercel.app/api/health", {
    method: "GET",
    headers: { origin: "https://testcase-ei.vercel.app" },
  }),
  { ...workerEnv, DB: brokenDb, EDGE_REQUIRE_SIGNATURE: "false" },
);
assert.equal(degradedRes.status, 503);
const degradedJson = await degradedRes.json();
assert.equal(degradedJson.status, "degraded");
assert.equal(degradedJson.database_connected, false);

// 2. Middleware transient 503 retry for GET with fresh nonce per attempt, and NO retry for POST
process.env.EDGE_SIGNING_KEY = signingKey;
process.env.VERCEL_ENV = "production";
process.env.WORKER_BACKEND_URL = "https://eihub-track-a-worker-production.eihubsoi.workers.dev";

const origFetch = globalThis.fetch;
try {
  const seenNonces = [];
  let getCalls = 0;
  globalThis.fetch = async (_url, init) => {
    getCalls++;
    const hdrs = new Headers(init.headers);
    seenNonces.push(hdrs.get("x-edge-nonce"));
    if (getCalls === 1) {
      return new Response(JSON.stringify({ detail: "Transient 503" }), { status: 503 });
    }
    return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
  };

  const mwGetRes = await middleware(new Request("https://testcase-ei.vercel.app/api/health", { method: "GET" }));
  assert.equal(mwGetRes.status, 200);
  assert.equal(getCalls, 2);
  assert.notEqual(seenNonces[0], seenNonces[1], "Retry must use a fresh HMAC nonce");

  let postCalls = 0;
  globalThis.fetch = async () => {
    postCalls++;
    return new Response(JSON.stringify({ detail: "Transient 503" }), { status: 503 });
  };
  const mwPostRes = await middleware(
    new Request("https://testcase-ei.vercel.app/api/requests/submit", {
      method: "POST",
      body: JSON.stringify({ test: true }),
    }),
  );
  assert.equal(mwPostRes.status, 503);
  assert.equal(postCalls, 1, "POST must not be retried automatically");

  // Network error -> graceful 502 JSON
  globalThis.fetch = async () => {
    throw new Error("ECONNREFUSED");
  };
  const mwErrRes = await middleware(new Request("https://testcase-ei.vercel.app/api/health", { method: "GET" }));
  assert.equal(mwErrRes.status, 502);
  const mwErrJson = await mwErrRes.json();
  assert.match(mwErrJson.detail, /temporarily unavailable/i);
} finally {
  globalThis.fetch = origFetch;
}

// 3. Local concurrent load & latency benchmark (50 concurrent signed GET /api/health calls across simulated clients)
const latencies = [];
const t0 = performance.now();
await Promise.all(
  Array.from({ length: 50 }, async (_, idx) => {
    const s = performance.now();
    const r = await worker.fetch(makeSignedRequest("GET", "/api/health", `203.0.113.${(idx % 250) + 1}`), workerEnv);
    assert.equal(r.status, 200);
    latencies.push(performance.now() - s);
  }),
);
const totalMs = performance.now() - t0;
latencies.sort((a, b) => a - b);
const p50 = latencies[Math.floor(latencies.length * 0.5)];
const p95 = latencies[Math.floor(latencies.length * 0.95)];
console.log(
  `PASS: HA resilience & local load benchmark (50 concurrent requests in ${totalMs.toFixed(1)}ms, p50=${p50.toFixed(2)}ms, p95=${p95.toFixed(2)}ms)`,
);
