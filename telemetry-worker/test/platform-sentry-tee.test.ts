// The copy of a Sentry envelope to the app's own Sentry project (src/platform/sentry-tee.ts): the request it makes
// (address, headers, the same bytes), the DSNs it refuses (not https, private or internal hosts, GenClass itself), and
// what it answers when Sentry is slow, down or says no. It never throws.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import { parseUpstreamDsn, TEE_CLIENT, TEE_HEADER, TEE_TIMEOUT_MS, teeEnvelope, type TeeOptions, type UpstreamDsn } from "../src/platform/sentry-tee.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const KEY = "0123456789abcdef0123456789abcdef";
const DSN = `https://${KEY}@o4504123.ingest.us.sentry.io/4504123456789`;
const ENVELOPE_URL = "https://o4504123.ingest.us.sentry.io/api/4504123456789/envelope/";
// what a Sentry SDK pointed at GenClass sends: its header's dsn and trace.public_key name GenClass, not the app's Sentry
const BODY =
  '{"event_id":"9ec79c33ec9942ab8353589fcb2e04dc","sent_at":"2026-12-05T12:00:00.000Z","sdk":{"name":"sentry.javascript.browser","version":"8.40.0"},' +
  '"dsn":"https://gc_AbCdEfGhIjKlMnOpQrStUv@ingest.genclass.dev/1","trace":{"trace_id":"771a43a4192642f0b136d5159a501700","public_key":"gc_AbCdEfGhIjKlMnOpQrStUv"}}\n' +
  '{"type":"event"}\n{"exception":{"values":[{"type":"TypeError","value":"x is undefined"}]},"platform":"javascript"}';

interface Call {
  url: string;
  init: RequestInit;
}

/** A fetch that records what it was given and answers `status`. */
function recorder(status = 200, body: BodyInit | null = '{"id":"9ec79c33ec9942ab8353589fcb2e04dc"}'): { calls: Call[]; fetchFn: typeof fetch } {
  const calls: Call[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(body, { status });
  }) as typeof fetch;
  return { calls, fetchFn };
}

const opts = (o: Partial<TeeOptions> = {}): TeeOptions => ({ contentEncoding: null, contentType: "application/x-sentry-envelope", upstreamDsn: DSN, ...o });
const headersOf = (c: Call): Record<string, string> => c.init.headers as Record<string, string>;

