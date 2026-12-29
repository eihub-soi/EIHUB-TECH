import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(frontendDir, "..");
const workerDir = path.join(repoRoot, "workers", "track-a");
const wranglerBin = path.join(repoRoot, "node_modules", "wrangler", "bin", "wrangler.js");
const viteBin = path.join(frontendDir, "node_modules", "vite", "bin", "vite.js");

const WORKER_PORT = Number(process.env.E2E_WORKER_PORT || 18787);
const VITE_PORT = Number(process.env.E2E_VITE_PORT || 14181);
const FRONTEND_URL = `http://127.0.0.1:${VITE_PORT}`;
const SIGNING_KEY = "dev-track-a-synthetic-hmac-key-do-not-use-in-production-00000000";
const PROJECT_ID = "synthetic-track-a-dev";

const SCREENSHOT_DIR = process.env.E2E_SCREENSHOT_DIR
  ? path.resolve(process.env.E2E_SCREENSHOT_DIR)
  : path.join(repoRoot, "test-results", "e2e-fullstack");
fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });

async function assertPortFree(port, label) {
  await new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", (err) => {
      reject(new Error(`${label} port ${port} is already in use (${err.code}). Stop the conflicting process or set E2E_WORKER_PORT / E2E_VITE_PORT.`));
    });
    srv.once("listening", () => srv.close(resolve));
    srv.listen(port, "127.0.0.1");
  });
}

await assertPortFree(WORKER_PORT, "Local Worker");
await assertPortFree(VITE_PORT, "Local Vite");

// 1. Prepare isolated local Miniflare D1 with all migrations + disposable @kgkite.ac.in accounts
const localStateDir = path.join(workerDir, ".wrangler", "state");
if (fs.existsSync(localStateDir)) {
  fs.rmSync(localStateDir, { recursive: true, force: true });
}

