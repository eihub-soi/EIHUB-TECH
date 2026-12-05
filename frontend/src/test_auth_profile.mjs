import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const d1ClientPath = path.join(__dirname, "lib", "d1_client.ts");
const authContextPath = path.join(__dirname, "contexts", "AuthContext.tsx");
const userMgmtPath = path.join(__dirname, "pages", "admin", "UserManagement.tsx");

const d1ClientSrc = fs.readFileSync(d1ClientPath, "utf8");
const authContextSrc = fs.readFileSync(authContextPath, "utf8");
const userMgmtSrc = fs.readFileSync(userMgmtPath, "utf8");

// =========================================================================
// Section A: Static source assertions (no /api/query or generic SQL client)
// =========================================================================
assert.equal(d1ClientSrc.includes("/api/query"), false, "d1_client.ts must not reference /api/query");
assert.equal(d1ClientSrc.includes("D1QueryBuilder"), false, "D1QueryBuilder must be removed");
assert.equal(d1ClientSrc.includes("/api/auth/me"), true, "d1_client.ts must call /api/auth/me");
assert.equal(authContextSrc.includes("d1.from("), false, "AuthContext.tsx must not call d1.from()");
assert.equal(authContextSrc.includes("fetchCurrentUserProfile"), true, "AuthContext.tsx must use fetchCurrentUserProfile");
assert.equal(userMgmtSrc.includes("/api/admin/profiles"), true, "UserManagement.tsx must call /api/admin/profiles");
assert.equal(userMgmtSrc.includes("d1.from("), false, "UserManagement.tsx must not call d1.from()");
assert.equal(userMgmtSrc.includes("d1Client"), false, "UserManagement.tsx must not use d1Client");
console.log("Static source assertions passed (8/8).");

// =========================================================================
// Section B: Runtime tests executing the ACTUAL fetchCurrentUserProfile()
// compiled from src/lib/d1_client.ts via esbuild
// =========================================================================
const stubApiPlugin = {
  name: "stub-utils-api",
  setup(build) {
    build.onResolve({ filter: /^\.\.\/utils\/api$/ }, () => ({
      path: "stub-utils-api",
      namespace: "stub-ns",
    }));
    build.onLoad({ filter: /.*/, namespace: "stub-ns" }, () => ({
      contents: `
        export const getAuthHeaders = async () => ({ Authorization: "Bearer test-token" });
        export const buildApiUrl = (p) => "http://test.local" + p;
      `,
      loader: "js",
    }));
  },
};

const bundled = await esbuild.build({
  entryPoints: [d1ClientPath],
  bundle: true,
  format: "esm",
  platform: "browser",
  write: false,
  plugins: [stubApiPlugin],
});

const moduleCode = bundled.outputFiles[0].text;
const modUrl = "data:text/javascript;base64," + Buffer.from(moduleCode, "utf8").toString("base64");

let dispatchedEvents = [];
globalThis.window = {
  dispatchEvent(ev) {
    dispatchedEvents.push(ev.type || String(ev));
  },
  addEventListener() {},
  removeEventListener() {},
};
globalThis.Event = class Event {
  constructor(type) {
    this.type = type;
  }
};

const { fetchCurrentUserProfile } = await import(modUrl);

// 1. Active profile (200)
let requestedUrls = [];
let requestedMethods = [];
globalThis.fetch = async (url, opts) => {
  requestedUrls.push(url);
  requestedMethods.push(opts?.method);
  return {
    ok: true,
    status: 200,
    json: async () => ({ id: "u1", role: "student", is_active: true }),
  };
};
const okRes = await fetchCurrentUserProfile();
assert.equal(okRes.error, null);
assert.equal(okRes.data.id, "u1");
assert.deepEqual(requestedUrls, ["http://test.local/api/auth/me"]);
assert.deepEqual(requestedMethods, ["GET"]);

// 2. Expired session (401) -> dispatches ei_hub_auth_invalid
dispatchedEvents = [];
globalThis.fetch = async () => ({
  ok: false,
  status: 401,
  json: async () => ({ detail: "Session expired" }),
});
const unauthRes = await fetchCurrentUserProfile();
assert.equal(unauthRes.data, null);
assert.equal(unauthRes.error.status, 401);
assert.equal(unauthRes.error.message, "Session expired");
assert.deepEqual(dispatchedEvents, ["ei_hub_auth_invalid"]);

// 3. Inactive user (403)
globalThis.fetch = async () => ({
  ok: false,
  status: 403,
  json: async () => ({ detail: "Account is deactivated." }),
});
const inactiveRes = await fetchCurrentUserProfile();
assert.equal(inactiveRes.data, null);
assert.equal(inactiveRes.error.status, 403);
assert.equal(inactiveRes.error.message, "Account is deactivated.");

// 4. Missing profile (404)
globalThis.fetch = async () => ({
  ok: false,
  status: 404,
  json: async () => ({ detail: "Profile not found." }),
});
const missingRes = await fetchCurrentUserProfile();
assert.equal(missingRes.data, null);
assert.equal(missingRes.error.status, 404);

// 5. Network / API error
globalThis.fetch = async () => {
  throw new Error("Network failure");
};
const netErrRes = await fetchCurrentUserProfile();
assert.equal(netErrRes.data, null);
assert.equal(netErrRes.error.message, "Network failure");

console.log("Actual fetchCurrentUserProfile runtime tests passed (5/5 scenarios).");