describe("the copy: the request (docs/platform/PROTOCOL.md section 6)", () => {
  it("posts the same bytes to the app's own Sentry envelope endpoint with its key in X-Sentry-Auth", async () => {
    const raw = enc.encode(BODY);
    const before = raw.slice();
    const { calls, fetchFn } = recorder();
    const r = await teeEnvelope(raw, opts({ fetchFn, clientName: "sentry.javascript.browser/8.40.0" }));
    expect(r).toEqual({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
    const [c] = calls;
    expect(c!.url).toBe(ENVELOPE_URL);
    expect(c!.init.method).toBe("POST");
    expect(c!.init.redirect).toBe("manual");
    expect(c!.init.signal).toBeInstanceOf(AbortSignal);
    expect(headersOf(c!)).toEqual({
      "content-type": "application/x-sentry-envelope",
      "x-sentry-auth": `Sentry sentry_version=7, sentry_key=${KEY}, sentry_client=sentry.javascript.browser/8.40.0`,
      "user-agent": "genclass-tee/1 (+https://genclass.dev)",
      [TEE_HEADER]: "1",
    });
    // the very bytes, not a copy that could differ: the envelope's own dsn still names GenClass
    expect(c!.init.body).toBe(raw);
    expect(raw).toEqual(before);
    expect(dec.decode(c!.init.body as Uint8Array)).toBe(BODY);
    expect(dec.decode(c!.init.body as Uint8Array)).toContain('"dsn":"https://gc_AbCdEfGhIjKlMnOpQrStUv@ingest.genclass.dev/1"');
  });

  it("passes a compressed body on still compressed, with the same Content-Encoding (sentry-python gzips)", async () => {
    const raw = gzipSync(enc.encode(BODY));
    const { calls, fetchFn } = recorder();
    const r = await teeEnvelope(raw, opts({ fetchFn, contentEncoding: "gzip", clientName: "sentry.python/2.19.0" }));
    expect(r.ok).toBe(true);
    const h = headersOf(calls[0]!);
    expect(h["content-encoding"]).toBe("gzip");
    expect(h["x-sentry-auth"]).toBe(`Sentry sentry_version=7, sentry_key=${KEY}, sentry_client=sentry.python/2.19.0`);
    expect(Buffer.from(calls[0]!.init.body as Uint8Array).equals(raw)).toBe(true);
  });

  it("keeps a list of codings as it came and sends none when the request had none", async () => {
    const { calls, fetchFn } = recorder();
    await teeEnvelope(enc.encode(BODY), opts({ fetchFn, contentEncoding: "deflate, br" }));
    await teeEnvelope(enc.encode(BODY), opts({ fetchFn, contentEncoding: "" }));
    await teeEnvelope(enc.encode(BODY), opts({ fetchFn, contentEncoding: "   " }));
    await teeEnvelope(enc.encode(BODY), opts({ fetchFn }));
    expect(headersOf(calls[0]!)["content-encoding"]).toBe("deflate, br");
    for (const c of calls.slice(1)) expect("content-encoding" in headersOf(c)).toBe(false);
  });

  it("refuses a Content-Encoding that is not a list of codings, before any request", async () => {
    const { calls, fetchFn } = recorder();
    for (const bad of ["gzip\r\nx-evil: 1", "gzip\nx", "gzip;q=1", "a,b,c,d,e", "x".repeat(40)]) {
      const r = await teeEnvelope(enc.encode(BODY), opts({ fetchFn, contentEncoding: bad }));
      expect(r).toEqual({ ok: false, error: "the request's Content-Encoding is not valid" });
    }
    expect(calls).toHaveLength(0);
  });

  it("names the SDK in sentry_client only when it is a plain name, and genclass-tee/1 otherwise", async () => {
    const { calls, fetchFn } = recorder();
    for (const clientName of [undefined, "", "evil\r\nx-other: 1", "a b", "x".repeat(65), 42 as unknown as string]) {
      await teeEnvelope(enc.encode(BODY), opts({ fetchFn, clientName }));
    }
    for (const c of calls) expect(headersOf(c)["x-sentry-auth"]).toBe(`Sentry sentry_version=7, sentry_key=${KEY}, sentry_client=${TEE_CLIENT}`);
    expect(TEE_CLIENT).toBe("genclass-tee/1");
  });

  it("never sends a DSN's secret key", async () => {
    const { calls, fetchFn } = recorder();
    const r = await teeEnvelope(enc.encode(BODY), opts({ fetchFn, upstreamDsn: `https://${KEY}:s3cr3tSecretValue99@sentry.example.com/7` }));
    expect(r.ok).toBe(true);
    expect(calls[0]!.url).toBe("https://sentry.example.com/api/7/envelope/");
    expect(JSON.stringify(calls[0]!.init.headers)).not.toContain("s3cr3t");
    expect(calls[0]!.url).not.toContain("s3cr3t");
  });

  it("keeps a self-hosted Sentry's path prefix", async () => {
    const { calls, fetchFn } = recorder();
    await teeEnvelope(enc.encode(BODY), opts({ fetchFn, upstreamDsn: `https://${KEY}@errors.example.org/sentry/eu/12` }));
    expect(calls[0]!.url).toBe("https://errors.example.org/sentry/eu/api/12/envelope/");
  });

  it("posts an older SDK's one event to /store/ with its own media type", async () => {
    const { calls, fetchFn } = recorder();
    const raw = enc.encode('{"event_id":"9ec79c33ec9942ab8353589fcb2e04dc","message":"hello"}');
    await teeEnvelope(raw, opts({ fetchFn, endpoint: "store", contentType: "application/json; charset=utf-8" }));
    await teeEnvelope(raw, opts({ fetchFn, endpoint: "store", contentType: "text/plain\r\nx-evil: 1" }));
    await teeEnvelope(raw, opts({ fetchFn, endpoint: "store", contentType: null }));
    expect(calls.map((c) => c.url)).toEqual(Array(3).fill("https://o4504123.ingest.us.sentry.io/api/4504123456789/store/"));
    expect(calls.map((c) => headersOf(c)["content-type"])).toEqual(["application/json; charset=utf-8", "application/json", "application/json"]);
    expect(calls[0]!.init.body).toBe(raw);
  });

  it("sends an envelope as application/x-sentry-envelope whatever the SDK said", async () => {
    const { calls, fetchFn } = recorder();
    await teeEnvelope(enc.encode(BODY), opts({ fetchFn, contentType: "text/plain;charset=UTF-8" }));
    expect(headersOf(calls[0]!)["content-type"]).toBe("application/x-sentry-envelope");
  });

  it("sends an empty envelope too (the SDK's bytes, whatever they are)", async () => {
    const { calls, fetchFn } = recorder();
    const raw = new Uint8Array(0);
    expect((await teeEnvelope(raw, opts({ fetchFn }))).ok).toBe(true);
    expect(calls[0]!.init.body).toBe(raw);
  });
});

describe("the copy over a real fetch (a server on 127.0.0.1 standing in for Sentry)", () => {
  let server: Server | null = null;
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
    server = null;
  });

  interface Seen {
    method: string;
    path: string;
    headers: IncomingMessage["headers"];
    body: Buffer;
  }

  async function listen(answer: (path: string) => { status: number; headers?: Record<string, string> }): Promise<{ seen: Seen[]; port: number }> {
    const seen: Seen[] = [];
    server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (d: Buffer) => parts.push(d));
      req.on("end", () => {
        const path = req.url ?? "";
        seen.push({ method: req.method ?? "", path, headers: req.headers, body: Buffer.concat(parts) });
        const a = answer(path);
        res.writeHead(a.status, a.headers);
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const addr = server.address();
    return { seen, port: typeof addr === "object" && addr ? addr.port : 0 };
  }

  // the DSN's host is public, so the real fetch is pointed at the local server by path; everything else is the real fetch
  const local = (port: number): typeof fetch => ((input: RequestInfo | URL, init?: RequestInit) => fetch(`http://127.0.0.1:${port}${new URL(String(input)).pathname}`, init)) as typeof fetch;

  it("puts the same bytes and the headers on the wire", async () => {
    const { seen, port } = await listen(() => ({ status: 200 }));
    const raw = gzipSync(enc.encode(BODY));
    const r = await teeEnvelope(raw, opts({ fetchFn: local(port), contentEncoding: "gzip", clientName: "sentry.python/2.19.0" }));
    expect(r).toEqual({ ok: true, status: 200 });
    expect(seen).toHaveLength(1);
    const s = seen[0]!;
    expect(s.method).toBe("POST");
    expect(s.path).toBe("/api/4504123456789/envelope/");
    expect(s.body.equals(raw)).toBe(true);
    expect(s.headers["content-encoding"]).toBe("gzip");
    expect(s.headers["content-type"]).toBe("application/x-sentry-envelope");
    expect(s.headers["x-sentry-auth"]).toBe(`Sentry sentry_version=7, sentry_key=${KEY}, sentry_client=sentry.python/2.19.0`);
    expect(s.headers[TEE_HEADER]).toBe("1");
    expect(s.headers["user-agent"]).toBe("genclass-tee/1 (+https://genclass.dev)");
  });

  it("does not follow a redirect", async () => {
    const { seen, port } = await listen((path) => (path.startsWith("/api/") ? { status: 302, headers: { location: `/elsewhere` } } : { status: 200 }));
    const r = await teeEnvelope(enc.encode(BODY), opts({ fetchFn: local(port) }));
    expect(r).toEqual({ ok: false, status: 302, error: "Sentry answered HTTP 302" });
    expect(seen.map((s) => s.path)).toEqual(["/api/4504123456789/envelope/"]);
  });
});

describe("the copy: which DSNs it refuses", () => {
  const refused: Array<[string, unknown, string]> = [
    ["http", `http://${KEY}@o1.ingest.sentry.io/1`, "the Sentry DSN must start with https://"],
    ["an IPv4 address", `https://${KEY}@10.0.0.5/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a loopback address", `https://${KEY}@127.0.0.1/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["an IPv4 address written in hex", `https://${KEY}@0x7f.0.0.1/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["an IPv4 address written as one number", `https://${KEY}@2130706433/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["an IPv6 address", `https://${KEY}@[fd00::1]/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["IPv6 loopback", `https://${KEY}@[::1]/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["localhost", `https://${KEY}@localhost/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a .localhost name", `https://${KEY}@sentry.localhost/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a .local name", `https://${KEY}@sentry.local/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a .internal name", `https://${KEY}@sentry.corp.internal/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a name without a dot", `https://${KEY}@sentry/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a port", `https://${KEY}@sentry.example.com:9000/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["genclass.dev", `https://${KEY}@genclass.dev/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a name under genclass.dev", `https://${KEY}@ingest.genclass.dev/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["a workers.dev name", `https://${KEY}@genclass-telemetry.someone.workers.dev/1`, "the Sentry DSN's host is not a public host name on the default port"],
    ["no key", "https://o1.ingest.sentry.io/1", "the Sentry DSN names no public key"],
    ["a short key", "https://abc@o1.ingest.sentry.io/1", "the Sentry DSN names no public key"],
    ["a key with other characters", `https://${KEY.slice(0, 12)}%0d%0a@o1.ingest.sentry.io/1`, "the Sentry DSN names no public key"],
    ["no project", `https://${KEY}@o1.ingest.sentry.io/`, "the Sentry DSN names no project"],
    ["a project that is not a name", `https://${KEY}@o1.ingest.sentry.io/1%2F..`, "the Sentry DSN names no project"],
    ["a path that is too deep", `https://${KEY}@sentry.example.com/a/b/c/d/e/1`, "the Sentry DSN's path is not valid"],
    ["a path part that is not a name", `https://${KEY}@sentry.example.com/a%20b/1`, "the Sentry DSN's path is not valid"],
    ["not a URL", "not a dsn", "the Sentry DSN is not valid"],
    ["empty", "", "the Sentry DSN is not valid"],
    ["too long", `https://${KEY}@o1.ingest.sentry.io/${"1".repeat(500)}`, "the Sentry DSN is not valid"],
    ["a number", 42, "the Sentry DSN is not valid"],
    ["null", null, "the Sentry DSN is not valid"],
    ["an object", { toString: () => DSN }, "the Sentry DSN is not valid"],
  ];

  for (const [what, dsn, error] of refused) {
    it(`refuses ${what}, and teeEnvelope makes no request`, async () => {
      expect(parseUpstreamDsn(dsn)).toEqual({ error });
      const { calls, fetchFn } = recorder();
      expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn, upstreamDsn: dsn as string }))).toEqual({ ok: false, error });
      expect(calls).toHaveLength(0);
    });
  }

  it("refuses the collector's own names given in ownHosts, and names under them", async () => {
    const own = ["collector.example.net"];
    expect(parseUpstreamDsn(`https://${KEY}@collector.example.net/1`, own)).toEqual({ error: "the Sentry DSN's host is not a public host name on the default port" });
    expect(parseUpstreamDsn(`https://${KEY}@eu.collector.example.net/1`, own)).toHaveProperty("error");
    expect(parseUpstreamDsn(`https://${KEY}@other.example.net/1`, own)).not.toHaveProperty("error");
    const { calls, fetchFn } = recorder();
    expect((await teeEnvelope(enc.encode(BODY), opts({ fetchFn, upstreamDsn: `https://${KEY}@collector.example.net/1`, ownHosts: own }))).ok).toBe(false);
    expect((await teeEnvelope(enc.encode(BODY), opts({ fetchFn, upstreamDsn: DSN, ownHosts: "x" as unknown as string[] }))).ok).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("an ownHosts list with entries that are not names neither throws nor stops the copy; its names still count", async () => {
    const own = [5, null, { host: "x" }, "collector.example.net"] as unknown as string[];
    expect(() => parseUpstreamDsn(DSN, own)).not.toThrow();
    expect(parseUpstreamDsn(DSN, own)).not.toHaveProperty("error");
    expect(parseUpstreamDsn(`https://${KEY}@collector.example.net/1`, own)).toHaveProperty("error");
    const { calls, fetchFn } = recorder();
    expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn, ownHosts: own }))).toEqual({ ok: true, status: 200 });
    expect(calls).toHaveLength(1);
  });

  it("reads Sentry's own and a self-hosted DSN", () => {
    expect(parseUpstreamDsn(`  ${DSN}  `)).toEqual<UpstreamDsn>({
      key: KEY,
      host: "o4504123.ingest.us.sentry.io",
      project: "4504123456789",
      envelope: ENVELOPE_URL,
      store: "https://o4504123.ingest.us.sentry.io/api/4504123456789/store/",
    });
    expect(parseUpstreamDsn(`https://${KEY}@Sentry.Example.COM/sentry/7?x=1#y`)).toEqual<UpstreamDsn>({
      key: KEY,
      host: "sentry.example.com",
      project: "7",
      envelope: "https://sentry.example.com/sentry/api/7/envelope/",
      store: "https://sentry.example.com/sentry/api/7/store/",
    });
    // a path written with dot segments is read as the browser reads it, and never climbs above the host
    expect(parseUpstreamDsn(`https://${KEY}@sentry.example.com/a/../../9`)).toMatchObject({ envelope: "https://sentry.example.com/api/9/envelope/" });
  });
});

