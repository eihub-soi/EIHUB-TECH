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

const { parsePurchaseBillText, runInvoicePipeline } = await (async () => {
  const mod = await import(
    "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text, "utf8").toString("base64")
  );
  return mod;
})();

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

// 8. Real-world OCR noise from Indian invoice (misread ₹ as $/£/%/X, Pcs as Pes, amount in words)
const realOcrNoise = `
Supplier Electronics
Invoice No: RO-2026-01
Sl.No Description Qty Unit Rate Amount
2 NRF 24101 MODULE WITH ANTENNA 2 Pcs $199.00 X   
4 ESP32 WROOM - WIFI MODULE 1 Pes £375.00 £   
5 PIR MOTION SENSOR 1 Pcs 79.00 $   
6 SENSOR MODULE 1 Pes $150.00 %   
10 RGB LED (4 TERMINAL) 3 Pcs %5.00 %   
One Thousand Six Hundred Seventy Six Rupees only Total
`;
const r8 = parsePurchaseBillText(realOcrNoise, 78);
assert.equal(r8.line_items.length, 5, "All 5 noisy OCR rows must parse without 'Rupees only Total' leaking in");
assert.equal(r8.line_items.some((it) => /rupees only/i.test(it.item_name)), false);
// Qty > 1 with ambiguous single price must NOT divide blindly; must be marked UNRESOLVED
assert.equal(r8.line_items[0].quantity, 2);
assert.equal(r8.line_items[0].unit_price, null, "Must NOT derive 99.50 by dividing 199/2 without Rate/Amount column disambiguation");
assert.equal(r8.line_items[0].status, "⚠ UNRESOLVED");
// Qty == 1 is unambiguous
assert.equal(r8.line_items[1].unit_price, 375);
assert.equal(r8.line_items[2].unit_price, 79);
assert.equal(r8.line_items[3].unit_price, 150);
// Qty == 3 with ambiguous single price must be marked UNRESOLVED
assert.equal(r8.line_items[4].quantity, 3);
assert.equal(r8.line_items[4].unit_price, null, "Must NOT derive 1.67 by dividing 5/3");
assert.equal(r8.line_items[4].status, "⚠ UNRESOLVED");
assert.equal(r8.reconciliation_status, "not_reconciled_unresolved_items");

// 9. Spatial column disambiguation: single price aligned under Rate vs Amount header anchor
const spatialRatePage = {
  pageNumber: 1,
  width: 800,
  height: 1100,
  confidence: 95,
  lines: [
    {
      page: 1,
      rowIndex: 1,
      text: "Description Qty Unit Rate Amount",
      bbox: { x0: 20, y0: 100, x1: 750, y1: 115, pageWidth: 800, pageHeight: 1100 },
      words: [
        { text: "Description", x0: 20, y0: 100, x1: 150, y1: 115, confidence: 95 },
        { text: "Qty", x0: 300, y0: 100, x1: 340, y1: 115, confidence: 95 },
        { text: "Unit", x0: 370, y0: 100, x1: 410, y1: 115, confidence: 95 },
        { text: "Rate", x0: 460, y0: 100, x1: 510, y1: 115, confidence: 95 },
        { text: "Amount", x0: 620, y0: 100, x1: 700, y1: 115, confidence: 95 },
      ],
    },
    {
      page: 1,
      rowIndex: 2,
      text: "NRF 24101 MODULE 2 Pcs 199.00",
      bbox: { x0: 20, y0: 130, x1: 510, y1: 145, pageWidth: 800, pageHeight: 1100 },
      words: [
        { text: "NRF", x0: 20, y0: 130, x1: 60, y1: 145, confidence: 95 },
        { text: "24101", x0: 65, y0: 130, x1: 110, y1: 145, confidence: 95 },
        { text: "MODULE", x0: 115, y0: 130, x1: 180, y1: 145, confidence: 95 },
        { text: "2", x0: 310, y0: 130, x1: 325, y1: 145, confidence: 95 },
        { text: "Pcs", x0: 375, y0: 130, x1: 405, y1: 145, confidence: 95 },
        { text: "199.00", x0: 462, y0: 130, x1: 508, y1: 145, confidence: 95 },
      ],
    },
    {
      page: 1,
      rowIndex: 3,
      text: "Grand Total: 398.00",
      bbox: { x0: 20, y0: 200, x1: 700, y1: 215, pageWidth: 800, pageHeight: 1100 },
      words: [
        { text: "Grand", x0: 20, y0: 200, x1: 70, y1: 215, confidence: 95 },
        { text: "Total:", x0: 75, y0: 200, x1: 130, y1: 215, confidence: 95 },
        { text: "398.00", x0: 625, y0: 200, x1: 690, y1: 215, confidence: 95 },
      ],
    },
  ],
};
const r9 = runInvoicePipeline([spatialRatePage]);
assert.equal(r9.line_items.length, 1);
assert.equal(r9.line_items[0].quantity, 2);
assert.equal(r9.line_items[0].unit_price, 199, "Token aligned under Rate column must be interpreted as unit_price=199");
assert.equal(r9.line_items[0].line_total, 398);
assert.equal(r9.reconciliation_status, "reconciled");

// 10. Unit variations (PCS, Pce, Pieces, Pes) and no-space trailing % / X punctuation noise
const unitAndNoiseInvoice = `
Supplier Electronics
Invoice No: UN-2026-01
Sl.No Description Qty Unit Rate Amount
1 NRF 24101 MODULE WITH ANTENNA 2 Pcs 199.00X   
2 SENSOR MODULE 1 Pes 150.00%   
3 RGB LED (4 TERMINAL) 3 PCS 5.00%   
4 BREADBOARD 830 POINT 2 Pce 65.00 130.00
5 JUMPER WIRE SET 4 Pieces 25.00 100.00
`;
const r10 = parsePurchaseBillText(unitAndNoiseInvoice, 82);
assert.equal(r10.line_items.length, 5);
assert.equal(r10.line_items[0].quantity, 2);
assert.equal(r10.line_items[0].unit, "pcs");
assert.equal(r10.line_items[0].unit_price, null);
assert.equal(r10.line_items[1].quantity, 1);
assert.equal(r10.line_items[1].unit, "pcs");
assert.equal(r10.line_items[1].unit_price, 150);
assert.equal(r10.line_items[2].quantity, 3);
assert.equal(r10.line_items[2].unit, "pcs");
assert.equal(r10.line_items[2].unit_price, null);
assert.equal(r10.line_items[3].quantity, 2);
assert.equal(r10.line_items[3].unit, "pcs");
assert.equal(r10.line_items[3].unit_price, 65);
assert.equal(r10.line_items[4].quantity, 4);
assert.equal(r10.line_items[4].unit, "pcs");
assert.equal(r10.line_items[4].unit_price, 25);

// 11. Descriptions split across multiple OCR lines + rows with missing qty/price
const wrappedAndMissingInvoice = `
Supplier Electronics
Invoice No: WM-2026-01
Sl.No Description Qty Unit Rate Amount
4 ESP32 WROOM - WIFI
MODULE (30 PINS) 1 Pce 375.00
8 PIN TACTILE PUSH BUTTON
`;
const r11 = parsePurchaseBillText(wrappedAndMissingInvoice, 80);
assert.equal(r11.line_items.length, 2, "Wrapped numbered item should reconstruct into 1 row; missing row stays unresolved");
assert.match(r11.line_items[0].item_name, /ESP32 WROOM - WIFI MODULE \(30 PINS\)/i);
assert.equal(r11.line_items[0].quantity, 1);
assert.equal(r11.line_items[0].unit_price, 375);
assert.match(r11.line_items[1].item_name, /PIN TACTILE PUSH BUTTON/i);
assert.equal(r11.line_items[1].quantity, null);
assert.equal(r11.line_items[1].unit_price, null);
assert.equal(r11.line_items[1].classification, "UNRESOLVED_ITEM");
assert.equal(r11.reconciliation_status, "not_reconciled_unresolved_items");

// 12. Exact failing invoice rows (Rows 2, 4, 7, 9) + frontend mapping & /verify payload
const exactFailingInvoice = `
Supplier Electronics
Invoice No: EF-2026-01
Sl.No Description Qty Unit Rate Amount
2 NRF 24101 MODULE WITH ANTENNA 2 Pcs 199.00 X   
4 ESP32 WROOM - WIFI MODULE (30 f   
7 PIN TACTILE PUSH BUTTON   
9 RGB LED (4 TERMINAL) 3 Pcs 5.00 % 15.00 Total   
`;
const r12 = parsePurchaseBillText(exactFailingInvoice, 79);
assert.equal(r12.line_items.length, 4, "All 4 rows must be extracted");

// Row 2: qty=2, unit='pcs', unit_price=null (ambiguous Rate vs Amount)
assert.equal(r12.line_items[0].item_name, "NRF 24101 MODULE WITH ANTENNA");
assert.equal(r12.line_items[0].quantity, 2);
assert.equal(r12.line_items[0].unit, "pcs");
assert.equal(r12.line_items[0].unit_price, null);
assert.equal(r12.line_items[0].classification, "UNRESOLVED_ITEM");