for (const sqlFile of [
  "migrations/0001_track_a_local_schema.sql",
  "migrations/0002_track_a_synthetic_seed.sql",
  "migrations/0003_local_account_deletion_columns.sql",
  "migrations/0004_multi_item_requests_partial_returns.sql",
  "migrations/0005_dashboard_performance_indexes.sql",
  "migrations/0006_departments_and_academic_years.sql",
  "migrations/0007_schema_parity_and_indexes.sql",
  "migrations/0009_batch_management.sql",
  "migrations/0011_components_is_active.sql",
  "migrations/0012_stock_entries_history.sql",
  "migrations/0013_stock_entries_grouping.sql",
  "migrations/0014_single_institution_cleanup.sql",
  "migrations/0015_consolidate_schema_migrations.sql",
  "migrations/0016_request_approval_audit_fields.sql",
  "migrations/0017_drop_stock_entries_table.sql",
  "migrations/0018_component_extended_fields.sql",
  "migrations/0019_purchase_order_items.sql",
  "migrations/0020_categories_and_units.sql",
  "migrations/0020_import_job_items.sql",
  "migrations/0021_import_crud_tracking.sql",
  "migrations/0022_purchase_order_full_fields.sql",
  "migrations/0023_realtime_events.sql",
  "migrations/0024_profile_suspension_metadata.sql",
]) {
  const res = spawnSync("node", [wranglerBin, "d1", "execute", "DB", "--local", `--file=${sqlFile}`], {
    cwd: workerDir,
    stdio: "pipe",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
  if (res.status !== 0) {
    throw new Error(`Failed applying ${sqlFile}: ${res.stderr?.toString()}`);
  }
}

const seedSql = `
INSERT OR IGNORE INTO departments (id, name, normalized_name, is_active, created_at, updated_at)
VALUES ('dept_e2e', 'ECE', 'ece', 1, '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z');
INSERT OR IGNORE INTO academic_years (id, name, display_order, is_active, created_at, updated_at)
VALUES ('ay_e2e', '2nd Year', 2, 1, '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z');
INSERT OR IGNORE INTO batches (id, start_year, end_year, name, department_id, department_name, is_active, created_at, updated_at)
VALUES ('batch_e2e', 2025, 2029, '2025-2029', 'dept_e2e', 'ECE', 1, '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z');
INSERT OR IGNORE INTO profiles (id, firebase_uid, email, full_name, role, department, department_id, batch_id, year_of_study, phone, register_number, roll_number, is_active, created_at, updated_at)
VALUES
  ('uid_e2e_stu', 'uid_e2e_stu', 'e2e.student@kgkite.ac.in', 'E2E Student', 'student', 'ECE', 'dept_e2e', 'batch_e2e', '2nd Year', '9876543210', '711725106001', '25ECE001', 1, '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z'),
  ('uid_e2e_fac', 'uid_e2e_fac', 'e2e.faculty@kgkite.ac.in', 'E2E Faculty', 'faculty', 'ECE', 'dept_e2e', NULL, NULL, '9876543211', NULL, NULL, 1, '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z'),
  ('uid_e2e_adm', 'uid_e2e_adm', 'e2e.admin@kgkite.ac.in', 'E2E Admin', 'admin', 'ECE', 'dept_e2e', NULL, NULL, '9876543212', NULL, NULL, 1, '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z');
INSERT OR IGNORE INTO components (id, name, sku, category, total_stock, available_stock, unit, location, is_active, created_at, updated_at)
VALUES ('comp_e2e_esp32', 'E2E-ESP32-Board', 'SKU-E2E-ESP32', 'Microcontrollers', 10, 10, 'pcs', 'Lab E2E', 1, '2026-12-29T00:00:00Z', '2026-12-29T00:00:00Z');
`;
const seedRes = spawnSync("node", [wranglerBin, "d1", "execute", "DB", "--local", `--command=${seedSql.replace(/\s+/g, " ").trim()}`], {
  cwd: workerDir,
  stdio: "pipe",
  env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
});
if (seedRes.status !== 0) {
  throw new Error(`Failed seeding E2E data: ${seedRes.stderr?.toString()}`);
}

// 2. Ephemeral RS256 JWKS for test-only Firebase token minting
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = publicKey.export({ format: "jwk" });
jwk.kid = "e2e-test-kid";
const privPem = privateKey.export({ type: "pkcs8", format: "pem" });

const devVarsPath = path.join(workerDir, ".dev.vars");
const hadPrevDevVars = fs.existsSync(devVarsPath);
const prevDevVarsContent = hadPrevDevVars ? fs.readFileSync(devVarsPath, "utf8") : null;
fs.writeFileSync(
  devVarsPath,
  `DEV_JWKS_JSON=${JSON.stringify({ keys: [jwk] })}\nCRON_SECRET=e2e-cron-secret\nOTP_HMAC_SECRET=e2e-otp-hmac-secret-000000000000\n`,
  "utf8",
);

function b64u(obj) {
  return Buffer.from(JSON.stringify(obj)).toString("base64url");
}
function makeJwt(uid, email) {
  const now = Math.floor(Date.now() / 1000);
  const h = b64u({ alg: "RS256", typ: "JWT", kid: "e2e-test-kid" });
  const p = b64u({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    uid,
    sub: uid,
    email,
    email_verified: true,
    iat: now,
    exp: now + 3600,
  });
  const s = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privPem).toString("base64url");
  return `${h}.${p}.${s}`;
}

const USERS = {
  "e2e.student@kgkite.ac.in": { uid: "uid_e2e_stu", name: "E2E Student" },
  "e2e.faculty@kgkite.ac.in": { uid: "uid_e2e_fac", name: "E2E Faculty" },
  "e2e.admin@kgkite.ac.in": { uid: "uid_e2e_adm", name: "E2E Admin" },
};

const workerLogs = [];
const viteLogs = [];
function pushLog(buf, chunk) {
  for (const line of String(chunk).split(/\r?\n/)) {
    if (line.trim()) {
      buf.push(line);
      if (buf.length > 50) buf.shift();
    }
  }
}

const workerProc = spawn("node", [wranglerBin, "dev", "--local", "--port", String(WORKER_PORT)], {
  cwd: workerDir,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
});
workerProc.stdout?.on("data", (d) => pushLog(workerLogs, d));
workerProc.stderr?.on("data", (d) => pushLog(workerLogs, d));

const viteProc = spawn(
  "node",
  [viteBin, "--port", String(VITE_PORT), "--host", "127.0.0.1"],
  {
    cwd: frontendDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      VITE_FIREBASE_API_KEY: "AIzaSySyntheticLocalE2EKeyOnly",
      VITE_FIREBASE_AUTH_DOMAIN: `${PROJECT_ID}.firebaseapp.com`,
      VITE_FIREBASE_PROJECT_ID: PROJECT_ID,
      VITE_FIREBASE_STORAGE_BUCKET: `${PROJECT_ID}.appspot.com`,
      VITE_FIREBASE_MESSAGING_SENDER_ID: "000000000000",
      VITE_FIREBASE_APP_ID: "1:000000000000:web:e2esynthetic",
    },
  },
);
viteProc.stdout?.on("data", (d) => pushLog(viteLogs, d));
viteProc.stderr?.on("data", (d) => pushLog(viteLogs, d));

