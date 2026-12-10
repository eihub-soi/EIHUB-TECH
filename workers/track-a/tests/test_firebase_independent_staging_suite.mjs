import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import worker from "../src/index.ts";
import { sendTrackAEmail } from "../src/email.ts";
import { TenantScopedDB } from "../src/tenant.ts";

const SIGNING_KEY = "synthetic-staging-test-hmac-key-0000000000000000";
const CRON_SECRET = "synthetic-staging-test-cron-secret";

function signEdgeHeaders(method, pathname, host, key = SIGNING_KEY, tsOffsetSec = 0, nonce = crypto.randomUUID()) {
  const ts = String(Math.floor(Date.now() / 1000) + tsOffsetSec);
  const canonical = `${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`;
  const sig = crypto.createHmac("sha256", key).update(canonical).digest("hex");
  return {
    "x-tenant-host": host,
    "x-tenant-host-ts": ts,
    "x-tenant-host-nonce": nonce,
    "x-tenant-host-sig": sig,
  };
}

class SyntheticStagingDB {
  constructor() {
    this.nonces = new Map();
    this.emailLogs = [];
    this.tenants = new Map([
      ["staging-eihub.test", { id: "tenant_kgisl_eihub", slug: "kgisl", status: "active", verified_at: "2026-12-09T00:00:00Z" }],
      ["other.local", { id: "tenant_other_lab", slug: "other", status: "active", verified_at: "2026-12-09T00:00:00Z" }],
      ["suspended.local", { id: "tenant_suspended_lab", slug: "suspended", status: "suspended", verified_at: "2026-12-09T00:00:00Z" }],
    ]);
    this.settings = new Map([
      ["tenant_kgisl_eihub", { tenant_id: "tenant_kgisl_eihub", brand_name: "EI HUB TECH", primary_color: "#0B1F4A", template_key: "academic_lab" }],
      ["tenant_other_lab", { tenant_id: "tenant_other_lab", brand_name: "Other Lab", primary_color: "#111827", template_key: "academic_lab" }],
    ]);
    this.websites = new Map([
      ["tenant_kgisl_eihub", { tenant_id: "tenant_kgisl_eihub", template_key: "academic_lab", status: "published", site_title: "EI HUB TECH Portal", tagline: "Synthetic Local Portal", published_at: "2026-12-09T00:00:00Z" }],
      ["tenant_other_lab", { tenant_id: "tenant_other_lab", template_key: "academic_lab", status: "draft", site_title: "Other Draft Portal", tagline: "Draft Only", published_at: null }],
    ]);
    this.requests = [
      { id: "req_k1", tenant_id: "tenant_kgisl_eihub", request_code: "REQ-2026-001", status: "pending", purpose: "IoT Lab Project", created_at: "2026-12-09T00:00:00Z" },
      { id: "req_o1", tenant_id: "tenant_other_lab", request_code: "REQ-OTHER-001", status: "pending", purpose: "Other Lab Project", created_at: "2026-12-09T00:00:00Z" },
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
        if (s.includes("FROM edge_nonces")) {
          const val = self.nonces.get(this.params[0]);
          return val ? { nonce: this.params[0] } : null;
        }
        if (s.includes("FROM tenant_domains")) {
          return self.tenants.get(this.params[0]) ?? null;
        }
        if (s.includes("FROM tenant_settings")) {
          return self.settings.get(this.params[0]) ?? null;
        }
        if (s.includes("FROM tenant_websites")) {
          const site = self.websites.get(this.params[0]);
          if (site && site.status === "published") return site;
          return null;
        }
        if (s.includes("FROM requests") && s.includes("request_code = ?")) {
          return self.requests.find((r) => r.tenant_id === this.params[0] && r.request_code === this.params[1]) ?? null;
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
          self.emailLogs.push({ id: this.params[0], tenant_id: this.params[1], status: "sandbox_logged" });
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
    FIREBASE_PROJECT_ID: "REPLACE_WITH_STAGING_FIREBASE_PROJECT_ID",
    FIREBASE_AUTH_DISABLED: "true",
    ALLOWED_ORIGINS: "https://staging-preview.synthetic.local",
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
    DISABLE_EMAIL_SENDING: "true",
    R2_ENABLED: "false",
    CRON_SECRET,
    RATE_LIMIT_MAX: "50",
    ...overrides,
  };
}

// 1. HMAC signature validation and missing-key rejection
{
  const resNoKey = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test") }),
    makeStagingEnv({ EDGE_TENANT_SIGNING_KEY: "" }),
  );
  assert.equal(resNoKey.status, 503);

  const resBadSig = await worker.fetch(
    new Request("https://staging.local/api/health", {
      headers: { ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test", "wrong-key") },
    }),
    makeStagingEnv(),
  );
  assert.equal(resBadSig.status, 403);

  const resSpoof = await worker.fetch(
    new Request("https://staging.local/api/health", {
      headers: { ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test"), "x-tenant-id": "tenant_other_lab" },
    }),
    makeStagingEnv(),
  );
  assert.equal(resSpoof.status, 403);
}

// 2. Timestamp expiry and replay protection
{
  const env = makeStagingEnv();
  const expiredRes = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test", SIGNING_KEY, -60) }),
    env,
  );
  assert.equal(expiredRes.status, 403);

  const replayHeaders = signEdgeHeaders("GET", "/api/health", "staging-eihub.test", SIGNING_KEY, 0, "fixed-nonce-1");
  const first = await worker.fetch(new Request("https://staging.local/api/health", { headers: replayHeaders }), env);
  assert.equal(first.status, 200);
  const replay = await worker.fetch(new Request("https://staging.local/api/health", { headers: replayHeaders }), env);
  assert.equal(replay.status, 403);
}

// 3. Tenant hostname resolution and suspended tenant rejection
{
  const env = makeStagingEnv();
  const activeRes = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test") }),
    env,
  );
  assert.equal(activeRes.status, 200);
  assert.equal((await activeRes.json()).tenant_id, "tenant_kgisl_eihub");

  const suspRes = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "suspended.local") }),
    env,
  );
  assert.equal(suspRes.status, 403);

  const unknownRes = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "unknown.local") }),
    env,
  );
  assert.equal(unknownRes.status, 403);
}

