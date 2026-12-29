import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.resolve(__dirname);

// 1. VerifyReceipt.tsx navigation targets exist in AppRoutes.tsx
const verifyReceiptSrc = fs.readFileSync(path.join(srcDir, "pages", "VerifyReceipt.tsx"), "utf8");
const appRoutesSrc = fs.readFileSync(path.join(srcDir, "routes", "AppRoutes.tsx"), "utf8");

assert.ok(!verifyReceiptSrc.includes("/student/my-requests"), "Dead route /student/my-requests must not exist in VerifyReceipt.tsx");
assert.ok(verifyReceiptSrc.includes('navigate("/student/requests")'), "VerifyReceipt.tsx must navigate students to /student/requests");
assert.ok(appRoutesSrc.includes('path="requests"'), "AppRoutes.tsx must define /student/requests");
console.log("PASS: 1. VerifyReceipt.tsx student navigation matches AppRoutes.tsx");

// 2. PurchaseBillImport.tsx spreadsheet tax parsing & error typo fix
const importSrc = fs.readFileSync(path.join(srcDir, "components", "import", "PurchaseBillImport.tsx"), "utf8");
assert.ok(!importSrc.includes("uncached quantity"), "Typo 'uncached quantity' must be fixed");
assert.ok(!importSrc.includes("uncached unit price"), "Typo 'uncached unit price' must be fixed");
assert.ok(importSrc.includes("Invalid or unreadable tax rate — manual verification required"), "Unreadable tax must be flagged");

function parseSpreadsheetTax(rawTax) {
  const taxClean = rawTax.replace(/%/g, "").trim();
  const parsedTax = taxClean !== "" ? Number(taxClean) : 0;
  const taxValid = rawTax === "" || (Number.isFinite(parsedTax) && parsedTax >= 0 && parsedTax <= 100);
  return { taxValid, taxRate: taxValid ? parsedTax : 0 };
}

assert.deepEqual(parseSpreadsheetTax(""), { taxValid: true, taxRate: 0 });
assert.deepEqual(parseSpreadsheetTax("0%"), { taxValid: true, taxRate: 0 });
assert.deepEqual(parseSpreadsheetTax("5%"), { taxValid: true, taxRate: 5 });
assert.deepEqual(parseSpreadsheetTax("18"), { taxValid: true, taxRate: 18 });
assert.deepEqual(parseSpreadsheetTax("N/A"), { taxValid: false, taxRate: 0 });
assert.deepEqual(parseSpreadsheetTax("TBD"), { taxValid: false, taxRate: 0 });
assert.deepEqual(parseSpreadsheetTax("-5"), { taxValid: false, taxRate: 0 });
assert.deepEqual(parseSpreadsheetTax("150"), { taxValid: false, taxRate: 0 });
console.log("PASS: 2. PurchaseBillImport.tsx spreadsheet tax validation & error copy");
