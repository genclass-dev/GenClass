import { describe, expect, it } from "vitest";
import { FakeClock, ManualDecider, defaultScript, setup } from "./helpers.js";

/** A small XMLHttpRequest stand-in driven by the fake clock. */
function makeFakeXHR(clock: FakeClock, handler: (method: string, url: string) => { status: number; body: string; latency: number }) {
  return class FakeXHR extends EventTarget {
    static sent = 0;
    readyState = 0;
    status = 0;
    statusText = "";
    responseText = "";
    response: unknown = "";
    responseType = "";
    private method = "GET";
    private url = "";
    onload: ((e: Event) => void) | null = null;
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
      this.readyState = 1;
    }
    send(_body?: unknown) {
      FakeXHR.sent++;
      const r = handler(this.method, this.url);
      clock.setTimeout(() => {
        this.readyState = 4;
        this.status = r.status;
        this.responseText = r.body;
        this.response = r.body;
        this.dispatchEvent(new Event("readystatechange"));
        const load = new Event("load");
        this.dispatchEvent(load);
        this.onload?.(load);
        this.dispatchEvent(new Event("loadend"));
      }, r.latency);
    }
    getResponseHeader(_k: string): string | null {
      return null;
    }
    getAllResponseHeaders(): string {
      return "";
    }
  };
}

