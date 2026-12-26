// @vitest-environment happy-dom
// Where Reflex decides, equal writes are all sent and each caller gets its own answer, and a read never gets an answer that
// was asked for before a write of the page was done (src/observe/cache.ts, `shareable`): with a decider that would merge
// whatever it is offered. Whether the app hears a second press at all: test/reflex-second.test.ts. The one write that is
// merged, the renewal of a login: test/reflex-renewal.test.ts.
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { SubjectSpec } from "../src/situation/env.js";
import type { OpRec } from "../src/trace/ops.js";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { SENSES } from "../src/reflex/senses.js";
import { choice, drain, FakeClock, FakeServer, ScriptedDecider } from "./helpers.js";

const G = globalThis as unknown as Record<string, unknown>;
const real = { fetch: G.fetch, XMLHttpRequest: G.XMLHttpRequest };

interface Item {
  id: number;
  name: string;
}
interface Page {
  rt: RuntimeImpl;
  clock: FakeClock;
  server: FakeServer;
  /** Requests that reached the server, by address. */
  sent(path: string): number;
}
let now: Page | undefined;
let later = 0;

/** XMLHttpRequest on the fake server (its values are read through the prototype, as the browser's are). */
const xhrOn = (clock: FakeClock, server: FakeServer) =>
  class extends EventTarget {
    #how: [string, string] = ["GET", ""];
    #state = 0;
    #sent = false;
    #reply: { status: number; body: string } | undefined;
    #limit = 0;
    get readyState() {
      return this.#state;
    }
    get status() {
      return this.#reply?.status ?? 0;
    }
    get responseText() {
      return this.#reply?.body ?? "";
    }
    get response() {
      return this.responseText;
    }
    get responseType() {
      return "";
    }
    get timeout() {
      return this.#limit;
    }
    set timeout(ms: number) {
      this.#limit = ms;
    }
    open(m: string, url: string) {
      this.#how = [m, url];
      this.#state = 1;
      this.#sent = false;
    }
    setRequestHeader() {}
    #end(...types: string[]) {
      this.#state = 4;
      for (const t of ["readystatechange", ...types, "loadend"]) this.dispatchEvent(new Event(t));
    }
    send(body?: string) {
      this.#sent = true;
      if (this.#limit) clock.setTimeout(() => this.#state === 1 && this.#end("timeout"), this.#limit);
      void server.fetch(this.#how[1], { method: this.#how[0], body }).then(async (r) => {
        const text = await r.text();
        if (this.#state !== 1) return;
        this.#reply = { status: r.status, body: text };
        this.#end("load");
      });
    }
    abort() {
      if (this.#state === 1 && this.#sent) this.#end("abort");
      this.#state = 0;
    }
    getResponseHeader() {
      return "application/json";
    }
    getAllResponseHeaders() {
      return "content-type: application/json\r\n";
    }
  };

/** A page with a button. The decider merges two writes of items whenever that is offered, and hears every press. */
async function page(): Promise<Page> {
  const clock = new FakeClock();
  clock.t = later += 1_000_000; // (one global for all of them: what looking at the page may cost is counted there)
  const server = new FakeServer(clock);
  let n = 0;
  server.on("POST", "/api/items", ({ body }) => ({ status: 201, latency: 300, body: { id: ++n, name: /"name":"(.*?)"/.exec(body ?? "")?.[1] } }));
  server.on("POST", "/api/order", () => ({ latency: 100, body: { ok: true } }));
  G.fetch = server.fetch;
  G.XMLHttpRequest = xhrOn(clock, server);
  document.body.innerHTML = "<button id=add>Add</button>";
  const script = (r: EvaluateRequest, op?: { name: string }): Record<string, Answer> => {
    const all = (k: string) => Object.keys((r.questions[k] as { criteria: Record<string, string> } | undefined)?.criteria ?? {});
    const [kinds, offered] = [all("diagnosis"), all("action")];
    return { diagnosis: choice(kinds.includes("duplicate") ? "duplicate" : kinds[0], kinds), ...(offered.length ? { action: choice(offered.includes("coalesce") && !/order/.test(op?.name ?? "") ? "coalesce" : offered[0], offered) } : {}) };
  };
  const rt = createRuntime({
    clock,
    global: globalThis,
    // (like Reflex: it answers in the same task, and is asked about every request)
    decider: Object.assign(new ScriptedDecider(script), { senses: true, now: (r: EvaluateRequest, x: { spec: SubjectSpec }) => script(r, (x.spec as { op?: OpRec }).op) }),
    mode: "heal",
    report: "silent",
    observe: { fetch: true, xhr: true, user: true, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: true, untrustedEvents: true },
  }) as RuntimeImpl;
  rt.useSenses(SENSES);
  await rt.ready;
  return (now = { rt, clock, server, sent: (path) => server.hits.get(path) ?? 0 });
}

afterEach(async () => {
  now?.rt.destroy();
  now = undefined;
  Object.assign(G, real);
  document.body.innerHTML = "";
  await drain();
});

const button = () => document.getElementById("add")!;
const click = () => button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true }));
const add = (name = "Milk", init: RequestInit = {}): Promise<Item> =>
  (G.fetch as typeof fetch)("/api/items", { method: "POST", body: JSON.stringify({ name }), ...init }).then(async (r) => {
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return r.json() as Promise<Item>;
  });
