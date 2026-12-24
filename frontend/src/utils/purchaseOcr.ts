import { createWorker } from "tesseract.js";
import * as pdfjsLib from "pdfjs-dist";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/ocr/pdf.worker.min.mjs";

export const MAX_OCR_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_OCR_PDF_PAGES = 5;
export const ALLOWED_OCR_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/tiff",
  "image/x-tiff",
  "application/pdf",
]);

export type ExtractionStatus =
  | "not_completed"
  | "failed"
  | "completed_no_items"
  | "completed";

export function verifyImageMagicBytes(bytes: Uint8Array, mime: string): boolean {
  if (mime === "image/png") {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    );
  }
  if (mime === "image/jpeg") {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mime === "image/webp") {
    if (bytes.length < 12) return false;
    return (
      String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" &&
      String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP"
    );
  }
  if (mime === "image/tiff" || mime === "image/x-tiff") {
    if (bytes.length < 4) return false;
    const isLittleEndian = bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
    const isBigEndian = bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
    return isLittleEndian || isBigEndian;
  }
  if (mime === "application/pdf") {
    return bytes.length >= 5 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) === "%PDF-";
  }
  return false;
}

export interface ParsedLineItem {
  source_page: number;
  source_row_index: number;
  serial_number: number | null;
  item_name: string;
  original_item_name: string;
  description: string;
  category: string;
  quantity: number;
  unit_price: number;
  gross_amount: number;
  discount: number;
  discount_amount: number;
  taxable_value: number;
  tax_rate: number;
  gst_amount: number;
  line_total: number;
  unit: string;
  hsn_code: string;
  confidence_score: number;
  needs_review?: boolean;
  status?: string;
  errors?: string[];
  warnings?: string[];
  field_confidences: Record<string, number>;
}

export interface ExtractionCoverage {
  total_pages: number;
  pages_processed: number;
  failed_pages: number[];
  detected_table_rows: number;
  parsed_rows: number;
  unresolved_rows: number;
  serial_gaps: number[];
}

export interface ParsedPurchaseOcrResult {
  raw_text: string;
  ocr_confidence: number;
  extraction_status: ExtractionStatus;
  coverage: ExtractionCoverage;
  metadata: {
    supplier_name: string;
    supplier_gst: string;
    invoice_number: string;
    invoice_date: string;
    due_date: string;
    po_number: string;
    subtotal: number;
    printed_subtotal: number | null;
    taxable_amount: number;
    printed_taxable_amount: number | null;
    cgst: number;
    printed_cgst: number | null;
    sgst: number;
    printed_sgst: number | null;
    igst: number;
    printed_igst: number | null;
    cess: number;
    gst_tax: number;
    printed_gst_tax: number | null;
    other_charges: number;
    discount: number;
    round_off: number;
    grand_total: number;
    printed_grand_total: number | null;
    calculated_total: number;
    calculated_grand_total: number;
    has_discrepancy: boolean;
    discrepancy_amount: number;
    discrepancies: string[];
    fields: Record<string, unknown>;
    confidence: Record<string, number>;
    uncertain_fields: string[];
    is_duplicate: boolean;
    duplicate_info: null;
    supplier_match: null;
  };
  line_items: ParsedLineItem[];
  excluded_items: unknown[];
  warnings: string[];
}

function round2(val: number): number {
  return Math.round((val + Number.EPSILON) * 100) / 100;
}

function parseAmount(text: string, regex: RegExp): number {
  const m = text.match(regex);
  if (!m || !m[1]) return 0;
  const num = Number(m[1].replace(/,/g, "").trim());
  return Number.isFinite(num) ? num : 0;
}

const KNOWN_UNITS = new Set([
  "pcs", "pc", "nos", "no", "unit", "units", "ea", "each", "set", "sets",
  "pair", "pairs", "box", "boxes", "pack", "packs", "kit", "kits",
  "roll", "rolls", "mtr", "m", "cm", "kg", "g", "gm", "l", "ltr", "ml",
]);

