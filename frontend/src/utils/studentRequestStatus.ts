import type { BorrowRequest } from "../types";

export type NormalizedStudentStatus =
  | "pending"
  | "approved"
  | "partially-returned"
  | "return-pending"
  | "returned"
  | "rejected"
  | "cancelled"
  | "overdue"
  | "return-rejected";

/**
 * Computes total requested, approved, returned, and remaining quantities
 * from request items when present, falling back to top-level request fields.
 */
export function getRequestQuantities(req: BorrowRequest): {
  requested: number;
  approved: number;
  returned: number;
  remaining: number;
} {
  const raw = String(req.status || "pending").toLowerCase().trim();
  const items = Array.isArray(req.items) ? req.items : [];
  if (items.length > 0) {
    const requested = items.reduce((sum, it) => sum + Number(it.requested_qty ?? 0), 0);
    const approved = items.reduce((sum, it) => sum + Number(it.approved_qty ?? 0), 0);
    const returned = items.reduce((sum, it) => sum + Number(it.returned_qty ?? 0), 0);
    const remaining = Math.max(0, approved - returned);
    return { requested, approved, returned, remaining };
  }

  const requested = Number(req.total_requested_qty ?? req.quantity ?? 0);
  const approved =
    req.total_approved_qty !== undefined
      ? Number(req.total_approved_qty)
      : ["pending", "rejected", "cancelled", "canceled"].includes(raw)
        ? 0
        : requested;
  const returned =
    req.total_returned_qty !== undefined
      ? Number(req.total_returned_qty)
      : raw === "returned"
        ? approved
        : 0;
  const remaining =
    req.total_outstanding_qty !== undefined
      ? Number(req.total_outstanding_qty)
      : Math.max(0, approved - returned);

  return { requested, approved, returned, remaining };
}

/**
 * Normalizes a student's request status using both backend status and
 * actual approved/returned quantities and pending return records.
 */
export function getNormalizedStudentRequestStatus(
  req: BorrowRequest,
): NormalizedStudentStatus {
  const raw = String(req.status || "pending").toLowerCase().trim();
  if (raw === "rejected") return "rejected";
  if (raw === "cancelled" || raw === "canceled") return "cancelled";
  if (raw === "returned") return "returned";

  const { approved, returned } = getRequestQuantities(req);
  const hasPendingReturn =
    raw === "return-pending" ||
    raw === "return-requested" ||
    raw === "return_requested" ||
    (Array.isArray(req.return_history) &&
      req.return_history.some(
        (ret) => String(ret.status || "").toLowerCase().trim() === "pending",
      ));

  if (approved > 0 && returned >= approved && !hasPendingReturn) {
    return "returned";
  }
  if (hasPendingReturn) {
    return "return-pending";
  }
  if (raw === "partially-returned" || (approved > 0 && returned > 0 && returned < approved)) {
    return "partially-returned";
  }
  if (raw === "return-approved") {
    return approved > 0 && returned < approved ? "partially-returned" : "returned";
  }
  if (raw === "return-rejected") return "return-rejected";
  if (raw === "overdue") return "overdue";
  if (
    raw === "approved" &&
    req.return_requested_at &&
    (!Array.isArray(req.return_history) || req.return_history.length === 0) &&
    returned < approved
  ) {
    return "return-pending";
  }
  if (raw === "approved") return "approved";
  return "pending";
}

/**
 * Returns true if the request still requires tracking or action on My Requests.
 * Completed statuses (returned, rejected, cancelled) return false.
 */
export function isActiveStudentRequest(req: BorrowRequest): boolean {
  const st = getNormalizedStudentRequestStatus(req);
  return st !== "returned" && st !== "rejected" && st !== "cancelled";
}

/**
 * Extracts the latest actual return date for a request (from returned_at
 * or the latest approved return_history entry).
 */
export function getActualReturnDate(req: BorrowRequest): string | null {
  if (req.returned_at) return req.returned_at;
  if (Array.isArray(req.return_history) && req.return_history.length > 0) {
    const approvedReturns = req.return_history.filter(
      (ret) => String(ret.status || "").toLowerCase().trim() === "approved",
    );
    if (approvedReturns.length > 0) {
      return approvedReturns[0].reviewed_at || approvedReturns[0].submitted_at || null;
    }
  }
  return null;
}
