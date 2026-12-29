import React, { useState, useRef, useEffect, useMemo } from 'react';
import { ExtractionCoverage, extractPurchaseBillLocally } from '../../utils/purchaseOcr';
import { parseImportFileUnified, ParsedWorksheet } from '../../utils/importEngine';
import { HEADER_ALIAS_MAP, normalizeImportHeader } from '../../utils/importColumnMapper';
import {
  Upload,
  FileText,
  Camera,
  ZoomIn,
  ZoomOut,
  RotateCw,
  RotateCcw,
  Maximize2,
  AlertCircle,
  CheckCircle2,
  Loader2,
  Save,
  Plus,
  Trash2,
  ChevronRight,
  ChevronLeft,
  Check,
  AlertTriangle,
  ArrowRight,
  ArrowLeft,
  Database,
  RefreshCw,
  Eye,
  Info,
  DollarSign,
  Building2,
  Calendar,
  Hash,
  Search,
  ScanText,
  ShieldCheck,
  ShieldAlert,
  Percent,
  CheckCheck
} from 'lucide-react';
import { apiRequest } from '../../utils/api';
import { mergeComponentCategories } from '../../utils/apiResponse';
import { mockEngine } from '../../services/mockEngine';
import { useAuth } from '../../contexts/AuthContext';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  reconcileRerunOcrResults,
  validatePurchaseInvoiceState,
  type RerunDiffSummary,
} from '../../utils/purchaseValidation';

interface InvoiceMetadata {
  supplier_name: string;
  supplier_gst: string;
  supplier_phone?: string;
  supplier_address?: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  po_number: string;
  subtotal: number;
  printed_subtotal?: number | null;
  taxable_amount: number;
  printed_taxable_amount?: number | null;
  cgst: number;
  printed_cgst?: number | null;
  sgst: number;
  printed_sgst?: number | null;
  igst: number;
  printed_igst?: number | null;
  gst_tax: number;
  printed_gst_tax?: number | null;
  cgst_rate?: number;
  sgst_rate?: number;
  igst_rate?: number;
  tax_mode?: 'intra' | 'inter' | 'mixed';
  cess?: number;
  other_charges?: number;
  tax_inclusive?: boolean;
  freight_charges?: number;
  packing_charges?: number;
  discount: number;
  round_off: number;
  grand_total: number;
  printed_grand_total?: number | null;
  calculated_grand_total?: number | null;
  calculated_total?: number;
  has_discrepancy?: boolean;
  discrepancy_amount?: number;
  discrepancies?: string[];
  fields?: Record<string, any>;
  confidence?: Record<string, number>;
  uncertain_fields?: string[];
  is_duplicate?: boolean;
  duplicate_info?: {
    invoice_number: string;
    supplier_name: string;
    existing_id?: string;
    created_at?: string;
  } | null;
  supplier_match?: {
    id: string;
    name: string;
    gstin: string;
    phone?: string;
    address?: string;
    is_existing: boolean;
  } | null;
}

interface CorrectionAuditEntry {
  field: string;
  item_name: string;
  row_id: string;
  original_value: any;
  corrected_value: any;
  corrected_by: string;
  corrected_at: string;
  source_mode: 'ocr' | 'manual_verified';
}

const PURCHASE_DRAFT_STORAGE_KEY = 'ei_hub_purchase_ocr_draft_v1';

interface ComponentRow {
  id: string;
  item_name: string;
  original_item_name?: string;
  ocr_baseline?: Record<string, any>;
  correction_log?: CorrectionAuditEntry[];
  manually_corrected?: boolean;
  hsn_code: string;
  part_number: string;
  category: string;
  description: string;
  image_url?: string;
  features?: string;
  quantity: number;
  raw_quantity?: number | null;
  unit: string;
  unit_price: number;
  raw_unit_price?: number | null;
  matched_component_id?: string | null;
  tax_inclusive?: boolean;
  freight_charges?: number;
  packing_charges?: number;
  discount: number;
  tax_rate: number;
  cgst_amount?: number;
  sgst_amount?: number;
  igst_amount?: number;
  total: number;
  raw_total?: number | null;
  calculated_total?: number | null;
  confidence_score: number;
  field_confidences?: Record<string, number>;
  errors: string[];
  warnings: string[];
  status: string;
  is_new: boolean;
  is_existing: boolean;
  existing_id: string | null;
  old_stock: number;
  new_stock: number;
  selected?: boolean;
  possible_match?: {
    id: string;
    name: string;
    similarity: number;
    stock?: number;
  } | null;
  accepted_as_new?: boolean;
  needs_review?: boolean;
  ocr_conflict?: boolean;
}

/**
 * Decimal-safe round half up to `decimals` decimal places.
 * Symmetric rounding away from zero for midpoints (0.5), matching financial accounting standards.
 * Avoids binary floating-point representation bugs (e.g. 1.005 -> 1.01, -1.005 -> -1.01).
 * Explicitly rejects NaN, non-finite values, and negative decimal positions.
 */
export const roundHalfUp = (num: number, decimals: number = 2): number => {
  if (typeof num !== 'number' || Number.isNaN(num) || !Number.isFinite(num)) {
    throw new TypeError(`[Financial Precision Error] Invalid numeric input passed to roundHalfUp: ${num}`);
  }
  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new RangeError(`[Financial Precision Error] Invalid decimals argument passed to roundHalfUp: ${decimals}. Must be a non-negative integer.`);
  }
  const sign = num < 0 ? -1 : 1;
  const abs = Math.abs(num);
  return sign * Number(Math.round(Number(abs + 'e' + decimals)) + 'e-' + decimals);
};

const SPEC_UNITS = new Set([
  'channel', 'channels', 'ch', 'pin', 'pins', 'way', 'ways', 'port', 'ports',
  'core', 'cores', 'wire', 'wires', 'cell', 'cells', 'bit', 'bits',
  'phase', 'gang', 'inch', 'inches', 'mm', 'cm', 'm', 'v', 'volt', 'volts',
  'w', 'watt', 'watts', 'a', 'amp', 'amps', 'ma', 'ohm', 'ohms', 'k', 'mhz', 'ghz'
]);

const cleanItemSerialNumber = (name: string, rowIdx?: number): string => {
  if (!name) return '';
  const s = name.trim();

  // 1. Delimited: e.g. "1. SENSOR", "01) RESISTOR", "1 - SWITCH", "1: LED"
  const mDelim = s.match(/^\s*(\d{1,3})\s*[\.\)\-:]\s*(.+)$/);
  if (mDelim && mDelim[2]) {
    return mDelim[2].trim();
  }

  // 2. Space-separated: e.g. "7 SENSOR MODULE", "8 18650 - 1 CELL HOLDER", "9 SWITCH", "10 RGB LED"
  const mSpace = s.match(/^\s*(\d{1,3})\s+([A-Za-z0-9].*)$/);
  if (mSpace) {
    const numVal = parseInt(mSpace[1], 10);
    const rest = mSpace[2].trim();
    const tokens = rest.split(/\s+/);
    const firstTokenLower = tokens[0]?.toLowerCase() || '';

    const isSeqMatch = (rowIdx !== undefined && Math.abs(numVal - (rowIdx + 1)) <= 1);

    if (SPEC_UNITS.has(firstTokenLower)) {
      if (isSeqMatch && tokens.length > 1) {
        return rest;
      } else {
        return s;
      }
    }

    if (/^[A-Za-z]|^\d{4,}|^\d+[A-Za-z]/.test(rest)) {
      return rest;
    }

    if (isSeqMatch) {
      return rest;
    }
  }

  return s;
};

const isInvoiceSummaryRow = (name: string): boolean => {
  if (!name) return false;
  const n = name.trim().toLowerCase();
  const summaryPatterns = [
    /^(?:grand\s*total|invoice\s*amount|bill\s*amount|amount\s*payable|net\s*payable|net\s*amount|total\s*payable|total\s*invoice\s*value)\b/,
    /^total(?:\s*amount|\s*value|\s*payable|\s*taxable|\s*invoice|\s*before\s*tax|\s*[:\-]|\s*₹?\s*[\d,]+|\s*$)/,
    /^(?:sub\s*total|sub-total|subtotal|total\s*before\s*tax)\b/,
    /^(?:taxable\s*amount|taxable\s*value|total\s*taxable\s*value|total\s*taxable)\b/,
    /^(?:cgst|central\s*tax|central\s*gst)\b/,
    /^(?:sgst|state\s*tax|state\s*gst|utgst)\b/,
    /^(?:igst|integrated\s*tax|integrated\s*gst)\b/,
    /^(?:total\s*tax|total\s*gst|gst\s*tax|tax\s*amount)\b/,
    /^(?:additional\s*discount|trade\s*discount|discount|disc)$/,
    /^(?:round\s*off|round-off|roundoff)\b/,
    /^(?:rupees|amount)\s+in\s+words\b/
  ];
  return summaryPatterns.some(p => p.test(n));
};

export const STANDARD_CATEGORIES: string[] = [
  'Active Components',
  'Displays',
  'Microcontrollers',
  'Modules',
  'Motors',
  'Optoelectronics',
  'Others',
  'Passives',
  'Power Supplies',
  'Prototyping & Tools',
  'Relay Modules',
  'Sensors',
  'Single Board Computers',
];