const TABLE_HEADER_RE =
  /^(?:sl\.?\s*no|s\.?\s*no|sr\.?\s*no|#)\b.*\b(?:desc|item|particular|qty|quantity|rate|amount)|^(?:item\s*(?:name|description)|particulars|description(?:\s+of\s+goods)?)\b.*\b(?:qty|quantity|rate|price|amount)/i;

const SUMMARY_OR_FOOTER_RE =
  /^(?:sl\.?\s*no|s\.?\s*no|sr\.?\s*no|item\s*(?:no|code|name|description)|particulars|description(?:\s+of\s+goods)?|hsn(?:\/sac)?|qty|quantity|rate|price|unit\s*price|amount|total|sub\s*total|subtotal|taxable\s*(?:value|amount)|cgst|sgst|igst|utgst|cess|gst\s*(?:total|amount)?|grand\s*total|net\s*(?:payable|amount)|amount\s*payable|round\s*off|discount|freight|shipping|packing|delivery|bank\s*details|account\s*no|ifsc|terms|authorized\s*signatory|for\s+[a-z]|amount\s+in\s+words|rupees\s+in\s+words)/i;

function inferCategoryFromName(name: string): string {
  const n = name.toLowerCase();
  if (/(arduino|esp32|esp8266|stm32|raspberry|pico|atmega|mcu|microcontroller|nucleo)/.test(n)) return "Microcontrollers";
  if (/(sensor|dht|ultrasonic|hc-sr|pir|ldr|ir |thermistor|accelerometer|gyro|mpu|bmp|bme|mq-|load cell)/.test(n)) return "Sensors";
  if (/(servo|motor|stepper|relay|solenoid|pump|actuator|driver|l298)/.test(n)) return "Actuators";
  if (/(resistor|capacitor|inductor|diode|transistor|mosfet|led|potentiometer|crystal)/.test(n)) return "Passives";
  if (/(oled|lcd|tft|display|7-segment|matrix)/.test(n)) return "Displays";
  if (/(jumper|wire|cable|header|connector|breadboard|pcb|terminal)/.test(n)) return "Connectors";
  if (/(battery|lipo|adapter|power|buck|boost|regulator|lm78|charger|solar)/.test(n)) return "Power";
  if (/(wifi|bluetooth|rfid|lora|gsm|gps|module|ic |ne555|opamp)/.test(n)) return "Modules";
  return "General";
}

function cleanTableLine(raw: string): string {
  return raw
    .replace(/[|¦│┃]/g, "  ")
    .replace(/[₹]/g, " ")
    .replace(/\b(?:INR|Rs\.?)\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function extractSerialPrefix(line: string): { serial: number | null; rest: string } {
  const m = line.match(/^#?(\d{1,3})[.)\s]+(?=[A-Za-z])/);
  if (m) {
    return { serial: Number(m[1]), rest: line.slice(m[0].length).trim() };
  }
  return { serial: null, rest: line.trim() };
}

interface ParsedRowCandidate {
  serial: number | null;
  itemName: string;
  hsnCode: string;
  unit: string;
  qty: number;
  unitPrice: number;
  grossAmount: number;
  discount: number;
  discountAmount: number;
  taxableValue: number;
  taxRate: number;
  gstAmount: number;
  lineTotal: number;
  confidence: number;
}

function tryParseItemLine(rawLine: string, defaultTaxRate: number): ParsedRowCandidate | null {
  const cleanedRaw = cleanTableLine(rawLine);
  if (!cleanedRaw || cleanedRaw.length < 4) return null;
  if (SUMMARY_OR_FOOTER_RE.test(cleanedRaw)) return null;
  if (/^[-=_.*]{3,}$/.test(cleanedRaw)) return null;

  const { serial, rest: cleaned } = extractSerialPrefix(cleanedRaw);
  if (!cleaned || SUMMARY_OR_FOOTER_RE.test(cleaned)) return null;

  const tokens = cleaned.split(/\s+/);
  if (tokens.length < 3) return null;

  const numericCols: Array<{ val: number; isPercent: boolean; raw: string; idx: number }> = [];
  let unit = "pcs";
  let firstNumericIdx = tokens.length;

  for (let i = tokens.length - 1; i >= 1; i--) {
    const t = tokens[i];
    const lower = t.toLowerCase().replace(/[.,]/g, "");
    if (KNOWN_UNITS.has(lower) && numericCols.length <= 4) {
      unit = lower;
      firstNumericIdx = i;
      continue;
    }
    const numMatch = t.match(/^(-?\d+(?:,\d{3})*(?:\.\d{1,4})?)(%?)$/);
    if (numMatch) {
      const val = Number(numMatch[1].replace(/,/g, ""));
      if (Number.isFinite(val)) {
        numericCols.unshift({ val, isPercent: numMatch[2] === "%", raw: t, idx: i });
        firstNumericIdx = i;
        continue;
      }
    }
    break;
  }

  if (numericCols.length < 2) return null;

  let hsnCode = "";
  const workingNums = [...numericCols];
  if (
    workingNums.length >= 3 &&
    !workingNums[0].isPercent &&
    Number.isInteger(workingNums[0].val) &&
    workingNums[0].raw.replace(/,/g, "").length >= 4 &&
    workingNums[0].raw.replace(/,/g, "").length <= 8 &&
    workingNums[0].val >= 1000
  ) {
    hsnCode = workingNums[0].raw.replace(/,/g, "");
    workingNums.shift();
  }

  if (workingNums.length < 2) return null;

  let nameEndIdx = firstNumericIdx;
  if (!hsnCode && nameEndIdx > 1) {
    const maybeHsn = tokens[nameEndIdx - 1].replace(/[^0-9]/g, "");
    if (maybeHsn.length >= 4 && maybeHsn.length <= 8 && /^\d+$/.test(tokens[nameEndIdx - 1])) {
      hsnCode = tokens[nameEndIdx - 1];
      nameEndIdx -= 1;
    }
  }

  const itemName = tokens.slice(0, nameEndIdx).join(" ").trim();
  if (!itemName || itemName.length < 2 || !/[A-Za-z]/.test(itemName)) return null;
  if (SUMMARY_OR_FOOTER_RE.test(itemName)) return null;

  let qty = 0;
  let rate = 0;
  let discount = 0;
  let taxRate = defaultTaxRate;
  let printedLineTotal = 0;
  let confidence = 85;

  const nonPct = workingNums.filter((n) => !n.isPercent);
  const pcts = workingNums.filter((n) => n.isPercent);

  if (pcts.length > 0) {
    const sortedPct = [...pcts].map((p) => p.val).sort((a, b) => b - a);
    if (sortedPct[0] <= 28) taxRate = sortedPct[0];
    if (sortedPct.length > 1 && sortedPct[1] < 100) discount = sortedPct[1];
  }

  if (nonPct.length === 2) {
    qty = nonPct[0].val;
    const second = nonPct[1].val;
    if (qty > 0 && second > 0) {
      printedLineTotal = second;
      rate = round2(second / qty);
      confidence = 75;
    } else {
      return null;
    }
  } else if (nonPct.length >= 3) {
    qty = nonPct[0].val;
    rate = nonPct[1].val;
    printedLineTotal = nonPct[nonPct.length - 1].val;

    if (qty <= 0 || rate < 0 || printedLineTotal < 0) return null;

    const gross = round2(qty * rate);
    if (nonPct.length === 4) {
      const mid = nonPct[2].val;
      if (gross > 0 && Math.abs(gross - mid - printedLineTotal) <= 1.0) {
        discount = round2((mid / gross) * 100);
      } else if (gross > 0 && Math.abs(gross * (1 - mid / 100) - printedLineTotal) <= 1.0) {
        discount = mid;
      } else if (gross > 0 && Math.abs(gross + mid - printedLineTotal) <= 1.5 && pcts.length === 0) {
        taxRate = round2((mid / gross) * 100);
        printedLineTotal = gross;
      }
    }

    const expectedAfterDisc = round2(gross * (1 - discount / 100));
    if (Math.abs(expectedAfterDisc - printedLineTotal) <= 1.5) {
      confidence = 95;
    } else if (expectedAfterDisc > 0 && Math.abs(expectedAfterDisc * (1 + taxRate / 100) - printedLineTotal) <= 2.0) {
      confidence = 90;
    } else {
      confidence = 70;
    }
  } else {
    return null;
  }

  const grossAmount = round2(qty * rate);
  const discountAmount = round2(grossAmount * (discount / 100));
  const taxableValue = round2(grossAmount - discountAmount);
  const gstAmount = round2(taxableValue * (taxRate / 100));

  return {
    serial,
    itemName,
    hsnCode,
    unit,
    qty,
    unitPrice: rate,
    grossAmount,
    discount,
    discountAmount,
    taxableValue,
    taxRate,
    gstAmount,
    lineTotal: taxableValue,
    confidence,
  };
}

export function parsePurchaseBillText(
  rawText: string,
  confidence: number,
  pageInfo?: { totalPages?: number; failedPages?: number[]; pageTexts?: string[] },
): ParsedPurchaseOcrResult {
  const text = rawText || "";
  const gstMatches = Array.from(text.matchAll(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/g)).map((m) => m[1]);
  const supplierGst = gstMatches[0] || "";
  const recipientGst = gstMatches[1] || "";

  const invMatch = text.match(/(?:tax\s*invoice|invoice|bill|inv)\s*(?:no\.?|number|#|:)?\s*[:.\-]?\s*([A-Z0-9\-\/]{3,32})/i);
  const dateMatch = text.match(/(?:invoice\s*date|bill\s*date|dated|date|dt)\s*[:.\-]?\s*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i);
  const dueMatch = text.match(/(?:due\s*date|payment\s*due)\s*[:.\-]?\s*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i);
  const poMatch = text.match(/(?:p\.?o\.?|purchase\s*order)\s*(?:no\.?|number|#|:)?\s*[:.\-]?\s*([A-Z0-9\-\/]{3,32})/i);

  const printedSubtotal = parseAmount(text, /(?:sub[\s\-]?total|taxable\s*(?:amount|value))\s*[:.\-]?\s*(?:INR|USD|Rs\.?|₹|\$)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const cgst = parseAmount(text, /cgst(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const sgst = parseAmount(text, /(?:sgst|utgst)(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const igst = parseAmount(text, /igst(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const cess = parseAmount(text, /cess(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const gstTax = round2(cgst + sgst + igst) || parseAmount(text, /(?:total\s*tax|gst\s*(?:tax|amount))\s*[:.\-]?\s*(?:INR|Rs\.?|₹)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const otherCharges = parseAmount(text, /(?:freight|shipping|packing|handling|other\s*charges?)\s*[:.\-]?\s*(?:INR|Rs\.?|₹)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const printedDiscount = parseAmount(text, /(?:overall\s*discount|total\s*discount|less\s*discount)\s*[:.\-]?\s*(?:INR|Rs\.?|₹)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const roundOffMatch = text.match(/round\s*off\s*[:.\-]?\s*(?:INR|Rs\.?|₹)?\s*(-?[0-9,]+(?:\.\d{1,2})?)/i);
  const roundOff = roundOffMatch && roundOffMatch[1] ? Number(roundOffMatch[1].replace(/,/g, "")) || 0 : 0;
  const printedGrandTotal = parseAmount(text, /(?:grand\s*total|total\s*(?:invoice\s*)?amount|amount\s*payable|net\s*payable|invoice\s*total)\s*[:.\-]?\s*(?:INR|USD|Rs\.?|₹|\$)?\s*([0-9,]+(?:\.\d{1,2})?)/i);

  const defaultTaxRate = igst > 0 ? 18 : cgst > 0 || sgst > 0 ? 18 : 0;

  const pageSegments =
    pageInfo?.pageTexts && pageInfo.pageTexts.length > 0 ? pageInfo.pageTexts : [text];

  const lineItems: ParsedLineItem[] = [];
  let lastItem: ParsedLineItem | null = null;
  let detectedTableRows = 0;
  let parsedRows = 0;
  let unresolvedRows = 0;

  for (let pIdx = 0; pIdx < pageSegments.length; pIdx++) {
    const pageNum = pIdx + 1;
    const rawLines = (pageSegments[pIdx] || "").split(/\r?\n/);
    let inTable = false;

    for (let i = 0; i < rawLines.length; i++) {
      const rawLine = rawLines[i];
      const trimmed = cleanTableLine(rawLine);
      if (!trimmed) continue;

      if (TABLE_HEADER_RE.test(trimmed)) {
        inTable = true;
        lastItem = null;
        continue;
      }

      if (SUMMARY_OR_FOOTER_RE.test(trimmed)) {
        if (inTable && /^(?:sub[\s\-]?total|taxable|cgst|sgst|igst|grand\s*total|net\s*payable|amount\s*payable)/i.test(trimmed)) {
          inTable = false;
        }
        lastItem = null;
        continue;
      }

      const candidate = tryParseItemLine(rawLine, defaultTaxRate);
      if (candidate) {
        inTable = true;
        detectedTableRows++;
        parsedRows++;
        const item: ParsedLineItem = {
          source_page: pageNum,
          source_row_index: i + 1,
          serial_number: candidate.serial,
          item_name: candidate.itemName,
          original_item_name: rawLine.trim(),
          description: "",
          category: inferCategoryFromName(candidate.itemName),
          quantity: candidate.qty,
          unit_price: candidate.unitPrice,
          gross_amount: candidate.grossAmount,
          discount: candidate.discount,
          discount_amount: candidate.discountAmount,
          taxable_value: candidate.taxableValue,
          tax_rate: candidate.taxRate,
          gst_amount: candidate.gstAmount,
          line_total: candidate.lineTotal,
          unit: candidate.unit,
          hsn_code: candidate.hsnCode,
          confidence_score: Math.min(100, Math.round((candidate.confidence + Math.max(confidence, 50)) / 2)),
          needs_review: candidate.confidence < 75 || confidence < 60,
          status: confidence < 60 ? "⚠ LOW OCR CONFIDENCE" : "✓ VERIFIED NEW",
          errors: [],
          warnings: [],
          field_confidences: {
            item_name: Math.round(confidence || 80),
            quantity: candidate.confidence,
            unit_price: candidate.confidence,
          },
        };
        lineItems.push(item);
        lastItem = item;
        continue;
      }

      // Wrapped description for the immediately preceding item (only when NOT starting with a new serial number)
      if (
        lastItem &&
        !/^\d{1,3}[.)\s]+[A-Za-z]/.test(trimmed) &&
        !/\d{4,}/.test(trimmed) &&
        trimmed.length >= 3 &&
        trimmed.length <= 80 &&
        /[A-Za-z]{2,}/.test(trimmed) &&
        !/^(?:page|gstin|pan|cin|email|phone|mob|tel|www\.|http)/i.test(trimmed)
      ) {
        lastItem.description = lastItem.description ? `${lastItem.description} ${trimmed}` : trimmed;
        continue;
      }

      // Unresolved table row inside table region (e.g. serial-prefixed or tabular line with unreadable qty/price): never silently discard!
      if (
        inTable &&
        (/^\d{1,3}[.)\s]+[A-Za-z]/.test(trimmed) || (/\d/.test(trimmed) && /[A-Za-z]{3,}/.test(trimmed)))
      ) {
        const { serial, rest } = extractSerialPrefix(trimmed);
        detectedTableRows++;
        unresolvedRows++;
        const fallbackName = rest.replace(/[0-9.,%]+$/g, "").trim() || trimmed.slice(0, 60);
        const unresolvedItem: ParsedLineItem = {
          source_page: pageNum,
          source_row_index: i + 1,
          serial_number: serial,
          item_name: fallbackName,
          original_item_name: rawLine.trim(),
          description: "Unresolved OCR row — verify against invoice preview",
          category: inferCategoryFromName(fallbackName),
          quantity: 1,
          unit_price: 0,
          gross_amount: 0,
          discount: 0,
          discount_amount: 0,
          taxable_value: 0,
          tax_rate: defaultTaxRate,
          gst_amount: 0,
          line_total: 0,
          unit: "pcs",
          hsn_code: "",
          confidence_score: 25,
          needs_review: true,
          status: "⚠ NEEDS EDIT",
          errors: ["Could not automatically parse quantity and rate — please verify manually"],
          warnings: [`Original text: ${rawLine.trim()}`],
          field_confidences: { item_name: 40, quantity: 0, unit_price: 0 },
        };
        lineItems.push(unresolvedItem);
        lastItem = unresolvedItem;
      }
    }
  }

  // Detect serial-number gaps
  const serials = lineItems
    .map((it) => it.serial_number)
    .filter((s): s is number => typeof s === "number" && s > 0)
    .sort((a, b) => a - b);
  const serialGaps: number[] = [];
  for (let i = 1; i < serials.length; i++) {
    for (let missing = serials[i - 1] + 1; missing < serials[i]; missing++) {
      serialGaps.push(missing);
    }
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const supplierName =
    lines.find((l) => l.length >= 3 && !/^(?:tax\s*invoice|invoice|bill|original|duplicate|page)/i.test(l))?.slice(0, 100) ||
    lines[0]?.slice(0, 100) ||
    "";

  const itemsSubtotal = round2(lineItems.reduce((sum, it) => sum + it.taxable_value, 0));
  const taxableAmount = lineItems.length > 0 ? itemsSubtotal : printedSubtotal;
  const calculatedGrandTotal =
    lineItems.length > 0
      ? round2(itemsSubtotal + gstTax + cess + otherCharges - printedDiscount + roundOff)
      : 0;

  const discrepancyAmount =
    lineItems.length > 0 && printedGrandTotal > 0
      ? round2(Math.abs(calculatedGrandTotal - printedGrandTotal))
      : 0;
  const hasDiscrepancy = lineItems.length > 0 && printedGrandTotal > 0 && discrepancyAmount > 0.5;
  const discrepancies: string[] = [];
  if (hasDiscrepancy) {
    discrepancies.push(
      `Calculated total (${calculatedGrandTotal.toFixed(2)}) differs from printed invoice total (${printedGrandTotal.toFixed(2)}) by ${discrepancyAmount.toFixed(2)}`,
    );
  }

  // Check supplier GSTIN state vs printed CGST/SGST/IGST consistency when both GSTINs exist
  if (supplierGst && recipientGst) {
    const sameState = supplierGst.slice(0, 2) === recipientGst.slice(0, 2);
    if (sameState && igst > 0 && cgst === 0 && sgst === 0) {
      discrepancies.push("Supplier & recipient GSTIN share the same state code, but IGST was printed instead of CGST+SGST.");
    } else if (!sameState && (cgst > 0 || sgst > 0) && igst === 0) {
      discrepancies.push("Supplier & recipient GSTIN have different state codes, but CGST+SGST was printed instead of IGST.");
    }
  }

  const extractionStatus: ExtractionStatus =
    lineItems.length > 0 ? "completed" : "completed_no_items";

  const warnings: string[] = [];
  if (lineItems.length === 0) {
    warnings.push("OCR completed, but no tabular line items could be automatically extracted. You can add items manually.");
  }
  if (unresolvedRows > 0) {
    warnings.push(`${unresolvedRows} detected invoice row(s) could not be fully parsed and require manual review.`);
  }
  if (serialGaps.length > 0) {
    warnings.push(`Serial number gap detected: missing item #${serialGaps.join(", #")}.`);
  }
  if (confidence > 0 && confidence < 60) {
    warnings.push(`Low OCR confidence (${Math.round(confidence)}%). Please verify extracted numbers carefully.`);
  }

  const totalPages = pageInfo?.totalPages ?? pageSegments.length;
  const failedPages = pageInfo?.failedPages ?? [];

  return {
    raw_text: text,
    ocr_confidence: round2(confidence),
    extraction_status: extractionStatus,
    coverage: {
      total_pages: totalPages,
      pages_processed: totalPages - failedPages.length,
      failed_pages: failedPages,
      detected_table_rows: detectedTableRows,
      parsed_rows: parsedRows,
      unresolved_rows: unresolvedRows,
      serial_gaps: serialGaps,
    },
    metadata: {
      supplier_name: supplierName,
      supplier_gst: supplierGst,
      invoice_number: invMatch?.[1] || "",
      invoice_date: dateMatch?.[1] || "",
      due_date: dueMatch?.[1] || "",
      po_number: poMatch?.[1] || "",
      subtotal: itemsSubtotal,
      printed_subtotal: printedSubtotal > 0 ? printedSubtotal : null,
      taxable_amount: taxableAmount,
      printed_taxable_amount: printedSubtotal > 0 ? printedSubtotal : null,
      cgst,
      printed_cgst: cgst > 0 ? cgst : null,
      sgst,
      printed_sgst: sgst > 0 ? sgst : null,
      igst,
      printed_igst: igst > 0 ? igst : null,
      cess,
      gst_tax: gstTax,
      printed_gst_tax: gstTax > 0 ? gstTax : null,
      other_charges: otherCharges,
      discount: printedDiscount,
      round_off: roundOff,
      grand_total: printedGrandTotal,
      printed_grand_total: printedGrandTotal > 0 ? printedGrandTotal : null,
      calculated_total: calculatedGrandTotal,
      calculated_grand_total: calculatedGrandTotal,
      has_discrepancy: hasDiscrepancy || discrepancies.length > 0,
      discrepancy_amount: discrepancyAmount,
      discrepancies,
      fields: {},
      confidence: {
        overall: round2(confidence),
        invoice_number: invMatch ? Math.max(75, Math.round(confidence)) : 0,
      },
      uncertain_fields: confidence < 60 ? ["overall"] : [],
      is_duplicate: false,
      duplicate_info: null,
      supplier_match: null,
    },
    line_items: lineItems,
    excluded_items: [],
    warnings,
  };
}

function enhanceCanvasForOcr(canvas: HTMLCanvasElement): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  const contrast = 1.35;
  const intercept = 128 * (1 - contrast);
  for (let i = 0; i < d.length; i += 4) {
    const gray = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const adj = Math.max(0, Math.min(255, gray * contrast + intercept));
    d[i] = adj;
    d[i + 1] = adj;
    d[i + 2] = adj;
  }
  ctx.putImageData(imgData, 0, 0);
}

function rotateCanvas(src: HTMLCanvasElement, degrees: 90 | 180 | 270): HTMLCanvasElement {
  const dst = document.createElement("canvas");
  if (degrees === 90 || degrees === 270) {
    dst.width = src.height;
    dst.height = src.width;
  } else {
    dst.width = src.width;
    dst.height = src.height;
  }
  const ctx = dst.getContext("2d");
  if (!ctx) return dst;
  ctx.translate(dst.width / 2, dst.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return dst;
}

async function fileToCanvas(file: File): Promise<HTMLCanvasElement> {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = bitmap.width < 1200 ? Math.min(2, 1600 / Math.max(1, bitmap.width)) : 1;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas 2D context unavailable.");
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    enhanceCanvasForOcr(canvas);
    return canvas;
  } finally {
    bitmap.close();
  }
}

async function extractNativePdfPageText(page: pdfjsLib.PDFPageProxy): Promise<string> {
  const textContent = await page.getTextContent();
  const items = (textContent.items || []) as Array<{ str?: string; transform?: number[] }>;
  if (items.length === 0) return "";

  const rows: Array<{ y: number; cells: Array<{ x: number; text: string }> }> = [];
  for (const item of items) {
    const str = String(item.str || "").trim();
    if (!str || !Array.isArray(item.transform)) continue;
    const x = Number(item.transform[4] || 0);
    const y = Number(item.transform[5] || 0);
    let targetRow = rows.find((r) => Math.abs(r.y - y) <= 4);
    if (!targetRow) {
      targetRow = { y, cells: [] };
      rows.push(targetRow);
    }
    targetRow.cells.push({ x, text: str });
  }

  rows.sort((a, b) => b.y - a.y);
  return rows
    .map((r) =>
      r.cells
        .sort((a, b) => a.x - b.x)
        .map((c) => c.text)
        .join("  "),
    )
    .join("\n");
}

export async function extractPurchaseBillLocally(
  file: File,
  signal?: AbortSignal,
): Promise<ParsedPurchaseOcrResult> {
  if (signal?.aborted) {
    throw new DOMException("OCR cancelled", "AbortError");
  }
  if (!file || file.size === 0) {
    throw new Error("Empty file rejected.");
  }
  if (file.size > MAX_OCR_IMAGE_BYTES) {
    throw new Error("File exceeds 5 MiB OCR limit.");
  }
  const mime = (file.type || "").toLowerCase();
  const ext = (file.name || "").toLowerCase();
  const resolvedMime =
    mime ||
    (ext.endsWith(".tif") || ext.endsWith(".tiff")
      ? "image/tiff"
      : ext.endsWith(".png")
        ? "image/png"
        : ext.endsWith(".jpg") || ext.endsWith(".jpeg")
          ? "image/jpeg"
          : ext.endsWith(".webp")
            ? "image/webp"
            : ext.endsWith(".pdf")
              ? "application/pdf"
              : "");
  if (!ALLOWED_OCR_MIMES.has(resolvedMime)) {
    throw new Error("Unsupported OCR format. Please upload a PNG, JPEG, WEBP, TIFF, or PDF file.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!verifyImageMagicBytes(bytes, resolvedMime)) {
    throw new Error("File content does not match declared file MIME type.");
  }
  if (signal?.aborted) {
    throw new DOMException("OCR cancelled", "AbortError");
  }

  if (resolvedMime === "application/pdf") {
    const loadingTask = pdfjsLib.getDocument({ data: bytes });
    let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
    let ocrWorker: Awaited<ReturnType<typeof createWorker>> | null = null;
    try {
      pdfDoc = await loadingTask.promise;
      if (pdfDoc.numPages < 1 || pdfDoc.numPages > MAX_OCR_PDF_PAGES) {
        throw new Error(`PDF must have between 1 and ${MAX_OCR_PDF_PAGES} pages.`);
      }
      const pageTexts: string[] = [];
      const failedPages: number[] = [];
      let confSum = 0;
      for (let p = 1; p <= pdfDoc.numPages; p++) {
        if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
        try {
          const page = await pdfDoc.getPage(p);
          const nativeText = await extractNativePdfPageText(page);
          if (nativeText.replace(/\s+/g, "").length >= 40) {
            pageTexts.push(nativeText);
            confSum += 98;
            continue;
          }
          if (!ocrWorker) {
            ocrWorker = await createWorker("eng", 1, {
              workerPath: "/ocr/worker.min.js",
              corePath: "/ocr",
              langPath: "/ocr",
            });
          }
          const viewport = page.getViewport({ scale: 2.2 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          try {
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Canvas 2D context unavailable.");
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            enhanceCanvasForOcr(canvas);
            const res = await ocrWorker.recognize(canvas);
            pageTexts.push(res.data.text || "");
            confSum += Number(res.data.confidence || 0);
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }
        } catch (pageErr) {
          if (pageErr instanceof DOMException && pageErr.name === "AbortError") throw pageErr;
          failedPages.push(p);
          pageTexts.push("");
        }
      }
      return parsePurchaseBillText(pageTexts.join("\n"), confSum / pdfDoc.numPages, {
        totalPages: pdfDoc.numPages,
        failedPages,
        pageTexts,
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      if (err instanceof Error && err.message.startsWith("PDF must have")) throw err;
      throw new Error(`Malformed or unreadable PDF document: ${err instanceof Error ? err.message : "unknown error"}`);
    } finally {
      if (ocrWorker) await ocrWorker.terminate();
      await loadingTask.destroy();
    }
  }

  const worker = await createWorker("eng", 1, {
    workerPath: "/ocr/worker.min.js",
    corePath: "/ocr",
    langPath: "/ocr",
  });
  let canvas: HTMLCanvasElement | null = null;
  try {
    if (resolvedMime === "image/tiff" || resolvedMime === "image/x-tiff") {
      const tiffRes = await worker.recognize(file);
      return parsePurchaseBillText(tiffRes.data.text || "", Number(tiffRes.data.confidence || 0));
    }
    canvas = await fileToCanvas(file);
    let bestRes = await worker.recognize(canvas);
    let bestParsed = parsePurchaseBillText(bestRes.data.text || "", Number(bestRes.data.confidence || 0));

    if (bestParsed.line_items.length === 0 || bestParsed.ocr_confidence < 50) {
      for (const deg of [90, 270] as const) {
        if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
        const rot = rotateCanvas(canvas, deg);
        try {
          const altRes = await worker.recognize(rot);
          const altParsed = parsePurchaseBillText(altRes.data.text || "", Number(altRes.data.confidence || 0));
          if (
            altParsed.line_items.length > bestParsed.line_items.length ||
            (altParsed.line_items.length === bestParsed.line_items.length && altParsed.ocr_confidence > bestParsed.ocr_confidence)
          ) {
            bestRes = altRes;
            bestParsed = altParsed;
          }
        } finally {
          rot.width = 0;
          rot.height = 0;
        }
      }
    }

    if (signal?.aborted) {
      throw new DOMException("OCR cancelled", "AbortError");
    }
    return bestParsed;
  } finally {
    if (canvas) {
      canvas.width = 0;
      canvas.height = 0;
    }
    await worker.terminate();
  }
}