let browser;
let cleanedUp = false;
async function cleanupAll() {
  if (cleanedUp) return;
  cleanedUp = true;
  if (browser) try { await browser.close(); } catch {}
  if (process.platform === "win32") {
    if (workerProc.pid) spawnSync("taskkill", ["/pid", String(workerProc.pid), "/t", "/f"], { stdio: "ignore" });
    if (viteProc.pid) spawnSync("taskkill", ["/pid", String(viteProc.pid), "/t", "/f"], { stdio: "ignore" });
  } else {
    try { workerProc.kill("SIGKILL"); } catch {}
    try { viteProc.kill("SIGKILL"); } catch {}
  }
  await sleep(600);
  try {
    if (hadPrevDevVars && prevDevVarsContent !== null) {
      fs.writeFileSync(devVarsPath, prevDevVarsContent, "utf8");
    } else if (fs.existsSync(devVarsPath)) {
      fs.unlinkSync(devVarsPath);
    }
  } catch {}
  if (fs.existsSync(localStateDir)) try { fs.rmSync(localStateDir, { recursive: true, force: true }); } catch {}
}

for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, async () => {
    await cleanupAll();
    process.exit(130);
  });
}

async function waitForHttp(url, validStatuses = [200], timeoutMs = 60000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (validStatuses.includes(r.status)) return;
    } catch {}
    await sleep(400);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function makeEdgeHeaders(method, pathname) {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = `n-${crypto.randomUUID()}`;
  const host = "127.0.0.1";
  const sig = crypto
    .createHmac("sha256", SIGNING_KEY)
    .update(`${method.toUpperCase()}|${pathname}|${host}|${ts}|${nonce}`)
    .digest("hex");
  return {
    "x-edge-host": host,
    "x-edge-timestamp": ts,
    "x-edge-nonce": nonce,
    "x-edge-signature": sig,
  };
}

async function queryLocalStock(compId) {
  const hdrs = makeEdgeHeaders("GET", `/api/components/${compId}`);
  const token = makeJwt("uid_e2e_adm", "e2e.admin@kgkite.ac.in");
  const r = await fetch(`http://127.0.0.1:${WORKER_PORT}/api/components/${compId}`, {
    headers: { ...hdrs, authorization: `Bearer ${token}` },
  });
  assert.equal(r.status, 200);
  return (await r.json()).available_stock;
}

const results = [];
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];