// 4. Cross-tenant access denial (public receipt + TenantScopedDB guard)
{
  const env = makeStagingEnv();
  const crossReceipt = await worker.fetch(
    new Request("https://staging.local/api/requests/verify/REQ-OTHER-001", {
      headers: signEdgeHeaders("GET", "/api/requests/verify/REQ-OTHER-001", "staging-eihub.test"),
    }),
    env,
  );
  assert.equal(crossReceipt.status, 404);

  const tdb = new TenantScopedDB("tenant_kgisl_eihub", env.DB);
  await assert.rejects(() => tdb.all("SELECT * FROM requests"), (e) => e.status === 403);
}

// 5. CORS allowlist and rejection of unknown origins
{
  const env = makeStagingEnv();
  const okCors = await worker.fetch(
    new Request("https://staging.local/api/health", {
      headers: { origin: "https://staging-preview.synthetic.local", ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test") },
    }),
    env,
  );
  assert.equal(okCors.headers.get("access-control-allow-origin"), "https://staging-preview.synthetic.local");

  const badCors = await worker.fetch(
    new Request("https://staging.local/api/health", {
      headers: { origin: "https://evil.example", ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test") },
    }),
    env,
  );
  assert.equal(badCors.headers.get("access-control-allow-origin"), null);
}

// 6. Security headers
{
  const env = makeStagingEnv();
  const res = await worker.fetch(
    new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test") }),
    env,
  );
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.ok(res.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
  assert.ok(res.headers.get("strict-transport-security")?.includes("max-age=31536000"));
  assert.equal(res.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
}

// 7. Public endpoint responses and PII exposure
{
  const env = makeStagingEnv();
  const cfgRes = await worker.fetch(
    new Request("https://staging.local/api/public/tenant-config", {
      headers: signEdgeHeaders("GET", "/api/public/tenant-config", "staging-eihub.test"),
    }),
    env,
  );
  assert.equal(cfgRes.status, 200);
  const cfgText = await cfgRes.text();
  assert.ok(!cfgText.includes("firebase_uid") && !cfgText.includes("email"));

  const pubSite = await worker.fetch(
    new Request("https://staging.local/api/public/website", {
      headers: signEdgeHeaders("GET", "/api/public/website", "staging-eihub.test"),
    }),
    env,
  );
  assert.equal(pubSite.status, 200);

  const draftSite = await worker.fetch(
    new Request("https://staging.local/api/public/website", {
      headers: signEdgeHeaders("GET", "/api/public/website", "other.local"),
    }),
    env,
  );
  assert.equal(draftSite.status, 404);
}

// 8. FIREBASE_AUTH_DISABLED fail-closed behavior across protected routes
{
  const env = makeStagingEnv();
  for (const p of ["/api/auth/me", "/api/profiles", "/api/components", "/api/storage/files", "/api/admin/system-overview", "/api/platform/tenants"]) {
    const res = await worker.fetch(
      new Request(`https://staging.local${p}`, {
        headers: { authorization: "Bearer dummy.jwt.token", ...signEdgeHeaders("GET", p, "staging-eihub.test") },
      }),
      env,
    );
    assert.equal(res.status, 503, `${p} must fail closed 503 when FIREBASE_AUTH_DISABLED=true`);
  }
}

// 9. Missing / invalid CRON_SECRET rejection
{
  const missingCron = await worker.fetch(
    new Request("https://staging.local/api/cron/check-reminders", {
      headers: signEdgeHeaders("GET", "/api/cron/check-reminders", "staging-eihub.test"),
    }),
    makeStagingEnv({ CRON_SECRET: "" }),
  );
  assert.equal(missingCron.status, 500);

  const badCron = await worker.fetch(
    new Request("https://staging.local/api/cron/check-reminders", {
      headers: { authorization: "Bearer wrong", ...signEdgeHeaders("GET", "/api/cron/check-reminders", "staging-eihub.test") },
    }),
    makeStagingEnv(),
  );
  assert.equal(badCron.status, 401);

  const okCron = await worker.fetch(
    new Request("https://staging.local/api/cron/check-reminders", {
      headers: { authorization: `Bearer ${CRON_SECRET}`, ...signEdgeHeaders("GET", "/api/cron/check-reminders", "staging-eihub.test") },
    }),
    makeStagingEnv(),
  );
  assert.equal(okCron.status, 200);
}

// 10. Rate limiting
{
  const env = makeStagingEnv({ RATE_LIMIT_MAX: "5" });
  let got429 = false;
  for (let i = 0; i < 8; i++) {
    const res = await worker.fetch(
      new Request("https://staging.local/api/health", {
        headers: { "cf-connecting-ip": "203.0.113.77", ...signEdgeHeaders("GET", "/api/health", "staging-eihub.test") },
      }),
      env,
    );
    if (res.status === 429) {
      got429 = true;
      assert.ok(Number(res.headers.get("retry-after")) >= 1);
      break;
    }
  }
  assert.ok(got429, "Rate limiter should return 429 after exceeding RATE_LIMIT_MAX");
}

// 11. Storage authorization and disabled R2 behavior
{
  const env = makeStagingEnv();
  const health = await (
    await worker.fetch(
      new Request("https://staging.local/api/health", { headers: signEdgeHeaders("GET", "/api/health", "staging-eihub.test") }),
      env,
    )
  ).json();
  assert.equal(health.r2_enabled, false);

  const uploadRes = await worker.fetch(
    new Request("https://staging.local/api/storage/upload", {
      method: "POST",
      headers: signEdgeHeaders("POST", "/api/storage/upload", "staging-eihub.test"),
    }),
    env,
  );
  assert.equal(uploadRes.status, 503);
}

// 12. Email sandbox behavior
{
  const db = new SyntheticStagingDB();
  const tdb = new TenantScopedDB("tenant_kgisl_eihub", db);
  const res = await sendTrackAEmail(
    tdb,
    db,
    { DISABLE_EMAIL_SENDING: "true", BREVO_API_KEY: "synthetic-unused-key" },
    "recipient@synthetic.local",
    "Staging Sandbox Test",
    "<p>Sandbox</p>",
  );
  assert.equal(res.mode, "sandbox");
  assert.equal(res.status, "sandbox_logged");
  assert.equal(db.emailLogs.length, 1);
}

// 13. Production environment safeguards
{
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  jwk.kid = "prod-guard-kid";
  const privPem = privateKey.export({ type: "pkcs8", format: "pem" });
  const now = Math.floor(Date.now() / 1000);
  const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "prod-guard-kid" })).toString("base64url");
  const p = Buffer.from(JSON.stringify({ iss: "https://securetoken.google.com/p", aud: "p", uid: "u", sub: "u", iat: now, exp: now + 300 })).toString("base64url");
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");

  const env = makeStagingEnv({
    ENVIRONMENT: "production",
    FIREBASE_PROJECT_ID: "p",
    FIREBASE_AUTH_DISABLED: "true",
    DEV_JWKS_JSON: JSON.stringify({ keys: [jwk] }),
  });
  const res = await worker.fetch(
    new Request("https://staging.local/api/auth/me", {
      headers: { authorization: `Bearer ${h}.${p}.${s}`, ...signEdgeHeaders("GET", "/api/auth/me", "staging-eihub.test") },
    }),
    env,
  );
  assert.ok(res.status === 401 || res.status === 503);
}

// 14. Existing staging configuration and resource-ID isolation
{
  const cfgPath = path.resolve("workers/track-a/wrangler.staging.example.jsonc");
  const raw = fs.readFileSync(cfgPath, "utf8");
  const cfg = JSON.parse(raw);
  assert.equal(cfg.name, "eihub-track-a-worker-staging");
  assert.equal(cfg.d1_databases[0].database_id, "15f9c7de-c09d-43c8-ae21-20f680713ae6");
  assert.equal(cfg.kv_namespaces[0].id, "3f98d3424d1946e9a2ab1bcf9ca06c93");
  assert.equal(cfg.vars.ENVIRONMENT, "staging");
  assert.equal(cfg.vars.EDGE_REQUIRE_SIGNATURE, "true");
  assert.equal(cfg.vars.DISABLE_EMAIL_SENDING, "true");
  assert.equal(cfg.vars.R2_ENABLED, "false");
  assert.ok(!raw.includes("ei-hub-9a4a2"), "Staging config must not reference production Firebase");
  assert.ok(!raw.includes("testcase-ei.vercel.app"), "Staging config must not reference production URL");
}

console.log("ALL 14 FIREBASE-INDEPENDENT STAGING SUITE CHECKS PASSED");
