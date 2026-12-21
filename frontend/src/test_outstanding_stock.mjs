import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const bundle = await esbuild.build({
  stdin: {
    contents: `export * from "./utils/inventoryStats";`,
    resolveDir: __dirname,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
});

const tmpPath = path.join(__dirname, ".tmp_outstanding_stock.cjs");
fs.writeFileSync(tmpPath, bundle.outputFiles[0].text, "utf8");
let mod;
try {
  mod = require(tmpPath);
} finally {
  if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
}
const { calculateOutstandingStock } = mod;

// 1. Newly issued component increases Outstanding Stock by issued quantity
const issuedOnly = [
  {
    id: "r1",
    status: "approved",
    items: [
      { id: "i1", approved_qty: 4, returned_qty: 0, status: "approved" },
      { id: "i2", approved_qty: 2, returned_qty: 0, status: "approved" },
    ],
  },
];
assert.equal(calculateOutstandingStock(issuedOnly), 6);

// 2. Partial return reduces Outstanding Stock by accepted returned quantity
const partialReturn = [
  {
    id: "r1",
    status: "partially-returned",
    items: [
      { id: "i1", approved_qty: 4, returned_qty: 1, status: "partially-returned" },
      { id: "i2", approved_qty: 2, returned_qty: 2, status: "returned" },
    ],
  },
];
assert.equal(calculateOutstandingStock(partialReturn), 3);

// 3. Full return reduces Outstanding Stock to 0 for that issued quantity
const fullReturn = [
  {
    id: "r1",
    status: "returned",
    returned_at: "2026-12-21T12:00:00Z",
    items: [
      { id: "i1", approved_qty: 4, returned_qty: 4, status: "returned" },
      { id: "i2", approved_qty: 2, returned_qty: 2, status: "returned" },
    ],
  },
];
assert.equal(calculateOutstandingStock(fullReturn), 0);

// 4. Pending, rejected, and cancelled requests do NOT increase Outstanding Stock
const excluded = [
  { id: "rp", status: "pending", quantity: 5, items: [{ id: "ip", approved_qty: 0, returned_qty: 0, status: "pending" }] },
  { id: "rr", status: "rejected", quantity: 3, items: [{ id: "ir", approved_qty: 3, returned_qty: 0, status: "rejected" }] },
  { id: "rc", status: "cancelled", quantity: 2 },
  // Mixed multi-item request: one item approved (3), one item rejected (2)
  {
    id: "rm",
    status: "approved",
    items: [
      { id: "im1", approved_qty: 3, returned_qty: 0, status: "approved" },
      { id: "im2", approved_qty: 2, returned_qty: 0, status: "rejected" },
    ],
  },
];
assert.equal(calculateOutstandingStock(excluded), 3);

// 5. Faculty and Admin dashboards both display Outstanding Stock using stats.outstandingStock
const adminSrc = fs.readFileSync(path.join(__dirname, "pages", "admin", "AdminDashboard.tsx"), "utf8");
const facultySrc = fs.readFileSync(path.join(__dirname, "pages", "faculty", "FacultyDashboard.tsx"), "utf8");
assert.equal(adminSrc.includes("Borrowed Stock"), false, "AdminDashboard must not show Borrowed Stock card label");
assert.equal(adminSrc.includes('"Borrowed"'), false, "AdminDashboard donut chart must not show Borrowed");
assert.equal(facultySrc.includes("Borrowed Stock"), false, "FacultyDashboard must not show Borrowed Stock card label");
assert.ok(adminSrc.includes("Outstanding Stock") && adminSrc.includes("stats.outstandingStock"));
assert.ok(adminSrc.includes('"Outstanding"') && adminSrc.includes("stats.outstandingStock"));
assert.ok(facultySrc.includes("Outstanding Stock") && facultySrc.includes("stats.outstandingStock"));

// 6. Total 205, Outstanding 2 -> Available 203 reconciliation check
const prodSnapshotReqs = [
  { id: "r1", status: "returned", component_id: "c1", quantity: 1, returned_at: "2026-12-18T11:26:09Z" },
  { id: "r2", status: "return-pending", component_id: "c2", quantity: 1, items: [{ id: "ri1", component_id: "c2", approved_qty: 1, returned_qty: 0, status: "approved" }] },
  { id: "r3", status: "approved", component_id: "c3", quantity: 2, items: [{ id: "ri2", component_id: "c3", approved_qty: 0, returned_qty: 0, status: "rejected" }, { id: "ri3", component_id: "c4", approved_qty: 1, returned_qty: 0, status: "approved" }] },
];
const totalStock = 205;
const outstanding = calculateOutstandingStock(prodSnapshotReqs);
const available = Math.max(0, totalStock - outstanding);
assert.equal(outstanding, 2);
assert.equal(available, 203);

console.log("ALL OUTSTANDING STOCK TESTS PASSED");
