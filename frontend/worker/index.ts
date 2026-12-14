/**
 * Cloudflare Worker Edge-Signing Proxy + Static Assets Handler for eihub-tech-staging.
 *
 * - Serves Vite SPA static assets via env.ASSETS for all non-/api/* routes.
 * - For /api/* requests, signs the verified hostname using server-side EDGE_TENANT_SIGNING_KEY
 *   before proxying to BACKEND_WORKER_URL (eihub-track-a-worker-staging).
 * - Fails closed (503) if signing key or backend URL is missing/invalid.
 * - Never exposes EDGE_TENANT_SIGNING_KEY to client code, headers, or logs.
 */

interface Env {
  ASSETS: { fetch: (request: Request) => Promise<Response> };
  BACKEND_WORKER_URL?: string;
  EDGE_TENANT_SIGNING_KEY?: string;
}

const MAX_PROXY_BODY_BYTES = 10 * 1024 * 1024; // 10 MB

async function signCanonical(secret: string, payload: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function jsonError(detail: string, status: number): Response {
  return new Response(JSON.stringify({ detail }), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store, no-cache, must-revalidate, private",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    // Serve Vite SPA & static assets for all non-API routes
    if (!url.pathname.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    const signingKey = (env.EDGE_TENANT_SIGNING_KEY || "").trim();
    if (!signingKey) {
      return jsonError("Edge tenant signing key not configured.", 503);
    }

    const rawBackend = (env.BACKEND_WORKER_URL || "").trim().replace(/\/+$/, "");
    if (!rawBackend) {
      return jsonError("BACKEND_WORKER_URL is not configured.", 503);
    }

    let parsedBackend: URL;
    try {
      parsedBackend = new URL(rawBackend);
    } catch {
      return jsonError("Invalid BACKEND_WORKER_URL configuration.", 503);
    }

    const isLocalBackend =
      parsedBackend.hostname === "localhost" || parsedBackend.hostname === "127.0.0.1";
    if (
      parsedBackend.protocol !== "https:" &&
      !(parsedBackend.protocol === "http:" && isLocalBackend)
    ) {
      return jsonError("Unsafe BACKEND_WORKER_URL protocol rejected.", 503);
    }

    const rawHost = (request.headers.get("host") || url.hostname || "")
      .trim()
      .toLowerCase()
      .split(":")[0];
    if (!rawHost) {
      return jsonError("Missing request hostname.", 400);
    }

    const method = request.method.toUpperCase();
    const ts = Math.floor(Date.now() / 1000).toString();
    const nonce = crypto.randomUUID();
    const canonical = `${method}|${url.pathname}|${rawHost}|${ts}|${nonce}`;
    const sigHex = await signCanonical(signingKey, canonical);

    const headers = new Headers(request.headers);
    // Strip any client-supplied tenant or signature headers to prevent spoofing/replay
    headers.delete("x-tenant-id");
    headers.delete("x-tenant-slug");
    headers.delete("x-tenant-host");
    headers.delete("x-tenant-host-ts");
    headers.delete("x-tenant-host-nonce");
    headers.delete("x-tenant-host-sig");

    headers.set("x-tenant-host", rawHost);
    headers.set("x-tenant-host-ts", ts);
    headers.set("x-tenant-host-nonce", nonce);
    headers.set("x-tenant-host-sig", sigHex);
    headers.set("origin", `${url.protocol}//${url.host}`);

    const hasBody = !["GET", "HEAD"].includes(method);
    let bodyBuffer: ArrayBuffer | undefined;
    if (hasBody && request.body) {
      bodyBuffer = await request.arrayBuffer();
      if (bodyBuffer.byteLength > MAX_PROXY_BODY_BYTES) {
        return jsonError("Request payload exceeds proxy limit.", 413);
      }
      headers.delete("content-length");
    }

    const targetUrl = `${rawBackend}${url.pathname}${url.search}`;
    return fetch(targetUrl, {
      method,
      headers,
      body: bodyBuffer,
      redirect: "manual",
    });
  },
};