// Row 4: unreadable qty/price -> null, UNRESOLVED_ITEM
assert.match(r12.line_items[1].item_name, /ESP32 WROOM - WIFI MODULE \(30 f/i);
assert.equal(r12.line_items[1].quantity, null);
assert.equal(r12.line_items[1].unit_price, null);
assert.equal(r12.line_items[1].classification, "UNRESOLVED_ITEM");

// Row 7: missing qty/price -> null, UNRESOLVED_ITEM
assert.match(r12.line_items[2].item_name, /PIN TACTILE PUSH BUTTON/i);
assert.equal(r12.line_items[2].quantity, null);
assert.equal(r12.line_items[2].unit_price, null);
assert.equal(r12.line_items[2].classification, "UNRESOLVED_ITEM");

// Row 9: qty=3, unit='pcs', unit_price=5, line_total=15 (3 * 5 = 15)
assert.equal(r12.line_items[3].item_name, "RGB LED (4 TERMINAL)");
assert.equal(r12.line_items[3].quantity, 3);
assert.equal(r12.line_items[3].unit, "pcs");
assert.equal(r12.line_items[3].unit_price, 5);
assert.equal(r12.line_items[3].line_total, 15);
assert.equal(r12.line_items[3].classification, "VALID_ITEM");

// Spatial contradiction check: if Rate & Amount columns contradict 5.00=Rate, 15.00=Amount, mark unresolved
const contradictedRow9Page = {
  pageNumber: 1,
  width: 800,
  height: 1100,
  confidence: 90,
  lines: [
    {
      page: 1,
      rowIndex: 1,
      text: "Description Qty Unit Rate Amount",
      bbox: { x0: 20, y0: 100, x1: 750, y1: 115, pageWidth: 800, pageHeight: 1100 },
      words: [
        { text: "Description", x0: 20, y0: 100, x1: 150, y1: 115, confidence: 90 },
        { text: "Qty", x0: 300, y0: 100, x1: 340, y1: 115, confidence: 90 },
        { text: "Unit", x0: 370, y0: 100, x1: 410, y1: 115, confidence: 90 },
        { text: "Rate", x0: 620, y0: 100, x1: 690, y1: 115, confidence: 90 },
        { text: "Amount", x0: 460, y0: 100, x1: 520, y1: 115, confidence: 90 },
      ],
    },
    {
      page: 1,
      rowIndex: 2,
      text: "9 RGB LED (4 TERMINAL) 3 Pcs 5.00 % 15.00 Total",
      bbox: { x0: 20, y0: 130, x1: 700, y1: 145, pageWidth: 800, pageHeight: 1100 },
      words: [
        { text: "9", x0: 20, y0: 130, x1: 30, y1: 145, confidence: 90 },
        { text: "RGB", x0: 35, y0: 130, x1: 70, y1: 145, confidence: 90 },
        { text: "LED", x0: 75, y0: 130, x1: 110, y1: 145, confidence: 90 },
        { text: "(4", x0: 115, y0: 130, x1: 135, y1: 145, confidence: 90 },
        { text: "TERMINAL)", x0: 140, y0: 130, x1: 220, y1: 145, confidence: 90 },
        { text: "3", x0: 310, y0: 130, x1: 325, y1: 145, confidence: 90 },
        { text: "Pcs", x0: 375, y0: 130, x1: 405, y1: 145, confidence: 90 },
        { text: "5.00", x0: 465, y0: 130, x1: 505, y1: 145, confidence: 90 },
        { text: "%", x0: 510, y0: 130, x1: 520, y1: 145, confidence: 90 },
        { text: "15.00", x0: 630, y0: 130, x1: 680, y1: 145, confidence: 90 },
        { text: "Total", x0: 685, y0: 130, x1: 720, y1: 145, confidence: 90 },
      ],
    },
  ],
};
const r12Contradicted = runInvoicePipeline([contradictedRow9Page]);
assert.equal(r12Contradicted.line_items[0].quantity, 3);
assert.equal(r12Contradicted.line_items[0].unit_price, null, "Contradictory Rate/Amount columns must mark unit_price unresolved");

// Simulate PurchaseBillImport.tsx mapping & /verify payload
const mappedVerifyPayload = r12.line_items.map((item) => {
  const q = item.quantity === null || item.quantity === undefined ? null : Number(item.quantity);
  const rate = item.unit_price === null || item.unit_price === undefined ? null : Number(item.unit_price);
  const total = q !== null && rate !== null ? Math.round((q * rate + Number.EPSILON) * 100) / 100 : 0;
  return {
    id: item.id,
    item_name: item.item_name,
    original_item_name: item.original_item_name,
    quantity: q,
    unit: item.unit || "pcs",
    unit_price: rate,
    total,
    status: item.status,
  };
});
assert.equal(mappedVerifyPayload[0].quantity, 2);
assert.equal(mappedVerifyPayload[0].unit_price, null);
assert.equal(mappedVerifyPayload[1].quantity, null);
assert.equal(mappedVerifyPayload[2].quantity, null);
assert.equal(mappedVerifyPayload[3].quantity, 3);
assert.equal(mappedVerifyPayload[3].unit_price, 5);
assert.equal(mappedVerifyPayload[3].total, 15);
console.log("ROW_TRACE_2_4_7_9:", JSON.stringify(mappedVerifyPayload));

// 13. Row 5 (ESP32 WROOM (30 f)) & Row 9 (PIN TACTILE PUSH BUTTON) + 2x-scale wrapped row recovery
const espAndPushButtonInvoice = `
Supplier Electronics
Invoice No: EP-2026-01
Sl.No Description Qty Unit Rate Amount
5 ESP32 WROOM - WIFI MODULE (30 f)
9 PIN TACTILE PUSH BUTTON
10 RGB LED (4 TERMINAL) 3 Pcs 5.00 15.00
`;
const r13 = parsePurchaseBillText(espAndPushButtonInvoice, 75);
assert.equal(r13.line_items.length, 3, "Must keep Row 5, Row 9, and Row 10 separate");
assert.equal(r13.line_items[0].quantity, null);
assert.equal(r13.line_items[0].unit_price, null);
assert.equal(r13.line_items[0].classification, "UNRESOLVED_ITEM");
assert.match(r13.line_items[1].item_name, /PIN TACTILE PUSH BUTTON/i);
assert.equal(r13.line_items[1].quantity, null, "Row 9 must NEVER borrow Row 10's quantity");
assert.equal(r13.line_items[1].unit_price, null, "Row 9 must NEVER borrow Row 10's price");
assert.equal(r13.line_items[1].classification, "UNRESOLVED_ITEM");
assert.equal(r13.line_items[2].quantity, 3);
assert.equal(r13.line_items[2].unit_price, 5);
assert.equal(r13.line_items[2].line_total, 15);
console.log("ROW_TRACE_5_9:", JSON.stringify(r13.line_items.slice(0, 2).map((it) => ({
  id: it.id,
  item_name: it.item_name,
  original_item_name: it.original_item_name,
  quantity: it.quantity,
  unit_price: it.unit_price,
  status: it.status,
}))));

// 2x-scale (2200px height, dy = 35px) wrapped ESP32 row recovery
const wrappedEspPage = {
  pageNumber: 1,
  width: 1600,
  height: 2200,
  confidence: 88,
  lines: [
    {
      page: 1,
      rowIndex: 1,
      text: "Description Qty Unit Rate Amount",
      bbox: { x0: 40, y0: 200, x1: 1500, y1: 230, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "Description", x0: 40, y0: 200, x1: 300, y1: 230, confidence: 88 },
        { text: "Qty", x0: 600, y0: 200, x1: 680, y1: 230, confidence: 88 },
        { text: "Unit", x0: 740, y0: 200, x1: 820, y1: 230, confidence: 88 },
        { text: "Rate", x0: 920, y0: 200, x1: 1020, y1: 230, confidence: 88 },
        { text: "Amount", x0: 1240, y0: 200, x1: 1400, y1: 230, confidence: 88 },
      ],
    },
    {
      page: 1,
      rowIndex: 2,
      text: "5 ESP32 WROOM - WIFI MODULE (30",
      bbox: { x0: 40, y0: 260, x1: 560, y1: 290, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "5", x0: 40, y0: 260, x1: 60, y1: 290, confidence: 88 },
        { text: "ESP32", x0: 70, y0: 260, x1: 160, y1: 290, confidence: 88 },
        { text: "WROOM", x0: 170, y0: 260, x1: 280, y1: 290, confidence: 88 },
        { text: "-", x0: 290, y0: 260, x1: 305, y1: 290, confidence: 88 },
        { text: "WIFI", x0: 315, y0: 260, x1: 380, y1: 290, confidence: 88 },
        { text: "MODULE", x0: 390, y0: 260, x1: 500, y1: 290, confidence: 88 },
        { text: "(30", x0: 510, y0: 260, x1: 560, y1: 290, confidence: 88 },
      ],
    },
    {
      page: 1,
      rowIndex: 3,
      text: "PINS) 1 Pcs 375.00 375.00",
      bbox: { x0: 70, y0: 325, x1: 1380, y1: 355, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "PINS)", x0: 70, y0: 325, x1: 140, y1: 355, confidence: 88 },
        { text: "1", x0: 620, y0: 325, x1: 640, y1: 355, confidence: 88 },
        { text: "Pcs", x0: 750, y0: 325, x1: 810, y1: 355, confidence: 88 },
        { text: "375.00", x0: 930, y0: 325, x1: 1015, y1: 355, confidence: 88 },
        { text: "375.00", x0: 1250, y0: 325, x1: 1380, y1: 355, confidence: 88 },
      ],
    },
  ],
};
const r13Wrapped = runInvoicePipeline([wrappedEspPage]);
assert.equal(r13Wrapped.line_items.length, 1);
assert.match(r13Wrapped.line_items[0].item_name, /ESP32 WROOM - WIFI MODULE \(30 PINS\)/i);
assert.equal(r13Wrapped.line_items[0].quantity, 1);
assert.equal(r13Wrapped.line_items[0].unit_price, 375);
assert.equal(r13Wrapped.line_items[0].line_total, 375);

