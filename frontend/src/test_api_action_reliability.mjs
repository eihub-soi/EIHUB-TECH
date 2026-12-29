import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const bundle = await build({
  entryPoints: [path.join(__dirname, "utils/api.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  define: {
    "import.meta.env": '{"PROD":false,"MODE":"test","VITE_API_BASE_URL":"","VITE_ENABLE_MOCK_ENGINE":"false"}',
  },
});

const tmpMod = path.join(__dirname, ".tmp_api_reliability_test.mjs");
fs.writeFileSync(tmpMod, bundle.outputFiles[0].text, "utf8");

try {
  const { apiRequest } = await import(pathToUrl(tmpMod));

  // 1. In-flight GET deduplication: two concurrent identical GETs trigger only 1 fetch
  let getCalls = 0;
  globalThis.fetch = async () => {
    getCalls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return new Response(JSON.stringify({ items: [{ id: "c1" }] }), { status: 200 });
  };

  const [r1, r2] = await Promise.all([
    apiRequest("/api/components"),
    apiRequest("/api/components"),
  ]);
  assert.equal(getCalls, 1, "Concurrent identical GETs must deduplicate to 1 fetch");
  assert.deepEqual(r1, { items: [{ id: "c1" }] });
  r1.items.push({ id: "mutated-local" });
  assert.equal(r2.items.length, 1, "Deduplicated callers must receive isolated clones");

  // 2. Transient TypeError network drop on GET retries once and succeeds
  let netAttempts = 0;
  globalThis.fetch = async () => {
    netAttempts += 1;
    if (netAttempts === 1) throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };
  const netRes = await apiRequest("/api/health");
  assert.equal(netAttempts, 2);
  assert.equal(netRes.ok, true);

  // 3. Non-idempotent POST never auto-retries and attaches X-Idempotency-Key
  let postAttempts = 0;
  let capturedIdemKey = "";
  globalThis.fetch = async (_url, init) => {
    postAttempts += 1;
    capturedIdemKey = String(init?.headers?.["X-Idempotency-Key"] || init?.headers?.["x-idempotency-key"] || "");
    return new Response(JSON.stringify({ detail: "Temporary error" }), { status: 503 });
  };
  await assert.rejects(
    () => apiRequest("/api/requests", { method: "POST", body: JSON.stringify({ quantity: 1 }) }),
    /Temporary error/,
  );
  assert.equal(postAttempts, 1, "POST mutation must never auto-retry");
  assert.ok(capturedIdemKey.length >= 16, "POST mutation must attach X-Idempotency-Key");

  // 3b. Different query parameters and different Authorization headers must NOT share in-flight GET dedupe
  let scopedGetCalls = 0;
  globalThis.fetch = async (url) => {
    scopedGetCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
    return new Response(JSON.stringify({ url: String(url), call: scopedGetCalls }), { status: 200 });
  };
  const [q1, q2] = await Promise.all([
    apiRequest("/api/components?page=1"),
    apiRequest("/api/components?page=2"),
  ]);
  assert.equal(scopedGetCalls, 2, "Different query params must not share GET dedupe");
  assert.notEqual(q1.url, q2.url);

  let authScopedCalls = 0;
  globalThis.fetch = async (_url, init) => {
    authScopedCalls += 1;
    await new Promise((r) => setTimeout(r, 15));
    const authVal = init?.headers?.authorization || init?.headers?.Authorization || "";
    return new Response(JSON.stringify({ auth: authVal }), { status: 200 });
  };
  const [u1, u2] = await Promise.all([
    apiRequest("/api/profiles", { headers: { Authorization: "Bearer user-a" } }),
    apiRequest("/api/profiles", { headers: { Authorization: "Bearer user-b" } }),
  ]);
  assert.equal(authScopedCalls, 2, "Different auth tokens must never share in-flight GET responses");
  assert.equal(u1.auth, "Bearer user-a");
  assert.equal(u2.auth, "Bearer user-b");

  // 4. Static checks: approveBorrowRequest no longer blocks on PDF generation & synchronous re-entry guards exist
  const mockEngineSrc = fs.readFileSync(path.join(__dirname, "services/mockEngine.ts"), "utf8");
  assert.equal(mockEngineSrc.includes("generateStudentReceiptPdf"), false);
  assert.equal(mockEngineSrc.includes("pdf_base64"), false);

  // Verify lazy PDF consumers remain intact (VerifyReceipt & PurchaseBillImport)
  const verifyReceiptSrc = fs.readFileSync(path.join(__dirname, "pages/VerifyReceipt.tsx"), "utf8");
  assert.match(verifyReceiptSrc, /generateStudentReceiptPdf/);

  for (const [rel, pattern] of [
    ["pages/faculty/PendingRequests.tsx", /if\s*\([^)]*isProcessing\)/],
    ["pages/student/CartPage.tsx", /if\s*\([^)]*isSubmitting\)/],
    ["pages/student/BrowseComponents.tsx", /if\s*\([^)]*isSubmitting\)/],
    ["pages/student/ReturnPortal.tsx", /if\s*\([^)]*isSubmitting\)/],
    ["pages/admin/UserManagement.tsx", /if\s*\([^)]*isSaving\)/],
    ["components/common/ReturnRequestsPanel.tsx", /if\s*\([^)]*isSubmitting\)/],
  ]) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    assert.match(src, pattern, `Missing synchronous re-entry guard in ${rel}`);
  }

  console.log("ALL API & BUTTON ACTION RELIABILITY TESTS PASSED (11/11)");
} finally {
  fs.rmSync(tmpMod, { force: true });
}

function pathToUrl(p) {
  return `file:///${p.replace(/\\/g, "/")}?t=${Date.now()}`;
}
