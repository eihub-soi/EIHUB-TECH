/**
 * Vercel Routing Middleware (Repository Root) for EI HUB.
 * Signs the incoming hostname using EDGE_SIGNING_KEY before
 * proxying /api/* requests to the Cloudflare Production Worker, failing closed if signing configuration is absent.
 */
export const config = {
  matcher: ["/api/:path*"],
};

const MAX_EDGE_BODY_BYTES = 4_500_000; // Vercel Hobby / Edge request body ceiling (~4.5 MB)

export default async function middleware(request: Request): Promise<Response> {
  const signingKey = (process.env.EDGE_SIGNING_KEY || "").trim();
  if (!signingKey) {
    return new Response(
      JSON.stringify({ detail: "Edge signing key not configured." }),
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
  const method = request.method.toUpperCase();
  const encoder = new TextEncoder();
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(signingKey),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );

  const buildSignedHeaders = async (): Promise<Headers> => {
    const ts = Math.floor(Date.now() / 1000).toString();
    const nonce = crypto.randomUUID();
    const canonical = `${method}|${url.pathname}|${rawHost}|${ts}|${nonce}`;
    const sigBuf = await crypto.subtle.sign("HMAC", hmacKey, encoder.encode(canonical));
    const sigHex = Array.from(new Uint8Array(sigBuf))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    const signed = new Headers(request.headers);
    signed.set("x-edge-host", rawHost);
    signed.set("x-edge-timestamp", ts);
    signed.set("x-edge-nonce", nonce);
    signed.set("x-edge-signature", sigHex);
    if (hasBody && bodyBuffer !== undefined) {
      signed.delete("content-length");
    }
    return signed;
  };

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

  if (isPreview) {
    return new Response(
      JSON.stringify({
        detail: "Preview deployments are disabled because staging has been discontinued and Preview cannot access production.",
      }),
      {
        status: 503,
        headers: {
          "content-type": "application/json",
          "cache-control": "no-store, no-cache, must-revalidate, private",
        },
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
  const isIdempotent = method === "GET" || method === "HEAD";
  const maxAttempts = isIdempotent ? 2 : 1;
  const upstreamTimeoutMs = 15_000;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const signedHeaders = await buildSignedHeaders();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), upstreamTimeoutMs);

    try {
      const response = await fetch(targetUrl, {
        method,
        headers: signedHeaders,
        body: bodyBuffer,
        redirect: "manual",
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (
        attempt < maxAttempts &&
        (response.status === 502 || response.status === 503 || response.status === 504)
      ) {
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }

      return response;
    } catch (err: unknown) {
      clearTimeout(timer);
      const isTimeout = err instanceof Error && err.name === "AbortError";
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 150));
        continue;
      }
      return new Response(
        JSON.stringify({
          detail: isTimeout
            ? "Upstream backend timed out. Please retry."
            : "Upstream backend temporarily unavailable.",
        }),
        {
          status: isTimeout ? 504 : 502,
          headers: { "content-type": "application/json" },
        },
      );
    }
  }

  return new Response(
    JSON.stringify({ detail: "Upstream backend temporarily unavailable." }),
    {
      status: 502,
      headers: { "content-type": "application/json" },
    },
  );
}
