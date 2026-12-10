import assert from "node:assert/strict";
import crypto from "node:crypto";
import worker from "../src/index.ts";
import {
  clearFirebaseAdminTokenCache,
  createServiceAccountJwt,
  deleteFirebaseUser,
  deleteFirestoreUserDoc,
  lookupFirebaseUser,
  parseServiceAccount,
} from "../src/firebase_admin.ts";

const SIGNING_KEY = "remediation-test-hmac-key-0000000000000000000000";
const OTP_SECRET = "remediation-test-otp-hmac-secret-000000000000000";
const PROJECT_ID = "synthetic-track-a-dev";
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "rem-kid-1";
const jwksJson = JSON.stringify({ keys: [jwk] });
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}

function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "rem-kid-1" });
  const p = b64u({ iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, uid, sub: uid, email, iat: now, exp: now + 3600 });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

function signEdge(method, pathname, host = "staging-eihub.test") {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomUUID();
  const sig = crypto.createHmac("sha256", SIGNING_KEY).update(`${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`).digest("hex");
  return { "x-tenant-host": host, "x-tenant-host-ts": ts, "x-tenant-host-nonce": nonce, "x-tenant-host-sig": sig };
}

function hmacOtp(secret, tid, email, code) {
  return crypto.createHmac("sha256", secret).update(`${tid}:${email}:${code}`).digest("hex");
}

class RemediationMockDB {
  constructor() {
    this.nonces = new Map();
    this.otps = [];
    this.emailLogs = [];
    this.poRows = [];
    this.components = [
      { id: "comp_1", tenant_id: "tenant_kgisl_eihub", name: "ESP32", category: "MCU", total_stock: 10, available_stock: 8, location: "Lab A", created_at: "2026-12-05T00:00:00Z" },
    ];
    this.requests = [
      { id: "req_1", tenant_id: "tenant_kgisl_eihub", request_code: "REQ-1", status: "approved", quantity: 2, purpose: "Lab", created_at: "2026-12-06T00:00:00Z" },
    ];
    this.profiles = [
      { id: "prof_admin", tenant_id: "tenant_kgisl_eihub", firebase_uid: "uid_adm", email: "admin@synthetic.local", full_name: "Admin", role: "admin", is_active: 1, auth_sync_status: "pending" },
      { id: "prof_stu", tenant_id: "tenant_kgisl_eihub", firebase_uid: "uid_stu", email: "student@synthetic.local", full_name: "Student", role: "student", is_active: 1, auth_sync_status: "synced" },
    ];
    this.delJobs = [
      {
        op_id: "del_1",
        profile_id: "prof_del_1",
        tenant_id: "tenant_kgisl_eihub",
        firebase_uid: "uid_del_1",
        requires_auth_cleanup: 1,
        requires_firestore_cleanup: 1,
        auth_done: 0,
        firestore_done: 0,
        status: "pending",
        attempts: 0,
        max_attempts: 5,
        worker_token: null,
        lease_expires_at: null,
        next_retry_at: null,
        last_error_category: null,
      },
    ];
    this.failBatch = false;
  }

