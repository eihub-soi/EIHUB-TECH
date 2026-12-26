import Papa from "papaparse";
import readXlsxFile from "read-excel-file/universal-single-thread";
import { parseBiff8Xls } from "./biff8Reader";
import { HEADER_ALIAS_MAP, normalizeImportHeader } from "./importColumnMapper";
import {
  extractPurchaseBillLocally,
  MAX_OCR_IMAGE_BYTES,
  verifyImageMagicBytes,
} from "./purchaseOcr";

export type UnifiedImportFormat =
  | "csv"
  | "xlsx"
  | "xlsm"
  | "xls"
  | "pdf"
  | "png"
  | "jpeg"
  | "webp"
  | "tiff";

export interface ParsedWorksheet {
  name: string;
  headers: string[];
  rows: string[][];
  totalRows: number;
  headerRowIndex: number;
  preHeaderLines?: string[];
  duplicateHeaders?: string[];
}

export interface UnifiedParseResult {
  filename: string;
  format: UnifiedImportFormat;
  fileHash: string;
  isOcr: boolean;
  ocrConfidence?: number;
  warnings: string[];
  sheets: ParsedWorksheet[];
}

export const MAX_SPREADSHEET_BYTES = 20 * 1024 * 1024; // 20 MiB

export async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function sanitizeImportedCell(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? "" : raw.toISOString().split("T")[0];
  }
  const str = String(raw).trim();
  if (!str) return "";
  // Preserve valid signed numbers (e.g. -5, -12.5) so numeric validation can inspect them
  if (/^[+-]?\d+(?:\.\d+)?$/.test(str)) {
    return str;
  }
  // Neutralize spreadsheet formula injection payloads (=CMD, +CMD, @SUM, -1+1)
  if (/^[=+\-@\t\r]/.test(str)) {
    return str.replace(/^[=+\-@\t\r]+/, "").trim();
  }
  return str;
}