export const PurchaseBillImport: React.FC = () => {
  const { user } = useAuth();
  const navigate = useNavigate();

  // Workflow Steps:
  // 1: Upload / Photograph
  // 2: Intelligent Extraction (Processing)
  // 3: Side-by-Side Verification & Matching
  // 4: Confirmation Checklist Modal / Review
  // 5: Success & Purchase Register Committal
  const [step, setStep] = useState<number>(1);
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [fileType, setFileType] = useState<'pdf' | 'image' | 'spreadsheet' | null>(null);
  const [fileSizeStr, setFileSizeStr] = useState<string>('');
  const [spreadsheetSheets, setSpreadsheetSheets] = useState<ParsedWorksheet[]>([]);
  const [selectedSheetIndex, setSelectedSheetIndex] = useState<number>(0);
  const ocrAbortRef = useRef<AbortController | null>(null);
  const ocrJobIdRef = useRef<number>(0);

  const draftOwnerId = String(user?.id || user?.email || 'anon').toLowerCase();
  const draftStorageKey = `${PURCHASE_DRAFT_STORAGE_KEY}_${draftOwnerId}`;
  const draftRestoredForOwnerRef = useRef<string | null>(null);
  const [extractionProgress, setExtractionProgress] = useState<number>(15);
  const [extractionStage, setExtractionStage] = useState<string>('Validating document...');

  // Viewer Controls for Left Preview Panel
  const [zoomLevel, setZoomLevel] = useState<number>(100);
  const [rotation, setRotation] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [totalPages, setTotalPages] = useState<number>(1);

  // Search filter for 40+ line items in right panel
  const [itemSearchQuery, setItemSearchQuery] = useState<string>('');

  // Extracted Metadata
  const [metadata, setMetadata] = useState<InvoiceMetadata>({
    supplier_name: '',
    supplier_gst: '',
    supplier_phone: '',
    supplier_address: '',
    invoice_number: '',
    invoice_date: '',
    due_date: '',
    po_number: '',
    subtotal: 0,
    printed_subtotal: null,
    taxable_amount: 0,
    printed_taxable_amount: null,
    cgst: 0,
    printed_cgst: null,
    sgst: 0,
    printed_sgst: null,
    igst: 0,
    printed_igst: null,
    gst_tax: 0,
    printed_gst_tax: null,
    cgst_rate: 0,
    sgst_rate: 0,
    igst_rate: 0,
    tax_mode: 'intra',
    tax_inclusive: false,
    cess: 0,
    freight_charges: 0,
    packing_charges: 0,
    other_charges: 0,
    discount: 0,
    round_off: 0,
    grand_total: 0,
    confidence: {},
    uncertain_fields: [],
    is_duplicate: false
  });

  const [lineItems, setLineItems] = useState<ComponentRow[]>([]);
  const [excludedItems, setExcludedItems] = useState<ComponentRow[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);

  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [extractionStatus, setExtractionStatus] = useState<'not_completed' | 'failed' | 'completed_no_items' | 'completed'>('not_completed');
  const [extractionCoverage, setExtractionCoverage] = useState<ExtractionCoverage | null>(null);
  const [selectedSourceRowId, setSelectedSourceRowId] = useState<string | null>(null);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [isConfirming, setIsConfirming] = useState<boolean>(false);
  const [rerunDiff, setRerunDiff] = useState<RerunDiffSummary | null>(null);
  const [purchaseConfirmKey, setPurchaseConfirmKey] = useState<string>('');
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const [acknowledgeMismatch, setAcknowledgeMismatch] = useState<boolean>(false);
  const [discrepancyReason, setDiscrepancyReason] = useState<string>('');
  const [allowDuplicateCommit, setAllowDuplicateCommit] = useState<boolean>(false);

  // Confirmation Checklist
  const [checklist, setChecklist] = useState({
    details: false,
    components: false,
    stock: false,
    total: false
  });

  const [importSummary, setImportSummary] = useState<any>(null);
  const [availableCategories, setAvailableCategories] = useState<string[]>(STANDARD_CATEGORIES);
  const [availableComponents, setAvailableComponents] = useState<Array<{ id: string; name: string; available_stock: number; total_stock: number; image_url?: string; description?: string }>>([]);

  useEffect(() => {
    let isMounted = true;
    const fetchDbCategories = async () => {
      try {
        const data = await apiRequest('/api/components');
        const list = Array.isArray(data) ? data : Array.isArray((data as any)?.items) ? (data as any).items : [];
        const merged = mergeComponentCategories(data, STANDARD_CATEGORIES);
        if (isMounted) {
          if (list.length > 0) {
            setAvailableComponents(
              list
                .filter((c: any) => c?.id && c?.name)
                .map((c: any) => ({
                  id: String(c.id),
                  name: String(c.name),
                  available_stock: Number(c.available_stock ?? 0),
                  total_stock: Number(c.total_stock ?? 0),
                  image_url: String(c.image_url || ''),
                  description: String(c.description || ''),
                })),
            );
          }
          if (merged !== null) {
            setAvailableCategories(merged);
          } else {
            console.warn('[PurchaseBillImport] Unexpected /api/components response shape.');
          }
        }
      } catch (err) {
        console.warn('[PurchaseBillImport] Failed to load component categories:', err);
        // Fallback to STANDARD_CATEGORIES if fetch fails
      }
    };
    fetchDbCategories();
    return () => {
      isMounted = false;
    };
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);

  // File size formatter
  const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return bytes + ' B';
    else if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    else return (bytes / 1048576).toFixed(2) + ' MB';
  };

  const handleSelectFile = async (selectedFile: File) => {
    const ext = selectedFile.name.split('.').pop()?.toLowerCase();
    const isSpreadsheet = Boolean(ext && ['csv', 'xlsx', 'xlsm', 'xls'].includes(ext));
    const isOcrDoc = Boolean(ext && ['pdf', 'png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff'].includes(ext));
    if (!isSpreadsheet && !isOcrDoc) {
      toast.error('Unsupported file format. Please upload PDF, JPG, PNG, WEBP, TIFF, XLSX, XLS, or CSV.');
      return;
    }
    const maxBytes = isSpreadsheet ? 20 * 1024 * 1024 : 5 * 1024 * 1024;
    if (selectedFile.size > maxBytes) {
      toast.error(`File size exceeds the ${isSpreadsheet ? '20MB' : '5MB'} limit.`);
      return;
    }

    if (previewUrl) {
      URL.revokeObjectURL(previewUrl);
    }
    setFile(selectedFile);
    setFileSizeStr(formatFileSize(selectedFile.size));
    const fileExt = ext || '';
    const isPdfDoc = fileExt === 'pdf';
    const isSheetDoc = ['csv', 'xlsx', 'xlsm', 'xls'].includes(fileExt);
    setFileType(isPdfDoc ? 'pdf' : isSheetDoc ? 'spreadsheet' : 'image');
    setPreviewUrl(isSheetDoc ? null : URL.createObjectURL(selectedFile));
    if (!isSheetDoc) {
      setSpreadsheetSheets([]);
      setSelectedSheetIndex(0);
    }
    setZoomLevel(100);
    setRotation(0);
    setStep(2);
    await processOCR(selectedFile);
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      handleSelectFile(e.target.files[0]);
    }
  };

  const processOCR = async (selectedFile: File) => {
    ocrAbortRef.current?.abort();
    const controller = new AbortController();
    ocrAbortRef.current = controller;
    const currentJobId = ++ocrJobIdRef.current;

    setIsProcessing(true);
    setExtractionStatus('not_completed');
    setOcrError(null);
    setExtractionProgress(20);
    setExtractionStage('Preprocessing document and sharpening image...');

    const stageTimer1 = setTimeout(() => {
      setExtractionProgress(45);
      setExtractionStage('Optical Character Recognition (OCR) running...');
    }, 400);

    const stageTimer2 = setTimeout(() => {
      setExtractionProgress(70);
      setExtractionStage('Extracting line items, HSN codes, and GST breakdown...');
    }, 900);

    const stageTimer3 = setTimeout(() => {
      setExtractionProgress(90);
      setExtractionStage('Matching items against EI HUB inventory master...');
    }, 1400);

    try {
      const ext = selectedFile.name.split('.').pop()?.toLowerCase() || '';
      const isSpreadsheet = ['csv', 'xlsx', 'xlsm', 'xls'].includes(ext);
      let result: any;

      if (isSpreadsheet) {
        const unified = await parseImportFileUnified(selectedFile, { allowOcr: false, signal: controller.signal });
        if (currentJobId !== ocrJobIdRef.current) return;
        let activeIdx = 0;
        let maxRows = -1;
        unified.sheets.forEach((s, idx) => {
          if (s.rows.length > maxRows) {
            maxRows = s.rows.length;
            activeIdx = idx;
          }
        });
        const sheet = unified.sheets[activeIdx];
        if (!sheet || sheet.rows.length === 0) {
          throw new Error('Spreadsheet contains no data rows.');
        }
        setSpreadsheetSheets(unified.sheets);
        setSelectedSheetIndex(activeIdx);

        const preText = (sheet.preHeaderLines || []).join('\n');
        const gstMatch = preText.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/);
        const invMatch = preText.match(/(?:invoice|bill|inv)\s*(?:no\.?|number|#|:)?\s*[:.\-]?\s*([A-Z0-9\-\/]{3,32})/i);
        const dateMatch = preText.match(/(?:invoice\s*date|bill\s*date|dated|date)\s*[:.\-]?\s*(\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}|\d{1,2}[-\/.]\d{1,2}[-\/.]\d{2,4})/i);
        const poMatch = preText.match(/(?:p\.?o\.?|purchase\s*order)\s*(?:no\.?|number|#|:)?\s*[:.\-]?\s*([A-Z0-9\-\/]{3,32})/i);

        let printedSub = 0;
        let printedCgst = 0;
        let printedSgst = 0;
        let printedIgst = 0;
        let printedGrand = 0;

        const mappedItems: any[] = [];
        sheet.rows.forEach((cells, idx) => {
          const joinedRow = cells.join(' ').trim();
          if (isInvoiceSummaryRow(joinedRow)) {
            const nums = cells.map((c) => Number(String(c).replace(/[₹$,\s]/g, ''))).filter((n) => Number.isFinite(n) && n > 0);
            const lastNum = nums[nums.length - 1] || 0;
            if (/grand\s*total|net\s*payable|amount\s*payable|invoice\s*total/i.test(joinedRow)) printedGrand = lastNum;
            else if (/sub[\s\-]?total|taxable/i.test(joinedRow)) printedSub = lastNum;
            else if (/cgst/i.test(joinedRow)) printedCgst = lastNum;
            else if (/sgst|utgst/i.test(joinedRow)) printedSgst = lastNum;
            else if (/igst/i.test(joinedRow)) printedIgst = lastNum;
            return;
          }

          const obj: Record<string, string> = {};
          sheet.headers.forEach((h, cIdx) => {
            const norm = normalizeImportHeader(h);
            const key = HEADER_ALIAS_MAP[norm] || norm;
            obj[key] = cells[cIdx] ?? '';
          });

          const itemName = (obj.name || obj['item name'] || obj.description || '').trim();
          const rawQty = (obj.total_stock || obj.quantity || '').trim();
          const rawRate = (obj.unit_cost || obj.rate || obj['unit price'] || '').trim();
          const rawDisc = (obj.discount || '').trim();
          const rawTax = (obj.gst || obj['tax rate'] || obj.tax || '').trim();

          const parsedQty = rawQty !== '' ? Number(rawQty.replace(/,/g, '')) : NaN;
          const parsedRate = rawRate !== '' ? Number(rawRate.replace(/[₹$,]/g, '')) : NaN;
          const qtyValid = Number.isFinite(parsedQty) && parsedQty > 0;
          const rateValid = Number.isFinite(parsedRate) && parsedRate >= 0;

          const disc = rawDisc !== '' && Number.isFinite(Number(rawDisc)) ? Math.max(0, Math.min(100, Number(rawDisc))) : 0;
          const taxClean = rawTax.replace(/%/g, '').trim();
          const parsedTax = taxClean !== '' ? Number(taxClean) : 0;
          const taxValid = rawTax === '' || (Number.isFinite(parsedTax) && parsedTax >= 0 && parsedTax <= 100);
          const taxRate = taxValid ? parsedTax : 0;
          const valid = Boolean(itemName) && qtyValid && rateValid && taxValid;

          const rowErrors: string[] = [];
          if (!itemName) rowErrors.push('Component name is required');
          if (!qtyValid) rowErrors.push('Missing or invalid quantity — manual verification required');
          if (!rateValid) rowErrors.push('Missing or invalid unit price — manual verification required');
          if (!taxValid) rowErrors.push('Invalid or unreadable tax rate — manual verification required');

          mappedItems.push({
            id: `sheet-${activeIdx}-r${idx + 1}`,
            source_page: activeIdx + 1,
            source_row_index: idx + 1,
            item_name: itemName || `Row #${idx + 1}`,
            original_item_name: cells.filter(Boolean).join(' | '),
            description: obj.description && obj.description !== itemName ? obj.description : '',
            category: obj.category || 'General',
            quantity: qtyValid ? parsedQty : null,
            unit_price: rateValid ? parsedRate : null,
            discount: disc,
            tax_rate: taxRate,
            unit: (obj.unit || 'pcs').toLowerCase(),
            hsn_code: obj.hsn || obj['hsn code'] || obj['hsn/sac'] || '',
            confidence_score: valid ? 100 : 40,
            status: valid ? '✓ VERIFIED NEW' : '⚠ UNRESOLVED',
            errors: rowErrors,
            warnings: [],
          });
        });

        const subtotal = roundHalfUp(
          mappedItems.reduce(
            (s, it) => s + (it.quantity !== null && it.unit_price !== null ? it.quantity * it.unit_price * (1 - it.discount / 100) : 0),
            0,
          ),
          2,
        );
        const gstTax = roundHalfUp(printedCgst + printedSgst + printedIgst, 2);
        result = {
          ocr_confidence: 100,
          extraction_status: mappedItems.length > 0 ? 'completed' : 'completed_no_items',
          coverage: {
            total_pages: unified.sheets.length,
            pages_processed: unified.sheets.length,
            failed_pages: [],
            detected_table_rows: mappedItems.length,
            parsed_rows: mappedItems.filter((m) => m.status !== '⚠ UNRESOLVED').length,
            unresolved_rows: mappedItems.filter((m) => m.status === '⚠ UNRESOLVED').length,
            serial_gaps: [],
          },
          metadata: {
            supplier_name: (sheet.preHeaderLines && sheet.preHeaderLines[0]) || '',
            supplier_gst: gstMatch?.[1] || '',
            invoice_number: invMatch?.[1] || '',
            invoice_date: dateMatch?.[1] || '',
            due_date: '',
            po_number: poMatch?.[1] || '',
            subtotal,
            printed_subtotal: printedSub > 0 ? printedSub : null,
            taxable_amount: subtotal,
            cgst: printedCgst,
            sgst: printedSgst,
            igst: printedIgst,
            cess: 0,
            other_charges: 0,
            gst_tax: gstTax,
            grand_total: printedGrand,
            printed_grand_total: printedGrand > 0 ? printedGrand : null,
            confidence: { overall: 100 },
          },
          line_items: mappedItems,
          excluded_items: [],
          warnings: unified.warnings,
        };
      } else {
        result = await extractPurchaseBillLocally(selectedFile, controller.signal, (p) => {
          if (currentJobId === ocrJobIdRef.current) {
            setExtractionProgress((prev) => Math.max(prev, p.percent));
            setExtractionStage(p.stage);
          }
        });
        if (currentJobId !== ocrJobIdRef.current) return;
      }

      if (import.meta.env?.DEV) {
        console.debug('[PurchaseOCR:dev] Pipeline line_items:', (result.line_items || []).map((it: any) => ({
          id: it.id,
          item_name: it.item_name,
          quantity: it.quantity,
          unit: it.unit,
          unit_price: it.unit_price,
          line_total: it.line_total,
          status: it.status,
        })));
      }

      clearTimeout(stageTimer1);
      clearTimeout(stageTimer2);
      clearTimeout(stageTimer3);
      setExtractionProgress(100);
      setExtractionStage('Extraction complete!');

      const meta = result.metadata || {};
      const extractedTaxable = meta.taxable_amount || meta.subtotal || 0;
      const extractedCgst = meta.cgst || 0;
      const extractedSgst = meta.sgst || 0;
      const extractedIgst = meta.igst || 0;
      const extractedGst = meta.gst_tax || 0;

      // Determine initial tax mode from extracted values
      let initialTaxMode: 'intra' | 'inter' | 'mixed' = 'intra';
      if (extractedIgst > 0 && extractedCgst === 0 && extractedSgst === 0) {
        initialTaxMode = 'inter';
      } else if ((extractedCgst > 0 || extractedSgst > 0) && extractedIgst > 0) {
        initialTaxMode = 'mixed';
      }

      // Infer rates ONLY from explicit tax amounts extracted from the invoice; default to 0% when no tax is charged
      let initialCgstRate = 0;
      let initialSgstRate = 0;
      let initialIgstRate = 0;

      if (extractedTaxable > 0) {
        if (extractedCgst > 0) {
          initialCgstRate = roundHalfUp((extractedCgst / extractedTaxable) * 100, 2);
        }
        if (extractedSgst > 0) {
          initialSgstRate = roundHalfUp((extractedSgst / extractedTaxable) * 100, 2);
        }
        if (extractedIgst > 0) {
          initialIgstRate = roundHalfUp((extractedIgst / extractedTaxable) * 100, 2);
        }
        if (extractedCgst === 0 && extractedSgst === 0 && extractedIgst === 0 && extractedGst > 0) {
          const inferredTotalRate = roundHalfUp((extractedGst / extractedTaxable) * 100, 2);
          if (initialTaxMode === 'inter') {
            initialIgstRate = inferredTotalRate;
          } else {
            initialCgstRate = roundHalfUp(inferredTotalRate / 2, 2);
            initialSgstRate = roundHalfUp(inferredTotalRate / 2, 2);
          }
        }
      }

      setMetadata({
        supplier_name: meta.supplier_name || '',
        supplier_gst: meta.supplier_gst || '',
        supplier_phone: meta.supplier_match?.phone || '',
        supplier_address: meta.supplier_match?.address || '',
        invoice_number: meta.invoice_number || '',
        invoice_date: meta.invoice_date || '',
        due_date: meta.due_date || '',
        po_number: meta.po_number || '',
        subtotal: meta.subtotal || 0,
        printed_subtotal: meta.printed_subtotal ?? meta.subtotal ?? null,
        taxable_amount: extractedTaxable,
        printed_taxable_amount: meta.printed_taxable_amount ?? (extractedTaxable > 0 ? extractedTaxable : null),
        cgst: extractedCgst,
        printed_cgst: meta.printed_cgst ?? (extractedCgst > 0 ? extractedCgst : null),
        sgst: extractedSgst,
        printed_sgst: meta.printed_sgst ?? (extractedSgst > 0 ? extractedSgst : null),
        igst: extractedIgst,
        printed_igst: meta.printed_igst ?? (extractedIgst > 0 ? extractedIgst : null),
        gst_tax: extractedGst,
        printed_gst_tax: meta.printed_gst_tax ?? (extractedGst > 0 ? extractedGst : null),
        cgst_rate: initialCgstRate,
        sgst_rate: initialSgstRate,
        igst_rate: initialIgstRate,
        tax_mode: initialTaxMode,
        tax_inclusive: Boolean(meta.tax_inclusive),
        cess: meta.cess || 0,
        freight_charges: meta.freight_charges || 0,
        packing_charges: meta.packing_charges || 0,
        other_charges: meta.other_charges || 0,
        discount: meta.discount || 0,
        round_off: meta.round_off || 0,
        grand_total: meta.grand_total || 0,
        printed_grand_total: meta.printed_grand_total ?? meta.grand_total ?? null,
        calculated_grand_total: meta.calculated_grand_total ?? meta.calculated_total ?? null,
        calculated_total: meta.calculated_total || meta.calculated_grand_total || 0,
        has_discrepancy: !!meta.has_discrepancy,
        discrepancy_amount: meta.discrepancy_amount ?? 0,
        discrepancies: meta.discrepancies || [],
        fields: meta.fields || {},
        confidence: meta.confidence || {},
        uncertain_fields: meta.uncertain_fields || [],
        is_duplicate: !!meta.is_duplicate,
        duplicate_info: meta.duplicate_info || null,
        supplier_match: meta.supplier_match || null
      });

      const rawLineItems = (result.line_items || []).filter((item: any) => !isInvoiceSummaryRow(item.item_name || ''));
      const parsedItems = rawLineItems.map((item: any, idx: number) => {
        const rawName = item.original_item_name || item.item_name || '';
        const cleanedName = cleanItemSerialNumber(item.item_name || rawName, idx);
        const q = item.quantity === null || item.quantity === undefined ? null : Number(item.quantity);
        const rate = item.unit_price === null || item.unit_price === undefined ? null : Number(item.unit_price);
        const disc = item.discount || 0;
        const lineAmt = q !== null && rate !== null ? roundHalfUp(q * rate, 2) : 0;
        const discAmt = roundHalfUp(lineAmt * (disc / 100), 2);
        const rawTaxable = roundHalfUp(lineAmt - discAmt, 2);
        const calcTotal =
          meta.tax_inclusive && Number(item.taxable_value) > 0
            ? roundHalfUp(Number(item.taxable_value), 2)
            : rawTaxable;
        return {
          ...item,
          id: item.id || `row-${idx}-${Date.now()}`,
          original_item_name: rawName,
          item_name: cleanedName,
          unit: item.unit || 'pcs',
          hsn_code: item.hsn_code || '',
          quantity: q as any,
          unit_price: rate as any,
          discount: disc,
          tax_rate: item.tax_rate !== undefined && item.tax_rate !== null ? Number(item.tax_rate) : 0,
          total: calcTotal,
          raw_quantity: item.raw_quantity,
          raw_unit_price: item.raw_unit_price,
          raw_total: item.raw_total,
          calculated_total: item.calculated_total,
          ocr_baseline: {
            item_name: cleanedName,
            quantity: q,
            unit_price: rate,
            total: calcTotal,
            tax_rate: item.tax_rate !== undefined && item.tax_rate !== null ? Number(item.tax_rate) : 0,
            discount: disc,
          },
          field_confidences: item.field_confidences || {},
          errors: Array.isArray(item.errors) ? item.errors : [],
          warnings: Array.isArray(item.warnings) ? item.warnings : [],
          status:
            item.status ||
            (item.is_existing
              ? '✓ VERIFIED EXISTING'
              : (item.confidence_score ?? 100) < 60
                ? '⚠ LOW OCR CONFIDENCE'
                : '✓ VERIFIED NEW'),
          is_new: item.is_new ?? !item.is_existing,
          is_existing: Boolean(item.is_existing),
          selected: true
        };
      });

      let savedDraftItems: any[] = [];
      try {
        const rawDraft = localStorage.getItem(draftStorageKey);
        if (rawDraft) {
          const parsedDraft = JSON.parse(rawDraft);
          if (
            parsedDraft &&
            typeof parsedDraft === 'object' &&
            parsedDraft.owner_id === draftOwnerId &&
            Number.isFinite(parsedDraft.saved_at) &&
            Date.now() - parsedDraft.saved_at <= 24 * 60 * 60 * 1000 &&
            Array.isArray(parsedDraft.lineItems) &&
            (parsedDraft.file_name === selectedFile.name ||
              (result?.metadata?.invoice_number && parsedDraft?.metadata?.invoice_number === result.metadata.invoice_number))
          ) {
            savedDraftItems = parsedDraft.lineItems;
          }
        }
      } catch {}

      const existingBaselineItems = [...savedDraftItems, ...lineItems];
      const hasPriorSession = lineItems.length > 0 || savedDraftItems.length > 0;
      const reconciled = hasPriorSession
        ? reconcileRerunOcrResults(metadata as any, existingBaselineItems as any, meta as any, parsedItems as any)
        : { metadata: meta, lineItems: parsedItems, diff: null };

      if (hasPriorSession && reconciled.diff) {
        setMetadata(prev => ({ ...prev, ...(reconciled.metadata as any) }));
        setRerunDiff(reconciled.diff);
        if (reconciled.diff.conflicts > 0 || reconciled.diff.newlyDetected > 0 || reconciled.diff.preservedManual > 0) {
          toast.info(
            `Re-run OCR complete: ${reconciled.diff.preservedManual} manual correction(s) preserved, ${reconciled.diff.newlyDetected} new row(s), ${reconciled.diff.conflicts} conflict(s) flagged.`,
          );
        }
      } else {
        setRerunDiff(null);
      }

      const mergedItems = reconciled.lineItems as any[];
      setLineItems(mergedItems);
      if (import.meta.env?.DEV) {
        console.debug('[PurchaseOCR:dev] Mapped parsedItems:', parsedItems.map((it: any) => ({
          id: it.id,
          item_name: it.item_name,
          quantity: it.quantity,
          unit: it.unit,
          unit_price: it.unit_price,
          total: it.total,
          status: it.status,
        })));
      }
      setExcludedItems(result.excluded_items || []);
      setWarnings(result.warnings || []);
      setExtractionCoverage(result.coverage || null);
      setExtractionStatus(
        result.extraction_status || (parsedItems.length > 0 ? 'completed' : 'completed_no_items')
      );

      const allItemsValidForVerify = parsedItems.every(
        (it: any) =>
          it.quantity !== null &&
          it.quantity !== undefined &&
          it.quantity > 0 &&
          it.unit_price !== null &&
          it.unit_price !== undefined &&
          it.unit_price >= 0,
      );
      if (parsedItems.length > 0 && allItemsValidForVerify) {
        try {
          const verifyRes = await apiRequest(`/api/imports/purchase/verify`, {
            method: 'POST',
            body: JSON.stringify({ metadata: meta, line_items: parsedItems }),
          });
          if (verifyRes?.is_duplicate || verifyRes?.supplier_match) {
            setMetadata(prev => ({
              ...prev,
              is_duplicate: Boolean(verifyRes.is_duplicate),
              duplicate_info: verifyRes.duplicate_info || prev.duplicate_info,
              supplier_match: verifyRes.supplier_match || prev.supplier_match,
            }));
          }
          if (Array.isArray(verifyRes?.line_items)) {
            setLineItems(
              verifyRes.line_items.map((v: any, idx: number) => ({
                ...parsedItems[idx],
                ...v,
                errors: Array.isArray(v?.errors) ? v.errors : (parsedItems[idx]?.errors || []),
                warnings: Array.isArray(v?.warnings) ? v.warnings : (parsedItems[idx]?.warnings || []),
                status:
                  v?.status ||
                  (v?.is_existing
                    ? '✓ VERIFIED EXISTING'
                    : (v?.confidence_score ?? parsedItems[idx]?.confidence_score ?? 100) < 60
                      ? '⚠ LOW OCR CONFIDENCE'
                      : '✓ VERIFIED NEW'),
              })),
            );
          }
        } catch {
          // Non-fatal: admin can still review and click Verify
        }
      }

      // Delay transition slightly for smooth visual progression
      setTimeout(() => {
        setStep(3); // Enter side-by-side verification
      }, 300);

    } catch (err: any) {
      clearTimeout(stageTimer1);
      clearTimeout(stageTimer2);
      clearTimeout(stageTimer3);
      if (err?.name === 'AbortError' || currentJobId !== ocrJobIdRef.current) {
        return;
      }
      const errMsg = err?.message || 'OCR extraction failed';
      setOcrError(errMsg);
      setExtractionStatus('failed');
      setLineItems([]);
      toast.error(`OCR Extraction Failed: ${errMsg}. You can still enter line items manually.`);
      setStep(3);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleMetadataChange = (field: keyof InvoiceMetadata, val: any) => {
    const numericFields = [
      'grand_total', 'subtotal', 'taxable_amount', 'cgst', 'sgst', 'igst', 'gst_tax',
      'discount', 'round_off', 'cgst_rate', 'sgst_rate', 'igst_rate',
      'cess', 'other_charges', 'freight_charges', 'packing_charges',
    ];
    const parsed = numericFields.includes(field)
      ? (val === '' ? 0 : parseFloat(val) || 0)
      : val;

    setMetadata(prev => {
      if (field === 'freight_charges' || field === 'packing_charges') {
        const nextVal = Math.max(0, Number(parsed) || 0);
        const prevMiscOther = Math.max(
          0,
          roundHalfUp((prev.other_charges || 0) - (prev.freight_charges || 0) - (prev.packing_charges || 0), 2),
        );
        const nextFreight = field === 'freight_charges' ? nextVal : (prev.freight_charges || 0);
        const nextPacking = field === 'packing_charges' ? nextVal : (prev.packing_charges || 0);
        return {
          ...prev,
          [field]: nextVal,
          other_charges: roundHalfUp(prevMiscOther + nextFreight + nextPacking, 2),
        };
      }
      return {
        ...prev,
        [field]: parsed,
      };
    });
  };

  const setTaxMode = (mode: 'intra' | 'inter' | 'mixed') => {
    setMetadata(prev => ({
      ...prev,
      tax_mode: mode
    }));
  };

  const handleRateChange = (field: 'cgst_rate' | 'sgst_rate' | 'igst_rate', value: string) => {
    const parsed = parseFloat(value);
    setMetadata(prev => ({
      ...prev,
      [field]: isNaN(parsed) ? 0 : Math.max(0, parsed)
    }));
  };

  const handleCellEdit = (index: number, field: keyof ComponentRow, value: any) => {
    const updated = [...lineItems];
    const row = { ...updated[index] };
    const prevValue = (row as any)[field];
    if (!row.ocr_baseline) {
      row.ocr_baseline = {
        item_name: row.item_name,
        quantity: row.quantity,
        unit_price: row.unit_price,
        total: row.total,
        tax_rate: row.tax_rate,
        discount: row.discount,
      };
    }

    if (field === 'item_name') {
      const rawVal = String(value || '');
      row.item_name = cleanItemSerialNumber(rawVal, index);
      if (!row.original_item_name) {
        row.original_item_name = rawVal;
      }
    } else if (field === 'quantity') {
      if (String(value ?? '').trim() === '') {
        row.quantity = null as any;
        row.total = 0;
        row.new_stock = row.old_stock || 0;
      } else {
        const q = parseFloat(value);
        row.quantity = Number.isFinite(q) ? q : 0;
        const rate = row.unit_price;
        const disc = row.discount || 0;
        if (rate !== null && rate !== undefined) {
          const lineAmt = roundHalfUp((row.quantity || 0) * rate, 2);
          const discAmt = roundHalfUp(lineAmt * (disc / 100), 2);
          row.total = roundHalfUp(lineAmt - discAmt, 2);
        }
        row.new_stock = (row.old_stock || 0) + Math.round(row.quantity || 0);
      }
    } else if (field === 'unit_price') {
      if (String(value ?? '').trim() === '') {
        row.unit_price = null as any;
        row.total = 0;
      } else {
        const rate = parseFloat(value);
        row.unit_price = Number.isFinite(rate) ? rate : 0;
        const q = row.quantity;
        const disc = row.discount || 0;
        if (q !== null && q !== undefined) {
          const lineAmt = roundHalfUp(q * (row.unit_price || 0), 2);
          const discAmt = roundHalfUp(lineAmt * (disc / 100), 2);
          row.total = roundHalfUp(lineAmt - discAmt, 2);
        }
      }
    } else if (field === 'total') {
      const amt = parseFloat(value);
      row.total = Number.isFinite(amt) ? Math.max(0, roundHalfUp(amt, 2)) : 0;
    } else if (field === 'tax_rate') {
      const t = parseFloat(value);
      row.tax_rate = Number.isFinite(t) ? Math.max(0, Math.min(100, t)) : 0;
    } else if (field === 'description') {
      row.description = String(value ?? '');
    } else if (field === 'discount') {
      const disc = parseFloat(value) || 0;
      row.discount = Math.max(0, Math.min(100, disc));
      const q = row.quantity || 0;
      const rate = row.unit_price || 0;
      const lineAmt = roundHalfUp(q * rate, 2);
      const discAmt = roundHalfUp(lineAmt * (disc / 100), 2);
      row.total = roundHalfUp(lineAmt - discAmt, 2);
    } else if (field === 'category') {
      const valStr = String(value || '').trim();
      row.category = valStr;
      if (valStr && valStr !== 'Select Category') {
        row.errors = (row.errors || []).filter(e => !e.toLowerCase().includes('category'));
        row.warnings = (row.warnings || []).filter(w => !w.toLowerCase().includes('category'));
        if (row.status === '⚠ NEEDS EDIT' && row.errors.length === 0) {
          row.status = row.is_existing ? '✓ VERIFIED EXISTING' : '✓ VERIFIED NEW';
        }
      } else {
        if (!row.errors.includes('Required category selection')) {
          row.errors = [...(row.errors || []), 'Required category selection'];
        }
        if (row.status !== '⚠ POSSIBLE MATCH' && row.status !== '⚠ LOW OCR CONFIDENCE') {
          row.status = '⚠ NEEDS EDIT';
        }
      }
    } else {
      (row as any)[field] = value;
    }

    (row as any).manually_corrected = true;
    const origVal = row.ocr_baseline && field in row.ocr_baseline ? row.ocr_baseline[field] : prevValue;
    const newVal = (row as any)[field];
    const actorLabel = user?.email || user?.full_name || user?.id || 'admin';
    const nextEntry: CorrectionAuditEntry = {
      field: String(field),
      item_name: row.item_name || row.original_item_name || 'Item',
      row_id: row.id,
      original_value: origVal,
      corrected_value: newVal,
      corrected_by: actorLabel,
      corrected_at: new Date().toISOString(),
      source_mode: 'manual_verified',
    };
    const prevLog = Array.isArray(row.correction_log) ? row.correction_log.filter((e) => e.field !== String(field)) : [];
    row.correction_log = [...prevLog, nextEntry];
    if (
      row.item_name?.trim() &&
      row.quantity !== null &&
      row.quantity !== undefined &&
      row.quantity > 0 &&
      row.unit_price !== null &&
      row.unit_price !== undefined &&
      row.unit_price >= 0
    ) {
      row.errors = (row.errors || []).filter((e) => !e.toLowerCase().includes('unresolved') && !e.toLowerCase().includes('quantity') && !e.toLowerCase().includes('rate'));
      (row as any).needs_review = false;
      if ((row.status || '').includes('UNRESOLVED') || (row.status || '').includes('NEEDS EDIT') || (row.status || '').includes('NEEDS REVIEW')) {
        row.status = row.is_existing ? '✓ VERIFIED EXISTING' : '✓ VERIFIED NEW';
      }
    }
    updated[index] = row;
    setLineItems(updated);
  };

  const addRow = () => {
    const newItem: ComponentRow = {
      id: `manual-item-${Date.now()}`,
      item_name: '',
      hsn_code: '',
      part_number: '',
      category: 'Select Category',
      description: 'Manually added purchase bill item',
      quantity: 1,
      unit: 'pcs',
      unit_price: 0,
      discount: 0,
      tax_rate: 0,
      total: 0,
      confidence_score: 100,
      errors: ['Required category selection'],
      warnings: [],
      status: '⚠ NEEDS EDIT',
      is_new: true,
      is_existing: false,
      existing_id: null,
      old_stock: 0,
      new_stock: 1,
      selected: true
    };
    setLineItems(prev => [newItem, ...prev]);
  };

  const deleteRow = (index: number) => {
    const item = lineItems[index];
    setExcludedItems(prev => [...prev, { ...item, selected: false }]);
    setLineItems(prev => prev.filter((_, idx) => idx !== index));
    toast.info(`Moved "${item.item_name || 'Item'}" to excluded lines.`);
  };

  const restoreExcludedItem = (index: number) => {
    const item = excludedItems[index];
    setLineItems(prev => [...prev, { ...item, selected: true }]);
    setExcludedItems(prev => prev.filter((_, idx) => idx !== index));
  };

  const handleVerify = async () => {
    if (isVerifying) return;
    setIsVerifying(true);
    setConfirmError(null);
    try {
      const response = await apiRequest(`/api/imports/purchase/verify`, {
        method: 'POST',
        body: JSON.stringify({
          metadata,
          line_items: lineItems
        }),
        timeout: 60000,
      });
      if (response?.is_duplicate !== undefined || response?.supplier_match !== undefined) {
        setMetadata(prev => ({
          ...prev,
          is_duplicate: Boolean(response.is_duplicate),
          duplicate_info: response.duplicate_info || null,
          supplier_match: response.supplier_match || prev.supplier_match,
        }));
      }
      const nextItems = Array.isArray(response?.line_items)
        ? lineItems.map((orig, idx) => {
            const srv = response.line_items[idx];
            if (!srv) return orig;
            // Preserve extracted/manually-edited financial values; only update catalog match & stock status
            return {
              ...orig,
              matched_component_id: srv.matched_component_id ?? orig.matched_component_id,
              is_existing: Boolean(srv.is_existing),
              is_new: Boolean(srv.is_new),
              possible_match: srv.possible_match ?? null,
              old_stock: typeof srv.old_stock === 'number' ? srv.old_stock : orig.old_stock,
              new_stock: typeof srv.new_stock === 'number' ? srv.new_stock : orig.new_stock,
              status: orig.needs_review ? orig.status : (srv.status || orig.status),
            };
          })
        : lineItems;
      setLineItems(nextItems);

      const summary = validatePurchaseInvoiceState(metadata as any, nextItems as any, {
        pagesProcessed: extractionCoverage?.pages_processed || 1,
        tableRowsDetected: extractionCoverage?.detected_table_rows || nextItems.length,
        extractionFailed: extractionStatus === 'failed',
        hasFinancialMismatch: hasTotalMismatch,
        printedGrandTotal: printedGrandTotal,
        calculatedGrandTotal: calculatedGrandTotal,
      });
      if (summary.missing_required_fields.length > 0 || summary.invalid_values.length > 0) {
        toast.warning(
          `${summary.overall_status}: ${summary.missing_required_fields.length + summary.invalid_values.length} required field(s) need attention.`,
        );
      } else {
        toast.success(`Verification complete (${summary.overall_status}): ${summary.exact_catalog_matches} catalog match(es), ${summary.unmatched_items} new.`);
      }
    } catch (error: any) {
      toast.error(`Verification Failed: ${error.message}`);
    } finally {
      setIsVerifying(false);
    }
  };

  const pollPurchaseStatus = async (jobKey: string): Promise<any | null> => {
    for (let attempt = 0; attempt < 8; attempt++) {
      await new Promise((r) => setTimeout(r, 1500));
      try {
        const st = await apiRequest(`/api/imports/components/status/${encodeURIComponent(`po_key_${jobKey}`)}`, {
          method: 'GET',
          timeout: 15000,
        });
        if (st?.job_status === 'completed') return st;
        if (st?.job_status === 'failed') {
          throw new Error(st?.error_message || 'Purchase confirmation failed on the server.');
        }
      } catch (pollErr: any) {
        if (pollErr?.message && /failed on the server/i.test(pollErr.message)) {
          throw pollErr;
        }
      }
    }
    return null;
  };

  const handleConfirmPurchase = async () => {
    if (isConfirming) return;
    setConfirmError(null);
    const selectedItems = lineItems.filter(r => r.selected);
    const missingCatItem = selectedItems.find(
      r => !r.category || !r.category.trim() || r.category === 'Select Category'
    );
    if (missingCatItem) {
      toast.error(`Category selection required for component '${missingCatItem.item_name || 'Item'}'. Please select a category before confirming.`);
      return;
    }
    if (hasTotalMismatch && (!acknowledgeMismatch || !discrepancyReason.trim())) {
      toast.error("Please acknowledge the financial discrepancy and enter a reason before confirming.");
      return;
    }

    const sessionKey =
      purchaseConfirmKey ||
      `po_${(metadata.invoice_number || 'inv').replace(/[^a-zA-Z0-9_-]/g, '')}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    if (!purchaseConfirmKey) setPurchaseConfirmKey(sessionKey);

    setIsConfirming(true);
    try {
      let response = await apiRequest(`/api/imports/purchase/confirm`, {
        method: 'POST',
        timeout: 60000,
        body: JSON.stringify({
          idempotency_key: sessionKey,
          metadata: {
            ...metadata,
            filename: file?.name || metadata.invoice_number || undefined,
            total_uploaded_rows: lineItems.length,
            skipped: Math.max(0, lineItems.length - selectedItems.length),
            idempotency_key: sessionKey,
            taxable_amount: calculatedTaxableAmount,
            printed_taxable_amount: printedTaxableAmount,
            calculated_taxable_amount: calculatedTaxableAmount,
            cgst: calculatedCgst,
            printed_cgst: printedCgst,
            sgst: calculatedSgst,
            printed_sgst: printedSgst,
            igst: calculatedIgst,
            printed_igst: printedIgst,
            gst_tax: calculatedTotalGst,
            printed_gst_tax: printedTotalGst,
            calculated_grand_total: calculatedGrandTotal,
            printed_grand_total: printedGrandTotal,
            has_discrepancy: hasTotalMismatch,
            acknowledge_mismatch: acknowledgeMismatch,
            discrepancy_reason: discrepancyReason.trim(),
            allow_duplicate: allowDuplicateCommit,
            duplicates_merged: lineItems.filter(r => (r.warnings || []).some(w => w.includes("Merged"))).length,
            correction_audit: lineItems.flatMap(r => r.correction_log || []),
            item_provenance: selectedItems.map(r => ({
              id: r.id,
              item_name: r.item_name,
              original_item_name: r.original_item_name || r.item_name,
              source_mode: r.manually_corrected ? 'manual_verified' : 'ocr',
            })),
          },
          line_items: selectedItems
        })
      });

      if (response?.job_status === 'processing') {
        const recovered = await pollPurchaseStatus(sessionKey);
        if (!recovered) {
          throw new Error('Confirmation is still processing on the server. Click Retry to check status without duplicating stock.');
        }
        response = recovered;
      }

      setImportSummary(response.metrics);
      setStep(5);
      setPurchaseConfirmKey('');
      try { localStorage.removeItem(draftStorageKey); } catch {}
      void mockEngine.syncWithD1(true);
      toast.success(
        response?.already_committed
          ? "Recovered completed purchase confirmation without duplicating stock."
          : "Purchase bill committed successfully! Inventory stocks and register updated.",
      );
    } catch (error: any) {
      const msg = String(error?.message || 'Unknown error');
      const mayHaveCommitted = /timed out|network|failed to fetch|abort/i.test(msg);
      if (mayHaveCommitted) {
        try {
          const recovered = await pollPurchaseStatus(sessionKey);
          if (recovered) {
            setImportSummary(recovered.metrics);
            setStep(5);
            setPurchaseConfirmKey('');
            try { localStorage.removeItem(draftStorageKey); } catch {}
            void mockEngine.syncWithD1(true);
            toast.success("Purchase confirmation completed on server and recovered safely.");
            return;
          }
        } catch (recErr: any) {
          const recMsg = recErr?.message || msg;
          setConfirmError(recMsg);
          toast.error(`Commit Failed: ${recMsg}`);
          return;
        }
      }
      setConfirmError(msg);
      toast.error(`Commit Failed: ${msg}`);
    } finally {
      setIsConfirming(false);
    }
  };

  // Restore unsaved purchase invoice draft (scoped to current user, validated, 24h TTL)
  useEffect(() => {
    if (draftRestoredForOwnerRef.current === draftOwnerId) return;
    draftRestoredForOwnerRef.current = draftOwnerId;
    try {
      const raw = localStorage.getItem(draftStorageKey);
      if (!raw) return;
      const draft = JSON.parse(raw);
      const validShape =
        draft &&
        typeof draft === 'object' &&
        draft.owner_id === draftOwnerId &&
        Number.isFinite(draft.saved_at) &&
        Array.isArray(draft.lineItems) &&
        draft.lineItems.length > 0 &&
        draft.lineItems.every((it: any) => it && typeof it === 'object' && typeof it.id === 'string');
      if (!validShape || Date.now() - draft.saved_at > 24 * 60 * 60 * 1000) {
        localStorage.removeItem(draftStorageKey);
        return;
      }
      if (draft.metadata && typeof draft.metadata === 'object') setMetadata(draft.metadata);
      setLineItems(draft.lineItems);
      if (draft.extractionCoverage) setExtractionCoverage(draft.extractionCoverage);
      if (draft.extractionStatus) setExtractionStatus(draft.extractionStatus);
      if (typeof draft.acknowledgeMismatch === 'boolean') setAcknowledgeMismatch(draft.acknowledgeMismatch);
      if (typeof draft.discrepancyReason === 'string') setDiscrepancyReason(draft.discrepancyReason);
      if (typeof draft.fileSizeStr === 'string') setFileSizeStr(draft.fileSizeStr);
      if (draft.step === 3 || draft.step === 4) setStep(draft.step);
      toast.info('Restored unsaved purchase invoice draft with your verification edits.');
    } catch {
      try { localStorage.removeItem(draftStorageKey); } catch {}
    }
  }, [draftOwnerId, draftStorageKey]);

  // Persist in-progress purchase invoice draft & manual corrections automatically (no tokens/credentials)
  useEffect(() => {
    if (lineItems.length === 0 || (step !== 3 && step !== 4)) return;
    try {
      localStorage.setItem(
        draftStorageKey,
        JSON.stringify({
          owner_id: draftOwnerId,
          file_name: file?.name || '',
          file_size: file?.size || 0,
          fileSizeStr,
          step,
          metadata,
          lineItems,
          extractionCoverage,
          extractionStatus,
          acknowledgeMismatch,
          discrepancyReason,
          saved_at: Date.now(),
        }),
      );
    } catch {}
  }, [lineItems, metadata, step, extractionCoverage, extractionStatus, acknowledgeMismatch, discrepancyReason, file, fileSizeStr, draftOwnerId, draftStorageKey]);

  // Cleanup temporary document object URLs to ensure zero permanent storage/memory leak
  useEffect(() => {
    return () => {
      if (previewUrl) {
        try {
          URL.revokeObjectURL(previewUrl);
        } catch {}
      }
    };
  }, [previewUrl]);

  const resetWizard = () => {
    if (previewUrl) {
      try {
        URL.revokeObjectURL(previewUrl);
      } catch {}
    }
    setStep(1);
    try { localStorage.removeItem(draftStorageKey); } catch {}
    setFile(null);
    setPreviewUrl(null);
    setFileType(null);
    setFileSizeStr('');
    setSpreadsheetSheets([]);
    setSelectedSheetIndex(0);
    setZoomLevel(100);
    setRotation(0);
    setMetadata({
      supplier_name: '',
      supplier_gst: '',
      supplier_phone: '',
      supplier_address: '',
      invoice_number: '',
      invoice_date: '',
      due_date: '',
      po_number: '',
      subtotal: 0,
      printed_subtotal: null,
      taxable_amount: 0,
      printed_taxable_amount: null,
      cgst: 0,
      printed_cgst: null,
      sgst: 0,
      printed_sgst: null,
      igst: 0,
      printed_igst: null,
      gst_tax: 0,
      printed_gst_tax: null,
      cgst_rate: 0,
      sgst_rate: 0,
      igst_rate: 0,
      tax_mode: 'intra',
      tax_inclusive: false,
      cess: 0,
      freight_charges: 0,
      packing_charges: 0,
      other_charges: 0,
      discount: 0,
      round_off: 0,
      grand_total: 0,
      confidence: {},
      uncertain_fields: [],
      is_duplicate: false
    });
    setExtractionCoverage(null);
    setLineItems([]);
    setExcludedItems([]);
    setWarnings([]);
    setChecklist({
      details: false,
      components: false,
      stock: false,
      total: false
    });
    setAcknowledgeMismatch(false);
    setAllowDuplicateCommit(false);
  };

  // Reconciled financial calculations
  const allItemsTaxableAmount = useMemo(() => {
    const itemsSum = lineItems.reduce((acc, r) => acc + (r.total || 0), 0);
    const chargesSum = excludedItems.reduce((acc, r) => acc + (r.total || 0), 0);
    return roundHalfUp(itemsSum + chargesSum, 2);
  }, [lineItems, excludedItems]);

  const selectedItemsTaxableAmount = useMemo(() => {
    return roundHalfUp(lineItems.reduce((acc, r) => acc + (r.selected ? (r.total || 0) : 0), 0), 2);
  }, [lineItems]);

  const totalCharges = useMemo(() => {
    return roundHalfUp(excludedItems.reduce((acc, r) => acc + (r.total || 0), 0), 2);
  }, [excludedItems]);

  // Fix 1: Calculated Taxable Amount ALWAYS derives from current line items and applicable additional charges
  const calculatedTaxableAmount = allItemsTaxableAmount;

  // Preserved printed taxable amount from the supplier's invoice
  const printedTaxableAmount = metadata.printed_taxable_amount ?? (metadata.taxable_amount > 0 ? metadata.taxable_amount : null);
  const taxableDifference = (printedTaxableAmount !== null && printedTaxableAmount > 0)
    ? roundHalfUp(Math.abs(calculatedTaxableAmount - printedTaxableAmount), 2)
    : 0;
  const hasTaxableMismatch = printedTaxableAmount !== null && printedTaxableAmount > 0 && taxableDifference > 0.50;

  // Fix 2: GST Recalculation using configured rates and tax mode (defaults to 0% when no tax is charged)
  const taxMode: 'intra' | 'inter' | 'mixed' = metadata.tax_mode || 'intra';
  const cgstRate = metadata.cgst_rate !== undefined ? metadata.cgst_rate : 0;
  const sgstRate = metadata.sgst_rate !== undefined ? metadata.sgst_rate : 0;
  const igstRate = metadata.igst_rate !== undefined ? metadata.igst_rate : 0;

  // Support mixed taxable + non-taxable line items when items carry differing explicit tax_rate values
  const hasMixedItemTaxRates = useMemo(() => {
    const selected = lineItems.filter((r) => r.selected);
    const rates = new Set(selected.map((r) => Number(r.tax_rate || 0)));
    return rates.size > 1;
  }, [lineItems]);

  const itemLevelTotalTax = useMemo(() => {
    return lineItems
      .filter((r) => r.selected)
      .reduce((sum, r) => {
        const lineTaxable = roundHalfUp((r.quantity || 0) * (r.unit_price || 0) * (1 - (r.discount || 0) / 100), 2);
        return roundHalfUp(sum + roundHalfUp(lineTaxable * ((Number(r.tax_rate) || 0) / 100), 2), 2);
      }, 0);
  }, [lineItems]);

  // Dynamic GST calculation based on current calculatedTaxableAmount and active rates
  const calculatedCgst = useMemo(() => {
    if (taxMode === 'inter') return 0;
    if (hasMixedItemTaxRates) return roundHalfUp(itemLevelTotalTax / 2, 2);
    return roundHalfUp(calculatedTaxableAmount * (cgstRate / 100), 2);
  }, [calculatedTaxableAmount, cgstRate, taxMode, hasMixedItemTaxRates, itemLevelTotalTax]);

  const calculatedSgst = useMemo(() => {
    if (taxMode === 'inter') return 0;
    if (hasMixedItemTaxRates) return roundHalfUp(itemLevelTotalTax - roundHalfUp(itemLevelTotalTax / 2, 2), 2);
    return roundHalfUp(calculatedTaxableAmount * (sgstRate / 100), 2);
  }, [calculatedTaxableAmount, sgstRate, taxMode, hasMixedItemTaxRates, itemLevelTotalTax]);

  const calculatedIgst = useMemo(() => {
    if (taxMode === 'intra') return 0;
    if (hasMixedItemTaxRates && taxMode === 'inter') return itemLevelTotalTax;
    return roundHalfUp(calculatedTaxableAmount * (igstRate / 100), 2);
  }, [calculatedTaxableAmount, igstRate, taxMode, hasMixedItemTaxRates, itemLevelTotalTax]);

  const calculatedTotalGst = useMemo(() => {
    if (taxMode === 'inter') return calculatedIgst;
    if (taxMode === 'intra') return roundHalfUp(calculatedCgst + calculatedSgst, 2);
    return roundHalfUp(calculatedCgst + calculatedSgst + calculatedIgst, 2);
  }, [calculatedCgst, calculatedSgst, calculatedIgst, taxMode]);

  // Preserved printed GST amounts from supplier invoice
  const printedCgst = metadata.printed_cgst ?? (metadata.cgst > 0 ? metadata.cgst : null);
  const printedSgst = metadata.printed_sgst ?? (metadata.sgst > 0 ? metadata.sgst : null);
  const printedIgst = metadata.printed_igst ?? (metadata.igst > 0 ? metadata.igst : null);
  const printedTotalGst = metadata.printed_gst_tax ?? (
    (printedCgst || 0) + (printedSgst || 0) + (printedIgst || 0) > 0
      ? roundHalfUp((printedCgst || 0) + (printedSgst || 0) + (printedIgst || 0), 2)
      : (metadata.gst_tax > 0 ? metadata.gst_tax : null)
  );

  const gstDifference = (printedTotalGst !== null && printedTotalGst > 0)
    ? roundHalfUp(Math.abs(calculatedTotalGst - printedTotalGst), 2)
    : 0;
  const hasGstMismatch = printedTotalGst !== null && printedTotalGst > 0 && gstDifference > 0.50;

  // Fix 3: Invoice Grand Total = Calculated Taxable Amount + Applicable GST + Cess + Other/Freight/Packing Charges - Additional Discount + Round-off
  const calculatedGrandTotal = useMemo(() => {
    const disc = metadata.discount || 0;
    const rOff = metadata.round_off || 0;
    const cess = metadata.cess || 0;
    const chargesSum = metadata.other_charges || 0;
    return roundHalfUp(calculatedTaxableAmount + calculatedTotalGst + cess + chargesSum - disc + rOff, 2);
  }, [calculatedTaxableAmount, calculatedTotalGst, metadata.cess, metadata.other_charges, metadata.discount, metadata.round_off]);

  // Supplier's printed invoice total (preserved separately, NEVER silently replaced)
  const printedGrandTotal = metadata.printed_grand_total ?? (metadata.grand_total > 0 ? metadata.grand_total : 0);

  const hasUnresolvedItems = useMemo(() => {
    return (
      lineItems.length === 0 ||
      lineItems.some(
        (r) =>
          (r.status || '').includes('UNRESOLVED') ||
          (r.status || '').includes('NEEDS EDIT') ||
          r.quantity === null ||
          r.quantity === undefined ||
          r.quantity <= 0 ||
          r.unit_price === null ||
          r.unit_price === undefined,
      )
    );
  }, [lineItems]);

  // Reconciliation difference and mismatch flag (> 0.50 tolerance)
  const reconciliationDifference = roundHalfUp(Math.abs(calculatedGrandTotal - printedGrandTotal), 2);
  const hasTotalMismatch = printedGrandTotal > 0 && reconciliationDifference > 0.50;
  const totalMismatch = hasTotalMismatch;
  const isReconciled =
    !hasUnresolvedItems &&
    printedGrandTotal > 0 &&
    !hasTotalMismatch &&
    !hasGstMismatch &&
    !(extractionCoverage && (extractionCoverage.failed_pages.length > 0 || extractionCoverage.serial_gaps.length > 0));

  const liveCoverage = useMemo(() => {
    const totalPages = extractionCoverage?.total_pages ?? 1;
    const pagesProcessed = extractionCoverage?.pages_processed ?? totalPages;
    const detectedRows = Math.max(extractionCoverage?.detected_table_rows ?? 0, lineItems.length);
    const extractedRows = lineItems.length;
    const unresolvedCount = lineItems.filter(
      (r) =>
        (r.status || '').includes('UNRESOLVED') ||
        (r.status || '').includes('NEEDS EDIT') ||
        r.quantity === null ||
        r.quantity === undefined ||
        r.quantity <= 0 ||
        r.unit_price === null ||
        r.unit_price === undefined ||
        r.unit_price < 0 ||
        (r.errors && r.errors.length > 0),
    ).length;
    const validCount = Math.max(0, extractedRows - unresolvedCount);
    const excludedCount = excludedItems.length + lineItems.filter((r) => !r.selected).length;
    const missingCount = Math.max(0, detectedRows - extractedRows);
    const serialGaps = extractionCoverage?.serial_gaps ?? [];
    return {
      total_pages: totalPages,
      pages_processed: pagesProcessed,
      detected_table_rows: detectedRows,
      extracted_rows: extractedRows,
      valid_items: validCount,
      unresolved_rows: unresolvedCount,
      excluded_non_item_rows: excludedCount,
      missing_or_unaccounted_rows: missingCount,
      serial_gaps: serialGaps,
    };
  }, [extractionCoverage, lineItems, excludedItems]);

  // Validation checks
  const getCriticalErrorsList = (): string[] => {
    const errs: string[] = [];
    const selected = lineItems.filter(r => r.selected);

    if (selected.length === 0) {
      errs.push("At least one line item must be selected.");
    }

    if (!metadata.invoice_number.trim()) {
      errs.push("Invoice Number is required.");
    }

    selected.forEach((r, idx) => {
      const rowNum = idx + 1;
      if (!r.item_name || !r.item_name.trim()) {
        errs.push(`Row #${rowNum}: Component name is required.`);
      }
      if (!r.category || !r.category.trim() || r.category === 'Select Category') {
        errs.push(`Row #${rowNum} (${r.item_name || 'Item'}): Category selection is required.`);
      }
      if (r.quantity === null || r.quantity === undefined || r.quantity <= 0) {
        errs.push(`Row #${rowNum} (${r.item_name || 'Item'}): Quantity must be > 0.`);
      }
      if (r.unit_price === null || r.unit_price === undefined || r.unit_price < 0) {
        errs.push(`Row #${rowNum} (${r.item_name || 'Item'}): Unit price is required and cannot be negative.`);
      }
      if (r.status && (r.status.includes('NEEDS EDIT') || r.status.includes('UNRESOLVED'))) {
        errs.push(`Row #${rowNum} (${r.item_name || 'Item'}): Unresolved row requires manual verification.`);
      }
      if (r.status && r.status.includes('POSSIBLE MATCH') && !r.accepted_as_new) {
        errs.push(`Row #${rowNum} (${r.item_name || 'Item'}): Unresolved possible inventory match.`);
      }
    });

    return errs;
  };

  const criticalErrors = getCriticalErrorsList();
  const hasCriticalErrors = criticalErrors.length > 0;

  // Filtered line items for search
  const filteredLineItems = useMemo(() => {
    if (!itemSearchQuery.trim()) return lineItems;
    const q = itemSearchQuery.toLowerCase();
    return lineItems.filter(item =>
      item.item_name.toLowerCase().includes(q) ||
      (item.hsn_code && item.hsn_code.toLowerCase().includes(q)) ||
      (item.category && item.category.toLowerCase().includes(q))
    );
  }, [lineItems, itemSearchQuery]);

  // GSTIN format checker
  const isValidGSTIN = (gst: string): boolean => {
    return /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/.test(gst.trim());
  };

  useEffect(() => {
    return () => {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
      }
    };
  }, [previewUrl]);

  if (user && user.role === 'student') {
    return (
      <div className="p-8 text-center bg-white rounded-2xl border border-[#111827]/10 m-6 max-w-xl mx-auto shadow-card">
        <ShieldAlert className="w-10 h-10 text-[#DC2626] mx-auto mb-3" aria-hidden="true" />
        <h2 className="text-lg font-semibold text-[#111827]">Access Restricted</h2>
        <p className="text-[#4B5565] mt-2 text-sm">
          The Purchase Bill Import module is restricted to administrators and procurement staff.
        </p>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-[1600px] mx-auto space-y-6">
      {/* Top Header Section */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-gray-100 pb-5">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#EFF6FF] border border-blue-200 text-[#0B1F4A] text-xs font-semibold mb-2">
            <ScanText className="w-3.5 h-3.5 text-[#1D4ED8]" aria-hidden="true" />
            Purchase Bill OCR Extraction
          </div>
          <h1 className="text-2xl sm:text-3xl font-semibold text-gray-900 tracking-tight flex items-center gap-2.5">
            Import Purchase Bills from PDF &amp; JPG
          </h1>
          <p className="text-xs sm:text-sm text-[#4B5565] mt-1 max-w-3xl leading-relaxed">
            Eliminate manual purchase invoice data entry. Upload supplier PDF bills or capture invoice photographs to automatically extract invoice headers, line items, and GST taxes, match items against existing inventory, and commit verified records into the register.
          </p>
        </div>

        {step === 3 && (
          <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
            {file && (
              <button
                onClick={() => processOCR(file)}
                disabled={isProcessing}
                className="px-3 py-2 border border-gray-200 hover:bg-gray-50 disabled:opacity-50 text-gray-700 font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                title="Re-run OCR extraction on the uploaded document"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isProcessing ? 'animate-spin' : ''}`} />
                Re-run OCR
              </button>
            )}
            <button
              onClick={resetWizard}
              className="px-4 py-2 border border-gray-200 hover:bg-gray-50 text-gray-700 font-bold text-xs rounded-xl shadow-xs transition-colors"
            >
              Upload Another
            </button>
            <button
              onClick={() => setStep(4)}
              disabled={hasCriticalErrors || lineItems.filter(r => r.selected).length === 0 || (totalMismatch && !acknowledgeMismatch)}
              className="px-5 py-2 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-sm transition-colors flex items-center gap-1.5"
            >
              Review &amp; Confirm
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Stepper Progress Header */}
      <div className="flex items-center justify-between bg-white p-4 sm:p-5 rounded-2xl border border-gray-200/80 shadow-xs overflow-x-auto gap-2">
        {[
          { name: "Upload Bill", num: 1 },
          { name: "Intelligent Extraction", num: 2 },
          { name: "Side-by-Side Verification", num: 3 },
          { name: "Confirmation", num: 4 },
          { name: "Purchase Register", num: 5 }
        ].map((s, idx) => (
          <div key={s.name} className="flex items-center shrink-0">
            <div className={`flex items-center justify-center w-7 h-7 sm:w-8 sm:h-8 rounded-full border-2 font-bold text-xs sm:text-sm transition-colors duration-300 ${
              step > s.num ? 'bg-emerald-600 border-emerald-600 text-white' :
              step === s.num ? 'bg-sky-600 border-sky-600 text-white shadow-sm ring-4 ring-sky-100 scale-105' :
              'border-gray-200 text-[#4B5565] bg-gray-50'
            }`}>
              {step > s.num ? <Check className="w-4 h-4" /> : s.num}
            </div>
            <span className={`ml-2 text-xs sm:text-sm font-semibold whitespace-nowrap ${
              step >= s.num ? 'text-gray-900 font-bold' : 'text-[#4B5565]'
            }`}>
              {s.name}
            </span>
            {idx < 4 && <ChevronRight className="w-4 h-4 mx-2 sm:mx-3 text-gray-300" />}
          </div>
        ))}
      </div>

      {/* ========================================================================= */}
      {/* STEP 1: Upload or Photograph Interface */}
      {/* ========================================================================= */}
      {step === 1 && (
        <div className="max-w-4xl mx-auto space-y-6">
          {/* Two Prominent Upload Cards as specified in UI Reference */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Card 1: Supplier PDF Bills */}
            <div
              onClick={() => {
                if (fileInputRef.current) {
                  fileInputRef.current.accept = ".pdf";
                  fileInputRef.current.click();
                }
              }}
              className="group cursor-pointer bg-white rounded-2xl p-6 border-2 border-gray-200 hover:border-sky-500 hover:shadow-md transition-colors duration-300 flex flex-col justify-between"
            >
              <div>
                <div className="w-12 h-12 rounded-2xl bg-sky-50 text-sky-600 flex items-center justify-center mb-4 transition-transform">
                  <FileText className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-semibold text-gray-900 group-hover:text-sky-600 transition-colors">
                  Supplier PDF Bills
                </h3>
                <p className="text-xs text-[#4B5565] mt-1 leading-relaxed">
                  Direct text parsing &amp; OCR for digitally generated supplier invoices or scanned multi-page PDF documents.
                </p>
              </div>
              <div className="mt-5 pt-4 border-t border-gray-100 flex items-center justify-between">
                <span className="text-xs font-bold text-sky-600 flex items-center gap-1">
                  Upload PDF <ArrowRight className="w-3.5 h-3.5" />
                </span>
                <span className="text-[11px] font-semibold text-[#4B5565]">PDF &middot; Up to 5MB</span>
              </div>
            </div>

            {/* Card 2: Camera Photo (JPG/PNG) */}
            <div
              onClick={() => {
                if (cameraInputRef.current) {
                  cameraInputRef.current.click();
                }
              }}
              className="group cursor-pointer bg-white rounded-2xl p-6 border-2 border-gray-200 hover:border-sky-500 hover:shadow-md transition-colors duration-300 flex flex-col justify-between"
            >
              <div>
                <div className="w-12 h-12 rounded-2xl bg-emerald-50 text-emerald-600 flex items-center justify-center mb-4 transition-transform">
                  <Camera className="w-6 h-6" />
                </div>
                <h3 className="text-lg font-semibold text-gray-900 group-hover:text-emerald-600 transition-colors">
                  Camera Photo (JPG/PNG)
                </h3>
                <p className="text-xs text-[#4B5565] mt-1 leading-relaxed">
                  Snap an invoice photograph with your mobile camera or upload clear printed receipts and scanned images.
                </p>
              </div>
              <div className="mt-5 pt-4 border-t border-gray-100 flex items-center justify-between">
                <span className="text-xs font-bold text-emerald-600 flex items-center gap-1">
                  Take Photo / Browse <ArrowRight className="w-3.5 h-3.5" />
                </span>
                <span className="text-[11px] font-semibold text-[#4B5565]">JPG, JPEG, PNG</span>
              </div>
            </div>
          </div>

          {/* Drag & Drop Upload Zone */}
          <div
            className="border-2 border-dashed border-sky-300 bg-sky-50/20 hover:bg-sky-50/40 rounded-2xl p-12 text-center transition-colors duration-300 cursor-pointer flex flex-col items-center justify-center shadow-xs"
            onDragOver={(e) => e.preventDefault()}
            onDrop={async (e) => {
              e.preventDefault();
              if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                handleSelectFile(e.dataTransfer.files[0]);
              }
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <input
              type="file"
              ref={fileInputRef}
              onChange={handleFileInputChange}
              accept=".pdf, .png, .jpg, .jpeg, .webp, .tif, .tiff, .xlsx, .xlsm, .xls, .csv"
              className="hidden"
            />
            {/* Mobile Camera input with capture="environment" */}
            <input
              type="file"
              ref={cameraInputRef}
              onChange={handleFileInputChange}
              accept="image/*"
              capture="environment"
              className="hidden"
            />

            <div className="w-16 h-16 bg-sky-100 text-sky-600 rounded-full flex items-center justify-center mb-4 shadow-xs">
              <Upload className="w-8 h-8" />
            </div>
            <h3 className="text-lg font-semibold text-gray-900 mb-1">
              Drag &amp; drop purchase bill here, or browse
            </h3>
            <p className="text-xs text-[#4B5565] mb-5">
              Supports PDF, PNG, JPG, JPEG documents (Max file size: 5MB)
            </p>
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className="px-6 py-2.5 bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs rounded-xl shadow-sm transition-colors"
              >
                Browse Files
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  cameraInputRef.current?.click();
                }}
                className="px-5 py-2.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-2"
              >
                <Camera className="w-3.5 h-3.5 text-[#4B5565]" />
                Capture with Camera
              </button>
            </div>
          </div>

          {/* Supported Format Guidelines Card */}
          <div className="bg-white rounded-2xl border border-gray-200 p-4 sm:p-5 flex items-start gap-4 shadow-xs">
            <Info className="w-5 h-5 text-sky-600 shrink-0 mt-0.5" />
            <div className="text-xs text-gray-600 space-y-1">
              <h5 className="font-bold text-gray-900 text-sm">Best Practices for High OCR Accuracy:</h5>
              <p>&bull; For paper invoices, ensure even lighting without glare, shadows, or folded edges.</p>
              <p>&bull; Multi-page invoices are fully processed across all pages with automated table alignment.</p>
              <p>&bull; Items in invoice will be automatically fuzzy-matched against your existing Components catalog.</p>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* STEP 2: Intelligent Extraction Progress Animation */}
      {/* ========================================================================= */}
      {step === 2 && (
        <div className="max-w-2xl mx-auto py-16 px-6 bg-white rounded-2xl border border-gray-200 text-center shadow-xs space-y-6">
          <div className="relative w-20 h-20 mx-auto">
            <div className="w-20 h-20 rounded-full border-4 border-sky-100 border-t-sky-600 animate-spin flex items-center justify-center" />
            <div className="absolute inset-0 flex items-center justify-center">
              <ScanText className="w-7 h-7 text-[#1D4ED8]" aria-hidden="true" />
            </div>
          </div>

          <div>
            <h3 className="text-xl font-semibold text-gray-900">
              Intelligent OCR Extraction in Progress...
            </h3>
            <p className="text-xs text-[#4B5565] mt-1 font-mono">
              {extractionStage}
            </p>
          </div>

          {/* Extraction steps indicator */}
          <div className="space-y-2 text-left bg-gray-50 rounded-2xl p-4 border border-gray-100 max-w-md mx-auto text-xs">
            <div className="flex items-center gap-2 text-gray-700">
              <Check className="w-3.5 h-3.5 text-emerald-600" /> File validation &amp; pre-processing
            </div>
            <div className="flex items-center gap-2 text-gray-700">
              <Loader2 className="w-3.5 h-3.5 text-sky-600 animate-spin" /> Image contrast enhancement &amp; multi-pass Tesseract OCR
            </div>
            <div className="flex items-center gap-2 text-[#4B5565]">
              &bull; Extracting supplier GSTIN, invoice metadata, and line items
            </div>
            <div className="flex items-center gap-2 text-[#4B5565]">
              &bull; Fuzzy matching products with EI HUB inventory records
            </div>
          </div>

          {/* Progress bar */}
          <div className="max-w-md mx-auto">
            <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
              <div
                className="bg-sky-600 h-2 rounded-full transition-colors duration-300"
                style={{ width: `${extractionProgress}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* STEP 3: Professional Split-Screen Verification Interface */}
      {/* ========================================================================= */}
      {step === 3 && (() => {
        const validationSummary = validatePurchaseInvoiceState(metadata as any, lineItems as any, {
          pagesProcessed: extractionCoverage?.pages_processed || 1,
          tableRowsDetected: extractionCoverage?.detected_table_rows || lineItems.length,
          extractionFailed: extractionStatus === 'failed',
          hasFinancialMismatch: hasTotalMismatch,
          printedGrandTotal: printedGrandTotal,
          calculatedGrandTotal: calculatedGrandTotal,
        });
        const statusTone =
          validationSummary.overall_status === 'Ready for Confirmation'
            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
            : validationSummary.overall_status === 'Incomplete Information' || validationSummary.overall_status === 'Processing Failed'
              ? 'bg-red-50 text-red-800 border-red-200'
              : 'bg-amber-50 text-amber-900 border-amber-200';
        return (
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
            {/* Validation Summary Bar */}
            <div className="xl:col-span-12 bg-white rounded-xl border border-[#E5E7EB] p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="text-xs font-semibold text-[#111827]">Invoice Validation Summary</span>
                  <span className={`px-2.5 py-0.5 rounded-md border text-[11px] font-semibold ${statusTone}`}>
                    {validationSummary.overall_status}
                  </span>
                  {rerunDiff && (
                    <span className="px-2 py-0.5 rounded-md bg-[#EFF6FF] border border-blue-200 text-[#0B1F4A] text-[11px] font-medium">
                      Re-run OCR: {rerunDiff.preservedManual} preserved · {rerunDiff.newlyDetected} new · {rerunDiff.conflicts} conflict(s)
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-gray-600 tabular-nums">
                  <span>Pages: <strong className="text-[#111827]">{validationSummary.total_pages_processed}</strong></span>
                  <span>Rows: <strong className="text-[#111827]">{validationSummary.total_extracted_items}</strong></span>
                  <span>Valid: <strong className="text-emerald-700">{validationSummary.valid_items}</strong></span>
                  <span>Catalog: <strong className="text-[#0B1F4A]">{validationSummary.exact_catalog_matches}</strong></span>
                  <span>Possible: <strong className="text-amber-700">{validationSummary.possible_matches}</strong></span>
                  <span>New: <strong className="text-sky-700">{validationSummary.unmatched_items}</strong></span>
                  <span>Unresolved: <strong className={validationSummary.unresolved_items > 0 ? 'text-red-600' : 'text-[#111827]'}>{validationSummary.unresolved_items}</strong></span>
                </div>
              </div>
              {(validationSummary.missing_required_fields.length > 0 || validationSummary.invalid_values.length > 0) && (
                <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                  <span className="font-semibold">Action required: </span>
                  {[...validationSummary.missing_required_fields, ...validationSummary.invalid_values].slice(0, 4).join(' · ')}
                  {validationSummary.missing_required_fields.length + validationSummary.invalid_values.length > 4
                    ? ` (+${validationSummary.missing_required_fields.length + validationSummary.invalid_values.length - 4} more)`
                    : ''}
                </div>
              )}
            </div>
          {/* ------------------------------------------------------------- */}
          {/* LEFT PANEL: Document Preview (5 cols on xl) */}
          {/* ------------------------------------------------------------- */}
          <div className="xl:col-span-5 bg-white rounded-2xl border border-gray-200 shadow-xs flex flex-col sticky top-4 max-h-[calc(100vh-120px)] overflow-hidden">
            {/* Viewer Header & Controls */}
            <div className="p-3.5 bg-gray-50 border-b border-gray-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <FileText className="w-4 h-4 text-sky-600 shrink-0" />
                <span className="text-xs font-bold text-gray-800 truncate max-w-[140px]" title={file?.name}>
                  {file?.name || 'Invoice Document'}
                </span>
                <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-gray-200 text-gray-700">
                  {fileType || 'PDF'}
                </span>
              </div>

              {/* Zoom & Rotation Toolbar */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setZoomLevel(prev => Math.max(50, prev - 15))}
                  className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-700 transition"
                  title="Zoom Out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="text-[11px] font-mono font-bold text-gray-600 w-10 text-center">
                  {zoomLevel}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoomLevel(prev => Math.min(250, prev + 15))}
                  className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-700 transition"
                  title="Zoom In"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoomLevel(100)}
                  className="text-[10px] font-bold px-2 py-1 rounded hover:bg-gray-200 text-gray-600 transition"
                  title="Reset Zoom"
                >
                  100%
                </button>
                <div className="h-4 w-px bg-gray-300 mx-1" />
                <button
                  type="button"
                  onClick={() => setRotation(prev => (prev - 90 + 360) % 360)}
                  className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-700 transition"
                  title="Rotate Counter-Clockwise"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setRotation(prev => (prev + 90) % 360)}
                  className="p-1.5 rounded-lg hover:bg-gray-200 text-gray-700 transition"
                  title="Rotate Clockwise"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Document Canvas / Viewport */}
            <div className="flex-1 bg-gray-100/70 overflow-auto p-4 flex items-center justify-center min-h-[500px]">
              {fileType === 'spreadsheet' && spreadsheetSheets.length > 0 ? (
                <div className="w-full h-full min-h-[550px] flex flex-col bg-white rounded-xl border border-gray-200 shadow-sm overflow-hidden self-start">
                  <div className="px-3 py-2 bg-gray-50 border-b border-gray-200 flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-gray-700">
                      Worksheet Preview ({spreadsheetSheets.length} {spreadsheetSheets.length === 1 ? 'sheet' : 'sheets'})
                    </span>
                    {spreadsheetSheets.length > 1 && (
                      <select
                        aria-label="Select worksheet"
                        value={selectedSheetIndex}
                        onChange={(e) => {
                          const nextIdx = Number(e.target.value);
                          setSelectedSheetIndex(nextIdx);
                          const nextSheet = spreadsheetSheets[nextIdx];
                          if (nextSheet && nextSheet.rows.length > 0) {
                            const nextItems = nextSheet.rows
                              .filter((cells) => !isInvoiceSummaryRow(cells.join(' ').trim()))
                              .map((cells, idx) => {
                                const obj: Record<string, string> = {};
                                nextSheet.headers.forEach((h, cIdx) => {
                                  const norm = normalizeImportHeader(h);
                                  const key = HEADER_ALIAS_MAP[norm] || norm;
                                  obj[key] = cells[cIdx] ?? '';
                                });
                                const itemName = (obj.name || obj['item name'] || obj.description || '').trim();
                                const rawQty = (obj.total_stock || obj.quantity || '').trim();
                                const rawRate = (obj.unit_cost || obj.rate || obj['unit price'] || '').trim();
                                const parsedQty = rawQty !== '' ? Number(rawQty.replace(/,/g, '')) : NaN;
                                const parsedRate = rawRate !== '' ? Number(rawRate.replace(/[₹$,]/g, '')) : NaN;
                                const qtyValid = Number.isFinite(parsedQty) && parsedQty > 0;
                                const rateValid = Number.isFinite(parsedRate) && parsedRate >= 0;
                                const valid = Boolean(itemName) && qtyValid && rateValid;
                                return {
                                  id: `sheet-${nextIdx}-r${idx + 1}`,
                                  source_page: nextIdx + 1,
                                  source_row_index: idx + 1,
                                  item_name: cleanItemSerialNumber(itemName || `Row #${idx + 1}`, idx),
                                  original_item_name: cells.filter(Boolean).join(' | '),
                                  description: obj.description && obj.description !== itemName ? obj.description : '',
                                  category: obj.category || 'General',
                                  quantity: qtyValid ? parsedQty : null,
                                  unit_price: rateValid ? parsedRate : null,
                                  discount: 0,
                                  tax_rate: 0,
                                  total: qtyValid && rateValid ? roundHalfUp(parsedQty * parsedRate, 2) : 0,
                                  unit: (obj.unit || 'pcs').toLowerCase(),
                                  hsn_code: obj.hsn || obj['hsn code'] || obj['hsn/sac'] || '',
                                  confidence_score: valid ? 100 : 40,
                                  status: valid ? '✓ VERIFIED NEW' : '⚠ UNRESOLVED',
                                  errors: valid ? [] : ['Missing or invalid quantity/unit price — manual verification required'],
                                  warnings: [],
                                  is_new: true,
                                  is_existing: false,
                                  selected: true,
                                } as any;
                              });
                            setLineItems(nextItems);
                          }
                        }}
                        className="px-2 py-1 rounded border border-gray-300 bg-white text-xs font-medium text-gray-700"
                      >
                        {spreadsheetSheets.map((s, idx) => (
                          <option key={s.name + idx} value={idx}>
                            {s.name} ({s.rows.length} rows)
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="flex-1 overflow-auto p-3">
                    {(() => {
                      const activeSheet = spreadsheetSheets[selectedSheetIndex] || spreadsheetSheets[0];
                      if (!activeSheet) return null;
                      return (
                        <table className="w-full text-left border-collapse text-[11px]">
                          <thead>
                            <tr className="bg-gray-100 border-b border-gray-200">
                              <th className="px-2 py-1.5 font-bold text-[#4B5565]">#</th>
                              {activeSheet.headers.map((h, i) => (
                                <th key={i} className="px-2 py-1.5 font-bold text-gray-700 whitespace-nowrap">{h}</th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {activeSheet.rows.map((row, rIdx) => (
                              <tr key={rIdx} className="hover:bg-sky-50/40">
                                <td className="px-2 py-1 text-[#4B5565] font-mono">{rIdx + 1}</td>
                                {row.map((cell, cIdx) => (
                                  <td key={cIdx} className="px-2 py-1 text-gray-800 whitespace-nowrap">{cell || '—'}</td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      );
                    })()}
                  </div>
                </div>
              ) : fileType === 'pdf' && previewUrl ? (
                <div
                  className="w-full h-full min-h-[550px] transition-transform duration-200 origin-top flex items-center justify-center"
                  style={{
                    transform: `scale(${zoomLevel / 100}) rotate(${rotation}deg)`
                  }}
                >
                  <iframe
                    src={previewUrl}
                    className="w-full h-[550px] border-0 rounded-xl shadow-md bg-white"
                    title="PDF Document Preview"
                  />
                </div>
              ) : previewUrl ? (
                <div
                  className="transition-transform duration-200 origin-center flex items-center justify-center p-2 relative inline-block"
                  style={{
                    transform: `scale(${zoomLevel / 100}) rotate(${rotation}deg)`
                  }}
                >
                  <img
                    src={previewUrl}
                    alt="Uploaded Invoice Preview"
                    className="max-w-full max-h-[600px] object-contain rounded-xl shadow-md bg-white"
                  />
                  {(() => {
                    const activeItem: any = lineItems.find((r) => r.id === selectedSourceRowId);
                    const bbox = activeItem?.source_bbox;
                    if (!bbox || !bbox.pageWidth || !bbox.pageHeight) return null;
                    const leftPct = Math.max(0, Math.min(98, (bbox.x0 / bbox.pageWidth) * 100));
                    const topPct = Math.max(0, Math.min(98, (bbox.y0 / bbox.pageHeight) * 100));
                    const widthPct = Math.max(4, Math.min(100 - leftPct, ((bbox.x1 - bbox.x0) / bbox.pageWidth) * 100));
                    const heightPct = Math.max(2, Math.min(100 - topPct, ((bbox.y1 - bbox.y0) / bbox.pageHeight) * 100));
                    return (
                      <div
                        className="absolute border-2 border-amber-500 bg-amber-400/20 rounded pointer-events-none"
                        style={{
                          left: `${leftPct}%`,
                          top: `${topPct}%`,
                          width: `${widthPct}%`,
                          height: `${heightPct}%`,
                        }}
                        title={`p.${activeItem.source_page || 1} row ${activeItem.source_row_index || '-'}`}
                      />
                    );
                  })()}
                </div>
              ) : (
                <div className="text-center text-[#4B5565] py-16">
                  <FileText className="w-12 h-12 mx-auto mb-2 opacity-50" />
                  <p className="text-xs">No preview available</p>
                </div>
              )}
            </div>

            <div className="p-2.5 bg-gray-50 border-t border-gray-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#4B5565]">
              <span>File size: {fileSizeStr} • Page {currentPage}{extractionCoverage ? `/${extractionCoverage.total_pages}` : ''}</span>
              {(() => {
                const activeItem: any = lineItems.find((r) => r.id === selectedSourceRowId);
                return activeItem ? (
                  <span className="text-sky-700 font-semibold truncate max-w-[260px]" title={activeItem.original_item_name || ''}>
                    Selected: p.{activeItem.source_page || 1} row {activeItem.source_row_index || '-'}
                  </span>
                ) : (
                  <span>Click any row to locate source</span>
                );
              })()}
            </div>
          </div>

          {/* ------------------------------------------------------------- */}
          {/* RIGHT PANEL: Extracted & Editable Information (7 cols on xl) */}
          {/* ------------------------------------------------------------- */}
          <div className="xl:col-span-7 min-w-0 space-y-5">
            {/* Duplicate Invoice Warning Alert Banner */}
            {metadata.is_duplicate && (
              <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
                <ShieldAlert className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <h5 className="font-semibold text-amber-900 text-sm flex items-center gap-2">
                    Duplicate Invoice Detected in Database
                  </h5>
                  <p className="text-xs text-amber-800 mt-0.5">
                    An invoice with number <strong>#{metadata.invoice_number}</strong> for supplier <strong>{metadata.supplier_name || 'this supplier'}</strong> is already recorded in the EI HUB purchase register.
                  </p>
                  <label className="mt-2.5 inline-flex items-center gap-2 text-xs font-bold text-amber-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowDuplicateCommit}
                      onChange={(e) => setAllowDuplicateCommit(e.target.checked)}
                      className="rounded text-amber-600 focus:ring-amber-500 w-4 h-4"
                    />
                    I acknowledge this duplicate and explicitly wish to proceed with importation
                  </label>
                </div>
              </div>
            )}

            {/* Total Mismatch Warning Alert Banner */}
            {totalMismatch && (
              <div className="bg-red-50 border-2 border-red-300 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
                <AlertCircle className="w-5 h-5 text-red-600 mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h5 className="font-semibold text-red-950 text-sm flex items-center gap-1.5">
                      Financial Reconciliation Discrepancy Detected
                    </h5>
                    <span className="font-mono text-xs font-bold text-red-700 bg-red-100 px-2 py-0.5 rounded-full border border-red-200">
                      Discrepancy: ₹{reconciliationDifference.toFixed(2)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-2.5 p-3 bg-white/80 rounded-xl border border-red-100 text-xs font-mono">
                    <div>
                      <span className="text-[10px] text-[#4B5565] font-sans uppercase font-bold block">Printed on Invoice</span>
                      <span className="font-semibold text-gray-900 text-sm">₹{printedGrandTotal.toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#4B5565] font-sans uppercase font-bold block">Calculated (Items + Tax)</span>
                      <span className="font-semibold text-sky-700 text-sm">₹{calculatedGrandTotal.toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#4B5565] font-sans uppercase font-bold block">Difference</span>
                      <span className="font-semibold text-red-600 text-sm">₹{reconciliationDifference.toFixed(2)}</span>
                    </div>
                  </div>
                  {metadata.discrepancies && metadata.discrepancies.length > 0 && (
                    <ul className="list-disc list-inside text-[11px] text-red-800 mt-2 space-y-0.5">
                      {metadata.discrepancies.map((d, i) => (
                        <li key={i}>{d}</li>
                      ))}
                    </ul>
                  )}
                  <label className="mt-2.5 inline-flex items-center gap-2 text-xs font-bold text-red-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acknowledgeMismatch}
                      onChange={(e) => setAcknowledgeMismatch(e.target.checked)}
                      className="rounded text-red-600 focus:ring-red-500 w-4 h-4"
                    />
                    I have verified these amounts against the original document and wish to proceed
                  </label>
                </div>
              </div>
            )}

            {/* Critical Errors Summary */}
            {hasCriticalErrors && (
              <div className="bg-red-50/70 border border-red-200 rounded-2xl p-3.5 flex items-start gap-2.5">
                <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                <div className="text-xs text-red-800">
                  <span className="font-bold">Required Corrections: </span>
                  {criticalErrors.join("; ")}
                </div>
              </div>
            )}

            {/* Card 1: Supplier Information */}
            <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div className="flex items-center gap-2">
                  <Building2 className="w-4 h-4 text-sky-600" />
                  <h3 className="text-sm font-semibold text-gray-900">
                    Supplier &amp; Vendor Information
                  </h3>
                </div>
                {metadata.supplier_match?.is_existing ? (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                    <CheckCheck className="w-3 h-3" /> Verified Existing Supplier
                  </span>
                ) : (
                  <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200">
                    + New Supplier Master
                  </span>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3.5">
                <div className="sm:col-span-2">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-[#4B5565] uppercase tracking-wide">
                      Supplier / Vendor Name *
                    </label>
                    {!metadata.supplier_name && (
                      <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-amber-50 text-amber-700">
                        Manual Entry Needed
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={metadata.supplier_name}
                    onChange={e => handleMetadataChange('supplier_name', e.target.value)}
                    placeholder="Enter supplier or vendor name"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-sky-500 focus:border-sky-500"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-[#4B5565] uppercase tracking-wide">
                      Supplier GSTIN
                    </label>
                    {metadata.supplier_gst ? (
                      <span className={`text-[10px] font-bold px-1.5 py-0.2 rounded ${
                        isValidGSTIN(metadata.supplier_gst)
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-amber-50 text-amber-700'
                      }`}>
                        {isValidGSTIN(metadata.supplier_gst) ? 'Valid' : 'Format check'}
                      </span>
                    ) : (
                      <span className="text-[10px] font-medium px-1.5 py-0.2 rounded bg-gray-100 text-[#4B5565]">
                        Not printed / Unregistered
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={metadata.supplier_gst}
                    onChange={e => handleMetadataChange('supplier_gst', e.target.value.toUpperCase())}
                    placeholder="22AAAAA0000A1Z5"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-mono font-bold uppercase focus:ring-2 focus:ring-sky-500 focus:border-sky-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#4B5565] uppercase tracking-wide mb-1">
                    Contact Phone
                  </label>
                  <input
                    type="text"
                    value={metadata.supplier_phone || ''}
                    onChange={e => handleMetadataChange('supplier_phone', e.target.value)}
                    placeholder="+91 9876543210"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs focus:ring-2 focus:ring-sky-500"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-bold text-[#4B5565] uppercase tracking-wide mb-1">
                    Address / State
                  </label>
                  <input
                    type="text"
                    value={metadata.supplier_address || ''}
                    onChange={e => handleMetadataChange('supplier_address', e.target.value)}
                    placeholder="Supplier city, state or street address"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>
            </div>

            {/* Card 2: Invoice Details */}
            <div className="bg-white rounded-2xl border border-gray-200 p-5 shadow-xs space-y-4">
              <div className="flex items-center justify-between border-b border-gray-100 pb-3">
                <div className="flex items-center gap-2">
                  <Hash className="w-4 h-4 text-sky-600" />
                  <h3 className="text-sm font-semibold text-gray-900">
                    Invoice Numbers &amp; Dates
                  </h3>
                </div>
                <span className="text-[11px] text-[#4B5565]">
                  OCR Confidence: {metadata.confidence?.invoice_number || 95}%
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-[#4B5565] uppercase tracking-wide">
                      Invoice Number *
                    </label>
                    {!metadata.invoice_number && (
                      <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-red-50 text-red-700">
                        Required
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={metadata.invoice_number}
                    onChange={e => handleMetadataChange('invoice_number', e.target.value)}
                    placeholder="INV-001"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-mono font-bold focus:ring-2 focus:ring-sky-500"
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-[#4B5565] uppercase tracking-wide">
                      Invoice Date *
                    </label>
                    {!metadata.invoice_date && (
                      <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-red-50 text-red-700">
                        Required
                      </span>
                    )}
                  </div>
                  <input
                    type="text"
                    value={metadata.invoice_date}
                    onChange={e => handleMetadataChange('invoice_date', e.target.value)}
                    placeholder="DD/MM/YYYY"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-sky-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#4B5565] uppercase tracking-wide mb-1">
                    Due Date
                  </label>
                  <input
                    type="text"
                    value={metadata.due_date}
                    onChange={e => handleMetadataChange('due_date', e.target.value)}
                    placeholder="DD/MM/YYYY"
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs focus:ring-2 focus:ring-sky-500"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-[#4B5565] uppercase tracking-wide mb-1">
                    P.O. Reference #
                  </label>
                  <input
                    type="text"
                    value={metadata.po_number}
                    onChange={e => handleMetadataChange('po_number', e.target.value)}
                    placeholder="PO-2026-..."
                    className="w-full px-3 py-2 border border-gray-300 rounded-xl text-xs font-mono focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>
            </div>

            {/* Card 3: Line Items Table (Practical for 40+ Items) */}
            <div className="bg-white rounded-2xl border border-gray-200 shadow-xs overflow-hidden">
              {extractionStatus === 'failed' && (
                <div className="p-3.5 bg-red-50 border-b border-red-200 flex items-start justify-between gap-3 text-xs text-red-800">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                    <div>
                      <span className="font-bold">OCR Extraction Failed:</span> {ocrError || 'Unable to read invoice automatically.'} Use <span className="font-semibold">Add Item</span> below to enter line items manually from the preview.
                    </div>
                  </div>
                </div>
              )}
              {extractionStatus === 'completed_no_items' && lineItems.length === 0 && (
                <div className="p-3.5 bg-amber-50 border-b border-amber-200 flex items-start gap-2 text-xs text-amber-900">
                  <AlertCircle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                  <div>
                    <span className="font-bold">Extraction Completed — No Line Items Detected:</span> The document was scanned ({Math.round(metadata.confidence?.overall || 0)}% confidence), but no tabular items matched automatically. Click <span className="font-semibold">Add Item</span> to add items manually.
                  </div>
                </div>
              )}
              {/* Table Toolbar */}
              <div className="p-4 bg-gray-50/80 border-b border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-gray-900">
                    Extracted Line Items
                  </h3>
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-sky-50 text-sky-800 border border-sky-200 tabular-nums">
                    {lineItems.length} items
                  </span>
                  {liveCoverage.detected_table_rows > 0 && (
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 tabular-nums">
                      {liveCoverage.extracted_rows} of {liveCoverage.detected_table_rows} source rows accounted for ({liveCoverage.pages_processed}/{liveCoverage.total_pages} pages)
                    </span>
                  )}
                  {liveCoverage.unresolved_rows > 0 && (
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 tabular-nums">
                      {liveCoverage.unresolved_rows} need review
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2.5">
                  {/* Search within line items */}
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#4B5565] absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={itemSearchQuery}
                      onChange={e => setItemSearchQuery(e.target.value)}
                      placeholder="Search items / HSN..."
                      className="pl-8 pr-3 py-1.5 text-xs rounded-xl border border-gray-300 bg-white focus:ring-2 focus:ring-sky-500 w-44 sm:w-56"
                    />
                  </div>

                  <button
                    onClick={addRow}
                    className="px-3 py-1.5 bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs rounded-xl shadow-xs transition flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Item
                  </button>
                </div>
              </div>

              {/* Select-all header bar + Structured Two-Level Item Records (no broken horizontal scrolling) */}
              <div className="px-4 py-2 bg-gray-50 border-b border-gray-200 flex items-center justify-between text-[11px] font-medium text-gray-600">
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={lineItems.length > 0 && lineItems.every(r => r.selected)}
                    onChange={(e) => {
                      const val = e.target.checked;
                      setLineItems(prev => prev.map(r => ({ ...r, selected: val })));
                    }}
                    className="rounded border-gray-300 text-sky-600 focus:ring-sky-500 w-3.5 h-3.5"
                    title="Select all / Deselect all"
                  />
                  <span>Select all items ({lineItems.filter(r => r.selected).length}/{lineItems.length} selected)</span>
                </label>
                <span className="hidden sm:inline text-[#4B5565]">Click any item to jump to its source page</span>
              </div>

              <div className="divide-y divide-gray-200 max-h-[560px] overflow-y-auto bg-white" data-testid="extracted-line-items-list">
                {filteredLineItems.map((item) => {
                  const actualIdx = lineItems.findIndex(r => r.id === item.id);
                  const isRowSelected = selectedSourceRowId === item.id;
                  const isUnresolved =
                    (item.status || '').includes('UNRESOLVED') ||
                    (item.status || '').includes('NEEDS EDIT') ||
                    item.quantity === null ||
                    item.quantity === undefined ||
                    item.quantity <= 0 ||
                    item.unit_price === null ||
                    item.unit_price === undefined;
                  return (
                    <div
                      key={item.id}
                      data-testid={`line-item-row-${actualIdx + 1}`}
                      onClick={() => {
                        setSelectedSourceRowId(item.id);
                        if ((item as any).source_page) {
                          setCurrentPage((item as any).source_page);
                        }
                      }}
                      className={`p-3 sm:p-4 cursor-pointer transition-colors space-y-2.5 ${
                        isRowSelected
                          ? 'bg-sky-50/60 ring-1 ring-inset ring-sky-300'
                          : !item.selected
                            ? 'opacity-50 bg-gray-50'
                            : isUnresolved
                              ? 'bg-amber-50/30 hover:bg-amber-50/50'
                              : 'hover:bg-gray-50/70'
                      }`}
                    >
                      {/* Level 1: Primary Row — Checkbox, S.No., Item Name, Category, Qty, Unit, Rate, Amount, Delete */}
                      <div className="flex flex-col 2xl:flex-row 2xl:items-start gap-2.5">
                        <div className="flex items-start gap-2.5 flex-1 min-w-0">
                          <div className="flex items-center gap-2 pt-1.5 shrink-0">
                            <input
                              type="checkbox"
                              checked={!!item.selected}
                              onChange={(e) => {
                                e.stopPropagation();
                                const updated = [...lineItems];
                                updated[actualIdx].selected = !updated[actualIdx].selected;
                                setLineItems(updated);
                              }}
                              onClick={(e) => e.stopPropagation()}
                              className="rounded border-gray-300 text-sky-600 focus:ring-sky-500 w-3.5 h-3.5"
                              title={item.selected ? 'Item included for inventory update' : 'Item excluded from inventory update'}
                            />
                            <span className="font-mono text-xs font-semibold text-[#4B5565] w-7 text-center tabular-nums">
                              #{actualIdx + 1}
                            </span>
                          </div>

                          <div className="flex-1 min-w-0 space-y-1">
                            <input
                              type="text"
                              value={item.item_name}
                              onChange={e => handleCellEdit(actualIdx, 'item_name', e.target.value)}
                              onClick={e => e.stopPropagation()}
                              placeholder="Component Name"
                              aria-label={`Row ${actualIdx + 1} Component Name`}
                              className={`w-full px-2.5 py-1.5 rounded-lg border text-xs font-semibold text-gray-900 ${
                                !item.item_name?.trim()
                                  ? 'border-red-300 bg-red-50/50 focus:border-red-500'
                                  : (item.field_confidences?.item_name ?? 100) < 60
                                    ? 'border-amber-300 bg-amber-50/50 focus:border-amber-500'
                                    : 'border-gray-200 focus:border-sky-500 bg-white'
                              }`}
                            />
                          </div>
                        </div>

                        {/* Financial & Category Grid (wraps cleanly at 1440/1366/1024/768/390 without horizontal overflow) */}
                        <div className="grid grid-cols-2 sm:grid-cols-6 2xl:flex 2xl:items-center gap-2 shrink-0 min-w-0" onClick={e => e.stopPropagation()}>
                          <div className="col-span-2 sm:col-span-2 2xl:w-36">
                            <label className="block text-[10px] text-[#4B5565] mb-0.5 2xl:hidden">Category</label>
                            <select
                              value={item.category || 'Select Category'}
                              onChange={e => handleCellEdit(actualIdx, 'category', e.target.value)}
                              aria-label={`Row ${actualIdx + 1} Category`}
                              className={`w-full px-2 py-1.5 rounded-lg border text-xs font-medium ${
                                !item.category || item.category === 'Select Category'
                                  ? 'border-amber-400 bg-amber-50/80 text-amber-900 font-semibold'
                                  : 'border-gray-200 focus:border-sky-500 bg-white text-gray-900'
                              }`}
                              title={item.category === 'Select Category' ? 'Category selection required' : item.category}
                            >
                              <option value="Select Category" disabled>-- Select Category --</option>
                              {availableCategories.map(cat => (
                                <option key={cat} value={cat}>{cat}</option>
                              ))}
                            </select>
                          </div>

                          <div className="2xl:w-16">
                            <label className="block text-[10px] text-[#4B5565] mb-0.5 2xl:hidden">Qty</label>
                            <input
                              type="number"
                              min="1"
                              placeholder="Qty"
                              aria-label={`Row ${actualIdx + 1} Quantity`}
                              value={item.quantity === null || item.quantity === undefined ? '' : item.quantity}
                              onChange={e => handleCellEdit(actualIdx, 'quantity', e.target.value)}
                              className={`w-full px-2 py-1.5 rounded-lg border text-xs text-right font-semibold font-mono tabular-nums ${
                                item.quantity === null || item.quantity === undefined || item.quantity <= 0
                                  ? 'border-red-300 bg-red-50/50 focus:border-red-500'
                                  : (item.field_confidences?.quantity ?? 100) < 60
                                    ? 'border-amber-300 bg-amber-50/50 focus:border-amber-500'
                                    : 'border-gray-200 focus:border-sky-500 bg-white'
                              }`}
                            />
                          </div>

                          <div className="2xl:w-16">
                            <label className="block text-[10px] text-[#4B5565] mb-0.5 2xl:hidden">Unit</label>
                            <select
                              value={item.unit || 'pcs'}
                              onChange={e => handleCellEdit(actualIdx, 'unit', e.target.value)}
                              aria-label={`Row ${actualIdx + 1} Unit`}
                              className="w-full px-1.5 py-1.5 rounded-lg border border-gray-200 focus:border-sky-500 bg-white text-xs text-center"
                            >
                              <option value="pcs">pcs</option>
                              <option value="nos">nos</option>
                              <option value="pkts">pkts</option>
                              <option value="mtr">mtr</option>
                              <option value="kg">kg</option>
                              <option value="box">box</option>
                              <option value="set">set</option>
                            </select>
                          </div>

                          <div className="2xl:w-24">
                            <label className="block text-[10px] text-[#4B5565] mb-0.5 2xl:hidden">Rate (₹)</label>
                            <input
                              type="number"
                              step="0.01"
                              placeholder="Rate"
                              aria-label={`Row ${actualIdx + 1} Rate`}
                              value={item.unit_price === null || item.unit_price === undefined ? '' : item.unit_price}
                              onChange={e => handleCellEdit(actualIdx, 'unit_price', e.target.value)}
                              className={`w-full px-2 py-1.5 rounded-lg border text-xs text-right font-mono tabular-nums ${
                                item.unit_price === null || item.unit_price === undefined || item.unit_price < 0
                                  ? 'border-red-300 bg-red-50/50 focus:border-red-500'
                                  : (item.field_confidences?.unit_price ?? 100) < 60
                                    ? 'border-amber-300 bg-amber-50/50 focus:border-amber-500'
                                    : 'border-gray-200 focus:border-sky-500 bg-white'
                              }`}
                            />
                          </div>

                          <div className="2xl:w-24">
                            <label className="block text-[10px] text-[#4B5565] mb-0.5 2xl:hidden">Amount (₹)</label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="Amt"
                              aria-label={`Row ${actualIdx + 1} Amount`}
                              value={item.quantity === null || item.unit_price === null ? (item.total > 0 ? item.total : '') : (item.total ?? 0)}
                              onChange={e => handleCellEdit(actualIdx, 'total', e.target.value)}
                              className={`w-full px-2 py-1.5 rounded-lg border text-xs text-right font-mono font-semibold tabular-nums ${
                                item.quantity === null || item.unit_price === null
                                  ? 'border-red-300 bg-red-50/50 focus:border-red-500 text-red-700'
                                  : 'border-gray-200 focus:border-sky-500 bg-white text-gray-900'
                              }`}
                            />
                          </div>

                          <div className="flex items-end justify-end 2xl:items-center">
                            <button
                              type="button"
                              onClick={() => deleteRow(actualIdx)}
                              className="text-[#4B5565] hover:text-red-600 transition p-1.5 rounded-lg hover:bg-red-50"
                              title="Exclude item"
                              aria-label={`Delete Row ${actualIdx + 1}`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>

                      {/* Level 2: Secondary Row — Description, HSN, Disc %, Tax %, Source OCR trace & Inline Master Matching */}
                      <div className="pl-0 sm:pl-9 space-y-2" onClick={e => e.stopPropagation()}>
                        <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-center">
                          <div className="col-span-2 sm:col-span-6">
                            <input
                              type="text"
                              value={item.description || ''}
                              onChange={e => handleCellEdit(actualIdx, 'description', e.target.value)}
                              placeholder="Description / Specs"
                              aria-label={`Row ${actualIdx + 1} Description`}
                              className="w-full px-2 py-1 rounded-lg border border-gray-200 focus:border-sky-500 bg-gray-50/60 focus:bg-white text-[11px] text-gray-700"
                            />
                          </div>
                          <div className="col-span-2 sm:col-span-2">
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-[#4B5565] shrink-0">HSN</span>
                              <input
                                type="text"
                                value={item.hsn_code || ''}
                                onChange={e => handleCellEdit(actualIdx, 'hsn_code', e.target.value)}
                                placeholder="HSN"
                                aria-label={`Row ${actualIdx + 1} HSN`}
                                className="w-full px-1.5 py-1 rounded-lg border border-gray-200 focus:border-sky-500 bg-white text-[11px] text-center font-mono"
                              />
                            </div>
                          </div>
                          <div className="col-span-1 sm:col-span-2">
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-[#4B5565] shrink-0">Disc%</span>
                              <input
                                type="number"
                                step="0.5"
                                min="0"
                                max="100"
                                value={item.discount || 0}
                                onChange={e => handleCellEdit(actualIdx, 'discount', e.target.value)}
                                aria-label={`Row ${actualIdx + 1} Discount %`}
                                className="w-full px-1.5 py-1 rounded-lg border border-gray-200 focus:border-sky-500 bg-white text-[11px] text-right font-mono tabular-nums"
                              />
                            </div>
                          </div>
                          <div className="col-span-1 sm:col-span-2">
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-[#4B5565] shrink-0">Tax%</span>
                              <input
                                type="number"
                                step="0.5"
                                min="0"
                                max="100"
                                value={item.tax_rate ?? 0}
                                onChange={e => handleCellEdit(actualIdx, 'tax_rate', e.target.value)}
                                aria-label={`Row ${actualIdx + 1} Tax %`}
                                className="w-full px-1.5 py-1 rounded-lg border border-gray-200 focus:border-sky-500 bg-white text-[11px] text-right font-mono tabular-nums"
                              />
                            </div>
                          </div>
                        </div>

                        {/* Individual Component Image URL & Preview */}
                        <div className="flex items-center gap-2">
                          <div className="flex-1">
                            <input
                              type="url"
                              value={item.image_url || ''}
                              onChange={e => handleCellEdit(actualIdx, 'image_url', e.target.value)}
                              placeholder="Component Image URL (https://...)"
                              aria-label={`Row ${actualIdx + 1} Image URL`}
                              className={`w-full px-2 py-1 rounded-lg border text-[11px] ${
                                item.image_url && item.image_url.trim() && !/^https?:\/\/[^/\s]+/i.test(item.image_url.trim()) && !item.image_url.trim().startsWith('/api/storage/files/')
                                  ? 'border-red-300 bg-red-50 text-red-700'
                                  : 'border-gray-200 focus:border-sky-500 bg-gray-50/60 focus:bg-white text-gray-700'
                              }`}
                            />
                          </div>
                          {item.image_url && item.image_url.trim() && (
                            <button
                              type="button"
                              onClick={() => handleCellEdit(actualIdx, 'image_url', '')}
                              title="Remove image URL"
                              className="px-2 py-1 rounded-lg border border-gray-200 hover:bg-rose-50 text-[10px] font-semibold text-[#4B5565] hover:text-rose-700"
                            >
                              Clear
                            </button>
                          )}
                          <div className="w-8 h-8 rounded-lg border border-gray-200 bg-gray-50 flex items-center justify-center overflow-hidden shrink-0">
                            {item.image_url && (/^https?:\/\/[^/\s]+/i.test(item.image_url.trim()) || item.image_url.trim().startsWith('/api/storage/files/')) ? (
                              <img
                                src={item.image_url.trim()}
                                alt={item.item_name || 'Preview'}
                                className="w-full h-full object-cover"
                                onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                              />
                            ) : (
                              <span className="text-[9px] text-[#4B5565]">Img</span>
                            )}
                          </div>
                        </div>

                        {/* Inline Master Matching Panel — Item Name stays visible right above */}
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-2 rounded-xl bg-gray-50 border border-gray-200/80">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="text-[10px] font-semibold text-[#4B5565]">Catalog Match:</span>
                            {(item.status || '').includes('✓ VERIFIED EXISTING') ? (
                              <span className="bg-emerald-50 text-emerald-700 text-[10px] px-2 py-0.5 rounded-full font-semibold border border-emerald-200 inline-flex items-center gap-1">
                                <Check className="w-2.5 h-2.5" /> Existing ({item.old_stock} &rarr; {item.new_stock})
                              </span>
                            ) : (item.status || '').includes('POSSIBLE MATCH') && !item.accepted_as_new ? (
                              <>
                                <span className="bg-amber-50 text-amber-800 text-[10px] px-2 py-0.5 rounded-full font-semibold border border-amber-200">
                                  Possible Match ({item.possible_match?.similarity}%) — {item.possible_match?.name}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated = [...lineItems];
                                    const matchedComp = availableComponents.find(c => c.id === item.possible_match?.id);
                                    updated[actualIdx] = {
                                      ...updated[actualIdx],
                                      matched_component_id: item.possible_match?.id || null,
                                      image_url: updated[actualIdx].image_url || matchedComp?.image_url || '',
                                      description: updated[actualIdx].description || matchedComp?.description || '',
                                      item_name: item.possible_match!.name,
                                      status: '✓ VERIFIED EXISTING',
                                      is_existing: true,
                                      is_new: false,
                                      possible_match: null
                                    };
                                    setLineItems(updated);
                                    setTimeout(handleVerify, 100);
                                  }}
                                  className="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-semibold rounded"
                                >
                                  Link Catalog
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated = [...lineItems];
                                    updated[actualIdx] = {
                                      ...updated[actualIdx],
                                      accepted_as_new: true,
                                      status: '✓ VERIFIED NEW'
                                    };
                                    setLineItems(updated);
                                  }}
                                  className="px-2 py-0.5 bg-gray-600 hover:bg-gray-700 text-white text-[10px] font-semibold rounded"
                                >
                                  Keep Description
                                </button>
                              </>
                            ) : (
                              <span className="bg-sky-50 text-sky-700 text-[10px] px-2 py-0.5 rounded-full font-semibold border border-sky-200">
                                + New Component
                              </span>
                            )}
                          </div>

                          {availableComponents.length > 0 && (
                            <div className="sm:w-60 shrink-0">
                              <select
                                aria-label={`Row ${actualIdx + 1} Match existing component`}
                                value={item.matched_component_id || ''}
                                onChange={e => {
                                  const selectedId = e.target.value;
                                  const updated = [...lineItems];
                                  if (!selectedId) {
                                    updated[actualIdx] = {
                                      ...updated[actualIdx],
                                      matched_component_id: null,
                                      is_existing: false,
                                      is_new: true,
                                      old_stock: 0,
                                      new_stock: Math.round(updated[actualIdx].quantity || 0),
                                      status: (updated[actualIdx].quantity && updated[actualIdx].unit_price !== null) ? '✓ VERIFIED NEW' : updated[actualIdx].status,
                                    };
                                  } else {
                                    const comp = availableComponents.find(c => c.id === selectedId);
                                    if (comp) {
                                      updated[actualIdx] = {
                                        ...updated[actualIdx],
                                        matched_component_id: comp.id,
                                        item_name: comp.name,
                                        image_url: updated[actualIdx].image_url || comp.image_url || '',
                                        description: updated[actualIdx].description || comp.description || '',
                                        is_existing: true,
                                        is_new: false,
                                        possible_match: null,
                                        old_stock: comp.total_stock,
                                        new_stock: comp.total_stock + Math.round(updated[actualIdx].quantity || 0),
                                        status: '✓ VERIFIED EXISTING',
                                      };
                                    }
                                  }
                                  setLineItems(updated);
                                }}
                                className="w-full px-2 py-1 rounded-lg border border-gray-200 bg-white text-[11px] text-gray-700"
                              >
                                <option value="">+ Create as New Component</option>
                                {availableComponents.map(c => (
                                  <option key={c.id} value={c.id}>
                                    {c.name} (Stock: {c.available_stock})
                                  </option>
                                ))}
                              </select>
                            </div>
                          )}
                        </div>

                        {/* Source OCR & Validation Messages */}
                        {(item.original_item_name || (item as any).manually_corrected || (item.errors && item.errors.length > 0) || (item.warnings && item.warnings.length > 0) || (!item.category || item.category === 'Select Category')) && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] px-0.5">
                            {item.original_item_name && (
                              <span className="text-[#4B5565] font-mono break-all">
                                <span className="font-sans font-medium">Source:</span> {item.original_item_name}
                                {(item as any).source_page ? ` (p.${(item as any).source_page} row ${(item as any).source_row_index ?? '-'})` : ''}
                              </span>
                            )}
                            {(item as any).manually_corrected && (
                              <span className="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200 font-semibold">
                                Manually Corrected
                              </span>
                            )}
                            {(!item.category || item.category === 'Select Category') && (
                              <span className="text-amber-700 font-semibold inline-flex items-center gap-0.5">
                                <AlertTriangle className="w-2.5 h-2.5 shrink-0" /> Category required
                              </span>
                            )}
                            {item.errors && item.errors.length > 0 && (
                              <span className="text-red-600 font-semibold">{item.errors.join('; ')}</span>
                            )}
                            {item.warnings && item.warnings.length > 0 && (
                              <span className="text-amber-600 font-medium">{item.warnings.join(', ')}</span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}

                {filteredLineItems.length === 0 && (
                  <div className="px-4 py-8 text-center text-xs text-[#4B5565]">
                    {lineItems.length === 0 ? "No line items extracted. Click '+ Add Item' above." : "No matching items found for search query."}
                  </div>
                )}
              </div>

              {/* Table Selection Status Bar */}
              <div className="p-3 bg-gray-50/80 border-t border-gray-200 flex flex-col sm:flex-row sm:items-center justify-between text-xs gap-2">
                <div className="flex items-center gap-3">
                  <span className="text-gray-600 font-medium">
                    <strong className="text-gray-900">{lineItems.filter(r => r.selected).length}</strong> of {lineItems.length} items selected for inventory write
                  </span>
                  <span className="text-gray-300">|</span>
                  <span className="text-[#4B5565] font-mono">
                    Selected Subtotal: <strong className="text-gray-900">₹{selectedItemsTaxableAmount.toFixed(2)}</strong>
                  </span>
                </div>
                <button
                  onClick={handleVerify}
                  disabled={isVerifying}
                  className="px-3.5 py-1.5 border border-gray-300 hover:bg-white bg-white text-gray-700 font-bold rounded-xl shadow-xs transition flex items-center gap-1.5 self-start sm:self-auto"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${isVerifying ? 'animate-spin text-sky-600' : ''}`} />
                  Re-Verify Against Catalog
                </button>
              </div>

              {/* Integrated Compact Tax Breakdown & Financial Totals Summary */}
              <div className="border-t border-gray-200 bg-gray-50/50 p-4 sm:p-5 space-y-3.5">
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 p-3 bg-white rounded-xl border border-gray-200 text-[11px]">
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Pages</span><span className="font-mono font-semibold text-gray-800 tabular-nums">{liveCoverage.pages_processed}/{liveCoverage.total_pages}</span></div>
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Source Rows</span><span className="font-mono font-semibold text-gray-800 tabular-nums">{liveCoverage.detected_table_rows}</span></div>
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Valid Items</span><span className="font-mono font-semibold text-emerald-700 tabular-nums">{liveCoverage.valid_items}</span></div>
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Unresolved</span><span className="font-mono font-semibold text-amber-700 tabular-nums">{liveCoverage.unresolved_rows}</span></div>
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Excluded</span><span className="font-mono font-semibold text-gray-600 tabular-nums">{liveCoverage.excluded_non_item_rows}</span></div>
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Missing</span><span className="font-mono font-semibold text-red-700 tabular-nums">{liveCoverage.missing_or_unaccounted_rows}</span></div>
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Serial Gaps</span><span className="font-mono font-semibold text-amber-700 tabular-nums">{liveCoverage.serial_gaps.length}</span></div>
                  <div><span className="text-[#4B5565] block text-[10px] font-medium">Status</span><span className={`font-semibold ${isReconciled ? 'text-emerald-700' : 'text-amber-700'}`}>{isReconciled ? 'Reconciled' : 'Review'}</span></div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-200/60 pb-2.5">
                  <div className="flex items-center gap-2">
                    <DollarSign className="w-4 h-4 text-emerald-600" />
                    <h4 className="text-xs font-semibold uppercase tracking-wider text-gray-800">
                      Tax Breakdown &amp; Financial Totals Summary
                    </h4>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {extractionStatus === 'completed' && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200">
                        Extraction Complete
                      </span>
                    )}
                    {(hasUnresolvedItems || extractionStatus === 'completed_no_items' || extractionStatus === 'failed') && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-300">
                        Needs Review
                      </span>
                    )}
                    {(hasTotalMismatch || hasGstMismatch || hasTaxableMismatch) && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-orange-50 text-orange-800 border border-orange-300">
                        Financial Mismatch
                      </span>
                    )}
                    {hasCriticalErrors && (
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-red-50 text-red-700 border border-red-300">
                        Import Blocked
                      </span>
                    )}
                    <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full border flex items-center gap-1 ${
                      isReconciled
                        ? 'bg-emerald-50 text-emerald-700 border-emerald-300'
                        : 'bg-amber-50 text-amber-800 border-amber-300'
                    }`}>
                      {isReconciled ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-600" />
                          <span>Reconciled</span>
                        </>
                      ) : hasUnresolvedItems ? (
                        <>
                          <AlertCircle className="w-3 h-3 text-amber-600" />
                          <span>Unresolved Items — Review Required</span>
                        </>
                      ) : printedGrandTotal <= 0 ? (
                        <>
                          <AlertCircle className="w-3 h-3 text-amber-600" />
                          <span>Printed Total Not Extracted</span>
                        </>
                      ) : (
                        <>
                          <AlertCircle className="w-3 h-3 text-amber-600" />
                          <span>Difference: ₹{reconciliationDifference.toFixed(2)}</span>
                        </>
                      )}
                    </span>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 text-xs">
                  {/* Card A: Taxable Base */}
                  <div className="bg-white p-3.5 rounded-2xl border border-gray-200 shadow-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="text-[10px] font-bold text-[#4B5565] uppercase">
                        Taxable Amount (₹)
                      </label>
                      <span className="text-[10px] text-[#4B5565] font-mono">
                        {lineItems.filter(r => r.selected).length}/{lineItems.length} items
                      </span>
                    </div>
                    <div className="flex items-baseline justify-between pt-1">
                      <span className="text-xs text-gray-600 font-medium">Calculated:</span>
                      <span className="text-base font-semibold font-mono text-gray-900">
                        ₹{calculatedTaxableAmount.toFixed(2)}
                      </span>
                    </div>
                    {printedTaxableAmount !== null && printedTaxableAmount > 0 && (
                      <div className="pt-1 border-t border-gray-100 flex items-center justify-between text-[11px]">
                        <span className="text-[#4B5565]">Printed:</span>
                        <span className="font-mono font-semibold text-gray-700">₹{printedTaxableAmount.toFixed(2)}</span>
                      </div>
                    )}
                    {hasTaxableMismatch && (
                      <div className="p-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[10px] font-semibold text-amber-800 flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3 text-amber-600 shrink-0" />
                        <span>Taxable Diff: ₹{taxableDifference.toFixed(2)}</span>
                      </div>
                    )}
                  </div>

                  {/* Card B: Applicable GST Mode & Rates */}
                  <div className="bg-white p-3.5 rounded-2xl border border-gray-200 shadow-xs space-y-2 lg:col-span-2">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <span className="text-[10px] font-bold text-[#4B5565] uppercase">Applicable GST</span>
                      <div className="inline-flex rounded-lg border border-gray-200 p-0.5 bg-gray-50 text-[10px] font-bold">
                        <button
                          type="button"
                          onClick={() => setTaxMode('intra')}
                          className={`px-2 py-0.5 rounded-md transition ${taxMode === 'intra' ? 'bg-sky-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900'}`}
                        >
                          Intra-State (CGST + SGST)
                        </button>
                        <button
                          type="button"
                          onClick={() => setTaxMode('inter')}
                          className={`px-2 py-0.5 rounded-md transition ${taxMode === 'inter' ? 'bg-sky-600 text-white shadow-xs' : 'text-gray-600 hover:text-gray-900'}`}
                        >
                          Inter-State (IGST)
                        </button>
                        {taxMode === 'mixed' && (
                          <button
                            type="button"
                            onClick={() => setTaxMode('mixed')}
                            className="px-2 py-0.5 rounded-md bg-purple-600 text-white shadow-xs"
                          >
                            Mixed
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2 pt-1">
                      {taxMode !== 'inter' && (
                        <>
                          <div className="bg-gray-50/70 p-2 rounded-xl border border-gray-100 flex items-center justify-between">
                            <div>
                              <span className="text-[10px] font-bold text-[#4B5565] block">CGST</span>
                              <div className="flex items-center gap-0.5 mt-0.5">
                                <input
                                  type="number"
                                  step="0.5"
                                  min="0"
                                  max="50"
                                  value={cgstRate}
                                  onChange={e => handleRateChange('cgst_rate', e.target.value)}
                                  className="w-10 px-1 py-0.5 border border-gray-300 rounded text-right font-mono text-[10px] bg-white font-bold"
                                />
                                <span className="text-[10px] text-[#4B5565] font-bold">%</span>
                              </div>
                            </div>
                            <span className="font-mono font-semibold text-gray-900 text-xs">
                              ₹{calculatedCgst.toFixed(2)}
                            </span>
                          </div>

                          <div className="bg-gray-50/70 p-2 rounded-xl border border-gray-100 flex items-center justify-between">
                            <div>
                              <span className="text-[10px] font-bold text-[#4B5565] block">SGST</span>
                              <div className="flex items-center gap-0.5 mt-0.5">
                                <input
                                  type="number"
                                  step="0.5"
                                  min="0"
                                  max="50"
                                  value={sgstRate}
                                  onChange={e => handleRateChange('sgst_rate', e.target.value)}
                                  className="w-10 px-1 py-0.5 border border-gray-300 rounded text-right font-mono text-[10px] bg-white font-bold"
                                />
                                <span className="text-[10px] text-[#4B5565] font-bold">%</span>
                              </div>
                            </div>
                            <span className="font-mono font-semibold text-gray-900 text-xs">
                              ₹{calculatedSgst.toFixed(2)}
                            </span>
                          </div>
                        </>
                      )}

                      {taxMode !== 'intra' && (
                        <div className="bg-gray-50/70 p-2 rounded-xl border border-gray-100 flex items-center justify-between col-span-2">
                          <div>
                            <span className="text-[10px] font-bold text-[#4B5565] block">IGST (Inter-State)</span>
                            <div className="flex items-center gap-0.5 mt-0.5">
                              <input
                                type="number"
                                step="0.5"
                                min="0"
                                max="50"
                                value={igstRate}
                                onChange={e => handleRateChange('igst_rate', e.target.value)}
                                className="w-12 px-1 py-0.5 border border-gray-300 rounded text-right font-mono text-[10px] bg-white font-bold"
                              />
                              <span className="text-[10px] text-[#4B5565] font-bold">%</span>
                            </div>
                          </div>
                          <span className="font-mono font-semibold text-gray-900 text-xs">
                            ₹{calculatedIgst.toFixed(2)}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex items-center justify-between text-[11px] pt-1 border-t border-gray-100">
                      <span className="text-[#4B5565] font-medium">Calculated GST:</span>
                      <span className="font-mono font-semibold text-gray-900">₹{calculatedTotalGst.toFixed(2)}</span>
                    </div>

                    {printedTotalGst !== null && printedTotalGst > 0 && hasGstMismatch && (
                      <div className="text-[10px] font-semibold text-amber-700 bg-amber-50 px-2 py-1 rounded-lg border border-amber-200 flex justify-between items-center">
                        <span>Printed GST: ₹{printedTotalGst.toFixed(2)}</span>
                        <span>Diff: ₹{gstDifference.toFixed(2)}</span>
                      </div>
                    )}
                  </div>

                  {/* Card C: Charges & Adjustments (Freight, Packing, Discount & Round-off) */}
                  <div className="bg-white p-3.5 rounded-2xl border border-gray-200 shadow-xs space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-bold text-[#4B5565] uppercase">Charges &amp; Adjustments</span>
                      <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                        {metadata.tax_inclusive ? 'Tax-Inclusive' : calculatedTotalGst > 0 ? 'Tax-Exclusive' : 'No Tax (0%)'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <label className="text-[10px] text-[#4B5565] block mb-0.5">Freight (₹)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={metadata.freight_charges || 0}
                          onChange={e => handleMetadataChange('freight_charges', e.target.value)}
                          className="w-full px-2 py-1 border border-gray-300 rounded-lg font-mono text-right text-xs bg-white"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-[#4B5565] block mb-0.5">Packing (₹)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={metadata.packing_charges || 0}
                          onChange={e => handleMetadataChange('packing_charges', e.target.value)}
                          className="w-full px-2 py-1 border border-gray-300 rounded-lg font-mono text-right text-xs bg-white"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-[#4B5565] block mb-0.5">Addl Discount (₹)</label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          value={metadata.discount || 0}
                          onChange={e => handleMetadataChange('discount', e.target.value)}
                          className="w-full px-2 py-1 border border-gray-300 rounded-lg font-mono text-right text-xs bg-white"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] text-[#4B5565] block mb-0.5">Round-off (₹)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={metadata.round_off || 0}
                          onChange={e => handleMetadataChange('round_off', e.target.value)}
                          className="w-full px-2 py-1 border border-gray-300 rounded-lg font-mono text-right text-xs bg-white"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Totals Comparison Bar */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3 bg-white rounded-2xl border border-gray-200">
                  <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                    <div>
                      <span className="text-[10px] font-bold text-[#4B5565] uppercase block">Printed Grand Total</span>
                      <div className="flex items-center gap-1">
                        <span className="font-mono font-bold text-[#4B5565] text-sm">₹</span>
                        <input
                          type="number"
                          step="0.01"
                          value={metadata.grand_total || 0}
                          onChange={e => handleMetadataChange('grand_total', e.target.value)}
                          className="w-28 px-1.5 py-0.5 font-mono font-semibold text-sky-800 text-sm border border-transparent hover:border-gray-300 focus:border-sky-500 rounded bg-transparent"
                        />
                      </div>
                    </div>
                    <div className="hidden sm:block h-8 w-px bg-gray-200" />
                    <div>
                      <span className="text-[10px] font-bold text-[#4B5565] uppercase block">Calculated Total</span>
                      <span className="font-mono font-semibold text-gray-900 text-sm">
                        ₹{calculatedGrandTotal.toFixed(2)}
                      </span>
                    </div>
                    <div className="hidden sm:block h-8 w-px bg-gray-200" />
                    <div>
                      <span className="text-[10px] font-bold text-[#4B5565] uppercase block">Reconciliation</span>
                      <span className={`font-mono font-bold text-xs ${isReconciled ? 'text-emerald-700' : 'text-amber-700'}`}>
                        {isReconciled
                          ? 'Exact Match (₹0.00)'
                          : hasUnresolvedItems
                            ? 'Unresolved Rows'
                            : printedGrandTotal <= 0
                              ? 'Printed Total Missing'
                              : `Difference: ₹${reconciliationDifference.toFixed(2)}`}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Excluded Non-Component Lines (Delivery, Courier, Freight) */}
            {excludedItems.length > 0 && (
              <div className="bg-gray-50 rounded-2xl border border-gray-200 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-gray-800 text-xs">Excluded Overhead &amp; Expense Lines</h4>
                  <span className="text-[11px] text-[#4B5565]">{excludedItems.length} lines</span>
                </div>
                <div className="space-y-1.5">
                  {excludedItems.map((item: any, idx) => (
                    <div key={item.id || `excl-${idx}`} className="flex items-center justify-between p-2.5 bg-white rounded-xl border border-gray-100 text-xs">
                      <div className="min-w-0 pr-2">
                        <span className="font-bold text-gray-800">{item.item_name || item.original_text || 'Excluded Row'}</span>
                        {item.exclusion_reason && (
                          <span className="ml-2 text-[11px] text-[#4B5565]">({item.exclusion_reason})</span>
                        )}
                        {typeof item.total === 'number' && (
                          <span className="ml-2 font-mono text-[#4B5565]">₹{item.total.toFixed(2)}</span>
                        )}
                      </div>
                      {typeof item.total === 'number' && (
                        <button
                          onClick={() => restoreExcludedItem(idx)}
                          className="px-2.5 py-1 bg-sky-50 hover:bg-sky-100 text-sky-700 text-[10px] font-bold rounded-lg transition shrink-0"
                        >
                          Restore as Line Item
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Total Mismatch Warning Alert Banner */}
            {hasTotalMismatch && (
              <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 flex items-start gap-3 shadow-xs">
                <AlertCircle className="w-5 h-5 text-amber-600 mt-0.5 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h5 className="font-semibold text-amber-950 text-sm flex items-center gap-1.5">
                      Financial Reconciliation Discrepancy Detected
                    </h5>
                    <span className="font-mono text-xs font-bold text-amber-800 bg-amber-100 px-2.5 py-0.5 rounded-full border border-amber-200">
                      Discrepancy: ₹{reconciliationDifference.toFixed(2)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-2.5 p-3 bg-white/80 rounded-xl border border-amber-100 text-xs font-mono">
                    <div>
                      <span className="text-[10px] text-[#4B5565] font-sans uppercase font-bold block">Printed on Invoice</span>
                      <span className="font-semibold text-gray-900 text-sm">₹{printedGrandTotal.toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#4B5565] font-sans uppercase font-bold block">Calculated (Items + Tax)</span>
                      <span className="font-semibold text-sky-700 text-sm">₹{calculatedGrandTotal.toFixed(2)}</span>
                    </div>
                    <div>
                      <span className="text-[10px] text-[#4B5565] font-sans uppercase font-bold block">Difference</span>
                      <span className="font-semibold text-amber-700 text-sm">₹{reconciliationDifference.toFixed(2)}</span>
                    </div>
                  </div>
                  <label className="mt-2.5 inline-flex items-center gap-2 text-xs font-bold text-amber-950 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={acknowledgeMismatch}
                      onChange={(e) => setAcknowledgeMismatch(e.target.checked)}
                      className="rounded text-amber-600 focus:ring-amber-500 w-4 h-4"
                    />
                    <span>I acknowledge the difference of ₹{reconciliationDifference.toFixed(2)} between the printed invoice total and calculated line items.</span>
                  </label>
                  {acknowledgeMismatch && (
                    <div className="mt-2.5">
                      <label className="block text-[11px] font-bold text-amber-950 mb-1">
                        Override Reason (Required for Audit Log)
                      </label>
                      <input
                        type="text"
                        value={discrepancyReason}
                        onChange={(e) => setDiscrepancyReason(e.target.value)}
                        placeholder="e.g., Freight/packaging included in printed total, supplier rounding adjustment..."
                        className="w-full px-3 py-1.5 text-xs rounded-xl border border-amber-300 bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Bottom Actions Bar */}
            <div className="flex items-center justify-between bg-white p-4 rounded-2xl border border-gray-200">
              <button
                onClick={resetWizard}
                className="text-xs font-semibold text-[#4B5565] hover:text-gray-900 px-3 py-2"
              >
                Clear &amp; Start Over
              </button>

              <button
                onClick={() => setStep(4)}
                disabled={hasCriticalErrors || lineItems.filter(r => r.selected).length === 0 || (totalMismatch && (!acknowledgeMismatch || !discrepancyReason.trim()))}
                className="px-6 py-2.5 bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white font-bold text-xs rounded-xl shadow-md transition-colors flex items-center gap-2"
              >
                Proceed to Confirmation
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* ========================================================================= */}
      {/* STEP 4: Confirmation Checklist & Metrics Modal */}
      {/* ========================================================================= */}
      {step === 4 && (
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="bg-white rounded-2xl border border-gray-200 p-6 sm:p-8 shadow-md space-y-6">
            <div className="border-b border-gray-100 pb-4">
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 text-emerald-700 text-xs font-bold mb-2">
                <CheckCircle2 className="w-3.5 h-3.5" /> Verification Checklist
              </div>
              <h3 className="text-xl font-semibold text-gray-900">
                Final Review &amp; Inventory Write Confirmation
              </h3>
              <p className="text-xs text-[#4B5565] mt-1">
                Please verify each check below to commit this purchase bill atomically to the database register.
              </p>
            </div>

            {/* Summary Cards Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Invoice #</span>
                <p className="text-sm font-semibold text-gray-900 font-mono mt-0.5 truncate">{metadata.invoice_number}</p>
              </div>
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Supplier</span>
                <p className="text-sm font-semibold text-gray-900 truncate mt-0.5">{metadata.supplier_name}</p>
              </div>
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Distinct Components</span>
                <p className="text-sm font-semibold text-gray-900 font-mono tabular-nums mt-0.5">
                  {lineItems.filter(r => r.selected).length} items
                </p>
              </div>
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Total Stock Units</span>
                <p className="text-sm font-semibold text-emerald-700 font-mono tabular-nums mt-0.5">
                  +{lineItems.filter(r => r.selected).reduce((acc, r) => acc + Number(r.quantity || 0), 0)} units
                </p>
              </div>
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Item Subtotal</span>
                <p className="text-sm font-semibold text-gray-900 font-mono tabular-nums mt-0.5">₹{calculatedTaxableAmount.toFixed(2)}</p>
              </div>
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Discount</span>
                <p className="text-sm font-semibold text-gray-900 font-mono tabular-nums mt-0.5">₹{(metadata.discount || 0).toFixed(2)}</p>
              </div>
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Tax / GST</span>
                <p className="text-sm font-semibold text-gray-900 font-mono tabular-nums mt-0.5">₹{calculatedTotalGst.toFixed(2)}</p>
              </div>
              <div className="bg-gray-50 p-3 rounded-xl border border-gray-200">
                <span className="text-[11px] text-[#4B5565] font-medium">Other Charges &amp; Grand Total</span>
                <p className="text-sm font-semibold text-sky-700 font-mono tabular-nums mt-0.5">
                  ₹{calculatedGrandTotal.toFixed(2)}
                  {(metadata.other_charges || 0) !== 0 && (
                    <span className="text-[10px] text-[#4B5565] font-normal ml-1">(incl. ₹{(metadata.other_charges || 0).toFixed(2)})</span>
                  )}
                </p>
              </div>
            </div>

            {/* Verification Checklist */}
            <div className="space-y-3">
              <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-gray-200 hover:bg-gray-50 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={checklist.details}
                  onChange={() => setChecklist(prev => ({ ...prev, details: !prev.details }))}
                  className="mt-0.5 rounded border-gray-300 text-sky-600 focus:ring-sky-500 w-4 h-4"
                />
                <div>
                  <span className="text-xs font-bold text-gray-900">1. Verified Supplier Details &amp; GSTIN</span>
                  <p className="text-[11px] text-[#4B5565]">Supplier name, GSTIN code, invoice number, and dates accurately match the bill.</p>
                </div>
              </label>

              <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-gray-200 hover:bg-gray-50 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={checklist.components}
                  onChange={() => setChecklist(prev => ({ ...prev, components: !prev.components }))}
                  className="mt-0.5 rounded border-gray-300 text-sky-600 focus:ring-sky-500 w-4 h-4"
                />
                <div>
                  <span className="text-xs font-bold text-gray-900">2. Verified Item Names &amp; HSN Codes</span>
                  <p className="text-[11px] text-[#4B5565]">All line items, quantities, and units map to intended hardware components.</p>
                </div>
              </label>

              <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-gray-200 hover:bg-gray-50 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={checklist.stock}
                  onChange={() => setChecklist(prev => ({ ...prev, stock: !prev.stock }))}
                  className="mt-0.5 rounded border-gray-300 text-sky-600 focus:ring-sky-500 w-4 h-4"
                />
                <div>
                  <span className="text-xs font-bold text-gray-900">3. Verified Stock Increments</span>
                  <p className="text-[11px] text-[#4B5565]">New inventory stock math (Existing Stock + Purchased Quantity = New Stock) is correct.</p>
                </div>
              </label>

              <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-gray-200 hover:bg-gray-50 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={checklist.total}
                  onChange={() => setChecklist(prev => ({ ...prev, total: !prev.total }))}
                  className="mt-0.5 rounded border-gray-300 text-sky-600 focus:ring-sky-500 w-4 h-4"
                />
                <div>
                  <span className="text-xs font-bold text-gray-900">4. Verified Financials &amp; GST Taxes</span>
                  <p className="text-[11px] text-[#4B5565]">Tax amounts (CGST, SGST, IGST) and grand total correspond to the supplier's charge.</p>
                </div>
              </label>

              {totalMismatch && (
                <label className="flex items-start gap-3 p-3.5 rounded-2xl border border-red-200 bg-red-50/50 hover:bg-red-50 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={acknowledgeMismatch}
                    onChange={() => setAcknowledgeMismatch(!acknowledgeMismatch)}
                    className="mt-0.5 rounded border-red-300 text-red-600 focus:ring-red-500 w-4 h-4"
                  />
                  <div>
                    <span className="text-xs font-bold text-red-950">Acknowledge Total Difference</span>
                    <p className="text-[11px] text-red-700">
                      I acknowledge the difference of ₹{reconciliationDifference.toFixed(2)} between the printed invoice total and calculated line items.
                    </p>
                  </div>
                </label>
              )}

              {lineItems.some(r => r.selected && (!r.category || !r.category.trim() || r.category === 'Select Category')) && (
                <div className="p-3.5 rounded-2xl border border-amber-300 bg-amber-50/70 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 shrink-0" />
                  <div>
                    <span className="text-xs font-bold text-amber-950">Category Assignment Required</span>
                    <p className="text-[11px] text-amber-800">
                      One or more selected components require a category selection before confirmation. Please click &quot;Back to Side-by-Side Editor&quot; to assign categories.
                    </p>
                  </div>
                </div>
              )}

              {confirmError && (
                <div className="p-3.5 rounded-2xl border border-red-300 bg-red-50 flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-red-600 mt-0.5 shrink-0" />
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-red-950">Confirmation Failed — Draft Preserved</span>
                    <p className="text-[11px] text-red-800 break-words mt-0.5">{confirmError}</p>
                  </div>
                </div>
              )}
            </div>

            {/* Buttons */}
            <div className="flex items-center justify-between pt-4 border-t border-gray-100">
              <button
                onClick={() => setStep(3)}
                className="px-4 py-2 text-xs font-bold text-gray-600 hover:bg-gray-100 rounded-xl transition"
              >
                &larr; Back to Side-by-Side Editor
              </button>

              <button
                onClick={handleConfirmPurchase}
                disabled={
                  isConfirming ||
                  hasCriticalErrors ||
                  !(checklist.details && checklist.components && checklist.stock && checklist.total) ||
                  (totalMismatch && (!acknowledgeMismatch || !discrepancyReason.trim())) ||
                  (metadata.is_duplicate && !allowDuplicateCommit) ||
                  lineItems.some(r => r.selected && (!r.category || !r.category.trim() || r.category === 'Select Category'))
                }
                className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-semibold text-xs rounded-xl shadow-md transition-colors flex items-center gap-2"
              >
                {isConfirming ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                Confirm &amp; Update Inventory Stock
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* STEP 5: Success Summary Screen */}
      {/* ========================================================================= */}
      {step === 5 && importSummary && (
        <div className="max-w-2xl mx-auto bg-white shadow-md border border-gray-200 rounded-2xl p-8 text-center space-y-6">
          <div className="w-16 h-16 bg-emerald-50 text-emerald-600 rounded-full flex items-center justify-center mx-auto shadow-xs">
            <CheckCircle2 className="w-10 h-10" />
          </div>

          <div>
            <h2 className="text-2xl font-semibold text-gray-900">
              Purchase Bill Ingested Successfully
            </h2>
            <p className="text-xs text-[#4B5565] mt-1">
              Invoice #{metadata.invoice_number} saved. Components inventory updated atomically with transaction consistency.
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-sky-50/60 p-4 rounded-2xl border border-sky-100">
              <span className="text-2xl font-semibold text-sky-600">{importSummary.imported || 0}</span>
              <p className="text-[10px] font-bold text-sky-900 uppercase tracking-wide mt-1">New Items Added</p>
            </div>
            <div className="bg-purple-50/60 p-4 rounded-2xl border border-purple-100">
              <span className="text-2xl font-semibold text-purple-600">{importSummary.updated || 0}</span>
              <p className="text-[10px] font-bold text-purple-900 uppercase tracking-wide mt-1">Existing Updated</p>
            </div>
            <div className="bg-emerald-50/60 p-4 rounded-2xl border border-emerald-100">
              <span className="text-2xl font-semibold text-emerald-600">+{importSummary.stock_units_added || 0}</span>
              <p className="text-[10px] font-bold text-emerald-900 uppercase tracking-wide mt-1">Units Added</p>
            </div>
            <div className="bg-gray-50 p-4 rounded-2xl border border-gray-100">
              <span className="text-2xl font-semibold text-gray-600 font-mono">₹{metadata.grand_total.toFixed(0)}</span>
              <p className="text-[10px] font-bold text-[#4B5565] uppercase tracking-wide mt-1">Total Amount</p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row justify-center gap-3 pt-4">
            <button
              onClick={() => navigate(user?.role === 'admin' ? '/admin/inventory' : '/faculty/inventory')}
              className="px-5 py-2.5 bg-sky-600 hover:bg-sky-700 text-white font-bold text-xs rounded-xl shadow-xs transition"
            >
              View Inventory Catalog
            </button>
            <button
              onClick={() => navigate(user?.role === 'admin' ? '/admin/purchases' : '/faculty/purchases')}
              className="px-5 py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold text-xs rounded-xl transition"
            >
              View Purchase Orders
            </button>
            <button
              onClick={resetWizard}
              className="px-5 py-2.5 bg-white border border-gray-300 hover:bg-gray-50 text-gray-700 font-bold text-xs rounded-xl transition"
            >
              Import Another Bill
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