  prepare(sql) {
    const self = this;
    return {
      sql,
      params: [],
      bind(...args) {
        this.params = args;
        return this;
      },
      async first() {
        const s = sql.trim();
        if (s.includes("FROM tenant_domains")) return { id: "tenant_kgisl_eihub", slug: "kgisl", status: "active", verified_at: "2026-12-09T00:00:00Z" };
        if (s.includes("FROM tenant_settings")) return { allowed_email_domains_json: '["synthetic.local"]' };
        if (s.includes("FROM profiles WHERE firebase_uid")) return self.profiles.find((p) => p.firebase_uid === this.params[0]) ?? null;
        if (s.includes("FROM profiles WHERE LOWER(email)")) return self.profiles.find((p) => p.email === this.params[0]) ?? null;
        if (s.includes("FROM profiles WHERE id = ?")) return self.profiles.find((p) => p.id === this.params[0] && p.tenant_id === this.params[1]) ?? null;
        if (s.includes("FROM components WHERE id = ?")) return self.components.find((c) => c.id === this.params[0] && c.tenant_id === this.params[1]) ?? null;
        if (s.includes("FROM purchase_orders WHERE tenant_id = ? AND po_number = ?")) return self.poRows.find((p) => p.po_number === this.params[1]) ?? null;
        if (s.includes("FROM platform_admins")) return null;
        if (s.includes("FROM email_logs")) return { cnt: 0 };
        if (s.includes("FROM otp_verifications") && s.includes("is_used = 0")) {
          return [...self.otps].reverse().find((o) => o.tenant_id === this.params[0] && o.email === this.params[1] && o.is_used === 0) ?? null;
        }
        if (s.includes("FROM account_deletion_jobs WHERE op_id = ?")) {
          return self.delJobs.find((j) => j.op_id === this.params[0] && j.tenant_id === this.params[1]) ?? null;
        }
        return null;
      },
      async all() {
        const s = sql.trim();
        if (s.includes("FROM profiles WHERE firebase_uid")) {
          return { results: self.profiles.filter((p) => p.firebase_uid === this.params[0] && p.tenant_id === this.params[1]) };
        }
        if (s.includes("FROM profiles WHERE id = ? AND tenant_id = ?")) {
          return { results: self.profiles.filter((p) => p.id === this.params[0] && p.tenant_id === this.params[1]) };
        }
        if (s.includes("FROM profiles WHERE LOWER(TRIM(email))")) {
          return { results: self.profiles.filter((p) => (p.email || "").trim().toLowerCase() === this.params[0] && p.tenant_id === this.params[1]) };
        }
        if (s.includes("FROM components")) return { results: self.components };
        if (s.includes("FROM requests")) return { results: self.requests };
        if (s.includes("FROM account_deletion_jobs")) return { results: self.delJobs.filter((j) => j.status !== "completed") };
        return { results: [] };
      },
      async run() {
        const s = sql.trim();
        if (s.includes("INTO edge_nonces")) {
          if (self.nonces.has(this.params[0])) return { meta: { changes: 0 } };
          self.nonces.set(this.params[0], this.params[2]);
          return { meta: { changes: 1 } };
        }
        if (s.startsWith("INSERT INTO otp_verifications")) {
          const [id, tid, email, hash, exp, now, _t2, _e2, coolIso, _t3, _e3, hourIso] = this.params;
          const hasRecent = self.otps.some((o) => o.tenant_id === tid && o.email === email && o.created_at > coolIso);
          const hourCount = self.otps.filter((o) => o.tenant_id === tid && o.email === email && o.created_at > hourIso).length;
          if (hasRecent || hourCount >= 5) return { meta: { changes: 0 } };
          self.otps.push({ id, tenant_id: tid, email, otp_hash: hash, attempts: 0, is_used: 0, expires_at: exp, created_at: now });
          return { meta: { changes: 1 } };
        } else if (s.startsWith("DELETE FROM otp_verifications")) {
          self.otps = self.otps.filter((o) => o.id !== this.params[0]);
        } else if (s.startsWith("UPDATE otp_verifications SET attempts")) {
          const rec = self.otps.find((o) => o.id === this.params[0] && o.is_used === 0 && o.attempts < 5);
          if (rec) rec.attempts += 1;
        } else if (s.startsWith("UPDATE otp_verifications SET is_used = 1")) {
          const rec = self.otps.find((o) => o.id === this.params[0] && o.is_used === 0 && o.attempts < 5 && o.expires_at >= this.params[2]);
          if (!rec) return { meta: { changes: 0 } };
          rec.is_used = 1;
          return { meta: { changes: 1 } };
        } else if (s.startsWith("UPDATE account_deletion_jobs") && s.includes("SET status = 'in_progress'")) {
          const [wtok, leaseIso, nowIso, opId, tid] = this.params;
          const j = self.delJobs.find((x) => x.op_id === opId && x.tenant_id === tid && x.attempts < x.max_attempts && x.status === "pending");
          if (!j) return { meta: { changes: 0 } };
          j.status = "in_progress";
          j.worker_token = wtok;
          j.attempts += 1;
          j.lease_expires_at = leaseIso;
          j.updated_at = nowIso;
          return { meta: { changes: 1 } };
        } else if (s.startsWith("UPDATE account_deletion_jobs") && s.includes("SET auth_done = ?")) {
          const wtParam = this.params[this.params.length - 1];
          const tidParam = this.params[this.params.length - 2];
          const opParam = this.params[this.params.length - 3];
          const j = self.delJobs.find((x) => x.op_id === opParam && x.tenant_id === tidParam && x.worker_token === wtParam);
          if (j) {
            j.auth_done = this.params[0];
            j.firestore_done = this.params[1];
            j.status = this.params.length === 9 ? this.params[2] : "completed";
            if (this.params.length === 9) {
              j.next_retry_at = this.params[3];
              j.last_error_category = this.params[4];
            } else {
              j.last_error_category = null;
            }
          }
          return { meta: { changes: j ? 1 : 0 } };
        } else if (s.startsWith("INSERT INTO email_logs")) {
          self.emailLogs.push({ id: this.params[0], status: "sandbox_logged" });
        } else if (s.startsWith("INSERT INTO purchase_orders")) {
          self.poRows.push({ id: this.params[0], po_number: this.params[2] });
        } else if (s.startsWith("UPDATE components SET total_stock")) {
          const c = self.components.find((x) => x.id === this.params[3]);
          if (c) {
            c.total_stock += this.params[0];
            c.available_stock += this.params[1];
          }
        }
        return { meta: { changes: 1 } };
      },
    };
  }

