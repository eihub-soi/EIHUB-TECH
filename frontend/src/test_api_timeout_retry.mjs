import assert from "node:assert/strict";
import esbuild from "esbuild";

const bundled = await esbuild.build({
  entryPoints: ["src/utils/api.ts"],
  bundle: true,
  write: false,
  format: "esm",
  platform: "browser",
  define: {
    "import.meta.env.PROD": "false",
    "import.meta.env.MODE": '"test"',
    "import.meta.env.VITE_API_BASE_URL": '""',
    "import.meta.env.VITE_ENABLE_MOCK_ENGINE": '"false"',
  },
  plugins: [
    {
      name: "stub-fb",
      setup(build) {
        build.onResolve({ filter: /\.\.\/firebase\/client/ }, () => ({ path: "stub-fb", namespace: "stub" }));
        build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
          contents: "export const auth = { currentUser: null };",
          loader: "js",
        }));
      },
    },
  ],
});

const mod = await import(`data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`);
const { apiRequest } = mod;

const origFetch = globalThis.fetch;

// 1. GET recovers after a single transient AbortError timeout
let calls = 0;
globalThis.fetch = async () => {
  calls++;
  if (calls === 1) {
    const err = new Error("aborted");
    err.name = "AbortError";
    throw err;
  }
  return new Response(JSON.stringify({ items: [{ id: "req_1" }] }), { status: 200 });
};
const res1 = await apiRequest("/api/requests", { timeout: 500 });
assert.equal(calls, 2);
assert.equal(res1.items[0].id, "req_1");

// 2. POST does NOT retry on AbortError (prevents duplicate mutations)
let postCalls = 0;
globalThis.fetch = async () => {
  postCalls++;
  const err = new Error("aborted");
  err.name = "AbortError";
  throw err;
};
await assert.rejects(() => apiRequest("/api/requests/submit", { method: "POST", timeout: 500 }), /timed out after 500ms/);
assert.equal(postCalls, 1);

// 3. 401 does NOT loop infinitely
let authCalls = 0;
globalThis.fetch = async () => {
  authCalls++;
  return new Response(JSON.stringify({ detail: "Missing Bearer authorization token." }), { status: 401 });
};
await assert.rejects(() => apiRequest("/api/requests"), /Unauthorized/);
assert.equal(authCalls, 1);

// 4. GET HTTP 503 followed by HTTP 200
let s503Calls = 0;
globalThis.fetch = async () => {
  s503Calls++;
  if (s503Calls === 1) {
    return new Response(JSON.stringify({ detail: "Service Unavailable" }), { status: 503 });
  }
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
};
const res503 = await apiRequest("/api/requests", { timeout: 500 });
assert.equal(s503Calls, 2);
assert.equal(res503.ok, true);

// 5. GET HTTP 504 followed by HTTP 200
let s504Calls = 0;
globalThis.fetch = async () => {
  s504Calls++;
  if (s504Calls === 1) {
    return new Response(JSON.stringify({ detail: "Gateway Timeout" }), { status: 504 });
  }
  return new Response(JSON.stringify({ ok: "504-recovered" }), { status: 200 });
};
const res504 = await apiRequest("/api/requests", { timeout: 500 });
assert.equal(s504Calls, 2);
assert.equal(res504.ok, "504-recovered");

// 6. GET timeout on both attempts
let doubleTimeoutCalls = 0;
globalThis.fetch = async () => {
  doubleTimeoutCalls++;
  const err = new Error("aborted");
  err.name = "AbortError";
  throw err;
};
await assert.rejects(() => apiRequest("/api/requests", { timeout: 500 }), /timed out after 500ms/);
assert.equal(doubleTimeoutCalls, 2);

// 7. External AbortSignal cancellation does NOT retry
let extAbortCalls = 0;
const extController = new AbortController();
globalThis.fetch = async (_url, init) => {
  extAbortCalls++;
  extController.abort();
  assert.equal(init.signal.aborted, true);
  const err = new Error("user aborted");
  err.name = "AbortError";
  throw err;
};
await assert.rejects(() => apiRequest("/api/requests", { signal: extController.signal, timeout: 500 }), (e) => e.name === "AbortError");
assert.equal(extAbortCalls, 1);

// 8. POST HTTP 503 must NOT retry
let post503Calls = 0;
globalThis.fetch = async () => {
  post503Calls++;
  return new Response(JSON.stringify({ detail: "Service Unavailable" }), { status: 503 });
};
await assert.rejects(() => apiRequest("/api/requests/submit", { method: "POST", timeout: 500 }), /Service Unavailable/);
assert.equal(post503Calls, 1);

// 9. GET HTTP 503 on both attempts fails after 2 attempts
let double503Calls = 0;
globalThis.fetch = async () => {
  double503Calls++;
  return new Response(JSON.stringify({ detail: "Backend Overloaded" }), { status: 503 });
};
await assert.rejects(() => apiRequest("/api/requests", { timeout: 500 }), /Backend Overloaded/);
assert.equal(double503Calls, 2);

// 10. Timer cleanup after success and failure
const origSetTimeout = globalThis.setTimeout;
const origClearTimeout = globalThis.clearTimeout;
const activeTimeoutIds = new Set();
let clearedCount = 0;
globalThis.setTimeout = (fn, ms, ...args) => {
  const id = origSetTimeout(fn, ms, ...args);
  if (ms === 1234) activeTimeoutIds.add(id);
  return id;
};
globalThis.clearTimeout = (id) => {
  if (activeTimeoutIds.has(id)) {
    activeTimeoutIds.delete(id);
    clearedCount++;
  }
  return origClearTimeout(id);
};

globalThis.fetch = async () => new Response(JSON.stringify({ ok: true }), { status: 200 });
await apiRequest("/api/requests", { timeout: 1234 });
assert.equal(activeTimeoutIds.size, 0);
assert.equal(clearedCount, 1);

globalThis.fetch = async () => new Response(JSON.stringify({ detail: "Bad Gateway" }), { status: 502 });
await assert.rejects(() => apiRequest("/api/requests", { timeout: 1234 }), /Bad Gateway/);
assert.equal(activeTimeoutIds.size, 0);
assert.equal(clearedCount, 3); // 1 from success + 2 from both 502 GET attempts

globalThis.setTimeout = origSetTimeout;
globalThis.clearTimeout = origClearTimeout;
globalThis.fetch = origFetch;
console.log("ALL API TIMEOUT & RETRY TESTS PASSED (10/10)");
