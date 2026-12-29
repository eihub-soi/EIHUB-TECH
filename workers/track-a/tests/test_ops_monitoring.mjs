import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";
import { emitPersistentTelemetry, normalizeRouteGroup, resetOpsMetricsForTests } from "../src/ops_monitor.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

function createSqliteD1Shim(sqlite) {
  return {
    prepare(sql) {
      let bound = [];
      return {
        bind(...p) { bound = p; return this; },
        async first() { const r = sqlite.prepare(sql).get(...bound); return r === undefined ? null : r; },
        async all() { return { results: sqlite.prepare(sql).all(...bound), success: true, meta: { changes: 0 } }; },
        async run() { const i = sqlite.prepare(sql).run(...bound); return { success: true, meta: { changes: i.changes ?? 0 } }; },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
}

const kvStore = new Map();
const kvMock = {
  async get(k) { return kvStore.get(k) ?? null; },
  async put(k, v) { kvStore.set(k, v); },
};

const sqlite = new DatabaseSync(":memory:");
for (const mig of [
  "../migrations/0001_track_a_local_schema.sql",
  "../migrations/0003_local_account_deletion_columns.sql",
  "../migrations/0004_multi_item_requests_partial_returns.sql",
  "../migrations/0006_departments_and_academic_years.sql",
  "../migrations/0007_schema_parity_and_indexes.sql",
  "../migrations/0009_batch_management.sql",
  "../migrations/0010_email_logs_template_index.sql",
  "../migrations/0011_components_is_active.sql",
  "../migrations/0012_stock_entries_history.sql",
  "../migrations/0013_stock_entries_grouping.sql",
  "../migrations/0014_single_institution_cleanup.sql",
]) {
  sqlite.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const now = new Date().toISOString();
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("stu-1", "stu-1", "student@kgkite.ac.in", "Test Student", "student", "ECE", now, now);
sqlite.prepare(`INSERT INTO profiles (id, firebase_uid, email, full_name, role, department, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`).run("adm-1", "adm-1", "admin@kgkite.ac.in", "Test Admin", "admin", "ECE", now, now);

const signingKey = "ops-test-hmac-key-0123456789abcdef";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "ops-kid";

function makeJwt(uid, email) {
  const h = Buffer.from(JSON.stringify({ alg: "RS256", kid: "ops-kid", typ: "JWT" })).toString("base64url");
  const nowSec = Math.floor(Date.now() / 1000);
  const p = Buffer.from(JSON.stringify({
    iss: "https://securetoken.google.com/ei-hub-ops",
    aud: "ei-hub-ops",
    sub: uid,
    user_id: uid,
    email,
    email_verified: true,
    iat: nowSec - 10,
    exp: nowSec + 3600,
  })).toString("base64url");
  const s = crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url");
  return `${h}.${p}.${s}`;
}

const stuJwt = makeJwt("stu-1", "student@kgkite.ac.in");
const admJwt = makeJwt("adm-1", "admin@kgkite.ac.in");

const env = {
  DB: createSqliteD1Shim(sqlite),
  FILES_KV: kvMock,
  ENVIRONMENT: "test",
  FIREBASE_PROJECT_ID: "ei-hub-ops",
  DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  ALLOWED_ORIGINS: "https://testcase-ei.vercel.app",
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: signingKey,
  BREVO_API_KEY: "test-brevo-key",
  BREVO_SENDER_EMAIL: "eihubsoi@gmail.com",
  DISABLE_EMAIL_SENDING: "false",
  R2_ENABLED: "false",
};

async function callApi(method, path, token = null) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const host = "testcase-ei.vercel.app";
  const sig = crypto.createHmac("sha256", signingKey).update(`${method}|${path}|${host}|${ts}|${nonce}`).digest("hex");
  const headers = {
    origin: `https://${host}`,
    "cf-connecting-ip": "198.51.100.77",
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
  if (token) headers["authorization"] = `Bearer ${token}`;
  return worker.fetch(new Request(`https://${host}${path}`, { method, headers }), env);
}

clearRateLimitBucketsForTests();
resetOpsMetricsForTests();

// 1. Telemetry counts 200, 401, 403
assert.equal((await callApi("GET", "/api/health")).status, 200);
assert.equal((await callApi("GET", "/api/auth/me")).status, 401);
assert.equal((await callApi("GET", "/api/admin/ops-status", stuJwt)).status, 403);

// 2. Cron execution & failure alert delivery (isolated job failure does not block others)
const sentAlerts = [];
const origFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (String(url).includes("api.brevo.com/v3/smtp/email")) {
    sentAlerts.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ messageId: "ops-alert-1" }), { status: 201 });
  }
  return origFetch(url, init);
};

