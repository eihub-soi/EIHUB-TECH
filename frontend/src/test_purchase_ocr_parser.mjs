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

console.log("ALL PURCHASE OCR PARSER & RECONCILIATION TESTS PASSED");