try {
  await waitForHttp(`http://127.0.0.1:${WORKER_PORT}/api/health`, [200, 403]);
  await waitForHttp(FRONTEND_URL, [200]);

  browser = await chromium.launch({ headless: true });

  async function setupRoleContext(email) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const userInfo = USERS[email];

    page.on("pageerror", (err) => pageErrors.push(`${email}: ${err.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(`${email}: ${msg.text()}`);
    });
    page.on("response", async (res) => {
      if (res.status() >= 400 && !res.url().includes("chrome-extension")) {
        let body = "";
        try { body = await res.text(); } catch {}
        failedRequests.push(`${email}: ${res.status()} ${res.url()} -> ${body.slice(0, 160)}`);
      }
    });

    // Intercept Firebase Auth endpoints locally (test-only RS256 token)
    await context.route("https://identitytoolkit.googleapis.com/**", async (route) => {
      const url = route.request().url();
      const postData = route.request().postDataJSON?.() || {};
      if (url.includes("accounts:signInWithPassword")) {
        const em = String(postData.email || email).toLowerCase();
        const u = USERS[em];
        if (!u) {
          return route.fulfill({
            status: 400,
            contentType: "application/json",
            body: JSON.stringify({ error: { code: 400, message: "INVALID_LOGIN_CREDENTIALS" } }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            kind: "identitytoolkit#VerifyPasswordResponse",
            localId: u.uid,
            email: em,
            displayName: u.name,
            idToken: makeJwt(u.uid, em),
            registered: true,
            refreshToken: `refresh-${u.uid}`,
            expiresIn: "3600",
          }),
        });
      }
      if (url.includes("accounts:lookup")) {
        return route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            kind: "identitytoolkit#GetAccountInfoResponse",
            users: [{ localId: userInfo.uid, email, emailVerified: true, displayName: userInfo.name }],
          }),
        });
      }
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await context.route("https://securetoken.googleapis.com/**", async (route) => {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          access_token: makeJwt(userInfo.uid, email),
          expires_in: "3600",
          token_type: "Bearer",
          refresh_token: `refresh-${userInfo.uid}`,
          id_token: makeJwt(userInfo.uid, email),
          user_id: userInfo.uid,
          project_id: PROJECT_ID,
        }),
      });
    });

    // Edge-sign local /api/* requests and forward directly to local Wrangler Worker
    await context.route("**/api/**", async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      const edgeHdrs = makeEdgeHeaders(req.method(), u.pathname);
      const fwdHeaders = { ...req.headers(), ...edgeHdrs };
      delete fwdHeaders["host"];
      delete fwdHeaders["content-length"];
      const method = req.method().toUpperCase();
      const hasBody = !["GET", "HEAD"].includes(method);
      const bodyBuf = hasBody ? req.postDataBuffer() : null;
      const wRes = await fetch(`http://127.0.0.1:${WORKER_PORT}${u.pathname}${u.search}`, {
        method,
        headers: fwdHeaders,
        body: bodyBuf ?? undefined,
      });
      const resBuf = Buffer.from(await wRes.arrayBuffer());
      const resHeaders = {};
      wRes.headers.forEach((v, k) => { resHeaders[k] = v; });
      await route.fulfill({
        status: wRes.status,
        headers: resHeaders,
        body: resBuf,
      });
    });

    return { context, page };
  }

  async function loginViaUi(page, roleTabLabel, email) {
    await page.goto(`${FRONTEND_URL}/`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: roleTabLabel, exact: true }).click();
    await page.locator("#login-email").fill(email);
    await page.locator("#login-password").fill("SyntheticTest@2026");
    await page.locator('button[type="submit"]').click();
    await page.waitForFunction(
      (expected) => window.location.pathname === expected,
      `/${roleTabLabel.toLowerCase()}/dashboard`,
      { timeout: 20000 },
    );
  }

  // --- JOURNEY A: Student Login, Invalid Form, Unauthorized Route, Submit Request, Refresh, Mobile ---
  {
    const { context, page } = await setupRoleContext("e2e.student@kgkite.ac.in");
    // Invalid email validation check on LoginPage
    await page.goto(`${FRONTEND_URL}/`, { waitUntil: "networkidle" });
    await page.locator("#login-email").fill("bad@gmail.com");
    await page.locator("#login-email").blur();
    await page.getByText(/kgkite\.ac\.in/i).waitFor({ timeout: 5000 });

    await loginViaUi(page, "Student", "e2e.student@kgkite.ac.in");
    // Unauthorized route check
    await page.goto(`${FRONTEND_URL}/faculty/pending-requests`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.location.pathname === "/student/dashboard", { timeout: 10000 });

    // Browse & add E2E-ESP32-Board to cart
    await page.goto(`${FRONTEND_URL}/student/browse`, { waitUntil: "networkidle" });
    await page.getByPlaceholder(/Search/i).fill("E2E-ESP32-Board");
    await page.getByText("E2E-ESP32-Board").first().waitFor({ timeout: 10000 });

    // Mobile layout check
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "07_mobile_student_browse.png"), fullPage: true });
    await page.setViewportSize({ width: 1280, height: 800 });

    await page.getByRole("button", { name: /Add to Cart/i }).first().click();
    await page.getByRole("link", { name: /Requirements Cart/i }).first().click();
    await page.waitForFunction(() => window.location.pathname === "/student/cart", { timeout: 10000 });
    await page.getByRole("button", { name: "+" }).first().click();
    const dateInputs = page.locator('input[type="date"]');
    if ((await dateInputs.count()) >= 2) {
      await dateInputs.nth(0).fill("2026-12-29");
      await dateInputs.nth(1).fill("2026-12-31");
    }
    await page.getByPlaceholder(/Smart IoT Irrigation Circuit/i).fill("Playwright E2E Sensor Test");
    await page.getByPlaceholder(/Type project guide/i).fill("E2E Faculty");
    await page.locator("textarea").first().fill("Playwright E2E Sensor Lab");
    await page.getByRole("button", { name: /Submit Hardware Request/i }).click();
    await page.waitForFunction(() => window.location.pathname === "/student/requests", { timeout: 15000 });
    await page.getByText("E2E-ESP32-Board").and(page.locator(":visible")).first().waitFor({ timeout: 10000 });

    // Session persistence across reload
    await page.reload({ waitUntil: "networkidle" });
    await page.getByText("E2E-ESP32-Board").and(page.locator(":visible")).first().waitFor({ timeout: 10000 });
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "01_student_request_submitted.png"), fullPage: true });
    results.push("PASS: Journey 1 (Student login, invalid email check, unauthorized guard, mobile layout, request submit & reload)");
    await context.close();
  }

  // --- JOURNEY B: Faculty Login, View Pending Request, Approve Request ---
  {
    const { context, page } = await setupRoleContext("e2e.faculty@kgkite.ac.in");
    await loginViaUi(page, "Faculty", "e2e.faculty@kgkite.ac.in");
    await page.goto(`${FRONTEND_URL}/faculty/pending-requests`, { waitUntil: "networkidle" });
    await page.getByText("E2E Student").and(page.locator(":visible")).first().waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: /^Approve$/i }).and(page.locator(":visible")).first().click();
    const confirmApprove = page.getByRole("button", { name: /Confirm Approval|Approve Request/i }).first();
    if (await confirmApprove.isVisible().catch(() => false)) {
      await confirmApprove.click();
    }
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "02_faculty_approved.png"), fullPage: true });
    results.push("PASS: Journey 2 & 3 (Faculty login, view pending request, approve request)");
    await context.close();
  }

  // --- JOURNEY C: Verify Stock Decreased Exactly Once (10 -> 8) + Student Sees Approved + Submits Return ---
  {
    assert.equal(await queryLocalStock("comp_e2e_esp32"), 8, "Stock must decrease exactly once (10 -> 8)");
    results.push("PASS: Journey 5 (Stock decreased 10 -> 8)");

    const { context, page } = await setupRoleContext("e2e.student@kgkite.ac.in");
    await loginViaUi(page, "Student", "e2e.student@kgkite.ac.in");
    await page.goto(`${FRONTEND_URL}/student/requests`, { waitUntil: "networkidle" });
    await page.getByText(/Approved/i).and(page.locator(":visible")).first().waitFor({ timeout: 10000 });
    results.push("PASS: Journey 4 (Student sees approved request status)");

    await page.goto(`${FRONTEND_URL}/student/return`, { waitUntil: "networkidle" });
    await page.getByText("E2E-ESP32-Board").and(page.locator(":visible")).first().waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: /Submit Return|Return/i }).and(page.locator(":visible")).first().click();
    const confirmRet = page.getByRole("button", { name: /Confirm Return|Submit Return/i }).first();
    if (await confirmRet.isVisible().catch(() => false)) {
      await confirmRet.click();
    }
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "03_student_return_submitted.png"), fullPage: true });
    results.push("PASS: Journey 6 (Student submitted return request)");
    await context.close();
  }

  // --- JOURNEY D: Faculty Approves Return + Stock Restored Exactly Once (8 -> 10) ---
  {
    const { context, page } = await setupRoleContext("e2e.faculty@kgkite.ac.in");
    await loginViaUi(page, "Faculty", "e2e.faculty@kgkite.ac.in");
    await page.goto(`${FRONTEND_URL}/faculty/return-approvals`, { waitUntil: "networkidle" });
    await page.getByText("E2E-ESP32-Board").and(page.locator(":visible")).first().waitFor({ timeout: 10000 });
    await page.getByRole("button", { name: /Approve/i }).and(page.locator(":visible")).first().click();
    const confirmBtn = page.getByRole("button", { name: /Confirm|Approve Return/i }).first();
    if (await confirmBtn.isVisible().catch(() => false)) {
      await confirmBtn.click();
    }
    await page.waitForTimeout(1200);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "04_faculty_return_approved.png"), fullPage: true });
    assert.equal(await queryLocalStock("comp_e2e_esp32"), 10, "Stock must restore exactly once (8 -> 10)");
    results.push("PASS: Journey 7 & 8 (Faculty approved return & stock restored 8 -> 10)");
    await context.close();
  }

  // --- JOURNEY E: Admin Creates PO (10 -> 15) + Imports Purchase Bill (Preview stays 15, Confirm -> 19) ---
  {
    const { context, page } = await setupRoleContext("e2e.admin@kgkite.ac.in");
    await loginViaUi(page, "Admin", "e2e.admin@kgkite.ac.in");
    await page.goto(`${FRONTEND_URL}/admin/purchases`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /Create Purchase Order/i }).first().click();
    await page.getByPlaceholder("Element14 / Mouser / RS").fill("E2E Robotics Supply");
    const compSelect = page.locator("form select").first();
    await compSelect.selectOption("comp_e2e_esp32");
    const numInputs = page.locator('form input[type="number"]');
    await numInputs.nth(0).fill("5");
    await numInputs.nth(1).fill("150");
    await page.getByRole("button", { name: /Confirm Purchase & Add Stock/i }).click();
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "05_admin_po_created.png"), fullPage: true });
    assert.equal(await queryLocalStock("comp_e2e_esp32"), 15, "PO must increase stock 10 -> 15");
    results.push("PASS: Journey 9 (Admin created Purchase Order; stock 10 -> 15)");

    // Purchase Bill Import (CSV) -> preview keeps stock at 15 -> confirm updates to 19
    await page.goto(`${FRONTEND_URL}/admin/imports?tab=ocr`, { waitUntil: "networkidle" });
    const csvContent = "Sl.No,Item Name,Qty,Unit,Rate,Tax %\n1,E2E-ESP32-Board,4,pcs,150,18\n";
    await page.locator('input[type="file"]').first().setInputFiles({
      name: "e2e_bill.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csvContent, "utf8"),
    });
    const proceedBtn = page.getByRole("button", { name: /Proceed to Confirmation/i }).first();
    await proceedBtn.waitFor({ timeout: 15000 });
    const invInput = page.getByPlaceholder("INV-001");
    if (await invInput.isVisible().catch(() => false)) {
      await invInput.fill("INV-E2E-902");
    }
    assert.equal(await queryLocalStock("comp_e2e_esp32"), 15, "Stock must NOT change during preview before confirmation");
    await proceedBtn.click();
    const checklistLabels = [
      /1\. Verified Supplier Details & GSTIN/i,
      /2\. Verified Item Names & HSN Codes/i,
      /3\. Verified Stock Increments/i,
      /4\. Verified Financials & GST Taxes/i,
    ];
    for (const label of checklistLabels) {
      const cb = page.getByLabel(label);
      await cb.check();
      assert.equal(await cb.isChecked(), true, `Checkbox ${label} must be checked`);
    }
    const confirmImportBtn = page.getByRole("button", { name: /Confirm & Update Inventory Stock/i }).first();
    await confirmImportBtn.waitFor({ timeout: 10000 });
    assert.equal(await confirmImportBtn.isEnabled(), true, "Confirm button must be enabled after checking all 4 checklist items");
    assert.equal(await queryLocalStock("comp_e2e_esp32"), 15, "Stock must NOT change before final confirmation click");
    const confirmRespPromise = page.waitForResponse(
      (res) => res.url().includes("/api/imports/purchase/confirm") && res.request().method() === "POST",
      { timeout: 15000 }
    );
    await confirmImportBtn.click();
    const confirmResp = await confirmRespPromise;
    assert.equal(confirmResp.status(), 200, "Purchase confirmation API must return HTTP 200");
    await page.getByText(/Import Another Bill/i).waitFor({ timeout: 15000 });
    assert.equal(await queryLocalStock("comp_e2e_esp32"), 19, "Stock must increase 15 -> 19 exactly once after confirmation");

    // Verify duplicate confirmation with the same X-Idempotency-Key does not apply stock a second time
    const confirmReq = confirmResp.request();
    const confirmHeaders = await confirmReq.allHeaders();
    const confirmBody = confirmReq.postData() || "{}";
    const dupStatus = await page.evaluate(
      async ({ headers, body }) => {
        const resp = await fetch("/api/imports/purchase/confirm", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: headers["authorization"] || "",
            "x-idempotency-key": headers["x-idempotency-key"] || "",
          },
          body,
        });
        return resp.status;
      },
      { headers: confirmHeaders, body: confirmBody }
    );
    assert.equal(dupStatus, 200, "Duplicate idempotent confirmation should replay safely with 200");
    assert.equal(await queryLocalStock("comp_e2e_esp32"), 19, "Duplicate confirmation must NOT apply stock a second time");
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, "06_admin_bill_imported_confirmed.png"), fullPage: true });
    results.push("PASS: Journey 10 & 11 (Purchase bill import preview kept stock=15; checklist verified; confirm updated stock 15 -> 19 once; duplicate replay safe)");
    await context.close();
  }

  await browser.close();
  assert.equal(pageErrors.length, 0, `Uncaught pageErrors: ${pageErrors.join("; ")}`);
  assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join("; ")}`);
  assert.equal(failedRequests.length, 0, `5xx failed requests: ${failedRequests.join("; ")}`);

  console.log("E2E_RESULTS=" + JSON.stringify({ results, finalStock: await queryLocalStock("comp_e2e_esp32") }));
} catch (err) {
  console.error("E2E_FAILED:", err);
  console.error("E2E_DIAG:", JSON.stringify({ results, consoleErrors, pageErrors, failedRequests, workerLogs, viteLogs }, null, 2));
  process.exitCode = 1;
} finally {
  await cleanupAll();
}