describe("the copy: when Sentry is slow, down or says no", () => {
  afterEach(() => vi.restoreAllMocks());

  it("gives up after timeoutMs when the fetch ignores its signal", async () => {
    let seen: AbortSignal | undefined;
    const fetchFn = ((_: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    }) as typeof fetch;
    const t0 = performance.now();
    const r = await teeEnvelope(enc.encode(BODY), opts({ fetchFn, timeoutMs: 40 }));
    const ms = performance.now() - t0;
    expect(r).toEqual({ ok: false, error: "Sentry did not answer within 0.04 s" });
    expect(seen?.aborted).toBe(true);
    expect(ms).toBeGreaterThanOrEqual(30);
    expect(ms).toBeLessThan(2000);
  });

  it("gives up after timeoutMs when the fetch honours its signal", async () => {
    const fetchFn = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true }))) as typeof fetch;
    const r = await teeEnvelope(enc.encode(BODY), opts({ fetchFn, timeoutMs: 25 }));
    expect(r).toEqual({ ok: false, error: "Sentry did not answer within 0.025 s" });
  });

  it("waits 8 s by default and keeps timeoutMs between 1 ms and 30 s", async () => {
    expect(TEE_TIMEOUT_MS).toBe(8000);
    const spy = vi.spyOn(AbortSignal, "timeout");
    const { fetchFn } = recorder();
    for (const timeoutMs of [undefined, 1e9, -5, 0, Number.NaN, Number.POSITIVE_INFINITY, 2500.4, "100" as unknown as number]) {
      await teeEnvelope(enc.encode(BODY), opts({ fetchFn, timeoutMs }));
    }
    expect(spy.mock.calls.map((c) => c[0])).toEqual([8000, 30_000, 1, 1, 8000, 8000, 2500, 8000]);
  });

  it("says Sentry could not be reached when the fetch fails", async () => {
    const rejects = (() => Promise.reject(new TypeError("fetch failed"))) as typeof fetch;
    const throws = (() => {
      throw new TypeError("Invalid URL");
    }) as unknown as typeof fetch;
    for (const fetchFn of [rejects, throws]) {
      expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn }))).toEqual({ ok: false, error: "Sentry could not be reached" });
    }
  });

  it("gives Sentry's status when it says no, and reads no further", async () => {
    for (const status of [400, 401, 403, 413, 429, 500, 503]) {
      let cancelled = false;
      const body = new ReadableStream({
        pull(ctl) {
          ctl.enqueue(enc.encode("x".repeat(1024)));
        },
        cancel() {
          cancelled = true;
        },
      });
      const fetchFn = (async () => new Response(body, { status })) as typeof fetch;
      expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn }))).toEqual({ ok: false, status, error: `Sentry answered HTTP ${status}` });
      expect(cancelled).toBe(true);
    }
  });

  it("counts any 2xx as sent", async () => {
    for (const status of [200, 202, 204]) {
      const { fetchFn } = recorder(status, status === 204 ? null : "{}");
      expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn }))).toEqual({ ok: true, status });
    }
  });

  it("never throws, whatever it is given or answered", async () => {
    const odd = (async () => ({ status: 200, body: { cancel: () => Promise.reject(new Error("gone")) } })) as unknown as typeof fetch;
    expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn: odd }))).toEqual({ ok: true, status: 200 });
    const noStatus = (async () => ({})) as unknown as typeof fetch;
    expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn: noStatus }))).toEqual({ ok: false, error: "Sentry could not be reached" });
    const nothing = (async () => undefined) as unknown as typeof fetch;
    expect(await teeEnvelope(enc.encode(BODY), opts({ fetchFn: nothing }))).toEqual({ ok: false, error: "the copy to Sentry could not be sent" });
    expect(await teeEnvelope(enc.encode(BODY), null as unknown as TeeOptions)).toEqual({ ok: false, error: "the copy to Sentry could not be sent" });
    expect(await teeEnvelope(null as unknown as Uint8Array, opts({ upstreamDsn: undefined as unknown as string }))).toEqual({ ok: false, error: "the Sentry DSN is not valid" });
  });
});
