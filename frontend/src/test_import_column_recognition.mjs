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

// 4. Supplier aliases ("Particulars", "Nos", "Rate") and genuinely unrecognized headers
const supplierRes = autoMapHeaders(["Particulars", "Nos", "Rate"]);
assert.equal(supplierRes.hasRequiredName, true);
assert.equal(supplierRes.columnToField[0], "name");
assert.equal(supplierRes.columnToField[1], "total_stock");
assert.equal(supplierRes.columnToField[2], "unit_cost");

const uncertainRes = autoMapHeaders(["Item Label", "Department", "Count"]);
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
const { sanitizeImportedCell, findBestHeaderRowIndex, detectImportFormat, parseImportFileUnified } = await import(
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
assert.equal(
  detectImportFormat({ name: "bill.jpg", type: "image/jpeg", size: 10 }, new Uint8Array([0xff, 0xd8, 0xff, 0xe0])),
  "jpeg",
);
assert.equal(
  detectImportFormat({ name: "bill.webp", type: "image/webp", size: 12 }, new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
  "webp",
);
assert.throws(
  () => detectImportFormat({ name: "fake.png", type: "image/png", size: 10 }, new Uint8Array([0x25, 0x50, 0x44, 0x46])),
  /magic-byte/i,
);

// 7. Multi-format unified parsing: CSV (BOM + quoted commas), multi-sheet XLSX, and XLS (BIFF8 rejection)
const makeMockFile = (name, type, uint8) => ({
  name,
  type,
  size: uint8.byteLength,
  arrayBuffer: async () => uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength),
});

const csvBytes = new TextEncoder().encode('\uFEFF"Component Name",Category,Qty\n"Resistor, 10k Ohm",Passives,100\n');
const csvRes = await parseImportFileUnified(makeMockFile("parts.csv", "text/csv", csvBytes));
assert.equal(csvRes.format, "csv");
assert.equal(csvRes.sheets[0].rows[0][0], "Resistor, 10k Ohm");
assert.equal(csvRes.sheets[0].rows[0][2], "100");

const multiXlsxBlob = await writeXlsxFile([
  { sheet: "Cover", data: [[{ value: "Summary", type: String }]] },
  {
    sheet: "Inventory",
    data: [
      [{ value: "Item Name", type: String }, { value: "Qty", type: String }],
      [{ value: "ESP32-S3", type: String }, { value: 15, type: Number }],
    ],
  },
]);
const multiXlsxBytes = new Uint8Array(await multiXlsxBlob.toArrayBuffer());
const multiXlsxRes = await parseImportFileUnified(makeMockFile("multi.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", multiXlsxBytes));
assert.equal(multiXlsxRes.format, "xlsx");
assert.equal(multiXlsxRes.sheets.length, 2);
assert.equal(multiXlsxRes.sheets[1].name, "Inventory");
assert.equal(multiXlsxRes.sheets[1].rows[0][0], "ESP32-S3");

// Build a minimal valid CFBF + BIFF8 (.xls) binary workbook with BOUNDSHEET, SST, LABELSST, and NUMBER
function makeMinimalBiff8Xls() {
  const pushRec = (chunks, type, data) => {
    const hdr = new Uint8Array(4);
    hdr[0] = type & 0xff;
    hdr[1] = (type >> 8) & 0xff;
    hdr[2] = data.length & 0xff;
    hdr[3] = (data.length >> 8) & 0xff;
    chunks.push(hdr, data);
  };
  const encodeSstStr = (s) => {
    const out = new Uint8Array(3 + s.length);
    out[0] = s.length & 0xff;
    out[1] = (s.length >> 8) & 0xff;
    out[2] = 0; // compressed Latin1
    for (let i = 0; i < s.length; i++) out[3 + i] = s.charCodeAt(i);
    return out;
  };

  // Pre-calculate BOF offset for Sheet 1 after globals
  const globalsChunks = [];
  pushRec(globalsChunks, 0x0809, new Uint8Array([0x00, 0x06, 0x05, 0x00])); // BOF globals
  const bsData = new Uint8Array(8 + 6);
  // bofOffset placeholder at 0..3
  bsData[6] = 6; // name len
  bsData[7] = 0; // compressed
  "Sheet1".split("").forEach((ch, idx) => { bsData[8 + idx] = ch.charCodeAt(0); });
  pushRec(globalsChunks, 0x0085, bsData); // BOUNDSHEET

  const s1 = encodeSstStr("Component Name");
  const s2 = encodeSstStr("Qty");
  const s3 = encodeSstStr("Arduino Mega");
  const sstData = new Uint8Array(8 + s1.length + s2.length + s3.length);
  sstData[0] = 3; sstData[4] = 3;
  sstData.set(s1, 8);
  sstData.set(s2, 8 + s1.length);
  sstData.set(s3, 8 + s1.length + s2.length);
  pushRec(globalsChunks, 0x00fc, sstData); // SST
  pushRec(globalsChunks, 0x000a, new Uint8Array(0)); // EOF globals

  const globalsLen = globalsChunks.reduce((sum, c) => sum + c.length, 0);
  bsData[0] = globalsLen & 0xff;
  bsData[1] = (globalsLen >> 8) & 0xff;
  bsData[2] = (globalsLen >> 16) & 0xff;
  bsData[3] = (globalsLen >> 24) & 0xff;

  const sheetChunks = [];
  pushRec(sheetChunks, 0x0809, new Uint8Array([0x00, 0x06, 0x10, 0x00])); // BOF sheet
  const mkLabelSst = (r, c, idx) => {
    const d = new Uint8Array(10);
    d[0] = r; d[2] = c; d[6] = idx;
    return d;
  };
  pushRec(sheetChunks, 0x00fd, mkLabelSst(0, 0, 0));
  pushRec(sheetChunks, 0x00fd, mkLabelSst(0, 1, 1));
  pushRec(sheetChunks, 0x00fd, mkLabelSst(1, 0, 2));
  const numData = new Uint8Array(14);
  numData[0] = 1; numData[2] = 1;
  new DataView(numData.buffer).setFloat64(6, 25, true);
  pushRec(sheetChunks, 0x0203, numData);
  pushRec(sheetChunks, 0x000a, new Uint8Array(0)); // EOF sheet

  const workbookStream = new Uint8Array(4096); // >= 4096 so regular FAT chain is used
  let off = 0;
  for (const c of [...globalsChunks, ...sheetChunks]) {
    workbookStream.set(c, off);
    off += c.length;
  }

  // Wrap in CFBF container: Sector 0 = FAT, Sector 1 = Directory, Sectors 2..9 = Workbook (8 sectors = 4096 bytes)
  const cfbf = new Uint8Array(512 + 10 * 512);
  const dv = new DataView(cfbf.buffer);
  cfbf.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1], 0);
  dv.setUint16(24, 0x003e, true);
  dv.setUint16(26, 0x0003, true);
  dv.setUint16(28, 0xfffe, true);
  dv.setUint16(30, 9, true); // sectorSize = 512
  dv.setUint16(32, 6, true);
  dv.setUint32(44, 1, true); // 1 FAT sector
  dv.setUint32(48, 1, true); // firstDirSector = 1
  dv.setUint32(56, 4096, true);
  dv.setUint32(60, 0xfffffffe, true);
  dv.setUint32(68, 0xfffffffe, true);
  for (let i = 0; i < 109; i++) dv.setUint32(76 + i * 4, i === 0 ? 0 : 0xffffffff, true);

  // Sector 0 (offset 512): FAT
  const fatOff = 512;
  dv.setUint32(fatOff + 0 * 4, 0xfffffffd, true); // FAT sector
  dv.setUint32(fatOff + 1 * 4, 0xfffffffe, true); // Dir chain end
  for (let s = 2; s < 9; s++) dv.setUint32(fatOff + s * 4, s + 1, true);
  dv.setUint32(fatOff + 9 * 4, 0xfffffffe, true); // Workbook end
  for (let s = 10; s < 128; s++) dv.setUint32(fatOff + s * 4, 0xffffffff, true);

  // Sector 1 (offset 1024): Directory (Entry 0 = Root Entry, Entry 1 = Workbook)
  const dirOff = 1024;
  "Root Entry".split("").forEach((ch, idx) => dv.setUint16(dirOff + idx * 2, ch.charCodeAt(0), true));
  dv.setUint16(dirOff + 64, 22, true);
  cfbf[dirOff + 66] = 5; // Root
  dv.setUint32(dirOff + 116, 0xfffffffe, true);

  const wbDir = dirOff + 128;
  "Workbook".split("").forEach((ch, idx) => dv.setUint16(wbDir + idx * 2, ch.charCodeAt(0), true));
  dv.setUint16(wbDir + 64, 18, true);
  cfbf[wbDir + 66] = 2; // Stream
  dv.setUint32(wbDir + 116, 2, true); // start sector 2
  dv.setUint32(wbDir + 120, 4096, true);

  // Sectors 2..9 (offset 1536): Workbook stream
  cfbf.set(workbookStream, 1536);
  return cfbf;
}

