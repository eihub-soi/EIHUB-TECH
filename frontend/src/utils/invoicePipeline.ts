export type RegionType =
  | "SUPPLIER_HEADER"
  | "INVOICE_METADATA"
  | "CUSTOMER_INFO"
  | "TABLE_HEADER"
  | "TABLE_ROW"
  | "TAX_SUMMARY"
  | "INVOICE_TOTALS"
  | "PAYMENT_INFO"
  | "TERMS_AND_FOOTER";

export interface SpatialBBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  pageWidth: number;
  pageHeight: number;
}

export interface SpatialWord {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence: number;
}

export interface SpatialLine {
  page: number;
  rowIndex: number;
  text: string;
  words: SpatialWord[];
  bbox: SpatialBBox;
  region?: RegionType;
}

export interface SpatialPage {
  pageNumber: number;
  width: number;
  height: number;
  confidence: number;
  failed?: boolean;
  isSynthetic?: boolean;
  lines: SpatialLine[];
}

export type RowClassification =
  | "VALID_ITEM"
  | "UNRESOLVED_ITEM"
  | "EXCLUDED_NON_ITEM";

export type ReconciliationStatus =
  | "reconciled"
  | "not_reconciled_unresolved_items"
  | "not_reconciled_missing_total"
  | "not_reconciled_mismatch";

export interface PipelineLineItem {
  id: string;
  classification: RowClassification;
  source_page: number;
  source_row_index: number;
  source_bbox: SpatialBBox | null;
  serial_number: number | null;
  item_name: string;
  original_item_name: string;
  description: string;
  category: string;
  quantity: number | null;
  unit_price: number | null;
  gross_amount: number;
  discount: number;
  discount_amount: number;
  taxable_value: number;
  tax_rate: number;
  gst_amount: number;
  line_total: number;
  unit: string;
  hsn_code: string;
  explicit_zero_rate: boolean;
  manually_corrected?: boolean;
  confidence_score: number;
  needs_review: boolean;
  status: string;
  errors: string[];
  warnings: string[];
  field_confidences: Record<string, number>;
}

export interface ExcludedRowRecord {
  source_page: number;
  source_row_index: number;
  original_text: string;
  region: RegionType;
  exclusion_reason: string;
}

export interface PipelineCoverage {
  total_pages: number;
  pages_processed: number;
  failed_pages: number[];
  detected_table_rows: number;
  valid_items: number;
  parsed_rows: number;
  unresolved_rows: number;
  excluded_non_item_rows: number;
  missing_or_unaccounted_rows: number;
  serial_gaps: number[];
}

export interface PipelineResult {
  raw_text: string;
  ocr_confidence: number;
  extraction_status: "not_completed" | "failed" | "completed_no_items" | "completed";
  reconciliation_status: ReconciliationStatus;
  coverage: PipelineCoverage;
  metadata: {
    supplier_name: string;
    supplier_gst: string;
    recipient_gst: string;
    invoice_number: string;
    invoice_date: string;
    due_date: string;
    po_number: string;
    tax_mode: "intra" | "inter" | "mixed";
    tax_inclusive?: boolean;
    tax_treatment?: "exclusive" | "inclusive" | "ambiguous" | "none";
    gross_subtotal?: number;
    total_discount?: number;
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
    freight_charges?: number;
    packing_charges?: number;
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
    reconciliation_status: ReconciliationStatus;
    fields: Record<string, unknown>;
    confidence: Record<string, number>;
    uncertain_fields: string[];
    is_duplicate: boolean;
    duplicate_info: null;
    supplier_match: null;
  };
  line_items: PipelineLineItem[];
  excluded_items: ExcludedRowRecord[];
  warnings: string[];
}

function toPaise(val: number): number {
  return Math.round((val + Number.EPSILON) * 100);
}

function fromPaise(paise: number): number {
  return paise / 100;
}

function mulRatePercentPaise(basePaise: number, pct: number): number {
  const pctBasis = Math.round((pct + Number.EPSILON) * 100);
  return Math.round((basePaise * pctBasis) / 10_000);
}

function round2(val: number): number {
  return fromPaise(toPaise(val));
}

function parseAmount(text: string, regex: RegExp): number {
  const m = text.match(regex);
  if (!m || !m[1]) return 0;
  const num = Number(m[1].replace(/,/g, "").trim());
  return Number.isFinite(num) ? num : 0;
}

const KNOWN_UNITS = new Set([
  "pcs", "pc", "pce", "pces", "piece", "pieces", "pes", "pos", "nos", "no", "unit", "units",
  "ea", "each", "set", "sets", "pair", "pairs", "box", "boxes", "pack", "packs", "pkt", "pkts", "kit", "kits",
  "roll", "rolls", "mtr", "m", "cm", "kg", "g", "gm", "l", "ltr", "ml",
]);

const UNIT_NORMALIZE: Record<string, string> = {
  pc: "pcs",
  pcs: "pcs",
  pce: "pcs",
  pces: "pcs",
  piece: "pcs",
  pieces: "pcs",
  pes: "pcs",
  pos: "pcs",
  no: "nos",
  nos: "nos",
  unit: "nos",
  units: "nos",
  ea: "nos",
  each: "nos",
  pkt: "pkts",
  pkts: "pkts",
  pack: "pkts",
  packs: "pkts",
  sets: "set",
  boxes: "box",
};

const TABLE_HEADER_KEYWORDS = [
  /\b(?:sl\.?\s*no|s\.?\s*no|sr\.?\s*no)\b/i,
  /\b(?:description|particulars|item\s*(?:name|desc|details)?|product|goods)\b/i,
  /\b(?:hsn|sac|hsn\/sac)\b/i,
  /\b(?:qty|quantity|qnty)\b/i,
  /\b(?:rate|unit\s*price|price)\b/i,
  /\b(?:disc|discount)\b/i,
  /\b(?:tax|gst|cgst|sgst|igst)\b/i,
  /\b(?:amount|total|value|taxable)\b/i,
];

