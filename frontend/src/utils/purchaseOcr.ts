import { createWorker } from "tesseract.js";
import * as pdfjsLib from "pdfjs-dist";

pdfjsLib.GlobalWorkerOptions.workerSrc = "/ocr/pdf.worker.min.mjs";

export const MAX_OCR_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_OCR_PDF_PAGES = 5;
export const ALLOWED_OCR_MIMES = new Set(["image/png", "image/jpeg", "image/webp", "application/pdf"]);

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
  if (mime === "application/pdf") {
    return bytes.length >= 5 && String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3], bytes[4]) === "%PDF-";
  }
  return false;
}

export interface ParsedPurchaseOcrResult {
  raw_text: string;
  ocr_confidence: number;
  metadata: {
    supplier_name: string;
    supplier_gst: string;
    invoice_number: string;
    invoice_date: string;
    due_date: string;
    po_number: string;
    subtotal: number;
    taxable_amount: number;
    cgst: number;
    sgst: number;
    igst: number;
    gst_tax: number;
    discount: number;
    round_off: number;
    grand_total: number;
    calculated_total: number;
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
  line_items: Array<{
    item_name: string;
    original_item_name: string;
    quantity: number;
    unit_price: number;
    discount: number;
    tax_rate: number;
    unit: string;
    hsn_code: string;
  }>;
  excluded_items: unknown[];
  warnings: string[];
}

function parseAmount(text: string, regex: RegExp): number {
  const m = text.match(regex);
  if (!m || !m[1]) return 0;
  const num = Number(m[1].replace(/,/g, "").trim());
  return Number.isFinite(num) ? num : 0;
}

export function parsePurchaseBillText(rawText: string, confidence: number): ParsedPurchaseOcrResult {
  const text = rawText || "";
  const gstMatch = text.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/);
  const invMatch = text.match(/(?:invoice|bill|inv)\s*(?:no\.?|number|#|:)?\s*([A-Z0-9\-\/]{3,32})/i);
  const dateMatch = text.match(/(?:date|dt)\s*[:.\-]?\s*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i);
  const dueMatch = text.match(/(?:due\s*date|payment\s*due)\s*[:.\-]?\s*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i);
  const poMatch = text.match(/(?:p\.?o\.?|purchase\s*order)\s*(?:no\.?|number|#|:)?\s*([A-Z0-9\-\/]{3,32})/i);

  const subtotal = parseAmount(text, /(?:sub[\s\-]?total|taxable\s*(?:amount|value))\s*[:.\-]?\s*(?:INR|USD|Rs\.?|₹|\$)?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const cgst = parseAmount(text, /cgst[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const sgst = parseAmount(text, /(?:sgst|utgst)[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const igst = parseAmount(text, /igst[^0-9\n]*([0-9,]+(?:\.\d{1,2})?)/i);
  const gstTax = cgst + sgst + igst || parseAmount(text, /(?:total\s*tax|gst\s*tax)\s*[:.\-]?\s*([0-9,]+(?:\.\d{1,2})?)/i);
  const grandTotal = parseAmount(text, /(?:grand\s*total|total\s*amount|amount\s*payable|net\s*payable)\s*[:.\-]?\s*(?:INR|USD|Rs\.?|₹|\$)?\s*([0-9,]+(?:\.\d{1,2})?)/i);

  const lineItems: ParsedPurchaseOcrResult["line_items"] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.trim().match(/^([A-Za-z][A-Za-z0-9 \-\/]{2,60})\s+(\d+(?:\.\d+)?)\s+(?:pcs|nos|units?)?\s*(\d+(?:,\d{3})*(?:\.\d{1,2})?)\s+(\d+(?:,\d{3})*(?:\.\d{1,2})?)$/i);
    if (m) {
      lineItems.push({
        item_name: m[1].trim(),
        original_item_name: m[1].trim(),
        quantity: Number(m[2]),
        unit_price: Number(m[3].replace(/,/g, "")),
        discount: 0,
        tax_rate: 18,
        unit: "pcs",
        hsn_code: "",
      });
    }
  }

  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const supplierName = lines[0]?.slice(0, 100) || "";

  return {
    raw_text: text,
    ocr_confidence: confidence,
    metadata: {
      supplier_name: supplierName,
      supplier_gst: gstMatch?.[1] || "",
      invoice_number: invMatch?.[1] || "",
      invoice_date: dateMatch?.[1] || "",
      due_date: dueMatch?.[1] || "",
      po_number: poMatch?.[1] || "",
      subtotal: subtotal || grandTotal,
      taxable_amount: subtotal || grandTotal,
      cgst,
      sgst,
      igst,
      gst_tax: gstTax,
      discount: 0,
      round_off: 0,
      grand_total: grandTotal || subtotal + gstTax,
      calculated_total: subtotal + gstTax || grandTotal,
      has_discrepancy: false,
      discrepancy_amount: 0,
      discrepancies: [],
      fields: {},
      confidence: { overall: confidence },
      uncertain_fields: confidence < 60 ? ["overall"] : [],
      is_duplicate: false,
      duplicate_info: null,
      supplier_match: null,
    },
    line_items: lineItems,
    excluded_items: [],
    warnings: [],
  };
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
  if (!ALLOWED_OCR_MIMES.has(mime)) {
    throw new Error("Unsupported OCR format. Please upload a PNG, JPEG, WEBP, or PDF file.");
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!verifyImageMagicBytes(bytes, mime)) {
    throw new Error("File content does not match declared file MIME type.");
  }
  if (signal?.aborted) {
    throw new DOMException("OCR cancelled", "AbortError");
  }

  const worker = await createWorker("eng", 1, {
    workerPath: "/ocr/worker.min.js",
    corePath: "/ocr",
    langPath: "/ocr",
  });
  try {
    if (signal?.aborted) {
      throw new DOMException("OCR cancelled", "AbortError");
    }

    if (mime === "application/pdf") {
      const loadingTask = pdfjsLib.getDocument({ data: bytes });
      let pdfDoc: pdfjsLib.PDFDocumentProxy | null = null;
      try {
        pdfDoc = await loadingTask.promise;
        if (pdfDoc.numPages < 1 || pdfDoc.numPages > MAX_OCR_PDF_PAGES) {
          throw new Error(`PDF must have between 1 and ${MAX_OCR_PDF_PAGES} pages.`);
        }
        const pageTexts: string[] = [];
        let confSum = 0;
        for (let p = 1; p <= pdfDoc.numPages; p++) {
          if (signal?.aborted) throw new DOMException("OCR cancelled", "AbortError");
          const page = await pdfDoc.getPage(p);
          const viewport = page.getViewport({ scale: 2.0 });
          const canvas = document.createElement("canvas");
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          try {
            const ctx = canvas.getContext("2d");
            if (!ctx) throw new Error("Canvas 2D context unavailable.");
            await page.render({ canvasContext: ctx, viewport, canvas }).promise;
            const res = await worker.recognize(canvas);
            pageTexts.push(res.data.text || "");
            confSum += Number(res.data.confidence || 0);
          } finally {
            canvas.width = 0;
            canvas.height = 0;
          }
        }
        return parsePurchaseBillText(pageTexts.join("\n"), confSum / pdfDoc.numPages);
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        if (err instanceof Error && err.message.startsWith("PDF must have")) throw err;
        throw new Error(`Malformed or unreadable PDF document: ${err instanceof Error ? err.message : "unknown error"}`);
      } finally {
        await loadingTask.destroy();
      }
    }

    const res = await worker.recognize(file);
    if (signal?.aborted) {
      throw new DOMException("OCR cancelled", "AbortError");
    }
    return parsePurchaseBillText(res.data.text || "", Number(res.data.confidence || 0));
  } finally {
    await worker.terminate();
  }
}
