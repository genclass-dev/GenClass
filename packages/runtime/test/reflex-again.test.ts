// @vitest-environment happy-dom
// `again` and the numbers of a late answer (src/reflex/late.ts, asked.ts, redo.ts) on real pages in a small DOM, with fetch and XHR and the
// injected clock. The scripted decider takes the named action whenever it is offered, so what these pages show in the
// end is what the guards alone keep safe: a correct app must end as it would have without GenClass. What the page says
// (asked.ts) is for the model: there the tests look at its numbers.
import { afterEach, describe, expect, it } from "vitest";
import "./discover-register.js";
import { createRuntime } from "../src/index.js";
import type { Answer, EvaluateRequest } from "../src/types.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { Late, reflexFeatures } from "../src/reflex/index.js";
import { Redo, type Setter } from "../src/reflex/redo.js";
import type { OpRec } from "../src/trace/ops.js";
import { choice, drain, FakeClock, FakeServer, ScriptedDecider } from "./helpers.js";
import { loadReact, type ReactMods } from "./discover-react-load.js";

const G = globalThis as unknown as Record<string, unknown>;
const real = { fetch: G.fetch, xhr: G.XMLHttpRequest, set: G.setTimeout, clear: G.clearTimeout, title: "" };
const LAT: Record<string, number> = { Lima: 500, Lyon: 90, Oslo: 100, Rome: 700 };

interface Found {
  q: string;
  page: number;
  total: number;
  items: string[];
}
interface Page {
  rt: RuntimeImpl;
  clock: FakeClock;
  server: FakeServer;
  /** What the model was offered at each question about a delivery, and the numbers it got. */
  asked: { offered: string[]; x: Record<string, number> }[];
  /** Why an answer could not be kept back, each time that was asked before it was given to the app. */
  /** The numbers about each answer that came after a newer one, just before the app got it. */
  seen: Record<string, number>[];
  /** The answers the app got, in order, with the time. */
  got: [string, number][];
  get(url: string, o?: { timeout?: number; init?: RequestInit }): Promise<Found>;
  R: ReactMods;
}
let now: Page | undefined;
let later = 0;

/** XMLHttpRequest on the fake server. */
const xhrOn = (clock: FakeClock) =>
  class extends EventTarget {
    readyState = 0;
    status = 0;
    responseText = "";
    response = "";
    responseType = "";
    timeout = 0;
    url = "";
    open(_m: string, url: string) {
      this.url = url;
      this.readyState = 1;
    }
    send() {
      clock.setTimeout(() => {
        this.readyState = 4;
        this.status = fails?.(new URL(this.url, "http://app.test/")) ? 500 : 200;
        this.responseText = this.response = JSON.stringify(answer(new URL(this.url, "http://app.test/")));
        for (const t of ["progress", "readystatechange", "load", "loadend"]) this.dispatchEvent(Object.assign(new Event(t), { loaded: this.response.length }));
      }, wait(new URL(this.url, "http://app.test/")));
    }
    getResponseHeader() {
      return "application/json";
    }
    getAllResponseHeaders() {
      return "";
    }
  };
/** What another endpoint than a plain search answers, and when (undefined: as below). */
let says: ((u: URL) => unknown) | undefined;
let takes: ((u: URL) => number | undefined) | undefined;
let fails: ((u: URL) => boolean) | undefined;
const answer = (u: URL): unknown => {
  if (says) return says(u);
  const q = u.searchParams.get("q")!;
  const page = u.searchParams.get("page") ?? "";
  return { q, page: 1, total: q === "Lima" ? 40 : 7, items: ["Street", "Avenue", "Square"].map((x) => `${q} ${x}${page}`) };
};
const wait = (u: URL): number => takes?.(u) ?? (u.searchParams.get("page") ? 60 : (LAT[u.searchParams.get("q")!] ?? 100));

