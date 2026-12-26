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

async function waitForServer(url, timeoutMs = 20000) {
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
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });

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