const biff8Bytes = makeMinimalBiff8Xls();
const biff8Res = await parseImportFileUnified(makeMockFile("legacy.xls", "application/vnd.ms-excel", biff8Bytes));
assert.equal(biff8Res.format, "xls");
assert.equal(biff8Res.sheets.length, 1);
assert.equal(biff8Res.sheets[0].name, "Sheet1");
assert.deepEqual(biff8Res.sheets[0].headers, ["Component Name", "Qty"]);
assert.deepEqual(biff8Res.sheets[0].rows[0], ["Arduino Mega", "25"]);

// Truncated/corrupt CFBF .xls must fail safely without crashing
const truncatedXls = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
await assert.rejects(
  () => parseImportFileUnified(makeMockFile("truncated.xls", "application/vnd.ms-excel", truncatedXls)),
  /Invalid CFBF|Workbook stream not found/i,
);

// Non-BIFF8 binary .xls must be rejected instead of falling back to CSV
const binaryGarbageXls = new Uint8Array(64);
binaryGarbageXls[0] = 0x7f;
binaryGarbageXls[1] = 0x45;
binaryGarbageXls[2] = 0x00;
binaryGarbageXls[3] = 0x46;
await assert.rejects(
  () => parseImportFileUnified(makeMockFile("corrupt.xls", "application/vnd.ms-excel", binaryGarbageXls)),
  /Invalid or corrupted binary \.xls/i,
);

// Malformed CSV quotes must surface parser warnings
const malformedCsv = 'Name,Qty\n"Unclosed quote,5\nResistor,10\n';
const malformedCsvRes = await parseImportFileUnified(
  makeMockFile("malformed.csv", "text/csv", new TextEncoder().encode(malformedCsv)),
);
assert.ok(malformedCsvRes.warnings.some((w) => /CSV row/i.test(w)), "Malformed CSV should produce a parse warning");

// Duplicate CSV headers must populate duplicateHeaders and warnings
const dupHeaderCsv = "Name,Name,Qty\nResistor,10k,20\n";
const dupHeaderRes = await parseImportFileUnified(
  makeMockFile("dup_headers.csv", "text/csv", new TextEncoder().encode(dupHeaderCsv)),
);
assert.ok(dupHeaderRes.sheets[0].duplicateHeaders?.includes("Name"), "duplicateHeaders must record 'Name'");
assert.ok(dupHeaderRes.warnings.some((w) => /Duplicate\/ambiguous column headers/i.test(w)), "warnings must mention duplicate header");

console.log("ALL UNIFIED IMPORT ENGINE TESTS PASSED");
