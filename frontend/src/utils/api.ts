import { auth as firebaseAuth } from "../firebase/client";

const PUBLIC_NO_AUTH_PATHS = new Set([
  "/api/auth/otp",
  "/api/auth/otp/verify",
  "/api/auth/reset-link",
  "/api/health",
]);

function isPublicNoAuthEndpoint(url: string): boolean {
  try {
    const pathname = url.startsWith("http://") || url.startsWith("https://")
      ? new URL(url).pathname
      : url.split("?")[0];
    return PUBLIC_NO_AUTH_PATHS.has(pathname) || pathname.startsWith("/api/public/");
  } catch {
    return false;
  }
}

/**
 * Normalizes an Authorization header value: strips duplicate "Bearer " prefixes,
 * rejects empty/undefined/null strings, and validates 3-part JWT structure in production.
 */
export function sanitizeAuthorizationHeader(rawValue: string | null | undefined): string | null {
  if (!rawValue || typeof rawValue !== "string") return null;
  let token = rawValue.trim();
  while (/^Bearer\s+/i.test(token)) {
    token = token.replace(/^Bearer\s+/i, "").trim();
  }
  if (!token || token === "undefined" || token === "null" || token.includes(",")) {
    return null;
  }
  const isProd = import.meta.env?.PROD || import.meta.env?.MODE === "production";
  if (isProd && token.split(".").length !== 3) {
    return null;
  }
  return `Bearer ${token}`;
}

export function buildMergedHeaders(
  baseHeaders: Record<string, string>,
  extraHeadersInit?: HeadersInit,
  includeAuth = true,
): Headers {
  const merged = new Headers();
  for (const [k, v] of Object.entries(baseHeaders)) {
    if (!includeAuth && k.toLowerCase() === "authorization") continue;
    merged.set(k, v);
  }
  if (extraHeadersInit) {
    const extra = new Headers(extraHeadersInit);
    extra.forEach((v, k) => {
      if (!includeAuth && k.toLowerCase() === "authorization") return;
      merged.set(k, v);
    });
  }
  if (includeAuth && merged.has("Authorization")) {
    const cleanAuth = sanitizeAuthorizationHeader(merged.get("Authorization"));
    if (cleanAuth) {
      merged.set("Authorization", cleanAuth);
    } else {
      merged.delete("Authorization");
    }
  }
  return merged;
}

/**
 * Returns authorization headers containing the active user's Firebase ID token
 * or their local demo identifier.
 */
export const getAuthHeaders = async (forceRefresh = false): Promise<Record<string, string>> => {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };

  if (firebaseAuth) {
    try {
      if (typeof (firebaseAuth as any).authStateReady === 'function') {
        await firebaseAuth.authStateReady();
      }
    } catch {
      // Ignore authStateReady error
    }

    if (firebaseAuth.currentUser) {
      try {
        const token = await firebaseAuth.currentUser.getIdToken(forceRefresh);
        const clean = sanitizeAuthorizationHeader(token);
        if (clean) {
          headers["Authorization"] = clean;
          return headers;
        }
      } catch {
        // Token retrieval failed (expired/revoked)
      }
    }
  }

  // Only allow raw ID fallback in explicit non-production mock mode
  const isProd = import.meta.env.PROD || import.meta.env.MODE === "production";
  if (!isProd && import.meta.env.VITE_ENABLE_MOCK_ENGINE === "true") {
    const savedId = localStorage.getItem("ei_hub_active_user_id");
    const clean = sanitizeAuthorizationHeader(savedId);
    if (clean) {
      headers["Authorization"] = clean;
    }
  }

  return headers;
};

/**
 * Resolves the configured backend API base URL from Vite environment.
 * Trailing slashes are stripped.
 */
export const getApiBaseUrl = (): string => {
  // On production domains, always use same-origin relative /api/* so requests route
  // through the edge-signing proxy and cannot bypass edge signature verification.
  const host = typeof window !== "undefined" ? window.location.hostname : "";
  const url = import.meta.env?.VITE_API_BASE_URL;
  const isProd = import.meta.env?.PROD || import.meta.env?.MODE === "production";
  const isLocalHost =
    typeof window !== "undefined" &&
    (host === "localhost" || host === "127.0.0.1");
  if (isProd || (typeof window !== "undefined" && !isLocalHost)) {
    return "";
  }
  return url && typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";
};

