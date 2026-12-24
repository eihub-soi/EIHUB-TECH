import { Profile } from "../types";
import { apiRequest } from "../utils/api";
import { normalizeListResponse } from "../utils/apiResponse";

export interface AdminProfilesScope {
  userId: string;
  role?: string;
}

interface CacheEntry {
  items: Profile[];
  fetchedAt: number;
  version: number;
}

const DEFAULT_STALE_MS = 60_000;
const cacheStore = new Map<string, CacheEntry>();
const inFlightStore = new Map<string, Promise<Profile[]>>();
let globalVersion = 0;

function makeCacheKey(scope: Pick<AdminProfilesScope, "userId">): string {
  const uid = (scope.userId || "").trim();
  return `eihub::${uid}`;
}

export function isAdminRole(role?: string | null): boolean {
  const norm = (role || "").trim().toLowerCase();
  return norm === "admin";
}

export function clearAdminProfilesCache(): void {
  globalVersion += 1;
  cacheStore.clear();
  inFlightStore.clear();
}

export function invalidateAdminProfilesCache(scope?: Pick<AdminProfilesScope, "userId">): void {
  globalVersion += 1;
  if (scope?.userId) {
    const key = makeCacheKey(scope);
    const existing = cacheStore.get(key);
    if (existing) {
      // Preserve existing rows so UI never flashes empty during background refresh
      cacheStore.set(key, { ...existing, fetchedAt: 0 });
    }
    inFlightStore.delete(key);
  } else {
    for (const [key, existing] of cacheStore.entries()) {
      cacheStore.set(key, { ...existing, fetchedAt: 0 });
    }
    inFlightStore.clear();
  }
}

export function getCachedAdminProfiles(
  scope: Pick<AdminProfilesScope, "userId">,
): { items: Profile[]; isFresh: boolean; fetchedAt: number } | null {
  if (!scope.userId) return null;
  const entry = cacheStore.get(makeCacheKey(scope));
  if (!entry) return null;
  return {
    items: entry.items,
    isFresh: Date.now() - entry.fetchedAt < DEFAULT_STALE_MS,
    fetchedAt: entry.fetchedAt,
  };
}

export function compareProfilesAlphabetically(a: Profile, b: Profile): number {
  const nameA = (a?.full_name ?? "").trim().toLowerCase();
  const nameB = (b?.full_name ?? "").trim().toLowerCase();
  const aMissing = nameA.length === 0;
  const bMissing = nameB.length === 0;
  if (aMissing !== bMissing) {
    return aMissing ? 1 : -1;
  }
  const nameCmp = nameA.localeCompare(nameB, "en", { sensitivity: "base" });
  if (nameCmp !== 0) {
    return nameCmp;
  }

  const emailA = (a?.email ?? "").trim().toLowerCase();
  const emailB = (b?.email ?? "").trim().toLowerCase();
  const aEmailMissing = emailA.length === 0;
  const bEmailMissing = emailB.length === 0;
  if (aEmailMissing !== bEmailMissing) {
    return aEmailMissing ? 1 : -1;
  }
  const emailCmp = emailA.localeCompare(emailB, "en", { sensitivity: "base" });
  if (emailCmp !== 0) {
    return emailCmp;
  }

  const idA = String(a?.id ?? "");
  const idB = String(b?.id ?? "");
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

export function sortProfilesAlphabetically(profiles: Profile[]): Profile[] {
  return [...profiles].sort(compareProfilesAlphabetically);
}

const SENSITIVE_AUTH_KEYS = new Set([
  "password",
  "password_hash",
  "token",
  "id_token",
  "refresh_token",
  "secret",
  "private_key",
]);

export function normalizeAdminProfile(raw: Profile | Record<string, unknown>): Profile {
  const src = raw as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (!SENSITIVE_AUTH_KEYS.has(k.toLowerCase())) {
      cleaned[k] = v;
    }
  }
  return {
    ...(cleaned as unknown as Profile),
    phone: (typeof src.phone === "string" ? src.phone : typeof src.mobile_number === "string" ? src.mobile_number : "") || undefined,
    is_active: src.is_active === 1 || src.is_active === true,
  };
}

export function getCachedAdminProfileById(
  scope: Pick<AdminProfilesScope, "userId">,
  profileId: string,
): Profile | null {
  const cached = getCachedAdminProfiles(scope);
  if (!cached || !profileId) return null;
  return cached.items.find((p) => p.id === profileId) ?? null;
}

export function setCachedAdminProfiles(
  scope: Pick<AdminProfilesScope, "userId">,
  items: Profile[],
): void {
  if (!scope.userId) return;
  globalVersion += 1;
  cacheStore.set(makeCacheKey(scope), {
    items: sortProfilesAlphabetically(items.map(normalizeAdminProfile)),
    fetchedAt: Date.now(),
    version: globalVersion,
  });
}