function page(html: string, o: { pick?: string[]; mode?: "observe" | "guard" | "heal"; via?: "fetch" | "xhr"; senses?: boolean; react?: boolean; enabled?: unknown } = {}): Page {
  const { pick = ["again"], mode = "heal", via = "fetch" } = o;
  const clock = new FakeClock();
  clock.t = later += 1_000_000; // (one global for all of them: what looking at the page may cost is counted there)
  const server = new FakeServer(clock);
  says = takes = fails = undefined;
  for (const path of ["/api/search", "/api/rows/1", "/api/rows/2", "/api/rows/3", "/api/side"]) server.on("GET", path, ({ url }) => ({ body: answer(url), latency: wait(url), status: fails?.(url) ? 500 : 200 }));
  server.on("PUT", "/api/search", { body: { ok: true }, latency: 50 });
  G.fetch = server.fetch;
  G.XMLHttpRequest = xhrOn(clock);
  G.setTimeout = (f: () => void, ms = 0) => clock.setTimeout(f, ms);
  G.clearTimeout = (t: unknown) => clock.clearTimeout(t);
  delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  sessionStorage.clear();
  document.title = "Search";
  document.documentElement.className = "";
  document.body.innerHTML = html;
  const asked: Page["asked"] = [];
  const script = (r: EvaluateRequest): Record<string, Answer> => {
    const diagnosis = choice("stale", Object.keys((r.questions.diagnosis as { criteria: Record<string, string> }).criteria));
    const offered = Object.keys((r.questions.action as { criteria: Record<string, string> } | undefined)?.criteria ?? {});
    if (r.trigger === "delivery") {
      const live = rt as unknown as { env: never; lastBuilt: { delivery: { spec: never } } };
      asked.push({ offered, x: reflexFeatures(live.env, live.lastBuilt.delivery.spec) });
    }
    return offered.length ? { diagnosis, action: choice(pick.find((p) => offered.includes(p)) ?? offered[0], offered) } : { diagnosis };
  };
  const decider = Object.assign(new ScriptedDecider(script), { senses: o.senses ?? true });
  const rt = createRuntime({
    clock,
    global: globalThis,
    decider,
    mode,
    ...(o.enabled ? { enabled: o.enabled as never } : {}),
    report: "silent",
    autoState: !!o.react as never,
    policy: { holdBudgetMs: 800 },
    observe: { fetch: true, xhr: true, user: true, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: true, untrustedEvents: true },
  }) as RuntimeImpl;
  rt.useLate(Late);
  const got: Page["got"] = [];
  const late = (rt as unknown as { late: Late }).late;
  const seen: Page["seen"] = [];
  const look = late.look.bind(late);
  late.look = (h) => {
    const i = look(h);
    const x: Record<string, number> = {};
    if (i?.newer) seen.push(x), late.features(i, clock.now(), (k, v) => v !== undefined && v !== null && (x[k] = Number(v)));
    return i;
  };
  const p: Page = {
    rt,
    clock,
    server,
    asked,
    got,
    seen,
    R: undefined as never,
    get: (url, { timeout, init } = {}) =>
      new Promise((ok, no) => {
        const done = (d: Found) => (got.push([d.q, clock.now()]), ok(d));
        if (via === "fetch") return void (G.fetch as typeof fetch)(url, init).then(async (r) => done((await r.json()) as never), no);
        const x = new (G.XMLHttpRequest as new () => XMLHttpRequest)();
        x.open("GET", url);
        if (timeout) x.timeout = timeout;
        x.addEventListener("load", () => done(JSON.parse(x.responseText) as never), { once: true });
        x.send();
      }),
  };
  if (o.react) p.R = loadReact(true);
  now = p;
  return p;
}

afterEach(async () => {
  now?.rt.destroy();
  now = undefined;
  Object.assign(G, { fetch: real.fetch, XMLHttpRequest: real.xhr, setTimeout: real.set, clearTimeout: real.clear });
  document.body.innerHTML = "";
  await drain();
});

const $ = (id: string) => document.getElementById(id)!;
const type = (v: string) => {
  // (React puts a setter of its own on the element, to tell the visitor's changes from its own)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call($("q"), v);
  $("q").dispatchEvent(new Event("input", { bubbles: true }));
};
const press = (id: string) => $(id).dispatchEvent(new MouseEvent("click", { bubbles: true }));
const list = () => [...$("results").children].map((x) => x.textContent).join();
const li = (d: { items: string[] }) => d.items.map((x) => `<li>${x}</li>`).join("");
/** (a page may be gone by the time an answer comes) */
const show = (d: { items: string[] }) => document.getElementById("results")?.replaceChildren(...d.items.map((x) => Object.assign(document.createElement("li"), { textContent: x })));
const are = (q: string) => ["Street", "Avenue", "Square"].map((x) => `${q} ${x}`).join();
const url = (q: string) => `/api/search?q=${q}`;
const did = (p: Page) => p.rt.interventions().map((r) => `${r.action}${r.ok ? "" : "!"}`);
const FIRST = "<li>Popular one</li><li>Popular two</li><li>Popular three</li>";
const FORM = `<input id=q aria-label=Search><button id=other>Other</button><ul id=results>${FIRST}</ul>`;
/** What the numbers say of the last late answer: the page asks for the newer one, which took a place. */
const over = (p: Page) => ["y.says", "y.replaced"].every((k) => p.seen.at(-1)![k] === 1);
/** Lima (slow), then Lyon (fast): Lima's answer comes last. */
async function race(p: Page, ms = 1000, ask: (q: string) => void = type) {
  ask("Lima");
  await p.clock.advance(55);
  ask("Lyon");
  await p.clock.advance(ms);
}
/** And then Rome (slower still): Lima's answer comes at 500 ms, when only Rome's is still on its way, until 810. */
async function three(p: Page, ms = 1500, ask: (q: string) => void = type) {
  await race(p, 55, ask);
  ask("Rome");
  await p.clock.advance(ms);
}

