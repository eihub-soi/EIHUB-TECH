import * as XLSX from "xlsx";

export interface ParsedExcelSheet {
  name: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  totalCols: number;
}

export interface ParsedExcelWorkbook {
  sheetNames: string[];
  sheets: ParsedExcelSheet[];
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = String(base64 || "").trim();
  if (!clean) {
    throw new Error("Excel file is empty.");
  }
  const binary =
    typeof atob === "function"
      ? atob(clean)
      : Buffer.from(clean, "base64").toString("binary");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Parses a base64-encoded .xlsx / .xls workbook into structured sheets
 * using SheetJS (`xlsx`), preserving formatted numbers, dates, and currency strings.
 */
export function parseExcelBase64(base64Content: string): ParsedExcelWorkbook {
  const bytes = base64ToUint8Array(base64Content);

  // Basic ZIP/OLE header sanity check so arbitrary/corrupt text isn't misread as CSV/HTML
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  const isOle =
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0;
  if (!isZip && !isOle) {
    throw new Error("Invalid or corrupted Excel file format.");
  }

  let wb: XLSX.WorkBook;
  try {
    wb = XLSX.read(bytes, { type: "array", cellDates: true });
  } catch {
    throw new Error("Unable to parse corrupted Excel workbook.");
  }

  if (!wb || !Array.isArray(wb.SheetNames) || wb.SheetNames.length === 0) {
    throw new Error("Excel workbook contains no worksheets.");
  }

  const sheets: ParsedExcelSheet[] = wb.SheetNames.map((sheetName) => {
    const ws = wb.Sheets[sheetName];
    if (!ws) {
      return { name: sheetName, headers: [], rows: [], totalRows: 0, totalCols: 0 };
    }
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      raw: false,
      defval: "",
    });

    const maxCols = aoa.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0);
    if (aoa.length === 0 || maxCols === 0) {
      return { name: sheetName, headers: [], rows: [], totalRows: 0, totalCols: 0 };
    }

    const normalizeRow = (r: unknown[] | undefined): string[] => {
      const out: string[] = [];
      for (let c = 0; c < maxCols; c++) {
        const val = Array.isArray(r) && c < r.length && r[c] !== null && r[c] !== undefined ? r[c] : "";
        out.push(String(val));
      }
      return out;
    };

    const headers = normalizeRow(aoa[0]).map((h, idx) => h || `Column ${idx + 1}`);
    const rows = aoa.slice(1).map((r) => normalizeRow(r));

    return {
      name: sheetName,
      headers,
      rows,
      totalRows: rows.length,
      totalCols: maxCols,
    };
  });

  return {
    sheetNames: wb.SheetNames,
    sheets,
  };
}
