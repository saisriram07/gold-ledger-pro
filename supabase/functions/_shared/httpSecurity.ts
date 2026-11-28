const allowedOrigins = new Set([
  "https://gold-keeper-safari.lovable.app",
  "https://id-preview--7b595874-1980-4dd0-a8c5-9952f2ec75a5.lovable.app",
  "http://localhost:8080",
  "http://127.0.0.1:8080",
]);

export function corsHeadersForRequest(req: Request): Headers {
  const headers = new Headers({
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "Vary": "Origin",
    "X-Content-Type-Options": "nosniff",
  });
  const origin = req.headers.get("origin");
  if (origin && allowedOrigins.has(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
  }
  return headers;
}

export function jsonResponse(
  req: Request,
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  const headers = corsHeadersForRequest(req);
  headers.set("Content-Type", "application/json; charset=utf-8");
  for (const [name, value] of Object.entries(extraHeaders)) headers.set(name, value);
  return new Response(JSON.stringify(body), { status, headers });
}

export function preflightResponse(req: Request): Response {
  return new Response(null, { status: 204, headers: corsHeadersForRequest(req) });
}

export function trustedClientIp(req: Request): string {
  const edgeIp = req.headers.get("cf-connecting-ip")?.trim();
  if (edgeIp) return edgeIp.slice(0, 64);

  // Proxies append the connecting address to the end of X-Forwarded-For.
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    const addresses = forwarded.split(",");
    const proxyAddress = addresses[addresses.length - 1]?.trim();
    if (proxyAddress) return proxyAddress.slice(0, 64);
  }
  return "unknown";
}

export function createInMemoryRateLimiter(
  maxRequests: number,
  windowMs: number,
  maxBuckets = 5000,
): (key: string, now?: number) => boolean {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  return (key, now = Date.now()) => {
    const bucket = buckets.get(key);
    if (bucket && bucket.resetAt > now) {
      if (bucket.count >= maxRequests) return false;
      bucket.count++;
      return true;
    }

    if (!bucket && buckets.size >= maxBuckets) {
      for (const [existingKey, existingBucket] of buckets) {
        if (existingBucket.resetAt <= now) buckets.delete(existingKey);
        if (buckets.size < maxBuckets) break;
      }
      if (buckets.size >= maxBuckets) return false;
    }

    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  };
}

export async function readJsonBody(
  req: Request,
  maxBytes: number,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const contentType = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return { ok: false };

  const declaredLengthHeader = req.headers.get("content-length");
  if (declaredLengthHeader !== null) {
    const declaredLength = Number(declaredLengthHeader);
    if (!Number.isFinite(declaredLength) || declaredLength < 0 || declaredLength > maxBytes) {
      return { ok: false };
    }
  }

  const reader = req.body?.getReader();
  if (!reader) return { ok: false };
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  } finally {
    reader.releaseLock();
  }
}