/**
 * Builds a target API URL by prepending VITE_API_BASE_URL to relative endpoints,
 * preserving existing absolute URLs.
 */
export const buildApiUrl = (endpoint: string): string => {
  if (endpoint.startsWith("http://") || endpoint.startsWith("https://")) {
    return endpoint;
  }
  const base = getApiBaseUrl();
  const clean = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
  return base ? `${base}${clean}` : clean;
};

const inFlightGetRequests = new Map<string, Promise<any>>();

/**
 * Makes an authenticated request to the backend Worker API.
 * Deduplicates concurrent identical GET requests and retries transient GET failures with jitter.
 */
export const apiRequest = async (
  url: string,
  options: RequestInit & { timeout?: number; retryOn401?: boolean } = {},
): Promise<any> => {
  const { timeout = 20000, retryOn401 = true, ...fetchOptions } = options;
  const targetUrl = buildApiUrl(url);

  const hasExternalSignal = !!options.signal;
  const method = (fetchOptions.method || "GET").toUpperCase();
  const isIdempotentGet = method === "GET" && !hasExternalSignal;
  const includeAuth = !isPublicNoAuthEndpoint(targetUrl);
  const headers = includeAuth
    ? await getAuthHeaders()
    : { "Content-Type": "application/json" };
  const mergedHeaders = buildMergedHeaders(headers, fetchOptions.headers, includeAuth);
  const authScope = mergedHeaders.get("Authorization") || "";
  const dedupeKey = `${targetUrl}|${authScope}`;

  if (isIdempotentGet) {
    const existing = inFlightGetRequests.get(dedupeKey);
    if (existing) {
      return existing.then((res) =>
        res && typeof res === "object" ? structuredClone(res) : res,
      );
    }
  }

  const executeRequest = async (): Promise<any> => {
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && !mergedHeaders.has("X-Idempotency-Key")) {
      mergedHeaders.set("X-Idempotency-Key", crypto.randomUUID());
    }

    const mergedOptions = {
      ...fetchOptions,
      headers: mergedHeaders,
    };

    const maxAttempts = isIdempotentGet ? 2 : 1;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const controller = hasExternalSignal ? null : new AbortController();
      const signal = options.signal || controller!.signal;
      const id = controller ? setTimeout(() => controller.abort(), timeout) : null;
      const attemptOptions = { ...mergedOptions, signal };

      try {
        let response = await fetch(targetUrl, attemptOptions);
        if (id) clearTimeout(id);

        // If request failed with 401 and retryOn401 is enabled, attempt one force-refresh of Firebase ID token
        if (response.status === 401 && includeAuth && retryOn401 && firebaseAuth?.currentUser) {
          const retryController = hasExternalSignal ? null : new AbortController();
          const retrySignal = options.signal || retryController!.signal;
          const retryTimer = retryController ? setTimeout(() => retryController.abort(), timeout) : null;
          try {
            const freshHeaders = await getAuthHeaders(true);
            const retryHeaders = buildMergedHeaders(freshHeaders, fetchOptions.headers, true);
            if (mergedHeaders.has("X-Idempotency-Key")) {
              retryHeaders.set("X-Idempotency-Key", mergedHeaders.get("X-Idempotency-Key")!);
            }
            const retryOptions = {
              ...mergedOptions,
              signal: retrySignal,
              headers: retryHeaders,
            };
            const retryResponse = await fetch(targetUrl, retryOptions);
            response = retryResponse;
          } catch {
            // Fall through to standard error handling
          } finally {
            if (retryTimer) clearTimeout(retryTimer);
          }
        }

        if (response.status === 401 && typeof window !== "undefined") {
          window.dispatchEvent(new Event("ei_hub_auth_invalid"));
        }

        if ((response.status === 502 || response.status === 503 || response.status === 504) && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250 + Math.floor(Math.random() * 150)));
          continue;
        }

      if (!response.ok) {
        const errorText = await response.text();
        let parsedError;
        try {
          parsedError = JSON.parse(errorText);
        } catch {
          parsedError = { detail: errorText };
        }
        
        const detail = parsedError.detail || `HTTP Error ${response.status}`;
        
        const retryAfterHeader = response.headers.get("retry-after");
        let friendlyMessage = detail;
        switch (response.status) {
          case 401: friendlyMessage = `Unauthorized: ${detail}`; break;
          case 403: friendlyMessage = `Forbidden: ${detail}`; break;
          case 404: friendlyMessage = `Not Found: ${detail}`; break;
          case 409: friendlyMessage = `Conflict: ${detail}`; break;
          case 422: friendlyMessage = `Validation Error: ${detail}`; break;
          case 429:
            friendlyMessage = retryAfterHeader
              ? `Too Many Requests: Please wait ${retryAfterHeader}s before trying again.`
              : `Too Many Requests: ${detail}`;
            break;
          case 500: friendlyMessage = `Server Error: ${detail}`; break;
        }

        const apiErr = new Error(friendlyMessage) as Error & { status?: number; retryAfter?: number; data?: any };
        apiErr.status = response.status;
        apiErr.data = parsedError;
        if (retryAfterHeader && Number.isFinite(Number(retryAfterHeader))) {
          apiErr.retryAfter = Number(retryAfterHeader);
        }
        throw apiErr;
      }

      // Attempt to parse JSON, if it fails return text or null
      const text = await response.text();
      if (
        ["POST", "PUT", "PATCH", "DELETE"].includes(method) &&
        !url.includes("/api/realtime/")
      ) {
        inFlightGetRequests.clear();
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("ei_hub_local_mutation", { detail: { url, method } }));
        }
      }
      try {
        return text ? JSON.parse(text) : null;
      } catch {
        return text;
      }
      } catch (error: any) {
        if (id) clearTimeout(id);
        if (error?.name === 'AbortError') {
          if (hasExternalSignal) {
            throw error;
          }
          if (attempt < maxAttempts) {
            await new Promise((r) => setTimeout(r, 250 + Math.floor(Math.random() * 150)));
            continue;
          }
          throw new Error(`Request timed out after ${timeout}ms`);
        }
        // Retry transient network drops (e.g. TypeError: Failed to fetch) on idempotent GETs
        if (isIdempotentGet && error instanceof TypeError && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 250 + Math.floor(Math.random() * 150)));
          continue;
        }
        if (error instanceof TypeError) {
          const netErr = new Error("Network error: unable to reach the server. Please check your connection and retry.");
          (netErr as Error & { isNetworkError?: boolean }).isNetworkError = true;
          throw netErr;
        }
        throw error;
      }
    }
  };

  if (isIdempotentGet) {
    const promise = executeRequest().finally(() => {
      inFlightGetRequests.delete(dedupeKey);
    });
    inFlightGetRequests.set(dedupeKey, promise);
    return promise.then((res) =>
      res && typeof res === "object" ? structuredClone(res) : res,
    );
  }

  return executeRequest();
};

