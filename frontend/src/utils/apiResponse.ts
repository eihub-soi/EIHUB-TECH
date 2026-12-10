export interface SystemOverviewPoint {
  day: string;
  users: number;
  requests: number;
}

/**
 * Normalizes API list responses that may arrive either as a raw JSON array `[...]`
 * or as a `{ items: [...] }` wrapper. Returns `null` for null, undefined, primitives,
 * error payloads (`{ detail }` / `{ error }`), or arbitrary objects without an `items` array.
 */
export function normalizeListResponse<T = any>(payload: unknown): T[] | null {
  if (Array.isArray(payload)) {
    return payload as T[];
  }
  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if ("detail" in obj || "error" in obj) {
      return null;
    }
    if (Array.isArray(obj.items)) {
      return obj.items as T[];
    }
  }
  return null;
}

/**
 * Normalizes `/api/admin/system-overview` responses from either legacy FastAPI
 * (`{ labels, users, requests }`) or Cloudflare Worker (`{ tenant, counts }`).
 * Returns `null` if the payload does not match either contract.
 */
export function normalizeSystemOverviewResponse(
  payload: unknown,
): SystemOverviewPoint[] | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const obj = payload as Record<string, unknown>;
  if ("detail" in obj || "error" in obj) {
    return null;
  }
  if (Array.isArray(obj.labels)) {
    const users = Array.isArray(obj.users) ? obj.users : [];
    const requests = Array.isArray(obj.requests) ? obj.requests : [];
    return obj.labels.map((label, index) => ({
      day: String(label),
      users: Number(users[index] ?? 0),
      requests: Number(requests[index] ?? 0),
    }));
  }
  if (obj.counts && typeof obj.counts === "object") {
    const counts = obj.counts as Record<string, unknown>;
    if (typeof counts.profiles === "number" || typeof counts.requests === "number") {
      return [
        {
          day: "Current",
          users: Number(counts.profiles ?? 0),
          requests: Number(counts.requests ?? 0),
        },
      ];
    }
  }
  return null;
}

/**
 * Merges component categories from a raw array `[...]` or `{ items: [...] }` response
 * with `standardCategories`. Returns `null` if `payload` is null, malformed, or an error object.
 */
export function mergeComponentCategories(
  payload: unknown,
  standardCategories: readonly string[],
): string[] | null {
  const rows = normalizeListResponse<Record<string, unknown>>(payload);
  if (rows === null) {
    return null;
  }
  const dbCats = rows
    .map((c) => (typeof c?.category === "string" ? c.category.trim() : ""))
    .filter((cat) => cat.length > 0 && cat !== "Select Category");
  return Array.from(new Set([...standardCategories, ...dbCats])).sort();
}