// 14. Actual Supplier Invoice Page 1 Ground Truth: Row 5 (ESP32 WROOM 30 PIN) & Row 9 (4 PIN TACTILE PUSH BUTTON SWITCH)
const actualInvoicePage1 = {
  pageNumber: 1,
  width: 1600,
  height: 2200,
  confidence: 92,
  lines: [
    {
      page: 1,
      rowIndex: 1,
      text: "Sl.No Description Qty Unit Price/Unit Amount",
      bbox: { x0: 40, y0: 200, x1: 1500, y1: 230, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "Sl.No", x0: 40, y0: 200, x1: 90, y1: 230, confidence: 92 },
        { text: "Description", x0: 110, y0: 200, x1: 400, y1: 230, confidence: 92 },
        { text: "Qty", x0: 620, y0: 200, x1: 680, y1: 230, confidence: 92 },
        { text: "Unit", x0: 740, y0: 200, x1: 820, y1: 230, confidence: 92 },
        { text: "Price/Unit", x0: 920, y0: 200, x1: 1080, y1: 230, confidence: 92 },
        { text: "Amount", x0: 1240, y0: 200, x1: 1400, y1: 230, confidence: 92 },
      ],
    },
    // Row 5 wrapped across 3 lines (title ending with '30', 'PIN)', numeric columns)
    {
      page: 1,
      rowIndex: 2,
      text: "5 ESP32 WROOM - WIFI MODULE (30",
      bbox: { x0: 40, y0: 260, x1: 540, y1: 290, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "5", x0: 40, y0: 260, x1: 60, y1: 290, confidence: 92 },
        { text: "ESP32", x0: 110, y0: 260, x1: 200, y1: 290, confidence: 92 },
        { text: "WROOM", x0: 210, y0: 260, x1: 310, y1: 290, confidence: 92 },
        { text: "-", x0: 320, y0: 260, x1: 335, y1: 290, confidence: 92 },
        { text: "WIFI", x0: 345, y0: 260, x1: 410, y1: 290, confidence: 92 },
        { text: "MODULE", x0: 420, y0: 260, x1: 500, y1: 290, confidence: 92 },
        { text: "(30", x0: 505, y0: 260, x1: 540, y1: 290, confidence: 92 },
      ],
    },
    {
      page: 1,
      rowIndex: 3,
      text: "PIN)",
      bbox: { x0: 110, y0: 300, x1: 170, y1: 330, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "PIN)", x0: 110, y0: 300, x1: 170, y1: 330, confidence: 92 },
      ],
    },
    {
      page: 1,
      rowIndex: 4,
      text: "1 Pcs 375.00 375.00",
      bbox: { x0: 630, y0: 310, x1: 1380, y1: 340, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "1", x0: 630, y0: 310, x1: 655, y1: 340, confidence: 92 },
        { text: "Pcs", x0: 750, y0: 310, x1: 810, y1: 340, confidence: 92 },
        { text: "375.00", x0: 940, y0: 310, x1: 1040, y1: 340, confidence: 92 },
        { text: "375.00", x0: 1260, y0: 310, x1: 1380, y1: 340, confidence: 92 },
      ],
    },
    // Row 9 wrapped: '9 4 PIN TACTILE PUSH BUTTON' + 'SWITCH' + '3 Pcs 3.00 9.00'
    {
      page: 1,
      rowIndex: 5,
      text: "9 4 PIN TACTILE PUSH BUTTON",
      bbox: { x0: 40, y0: 400, x1: 520, y1: 430, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "9", x0: 40, y0: 400, x1: 60, y1: 430, confidence: 92 },
        { text: "4", x0: 110, y0: 400, x1: 125, y1: 430, confidence: 92 },
        { text: "PIN", x0: 135, y0: 400, x1: 185, y1: 430, confidence: 92 },
        { text: "TACTILE", x0: 195, y0: 400, x1: 310, y1: 430, confidence: 92 },
        { text: "PUSH", x0: 320, y0: 400, x1: 400, y1: 430, confidence: 92 },
        { text: "BUTTON", x0: 410, y0: 400, x1: 520, y1: 430, confidence: 92 },
      ],
    },
    {
      page: 1,
      rowIndex: 6,
      text: "SWITCH",
      bbox: { x0: 110, y0: 440, x1: 220, y1: 470, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "SWITCH", x0: 110, y0: 440, x1: 220, y1: 470, confidence: 92 },
      ],
    },
    {
      page: 1,
      rowIndex: 7,
      text: "3 Pcs 3.00 9.00",
      bbox: { x0: 630, y0: 450, x1: 1380, y1: 480, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "3", x0: 630, y0: 450, x1: 655, y1: 480, confidence: 92 },
        { text: "Pcs", x0: 750, y0: 450, x1: 810, y1: 480, confidence: 92 },
        { text: "3.00", x0: 940, y0: 450, x1: 1020, y1: 480, confidence: 92 },
        { text: "9.00", x0: 1260, y0: 450, x1: 1340, y1: 480, confidence: 92 },
      ],
    },
    // Row 10 immediately below must NOT merge into Row 9
    {
      page: 1,
      rowIndex: 8,
      text: "10 RGB LED (4 TERMINAL) 3 Pcs 5.00 15.00",
      bbox: { x0: 40, y0: 510, x1: 1380, y1: 540, pageWidth: 1600, pageHeight: 2200 },
      words: [
        { text: "10", x0: 40, y0: 510, x1: 70, y1: 540, confidence: 92 },
        { text: "RGB", x0: 110, y0: 510, x1: 170, y1: 540, confidence: 92 },
        { text: "LED", x0: 180, y0: 510, x1: 230, y1: 540, confidence: 92 },
        { text: "(4", x0: 240, y0: 510, x1: 270, y1: 540, confidence: 92 },
        { text: "TERMINAL)", x0: 280, y0: 510, x1: 420, y1: 540, confidence: 92 },
        { text: "3", x0: 630, y0: 510, x1: 655, y1: 540, confidence: 92 },
        { text: "Pcs", x0: 750, y0: 510, x1: 810, y1: 540, confidence: 92 },
        { text: "5.00", x0: 940, y0: 510, x1: 1020, y1: 540, confidence: 92 },
        { text: "15.00", x0: 1260, y0: 510, x1: 1360, y1: 540, confidence: 92 },
      ],
    },
  ],
};

const r14 = runInvoicePipeline([actualInvoicePage1]);
assert.equal(r14.line_items.length, 3, "Must extract Row 5, Row 9, and Row 10 separately");
// Row 5 assertions
assert.equal(r14.line_items[0].serial_number, 5);
assert.match(r14.line_items[0].item_name, /ESP32 WROOM - WIFI MODULE \(30 PIN\)/i);
assert.equal(r14.line_items[0].quantity, 1);
assert.equal(r14.line_items[0].unit, "pcs");
assert.equal(r14.line_items[0].unit_price, 375);
assert.equal(r14.line_items[0].line_total, 375);
assert.equal(r14.line_items[0].classification, "VALID_ITEM");
// Row 9 assertions
assert.equal(r14.line_items[1].serial_number, 9);
assert.match(r14.line_items[1].item_name, /4 PIN TACTILE PUSH BUTTON SWITCH/i);
assert.equal(r14.line_items[1].quantity, 3);
assert.equal(r14.line_items[1].unit, "pcs");
assert.equal(r14.line_items[1].unit_price, 3);
assert.equal(r14.line_items[1].line_total, 9);
assert.equal(r14.line_items[1].classification, "VALID_ITEM");
// Row 10 assertions (not merged)
assert.equal(r14.line_items[2].serial_number, 10);
assert.equal(r14.line_items[2].quantity, 3);
assert.equal(r14.line_items[2].unit_price, 5);
assert.equal(r14.line_items[2].line_total, 15);

// Also verify '4 PIN TACTILE PUSH BUTTON SWITCH 3 Pcs 3.00 9.00' without serial '9' keeps '4 PIN' intact
const noSerialRow9 = parsePurchaseBillText("Sl.No Description Qty Unit Rate Amount\n4 PIN TACTILE PUSH BUTTON SWITCH 3 Pcs 3.00 9.00", 90);
assert.equal(noSerialRow9.line_items[0].item_name, "4 PIN TACTILE PUSH BUTTON SWITCH");
assert.equal(noSerialRow9.line_items[0].quantity, 3);
assert.equal(noSerialRow9.line_items[0].unit_price, 3);
assert.equal(noSerialRow9.line_items[0].line_total, 9);

console.log("ACTUAL_INVOICE_ROW_5_9:", JSON.stringify(r14.line_items.slice(0, 2).map((it) => ({
  id: it.id,
  serial_number: it.serial_number,
  item_name: it.item_name,
  quantity: it.quantity,
  unit: it.unit,
  unit_price: it.unit_price,
  line_total: it.line_total,
  status: it.status,
}))));

// 15. Non-GST invoice must default tax_rate=0, cgst=0, sgst=0, igst=0, gst_tax=0, grand_total=taxable
const nonGstInvoice = `
KITE Electronics
Invoice No: NG-2026-01
Sl.No Description Qty Unit Rate Amount
1 Arduino Uno R3 2 Pcs 450.00 900.00
2 Jumper Wires 5 Pcs 20.00 100.00
Sub Total: 1000.00
Grand Total: 1000.00
`;
const r15 = parsePurchaseBillText(nonGstInvoice, 94);
assert.equal(r15.line_items.length, 2);
assert.equal(r15.line_items[0].tax_rate, 0);
assert.equal(r15.line_items[1].tax_rate, 0);
assert.equal(r15.metadata.cgst, 0);
assert.equal(r15.metadata.sgst, 0);
assert.equal(r15.metadata.igst, 0);
assert.equal(r15.metadata.gst_tax, 0);
assert.equal(r15.metadata.calculated_grand_total, 1000);
assert.equal(r15.reconciliation_status, "reconciled");

// 16. Six GST & Tax Verification Scenarios
// Test 1: Without GST (₹1,000, 0% -> tax ₹0, total ₹1,000)
const t1 = parsePurchaseBillText("KITE\nInvoice No: T-01\nSl.No Description Qty Unit Rate Amount\n1 Sensor Kit 1 Pcs 1000.00 1000.00\nGrand Total: 1000.00", 95);
assert.equal(t1.metadata.taxable_amount, 1000);
assert.equal(t1.metadata.gst_tax, 0);
assert.equal(t1.metadata.calculated_grand_total, 1000);
assert.equal(t1.reconciliation_status, "reconciled");

// Test 2: 18% GST (₹1,000, 18% -> tax ₹180, total ₹1,180)
const t2 = parsePurchaseBillText("KITE\nInvoice No: T-02\nSl.No Description Qty Unit Rate Amount\n1 Sensor Kit 1 Pcs 1000.00 1000.00\nSub Total: 1000.00\nCGST 9%: 90.00\nSGST 9%: 90.00\nGrand Total: 1180.00", 95);
assert.equal(t2.metadata.taxable_amount, 1000);
assert.equal(t2.metadata.cgst, 90);
assert.equal(t2.metadata.sgst, 90);
assert.equal(t2.metadata.gst_tax, 180);
assert.equal(t2.metadata.calculated_grand_total, 1180);
assert.equal(t2.reconciliation_status, "reconciled");

// Test 3: 5% GST (₹1,000, 5% -> tax ₹50, total ₹1,050)
const t3 = parsePurchaseBillText("KITE\nInvoice No: T-03\nSl.No Description Qty Unit Rate Amount\n1 Sensor Kit 1 Pcs 1000.00 1000.00\nSub Total: 1000.00\nIGST 5%: 50.00\nGrand Total: 1050.00", 95);
assert.equal(t3.metadata.taxable_amount, 1000);
assert.equal(t3.metadata.igst, 50);
assert.equal(t3.metadata.gst_tax, 50);
assert.equal(t3.metadata.calculated_grand_total, 1050);
assert.equal(t3.reconciliation_status, "reconciled");

