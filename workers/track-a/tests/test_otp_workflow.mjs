import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import worker from "../src/index.ts";

const SIGNING_KEY = "dev-otp-workflow-hmac-key-0000000000000000";
const OTP_HMAC_SECRET = "dev-otp-hmac-secret-000000000000000000000";
const HOST = "tenant-otp.test";
const ALLOWED_ORIGIN = "https://testcase-ei.vercel.app";

const db = new DatabaseSync(":memory:");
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
  db.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
}

const d1 = {
  prepare(sql) {
    const stmt = db.prepare(sql);
    let params = [];
    const api = {
      bind(...args) { params = args; return api; },
      async first() { return stmt.get(...params) ?? null; },
      async all() { return { results: stmt.all(...params) }; },
      async run() { const info = stmt.run(...params); return { meta: { changes: Number(info.changes ?? 0) } }; },
    };
    return api;
  },
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

function makeEnv(overrides = {}) {
  return {
    ENVIRONMENT: "development",
    FIREBASE_PROJECT_ID: "synthetic-track-a-dev",
    OTP_HMAC_SECRET,
    BREVO_API_KEY: "xkeysib-test",
    BREVO_SENDER_EMAIL: "noreply@eihub.test",
    DISABLE_EMAIL_SENDING: "false",
    ALLOWED_ORIGINS: ALLOWED_ORIGIN,
    EDGE_REQUIRE_SIGNATURE: "true",
    EDGE_SIGNING_KEY: SIGNING_KEY,
    DB: d1,
    ...overrides,
  };
}

async function callOtpApi(path, body, envObj) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`POST|${path}|${HOST}|${ts}|${nonce}`)
    .digest("hex");

  const res = await worker.fetch(
    new Request(`https://${HOST}${path}`, {
      method: "POST",
      headers: {
        host: HOST,
        origin: ALLOWED_ORIGIN,
        "x-edge-host": HOST,
        "x-edge-timestamp": ts,
        "x-edge-nonce": nonce,
        "x-edge-signature": sig,
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }),
    envObj,
  );
  return { status: res.status, data: await res.json() };
}

let lastSentCode = "";
let failBrevo = false;
const origFetch = globalThis.fetch;

globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input.url;
  assert.equal(url, "https://api.brevo.com/v3/smtp/email");
  if (failBrevo) {
    return new Response("Brevo down", { status: 500 });
  }
  const payload = JSON.parse(init.body);
  assert.equal(payload.subject, "Your OTP for Registration");
  assert.ok(String(payload.htmlContent || "").includes("Code Requested"));
  assert.ok(!String(payload.htmlContent || "").includes("Copy code"), "Must not display non-functional Copy code button");
  assert.ok(!String(payload.htmlContent || "").includes("data:text/plain"), "Must not use unsupported data:text/plain link");
  assert.ok(!String(payload.htmlContent || "").includes("Tap or double-click"), "Must not include removed Tap or double-click instruction");
  assert.ok(!String(payload.htmlContent || "").includes("border:1px dashed"), "Must not include duplicate dashed OTP box");
  const m = String(payload.htmlContent || "").match(/Welcome to EI HUB! Your 6-digit verification OTP is (\d{6})\. Valid for 10 minutes\./);
  assert.ok(m, "OTP email must include Welcome message with dynamic 6-digit OTP and 10-minute validity");
  lastSentCode = m[1];
  assert.ok(String(payload.textContent || "").includes("Welcome to EI HUB!"));
  assert.ok(String(payload.textContent || "").includes(`Your 6-digit verification OTP is: ${lastSentCode}`));
  assert.ok(String(payload.textContent || "").includes("Valid for 10 minutes."));
  for (const digit of lastSentCode.split("")) {
    assert.ok(String(payload.htmlContent || "").includes(`>${digit}</div>`), "Each OTP digit must render in its own box");
  }
  return new Response(JSON.stringify({ messageId: "<otp@brevo>" }), { status: 201 });
};