for (const via of ["fetch", "xhr"] as const) {
  /** A naive search: whatever arrives is shown. */
  const naive = (o: Parameters<typeof page>[1] = {}, html = FORM) => {
    const p = page(html, { via, ...o });
    $("q").addEventListener("input", (e) => void p.get(url((e.target as HTMLInputElement).value)).then((d) => show(d)));
    return p;
  };
  const cities = (p: Page) => p.got.map((g) => g[0]);
  const tabs = (mark: boolean, o: Parameters<typeof page>[1] = {}) => {
    const p = page(`<button id=Lima>Lima</button><button id=Lyon>Lyon</button><button id=Rome>Rome</button><ul id=results>${FIRST}</ul>`, { via, ...o });
    for (const b of document.querySelectorAll("button"))
      b.addEventListener("click", () => {
        if (mark) for (const x of document.querySelectorAll("button")) x.classList.toggle("on", x === b);
        void p.get(url(b.id)).then((d) => show(d));
      });
    return p;
  };

  describe(`every answer reaches the app (${via})`, () => {
    it("tabs that are list items: their `value` is a number", async () => {
      for (const mode of ["heal", "observe"] as const) {
        const p = page(`<ul><li id=Lima>Lima</li><li id=Lyon>Lyon</li><li id=Rome>Rome</li></ul><ul id=results>${FIRST}</ul>`, { via, mode });
        for (const q of ["Lima", "Lyon", "Rome"]) $(q).addEventListener("click", () => void p.get(url(q)).then((d) => show(d)));
        await three(p, 1500, press);
        expect([cities(p), (p.rt as unknown as { late: { dead: boolean } }).late.dead]).toEqual([["Lyon", "Lima", "Rome"], false]);
        p.rt.destroy();
        await drain();
      }
    });

    it("a password and a card number are not read", async () => {
      for (const field of ["type=password", "autocomplete=cc-number"]) {
        const p = page(`<input id=q ${field}><ul id=results>${FIRST}</ul>`, { via });
        let v = "";
        const readers = new Set<string>();
        Object.defineProperty($("q"), "value", { get: () => (readers.add(/reflex\/\w+\.ts/.exec(new Error().stack!)?.[0] ?? "other"), v) });
        const ask = (q: string) => {
          v = q;
          $("q").dispatchEvent(new Event("input", { bubbles: true }));
        };
        $("q").addEventListener("input", () => void p.get(url(v)).then((d) => show(d)));
        await three(p, 1500, ask);
        expect([[...readers].filter((x) => x !== "other"), cities(p), p.seen.at(-1)!["y.says"]]).toEqual([[], ["Lyon", "Lima", "Rome"], 0]);
        p.rt.destroy();
        await drain();
      }
    });

    it("an error of this sense, wherever it happens: the app gets every answer, hears of no error, and the sense is off", async () => {
      let hit = 0;
      const broken = () => {
        hit++;
        throw new Error("broken");
      };
      type Inner = { about: Record<string, unknown>; redo: Record<string, unknown>; dead: boolean } & Record<string, unknown>;
      const heard: unknown[] = [];
      const caught = (e: unknown) => void heard.push(e);
      process.on("unhandledRejection", caught);
      window.addEventListener("error", caught);
      for (const [at, name] of [["about", "over"], ["about", "acted"], ["about", "sent"], ["about", "see"], ["about", "pair"], ["about", "watch"], ["", "first"], ["", "saw"], ["", "words"], ["", "page"], ["", "watch"], ["", "learn"], ["", "forget"], ["", "acts"], ["", "known"], ["", "wait"], ["", "overlap"], ["", "gave"], ["", "numbers"], ["", "judge"]])
        for (const when of [0, 5, 400]) {
          hit = 0;
          const p = naive();
          const late = (p.rt as unknown as { late: Inner }).late;
          const o = at ? (late[at] as Record<string, unknown>) : late;
          expect(typeof o[name], name).toBe("function");
          if (!when) o[name] = broken;
          await race(p, 55);
          type("Rome");
          if (when) await p.clock.advance(when), (o[name] = broken);
          (G.setTimeout as typeof setTimeout)(() => undefined, 200);
          await p.clock.advance(500);
          type("Oslo");
          await p.clock.advance(1500);
          expect([name, when, cities(p).sort(), heard.map(String), late.dead]).toEqual([name, when, ["Lima", "Lyon", "Oslo", "Rome"], [], hit > 0]);
          if (!when) expect([name, hit > 0]).toEqual([name, true]);
          p.rt.destroy();
          await drain();
        }
      process.off("unhandledRejection", caught);
      window.removeEventListener("error", caught);
    });
  });
}

