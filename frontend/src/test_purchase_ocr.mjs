import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createWorker } from "tesseract.js";

// 1. Verify PurchaseBillImport.tsx no longer calls /api/imports/purchase/ocr
const importCompPath = path.resolve("src/components/import/PurchaseBillImport.tsx");
const importCompSrc = fs.readFileSync(importCompPath, "utf8");
assert.ok(importCompSrc.includes("extractPurchaseBillLocally"), "PurchaseBillImport.tsx must call extractPurchaseBillLocally");
assert.ok(!importCompSrc.includes("/api/imports/purchase/ocr"), "PurchaseBillImport.tsx must not depend on /api/imports/purchase/ocr");

// 2. Verify self-hosted /public/ocr assets exist (14 files, zero CDN dependency)
const ocrDir = path.resolve("public/ocr");
const ocrFiles = fs.readdirSync(ocrDir);
assert.ok(ocrFiles.includes("eng.traineddata.gz"), "eng.traineddata.gz must be self-hosted");
assert.ok(ocrFiles.includes("worker.min.js"), "worker.min.js must be self-hosted");
assert.ok(ocrFiles.length >= 14, "All 14 tesseract-core WASM/JS/traineddata files must exist");

// 3. Verify purchaseOcr.ts validation guards (empty, invalid MIME, magic bytes, >5MiB, cancellation, parser)
const purchaseOcrSrc = fs.readFileSync(path.resolve("src/utils/purchaseOcr.ts"), "utf8");
assert.ok(purchaseOcrSrc.includes("MAX_OCR_IMAGE_BYTES = 5 * 1024 * 1024"));
assert.ok(purchaseOcrSrc.includes("verifyImageMagicBytes"));
assert.ok(purchaseOcrSrc.includes("AbortError"));
assert.ok(!purchaseOcrSrc.includes("jsdelivr"), "Must not use external CDN");

// 4. Run real Tesseract.js English OCR on synthetic invoice image
const imgPath = path.resolve("../experiments/commercial-saas/tests/synthetic_english_invoice.png");
const worker = await createWorker("eng", 1, { langPath: ocrDir, gzip: true });
try {
  const { data } = await worker.recognize(imgPath);
  const text = (data.text || "").toUpperCase();
  assert.ok(text.includes("INV-2026-001"), `Expected INV-2026-001 in OCR output, got: ${text}`);
  assert.ok(text.includes("150.00"), `Expected 150.00 in OCR output, got: ${text}`);
  console.log(`PASS (Track A Browser OCR): Extracted "${text.replace(/\s+/g, " ").trim()}"`);
} finally {
  await worker.terminate();
}