  async batch(stmts) {
    if (this.failBatch) throw new Error("Simulated D1 batch failure");
    const snapPo = [...this.poRows];
    const snapComps = this.components.map((c) => ({ ...c }));
    try {
      for (const st of stmts) await st.run();
    } catch (e) {
      this.poRows = snapPo;
      this.components = snapComps;
      throw e;
    }
  }
}

const db = new RemediationMockDB();
const env = {
  DB: db,
  ENVIRONMENT: "development",
  FIREBASE_PROJECT_ID: PROJECT_ID,
  DEV_JWKS_JSON: jwksJson,
  EDGE_REQUIRE_SIGNATURE: "true",
  EDGE_TENANT_SIGNING_KEY: SIGNING_KEY,
  OTP_HMAC_SECRET: OTP_SECRET,
  DISABLE_EMAIL_SENDING: "true",
  R2_ENABLED: "false",
};

const admTok = makeJwt("uid_adm", "admin@synthetic.local");
const stuTok = makeJwt("uid_stu", "student@synthetic.local");

// A. OTP-DEF-01 & AUD-HIGH-01: Missing HMAC secret fail-closed, simultaneous requests, 5-attempt lockout, expiry, replay, live email cleanup
{
  // Dedicated OTP_HMAC_SECRET required (no EDGE_TENANT_SIGNING_KEY fallback)
  const noSecret = await worker.fetch(
    new Request("https://local/api/auth/otp", {
      method: "POST",
      headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp") },
      body: JSON.stringify({ email: "student@synthetic.local" }),
    }),
    { ...env, OTP_HMAC_SECRET: "", EDGE_TENANT_SIGNING_KEY: SIGNING_KEY },
  );
  assert.equal(noSecret.status, 503);

  const shortSecret = await worker.fetch(
    new Request("https://local/api/auth/otp", {
      method: "POST",
      headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp") },
      body: JSON.stringify({ email: "student@synthetic.local" }),
    }),
    { ...env, OTP_HMAC_SECRET: "short" },
  );
  assert.equal(shortSecret.status, 503);
  db.otps = [];

  // 5 simultaneous OTP requests -> strictly 1 succeeds, 4 get 429
  const simResults = await Promise.all(
    Array.from({ length: 5 }, () =>
      worker.fetch(
        new Request("https://local/api/auth/otp", {
          method: "POST",
          headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp") },
          body: JSON.stringify({ email: "student@synthetic.local" }),
        }),
        env,
      ),
    ),
  );
  assert.equal(simResults.filter((r) => r.status === 200).length, 1);
  assert.equal(simResults.filter((r) => r.status === 429).length, 4);

  // 5 wrong attempts -> lockout
  for (let i = 0; i < 5; i++) {
    const r = await worker.fetch(
      new Request("https://local/api/auth/otp/verify", {
        method: "POST",
        headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp/verify") },
        body: JSON.stringify({ email: "student@synthetic.local", code: "000000" }),
      }),
      env,
    );
    assert.equal(r.status, 400);
  }
  assert.equal(db.otps[0].attempts, 5);
  // Even valid code is now locked out at attempts >= 5
  db.otps[0].otp_hash = hmacOtp(OTP_SECRET, "tenant_kgisl_eihub", "student@synthetic.local", "654321");
  const lockedRes = await worker.fetch(
    new Request("https://local/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp/verify") },
      body: JSON.stringify({ email: "student@synthetic.local", code: "654321" }),
    }),
    env,
  );
  assert.equal(lockedRes.status, 400);

  // Expired OTP -> 400
  db.otps[0].attempts = 0;
  db.otps[0].expires_at = new Date(Date.now() - 60_000).toISOString();
  const expRes = await worker.fetch(
    new Request("https://local/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp/verify") },
      body: JSON.stringify({ email: "student@synthetic.local", code: "654321" }),
    }),
    env,
  );
  assert.equal(expRes.status, 400);

  // Valid OTP + replay prevention
  db.otps[0].expires_at = new Date(Date.now() + 300_000).toISOString();
  const okRes = await worker.fetch(
    new Request("https://local/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp/verify") },
      body: JSON.stringify({ email: "student@synthetic.local", code: "654321" }),
    }),
    env,
  );
  assert.equal(okRes.status, 200);
  const repRes = await worker.fetch(
    new Request("https://local/api/auth/otp/verify", {
      method: "POST",
      headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp/verify") },
      body: JSON.stringify({ email: "student@synthetic.local", code: "654321" }),
    }),
    env,
  );
  assert.equal(repRes.status, 400);

  // Live email missing BREVO_SENDER_EMAIL cleans up OTP and returns 502
  db.otps = [];
  const failSend = await worker.fetch(
    new Request("https://local/api/auth/otp", {
      method: "POST",
      headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/otp") },
      body: JSON.stringify({ email: "student@synthetic.local" }),
    }),
    { ...env, DISABLE_EMAIL_SENDING: "false", BREVO_API_KEY: "dummy-live-key", BREVO_SENDER_EMAIL: "" },
  );
  assert.equal(failSend.status, 502);
  assert.equal(db.otps.length, 0);
}

