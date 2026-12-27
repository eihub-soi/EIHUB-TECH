export interface CorrectionEntry {
  field: string;
  item_name?: string;
  row_id?: string;
  original_value: unknown;
  corrected_value: unknown;
  corrected_by?: string;
  corrected_at?: string;
  source_mode?: "manual_verified" | "ocr";
}

export interface PurchaseLineItemState {
  id: string;
  serial_number?: number | null;
  item_name: string;
  original_item_name?: string;
  description?: string;
  category?: string;
  hsn_code?: string;
  quantity: number | null;
  unit: string;
  unit_price: number | null;
  discount?: number;
  tax_rate?: number;
  gst_amount?: number;
  total: number;
  selected: boolean;
  matched_component_id?: string | null;
  is_existing?: boolean;
  is_new?: boolean;
  possible_match?: { id: string; name: string; similarity: number } | null;
  needs_review?: boolean;
  manually_corrected?: boolean;
  manual_fields?: string[];
  correction_log?: CorrectionEntry[];
  ocr_conflict?: boolean;
  errors?: string[];
  warnings?: string[];
  status?: string;
  confidence_score?: number;
}

export interface PurchaseMetadataState {
  supplier_name?: string;
  supplier_gst?: string;
  contact_phone?: string;
  address?: string;
  invoice_number?: string;
  invoice_date?: string;
  due_date?: string;
  po_number?: string;
  tax_treatment?: string;
  tax_mode?: string;
  tax_inclusive?: boolean;
  has_discrepancy?: boolean;
  acknowledge_mismatch?: boolean;
  discrepancy_reason?: string;
  is_duplicate?: boolean;
  manual_fields?: string[];
  uncertain_fields?: string[];
}

export interface RerunDiffSummary {
  newlyDetected: number;
  preservedManual: number;
  conflicts: number;
  unchanged: number;
}

export type OverallValidationStatus =
  | "Ready for Confirmation"
  | "Review Required"
  | "Incomplete Information"
  | "Financial Mismatch"
  | "Processing Failed";

export interface PurchaseValidationSummary {
  total_pages_processed: number;
  total_table_rows_detected: number;
  total_extracted_items: number;
  valid_items: number;
  exact_catalog_matches: number;
  possible_matches: number;
  unmatched_items: number;
  missing_required_fields: string[];
  invalid_values: string[];
  duplicate_items: number;
  unresolved_items: number;
  financial_reconciliation_status: "reconciled" | "mismatch" | "missing_total" | "unresolved";
  overall_status: OverallValidationStatus;
}

