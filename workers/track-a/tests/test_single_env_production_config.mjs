import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import middleware from "../../../middleware.ts";
import { verifyEdgeSignature } from "../src/db.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "../../..");

// 1. vercel.json targets Production Worker
const vercelProd = JSON.parse(fs.readFileSync(path.join(rootDir, "vercel.json"), "utf8"));
assert.equal(
  vercelProd.rewrites[0].destination,
  "https://eihub-track-a-worker-production.eihubsoi.workers.dev/api/:path*",
);

// 2. frontend/.env uses Production Firebase & disables mock engine
const prodEnv = fs.readFileSync(path.join(rootDir, "frontend/.env"), "utf8");
assert.match(prodEnv, /VITE_FIREBASE_PROJECT_ID=ei-hub-9a4a2/);
assert.match(prodEnv, /VITE_ENABLE_MOCK_ENGINE=false/);
assert.ok(!prodEnv.includes("eihub-track-a-staging"));

// 3. wrangler.production.jsonc binds Production D1, Production Firebase, and EDGE_REQUIRE_SIGNATURE=true
const prodWrangler = JSON.parse(
  fs.readFileSync(path.join(rootDir, "workers/track-a/wrangler.production.jsonc"), "utf8"),
);
assert.equal(prodWrangler.name, "eihub-track-a-worker-production");
assert.equal(prodWrangler.d1_databases[0].database_name, "ei-hub-soi");
assert.equal(prodWrangler.d1_databases[0].database_id, "ecf93e46-708d-44ca-885f-ffc169f0fce5");
assert.equal(prodWrangler.vars.FIREBASE_PROJECT_ID, "ei-hub-9a4a2");
assert.equal(prodWrangler.vars.EDGE_REQUIRE_SIGNATURE, "true");
assert.ok(prodWrangler.vars.ALLOWED_ORIGINS.includes("https://ei-hub.vercel.app"));

// 4. Obsolete staging config files are absent
assert.equal(fs.existsSync(path.join(rootDir, "vercel.staging.json")), false);
assert.equal(fs.existsSync(path.join(rootDir, "frontend/.env.staging.example")), false);
assert.equal(fs.existsSync(path.join(rootDir, "workers/track-a/wrangler.staging.jsonc")), false);

// 5. middleware.ts fails closed without EDGE_SIGNING_KEY and routes Production to Production Worker
const prevKey = process.env.EDGE_SIGNING_KEY;
const prevVercelEnv = process.env.VERCEL_ENV;
const prevBackend = process.env.WORKER_BACKEND_URL;
try {
  delete process.env.EDGE_SIGNING_KEY;
  process.env.VERCEL_ENV = "production";
  const r503 = await middleware(new Request("https://ei-hub.vercel.app/api/health"));
  assert.equal(r503.status, 503);

  process.env.EDGE_SIGNING_KEY = "single-env-test-signing-key-000000000000";
  delete process.env.WORKER_BACKEND_URL;
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (targetUrl, init) => {
      assert.equal(targetUrl, "https://eihub-track-a-worker-production.eihubsoi.workers.dev/api/health");
      const h = init?.headers;
      assert.ok(h instanceof Headers);
      assert.equal(h.get("x-edge-host"), "ei-hub.vercel.app");
      assert.ok((h.get("x-edge-signature") || "").length === 64);
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    };
    const r200 = await middleware(new Request("https://ei-hub.vercel.app/api/health", { headers: { host: "ei-hub.vercel.app" } }));
    assert.equal(r200.status, 200);

    process.env.VERCEL_ENV = "preview";
    process.env.WORKER_BACKEND_URL = "https://eihub-track-a-worker-production.eihubsoi.workers.dev";
    const rPreview503 = await middleware(new Request("https://ei-hub-git-preview-ei-hub.vercel.app/api/health"));
    assert.equal(rPreview503.status, 503);
    process.env.VERCEL_ENV = "production";
    delete process.env.WORKER_BACKEND_URL;
  } finally {
    globalThis.fetch = origFetch;
  }

  // 6. Worker verifyEdgeSignature rejects missing/invalid signatures
  await assert.rejects(
    () =>
      verifyEdgeSignature(
        new Request("https://eihub-track-a-worker-production.eihubsoi.workers.dev/api/health"),
        { EDGE_SIGNING_KEY: "single-env-test-signing-key-000000000000", EDGE_REQUIRE_SIGNATURE: "true" },
        { prepare: () => ({ bind: () => ({ run: async () => ({ meta: { changes: 1 } }) }) }) },
      ),
    (err) => err?.status === 403 && err?.message === "Missing edge signature.",
  );

  // 7. Built frontend bundle contains no signing secrets or staging references
  const distAssetsDir = path.join(rootDir, "frontend/dist/assets");
  if (fs.existsSync(distAssetsDir)) {
    for (const file of fs.readdirSync(distAssetsDir)) {
      if (!file.endsWith(".js")) continue;
      const js = fs.readFileSync(path.join(distAssetsDir, file), "utf8");
      assert.ok(!js.includes("EDGE_SIGNING_KEY"), `Secret leaked in ${file}`);
      assert.ok(!js.includes("eihub-track-a-staging"), `Staging Firebase leaked in ${file}`);
      assert.ok(!js.includes("eihub-track-a-worker-staging"), `Staging Worker leaked in ${file}`);
    }
  }

  console.log("PASS: Single-environment Production consistency & security checks passed (7/7).");
} finally {
  if (prevKey === undefined) delete process.env.EDGE_SIGNING_KEY;
  else process.env.EDGE_SIGNING_KEY = prevKey;
  if (prevVercelEnv === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = prevVercelEnv;
  if (prevBackend === undefined) delete process.env.WORKER_BACKEND_URL;
  else process.env.WORKER_BACKEND_URL = prevBackend;
}