// Test 4: Mixed taxable (₹1,000 @ 18%) and non-taxable (₹500 @ 0%) -> tax ₹180, total ₹1,680
const t4 = parsePurchaseBillText("KITE\nInvoice No: T-04\nSl.No Description Qty Unit Rate Tax Amount\n1 Item A 1 Pcs 1000.00 18% 1000.00\n2 Item B 1 Pcs 500.00 0% 500.00\nSub Total: 1500.00\nGrand Total: 1680.00", 95);
assert.equal(t4.line_items[0].tax_rate, 18);
assert.equal(t4.line_items[0].gst_amount, 180);
assert.equal(t4.line_items[1].tax_rate, 0);
assert.equal(t4.line_items[1].gst_amount, 0);
assert.equal(t4.metadata.taxable_amount, 1500);
assert.equal(t4.metadata.gst_tax, 180);
assert.equal(t4.metadata.calculated_grand_total, 1680);
assert.equal(t4.reconciliation_status, "reconciled");

// Test 5: Discount with GST (₹1,000, 10% discount -> ₹900 taxable, 18% GST -> ₹162 tax, ₹1,062 total)
const t5 = parsePurchaseBillText("KITE\nInvoice No: T-05\nSl.No Description Qty Unit Rate Disc Tax Amount\n1 Item D 1 Pcs 1000.00 10% 18% 900.00\nSub Total: 900.00\nCGST 9%: 81.00\nSGST 9%: 81.00\nGrand Total: 1062.00", 95);
assert.equal(t5.line_items[0].discount, 10);
assert.equal(t5.line_items[0].taxable_value, 900);
assert.equal(t5.line_items[0].gst_amount, 162);
assert.equal(t5.metadata.taxable_amount, 900);
assert.equal(t5.metadata.gst_tax, 162);
assert.equal(t5.metadata.calculated_grand_total, 1062);
assert.equal(t5.reconciliation_status, "reconciled");

// Test 6: Missing/unreadable tax information must NOT silently classify as 0%
const t6 = parsePurchaseBillText("KITE\nInvoice No: T-06\nSl.No Description Qty Unit Rate Amount\n1 Sensor Kit 1 Pcs 1000.00 1000.00\nSub Total: 1000.00\nCGST @ __% : ____\nSGST @ __% : ____\nGrand Total: 1000.00", 85);
assert.equal(t6.metadata.has_discrepancy, true);
assert.ok(t6.metadata.uncertain_fields.includes("tax"));
assert.equal(t6.reconciliation_status, "not_reconciled_mismatch");

console.log("GST_6_SCENARIOS:", JSON.stringify({
  t1: { taxable: t1.metadata.taxable_amount, tax: t1.metadata.gst_tax, total: t1.metadata.calculated_grand_total, status: t1.reconciliation_status },
  t2: { taxable: t2.metadata.taxable_amount, tax: t2.metadata.gst_tax, total: t2.metadata.calculated_grand_total, status: t2.reconciliation_status },
  t3: { taxable: t3.metadata.taxable_amount, tax: t3.metadata.gst_tax, total: t3.metadata.calculated_grand_total, status: t3.reconciliation_status },
  t4: { taxable: t4.metadata.taxable_amount, tax: t4.metadata.gst_tax, total: t4.metadata.calculated_grand_total, status: t4.reconciliation_status },
  t5: { taxable: t5.metadata.taxable_amount, tax: t5.metadata.gst_tax, total: t5.metadata.calculated_grand_total, status: t5.reconciliation_status },
  t6: { has_discrepancy: t6.metadata.has_discrepancy, uncertain: t6.metadata.uncertain_fields, status: t6.reconciliation_status },
}));

// 17. 3-page invoice with continued table (no repeated header on Page 2, Carried Forward) + 105-item completeness
const p1Lines = [
  "KITE Electronics",
  "Invoice No: MP-2026-105",
  "Sl.No Description Qty Unit Rate Amount",
];
for (let i = 1; i <= 35; i++) {
  p1Lines.push(`${i} Component Item ${i} 1 Pcs 10.00 10.00`);
}
p1Lines.push("Carried Forward: 350.00");

const p2Lines = [
  "Brought Forward: 350.00",
  // Intentionally NO repeated table header on Page 2, and first row is unresolved to verify continuation!
  "36 ESP32 WROOM - WIFI MODULE (30 f",
];
for (let i = 37; i <= 70; i++) {
  p2Lines.push(`${i} Component Item ${i} 1 Pcs 10.00 10.00`);
}

const p3Lines = [
  "Sl.No Description Qty Unit Rate Amount",
];
for (let i = 71; i <= 105; i++) {
  p3Lines.push(`${i} Component Item ${i} 1 Pcs 10.00 10.00`);
}
p3Lines.push("Sub Total: 1040.00");
p3Lines.push("Grand Total: 1040.00");

const r17 = parsePurchaseBillText("", 90, { pageTexts: [p1Lines.join("\n"), p2Lines.join("\n"), p3Lines.join("\n")] });
assert.equal(r17.coverage.total_pages, 3);
assert.equal(r17.coverage.pages_processed, 3);
assert.equal(r17.line_items.length, 105, "All 105 items across 3 pages must be extracted without truncation");
assert.equal(r17.line_items[0].serial_number, 1);
assert.equal(r17.line_items[35].serial_number, 36, "Unresolved row at start of Page 2 without header must not be dropped");
assert.equal(r17.line_items[35].classification, "UNRESOLVED_ITEM");
assert.equal(r17.line_items[104].serial_number, 105, "Final item #105 must be extracted");
assert.equal(r17.coverage.serial_gaps.length, 0, "Zero serial gaps across 1..105");
assert.equal(r17.coverage.missing_or_unaccounted_rows, 0);
console.log("MULTIPAGE_105_TRACE:", JSON.stringify({
  pages: r17.coverage.total_pages,
  detected: r17.coverage.detected_table_rows,
  displayed: r17.line_items.length,
  valid: r17.coverage.valid_items,
  unresolved: r17.coverage.unresolved_rows,
  firstSerial: r17.line_items[0].serial_number,
  lastSerial: r17.line_items[104].serial_number,
  serialGaps: r17.coverage.serial_gaps,
}));

// 18. Readable 105-item 3-page invoice with Row #36 split across Page 1 -> Page 2 boundary + 10-page check
const p1Full = ["KITE Electronics", "Invoice No: MP-FULL-105", "Sl.No Description Qty Unit Rate Amount"];
for (let i = 1; i <= 35; i++) p1Full.push(`${i} Component Item ${i} 1 Pcs 10.00 10.00`);
p1Full.push("36 ESP32 WROOM - WIFI MODULE (30");

const p2Full = ["PIN) 1 Pcs 375.00 375.00"];
for (let i = 37; i <= 70; i++) p2Full.push(`${i} Component Item ${i} 1 Pcs 10.00 10.00`);

const p3Full = ["Sl.No Description Qty Unit Rate Amount"];
for (let i = 71; i <= 105; i++) p3Full.push(`${i} Component Item ${i} 1 Pcs 10.00 10.00`);
p3Full.push("Sub Total: 1415.00");
p3Full.push("Grand Total: 1415.00");

const r18 = parsePurchaseBillText("", 95, { pageTexts: [p1Full.join("\n"), p2Full.join("\n"), p3Full.join("\n")] });
assert.equal(r18.line_items.length, 105);
assert.equal(r18.coverage.valid_items, 105);
assert.equal(r18.coverage.unresolved_rows, 0);
assert.match(r18.line_items[35].item_name, /ESP32 WROOM - WIFI MODULE \(30 PIN\)/i);
assert.equal(r18.line_items[35].quantity, 1);
assert.equal(r18.line_items[35].unit_price, 375);
assert.equal(r18.line_items[35].line_total, 375);
assert.equal(r18.metadata.calculated_grand_total, 1415);
assert.equal(r18.reconciliation_status, "reconciled");

// 10-page PDF simulation (100 items, 10 items/page)
const tenPages = Array.from({ length: 10 }, (_, p) => {
  const lines = p === 0 ? ["KITE Electronics", "Invoice No: MP-10P", "Sl.No Description Qty Unit Rate Amount"] : ["Sl.No Description Qty Unit Rate Amount"];
  for (let j = 1; j <= 10; j++) {
    const idx = p * 10 + j;
    lines.push(`${idx} Item ${idx} 1 Pcs 10.00 10.00`);
  }
  if (p === 9) lines.push("Grand Total: 1000.00");
  return lines.join("\n");
});
const r18Ten = parsePurchaseBillText("", 95, { pageTexts: tenPages });
assert.equal(r18Ten.coverage.total_pages, 10);
assert.equal(r18Ten.line_items.length, 100);
assert.equal(r18Ten.reconciliation_status, "reconciled");

// Test 19: Missing printed total, printed total mismatch, other charges + round-off, and failedPages handling
const r19MissingTotal = parsePurchaseBillText(
  "Supplier Co\nInvoice No: INV-19A\nSl.No  Description  Qty  Unit  Rate  Amount\n1  ESP32 DevKit  2  Pcs  350.00  700.00\n",
  92,
);
assert.equal(r19MissingTotal.reconciliation_status, "not_reconciled_missing_total");

const r19Mismatch = parsePurchaseBillText(
  "Supplier Co\nInvoice No: INV-19B\nSl.No  Description  Qty  Unit  Rate  Amount\n1  ESP32 DevKit  2  Pcs  350.00  700.00\nGrand Total: 999.00\n",
  92,
);
assert.equal(r19Mismatch.reconciliation_status, "not_reconciled_mismatch");

const r19Charges = parsePurchaseBillText(
  "Supplier Co\nInvoice No: INV-19C\nSl.No  Description  Qty  Unit  Rate  Amount\n1  ESP32 DevKit  2  Pcs  350.20  700.40\nShipping Charges: 50.00\nRound Off: -0.40\nGrand Total: 750.00\n",
  92,
);
assert.equal(r19Charges.metadata.other_charges, 50);
assert.equal(r19Charges.metadata.round_off, -0.4);
assert.equal(r19Charges.metadata.calculated_grand_total, 750);
assert.equal(r19Charges.reconciliation_status, "reconciled");

