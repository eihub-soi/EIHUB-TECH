import assert from "node:assert/strict";
import { handleWorkflowRoute } from "../src/routes_workflows.ts";
import { TenantScopedDB } from "../src/tenant.ts";

const mockDb = {
  prepare() {
    return {
      bind() {
        return {
          all: async () => ({ results: [] }),
          first: async () => null,
          run: async () => ({ meta: { changes: 0 } }),
        };
      },
    };
  },
  batch: async () => [],
};

const tenantCtx = { tenantId: "tenant_kgisl_eihub", slug: "kgisl", source: "default" };
const tdb = new TenantScopedDB(tenantCtx.tenantId, mockDb);
const adminUser = {
  id: "usr-admin-1",
  firebase_uid: "fb-admin-1",
  email: "admin@kgkite.ac.in",
  role: "admin",
  tenant_id: "tenant_kgisl_eihub",
  is_active: true,
  is_platform_admin: false,
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

for (const [method, path] of [
  ["GET", "/api/system-settings"],
  ["GET", "/api/departments"],
  ["GET", "/api/academic-years"],
  ["GET", "/api/return-requests"],
]) {
  const req = new Request(`https://staging.example.com${path}`, { method });
  const res = await handleWorkflowRoute(path, method, req, adminUser, tenantCtx, tdb, mockDb, {}, json);
  assert.ok(res instanceof Response, `Expected Response for ${method} ${path}, got null`);
  assert.equal(res.status, 200, `Expected 200 for ${method} ${path}, got ${res.status}`);
}

console.log("ALL WORKER WORKFLOW ROUTE MATCH TESTS PASSED (4/4)");