try {
  // Drop notifications table temporarily to force d1_cleanup partial failure while other jobs still run
  sqlite.exec("DROP TABLE notifications;");
  await worker.scheduled({}, env);
  const cronRaw = kvStore.get("ops:cron:last");
  assert.ok(cronRaw, "Cron run record must be saved to FILES_KV");
  const cronRec = JSON.parse(cronRaw);
  assert.equal(cronRec.jobs.d1_cleanup.ok, true); // cleanup catches table errors internally
  assert.equal(cronRec.jobs.account_deletions.ok, true);

  // Now force a hard DB failure on scheduled to verify cron failure alert delivery
  await worker.scheduled({}, {
    ...env,
    DB: {
      prepare() { throw new Error("Simulated D1 connection failure"); },
      async batch() { throw new Error("Simulated D1 connection failure"); },
    },
  });
  const failedCron = JSON.parse(kvStore.get("ops:cron:last"));
  assert.equal(failedCron.status, "partial_failure");
  assert.equal(sentAlerts.length, 1, "Brevo ops alert must be sent on cron failure");
  assert.match(sentAlerts[0].subject, /Scheduled Cron PARTIAL_FAILURE/);
  assert.equal(sentAlerts[0].textContent.includes("test-brevo-key"), false, "Alert must never contain secrets");
} finally {
  globalThis.fetch = origFetch;
}

// 3. Admin /api/admin/ops-status returns health, telemetry, and last_cron
const opsRes = await callApi("GET", "/api/admin/ops-status", admJwt);
assert.equal(opsRes.status, 200);
const opsJson = await opsRes.json();
assert.equal(opsJson.service_health, "healthy");
assert.equal(opsJson.database_connected, true);
assert.equal(opsJson.persistence_mode, "isolate_memory_only");
assert.ok(opsJson.metrics.total_requests >= 3);
assert.equal(opsJson.metrics.status_counts.s401, 1);
assert.equal(opsJson.metrics.status_counts.s403, 1);
assert.ok(opsJson.last_cron);

// 4. Persistent telemetry (Analytics Engine) sanitizes routes, reports analytics_engine mode, and never throws
{
  const points = [];
  const mockAe = {
    writeDataPoint(dp) {
      points.push(dp);
    },
  };
  assert.equal(
    normalizeRouteGroup("/api/requests/550e8400-e29b-41d4-a716-446655440000/items?token=secret"),
    "/api/requests/:id/items",
  );
  const resWithAe = await worker.fetch(
    new Request("https://testcase-ei.vercel.app/api/admin/ops-status", {
      method: "GET",
      headers: {
        origin: "https://testcase-ei.vercel.app",
        "cf-connecting-ip": "198.51.100.77",
        "x-edge-host": "testcase-ei.vercel.app",
        "x-edge-timestamp": String(Math.floor(Date.now() / 1000)),
        "x-edge-nonce": crypto.randomUUID(),
        "x-edge-signature": "", // computed below
      },
    }),
    { ...env, OPS_ANALYTICS: mockAe },
  );
  // Unsigned -> 403, still emits auth_403 telemetry point
  assert.equal(resWithAe.status, 403);
  assert.equal(points.length, 1);
  assert.deepEqual(points[0].indexes, ["auth_403"]);
  assert.equal(points[0].blobs[0], "/api/admin/ops-status");
  assert.equal(points[0].doubles[0], 403);

  // Throwing writeDataPoint must be swallowed cleanly without breaking callers
  const ok = emitPersistentTelemetry(
    { writeDataPoint() { throw new Error("AE unavailable"); } },
    { category: "api_request", routeGroup: "/api/health", method: "GET", status: 200, latencyMs: 12 },
  );
  assert.equal(ok, false);
}

console.log("ALL OPS MONITORING, CRON ISOLATION, AND ALERTING TESTS PASSED");
