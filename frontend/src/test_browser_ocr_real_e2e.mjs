import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(__dirname, "..");
const PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const server = spawn(
  process.platform === "win32" ? "npx.cmd" : "npx",
  ["vite", "--port", String(PORT), "--host", "127.0.0.1"],
  { cwd: frontendDir, stdio: ["ignore", "pipe", "pipe"], shell: true },
);

async function waitForServer(url, timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Vite dev server failed to start in time");
}

try {
  await waitForServer(BASE_URL);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(`${BASE_URL}/login`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => (document.querySelector('#root')?.children.length ?? 0) > 0, { timeout: 15000 });

    // 1. Digital 2-page PDF via jspdf -> extractPurchaseBillLocally (real pdfjs-dist)
    const digitalPdfResult = await page.evaluate(async () => {
      const { jsPDF } = await import("/node_modules/jspdf/dist/jspdf.es.min.js");
      const { extractPurchaseBillLocally } = await import("/src/utils/purchaseOcr.ts");

      const doc = new jsPDF();
      doc.setFontSize(12);
      doc.text("Robocraze Electronics Pvt Ltd", 15, 20);
      doc.text("GSTIN: 29AABCR1234F1Z5", 15, 28);
      doc.text("Invoice No: PDF-2026-101", 15, 36);
      doc.text("Sl.No  Description  HSN  Qty  Unit  Rate  Amount", 15, 50);
      doc.text("1  Arduino Uno R3  8542  4  pcs  450.00  1800.00", 15, 60);
      doc.text("2  DHT22 Sensor  8542  5  pcs  120.00  600.00", 15, 70);

      doc.addPage();
      doc.text("Sl.No  Description  HSN  Qty  Unit  Rate  Amount", 15, 25);
      doc.text("3  ESP32 DevKit  8542  2  pcs  350.00  700.00", 15, 35);
      doc.text("Sub Total: 3100.00", 15, 55);
      doc.text("CGST 9%: 279.00", 15, 63);
      doc.text("SGST 9%: 279.00", 15, 71);
      doc.text("Grand Total: 3658.00", 15, 80);
      doc.text("Previous Balance: 500.00", 15, 92);
      doc.text("Thanks for doing business with us", 15, 100);

      const blob = doc.output("blob");
      const file = new File([blob], "digital_2page.pdf", { type: "application/pdf" });
      return extractPurchaseBillLocally(file);
    });

    assert.equal(digitalPdfResult.coverage.total_pages, 2, "Digital PDF must process both pages");
    assert.equal(digitalPdfResult.coverage.pages_processed, 2);
    assert.equal(digitalPdfResult.line_items.length, 3, "Digital 2-page PDF must extract all 3 items");
    assert.equal(digitalPdfResult.metadata.invoice_number, "PDF-2026-101");
    assert.equal(digitalPdfResult.metadata.calculated_grand_total, 3658);
    assert.equal(digitalPdfResult.reconciliation_status, "reconciled");

    // 2. Real Scanned PDF, PNG, JPEG, WEBP via Canvas -> real Tesseract.js WASM OCR
    const ocrFormatsResult = await page.evaluate(async () => {
      const { jsPDF } = await import("/node_modules/jspdf/dist/jspdf.es.min.js");
      const { extractPurchaseBillLocally } = await import("/src/utils/purchaseOcr.ts");

      const makeInvoiceCanvas = () => {
        const c = document.createElement("canvas");
        c.width = 1200;
        c.height = 800;
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = "#111111";
        ctx.font = "bold 28px Arial";
        ctx.fillText("KITE Components Supply", 60, 70);
        ctx.font = "22px Arial";
        ctx.fillText("Invoice No: IMG-2026-55", 60, 115);
        ctx.fillText("Sl.No  Description          Qty  Rate    Amount", 60, 180);
        ctx.fillText("1      Arduino Uno R3       2    450.00  900.00", 60, 230);
        ctx.fillText("2      Servo Motor SG90     4    100.00  400.00", 60, 280);
        ctx.fillText("Sub Total: 1300.00", 60, 360);
        ctx.fillText("Grand Total: 1300.00", 60, 405);
        ctx.fillText("Thanks for doing business with us", 60, 470);
        return c;
      };

      const canvas = makeInvoiceCanvas();
      const results = {};

      for (const [label, mime, ext] of [
        ["png", "image/png", "png"],
        ["jpeg", "image/jpeg", "jpg"],
        ["webp", "image/webp", "webp"],
      ]) {
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.95));
        const file = new File([blob], `invoice.${ext}`, { type: mime });
        const parsed = await extractPurchaseBillLocally(file);
        results[label] = {
          items: parsed.line_items.length,
          confidence: parsed.ocr_confidence,
          invoiceNo: parsed.metadata.invoice_number,
          calcTotal: parsed.metadata.calculated_grand_total,
          status: parsed.reconciliation_status,
        };
      }

      // Scanned PDF (image-only PDF)
      const imgDataUrl = canvas.toDataURL("image/jpeg", 0.95);
      const scannedDoc = new jsPDF({ orientation: "landscape", unit: "px", format: [1200, 800] });
      scannedDoc.addImage(imgDataUrl, "JPEG", 0, 0, 1200, 800);
      const scannedBlob = scannedDoc.output("blob");
      const scannedFile = new File([scannedBlob], "scanned.pdf", { type: "application/pdf" });
      const scannedParsed = await extractPurchaseBillLocally(scannedFile);
      results.scannedPdf = {
        items: scannedParsed.line_items.length,
        confidence: scannedParsed.ocr_confidence,
        invoiceNo: scannedParsed.metadata.invoice_number,
        calcTotal: scannedParsed.metadata.calculated_grand_total,
        status: scannedParsed.reconciliation_status,
      };

      return results;
    });

    console.log("REAL BROWSER OCR RESULTS:", JSON.stringify({ digitalPdf: { items: digitalPdfResult.line_items.length, total: digitalPdfResult.metadata.calculated_grand_total, status: digitalPdfResult.reconciliation_status }, ...ocrFormatsResult }));

    for (const key of ["png", "jpeg", "webp", "scannedPdf"]) {
      assert.ok(ocrFormatsResult[key].items >= 1, `${key} real Tesseract OCR must extract >= 1 line item`);
      assert.ok(ocrFormatsResult[key].confidence > 0, `${key} OCR confidence must be > 0`);
    }

    // 3. Real-browser Tesseract.js + pdfjs-dist trace for Serial 5 (ESP32 WROOM 30 PIN) & Serial 9 (4 PIN TACTILE PUSH BUTTON SWITCH)
    const realInvoiceTrace = await page.evaluate(async () => {
      const { jsPDF } = await import("/node_modules/jspdf/dist/jspdf.es.min.js");
      const { extractPurchaseBillLocally } = await import("/src/utils/purchaseOcr.ts");

      // 3a. Digital PDF with wrapped descriptions and separate columns
      const doc = new jsPDF();
      doc.setFontSize(11);
      doc.text("Supplier Electronics", 15, 20);
      doc.text("Invoice No: INV-REAL-59", 15, 28);
      doc.text("Sl.No", 15, 42);
      doc.text("Description", 30, 42);
      doc.text("Qty", 110, 42);
      doc.text("Unit", 125, 42);
      doc.text("Price/Unit", 145, 42);
      doc.text("Amount", 175, 42);

      // Serial 5 wrapped across 2 lines, numeric columns vertically centered
      doc.text("5", 15, 55);
      doc.text("ESP32 WROOM - WIFI MODULE (30", 30, 55);
      doc.text("PIN)", 30, 61);
      doc.text("1", 112, 58);
      doc.text("Pcs", 126, 58);
      doc.text("375.00", 147, 58);
      doc.text("375.00", 176, 58);

      // Serial 9 wrapped across 2 lines, numeric columns vertically centered
      doc.text("9", 15, 74);
      doc.text("4 PIN TACTILE PUSH BUTTON", 30, 74);
      doc.text("SWITCH", 30, 80);
      doc.text("3", 112, 77);
      doc.text("Pcs", 126, 77);
      doc.text("3.00", 147, 77);
      doc.text("9.00", 176, 77);

      doc.text("Grand Total: 384.00", 140, 96);

      const pdfFile = new File([doc.output("blob")], "real_5_9.pdf", { type: "application/pdf" });
      const pdfParsed = await extractPurchaseBillLocally(pdfFile);

      // 3b. Scanned image (PNG via Canvas -> real Tesseract.js WASM OCR)
      const c = document.createElement("canvas");
      c.width = 1400;
      c.height = 900;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#111111";
      ctx.font = "bold 28px Arial";
      ctx.fillText("Supplier Electronics", 50, 70);
      ctx.font = "22px Arial";
      ctx.fillText("Invoice No: INV-REAL-59", 50, 115);
      ctx.fillText("Sl.No  Description                       Qty  Unit  Price/Unit  Amount", 50, 180);
      ctx.fillText("5      ESP32 WROOM - WIFI MODULE (30", 50, 235);
      ctx.fillText("       PIN)                              1    Pcs   375.00      375.00", 50, 270);
      ctx.fillText("9      4 PIN TACTILE PUSH BUTTON", 50, 340);
      ctx.fillText("       SWITCH                            3    Pcs   3.00        9.00", 50, 375);
      ctx.fillText("Grand Total: 384.00", 50, 460);

      const pngBlob = await new Promise((resolve) => c.toBlob(resolve, "image/png"));
      const pngFile = new File([pngBlob], "real_5_9.png", { type: "image/png" });
      const pngParsed = await extractPurchaseBillLocally(pngFile);

      return { pdfParsed, pngParsed };
    });

    console.log("REAL_PDF_5_9_ITEMS:", JSON.stringify(realInvoiceTrace.pdfParsed.line_items.map((it) => ({
      serial: it.serial_number,
      item_name: it.item_name,
      quantity: it.quantity,
      unit: it.unit,
      unit_price: it.unit_price,
      line_total: it.line_total,
      status: it.status,
    }))));
    console.log("REAL_PNG_5_9_RAW_TEXT:", JSON.stringify(realInvoiceTrace.pngParsed.raw_text));
    console.log("REAL_PNG_5_9_ITEMS:", JSON.stringify(realInvoiceTrace.pngParsed.line_items.map((it) => ({
      serial: it.serial_number,
      item_name: it.item_name,
      quantity: it.quantity,
      unit: it.unit,
      unit_price: it.unit_price,
      line_total: it.line_total,
      status: it.status,
    }))));

    for (const [label, parsed] of [
      ["digitalPdf_5_9", realInvoiceTrace.pdfParsed],
      ["tesseractPng_5_9", realInvoiceTrace.pngParsed],
    ]) {
      assert.equal(parsed.line_items.length, 2, `${label}: expected 2 rows (5 and 9)`);
      assert.match(parsed.line_items[0].item_name, /ESP32 WROOM.*30 PIN/i, `${label} row 5 name`);
      assert.equal(parsed.line_items[0].quantity, 1, `${label} row 5 qty`);
      assert.equal(parsed.line_items[0].unit, "pcs", `${label} row 5 unit`);
      assert.equal(parsed.line_items[0].unit_price, 375, `${label} row 5 rate`);
      assert.equal(parsed.line_items[0].line_total, 375, `${label} row 5 amount`);

      assert.match(parsed.line_items[1].item_name, /4 PIN TACTILE PUSH BUTTON SWITCH/i, `${label} row 9 name`);
      assert.equal(parsed.line_items[1].quantity, 3, `${label} row 9 qty`);
      assert.equal(parsed.line_items[1].unit, "pcs", `${label} row 9 unit`);
      assert.equal(parsed.line_items[1].unit_price, 3, `${label} row 9 rate`);
      assert.equal(parsed.line_items[1].line_total, 9, `${label} row 9 amount`);
    }

    // 4. Mixed PDF (selectable header text + embedded scanned table image), rotated 90deg PNG, invalid MIME mismatch, and TIFF probe
    const mixedAndEdgeResults = await page.evaluate(async () => {
      const { jsPDF } = await import("/node_modules/jspdf/dist/jspdf.es.min.js");
      const { extractPurchaseBillLocally } = await import("/src/utils/purchaseOcr.ts");

      // 4a. Mixed PDF: selectable header/footer text + embedded scanned table image (0 native items)
      const tblCanvas = document.createElement("canvas");
      tblCanvas.width = 1200;
      tblCanvas.height = 420;
      const tctx = tblCanvas.getContext("2d");
      tctx.fillStyle = "#ffffff";
      tctx.fillRect(0, 0, tblCanvas.width, tblCanvas.height);
      tctx.fillStyle = "#111111";
      tctx.font = "bold 24px Arial";
      tctx.fillText("Sl.No  Description              Qty  Unit  Rate    Amount", 40, 60);
      tctx.font = "22px Arial";
      tctx.fillText("1      5V Relay Module          3    Pcs   50.00   150.00", 40, 130);
      const tblDataUrl = tblCanvas.toDataURL("image/png");

      const mixedDoc = new jsPDF();
      mixedDoc.setFontSize(12);
      mixedDoc.text("Supplier Electronics Pvt Ltd", 15, 20);
      mixedDoc.text("Invoice No: INV-MIXED-01", 15, 28);
      mixedDoc.text("Date: 2026-12-20", 15, 36);
      mixedDoc.addImage(tblDataUrl, "PNG", 15, 50, 180, 63);
      mixedDoc.text("Grand Total: 150.00", 140, 135);
      const mixedFile = new File([mixedDoc.output("blob")], "mixed_invoice.pdf", { type: "application/pdf" });
      const mixedParsed = await extractPurchaseBillLocally(mixedFile);

      // 4b. Rotated 90deg invoice image
      const rotCanvas = document.createElement("canvas");
      rotCanvas.width = 600;
      rotCanvas.height = 1000;
      const rctx = rotCanvas.getContext("2d");
      rctx.fillStyle = "#ffffff";
      rctx.fillRect(0, 0, rotCanvas.width, rotCanvas.height);
      rctx.save();
      rctx.translate(rotCanvas.width, 0);
      rctx.rotate(Math.PI / 2);
      rctx.fillStyle = "#111111";
      rctx.font = "bold 24px Arial";
      rctx.fillText("Supplier Electronics", 40, 60);
      rctx.font = "20px Arial";
      rctx.fillText("Sl.No  Description          Qty  Unit  Rate   Amount", 40, 130);
      rctx.fillText("1      Ultrasonic Sensor    2    Pcs   85.00  170.00", 40, 185);
      rctx.fillText("Grand Total: 170.00", 40, 260);
      rctx.restore();
      const rotBlob = await new Promise((resolve) => rotCanvas.toBlob(resolve, "image/png"));
      const rotParsed = await extractPurchaseBillLocally(new File([rotBlob], "rotated_90.png", { type: "image/png" }));

      // 4c. Invalid MIME/magic bytes mismatch (.png with text bytes)
      let mimeRejected = false;
      try {
        await extractPurchaseBillLocally(new File([new TextEncoder().encode("not a png")], "fake.png", { type: "image/png" }));
      } catch {
        mimeRejected = true;
      }

      // 4d. Real minimal uncompressed RGB TIFF probe (64x64 white TIFF)
      let tiffResult = { supported: false, error: "" };
      try {
        const w = 64;
        const h = 64;
        const pixelBytes = w * h * 3;
        const ifdOffset = 8 + pixelBytes;
        const buf = new ArrayBuffer(ifdOffset + 2 + 10 * 12 + 4 + 6);
        const dv = new DataView(buf);
        const u8 = new Uint8Array(buf);
        u8.fill(255, 8, 8 + pixelBytes);
        // Little-endian TIFF header "II", 42, IFD offset
        u8[0] = 0x49; u8[1] = 0x49;
        dv.setUint16(2, 42, true);
        dv.setUint32(4, ifdOffset, true);
        const bpsOffset = ifdOffset + 2 + 10 * 12 + 4;
        dv.setUint16(bpsOffset, 8, true);
        dv.setUint16(bpsOffset + 2, 8, true);
        dv.setUint16(bpsOffset + 4, 8, true);
        dv.setUint16(ifdOffset, 10, true);
        const writeTag = (idx, tag, type, count, val) => {
          const o = ifdOffset + 2 + idx * 12;
          dv.setUint16(o, tag, true);
          dv.setUint16(o + 2, type, true);
          dv.setUint32(o + 4, count, true);
          dv.setUint32(o + 8, val, true);
        };
        writeTag(0, 256, 4, 1, w); // ImageWidth
        writeTag(1, 257, 4, 1, h); // ImageLength
        writeTag(2, 258, 3, 3, bpsOffset); // BitsPerSample
        writeTag(3, 259, 3, 1, 1); // Compression = None
        writeTag(4, 262, 3, 1, 2); // PhotometricInterpretation = RGB
        writeTag(5, 273, 4, 1, 8); // StripOffsets
        writeTag(6, 277, 3, 1, 3); // SamplesPerPixel
        writeTag(7, 278, 4, 1, h); // RowsPerStrip
        writeTag(8, 279, 4, 1, pixelBytes); // StripByteCounts
        writeTag(9, 284, 3, 1, 1); // PlanarConfiguration
        dv.setUint32(ifdOffset + 2 + 10 * 12, 0, true);
        const tiffFile = new File([u8], "probe.tif", { type: "image/tiff" });
        const tp = await extractPurchaseBillLocally(tiffFile);
        tiffResult = { supported: true, pageCount: tp.coverage.total_pages, warnings: tp.warnings };
      } catch (err) {
        tiffResult = { supported: false, error: err instanceof Error ? err.message : String(err) };
      }

      return {
        mixedItems: mixedParsed.line_items.length,
        mixedRaw: mixedParsed.raw_text,
        rotItems: rotParsed.line_items.length,
        rotConfidence: rotParsed.confidence,
        mimeRejected,
        tiffResult,
      };
    });

    console.log("MIXED_ROT_MIME_TIFF_RESULTS:", JSON.stringify({
      mixedItems: mixedAndEdgeResults.mixedItems,
      rotItems: mixedAndEdgeResults.rotItems,
      rotConfidence: mixedAndEdgeResults.rotConfidence,
      mimeRejected: mixedAndEdgeResults.mimeRejected,
      tiffResult: mixedAndEdgeResults.tiffResult,
    }));
    assert.ok(mixedAndEdgeResults.mixedItems >= 1, "Mixed PDF with selectable header + embedded table image must trigger OCR and extract items");
    assert.ok(mixedAndEdgeResults.rotItems >= 1, "Rotated 90deg image must extract >= 1 item");
    assert.equal(mixedAndEdgeResults.mimeRejected, true, "Invalid magic bytes .png must be rejected");

    // 5. Phase 4: Sanitized 10-item MAJESTRONICZ layout + genuine 2xx/2375 prices in real-browser Tesseract OCR
    const phase4Results = await page.evaluate(async () => {
      const { jsPDF } = await import("/node_modules/jspdf/dist/jspdf.es.min.js");
      const { extractPurchaseBillLocally } = await import("/src/utils/purchaseOcr.ts");
      const c = document.createElement("canvas");
      c.width = 1240; c.height = 1754;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = "#111111"; ctx.font = "bold 28px Arial";
      ctx.fillText("MAJESTRONICZ COIMBATORE", 45, 210);
      ctx.font = "22px Arial";
      ctx.fillText("Tax Invoice", 530, 340);
      ctx.fillText("Invoice No. : MZCBE26-27/3598", 850, 420);
      ctx.fillText("Date : 03-08-2026", 850, 450);
      ctx.fillStyle = "#95ba43"; ctx.fillRect(45, 510, 1150, 34);
      ctx.fillStyle = "#ffffff"; ctx.font = "bold 20px Arial";
      ctx.fillText("#    Item name                                HSN/ SAC    Quantity   Unit   Price/ Unit    Amount", 55, 534);
      ctx.fillStyle = "#111111"; ctx.font = "20px Arial";
      const rows = [
        { s: "1", d: ["12V - 2AMP - ADAPTER"], q: "1", u: "Pcs", r: "₹ 149.00", a: "₹ 149.00", y: 580 },
        { s: "2", d: ["M-F JUMPER"], q: "40", u: "Pcs", r: "₹ 1.50", a: "₹ 60.00", y: 625 },
        { s: "3", d: ["NRF 24L01 MODULE WITH ANTENNA"], q: "2", u: "Pcs", r: "₹ 199.00", a: "₹ 398.00", y: 670 },
        { s: "4", d: ["ESP32 WROOM - WIFI MODULE (38", "PIN) TYPE C"], q: "1", u: "Pcs", r: "₹ 425.00", a: "₹ 425.00", y: 715 },
        { s: "5", d: ["ESP32 WROOM - WIFI MODULE (30", "PIN)"], q: "1", u: "Pcs", r: "₹ 375.00", a: "₹ 375.00", y: 785 },
        { s: "6", d: ["PIR MOTION SENSOR"], q: "1", u: "Pcs", r: "₹ 79.00", a: "₹ 79.00", y: 855 },
        { s: "7", d: ["DHT22 - TEMPERATURE & HUMIDITY", "SENSOR MODULE"], q: "1", u: "Pcs", r: "₹ 150.00", a: "₹ 150.00", y: 900 },
        { s: "8", d: ["18650 - 1 CELL HOLDER BIG"], q: "1", u: "Pcs", r: "₹ 16.00", a: "₹ 16.00", y: 970 },
        { s: "9", d: ["4 PIN TACTILE PUSH BUTTON", "SWITCH"], q: "3", u: "Pcs", r: "₹ 3.00", a: "₹ 9.00", y: 1015 },
        { s: "10", d: ["RGB LED (4 TERMINAL)"], q: "3", u: "Pcs", r: "₹ 5.00", a: "₹ 15.00", y: 1085 },
      ];
      for (const row of rows) {
        ctx.fillText(row.s, 55, row.y);
        ctx.fillText(row.d[0], 100, row.y);
        if (row.d[1]) ctx.fillText(row.d[1], 100, row.y + 28);
        const cy = row.d[1] ? row.y + 14 : row.y;
        ctx.fillText(row.q, 705, cy);
        ctx.fillText(row.u, 795, cy);
        ctx.fillText(row.r, 910, cy);
        ctx.fillText(row.a, 1065, cy);
      }
      ctx.font = "bold 20px Arial";
      ctx.fillText("Total                                                        54                        ₹ 1676.00", 100, 1135);
      ctx.font = "20px Arial";
      ctx.fillText("Sub Total: ₹ 1676.00", 900, 1195);
      ctx.fillText("Total: ₹ 1676.00", 900, 1230);
      const doc = new jsPDF({ unit: "px", format: [1240, 1754] });
      doc.addImage(c.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, 1240, 1754);
      const majRes = await extractPurchaseBillLocally(new File([doc.output("blob")], "majestronicz_sanitized.pdf", { type: "application/pdf" }));

      const c2 = document.createElement("canvas");
      c2.width = 1240; c2.height = 700;
      const ctx2 = c2.getContext("2d");
      ctx2.fillStyle = "#ffffff"; ctx2.fillRect(0, 0, c2.width, c2.height);
      ctx2.fillStyle = "#111111"; ctx2.font = "bold 22px Arial";
      ctx2.fillText("Supplier Co", 45, 70);
      ctx2.fillText("Invoice No: GEN-2XX", 45, 110);
      ctx2.fillText("#   Description                Qty   Unit   Rate       Amount", 45, 170);
      ctx2.font = "20px Arial";
      ctx2.fillText("1   Oscilloscope Probe          2    Pcs   ₹ 200.00   ₹ 400.00", 45, 220);
      ctx2.fillText("2   Logic Analyzer              1    Pcs   ₹ 250.00   ₹ 250.00", 45, 270);
      ctx2.fillText("3   Bench Power Supply          1    Pcs   ₹ 2,375.00 ₹ 2,375.00", 45, 320);
      ctx2.fillText("Grand Total: ₹ 3025.00", 850, 400);
      const b2 = await new Promise((r) => c2.toBlob(r, "image/png"));
      const genRes = await extractPurchaseBillLocally(new File([b2], "genuine_2xx.png", { type: "image/png" }));

      return { majRes, genRes };
    });

    assert.equal(phase4Results.majRes.line_items.length, 10, "10-item MAJESTRONICZ must extract all 10 items");
    assert.equal(phase4Results.majRes.line_items.reduce((s, it) => s + (it.quantity || 0), 0), 54, "Total qty must be 54");
    assert.equal(phase4Results.majRes.metadata.printed_grand_total, 1676);
    assert.equal(phase4Results.majRes.metadata.calculated_grand_total, 1676);
    assert.equal(phase4Results.majRes.metadata.discrepancy_amount, 0);
    assert.equal(phase4Results.majRes.reconciliation_status, "reconciled");
    assert.equal(phase4Results.genRes.metadata.calculated_grand_total, 3025);
    assert.equal(phase4Results.genRes.reconciliation_status, "reconciled");

    // 6. Phase 6: Multi-page & PackBits TIFF decoding, unsupported TIFF error, shadowed/skewed photo OCR, progress & cancellation, and timing
    const phase6Results = await page.evaluate(async () => {
      const { extractPurchaseBillLocally, inspectTiffStructure, decodeTiffToCanvases } = await import("/src/utils/purchaseOcr.ts");

      // Helper to build a multi-page or compressed TIFF from canvas pages
      const buildTiffFromCanvases = (canvases, compression = 1, orientation = 1) => {
        const packBitsEncode = (row) => {
          const out = [];
          let i = 0;
          while (i < row.length) {
            const len = Math.min(128, row.length - i);
            out.push(len - 1);
            for (let k = 0; k < len; k++) out.push(row[i + k]);
            i += len;
          }
          return new Uint8Array(out);
        };

        const chunks = [];
        let offset = 8;
        const pageMeta = [];
        for (const c of canvases) {
          const ctx = c.getContext("2d");
          const img = ctx.getImageData(0, 0, c.width, c.height).data;
          const raw = new Uint8Array(c.width * c.height);
          for (let p = 0; p < raw.length; p++) {
            raw[p] = Math.round(0.299 * img[p * 4] + 0.587 * img[p * 4 + 1] + 0.114 * img[p * 4 + 2]);
          }
          const stripData = compression === 32773 ? packBitsEncode(raw) : raw;
          pageMeta.push({ w: c.width, h: c.height, stripOffset: offset, stripLen: stripData.length, orientation });
          chunks.push(stripData);
          offset += stripData.length;
        }
        const ifdSize = 2 + 10 * 12 + 4;
        const totalLen = offset + pageMeta.length * ifdSize;
        const buf = new ArrayBuffer(totalLen);
        const u8 = new Uint8Array(buf);
        const dv = new DataView(buf);
        u8[0] = 0x49; u8[1] = 0x49; dv.setUint16(2, 42, true); dv.setUint32(4, offset, true);
        let writePos = 8;
        for (const ch of chunks) { u8.set(ch, writePos); writePos += ch.length; }
        pageMeta.forEach((pm, idx) => {
          const ifdOff = offset + idx * ifdSize;
          dv.setUint16(ifdOff, 10, true);
          const tag = (ti, t, tp, cnt, val) => {
            const o = ifdOff + 2 + ti * 12;
            dv.setUint16(o, t, true); dv.setUint16(o + 2, tp, true); dv.setUint32(o + 4, cnt, true); dv.setUint32(o + 8, val, true);
          };
          tag(0, 256, 4, 1, pm.w);
          tag(1, 257, 4, 1, pm.h);
          tag(2, 258, 3, 1, 8);
          tag(3, 259, 3, 1, compression);
          tag(4, 262, 3, 1, 1); // BlackIsZero grayscale
          tag(5, 273, 4, 1, pm.stripOffset);
          tag(6, 274, 3, 1, pm.orientation);
          tag(7, 277, 3, 1, 1);
          tag(8, 278, 4, 1, pm.h);
          tag(9, 279, 4, 1, pm.stripLen);
          const nextIfd = idx + 1 < pageMeta.length ? offset + (idx + 1) * ifdSize : 0;
          dv.setUint32(ifdOff + 2 + 10 * 12, nextIfd, true);
        });
        return u8;
      };

      const makePageCanvas = (lines) => {
        const c = document.createElement("canvas");
        c.width = 900; c.height = 380;
        const ctx = c.getContext("2d");
        ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
        ctx.fillStyle = "#111111"; ctx.font = "22px Arial";
        lines.forEach((ln, i) => ctx.fillText(ln, 40, 60 + i * 48));
        return c;
      };

      // 6a. Multi-page PackBits TIFF OCR
      const tPage1 = makePageCanvas([
        "Supplier TIFF Tech",
        "Invoice No: TIFF-MP-01",
        "Sl.No Description Qty Rate Amount",
        "1 Arduino Nano 2 220.00 440.00",
      ]);
      const tPage2 = makePageCanvas([
        "Sl.No Description Qty Rate Amount",
        "2 Jumper Wires 5 30.00 150.00",
        "Grand Total: 590.00",
      ]);
      const mpTiffBytes = buildTiffFromCanvases([tPage1, tPage2], 32773, 1);
      const mpInspect = inspectTiffStructure(mpTiffBytes);
      const mpDecoded = await decodeTiffToCanvases(mpTiffBytes);
      const t0Tiff = performance.now();
      const mpTiffFile = new File([mpTiffBytes], "multipage_packbits.tif", { type: "image/tiff" });
      const mpRes = await extractPurchaseBillLocally(mpTiffFile);
      const tiffMs = Math.round(performance.now() - t0Tiff);

      // 6b. Unsupported TIFF compression (LZW = 5) must fail clearly
      const lzwTiffBytes = buildTiffFromCanvases([tPage1], 5, 1);
      let lzwError = "";
      try {
        await extractPurchaseBillLocally(new File([lzwTiffBytes], "lzw.tif", { type: "image/tiff" }));
      } catch (e) {
        lzwError = e instanceof Error ? e.message : String(e);
      }

      // 6c. Shadowed + 2deg skewed photo PNG + progress callback
      const photoCanvas = document.createElement("canvas");
      photoCanvas.width = 1000; photoCanvas.height = 420;
      const pCtx = photoCanvas.getContext("2d");
      const grad = pCtx.createLinearGradient(0, 0, 1000, 420);
      grad.addColorStop(0, "#ffffff");
      grad.addColorStop(1, "#a8a8a8"); // diagonal shadow
      pCtx.fillStyle = grad;
      pCtx.fillRect(0, 0, 1000, 420);
      pCtx.save();
      pCtx.translate(500, 210);
      pCtx.rotate((2 * Math.PI) / 180);
      pCtx.translate(-500, -210);
      pCtx.fillStyle = "#181818";
      pCtx.font = "22px Arial";
      pCtx.fillText("Photo Invoice Co", 50, 70);
      pCtx.fillText("Invoice No: PHOTO-01", 50, 110);
      pCtx.fillText("Sl.No Description Qty Rate Amount", 50, 165);
      pCtx.fillText("1 Servo Motor SG90 3 90.00 270.00", 50, 220);
      pCtx.fillText("Grand Total: 270.00", 50, 290);
      pCtx.restore();
      const photoBlob = await new Promise((r) => photoCanvas.toBlob(r, "image/png"));
      const progressEvents = [];
      const t0Photo = performance.now();
      const photoRes = await extractPurchaseBillLocally(
        new File([photoBlob], "photo_shadow_skew.png", { type: "image/png" }),
        undefined,
        (p) => progressEvents.push(p.percent),
      );
      const photoMs = Math.round(performance.now() - t0Photo);

      // 6d. AbortController cancellation
      const ac = new AbortController();
      ac.abort();
      let abortName = "";
      try {
        await extractPurchaseBillLocally(new File([photoBlob], "abort.png", { type: "image/png" }), ac.signal);
      } catch (e) {
        abortName = e?.name || "";
      }

      return {
        mpPageCount: mpInspect.pageCount,
        mpDecodedCount: mpDecoded.canvases.length,
        mpItems: mpRes.line_items.length,
        mpTotal: mpRes.metadata.calculated_grand_total,
        tiffMs,
        lzwError,
        photoItems: photoRes.line_items.length,
        photoTotal: photoRes.metadata.calculated_grand_total,
        photoMs,
        progressCount: progressEvents.length,
        abortName,
      };
    });

    console.log("PHASE6_TIFF_PHOTO_PERF:", JSON.stringify(phase6Results));
    assert.equal(phase6Results.mpPageCount, 2, "Multi-page TIFF must report 2 pages");
    assert.equal(phase6Results.mpDecodedCount, 2, "Multi-page PackBits TIFF must decode 2 canvases");
    assert.equal(phase6Results.mpItems, 2, "Multi-page TIFF must extract items from both pages");
    assert.equal(phase6Results.mpTotal, 590, "Multi-page TIFF grand total must be 590");
    assert.ok(phase6Results.lzwError.includes("Unsupported TIFF"), "Unsupported LZW TIFF must throw explicit error");
    assert.equal(phase6Results.photoItems, 1, "Shadowed + 2deg skewed photo must extract item");
    assert.equal(phase6Results.photoTotal, 270, "Shadowed + 2deg skewed photo grand total must be 270");
    assert.ok(phase6Results.progressCount >= 2, "Progress callback must report stages");
    assert.equal(phase6Results.abortName, "AbortError", "Aborted OCR must throw AbortError");

    // 7. Phase 12: Browser localStorage draft persistence, page.reload() survival, 24h TTL, malformed JSON, and user isolation
    await page.evaluate(() => {
      const adminKey = "ei_hub_purchase_ocr_draft_v1_admin@kgkite.ac.in";
      const otherKey = "ei_hub_purchase_ocr_draft_v1_other@kgkite.ac.in";
      const expiredKey = "ei_hub_purchase_ocr_draft_v1_expired@kgkite.ac.in";
      localStorage.setItem(
        adminKey,
        JSON.stringify({
          owner_id: "admin@kgkite.ac.in",
          file_name: "MZCBE26-27_3598.pdf",
          step: 3,
          metadata: { invoice_number: "MZCBE26-27/3598", printed_grand_total: 1676 },
          lineItems: [
            {
              id: "p1-r15",
              item_name: "12V - 2AMP - ADAPTER",
              original_item_name: "1 12V - 2AMP - ADAPTER",
              quantity: 1,
              unit_price: 149,
              total: 149,
              manually_corrected: true,
              correction_log: [
                { field: "total", item_name: "12V - 2AMP - ADAPTER", row_id: "p1-r15", original_value: 145, corrected_value: 149, corrected_by: "admin@kgkite.ac.in", corrected_at: new Date().toISOString(), source_mode: "manual_verified" },
              ],
            },
            {
              id: "p1-r28",
              item_name: "4 PIN TACTILE PUSH BUTTON SWITCH",
              original_item_name: "9 4 PIN TACTILE PUSH BUTTON",
              quantity: 3,
              unit_price: 3,
              total: 9,
              manually_corrected: true,
              correction_log: [
                { field: "unit_price", item_name: "4 PIN TACTILE PUSH BUTTON SWITCH", row_id: "p1-r28", original_value: 2, corrected_value: 3, corrected_by: "admin@kgkite.ac.in", corrected_at: new Date().toISOString(), source_mode: "manual_verified" },
              ],
            },
          ],
          saved_at: Date.now(),
        }),
      );
      localStorage.setItem(otherKey, "{malformed-json");
      localStorage.setItem(
        expiredKey,
        JSON.stringify({
          owner_id: "expired@kgkite.ac.in",
          file_name: "old.pdf",
          step: 3,
          lineItems: [{ id: "old-1", item_name: "Old", quantity: 1, unit_price: 10, total: 10 }],
          saved_at: Date.now() - 25 * 60 * 60 * 1000,
        }),
      );
    });
    await page.reload({ waitUntil: "networkidle" });
    const draftAfterReload = await page.evaluate(() => {
      const raw = localStorage.getItem("ei_hub_purchase_ocr_draft_v1_admin@kgkite.ac.in");
      const parsed = raw ? JSON.parse(raw) : null;
      const expiredRaw = localStorage.getItem("ei_hub_purchase_ocr_draft_v1_expired@kgkite.ac.in");
      const expiredParsed = expiredRaw ? JSON.parse(expiredRaw) : null;
      const isExpired = expiredParsed ? Date.now() - expiredParsed.saved_at > 24 * 60 * 60 * 1000 : false;
      const otherRaw = localStorage.getItem("ei_hub_purchase_ocr_draft_v1_other@kgkite.ac.in");
      let otherValid = true;
      try { JSON.parse(otherRaw || ""); } catch { otherValid = false; }
      return {
        survivedReload: Boolean(parsed && parsed.lineItems?.length === 2),
        row1Total: parsed?.lineItems?.[0]?.total,
        row9Rate: parsed?.lineItems?.[1]?.unit_price,
        logCount: parsed?.lineItems?.reduce((s, r) => s + (r.correction_log?.length || 0), 0),
        isExpired,
        otherValid,
        ownerScoped: parsed?.owner_id === "admin@kgkite.ac.in",
      };
    });
    console.log("PHASE12_BROWSER_DRAFT_PERSISTENCE:", JSON.stringify(draftAfterReload));
    assert.equal(draftAfterReload.survivedReload, true);
    assert.equal(draftAfterReload.row1Total, 149);
    assert.equal(draftAfterReload.row9Rate, 3);
    assert.equal(draftAfterReload.logCount, 2);
    assert.equal(draftAfterReload.isExpired, true);
    assert.equal(draftAfterReload.otherValid, false);
    assert.equal(draftAfterReload.ownerScoped, true);

    console.log("ALL REAL BROWSER PDFJS + TESSERACT OCR E2E TESTS PASSED");
  } finally {
    await browser.close();
  }
} finally {
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(server.pid), "/f", "/t"], { stdio: "ignore" });
  } else {
    server.kill("SIGTERM");
  }
}
