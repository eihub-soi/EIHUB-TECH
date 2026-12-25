import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ocrPath = path.join(__dirname, "utils", "purchaseOcr.ts");

const stubOcrDepsPlugin = {
  name: "stub-ocr-deps",
  setup(build) {
    build.onResolve({ filter: /^(tesseract\.js|pdfjs-dist)$/ }, (args) => ({
      path: args.path,
      namespace: "ns",
    }));
    build.onLoad({ filter: /.*/, namespace: "ns" }, () => ({
      contents: `export const createWorker = async () => ({}); export const GlobalWorkerOptions = {}; export const getDocument = () => ({});`,
      loader: "js",
    }));
  },
};

const bundled = await esbuild.build({
  entryPoints: [ocrPath],
  bundle: true,
  format: "esm",
  platform: "node",
  plugins: [stubOcrDepsPlugin],
  write: false,
});

const { parsePurchaseBillText } = await import(
  "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text, "utf8").toString("base64")
);

// 1. Multi-item invoice with borders, serial numbers, HSN codes, currency symbols, CGST + SGST
const multiInvoice = `
Robocraze Electronics Pvt Ltd
GSTIN: 29AABCR1234F1Z5
Tax Invoice No: INV-2026-0042
Invoice Date: 2026-12-20
Sl.No | Description | HSN | Qty | Unit | Rate | Amount
1 | Arduino Uno R3 | 8542 | 5 | pcs | ₹450.00 | ₹2250.00
2 | HC-SR04 Ultrasonic Sensor | 85423100 | 10 | nos | Rs. 85.00 | 850.00
Sub Total: ₹3,100.00
CGST 9%: 279.00
SGST 9%: 279.00
Grand Total: ₹3,658.00
`;
const r1 = parsePurchaseBillText(multiInvoice, 92);
assert.equal(r1.extraction_status, "completed");
assert.equal(r1.metadata.supplier_gst, "29AABCR1234F1Z5");
assert.equal(r1.metadata.invoice_number, "INV-2026-0042");
assert.equal(r1.line_items.length, 2);
assert.equal(r1.line_items[0].item_name, "Arduino Uno R3");
assert.equal(r1.line_items[0].hsn_code, "8542");
assert.equal(r1.line_items[0].quantity, 5);
assert.equal(r1.line_items[0].unit_price, 450);
assert.equal(r1.line_items[0].line_total, 2250);
assert.equal(r1.line_items[0].category, "Microcontrollers");
assert.equal(r1.line_items[1].item_name, "HC-SR04 Ultrasonic Sensor");
assert.equal(r1.line_items[1].hsn_code, "85423100");
assert.equal(r1.line_items[1].category, "Sensors");
assert.equal(r1.metadata.subtotal, 3100);
assert.equal(r1.metadata.calculated_grand_total, 3658);
assert.equal(r1.metadata.has_discrepancy, false);

// 2. Single-item invoice with IGST, missing HSN, and wrapped description
const singleWrapped = `
TechParts India
Invoice #: TP-991
Date: 15/12/2026
1. ESP32 DevKit V1  4  pcs  320.00  1280.00
WiFi + BLE Dual Core Module
IGST @18%: 230.40
Amount Payable: 1510.40
`;
const r2 = parsePurchaseBillText(singleWrapped, 88);
assert.equal(r2.extraction_status, "completed");
assert.equal(r2.line_items.length, 1);
assert.equal(r2.line_items[0].item_name, "ESP32 DevKit V1");
assert.equal(r2.line_items[0].hsn_code, "");
assert.equal(r2.line_items[0].description, "WiFi + BLE Dual Core Module");
assert.equal(r2.metadata.igst, 230.4);
assert.equal(r2.metadata.calculated_grand_total, 1510.4);
assert.equal(r2.metadata.has_discrepancy, false);

// 3. Discrepancy detection when printed total differs
const mismatchText = `
Vendor X
Invoice No: MIS-101
1. Jumper Wire Set 10 pcs 50.00 500.00
Grand Total: 650.00
`;
const r3 = parsePurchaseBillText(mismatchText, 85);
assert.equal(r3.metadata.has_discrepancy, true);
assert.equal(r3.metadata.discrepancy_amount, 150);