describe("what the numbers say about an older answer, each time next to a correct page that looks alike", () => {
  type Row = { id: number; name: string; phone: string };
  const NAMES: Record<string, string[]> = { a: ["Ada Lovelace", "Alan Turing", "Amy Noether"], b: ["Bob Kahn", "Bea Shannon", "Bo Dijkstra"], c: ["Cy Young", "Cleo Hopper", "Carl Gauss"] };
  const rowsOf = (k: string, n = 0): Row[] => (NAMES[k] ?? []).map((name, i) => ({ id: 7000 + 10 * n + i, name, phone: `+1 555 0${n}${i}77` }));
  /** A page that asks `/api/search?…` for rows; the first question takes 500 ms, all others 90. */
  const rows = (html: string, o: { body?: (u: URL) => unknown; slow?: (u: URL) => boolean } & Parameters<typeof page>[1] = {}) => {
    const p = page(html, o);
    let n = 0;
    says = o.body ?? ((u) => ({ rows: rowsOf(u.searchParams.get("k") ?? "a") }));
    takes = (u) => ((o.slow ? o.slow(u) : !n++) ? 500 : 90);
    return p;
  };
  const get = async (path: string) => (await (await (G.fetch as typeof fetch)(path)).json()) as { rows: Row[]; total?: number };
  const put = (id: string) => (d: { rows: Row[] }) => document.getElementById(id)?.replaceChildren(...d.rows.map((x) => Object.assign(document.createElement("p"), { textContent: x.name })));
  const text = (id: string) => [...$(id).children].map((x) => x.textContent).join();
  const names = (k: string) => NAMES[k].join();
  const START = "<p>Nobody yet</p><p>Nothing here</p>";
  const choose = (id: string, v: string) => {
    ($(id) as HTMLSelectElement).value = v;
    $(id).dispatchEvent(new Event("change", { bubbles: true }));
  };
  const fill = (v: string, id = "q") => {
    ($(id) as HTMLInputElement).value = v;
    $(id).dispatchEvent(new Event("input", { bubbles: true }));
  };
  /** (GenClass gives what it still holds to the app, which may show it on what is left of this page) */
  const end = async (p: Page) => (p.rt.destroy(), await drain());
  const step = (p: Page, ms = 55) => p.clock.advance(ms);

  it("one word still being typed, on an empty page, also when nothing is found; two words in a list that grows", async () => {
    for (const found of [true, false]) {
      const p = rows("<input id=q><div id=out></div>", { body: (u) => ({ rows: u.searchParams.get("q") === "li" ? rowsOf("a") : found ? rowsOf("b", 1) : [] }) });
      $("q").addEventListener("input", () => void get(`/api/search?q=${($("q") as HTMLInputElement).value}`).then(put("out")));
      fill("li");
      await step(p);
      fill("lima");
      await step(p, 1000);
      expect(over(p)).toBe(true);
      await end(p);
    }
    const o = rows("<input id=q><div id=out></div>", { body: (u) => ({ rows: rowsOf(u.searchParams.get("q")!) }) });
    $("q").addEventListener("input", () => void get(`/api/search?q=${($("q") as HTMLInputElement).value}`).then((d) => d.rows.forEach((x) => $("out").append(Object.assign(document.createElement("p"), { textContent: x.name })))));
    fill("a");
    await step(o);
    fill("b");
    await step(o, 1000);
    expect([text("out"), over(o)]).toEqual([`${names("b")},${names("a")}`, false]);
  });

  /** Two choices for one list. */
  const two = () => {
    const pick = (id: string) => `<select id=${id}><option value="">All</option><option>a</option><option>b</option></select>`;
    const p = rows(`<header>${pick("k")}</header><nav>${pick("m")}</nav><div id=out>${START}</div>`, {
      body: (u) => ({ rows: u.searchParams.get("m") ? rowsOf("b", 1) : rowsOf("a") }),
    });
    const load = () => {
      const u = new URLSearchParams();
      for (const id of ["k", "m"]) if (($(id) as HTMLSelectElement).value) u.set(id, ($(id) as HTMLSelectElement).value);
      return get(`/api/search?${u}`);
    };
    $("k").addEventListener("change", () => void load().then(put("out")));
    $("m").addEventListener("change", () => void load().then(put("out")));
    return p;
  };

  it("two filters of one list", async () => {
    const p = two();
    choose("k", "a");
    await step(p);
    choose("m", "b");
    await step(p, 1000);
    expect(over(p)).toBe(true);
  });

  it("the second filter is taken back while the first question is open, and the app knows that it is", async () => {
    const p = two();
    choose("k", "a");
    await step(p);
    choose("m", "b");
    await step(p, 200);
    $("m").addEventListener("change", (e) => e.stopImmediatePropagation(), { capture: true, once: true });
    ($("m") as HTMLSelectElement).value = "";
    await step(p, 1000);
    expect([text("out"), over(p)]).toEqual([names("a"), false]);
  });

  it("a list for the field and a panel for a row: the field still says what the older one is for", async () => {
    const p = rows(`<input id=q><button id=more>Details</button><div id=out>${START}</div><div id=panel>${START}</div>`, { body: (u) => ({ rows: u.searchParams.get("k") ? rowsOf("a") : rowsOf("b", 1) }) });
    $("q").addEventListener("input", () => void get(`/api/search?k=${($("q") as HTMLInputElement).value}`).then(put("out")));
    $("more").addEventListener("click", () => void get("/api/search?row=7").then(put("panel")));
    fill("ada");
    await step(p);
    press("more");
    await step(p, 1000);
    expect([text("out"), text("panel"), p.asked.at(-1)!.x["y.says"]]).toEqual([names("a"), names("b"), 0]);
  });

  it("a search, and the next page of it: the button asks for what the field says, and one thing more", async () => {
    const p = rows(`<input id=q><button id=next>Next</button><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf(u.searchParams.get("page") === "1" ? "a" : "b") }) });
    const go = (page: number) => void get(`/api/search?k=${($("q") as HTMLInputElement).value}&page=${page}`).then(put("out"));
    $("q").addEventListener("input", () => go(1));
    $("next").addEventListener("click", () => go(2));
    fill("ada");
    await step(p);
    press("next");
    await step(p, 1000);
    expect(over(p)).toBe(true);
  });

  it("a request of a timer's is not about what was pressed or typed before it", async () => {
    for (const act of [() => press("star"), () => fill("Bob", "name")]) {
      const p = rows(`<input id=q><input id=name><button id=star>Star</button><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf(u.searchParams.get("k") ? "a" : "b") }) });
      $("q").addEventListener("input", () => void get(`/api/search?sort=name&k=${($("q") as HTMLInputElement).value}`).then(put("out")));
      fill("ada");
      await step(p);
      act();
      await step(p, 100);
      p.rt.op("poll", () => void get("/api/search?sort=name").then(put("out")));
      await step(p, 1000);
      expect([text("out"), p.asked.at(-1)!.x["y.says"]]).toEqual([names("a"), 0]);
      await end(p);
    }
  });

  it("the first control is gone: nothing says what it asked for", async () => {
    const p = rows(`<div id=box><button id=one>One</button></div><button id=two>Two</button><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf(u.searchParams.get("k") === "1" ? "a" : "b") }) });
    $("one").addEventListener("click", () => void get("/api/search?k=1").then(put("out")));
    $("two").addEventListener("click", () => void get("/api/search?k=2").then(put("out")));
    press("one");
    await step(p);
    press("two");
    $("one").remove();
    await step(p, 1000);
    expect(p.asked.at(-1)!.x["y.says"]).toBe(0);
  });

  it("tabs that remember what they asked for: the mark goes back to the first one", async () => {
    const p = rows(`<button id=a>First</button><button id=b>Second</button><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf(u.searchParams.get("tab") === "701" ? "a" : "b") }) });
    const all = new Map<string, Promise<{ rows: Row[] }>>();
    let cur = "";
    for (const id of ["a", "b"])
      $(id).addEventListener("click", () => {
        cur = id;
        for (const x of ["a", "b"]) $(x).className = x === id ? "on" : "";
        if (!all.has(id)) all.set(id, get(`/api/search?tab=${id === "a" ? 701 : 702}`));
        void all.get(id)!.then((d) => cur === id && put("out")(d));
      });
    press("a");
    await step(p);
    press("b");
    await step(p, 1000);
    expect([text("out"), over(p)]).toEqual([names("b"), true]);
    press("a");
    await step(p, 100);
    expect(text("out")).toBe(names("a"));
  });

  it("a suggestion that fills the field in and goes away; a suggestion that says something else", async () => {
    for (const same of [true, false]) {
      const p = rows(`<input id=q><button id=hint>b</button><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf(u.searchParams.get("k") === "b" ? "b" : "a") }) });
      $("q").addEventListener("input", () => void get(`/api/search?sort=name&k=${($("q") as HTMLInputElement).value}`).then(put("out")));
      $("hint").addEventListener("click", () => {
        ($("q") as HTMLInputElement).value = same ? "b" : "someone";
        $("hint").remove();
        void get("/api/search?sort=name&k=b").then(put("out"));
      });
      fill("x");
      await step(p);
      press("hint");
      await step(p, 1000);
      expect(over(p)).toBe(same);
      await end(p);
    }
  });

  it("next, and next again; load more, and more again", async () => {
    for (const grows of [false, true]) {
      const p = rows(`<button id=next>Next</button><b id=at>Page 0</b><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf("abc"[+u.searchParams.get("page")! - 1], +u.searchParams.get("page")!) }) });
      let at = 0;
      $("next").addEventListener("click", () => {
        $("at").textContent = `Page ${++at}`;
        void get(`/api/search?page=${at}`).then((d) => (grows ? d.rows.forEach((x) => $("out").append(Object.assign(document.createElement("p"), { textContent: x.name }))) : put("out")(d)));
      });
      press("next");
      await step(p);
      press("next");
      await step(p, 1000);
      expect([text("out"), over(p)]).toEqual(grows ? [`Nobody yet,Nothing here,${names("b")},${names("a")}`, false] : [names("a"), true]);
      await end(p);
    }
  });

  it("rows with a button each: known only once answers took each other's place; a place of its own under each row", async () => {
    for (const own of [false, true]) {
      const p = rows(`<ul>${["a", "b", "c"].map((k) => `<li><button id=${k}>Open ${k}</button><div id=out${k}></div></li>`).join("")}</ul><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf(u.pathname.slice(-1) === "1" ? "a" : u.pathname.slice(-1) === "2" ? "b" : "c") }) });
      let n = 0;
      takes = (u) => (u.pathname.endsWith("1") ? 500 : 90 + 0 * n++);
      for (const [i, k] of ["a", "b", "c"].entries()) $(k).addEventListener("click", () => void get(`/api/rows/${i + 1}`).then(put(own ? `out${k}` : "out")));
      const both = async () => (press("a"), await step(p), press("b"), await step(p, 1000));
      await both();
      expect(text(own ? "outa" : "out")).toBe(names("a"));
      press("c");
      await step(p, 300);
      if (own) $("outa").replaceChildren(), $("outb").replaceChildren();
      await both();
      expect([text(own ? "outa" : "out"), over(p)]).toEqual([names("a"), !own]);
      await end(p);
    }
  });

  it("rows that both answers have stay; a log that keeps its last lines", async () => {
    for (const log of [false, true]) {
      const li = (k: string) => `<p data-k="${k}">${k}</p>`;
      const p = rows(`<input id=q><div id=out>${(log ? ["Zed Shaw", "Kurt Fix", "Max Stern", ...NAMES.a.slice(0, 2)] : [...NAMES.a, "Zed Shaw"]).map(li).join("")}</div>`, { body: (u) => ({ rows: u.searchParams.get("q") === "one" ? rowsOf("c", 2) : [...rowsOf("a").slice(0, 2), ...rowsOf("b", 1).slice(0, 2)] }) });
      $("q").addEventListener("input", () => void get(`/api/search?q=${($("q") as HTMLInputElement).value}`).then((d) => {
        if (!$("out")) return;
        const have = new Map([...$("out").children].map((x) => [x.textContent!, x]));
        if (log) for (const x of d.rows) $("out").insertAdjacentHTML("beforeend", li(x.name)), $("out").firstElementChild!.remove();
        else {
          for (const [k, x] of have) if (!d.rows.some((r) => r.name === k)) x.remove();
          for (const x of d.rows) if (!have.has(x.name)) $("out").insertAdjacentHTML("beforeend", li(x.name));
        }
      }));
      fill("one");
      await step(p);
      fill("two");
      await step(p, 1000);
      expect([text("out"), over(p)]).toEqual([log ? ["Bob Kahn", "Bea Shannon", ...NAMES.c].join() : names("c"), !log]);
      await end(p);
    }
  });

  it("a step that says which week was asked for", async () => {
    const p = rows(`<button id=next>Next</button><b id=at>Week 10</b><div id=out>${START}</div>`, { body: (u) => ({ rows: rowsOf("abc"[+u.searchParams.get("from")! - 611]) }) });
    let at = 10;
    $("next").addEventListener("click", () => {
      $("at").textContent = `Week ${++at}`;
      void get(`/api/search?from=${600 + at}`).then(put("out"));
    });
    press("next");
    await step(p);
    press("next");
    await step(p, 1000);
    expect([$("at").textContent, over(p)]).toEqual(["Week 12", true]);
    await end(p);
  });

  it("the same question twice: nobody knows which answer knows more; another question by the same button", async () => {
    for (const same of [true, false]) {
      const p = rows(`<button id=load>Load</button><div id=out>${START}</div>`, { body: (u) => ({ rows: u.searchParams.get("v") === "1" ? rowsOf("b") : rowsOf(same ? "c" : "a") }) });
      let n = 0;
      let asked = 0;
      if (same) says = () => ({ rows: rowsOf(asked++ ? "b" : "c") });
      $("load").addEventListener("click", () => void get(same ? "/api/search?day=1" : `/api/search?day=1&v=${n++}`).then(put("out")));
      press("load");
      await step(p);
      press("load");
      await step(p, 1000);
      expect([over(p), p.seen.at(-1)!["y.says"]]).toEqual(same ? [false, 0] : [true, 1]);
      await end(p);
    }
  });
});

describe("again: what a late answer wrote over is put back", () => {
  type Use = (R: ReactMods["React"], get: (q: string) => Promise<Found>) => { items: string[]; more?: unknown; go: (q: string) => void };
  /** A React search on an empty page: nobody knows there that answers replace each other, so the damage comes first. */
  const app = (use: Use, o: Parameters<typeof page>[1] = {}) => {
    const p = page("<div id=root></div>", { react: true, ...o });
    const { React, client } = p.R;
    const h = React.createElement;
    const seen: unknown[] = [];
    const App = () => {
      const [q, setQ] = React.useState("");
      const { items, more, go } = use(React, (x) => p.get(url(x)));
      seen.push(more);
      return h("div", null, h("input", { id: "q", value: q, onChange: (e: { target: { value: string } }) => (setQ(e.target.value), go(e.target.value)) }), h("ul", { id: "results" }, items.map((x) => h("li", { key: x }, x))), h("p", { id: "more" }, JSON.stringify(more)));
    };
    const root = client.createRoot($("root"));
    root.render(h(App));
    return { p, seen, root };
  };
  const more = () => JSON.parse($("more").textContent || "null") as unknown;

  it("React state: the values the newer answer had set, and nothing that counts", async () => {
    const { p } = app((R, get) => {
      const [items, setItems] = R.useState([]);
      const [total, setTotal] = R.useState(0);
      const [busy, setBusy] = R.useState(0);
      const [done, setDone] = R.useState(0);
      const [answers, setAnswers] = R.useState(0);
      return {
        items,
        more: { total, busy, done, answers },
        go: async (q: string) => {
          setBusy((n: number) => n + 1);
          const d = await get(q);
          setItems(d.items);
          setTotal(d.total);
          setBusy((n: number) => n - 1);
          setDone(() => 1);
          setAnswers((n: number) => n + 1);
        },
      };
    });
    await p.clock.advance(10);
    await race(p);
    expect(list()).toBe(are("Lyon"));
    expect(more()).toEqual({ total: 7, busy: 0, done: 1, answers: 2 });
    expect(did(p)).toEqual(["again"]);
    expect(p.asked.at(-1)!.x).toMatchObject({ "y.landed": 1, "y.way": 1 });
    expect(p.asked.filter((a) => a.offered.includes("again")).length).toBe(1);
    expect(p.server.log.length).toBe(2); // nothing is asked for again
  });

  it("an object, a reducer; and in observe mode nothing", async () => {
    const object: Use = (R, get) => {
      const [s, set] = R.useState({ items: [], error: null });
      return { items: s.items, go: async (q) => set({ items: (await get(q)).items, error: null }) };
    };
    const reducer: Use = (R, get) => {
      const [s, send] = R.useReducer((_: unknown, a: { items: string[] }) => ({ items: a.items }), { items: [] });
      return { items: s.items, go: async (q) => send({ type: "got", items: (await get(q)).items }) };
    };
    for (const use of [object, reducer]) {
      const { p } = app(use);
      await p.clock.advance(10);
      await race(p);
      expect([list(), did(p)]).toEqual([are("Lyon"), ["again"]]);
      p.rt.destroy();
    }
    const { p } = app(object, { mode: "observe" });
    await p.clock.advance(10);
    await race(p);
    expect([list(), did(p)]).toEqual([are("Lima"), []]);
  });

  it("two buttons for two things, and nothing says that the last one counts", async () => {
    const p = page("<div id=root></div>", { react: true });
    const { React, client } = p.R;
    const h = React.createElement;
    const App = () => {
      const [items, setItems] = React.useState([]);
      const open = (q: string) => () => void p.get(url(q)).then((d) => setItems(d.items));
      return h("div", null, ...["Lima", "Lyon"].map((q) => h("button", { key: q, id: q, onClick: open(q) }, "Open")), h("ul", { id: "results" }, items.map((x: string) => h("li", { key: x }, x))));
    };
    client.createRoot($("root")).render(h(App));
    await p.clock.advance(10);
    await race(p, 1000, press);
    expect([list(), did(p), p.asked.at(-1)!.x["y.landed"]]).toEqual([are("Lima"), [], 1]);
  });

  it("state that is made from the state before is left alone", async () => {
    const update: Use = (R, get) => {
      const [s, set] = R.useState({ items: [], n: 0 });
      return { items: s.items, more: s.n, go: async (q) => ((d) => set((x: { n: number }) => ({ items: d.items, n: x.n + 1 })))(await get(q)) };
    };
    const reducer: Use = (R, get) => {
      const [s, send] = R.useReducer((x: { n: number }, a: { items: string[] }) => ({ items: a.items, n: x.n + 1 }), { items: [], n: 0 });
      return { items: s.items, more: s.n, go: async (q) => send({ items: (await get(q)).items }) };
    };
    for (const use of [update, reducer]) {
      const { p } = app(use);
      await p.clock.advance(10);
      await race(p);
      expect([list(), more(), did(p)]).toEqual([are("Lima"), 2, []]);
      expect(p.asked.at(-1)!.x).toMatchObject({ "y.landed": 1, "y.way": 0 });
      p.rt.destroy();
    }
  });

  it("a correct page has no damage to put back", async () => {
    const { p } = app((R, get) => {
      const [items, set] = R.useState([]);
      const n = R.useRef(0);
      return { items, go: async (q) => ((me) => get(q).then((d) => me === n.current && set(d.items)))(++n.current) };
    });
    await p.clock.advance(10);
    await race(p);
    expect([list(), did(p)]).toEqual([are("Lyon"), []]);
    expect(p.asked.some((a) => a.offered.includes("again") || a.x["y.landed"])).toBe(false);
  });

  it("the app's store: only the fields that the late answer wrote over", async () => {
    const p = page(FORM.replace(FIRST, ""), { pick: ["again"] });
    const found = p.rt.atom("found", { items: [] as string[], seen: 0 });
    found.subscribe(() => show(found.get()));
    $("q").addEventListener("input", (e) => void p.get(url((e.target as HTMLInputElement).value)).then((d) => found.set((s) => ({ items: d.items, seen: s.seen + 1 }))));
    await race(p);
    expect(list()).toBe(are("Lyon"));
    expect(found.get().seen).toBe(2);
    expect(did(p)).toEqual(["again"]);
    expect(p.asked.at(-1)!.x).toMatchObject({ "y.landed": 1, "y.way": 2 });
  });

  it("a store that shows all that the app keeps; one that shows less of it", async () => {
    for (const all of [true, false]) {
      const p = page(FORM.replace(FIRST, ""), { pick: ["again"] });
      type Row = { name: string; size?: number };
      let rows: Row[] = [];
      let tell = () => {};
      const draw = () => (show({ items: rows.map((r) => `${r.name} ${r.size}`) }), tell());
      p.rt.guard<{ rows: Row[] }>("found", { get: () => ({ rows: all ? rows : rows.map(({ name }) => ({ name })) }), set: (v) => ((rows = v.rows), draw()), subscribe: (f) => ((tell = f), () => undefined) });
      $("q").addEventListener("input", (e) => void p.get(url((e.target as HTMLInputElement).value)).then((d) => ((rows = d.items.map((name) => ({ name, size: 3 }))), draw())));
      await race(p);
      expect([list(), did(p)]).toEqual(all ? [are("Lyon").split(",").map((x) => `${x} 3`).join(), ["again"]] : [are("Lima").split(",").map((x) => `${x} 3`).join(), []]);
      p.rt.destroy();
    }
  });
});

describe("redo.ts: what may be put back", () => {
  const ids: Record<number, number> = { 11: 1, 12: 2 }; // 11 and 12 are what the answers 1 (older) and 2 (newer) led to
  const op = (id: number) => ({ id }) as OpRec;
  const env = {
    ops: { get: (id: number) => op(id), isAncestorOrSelf: (a: OpRec, b: OpRec) => a.id === b.id || ids[b.id] === a.id },
    chainWrites: () => [],
  };
  /** A state hook that shows each value at once. */
  const hook = (r: Redo, v: unknown, reducer?: Setter["r"]) => {
    const set = ((x: unknown) => void (set.s = [reducer ? reducer(set.s![0], x) : typeof x === "function" ? (x as (y: unknown) => unknown)(set.s![0]) : x])) as Setter;
    Object.assign(set, { s: [v], r: reducer });
    return { set, call: (by: number, x: unknown) => (r.called(set, x, op(by)), set(x)), v: () => set.s![0] };
  };
  const OLD = '{"items":[],"total":9,"page":0}';
  const NEW = '{"items":["b"],"total":7,"page":1}';
  const make = () => new Redo({ env } as never);

  it("not when something else wrote it since, or nobody knows what was there", () => {
    const r = make();
    const a = hook(r, "");
    a.call(12, "new");
    a.call(11, "old");
    expect(r.plan(op(1), op(2), OLD, NEW)?.way).toBe(1);
    a.call(5, "typed");
    expect(r.plan(op(1), op(2), OLD, NEW)).toBeUndefined();
    const l = make();
    const b = hook(l, "x");
    b.call(11, "old"); // the first call it saw: the newer answer's may have been before
    expect(l.plan(op(1), op(2), OLD, NEW)).toBeUndefined();
  });

  it("not when nothing of it is the newer answer's own", () => {
    const r = make();
    const a = hook(r, "");
    a.call(5, "someone's");
    a.call(11, "old");
    expect(r.plan(op(1), op(2), OLD, NEW)).toBeUndefined();
  });

  it("not when the value before was written and never shown", () => {
    const r = make();
    const a = hook(r, "");
    const b = hook(r, "");
    b.call(12, "shown");
    r.called(a.set, "new", op(12)); // React has not rendered it yet
    b.call(11, "old");
    r.called(a.set, "old", op(11));
    a.set("old");
    expect(r.plan(op(1), op(2), OLD, NEW)).toBeUndefined();
  });

  it("a number, a flag: not what is still under way", () => {
    // [what the newer answer set, what the older one set after it, what is there in the end (undefined: no repair at all)]
    for (const [b, a, end] of [
      [7, 9, 7], // both say it
      [1, 0, 0], // requests under way, whatever the answers say
      [2, 1, 1],
      [50, 100, undefined], // a bar, or something worked out from the answer: who knows
      [1735000000, 1735000900, 1735000000],
      [true, false, true],
      [{ rows: "b", left: 1 }, { rows: "a", left: 0 }, undefined],
      [{ rows: "b", total: 7 }, { rows: "a", total: 9 }, { rows: "b", total: 7 }],
    ] as const) {
      const r = make();
      const [name, x] = [hook(r, ""), hook(r, null as unknown)];
      name.call(12, "b");
      x.call(12, b);
      name.call(11, "a");
      x.call(11, a);
      r.plan(op(1), op(2), OLD, NEW)?.run();
      expect([name.v(), x.v()]).toEqual(end === undefined ? ["a", a] : ["b", end]);
    }
    const r = make();
    const [name, busy] = [hook(r, ""), hook(r, false)];
    busy.call(5, true); // (as the visitor asked, and the newer answer did not end it)
    name.call(12, "b");
    name.call(11, "a");
    busy.call(11, false);
    r.plan(op(1), op(2), OLD, NEW)!.run();
    expect([name.v(), busy.v()]).toEqual(["b", false]);
  });

  it("never a function: what a late answer added to a list stays, and so does all it did", () => {
    const r = make();
    const [name, log] = [hook(r, ""), hook(r, [] as string[])];
    name.call(12, "b");
    log.call(12, (l: string[]) => [...l, "b"]);
    name.call(11, "a");
    log.call(11, (l: string[]) => [...l, "a"]);
    expect(r.plan(op(1), op(2), OLD, NEW)).toBeUndefined();
  });

  it("a reducer only when its state comes out as it was", () => {
    const r = make();
    const a = hook(r, { v: "", n: 0 }, (_, x) => ({ v: x, n: 0 }));
    a.call(12, "b");
    a.call(11, "a");
    r.plan(op(1), op(2), OLD, NEW)!.run();
    expect(a.v()).toEqual({ v: "b", n: 0 });
    const c = make();
    const b = hook(c, { v: "", n: 0 }, (s, x) => ({ v: x, n: (s as { n: number }).n + 1 }));
    b.call(12, "b");
    b.call(11, "a");
    expect(c.plan(op(1), op(2), OLD, NEW)).toBeUndefined();
  });
});