describe("XMLHttpRequest observer (basics)", () => {
  it("records an op with its cause; the op is ambient when the app's load handler runs", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeFakeXHR({ setTimeout: (fn: () => void, ms: number) => holder.clock!.setTimeout(fn, ms) } as unknown as FakeClock, () => ({ status: 200, body: '{"ok":true}', latency: 50 }));
    const s = setup({ observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    const data = s.rt.atom("data", { ok: false });
    s.rt.user({ kind: "click", target: 'button "Load"' }, () => {
      const x = new (s.g.XMLHttpRequest as typeof XHR)();
      x.open("GET", "/api/legacy?id=5");
      x.onload = () => data.set(JSON.parse(x.responseText));
      x.send();
    });
    await s.clock.advance(100);
    expect(data.get()).toEqual({ ok: true });
    const op = [...s.rt.ops.byId.values()].find((o) => o.kind === "xhr")!;
    expect(op.name).toBe("GET /api/legacy");
    expect(op.detail).toBe("?id=5");
    expect(op.status).toBe("ok");
    expect(op.code).toBe(200);
    expect(s.rt.ops.get(op.cause)!.kind).toBe("user");
    const w = s.rt.history().find((e) => e.kind === "state")!;
    expect(w.op).toBe(op.id);
  });

  it("block replays a 503 onto the XHR without sending it (heal mode)", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeFakeXHR({ setTimeout: (fn: () => void, ms: number) => holder.clock!.setTimeout(fn, ms) } as unknown as FakeClock, () => ({ status: 200, body: "x", latency: 10 }));
    const s = setup({ mode: "heal", triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR }, script: defaultScript({ request: { diagnosis: "overload", action: "block" } }) });
    holder.clock = s.clock;
    let status = 0;
    let mark: string | null = null;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    x.open("GET", "/api/poll");
    x.addEventListener("load", () => {
      status = x.status;
      mark = x.getResponseHeader("x-genclass");
    });
    x.send();
    await s.clock.advance(100);
    expect(status).toBe(503);
    expect(mark).toBe("blocked");
    expect(XHR.sent).toBe(0);
  });

  it("failures are observed (diagnosis only: the app sees XHR failures directly)", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeFakeXHR({ setTimeout: (fn: () => void, ms: number) => holder.clock!.setTimeout(fn, ms) } as unknown as FakeClock, () => ({ status: 500, body: "err", latency: 10 }));
    const s = setup({ observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    x.open("POST", "/api/save");
    x.send("{}");
    await s.clock.advance(100);
    const f = s.decider.calls.find((c) => c.trigger === "failure")!;
    expect(f).toBeDefined();
    expect(f.questions.action).toBeUndefined();
    expect(x.status).toBe(500);
  });

  it("request gate holds the send until the decision (fail-open after the budget)", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeFakeXHR({ setTimeout: (fn: () => void, ms: number) => holder.clock!.setTimeout(fn, ms) } as unknown as FakeClock, () => ({ status: 200, body: "x", latency: 10 }));
    const manual = new ManualDecider();
    const s = setup({ decider: manual, triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    x.open("GET", "/api/x");
    x.send();
    expect(XHR.sent).toBe(0);
    await s.clock.advance(300);
    expect(XHR.sent).toBe(1);
  });

  it("destroy() restores open/send", () => {
    const XHR = makeFakeXHR(new FakeClock(), () => ({ status: 200, body: "", latency: 1 }));
    const open = XHR.prototype.open;
    const s = setup({ observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    expect(XHR.prototype.open).not.toBe(open);
    s.rt.destroy();
    expect(XHR.prototype.open).toBe(open);
  });
});

/**
 * An XHR stand-in closer to the spec: open() during a request ends it silently (no abort, no loadend), and a
 * re-open inside a readystatechange listener at DONE skips that response's load and loadend (as Chromium does).
 */
function makeSpecXHR(clock: () => FakeClock, handler: (method: string, url: string) => { status: number; body: string; latency: number }) {
  return class SpecXHR extends EventTarget {
    static sent: string[] = [];
    readyState = 0;
    status = 0;
    statusText = "";
    responseText = "";
    response: unknown = "";
    responseType = "";
    private method = "GET";
    private url = "";
    private timer: unknown = null;
    private gen = 0;
    open(method: string, url: string) {
      if (this.timer !== null) clock().clearTimeout(this.timer);
      this.timer = null;
      this.gen++;
      this.method = method;
      this.url = url;
      this.readyState = 1;
      this.status = 0;
    }
    send(body?: unknown) {
      SpecXHR.sent.push(`${this.method} ${this.url} ${body ?? ""}`.trim());
      const r = handler(this.method, this.url);
      const gen = this.gen;
      this.timer = clock().setTimeout(() => {
        this.timer = null;
        this.readyState = 4;
        this.status = r.status;
        this.responseText = r.body;
        this.response = this.responseText;
        this.dispatchEvent(new Event("readystatechange"));
        if (this.gen !== gen) return;
        // the spec checks the state only after readystatechange: a re-open inside load still gets loadend
        this.dispatchEvent(new Event("load"));
        this.dispatchEvent(new Event("loadend"));
      }, r.latency);
    }
    getResponseHeader(_k: string): string | null {
      return null;
    }
    getAllResponseHeaders(): string {
      return "";
    }
  };
}

describe("XMLHttpRequest observer: open() on an XHR whose request is still in flight (CONTRACT §3 ops)", () => {
  it("observe: a typeahead that re-opens one XHR ends the superseded request as aborted (no stall, nothing left in flight)", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeSpecXHR(() => holder.clock!, (_m, url) => ({ status: 200, body: "[]", latency: url.includes("slow") ? 60_000 : 50 }));
    const s = setup({ mode: undefined, observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    x.open("GET", "/api/search?q=slow");
    x.send();
    await s.clock.advance(100);
    x.open("GET", "/api/search?q=fast");
    x.send();
    await s.clock.advance(120_000);
    const ops = [...s.rt.ops.byId.values()].filter((o) => o.kind === "xhr");
    expect(ops.map((o) => [o.detail, o.status])).toEqual([
      ["?q=slow", "aborted"],
      ["?q=fast", "ok"],
    ]);
    expect(s.rt.ops.inFlight.size).toBe(0);
    expect(s.decider.calls.filter((c) => c.trigger === "stall")).toEqual([]);
  });

  it("observe: a retry that re-opens in readystatechange after a 500 ends the failed request as error 500 with its failure trigger", async () => {
    const holder: { clock?: FakeClock } = {};
    let n = 0;
    const XHR = makeSpecXHR(() => holder.clock!, () => ({ status: n++ === 0 ? 500 : 200, body: "{}", latency: 50 }));
    const s = setup({ mode: undefined, observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    x.addEventListener("readystatechange", () => {
      if (x.readyState === 4 && x.status === 500) {
        x.open("POST", "/api/save");
        x.send("{}");
      }
    });
    x.open("POST", "/api/save");
    x.send("{}");
    await s.clock.advance(60_000);
    const ops = [...s.rt.ops.byId.values()].filter((o) => o.kind === "xhr");
    expect(ops.map((o) => [o.status, o.code])).toEqual([
      ["error", 500],
      ["ok", 200],
    ]);
    expect(s.rt.ops.inFlight.size).toBe(0);
    expect(s.decider.calls.map((c) => c.trigger).filter((t) => t === "failure" || t === "stall")).toEqual(["failure"]);
  });

  it("guard: a request GenClass still holds is never sent once the XHR is opened again (its late decision does not send the old body)", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeSpecXHR(() => holder.clock!, () => ({ status: 200, body: "{}", latency: 10 }));
    XHR.sent = [];
    const manual = new ManualDecider();
    const s = setup({ decider: manual, triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    x.open("POST", "/api/a");
    x.send("old");
    x.open("POST", "/api/b");
    x.send("new");
    expect(XHR.sent).toEqual([]);
    await s.clock.advance(2000);
    expect(XHR.sent).toEqual(["POST /api/b new"]);
    const ops = [...s.rt.ops.byId.values()].filter((o) => o.kind === "xhr");
    expect(ops.map((o) => [o.name, o.status])).toEqual([
      ["POST /api/a", "aborted"],
      ["POST /api/b", "ok"],
    ]);
  });
});

describe("XMLHttpRequest observer: a held request is sent as the app passed it to send() (CONTRACT §0.5: holding is only latency)", () => {
  it("guard: URLSearchParams and typed-array bodies the app changes after send() are sent as they were", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeSpecXHR(() => holder.clock!, () => ({ status: 200, body: "{}", latency: 10 }));
    XHR.sent = [];
    const manual = new ManualDecider();
    const s = setup({ decider: manual, triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    // (only text waits: bytes go out in the app's own send())
    const q = new URLSearchParams({ item: "a" });
    const bytes = new Uint8Array([1, 2]);
    for (const [url, body] of [["/api/q", q], ["/api/b", bytes]] as const) {
      const x = new (s.g.XMLHttpRequest as typeof XHR)();
      x.open("POST", url);
      x.send(body);
    }
    expect(XHR.sent).toEqual(["POST /api/b 1,2"]); // the other one is held
    q.set("item", "changed");
    bytes[0] = 9;
    for (let i = 0; i < 10 && manual.pending.length; i++) {
      while (manual.pending.length) manual.answer();
      await s.clock.advance(50);
    }
    expect(XHR.sent).toEqual(["POST /api/b 1,2", "POST /api/q item=a"]);
  });

  it("observe, and guard with no ready model: send() gets the app's own body object at once (nothing is copied)", async () => {
    for (const mode of ["observe", "guard"] as const) {
      const bodies: unknown[] = [];
      class XHR extends EventTarget {
        readyState = 0;
        status = 0;
        responseType = "";
        open() {
          this.readyState = 1;
        }
        send(body?: unknown) {
          bodies.push(body);
        }
        getResponseHeader(): string | null {
          return null;
        }
        getAllResponseHeaders(): string {
          return "";
        }
      }
      const s = setup({ mode: mode === "observe" ? undefined : "guard", triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
      if (mode === "guard") s.decider.status = { state: "loading" };
      const own = [new URLSearchParams({ a: "1" }), new Uint8Array(8), new FormData()];
      for (const body of own) {
        const x = new (s.g.XMLHttpRequest as typeof XHR)();
        x.open();
        x.send(body);
      }
      expect(bodies.length).toBe(3);
      expect(bodies.every((b, i) => b === own[i])).toBe(true);
    }
  });
});

/** An XHR stand-in whose abort() follows the XHR spec: in flight, DONE with status 0, readystatechange, abort and
 * loadend, then UNSENT; at DONE, UNSENT with no event; opened and not sent, nothing. */
function makeAbortXHR(clock: () => FakeClock) {
  return class AbortXHR extends EventTarget {
    #rs = 0;
    #status = 0;
    #text = "";
    #sending = false;
    responseType = "";
    // as in a browser, a handler runs in every dispatch, also one that is not the XHR's own
    onreadystatechange: ((e: Event) => void) | null = null;
    onloadend: ((e: Event) => void) | null = null;
    constructor() {
      super();
      for (const t of ["readystatechange", "loadend"] as const) EventTarget.prototype.addEventListener.call(this, t, (e) => this[`on${t}`]?.(e));
    }
    get readyState() {
      return this.#rs;
    }
    get status() {
      return this.#status;
    }
    get statusText() {
      return this.#status === 200 ? "OK" : "";
    }
    get responseText() {
      return this.#text;
    }
    get response() {
      return this.#text;
    }
    open() {
      this.#rs = 1;
      this.#status = 0;
      this.#text = "";
      this.#sending = false;
    }
    send() {
      this.#sending = true;
      clock().setTimeout(() => {
        if (!this.#sending) return;
        this.#sending = false;
        this.#rs = 4;
        this.#status = 200;
        this.#text = '{"n":1}';
        this.#fire("readystatechange");
        if (this.#rs !== 4) return;
        this.#fire("load");
        this.#fire("loadend");
      }, 50);
    }
    abort() {
      if (this.#sending) {
        this.#sending = false;
        this.#rs = 4;
        this.#status = 0;
        this.#text = "";
        this.#fire("readystatechange");
        this.#fire("abort");
        this.#fire("loadend");
      }
      if (this.#rs === 4) {
        this.#rs = 0;
        this.#status = 0;
        this.#text = "";
      }
    }
    setRequestHeader() {}
    #fire(t: string) {
      this.dispatchEvent(new Event(t));
    }
    getResponseHeader(): string | null {
      return null;
    }
    getAllResponseHeaders(): string {
      return "";
    }
  };
}

/** An XHR stand-in with the spec's send() flag: send() throws InvalidStateError unless OPENED and not yet sent. */
function makeSendFlagXHR(clock: () => FakeClock) {
  return class SendFlagXHR extends EventTarget {
    static sent = 0;
    readyState = 0;
    status = 0;
    statusText = "";
    responseText = "";
    response: unknown = "";
    responseType = "";
    private sending = false;
    open(_method: string, _url: string) {
      this.readyState = 1;
      this.sending = false;
    }
    send(_body?: unknown) {
      if (this.readyState !== 1 || this.sending) throw new DOMException("The object's state must be OPENED.", "InvalidStateError");
      this.sending = true;
      SendFlagXHR.sent++;
      clock().setTimeout(() => {
        this.sending = false;
        this.readyState = 4;
        this.status = 200;
        this.responseText = this.response = "{}";
        this.dispatchEvent(new Event("readystatechange"));
        this.dispatchEvent(new Event("load"));
        this.dispatchEvent(new Event("loadend"));
      }, 50);
    }
    getResponseHeader(_k: string): string | null {
      return null;
    }
    getAllResponseHeaders(): string {
      return "";
    }
  };
}

describe("XMLHttpRequest observer: abort() of a request GenClass holds is the abort of a request in flight (CONTRACT §0.5)", () => {
  /** A typeahead's XHR, aborted while GenClass holds its request (`when: "request"`) or its response (`"delivery"`). */
  async function run(when: "request" | "delivery" | "native"): Promise<string[]> {
    const holder: { clock?: FakeClock } = { clock: when === "native" ? new FakeClock() : undefined };
    const XHR = makeAbortXHR(() => holder.clock!);
    const manual = new ManualDecider();
    const s = when === "native" ? null : setup({ decider: manual, triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    if (s) holder.clock = s.clock;
    const log: string[] = [];
    const x = new ((s?.g.XMLHttpRequest as typeof XHR) ?? XHR)();
    x.open();
    x.onreadystatechange = () => log.push(`readystatechange ${x.readyState} ${x.status}`);
    x.addEventListener("abort", () => log.push(`abort ${x.readyState}`));
    x.onloadend = () => log.push(`loadend ${x.readyState}`);
    x.addEventListener("load", () => log.push("load"));
    x.send();
    if (when === "delivery") {
      manual.answer(); // request: send
      await s!.clock.advance(60);
      expect(manual.pending.map((p) => p.req.trigger)).toEqual(["delivery"]);
    } else if (when === "request") expect(manual.pending.map((p) => p.req.trigger)).toEqual(["request"]);
    else await holder.clock!.advance(10);
    x.abort();
    log.push(`after ${x.readyState}`);
    while (manual.pending.length) manual.answer();
    await holder.clock!.advance(200);
    log.push(`later ${x.readyState}`);
    return log;
  }

  it("guard: aborting a held request or a held response fires readystatechange at DONE with status 0, abort and loadend, then UNSENT", async () => {
    const native = await run("native");
    expect(native).toEqual(["readystatechange 4 0", "abort 4", "loadend 4", "after 0", "later 0"]);
    expect(await run("request")).toEqual(native);
    expect(await run("delivery")).toEqual(native);
  });

  it("guard: abort and loadend of a held request are ProgressEvents of 0 bytes where the page has ProgressEvent", async () => {
    class ProgressEvent extends Event {
      lengthComputable: boolean;
      loaded: number;
      total: number;
      constructor(type: string, init: { lengthComputable?: boolean; loaded?: number; total?: number } = {}) {
        super(type);
        this.lengthComputable = !!init.lengthComputable;
        this.loaded = init.loaded ?? 0;
        this.total = init.total ?? 0;
      }
    }
    const holder: { clock?: FakeClock } = {};
    const XHR = makeAbortXHR(() => holder.clock!);
    const s = setup({ decider: new ManualDecider(), triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR, ProgressEvent } });
    holder.clock = s.clock;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    const seen: string[] = [];
    for (const t of ["abort", "loadend"]) x.addEventListener(t, (e) => seen.push(`${t} ${e instanceof ProgressEvent} ${(e as ProgressEvent).loaded} ${(e as ProgressEvent).total}`));
    x.open();
    x.send();
    x.abort();
    expect(seen).toEqual(["abort true 0 0", "loadend true 0 0"]);
  });
});

/**
 * An XHR stand-in with browser-like on* handlers: accessors on the prototype, called by a listener the object
 * registers itself (as the platform does), so a handler runs only if it is the one stored there.
 */
function makeHandlerXHR(clock: () => FakeClock) {
  const slot = new WeakMap<object, Map<string, unknown>>();
  const TYPES = ["readystatechange", "load", "loadend"];
  class HXHR extends EventTarget {
    #rs = 0;
    #status = 0;
    #sending = false;
    responseType = "";
    constructor() {
      super();
      const m = new Map<string, unknown>();
      slot.set(this, m);
      for (const t of TYPES)
        EventTarget.prototype.addEventListener.call(this, t, (e: Event) => {
          const f = m.get(t);
          if (typeof f === "function") f.call(this, e);
        });
    }
    get readyState() {
      return this.#rs;
    }
    get status() {
      return this.#status;
    }
    get statusText() {
      return "";
    }
    get responseText() {
      return "{}";
    }
    get response() {
      return "{}";
    }
    open() {
      this.#rs = 1;
      this.#status = 0;
      this.#sending = false;
    }
    send() {
      this.#sending = true;
      clock().setTimeout(() => {
        if (!this.#sending) return;
        this.#sending = false;
        this.#rs = 4;
        this.#status = 200;
        for (const t of TYPES) this.dispatchEvent(new Event(t));
      }, 10);
    }
    abort() {}
    setRequestHeader() {}
    getResponseHeader(): string | null {
      return null;
    }
    getAllResponseHeaders(): string {
      return "";
    }
  }
  for (const t of TYPES)
    Object.defineProperty(HXHR.prototype, `on${t}`, {
      configurable: true,
      get(this: object) {
        return slot.get(this)?.get(t) ?? null;
      },
      set(this: object, v: unknown) {
        slot.get(this)?.set(t, typeof v === "function" ? v : null);
      },
    });
  return HXHR;
}

describe("XMLHttpRequest observer: after disable(), listeners behave as without GenClass (CONTRACT §13)", () => {
  it("observe: after disable(), re-adding the same load listener on a reused XHR runs it once per response, and removing it runs it no more", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeHandlerXHR(() => holder.clock!);
    const s = setup({ mode: undefined, observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    let n = 0;
    const onLoad = () => n++;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    const poll = async () => {
      x.addEventListener("load", onLoad);
      x.open();
      x.send();
      await s.clock.advance(20);
    };
    await poll();
    expect(n).toBe(1);
    s.rt.disable();
    const runs: number[] = [];
    for (let i = 0; i < 2; i++) {
      n = 0;
      await poll();
      runs.push(n);
    }
    x.removeEventListener("load", onLoad);
    n = 0;
    x.open();
    x.send();
    await s.clock.advance(20);
    runs.push(n);
    expect(runs).toEqual([1, 1, 0]);
  });
});

describe("XMLHttpRequest observer: a held response's on* handlers that the platform calls run once (CONTRACT §0.5: holding is only latency)", () => {
  it("guard: handlers called by the XHR's own listener (as in browsers) run once, after the release, as without GenClass", async () => {
    // GenClass's dispatch of a held response marks the handlers the platform called, so it does not call them again
    async function run(withGenClass: boolean): Promise<string[]> {
      const holder: { clock?: FakeClock } = { clock: withGenClass ? undefined : new FakeClock() };
      const XHR = makeHandlerXHR(() => holder.clock!);
      const manual = new ManualDecider();
      const s = withGenClass ? setup({ decider: manual, triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } }) : null;
      if (s) holder.clock = s.clock;
      const x = new ((s?.g.XMLHttpRequest as typeof XHR) ?? XHR)() as InstanceType<typeof XHR> & Record<string, unknown>;
      const log: string[] = [];
      x.open();
      x.onreadystatechange = () => log.push(`readystatechange ${x.readyState}`);
      x.onload = () => log.push("onload");
      x.onloadend = () => log.push("onloadend");
      x.addEventListener("load", () => log.push("listener"));
      x.send();
      if (s) {
        manual.answer(); // request: send
        await s.clock.advance(20);
        expect(manual.pending.map((p) => p.req.trigger)).toEqual(["delivery"]);
        expect(log).toEqual([]);
        while (manual.pending.length) manual.answer();
      }
      await holder.clock!.advance(200);
      return log;
    }
    const native = await run(false);
    expect(native).toEqual(["readystatechange 4", "onload", "listener", "onloadend"]);
    expect(await run(true)).toEqual(native);
  });
});

describe("XMLHttpRequest observer: send() again while the request is in flight throws, as natively (INTERCEPTION.md)", () => {
  for (const mode of [undefined, "guard"] as const) {
    it(`${mode ?? "observe"}: the app gets InvalidStateError; the first request is sent once and its op ends`, async () => {
      const holder: { clock?: FakeClock } = {};
      const XHR = makeSendFlagXHR(() => holder.clock!);
      const s = setup({ mode, observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
      holder.clock = s.clock;
      const x = new (s.g.XMLHttpRequest as typeof XHR)();
      x.open("POST", "/api/a");
      x.send("1");
      let err: unknown = null;
      try {
        x.send("1");
      } catch (e) {
        err = e;
      }
      expect((err as DOMException | null)?.name).toBe("InvalidStateError");
      await s.clock.advance(1000);
      expect(XHR.sent).toBe(1);
      const ops = [...s.rt.ops.byId.values()].filter((o) => o.kind === "xhr");
      expect(ops.map((o) => [o.name, o.status])).toEqual([["POST /api/a", "ok"]]);
      expect(s.rt.ops.inFlight.size).toBe(0);
      expect(s.rt.history().filter((e) => e.name === "xhr.send-failed")).toEqual([]);
    });
  }

  it("guard: while GenClass still holds the first request, the second send() throws too and the held one is sent once", async () => {
    const holder: { clock?: FakeClock } = {};
    const XHR = makeSendFlagXHR(() => holder.clock!);
    const manual = new ManualDecider();
    const s = setup({ decider: manual, triage: "always", observe: { fetch: false, xhr: true }, extraGlobal: { XMLHttpRequest: XHR } });
    holder.clock = s.clock;
    const x = new (s.g.XMLHttpRequest as typeof XHR)();
    x.open("POST", "/api/a");
    x.send("1");
    expect(XHR.sent).toBe(0); // held
    expect(() => x.send("1")).toThrow(expect.objectContaining({ name: "InvalidStateError" }));
    expect(manual.pending).toHaveLength(1);
    manual.answer();
    await s.clock.advance(1000);
    expect(XHR.sent).toBe(1);
    const ops = [...s.rt.ops.byId.values()].filter((o) => o.kind === "xhr");
    expect(ops.map((o) => [o.name, o.status])).toEqual([["POST /api/a", "ok"]]);
    expect(s.rt.ops.inFlight.size).toBe(0);
  });
});
