import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { chromium } from "playwright";

/**
 * Local-only real supplier invoice test harness.
 * Usage: node src/test_real_invoice_local.mjs <path-to-invoice.pdf|jpg|png|webp>
 * Never stores supplier documents or personal information in Git or logs.
 */
const targetPath = process.argv[2];
if (!targetPath) {
  console.error("Usage: node src/test_real_invoice_local.mjs <path-to-invoice-file>");
  process.exit(1);
}

const resolved = path.resolve(targetPath);
if (!fs.existsSync(resolved)) {
  console.error(`File not found: ${resolved}`);
  process.exit(1);
}

const ext = path.extname(resolved).toLowerCase();
const mimeMap = {
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
};
const mimeType = mimeMap[ext];
if (!mimeType) {
  console.error(`Unsupported file extension: ${ext}`);
  process.exit(1);
}

const fileBytesBase64 = fs.readFileSync(resolved).toString("base64");
const fileName = path.basename(resolved);

const vite = spawn("npx", ["vite", "--port", "4182", "--strictPort"], {
  stdio: "pipe",
  shell: true,
});
await new Promise((r) => setTimeout(r, 2500));

const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto("http://localhost:4182/", { waitUntil: "domcontentloaded" });

  const report = await page.evaluate(
    async ({ b64, name, mime }) => {
      const { extractPurchaseBillLocally } = await import("/src/utils/purchaseOcr.ts");
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const file = new File([bytes], name, { type: mime });
      const res = await extractPurchaseBillLocally(file);

      return {
        extraction_status: res.extraction_status,
        reconciliation_status: res.reconciliation_status,
        ocr_confidence: res.ocr_confidence,
        coverage: res.coverage,
        financials: {
          tax_mode: res.metadata.tax_mode,
          tax_inclusive: Boolean(res.metadata.tax_inclusive),
          gross_subtotal: res.metadata.gross_subtotal ?? 0,
          total_discount: res.metadata.total_discount ?? 0,
          taxable_amount: res.metadata.taxable_amount,
          cgst: res.metadata.cgst,
          sgst: res.metadata.sgst,
          igst: res.metadata.igst,
          cess: res.metadata.cess,
          freight_charges: res.metadata.freight_charges ?? 0,
          packing_charges: res.metadata.packing_charges ?? 0,
          other_charges: res.metadata.other_charges,
          round_off: res.metadata.round_off,
          printed_grand_total: res.metadata.printed_grand_total,
          calculated_grand_total: res.metadata.calculated_grand_total,
          discrepancy_amount: res.metadata.discrepancy_amount,
          discrepancies: res.metadata.discrepancies,
        },
        items_summary: res.line_items.map((it, idx) => ({
          row: idx + 1,
          serial: it.serial_number,
          page: it.source_page,
          has_qty: it.quantity !== null && it.quantity > 0,
          has_rate: it.unit_price !== null && it.unit_price >= 0,
          tax_rate: it.tax_rate,
          line_total: it.line_total,
          needs_review: it.needs_review,
          status: it.status,
          warnings: it.warnings,
        })),
      };
    },
    { b64: fileBytesBase64, name: fileName, mime: mimeType },
  );

  console.log("LOCAL_REAL_INVOICE_REPORT:", JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  vite.kill();
  process.exit(0);
}
