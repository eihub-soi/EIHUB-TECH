import assert from "node:assert/strict";
import { handleWorkflowRoute } from "../src/routes_workflows.ts";
import { AppDB } from "../src/db.ts";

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
      all: async () => ({ results: [] }),
      first: async () => null,
      run: async () => ({ meta: { changes: 0 } }),
    };
  },
  batch: async () => [],
};

const appDb = new AppDB(mockDb);
const adminUser = {
  id: "usr-admin-1",
  firebase_uid: "fb-admin-1",
  email: "admin@kgkite.ac.in",
  role: "admin",
  is_active: true,
  is_platform_admin: false,
};
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

const routes = [
  ["GET", "/api/system-settings"],
  ["GET", "/api/departments"],
  ["GET", "/api/academic-years"],
  ["GET", "/api/batches"],
  ["GET", "/api/categories"],
  ["GET", "/api/units"],
  ["GET", "/api/return-requests"],
];

for (const [method, path] of routes) {
  const req = new Request(`https://staging.example.com${path}`, { method });
  const res = await handleWorkflowRoute(path, method, req, adminUser, appDb, mockDb, {}, json);
  assert.ok(res instanceof Response, `Expected Response for ${method} ${path}, got null`);
  assert.equal(res.status, 200, `Expected 200 for ${method} ${path}, got ${res.status}`);
}

console.log(`ALL WORKER WORKFLOW ROUTE MATCH TESTS PASSED (${routes.length}/${routes.length})`);