// 4. Low-confidence & no-items handling (must NOT fake calculated_grand_total)
const emptyText = `
Blurry scan...
Grand Total: 1200.00
`;
const r4 = parsePurchaseBillText(emptyText, 42);
assert.equal(r4.extraction_status, "completed_no_items");
assert.equal(r4.line_items.length, 0);
assert.equal(r4.metadata.calculated_grand_total, 0);
assert.ok(r4.metadata.uncertain_fields.includes("overall"));
assert.ok(r4.warnings.length >= 2);

// 5. Multi-page invoice, serial gap detection, unresolved row preservation, cess/other/round-off, and state GST conflict
const page1 = `
ABC Suppliers
GSTIN: 29AABCR1234F1Z5
Buyer GSTIN: 29XYZAB1234F1Z2
Invoice No: MP-2026-88
Sl.No Description Qty Rate Amount
1 Arduino Nano 2 250.00 500.00
3 Unreadable garbled line without numbers
`;
const page2 = `
Sl.No Description Qty Rate Amount
4 OLED Display 1 300.00 300.00
Freight: 50.00
Cess: 10.00
Round Off: 0.50
IGST: 144.00
Grand Total: 1004.50
`;
const r5 = parsePurchaseBillText(`${page1}\n${page2}`, 84, {
  totalPages: 2,
  failedPages: [],
  pageTexts: [page1, page2],
});
assert.equal(r5.coverage.total_pages, 2);
assert.equal(r5.coverage.pages_processed, 2);
assert.equal(r5.coverage.parsed_rows, 2);
assert.equal(r5.coverage.unresolved_rows, 1, "Unreadable table row must be preserved as unresolved");
assert.equal(r5.coverage.detected_table_rows, 3);
assert.equal(r5.coverage.missing_or_unaccounted_rows, 0);
assert.deepEqual(r5.coverage.serial_gaps, [2], "Serial number gap (1 -> 3) must be detected");
assert.equal(r5.reconciliation_status, "not_reconciled_unresolved_items");
const unresolvedRow = r5.line_items.find((it) => it.status === "⚠ UNRESOLVED");
assert.ok(unresolvedRow, "Unresolved row must have ⚠ UNRESOLVED status");
assert.equal(unresolvedRow.quantity, null, "Must NOT fabricate quantity = 1");
assert.equal(unresolvedRow.unit_price, null, "Must NOT fabricate unit_price = 0");
assert.equal(r5.metadata.cess, 10);
assert.equal(r5.metadata.other_charges, 50);
assert.equal(r5.metadata.round_off, 0.5);
assert.equal(r5.metadata.calculated_grand_total, 1004.5);
assert.ok(r5.metadata.discrepancies.some((d) => d.includes("same state code")), "Same-state IGST conflict must be flagged");

// 6. Footer / bank / terms text resembling item lines must NEVER become inventory items
const footerTrapInvoice = `
KITE Electronics
Invoice No: FT-2026-01
Sl.No Description Qty Rate Amount
1 STM32 BluePill 3 pcs 220.00 660.00
Sub Total: 660.00
Grand Total: 660.00
Previous Balance: 500.00
Received: 660.00
Balance: 500.00
Bank Details: HDFC Bank A/c 123456 500
Terms & Conditions: Warranty 12 months 100
Thanks for doing business with us 100
Authorised Signatory
`;
const r6 = parsePurchaseBillText(footerTrapInvoice, 94);
assert.equal(r6.line_items.length, 1, "Footer/bank/terms lines must never be extracted as inventory items");
assert.equal(r6.line_items[0].item_name, "STM32 BluePill");
assert.equal(r6.reconciliation_status, "reconciled");

// 7. Missing printed grand total must NEVER mark invoice as reconciled
const noTotalInvoice = `
KITE Electronics
Invoice No: NT-2026-02
Sl.No Description Qty Rate Amount
1 Relay Module 5 pcs 60.00 300.00
`;
const r7 = parsePurchaseBillText(noTotalInvoice, 91);
assert.equal(r7.reconciliation_status, "not_reconciled_missing_total");

console.log("ALL PURCHASE OCR PARSER & RECONCILIATION TESTS PASSED");