const write = (path: string, body: unknown) => (G.fetch as typeof fetch)(path, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
const post = (path: string) => (G.fetch as typeof fetch)(path, { method: "POST", body: '{"by":5}' }).then((r) => r.json());

describe("a write of a second press that the app heard is sent, and gets its own answer", () => {
  /** Two presses, 90 ms apart; the app calls each time. */
  const calls = async (add2: (p: Page) => unknown, ms = 6000) => {
    const p = await page();
    let presses = 0;
    button().addEventListener("click", () => (presses++, void add2(p)));
    click();
    await p.clock.advance(90);
    click();
    await p.clock.advance(ms);
    expect([presses, p.sent("POST /api/items"), p.rt.interventions().map((r) => r.action)]).toEqual([2, 2, []]);
    return p;
  };

  it("a queue, a lock, a count of what is under way, Promise.all, a time limit", async () => {
    let done = 0;
    await calls(() => (add().then(() => done++), 0));
    expect(done).toBe(2);
    done = 0;
    let open = 0;
    await calls(() => (open++, add().finally(() => open--)));
    expect(open).toBe(0);
    await calls(() => Promise.all([add(), Promise.resolve()]).then(() => done++));
    expect(done).toBe(2);
    const errors: string[] = [];
    await calls((p) => {
      const c = new AbortController();
      const t = p.clock.setTimeout(() => c.abort(), 2000);
      return add("Milk", { signal: c.signal }).then(() => p.clock.clearTimeout(t), (e: Error) => errors.push(e.name));
    });
    expect(errors).toEqual([]);
  });

  it("the latest call only, or the one that is the last under way, goes on", async () => {
    let seq = 0;
    const went: string[] = [];
    await calls(async () => {
      const my = ++seq;
      await add();
      if (my === seq) went.push("latest");
    });
    let mutating = 0;
    await calls(async () => {
      mutating++;
      await add();
      if (mutating-- === 1) went.push("last one");
    });
    expect(went).toEqual(["latest", "last one"]);
  });

  it("a beat that the app sends every few seconds is not taken for the press that began it", async () => {
    let beats = 0;
    const p = await calls((q) => {
      void add();
      if (!beats++) q.clock.setTimeout(function again() {
        void add();
        q.clock.setTimeout(again, 4000);
      }, 4000);
    }, 3000);
    await p.clock.advance(10_000);
    expect(p.sent("POST /api/items")).toBe(5);
  });

  it("where the first caller goes on to another write, the second request is sent as the app sent it, before that one", async () => {
    const steps: ((r: Item) => unknown)[] = [
      () => post("/api/order"),
      (r) => write("/api/order", { item: r.id, event: crypto.randomUUID() }),
      (r) => drain().then(() => write("/api/order", { item: r.id })),
    ];
    for (const step of steps) {
      const p = await page();
      button().addEventListener("click", () => void add().then(step));
      click();
      await p.clock.advance(90);
      click();
      await p.clock.advance(4000);
      expect([p.sent("POST /api/items"), p.sent("POST /api/order")]).toEqual([2, 2]);
      p.rt.destroy();
      Object.assign(G, real);
      document.body.innerHTML = "";
      await drain();
    }
  });

  it("(XHR too)", async () => {
    const p = await page();
    button().addEventListener("click", () => {
      const x = new (G.XMLHttpRequest as new () => XMLHttpRequest)();
      x.open("POST", "/api/items");
      x.addEventListener("load", () => void post("/api/order"));
      x.send('{"name":"Milk"}');
    });
    click();
    await p.clock.advance(90);
    click();
    await p.clock.advance(4000);
    expect([p.sent("POST /api/items"), p.sent("POST /api/order")]).toEqual([2, 2]);
  });
});

describe("one more is one more", () => {
  /** Four presses; the page counts when an answer is there. */
  const count = async (label: string, body: string, gap: number) => {
    const p = await page();
    button().textContent = label;
    let n = 1;
    button().addEventListener("click", () => void (G.fetch as typeof fetch)("/api/items", { method: "POST", body }).then((r) => r.ok && n++));
    for (let i = 0; i < 4; i++) {
      click();
      await p.clock.advance(gap);
    }
    await p.clock.advance(2000);
    return [n - 1, p.sent("POST /api/items")];
  };
  it("a write that says by how much, and a button that says + or −: the page and the server count the same", async () => {
    for (const gap of [60, 90, 110, 130, 150]) {
      expect(await count("More", '{"add":1}', gap), `${gap}`).toEqual([4, 4]);
      for (const sign of ["+", "−", " +1 "]) expect(await count(sign, '{"id":7}', gap), `${sign} ${gap}`).toEqual([4, 4]);
    }
  });
});

describe("an import with two equal rows sends both", () => {
  const ROWS = ["Bus", "Lunch", "Coffee", "Coffee"];
  const look = (name: string) => (G.fetch as typeof fetch)(`/api/kinds/${name}`).then((r) => r.json());
  const WAYS: [string, (p: Page) => unknown][] = [
    ["all at once", () => ROWS.map((r) => add(r))],
    ["all at once, each when its own kind is known", () => ROWS.map((r) => look(r).then(() => add(r)))],
    ["two at a time", () => {
      const todo = [...ROWS];
      const work = async () => {
        for (let r; (r = todo.shift()); ) await add(r);
      };
      return [work(), work()];
    }],
    ["100 ms apart", (p) => ROWS.forEach((r, i) => p.clock.setTimeout(() => void add(r), i * 100))],
  ];
  it.each(WAYS)("%s", async (_name, send) => {
    const p = await page();
    for (const r of ROWS) p.server.on("GET", `/api/kinds/${r}`, { body: {}, latency: 40 });
    button().addEventListener("click", () => void send(p));
    click();
    await p.clock.advance(4000);
    expect(p.sent("POST /api/items")).toBe(4);
    expect(p.rt.interventions().filter((r) => /POST/.test(r.changed ?? ""))).toEqual([]);
  });
});

describe("a read never shares an answer that was asked for before a write of this page was done", () => {
  /** What is read at each of `reads` ms, while the page pays 30 at 100 ms, which takes 200 ms; and how many reads were sent. */
  const balance = async (reads: number[], to = "/api/pay") => {
    const p = await page();
    let left = 100;
    p.server.on("GET", "/api/balance", () => ({ body: { left }, latency: 40 }));
    p.server.on("POST", to.replace(/^https:..[^/]+/, ""), () => ((left -= 30), { body: {}, latency: 200 }));
    const got: number[] = [];
    reads.forEach((t, i) => p.clock.setTimeout(() => void (G.fetch as typeof fetch)("/api/balance").then((r) => r.json()).then((x) => (got[i] = (x as { left: number }).left)), t));
    p.clock.setTimeout(() => void (G.fetch as typeof fetch)(to, { method: "POST", body: '{"sum":30}' }), 100);
    await p.clock.advance(4000);
    return [got, p.sent("GET /api/balance")];
  };
  it("the balance before a payment to another address, and after it", async () => {
    expect(await balance([0, 800])).toEqual([[100, 70], 2]);
  });
  it("one that was asked for while the payment was under way is not handed out later either", async () => {
    expect((await balance([150, 800]))[1]).toBe(2);
  });
  it("(two after it share one answer, and what goes to another origin does not count)", async () => {
    expect(await balance([800, 900])).toEqual([[70, 70], 1]);
    expect((await balance([0, 800], "https://track.test/seen"))[1]).toBe(1);
  });
});
