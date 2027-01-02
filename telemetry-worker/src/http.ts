// Small HTTP helpers shared by the collector, the dashboards and the account routes. No CORS headers here: endpoints
// that are meant to be called cross-origin (ingest, anonymous project creation) add their own.

/** JSON response with the headers every dashboard and account endpoint sends. */
export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex, nofollow",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

/** Read the body with a hard byte cap (the Content-Length header may be absent or wrong). null when over the cap. */
export async function readCapped(request: Request, cap: number): Promise<Uint8Array | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > cap) return null;
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      try { await reader.cancel(); } catch { /* ignore */ }
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.byteLength; }
  return out;
}

/** The media type of a request without parameters, lower case ("" when absent). */
export function mediaType(request: Request): string {
  return (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
}

/**
 * Whether a JSON text holds more than `max` values, counted before it is parsed: a few kilobytes of gzip can hold
 * millions of empty objects, which take a hundred times their text in memory once parsed. One pass over the bytes,
 * counting what starts or parts values outside strings; it stops at the limit.
 */
export function tooManyValues(json: Uint8Array, max: number): boolean {
  let n = 0;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (c === 0x22) {
      for (i++; i < json.length && json[i] !== 0x22; i++) if (json[i] === 0x5c) i++;
    } else if ((c === 0x2c || c === 0x5b || c === 0x7b) && ++n > max) return true;
  }
  return false;
}