const r19FailedPage = runInvoicePipeline(
  [
    {
      pageNumber: 1,
      width: 1000,
      height: 1400,
      source: "native_pdf",
      confidence: 95,
      lines: [
        "Supplier Co",
        "Invoice No: INV-19D",
        "Sl.No Description Qty Rate Amount",
        "1 Jumper Wires 5 20.00 100.00",
        "Grand Total: 100.00",
      ].map((text, idx) => ({
        text,
        confidence: 95,
        bbox: { x0: 40, y0: 40 + idx * 30, x1: 800, y1: 60 + idx * 30 },
        words: text.split(/\s+/).map((w, wi) => ({
          text: w,
          confidence: 95,
          bbox: { x0: 40 + wi * 90, y0: 40 + idx * 30, x1: 40 + wi * 90 + 70, y1: 60 + idx * 30 },
        })),
      })),
    },
    {
      pageNumber: 2,
      width: 1000,
      height: 1400,
      source: "tesseract_ocr",
      confidence: 0,
      failed: true,
      lines: [],
    },
  ],
);
assert.equal(r19FailedPage.coverage.pages_processed, 1);
assert.deepEqual(r19FailedPage.coverage.failed_pages, [2]);
assert.equal(r19FailedPage.reconciliation_status, "not_reconciled_unresolved_items");
assert.ok(r19FailedPage.warnings.some((w) => /Page\(s\) 2 failed OCR/i.test(w)));

// Test 20: Spatial MajestrionicZ-style wrapped description + vertically centered numeric columns + Total 54 exclusion
const mkWord = (text, x0, y0, w = 60, h = 16) => ({
  text,
  x0,
  y0,
  x1: x0 + w,
  y1: y0 + h,
  confidence: 95,
});
const mkLine = (rowIndex, words, y0) => ({
  page: 1,
  rowIndex,
  text: words.map((w) => w.text).join(" "),
  words,
  bbox: {
    x0: Math.min(...words.map((w) => w.x0)),
    y0,
    x1: Math.max(...words.map((w) => w.x1)),
    y1: y0 + 16,
    pageWidth: 1240,
    pageHeight: 1754,
  },
});
const r20Majestronicz = runInvoicePipeline([
  {
    pageNumber: 1,
    width: 1240,
    height: 1754,
    confidence: 92,
    lines: [
      mkLine(1, [mkWord("MAJESTRONICZ", 45, 100), mkWord("COIMBATORE", 200, 100)], 100),
      mkLine(2, [mkWord("Invoice", 850, 140), mkWord("No:", 920, 140), mkWord("MZCBE26-27/3598", 960, 140)], 140),
      mkLine(3, [
        mkWord("#", 55, 200, 15),
        mkWord("Item", 100, 200, 45),
        mkWord("name", 150, 200, 50),
        mkWord("Quantity", 700, 200, 70),
        mkWord("Unit", 795, 200, 40),
        mkWord("Price/", 900, 200, 55),
        mkWord("Amount", 1060, 200, 70),
      ], 200),
      // Row 1: 12V - 2AMP - ADAPTER
      mkLine(4, [mkWord("1", 55, 250, 15), mkWord("12V", 100, 250, 40), mkWord("-", 145, 250, 10), mkWord("2AMP", 160, 250, 55), mkWord("-", 220, 250, 10), mkWord("ADAPTER", 235, 250, 85), mkWord("1", 705, 250, 15), mkWord("Pcs", 795, 250, 35), mkWord("149.00", 910, 250, 60), mkWord("149.00", 1065, 250, 60)], 250),
      // Row 5: Line 1 has numeric columns, Line 2 has wrapped "PIN)" in description column
      mkLine(5, [mkWord("5", 55, 300, 15), mkWord("ESP32", 100, 300, 65), mkWord("WROOM", 170, 300, 75), mkWord("-", 250, 300, 10), mkWord("WIFI", 265, 300, 45), mkWord("MODULE", 315, 300, 75), mkWord("(30", 395, 300, 30), mkWord("1", 705, 310, 15), mkWord("Pcs", 795, 310, 35), mkWord("375.00", 910, 310, 60), mkWord("375.00", 1065, 310, 60)], 300),
      mkLine(6, [mkWord("PIN)", 100, 328, 40)], 328),
      // Row 8: 18650 - 1 CELL HOLDER BIG
      mkLine(7, [mkWord("8", 55, 380, 15), mkWord("18650", 100, 380, 55), mkWord("-", 160, 380, 10), mkWord("1", 175, 380, 15), mkWord("CELL", 195, 380, 50), mkWord("HOLDER", 250, 380, 75), mkWord("BIG", 330, 380, 35), mkWord("1", 705, 380, 15), mkWord("Pcs", 795, 380, 35), mkWord("16.00", 910, 380, 55), mkWord("16.00", 1065, 380, 55)], 380),
      // Row 9: Line 1 description, Line 2 vertically centered numeric columns, Line 3 wrapped "SWITCH"
      mkLine(8, [mkWord("9", 55, 430, 15), mkWord("4", 100, 430, 15), mkWord("PIN", 120, 430, 35), mkWord("TACTILE", 160, 430, 75), mkWord("PUSH", 240, 430, 55), mkWord("BUTTON", 300, 430, 75)], 430),
      mkLine(9, [mkWord("3", 705, 444, 15), mkWord("Pcs", 795, 444, 35), mkWord("3.00", 910, 444, 45), mkWord("9.00", 1065, 444, 45)], 444),
      mkLine(10, [mkWord("SWITCH", 100, 458, 70)], 458),
      // Summary Total row must NOT become an unresolved item
      mkLine(11, [mkWord("Total", 100, 500, 50), mkWord("54", 705, 500, 25), mkWord("549.00", 1065, 500, 60)], 500),
      mkLine(12, [mkWord("Grand", 900, 550, 55), mkWord("Total:", 960, 550, 55), mkWord("549.00", 1065, 550, 60)], 550),
    ],
  },
]);
assert.equal(r20Majestronicz.line_items.length, 4, "Total 54 row must be excluded; 4 items expected");
assert.equal(r20Majestronicz.line_items[0].serial_number, 1);
assert.equal(r20Majestronicz.line_items[0].item_name, "12V - 2AMP - ADAPTER");
assert.equal(r20Majestronicz.line_items[1].serial_number, 5);
assert.equal(r20Majestronicz.line_items[1].item_name, "ESP32 WROOM - WIFI MODULE (30 PIN)");
assert.equal(r20Majestronicz.line_items[1].quantity, 1);
assert.equal(r20Majestronicz.line_items[1].unit_price, 375);
assert.equal(r20Majestronicz.line_items[2].serial_number, 8);
assert.equal(r20Majestronicz.line_items[2].item_name, "18650 - 1 CELL HOLDER BIG");
assert.equal(r20Majestronicz.line_items[3].serial_number, 9);
assert.equal(r20Majestronicz.line_items[3].item_name, "4 PIN TACTILE PUSH BUTTON SWITCH");
assert.equal(r20Majestronicz.line_items[3].quantity, 3);
assert.equal(r20Majestronicz.line_items[3].unit_price, 3);
assert.equal(r20Majestronicz.coverage.valid_items, 4);
assert.equal(r20Majestronicz.coverage.unresolved_rows, 0);
assert.equal(r20Majestronicz.metadata.calculated_grand_total, 549);

// Test 21: 3-line description (numeric on line 2 + line 3 continuation), cross-page continuation, tax-inclusive, and CGST+SGST+Freight=5292
const threeLineInvoice = `
Supplier Tech Pvt Ltd
Invoice No: INV-3LINE-21
Sl.No  Description  Qty  Rate  Amount
1  ESP32 Development Board
Wi-Fi + Bluetooth, 38 Pin  10  350.00  3500.00
With USB Cable
2  ESP32 DevKit V1 (30 Pin)  2  300.00  600.00
3  ESP32 DevKit V1 (38 Pin)  2  350.00  700.00
Grand Total: 4800.00
`;
const r21ThreeLine = parsePurchaseBillText(threeLineInvoice, 92);
assert.equal(r21ThreeLine.line_items.length, 3, "3-line item + 2 similar items must produce 3 distinct items");
assert.match(r21ThreeLine.line_items[0].item_name, /ESP32 Development Board Wi-Fi \+ Bluetooth, 38 Pin/i);
assert.match(`${r21ThreeLine.line_items[0].item_name} ${r21ThreeLine.line_items[0].description}`, /With USB Cable/i);
assert.equal(r21ThreeLine.line_items[0].quantity, 10);
assert.equal(r21ThreeLine.line_items[0].unit_price, 350);
assert.equal(r21ThreeLine.line_items[0].line_total, 3500);
assert.equal(r21ThreeLine.reconciliation_status, "reconciled");

// Cross-page 2-page continuation after numeric row on Page 1
const r21CrossPage = runInvoicePipeline([
  {
    pageNumber: 1,
    width: 1000,
    height: 1400,
    confidence: 95,
    lines: [
      mkLine(1, [mkWord("Supplier", 40, 40), mkWord("Co", 140, 40)], 40),
      mkLine(2, [mkWord("Sl.No", 40, 90), mkWord("Description", 110, 90), mkWord("Qty", 600, 90), mkWord("Rate", 720, 90), mkWord("Amount", 850, 90)], 90),
      mkLine(3, [mkWord("1", 40, 140), mkWord("ESP32", 110, 140), mkWord("Board", 190, 140), mkWord("10", 600, 140), mkWord("350.00", 720, 140), mkWord("3500.00", 850, 140)], 140),
    ],
  },
  {
    pageNumber: 2,
    width: 1000,
    height: 1400,
    confidence: 95,
    lines: [
      mkLine(1, [mkWord("Sl.No", 40, 90), mkWord("Description", 110, 90), mkWord("Qty", 600, 90), mkWord("Rate", 720, 90), mkWord("Amount", 850, 90)], 90),
      mkLine(2, [mkWord("With", 110, 140), mkWord("USB", 170, 140), mkWord("Cable", 230, 140)], 140),
      mkLine(3, [mkWord("Grand", 700, 220), mkWord("Total:", 770, 220), mkWord("3500.00", 850, 220)], 220),
    ],
  },
]);
assert.equal(r21CrossPage.line_items.length, 1);
assert.match(r21CrossPage.line_items[0].item_name, /ESP32 Board With USB Cable/i);
assert.equal(r21CrossPage.reconciliation_status, "reconciled");