const FOOTER_OR_TERMS_RE =
  /^(?:terms\s*(?:&|and)?\s*conditions|declaration|certified\s+that|subject\s+to\s+.*\s+jurisdiction|e\.?\s*&\s*o\.?\s*e\.?|authori[sz]ed\s+signatory|for\s+[a-z0-9\s.&]{3,}|thank(?:s|\s+you)\b|amount\s+(?:chargeable\s+)?in\s+words|rupees\s+in\s+words|inr\s+in\s+words|total\s+amount\s+in\s+words|company'?s\s+pan|registered\s+office|warranty|note:|notes:|page\s+\d+\s+of\s+\d+|computer\s+generated\s+invoice)|(?:\brupees\s+only\b|\bonly\s+total\b)/i;

const PAYMENT_INFO_RE =
  /^(?:bank\s*(?:details|name)|a\/c\s*no|account\s*(?:no|number|name)|ifsc(?:\s*code)?|branch|upi(?:\s*id)?|payment\s*terms|pay\s*by|cheque|neft|rtgs|imps)/i;

const TAX_SUMMARY_RE =
  /^(?:tax\s*summary|hsn\s*summary|tax(?:\s*@|\s*:|\s+\d)|cgst(?:\s*@|\s*:|\s+\d)|sgst(?:\s*@|\s*:|\s+\d)|utgst(?:\s*@|\s*:|\s+\d)|igst(?:\s*@|\s*:|\s+\d)|cess(?:\s*@|\s*:|\s+\d)|total\s*tax|gst\s*(?:total|amount)|taxable\s*(?:value|amount))/i;

const INVOICE_TOTALS_RE =
  /^(?:sub[\s\-]?total|subtotal|gross\s*total|total\s*before\s*tax|(?:total\s*|less\s*|overall\s*)?discount(?:\s*:|\s+\d)?|freight|shipping|packing|handling|other\s*charges?|round\s*off|rounding|grand\s*total|total\s*(?:invoice\s*)?amount|net\s*(?:payable|amount)|amount\s*payable|invoice\s*total|(?:previous\s+|current\s+)?balance(?:\s*due)?|received\b|amount\s*paid|total\s+(?:\d+(?:\s+(?:pcs|nos|units?|qty))?\s+)?(?:[₹$£€¥]|rs\.?|inr)?\s*\d+(?:,\d{3})*(?:\.\d{1,2})?)/i;

const CUSTOMER_INFO_RE =
  /^(?:bill\s*to|billed\s*to|ship\s*to|shipped\s*to|buyer|consignee|customer|recipient|sold\s*to)\b/i;

const INVOICE_META_RE =
  /^(?:tax\s*invoice|invoice\s*(?:no|number|date|#)|bill\s*(?:no|date)|dated|due\s*date|p\.?o\.?\s*(?:no|number)|purchase\s*order|gstin|pan\s*:|state\s*(?:name|code)|place\s+of\s+supply)/i;

const CARRIED_FORWARD_RE =
  /^(?:carried\s*forward|brought\s*forward|c\/f\b|b\/f\b|balance\s*(?:b\/f|c\/f)|continued\s*(?:from|on)\s*(?:prev(?:ious)?|next)?\s*page)/i;

function isTableHeaderLine(text: string): boolean {
  let hits = 0;
  for (const re of TABLE_HEADER_KEYWORDS) {
    if (re.test(text)) hits++;
  }
  return hits >= 2;
}

function cleanTableLine(raw: string): string {
  return raw
    .replace(/[|¦│┃]/g, "  ")
    .replace(/\s+=\s+/g, " ")
    .replace(/[₹$£€¥]/g, " ")
    // Tesseract often misreads leading '₹' before a number as '%' (e.g. '%5.00' or '% 15.00')
    .replace(/(^|\s)%\s*(?=\d)/g, "$1")
    .replace(/\b(?:INR|Rs\.?)\s*/gi, " ")
    // Strip trailing 'X'/'x'/'×' attached directly to a numeric value (e.g. '199.00X')
    .replace(/(\d)[Xx×]+(?=\s|$)/g, "$1")
    // Strip trailing 'Total' merged from footer/column label after a numeric value (e.g. '15.00 Total')
    .replace(/(\d(?:\.\d{1,2})?)\s+Total$/i, "$1")
    // Rejoin faint-dot OCR split decimals ending in '00' (e.g. '375 00' -> '375.00')
    .replace(/\b(\d{2,5})\s+(00)(?=\s|$)/g, "$1.$2")
    // Strip isolated single-letter OCR '₹' artifacts ('Z', 'T') before or attached to a decimal price
    .replace(/(?<=\s)[ZT]\s*(?=\d+(?:,\d{3})*\.\d{2}\b)/g, "")
    .replace(/\s+/g, " ")
    .trim()
    // Strip trailing isolated OCR currency/border artifacts ('%', 'X', '×', '=', '~') AFTER trimming
    .replace(/(?:\s+[%Xx×=~])+$/g, "")
    .trim();
}

const SPEC_PREFIX_UNITS = new Set([
  "channel", "channels", "ch", "pin", "pins", "way", "ways", "port", "ports",
  "core", "cores", "wire", "wires", "cell", "cells", "bit", "bits",
  "phase", "gang", "inch", "inches", "mm", "cm", "m", "meter", "meters", "metre", "metres",
  "v", "volt", "volts", "w", "watt", "watts", "a", "amp", "amps", "ma", "mah",
  "ohm", "ohms", "k", "khz", "mhz", "ghz", "kb", "mb", "gb", "tb",
  "rpm", "deg", "degree", "degrees", "layer", "layers", "digit", "digits", "segment", "axis", "dof", "led", "leds",
]);

function extractSerialPrefix(
  line: string,
  options?: { serialRightX?: number; descriptionLeftX?: number; words?: SpatialWord[] },
): { serial: number | null; rest: string } {
  const mDelim = line.match(/^#?(\d{1,3})[.)]+\s*(?=[A-Za-z0-9])/);
  if (mDelim) {
    return { serial: Number(mDelim[1]), rest: line.slice(mDelim[0].length).trim() };
  }
  const mSpace = line.match(/^(\d{1,3})\s+([A-Za-z0-9].*)$/);
  if (mSpace) {
    const rest = mSpace[2].trim();
    const tokens = rest.split(/\s+/);
    const firstWordAlpha = /^[a-z.,]+$/i.test(tokens[0] || "")
      ? (tokens[0] || "").toLowerCase().replace(/[^a-z]/g, "")
      : "";

    // Use spatial column boundaries when available on real OCR/PDF coordinates
    if (options?.words && options.words.length > 0 && (options.descriptionLeftX !== undefined || options.serialRightX !== undefined)) {
      const leadWord = options.words.find((w) => w.text.replace(/[^0-9]/g, "") === mSpace[1]);
      if (leadWord) {
        if (options.descriptionLeftX !== undefined && leadWord.x0 >= options.descriptionLeftX - 6) {
          return { serial: null, rest: line.trim() };
        }
        if (options.serialRightX !== undefined && leadWord.x1 <= options.serialRightX + 10) {
          return { serial: Number(mSpace[1]), rest };
        }
      }
    }

    if (firstWordAlpha && (KNOWN_UNITS.has(firstWordAlpha) || SPEC_PREFIX_UNITS.has(firstWordAlpha))) {
      return { serial: null, rest: line.trim() };
    }
    if (/^[A-Za-z]/.test(rest)) {
      return { serial: Number(mSpace[1]), rest };
    }
    // Support serial followed by a digit-prefixed component name (e.g. "9 4 PIN TACTILE PUSH BUTTON", "1 12V - 2AMP", "8 18650 - 1 CELL")
    const secondWord = (tokens[1] || "").toLowerCase().replace(/[^a-z]/g, "");
    if (/^\d{1,3}$/.test(tokens[0] || "") && SPEC_PREFIX_UNITS.has(secondWord)) {
      return { serial: Number(mSpace[1]), rest };
    }
    if (
      /^\d+(?:[a-z]{1,4})?$/i.test(tokens[0] || "") &&
      !String(tokens[0]).includes(".") &&
      tokens.slice(1).some((t) => /[A-Za-z]{2,}/.test(t))
    ) {
      return { serial: Number(mSpace[1]), rest };
    }
  }
  return { serial: null, rest: line.trim() };
}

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

export function synthesizeSpatialPagesFromText(
  rawText: string,
  confidence: number,
  pageTexts?: string[],
): SpatialPage[] {
  const segments = pageTexts && pageTexts.length > 0 ? pageTexts : [rawText];
  return segments.map((seg, pIdx) => {
    const rawLines = (seg || "").split(/\r?\n/);
    const lines: SpatialLine[] = [];
    let y = 20;
    rawLines.forEach((raw, idx) => {
      const text = raw.trim();
      if (!text) {
        y += 14;
        return;
      }
      const words: SpatialWord[] = [];
      let x = 20;
      for (const token of text.split(/\s+/)) {
        const w = Math.max(10, token.length * 7);
        words.push({ text: token, x0: x, y0: y, x1: x + w, y1: y + 12, confidence });
        x += w + 8;
      }
      lines.push({
        page: pIdx + 1,
        rowIndex: idx + 1,
        text,
        words,
        bbox: { x0: 20, y0: y, x1: Math.max(100, x), y1: y + 12, pageWidth: 800, pageHeight: 1100 },
      });
      y += 16;
    });
    return {
      pageNumber: pIdx + 1,
      width: 800,
      height: 1100,
      confidence,
      isSynthetic: true,
      lines,
    };
  });
}

function classifyPagesIntoRegions(pages: SpatialPage[]): void {
  let seenTableInDocument = false;

  for (const page of pages) {
    let inTable = false;
    let tableClosed = false;

    for (const line of page.lines) {
      const cleaned = cleanTableLine(line.text);
      if (!cleaned) continue;

      if (isTableHeaderLine(cleaned)) {
        line.region = "TABLE_HEADER";
        inTable = true;
        seenTableInDocument = true;
        tableClosed = false;
        continue;
      }

      if (CARRIED_FORWARD_RE.test(cleaned)) {
        line.region = "INVOICE_TOTALS";
        continue;
      }

      if (FOOTER_OR_TERMS_RE.test(cleaned)) {
        line.region = "TERMS_AND_FOOTER";
        inTable = false;
        tableClosed = true;
        continue;
      }

      if (PAYMENT_INFO_RE.test(cleaned)) {
        line.region = "PAYMENT_INFO";
        inTable = false;
        tableClosed = true;
        continue;
      }

      if (INVOICE_TOTALS_RE.test(cleaned)) {
        line.region = "INVOICE_TOTALS";
        inTable = false;
        tableClosed = true;
        continue;
      }

      if (TAX_SUMMARY_RE.test(cleaned)) {
        line.region = "TAX_SUMMARY";
        inTable = false;
        tableClosed = true;
        continue;
      }

      if (!inTable && !tableClosed) {
        if (CUSTOMER_INFO_RE.test(cleaned)) {
          line.region = "CUSTOMER_INFO";
          continue;
        }
        if (INVOICE_META_RE.test(cleaned)) {
          line.region = "INVOICE_METADATA";
          continue;
        }
        // Never enter TABLE_ROW on a supplier/city address line containing a 6-digit postal PIN code without unit/decimal price
        if (/\b\d{6}\b/.test(cleaned) && !/\b(?:pcs|nos|units?|qty)\b/i.test(cleaned) && !/\.\d{2}\b/.test(cleaned)) {
          line.region = "SUPPLIER_HEADER";
          continue;
        }
        // Check if an item row starts directly (or continues from a previous page without a repeated header)
        if (
          tryParseItemCandidate(line.text, 0) ||
          /^\d{1,3}[.)\s]+[A-Za-z0-9].*\b(?:pcs|pc|pce|pces|pieces?|pes|pos|nos|no|units?|ea|set|sets|box|pack|pkts?|kit)\b.*\d+/i.test(cleaned) ||
          (seenTableInDocument && /^\d{1,3}[.)\s]+[A-Za-z]/.test(cleaned))
        ) {
          inTable = true;
          seenTableInDocument = true;
          line.region = "TABLE_ROW";
          continue;
        }
        line.region = "SUPPLIER_HEADER";
        continue;
      }

      if (inTable && !tableClosed) {
        // Stop table if a clear non-item footer/signature/address/contact line appears
        if (/^(?:email|e-mail|phone|mob|mobile|tel|website|www\.|http|gstin\s*:|pan\s*:)/i.test(cleaned)) {
          line.region = "TERMS_AND_FOOTER";
          inTable = false;
          tableClosed = true;
          continue;
        }
        line.region = "TABLE_ROW";
        continue;
      }

      // After tableClosed, never re-enter TABLE_ROW unless a new TABLE_HEADER appears
      line.region = "TERMS_AND_FOOTER";
    }
  }
}

interface ParsedItemCandidate {
  serial: number | null;
  itemName: string;
  hsnCode: string;
  unit: string;
  qty: number;
  unitPrice: number | null;
  ambiguousPrice?: number | null;
  explicitZeroRate: boolean;
  grossAmount: number;
  discount: number;
  discountAmount: number;
  taxableValue: number;
  taxRate: number;
  gstAmount: number;
  lineTotal: number;
  printedLineTotal: number;
  mathMismatch: boolean;
  ocrNormalized?: boolean;
  confidence: number;
}

function normalizeNumericColumnToken(token: string): string {
  // Only normalize O->0 and I/l->1 when the token already looks like a numeric/decimal value (never touch pure words)
  if (!/[\d.]/.test(token)) return token;
  if (/^[A-Za-z]{2,}\d/.test(token)) return token;
  return token
    .replace(/(?<=\d)[Oo]|[Oo](?=[\d.])/g, "0")
    .replace(/^[Il](?=\d)|(?<=\d)[Il](?=\d|\.)/g, "1");
}

function findTokenCenterX(words: SpatialWord[] | undefined, rawToken: string): number | null {
  if (!words || words.length === 0) return null;
  const cleanTarget = rawToken.replace(/[^0-9.,]/g, "");
  for (let i = words.length - 1; i >= 0; i--) {
    const wClean = words[i].text.replace(/[^0-9.,]/g, "");
    if (wClean && (wClean === cleanTarget || words[i].text === rawToken)) {
      return (words[i].x0 + words[i].x1) / 2;
    }
  }
  return null;
}

function tryParseItemCandidate(
  rawLine: string,
  defaultTaxRate: number,
  anchors?: TableColumnAnchors,
  lineWords?: SpatialWord[],
): ParsedItemCandidate | null {
  const cleanedRaw = cleanTableLine(rawLine);
  if (!cleanedRaw || cleanedRaw.length < 4) return null;
  if (/^[-=_.*]{3,}$/.test(cleanedRaw)) return null;
  if (
    FOOTER_OR_TERMS_RE.test(cleanedRaw) ||
    PAYMENT_INFO_RE.test(cleanedRaw) ||
    TAX_SUMMARY_RE.test(cleanedRaw) ||
    INVOICE_TOTALS_RE.test(cleanedRaw) ||
    isTableHeaderLine(cleanedRaw)
  ) {
    return null;
  }

  const { serial, rest: cleaned } = extractSerialPrefix(cleanedRaw, {
    serialRightX: anchors?.serialRightX,
    descriptionLeftX: anchors?.descriptionLeftX,
    words: lineWords,
  });
  const tokens = cleaned.split(/\s+/);
  if (tokens.length < 3) return null;

  const numericCols: Array<{ val: number; isPercent: boolean; raw: string; idx: number }> = [];
  let unit = "pcs";
  let unitSeen = false;
  let firstNumericIdx = tokens.length;

  for (let i = tokens.length - 1; i >= 1; i--) {
    const t = tokens[i];
    if (numericCols.length >= 1 && /^[%Xx×ZT]$/.test(t)) {
      firstNumericIdx = i;
      continue;
    }
    const lower = t.toLowerCase().replace(/[.,]/g, "");
    if (!unitSeen && KNOWN_UNITS.has(lower) && numericCols.length >= 1 && numericCols.length <= 6) {
      unit = UNIT_NORMALIZE[lower] || lower;
      unitSeen = true;
      firstNumericIdx = i;
      continue;
    }
    const normT = normalizeNumericColumnToken(t);
    const numMatch = normT.match(/^(-?\d+(?:,\d{3})*(?:\.\d{1,4})?)(%?)$/);
    if (numMatch) {
      const val = Number(numMatch[1].replace(/,/g, ""));
      if (Number.isFinite(val)) {
        numericCols.unshift({ val, isPercent: numMatch[2] === "%", raw: normT, idx: i });
        firstNumericIdx = i;
        if (unitSeen) {
          // Only one quantity token precedes the unit; stop so trailing model numbers (e.g. "Item 37") stay in itemName
          break;
        }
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

  let qty = 0;
  let rate = 0;
  let explicitZeroRate = false;
  let discount = 0;
  let taxRate = defaultTaxRate;
  let printedLineTotal = 0;
  let confidence = 85;
  let ocrNormalized = false;
  let mathMismatch = false;

  // If a trailing monetary value had '%' attached without a space (e.g. '150.00%', '5.00%'),
  // treat it as a price rather than a tax percentage when it is the final token with 2 decimals or >= 100.
  const normalizedCols = workingNums.map((col, idx) => {
    if (
      col.isPercent &&
      idx === workingNums.length - 1 &&
      workingNums.filter((c) => !c.isPercent).length === 1 &&
      (/\.\d{2}%$/.test(col.raw) || col.val >= 100)
    ) {
      return { ...col, isPercent: false, raw: col.raw.replace(/%$/, "") };
    }
    return col;
  });

  const nonPct = normalizedCols.filter((n) => !n.isPercent);
  const pcts = normalizedCols.filter((n) => n.isPercent);

  if (pcts.length > 0) {
    const sortedPct = [...pcts].map((p) => p.val).sort((a, b) => b - a);
    if (sortedPct[0] <= 28) taxRate = sortedPct[0];
    if (sortedPct.length > 1 && sortedPct[1] < 100) discount = sortedPct[1];
  }

  if (nonPct.length === 2) {
    qty = nonPct[0].val;
    const second = nonPct[1].val;
    const hasDecimalPrice = /\.\d{2}$/.test(nonPct[1].raw);
    if (qty <= 0 || second < 0) return null;
    if (qty >= 10000 && !hasDecimalPrice && unit === "pcs") return null;

    if (qty === 1) {
      rate = second;
      printedLineTotal = second;
      explicitZeroRate = second === 0 && nonPct[1].raw.includes("0");
      confidence = 85;
    } else {
      // For qty > 1 with a single price token, NEVER guess by dividing unless spatial column anchors identify Rate vs Amount
      const tokenX = findTokenCenterX(lineWords, nonPct[1].raw);
      if (
        tokenX !== null &&
        anchors?.rateX !== undefined &&
        anchors?.amountX !== undefined &&
        Math.abs(anchors.rateX - anchors.amountX) > 20
      ) {
        const distRate = Math.abs(tokenX - anchors.rateX);
        const distAmount = Math.abs(tokenX - anchors.amountX);
        if (distRate < distAmount) {
          rate = second;
          printedLineTotal = round2(qty * second);
          confidence = 85;
        } else {
          printedLineTotal = second;
          rate = round2(second / qty);
          confidence = 85;
        }
      } else {
        return {
          serial,
          itemName,
          hsnCode,
          unit,
          qty,
          unitPrice: null,
          ambiguousPrice: second,
          explicitZeroRate: false,
          grossAmount: 0,
          discount,
          discountAmount: 0,
          taxableValue: 0,
          taxRate,
          gstAmount: 0,
          lineTotal: 0,
          printedLineTotal: second,
          mathMismatch: false,
          confidence: 45,
        };
      }
    }
  } else if (nonPct.length >= 3) {
    qty = nonPct[0].val;
    rate = nonPct[1].val;
    printedLineTotal = nonPct[nonPct.length - 1].val;

    if (qty <= 0 || rate < 0 || printedLineTotal < 0) return null;

    // If spatial Rate & Amount column anchors are available, verify column positions do not contradict Rate/Amount
    if (
      anchors?.rateX !== undefined &&
      anchors?.amountX !== undefined &&
      Math.abs(anchors.rateX - anchors.amountX) > 20
    ) {
      const rateTokenX = findTokenCenterX(lineWords, nonPct[1].raw);
      const amountTokenX = findTokenCenterX(lineWords, nonPct[nonPct.length - 1].raw);
      if (
        rateTokenX !== null &&
        amountTokenX !== null &&
        Math.abs(rateTokenX - anchors.amountX) < Math.abs(rateTokenX - anchors.rateX) &&
        Math.abs(amountTokenX - anchors.rateX) < Math.abs(amountTokenX - anchors.amountX)
      ) {
        return {
          serial,
          itemName,
          hsnCode,
          unit,
          qty,
          unitPrice: null,
          ambiguousPrice: printedLineTotal,
          explicitZeroRate: false,
          grossAmount: 0,
          discount,
          discountAmount: 0,
          taxableValue: 0,
          taxRate,
          gstAmount: 0,
          lineTotal: 0,
          printedLineTotal,
          mathMismatch: false,
          confidence: 45,
        };
      }
    }

    explicitZeroRate = rate === 0 && nonPct[1].raw.includes("0");

    let gross = round2(qty * rate);
    let expectedAfterDisc = gross;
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

    // Handle 5-number OCR split where isolated '₹' digits ('2','3','5','7') sit before decimal Rate and Amount (e.g. [1, 2, 375.00, 5, 375.00])
    if (
      nonPct.length === 5 &&
      /^[2357]$/.test(nonPct[1].raw) &&
      /^[2357]$/.test(nonPct[3].raw) &&
      /\.\d{2}$/.test(nonPct[2].raw) &&
      /\.\d{2}$/.test(nonPct[4].raw) &&
      Math.abs(round2(nonPct[0].val * nonPct[2].val) - nonPct[4].val) <= 1.0
    ) {
      qty = nonPct[0].val;
      rate = nonPct[2].val;
      printedLineTotal = nonPct[4].val;
      gross = round2(qty * rate);
      expectedAfterDisc = gross;
      ocrNormalized = true;
    }

    // Contextual OCR '₹' -> '2'/'3' normalization: only when Qty * Rate disagrees with Amount AND stripping leading '2'/'3' reconciles exactly
    expectedAfterDisc = round2(gross * (1 - discount / 100));
    if (qty > 0 && printedLineTotal > 0 && Math.abs(expectedAfterDisc - printedLineTotal) > 1.5) {
      const rateRaw = nonPct[1].raw.replace(/,/g, "");
      const amtRaw = nonPct[nonPct.length - 1].raw.replace(/,/g, "");
      const rateTwoMatch = rateRaw.match(/^([237])(\d+(?:\.\d{1,2})?)$/);
      const amtTwoMatch = amtRaw.match(/^([237])(\d+(?:\.\d{1,2})?)$/);
      if (rateTwoMatch) {
        const candRate = Number(rateTwoMatch[2]);
        const candGross = round2(qty * candRate);
        const candAfterDisc = round2(candGross * (1 - discount / 100));
        if (Math.abs(candAfterDisc - printedLineTotal) <= 1.0) {
          rate = candRate;
          gross = candGross;
          expectedAfterDisc = candAfterDisc;
          ocrNormalized = true;
        }
      }
      if (!ocrNormalized && amtTwoMatch) {
        const candAmt = Number(amtTwoMatch[2]);
        if (Math.abs(expectedAfterDisc - candAmt) <= 1.0) {
          printedLineTotal = candAmt;
          ocrNormalized = true;
        }
      }
      // If both Rate and Amount share the same leading '2'/'3' OCR currency prefix and Qty * strippedRate === strippedAmount
      if (!ocrNormalized && rateTwoMatch && amtTwoMatch && rateTwoMatch[1] === amtTwoMatch[1]) {
        const candRate = Number(rateTwoMatch[2]);
        const candAmt = Number(amtTwoMatch[2]);
        const candGross = round2(qty * candRate);
        const candAfterDisc = round2(candGross * (1 - discount / 100));
        if (Math.abs(candAfterDisc - candAmt) <= 1.0) {
          rate = candRate;
          gross = candGross;
          expectedAfterDisc = candAfterDisc;
          printedLineTotal = candAmt;
          ocrNormalized = true;
        }
      }
    }

    if (Math.abs(expectedAfterDisc - printedLineTotal) <= 1.5) {
      confidence = ocrNormalized ? 78 : 95;
    } else if (expectedAfterDisc > 0 && Math.abs(expectedAfterDisc * (1 + taxRate / 100) - printedLineTotal) <= 2.0) {
      confidence = ocrNormalized ? 78 : 90;
    } else {
      confidence = 65;
      mathMismatch = qty > 0 && rate > 0 && printedLineTotal > 0;
    }
  } else {
    return null;
  }

  const grossPaise = Math.round(toPaise(rate) * qty);
  const discountPaise = mulRatePercentPaise(grossPaise, discount);
  const taxablePaise = grossPaise - discountPaise;
  const gstPaise = mulRatePercentPaise(taxablePaise, taxRate);

  const grossAmount = fromPaise(grossPaise);
  const discountAmount = fromPaise(discountPaise);
  const taxableValue = fromPaise(taxablePaise);
  const gstAmount = fromPaise(gstPaise);

  return {
    serial,
    itemName,
    hsnCode,
    unit,
    qty,
    unitPrice: rate,
    explicitZeroRate,
    grossAmount,
    discount,
    discountAmount,
    taxableValue,
    taxRate,
    gstAmount,
    lineTotal: taxableValue,
    printedLineTotal,
    mathMismatch: typeof mathMismatch === "boolean" ? mathMismatch : false,
    ocrNormalized: typeof ocrNormalized === "boolean" ? ocrNormalized : false,
    confidence,
  };
}

interface TableColumnAnchors {
  serialX?: number;
  serialRightX?: number;
  descriptionX?: number;
  descriptionLeftX?: number;
  qtyX?: number;
  qtyLeftX?: number;
  rateX?: number;
  amountX?: number;
}

function extractColumnAnchors(headerLine: SpatialLine): TableColumnAnchors {
  const anchors: TableColumnAnchors = {};
  for (const w of headerLine.words) {
    const t = w.text.toLowerCase().replace(/[^a-z0-9]/g, "");
    const cx = (w.x0 + w.x1) / 2;
    if (/^(?:sl|slno|sno|sr|srno|no|#)$/.test(t) && anchors.serialX === undefined) {
      anchors.serialX = cx;
      anchors.serialRightX = w.x1;
    } else if (/^(?:desc|description|item|particulars|product|goods)/.test(t) && anchors.descriptionX === undefined) {
      anchors.descriptionX = cx;
      anchors.descriptionLeftX = w.x0;
    } else if (/^(?:qty|quantity|qnty)$/.test(t) && anchors.qtyX === undefined) {
      anchors.qtyX = cx;
      anchors.qtyLeftX = w.x0;
    } else if (/^(?:rate|price|unitprice|priceunit)$/.test(t) && anchors.rateX === undefined) {
      anchors.rateX = cx;
    } else if (/^(?:amount|total|net|netamount)$/.test(t)) {
      anchors.amountX = cx;
    }
  }
  return anchors;
}

/**
 * Infers column X-centers from word alignment when TABLE_HEADER is unreadable
 * (inspired by jsvine/pdfplumber vertical_strategy: "text").
 */
function inferColumnAnchorsFromTextAlignment(lines: SpatialLine[]): TableColumnAnchors {
  const rateXs: number[] = [];
  const amountXs: number[] = [];
  const qtyXs: number[] = [];
  for (const ln of lines) {
    if (ln.region !== "TABLE_ROW" || ln.words.length < 3) continue;
    const tailX = findNumericTailStartX(ln.words);
    if (tailX === undefined) continue;
    const tailWords = ln.words.filter((w) => w.x0 >= tailX - 2).sort((a, b) => a.x0 - b.x0);
    const numWords = tailWords.filter((w) => /^\d+(?:,\d{3})*(?:\.\d{1,2})?$/.test(w.text.replace(/[₹$£€¥]/g, "")));
    if (numWords.length >= 3) {
      qtyXs.push((numWords[0].x0 + numWords[0].x1) / 2);
      rateXs.push((numWords[numWords.length - 2].x0 + numWords[numWords.length - 2].x1) / 2);
      amountXs.push((numWords[numWords.length - 1].x0 + numWords[numWords.length - 1].x1) / 2);
    }
  }
  const median = (arr: number[]) => {
    if (arr.length < 2) return undefined;
    const s = [...arr].sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  return {
    qtyX: median(qtyXs),
    rateX: median(rateXs),
    amountX: median(amountXs),
  };
}

/**
 * Merges vertically adjacent numeric-only column lines (e.g. from vertically centered table cells)
 * onto an immediately preceding description-only TABLE_ROW within <= 24px.
 */
function getQtyBoundary(anchors: TableColumnAnchors): number | undefined {
  if (anchors.qtyLeftX !== undefined) return anchors.qtyLeftX - 15;
  if (anchors.qtyX !== undefined) return anchors.qtyX - 40;
  return undefined;
}

function findNumericTailStartX(words: SpatialWord[]): number | undefined {
  if (words.length < 2) return undefined;
  const sorted = [...words].sort((a, b) => a.x0 - b.x0);
  let numCount = 0;
  let unitSeen = false;
  let tailStartX: number | undefined;
  for (let i = sorted.length - 1; i >= 1; i--) {
    const t = sorted[i].text.replace(/[₹$£€¥|]/g, "").trim();
    if (!t || /^[=|\\/_—–-]+$/.test(t)) continue;
    if (numCount >= 1 && /^[%Xx×]$/.test(t)) {
      tailStartX = sorted[i].x0;
      continue;
    }
    const lower = t.toLowerCase().replace(/[.,]/g, "");
    if (!unitSeen && KNOWN_UNITS.has(lower) && numCount >= 1 && numCount <= 6) {
      unitSeen = true;
      tailStartX = sorted[i].x0;
      continue;
    }
    if (/^-?\d+(?:,\d{3})*(?:\.\d{1,4})?%?$/.test(t)) {
      numCount++;
      tailStartX = sorted[i].x0;
      if (unitSeen) break;
      continue;
    }
    break;
  }
  return numCount >= 2 ? tailStartX : undefined;
}

function reconstructMergedRowText(
  activeWords: SpatialWord[],
  curWords: SpatialWord[],
  anchors: TableColumnAnchors,
  fallbackText: string,
): { text: string; words: SpatialWord[] } {
  if (activeWords.length === 0 || curWords.length === 0) {
    return { text: fallbackText, words: [...activeWords, ...curWords] };
  }
  const tailActiveX = findNumericTailStartX(activeWords);
  const tailCurX = findNumericTailStartX(curWords);

  let activeLeft: SpatialWord[];
  let curLeft: SpatialWord[];
  let rightWords: SpatialWord[];

  if (tailActiveX === undefined && tailCurX !== undefined) {
    // Line 1 is description/serial (+ optional trailing unit column); Line 2 has optional serial/desc + numeric columns
    const boundary = tailCurX - 5;
    const qtyBoundary = getQtyBoundary(anchors);
    const lastActive = activeWords[activeWords.length - 1];
    const unitAnchorX = qtyBoundary !== undefined ? qtyBoundary : boundary;
    const trailingUnitWord =
      lastActive &&
      KNOWN_UNITS.has(lastActive.text.toLowerCase().replace(/[^a-z]/g, "")) &&
      lastActive.x0 >= unitAnchorX
        ? lastActive
        : null;
    const descBoundary = anchors.descriptionX !== undefined ? anchors.descriptionX - 10 : undefined;
    const isSerialColToken = (w: SpatialWord) =>
      descBoundary !== undefined && w.x0 < descBoundary && (/^\d{1,3}[.)]?$/.test(w.text.trim()) || /^[A-Za-z]$/.test(w.text.trim()));
    const curSerial = curWords
      .filter((w) => isSerialColToken(w) && /^\d{1,3}[.)]?$/.test(w.text.trim()))
      .sort((a, b) => a.x0 - b.x0);
    activeLeft = [...curSerial, ...activeWords.filter((w) => w !== trailingUnitWord)];
    curLeft = curWords
      .filter((w) => w.x0 < boundary && !isSerialColToken(w))
      .sort((a, b) => a.x0 - b.x0);
    rightWords = [
      ...(trailingUnitWord ? [trailingUnitWord] : []),
      ...curWords.filter((w) => w.x0 >= boundary),
    ].sort((a, b) => a.x0 - b.x0);
  } else if (tailActiveX !== undefined) {
    // Line 1 already has numeric columns; Line 2 is wrapped description (or extra numeric cols)
    const boundary = tailActiveX - 5;
    activeLeft = activeWords.filter((w) => w.x0 < boundary);
    curLeft = curWords.filter((w) => w.x0 < boundary).sort((a, b) => a.x0 - b.x0);
    rightWords = [...activeWords, ...curWords]
      .filter((w) => w.x0 >= boundary)
      .sort((a, b) => a.x0 - b.x0);
  } else {
    const qtyBoundary = getQtyBoundary(anchors);
    if (qtyBoundary === undefined) {
      return { text: fallbackText, words: [...activeWords, ...curWords] };
    }
    activeLeft = activeWords.filter((w) => w.x0 < qtyBoundary);
    curLeft = curWords.filter((w) => w.x0 < qtyBoundary).sort((a, b) => a.x0 - b.x0);
    rightWords = [...activeWords, ...curWords]
      .filter((w) => w.x0 >= qtyBoundary)
      .sort((a, b) => a.x0 - b.x0);
  }

  const mergedWords = [...activeLeft, ...curLeft, ...rightWords];
  return {
    text: mergedWords
      .map((w) => w.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim(),
    words: mergedWords,
  };
}

function mergeVerticallyAlignedTableRows(pages: SpatialPage[]): void {
  for (const page of pages) {
    let anchors: TableColumnAnchors = page.isSynthetic ? {} : inferColumnAnchorsFromTextAlignment(page.lines);
    const maxLineGap = Math.max(28, Math.round((page.height || 1100) * 0.045));
    let activeRow: SpatialLine | null = null;

    for (let i = 0; i < page.lines.length; i++) {
      const cur = page.lines[i];
      if (cur.region === "TABLE_HEADER") {
        anchors = extractColumnAnchors(cur);
        activeRow = null;
        continue;
      }
      if (cur.region !== "TABLE_ROW") {
        activeRow = null;
        continue;
      }

      if (!activeRow) {
        activeRow = cur;
        continue;
      }

      const curCleaned = cleanTableLine(cur.text);
      const prevCleaned = cleanTableLine(activeRow.text);
      const curIsNumericTail =
        /^\d+(?:\.\d+)?\s*(?:pcs|pc|pce|pces|pieces?|pes|pos|nos|no|units?|ea|set|sets|box|pack|pkts?|kit)?\s+\d+(?:,\d{3})*(?:\.\d{1,2})?/i.test(curCleaned) ||
        (/^(?:[A-Za-z]\s+)?\d+(?:\.\d+)?\s+\d+(?:,\d{3})*\.\d{2}\s+\d+(?:,\d{3})*\.\d{2}\s*$/.test(curCleaned) &&
          !/[A-Za-z]{4,}/.test(curCleaned));
      const prevHasNoPrice = !/\d+(?:,\d{3})*\.\d{2}\s*$/.test(prevCleaned) && /[A-Za-z]{3,}/.test(prevCleaned);
      const prevHasSerial = extractSerialPrefix(prevCleaned).serial !== null;
      const curHasSerial = extractSerialPrefix(curCleaned).serial !== null;
      const prevIsCandidate = tryParseItemCandidate(activeRow.text, 0) !== null;
      const curIsCandidate = !curHasSerial && tryParseItemCandidate(cur.text, 0) !== null;
      const dy = Math.abs(cur.bbox.y0 - activeRow.bbox.y1);

      const qtyBoundary = getQtyBoundary(anchors);
      const alignedInNumericCols =
        qtyBoundary !== undefined &&
        cur.words.length > 0 &&
        (cur.words[0].x0 >= qtyBoundary ||
          (anchors.descriptionX !== undefined &&
            cur.words[0].x0 < anchors.descriptionX - 10 &&
            cur.words[0].text.trim().length <= 2 &&
            cur.words.length >= 2 &&
            cur.words[1].x0 >= qtyBoundary));

      const isWrappedDescContinuation =
        !curHasSerial &&
        !curIsCandidate &&
        /^[A-Za-z(]/.test(curCleaned) &&
        /[A-Za-z]{2,}/.test(curCleaned) &&
        curCleaned.length <= 80 &&
        (page.isSynthetic || anchors.qtyX === undefined || cur.bbox.x1 < anchors.qtyX + 20);

      const isNumericOnlyLine = (ln: SpatialLine | undefined): boolean => {
        if (!ln) return false;
        const c = cleanTableLine(ln.text);
        if (!c) return false;
        return (
          /^(?:\d{1,3}\s+)?\d+(?:\.\d+)?\s*(?:pcs|pc|pce|pces|pieces?|pes|pos|nos|no|units?|ea|set|sets|box|pack|pkts?|kit)?(?:\s+[^\s]+){1,4}$/i.test(c) &&
          !/[A-Za-z]{4,}/.test(
            c.replace(/\b(?:pcs|pc|pce|pces|pieces?|pes|pos|nos|no|units?|ea|set|sets|box|pack|pkts?|kit|total|inr|rs)\b/gi, ""),
          )
        );
      };
      const curIsCenteredSerialNumericOnly = curHasSerial && isNumericOnlyLine(cur);
      const nextTableLine = page.lines.slice(i + 1).find((l) => l.region === "TABLE_ROW" && l.text);
      const nextIsCenteredOrNumericOnly = isNumericOnlyLine(nextTableLine);

      const hasOpenParenInPrev = /\([^)}]*$/.test(prevCleaned) || (activeRow.text.includes("(") && !activeRow.text.includes(")") && !activeRow.text.includes("}"));
      const shouldMerge =
        dy <= maxLineGap &&
        (
          (curIsCenteredSerialNumericOnly && !prevIsCandidate && prevHasNoPrice && !prevHasSerial) ||
          (!curHasSerial && (
            (!prevIsCandidate && (
              ((curIsNumericTail || alignedInNumericCols) && prevHasNoPrice) ||
              (prevHasSerial && curIsCandidate) ||
              (isWrappedDescContinuation && prevHasNoPrice)
            )) ||
            (isWrappedDescContinuation && !nextIsCenteredOrNumericOnly && (hasOpenParenInPrev || (!page.isSynthetic && anchors.qtyX !== undefined && curCleaned.split(/\s+/).length <= 3)))
          ))
        );

      if (shouldMerge) {
        if (curIsCenteredSerialNumericOnly && cur.words.length >= 2) {
          // Place centered serial first, then top description line, then numeric columns
          const curSorted = [...cur.words].sort((a, b) => a.x0 - b.x0);
          const serialWord = curSorted[0];
          const numericWords = curSorted.slice(1);
          const mergedWords = [serialWord, ...activeRow.words, ...numericWords];
          activeRow.text = mergedWords.map((w) => w.text).join(" ").replace(/\s+/g, " ").trim();
          activeRow.words = mergedWords;
        } else {
          const fallback = `${activeRow.text} ${cur.text}`.trim();
          if (page.isSynthetic) {
            if (prevIsCandidate && isWrappedDescContinuation) {
              const tailMatch = activeRow.text.match(/^(.*?)\s+(\d+(?:\.\d+)?\s*(?:pcs|pc|pce|pces|pieces?|pes|pos|nos|no|units?|ea|set|sets|box|pack|pkts?|kit)?\s+(?:[₹$£€¥ZTf]\s*)?\d+(?:,\d{3})*(?:\.\d{1,2})?.*)$/i);
              activeRow.text = tailMatch ? `${tailMatch[1]} ${cur.text} ${tailMatch[2]}`.trim() : fallback;
            } else {
              activeRow.text = fallback;
            }
            activeRow.words = [...activeRow.words, ...cur.words];
          } else {
            const merged = reconstructMergedRowText(activeRow.words, cur.words, anchors, fallback);
            activeRow.text = merged.text;
            activeRow.words = merged.words;
          }
        }
        activeRow.bbox = {
          ...activeRow.bbox,
          x1: Math.max(activeRow.bbox.x1, cur.bbox.x1),
          y1: Math.max(activeRow.bbox.y1, cur.bbox.y1),
        };
        cur.region = "TERMS_AND_FOOTER"; // mark consumed so it isn't double-counted
        cur.text = "";
      } else {
        activeRow = cur;
      }
    }
  }

  // Cross-page boundary continuation: if page N ends with an incomplete TABLE_ROW and page N+1
  // begins with a non-serial wrapped continuation or numeric tail, merge them into one row.
  for (let p = 0; p < pages.length - 1; p++) {
    const prevTableRows = pages[p].lines.filter((l) => l.region === "TABLE_ROW" && l.text);
    const nextTableRows = pages[p + 1].lines.filter((l) => l.region === "TABLE_ROW" && l.text);
    if (prevTableRows.length === 0 || nextTableRows.length === 0) continue;

    const lastRow = prevTableRows[prevTableRows.length - 1];
    const firstRow = nextTableRows[0];
    const lastIsCandidate = tryParseItemCandidate(lastRow.text, 0) !== null;

    const nextCleaned = cleanTableLine(firstRow.text);
    const nextHasSerial = extractSerialPrefix(nextCleaned).serial !== null;
    if (nextHasSerial) continue;

    const nextIsNumericTail = /^\d+(?:\.\d+)?\s*(?:pcs|pc|pce|pces|pieces?|pes|pos|nos|no|units?|ea|set|sets|box|pack|pkts?|kit)?\s+\d+(?:,\d{3})*(?:\.\d{1,2})?/i.test(nextCleaned);
    const nextIsCandidate = tryParseItemCandidate(firstRow.text, 0) !== null;
    const nextIsWrapped = /^[A-Za-z(]/.test(nextCleaned) && !nextIsCandidate && nextCleaned.length <= 80;

    if (!lastIsCandidate && (nextIsNumericTail || nextIsCandidate || nextIsWrapped)) {
      lastRow.text = `${lastRow.text} ${firstRow.text}`.trim();
      lastRow.words = [...lastRow.words, ...firstRow.words];
      firstRow.region = "TERMS_AND_FOOTER";
      firstRow.text = "";
    } else if (lastIsCandidate && nextIsWrapped) {
      const merged = reconstructMergedRowText(lastRow.words, firstRow.words, {}, `${lastRow.text} ${firstRow.text}`.trim());
      lastRow.text = merged.text;
      lastRow.words = merged.words;
      firstRow.region = "TERMS_AND_FOOTER";
      firstRow.text = "";
    }
  }
}

export function runInvoicePipeline(pages: SpatialPage[]): PipelineResult {
  const fullText = pages.map((p) => p.lines.map((l) => l.text).join("\n")).join("\n");
  const avgConfidence =
    pages.length > 0
      ? round2(pages.reduce((s, p) => s + (p.failed ? 0 : p.confidence), 0) / pages.length)
      : 0;
  const failedPages = pages.filter((p) => p.failed).map((p) => p.pageNumber);

  classifyPagesIntoRegions(pages);
  mergeVerticallyAlignedTableRows(pages);

  const gstMatches = Array.from(fullText.matchAll(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/g)).map((m) => m[1]);
  const supplierGst = gstMatches[0] || "";
  const recipientGst = gstMatches[1] || "";

  const invMatch = fullText.match(/(?:tax\s*invoice|invoice|bill|inv)[ \t]*(?:[nm][eo0]\.?|number|num\.?|#|:)?[ \t]*[:.\-=|]?[ \t]*((?=[A-Z0-9\-\/]*\d)[A-Z0-9\-\/]{3,32})/i);
  const dateMatch = fullText.match(/(?:invoice\s*date|bill\s*date|dated|date|dt)[ \t]*[:.\-]?[ \t]*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i);
  const dueMatch = fullText.match(/(?:due\s*date|payment\s*due)[ \t]*[:.\-]?[ \t]*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i);
  const poMatch = fullText.match(/(?:p\.?o\.?|purchase\s*order)[ \t]*(?:no\.?|number|#|:)?[ \t]*[:.\-]?[ \t]*((?=[A-Z0-9\-\/]*\d)[A-Z0-9\-\/]{3,32})/i);

  const printedSubtotal = parseAmount(fullText, /(?:sub[\s\-]?total|taxable\s*(?:amount|value))\s*[:.\-]?\s*(?:INR|USD|Rs\.?|[₹$£€¥]|[TFZ](?=\s+\d))?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const cgst = parseAmount(fullText, /cgst(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const sgst = parseAmount(fullText, /(?:sgst|utgst)(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const igst = parseAmount(fullText, /igst(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const cess = parseAmount(fullText, /cess(?:\s*@?\s*\d+(?:\.\d+)?%?)?[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const gstTax = fromPaise(toPaise(cgst) + toPaise(sgst) + toPaise(igst)) || parseAmount(fullText, /(?:total\s*tax|gst\s*(?:tax|amount))\s*[:.\-]?\s*(?:INR|Rs\.?|[₹$£€¥])?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const freightCharges = parseAmount(fullText, /(?:freight|shipping)(?:\s*charges?)?\s*[:.\-]?\s*(?:INR|Rs\.?|[₹$£€¥])?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const packingCharges = parseAmount(fullText, /(?:packing|handling)(?:\s*charges?)?\s*[:.\-]?\s*(?:INR|Rs\.?|[₹$£€¥])?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const otherCharges = parseAmount(fullText, /other\s*charges?\s*[:.\-]?\s*(?:INR|Rs\.?|[₹$£€¥])?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const printedDiscount = parseAmount(fullText, /(?:overall\s*discount|total\s*discount|less\s*discount|(?:^|\n)\s*discount)\s*[:.\-]\s*(?:INR|Rs\.?|[₹$£€¥])?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const roundOffMatch = fullText.match(/round\s*off[^0-9\-\n]*(-?[0-9,]+(?:\.\d{1,2})?)/i);
  const roundOff = roundOffMatch && roundOffMatch[1] ? Number(roundOffMatch[1].replace(/,/g, "")) || 0 : 0;
  let printedGrandTotal =
    parseAmount(fullText, /(?:grand\s*total|total\s*(?:invoice\s*)?amount|net\s*(?:amount|payable)|total\s*payable|amount\s*payable|bill\s*amount|total\s*value|invoice\s*total)\s*[:.\-]?\s*(?:INR|USD|Rs\.?|[₹$£€¥]|[TFZ](?=\s+\d))?\s*([0-9,]+(?:\.\d{1,2})?)/i) ||
    parseAmount(fullText, /^total\s*[:.\-]\s*(?:INR|USD|Rs\.?|[₹$£€¥]|[TFZ](?=\s+\d))?\s*([0-9,]+(?:\.\d{1,2})?)/im) ||
    parseAmount(fullText, /^total\s+(?:\d+\s+)?(?:INR|USD|Rs\.?|[₹$£€¥]|[TFZ](?=\s+\d))?\s*([0-9,]+\.\d{2})\b/im);
  const receivedAmount = parseAmount(fullText, /\breceived\s*[:.\-]?\s*(?:INR|USD|Rs\.?|[₹$£€¥]|[TFZ](?=\s+\d))?\s*([0-9,]+(?:\.\d{1,2})?)/i);

  const explicitInclusive = /(?:inclusive\s+of\s+(?:all\s+)?tax(?:es)?|incl\.?\s*(?:of\s+)?(?:gst|tax)|prices?\s+are\s+tax\s*inclusive|rate\s*\(\s*incl\.?\s*tax\s*\))/i.test(fullText);

  let taxMode: "intra" | "inter" | "mixed" = "intra";
  if (igst > 0 && cgst === 0 && sgst === 0) taxMode = "inter";
  else if (igst > 0 && (cgst > 0 || sgst > 0)) taxMode = "mixed";

  // Infer rate only from explicit tax/subtotal amounts on the invoice; NEVER hardcode 18%
  const defaultTaxRate =
    gstTax > 0 && printedSubtotal > 0
      ? round2((gstTax / printedSubtotal) * 100)
      : 0;

  const lineItems: PipelineLineItem[] = [];
  const excludedItems: ExcludedRowRecord[] = [];
  let lastItem: PipelineLineItem | null = null;
  let detectedTableRows = 0;
  let validItemsCount = 0;
  let unresolvedRowsCount = 0;

  for (const page of pages) {
    let pageAnchors: TableColumnAnchors = page.isSynthetic ? {} : inferColumnAnchorsFromTextAlignment(page.lines);
    for (const line of page.lines) {
      if (line.region === "TABLE_HEADER") {
        pageAnchors = extractColumnAnchors(line);
        lastItem = null;
        continue;
      }
      // Skip lines already consumed by mergeVerticallyAlignedTableRows without resetting lastItem
      if (!line.text) {
        continue;
      }
      if (line.region !== "TABLE_ROW") {
        lastItem = null;
        continue;
      }

      const cleaned = cleanTableLine(line.text);
      if (!cleaned || /^[-=_.*]{3,}$/.test(cleaned)) {
        detectedTableRows++;
        excludedItems.push({
          source_page: page.pageNumber,
          source_row_index: line.rowIndex,
          original_text: line.text,
          region: "TABLE_ROW",
          exclusion_reason: "Table divider or blank line",
        });
        continue;
      }

      const candidate = tryParseItemCandidate(
        line.text,
        defaultTaxRate,
        page.isSynthetic ? undefined : pageAnchors,
        page.isSynthetic ? undefined : line.words,
      );
      if (candidate && candidate.unitPrice === null) {
        detectedTableRows++;
        unresolvedRowsCount++;
        const unresolvedAmbiguous: PipelineLineItem = {
          id: `p${page.pageNumber}-r${line.rowIndex}`,
          classification: "UNRESOLVED_ITEM",
          source_page: page.pageNumber,
          source_row_index: line.rowIndex,
          source_bbox: line.bbox,
          serial_number: candidate.serial,
          item_name: candidate.itemName,
          original_item_name: line.text,
          description: `Ambiguous price (${candidate.ambiguousPrice?.toFixed(2) ?? "?"}) for qty ${candidate.qty} — verify Unit Rate`,
          category: inferCategoryFromName(candidate.itemName),
          quantity: candidate.qty,
          unit_price: null,
          gross_amount: 0,
          discount: candidate.discount,
          discount_amount: 0,
          taxable_value: 0,
          tax_rate: candidate.taxRate,
          gst_amount: 0,
          line_total: 0,
          unit: candidate.unit,
          hsn_code: candidate.hsnCode,
          explicit_zero_rate: false,
          confidence_score: candidate.confidence,
          needs_review: true,
          status: "⚠ UNRESOLVED",
          errors: [`Cannot distinguish Rate vs Amount for value ${candidate.ambiguousPrice?.toFixed(2) ?? ""} — enter Unit Rate`],
          warnings: [`Source p.${page.pageNumber} row ${line.rowIndex}: ${line.text}`],
          field_confidences: { item_name: 80, quantity: 85, unit_price: 0 },
        };
        lineItems.push(unresolvedAmbiguous);
        lastItem = unresolvedAmbiguous;
        continue;
      }
      if (candidate && candidate.unitPrice !== null) {
        detectedTableRows++;
        validItemsCount++;
        const item: PipelineLineItem = {
          id: `p${page.pageNumber}-r${line.rowIndex}`,
          classification: "VALID_ITEM",
          source_page: page.pageNumber,
          source_row_index: line.rowIndex,
          source_bbox: line.bbox,
          serial_number: candidate.serial,
          item_name: candidate.itemName,
          original_item_name: line.text,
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
          explicit_zero_rate: candidate.explicitZeroRate,
          confidence_score: Math.min(100, Math.round((candidate.confidence + Math.max(avgConfidence, 50)) / 2)),
          needs_review: candidate.mathMismatch || candidate.confidence < 75 || avgConfidence < 60,
          status: candidate.mathMismatch
            ? "⚠ NEEDS REVIEW"
            : avgConfidence < 60
              ? "⚠ LOW OCR CONFIDENCE"
              : "✓ VERIFIED NEW",
          errors: [],
          warnings: [
            ...(candidate.ocrNormalized ? ["OCR normalized likely '₹'→'2' prefix using row math — please verify rate/amount"] : []),
            ...(candidate.mathMismatch ? [`Row math mismatch: Qty × Rate (${candidate.grossAmount.toFixed(2)}) ≠ printed line amount (${candidate.printedLineTotal.toFixed(2)})`] : []),
          ],
          field_confidences: {
            item_name: Math.round(avgConfidence || 80),
            quantity: candidate.confidence,
            unit: candidate.unit ? 90 : 50,
            unit_price: candidate.mathMismatch ? 40 : candidate.ocrNormalized ? 72 : candidate.confidence,
            hsn_code: candidate.hsnCode ? 90 : 0,
            discount: candidate.discount > 0 ? 85 : 95,
            tax_rate: candidate.taxRate > 0 ? 85 : 80,
            tax_amount: candidate.gstAmount > 0 ? 85 : 80,
            line_total: candidate.mathMismatch ? 40 : candidate.confidence,
          },
        };
        lineItems.push(item);
        lastItem = item;
        continue;
      }

      // Wrapped description for the immediately preceding item (NOT starting with a serial number, and never containing prices)
      const prevItemComplete =
        lastItem && lastItem.quantity !== null && lastItem.unit_price !== null && !/\([^)]*$/.test(lastItem.item_name);
      const looksLikeNewItemDesc =
        prevItemComplete &&
        /\b(?:pcs|pc|pce|pces|pieces?|pes|pos|nos|units?|set|sets|box|pack|pkts?|kit)\s*$/i.test(cleaned);
      if (
        lastItem &&
        !looksLikeNewItemDesc &&
        !/^\d{1,3}[.)\s]+[A-Za-z]/.test(cleaned) &&
        !/\d{4,}/.test(cleaned) &&
        !/\d+(?:,\d{3})*\.\d{2}/.test(cleaned) &&
        cleaned.length >= 3 &&
        cleaned.length <= 80 &&
        /[A-Za-z]{2,}/.test(cleaned)
      ) {
        const hasOpenParen = /\([^)]*$/.test(lastItem.item_name);
        const isShortTitleContinuation = cleaned.split(/\s+/).length <= 2 && !/[+:]/.test(cleaned);
        if (hasOpenParen || isShortTitleContinuation) {
          lastItem.item_name = `${lastItem.item_name} ${cleaned}`.trim();
        } else {
          lastItem.description = lastItem.description ? `${lastItem.description} ${cleaned}` : cleaned;
        }
        continue;
      }

      // Unresolved table row inside TABLE_ROW region — DO NOT fabricate qty=1, rate=0!
      if (/^\d{1,3}[.)\s]+[A-Za-z]/.test(cleaned) || (/\d/.test(cleaned) && /[A-Za-z]{3,}/.test(cleaned)) || (/^[A-Za-z][A-Za-z0-9\s\-()]{4,}$/.test(cleaned) && cleaned.length >= 6)) {
        const { serial, rest } = extractSerialPrefix(cleaned);
        detectedTableRows++;
        unresolvedRowsCount++;
        // Preserve any trailing decimal price if present (without fabricating quantity)
        const trailingPriceMatch = rest.match(/\b(\d+(?:,\d{3})*\.\d{2})\s*$/);
        const extractedRate = trailingPriceMatch ? Number(trailingPriceMatch[1].replace(/,/g, "")) : null;
        const fallbackName = rest.replace(/[0-9.,%]+$/g, "").trim() || cleaned.slice(0, 60);
        const unresolved: PipelineLineItem = {
          id: `p${page.pageNumber}-r${line.rowIndex}`,
          classification: "UNRESOLVED_ITEM",
          source_page: page.pageNumber,
          source_row_index: line.rowIndex,
          source_bbox: line.bbox,
          serial_number: serial,
          item_name: fallbackName,
          original_item_name: line.text,
          description: "Unresolved table row — verify quantity and rate against invoice",
          category: inferCategoryFromName(fallbackName),
          quantity: null,
          unit_price: extractedRate,
          gross_amount: 0,
          discount: 0,
          discount_amount: 0,
          taxable_value: 0,
          tax_rate: defaultTaxRate,
          gst_amount: 0,
          line_total: 0,
          unit: "pcs",
          hsn_code: "",
          explicit_zero_rate: false,
          confidence_score: 25,
          needs_review: true,
          status: "⚠ UNRESOLVED",
          errors: ["Missing or unreadable quantity/unit rate — manual entry required"],
          warnings: [`Source p.${page.pageNumber} row ${line.rowIndex}: ${line.text}`],
          field_confidences: { item_name: 40, quantity: 0, unit_price: extractedRate !== null ? 60 : 0 },
        };
        lineItems.push(unresolved);
        lastItem = unresolved;
      } else {
        detectedTableRows++;
        excludedItems.push({
          source_page: page.pageNumber,
          source_row_index: line.rowIndex,
          original_text: line.text,
          region: "TABLE_ROW",
          exclusion_reason: "Non-item annotation inside table",
        });
      }
    }
  }

  // Contextual serial-number disambiguation for items whose leading number precedes a spec/unit word
  // (e.g. "5 Cell Holder", "3 Pin Connector", "4 Channel Relay", "2 Meter Cable", "8 GB Memory Card").
  // Promote the leading integer to serial_number ONLY when neighboring items establish a sequential serial progression.
  const hasAnySerials = lineItems.some((it) => it.serial_number !== null);
  if (hasAnySerials) {
    for (let i = 0; i < lineItems.length; i++) {
      const it = lineItems[i];
      if (it.serial_number !== null) continue;
      const m = it.item_name.match(/^(\d{1,3})\s+([A-Za-z0-9].*)$/);
      if (!m) continue;
      const candidateNum = Number(m[1]);
      const restName = m[2].trim();
      const firstWord = (restName.split(/\s+/)[0] || "").toLowerCase().replace(/[^a-z]/g, "");
      const startsWithModelSpec = /^\d+(?:\*\d+|[A-Za-z])/.test(restName);
      if (!startsWithModelSpec && !SPEC_PREFIX_UNITS.has(firstWord) && !KNOWN_UNITS.has(firstWord)) continue;
      const prevSerial = i > 0 ? lineItems[i - 1].serial_number : null;
      const nextSerial = i + 1 < lineItems.length ? lineItems[i + 1].serial_number : null;
      const fitsSequence = startsWithModelSpec
        ? prevSerial !== null && nextSerial !== null && candidateNum === prevSerial + 1 && candidateNum === nextSerial - 1
        : (prevSerial !== null && candidateNum === prevSerial + 1) ||
          (nextSerial !== null && candidateNum === nextSerial - 1);
      if (fitsSequence && /[A-Za-z]{2,}/.test(restName)) {
        it.serial_number = candidateNum;
        it.item_name = restName;
      }
    }

    // Recover single-character OCR-confusable serials (e.g. '8' -> 'a'/'B', '5' -> 'S') strictly between consecutive serials
    for (let i = 1; i < lineItems.length - 1; i++) {
      const it = lineItems[i];
      if (it.serial_number !== null) continue;
      const prevSerial = lineItems[i - 1].serial_number;
      const nextSerial = lineItems[i + 1].serial_number;
      if (prevSerial !== null && nextSerial !== null && nextSerial === prevSerial + 2) {
        const mChar = it.item_name.match(/^([aAbBsS&@])\s+(.+)$/);
        if (mChar && /[A-Za-z0-9]{3,}/.test(mChar[2])) {
          it.serial_number = prevSerial + 1;
          it.item_name = mChar[2].trim();
        }
      }
    }
  }

  // Serial-number gap detection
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

  const supplierHeaderLine = pages[0]?.lines.find((l) => l.region === "SUPPLIER_HEADER");
  const supplierName = supplierHeaderLine?.text.slice(0, 100) || "";

  const rawItemsSumPaise = lineItems.reduce((sum, it) => sum + toPaise(it.taxable_value), 0);
  const extraChargesPaise = toPaise(freightCharges) + toPaise(packingCharges) + toPaise(otherCharges);
  const printedAdjustmentPaise = extraChargesPaise - toPaise(printedDiscount) + toPaise(roundOff);
  const inferredInclusive =
    !explicitInclusive &&
    gstTax > 0 &&
    printedGrandTotal > 0 &&
    Math.abs(fromPaise(rawItemsSumPaise + printedAdjustmentPaise) - printedGrandTotal) <= 0.5 &&
    Math.abs(fromPaise(rawItemsSumPaise + toPaise(gstTax) + printedAdjustmentPaise) - printedGrandTotal) > 0.5;
  const taxInclusive = explicitInclusive || inferredInclusive;

  if (taxInclusive) {
    const gstTotalPaise = toPaise(gstTax);
    for (const it of lineItems) {
      if (it.classification !== "VALID_ITEM") continue;
      const effectiveRate = it.tax_rate > 0 ? it.tax_rate : defaultTaxRate;
      const inclusivePaise = toPaise(it.taxable_value);
      if (effectiveRate > 0) {
        const pctBasis = Math.round((effectiveRate + Number.EPSILON) * 100);
        const basePaise = Math.round((inclusivePaise * 10_000) / (10_000 + pctBasis));
        const taxPaise = inclusivePaise - basePaise;
        it.tax_rate = effectiveRate;
        it.taxable_value = fromPaise(basePaise);
        it.gst_amount = fromPaise(taxPaise);
        it.line_total = fromPaise(basePaise);
      } else if (gstTotalPaise > 0 && rawItemsSumPaise > gstTotalPaise) {
        const taxPaise = Math.round((inclusivePaise * gstTotalPaise) / rawItemsSumPaise);
        const basePaise = inclusivePaise - taxPaise;
        it.tax_rate = basePaise > 0 ? round2((taxPaise / basePaise) * 100) : 0;
        it.taxable_value = fromPaise(basePaise);
        it.gst_amount = fromPaise(taxPaise);
        it.line_total = fromPaise(basePaise);
      }
    }
  }

  const grossSubtotalPaise = lineItems.reduce((sum, it) => sum + toPaise(it.gross_amount), 0);
  const totalItemDiscountPaise = lineItems.reduce((sum, it) => sum + toPaise(it.discount_amount), 0);
  const itemsSubtotalPaise = lineItems.reduce((sum, it) => sum + toPaise(it.taxable_value), 0);
  const itemsGstPaise = lineItems.reduce((sum, it) => sum + toPaise(it.gst_amount), 0);

  const grossSubtotal = fromPaise(grossSubtotalPaise);
  const totalDiscount = fromPaise(totalItemDiscountPaise + toPaise(printedDiscount));
  const itemsSubtotal = fromPaise(itemsSubtotalPaise);
  const itemsGstSum = fromPaise(itemsGstPaise);
  const effectiveGstTax = gstTax > 0 ? gstTax : itemsGstSum;
  const effectiveGstPaise = toPaise(effectiveGstTax);
  const effectiveCgst = cgst > 0 ? cgst : (taxMode === "intra" && effectiveGstPaise > 0 ? fromPaise(Math.floor(effectiveGstPaise / 2)) : 0);
  const effectiveSgst = sgst > 0 ? sgst : (taxMode === "intra" && effectiveGstPaise > 0 ? fromPaise(effectiveGstPaise - toPaise(effectiveCgst)) : 0);
  const effectiveIgst = igst > 0 ? igst : (taxMode === "inter" && effectiveGstPaise > 0 ? effectiveGstTax : 0);

  const taxableAmount = validItemsCount > 0 ? itemsSubtotal : printedSubtotal;
  const calculatedGrandTotal =
    validItemsCount > 0
      ? fromPaise(
          itemsSubtotalPaise +
            effectiveGstPaise +
            toPaise(cess) +
            extraChargesPaise -
            toPaise(printedDiscount) +
            toPaise(roundOff),
        )
      : 0;

  const parseAmountInWords = (text: string): number => {
    const wordsMap: Record<string, number> = {
      zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
      ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
      seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
      sixty: 60, seventy: 70, eighty: 80, ninety: 90,
    };
    const scales: Record<string, number> = { hundred: 100, thousand: 1000, lakh: 100000, crore: 10000000 };
    const m = text.match(/([A-Za-z\s-]+)\b(?:rupees?|inr)\s*(?:only)?/i);
    if (!m) return 0;
    const tokens = m[1].toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean);
    let total = 0;
    let current = 0;
    let matched = false;
    for (const tok of tokens) {
      if (tok === "and") continue;
      if (tok in wordsMap) {
        current += wordsMap[tok];
        matched = true;
      } else if (tok === "hundred") {
        current = (current || 1) * 100;
        matched = true;
      } else if (tok in scales) {
        total += (current || 1) * scales[tok];
        current = 0;
        matched = true;
      } else {
        // Reset if preceding noise words appeared before the actual amount phrase
        if (matched && total === 0 && current === 0) matched = false;
      }
    }
    return matched ? total + current : 0;
  };
  const amountInWords = parseAmountInWords(fullText);

  // Normalize OCR '₹' -> '2'/'3'/'7' prefix on printedGrandTotal ONLY when doubly confirmed by Sub Total / Received / Amount-in-Words and calculatedGrandTotal
  if (printedGrandTotal > 0 && Math.abs(printedGrandTotal - calculatedGrandTotal) > 1) {
    const gtStr = String(printedGrandTotal).match(/^([237])(\d+(?:\.\d{1,2})?)$/);
    if (gtStr) {
      const strippedTotal = Number(gtStr[2]);
      const confirmedByIndependentSignal =
        (printedSubtotal > 0 && Math.abs(strippedTotal - printedSubtotal) <= 0.05) ||
        (receivedAmount > 0 && Math.abs(strippedTotal - receivedAmount) <= 0.05) ||
        (amountInWords > 0 && Math.abs(strippedTotal - amountInWords) <= 0.05);
      if (confirmedByIndependentSignal && Math.abs(strippedTotal - calculatedGrandTotal) <= 0.05) {
        printedGrandTotal = strippedTotal;
      }
    }
  }

  const discrepancyAmount =
    validItemsCount > 0 && printedGrandTotal > 0
      ? round2(Math.abs(calculatedGrandTotal - printedGrandTotal))
      : 0;
  const hasTotalMismatch = validItemsCount > 0 && printedGrandTotal > 0 && discrepancyAmount > 0.5;
  const discrepancies: string[] = [];
  if (hasTotalMismatch) {
    discrepancies.push(
      `Calculated total (${calculatedGrandTotal.toFixed(2)}) differs from printed invoice total (${printedGrandTotal.toFixed(2)}) by ${discrepancyAmount.toFixed(2)}`,
    );
  }

  if (igst > 0 && (cgst > 0 || sgst > 0)) {
    discrepancies.push("Incompatible GST structures detected: IGST cannot be combined with CGST/SGST on the same invoice.");
  }

  // Detect ambiguous or unreadable tax lines (tax keyword present with no valid numeric amount and not explicitly 0/Nil/Exempt)
  const taxKeywordLines = fullText
    .split(/\r?\n/)
    .filter((ln) => /\b(?:cgst|sgst|utgst|igst|total\s*tax|gst\s*(?:amount|tax))\b/i.test(ln));
  const hasUnreadableTaxLine =
    taxKeywordLines.length > 0 &&
    effectiveGstTax === 0 &&
    taxKeywordLines.some(
      (ln) => !/\b(?:0+(?:\.0{1,2})?|nil|exempt|none|n\/a|no\s*tax)\b/i.test(ln),
    );
  if (hasUnreadableTaxLine) {
    discrepancies.push("Tax/GST line detected on invoice, but tax rate or amount could not be read — verify tax details.");
  }

  const mathMismatchItems = lineItems.filter(
    (it) => it.classification === "VALID_ITEM" && it.warnings.some((w) => w.includes("Row math mismatch")),
  );
  if (mathMismatchItems.length > 0 && !taxInclusive) {
    discrepancies.push(
      `Item-level calculation mismatch on ${mathMismatchItems.length} row(s) — verify individual rates/quantities (a matching grand total does not override row errors).`,
    );
  }

  if (supplierGst && recipientGst) {
    const sameState = supplierGst.slice(0, 2) === recipientGst.slice(0, 2);
    if (sameState && igst > 0 && cgst === 0 && sgst === 0) {
      discrepancies.push("Supplier & recipient GSTIN share the same state code, but IGST was printed instead of CGST+SGST.");
    } else if (!sameState && (cgst > 0 || sgst > 0) && igst === 0) {
      discrepancies.push("Supplier & recipient GSTIN have different state codes, but CGST+SGST was printed instead of IGST.");
    }
  }

  const hasUnexplainedZero = lineItems.some(
    (it) => it.classification === "VALID_ITEM" && (it.unit_price === 0 || it.unit_price === null) && !it.explicit_zero_rate,
  );

  let reconciliationStatus: ReconciliationStatus = "reconciled";
  if (validItemsCount === 0 || unresolvedRowsCount > 0 || failedPages.length > 0 || hasUnexplainedZero || serialGaps.length > 0) {
    reconciliationStatus = "not_reconciled_unresolved_items";
  } else if (printedGrandTotal <= 0) {
    reconciliationStatus = "not_reconciled_missing_total";
  } else if (hasTotalMismatch || discrepancies.length > 0) {
    reconciliationStatus = "not_reconciled_mismatch";
  }

  const accounted = validItemsCount + unresolvedRowsCount + excludedItems.length;
  const missingOrUnaccounted = Math.max(0, detectedTableRows - accounted);

  const warnings: string[] = [];
  if (lineItems.length === 0) {
    warnings.push("Document processed, but no item-table rows were extracted. You can add items manually.");
  }
  if (unresolvedRowsCount > 0) {
    warnings.push(`${unresolvedRowsCount} candidate item row(s) require manual quantity/rate verification.`);
  }
  if (serialGaps.length > 0) {
    warnings.push(`Serial number gap detected: missing #${serialGaps.join(", #")}.`);
  }
  if (failedPages.length > 0) {
    warnings.push(`Page(s) ${failedPages.join(", ")} failed OCR.`);
  }
  if (avgConfidence > 0 && avgConfidence < 60) {
    warnings.push(`Low OCR confidence (${Math.round(avgConfidence)}%). Verify all numbers carefully.`);
  }

  return {
    raw_text: fullText,
    ocr_confidence: avgConfidence,
    extraction_status: lineItems.length > 0 ? "completed" : "completed_no_items",
    reconciliation_status: reconciliationStatus,
    coverage: {
      total_pages: pages.length,
      pages_processed: pages.length - failedPages.length,
      failed_pages: failedPages,
      detected_table_rows: detectedTableRows,
      valid_items: validItemsCount,
      parsed_rows: validItemsCount,
      unresolved_rows: unresolvedRowsCount,
      excluded_non_item_rows: excludedItems.length,
      missing_or_unaccounted_rows: missingOrUnaccounted,
      serial_gaps: serialGaps,
    },
    metadata: {
      supplier_name: supplierName,
      supplier_gst: supplierGst,
      recipient_gst: recipientGst,
      invoice_number: invMatch?.[1] || "",
      invoice_date: dateMatch?.[1] || "",
      due_date: dueMatch?.[1] || "",
      po_number: poMatch?.[1] || "",
      tax_mode: taxMode,
      tax_inclusive: taxInclusive,
      tax_treatment: effectiveGstTax === 0 && !hasUnreadableTaxLine ? "none" : taxInclusive ? "inclusive" : "exclusive",
      gross_subtotal: grossSubtotal,
      total_discount: totalDiscount,
      subtotal: itemsSubtotal,
      printed_subtotal: printedSubtotal > 0 ? printedSubtotal : null,
      taxable_amount: taxableAmount,
      printed_taxable_amount: printedSubtotal > 0 ? printedSubtotal : null,
      cgst: effectiveCgst,
      printed_cgst: cgst > 0 ? cgst : null,
      sgst: effectiveSgst,
      printed_sgst: sgst > 0 ? sgst : null,
      igst: effectiveIgst,
      printed_igst: igst > 0 ? igst : null,
      cess,
      gst_tax: effectiveGstTax,
      printed_gst_tax: gstTax > 0 ? gstTax : null,
      freight_charges: freightCharges,
      packing_charges: packingCharges,
      other_charges: fromPaise(extraChargesPaise),
      discount: printedDiscount,
      round_off: roundOff,
      grand_total: printedGrandTotal,
      printed_grand_total: printedGrandTotal > 0 ? printedGrandTotal : null,
      calculated_total: calculatedGrandTotal,
      calculated_grand_total: calculatedGrandTotal,
      has_discrepancy: reconciliationStatus !== "reconciled",
      discrepancy_amount: discrepancyAmount,
      discrepancies,
      reconciliation_status: reconciliationStatus,
      fields: {},
      confidence: {
        overall: avgConfidence,
        supplier_name: supplierName ? Math.round(avgConfidence || 80) : 0,
        invoice_number: invMatch ? Math.max(75, Math.round(avgConfidence)) : 0,
        invoice_date: dateMatch ? Math.max(75, Math.round(avgConfidence)) : 0,
        subtotal: itemsSubtotal > 0 ? Math.round(avgConfidence || 85) : 0,
        gst_tax: hasUnreadableTaxLine ? 25 : effectiveGstTax > 0 ? 90 : 85,
        grand_total: printedGrandTotal > 0 ? (hasTotalMismatch ? 55 : 95) : 0,
      },
      uncertain_fields: [
        ...(avgConfidence < 60 ? ["overall"] : []),
        ...(hasUnreadableTaxLine ? ["tax"] : []),
        ...(mathMismatchItems.length > 0 && !taxInclusive ? ["line_items"] : []),
      ],
      is_duplicate: false,
      duplicate_info: null,
      supplier_match: null,
    },
    line_items: lineItems,
    excluded_items: excludedItems,
    warnings,
  };
}
