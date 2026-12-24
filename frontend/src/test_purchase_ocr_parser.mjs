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

console.log("ALL PURCHASE OCR PARSER & RECONCILIATION TESTS PASSED");
