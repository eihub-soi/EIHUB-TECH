import { BorrowRequest } from "../types";

const EXCLUDED_REQUEST_STATUSES = new Set([
  "pending",
  "rejected",
  "cancelled",
  "canceled",
]);

const ISSUED_OR_RETURNED_STATUSES = new Set([
  "approved",
  "overdue",
  "partially-returned",
  "return-pending",
  "return-requested",
  "return_requested",
  "return-approved",
  "return-rejected",
  "returned",
]);

/**
 * Computes Outstanding Stock per component_id as well as total:
 *   Outstanding Stock = Total Issued Quantity - Total Accepted Returned Quantity
 *
 * - Counts actual component quantities (not request counts).
 * - Excludes pending, rejected, and cancelled requests/items.
 * - Accounts for partial and full returns without double-counting return_requests.
 */
export function calculateOutstandingStockBreakdown(requests: BorrowRequest[]): {
  totalOutstanding: number;
  byComponentId: Map<string, number>;
} {
  let totalIssued = 0;
  let totalAcceptedReturned = 0;
  const byComponentId = new Map<string, number>();

  const addCompOutstanding = (compId: string | undefined, qty: number) => {
    if (!compId || qty <= 0) return;
    byComponentId.set(compId, (byComponentId.get(compId) ?? 0) + qty);
  };

  for (const req of requests) {
    const reqStatus = String(req.status || "").toLowerCase();
    if (EXCLUDED_REQUEST_STATUSES.has(reqStatus)) {
      continue;
    }
    if (!ISSUED_OR_RETURNED_STATUSES.has(reqStatus)) {
      continue;
    }

    if (Array.isArray(req.items) && req.items.length > 0) {
      for (const item of req.items) {
        const itemStatus = String(item.status || reqStatus).toLowerCase();
        if (EXCLUDED_REQUEST_STATUSES.has(itemStatus)) {
          continue;
        }
        const issued = Math.max(0, Number(item.approved_qty ?? 0));
        if (issued <= 0) {
          continue;
        }
        const rawReturned = Math.max(0, Number(item.returned_qty ?? 0));
        const acceptedReturned =
          reqStatus === "returned" && rawReturned === 0
            ? issued
            : Math.min(issued, rawReturned);

        const outstanding = Math.max(0, issued - acceptedReturned);
        totalIssued += issued;
        totalAcceptedReturned += acceptedReturned;
        addCompOutstanding(item.component_id || req.component_id, outstanding);
      }
      continue;
    }

    const issued = Math.max(0, Number(req.total_approved_qty ?? req.quantity ?? 0));
    if (issued <= 0) {
      continue;
    }
    const rawReturned =
      reqStatus === "returned" || Boolean(req.returned_at)
        ? issued
        : Math.max(0, Number(req.total_returned_qty ?? 0));
    const acceptedReturned = Math.min(issued, rawReturned);
    const outstanding = Math.max(0, issued - acceptedReturned);

    totalIssued += issued;
    totalAcceptedReturned += acceptedReturned;
    addCompOutstanding(req.component_id, outstanding);
  }

  return {
    totalOutstanding: Math.max(0, totalIssued - totalAcceptedReturned),
    byComponentId,
  };
}

export function calculateOutstandingStock(requests: BorrowRequest[]): number {
  return calculateOutstandingStockBreakdown(requests).totalOutstanding;
}
