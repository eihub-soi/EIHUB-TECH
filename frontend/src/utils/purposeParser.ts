export interface BorrowRequestLike {
  status?: string;
  expected_return_at?: string | null;
  notes?: string | null;
  purpose?: string | null;
}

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
