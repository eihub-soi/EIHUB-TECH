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