try {
  // 1. Brevo delivery failure -> 502 and OTP row deleted (cannot verify undelivered OTP)
  failBrevo = true;
  const rFail = await callOtpApi("/api/auth/otp", { email: "newstu@kgkite.ac.in" }, makeEnv());
  assert.equal(rFail.status, 502);
  assert.equal(db.prepare("SELECT COUNT(*) AS cnt FROM otp_verifications").get().cnt, 0);
  failBrevo = false;

  // 2. Missing BREVO_API_KEY in live mode -> 502 (never falsely reports sandbox_logged)
  const rNoKey = await callOtpApi("/api/auth/otp", { email: "newstu@kgkite.ac.in" }, makeEnv({ BREVO_API_KEY: "" }));
  assert.equal(rNoKey.status, 502);

  // 3. Successful OTP generation & delivery; stored as HMAC hash, never plaintext
  const rSend1 = await callOtpApi("/api/auth/otp", { email: "newstu@kgkite.ac.in" }, makeEnv());
  assert.equal(rSend1.status, 200);
  const code1 = lastSentCode;
  const row1 = db.prepare("SELECT id, otp_hash, is_used FROM otp_verifications ORDER BY created_at DESC LIMIT 1").get();
  assert.ok(row1.otp_hash && !row1.otp_hash.includes(code1), "OTP must be stored as HMAC hash, not plaintext");

  // 4. 60-second resend cooldown enforced
  const rCool = await callOtpApi("/api/auth/otp", { email: "newstu@kgkite.ac.in" }, makeEnv());
  assert.equal(rCool.status, 429);

  // 5. Simulate cooldown elapsed -> Resend invalidates previous OTP
  db.prepare("UPDATE otp_verifications SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 65_000).toISOString(), row1.id);
  const rSend2 = await callOtpApi("/api/auth/otp", { email: "newstu@kgkite.ac.in" }, makeEnv());
  assert.equal(rSend2.status, 200);
  const code2 = lastSentCode;
  assert.equal(db.prepare("SELECT is_used FROM otp_verifications WHERE id = ?").get(row1.id).is_used, 1, "Previous OTP must be invalidated on resend");

  // 6. Concurrent verification with valid code2 -> only ONE succeeds (200), duplicate fails (400)
  const [v1, v2] = await Promise.all([
    callOtpApi("/api/auth/otp/verify", { email: "newstu@kgkite.ac.in", code: code2 }, makeEnv()),
    callOtpApi("/api/auth/otp/verify", { email: "newstu@kgkite.ac.in", code: code2 }, makeEnv()),
  ]);
  const statuses = [v1.status, v2.status].sort();
  assert.deepEqual(statuses, [200, 400], "Concurrent OTP verification must succeed only once");

  // 7. Reuse of verified OTP -> 400 with OTP_USED code
  const rReuse = await callOtpApi("/api/auth/otp/verify", { email: "newstu@kgkite.ac.in", code: code2 }, makeEnv());
  assert.equal(rReuse.status, 400);
  assert.equal(rReuse.data.success, false);
  assert.equal(rReuse.data.code, "OTP_USED");

  // 8. Max 5 invalid attempts locks out & invalidates OTP
  db.prepare("DELETE FROM otp_verifications").run();
  const rSend3 = await callOtpApi("/api/auth/otp", { email: "lock@kgkite.ac.in" }, makeEnv());
  assert.equal(rSend3.status, 200);
  const code3 = lastSentCode;
  const wrongCode = code3 === "000000" ? "111111" : "000000";
  for (let i = 0; i < 4; i++) {
    const rBad = await callOtpApi("/api/auth/otp/verify", { email: "lock@kgkite.ac.in", code: wrongCode }, makeEnv());
    assert.equal(rBad.status, 400);
    assert.equal(rBad.data.code, "INVALID_OTP");
  }
  const r5th = await callOtpApi("/api/auth/otp/verify", { email: "lock@kgkite.ac.in", code: wrongCode }, makeEnv());
  assert.equal(r5th.status, 400);
  assert.equal(r5th.data.code, "TOO_MANY_ATTEMPTS");
  assert.ok(r5th.data.detail.includes("Too many invalid attempts"));
  // Even the real code3 is now rejected
  assert.equal((await callOtpApi("/api/auth/otp/verify", { email: "lock@kgkite.ac.in", code: code3 }, makeEnv())).status, 400);

  // 9. Expired OTP -> 400 with OTP_EXPIRED code
  db.prepare("DELETE FROM otp_verifications").run();
  await callOtpApi("/api/auth/otp", { email: "exp@kgkite.ac.in" }, makeEnv());
  const expCode = lastSentCode;
  db.prepare("UPDATE otp_verifications SET expires_at = ? WHERE email = 'exp@kgkite.ac.in'").run(new Date(Date.now() - 10_000).toISOString());
  const rExp = await callOtpApi("/api/auth/otp/verify", { email: "exp@kgkite.ac.in", code: expCode }, makeEnv());
  assert.equal(rExp.status, 400);
  assert.equal(rExp.data.code, "OTP_EXPIRED");

  console.log("ALL STUDENT OTP SECURITY & WORKFLOW TESTS PASSED");
} finally {
  globalThis.fetch = origFetch;
}
