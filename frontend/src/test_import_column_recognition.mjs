import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import readXlsxFile from "read-excel-file/universal-single-thread";
import writeXlsxFile from "write-excel-file/universal-single-thread";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const mapperPath = path.join(__dirname, "utils", "importColumnMapper.ts");

const bundled = await esbuild.build({
  entryPoints: [mapperPath],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
});

const { autoMapHeaders, normalizeImportHeader } = await import(
  "data:text/javascript;base64," + Buffer.from(bundled.outputFiles[0].text, "utf8").toString("base64")
);

// 1. All required name variants
for (const heading of [
  "name",
  "Name",
  "Component Name",
  "Item Name",
  "Product Name",
  "COMPONENT",
  "Component_Name",
  "  component-name  ",
  "\uFEFFName",
]) {
  const res = autoMapHeaders([heading, "Category", "Qty"]);
  assert.equal(res.hasRequiredName, true, `Must recognize '${heading}' as name`);
  assert.equal(res.needsManualMapping, false, `'${heading}' should not need manual mapping`);
  assert.equal(res.columnToField[0], "name");
}

// 2. All optional field variants (case-insensitive, spaces, hyphens, underscores)
const fullHeaders = [
  "Component_Name",
  "Component-Category",
  "Available_Quantity",
  "Specifications",
  "Storage-Location",
  "Measurement_Unit",
  "Reorder_Level",
];
const fullRes = autoMapHeaders(fullHeaders);
assert.equal(fullRes.hasRequiredName, true);
assert.equal(fullRes.needsManualMapping, false);
assert.equal(fullRes.columnToField[0], "name");
assert.equal(fullRes.columnToField[1], "category");
assert.equal(fullRes.columnToField[2], "total_stock");
assert.equal(fullRes.columnToField[3], "description");
assert.equal(fullRes.columnToField[4], "location");
assert.equal(fullRes.columnToField[5], "unit");
assert.equal(fullRes.columnToField[6], "minimum_stock");

// 3. Other aliases: Details, Lab, Min Stock, Type, Stock
const altRes = autoMapHeaders(["Product Name", "Type", "Stock", "Details", "Lab", "Min Stock"]);
assert.equal(altRes.columnToField[0], "name");
assert.equal(altRes.columnToField[1], "category");
assert.equal(altRes.columnToField[2], "total_stock");
assert.equal(altRes.columnToField[3], "description");
assert.equal(altRes.columnToField[4], "location");
assert.equal(altRes.columnToField[5], "minimum_stock");

// 4. Uncertain / unrecognized header triggers manual mapping screen
const uncertainRes = autoMapHeaders(["Particulars", "Department", "Count"]);
assert.equal(uncertainRes.hasRequiredName, false);
assert.equal(uncertainRes.needsManualMapping, true);

// 5. Real .xlsx roundtrip with read-excel-file + autoMapHeaders
const xlsxBlob = await writeXlsxFile([
  [
    { value: "Component_Name", type: String },
    { value: "Component Category", type: String },
    { value: "Available Quantity", type: String },
    { value: "Storage Location", type: String },
  ],
  [
    { value: "Arduino Uno R3", type: String },
    { value: "Microcontroller", type: String },
    { value: 12, type: Number },
    { value: "Lab A", type: String },
  ],
]);
const bytes = new Uint8Array(await xlsxBlob.toArrayBuffer());
const sheets = await readXlsxFile(bytes);
assert.ok(sheets.length > 0);
const hdrs = sheets[0].data[0].map((v) => String(v ?? "").trim());
const mapped = autoMapHeaders(hdrs);
assert.equal(mapped.hasRequiredName, true);
assert.equal(mapped.columnToField[0], "name");
assert.equal(mapped.columnToField[1], "category");
assert.equal(mapped.columnToField[2], "total_stock");
assert.equal(mapped.columnToField[3], "location");

console.log("ALL IMPORT COLUMN RECOGNITION & XLSX TESTS PASSED");

// 6. Unified importEngine tests (formula sanitization, header-row detection, magic bytes, multi-sheet)
const enginePath = path.join(__dirname, "utils", "importEngine.ts");
const stubOcrPlugin = {
  name: "stub-ocr",
  setup(build) {
    build.onResolve({ filter: /^(tesseract\.js|pdfjs-dist)$/ }, (args) => ({ path: args.path, namespace: "ns" }));
    build.onLoad({ filter: /.*/, namespace: "ns" }, () => ({
      contents: `export const createWorker = async () => ({}); export const GlobalWorkerOptions = {}; export const getDocument = () => ({});`,
      loader: "js",
    }));
  },
};
const engineBundle = await esbuild.build({
  entryPoints: [enginePath],
  bundle: true,
  format: "esm",
  platform: "node",
  plugins: [stubOcrPlugin],
  write: false,
});
const { sanitizeImportedCell, findBestHeaderRowIndex, detectImportFormat } = await import(
  "data:text/javascript;base64," + Buffer.from(engineBundle.outputFiles[0].text, "utf8").toString("base64")
);

assert.equal(sanitizeImportedCell("=CMD|' /C calc'!A0"), "CMD|' /C calc'!A0");
assert.equal(sanitizeImportedCell("+1+1"), "1+1");
assert.equal(sanitizeImportedCell("-5"), "-5");
assert.equal(
  findBestHeaderRowIndex([
    ["EI HUB INVENTORY EXPORT"],
    ["Generated 2026-12-24"],
    ["", ""],
    ["Item Name", "Category", "Qty", "Lab"],
    ["ESP32", "MCU", "5", "Lab A"],
  ]),
  3,
);
assert.equal(
  detectImportFormat({ name: "scan.tif", type: "image/tiff", size: 10 }, new Uint8Array([0x49, 0x49, 0x2a, 0x00, 0x08])),
  "tiff",
);
assert.throws(
  () => detectImportFormat({ name: "fake.png", type: "image/png", size: 10 }, new Uint8Array([0x25, 0x50, 0x44, 0x46])),
  /magic-byte/i,
);
console.log("ALL UNIFIED IMPORT ENGINE TESTS PASSED");
