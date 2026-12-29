import assert from "node:assert/strict";
import {
  checkAndAlertTelemetry,
  recordEmailDeliveryOutcome,
  resetOpsMetricsForTests,
  sanitizeAlertLine,
  sendOpsAlertEmail,
} from "../src/ops_monitor.ts";

const sentPayloads = [];
let mockBrevoMode = "ok"; // "ok" | "http_500" | "network_error"

const origFetch = globalThis.fetch;
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  assert.equal(url, "https://api.brevo.com/v3/smtp/email");
  if (mockBrevoMode === "network_error") {
    throw new Error("Simulated network error");
  }
  if (mockBrevoMode === "http_500") {
    return new Response("Brevo error", { status: 500 });
  }
  sentPayloads.push(JSON.parse(init.body));
  return new Response(JSON.stringify({ messageId: "<ops@brevo>" }), { status: 201 });
};

const prodEnv = {
  ENVIRONMENT: "production",
  BREVO_API_KEY: "test-brevo-key",
  BREVO_SENDER_EMAIL: "eihubsoi@gmail.com",
  OPS_ALERT_EMAIL: "ops-admin@kgkite.ac.in",
  DISABLE_EMAIL_SENDING: "false",
};

try {
  // 1. Ordinary 4xx user errors must NEVER trigger alerts
  resetOpsMetricsForTests();
  for (const status of [400, 401, 403, 404, 422, 429]) {
    const res = await checkAndAlertTelemetry(prodEnv, status, "/api/auth/login", "req12345");
    assert.equal(res.alerted, false);
    assert.equal(res.reason, "non_5xx_ignored");
  }
  assert.equal(sentPayloads.length, 0);

  // 2. Unhandled Worker exception -> sends sanitized alert with requestId, then deduplicates
  const ex1 = await checkAndAlertTelemetry(prodEnv, 500, "/api/requests", "req-ex-1", {
    isException: true,
    errorMessage: "DB failed for student@kgkite.ac.in with Bearer eyJhbGciOi.abc.def and xkeysib-secret123",
  });
  assert.equal(ex1.alerted, true);
  assert.equal(ex1.alertKey, "worker_exception");
  assert.equal(sentPayloads.length, 1);
  const body1 = sentPayloads[0].textContent;
  assert.ok(body1.includes("Request ID: req-ex-1"));
  assert.ok(body1.includes("[PRODUCTION]"));
  assert.ok(!body1.includes("student@kgkite.ac.in"), "PII email must be redacted");
  assert.ok(!body1.includes("eyJhbGciOi"), "Bearer token must be redacted");
  assert.ok(!body1.includes("xkeysib-secret123"), "Brevo API key must be redacted");

  // Repeated exception within cooldown -> deduplicated
  const ex2 = await checkAndAlertTelemetry(prodEnv, 500, "/api/requests", "req-ex-2", {
    isException: true,
    errorMessage: "Another crash",
  });
  assert.equal(ex2.alerted, false);
  assert.equal(ex2.reason, "cooldown_active");
  assert.equal(sentPayloads.length, 1);

  // 3. Database connectivity failure (/api/health 503)
  const dbFail = await checkAndAlertTelemetry(prodEnv, 503, "/api/health", "req-db-1", {
    errorMessage: "D1 connection failed",
  });
  assert.equal(dbFail.alerted, true);
  assert.equal(dbFail.alertKey, "db_connectivity_failure");
  assert.equal(sentPayloads.length, 2);

  // 4. Auth infrastructure failure (/api/auth/* 502)
  const authFail = await checkAndAlertTelemetry(prodEnv, 502, "/api/auth/reset-link", "req-auth-1", {
    errorMessage: "Firebase OOB timeout",
  });
  assert.equal(authFail.alerted, true);
  assert.equal(authFail.alertKey, "auth_infra_failure");
  assert.equal(sentPayloads.length, 3);

  // 5. Repeated HTTP 5xx spike (>= 3 in 5m)
  resetOpsMetricsForTests();
  const s1 = await checkAndAlertTelemetry(prodEnv, 502, "/api/reports", "r1");
  const s2 = await checkAndAlertTelemetry(prodEnv, 503, "/api/reports", "r2");
  const s3 = await checkAndAlertTelemetry(prodEnv, 500, "/api/reports", "r3");
  assert.equal(s1.alerted, false);
  assert.equal(s2.alerted, false);
  assert.equal(s3.alerted, true);
  assert.equal(s3.alertKey, "http_5xx_spike");

  // 6. Repeated email delivery failures (>= 3 consecutive) and reset on success
  resetOpsMetricsForTests();
  assert.equal((await recordEmailDeliveryOutcome(prodEnv, false, "failed_500")).alerted, false);
  assert.equal((await recordEmailDeliveryOutcome(prodEnv, false, "failed_500")).alerted, false);
  // Recovery resets counter
  assert.equal((await recordEmailDeliveryOutcome(prodEnv, true, "sent")).alerted, false);
  assert.equal((await recordEmailDeliveryOutcome(prodEnv, false, "failed_timeout")).alerted, false);
  assert.equal((await recordEmailDeliveryOutcome(prodEnv, false, "failed_timeout")).alerted, false);
  const eml3 = await recordEmailDeliveryOutcome(prodEnv, false, "failed_timeout");
  assert.equal(eml3.alerted, true);

  // 7. Staging isolation: staging without OPS_ALERT_EMAIL must NOT alert production sender
  resetOpsMetricsForTests();
  const stagingNoOps = await sendOpsAlertEmail(
    {
      ENVIRONMENT: "staging",
      BREVO_API_KEY: "test-key",
      BREVO_SENDER_EMAIL: "eihubsoi@gmail.com",
      DISABLE_EMAIL_SENDING: "false",
    },
    "staging_test",
    "Test",
    ["line"],
  );
  assert.equal(stagingNoOps.sent, false);
  assert.equal(stagingNoOps.reason, "email_not_configured_or_disabled");

  // 8. Alert delivery failure (Brevo 500 & network error) handled safely without throwing
  resetOpsMetricsForTests();
  mockBrevoMode = "http_500";
  const failHttp = await sendOpsAlertEmail(prodEnv, "k1", "Test HTTP 500", ["msg"]);
  assert.equal(failHttp.sent, false);
  assert.equal(failHttp.reason, "brevo_http_500");

  mockBrevoMode = "network_error";
  const failNet = await sendOpsAlertEmail(prodEnv, "k2", "Test Network", ["msg"]);
  assert.equal(failNet.sent, false);
  assert.equal(failNet.reason, "brevo_network_error");

  // 9. Sanitization helper check
  const sanitized = sanitizeAlertLine("Auth failed for user@kgkite.ac.in Bearer secret.jwt.token");
  assert.ok(!sanitized.includes("user@kgkite.ac.in"));
  assert.ok(!sanitized.includes("secret.jwt.token"));

  console.log("ALL OPS ERROR ALERTING & DEDUPLICATION TESTS PASSED (9/9)");
} finally {
  globalThis.fetch = origFetch;
}