// B. AUD-MED-01 & PDF-CONTRACT-01: Report types (Transaction Log), date filters, invalid date 400, binary PDF
{
  const badDate = await worker.fetch(
    new Request("https://local/api/admin/reports/preview-pdf?from_date=2026-12-10&to_date=2026-12-01", {
      headers: { authorization: `Bearer ${admTok}`, ...signEdge("GET", "/api/admin/reports/preview-pdf") },
    }),
    env,
  );
  assert.equal(badDate.status, 400);

  const txCsv = await worker.fetch(
    new Request("https://local/api/admin/reports/download-csv?reportType=Transaction+Report&from_date=2026-12-01&to_date=2026-12-09", {
      headers: { authorization: `Bearer ${admTok}`, ...signEdge("GET", "/api/admin/reports/download-csv") },
    }),
    env,
  );
  assert.equal(txCsv.status, 200);
  assert.ok((await txCsv.text()).includes("REQ-1"));

  const txPdf = await worker.fetch(
    new Request("https://local/api/admin/reports/preview-pdf?reportType=Transaction+Log", {
      headers: { authorization: `Bearer ${admTok}`, ...signEdge("GET", "/api/admin/reports/preview-pdf") },
    }),
    env,
  );
  assert.equal(txPdf.status, 200);
  const pdfText = await txPdf.text();
  assert.ok(pdfText.startsWith("%PDF-1.4") && pdfText.includes("Transaction Log") && pdfText.includes("%%EOF"));
}

