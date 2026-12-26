import { describe, expect, it, vi } from "vitest";
import { createRuntime } from "../src/index.js";
import { MAX_BODY, MAX_ENTRIES } from "../src/observe/cache.js";
import { rebuildRequest } from "../src/observe/fetch.js";
import { FakeClock, ManualDecider, ScriptedDecider, defaultScript, setup } from "./helpers.js";

describe("fetch observer", () => {
  it("plain traffic makes no model call (triage neutrality)", async () => {
    const { rt, clock, server, fetch, decider } = setup();
    server.on("GET", "/api/a", { body: 1, latency: 40 });
    server.on("GET", "/api/b", { body: 2, latency: 40 });
    const s = rt.atom("s", { a: 0, b: 0 });
    for (let i = 0; i < 3; i++) {
      rt.user({ kind: "click", target: `button "${i}"` }, () => {
        void (async () => {
          const a = (await (await fetch("/api/a")).json()) as number;
          s.set((v) => ({ ...v, a }));
          const b = (await (await fetch("/api/b")).json()) as number;
          s.set((v) => ({ ...v, b }));
        })();
      });
      await clock.advance(5000);
    }
    expect(s.get()).toEqual({ a: 1, b: 2 });
    expect(decider.calls.length).toBe(0);
    expect(rt.decisions().length).toBe(0);
  });

  it("app reads its own response body; GenClass reads a clone", async () => {
    const { clock, server, fetch } = setup();
    server.on("GET", "/api/x", { body: { hello: "world" }, latency: 10 });
    const p = fetch("/api/x");
    await clock.advance(20);
    const res = await p;
    const c = res.clone();
    expect(await res.json()).toEqual({ hello: "world" });
    expect(await c.text()).toBe('{"hello":"world"}');
    expect(res.headers.get("x-genclass")).toBeNull();
  });

  it("coalesce: a duplicate POST in flight reuses the first response", async () => {
    const { rt, clock, server, fetch, decider } = setup({ script: defaultScript({ request: { diagnosis: "duplicate", action: "coalesce" } }) });
    server.on("POST", "/api/orders", ({ n }) => ({ status: 201, body: { order: n }, latency: 200 }));
    const out: unknown[] = [];
    const submit = () =>
      rt.user({ kind: "click", target: 'button "Place order"' }, () => {
        void fetch("/api/orders", { method: "POST", body: JSON.stringify({ sku: "A1", qty: 1 }) }).then(async (r) => {
          out.push({ status: r.status, mark: r.headers.get("x-genclass"), body: await r.json() });
        });
      });
    submit();
    await clock.advance(90);
    submit();
    await clock.advance(1000);
    expect(server.hits.get("POST /api/orders")).toBe(1);
    expect(out).toEqual([
      { status: 201, mark: null, body: { order: 1 } },
      { status: 201, mark: "coalesced", body: { order: 1 } },
    ]);
    const req = decider.calls.find((c) => c.trigger === "request")!;
    expect(Object.keys((req.questions.action as { criteria: object }).criteria)).toContain("coalesce");
    const a = rt.interventions()[0];
    expect(a.action).toBe("coalesce");
    expect(a.tier).toBe("guard");
    expect(a.changed).toMatch(/reused the 201 response of the identical request #\d+/);
  });

  it("coalesce: the first request hangs; a repeat that is safe waits only as long as the endpoint usually needs", async () => {
    for (const [method, headers, usual, sentAt] of [
      ["GET", {}, 0, 3000],
      ["GET", {}, 100, 1000],
      ["POST", { "Idempotency-Key": "k1" }, 0, 3000],
      ["POST", {}, 0, 8000 + 90],
    ] as const) {
      const { rt, clock, server, fetch } = setup({ triage: "always", script: defaultScript({ request: { diagnosis: "duplicate", action: "coalesce" } }) });
      server.on("GET", "/api/seen", { body: 1, latency: usual });
      const at: number[] = [];
      let t0 = 0;
      let hang = false;
      server.on(method, "/api/x", ({ n }) => (at.push(clock.now() - t0), { body: { n }, latency: hang ? (at.length === 1 ? 60_000 : 100) : usual }));
      const go = () => rt.user({ kind: "click", target: 'button "Load"' }, () => void fetch("/api/x", { method, headers, ...(method === "POST" ? { body: "{}" } : {}) }).catch(() => 0));
      for (let i = 0; usual && i < 6; i++) {
        go();
        await clock.advance(20_000);
      }
      at.length = 0;
      hang = true;
      t0 = clock.now();
      go();
      await clock.advance(90);
      go();
      await clock.advance(20_000);
      expect(at.length, `${method} ${usual}`).toBeGreaterThanOrEqual(2);
      expect(Math.abs(at[1]! - sentAt), `${method} ${usual}: ${at}`).toBeLessThanOrEqual(5);
      rt.destroy();
    }
  });

  it("block answers 503 with x-genclass: blocked (heal mode)", async () => {
    const { clock, server, fetch } = setup({ mode: "heal", triage: "always", script: defaultScript({ request: { diagnosis: "overload", action: "block" } }) });
    server.on("GET", "/api/poll", { body: 1, latency: 10 });
    const p = fetch("/api/poll");
    await clock.advance(50);
    const r = await p;
    expect(r.status).toBe(503);
    expect(r.headers.get("x-genclass")).toBe("blocked");
    expect(server.hits.get("GET /api/poll") ?? 0).toBe(0);
  });

  it("guard mode never runs heal-tier actions", async () => {
    const { rt, clock, server, fetch } = setup({ mode: "guard", triage: "always", script: defaultScript({ request: { diagnosis: "overload", action: "block" } }) });
    server.on("GET", "/api/poll", { body: 1, latency: 10 });
    const p = fetch("/api/poll");
    await clock.advance(50);
    expect((await p).status).toBe(200);
    const d = rt.decisions()[0];
    expect(d.action).toBe("block");
    expect(d.executed).toBe(false);
    expect(d.reason).toMatch(/guard mode does not allow heal-tier actions/);
  });

  it("serve_cached answers from the last good GET response, while the endpoint fails", async () => {
    const { clock, server, fetch, decider } = setup({ mode: "heal", triage: "always" });
    server.on("GET", "/api/cfg", ({ n }) => ({ status: n === 3 ? 503 : 200, body: { v: n }, latency: 20 }));
    const first = fetch("/api/cfg");
    await clock.advance(100);
    expect(await (await first).json()).toEqual({ v: 1 });
    decider.script = defaultScript({ request: { diagnosis: "failing", action: "serve_cached" } });
    const get = async () => {
      const p = fetch("/api/cfg");
      await clock.advance(100);
      const r = await p;
      return [r.headers.get("x-genclass"), r.ok && ((await r.json()) as { v: number }).v];
    };
    expect(await get()).toEqual([null, 2]); // an endpoint that answers is asked, however old the copy
    expect(await get()).toEqual([null, false]);
    expect(await get()).toEqual(["cached", 2]);
    expect(server.hits.get("GET /api/cfg")).toBe(3);
  });

  it("an abort during the pause before a retry reaches the app at once", async () => {
    const { clock, server, fetch, decider } = setup({ mode: "heal", triage: "always" });
    server.on("GET", "/api/slow", { status: 503, latency: 100 });
    decider.script = defaultScript({ failure: { diagnosis: "transient", action: "retry" } });
    const c = new AbortController();
    let at = 0;
    const p = fetch("/api/slow", { signal: c.signal }).catch((e: Error) => ((at = clock.t), e.name));
    await clock.advance(180);
    c.abort();
    const t0 = clock.t;
    await clock.advance(1000);
    expect(await p).toBe("AbortError");
    expect(at - t0).toBeLessThan(5);
    expect(server.hits.get("GET /api/slow")).toBe(1);
  });

  it("delay waits min(250 ms · 2^streak, 8 s) before sending", async () => {
    const { clock, server, fetch } = setup({ triage: "always", script: defaultScript({ request: { diagnosis: "overload", action: "delay" } }) });
    server.on("GET", "/api/x", { body: 1, latency: 10 });
    const t0 = clock.now();
    const p = fetch("/api/x");
    await clock.advance(1000);
    await p;
    expect(server.log[0].t - t0).toBe(250);
  });

  it("failure: retry re-issues the request with backoff; the app sees the retry's result", async () => {
    const { rt, clock, server, fetch } = setup({ mode: "heal", script: defaultScript({ failure: { diagnosis: "failing", action: "retry" } }) });
    server.on("GET", "/api/flaky", ({ n }) => (n === 1 ? { status: 503, body: { err: 1 }, latency: 30 } : { status: 200, body: { ok: true }, latency: 30 }));
    const p = fetch("/api/flaky");
    await clock.advance(1000);
    const r = await p;
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(server.hits.get("GET /api/flaky")).toBe(2);
    // backoff 200 ms after the first failure (attempt 1)
    expect(server.log[1].t - server.log[0].t).toBe(30 + 200);
    const ops = [...rt.ops.byId.values()].filter((o) => o.name === "GET /api/flaky");
    expect(ops.map((o) => o.attempt)).toEqual([1, 2]);
    expect(rt.interventions()[0].action).toBe("retry");
  });

  it("failure: retry is not offered when the body cannot be replayed", async () => {
    const { clock, server, fetch, decider } = setup({ mode: "heal" });
    server.on("POST", "/api/up", { status: 500, latency: 10 });
    const stream = new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array([1, 2])), c.close()) });
    const p = fetch("/api/up", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    await clock.advance(100);
    expect((await p).status).toBe(500);
    const f = decider.calls.find((c) => c.trigger === "failure")!;
    const q = f.questions.action as { criteria: Record<string, string> } | undefined;
    expect(q ? Object.keys(q.criteria) : []).not.toContain("retry");
  });

  it("failure: a network error is held then delivered as the original rejection", async () => {
    const { clock, server, fetch, decider } = setup();
    server.on("GET", "/api/down", { error: "network", latency: 10 });
    const p = fetch("/api/down");
    let err: unknown;
    p.catch((e) => (err = e));
    await clock.advance(100);
    expect(err).toBeInstanceOf(TypeError);
    expect(decider.calls.some((c) => c.trigger === "failure")).toBe(true);
  });

  it("failure gate fails open after the hold budget (heal mode: retry is permitted, so the failure is held)", async () => {
    const manual = new ManualDecider();
    const { clock, server, fetch } = setup({ decider: manual, mode: "heal" });
    server.on("GET", "/api/e", { status: 500, latency: 10 });
    let status = 0;
    void fetch("/api/e").then((r) => (status = r.status));
    await clock.advance(10 + 299);
    expect(status).toBe(0);
    await clock.advance(2);
    expect(status).toBe(500);
  });

  it("request gate fails open after the hold budget", async () => {
    const manual = new ManualDecider();
    const { clock, server, fetch } = setup({ decider: manual, triage: "always" });
    server.on("GET", "/api/x", { body: 1, latency: 10 });
    const t0 = clock.now();
    const p = fetch("/api/x");
    await clock.advance(500);
    await p;
    expect(server.log[0].t - t0).toBe(300);
  });

  it("stall: hedge sends a second identical request and the first answer wins", async () => {
    const { rt, clock, server, fetch } = setup({ mode: "heal", script: defaultScript({ stall: { diagnosis: "slow", action: "hedge" } }) });
    server.on("GET", "/api/report", ({ n }) => ({ body: { n }, latency: n === 6 ? 20_000 : 50 }));
    for (let i = 0; i < 5; i++) {
      const p = fetch("/api/report");
      await clock.advance(100);
      await p;
    }
    const t0 = clock.now();
    let got: unknown;
    void fetch("/api/report").then(async (r) => (got = await r.json()));
    await clock.advance(1000);
    expect(got).toEqual({ n: 7 });
    expect(clock.now() - t0).toBeLessThan(20_000);
    const st = rt.decisions().find((d) => d.trigger === "stall")!;
    expect(st.action).toBe("hedge");
    expect(rt.interventions().some((a) => a.action === "hedge")).toBe(true);
  });

  it("aborting before send rejects with the signal's reason and records aborted", async () => {
    const { rt, clock, server, fetch } = setup();
    server.on("GET", "/api/x", { body: 1, latency: 100 });
    const ac = new AbortController();
    const p = fetch("/api/x", { signal: ac.signal });
    let err: unknown;
    p.catch((e) => (err = e));
    await clock.advance(10);
    ac.abort();
    await clock.advance(200);
    expect((err as Error).name).toBe("AbortError");
    const op = [...rt.ops.byId.values()].find((o) => o.kind === "fetch")!;
    expect(op.status).toBe("aborted");
  });

  it("TimeoutError aborts are failures (timeout)", async () => {
    const { rt, clock, server, fetch, decider } = setup();
    server.on("GET", "/api/slow", { body: 1, latency: 5000 });
    const ac = new AbortController();
    const p = fetch("/api/slow", { signal: ac.signal });
    p.catch(() => undefined);
    await clock.advance(100);
    ac.abort(new DOMException("timed out", "TimeoutError"));
    await clock.advance(400);
    const op = [...rt.ops.byId.values()].find((o) => o.kind === "fetch")!;
    expect(op.code).toBe("timeout");
    expect(decider.calls.some((c) => c.trigger === "failure")).toBe(true);
  });

  it("the response cache keeps ≤ 64 entries and skips bodies over 256 KB", async () => {
    const { rt, clock, server, fetch } = setup();
    server.on("GET", "/api/big", { body: "x".repeat(MAX_BODY + 10), latency: 5 });
    server.on("GET", "/api/item", ({ url }) => ({ body: { id: url.searchParams.get("id") }, latency: 5 }));
    const big = fetch("/api/big");
    await clock.advance(50);
    await (await big).text();
    for (let i = 0; i < MAX_ENTRIES + 6; i++) {
      const p = fetch(`/api/item?id=${i}`);
      await clock.advance(20);
      await (await p).json();
    }
    const ids = [...rt.ops.byId.values()].filter((o) => o.kind === "fetch").map((o) => o.identity!);
    const cached = ids.filter((id) => rt.cache.peek(id));
    expect(cached.length).toBe(MAX_ENTRIES);
    expect(rt.cache.peek(ids[0])).toBeUndefined();
  });

  it("a request without cookies, or one that bypasses the cache, is not identical to the default one", async () => {
    const { rt, clock, server, fetch } = setup();
    server.on("GET", "/api/me", { body: { name: "Ana" }, latency: 5 });
    for (const init of [undefined, { credentials: "same-origin", cache: "default" }, { credentials: "omit" }, { cache: "reload" }] as const) {
      const p = fetch("/api/me", init);
      await clock.advance(20);
      await p;
    }
    const ids = [...rt.ops.byId.values()].filter((o) => o.kind === "fetch").map((o) => o.identity!);
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(3);
  });

  it("two forms whose fields only look alike when joined are not identical", async () => {
    const { rt, clock, server, fetch } = setup();
    server.on("POST", "/api/form", { body: {}, latency: 5 });
    const form = (o: Record<string, string>) => Object.entries(o).reduce((f, [k, v]) => (f.append(k, v), f), new FormData());
    for (const o of [{ a: "1&b=2" }, { a: "1", b: "2" }, { a: "1", b: "2" }]) {
      const p = fetch("/api/form", { method: "POST", body: form(o as Record<string, string>) });
      await clock.advance(20);
      await p;
    }
    const ids = [...rt.ops.byId.values()].filter((o) => o.kind === "fetch").map((o) => o.identity!);
    expect(ids[1]).not.toBe(ids[0]);
    expect(ids[2]).toBe(ids[1]);
  });

  describe("a held request is sent with what the app passed, whatever the app does with it afterwards", () => {
    type Sent = { body: unknown; headers: Record<string, string>; at: number };
    /** A network that reads the body and the headers during the call, as a browser does. */
    const app = (o: { hold: number; mode?: "guard" | "heal" | "observe"; status?: (n: number) => number; script?: ReturnType<typeof defaultScript> }) => {
      const sent: Sent[] = [];
      const clock = new FakeClock();
      const read = (b: unknown): unknown =>
        b instanceof URLSearchParams ? b.toString() : b instanceof FormData ? [...b].map((e) => e.join("=")).join("&") : b instanceof ArrayBuffer || ArrayBuffer.isView(b) ? [...new Uint8Array(ArrayBuffer.isView(b) ? b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) : b)].join() : b;
      const net = (u: unknown, init?: RequestInit) => {
        sent.push({ body: read(init?.body), headers: Object.fromEntries(new Headers(init?.headers ?? (u as Request).headers)), at: clock.now() });
        const status = o.status?.(sent.length) ?? 200;
        return new Promise<Response>((ok) => clock.setTimeout(() => ok(new Response("{}", { status, headers: { "content-type": "application/json" } })), 300));
      };
      const answer = o.script ?? defaultScript();
      const slow = {
        status: { state: "ready" as const, model: "slow" },
        ready: () => Promise.resolve(),
        evaluate: (r: Parameters<typeof answer>[0]) => new Promise<never>((ok) => clock.setTimeout(() => ok(answer(r) as never), o.hold)),
      };
      const g: Record<string, unknown> = { fetch: net, Response, Request, location: { href: "http://app.test/" } };
      const rt = createRuntime({ clock, global: g, decider: slow, mode: o.mode ?? "guard", triage: "always", report: "silent", policy: { holdBudgetMs: 400 }, observe: { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false } });
      return { rt, clock, sent, fetch: g.fetch as typeof fetch };
    };

    it("one URLSearchParams, FormData, buffer or header object filled again for each row", async () => {
      const kinds: Record<string, () => { init: RequestInit; set: (i: number) => void; want: (i: number) => unknown; of?: (s: Sent) => unknown }> = {
        URLSearchParams: () => {
          const body = new URLSearchParams();
          return { init: { body }, set: (i) => body.set("id", `${i}`), want: (i) => `id=${i}` };
        },
        FormData: () => {
          const body = new FormData();
          return { init: { body }, set: (i) => body.set("id", `${i}`), want: (i) => `id=${i}` };
        },
        view: () => {
          const all = new Uint8Array([9, 0, 9]);
          return { init: { body: all.subarray(1, 2) }, set: (i) => void (all[1] = i), want: (i) => `${i}` };
        },
        ArrayBuffer: () => {
          const body = new ArrayBuffer(1);
          return { init: { body }, set: (i) => void (new Uint8Array(body)[0] = i), want: (i) => `${i}` };
        },
        headers: () => {
          const headers = new Headers();
          return { init: { body: "x", headers }, set: (i) => headers.set("x-row", `${i}`), want: (i) => `${i}`, of: (s) => s.headers["x-row"] };
        },
        "plain init": () => {
          const init: RequestInit = { headers: { "x-row": "" } };
          return { init, set: (i) => ((init.body = `row ${i}`), ((init.headers as Record<string, string>)["x-row"] = `${i}`)), want: (i) => `row ${i} ${i}`, of: (s) => `${s.body} ${s.headers["x-row"]}` };
        },
      };
      for (const mode of ["observe", "guard"] as const)
        for (const [name, make] of Object.entries(kinds)) {
          const a = app({ hold: 50, mode });
          const k = make();
          k.init.method = "POST";
          for (const i of [1, 2, 3]) {
            k.set(i);
            void a.fetch("/row", k.init);
          }
          expect(a.sent.length, `${mode} ${name}`).toBe(mode === "guard" ? 0 : 3); // held, or there would be nothing to test
          await a.clock.advance(3000);
          expect(a.sent.map(k.of ?? ((s) => s.body)), `${mode} ${name}`).toEqual([1, 2, 3].map(k.want));
          a.rt.destroy();
        }
    });

    it("a retry sends it once more, not what the object holds by then", async () => {
      const a = app({ hold: 5, mode: "heal", status: (n) => (n === 1 ? 503 : 200), script: defaultScript({ failure: { diagnosis: "transient", action: "retry" } }) });
      const body = new URLSearchParams("id=1");
      const headers = new Headers({ "x-row": "1" });
      const p = a.fetch("/row", { method: "PUT", body, headers });
      body.set("id", "2");
      headers.set("x-row", "2");
      await a.clock.advance(5000);
      expect((await p).status).toBe(200);
      expect(a.sent.map((s) => [s.body, s.headers["x-row"]])).toEqual([["id=1", "1"], ["id=1", "1"]]);
    });

    it("a Request whose headers change after the call", async () => {
      const a = app({ hold: 50 });
      const r = new Request("http://app.test/row", { headers: { "x-row": "1" } });
      void a.fetch(r);
      r.headers.set("x-row", "2");
      expect(a.sent).toHaveLength(0);
      await a.clock.advance(1000);
      expect(a.sent.map((s) => s.headers["x-row"])).toEqual(["1"]);
    });

    it("what cannot be copied cheaply is sent at once, as it is, and never again", async () => {
      const stream = () => new ReadableStream({ start: (c) => c.close() });
      for (const body of [stream(), new Uint8Array(5_000_000)]) {
        const a = app({ hold: 50, mode: "heal", status: () => 503, script: defaultScript({ failure: { diagnosis: "transient", action: "retry" } }) });
        const p = a.fetch("/upload", { method: "PUT", body, duplex: "half" } as RequestInit);
        expect(a.sent).toHaveLength(1);
        await a.clock.advance(5000);
        expect([(await p).status, a.sent.length]).toEqual([503, 1]);
      }
    });
  });

  it("destroy() restores the original fetch", () => {
    const { rt, g, server } = setup();
    expect(g.fetch).not.toBe(server.fetch);
    rt.destroy();
    expect(g.fetch).toBe(server.fetch);
  });
});