// Tax-inclusive invoice (₹1,180 inclusive of 18% GST -> taxable ₹1,000, GST ₹180, total ₹1,180)
const r21Inclusive = parsePurchaseBillText(
  "Supplier Co\nInvoice No: INV-INCL-1\nPrices are Inclusive of all taxes\nSl.No Description Qty Rate Amount\n1 Sensor Kit 1 1180.00 1180.00\nCGST @ 9%: 90.00\nSGST @ 9%: 90.00\nGrand Total: 1180.00\n",
  94,
);
assert.equal(r21Inclusive.metadata.tax_inclusive, true);
assert.equal(r21Inclusive.metadata.taxable_amount, 1000);
assert.equal(r21Inclusive.metadata.gst_tax, 180);
assert.equal(r21Inclusive.metadata.calculated_grand_total, 1180);
assert.equal(r21Inclusive.reconciliation_status, "reconciled");

// Prompt example: 10×350 + 5×200 (4500) - Discount 100 = 4400 + CGST 396 + SGST 396 + Freight 100 = 5292
const r21PromptExample = parsePurchaseBillText(
  "Supplier Co\nInvoice No: INV-EX-5292\nSl.No Description Qty Rate Amount\n1 ESP32 Board 10 350.00 3500.00\n2 Sensor Pack 5 200.00 1000.00\nOverall Discount: 100.00\nCGST: 396.00\nSGST: 396.00\nFreight: 100.00\nGrand Total: 5292.00\n",
  95,
);
assert.equal(r21PromptExample.metadata.gross_subtotal, 4500);
assert.equal(r21PromptExample.metadata.total_discount, 100);
assert.equal(r21PromptExample.metadata.freight_charges, 100);
assert.equal(r21PromptExample.metadata.calculated_grand_total, 5292);
assert.equal(r21PromptExample.reconciliation_status, "reconciled");

// Test 22: Contextual OCR '₹'->'2', O->0/I->1 in numeric cols, cancelling item math errors, and per-field confidence
const r22OcrNorm = parsePurchaseBillText(
  "Supplier Tech\nInvoice No: INV-OCR-22\nSl.No Description Qty Unit Rate Amount\n1 ESP32 WROOM 2 Pcs 2375.00 750.00\n2 Sensor 5 Pcs 200.00 1000.00\n3 ESP32 Board I0 Pcs 35O.00 3500.00\nGrand Total: 5250.00\n",
  90,
);
assert.equal(r22OcrNorm.line_items.length, 3);
assert.equal(r22OcrNorm.line_items[0].unit_price, 375, "Contextual '2375.00' should normalize to 375 when 2*375=750");
assert.equal(r22OcrNorm.line_items[0].field_confidences.unit_price, 72);
assert.equal(r22OcrNorm.line_items[1].unit_price, 200, "Genuine 200.00 must NOT be altered");
assert.equal(r22OcrNorm.line_items[2].item_name, "ESP32 Board", "Product name must remain intact");
assert.equal(r22OcrNorm.line_items[2].quantity, 10, "I0 in qty column -> 10");
assert.equal(r22OcrNorm.line_items[2].unit_price, 350, "35O.00 in rate column -> 350");
assert.equal(r22OcrNorm.metadata.calculated_grand_total, 5250);
assert.ok(r22OcrNorm.metadata.confidence.grand_total > 0);
assert.ok(typeof r22OcrNorm.line_items[0].field_confidences.line_total === "number");

// Cancelling item errors: Grand Total matches (600 == 600), but both items have wrong line amounts
const r22Cancelling = parsePurchaseBillText(
  "Supplier Tech\nInvoice No: INV-CANCEL-22\nSl.No Description Qty Unit Rate Amount\n1 Relay 2 Pcs 100.00 300.00\n2 Jumper 2 Pcs 200.00 300.00\nGrand Total: 600.00\n",
  92,
);
assert.equal(r22Cancelling.reconciliation_status, "not_reconciled_mismatch", "Matching Grand Total must not hide cancelling item math errors");
assert.equal(r22Cancelling.line_items[0].needs_review, true);
assert.equal(r22Cancelling.line_items[1].needs_review, true);
assert.ok(r22Cancelling.metadata.discrepancies.some((d) => /Item-level calculation mismatch/i.test(d)));

// Test 23: Sanitized 10-item, 54-qty, ₹1,676.00 invoice layout (MZCBE26-27/3598) with wrapped rows 4, 5, 7, 9 and no HSN/GST
const sanitized10ItemPage = {
  pageNumber: 1,
  width: 1240,
  height: 1754,
  confidence: 94,
  lines: [
    mkLine(1, [mkWord("SANITATION", 45, 100), mkWord("ELECTRONICS", 180, 100)], 100),
    mkLine(2, [mkWord("Tax", 530, 150), mkWord("Invoice", 575, 150)], 150),
    mkLine(3, [mkWord("Invoice", 850, 190), mkWord("No.", 920, 190), mkWord(":", 955, 190), mkWord("MZCBE26-27/3598", 970, 190)], 190),
    mkLine(4, [mkWord("Date", 850, 220), mkWord(":", 900, 220), mkWord("03-08-2026", 920, 220)], 220),
    mkLine(5, [
      mkWord("#", 55, 270, 15), mkWord("Item", 100, 270, 45), mkWord("name", 150, 270, 50),
      mkWord("Quantity", 700, 270, 70), mkWord("Unit", 795, 270, 40), mkWord("Price/", 900, 270, 55), mkWord("Amount", 1060, 270, 70),
    ], 270),
    mkLine(6, [mkWord("1", 55, 320, 15), mkWord("12V", 100, 320, 40), mkWord("-", 145, 320, 10), mkWord("2AMP", 160, 320, 55), mkWord("-", 220, 320, 10), mkWord("ADAPTER", 235, 320, 85), mkWord("1", 705, 320, 15), mkWord("Pcs", 795, 320, 35), mkWord("149.00", 910, 320, 60), mkWord("149.00", 1065, 320, 60)], 320),
    mkLine(7, [mkWord("2", 55, 365, 15), mkWord("M-F", 100, 365, 40), mkWord("JUMPER", 145, 365, 80), mkWord("40", 705, 365, 25), mkWord("Pcs", 795, 365, 35), mkWord("1.50", 910, 365, 45), mkWord("60.00", 1065, 365, 55)], 365),
    mkLine(8, [mkWord("3", 55, 410, 15), mkWord("NRF", 100, 410, 45), mkWord("24L01", 150, 410, 60), mkWord("MODULE", 215, 410, 80), mkWord("WITH", 300, 410, 50), mkWord("ANTENNA", 355, 410, 90), mkWord("2", 705, 410, 15), mkWord("Pcs", 795, 410, 35), mkWord("199.00", 910, 410, 60), mkWord("398.00", 1065, 410, 60)], 410),
    mkLine(9, [mkWord("4", 55, 455, 15), mkWord("ESP32", 100, 455, 65), mkWord("WROOM", 170, 455, 75), mkWord("-", 250, 455, 10), mkWord("WIFI", 265, 455, 45), mkWord("MODULE", 315, 455, 75), mkWord("(38", 395, 455, 30), mkWord("1", 705, 469, 15), mkWord("Pcs", 795, 469, 35), mkWord("425.00", 910, 469, 60), mkWord("425.00", 1065, 469, 60)], 455),
    mkLine(10, [mkWord("PIN)", 100, 483, 40), mkWord("TYPE", 145, 483, 50), mkWord("C", 200, 483, 15)], 483),
    mkLine(11, [mkWord("5", 55, 525, 15), mkWord("ESP32", 100, 525, 65), mkWord("WROOM", 170, 525, 75), mkWord("-", 250, 525, 10), mkWord("WIFI", 265, 525, 45), mkWord("MODULE", 315, 525, 75), mkWord("(30", 395, 525, 30), mkWord("1", 705, 539, 15), mkWord("Pcs", 795, 539, 35), mkWord("375.00", 910, 539, 60), mkWord("375.00", 1065, 539, 60)], 525),
    mkLine(12, [mkWord("PIN)", 100, 553, 40)], 553),
    mkLine(13, [mkWord("6", 55, 595, 15), mkWord("PIR", 100, 595, 35), mkWord("MOTION", 140, 595, 75), mkWord("SENSOR", 220, 595, 80), mkWord("1", 705, 595, 15), mkWord("Pcs", 795, 595, 35), mkWord("79.00", 910, 595, 55), mkWord("79.00", 1065, 595, 55)], 595),
    mkLine(14, [mkWord("7", 55, 640, 15), mkWord("DHT22", 100, 640, 65), mkWord("-", 170, 640, 10), mkWord("TEMPERATURE", 185, 640, 130), mkWord("&", 320, 640, 15), mkWord("HUMIDITY", 340, 640, 95), mkWord("1", 705, 654, 15), mkWord("Pcs", 795, 654, 35), mkWord("150.00", 910, 654, 60), mkWord("150.00", 1065, 654, 60)], 640),
    mkLine(15, [mkWord("SENSOR", 100, 668, 80), mkWord("MODULE", 185, 668, 80)], 668),
    mkLine(16, [mkWord("8", 55, 710, 15), mkWord("18650", 100, 710, 55), mkWord("-", 160, 710, 10), mkWord("1", 175, 710, 15), mkWord("CELL", 195, 710, 50), mkWord("HOLDER", 250, 710, 75), mkWord("BIG", 330, 710, 35), mkWord("1", 705, 710, 15), mkWord("Pcs", 795, 710, 35), mkWord("16.00", 910, 710, 55), mkWord("16.00", 1065, 710, 55)], 710),
    mkLine(17, [mkWord("9", 55, 755, 15), mkWord("4", 100, 755, 15), mkWord("PIN", 120, 755, 35), mkWord("TACTILE", 160, 755, 75), mkWord("PUSH", 240, 755, 55), mkWord("BUTTON", 300, 755, 75)], 755),
    mkLine(18, [mkWord("3", 705, 769, 15), mkWord("Pcs", 795, 769, 35), mkWord("3.00", 910, 769, 45), mkWord("9.00", 1065, 769, 45)], 769),
    mkLine(19, [mkWord("SWITCH", 100, 783, 70)], 783),
    mkLine(20, [mkWord("10", 55, 825, 25), mkWord("RGB", 100, 825, 45), mkWord("LED", 150, 825, 40), mkWord("(4", 195, 825, 25), mkWord("TERMINAL)", 225, 825, 95), mkWord("3", 705, 825, 15), mkWord("Pcs", 795, 825, 35), mkWord("5.00", 910, 825, 45), mkWord("15.00", 1065, 825, 55)], 825),
    mkLine(21, [mkWord("Total", 100, 875, 50), mkWord("54", 705, 875, 25), mkWord("1676.00", 1065, 875, 70)], 875),
    mkLine(22, [mkWord("Sub", 900, 920, 40), mkWord("Total:", 945, 920, 55), mkWord("1676.00", 1065, 920, 70)], 920),
    mkLine(23, [mkWord("Grand", 900, 955, 55), mkWord("Total:", 960, 955, 55), mkWord("1676.00", 1065, 955, 70)], 955),
  ],
};
const r23 = runInvoicePipeline([sanitized10ItemPage]);
assert.equal(r23.metadata.invoice_number, "MZCBE26-27/3598");
assert.equal(r23.metadata.invoice_date, "03-08-2026");
assert.equal(r23.line_items.length, 10);
assert.equal(r23.line_items.reduce((s, it) => s + (it.quantity || 0), 0), 54);
assert.equal(r23.line_items[3].item_name, "ESP32 WROOM - WIFI MODULE (38 PIN) TYPE C");
assert.equal(r23.line_items[4].item_name, "ESP32 WROOM - WIFI MODULE (30 PIN)");
assert.equal(r23.line_items[6].item_name, "DHT22 - TEMPERATURE & HUMIDITY SENSOR MODULE");
assert.equal(r23.line_items[8].item_name, "4 PIN TACTILE PUSH BUTTON SWITCH");
assert.equal(r23.line_items.every((it) => !it.hsn_code), true);
assert.equal(r23.metadata.gst_tax, 0);
assert.equal(r23.metadata.tax_treatment, "none");
assert.equal(r23.metadata.printed_subtotal, 1676);
assert.equal(r23.metadata.printed_grand_total, 1676);
assert.equal(r23.metadata.calculated_grand_total, 1676);
assert.equal(r23.metadata.discrepancy_amount, 0);
assert.equal(r23.reconciliation_status, "reconciled");

