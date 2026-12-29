// XMLHttpRequest with some of the actions fetch has (src/observe/xhr.ts): coalesce at the request gate, one retry of a
// failed GET or HEAD, waiting for an older answer (src/reflex/late.ts), and what each refuses. The stand-in is fake-xhr.ts.
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { Late, type LateHandle } from "../src/reflex/late.js";
import { SENSES } from "../src/reflex/senses.js";
import { createRuntime } from "../src/index.js";
import { EVENTS, makeXHR, Progress, Target, type Net } from "./fake-xhr.js";
import { FakeClock, ManualDecider, choice, defaultScript, setup, type Setup } from "./helpers.js";

const ENDS = EVENTS.slice(3);

interface App extends Setup {
  net: Net;
  xhr: () => XMLHttpRequest;
}

/** `senses`: with those of the Reflex chunk (src/reflex/senses.ts), as with the default model. */
function app(on: Net["on"], o: Parameters<typeof setup>[0] = {}, senses = false): App {
  const net = { sent: [], on } as unknown as Net;
  const XHR = makeXHR(net);
  const s = setup({ observe: { fetch: true, xhr: true, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false }, ...o, extraGlobal: { XMLHttpRequest: XHR, ProgressEvent: Progress, ...o.extraGlobal } });
  net.clock = s.clock;
  if (senses) {
    (s.decider as { senses?: boolean }).senses = true;
    s.rt.useSenses(SENSES);
  }
  return { ...s, net, xhr: () => new XHR() };
}

const coalesce = (o: Parameters<typeof setup>[0] = {}) => ({ script: defaultScript({ request: { diagnosis: "duplicate", action: "coalesce" } }), ...o });
const retry = (o: Parameters<typeof setup>[0] = {}) => ({ mode: "heal" as const, script: defaultScript({ failure: { diagnosis: "failing", action: "retry" } }), ...o });
const acts = (s: Setup) => s.rt.interventions().map((r) => [r.action, r.ok]);

const read = (x: XMLHttpRequest) => {
  try {
    return typeof x.response === "string" ? x.response : x.response instanceof ArrayBuffer ? new TextDecoder().decode(x.response) : JSON.stringify(x.response);
  } catch {
    return "throws";
  }
};

/**
 * Everything an app can see of an XHR: each event through an on* handler and a listener, with what it reads then (at
 * readyState 4, or at every step). `events` without readystatechange: an app that waits for load and error only, as axios and jQuery do.
 */
function watch(x: XMLHttpRequest, clock: FakeClock, log: string[] = [], reads: "end" | "all" | "none" = "end", events = EVENTS): string[] {
  const line = (how: string) =>
    function (this: unknown, e: Event) {
      const p = e as ProgressEvent;
      const n = p.loaded === undefined ? "" : ` ${p.loaded}/${p.total}`;
      log.push(`${clock.now() - 1000} ${how}${e.type} ${x.readyState}${n}${reads === "all" || (reads === "end" && x.readyState === 4) ? ` ${x.status} ${x.statusText} ${read(x)} ${x.getResponseHeader("content-type")}` : ""}${this === x && e.target === x && e.currentTarget === x ? "" : " WRONG TARGET"}`);
    };
  for (const t of events) {
    (x as unknown as Record<string, unknown>)[`on${t}`] = line("on");
    x.addEventListener(t, line(""));
  }
  return log;
}
const types = (log: string[]) => log.filter((l) => !/ on/.test(l)).map((l) => l.split(" ").slice(1, 3).join(""));

function send(s: App, method: string, url: string, o: { body?: string; type?: XMLHttpRequestResponseType; headers?: Record<string, string>; timeout?: number; log?: boolean; steps?: boolean } = {}) {
  const x = s.xhr();
  const log = o.log === false ? [] : watch(x, s.clock, [], "end", o.steps === false ? ENDS : EVENTS);
  x.open(method, url);
  if (o.type) x.responseType = o.type;
  if (o.timeout) x.timeout = o.timeout;
  for (const [k, v] of Object.entries(o.headers ?? {})) x.setRequestHeader(k, v);
  x.send(o.body ?? null);
  return { x, log };
}

const NATIVE = ["readystatechange1", "loadstart1", "readystatechange2", "readystatechange3", "progress3", "readystatechange4", "load4", "loadend4"];

