export interface BorrowRequestLike {
  status?: string;
  expected_return_at?: string | null;
  return_requested_at?: string | null;
  returned_at?: string | null;
  return_status?: string | null;
  notes?: string | null;
  purpose?: string | null;
}

export type ReturnLifecycleStatus = "pending" | "approved" | "rejected" | "completed";

/**
 * Extracts a clean human-readable purpose description from stored request notes,
 * stripping internal metadata prefixes such as return-condition tags.
 */
export function parsePurpose(notes?: string | null): string {
  if (!notes) return "Lab experimentation";
  const raw = String(notes).trim();
  if (!raw) return "Lab experimentation";

  const withoutCondition = raw.split(/\n?---\s*Return Condition/i)[0].trim();
  const strippedPrefix = withoutCondition
    .replace(/^Purpose:\s*/i, "")
    .replace(/^\[Return Condition[^\]]*\]\s*/i, "")
    .trim();

  return strippedPrefix || raw;
}

/**
 * Computes effective display status for a borrow request, promoting active
 * "approved" loans whose expected return timestamp is in the past to "overdue".
 */
export function getEffectiveStatus(req: BorrowRequestLike, nowMs: number = Date.now()): string {
  const status = (req.status || "pending").toLowerCase();
  if (status === "approved" && req.expected_return_at) {
    const dueMs = new Date(req.expected_return_at).getTime();
    if (!Number.isNaN(dueMs) && dueMs < nowMs) {
      return "overdue";
    }
  }
  return status;
}

/**
 * Classifies a borrow request into its return-review lifecycle state if a student
 * initiated a return or the loan was returned.
 */
export function getReturnLifecycleStatus(req: BorrowRequestLike): ReturnLifecycleStatus | null {
  const status = (req.status || "").toLowerCase();
  if (status === "returned") return "completed";
  if (status === "return-rejected") return "rejected";
  if (status === "return-approved") return "approved";
  if (status === "return-requested" || status === "return_requested") return "pending";
  if (req.return_requested_at && !req.returned_at && status !== "rejected") {
    return "pending";
  }
  return null;
}

export function isReturnRequestRecord(req: BorrowRequestLike): boolean {
  return getReturnLifecycleStatus(req) !== null;
}
