import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// Bundle pure TypeScript utilities via esbuild for Node execution
const jspdfShimPlugin = {
  name: "jspdf-node-default-shim",
  setup(build) {
    build.onResolve({ filter: /^jspdf$/ }, () => ({ path: "jspdf", namespace: "jspdf-shim" }));
    build.onResolve({ filter: /^jspdf-autotable$/ }, () => ({ path: "jspdf-autotable", namespace: "autotable-shim" }));
    build.onLoad({ filter: /.*/, namespace: "jspdf-shim" }, () => ({
      contents: `import * as jspdfMod from ${JSON.stringify(path.join(__dirname, "..", "node_modules", "jspdf", "dist", "jspdf.node.min.js"))}; const Ctor = jspdfMod.jsPDF || jspdfMod.default || jspdfMod; export default Ctor; export { Ctor as jsPDF };`,
      loader: "js",
      resolveDir: __dirname,
    }));
    build.onLoad({ filter: /.*/, namespace: "autotable-shim" }, () => ({
      contents: `import * as atMod from ${JSON.stringify(path.join(__dirname, "..", "node_modules", "jspdf-autotable", "dist", "jspdf.plugin.autotable.min.js"))}; const fn = atMod.autoTable || atMod.default || atMod; export default fn; export { fn as autoTable };`,
      loader: "js",
      resolveDir: __dirname,
    }));
  },
};