// Test 24: Genuine price variations (₹1 through ₹10,000, leading 2/3/7, thousands separators, integer & decimal)
const genuinePrices = [
  { name: "Jumper Pin", qty: 10, rate: "1", amt: "10.00", expRate: 1, expAmt: 10 },
  { name: "M-F Wire", qty: 40, rate: "1.50", amt: "60.00", expRate: 1.5, expAmt: 60 },
  { name: "Tactile Switch", qty: 3, rate: "3", amt: "9.00", expRate: 3, expAmt: 9 },
  { name: "RGB LED", qty: 3, rate: "5.00", amt: "15.00", expRate: 5, expAmt: 15 },
  { name: "Battery Holder", qty: 1, rate: "16.00", amt: "16.00", expRate: 16, expAmt: 16 },
  { name: "PIR Sensor", qty: 1, rate: "79.00", amt: "79.00", expRate: 79, expAmt: 79 },
  { name: "Power Adapter", qty: 1, rate: "149.00", amt: "149.00", expRate: 149, expAmt: 149 },
  { name: "RF Module", qty: 2, rate: "199.00", amt: "398.00", expRate: 199, expAmt: 398 },
  { name: "Logic Probe", qty: 2, rate: "200.00", amt: "400.00", expRate: 200, expAmt: 400 },
  { name: "Analyzer", qty: 1, rate: "250.00", amt: "250.00", expRate: 250, expAmt: 250 },
  { name: "ESP32 30Pin", qty: 1, rate: "375.00", amt: "375.00", expRate: 375, expAmt: 375 },
  { name: "ESP32 38Pin", qty: 1, rate: "425.00", amt: "425.00", expRate: 425, expAmt: 425 },
  { name: "Dev Kit Pro", qty: 1, rate: "999.00", amt: "999.00", expRate: 999, expAmt: 999 },
  { name: "Bench Meter", qty: 1, rate: "1,500.00", amt: "1,500.00", expRate: 1500, expAmt: 1500 },
  { name: "Power Supply", qty: 1, rate: "2,375.00", amt: "2,375.00", expRate: 2375, expAmt: 2375 },
  { name: "Oscilloscope", qty: 1, rate: "10,000.00", amt: "10,000.00", expRate: 10000, expAmt: 10000 },
];
const expectedGenTotal = genuinePrices.reduce((s, p) => s + p.expAmt, 0);
const genInvoiceText = [
  "Supplier Lab Instruments",
  "Invoice No: INV-GEN-24",
  "Sl.No Description Qty Unit Rate Amount",
  ...genuinePrices.map((p, i) => `${i + 1} ${p.name} ${p.qty} Pcs ${p.rate} ${p.amt}`),
  `Grand Total: ${expectedGenTotal.toFixed(2)}`,
].join("\n");
const r24 = parsePurchaseBillText(genInvoiceText, 95);
assert.equal(r24.line_items.length, genuinePrices.length);
genuinePrices.forEach((p, idx) => {
  assert.equal(r24.line_items[idx].unit_price, p.expRate, `Genuine rate ${p.rate} must be preserved`);
  assert.equal(r24.line_items[idx].line_total, p.expAmt, `Genuine amount ${p.amt} must be preserved`);
});
assert.equal(r24.metadata.calculated_grand_total, expectedGenTotal);
assert.equal(r24.reconciliation_status, "reconciled");

console.log("READABLE_105_AND_10PAGE_TRACE:", JSON.stringify({
  items105: { detected: r18.coverage.detected_table_rows, valid: r18.coverage.valid_items, unresolved: r18.coverage.unresolved_rows, row36: r18.line_items[35].item_name, row36Rate: r18.line_items[35].unit_price, total: r18.metadata.calculated_grand_total, status: r18.reconciliation_status },
  pages10: { pages: r18Ten.coverage.total_pages, items: r18Ten.line_items.length, status: r18Ten.reconciliation_status },
}));

// Test 25: Serial number vs product specification ambiguity
// 25a: Invoice WITHOUT serial numbers — spec prefixes MUST NOT be stripped
const r25NoSerial = parsePurchaseBillText(
  [
    "Robocraze Components",
    "Invoice No: INV-SPEC-25A",
    "Description Qty Rate Amount",
    "5 Cell Holder 2 45.00 90.00",
    "3 Pin Connector 10 8.00 80.00",
    "4 Channel Relay 1 180.00 180.00",
    "2 Meter Cable 3 60.00 180.00",
    "8 GB Memory Card 1 420.00 420.00",
    "Grand Total: 950.00",
  ].join("\n"),
  95,
);
assert.equal(r25NoSerial.line_items.length, 5);
assert.deepEqual(
  r25NoSerial.line_items.map((it) => it.item_name),
  ["5 Cell Holder", "3 Pin Connector", "4 Channel Relay", "2 Meter Cable", "8 GB Memory Card"],
);
assert.ok(r25NoSerial.line_items.every((it) => it.serial_number === null));
assert.equal(r25NoSerial.reconciliation_status, "reconciled");

// 25b: Invoice WITH explicit sequential serial numbers preceding spec-prefixed names
const r25WithSerial = parsePurchaseBillText(
  [
    "Robocraze Components",
    "Invoice No: INV-SPEC-25B",
    "Sl.No Description Qty Rate Amount",
    "1 5 Cell Holder 2 45.00 90.00",
    "2 3 Pin Connector 10 8.00 80.00",
    "3 4 Channel Relay 1 180.00 180.00",
    "4 2 Meter Cable 3 60.00 180.00",
    "5 8 GB Memory Card 1 420.00 420.00",
    "Grand Total: 950.00",
  ].join("\n"),
  95,
);
assert.equal(r25WithSerial.line_items.length, 5);
assert.deepEqual(r25WithSerial.line_items.map((it) => it.serial_number), [1, 2, 3, 4, 5]);
assert.deepEqual(
  r25WithSerial.line_items.map((it) => it.item_name),
  ["5 Cell Holder", "3 Pin Connector", "4 Channel Relay", "2 Meter Cable", "8 GB Memory Card"],
);

// 25c: Contextual serial promotion when row N fits neighboring serial sequence
const r25Ctx = parsePurchaseBillText(
  [
    "Robocraze Components",
    "Invoice No: INV-SPEC-25C",
    "Sl.No Description Qty Rate Amount",
    "1 Arduino Uno 1 450.00 450.00",
    "2 ESP32 Module 1 350.00 350.00",
    "3 Pin Connector 10 8.00 80.00",
    "4 STM32 Board 1 280.00 280.00",
    "5 Cell Holder 2 45.00 90.00",
    "Grand Total: 1250.00",
  ].join("\n"),
  95,
);
assert.deepEqual(r25Ctx.line_items.map((it) => it.serial_number), [1, 2, 3, 4, 5]);
assert.equal(r25Ctx.line_items[2].item_name, "Pin Connector");
assert.equal(r25Ctx.line_items[4].item_name, "Cell Holder");

// Test 26: Diverse independent supplier invoice layouts
const r26L1 = parsePurchaseBillText(
  [
    "Alpha Electronics",
    "Invoice No: LAY-01",
    "Serial | Description | HSN | Qty | Unit | Rate | Amount",
    "1 | Buck Converter LM2596 | 85044090 | 5 | Pcs | 75.00 | 375.00",
    "Grand Total: 375.00",
  ].join("\n"),
  94,
);
assert.equal(r26L1.line_items.length, 1);
assert.equal(r26L1.line_items[0].hsn_code, "85044090");
assert.equal(r26L1.line_items[0].line_total, 375);

const r26L2 = parsePurchaseBillText(
  [
    "Beta Robotics",
    "Invoice No: LAY-02",
    "Description Qty Rate Tax Total",
    "Ultrasonic Sensor HC-SR04 4 85.00 18% 401.20",
    "Grand Total: 401.20",
  ].join("\n"),
  94,
);
assert.equal(r26L2.line_items.length, 1);
assert.equal(r26L2.line_items[0].quantity, 4);
assert.equal(r26L2.line_items[0].unit_price, 85);
assert.equal(r26L2.reconciliation_status, "reconciled");

const r26L3 = parsePurchaseBillText(
  [
    "Gamma Circuits",
    "Invoice No: LAY-03",
    "Item Quantity Unit Price GST Net Amount",
    "Servo Motor SG90 10 95.00 12% 1064.00",
    "Grand Total: 1064.00",
  ].join("\n"),
  94,
);
assert.equal(r26L3.line_items.length, 1);
assert.equal(r26L3.line_items[0].tax_rate, 12);
assert.equal(r26L3.reconciliation_status, "reconciled");

