import readXlsxFile from "read-excel-file/universal-single-thread";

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

const MAX_EXCEL_DECODED_BYTES = 10 * 1024 * 1024; // 10 MiB safety ceiling

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = String(base64 || "").trim();
  if (!clean) {
    throw new Error("Excel file is empty.");
  }
  const estimatedBytes = Math.floor((clean.length * 3) / 4);
  if (estimatedBytes > MAX_EXCEL_DECODED_BYTES) {
    throw new Error("Excel file exceeds the 10 MB size limit.");
  }
  const binary =
    typeof atob === "function"
      ? atob(clean)
      : Buffer.from(clean, "base64").toString("binary");
  if (binary.length > MAX_EXCEL_DECODED_BYTES) {
    throw new Error("Excel file exceeds the 10 MB size limit.");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function formatCellValue(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? "" : val.toISOString().split("T")[0];
  }
  return String(val);
}

/**
 * Parses a base64-encoded .xlsx workbook into structured sheets
 * using `read-excel-file` (zero prototype-pollution/ReDoS SheetJS dependency).
 */
export async function parseExcelBase64(base64Content: string): Promise<ParsedExcelWorkbook> {
  const bytes = base64ToUint8Array(base64Content);

  // Basic ZIP header sanity check (OOXML .xlsx is a ZIP archive starting with PK\x03\x04)
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  if (!isZip) {
    throw new Error("Invalid or corrupted Excel file format.");
  }

  let rawSheets;
  try {
    rawSheets = await readXlsxFile(bytes);
  } catch {
    throw new Error("Unable to parse corrupted Excel workbook.");
  }

  if (!Array.isArray(rawSheets) || rawSheets.length === 0) {
    throw new Error("Excel workbook contains no worksheets.");
  }

  const sheets: ParsedExcelSheet[] = rawSheets.map((sheet, idx) => {
    const sheetName = sheet.sheet || `Sheet ${idx + 1}`;
    const aoa = Array.isArray(sheet.data) ? sheet.data : [];
    const maxCols = aoa.reduce((max, r) => Math.max(max, Array.isArray(r) ? r.length : 0), 0);
    if (aoa.length === 0 || maxCols === 0) {
      return { name: sheetName, headers: [], rows: [], totalRows: 0, totalCols: 0 };
    }

    const normalizeRow = (r: unknown[] | undefined): string[] => {
      const out: string[] = [];
      for (let c = 0; c < maxCols; c++) {
        const val = Array.isArray(r) && c < r.length ? r[c] : "";
        out.push(formatCellValue(val));
      }
      return out;
    };

    const headers = normalizeRow(aoa[0]).map((h, colIdx) => h || `Column ${colIdx + 1}`);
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
    sheetNames: sheets.map((s) => s.name),
    sheets,
  };
}