// C. AUD-HIGH-02: Multipart CSV preview, duplicate PO 409, cross-tenant component 404, batch rollback
{
  // Multiline quoted CSV with semicolon delimiter
  const multiForm = new FormData();
  multiForm.append(
    "file",
    new File(['name;category;total_stock\n"Arduino\nUno";MCU;12\n'], "multi.csv", { type: "text/csv" }),
  );
  const multiRes = await worker.fetch(
    new Request("https://local/api/admin/components/import/preview", {
      method: "POST",
      headers: { authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/admin/components/import/preview") },
      body: multiForm,
    }),
    env,
  );
  assert.equal(multiRes.status, 200);
  const multiJson = await multiRes.json();
  assert.equal(multiJson.stats.valid_rows, 1);
  assert.equal(multiJson.rows[0].data.total_stock, 12);

  const form = new FormData();
  form.append("file", new File(["name,category,total_stock\nESP32,MCU,5\nResistor,Passives,100\n"], "comps.csv", { type: "text/csv" }));
  const prevRes = await worker.fetch(
    new Request("https://local/api/admin/components/import/preview", {
      method: "POST",
      headers: { authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/admin/components/import/preview") },
      body: form,
    }),
    env,
  );
  assert.equal(prevRes.status, 200);
  const prevJson = await prevRes.json();
  assert.equal(prevJson.stats.duplicate_rows, 1);
  assert.equal(prevJson.stats.valid_rows, 1);

  const crossComp = await worker.fetch(
    new Request("https://local/api/purchases/import/confirm", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/purchases/import/confirm") },
      body: JSON.stringify({ supplier_name: "Acme", po_number: "PO-NEW", items: [{ component_id: "comp_other_tenant", quantity: 2, unit_cost: 50 }] }),
    }),
    env,
  );
  assert.equal(crossComp.status, 404);

  const okPo = await worker.fetch(
    new Request("https://local/api/purchases/import/confirm", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/purchases/import/confirm") },
      body: JSON.stringify({ supplier_name: "Acme", po_number: "PO-99", items: [{ component_id: "comp_1", quantity: 2, unit_cost: 50 }] }),
    }),
    env,
  );
  assert.equal(okPo.status, 200);
  assert.equal(db.components[0].total_stock, 12);

  const dupPo = await worker.fetch(
    new Request("https://local/api/purchases/import/confirm", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/purchases/import/confirm") },
      body: JSON.stringify({ supplier_name: "Acme", po_number: "PO-99", items: [{ component_id: "comp_1", quantity: 2, unit_cost: 50 }] }),
    }),
    env,
  );
  assert.equal(dupPo.status, 409);

  // Simulated batch failure leaves stock unchanged (12)
  db.failBatch = true;
  const failPo = await worker.fetch(
    new Request("https://local/api/purchases/import/confirm", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/purchases/import/confirm") },
      body: JSON.stringify({ supplier_name: "Acme", po_number: "PO-100", items: [{ component_id: "comp_1", quantity: 5, unit_cost: 10 }] }),
    }),
    env,
  );
  assert.equal(failPo.status, 500);
  assert.equal(db.components[0].total_stock, 12);
  db.failBatch = false;
}