describe("fetch observer: Request objects with bodies (one clone; replays come from the identity bytes)", () => {
  const ONLY_FETCH = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false };

  it("a small body is cloned exactly once; retry re-sends the same bytes and headers (no second clone kept alive)", async () => {
    const seen: { body: string; ct: string | null; key: string | null; method: string }[] = [];
    const clock = new FakeClock();
    // the network reads the app's own Request (like a browser); the first attempt fails
    const g: Record<string, unknown> = {
      fetch: async (input: unknown) => {
        const r = input as Request;
        seen.push({ body: await r.text(), ct: r.headers.get("content-type"), key: r.headers.get("idempotency-key"), method: r.method });
        return new Response("{}", { status: seen.length === 1 ? 500 : 201, headers: { "content-type": "application/json" } });
      },
      Response,
      location: { href: "http://app.test/", pathname: "/", search: "" },
    };
    const decider = new ScriptedDecider(defaultScript({ failure: { diagnosis: "transient", action: "retry" } }));
    const rt = createRuntime({ clock, global: g, decider, mode: "heal", triage: "always", report: "silent", observe: ONLY_FETCH });
    const spy = vi.spyOn(Request.prototype, "clone");
    try {
      const req = new Request("http://app.test/api/orders", { method: "POST", body: '{"sku":"A1","qty":2}', headers: { "content-type": "application/json", "Idempotency-Key": "k-1" } });
      const p = (g.fetch as typeof fetch)(req);
      await clock.advance(2000);
      const r = await p;
      expect(r.status).toBe(201);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(seen).toEqual([
        { body: '{"sku":"A1","qty":2}', ct: "application/json", key: "k-1", method: "POST" },
        { body: '{"sku":"A1","qty":2}', ct: "application/json", key: "k-1", method: "POST" },
      ]);
      expect(rt.interventions().map((a) => a.action)).toEqual(["retry"]);
    } finally {
      spy.mockRestore();
      rt.destroy();
    }
  });

  it("two Request objects with the same small body are identical (coalesce still works from the single clone)", async () => {
    const { rt, clock, server, fetch } = setup({ script: defaultScript({ request: { diagnosis: "duplicate", action: "coalesce" } }) });
    server.on("POST", "/api/orders", ({ n }) => ({ status: 201, body: { order: n }, latency: 200 }));
    const out: { mark: string | null; body: unknown }[] = [];
    const submit = () =>
      rt.user({ kind: "click", target: 'button "Place order"' }, () => {
        const req = new Request("http://app.test/api/orders", { method: "POST", body: JSON.stringify({ sku: "A1", qty: 1 }), headers: { "content-type": "application/json" } });
        void fetch(req as unknown as string).then(async (r) => out.push({ mark: r.headers.get("x-genclass"), body: await r.json() }));
      });
    submit();
    await clock.advance(90);
    submit();
    await clock.advance(1000);
    expect(server.hits.get("POST /api/orders")).toBe(1);
    expect(out).toEqual([
      { mark: null, body: { order: 1 } },
      { mark: "coalesced", body: { order: 1 } },
    ]);
  });

  it("a body the content-length says is over 64 KB is never cloned and not replayable: no second copy, no retry", async () => {
    const { clock, server, fetch, decider } = setup({ mode: "heal", triage: "always", script: defaultScript({ failure: { diagnosis: "transient", action: "retry" } }) });
    server.on("PUT", "/api/upload", { status: 500, body: {}, latency: 10 });
    let clones = 0;
    // a Request-like upload (what axios's fetch adapter or ky hand to fetch), its length known up front
    const big = {
      url: "http://app.test/api/upload",
      method: "PUT",
      headers: new Headers({ "content-length": "70000", "content-type": "application/octet-stream" }),
      body: {},
      clone() {
        clones++;
        return this;
      },
    };
    const p = fetch(big as unknown as string);
    await clock.advance(2000);
    expect((await p).status).toBe(500);
    expect(clones).toBe(0);
    expect(server.hits.get("PUT /api/upload")).toBe(1);
    const f = decider.calls.find((c) => c.trigger === "failure")!;
    const q = f.questions.action as { criteria: Record<string, string> } | undefined;
    expect(q ? Object.keys(q.criteria) : []).not.toContain("retry");
  });

  it("a body of unknown length that turns out larger than 64 KB: the single clone is cancelled, not replayable, never identical", async () => {
    const { clock, server, fetch, decider, rt } = setup({ mode: "heal", triage: "always", script: defaultScript({ failure: { diagnosis: "transient", action: "retry" } }) });
    server.on("PUT", "/api/upload", { status: 500, body: {}, latency: 10 });
    const spy = vi.spyOn(Request.prototype, "clone");
    try {
      const mk = () => new Request("http://app.test/api/upload", { method: "PUT", body: "x".repeat(70_000) });
      const p1 = fetch(mk() as unknown as string);
      const p2 = fetch(mk() as unknown as string);
      await clock.advance(2000);
      expect((await p1).status).toBe(500);
      expect((await p2).status).toBe(500);
      expect(spy).toHaveBeenCalledTimes(2); // one clone per request, none kept for replays
      expect(server.hits.get("PUT /api/upload")).toBe(2); // no retry
      const f = decider.calls.find((c) => c.trigger === "failure")!;
      const q = f.questions.action as { criteria: Record<string, string> } | undefined;
      expect(q ? Object.keys(q.criteria) : []).not.toContain("retry");
      const ids = [...rt.ops.byId.values()].filter((o) => o.kind === "fetch").map((o) => o.identity);
      expect(ids).toHaveLength(2);
      expect(ids[0]).not.toBe(ids[1]); // the bytes were not read in full: a unique identity each
    } finally {
      spy.mockRestore();
    }
  });

  it("rebuildRequest copies the URL, method, headers and fields with the given bytes; it never reads the original", async () => {
    const orig = new Request("http://app.test/api/items/7", { method: "PUT", body: "abc", headers: { "content-type": "text/plain", "idempotency-key": "k" }, credentials: "omit", cache: "no-store", redirect: "manual", keepalive: false });
    const r = rebuildRequest(Request, orig, new TextEncoder().encode("abc"))!;
    expect(orig.bodyUsed).toBe(false);
    expect([r.url, r.method, r.headers.get("content-type"), r.headers.get("idempotency-key"), r.credentials, r.cache, r.redirect]).toEqual(["http://app.test/api/items/7", "PUT", "text/plain", "k", "omit", "no-store", "manual"]);
    expect(await r.text()).toBe("abc");
    // also from a Request whose body the first send already consumed
    await orig.text();
    expect(orig.bodyUsed).toBe(true);
    const r2 = rebuildRequest(Request, orig, new TextEncoder().encode("abc"))!;
    expect(await r2.text()).toBe("abc");
  });
});