export function upsertCachedAdminProfile(
  scope: Pick<AdminProfilesScope, "userId">,
  profile: Profile,
): Profile[] | null {
  if (!scope.userId) return null;
  const key = makeCacheKey(scope);
  const existing = cacheStore.get(key);
  if (!existing) return null;
  const idx = existing.items.findIndex((p) => p.id === profile.id);
  const next = [...existing.items];
  if (idx !== -1) next[idx] = { ...next[idx], ...profile };
  else next.unshift(profile);
  setCachedAdminProfiles(scope, next);
  return next;
}

export function removeCachedAdminProfile(
  scope: Pick<AdminProfilesScope, "userId">,
  profileId: string,
): Profile[] | null {
  if (!scope.userId) return null;
  const key = makeCacheKey(scope);
  const existing = cacheStore.get(key);
  if (!existing) return null;
  const next = existing.items.filter((p) => p.id !== profileId);
  setCachedAdminProfiles(scope, next);
  return next;
}

export async function fetchAdminProfiles(
  scope: AdminProfilesScope,
  options: {
    force?: boolean;
    fetcher?: (query?: string) => Promise<unknown>;
  } = {},
): Promise<Profile[]> {
  if (!scope.userId || !isAdminRole(scope.role)) {
    throw new Error("Admin privileges required.");
  }

  const key = makeCacheKey(scope);
  const cached = cacheStore.get(key);
  if (!options.force && cached && Date.now() - cached.fetchedAt < DEFAULT_STALE_MS) {
    return cached.items;
  }

  const existingPromise = inFlightStore.get(key);
  if (existingPromise) {
    return existingPromise;
  }

  const startVersion = globalVersion;
  const runFetch = options.fetcher ?? ((query = "") => apiRequest(`/api/admin/profiles${query}`));

  let promise!: Promise<Profile[]>;
  promise = (async () => {
    try {
      const byId = new Map<string, Profile>();
      let cursor: string | null = null;
      let offset = 0;
      const pageLimit = 250;
      const seenCursors = new Set<string>();

      while (true) {
        const query = cursor
          ? `?limit=${pageLimit}&cursor=${encodeURIComponent(cursor)}`
          : offset === 0
            ? ""
            : `?limit=${pageLimit}&offset=${offset}`;
        const raw = await runFetch(query);
        const parsed = normalizeListResponse<Profile>(raw);
        if (parsed === null) {
          throw new Error("Unexpected /api/admin/profiles response shape.");
        }
        for (const item of parsed) {
          const norm = normalizeAdminProfile(item);
          if (norm.id) {
            byId.set(norm.id, norm);
          }
        }
        const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
        const hasMore = Boolean(obj && obj.has_more === true);
        if (!hasMore || parsed.length === 0) {
          break;
        }
        if (obj && typeof obj.next_cursor === "string" && obj.next_cursor.length > 0) {
          if (seenCursors.has(obj.next_cursor)) break;
          seenCursors.add(obj.next_cursor);
          cursor = obj.next_cursor;
          continue;
        }
        const nextOffset =
          obj && typeof obj.next_offset === "number" ? obj.next_offset : offset + parsed.length;
        if (nextOffset <= offset) {
          break;
        }
        offset = nextOffset;
      }

      const sorted = sortProfilesAlphabetically(Array.from(byId.values()));
      // Prevent stale response from overwriting newer mutations or cleared sessions
      if (globalVersion === startVersion) {
        cacheStore.set(key, {
          items: sorted,
          fetchedAt: Date.now(),
          version: startVersion,
        });
      } else if (!cacheStore.has(key) && sorted.length > 0) {
        cacheStore.set(key, {
          items: sorted,
          fetchedAt: 0,
          version: startVersion,
        });
      }
      return cacheStore.get(key)?.items ?? sorted;
    } finally {
      if (inFlightStore.get(key) === promise) {
        inFlightStore.delete(key);
      }
    }
  })();

  inFlightStore.set(key, promise);
  return promise;
}

export function prefetchAdminProfiles(
  scope: AdminProfilesScope,
  fetcher?: (query?: string) => Promise<unknown>,
): Promise<Profile[]> | null {
  if (!scope.userId || !isAdminRole(scope.role)) {
    return null;
  }
  return fetchAdminProfiles(scope, { force: false, fetcher }).catch(() => []);
}

export function filterProfilesByRole(profiles: Profile[], role: string): Profile[] {
  const filtered = !role || role === "All" ? profiles : profiles.filter((p) => p.role === role);
  return sortProfilesAlphabetically(filtered);
}