describe("xhr actions: nothing changes when no action is chosen", () => {
  const cases: Record<string, { on: Net["on"]; run: (x: XMLHttpRequest, clock: FakeClock, log: string[]) => unknown }> = {
    "GET 200": { on: () => ({ body: '{"a":1}' }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "GET json": { on: () => ({ body: '{"a":1}' }), run: (x) => (x.open("GET", "/a"), (x.responseType = "json"), x.send()) },
    "GET in two parts": { on: () => ({ body: "abcdef", tail: 30 }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "POST with upload listeners": {
      on: () => ({ status: 201, body: "ok" }),
      run: (x, _c, log) => {
        for (const t of EVENTS) x.upload.addEventListener(t, (e) => log.push(`up ${e.type} ${(e as ProgressEvent).loaded}`));
        x.open("POST", "/a");
        x.send("hello");
      },
    },
    "GET 503": { on: () => ({ status: 503, body: "busy" }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "GET 503 in two parts": { on: () => ({ status: 503, body: "busy", tail: 40 }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "GET 500": { on: () => ({ status: 500, body: "oops" }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "GET network error": { on: () => ({ error: "before" }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "GET that breaks off": { on: () => ({ body: "abcdef", error: "after" }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "GET stopped by the browser": { on: () => ({ error: "stop" }), run: (x) => (x.open("GET", "/a"), x.send()) },
    "GET timeout": { on: () => ({ latency: 500 }), run: (x) => (x.open("GET", "/a"), (x.timeout = 120), x.send()) },
    "HEAD 502": { on: () => ({ status: 502 }), run: (x) => (x.open("HEAD", "/a"), x.send()) },
    "POST 503": { on: () => ({ status: 503, body: "busy" }), run: (x) => (x.open("POST", "/a"), x.send("{}")) },
    "PUT 502": { on: () => ({ status: 502, body: "busy" }), run: (x) => (x.open("PUT", "/a"), x.send("{}")) },
    "PUT 500 in two parts": { on: () => ({ status: 500, body: "oops", tail: 40 }), run: (x) => (x.open("PUT", "/a"), x.send("{}")) },
    "PUT 422": { on: () => ({ status: 422, body: "no" }), run: (x) => (x.open("PUT", "/a"), x.send("{}")) },
    "PUT that breaks off": { on: () => ({ body: "abcdef", error: "after" }), run: (x) => (x.open("PUT", "/a"), x.send("{}")) },
    "PUT timeout": { on: () => ({ latency: 500 }), run: (x) => (x.open("PUT", "/a"), (x.timeout = 120), x.send("{}")) },
    "DELETE network error": { on: () => ({ error: "before" }), run: (x) => (x.open("DELETE", "/a"), x.send()) },
    "sync PUT 503": { on: () => ({ status: 503, body: "busy" }), run: (x) => (x.open("PUT", "/a", false), x.send("{}")) },
    "sync GET": { on: () => ({ body: "now" }), run: (x) => (x.open("GET", "/a", false), x.send()) },
    "sync GET, asked for with 0, null or undefined": {
      on: () => ({ body: "now" }),
      run: (x) => {
        for (const no of [0, null, undefined]) (x.open as (...a: unknown[]) => void)("GET", "/a", no), x.send();
      },
    },
    "sync GET whose send() throws": {
      on: () => {
        throw new Error("NetworkError");
      },
      run: (x, _c, log) => {
        for (const url of ["/a", "/b"]) {
          x.open("GET", url, false);
          try {
            x.send();
          } catch (e) {
            log.push(`send() threw ${(e as Error).message}`);
          }
        }
      },
    },
    "send() twice, and a header after it": {
      on: () => ({ body: "a" }),
      run: (x, _c, log) => {
        x.open("POST", "/a");
        x.send("{}");
        for (const late of [() => x.send("{}"), () => x.setRequestHeader("a", "b")])
          try {
            late();
            log.push("no error");
          } catch (e) {
            log.push((e as Error).message);
          }
      },
    },
    "abort() at readyState 2 of a 503": {
      on: () => ({ status: 503, body: "busy", tail: 40 }),
      run: (x) => {
        x.addEventListener("readystatechange", () => x.readyState === 2 && x.status === 503 && x.abort());
        x.open("GET", "/a");
        x.send();
      },
    },
    "sync GET 503": { on: () => ({ status: 503, body: "busy" }), run: (x) => (x.open("GET", "/a", false), x.send()) },
    "abort in flight": { on: () => ({ latency: 200 }), run: (x, c) => (x.open("GET", "/a"), x.send(), c.setTimeout(() => x.abort(), 80)) },
    "abort before send": { on: () => ({}), run: (x) => (x.open("GET", "/a"), x.abort(), x.send()) },
    "abort after the end": { on: () => ({ body: "a" }), run: (x, c) => (x.open("GET", "/a"), x.send(), c.setTimeout(() => x.abort(), 200)) },
    "abort() in the load listener": { on: () => ({ body: "a" }), run: (x) => (x.addEventListener("load", () => x.abort()), x.open("GET", "/a"), x.send()) },
    "abort() in one of several listeners of the end": {
      on: () => ({ body: "a" }),
      run: (x, c, log) => {
        for (const at of ["readystatechange", "load"]) {
          let done = false;
          x.addEventListener(at, () => x.readyState === 4 && !done && ((done = true), x.abort()));
          for (const t of [at, "loadend"]) x.addEventListener(t, (e) => log.push(`after it ${t} ${x.readyState} ${(e as ProgressEvent).loaded}`));
          c.setTimeout(() => (x.open("GET", `/${at}`), x.send()), at === "load" ? 500 : 0);
        }
      },
    },
    "opened again in flight": { on: (_r, n) => ({ body: `answer ${n}`, latency: 100 }), run: (x, c) => (x.open("GET", "/a"), x.send(), c.setTimeout(() => (x.open("GET", "/b"), x.send()), 30)) },
    "opened again in loadend": {
      on: (_r, n) => ({ body: `answer ${n}`, ...(n === 1 ? { status: 503 } : {}) }),
      run: (x) => {
        x.addEventListener("loadend", () => (x.open("GET", "/a"), x.send()), { once: true });
        x.open("GET", "/a");
        x.send();
      },
    },
    "opened again in readyState 4": {
      on: (_r, n) => ({ body: `answer ${n}` }),
      run: (x) => {
        let again = true;
        x.addEventListener("readystatechange", () => x.readyState === 4 && again && ((again = false), x.open("GET", "/b"), x.send()));
        x.open("GET", "/a");
        x.send();
      },
    },
    "a listener removed by an earlier one": {
      on: () => ({ body: "a" }),
      run: (x, _c, log) => {
        const gone = () => log.push("removed listener ran");
        x.addEventListener("readystatechange", () => x.readyState === 4 && x.removeEventListener("load", gone));
        x.addEventListener("load", gone);
        x.addEventListener("load", { handleEvent: (e: Event) => log.push(`object ${e.type}`) });
        x.open("GET", "/a");
        x.send();
      },
    },
    "a load handler replaced at readyState 4": {
      on: () => ({ body: "a" }),
      run: (x, _c, log) => {
        x.addEventListener("readystatechange", () => x.readyState === 4 && (x.onload = () => log.push("second onload")));
        x.open("GET", "/a");
        x.send();
      },
    },
  };
  const modes: [string, Parameters<typeof setup>[0], boolean?][] = [
    ["observe", { mode: "observe" }],
    ["guard", { mode: "guard" }],
    ["heal", { mode: "heal" }],
    ["heal, everything decided", { mode: "heal", triage: "always" }],
    ["heal, with the senses", { mode: "heal", triage: "always" }, true],
  ];
  for (const [name, c] of Object.entries(cases))
    it(`${name}: same events, order, times and values as the browser's`, async () => {
      const run = async (reads: "end" | "all", o: Parameters<typeof setup>[0] | null, senses = false) => {
        const s = app(c.on, o ?? { observe: { fetch: false, xhr: false } }, senses);
        const x = s.xhr();
        const log = watch(x, s.clock, [], reads);
        c.run(x, s.clock, log);
        await s.clock.advance(2000);
        expect(acts(s)).toEqual([]);
        s.rt.destroy();
        return { log, sent: s.net.sent.map((r) => [r.method, r.url, r.t, r.headers]), end: [x.readyState, x.status, read(x), Object.keys(x).filter((k) => !k.startsWith("on") && !["upload", "timeout", "withCredentials"].includes(k))] };
      };
      for (const reads of ["end", "all"] as const) {
        const plain = await run(reads, null);
        expect(plain.log.length).toBeGreaterThan(2);
        for (const [mode, o, senses] of modes) expect(await run(reads, o, senses), `${mode}, read ${reads}`).toEqual(plain);
      }
    });
});

describe("xhr coalesce", () => {
  it("a duplicate POST in flight is not sent: status, headers, body and events are the first one's", async () => {
    const s = app(() => ({ status: 201, body: '{"order":1}', headers: { "x-order": "1" }, latency: 100 }), coalesce());
    const a = send(s, "POST", "/api/orders", { body: "{}" });
    await s.clock.advance(20);
    const b = send(s, "POST", "/api/orders", { body: "{}" });
    await s.clock.advance(500);
    expect(s.net.sent).toHaveLength(1);
    expect([b.x.readyState, b.x.status, b.x.statusText, b.x.responseText, b.x.getResponseHeader("X-Order"), b.x.responseURL]).toEqual([4, 201, "OK", '{"order":1}', "1", "http://app.test/api/orders"]);
    expect([a.x.getResponseHeader("x-genclass"), b.x.getResponseHeader("x-genclass")]).toEqual([null, "coalesced"]);
    expect(b.x.getAllResponseHeaders()).toContain("x-order: 1\r\n");
    expect(types(b.log)).toEqual(NATIVE);
    expect(types(b.log)).toEqual(types(a.log));
    // the same sizes, the same reads at every step
    const seen = (l: string[]) => l.filter((e) => !/loadstart|change 1/.test(e)).map((e) => e.replace(/^\d+ /, ""));
    expect(seen(b.log)).toEqual(seen(a.log));
    expect(acts(s)).toEqual([["coalesce", true]]);
    const op = [...s.rt.ops.byId.values()].filter((o) => o.kind === "xhr");
    expect(op.map((o) => [o.status, o.code])).toEqual([["ok", 201], ["ok", 201]]);
  });

  it("an identical GET that just finished is reused; one that finished long ago is not", async () => {
    const s = app(() => ({ body: "x" }), coalesce({ triage: "always" }));
    send(s, "GET", "/api/me");
    await s.clock.advance(100);
    const b = send(s, "GET", "/api/me");
    await s.clock.advance(10);
    expect([s.net.sent.length, b.x.status, b.x.responseText]).toEqual([1, 200, "x"]);
    await s.clock.advance(5000);
    const c = send(s, "GET", "/api/me");
    await s.clock.advance(200);
    expect([s.net.sent.length, c.x.status, c.x.getResponseHeader("x-genclass")]).toEqual([2, 200, null]);
  });

  it("only an identical request is shared: another method, body, query or header is sent", async () => {
    const s = app(() => ({ body: "x", latency: 100 }), coalesce({ triage: "always" }));
    send(s, "POST", "/api/a?q=1", { body: "1", headers: { "x-tenant": "1" } });
    send(s, "PUT", "/api/a?q=1", { body: "1", headers: { "x-tenant": "1" } });
    send(s, "POST", "/api/a?q=1", { body: "2", headers: { "x-tenant": "1" } });
    send(s, "POST", "/api/a?q=2", { body: "1", headers: { "x-tenant": "1" } });
    send(s, "POST", "/api/a?q=1", { body: "1", headers: { "x-tenant": "2" } });
    await s.clock.advance(500);
    expect(s.net.sent).toHaveLength(5);
  });

  it("only a request that reads its answer the same way is shared; what it gets is what it would have read", async () => {
    const all = ["", "text", "json", "arraybuffer", "blob", "document"] as const;
    for (const first of all)
      for (const type of all) {
        const s = app(() => ({ body: '{"a":[1,"é"]}', latency: 100 }), coalesce());
        send(s, "POST", "/api/a", { body: "{}", type: first, log: false });
        const { x } = send(s, "POST", "/api/a", { body: "{}", type, log: false });
        await s.clock.advance(200); // (100 ms after the first one, when that did not go on to another write)
        // neither waits for an answer it cannot use: a second request goes out at once
        expect(s.net.sent.map((r) => r.t - 1000), `${first} > ${type}`).toEqual(first === type && first !== "blob" && first !== "document" ? [0] : [0, 0]);
        const v = x.response as unknown;
        if (type === "json") expect(v).toEqual({ a: [1, "é"] });
        else if (type === "arraybuffer") expect(new TextDecoder().decode(v as ArrayBuffer)).toBe('{"a":[1,"é"]}');
        else if (type === "blob") expect(await (v as Blob).text()).toBe('{"a":[1,"é"]}');
        else if (type !== "document") expect([v, x.responseText]).toEqual(['{"a":[1,"é"]}', '{"a":[1,"é"]}']);
      }
  });

  it("two JSON readers do not share one object", async () => {
    const s = app(() => ({ body: '{"a":[1]}', latency: 100 }), coalesce());
    const a = send(s, "POST", "/api/a", { body: "{}", type: "json", log: false });
    a.x.addEventListener("load", () => (a.x.response as { a: number[] }).a.push(2));
    const b = send(s, "POST", "/api/a", { body: "{}", type: "json", log: false });
    await s.clock.advance(500);
    expect(b.x.response).toEqual({ a: [1] });
    expect(b.x.response).toBe(b.x.response);
  });

  it("the upload's events are told, in the browser's order", async () => {
    const s = app(() => ({ body: "ok", latency: 100 }), coalesce());
    const one = () => {
      const x = s.xhr();
      const log = watch(x, s.clock, [], "none");
      for (const t of EVENTS) x.upload.addEventListener(t, (e) => log.push(`0 up${e.type} ${(e as ProgressEvent).loaded}/${(e as ProgressEvent).total}`));
      x.open("POST", "/api/a");
      x.send("12345");
      return log;
    };
    const a = one();
    const b = one();
    await s.clock.advance(500);
    expect(s.net.sent).toHaveLength(1);
    const strip = (l: string[]) => l.map((e) => e.replace(/^\d+ /, ""));
    expect(strip(b)).toEqual(strip(a));
    expect(strip(b).filter((e) => e.startsWith("up"))).toEqual(["uploadstart 0/5", "upprogress 5/5", "upload 5/5", "uploadend 5/5"]);
  });

  it("the first one fails: the second is sent for real, and the action is recorded as failed", async () => {
    for (const bad of [{ status: 503, body: "busy" }, { error: "before" as const }]) {
      const s = app((_r, n) => (n === 1 ? { latency: 100, ...bad } : { body: "mine" }), coalesce());
      send(s, "POST", "/api/a", { body: "{}" });
      const b = send(s, "POST", "/api/a", { body: "{}" });
      await s.clock.advance(500);
      expect(s.net.sent.map((r) => r.t - 1000)).toEqual([0, 100]);
      expect([b.x.status, b.x.responseText, b.x.getResponseHeader("x-genclass")]).toEqual([200, "mine", null]);
      expect(types(b.log)).toEqual(NATIVE);
      expect(acts(s)).toEqual([["coalesce", false]]);
    }
  });

  it("the first one is aborted: the second is sent at once", async () => {
    const s = app(() => ({ body: "x", latency: 300 }), coalesce());
    const a = send(s, "POST", "/api/a", { body: "{}" });
    const b = send(s, "POST", "/api/a", { body: "{}" });
    await s.clock.advance(50);
    a.x.abort();
    await s.clock.advance(1000);
    expect(s.net.sent.map((r) => r.t - 1000)).toEqual([0, 50]);
    expect(b.x.responseText).toBe("x");
  });

  it("the first one never answers: the second waits 8 s at most, and its own timeout when that is shorter", async () => {
    const s = app((_r, n) => ({ body: "x", latency: n === 1 ? 60_000 : 50 }), coalesce());
    send(s, "POST", "/api/a", { body: "{}" });
    const b = send(s, "POST", "/api/a", { body: "{}" });
    const c = send(s, "POST", "/api/a", { body: "{}", timeout: 700 });
    await s.clock.advance(20_000);
    expect(b.x.status).toBe(200);
    expect(s.net.sent.map((r) => r.t - 1000)).toEqual([0, 8000]);
    expect([c.x.readyState, c.x.status, c.x.responseText]).toEqual([4, 0, ""]);
    expect(types(c.log).slice(-3)).toEqual(["readystatechange4", "timeout4", "loadend4"]);
    expect(c.log.at(-1)).toMatch(/^700 /);
  });

  it("abort() while it waits: the abort events, no request, nothing later", async () => {
    const s = app(() => ({ body: "x", latency: 100 }), coalesce());
    send(s, "POST", "/api/a", { body: "{}" });
    const b = send(s, "POST", "/api/a", { body: "{}" });
    await s.clock.advance(50);
    b.x.abort();
    const n = b.log.length;
    await s.clock.advance(1000);
    expect(types(b.log)).toEqual(["readystatechange1", "loadstart1", "readystatechange4", "abort4", "loadend4"]);
    expect(b.log).toHaveLength(n);
    expect([b.x.readyState, b.x.status, s.net.sent.length]).toEqual([0, 0, 1]);
  });

  it("abort() from a listener of the shared answer stops the rest of it", async () => {
    const s = app(() => ({ body: "x", latency: 100 }), coalesce());
    send(s, "POST", "/api/a", { body: "{}" });
    const b = send(s, "POST", "/api/a", { body: "{}" });
    b.x.addEventListener("readystatechange", () => b.x.readyState === 2 && b.x.abort());
    await s.clock.advance(1000);
    expect(types(b.log)).toEqual(["readystatechange1", "loadstart1", "readystatechange2", "readystatechange4", "abort4", "loadend4"]);
    expect(b.x.readyState).toBe(0);
  });

  it("opened again while it waits, and after it was answered: the new request is a normal one", async () => {
    const s = app((r) => ({ body: r.url, latency: 100 }), coalesce());
    send(s, "POST", "/api/a", { body: "{}" });
    const b = send(s, "POST", "/api/a", { body: "{}" });
    await s.clock.advance(50);
    b.x.open("GET", "/api/b");
    b.x.send();
    await s.clock.advance(1000);
    expect(b.x.responseText).toBe("http://app.test/api/b");
    expect(types(b.log)).toEqual(["readystatechange1", ...NATIVE.slice(1, 2), ...NATIVE.slice(1)]); // as in the browser: a loadstart per send(), and open() on an open XHR says nothing

    send(s, "POST", "/api/c", { body: "{}" });
    const d = send(s, "POST", "/api/c", { body: "{}" });
    await s.clock.advance(500);
    expect(d.x.getResponseHeader("x-genclass")).toBe("coalesced");
    d.log.length = 0;
    d.x.open("GET", "/api/d");
    expect([d.x.readyState, d.x.status, d.x.responseText, d.x.getResponseHeader("x-genclass")]).toEqual([1, 0, "", null]);
    d.x.send();
    await s.clock.advance(500);
    expect([d.x.responseText, d.x.getResponseHeader("x-genclass")]).toEqual(["http://app.test/api/d", null]);
    expect(types(d.log)).toEqual(NATIVE);
  });

  it("overrideMimeType() on either side: both are sent", async () => {
    for (const who of [0, 1]) {
      const s = app(() => ({ body: "x", latency: 100 }), coalesce());
      const xs = [0, 1].map((i) => {
        const x = s.xhr();
        x.open("POST", "/api/a");
        if (i === who) x.overrideMimeType("text/plain; charset=x-user-defined");
        x.send("{}");
        return x;
      });
      await s.clock.advance(1000);
      expect(s.net.sent).toHaveLength(2);
      expect(xs.map((x) => x.responseText)).toEqual(who ? ["x", "x (mime)"] : ["x (mime)", "x"]);
    }
  });

  it("observe mode and synchronous XHRs: every request is sent", async () => {
    const s = app(() => ({ body: "x", latency: 100 }), coalesce({ mode: "observe" }));
    send(s, "POST", "/api/a", { body: "{}" });
    send(s, "POST", "/api/a", { body: "{}" });
    await s.clock.advance(500);
    expect(s.net.sent).toHaveLength(2);
    const t = app(() => ({ body: "x", latency: 100 }), coalesce());
    send(t, "GET", "/api/a");
    const x = t.xhr();
    x.open("GET", "/api/a", false);
    x.send();
    expect([x.readyState, x.responseText, t.net.sent.length]).toEqual([4, "x", 2]);
  });

  it("GenClass is turned off while it waits: the request goes out", async () => {
    const s = app(() => ({ body: "x", latency: 300 }), coalesce());
    send(s, "POST", "/api/a", { body: "{}" });
    const b = send(s, "POST", "/api/a", { body: "{}" });
    await s.clock.advance(50);
    s.rt.destroy();
    await s.clock.advance(1000);
    expect(s.net.sent).toHaveLength(2);
    expect(b.x.responseText).toBe("x");
    expect(types(b.log)).toEqual(NATIVE);
  });
});

describe("xhr retry", () => {
  const bad: Record<string, Reply> = { "503": { status: 503, body: "busy" }, "502": { status: 502 }, "504": { status: 504, body: "late", tail: 30 }, "network error": { error: "before" }, timeout: { latency: 60_000 } };
  for (const [name, r] of Object.entries(bad))
    it(`${name}, then an answer: the app sees one request that worked`, async () => {
      const s = app((_r, n) => (n === 1 ? r : { body: '{"a":1}' }), retry());
      const steps = !!r.status;
      const { x, log } = send(s, "GET", "/api/a?q=1", { timeout: 1000, headers: { accept: "a/b", "x-tenant": "7" }, steps });
      x.withCredentials = true;
      let failed = 0;
      for (const t of ["error", "timeout", "abort"]) x.addEventListener(t, () => failed++);
      await s.clock.advance(5000);
      expect(s.net.sent.map((q) => [q.method, q.url, q.headers])).toEqual(Array(2).fill(["GET", "http://app.test/api/a?q=1", { accept: "a/b", "x-tenant": "7" }]));
      expect([s.net.sent[1].x.withCredentials, s.net.sent[1].x.timeout]).toEqual([true, 1000]);
      expect([x.readyState, x.status, x.responseText, x.getResponseHeader("content-type"), failed]).toEqual([4, 200, '{"a":1}', "application/json", 0]);
      expect(types(log).filter((t) => /4$/.test(t))).toEqual([...(steps ? ["readystatechange4"] : []), "load4", "loadend4"]);
      const end = log.filter((l) => / (on)?(load|loadend) 4/.test(l));
      expect(end).toHaveLength(4);
      for (const l of end) expect(l).toMatch(/ 7\/7 200 OK \{"a":1\} application\/json$/);
      expect(acts(s)).toEqual([["retry", true]]);
      const ops = [...s.rt.ops.byId.values()].filter((o) => o.kind === "xhr");
      expect(ops.map((o) => [o.status, o.attempt])).toEqual([["error", 1], ["ok", 2]]);
      expect(ops[1].cause).toBe(ops[0].id);
    });

  it("the second attempt fails too: the app gets that failure, once, and no third request is sent", async () => {
    const s = app((_r, n) => (n === 1 ? { status: 503, body: "busy" } : { error: "before" }), retry());
    const { x, log } = send(s, "GET", "/api/a");
    await s.clock.advance(5000);
    expect(s.net.sent).toHaveLength(2);
    expect([x.readyState, x.status, x.responseText]).toEqual([4, 0, ""]);
    expect(types(log).filter((t) => /4$/.test(t))).toEqual(["readystatechange4", "error4", "loadend4"]);

    const t = app((_r, n) => (n === 1 ? { error: "before" } : { status: 503, body: "busy" }), retry());
    const b = send(t, "GET", "/api/a", { steps: false });
    await t.clock.advance(5000);
    expect(t.net.sent).toHaveLength(2);
    expect([b.x.status, b.x.responseText]).toEqual([503, "busy"]);
    expect(types(b.log)).toEqual(["load4", "loadend4"]);
  });

  it("it is offered for the first failure only", async () => {
    const s = app(() => ({ status: 503 }), retry({ triage: "always" }));
    send(s, "GET", "/api/a");
    await s.clock.advance(5000);
    const offered = s.decider.calls.filter((c) => c.trigger === "failure").map((c) => Object.keys((c.questions.action as { criteria?: object } | undefined)?.criteria ?? {}));
    expect(offered[0]).toContain("retry");
    expect(offered.slice(1).flat()).not.toContain("retry");
  });

  it("with the senses: after any failure that may pass, up to three times, each later than the last or when Retry-After says", async () => {
    for (const [reply, at] of [
      [{ status: 500, body: "oops" }, [0, 250, 700, 1550]],
      [{ status: 429, headers: { "retry-after": "2" } }, [0, 2050, 4100, 6150]],
      [{ error: "before" as const }, [0, 250, 700, 1550]],
    ] as const) {
      for (const good of [2, 4, 9]) {
        const s = app((_r, n) => (n < good ? (reply as Reply) : { body: "x" }), retry({ triage: "always" }), true);
        const { x, log } = send(s, "GET", "/api/a", { steps: false });
        await s.clock.advance(20_000);
        expect(s.net.sent.map((r) => r.t - 1000)).toEqual(at.slice(0, Math.min(good, 4)));
        expect(types(log)).toEqual([good < 9 || "status" in reply ? "load4" : "error4", "loadend4"]);
        expect([x.status, x.responseText]).toEqual(good < 9 ? [200, "x"] : ["status" in reply ? reply.status : 0, x.responseText]);
      }
      // the same page without the senses: not after what no proxy says
      if ("status" in reply) {
        const s = app(() => reply as Reply, retry({ triage: "always" }));
        const { x } = send(s, "GET", "/api/a", { steps: false });
        await s.clock.advance(20_000);
        expect([s.net.sent.length, x.status]).toEqual([1, reply.status]);
        expect(s.decider.calls.find((c) => c.trigger === "failure")!.notOffered!.retry).toBe(`not sent again after ${reply.status}`);
      }
    }
  });

  it("with the senses, a listener that read the 500 while it arrived: the app has it, and nothing is sent again", async () => {
    const s = app(() => ({ status: 500, body: "oops", tail: 40 }), retry({ triage: "always" }), true);
    const x = s.xhr();
    const got: unknown[] = [];
    x.addEventListener("progress", () => got.push(x.status, x.responseText));
    x.open("GET", "/api/a");
    x.send();
    await s.clock.advance(5000);
    expect(got.slice(0, 1)).toEqual([500]);
    expect(s.net.sent).toHaveLength(1);
  });

  it("the app hears nothing of the failure until the decision, then everything in order", async () => {
    for (const r of [{ status: 503, body: "busy" }, { error: "before" as const }]) {
      const manual = new ManualDecider();
      const s = app(() => r, { mode: "heal", decider: manual, policy: { holdBudgetMs: 800 } });
      const { x, log } = send(s, "GET", "/api/a", { steps: !r.error });
      await s.clock.advance(100);
      const failure = manual.pending.find((p) => p.req.trigger === "failure");
      expect(failure).toBeDefined();
      expect(types(log).filter((t) => /4$/.test(t))).toEqual([]);
      failure!.resolve(defaultScript()(failure!.req) as Record<string, Answer>);
      await s.clock.advance(1);
      expect(types(log).filter((t) => /4$/.test(t))).toEqual(r.error ? ["error4", "loadend4"] : ["readystatechange4", "load4", "loadend4"]);
      expect([x.status, s.net.sent.length]).toEqual([r.error ? 0 : 503, 1]);
    }
  });

  it("no decision comes: the failure is delivered when the hold budget ends", async () => {
    const s = app(() => ({ status: 503 }), { mode: "heal", decider: new ManualDecider(), policy: { holdBudgetMs: 200 } });
    const { log } = send(s, "GET", "/api/a");
    await s.clock.advance(2000);
    expect(log.at(-1)).toMatch(/^250 loadend 4/);
    expect(s.net.sent).toHaveLength(1);
  });

  it("once listeners run once, for the end that counts", async () => {
    const s = app((_r, n) => (n === 1 ? { error: "before" } : { body: "x" }), retry());
    const x = s.xhr();
    const log: string[] = [];
    for (const t of ["load", "error", "loadend"]) x.addEventListener(t, () => log.push(`${t} ${x.status}`), { once: true });
    x.open("GET", "/api/a");
    x.send();
    await s.clock.advance(1000);
    expect(log).toEqual(["load 200", "loadend 200"]);
    // the error listener was not used up: it is there for the next request
    s.net.on = () => ({ error: "before" });
    x.open("POST", "/api/b");
    x.send("{}");
    await s.clock.advance(1000);
    expect(log).toEqual(["load 200", "loadend 200", "error 0"]);
  });

  it("stopImmediatePropagation() in a held listener stops the ones after it, for that event", async () => {
    for (const o of [{ mode: "observe" as const }, retry(), { mode: "heal" as const }]) {
      const s = app((_r, n) => (n === 1 ? { status: 503 } : { body: "x" }), o);
      const x = s.xhr();
      const log: string[] = [];
      x.addEventListener("load", (e) => (log.push("first"), e.stopImmediatePropagation()));
      x.addEventListener("load", () => log.push("second"));
      x.onloadend = () => log.push("end");
      x.open("GET", "/api/a");
      x.send();
      await s.clock.advance(1000);
      expect(log).toEqual(["first", "end"]);
    }
  });

  it("listeners removed, or whose signal aborted, during the hold do not run", async () => {
    const s = app((_r, n) => (n === 1 ? { status: 503 } : { body: "x", latency: 100 }), retry());
    const x = s.xhr();
    const log: string[] = [];
    const gone = () => log.push("gone");
    const ac = new AbortController();
    x.addEventListener("load", gone);
    x.addEventListener("load", gone, { signal: ac.signal, capture: true });
    x.onload = gone;
    x.open("GET", "/api/a");
    x.send();
    await s.clock.advance(200);
    x.removeEventListener("load", gone);
    ac.abort();
    x.onload = () => log.push("new handler");
    await s.clock.advance(1000);
    expect(log).toEqual(["new handler"]);
  });

  const refusals: Record<string, { reply?: Reply; o?: Parameters<typeof setup>[0]; run?: (x: XMLHttpRequest) => void; method?: string }> = {
    "a POST": { method: "POST" },
    "a DELETE": { method: "DELETE" },
    "a 500": { reply: { status: 500 } },
    "a 429": { reply: { status: 429 } },
    "a stream that breaks off after good headers": { reply: { body: "abcdef", error: "after" } },
    "a synchronous XHR": { run: (x) => (x.open("GET", "/api/a", false), x.send()) },
    "overrideMimeType()": { run: (x) => (x.open("GET", "/api/a"), x.overrideMimeType("text/plain"), x.send()) },
    "a part of the answer read in progress": { run: (x) => (x.addEventListener("progress", () => x.responseText.length), x.open("GET", "/api/a"), x.send()) },
    "the status read at readyState 2": { run: (x) => ((x.onreadystatechange = () => x.readyState === 2 && x.status), x.open("GET", "/api/a"), x.send()) },
    "a network error, for an app that follows readyState": { reply: { error: "before" }, run: (x) => (x.addEventListener("readystatechange", () => undefined), x.open("GET", "/api/a"), x.send()) },
    "a network error, for an app with onreadystatechange": { reply: { error: "before" }, run: (x) => (x.open("GET", "/api/a"), (x.onreadystatechange = () => undefined), x.send()) },
    "a responseText of a script's own": { run: (x) => (Object.defineProperty(x, "responseText", { configurable: true, value: "mine" }), x.open("GET", "/api/a"), x.send()) },
    "guard mode": { o: { mode: "guard" } },
    "observe mode": { o: { mode: "observe" } },
  };
  for (const [name, c] of Object.entries(refusals))
    it(`not for ${name}: one request, the failure at once, nothing held`, async () => {
      const reply = c.reply ?? { status: 503, body: "busy" };
      const s = app(() => reply, retry({ triage: "always", ...c.o }));
      const x = s.xhr();
      const log = watch(x, s.clock, [], "none");
      if (c.run) c.run(x);
      else {
        x.open(c.method ?? "GET", "/api/a");
        x.send(c.method ? "{}" : null);
      }
      await s.clock.advance(5000);
      expect(s.net.sent).toHaveLength(1);
      expect(acts(s).filter(([a]) => a === "retry")).toEqual([]);
      expect(log.at(-1)).toMatch(name === "a synchronous XHR" ? /^0 / : name.startsWith("a stream") ? /^70 / : /^50 /);
      if (c.o) return; // asked all the same, as for fetch: what heal would have done
      for (const q of s.decider.calls.filter((d) => d.trigger === "failure")) expect(Object.keys((q.questions.action as { criteria?: object } | undefined)?.criteria ?? {})).not.toContain("retry");
    });

  it("a request the browser gave up (window.stop()) is not sent again", async () => {
    const s = app(() => ({ error: "stop" }), retry({ triage: "always" }));
    const { log } = send(s, "GET", "/api/a", { steps: false });
    await s.clock.advance(3000);
    expect(types(log)).toEqual(["abort4", "loadend4"]);
    expect([s.net.sent.length, ...acts(s)]).toEqual([1, ["retry", false]]);
  });

  it("a listener that only looks at readyState does not stop it", async () => {
    const s = app((_r, n) => (n === 1 ? { status: 503, body: "busy" } : { body: "x" }), retry());
    const x = s.xhr();
    let out = "";
    x.onreadystatechange = () => {
      if (x.readyState !== 4) return;
      out += `${x.status} ${x.responseText};`;
    };
    x.open("GET", "/api/a");
    x.send();
    await s.clock.advance(1000);
    expect(out).toBe("200 x;");
  });

  for (const [when, at] of [["the backoff", 100], ["the second request", 300]] as const) {
    it(`abort() during ${when}: the abort events at once, nothing later`, async () => {
      const s = app((_r, n) => (n === 1 ? { status: 503 } : { body: "x", latency: 200 }), retry());
      const { x, log } = send(s, "GET", "/api/a");
      await s.clock.advance(at);
      x.abort();
      const n = log.length;
      expect(types(log).filter((t) => /4$/.test(t))).toEqual(["readystatechange4", "abort4", "loadend4"]);
      await s.clock.advance(3000);
      expect(log).toHaveLength(n);
      expect([x.readyState, x.status, x.responseText]).toEqual([0, 0, ""]);
      expect(s.net.sent).toHaveLength(at < 250 ? 1 : 2);
      if (at > 250) expect(s.net.sent[1].x.readyState).toBe(0); // given up as well
    });

    it(`opened again during ${when}: only the new request is heard`, async () => {
      const s = app((r, n) => (n === 1 ? { status: 503 } : { body: r.url, latency: 200 }), retry());
      const { x, log } = send(s, "GET", "/api/a");
      await s.clock.advance(at);
      log.length = 0;
      x.open("GET", "/api/b");
      x.send();
      await s.clock.advance(3000);
      expect(types(log)).toEqual(NATIVE);
      expect([x.status, x.responseText]).toEqual([200, "http://app.test/api/b"]);
    });

    it(`GenClass is turned off during ${when}: the app gets the first failure`, async () => {
      const s = app((_r, n) => (n === 1 ? { status: 503, body: "busy" } : { body: "x", latency: 200 }), retry());
      const { x, log } = send(s, "GET", "/api/a");
      await s.clock.advance(at);
      s.rt.destroy();
      await s.clock.advance(3000);
      expect([x.readyState, x.status, x.responseText]).toEqual([4, 503, "busy"]);
      expect(types(log).filter((t) => /4$/.test(t))).toEqual(["readystatechange4", "load4", "loadend4"]);
    });
  }

  it("the same XHR object, request after request: each one is retried on its own, listeners do not add up", async () => {
    const s = app((r, n) => (n % 2 ? { status: 503 } : { body: r.url }), retry({ policy: { actionLimits: { perSubject: 100, perMinute: 100 } } }));
    const x = s.xhr();
    const got: string[] = [];
    x.onload = () => got.push(x.responseText);
    x.addEventListener("loadend", () => got.push("end"));
    for (const u of ["a", "b", "c"]) {
      x.open("GET", `/api/${u}`);
      x.send();
      await s.clock.advance(1000);
    }
    expect(got).toEqual(["a", "b", "c"].flatMap((u) => [`http://app.test/api/${u}`, "end"]));
    expect(s.net.sent).toHaveLength(6);
  });

  it("the retried answer goes through the delivery gate like any other", async () => {
    const s = app((_r, n) => (n === 1 ? { status: 503 } : { body: '{"name":"server"}', latency: 100 }), {
      mode: "heal",
      script: defaultScript({ failure: { diagnosis: "failing", action: "retry" }, delivery: { diagnosis: "stale", action: "deliver" } }),
    });
    const profile = s.rt.atom("profile", { name: "old" });
    const x = s.xhr();
    x.onload = () => profile.set(JSON.parse(x.responseText) as { name: string });
    x.open("GET", "/api/profile");
    x.send();
    await s.clock.advance(1000);
    expect(profile.get()).toEqual({ name: "server" });
    // the write belongs to the attempt whose answer it is
    const w = s.rt.history().filter((e) => e.kind === "state").at(-1)!;
    expect(s.rt.ops.get(w.op)!.attempt).toBe(2);
  });
});

describe("xhr behind a wrapper like axios", () => {
  /** What axios does with an XHR (lib/adapters/xhr.js): onloadend, onabort, onerror, ontimeout, null after settling. */
  function request(s: App, c: { method?: string; url: string; data?: string; timeout?: number; signal?: AbortSignal; onUploadProgress?: (n: number) => void }) {
    return new Promise<{ status: number; data: unknown; headers: string }>((resolve, reject) => {
      let x: XMLHttpRequest | null = s.xhr();
      x.open((c.method ?? "get").toUpperCase(), c.url, true);
      x.timeout = c.timeout ?? 0;
      const fail = (m: string) => () => {
        if (!x) return;
        reject(new Error(m));
        x = null;
      };
      x.onloadend = () => {
        if (!x) return;
        const r = { status: x.status, data: JSON.parse(x.responseText || "null") as unknown, headers: x.getAllResponseHeaders() };
        if (r.status >= 200 && r.status < 300) resolve(r);
        else reject(new Error(`Request failed with status code ${r.status}`));
        x = null;
      };
      x.onabort = fail("Request aborted");
      x.onerror = fail("Network Error");
      x.ontimeout = fail("timeout");
      if (c.onUploadProgress) x.upload.addEventListener("progress", (e) => c.onUploadProgress!(e.loaded));
      c.signal?.addEventListener("abort", () => {
        if (!x) return;
        reject(new Error("canceled"));
        x.abort();
        x = null;
      });
      x.setRequestHeader("Accept", "application/json, text/plain, */*");
      x.send(c.data ?? null);
    });
  }

  it("a double submit resolves both promises with one order, upload progress included", async () => {
    const s = app((_r, n) => ({ status: 201, body: `{"order":${n}}`, latency: 100 }), coalesce());
    const up: number[] = [];
    const go = () => request(s, { method: "post", url: "/api/orders", data: '{"sku":1}', onUploadProgress: (n) => up.push(n) });
    const both = Promise.all([go(), go()]);
    await s.clock.advance(500);
    expect((await both).map((r) => [r.status, r.data])).toEqual([[201, { order: 1 }], [201, { order: 1 }]]);
    expect(s.net.sent).toHaveLength(1);
    expect(up).toEqual([9, 9]);
  });

  it("a GET that failed once resolves; one that fails twice rejects with the second failure", async () => {
    for (const r of [{ status: 503 }, { error: "before" as const }, { latency: 9000 }]) {
      const s = app((_r, n) => (n === 1 ? r : { body: "[1]" }), retry());
      const p = request(s, { url: "/api/list", timeout: 1000 });
      await s.clock.advance(4000);
      expect((await p).data).toEqual([1]);
    }
    const s = app((_r, n) => (n === 1 ? { status: 503 } : { error: "before" }), retry());
    const p = request(s, { url: "/api/list" }).catch((e: Error) => e.message);
    await s.clock.advance(4000);
    expect(await p).toBe("Network Error");
  });

  it("a wrapper that calls its own handler, without an event: it runs", () => {
    const s = app(() => ({ latency: 9000 }), retry());
    const x = s.xhr();
    x.open("GET", "/api/list");
    const got: unknown[] = [];
    x.onerror = (e) => got.push(e);
    x.send();
    (x.onerror as unknown as () => void)();
    expect(got).toEqual([undefined]);
  });

  it("cancelled during a hold: it rejects as cancelled, once", async () => {
    const s = app(() => ({ status: 503 }), retry());
    const ac = new AbortController();
    const p = request(s, { url: "/api/list", signal: ac.signal }).catch((e: Error) => e.message);
    await s.clock.advance(100);
    ac.abort();
    await s.clock.advance(4000);
    expect(await p).toBe("canceled");
    expect(s.net.sent).toHaveLength(1);
  });
});

describe("xhr late answers", () => {
  const options = (r: EvaluateRequest) => Object.keys((r.questions.action as { criteria: Record<string, string> } | undefined)?.criteria ?? { deliver: "" });
  const rows = (q: string) => ({ q, items: [`${q} Street`, `${q} Avenue`] });
  const text = (d: { items: string[] }) => d.items.join(" ");

  /** A guarded page without visible state; `want` is what the model asks for whenever it is offered. */
  function page(want: string, on: Net["on"], o: Parameters<typeof setup>[0] = {}) {
    const doc = { textContent: "" };
    const script = (r: EvaluateRequest): Record<string, Answer> => {
      const offered = options(r);
      const out: Record<string, Answer> = { diagnosis: choice("stale", Object.keys((r.questions.diagnosis as { criteria: Record<string, string> }).criteria)) };
      if (r.questions.action) out.action = choice(offered.includes(want) ? want : offered[0], offered);
      return out;
    };
    const s = app(on, { script, policy: { holdBudgetMs: 800 }, extraGlobal: { document: { title: "", visibilityState: "visible", hidden: false, body: doc } }, ...o });
    s.rt.useLate(Late);
    return { ...s, doc };
  }

  const q = (r: Sent) => new URL(r.url).searchParams.get("q")!;
  const search = (s: ReturnType<typeof page>, v: string, type: XMLHttpRequestResponseType, got: [string, unknown, XMLHttpRequest][]) =>
    s.rt.user({ kind: "type", target: 'input "Search"', value: v }, () => {
      const x = s.xhr();
      x.open("GET", `/api/search?q=${v}`);
      x.responseType = type;
      x.onload = () => {
        const d = (type === "json" ? x.response : JSON.parse(x.responseText)) as { items: string[] };
        s.doc.textContent = text(d);
        got.push([v, d, x]);
      };
      x.send();
    });

  it("the newer answer does not wait for the older one", async () => {
    const lat: Record<string, number> = { Lima: 200, Lyon: 80 };
    const s = page("defer", (r) => ({ body: JSON.stringify(rows(q(r))), latency: lat[q(r)] }));
    const got: [string, unknown, XMLHttpRequest][] = [];
    search(s, "Lima", "json", got);
    await s.clock.advance(20);
    search(s, "Lyon", "json", got);
    await s.clock.advance(100);
    expect(got.map((g) => g[0])).toEqual(["Lyon"]);
    await s.clock.advance(800);
    expect(got.map((g) => g[1])).toEqual([rows("Lyon"), rows("Lima")]);
  });

  it("an XMLHttpRequest is never asked again nor given another answer, whatever overlaps it", async () => {
    for (const want of ["defer", "discard"])
      for (const type of ["", "json", "arraybuffer"] as const) {
        let n = 0;
        const s = page(want, (r) => (r.method === "PUT" ? { body: "{}", latency: 60 } : { body: `{"v":${++n}}`, latency: n === 1 ? 200 : 60, headers: { etag: `"${n}"` } }), { mode: "heal" });
        const one = send(s, "GET", "/api/todos?p=1", { type });
        await s.clock.advance(30);
        send(s, "PUT", "/api/todos", { body: '{"v":"new"}', log: false });
        const two = send(s, "GET", "/api/todos?p=2", { type });
        await s.clock.advance(3000);
        expect([one, two].map(({ x }) => [read(x), x.getResponseHeader("etag"), x.getResponseHeader("x-genclass")])).toEqual([['{"v":1}', '"1"', null], ['{"v":2}', '"2"', null]]);
        expect(s.net.sent).toHaveLength(3);
        expect(types(one.log)).toEqual(NATIVE);
        expect(acts(s)).toEqual([]);
        for (const c of s.decider.calls.filter((c) => c.trigger === "delivery")) expect(options(c)).not.toContain(want);
      }
  });

  it("an answer read from a timer while it arrives stays one answer", async () => {
    const s = page("discard", (r) => (r.method === "PUT" ? { body: "{}", latency: 60 } : { body: "aaaa;bbbb;", latency: 200, tail: 60, headers: { "content-type": "text/plain" } }), { mode: "heal" });
    const x = s.xhr();
    let out = "";
    const more = () => (out += x.responseText.slice(out.length));
    x.onprogress = () => s.clock.setTimeout(more, 16);
    x.onload = more;
    x.open("GET", "/api/todos");
    x.send();
    await s.clock.advance(30);
    send(s, "PUT", "/api/todos", { body: "{}", log: false });
    await s.clock.advance(3000);
    expect([out, s.net.sent.length]).toEqual(["aaaa;bbbb;", 2]);
  });

  /** What the observer hands the delivery gate for one XHR. */
  function handles(on: Net["on"], o: Parameters<typeof setup>[0] = {}) {
    const seen: (LateHandle & { release: () => void })[] = [];
    const s = app(on, o);
    s.rt.runDelivery = (d: { h?: LateHandle }, release: () => void) => void seen.push({ ...d.h!, release });
    return { ...s, seen };
  }

  it("the handle: text to compare, nothing to hand on, and whether the app still waits", async () => {
    for (const [type, text] of [["", '{"a":1}'], ["text", '{"a":1}'], ["json", '{"a":1}'], ["arraybuffer", undefined]] as const) {
      const s = handles(() => ({ body: '{"a":1}', headers: { "content-type": "application/json; charset=utf-8" } }));
      const { x, log } = send(s, "GET", "/api/a", { type });
      await s.clock.advance(100);
      const [h] = s.seen;
      expect([h.type, h.status, h.text!(), h.buffered!(), h.gone!(), h.swap, h.abortable]).toEqual(["application/json", 200, text, null, false, undefined, true]);
      expect(types(log)).not.toContain("load4");
      h.release();
      h.release();
      expect(types(log)).toEqual(NATIVE);
      expect(h.gone!()).toBe(true);
      // used for another request: still this answer's text, never the next one's
      x.open("GET", "/api/b");
      expect(h.text!()).toBe(text);
    }
    for (const again of [false, true]) {
      const s = handles(() => ({ body: "x" }));
      const { x } = send(s, "GET", "/api/a");
      await s.clock.advance(100);
      if (again) x.open("GET", "/api/b");
      else x.abort();
      expect(s.seen[0].gone!()).toBe(true);
    }
    const s = handles(() => ({ status: 206, body: "part" }));
    send(s, "GET", "/api/a");
    await s.clock.advance(100);
    expect(s.seen[0].text!()).toBeUndefined();
  });
});

describe("xhr: a correct app stays correct", () => {
  const MODES: Record<string, Parameters<typeof setup>[0]> = { off: { observe: { fetch: false, xhr: false } }, observe: { mode: "observe" }, guard: { mode: "guard" }, heal: { mode: "heal" }, "heal, everything decided": { mode: "heal", triage: "always" }, "guard, everything decided": { mode: "guard", triage: "always" } };
  const each = async (run: (o: Parameters<typeof setup>[0], mode: string) => Promise<unknown>) => {
    const native = await run(MODES.off, "off");
    for (const [mode, o] of Object.entries(MODES)) expect(await run(o, mode), mode).toEqual(native);
    return native;
  };
  /** Two XHRs one after the other, the second 20 ms later; `set` runs between open() and send(). */
  async function pair(on: Net["on"], one: (x: XMLHttpRequest) => void, two = one, gap = 20) {
    const s = app(on, coalesce({ triage: "always" }));
    const xs: XMLHttpRequest[] = [];
    for (const go of [one, two]) {
      const x = s.xhr();
      xs.push(x);
      go(x);
      await s.clock.advance(gap);
    }
    return { s, xs, sent: s.net.sent };
  }
  const latin = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);

  it("two XML documents are two requests, sent and detected as such", async () => {
    // what stableStringify can see of a Document: one enumerable property without a value
    class Doc {
      location = null;
      constructor(readonly xml: string) {
        Object.defineProperty(this, "xml", { enumerable: false });
      }
    }
    const docs = [new Doc("<order id='1'/>"), new Doc("<order id='2'/>")];
    let i = 0;
    const { s, sent } = await pair(() => ({ status: 201, latency: 100 }), (x) => (x.open("POST", "/api/orders"), x.send(docs[i++] as never)));
    await s.clock.advance(500);
    expect(sent.map((r) => r.body)).toEqual(docs);
    expect(JSON.stringify(s.decider.calls)).not.toContain("identical POST");
  });

  it("only text bodies are shared: bytes, files and blobs are sent; forms that only look alike too", async () => {
    const form = (...kv: [string, string | Blob][]) => {
      const f = new FormData();
      for (const [k, v] of kv) f.append(k, v);
      return f;
    };
    const cases: [string, () => unknown, () => unknown, number][] = [
      ["no body", () => null, () => undefined, 1],
      ["the same text", () => "a", () => "a", 1],
      ["the same parameters", () => new URLSearchParams("a=1"), () => new URLSearchParams("a=1"), 1],
      ["the same form", () => form(["a", "1"], ["b", "2"]), () => form(["a", "1"], ["b", "2"]), 1],
      ["a form that joins to the same text", () => form(["a", "1"], ["b", "2"]), () => form(["a", "1&b=2"]), 2],
      ["the same file", () => form(["a", new Blob(["x"])]), () => form(["a", new Blob(["x"])]), 2],
      ["the same bytes", () => new Uint8Array([1, 2]), () => new Uint8Array([1, 2]), 2],
      ["the same buffer", () => new Uint8Array([1, 2]).buffer, () => new Uint8Array([1, 2]).buffer, 2],
      ["the same blob", () => new Blob(["x"]), () => new Blob(["x"]), 2],
    ];
    for (const [name, a, b, n] of cases) {
      const { s, sent } = await pair(() => ({ status: 201, body: "ok", latency: 100 }), (x) => (x.open("POST", "/api/a"), x.send(a() as never)), (x) => (x.open("POST", "/api/a"), x.send(b() as never)));
      await s.clock.advance(500);
      expect(sent, name).toHaveLength(n);
    }
  });

  it("one user never gets another's answer: user and password in open(), withCredentials", async () => {
    const who = (r: Sent) => ({ body: `me=${r.user ?? (r.cookies ? "cookie" : "nobody")}`, latency: 100 });
    const as = (user?: string | null, cookies = false) => (x: XMLHttpRequest) => {
      x.open("GET", "/api/me", true, user, user && "pw");
      x.withCredentials = cookies;
      x.send();
    };
    for (const [a, b, want] of [
      [as("alice"), as("bob"), ["me=alice", "me=bob"]],
      [as("alice"), as(), ["me=alice", "me=nobody"]],
      [as("alice"), as("alice"), ["me=alice", "me=alice"]],
      [as(), as(null, true), ["me=nobody", "me=cookie"]],
      [as(null, true), as(), ["me=cookie", "me=nobody"]],
    ] as const) {
      const { s, xs, sent } = await pair(who, a, b);
      await s.clock.advance(500);
      expect(xs.map((x) => x.responseText)).toEqual(want);
      expect(sent).toHaveLength(2);
    }
    // open(method, url, async, undefined, undefined), as jQuery calls it, names nobody
    const { s, sent } = await pair(who, as(null, true), as(undefined, true));
    await s.clock.advance(500);
    expect(sent).toHaveLength(1);
  });

  it("bytes and text in another charset arrive as the server sent them", async () => {
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]);
    const get = (type: XMLHttpRequestResponseType) => (x: XMLHttpRequest) => (x.open("GET", "/file"), (x.responseType = type), x.send());
    for (const [body, type] of [[png, "image/png"], [latin, "text/plain; charset=windows-1252"]] as const)
      for (const a of ["", "text", "arraybuffer"] as const)
        for (const b of ["", "text", "arraybuffer"] as const) {
          const { s, xs } = await pair(() => ({ body, headers: { "content-type": type }, latency: 100 }), get(a), get(b));
          await s.clock.advance(500);
          const x = xs[1];
          if (b === "arraybuffer") expect(new Uint8Array(x.response as ArrayBuffer), `${type} ${a} > ${b}`).toEqual(body);
          else expect(x.responseText, `${type} ${a} > ${b}`).toBe(xs[0].responseType === b ? xs[0].responseText : new TextDecoder(type.split("charset=")[1]).decode(body));
        }
  });

  it("serve_cached: the kept answer of a fetch is not given to an XHR that would decode or parse it another way", async () => {
    for (const [type, xhrType, served] of [["application/json", "", true], ["text/plain; charset=utf-8", "text", true], ["text/plain; charset=windows-1252", "", false], ["text/plain; charset=windows-1252", "arraybuffer", true], ["application/xml", "", false]] as const) {
      const s = app(() => ({ body: "mine" }), { mode: "heal", triage: "always", script: defaultScript({ request: { diagnosis: "failing", action: "serve_cached" } }) });
      s.server.on("GET", "/api/a", ({ n }) => ({ status: n === 1 ? 200 : 503, body: "kept", headers: { "content-type": type } }));
      for (let i = 0; i < 2; i++) {
        void s.fetch("http://app.test/api/a");
        await s.clock.advance(100);
      }
      const { x } = send(s, "GET", "http://app.test/api/a", { type: xhrType, log: false });
      await s.clock.advance(500);
      expect([type, xhrType, x.getResponseHeader("x-genclass")]).toEqual([type, xhrType, served ? "cached" : null]);
    }
  });

  it("a fetch and an XHR never share an answer, but are still seen as duplicates of each other", async () => {
    const big = '{"id":12345678901234567890}';
    const x1 = app(() => ({ body: big, latency: 100 }), coalesce({ triage: "always" }));
    x1.server.on("GET", "/api/a", { body: { from: "fetch" }, latency: 100 });
    send(x1, "GET", "http://app.test/api/a", { type: "json", log: false });
    await x1.clock.advance(20);
    const p = x1.fetch("http://app.test/api/a").then((r) => r.text());
    await x1.clock.advance(20);
    const late = send(x1, "GET", "http://app.test/api/a", { type: "json", log: false });
    await x1.clock.advance(500);
    expect(await p).toBe('{"from":"fetch"}');
    expect(x1.server.log).toHaveLength(1);
    // the second XHR shares the first one's, past the fetch between them
    expect([x1.net.sent.length, late.x.getResponseHeader("x-genclass")]).toEqual([1, "coalesced"]);

    const x2 = app(() => ({ body: big, latency: 100 }), coalesce({ triage: "always" }));
    x2.server.on("GET", "/api/a", { body: {}, latency: 100 });
    void x2.fetch("http://app.test/api/a");
    await x2.clock.advance(20);
    const { x } = send(x2, "GET", "http://app.test/api/a", { log: false });
    await x2.clock.advance(500);
    expect([x2.net.sent.length, x.responseText]).toEqual([1, big]);
    for (const s of [x1, x2]) {
      const c = s.decider.calls.filter((q) => q.trigger === "request")[1];
      expect(JSON.stringify(c.state.facts)).toContain("1 identical GET /api/a request in the last 10s");
      expect(Object.keys((c.questions.action as { criteria: object }).criteria)).not.toContain("coalesce");
    }
    expect(acts(x2)).toEqual([]);
  });

  it("while a retry is under way the XHR looks under way: the app's own watchdog gives it up", async () => {
    for (const first of [{ status: 503, body: "busy" }, { error: "before" as const }]) {
      const s = app((_r, n) => (n === 1 ? first : { latency: 1e9 }), retry());
      const { x, log } = send(s, "GET", "/api/a", { steps: !first.error });
      s.clock.setTimeout(() => x.readyState !== 4 && x.abort(), 2000);
      for (const at of [100, 1000]) {
        await s.clock.advance(at);
        expect([x.readyState, x.status, x.statusText, x.responseText, x.response, x.getResponseHeader("content-type"), x.getAllResponseHeaders()]).toEqual([1, 0, "", "", "", null, ""]);
      }
      expect(s.net.sent).toHaveLength(2);
      await s.clock.advance(5000);
      expect(log.at(-1)).toMatch(/^2000 loadend 4 0\/0 0/);
      expect(types(log).filter((t) => /4$/.test(t))).toEqual([...(first.error ? [] : ["readystatechange4"]), "abort4", "loadend4"]);
      expect([x.readyState, s.net.sent[1].x.readyState]).toEqual([0, 0]);
    }
  });

  it("listeners added at readyState 4 hear the rest of the request, whatever ended it and whatever holds it", async () => {
    for (const reply of [{ error: "before" as const }, { latency: 1e9 }, { status: 503 }, { status: 200, body: "x" }, { status: 500 }])
      for (const how of ["listener", "once", "handler", "object"]) {
        const got = await each(async (o) => {
          const s = app(() => reply, o);
          const x = s.xhr();
          const log: string[] = [];
          let armed = false;
          x.addEventListener("readystatechange", () => {
            if (x.readyState !== 4 || armed) return;
            armed = true;
            for (const t of ENDS) {
              const fn = (e: Event) => log.push(`${e.type} ${x.status} ${e.target === x}`);
              if (how === "handler") (x as unknown as Record<string, unknown>)[`on${t}`] = fn;
              else if (how === "object") x.addEventListener(t, { handleEvent: fn });
              else x.addEventListener(t, fn, how === "once" ? { once: true } : undefined);
            }
          });
          // a second request on the same XHR: the listeners are there once, or used up
          for (const u of ["/a", "/b"]) {
            x.open("GET", u);
            x.timeout = 700;
            x.send();
            await s.clock.advance(3000);
          }
          s.rt.destroy();
          return log;
        });
        expect((got as string[]).length).toBeGreaterThanOrEqual(2);
      }
  });

  it("a listener or handler added while an answer is held hears it; one that is already there runs once", async () => {
    for (const [status, mode] of [[200, "guard"], [503, "heal"]] as const) {
      const manual = new ManualDecider();
      const s = app(() => ({ status, body: "x" }), { mode, triage: "always", decider: manual, policy: { holdBudgetMs: 500 } });
      const x = s.xhr();
      const log: string[] = [];
      const a = () => log.push("a");
      x.addEventListener("load", a);
      x.open("GET", "/a");
      x.send();
      manual.answer();
      await s.clock.advance(100);
      expect([x.readyState, log]).toEqual([4, []]);
      x.addEventListener("load", a);
      x.addEventListener("load", () => log.push("b"));
      const settled = new Promise((r) => x.addEventListener("loadend", () => r(x.status)));
      x.onload = () => log.push("no");
      x.onload = () => log.push("c");
      x.addEventListener("load", () => x.addEventListener("load", () => log.push("too late")));
      await s.clock.advance(1000);
      expect(log).toEqual(["a", "b", "c"]);
      expect(await settled).toBe(status);
    }
  });

  it("decisions that come between the events of one ending: the same events, in order", async () => {
    const ways: [Reply, boolean][] = [[{ error: "before" }, false], [{ status: 503, body: "busy" }, true], [{ body: "x" }, true]];
    for (const [first, steps] of ways)
      for (const o of [retry({ triage: "always" }), { mode: "heal" as const, triage: "always" as const }, { mode: "guard" as const, triage: "always" as const }]) {
        const s = app((_r, n) => (n === 1 ? first : { body: "x" }), o);
        s.net.micro = true;
        const { log, x } = send(s, "GET", "/a", { steps });
        await s.clock.advance(2000);
        const again = !!o.script && !!(first.error ?? first.status);
        expect(s.net.sent).toHaveLength(again ? 2 : 1);
        expect(types(log).filter((t) => !/[123]$/.test(t))).toEqual([...(steps ? ["readystatechange4"] : []), first.error && !again ? "error4" : "load4", "loadend4"]);
        expect(x.status).toBe(again ? 200 : first.error ? 0 : (first.status ?? 200));
      }
  });

  it("an app that chooses how to read at readyState 2 is not sent a second answer it could not choose for", async () => {
    const pdf = Uint8Array.from([0xff, 1, 2]);
    for (const first of [{ error: "before" as const }, { latency: 1e9 }]) {
      const s = app((_r, n) => (n === 1 ? first : { body: pdf, headers: { "content-type": "application/pdf" } }), retry({ triage: "always" }));
      const x = s.xhr();
      const got: unknown[] = [];
      x.onreadystatechange = () => {
        if (x.readyState === 2 && x.status === 200) x.responseType = "arraybuffer";
        if (x.readyState === 4) got.push(x.status, x.response);
      };
      x.open("GET", "/a.pdf");
      x.timeout = 500;
      x.send();
      await s.clock.advance(3000);
      expect(got).toEqual([0, ""]);
      expect(s.net.sent).toHaveLength(1);
    }
  });

  it("coalesce keeps the app's own timeout: not early, not from zero again, and the app's value stays", async () => {
    const slow = (fail: Reply, then: Reply) => {
      const manual = new ManualDecider();
      const s = app((_r, n) => (n === 1 ? fail : then), { decider: manual, policy: { holdBudgetMs: 800 } });
      send(s, "POST", "/api/a", { body: "{}", log: false });
      const b = send(s, "POST", "/api/a", { body: "{}", timeout: 1000 });
      s.clock.setTimeout(() => {
        const p = manual.pending.splice(0).find((q) => q.req.trigger === "request")!;
        p.resolve(coalesce().script(p.req) as Record<string, Answer>);
      }, 300);
      return { s, ...b };
    };
    // the twin fails before the app's timeout: the write is sent
    const a = slow({ status: 500, latency: 900 }, { status: 201, body: "ok" });
    await a.s.clock.advance(5000);
    expect([types(a.log).includes("timeout4"), a.s.net.sent.length, a.x.status, a.x.timeout]).toEqual([false, 2, 201, 1000]);
    expect(acts(a.s)).toEqual([["coalesce", false]]);
    // the request that then goes out never answers: the timeout comes when the app asked for it
    const c = slow({ status: 500, latency: 900 }, { latency: 1e9 });
    let shown = 0;
    c.x.addEventListener("timeout", () => (shown = c.x.timeout));
    await c.s.clock.advance(5000);
    expect(types(c.log).slice(-3)).toEqual(["readystatechange4", "timeout4", "loadend4"]);
    expect(Number(c.log.at(-1)!.split(" ")[0])).toBe(1000);
    expect([shown, c.x.timeout]).toEqual([1000, 1000]);
    expect([...c.s.rt.ops.byId.values()].at(-1)!.code).toBe("timeout");
    // the twin never answers: the same
    const d = slow({ latency: 1e9 }, {});
    await d.s.clock.advance(5000);
    expect(Number(d.log.at(-1)!.split(" ")[0])).toBe(1000);
    expect([types(d.log).includes("timeout4"), d.s.net.sent.length]).toEqual([true, 1]);
    // opened again while the shortened one is under way
    const e = slow({ status: 500, latency: 900 }, { latency: 1e9 });
    await e.s.clock.advance(950);
    expect(e.x.timeout).toBe(100);
    e.x.open("GET", "/api/b");
    expect(e.x.timeout).toBe(1000);
    // also when GenClass was turned off in between
    const f = slow({ status: 500, latency: 900 }, { latency: 1e9 });
    await f.s.clock.advance(950);
    f.s.rt.destroy();
    f.x.open("GET", "/api/b");
    expect(f.x.timeout).toBe(1000);
  });

  it("nothing waits for an answer it can never use", async () => {
    const xml = { body: "<a/>", headers: { "content-type": "text/xml" } };
    const get = (url: string, headers: Record<string, string> = {}, type: XMLHttpRequestResponseType = "") => (x: XMLHttpRequest) => {
      x.open("GET", url);
      x.responseType = type;
      for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
      x.send();
    };
    const times = async (reply: Reply, a: (x: XMLHttpRequest) => void, b = a) => {
      const { s, xs, sent } = await pair(() => reply, a, b);
      await s.clock.advance(20_000);
      expect(xs.map(read)).toEqual([read(xs[0]), read(xs[0])]);
      return sent.map((r) => r.t - 1000);
    };
    expect(await times({ ...xml, latency: 3000 }, get("/feed.xml"))).toEqual([0, 20]);
    expect(await times({ ...xml, latency: 3000 }, get("/feed", { Accept: "application/xml, */*" }))).toEqual([0, 20]);
    // XML that nothing announced: until the first one's headers
    expect(await times({ ...xml, latency: 100, tail: 3000 }, get("/feed"))).toEqual([0, 100]);
    // too large to keep: until that is known
    expect(await times({ body: "x".repeat(600_000), latency: 100, tail: 3000 }, get("/list"))).toEqual([0, 100]);
    // the word alone is no reason
    expect(await times({ body: "x", latency: 100 }, get("/a", { "X-Requested-With": "XMLHttpRequest" }))).toEqual([0]);
  });

  it("after destroy() a reused XHR shows its new answer, whatever GenClass had put on it", async () => {
    const ways: Record<string, [Net["on"], Parameters<typeof setup>[0]]> = {
      retry: [(_r, n) => (n === 1 ? { status: 503 } : { body: `answer ${n}` }), retry()],
      block: [(_r, n) => ({ body: `answer ${n}` }), { mode: "heal", triage: "always", script: defaultScript({ request: { diagnosis: "overload", action: "block" } }) }],
      coalesce: [(_r, n) => ({ body: `answer ${n}` }), coalesce({ triage: "always" })],
    };
    for (const [name, [on, o]] of Object.entries(ways)) {
      const s = app(on, o);
      if (name === "coalesce") send(s, "GET", "/a", { log: false });
      const { x } = send(s, "GET", "/a", { log: false });
      await s.clock.advance(1000);
      s.rt.destroy();
      const n = s.net.sent.length;
      expect([name, x.readyState, x.status]).toEqual([name, 4, name === "block" ? 503 : 200]); // what it read stays
      x.open("GET", "/b");
      expect([x.readyState, x.status, x.responseText]).toEqual([1, 0, ""]);
      x.send();
      await s.clock.advance(1000);
      expect([x.readyState, x.responseText, s.net.sent.length]).toEqual([4, `answer ${n + 1}`, n + 1]);
    }
  });

  it("destroy() takes open() off the prototype again unless something was put on an XHR", async () => {
    const s = app(() => ({ status: 503 }), { mode: "guard", triage: "always" });
    const P = Object.getPrototypeOf(s.xhr()) as XMLHttpRequest;
    const wrapped = P.open;
    send(s, "GET", "/a");
    await s.clock.advance(500);
    s.rt.destroy();
    expect(P.open).not.toBe(wrapped);
  });

  it("what a script puts on an XHR itself stays, and such an XHR gets no other answer", async () => {
    // a listener rewrites the text while it arrives, or at the end; it is still there on the next request
    for (const status of [200, 503])
      for (const at of [2, 3, 4])
        await each(async (o) => {
          const s = app(() => ({ status, body: "secret" }), o);
          const x = s.xhr();
          const got: string[] = [];
          x.addEventListener("readystatechange", () => x.readyState === at && Object.defineProperty(x, "responseText", { configurable: true, get: () => "rewritten" }));
          x.onload = () => got.push(x.responseText);
          for (const u of ["/a", "/b"]) {
            x.open("GET", u);
            x.send();
            await s.clock.advance(1000);
          }
          expect(got).toEqual(["rewritten", "rewritten"]);
          s.rt.destroy();
          return [got, s.net.sent.length, Object.getOwnPropertyDescriptor(x, "responseText")!.get!()];
        });
    // GenClass's own answer hides it only until the next open()
    const b = app(() => ({ body: "x" }), { mode: "heal", triage: "always", script: defaultScript({ request: { diagnosis: "overload", action: "block" } }) });
    const y = b.xhr();
    Object.defineProperty(y, "responseText", { configurable: true, value: "mine" });
    y.open("GET", "/a");
    y.send();
    await b.clock.advance(100);
    expect([y.status, y.responseText]).toEqual([503, ""]);
    y.open("GET", "/a");
    expect(y.responseText).toBe("mine");
    // a script's own reading of the text, or a class of its own, knows nothing of a shared answer
    const patched = (x: XMLHttpRequest) => (Object.defineProperty(x, "responseText", { configurable: true, value: "mine" }), x.open("GET", "/a"), x.send());
    const { s, xs, sent } = await pair(() => ({ body: "x", latency: 100 }), (x) => (x.open("GET", "/a"), x.send()), patched);
    await s.clock.advance(500);
    expect([sent.length, xs[1].responseText]).toEqual([2, "mine"]);
    const t = app(() => ({ status: 503 }), retry());
    const Own = class extends (t.g.XMLHttpRequest as typeof XMLHttpRequest) {
      override get responseText() {
        return `[${super.responseText}]`;
      }
    };
    const z = new Own();
    z.open("GET", "/a");
    z.send();
    await t.clock.advance(2000);
    expect([t.net.sent.length, z.status, z.responseText]).toEqual([1, 503, "[]"]);
  });
});

describe("xhr: what a held request, a held answer or destroy() must not change", () => {
  const always = { mode: "guard", triage: "always" } as const;

  it("a body the app changes right after send() goes out as it was; one that cannot be copied is not held", async () => {
    for (const make of [() => new URLSearchParams(), () => new FormData()]) {
      const bodies: unknown[] = [];
      const s = app((r) => (bodies.push([...(r.body as URLSearchParams)]), {}), always);
      const p = make();
      for (const id of ["one", "two", "three"]) {
        p.set("id", id);
        const x = s.xhr();
        x.open("POST", "/row");
        x.send(p as FormData);
      }
      expect(s.net.sent).toHaveLength(0); // all three are held
      await s.clock.advance(500);
      expect(bodies).toEqual([[["id", "one"]], [["id", "two"]], [["id", "three"]]]);
    }
    const files = new FormData();
    files.set("f", new Blob(["a"]));
    for (const body of [new Uint8Array([1, 2]), new Blob(["a"]), files]) {
      const s = app(() => ({}), always);
      const x = s.xhr();
      x.open("POST", "/row");
      x.send(body);
      expect(s.net.sent.map((r) => r.body)).toEqual([body]);
    }
  });

  it("zone.js loaded after GenClass: listeners run in their own zone, and GenClass's are no tasks of it", async () => {
    const T = Target.prototype as unknown as Record<string, unknown>;
    const add = Target.prototype.addEventListener;
    for (const o of [{ mode: "observe" }, always] as const) {
      const s = app(() => ({ body: "x" }), o);
      let zone = "angular";
      const within = (name: string, f: (...a: unknown[]) => unknown) => (...a: unknown[]) => {
        const was = zone;
        zone = name;
        try {
          return f(...a);
        } finally {
          zone = was;
        }
      };
      s.g.Zone = { get current() { const name = zone; return { wrap: (f: () => unknown) => within(name, f) }; } }; // prettier-ignore
      const tasks: string[] = [];
      const got: string[] = [];
      T.__zone_symbol__addEventListener = add;
      T.addEventListener = function (this: Target, type: string, fn: () => unknown, opts?: boolean) {
        tasks.push(type);
        add.call(this, type, within(zone, fn), opts);
      };
      try {
        const x = s.xhr();
        x.open("GET", "/a");
        x.addEventListener("load", () => got.push(zone));
        x.send();
        zone = "root";
        await s.clock.advance(500);
      } finally {
        T.addEventListener = add;
        delete T.__zone_symbol__addEventListener;
      }
      expect([got, tasks, zone]).toEqual([["angular"], ["load"], "root"]);
    }
  });

  it("stopImmediatePropagation() also stops the listeners the browser has yet to call, when the answer was held in between", async () => {
    const run = async (release: (() => void)[] | null) => {
      const s = app(() => ({ status: 401 }), release ? always : { observe: { fetch: false, xhr: false } });
      if (release) s.rt.runDelivery = (_d: unknown, r: () => void) => void release.push(r);
      const log: string[] = [];
      const x = s.xhr();
      x.addEventListener("readystatechange", (e) => {
        if (x.readyState !== 4) return;
        e.stopImmediatePropagation();
        log.push("sign in again");
      });
      // the decision falls between two listeners of one event, as a promise callback does in a browser
      Target.prototype.addEventListener.call(x as never, "readystatechange", () => release?.splice(0).forEach((r) => r()));
      x.open("GET", "/a");
      x.onreadystatechange = () => x.readyState === 4 && log.push(`app ${x.status}`);
      x.onload = () => log.push("load");
      x.send();
      await s.clock.advance(500);
      return log;
    };
    expect(await run([])).toEqual(await run(null));
    expect(await run(null)).toEqual(["sign in again", "load"]);
  });

  it("send() twice: the first request's op still ends, and there is no second one", async () => {
    for (const o of [{ mode: "observe" }, always] as const) {
      const s = app(() => ({ body: "x" }), o);
      const { x } = send(s, "POST", "/a", { body: "{}" });
      expect(() => x.send("{}")).toThrow("InvalidStateError");
      await s.clock.advance(500);
      expect([...s.rt.ops.byId.values()].filter((op) => op.kind === "xhr").map((op) => op.status)).toEqual(["ok"]);
      expect([x.responseText, s.net.sent.length]).toEqual(["x", 1]);
    }
  });

  it("an XHR given up while its answer arrives, and sent again at once, is not held: Chrome goes on with the old answer first", async () => {
    for (const abort of [true, false]) {
      const s = app((_r, n) => ({ body: `answer ${n}`, tail: 40 }), always);
      const x = s.xhr();
      let sent = 0;
      x.onreadystatechange = () => {
        if (x.readyState !== 2 || sent) return;
        if (abort) x.abort();
        x.open("GET", "/b");
        x.send();
        sent = s.net.sent.length;
      };
      x.open("GET", "/a");
      x.send();
      await s.clock.advance(1000);
      expect([sent, s.net.sent.length, x.responseText]).toEqual([2, 2, "answer 2"]);
    }
  });

  it("a blocked GET reads 503 at every step, for every listener", async () => {
    const s = app(() => ({}), { mode: "heal", triage: "always", script: defaultScript({ request: { diagnosis: "overload", action: "block" } }) });
    const x = s.xhr();
    const got: string[] = [];
    for (const who of ["a", "b"]) x.addEventListener("readystatechange", () => x.readyState > 1 && got.push(`${who} ${x.readyState} ${x.status}`));
    x.open("GET", "/a");
    x.send();
    await s.clock.advance(100);
    expect(got).toEqual(["a 2 503", "b 2 503", "a 4 503", "b 4 503"]);
  });

  it("an open() that throws leaves the request that is held as it was", async () => {
    const s = app(() => ({ body: "x" }), always);
    const { x, log } = send(s, "GET", "/a");
    expect(() => x.open("GET", "http://[")).toThrow();
    await s.clock.advance(500);
    expect([types(log), x.responseText, s.net.sent.length]).toEqual([NATIVE, "x", 1]);
  });

  it("a delivered or aborted XHR is not kept by what late.ts keeps of its answer", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    for (const end of ["release", "abort"]) {
      const s = app(() => ({ body: '{"a":1}' }), always);
      const kept: unknown[] = [];
      s.rt.runDelivery = (d: unknown, release: () => void) => void kept.push(d, release);
      const ref = await (async () => {
        const { x } = send(s, "GET", "/a", { log: false });
        await s.clock.advance(100);
        expect(kept).toHaveLength(2);
        if (end === "abort") x.abort();
        (kept[1] as () => void)();
        return new WeakRef(x);
      })();
      s.net.sent.length = 0;
      for (let i = 0; i < 20 && ref.deref(); i++) {
        await new Promise((r) => setTimeout(r, 5));
        gc();
      }
      expect(ref.deref(), end).toBeUndefined();
    }
  });

  it("after destroy() a listener added again still runs once, and can be removed", async () => {
    const s = app(() => ({ body: "x" }), always);
    const x = s.xhr();
    let n = 0;
    const load = () => n++;
    const go = async () => {
      x.open("GET", "/a");
      x.addEventListener("load", load);
      x.send();
      await s.clock.advance(500);
      return n;
    };
    expect(await go()).toBe(1);
    s.rt.destroy();
    expect(await go()).toBe(2);
    x.removeEventListener("load", load);
    x.open("GET", "/a");
    x.send();
    await s.clock.advance(500);
    expect(n).toBe(2);
  });

  it("destroy() sends a delayed request at once; abort() then ends it, and nothing is sent later", async () => {
    const s = app(() => ({ body: "x", latency: 100 }), { mode: "heal", triage: "always", script: defaultScript({ request: { diagnosis: "overload", action: "delay" } }) });
    const { x, log } = send(s, "POST", "/pay", { body: "{}" });
    await s.clock.advance(20);
    expect(s.net.sent).toHaveLength(0);
    s.rt.destroy();
    expect(s.net.sent).toHaveLength(1);
    x.abort();
    await s.clock.advance(20_000);
    expect([types(log), s.net.sent.length]).toEqual([["readystatechange1", "loadstart1", "readystatechange4", "abort4", "loadend4"], 1]);
  });

  it("abort() on a request that is held or waits for another: a loadend for its loadstart, and an XHR as after any abort()", async () => {
    const run = async (o: Parameters<typeof setup>[0], ms: number) => {
      const s = app(() => ({ body: "x", latency: 100 }), o);
      const log: string[] = [];
      send(s, "POST", "/a", { body: "{}", log: false });
      const x = s.xhr();
      watch(x, s.clock, log);
      const no = (f: () => void) => {
        try {
          f();
          log.push("no error");
        } catch (e) {
          log.push((e as Error).message);
        }
      };
      x.addEventListener("abort", () => no(() => (x.responseType = "json")));
      x.open("POST", "/a");
      x.send("{}");
      if (ms) await s.clock.advance(ms);
      x.abort();
      no(() => x.send("{}"));
      await s.clock.advance(1000);
      return { log, sent: s.net.sent.length };
    };
    for (const ms of [0, 50]) {
      const plain = await run({ observe: { fetch: false, xhr: false } }, ms);
      expect(types(plain.log.filter((l) => /^\d/.test(l)))).toEqual(["readystatechange1", "loadstart1", "readystatechange4", "abort4", "loadend4"]);
      const held = await run(ms ? coalesce() : always, ms);
      expect(held.log).toEqual(plain.log);
      expect([plain.sent, held.sent]).toEqual([2, 1]); // it was held: never sent
    }
  });
});

describe("xhr: found by the second review", () => {
  const HOW = ["listener", "on*"] as const;
  /** The app's handler for `type`, set after open() as axios does. */
  const hear = (x: XMLHttpRequest, how: (typeof HOW)[number], type: string, fn: () => void) => void (how === "on*" ? ((x as unknown as Record<string, unknown>)[`on${type}`] = fn) : x.addEventListener(type, fn));

  it.each(["observe", "guard", "heal"] as const)("two runtimes on one page: every request is sent and answered once (%s)", async (mode) => {
    const s = app(() => ({ body: "x" }), { mode });
    const two = createRuntime({ clock: s.clock, global: s.g, decider: s.decider, mode, report: "silent", telemetry: false, observe: { fetch: true, xhr: true, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false } } as never);
    for (const how of HOW) {
      const got: string[] = [];
      const x = s.xhr();
      x.open("GET", `/api/${how}`);
      for (const t of ["load", "loadend"]) hear(x, how, t, () => got.push(t));
      x.send();
      await s.clock.advance(500);
      expect(got, how).toEqual(["load", "loadend"]);
    }
    expect(s.net.sent).toHaveLength(2);
    two.destroy();
  });

  it("an XHR kept while GenClass is turned off and on again keeps its handlers", async () => {
    const s = app(() => ({ body: "x" }));
    const x = s.xhr();
    let n = 0;
    x.open("GET", "/a");
    x.onload = () => n++;
    x.send();
    await s.clock.advance(500);
    s.rt.destroy();
    const again = createRuntime({ clock: s.clock, global: s.g, decider: s.decider, mode: "guard", report: "silent", telemetry: false } as never);
    x.open("GET", "/a");
    x.send();
    await s.clock.advance(500);
    expect(n).toBe(2);
    again.destroy();
  });

  it.each(HOW)("abort() or open() while a merged or a repeated answer is told: the events the browser would send (%s)", async (how) => {
    const run = async (o: Parameters<typeof setup>[0], at: "readystatechange" | "load", what: "abort" | "open", kind: "merged" | "retried") => {
      const s = app((_, n) => (kind === "retried" && n === 1 && o?.mode === "heal" ? { status: 503, body: "" } : { body: "xy", latency: 60 }), o);
      if (kind === "merged") send(s, "POST", "/a", { body: "{}", log: false });
      const x = s.xhr();
      const log: string[] = [];
      x.open(kind === "merged" ? "POST" : "GET", "/a");
      for (const t of ["readystatechange", "load", "abort", "loadend"])
        hear(x, how, t, () => {
          if (t !== "readystatechange" || x.readyState === 4) log.push(t);
          if (t === at && x.readyState === 4) what === "abort" ? x.abort() : x.open("GET", "/b");
        });
      x.send(kind === "merged" ? "{}" : null);
      await s.clock.advance(5000);
      return { log, acts: acts(s) };
    };
    for (const at of ["readystatechange", "load"] as const)
      for (const what of ["abort", "open"] as const)
        for (const kind of ["merged", "retried"] as const) {
          const plain = await run({ observe: { fetch: false, xhr: false } }, at, what, kind);
          const s = await run(kind === "merged" ? coalesce() : retry(), at, what, kind);
          expect(s.acts, `${at} ${what} ${kind}`).toHaveLength(1);
          expect(s.log, `${at} ${what} ${kind}`).toEqual(plain.log);
        }
  });

  it("one XHR that polls from its own load handler: no good answer counts as a failure", async () => {
    const s = app(() => ({ body: "x" }));
    const x = s.xhr();
    let n = 0;
    const next = () => {
      if (n++ === 10) return;
      x.open("GET", "/poll");
      x.send();
    };
    x.onload = next;
    next();
    await s.clock.advance(5000);
    expect(s.net.sent).toHaveLength(10);
    expect([...(s.rt as unknown as { ops: { byId: Map<number, { kind: string; status: string }> } }).ops.byId.values()].filter((o) => o.kind === "xhr").map((o) => o.status)).toEqual(Array(10).fill("ok"));
    expect(s.decider.calls.filter((c) => c.trigger === "failure")).toEqual([]);
  });

  it("one XHR that polls from its own error or timeout handler: the good answer after a failure is no failure", async () => {
    for (const bad of [{ error: "before" }, { body: "abcdef", error: "after" }, { latency: 9000 }] as Reply[]) {
      const s = app((_r, n) => (n === 3 ? bad : { body: `a${n}` }));
      const x = s.xhr();
      let n = 0;
      const next = () => {
        if (n++ === 6) return;
        x.open("GET", "/poll");
        x.timeout = 300;
        x.send();
      };
      // added before the first open(), so before GenClass's own listeners
      for (const t of ["load", "error", "timeout"]) x.addEventListener(t, next);
      next();
      await s.clock.advance(5000);
      const ops = [...(s.rt as unknown as { ops: { byId: Map<number, { kind: string; status: string }> } }).ops.byId.values()].filter((o) => o.kind === "xhr");
      expect(ops.map((o) => o.status)).toEqual(["ok", "ok", "error", "ok", "ok", "ok"]);
      expect(s.decider.calls.filter((c) => c.trigger === "failure")).toHaveLength(1);
    }
  });
});

// Which writes, and when: test/reflex-writes.test.ts. Here: what the app's XHR shows of it.
describe("xhr: a failed write sent again (src/reflex/writes.ts)", () => {
  const win = () => {
    const w = new EventTarget();
    const navigator = { onLine: true };
    return { w, navigator, online: (yes: boolean) => ((navigator.onLine = yes), w.dispatchEvent(new Event(yes ? "online" : "offline"))) };
  };
  const writes = (on: Net["on"], action = "retry", w = win()) => {
    const s = app(on, { mode: "heal", triage: "always", script: defaultScript({ failure: { diagnosis: "failing", action } }), extraGlobal: { navigator: w.navigator, addEventListener: w.w.addEventListener.bind(w.w), removeEventListener: w.w.removeEventListener.bind(w.w) } }, true);
    return { ...s, ...w };
  };
  const KEY = { "idempotency-key": "k" };

  it("PUT after a 502, or a broken connection: one good answer, with the events of one request, and the body the app passed", async () => {
    for (const bad of [{ status: 502, body: "busy" }, { status: 500, body: "oops", tail: 40 }, { error: "before" }] as Reply[]) {
      const s = writes((_r, n) => (n === 1 ? bad : { body: '{"a":1}' }));
      const up: string[] = [];
      const x = s.xhr();
      const log = watch(x, s.clock, [], "end", ENDS);
      for (const t of EVENTS) x.upload.addEventListener(t, () => up.push(t));
      x.open("PUT", "/api/a");
      x.setRequestHeader("idempotency-key", "k");
      const form = new URLSearchParams("a=1");
      x.send(form);
      form.set("a", "2");
      await s.clock.advance(5000);
      expect([x.readyState, x.status, x.responseText]).toEqual([4, 200, '{"a":1}']);
      expect(types(log).filter((t) => /4$/.test(t))).toEqual(["load4", "loadend4"]);
      expect(up).toEqual(["loadstart", "progress", "load", "loadend"]);
      expect(s.net.sent.map((r) => [r.method, r.url, r.headers, String(r.body)])).toEqual(Array(2).fill(["PUT", "http://app.test/api/a", KEY, "a=1"]));
      expect(acts(s)).toEqual([["retry", true]]);
    }
  });

  it("in vain: the app gets the first failure, once, with what it said", async () => {
    const s = writes((_r, n) => ({ status: 502, body: `busy ${n}`, headers: { "x-n": `${n}` } }));
    const { x, log } = send(s, "PUT", "/api/a", { body: "{}", headers: KEY });
    await s.clock.advance(30_000);
    expect(s.net.sent).toHaveLength(3);
    expect([x.readyState, x.status, x.responseText, x.getResponseHeader("x-n")]).toEqual([4, 502, "busy 1", "1"]);
    expect(types(log).filter((t) => /4$/.test(t))).toEqual(["readystatechange4", "load4", "loadend4"]);
    expect(Object.keys(x).filter((k) => ["status", "readyState", "responseText"].includes(k))).toEqual([]);
  });

  it("a POST without a key, an app that heard of a failed upload, a 4xx after the first failure: the first failure, and no wait where nothing can be done", async () => {
    const s = writes(() => ({ status: 502, body: "busy" }));
    const { script } = s.decider;
    s.decider.script = (r) => (r.trigger === "failure" ? new Promise(() => undefined) : script(r)); // it never answers
    const { log } = send(s, "POST", "/api/a", { body: "{}" });
    await s.clock.advance(5000);
    expect([s.net.sent.length, log.at(-1)!.split(" ")[0]]).toEqual([1, "50"]);
    const u = writes(() => ({ error: "before" }));
    const y = u.xhr();
    y.upload.onerror = () => undefined;
    y.open("PUT", "/api/a");
    y.setRequestHeader("idempotency-key", "k");
    y.send("{}");
    await u.clock.advance(5000);
    expect(u.net.sent).toHaveLength(1);
    const t = writes((_r, n) => (n === 1 ? { status: 502, body: "busy" } : { status: 409, body: "exists" }));
    const { x } = send(t, "POST", "/api/a", { body: "{}", headers: { "Idempotency-Key": "k" } });
    await t.clock.advance(5000);
    expect([t.net.sent.length, x.status, x.responseText]).toEqual([2, 502, "busy"]);
  });

  it("an app that read the failing answer while it arrived is not surprised by another one", async () => {
    const s = writes(() => ({ status: 500, body: "oops", tail: 40 }));
    const x = s.xhr();
    const seen: number[] = [];
    x.addEventListener("readystatechange", () => x.readyState === 2 && seen.push(x.status));
    x.open("PUT", "/api/a");
    x.setRequestHeader("idempotency-key", "k");
    x.send("{}");
    await s.clock.advance(5000);
    expect([seen, s.net.sent.length, x.status]).toEqual([[500], 1, 500]);
  });

  it("abort() during the pause and on the way, open() again, and the app's own timeout", async () => {
    for (const at of [200, 470]) {
      const s = writes((_r, n) => (n === 1 ? { status: 502 } : { latency: 100 }));
      const { x, log } = send(s, "PUT", "/api/a", { body: "{}", headers: KEY });
      s.clock.setTimeout(() => x.abort(), at);
      await s.clock.advance(5000);
      expect(types(log).slice(-3)).toEqual(["readystatechange4", "abort4", "loadend4"]);
      expect([s.net.sent.length, x.readyState, x.status]).toEqual([at === 200 ? 1 : 2, 0, 0]);
    }
    const s = writes((r) => (r.url.endsWith("/a") ? { status: 502 } : { body: "b" }));
    const { x } = send(s, "PUT", "/api/a", { body: "{}", headers: KEY });
    s.clock.setTimeout(() => (x.open("GET", "/api/b"), x.send()), 200);
    await s.clock.advance(5000);
    expect([s.net.sent.map((r) => r.url.slice(-1)), x.responseText]).toEqual([["a", "b"], "b"]);
    // nobody waits longer than the app said
    const t = writes((_r, n) => (n === 1 ? { status: 502, body: "busy" } : { latency: 60_000 }));
    const y = send(t, "PUT", "/api/a", { body: "{}", timeout: 1000, headers: KEY });
    await t.clock.advance(20_000);
    expect([y.x.status, y.log.at(-1)!.split(" ")[0], t.net.sent.length]).toEqual([502, "1000", 2]);
  });

  it("a newer write waits for the one that is on its way again, and goes out itself, also when it is the same", async () => {
    for (const body of ["new", "old"]) {
      const s = writes((r, n) => (n === 1 ? { status: 502 } : { body: `saved ${String(r.body)}`, latency: 300 }));
      const a = send(s, "PUT", "/api/a", { body: "old", headers: KEY });
      await s.clock.advance(500);
      const b = send(s, "PUT", "/api/a", { body });
      await s.clock.advance(5000);
      expect([a.x.responseText, b.x.responseText]).toEqual(["saved old", `saved ${body}`]);
      expect(s.net.sent.map((r) => r.body)).toEqual(["old", "old", body]);
      expect(s.net.sent[2].t).toBeGreaterThanOrEqual(s.net.sent[1].t + 300);
    }
  });

  it("a repeat without an answer is broken off after 8 s, and the app has its failure", async () => {
    const s = writes((_r, n) => (n === 1 ? { status: 502, body: "busy" } : { latency: 60_000 }));
    const { x, log } = send(s, "PUT", "/api/a", { body: "{}", headers: KEY });
    await s.clock.advance(30_000);
    expect([x.status, x.responseText, Number(log.at(-1)!.split(" ")[0]) < 8200, s.net.sent.length]).toEqual([502, "busy", true, 2]);
    expect([...s.rt.ops.byId.values()].filter((o) => o.method === "PUT").map((o) => o.status)).toEqual(["error", "aborted"]);
  });

  it("the browser is offline: the app has its failure at once", async () => {
    const w = win();
    const s = writes(() => ({ error: "before", latency: 1 }), "retry", w);
    s.online(false);
    const a = send(s, "POST", "/api/a", { body: "one", steps: false, headers: KEY });
    await s.clock.advance(100);
    expect([s.net.sent.length, a.x.readyState, a.x.status]).toEqual([1, 4, 0]);
    s.online(true);
    await s.clock.advance(60_000);
    expect(s.net.sent).toHaveLength(1);
  });

  it("GenClass is turned off, in a pause or on the way: the app gets its failure at once, and what comes later changes nothing", async () => {
    type Rt = ReturnType<typeof writes>["rt"];
    for (const off of [(rt: Rt) => rt.destroy(), (rt: Rt) => rt.pause(), (rt: Rt) => rt.setMode("observe")])
      for (const [method, at] of [["PUT", 200], ["PUT", 500], ["GET", 100]] as const) {
        const s = writes((_r, n) => (n === 1 ? { status: 502, body: "busy" } : { body: "late", latency: 300 }));
        const { x, log } = send(s, method, "/api/a", method === "PUT" ? { body: "{}", headers: KEY } : {});
        await s.clock.advance(at);
        expect(x.status).toBe(0);
        off(s.rt);
        await s.clock.advance(0);
        expect([method, at, x.status, x.responseText]).toEqual([method, at, 502, "busy"]);
        const n = s.net.sent.length;
        await s.clock.advance(5000);
        expect([x.status, x.responseText, types(log).filter((t) => /^loadend/.test(t)).length, s.net.sent.length]).toEqual([502, "busy", 1, n]);
      }
  });
});