/**
 * Fetches all pages of a cursor-paginated endpoint (`{ items, next_cursor, has_more }`),
 * while preserving raw arrays, error objects, and non-paginated payloads verbatim.
 */
export const fetchAllPaginated = async (endpoint: string): Promise<any> => {
  const first = await apiRequest(endpoint);
  if (Array.isArray(first) || !first || typeof first !== "object" || !Array.isArray(first.items)) {
    return first;
  }

  const allItems = [...first.items];
  const seenCursors = new Set<string>();
  let current: any = first;

  while (true) {
    const hasMore = Boolean(current.has_more === true || current.hasMore === true);
    const nextCursor =
      typeof current.next_cursor === "string" && current.next_cursor.length > 0
        ? current.next_cursor
        : typeof current.nextCursor === "string" && current.nextCursor.length > 0
          ? current.nextCursor
          : null;

    if (!hasMore || !nextCursor || seenCursors.has(nextCursor)) {
      break;
    }
    seenCursors.add(nextCursor);

    const sep = endpoint.includes("?") ? "&" : "?";
    const nextPage = await apiRequest(`${endpoint}${sep}cursor=${encodeURIComponent(nextCursor)}`);
    if (!nextPage || typeof nextPage !== "object" || !Array.isArray(nextPage.items)) {
      break;
    }
    allItems.push(...nextPage.items);
    if (nextPage.items.length === 0) {
      break;
    }
    current = nextPage;
  }

  return { ...first, items: allItems, has_more: false, hasMore: false, next_cursor: null, nextCursor: null };
};