export function findBestHeaderRowIndex(matrix: string[][]): number {
  const limit = Math.min(matrix.length, 10);
  let bestIdx = 0;
  let bestScore = -1;

  for (let i = 0; i < limit; i++) {
    const row = matrix[i] || [];
    const nonEmpty = row.filter((c) => c.trim().length > 0);
    if (nonEmpty.length === 0) continue;

    let aliasHits = 0;
    for (const cell of nonEmpty) {
      const norm = normalizeImportHeader(cell);
      if (HEADER_ALIAS_MAP[norm]) aliasHits++;
    }

    const score = aliasHits * 10 + nonEmpty.length;
    if (aliasHits > 0 && score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  // Fallback to first non-empty row if no known aliases matched
  if (bestScore < 0) {
    const firstNonEmpty = matrix.findIndex((r) => r.some((c) => c.trim().length > 0));
    return firstNonEmpty >= 0 ? firstNonEmpty : 0;
  }
  return bestIdx;
}

function matrixToWorksheet(name: string, rawMatrix: string[][]): ParsedWorksheet {
  const nonEmptyRows = rawMatrix
    .map((r) => r.map((c) => sanitizeImportedCell(c)))
    .filter((r) => r.some((c) => c.length > 0));

  if (nonEmptyRows.length === 0) {
    return { name, headers: [], rows: [], totalRows: 0, headerRowIndex: 0 };
  }

  const headerIdx = findBestHeaderRowIndex(nonEmptyRows);
  const rawHeaders = nonEmptyRows[headerIdx] || [];
  const maxCols = Math.max(
    rawHeaders.length,
    ...nonEmptyRows.slice(headerIdx + 1).map((r) => r.length),
  );
  const headers = Array.from({ length: maxCols }, (_, i) =>
    (rawHeaders[i] || "").replace(/^\uFEFF/, "").trim() || `Column ${i + 1}`,
  );
  const dataRows = nonEmptyRows
    .slice(headerIdx + 1)
    .map((r) => Array.from({ length: maxCols }, (_, i) => r[i] ?? ""))
    .filter((r) => r.some((c) => c.length > 0));

  const preHeaderLines = nonEmptyRows
    .slice(0, headerIdx)
    .map((r) => r.filter((c) => c.length > 0).join(" "))
    .filter((line) => line.length > 0);

  const seenMapped = new Set<string>();
  const duplicateHeaders: string[] = [];
  for (const h of headers) {
    const mapped = HEADER_ALIAS_MAP[normalizeImportHeader(h)];
    if (mapped) {
      if (seenMapped.has(mapped)) duplicateHeaders.push(h);
      seenMapped.add(mapped);
    }
  }

  return {
    name,
    headers,
    rows: dataRows,
    totalRows: dataRows.length,
    headerRowIndex: headerIdx,
    preHeaderLines,
    duplicateHeaders: duplicateHeaders.length > 0 ? duplicateHeaders : undefined,
  };
}

function parseXmlOrHtmlTable(text: string): string[][] {
  if (typeof DOMParser === "undefined") return [];
  const isHtml = /<table[\s>]/i.test(text);
  const doc = new DOMParser().parseFromString(
    text,
    isHtml ? "text/html" : "application/xml",
  );
  const rowSelector = isHtml ? "tr" : "Row";
  const cellSelector = isHtml ? "th, td" : "Cell";
  const trs = Array.from(doc.querySelectorAll(rowSelector));
  return trs
    .map((tr) =>
      Array.from(tr.querySelectorAll(cellSelector)).map((cell) =>
        (cell.textContent || "").trim(),
      ),
    )
    .filter((r) => r.some((c) => c.length > 0));
}

export function detectImportFormat(file: File, bytes: Uint8Array): UnifiedImportFormat {
  const name = (file.name || "").toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  const mime = (file.type || "").toLowerCase();

  if (ext === "pdf" || mime === "application/pdf") {
    if (!verifyImageMagicBytes(bytes, "application/pdf")) {
      throw new Error("Invalid or corrupted PDF file (header mismatch).");
    }
    return "pdf";
  }
  if (ext === "png" || mime === "image/png") {
    if (!verifyImageMagicBytes(bytes, "image/png")) {
      throw new Error("Invalid or corrupted PNG image (magic-byte mismatch).");
    }
    return "png";
  }
  if (ext === "jpg" || ext === "jpeg" || mime === "image/jpeg") {
    if (!verifyImageMagicBytes(bytes, "image/jpeg")) {
      throw new Error("Invalid or corrupted JPEG image (magic-byte mismatch).");
    }
    return "jpeg";
  }
  if (ext === "webp" || mime === "image/webp") {
    if (!verifyImageMagicBytes(bytes, "image/webp")) {
      throw new Error("Invalid or corrupted WEBP image (magic-byte mismatch).");
    }
    return "webp";
  }
  if (ext === "tif" || ext === "tiff" || mime === "image/tiff" || mime === "image/x-tiff") {
    if (!verifyImageMagicBytes(bytes, "image/tiff")) {
      throw new Error("Invalid or corrupted TIFF image (magic-byte mismatch).");
    }
    return "tiff";
  }
  if (ext === "xlsx" || ext === "xlsm") {
    const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b;
    if (!isZip) {
      throw new Error(`Invalid or corrupted .${ext} workbook.`);
    }
    return ext === "xlsm" ? "xlsm" : "xlsx";
  }
  if (ext === "xls") {
    return "xls";
  }
  if (ext === "csv" || mime === "text/csv") {
    if (bytes.slice(0, 512).includes(0)) {
      throw new Error("Binary content detected in CSV file.");
    }
    return "csv";
  }
  throw new Error(
    "Unsupported file format. Supported: .csv, .xlsx, .xlsm, .xls, .pdf, .jpg, .jpeg, .png, .webp, .tif, .tiff",
  );
}

export async function parseImportFileUnified(
  file: File,
  options: { allowOcr?: boolean; signal?: AbortSignal } = {},
): Promise<UnifiedParseResult> {
  if (!file || file.size === 0) {
    throw new Error("Uploaded file is empty.");
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const format = detectImportFormat(file, bytes);
  const fileHash = await computeSha256Hex(buffer);

  if (format === "pdf" || format === "png" || format === "jpeg" || format === "webp" || format === "tiff") {
    if (!options.allowOcr) {
      throw new Error("OCR files must be processed through an OCR-enabled import flow.");
    }
    if (file.size > MAX_OCR_IMAGE_BYTES) {
      throw new Error("OCR file exceeds 5 MiB size limit.");
    }
    const ocrResult = await extractPurchaseBillLocally(file, options.signal);
    const headers = ["Component Name", "Category", "Quantity", "Unit", "Description"];
    const rows = ocrResult.line_items.map((item) => [
      item.item_name,
      item.category || "General",
      String(item.quantity ?? 0),
      item.unit || "pcs",
      item.description || "",
    ]);
    return {
      filename: file.name,
      format,
      fileHash,
      isOcr: true,
      ocrConfidence: ocrResult.ocr_confidence,
      warnings: ocrResult.warnings,
      sheets: [
        {
          name: "OCR Extracted Items",
          headers,
          rows,
          totalRows: rows.length,
          headerRowIndex: 0,
        },
      ],
    };
  }

  if (file.size > MAX_SPREADSHEET_BYTES) {
    throw new Error("Spreadsheet file exceeds 20 MiB size limit.");
  }

  if (format === "csv") {
    const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
    const parsed = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
    const rawMatrix = (parsed.data || []).map((r) =>
      Array.isArray(r) ? r.map((c) => String(c ?? "")) : [],
    );
    const ws = matrixToWorksheet("CSV Sheet", rawMatrix);
    const csvWarnings = (parsed.errors || []).map(
      (e) => `CSV row ${typeof e.row === "number" ? e.row + 1 : "?"}: ${e.message}`,
    );
    if (ws.duplicateHeaders?.length) {
      csvWarnings.push(`Duplicate/ambiguous column headers detected: ${ws.duplicateHeaders.join(", ")}`);
    }
    return {
      filename: file.name,
      format,
      fileHash,
      isOcr: false,
      warnings: csvWarnings,
      sheets: [ws],
    };
  }

  if (format === "xls") {
    const isBiff8 =
      bytes.length >= 8 &&
      bytes[0] === 0xd0 &&
      bytes[1] === 0xcf &&
      bytes[2] === 0x11 &&
      bytes[3] === 0xe0;
    if (isBiff8) {
      const biffSheets = parseBiff8Xls(bytes);
      const sheets: ParsedWorksheet[] = biffSheets.map((s) =>
        matrixToWorksheet(s.name, s.rows),
      );
      return {
        filename: file.name,
        format,
        fileHash,
        isOcr: false,
        warnings: [],
        sheets,
      };
    }
    if (bytes.slice(0, 512).includes(0)) {
      throw new Error("Invalid or corrupted binary .xls workbook (not valid BIFF8 or XML/HTML spreadsheet).");
    }
    const text = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
    const isXmlOrHtml = /<(?:table|workbook|\?xml)/i.test(text.slice(0, 1024));
    if (!isXmlOrHtml) {
      throw new Error("Unsupported or corrupted .xls file (expected BIFF8 binary or XML/HTML spreadsheet).");
    }
    const rawMatrix = parseXmlOrHtmlTable(text);
    const ws = matrixToWorksheet("Sheet 1", rawMatrix);
    return {
      filename: file.name,
      format,
      fileHash,
      isOcr: false,
      warnings: [],
      sheets: [ws],
    };
  }

  // .xlsx / .xlsm (multi-sheet OOXML)
  const rawSheets = await readXlsxFile(bytes);
  if (!Array.isArray(rawSheets) || rawSheets.length === 0) {
    throw new Error("Excel workbook contains no worksheets.");
  }

  const sheets: ParsedWorksheet[] = rawSheets.map((s, idx) => {
    const sheetName = s.sheet || `Sheet ${idx + 1}`;
    const aoa = Array.isArray(s.data) ? s.data : [];
    const matrix = aoa.map((row) =>
      Array.isArray(row) ? row.map((cell) => sanitizeImportedCell(cell)) : [],
    );
    return matrixToWorksheet(sheetName, matrix);
  });

  return {
    filename: file.name,
    format,
    fileHash,
    isOcr: false,
    warnings: [],
    sheets,
  };
}