const bundle = await esbuild.build({
  stdin: {
    contents: `
      export * from "./utils/reportFilters";
      export * from "./utils/reportAnalytics";
      export * from "./utils/excelExport";
      export * from "./utils/pdfGenerator";
    `,
    resolveDir: __dirname,
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  packages: "external",
  plugins: [jspdfShimPlugin],
  write: false,
});

const tmpBundlePath = path.join(__dirname, ".tmp_report_bundle.cjs");
fs.writeFileSync(tmpBundlePath, bundle.outputFiles[0].text, "utf8");
let mod;
try {
  mod = require(tmpBundlePath);
} finally {
  if (fs.existsSync(tmpBundlePath)) fs.unlinkSync(tmpBundlePath);
}
const {
  resolveDatePresetRange,
  filterReportComponents,
  filterReportRequests,
  formatReportDateRangeText,
  formatReportFiltersSummary,
  computeReportAnalytics,
  exportEnterpriseReportExcel,
  exportLaboratoryComponentListExcel,
  generateEnterpriseReportPdf,
} = mod;

// 1. Static source verification: CSV and SQL removed, Email wired to full report
const reportsSrc = fs.readFileSync(path.join(__dirname, "pages", "admin", "ReportsAnalytics.tsx"), "utf8");
const emailSrc = fs.readFileSync(path.join(__dirname, "pages", "admin", "EmailSendingPage.tsx"), "utf8");

assert.equal(reportsSrc.includes("handleExportCsv"), false, "CSV handler must be removed from ReportsAnalytics.tsx");
assert.equal(reportsSrc.includes("handleExportSql"), false, "SQL handler must be removed from ReportsAnalytics.tsx");
assert.equal(reportsSrc.includes("downloadReportCsv"), false, "downloadReportCsv import must be removed");
assert.equal(reportsSrc.includes("downloadReportSql"), false, "downloadReportSql import must be removed");
assert.equal(reportsSrc.includes("> CSV<"), false, "CSV button must be removed");
assert.equal(reportsSrc.includes("> SQL<"), false, "SQL button must be removed");
assert.ok(reportsSrc.includes("Preview Report"), "Preview Report button must remain");
assert.ok(reportsSrc.includes("Download PDF"), "Download PDF button must remain");
assert.ok(reportsSrc.includes("Export Excel"), "Export Excel button must remain");
assert.ok(reportsSrc.includes("Print Report"), "Print Report button must remain");
assert.ok(reportsSrc.includes("Email"), "Email button must remain");
assert.ok(reportsSrc.includes("attach_xlsx"), "ReportsAnalytics Email modal must support Excel (.xlsx)");
assert.ok(reportsSrc.includes("department: appliedDepartment"), "ReportsAnalytics must pass department filter to Email");
assert.ok(reportsSrc.includes("student: appliedStudent"), "ReportsAnalytics must pass student filter to Email");
assert.ok(reportsSrc.includes("faculty: appliedFaculty"), "ReportsAnalytics must pass faculty filter to Email");
assert.ok(reportsSrc.includes("status: appliedStatus"), "ReportsAnalytics must pass status filter to Email");
assert.ok(reportsSrc.includes("stock_condition: appliedStockCondition"), "ReportsAnalytics must pass stock_condition filter to Email");
assert.ok(reportsSrc.includes("SearchableSelect"), "ReportsAnalytics must use SearchableSelect for all filter dropdowns");
assert.ok(reportsSrc.includes("Advanced Filters"), "ReportsAnalytics must include expandable Advanced Filters");
assert.ok(reportsSrc.includes("Apply Filters"), "ReportsAnalytics must include Apply Filters button");
assert.ok(reportsSrc.includes("Reset All"), "ReportsAnalytics must include Reset All button");

assert.equal(emailSrc.includes("/api/admin/reports/preview-pdf"), false, "EmailSendingPage must NOT fetch component-only preview-pdf");
assert.ok(emailSrc.includes("generateEnterpriseReportPdf"), "EmailSendingPage must generate full Enterprise PDF");
assert.ok(emailSrc.includes("exportEnterpriseReportExcel"), "EmailSendingPage must generate full Enterprise Excel");
assert.ok(emailSrc.includes("filterReportComponents"), "EmailSendingPage must reuse shared filterReportComponents");
assert.ok(emailSrc.includes("filterReportRequests"), "EmailSendingPage must reuse shared filterReportRequests");

// 2. Test dataset covering multiple dates, categories, components, departments, students, faculty, and statuses
const fixedNow = new Date("2026-12-21T10:00:00");
const components = [
  { id: "c1", sku: "SKU-1", name: "ESP32 DevKit", category: "Microcontrollers", total_stock: 10, available_stock: 7, borrowed_stock: 3, unit_cost: 400, created_at: "2026-12-21T08:00:00Z" },
  { id: "c2", sku: "SKU-2", name: "DHT22 Sensor", category: "Sensors", total_stock: 20, available_stock: 20, borrowed_stock: 0, unit_cost: 150, created_at: "2026-12-17T08:00:00Z" },
  { id: "c3", sku: "SKU-3", name: "Arduino Uno", category: "Microcontrollers", total_stock: 15, available_stock: 10, borrowed_stock: 5, unit_cost: 500, created_at: "2026-12-02T08:00:00Z" },
  { id: "c4", sku: "SKU-4", name: "L298N Driver", category: "Actuators", total_stock: 8, available_stock: 8, borrowed_stock: 0, unit_cost: 200, created_at: "2026-06-15T08:00:00Z" },
  { id: "c5", sku: "SKU-5", name: "Legacy Relay", category: "Actuators", total_stock: 5, available_stock: 5, borrowed_stock: 0, unit_cost: 100, created_at: "2025-11-10T08:00:00Z" },
];

const requests = [
  { id: "r1", request_code: "REQ-1", component_id: "c1", component_name: "ESP32 DevKit", component_category: "Microcontrollers", component_sku: "SKU-1", quantity: 3, status: "approved", student_id: "s1", student_name: "Aarav", student_department: "CSE", approved_by_name: "Dr. Meena", requested_at: "2026-12-21T09:00:00Z", created_at: "2026-12-21T09:00:00Z" },
  { id: "r2", request_code: "REQ-2", component_id: "c2", component_name: "DHT22 Sensor", component_category: "Sensors", component_sku: "SKU-2", quantity: 2, status: "pending", student_id: "s2", student_name: "Priya", student_department: "ECE", approved_by_name: "", requested_at: "2026-12-17T09:00:00Z", created_at: "2026-12-17T09:00:00Z" },
  { id: "r3", request_code: "REQ-3", component_id: "c3", component_name: "Arduino Uno", component_category: "Microcontrollers", component_sku: "SKU-3", quantity: 5, status: "returned", student_id: "s1", student_name: "Aarav", student_department: "CSE", approved_by_name: "Dr. Ravi", return_reviewed_by_name: "Dr. Meena", requested_at: "2026-12-02T09:00:00Z", returned_at: "2026-12-05T09:00:00Z", created_at: "2026-12-02T09:00:00Z" },
  { id: "r4", request_code: "REQ-4", component_id: "c4", component_name: "L298N Driver", component_category: "Actuators", component_sku: "SKU-4", quantity: 1, status: "rejected", student_id: "s3", student_name: "Kiran", student_department: "EEE", approved_by_name: "Dr. Ravi", requested_at: "2026-06-15T09:00:00Z", created_at: "2026-06-15T09:00:00Z" },
  { id: "r5", request_code: "REQ-5", component_id: "c5", component_name: "Legacy Relay", component_category: "Actuators", component_sku: "SKU-5", quantity: 1, status: "returned", student_id: "s3", student_name: "Kiran", student_department: "EEE", approved_by_name: "Dr. Ravi", requested_at: "2025-11-10T09:00:00Z", returned_at: "2025-11-12T09:00:00Z", created_at: "2025-11-10T09:00:00Z" },
];

const runCase = (label, criteria) => {
  const fc = filterReportComponents(components, criteria);
  const fr = filterReportRequests(requests, criteria);
  const an = computeReportAnalytics(fc, fr);
  return { label, fc, fr, an };
};

// Case 1: All Time + Inventory Report
const c1 = runCase("All Time", {});
assert.equal(c1.fc.length, 5);
assert.equal(c1.fr.length, 5);

// Case 2: Today + Inventory Report (inventory snapshot includes components created on/before toDate)
const todayRange = resolveDatePresetRange("today", fixedNow);
const c2 = runCase("Today", todayRange);
assert.deepEqual(c2.fc.map((x) => x.id), ["c1", "c2", "c3", "c4", "c5"]);
assert.deepEqual(c2.fr.map((x) => x.id), ["r1"]);

// Case 3: Last 7 Days + Transaction Report
const last7Range = resolveDatePresetRange("last7", fixedNow);
const c3 = runCase("Last 7 Days", last7Range);
assert.deepEqual(c3.fc.map((x) => x.id), ["c1", "c2", "c3", "c4", "c5"]);
assert.deepEqual(c3.fr.map((x) => x.id), ["r1", "r2"]);

// Case 4: Last 30 Days + Request Report
const last30Range = resolveDatePresetRange("last30", fixedNow);
const c4 = runCase("Last 30 Days", last30Range);
assert.deepEqual(c4.fc.map((x) => x.id), ["c1", "c2", "c3", "c4", "c5"]);
assert.deepEqual(c4.fr.map((x) => x.id), ["r1", "r2", "r3"]);

// Case 5: This Month + Inventory Report
const thisMonthRange = resolveDatePresetRange("thisMonth", fixedNow);
const c5 = runCase("This Month", thisMonthRange);
assert.deepEqual(c5.fc.map((x) => x.id), ["c1", "c2", "c3", "c4", "c5"]);
assert.deepEqual(c5.fr.map((x) => x.id), ["r1", "r2", "r3"]);

// Case 6: This Year + Transaction Report
const thisYearRange = resolveDatePresetRange("thisYear", fixedNow);
const c6 = runCase("This Year", thisYearRange);
assert.deepEqual(c6.fc.map((x) => x.id), ["c1", "c2", "c3", "c4", "c5"]);
assert.deepEqual(c6.fr.map((x) => x.id), ["r1", "r2", "r3", "r4"]);

// Case 7: Custom Range + Inventory Report (excludes c1 created on 2026-12-21 > 2026-12-18)
const c7 = runCase("Custom Range", { fromDate: "2026-06-01", toDate: "2026-12-18" });
assert.deepEqual(c7.fc.map((x) => x.id), ["c2", "c3", "c4", "c5"]);
assert.deepEqual(c7.fr.map((x) => x.id), ["r2", "r3", "r4"]);

// Case 8: Department filter
const c8 = runCase("Department CSE", { department: "CSE" });
assert.deepEqual(c8.fr.map((x) => x.id), ["r1", "r3"]);

// Case 9: Student filter
const c9 = runCase("Student Priya", { student: "Priya" });
assert.deepEqual(c9.fr.map((x) => x.id), ["r2"]);

// Case 10: Faculty / Approver filter (matches approved_by_name OR return_reviewed_by_name)
const c10 = runCase("Faculty Dr. Meena", { faculty: "Dr. Meena" });
assert.deepEqual(c10.fr.map((x) => x.id), ["r1", "r3"]);

// Case 11: Component and Category filters
const c11a = runCase("Category Microcontrollers", { category: "Microcontrollers" });
assert.deepEqual(c11a.fc.map((x) => x.id), ["c1", "c3"]);
assert.deepEqual(c11a.fr.map((x) => x.id), ["r1", "r3"]);
const c11b = runCase("Component Arduino Uno", { category: "Microcontrollers", component: "Arduino Uno" });
assert.deepEqual(c11b.fc.map((x) => x.id), ["c3"]);
assert.deepEqual(c11b.fr.map((x) => x.id), ["r3"]);

// Case 12: Transaction status filter
const c12 = runCase("Status pending", { status: "pending" });
assert.deepEqual(c12.fr.map((x) => x.id), ["r2"]);

// Case 13: Multiple filters applied together (Last 30 Days + CSE + Dr. Meena + returned)
const c13 = runCase("Combined Filters", {
  ...last30Range,
  department: "CSE",
  faculty: "Dr. Meena",
  status: "returned",
});
assert.deepEqual(c13.fr.map((x) => x.id), ["r3"]);
assert.equal(formatReportFiltersSummary({ ...last30Range, department: "CSE", faculty: "Dr. Meena", status: "returned" }), "Dept: CSE, Faculty: Dr. Meena, Status: returned");
assert.ok(formatReportDateRangeText(last30Range.fromDate, last30Range.toDate).includes("22 Nov 2026"));

// 3. Verify full Enterprise PDF & Excel generation for filtered email attachments
const pdfDoc = generateEnterpriseReportPdf(
  "Transaction Report",
  c13.fc,
  c13.fr,
  { totalComponents: c13.an.kpis.totalComponents, availableStock: c13.an.kpis.availableStock, borrowedStock: c13.an.kpis.borrowedStock, activeUsers: 10, totalStudents: 8, totalFaculty: 2, pendingRequests: 0, approvedRequests: 0 },
  "faculty",
  false,
  formatReportDateRangeText(last30Range.fromDate, last30Range.toDate),
  {
    generatedBy: "Test Faculty (faculty)",
    filtersSummary: formatReportFiltersSummary({ department: "CSE", faculty: "Dr. Meena", status: "returned" }),
    filename: "test.pdf",
  },
);
const pdfArrayBuf = pdfDoc.output("arraybuffer");
assert.ok(pdfArrayBuf.byteLength > 5000, "Generated Enterprise PDF must be a complete multi-section document");

const xlsxRes = await exportEnterpriseReportExcel(
  "Transaction Report",
  c13.fc,
  c13.fr,
  {
    generatedBy: "Test Faculty (faculty)",
    dateRangeText: formatReportDateRangeText(last30Range.fromDate, last30Range.toDate),
    filtersSummary: formatReportFiltersSummary({ department: "CSE", faculty: "Dr. Meena", status: "returned" }),
    filename: "test.xlsx",
    download: false,
  },
);
assert.ok(xlsxRes.blob && xlsxRes.blob.size > 3000, "Generated Enterprise Excel workbook must be non-empty");

// 4. Verify Download Component List button & single-sheet current component snapshot export
assert.ok(reportsSrc.includes("Download Component List"), "Download Component List button must exist");
assert.ok(reportsSrc.includes('fetchAllPaginated("/api/components")'), "Download Component List must fetch live /api/components");

// 5. Verify large-dataset multi-page PDF pagination (65+ components, 65+ requests/returns)
const manyComponents = Array.from({ length: 65 }, (_, i) => ({
  id: `comp_pg_${i + 1}`,
  sku: `SKU-${String(i + 1).padStart(3, "0")}`,
  name: `Test Microcontroller Module #${i + 1}`,
  category: i % 2 === 0 ? "Microcontrollers" : "Sensors",
  total_stock: 20,
  available_stock: 15,
  borrowed_stock: 5,
  location: `Lab A, Shelf ${(i % 5) + 1}`,
  cabinet: "Lab A",
  shelf: `Shelf ${(i % 5) + 1}`,
  unit_cost: 250,
}));
const manyRequests = Array.from({ length: 65 }, (_, i) => ({
  id: `req_pg_${i + 1}`,
  request_code: `REQ-${7000 + i}`,
  student_id: `stu_${i + 1}`,
  student_name: `Student ${i + 1}`,
  student_register_no: `24CS${String(i + 1).padStart(3, "0")}`,
  student_department: "CSE",
  component_id: `comp_pg_${(i % 65) + 1}`,
  component_name: `Test Microcontroller Module #${(i % 65) + 1}`,
  component_sku: `SKU-${String((i % 65) + 1).padStart(3, "0")}`,
  component_category: "Microcontrollers",
  quantity: 2,
  status: i % 3 === 0 ? "returned" : "approved",
  purpose: `Project Purpose: IoT Sensor Node #${i + 1}\nTo Date: 2026-12-30`,
  requested_at: "2026-12-10T10:00:00Z",
  approved_at: "2026-12-10T11:00:00Z",
  approved_by_name: "Dr. Meena",
  returned_at: i % 3 === 0 ? "2026-12-15T12:00:00Z" : null,
  return_reviewed_by_name: i % 3 === 0 ? "Admin User" : "",
  return_condition: i % 3 === 0 ? "Good Working Condition" : "",
  created_at: "2026-12-10T10:00:00Z",
}));
const largePdf = generateEnterpriseReportPdf(
  "Complete Inventory & Transaction Report",
  manyComponents,
  manyRequests,
  { totalComponents: 1300, availableStock: 975, borrowedStock: 325, activeUsers: 100, totalStudents: 80, totalFaculty: 20, pendingRequests: 0, approvedRequests: 65 },
  "admin",
  false,
  "All Time (First to Latest)",
  { generatedBy: "Admin User (admin)", filtersSummary: "None", filename: "large-test.pdf" },
);
const totalLargePages = largePdf.getNumberOfPages();
assert.ok(totalLargePages >= 10, `Expected multi-page PDF (>= 10 pages) for 65+ records across sections, got ${totalLargePages}`);
const page1Text = JSON.stringify(largePdf.internal.pages[1] || []);
const lastPageText = JSON.stringify(largePdf.internal.pages[totalLargePages] || []);
assert.ok(page1Text.includes(`Page 1 of ${totalLargePages}`), "Page 1 footer must show Page 1 of total");
assert.ok(lastPageText.includes(`Page ${totalLargePages} of ${totalLargePages}`), "Last page footer must show Page N of total");
assert.ok(lastPageText.includes("School Of Innovation"), "PDF must use School Of Innovation");
assert.ok(!lastPageText.includes("Confidential") && !lastPageText.includes("Generated Automatically"), "Confidential and Generated Automatically must be removed");
assert.ok(!lastPageText.includes("OFFICIAL SEAL") && !lastPageText.includes("INSTITUTIONAL VERIFICATION"), "Final verification/signature page must be removed");
assert.ok(reportsSrc.includes("exportLaboratoryComponentListExcel"), "Download Component List must use exportLaboratoryComponentListExcel");

const compListRes = await exportLaboratoryComponentListExcel(components, { download: false });
assert.deepEqual(compListRes.sheetNames, ["Laboratory Component List"], "Component List Excel must contain ONLY the Laboratory Component List sheet");
assert.ok(compListRes.blob && compListRes.blob.size > 2000, "Component List Excel blob must be non-empty");

// 5. Verify Outstanding Stock replaces Borrowed Stock in ReportsAnalytics, PDF, Excel, and Email
assert.equal(c1.an.kpis.outstandingStock, 3, "All Time Outstanding Stock must be Total Issued (3 + 5 = 8) - Accepted Returned (5) = 3");
assert.equal(c13.an.kpis.outstandingStock, 0, "Returned-only filter must have 0 Outstanding Stock");
assert.ok(reportsSrc.includes('"OUTSTANDING"'), "ReportsAnalytics must display OUTSTANDING KPI card");
assert.equal(reportsSrc.includes('"BORROWED"'), false, "ReportsAnalytics must not display BORROWED KPI card");

const pdfSrc = fs.readFileSync(path.join(__dirname, "utils", "pdfGenerator.ts"), "utf8");
assert.ok(pdfSrc.includes('"OUTSTANDING"'), "PDF report must display OUTSTANDING KPI card");
assert.equal(pdfSrc.includes('"BORROWED"'), false, "PDF report must not display BORROWED KPI card");

const excelSrc = fs.readFileSync(path.join(__dirname, "utils", "excelExport.ts"), "utf8");
assert.ok(excelSrc.includes("Outstanding Stock (Units)"), "Excel Summary must use Outstanding Stock (Units)");
assert.equal(excelSrc.includes("Borrowed Stock (Units)"), false, "Excel Summary must not use Borrowed Stock (Units)");
assert.ok(excelSrc.includes('"Outstanding Stock"'), "Excel Inventory sheet must use Outstanding Stock column");

assert.ok(emailSrc.includes("Outstanding Stock:"), "Email body must use Outstanding Stock");
assert.equal(emailSrc.includes("Borrowed Stock:"), false, "Email body must not use Borrowed Stock");

// 6. Stock Condition filter + 1,200+ components & 1,200+ students large-dataset filtering benchmark
const condComponents = [
  { id: "sc1", name: "Oscilloscope A", category: "Test Equipment", total_stock: 4, available_stock: 3, stock_condition: "New" },
  { id: "sc2", name: "Oscilloscope B", category: "Test Equipment", total_stock: 2, available_stock: 1, stock_condition: "Refurbished" },
  { id: "sc3", name: "Multimeter C", category: "Test Equipment", total_stock: 5, available_stock: 2, stock_condition: "Damaged / Repair" },
];
const condRequests = [
  { id: "sr1", component_name: "Oscilloscope A", component_category: "Test Equipment", student_name: "Alice", student_department: "ECE", status: "approved", requested_at: "2026-12-20T09:00:00Z" },
  { id: "sr2", component_name: "Multimeter C", component_category: "Test Equipment", student_name: "Bob", student_department: "CSE", status: "approved", requested_at: "2026-12-20T09:00:00Z" },
];
assert.equal(filterReportComponents(condComponents, { stockCondition: "Refurbished" }).length, 1);
assert.equal(filterReportRequests(condRequests, { stockCondition: "Damaged / Repair" }, condComponents).length, 1);
assert.ok(formatReportFiltersSummary({ stockCondition: "Refurbished" }).includes("Condition: Refurbished"));

const largeComponents = Array.from({ length: 1200 }, (_, i) => ({
  id: `lc-${i}`,
  name: `Component ${String(1200 - i).padStart(4, "0")}`,
  category: i % 4 === 0 ? "Sensors" : i % 4 === 1 ? "Actuators" : i % 4 === 2 ? "Microcontrollers" : "Power",
  total_stock: 10,
  available_stock: 8,
  stock_condition: i % 5 === 0 ? "Refurbished" : "New",
}));
const largeRequests = Array.from({ length: 1200 }, (_, i) => ({
  id: `lr-${i}`,
  component_name: largeComponents[i].name,
  component_category: largeComponents[i].category,
  student_name: `Student ${String(1200 - i).padStart(4, "0")}`,
  student_department: i % 3 === 0 ? "ECE" : i % 3 === 1 ? "CSE" : "EEE",
  approved_by_name: i % 2 === 0 ? "Dr. Alpha" : "Prof. Beta",
  status: i % 2 === 0 ? "approved" : "returned",
  requested_at: "2026-12-20T10:00:00Z",
}));

const t0 = performance.now();
const largeFilteredComps = filterReportComponents(largeComponents, { category: "Sensors", stockCondition: "Refurbished" });
const largeFilteredReqs = filterReportRequests(largeRequests, { department: "EEE", student: "Student 0001" }, largeComponents);
const elapsedMs = performance.now() - t0;
assert.equal(largeFilteredComps.length, 60, "1,200-component multi-filter (1/4 * 1/5 = 60) must be exact");
assert.equal(largeFilteredReqs.length, 1, "1,200-student multi-filter must locate exact student");
assert.ok(elapsedMs < 200, `1,200-record filtering should be fast (got ${elapsedMs.toFixed(2)}ms)`);

console.log(`ALL 14 REPORT FILTER, STOCK CONDITION, LARGE-DATASET (1200+), PDF, EXCEL & EMAIL TESTS PASSED (${elapsedMs.toFixed(2)}ms)`);
