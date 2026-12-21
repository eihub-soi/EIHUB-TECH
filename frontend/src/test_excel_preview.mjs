import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import * as XLSX from "xlsx";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

const bundle = await esbuild.build({
  stdin: {
    contents: `
      export * from "./utils/excelPreview";
      export * from "./utils/excelExport";
    `,
    resolveDir: __dirname,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  write: false,
});

const tmpPath = path.join(__dirname, ".tmp_excel_preview.cjs");
fs.writeFileSync(tmpPath, bundle.outputFiles[0].text, "utf8");
let mod;
try {
  mod = require(tmpPath);
} finally {
  if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
}
const { parseExcelBase64, exportEnterpriseReportExcel } = mod;

const sampleComponents = [
  { id: "c1", sku: "SKU-1", name: "ESP32 DevKit", category: "Microcontrollers", total_stock: 10, available_stock: 7, borrowed_stock: 3, unit_cost: 400, created_at: "2026-12-21T08:00:00Z" },
];
const sampleRequests = [
  { id: "r1", request_code: "REQ-1", component_id: "c1", component_name: "ESP32 DevKit", component_category: "Microcontrollers", component_sku: "SKU-1", quantity: 3, status: "approved", student_id: "s1", student_name: "Aarav", student_department: "CSE", approved_by_name: "Dr. Meena", requested_at: "2026-12-21T09:00:00Z", created_at: "2026-12-21T09:00:00Z" },
];

// 1 & 2 & 3: Inventory & Transaction multi-sheet Excel reports
for (const repType of ["Inventory Report", "Transaction Report"]) {
  const { blob } = exportEnterpriseReportExcel(repType, sampleComponents, sampleRequests, {
    generatedBy: "Test Admin",
    dateRangeText: "All Time",
    filtersSummary: "None",
    filename: "test.xlsx",
    download: false,
  });
  const b64 = Buffer.from(await blob.arrayBuffer()).toString("base64");
  const parsed = parseExcelBase64(b64);
  assert.deepEqual(parsed.sheetNames, [
    "Summary",
    "Inventory",
    "Borrow Transactions",
    "Return Transactions",
    "Request History",
    "Analytics",
  ]);
  const summarySheet = parsed.sheets[0];
  assert.ok(summarySheet.rows.some((r) => r.includes("Outstanding Stock (Units)") && r.includes("3")));
  const invSheet = parsed.sheets[1];
  assert.ok(invSheet.headers.includes("Outstanding Stock"));
  assert.ok(invSheet.rows[0].includes("ESP32 DevKit"));
}

// 4: Large workbook (350 rows)
const wbLarge = XLSX.utils.book_new();
const largeData = Array.from({ length: 350 }, (_, i) => ({
  ID: `COMP-${i + 1}`,
  Name: `Component ${i + 1}`,
  Qty: i + 10,
}));
XLSX.utils.book_append_sheet(wbLarge, XLSX.utils.json_to_sheet(largeData), "LargeSheet");
const largeB64 = Buffer.from(XLSX.write(wbLarge, { bookType: "xlsx", type: "buffer" })).toString("base64");
const parsedLarge = parseExcelBase64(largeB64);
assert.equal(parsedLarge.sheets[0].totalRows, 350);
assert.deepEqual(parsedLarge.sheets[0].headers, ["ID", "Name", "Qty"]);

// 5: Corrupted / empty Excel files throw clear errors
assert.throws(() => parseExcelBase64(""), /empty/i);
assert.throws(() => parseExcelBase64(Buffer.from("not an excel file").toString("base64")), /Invalid or corrupted/i);
assert.throws(() => parseExcelBase64(Buffer.from("PK\x03\x04corrupted_zip_bytes").toString("base64")), /corrupted|no worksheets/i);

// 6: EmailSendingPage static assertions for Excel preview, tabs, pagination, Download, and preserved formats
const emailSrc = fs.readFileSync(path.join(__dirname, "pages", "admin", "EmailSendingPage.tsx"), "utf8");
assert.ok(emailSrc.includes('ext === "xlsx" || ext === "xls"'), "EmailSendingPage must handle .xlsx and .xls");
assert.ok(emailSrc.includes("parseExcelBase64"), "EmailSendingPage must use parseExcelBase64");
assert.ok(emailSrc.includes("activeSheetIndex"), "EmailSendingPage must support switching worksheet tabs");
assert.ok(emailSrc.includes("excelPage"), "EmailSendingPage must paginate large Excel worksheets");
assert.ok(emailSrc.includes('previewContent.type === "pdf"'), "PDF preview must be preserved");
assert.ok(emailSrc.includes('previewContent.type === "image"'), "Image preview must be preserved");
assert.ok(emailSrc.includes('previewContent.type === "csv"'), "CSV preview must be preserved");
assert.ok(emailSrc.includes('previewContent.type === "text"'), "Text preview must be preserved");

console.log("ALL EXCEL PREVIEW TESTS PASSED");
