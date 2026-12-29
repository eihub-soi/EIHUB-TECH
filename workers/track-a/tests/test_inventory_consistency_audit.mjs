import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { formatInventoryAuditMarkdown, runInventoryConsistencyAudit } from "../src/inventory_audit.ts";

function setupDb() {
  const sqlite = new DatabaseSync(":memory:");
  for (const mig of [
    "../migrations/0001_track_a_local_schema.sql",
    "../migrations/0004_multi_item_requests_partial_returns.sql",
    "../migrations/0006_departments_and_academic_years.sql",
    "../migrations/0007_schema_parity_and_indexes.sql",
    "../migrations/0009_batch_management.sql",
    "../migrations/0010_email_logs_template_index.sql",
    "../migrations/0011_components_is_active.sql",
    "../migrations/0012_stock_entries_history.sql",
    "../migrations/0013_stock_entries_grouping.sql",
    "../migrations/0014_single_institution_cleanup.sql",
    "../migrations/0018_component_extended_fields.sql",
    "../migrations/0019_purchase_order_items.sql",
  ]) {
    sqlite.exec(fs.readFileSync(new URL(mig, import.meta.url), "utf8"));
  }
  return sqlite;
}

function createReadOnlyAppDb(sqlite) {
  let writeCount = 0;
  return {
    getWriteCount: () => writeCount,
    async all(sql, params = []) {
      return sqlite.prepare(sql).all(...params);
    },
    async first(sql, params = []) {
      const r = sqlite.prepare(sql).get(...params);
      return r === undefined ? null : r;
    },
    async getById(table, id) {
      const r = sqlite.prepare(`SELECT * FROM "${table}" WHERE id = ?`).get(id);
      return r === undefined ? null : r;
    },
    async run() {
      writeCount += 1;
      throw new Error("Audit must never call write/run!");
    },
  };
}

const now = "2026-12-29T00:00:00.000Z";

// 1. Clean inventory + boundary condition (allocated gap > borrowed due to unavailable/hold units is valid)
{
  const sqlite = setupDb();
  sqlite
    .prepare(
      `INSERT INTO components (id, name, category, total_stock, available_stock, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("comp-ok", "Arduino Uno", "Microcontrollers", 10, 5, now, now);

  sqlite
    .prepare(
      `INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("req-1", "stu-1", "comp-ok", 3, "approved", now, now);
  sqlite
    .prepare(
      `INSERT INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("ri-1", "req-1", "comp-ok", 3, 3, 0, "approved", now, now);

  sqlite
    .prepare(
      `INSERT INTO stock_transactions (id, component_id, transaction_type, quantity_delta, balance_before, balance_after, reference_type, reference_id, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("st-1", "comp-ok", "purchase", 10, 0, 10, "po", "PO-1", "adm-1", now);

  const appDb = createReadOnlyAppDb(sqlite);
  const report = await runInventoryConsistencyAudit(appDb);
  assert.equal(appDb.getWriteCount(), 0);
  assert.equal(report.read_only, true);
  assert.equal(report.reconciliation_status, "clean");
  assert.equal(report.summary.total_issues, 0);
  const md = formatInventoryAuditMarkdown(report);
  assert.match(md, /CLEAN/);
}

// 2. Comprehensive inconsistency detection across all 10 categories
{
  const sqlite = setupDb();
  const insComp = sqlite.prepare(
    `INSERT INTO components (id, name, category, total_stock, available_stock, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  // Negative total & available
  insComp.run("c-neg", "Neg Comp", "General", -2, -1, now, now);
  // Available > total
  insComp.run("c-gt", "Over Avail", "General", 5, 7, now, now);
  // Borrowed > allocated gap (total 10, available 9 -> gap 1, borrowed 4)
  insComp.run("c-borrow", "Borrowed Mismatch", "General", 10, 9, now, now);

  sqlite
    .prepare(
      `INSERT INTO requests (id, student_id, component_id, quantity, status, requested_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("req-b", "stu-1", "c-borrow", 4, "approved", now, now);
  sqlite
    .prepare(
      `INSERT INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("ri-b", "req-b", "c-borrow", 4, 4, 0, "approved", now, now);

  // Duplicate stock_transactions + stock movement mismatch (balance_after 99 != total_stock 10) + invalid component ref
  const insTx = sqlite.prepare(
    `INSERT INTO stock_transactions (id, component_id, transaction_type, quantity_delta, balance_before, balance_after, reference_type, reference_id, actor_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  insTx.run("st-dup-1", "c-borrow", "purchase", 10, 0, 99, "po", "PO-DUP", "adm-1", now);
  insTx.run("st-dup-2", "c-borrow", "purchase", 10, 0, 99, "po", "PO-DUP", "adm-1", now);
  insTx.run("st-missing-comp", "c-does-not-exist", "purchase", 1, 0, 1, "manual", "M-1", "adm-1", now);

  // Received PO with 0 items + PO item with qty <= 0 + orphaned PO item
  sqlite
    .prepare(
      `INSERT INTO purchase_orders (id, po_number, supplier_name, status, total_amount, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("po-empty", "PO-EMPTY", "Test Supplier", "received", 100, "adm-1", now, now);
  sqlite
    .prepare(
      `INSERT INTO purchase_order_items (id, purchase_order_id, po_number, component_id, component_name, quantity, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("poi-bad", "po-missing-parent", "PO-X", "c-gt", "Over Avail", 0, now, now);

  // Return item inconsistency + orphaned request_item + orphaned return_request_item
  sqlite
    .prepare(
      `INSERT INTO request_items (id, request_id, component_id, requested_qty, approved_qty, returned_qty, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("ri-orphan", "req-missing", "c-gt", 2, 2, 5, "approved", now, now);
  sqlite
    .prepare(
      `INSERT INTO return_request_items (id, return_request_id, request_item_id, component_id, return_qty, approved_qty, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run("rri-bad", "rr-missing", "ri-missing", "c-gt", 1, 3, now);

  const appDb = createReadOnlyAppDb(sqlite);
  const report = await runInventoryConsistencyAudit(appDb);
  assert.equal(appDb.getWriteCount(), 0);
  assert.equal(report.reconciliation_status, "issues_found");

  const cats = new Set(report.issues.map((i) => i.category));
  for (const expected of [
    "negative_total_stock",
    "negative_available_stock",
    "available_exceeds_total",
    "borrowed_qty_inconsistency",
    "duplicate_stock_transaction",
    "purchase_order_inconsistency",
    "return_item_inconsistency",
    "orphaned_record",
    "invalid_component_reference",
    "stock_movement_mismatch",
  ]) {
    assert.ok(cats.has(expected), `Missing expected audit category: ${expected}`);
  }

  const md = formatInventoryAuditMarkdown(report);
  assert.match(md, /ISSUES_FOUND/);
  assert.match(md, /borrowed_qty_inconsistency/);
}

console.log("ALL INVENTORY CONSISTENCY AUDIT TESTS PASSED");
