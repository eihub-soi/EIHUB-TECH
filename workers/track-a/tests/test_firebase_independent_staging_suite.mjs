import assert from "node:assert/strict";
import crypto from "node:crypto";
import worker from "../src/index.ts";
import { sendTrackAEmail } from "../src/email.ts";
import { AppDB } from "../src/db.ts";
import { clearRateLimitBucketsForTests } from "../src/rate_limit.ts";

const SIGNING_KEY = "synthetic-staging-test-hmac-key-0000000000000000";
const CRON_SECRET = "synthetic-staging-test-cron-secret";

function signEdgeHeaders(method, pathname, host, key = SIGNING_KEY, tsOffsetSec = 0, nonce = crypto.randomUUID()) {
  const ts = String(Math.floor(Date.now() / 1000) + tsOffsetSec);
  const canonical = `${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`;
  const sig = crypto.createHmac("sha256", key).update(canonical).digest("hex");
  return {
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
}

class SyntheticStagingDB {
  constructor() {
    this.nonces = new Map();
    this.emailLogs = [];
    this.requests = [
      { id: "req_k1", request_code: "REQ-2026-001", status: "pending", notes: "IoT Lab Project", created_at: "2026-12-09T00:00:00Z" },
    ];
  }

  prepare(sql) {
    const self = this;
    return {
      params: [],
      bind(...args) {
        this.params = args;
        return this;
      },
      async first() {
        const s = sql.trim();
        if (s.startsWith("SELECT 1")) return { ok: 1 };
        if (s.includes("FROM edge_nonces")) {
          const val = self.nonces.get(this.params[0]);
          return val ? { nonce: this.params[0] } : null;
        }
        if (s.includes("FROM requests") && s.includes("request_code")) {
          return self.requests.find((r) => r.request_code === this.params[0]) ?? null;
        }
        if (s.includes("FROM email_logs")) {
          return { cnt: self.emailLogs.filter((e) => e.status === "sent").length };
        }
        return null;
      },
      async all() {
        return { results: [] };
      },
      async run() {
        const s = sql.trim();
        if (s.startsWith("SELECT 1")) return { ok: 1 };
        if (s.includes("INTO edge_nonces")) {
          const nonce = this.params[0];
          if (self.nonces.has(nonce)) return { meta: { changes: 0 } };
          self.nonces.set(nonce, this.params[2]);
          return { meta: { changes: 1 } };
        } else if (s.startsWith("DELETE FROM edge_nonces")) {
          const cutoff = this.params[0];
          for (const [k, exp] of self.nonces.entries()) {
            if (exp < cutoff) self.nonces.delete(k);
          }
        } else if (s.startsWith("INSERT INTO email_logs")) {
          self.emailLogs.push({ id: this.params[0], status: "sandbox_logged" });
        }
        return { meta: { changes: 1 } };
      },
    };
  }
}

function makeStagingEnv(overrides = {}) {
  return {
    DB: new SyntheticStagingDB(),
    ENVIRONMENT: "staging",
    FIREBASE_PROJECT_ID: "eihub-track-a-staging",
    ALLOWED_ORIGINS: "https://staging-preview.synthetic.local",
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_SIGNING_KEY: SIGNING_KEY,
    DISABLE_EMAIL_SENDING: "true",
    R2_ENABLED: "false",
    CRON_SECRET,
    RATE_LIMIT_MAX: "50",
    ...overrides,
  };
}

clearRateLimitBucketsForTests();

// 1. HMAC signature validation and missing-key rejection
{
  const resNoKey = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test") }),
    makeStagingEnv({ EDGE_SIGNING_KEY: "" }),
  );
  assert.equal(resNoKey.status, 503);

  const resBadSig = await worker.fetch(
    new Request("https://staging.local/api/health", {
      headers: { ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test", "wrong-key") },
    }),
    makeStagingEnv(),
  );
  assert.equal(resBadSig.status, 403);
}

// 2. Timestamp expiry and replay protection
{
  const env = makeStagingEnv();
  const expiredRes = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test", SIGNING_KEY, -600) }),
    env,
  );
  assert.equal(expiredRes.status, 403);

  const replayHeaders = signEdgeHeaders("GET", "/api/health", "staging-eihub.test", SIGNING_KEY, 0, "fixed-nonce-1");
  const first = await worker.fetch(new Request("https://staging.local/api/health", { headers: replayHeaders }), env);
  assert.equal(first.status, 200);
  const replay = await worker.fetch(new Request("https://staging.local/api/health", { headers: replayHeaders }), env);
  assert.equal(replay.status, 403);
}

// 3. Health check & request verification
{
  const env = makeStagingEnv();
  const healthRes = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test") }),
    env,
  );
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.database_connected, true);

  const verRes = await worker.fetch(
    new Request("https://staging.local/api/requests/verify/REQ-2026-001", {
      headers: signEdgeHeaders("GET", "/api/requests/verify/REQ-2026-001", "staging-eihub.test"),
    }),
    env,
  );
  assert.equal(verRes.status, 200);
}

// 4. Sandbox email logging (no live Brevo calls)
{
  const db = new SyntheticStagingDB();
  const appDb = new AppDB(db);
  const res = await sendTrackAEmail(appDb, { DISABLE_EMAIL_SENDING: "true" }, "stu@kgkite.ac.in", "Test", "<p>Hi</p>");
  assert.equal(res.sent, true);
  assert.equal(res.mode, "sandbox");
  assert.equal(db.emailLogs.length, 1);
}

// 5. CORS allowlist enforcement
{
  const env = makeStagingEnv();
  const okCors = await worker.fetch(
    new Request("https://staging.local/api/health", {
      headers: { ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test"), origin: "https://staging-preview.synthetic.local" },
    }),
    env,
  );
  assert.equal(okCors.headers.get("access-control-allow-origin"), "https://staging-preview.synthetic.local");

  const badCors = await worker.fetch(
    new Request("https://staging.local/api/health", {
      headers: { ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test"), origin: "https://evil.example" },
    }),
    env,
  );
  assert.equal(badCors.headers.get("access-control-allow-origin"), null);
}

console.log("ALL FIREBASE-INDEPENDENT STAGING SUITE TESTS PASSED");
