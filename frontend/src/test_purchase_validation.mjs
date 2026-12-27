import assert from "node:assert/strict";
import {
  reconcileRerunOcrResults,
  validatePurchaseInvoiceState,
} from "./utils/purchaseValidation.ts";

// 1. Re-run OCR preserves manual corrections & flags conflicts without overwriting
const existingMeta = {
  supplier_name: "MAJESTRONICZ COIMBATORE",
  invoice_number: "5691",
  invoice_date: "19-01-2026",
  manual_fields: ["invoice_number"],
};
const existingItems = [
  {
    id: "p1-r1",
    serial_number: 1,
    item_name: "ESP32 WROOM - WIFI MODULE (30 PIN)",
    original_item_name: "1 ESP32 WROOM - WIFI MODULE (30 f",
    quantity: 2,
    unit: "pcs",
    unit_price: 375,
    total: 750,
    selected: true,
    manually_corrected: true,
    manual_fields: ["item_name", "quantity"],
    correction_log: [{ field: "quantity", original_value: 1, corrected_value: 2 }],
    matched_component_id: "comp_esp32",
  },
];
const freshMeta = {
  supplier_name: "MAJESTRONICZ COIMBATORE",
  invoice_number: "569I",
  invoice_date: "19-01-2026",
};
const freshItems = [
  {
    id: "p1-r1",
    serial_number: 1,
    item_name: "ESP32 WROOM - WIFI MODULE (30 PIN)",
    original_item_name: "1 ESP32 WROOM - WIFI MODULE (30 f",
    quantity: 1,
    unit: "pcs",
    unit_price: 375,
    total: 375,
    selected: true,
  },
  {
    id: "p1-r2",
    serial_number: 2,
    item_name: "4 PIN TACTILE PUSH BUTTON SWITCH",
    quantity: 3,
    unit: "pcs",
    unit_price: 3,
    total: 9,
    selected: true,
  },
];

const rerun = reconcileRerunOcrResults(existingMeta, existingItems, freshMeta, freshItems);
assert.equal(rerun.metadata.invoice_number, "5691", "Manual invoice_number must be preserved");
assert.equal(rerun.lineItems.length, 2, "Must preserve 1 item and detect 1 newly recovered row without duplicating");
assert.equal(rerun.lineItems[0].quantity, 2, "Manual quantity correction must not be overwritten");
assert.equal(rerun.lineItems[0].ocr_conflict, true, "Conflicting OCR quantity must be flagged");
assert.equal(rerun.diff.preservedManual, 1);
assert.equal(rerun.diff.newlyDetected, 1);
assert.equal(rerun.diff.conflicts, 1);

// 2. Complete field validation & overall status
const incomplete = validatePurchaseInvoiceState(
  { supplier_name: "", invoice_number: "5691", invoice_date: "" },
  [
    {
      id: "r1",
      item_name: "Resistor",
      quantity: 0,
      unit: "pcs",
      unit_price: 0.25,
      total: 0,
      selected: true,
    },
  ],
  { pagesProcessed: 2, tableRowsDetected: 1 },
);
assert.equal(incomplete.overall_status, "Incomplete Information");
assert.ok(incomplete.missing_required_fields.includes("Supplier / Vendor Name"));
assert.ok(incomplete.missing_required_fields.includes("Invoice Date"));
assert.ok(incomplete.invalid_values.some((v) => v.includes("Quantity must be > 0")));

const mismatch = validatePurchaseInvoiceState(
  { supplier_name: "MAJESTRONICZ COIMBATORE", invoice_number: "5691", invoice_date: "19-01-2026" },
  [
    {
      id: "r1",
      item_name: "Resistor",
      quantity: 8,
      unit: "pcs",
      unit_price: 0.25,
      total: 2,
      selected: true,
      matched_component_id: "comp_res",
      is_existing: true,
    },
  ],
  { pagesProcessed: 1, hasFinancialMismatch: true, printedGrandTotal: 43, calculatedGrandTotal: 2 },
);
assert.equal(mismatch.overall_status, "Financial Mismatch");
assert.equal(mismatch.exact_catalog_matches, 1);

const ready = validatePurchaseInvoiceState(
  { supplier_name: "MAJESTRONICZ COIMBATORE", invoice_number: "5691", invoice_date: "19-01-2026" },
  [
    {
      id: "r1",
      item_name: "Resistor",
      quantity: 8,
      unit: "pcs",
      unit_price: 0.25,
      total: 2,
      selected: true,
      matched_component_id: "comp_res",
      is_existing: true,
    },
  ],
  { pagesProcessed: 1, hasFinancialMismatch: false, printedGrandTotal: 2, calculatedGrandTotal: 2 },
);
assert.equal(ready.overall_status, "Ready for Confirmation");
assert.equal(ready.financial_reconciliation_status, "reconciled");

console.log("ALL PURCHASE RE-RUN OCR & VALIDATION SUMMARY TESTS PASSED");