// Test 27: Complete GST rate matrix (0%, 5%, 12%, 18%, 28%, IGST, CGST+SGST, freight/packing/other/round-off, mixed)
for (const [rate, expectedTotal] of [[0, 1000], [5, 1050], [12, 1120], [18, 1180], [28, 1280]]) {
  const gstLines = rate === 0 ? ["Tax: 0.00"] : [`IGST ${rate}%: ${(1000 * rate / 100).toFixed(2)}`];
  const rGst = parsePurchaseBillText(
    [
      "Matrix Suppliers",
      `Invoice No: GST-${rate}`,
      "Sl.No Description Qty Rate Amount",
      "1 Lab Kit 1 1000.00 1000.00",
      ...gstLines,
      `Grand Total: ${expectedTotal.toFixed(2)}`,
    ].join("\n"),
    96,
  );
  assert.equal(rGst.metadata.calculated_grand_total, expectedTotal, `GST ${rate}% grand total`);
  assert.equal(rGst.reconciliation_status, "reconciled", `GST ${rate}% reconciled`);
}

const r27Charges = parsePurchaseBillText(
  [
    "Charges Suppliers",
    "Invoice No: GST-CHG-01",
    "Sl.No Description Qty Rate Amount",
    "1 Bench Scope 1 1000.00 1000.00",
    "Discount: 100.00",
    "CGST: 81.00",
    "SGST: 81.00",
    "Freight Charges: 50.00",
    "Packing Charges: 25.00",
    "Other Charges: 10.00",
    "Round Off: 0.00",
    "Grand Total: 1147.00",
  ].join("\n"),
  96,
);
assert.equal(r27Charges.metadata.calculated_grand_total, 1147);
assert.equal(r27Charges.reconciliation_status, "reconciled");

// Test 28: Missing/colored table header + vertically-centered 2-line wrapped description + '7' currency prefix
const r28Centered = parsePurchaseBillText(
  [
    "MAJESTRONICZ COIMBATORE",
    "Invoice No: MZCBE-CENTERED-28",
    "1 12V - 2AMP - ADAPTER 1 Pcs 149.00 149.00",
    "ESP32 WROOM - WIFI MODULE (38",
    "4 1 Pcs 425.00 425.00",
    "PIN) TYPE C",
    "ESP32 WROOM - WIFI MODULE (30",
    "5 1 Pes £375.00 7375.00",
    "PIN)",
    "Grand Total: 949.00",
  ].join("\n"),
  82,
);
assert.equal(r28Centered.line_items.length, 3);
assert.equal(r28Centered.line_items[0].serial_number, 1);
assert.equal(r28Centered.line_items[0].line_total, 149);
assert.equal(r28Centered.line_items[1].serial_number, 4);
assert.equal(r28Centered.line_items[1].item_name, "ESP32 WROOM - WIFI MODULE (38 PIN) TYPE C");
assert.equal(r28Centered.line_items[1].line_total, 425);
assert.equal(r28Centered.line_items[2].serial_number, 5);
assert.equal(r28Centered.line_items[2].item_name, "ESP32 WROOM - WIFI MODULE (30 PIN)");
assert.equal(r28Centered.line_items[2].unit_price, 375);
assert.equal(r28Centered.line_items[2].line_total, 375);
assert.equal(r28Centered.metadata.calculated_grand_total, 949);
assert.equal(r28Centered.metadata.discrepancy_amount, 0);

// Test 29: Single-character OCR serial artifact ('a' -> 8) between consecutive serials 7 and 9
const r29SerialArtifact = parsePurchaseBillText(
  [
    "MAJESTRONICZ COIMBATORE",
    "Invoice No: MZCBE-SER-29",
    "Sl.No Description Qty Rate Amount",
    "7 DHT22 SENSOR MODULE 1 150.00 150.00",
    "a 18650 - 1 CELL HOLDER BIG 1 16.00 16.00",
    "9 4 PIN TACTILE PUSH BUTTON 3 3.00 9.00",
    "Grand Total: 175.00",
  ].join("\n"),
  85,
);
assert.equal(r29SerialArtifact.line_items.length, 3);
assert.deepEqual(r29SerialArtifact.line_items.map((it) => it.serial_number), [7, 8, 9]);
assert.equal(r29SerialArtifact.line_items[1].item_name, "18650 - 1 CELL HOLDER BIG");
assert.equal(r29SerialArtifact.reconciliation_status, "reconciled");

// Test 30: Supplier city+PIN code ('Coimbatore - 641001 £2') must NOT become a table row, and centered next-row description must NOT shift into previous row
const r30JpgRegression = parsePurchaseBillText(
  [
    "MAJESTRONICZ COIMBATORE",
    "Coimbatore - 641001 £2",
    "Phone no. : 7904401652",
    "# Item name Quantity Unit Price/ Unit Amount",
    "3 NRF 24L01 MODULE WITH ANTENNA 2 Pcs 199.00 398.00",
    "ESP32 WROOM - WIFI MODULE (38",
    "4 1 Pcs 425.00 425.00",
    "PIN) TYPE C",
    "Grand Total: 823.00",
  ].join("\n"),
  85,
);
assert.equal(r30JpgRegression.line_items.length, 2);
assert.equal(r30JpgRegression.line_items[0].item_name, "NRF 24L01 MODULE WITH ANTENNA");
assert.equal(r30JpgRegression.line_items[1].item_name, "ESP32 WROOM - WIFI MODULE (38 PIN) TYPE C");
assert.equal(r30JpgRegression.metadata.calculated_grand_total, 823);
assert.equal(r30JpgRegression.reconciliation_status, "reconciled");

// Test 31: Grand Total '₹32.00' OCR'd as '232.00' while Sub Total & Received confirm '32.00'
const r31TotalPrefix = parsePurchaseBillText(
  [
    "MAJESTRONICZ COIMBATORE",
    "Invoice No: 5858",
    "# Item name Quantity Unit Price/ Unit Amount",
    "1 M-M JUMPER 20 Pcs 1.50 30.00",
    "2 RESISTORS 8 Pcs 0.25 2.00",
    "Sub Total 32.00",
    "Total 232.00",
    "Received 32.00",
  ].join("\n"),
  85,
);
assert.equal(r31TotalPrefix.metadata.printed_grand_total, 32);
assert.equal(r31TotalPrefix.metadata.calculated_grand_total, 32);
assert.equal(r31TotalPrefix.reconciliation_status, "reconciled");

// Test 32: Invoice A (synthetic 7-item ₹700 regression: BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE separated from BUZZER 5V, Total 3,700 -> 700 via Amount-in-Words + Sub Total)
const r32InvoiceA = parsePurchaseBillText(
  [
    "MAJESTRONICZ COIMBATORE",
    "Invoice No: INV-A-700",
    "Sl.No Description Qty Unit Rate Amount",
    "1 ITEM ONE 1 Pcs 67.00 67.00",
    "2 ITEM TWO 1 Pcs 60.00 60.00",
    "3 BUZZER 5V 1 Pcs 15.00 15.00",
    "4 BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE",
    "2 Pcs 8.00 16.00",
    "5 ITEM FIVE 1 Pcs 365.00 365.00",
    "6 ITEM SIX 1 Pcs 175.00 175.00",
    "7 ITEM SEVEN 1 Pcs 2.00 2.00",
    "Invoice Amount In Words: Seven Hundred Rupees only",
    "Sub Total 700.00",
    "Total 3,700.00",
    "Received 700.00",
    "Balance 0.00",
  ].join("\n"),
  85,
);
assert.equal(r32InvoiceA.line_items.length, 7);
assert.equal(r32InvoiceA.line_items[2].item_name, "BUZZER 5V");
assert.equal(r32InvoiceA.line_items[2].line_total, 15);
assert.equal(r32InvoiceA.line_items[3].item_name, "BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE");
assert.equal(r32InvoiceA.line_items[3].quantity, 2);
assert.equal(r32InvoiceA.line_items[3].unit_price, 8);
assert.equal(r32InvoiceA.line_items[3].line_total, 16);
assert.equal(r32InvoiceA.metadata.printed_grand_total, 700);
assert.equal(r32InvoiceA.metadata.calculated_grand_total, 700);
assert.equal(r32InvoiceA.metadata.discrepancy_amount, 0);
assert.equal(r32InvoiceA.reconciliation_status, "reconciled");

// Test 32b: Even if serial '4' is missing on BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE, it must NOT merge into BUZZER 5V
const r32bNoSerial = parsePurchaseBillText(
  [
    "MAJESTRONICZ COIMBATORE",
    "Invoice No: INV-A-700B",
    "Sl.No Description Qty Unit Rate Amount",
    "3 BUZZER 5V 1 Pcs 15.00 15.00",
    "BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE",
    "2 Pcs 8.00 16.00",
    "Grand Total: 31.00",
  ].join("\n"),
  85,
);
assert.equal(r32bNoSerial.line_items.length, 2);
assert.equal(r32bNoSerial.line_items[0].item_name, "BUZZER 5V");
assert.equal(r32bNoSerial.line_items[1].item_name, "BIG PUSH BUTTON SWITCH WITH CAP - 1 PIECE");
assert.equal(r32bNoSerial.line_items[1].line_total, 16);

// Test 33: Genuine totals ₹132, ₹232, ₹332 must NEVER be altered when Sub Total / items match them
for (const genuineTotal of [132, 232, 332]) {
  const rGen = parsePurchaseBillText(
    [
      "Genuine Totals Co",
      `Invoice No: GEN-${genuineTotal}`,
      "Sl.No Description Qty Rate Amount",
      `1 Lab Kit 1 ${genuineTotal.toFixed(2)} ${genuineTotal.toFixed(2)}`,
      `Sub Total ${genuineTotal.toFixed(2)}`,
      `Total ${genuineTotal.toFixed(2)}`,
    ].join("\n"),
    95,
  );
  assert.equal(rGen.metadata.printed_grand_total, genuineTotal);
  assert.equal(rGen.metadata.calculated_grand_total, genuineTotal);
  assert.equal(rGen.reconciliation_status, "reconciled");
}

console.log("ALL PURCHASE OCR PARSER & RECONCILIATION TESTS PASSED");
