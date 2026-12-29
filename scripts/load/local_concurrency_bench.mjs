// Safe local multi-user concurrency benchmark against Worker fetch() + in-memory SQLite D1 (never hits Production)
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import worker from "../../workers/track-a/src/index.ts";
import { clearJwksCache, clearRevocationCache } from "../../workers/track-a/src/auth.ts";
import { clearIsolateEdgeNonceCache } from "../../workers/track-a/src/db.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../..");
const SIGNING_KEY = "local-bench-hmac-key-00000000000000000000";
const PROJECT_ID = "ei-hub-9a4a2";
const HOST = "ei-hub.vercel.app";
const USER_POOL_SIZE = Math.max(10, Number(process.env.BENCH_USERS || "100"));
const RATE_LIMIT_MAX = String(Number(process.env.BENCH_RATE_LIMIT_MAX || "100"));

const sqlite = new DatabaseSync(":memory:");
for (const mig of [
  "0001_track_a_local_schema.sql",
  "0004_multi_item_requests_partial_returns.sql",
  "0006_departments_and_academic_years.sql",
  "0009_batch_management.sql",
  "0011_components_is_active.sql",
  "0012_stock_entries_history.sql",
  "0013_stock_entries_grouping.sql",
  "0014_single_institution_cleanup.sql",
  "0017_drop_stock_entries_table.sql",
  "0018_component_extended_fields.sql",
  "0020_categories_and_units.sql",
  "0023_realtime_events.sql",
]) {
  sqlite.exec(fs.readFileSync(path.join(rootDir, "workers/track-a/migrations", mig), "utf8"));
}

const nowIso = new Date().toISOString();
for (let u = 0; u < USER_POOL_SIZE; u++) {
  sqlite
    .prepare("INSERT INTO profiles (id, firebase_uid, email, full_name, role, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, ?, ?)")
    .run(`prof_bench_${u}`, `uid_bench_${u}`, `bench${u}@kgkite.ac.in`, `Bench User ${u}`, "student", nowIso, nowIso);
}
for (let i = 1; i <= 50; i++) {
  sqlite
    .prepare("INSERT INTO components (id, name, category, description, total_stock, available_stock, location, unit, is_active, created_at, updated_at) VALUES (?, ?, 'Sensors', 'Bench', 20, 20, 'A1', 'pcs', 1, ?, ?)")
    .run(`comp_b_${i}`, `Component ${i}`, nowIso, nowIso);
}

const dbAdapter = {
  prepare(sql) {
    return {
      _p: [],
      bind(...args) { this._p = args.map((v) => (v === undefined ? null : v)); return this; },
      async first() { return sqlite.prepare(sql).get(...this._p) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...this._p), success: true }; },
      async run() {
        const info = sqlite.prepare(sql).run(...this._p);
        return { success: true, meta: { changes: info.changes, last_row_id: info.lastInsertRowid } };
      },
    };
  },
  async batch(stmts) {
    sqlite.exec("BEGIN");
    try {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      sqlite.exec("COMMIT");
      return out;
    } catch (e) { sqlite.exec("ROLLBACK"); throw e; }
  },
};

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "bench-kid-1"; jwk.alg = "RS256"; jwk.use = "sig";

let externalRevocationLookups = 0;
globalThis.fetch = async (url) => {
  const s = String(url);
  if (s.includes("googleapis.com/service_accounts")) {
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (s.includes("identitytoolkit.googleapis.com")) {
    externalRevocationLookups += 1;
    return new Response(JSON.stringify({ users: [{ validSince: "0", disabled: false }] }), { status: 200, headers: { "content-type": "application/json" } });
  }
  throw new Error(`Unexpected external fetch: ${s}`);
};

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const h = b64({ alg: "RS256", typ: "JWT", kid: jwk.kid });
const now = Math.floor(Date.now() / 1000);
const tokens = Array.from({ length: USER_POOL_SIZE }, (_, u) => {
  const p = b64({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: `uid_bench_${u}`,
    user_id: `uid_bench_${u}`,
    email: `bench${u}@kgkite.ac.in`,
    email_verified: true,
    iat: now - 10,
    exp: now + 3600,
  });
  return `${h}.${p}.${crypto.sign("RSA-SHA256", Buffer.from(`${h}.${p}`), privateKey).toString("base64url")}`;
});

const env = {
  DB: dbAdapter,
  ENVIRONMENT: "production",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  FIREBASE_API_KEY: "bench-key",
  ALLOWED_ORIGINS: `https://${HOST}`,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_SIGNING_KEY: SIGNING_KEY,
  DISABLE_EMAIL_SENDING: "true",
  RATE_LIMIT_MAX,
};
const ctx = { waitUntil() {}, passThroughOnException() {} };

function makeSignedReq(pathnameAndQuery, idx) {
  const userIdx = idx % USER_POOL_SIZE;
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const pathname = new URL(`https://${HOST}${pathnameAndQuery}`).pathname;
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`GET|${pathname}|${HOST}|${ts}|${nonce}`).digest("hex");
  return new Request(`https://${HOST}${pathnameAndQuery}`, {
    method: "GET",
    headers: {
      origin: `https://${HOST}`,
      "cf-connecting-ip": `10.1.${Math.floor(userIdx / 250)}.${(userIdx % 250) + 1}`,
      authorization: `Bearer ${tokens[userIdx]}`,
      "x-edge-host": HOST,
      "x-edge-timestamp": ts,
      "x-edge-nonce": nonce,
      "x-edge-signature": sig,
    },
  });
}

function pct(sorted, q) {
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * q))];
}

const ROUTES = ["/api/components?limit=25", "/api/categories", "/api/profiles", "/api/realtime/events?since=0"];

clearJwksCache();
clearRevocationCache();
clearIsolateEdgeNonceCache();

for (const concurrency of [100, 500, 1000]) {
  const latencies = [];
  let ok200 = 0;
  let rateLimited429 = 0;
  let infraErrors = 0;
  const lookupsBefore = externalRevocationLookups;
  const cpuBefore = process.cpuUsage();
  const t0 = performance.now();

  await Promise.all(
    Array.from({ length: concurrency }, async (_, idx) => {
      const route = ROUTES[idx % ROUTES.length];
      const s = performance.now();
      const res = await worker.fetch(makeSignedReq(route, idx), env, ctx);
      latencies.push(performance.now() - s);
      if (res.status === 200) ok200++;
      else if (res.status === 429) rateLimited429++;
      else infraErrors++;
    }),
  );

  const totalMs = performance.now() - t0;
  const cpuDelta = process.cpuUsage(cpuBefore);
  latencies.sort((a, b) => a - b);
  console.log(JSON.stringify({
    simulated_concurrent_requests: concurrency,
    distinct_users: USER_POOL_SIZE,
    ok_200: ok200,
    rate_limited_429: rateLimited429,
    infra_error_pct: Number(((infraErrors / concurrency) * 100).toFixed(2)),
    rps: Math.round((concurrency / totalMs) * 1000),
    avg_ms: Number((latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(2)),
    p50_ms: Number(pct(latencies, 0.5).toFixed(2)),
    p95_ms: Number(pct(latencies, 0.95).toFixed(2)),
    p99_ms: Number(pct(latencies, 0.99).toFixed(2)),
    cpu_ms: Number(((cpuDelta.user + cpuDelta.system) / 1000).toFixed(1)),
    firebase_lookups: externalRevocationLookups - lookupsBefore,
    heap_mb: Number((process.memoryUsage().heapUsed / (1024 * 1024)).toFixed(1)),
  }));
}
