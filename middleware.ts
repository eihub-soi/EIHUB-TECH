/**
 * Vercel Routing Middleware (Repository Root) for EI HUB TECH (Zero-Cost Hobby Compatible).
 * Signs the incoming customer hostname using EDGE_TENANT_SIGNING_KEY before
 * proxying /api/* requests to the Cloudflare Production Worker, failing closed if signing configuration is absent.
 */
export const config = {
  matcher: ["/api/:path*"],
};

const MAX_EDGE_BODY_BYTES = 4_500_000; // Vercel Hobby / Edge request body ceiling (~4.5 MB)

export default async function middleware(request: Request): Promise<Response> {
  const signingKey = (process.env.EDGE_TENANT_SIGNING_KEY || "").trim();
  if (!signingKey) {
    return new Response(
      JSON.stringify({ detail: "Edge tenant signing key not configured." }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    );
  }

  const url = new URL(request.url);
  const rawHost = (request.headers.get("host") || url.hostname || "")
    .toLowerCase()
    .split(":")[0];
  const ts = Math.floor(Date.now() / 1000).toString();
  const nonce = crypto.randomUUID();
  const canonical = `${request.method.toUpperCase()}|${url.pathname}|${rawHost}|${ts}|${nonce}`;

  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(signingKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(canonical));
  const sigHex = Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  const headers = new Headers(request.headers);
  headers.delete("x-tenant-id");
  headers.delete("x-tenant-slug");
  headers.set("x-tenant-host", rawHost);
  headers.set("x-tenant-host-ts", ts);
  headers.set("x-tenant-host-nonce", nonce);
  headers.set("x-tenant-host-sig", sigHex);

  const method = request.method.toUpperCase();
  const hasBody = !["GET", "HEAD"].includes(method);
  let bodyBuffer: ArrayBuffer | undefined;
  if (hasBody && request.body) {
    bodyBuffer = await request.arrayBuffer();
    if (bodyBuffer.byteLength > MAX_EDGE_BODY_BYTES) {
      return new Response(
        JSON.stringify({ detail: "Request payload exceeds Vercel Edge 4.5 MB limit." }),
        {
          status: 413,
          headers: { "content-type": "application/json" },
        },
      );
    }
    headers.delete("content-length");
  }

  const vercelEnv = (process.env.VERCEL_ENV || "").trim().toLowerCase();
  const isPreview =
    vercelEnv === "preview" ||
    (process.env.ENVIRONMENT || "").trim().toLowerCase() === "preview";
  const rawBackendUrl = (
    process.env.WORKER_BACKEND_URL ||
    process.env.RENDER_BACKEND_URL ||
    ""
  ).trim();

  if (isPreview && !rawBackendUrl) {
    return new Response(
      JSON.stringify({ detail: "Preview WORKER_BACKEND_URL is not configured (fail closed)." }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    );
  }

  const candidateOrigin = (
    rawBackendUrl ||
    (vercelEnv === "production"
      ? "https://eihub-track-a-worker-production.eihubsoi.workers.dev"
      : "")
  ).replace(/\/+$/, "");

  if (!candidateOrigin) {
    return new Response(
      JSON.stringify({ detail: "WORKER_BACKEND_URL is not configured." }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    );
  }

  let parsedBackend: URL;
  try {
    parsedBackend = new URL(candidateOrigin);
  } catch {
    return new Response(
      JSON.stringify({ detail: "Invalid WORKER_BACKEND_URL configuration." }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    );
  }

  const isLocalBackend =
    parsedBackend.hostname === "localhost" || parsedBackend.hostname === "127.0.0.1";
  if (parsedBackend.protocol !== "https:" && !(parsedBackend.protocol === "http:" && isLocalBackend)) {
    return new Response(
      JSON.stringify({ detail: "Unsafe WORKER_BACKEND_URL protocol rejected." }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    );
  }

  const backendHost = parsedBackend.hostname.toLowerCase();
  if (
    isPreview &&
    (backendHost === "eihub-track-a-worker-production.eihubsoi.workers.dev" ||
      backendHost === "eihub-tech.onrender.com")
  ) {
    return new Response(
      JSON.stringify({ detail: "Preview deployments cannot route to the production backend." }),
      {
        status: 503,
        headers: { "content-type": "application/json" },
      },
    );
  }

  const targetUrl = `${candidateOrigin}${url.pathname}${url.search}`;

  return fetch(targetUrl, {
    method,
    headers,
    body: bodyBuffer,
    redirect: "manual",
  });
}