// D. AUD42-HIGH-01 & AUD42-HIGH-02: Firebase Admin validation + Account Deletion state transitions
{
  assert.throws(() => parseServiceAccount("{bad"), (e) => e.status === 503);
  assert.throws(() => parseServiceAccount(JSON.stringify({ client_email: "a@b.c", private_key: "invalid" })), (e) => e.status === 503);

  const sa = { client_email: "sa@synthetic.iam.gserviceaccount.com", private_key: privPem };
  const saJwt = await createServiceAccountJwt(sa);
  assert.equal(saJwt.split(".").length, 3);
  clearFirebaseAdminTokenCache();

  const origFetch = globalThis.fetch;
  let firestoreShouldFail = true;
  let authDeleteCount = 0;
  try {
    globalThis.fetch = async (url) => {
      if (String(url).includes("oauth2.googleapis.com")) {
        return new Response(JSON.stringify({ access_token: "synth-access-tok", expires_in: 3600 }), { status: 200 });
      }
      if (String(url).includes("accounts:delete")) {
        authDeleteCount++;
        return new Response(JSON.stringify({ kind: "identitytoolkit#DeleteAccountResponse" }), { status: 200 });
      }
      if (String(url).includes("firestore.googleapis.com")) {
        assert.ok(String(url).includes("/documents/profiles/"), `Expected /documents/profiles/ path, got ${url}`);
        assert.ok(!String(url).includes("/documents/users/"), "Must NOT target /documents/users/");
        if (firestoreShouldFail) return new Response("FIRESTORE_ERR", { status: 500 });
        return new Response("{}", { status: 200 });
      }
      if (String(url).includes("accounts:lookup")) {
        return new Response(JSON.stringify({ users: [{ localId: "uid_adm", disabled: false }] }), { status: 200 });
      }
      if (String(url).includes("accounts:sendOobCode")) {
        return new Response(JSON.stringify({ error: { message: "UPSTREAM_ERR" } }), { status: 500 });
      }
      return new Response("{}", { status: 404 });
    };

    const saEnv = { ...env, FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify(sa) };

    // 1. Auth succeeds, Firestore fails -> MUST NOT mark completed; auth_done=1, firestore_done=0, status=pending
    const partialFail = await worker.fetch(
      new Request("https://local/api/account-deletions/del_1/retry", {
        method: "POST",
        headers: { authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/account-deletions/del_1/retry") },
      }),
      saEnv,
    );
    assert.equal(partialFail.status, 502);
    assert.equal(db.delJobs[0].status, "pending");
    assert.equal(db.delJobs[0].auth_done, 1);
    assert.equal(db.delJobs[0].firestore_done, 0);
    assert.equal(db.delJobs[0].last_error_category, "firestore_cleanup_error");

    // 2. Retry when Firestore recovers -> skips Auth (authDeleteCount stays 1), marks completed
    firestoreShouldFail = false;
    const retryOk = await worker.fetch(
      new Request("https://local/api/account-deletions/del_1/retry", {
        method: "POST",
        headers: { authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/account-deletions/del_1/retry") },
      }),
      saEnv,
    );
    assert.equal(retryOk.status, 200);
    assert.equal(authDeleteCount, 1);
    assert.equal(db.delJobs[0].status, "completed");
    assert.equal(db.delJobs[0].firestore_done, 1);

    // 3. Idempotent retry on completed job
    const idem = await worker.fetch(
      new Request("https://local/api/account-deletions/del_1/retry", {
        method: "POST",
        headers: { authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/account-deletions/del_1/retry") },
      }),
      saEnv,
    );
    assert.equal(idem.status, 200);
    assert.equal((await idem.json()).idempotent, true);

    const lookRes = await lookupFirebaseUser(PROJECT_ID, "uid_adm", sa);
    assert.equal(lookRes.exists, true);
    const fsRes = await deleteFirestoreUserDoc(PROJECT_ID, "uid_del_1", sa);
    assert.equal(fsRes.deleted, true);

    // Verify Firestore 404 (idempotent) vs 401/403/429 (fail)
    globalThis.fetch = async (url) => {
      if (String(url).includes("/documents/profiles/uid_404")) return new Response("NOT_FOUND", { status: 404 });
      if (String(url).includes("/documents/profiles/uid_401")) return new Response("UNAUTH", { status: 401 });
      if (String(url).includes("/documents/profiles/uid_403")) return new Response("FORBID", { status: 403 });
      if (String(url).includes("/documents/profiles/uid_429")) return new Response("RATE", { status: 429 });
      if (String(url).includes("accounts:sendOobCode")) return new Response("UPSTREAM_ERR", { status: 500 });
      return new Response("{}", { status: 200 });
    };
    assert.equal((await deleteFirestoreUserDoc(PROJECT_ID, "uid_404", sa)).alreadyMissing, true);
    for (const badUid of ["uid_401", "uid_403", "uid_429"]) {
      await assert.rejects(() => deleteFirestoreUserDoc(PROJECT_ID, badUid, sa), (e) => e.status === 502);
    }

    // Live reset-link fails 502 instead of fake 200 when upstream fails
    const resetFail = await worker.fetch(
      new Request("https://local/api/auth/reset-link", {
        method: "POST",
        headers: { "content-type": "application/json", ...signEdge("POST", "/api/auth/reset-link") },
        body: JSON.stringify({ email: "admin@synthetic.local" }),
      }),
      { ...env, DISABLE_EMAIL_SENDING: "false", FIREBASE_API_KEY: "synth-api-key" },
    );
    assert.equal(resetFail.status, 502);
  } finally {
    globalThis.fetch = origFetch;
  }

  // Student forbidden on retry-sync -> 403; Admin without SA -> 503
  const stuSync = await worker.fetch(
    new Request("https://local/api/profiles/prof_admin/retry-sync", {
      method: "POST",
      headers: { authorization: `Bearer ${stuTok}`, ...signEdge("POST", "/api/profiles/prof_admin/retry-sync") },
    }),
    env,
  );
  assert.equal(stuSync.status, 403);

  const noSaSync = await worker.fetch(
    new Request("https://local/api/profiles/prof_admin/retry-sync", {
      method: "POST",
      headers: { authorization: `Bearer ${admTok}`, ...signEdge("POST", "/api/profiles/prof_admin/retry-sync") },
    }),
    env,
  );
  assert.equal(noSaSync.status, 503);
}

console.log("ALL PRODUCTION BLOCKER REMEDIATION TESTS PASSED");