const normName = (s: unknown) =>
  String(s || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");

/**
 * Reconciles a fresh full-document OCR extraction with existing Admin manual corrections.
 * - Preserves manually corrected metadata and line-item fields.
 * - Flags OCR conflicts without silently overwriting Admin corrections.
 * - Prevents duplicate line items and detects newly recovered rows.
 */
export function reconcileRerunOcrResults(
  existingMetadata: PurchaseMetadataState,
  existingItems: PurchaseLineItemState[],
  freshMetadata: PurchaseMetadataState,
  freshItems: PurchaseLineItemState[],
): {
  metadata: PurchaseMetadataState;
  lineItems: PurchaseLineItemState[];
  diff: RerunDiffSummary;
} {
  const manualMetaFields = new Set(existingMetadata.manual_fields || []);
  const mergedMeta: PurchaseMetadataState = { ...freshMetadata, manual_fields: Array.from(manualMetaFields) };
  for (const field of manualMetaFields) {
    const prevVal = (existingMetadata as any)[field];
    if (prevVal !== undefined && prevVal !== "") {
      (mergedMeta as any)[field] = prevVal;
    }
  }
  if (existingMetadata.acknowledge_mismatch) mergedMeta.acknowledge_mismatch = true;
  if (existingMetadata.discrepancy_reason) mergedMeta.discrepancy_reason = existingMetadata.discrepancy_reason;

  const matchedExistingIds = new Set<string>();
  const findExistingMatch = (fresh: PurchaseLineItemState): PurchaseLineItemState | undefined => {
    const byId = existingItems.find((e) => !matchedExistingIds.has(e.id) && e.id === fresh.id);
    if (byId) return byId;
    if (fresh.serial_number != null) {
      const bySerial = existingItems.find(
        (e) => !matchedExistingIds.has(e.id) && e.serial_number === fresh.serial_number,
      );
      if (bySerial) return bySerial;
    }
    const fn = normName(fresh.original_item_name || fresh.item_name);
    if (fn) {
      return existingItems.find(
        (e) =>
          !matchedExistingIds.has(e.id) &&
          (normName(e.original_item_name || e.item_name) === fn || normName(e.item_name) === normName(fresh.item_name)),
      );
    }
    return undefined;
  };

  const diff: RerunDiffSummary = {
    newlyDetected: 0,
    preservedManual: 0,
    conflicts: 0,
    unchanged: 0,
  };

  const mergedItems: PurchaseLineItemState[] = [];
  for (const fresh of freshItems) {
    const prev = findExistingMatch(fresh);
    if (!prev) {
      diff.newlyDetected++;
      mergedItems.push(fresh);
      continue;
    }
    matchedExistingIds.add(prev.id);

    const hasManual =
      Boolean(prev.manually_corrected) ||
      (Array.isArray(prev.correction_log) && prev.correction_log.length > 0) ||
      (Array.isArray(prev.manual_fields) && prev.manual_fields.length > 0);

    if (!hasManual) {
      diff.unchanged++;
      mergedItems.push({
        ...fresh,
        matched_component_id: prev.matched_component_id ?? fresh.matched_component_id,
        selected: prev.selected,
      });
      continue;
    }

    diff.preservedManual++;
    const manualFields = new Set(prev.manual_fields || []);
    for (const c of prev.correction_log || []) {
      if (c?.field) manualFields.add(c.field);
    }
    if (manualFields.size === 0) {
      // Fallback: preserve core editable fields if flagged manually_corrected without granular list
      ["item_name", "quantity", "unit", "unit_price", "discount", "tax_rate", "total", "category"].forEach((f) =>
        manualFields.add(f),
      );
    }

    const combinedWarnings = [...(fresh.warnings || [])];
    let hasConflict = false;
    const nextItem: PurchaseLineItemState = {
      ...fresh,
      id: prev.id,
      selected: prev.selected,
      manually_corrected: true,
      manual_fields: Array.from(manualFields),
      correction_log: prev.correction_log || [],
      matched_component_id: prev.matched_component_id ?? fresh.matched_component_id,
    };

    const compareFields: Array<keyof PurchaseLineItemState> = [
      "item_name",
      "quantity",
      "unit",
      "unit_price",
      "discount",
      "tax_rate",
      "total",
      "category",
      "hsn_code",
    ];
    for (const field of compareFields) {
      if (!manualFields.has(field)) continue;
      const manualVal = prev[field];
      const ocrVal = fresh[field];
      if (manualVal !== undefined && manualVal !== null && manualVal !== "") {
        (nextItem as any)[field] = manualVal;
        if (
          ocrVal !== undefined &&
          ocrVal !== null &&
          ocrVal !== "" &&
          String(ocrVal).trim().toLowerCase() !== String(manualVal).trim().toLowerCase()
        ) {
          hasConflict = true;
          combinedWarnings.push(
            `OCR conflict on ${field}: OCR read "${ocrVal}", preserved manual value "${manualVal}"`,
          );
        }
      }
    }

    if (hasConflict) {
      diff.conflicts++;
      nextItem.ocr_conflict = true;
      nextItem.needs_review = true;
    } else {
      nextItem.ocr_conflict = false;
      nextItem.needs_review = false;
    }
    nextItem.warnings = Array.from(new Set(combinedWarnings));
    mergedItems.push(nextItem);
  }

  // Keep any manually-added items that were not present in OCR
  for (const prev of existingItems) {
    if (!matchedExistingIds.has(prev.id) && (prev.manually_corrected || prev.id.startsWith("manual-"))) {
      diff.preservedManual++;
      mergedItems.push(prev);
    }
  }

  return { metadata: mergedMeta, lineItems: mergedItems, diff };
}

/**
 * Performs complete validation of invoice metadata, line items, catalog matches, and financial totals.
 */
export function validatePurchaseInvoiceState(
  metadata: PurchaseMetadataState,
  lineItems: PurchaseLineItemState[],
  options: {
    pagesProcessed?: number;
    tableRowsDetected?: number;
    extractionFailed?: boolean;
    hasFinancialMismatch?: boolean;
    printedGrandTotal?: number;
    calculatedGrandTotal?: number;
  } = {},
): PurchaseValidationSummary {
  const missingRequired: string[] = [];
  const invalidValues: string[] = [];

  if (!String(metadata.supplier_name || "").trim()) missingRequired.push("Supplier / Vendor Name");
  if (!String(metadata.invoice_number || "").trim()) missingRequired.push("Invoice Number");
  if (!String(metadata.invoice_date || "").trim()) missingRequired.push("Invoice Date");

  const selected = lineItems.filter((it) => it.selected);
  if (selected.length === 0) {
    missingRequired.push("At least one selected line item");
  }

  const seenNames = new Map<string, number>();
  let validItems = 0;
  let exactMatches = 0;
  let possibleMatches = 0;
  let unmatchedItems = 0;
  let unresolvedItems = 0;
  let duplicateItems = 0;

  for (let i = 0; i < lineItems.length; i++) {
    const it = lineItems[i];
    const rowLabel = `Row #${i + 1}${it.item_name ? ` (${it.item_name})` : ""}`;
    const cleanName = normName(it.item_name);

    if (cleanName) {
      const count = (seenNames.get(cleanName) || 0) + 1;
      seenNames.set(cleanName, count);
      if (count > 1 && it.selected) duplicateItems++;
    }

    if (it.matched_component_id || it.is_existing) exactMatches++;
    else if (it.possible_match) possibleMatches++;
    else unmatchedItems++;

    let rowInvalid = false;
    if (it.selected) {
      if (!cleanName) {
        missingRequired.push(`${rowLabel}: Item Name`);
        rowInvalid = true;
      }
      if (it.quantity === null || it.quantity === undefined || !Number.isFinite(Number(it.quantity)) || Number(it.quantity) <= 0) {
        invalidValues.push(`${rowLabel}: Quantity must be > 0`);
        rowInvalid = true;
      }
      if (!String(it.unit || "").trim()) {
        missingRequired.push(`${rowLabel}: Unit`);
        rowInvalid = true;
      }
      if (it.unit_price === null || it.unit_price === undefined || !Number.isFinite(Number(it.unit_price)) || Number(it.unit_price) < 0) {
        invalidValues.push(`${rowLabel}: Unit Price is required`);
        rowInvalid = true;
      }
      if (!Number.isFinite(Number(it.total)) || Number(it.total) < 0) {
        invalidValues.push(`${rowLabel}: Line Amount is invalid`);
        rowInvalid = true;
      }
    }

    if (it.needs_review || it.ocr_conflict || rowInvalid) {
      unresolvedItems++;
    } else if (it.selected) {
      validItems++;
    }
  }

  const printedTotal = Number(options.printedGrandTotal ?? 0);
  const financialStatus: PurchaseValidationSummary["financial_reconciliation_status"] =
    unresolvedItems > 0
      ? "unresolved"
      : options.hasFinancialMismatch
        ? "mismatch"
        : printedTotal <= 0
          ? "missing_total"
          : "reconciled";

  let overallStatus: OverallValidationStatus = "Ready for Confirmation";
  if (options.extractionFailed) {
    overallStatus = "Processing Failed";
  } else if (missingRequired.length > 0 || invalidValues.length > 0) {
    overallStatus = "Incomplete Information";
  } else if (options.hasFinancialMismatch && !metadata.acknowledge_mismatch) {
    overallStatus = "Financial Mismatch";
  } else if (unresolvedItems > 0 || possibleMatches > 0 || duplicateItems > 0) {
    overallStatus = "Review Required";
  }

  return {
    total_pages_processed: options.pagesProcessed ?? 1,
    total_table_rows_detected: options.tableRowsDetected ?? lineItems.length,
    total_extracted_items: lineItems.length,
    valid_items: validItems,
    exact_catalog_matches: exactMatches,
    possible_matches: possibleMatches,
    unmatched_items: unmatchedItems,
    missing_required_fields: missingRequired,
    invalid_values: invalidValues,
    duplicate_items: duplicateItems,
    unresolved_items: unresolvedItems,
    financial_reconciliation_status: financialStatus,
    overall_status: overallStatus,
  };
}
