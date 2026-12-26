// Correct apps that a repair of an overlapped answer once broke (an adversarial review of src/reflex/late.ts, 2026-12-23).
// Each runs on the real runtime with the injected clock and a scripted decider that takes the named action whenever it is
// offered, next to the same visit with "deliver" chosen: whatever the model says, these end as they would without GenClass.
import { fnv1a } from "../src/util.js";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { Late, reflexFeatures } from "../src/reflex/index.js";
import { choice, setup, type Setup } from "./helpers.js";

interface App extends Setup {
  page: { textContent: string };
  late: Late;
  asked: { offered: string[]; want: string; x: Record<string, number> }[];
}
type Pick = string | ((o: string[], x: Record<string, number>) => string);
const options = (r: EvaluateRequest) => Object.keys((r.questions.action as { criteria: Record<string, string> } | undefined)?.criteria ?? { deliver: "" });
function app(pick: Pick, o: Parameters<typeof setup>[0] = {}): App {
  const page = { textContent: "" };
  const asked: App["asked"] = [];
  const script = (r: EvaluateRequest): Record<string, Answer> => {
    const live = s.rt as unknown as { env: never; lastBuilt: { delivery: { spec: never } } };
    const x = r.trigger === "delivery" ? reflexFeatures(live.env, live.lastBuilt.delivery.spec) : {};
    const offered = options(r);
    const want = typeof pick === "function" ? pick(offered, x) : pick;
    if (r.trigger === "delivery") asked.push({ offered, want, x });
    const diagnosis = choice("stale", Object.keys((r.questions.diagnosis as { criteria: Record<string, string> }).criteria));
    if (!r.questions.action) return { diagnosis };
    return { diagnosis, action: choice(offered.includes(want) ? want : offered[0], offered) };
  };
  const s = setup({
    script,
    policy: { holdBudgetMs: 800 },
    ...o,
    extraGlobal: { document: { title: "", visibilityState: "visible", hidden: false, body: page }, ...o.extraGlobal },
  });
  s.rt.useLate(Late);
  return { ...s, page, asked, late: (s.rt as unknown as { late: Late }).late };
}
const rows = (q: string) => ({ q, items: [`${q} Street`, `${q} Avenue`] });
const text = (d: { items: string[] }) => d.items.join(" ");
const type = <T>(s: App, value: string, fn: () => T): T => s.rt.user({ kind: "type", target: 'input "Search"', value }, fn) as T;
const click = <T>(s: App, target: string, fn: () => T): T => s.rt.user({ kind: "click", target }, fn) as T;
const did = (s: App) => s.rt.interventions().map((r) => [r.action, r.ok]);
const serve = (s: App, lat: Record<string, number>) =>
  s.server.on("GET", "/api/search", ({ url }) => ({ body: rows(url.searchParams.get("q")!), latency: lat[url.searchParams.get("q")!] ?? 100 }));

for (const pick of ["deliver", "defer"])
  for (const mode of ["guard", "heal"] as const)
    it(`T1 defer on a write: ${mode} ${pick}`, async () => {
      const s = app(pick, { mode });
      let title = "Old title";
      s.server.on("GET", "/api/todos", () => ({ body: { items: [{ title }] }, latency: 100 }));
      s.server.on("PUT", "/api/todos", ({ body }) => ((title = JSON.parse(body!).title), { body: { title }, latency: 200 }));
      click(
        s,
        "Reload",
        () => void s.fetch("/api/todos").then(async (r) => (s.page.textContent = ((await r.json()) as { items: { title: string }[] }).items[0].title)),
      );
      await s.clock.advance(30);
      click(
        s,
        "Save",
        () =>
          void s
            .fetch("/api/todos", { method: "PUT", body: JSON.stringify({ title: "New title" }) })
            .then(async (r) => (s.page.textContent = ((await r.json()) as { title: string }).title)),
      );
      await s.clock.advance(3000);
      expect(s.page.textContent).toBe("New title");
    });

/** cache by query + "never show an answer older than the one on the page" */
function cachedMonotonic(s: App) {
  const cache = new Map<string, { q: string; items: string[] }>();
  let id = 0,
    shown = 0;
  const ask = (q: string) =>
    type(s, q, async () => {
      const me = ++id;
      if (cache.has(q)) {
        shown = me;
        s.page.textContent = text(cache.get(q)!);
        return;
      }
      const d = (await (await s.fetch(`/api/search?q=${q}`)).json()) as { q: string; items: string[] };
      cache.set(q, d);
      if (me > shown) {
        shown = me;
        s.page.textContent = text(d);
      }
    });
  return { ask, cache };
}
for (const pick of ["deliver", "discard"])
  it(`T2 cache by query + monotonic guard: ${pick}`, async () => {
    const s = app(pick);
    serve(s, { Lima: 300, Lyon: 80 });
    const a = cachedMonotonic(s);
    void a.ask("Oslo");
    await s.clock.advance(60);
    void a.ask("Rome");
    await s.clock.advance(400);
    void a.ask("Lima");
    await s.clock.advance(20);
    void a.ask("Lyon");
    await s.clock.advance(1000);
    expect(s.page.textContent).toBe("Lyon Street Lyon Avenue");
    void a.ask("Lima");
    await s.clock.advance(1000); // typed again: from the cache
    expect(s.page.textContent).toBe("Lima Street Lima Avenue");
  });

it("T2b in-order answers look the same for a cache with a guard and for a naive typeahead, so they prove nothing: no swap is offered", async () => {
  const xs: Record<string, number>[] = [];
  for (const kind of ["naive", "cached"]) {
    const s = app("deliver");
    serve(s, { Lima: 300, Lyon: 80 });
    const c = cachedMonotonic(s);
    const ask =
      kind === "cached"
        ? c.ask
        : (q: string) =>
            type(s, q, async () => {
              const d = (await (await s.fetch(`/api/search?q=${q}`)).json()) as never;
              s.page.textContent = text(d);
            });
    void ask("Oslo");
    await s.clock.advance(60);
    void ask("Rome");
    await s.clock.advance(400);
    void ask("Lima");
    await s.clock.advance(20);
    void ask("Lyon");
    await s.clock.advance(1000);
    const last = s.asked.at(-1)!;
    expect(last.offered).not.toContain("discard");
    for (const k of ["y.flipped", "y.landed", "y.way"]) delete last.x[k]; // known after the delivery only
    xs.push(last.x);
  }
  expect(xs[0]).toEqual(xs[1]);
});

for (const pick of ["deliver", "discard"])
  it(`T3 windowed list in a fling, each page asked as it scrolls in, four pages in the DOM: ${pick}`, async () => {
    const s = app(pick);
    s.server.on("GET", "/api/items", ({ url }) => {
      const p = url.searchParams.get("page")!;
      return { body: { items: [1, 2, 3].map((i) => `Item ${p}-${i}`) }, latency: p === "10" ? 300 : 100 };
    });
    const pages = new Map<number, string[]>();
    let top = 0;
    const render = () => (s.page.textContent = [3, 2, 1, 0].flatMap((d) => pages.get(top - d) ?? []).join(" "));
    for (let p = 1; p <= 16; p++) {
      s.rt.op("scroll", () => {
        top = p;
        render();
        void s.fetch(`/api/items?page=${p}`).then(async (r) => {
          pages.set(p, ((await r.json()) as { items: string[] }).items);
          render();
        });
      });
      await s.clock.advance(60);
    }
    const seen = JSON.stringify([...s.late.seen]);
    await s.clock.advance(2000);
    const info = `T3 ${JSON.stringify(did(s))} ${seen} ${JSON.stringify(s.asked.filter((a) => a.x["y.newer"]).map((a) => Object.fromEntries(Object.entries(a.x).filter(([k]) => k.startsWith("y.")))))}`;
    for (const [p, v] of pages) expect(v[0], info).toBe(`Item ${p}-1`);
  });

for (const pick of ["deliver", "discard"])
  it(`T4 two panels, one endpoint with a parameter, each with its own guard: ${pick}`, async () => {
    const s = app(pick);
    const lat: Record<string, number> = {};
    s.server.on("GET", "/api/search", ({ url }) => {
      const k = url.searchParams.get("kind")!,
        q = url.searchParams.get("q")!;
      return { body: { [k]: [`${q} ${k} one`, `${q} ${k} two`] }, latency: lat[k + q] ?? (k === "users" ? 90 : 100) };
    });
    const panel: Record<string, string> = { users: "", posts: "" };
    const errors: string[] = [];
    const guard: Record<string, number> = { users: 0, posts: 0 };
    let id = 0;
    const ask = (q: string) =>
      type(s, q, () => {
        const me = ++id;
        for (const k of ["users", "posts"])
          void (async () => {
            const d = (await (await s.fetch(`/api/search?kind=${k}&q=${q}`)).json()) as Record<string, string[]>;
            if (me < guard[k]) return;
            guard[k] = me;
            panel[k] = d[k].join(" ");
            s.page.textContent = `${panel.users} ${panel.posts}`;
          })().catch((e) => errors.push(String(e)));
      });
    ask("Oslo");
    await s.clock.advance(60);
    ask("Rome");
    await s.clock.advance(800);
    Object.assign(lat, { postsLima: 200, postsLyon: 200 });
    ask("Lima");
    await s.clock.advance(60);
    ask("Lyon");
    await s.clock.advance(1000);
    expect(errors, JSON.stringify([did(s), [...s.late.seen], s.page.textContent])).toEqual([]);
  });

for (const pick of ["deliver", "discard"])
  it(`T5 two reads a write overlapped arrive as they came: ${pick}`, async () => {
    const s = app(pick, { mode: "heal" });
    const lat = [200, 110, 600, 100];
    s.server.on("GET", "/api/todos", ({ url, n }) => ({ body: rows(url.searchParams.get("q")!), latency: lat[n - 1] ?? 50 }));
    s.server.on("PUT", "/api/todos", { body: {}, latency: 140 });
    const got: string[] = [];
    const ask = (q: string) =>
      type(s, q, async () => {
        const d = (await (await s.fetch(`/api/todos?q=${q}`)).json()) as never as { q: string; items: string[] };
        got.push(d.q);
        s.page.textContent = text(d);
      });
    void ask("Lima");
    await s.clock.advance(10);
    click(s, "Save", () => void s.fetch("/api/todos", { method: "PUT", body: "{}" }));
    await s.clock.advance(90);
    void ask("Lyon");
    await s.clock.advance(3000);
    expect(got).toEqual(["Lima", "Lyon"]);
  });

for (const pick of ["deliver", "act", "discard"])
  it(`T6 the user opens Lyon, then goes back to Lima, which is still loading: ${pick}`, async () => {
    // deliver, discard: Lyon is answered and shown before the user goes back; act: its answer is held and the app gives it up
    const s = app((o) => (pick === "act" ? (o.includes("discard") ? "discard" : "defer") : pick));
    serve(s, { Lima: 1500, Lyon: 80 });
    let cur = "";
    const ac = new AbortController();
    const load = (q: string, signal?: AbortSignal) =>
      void s.fetch(`/api/search?q=${q}`, signal ? { signal } : {}).then(
        async (r) => {
          const d = (await r.json()) as never;
          if (cur === q) s.page.textContent = text(d);
        },
        () => undefined,
      );
    const show = (t: string) => (s.page.textContent = t);
    // the endpoint's answers were seen to replace each other: any screen that shows each answer as it comes
    const any = (q: string) => type(s, q, () => void s.fetch(`/api/search?q=${q}`).then(async (r) => show(text((await r.json()) as never))));
    any("Oslo");
    await s.clock.advance(60);
    any("Rome");
    await s.clock.advance(1000);
    click(s, "Lima", () => {
      cur = "Lima";
      show("Loading");
      load("Lima");
    });
    await s.clock.advance(20);
    click(s, "Lyon", () => {
      cur = "Lyon";
      show("Loading");
      load("Lyon", ac.signal);
    });
    await s.clock.advance(300);
    click(s, "Back", () => {
      cur = "Lima";
      show("Loading");
      ac.abort();
    }); // Lima is still on its way: no second request
    await s.clock.advance(4000);
    expect(s.page.textContent, JSON.stringify([did(s), s.asked.map((a) => [a.offered, a.want, a.x["y.acts"], a.x["y.newer"]])])).toBe(
      "Lima Street Lima Avenue",
    );
  });

for (const pick of ["deliver", "defer"])
  it(`T7 the app's own timeout fires while the answer is held: ${pick}`, async () => {
    const s = app(pick);
    serve(s, { Lima: 5000, Lyon: 700 });
    const timed = () => {
      const ac = new AbortController();
      s.clock.setTimeout(() => ac.abort(new DOMException("signal timed out", "TimeoutError")), 1000);
      return ac.signal;
    }; // AbortSignal.timeout(1000)
    type(s, "Lima", () => void s.fetch("/api/search?q=Lima").catch(() => undefined));
    await s.clock.advance(20);
    let out = "";
    type(
      s,
      "Lyon",
      () =>
        void s.fetch("/api/search?q=Lyon", { signal: timed() }).then(
          async (r) => (out = text((await r.json()) as never)),
          (e) => (out = `failed: ${e.name}`),
        ),
    );
    await s.clock.advance(3000);
    expect(out).toBe("Lyon Street Lyon Avenue");
  });

for (const withLate of [false, true])
  it(`T10 visible state: a stale answer held for its decision, a newer answer of the endpoint passes; Late ${withLate}`, async () => {
    const base = setup();
    const { defaultScript } = await import("./helpers.js");
    const script = defaultScript({ delivery: { diagnosis: "stale", action: "discard" }, mutation: { diagnosis: "expected", action: "apply" } });
    let clock!: Setup["clock"];
    const calls: unknown[] = [];
    const slow = {
      status: { state: "ready", model: "slow" },
      ready: async () => undefined,
      evaluate: (r: EvaluateRequest) => (calls.push([r.trigger, clock.now(), options(r)]), new Promise((ok) => clock.setTimeout(() => ok(script(r)), 100))),
    };
    const s = setup({
      decider: slow as never,
      policy: { holdBudgetMs: 800 },
      extraGlobal: { document: { visibilityState: "visible", hidden: false, body: { textContent: "" } } },
    });
    clock = s.clock;
    base.rt.destroy();
    if (withLate) s.rt.useLate(Late);
    const st = s.rt.atom("rows", { main: "", side: "" });
    const lat: Record<string, number> = { a: 300, b: 80, c: 40 };
    s.server.on("GET", "/api/rows", ({ url }) => ({
      body: { f: url.searchParams.get("f"), v: url.searchParams.get("q") },
      latency: lat[url.searchParams.get("q")!] ?? 50,
    }));
    const load = (f: "main" | "side", q: string) =>
      click(
        s,
        `${f} ${q}`,
        () =>
          void s.fetch(`/api/rows?f=${f}&q=${q}`).then(async (r) => {
            const d = (await r.json()) as { v: string };
            st.set((v) => ({ ...v, [f]: d.v }));
          }),
      );
    load("main", "x");
    await s.clock.advance(400);
    load("side", "y");
    await s.clock.advance(400);
    load("main", "a");
    await s.clock.advance(20);
    load("main", "b");
    await s.clock.advance(290);
    load("side", "c");
    await s.clock.advance(3000);
    const info = JSON.stringify([calls, s.rt.interventions().map((r) => [r.action, r.ok, r.changed, (r as { dropped?: unknown }).dropped])]);
    expect(st.get(), info).toEqual({ main: "b", side: "c" });
  });

it("T11 what is too old goes away while the page is idle", async () => {
  const s = app("deliver", { mode: "observe" });
  const big = "x".repeat(200_000);
  for (let e = 0; e < 60; e++) {
    const path = `/api/${"abcdefghijklmnopqrstuvwxyz"[e % 26]}x${"abcdefghijklmnopqrstuvwxyz"[(e / 26) | 0]}`;
    s.server.on("GET", path, { body: { big }, latency: 5 });
    void s.fetch(path);
    await s.clock.advance(10);
  }
  await s.clock.advance(3_600_000);
  const recs = (s.late as unknown as { recs: Map<string, { h: { buffered?: () => { body: ArrayBuffer } | null } }[]> }).recs;
  let bytes = 0;
  for (const l of recs.values()) for (const r of l) bytes += r.h.buffered?.()?.body.byteLength ?? 0;
  expect(bytes, `${recs.size} answers`).toBe(0);
});

for (const withLate of [false, true])
  it(`T10b the same with a decider that answers at once: the stale answer's body takes 60 ms; Late ${withLate}`, async () => {
    const { defaultScript, FakeClock } = await import("./helpers.js");
    let clock!: InstanceType<typeof FakeClock>;
    const lat: Record<string, [number, number]> = { x: [50, 0], y: [50, 0], a: [300, 60], b: [80, 0], c: [20, 0] };
    const net = (u: string) =>
      new Promise<Response>((ok) => {
        const q = new URL(u, "http://app.test").searchParams.get("q")!;
        clock.setTimeout(
          () =>
            ok(
              new Response(
                new ReadableStream({
                  start: (c) => void clock.setTimeout(() => (c.enqueue(new TextEncoder().encode(JSON.stringify({ v: q }))), c.close()), lat[q][1]),
                }),
                { headers: { "content-type": "application/json" } },
              ),
            ),
          lat[q][0],
        );
      });
    const s = setup({
      script: defaultScript({ delivery: { diagnosis: "stale", action: "discard" } }),
      policy: { holdBudgetMs: 800 },
      extraGlobal: { fetch: net, document: { visibilityState: "visible", hidden: false, body: { textContent: "" } } },
    });
    clock = s.clock;
    if (withLate) s.rt.useLate(Late);
    const st = s.rt.atom("rows", { main: "", side: "" });
    const load = (f: "main" | "side", q: string) =>
      click(
        s,
        `${f} ${q}`,
        () =>
          void s.fetch(`/api/rows?f=${f}&q=${q}`).then(async (r) => {
            const d = (await r.json()) as { v: string };
            st.set((v) => ({ ...v, [f]: d.v }));
          }),
      );
    load("main", "x");
    await s.clock.advance(400);
    load("side", "y");
    await s.clock.advance(400);
    load("main", "a");
    await s.clock.advance(20);
    load("main", "b");
    await s.clock.advance(290);
    load("side", "c");
    await s.clock.advance(3000);
    const info = JSON.stringify(s.rt.interventions().map((r) => [r.action, r.ok, r.changed, (r as { dropped?: unknown }).dropped]));
    expect(st.get(), info).toEqual({ main: "b", side: "c" });
  });

for (const withLate of [false, true])
  it(`T10c instant decider, the stale answer over newer state is deferred, then to be dropped; Late ${withLate}`, async () => {
    const pick = (o: string[], x: Record<string, number>) => (!x["d.conflicts"] ? "deliver" : o.includes("defer") ? "defer" : "discard");
    const s = withLate
      ? app(pick)
      : (() => {
          const P = Late;
          let r!: App;
          const orig = Object.getPrototypeOf(setup().rt) as { useLate: unknown };
          const u = orig.useLate;
          orig.useLate = () => undefined;
          try {
            r = app(pick);
          } finally {
            orig.useLate = u;
          }
          void P;
          return r;
        })();
    const st = s.rt.atom("rows", { main: "", side: "" });
    const lat: Record<string, number> = { a: 300, b: 80, c: 40, d: 600 };
    s.server.on("GET", "/api/rows", ({ url }) => ({ body: { v: url.searchParams.get("q") }, latency: lat[url.searchParams.get("q")!] ?? 50 }));
    const load = (f: "main" | "side", q: string) =>
      click(
        s,
        `${f} ${q}`,
        () =>
          void s.fetch(`/api/rows?f=${f}&q=${q}`).then(async (r) => {
            const d = (await r.json()) as { v: string };
            st.set((v) => ({ ...v, [f]: d.v }));
          }),
      );
    load("main", "x");
    await s.clock.advance(400);
    load("side", "y");
    await s.clock.advance(400);
    load("side", "d");
    await s.clock.advance(5);
    load("main", "a");
    await s.clock.advance(20);
    load("main", "b");
    await s.clock.advance(290);
    load("side", "c");
    await s.clock.advance(3000);
    const info = JSON.stringify([
      s.asked.map((a) => [a.offered, a.want]),
      s.rt.interventions().map((r) => [r.action, r.ok, r.changed, (r as { dropped?: unknown }).dropped]),
    ]);
    expect(st.get().main, info).toBe("b");
  });

for (const pick of ["deliver", "discard"])
  it(`T12 numbered files are one family: each chart keeps its own file: ${pick}`, async () => {
    const s = app(pick);
    const lat: Record<number, number> = { 3: 300, 4: 80 };
    for (let n = 1; n <= 4; n++)
      s.server.on("GET", `/data/chart${n}.json`, { body: { rows: [`Chart ${n} north`, `Chart ${n} south`] }, latency: lat[n] ?? 100 });
    const data: Record<number, string[]> = {};
    let step = 0;
    // a story that moves on by itself: a chart per step, kept by number, the current one drawn, or the last one that is here
    const next = () =>
      s.rt.op("story", () => {
        const n = ++step;
        void s.fetch(`/data/chart${n}.json`).then(async (r) => {
          data[n] = ((await r.json()) as { rows: string[] }).rows;
          for (let k = step; k; k--)
            if (data[k]) {
              s.page.textContent = data[k].join(" ");
              break;
            }
        });
      });
    next();
    await s.clock.advance(60);
    next();
    await s.clock.advance(500);
    next();
    await s.clock.advance(60);
    next();
    await s.clock.advance(1000);
    for (const n of [1, 2, 3, 4]) expect(data[n][0], JSON.stringify([did(s), [...s.late.seen]])).toBe(`Chart ${n} north`);
  });

// ---------------------------------------------------------------------------------------------------------------------
// The second review (2026-12-23). A swap needs all of it: two requests of one text field that differ in one parameter,
// nothing else done since, the newer answer on the page, and an app seen to show whatever arrives and to keep nothing.

/** The endpoint's plain search field, which shows whatever arrives, seen doing both things a swap needs to have seen. */
async function teach(s: App, ask: (q: string) => unknown): Promise<void> {
  void ask("Oslo"); // the slow one
  await s.clock.advance(60);
  void ask("Rome");
  await s.clock.advance(600); // Oslo came last and took Rome off the page
  void ask("Rome"); // typed again
  await s.clock.advance(600);
}
/** A window that hears events, for input the runtime does not record as a user action. */
function hears() {
  const w = new EventTarget();
  const press = (name: string, more: object = {}) => void w.dispatchEvent(Object.assign(new Event(name), more));
  return { press, extraGlobal: { addEventListener: w.addEventListener.bind(w), removeEventListener: w.removeEventListener.bind(w) } };
}
const swaps = (s: App) => did(s).filter(([a, ok]) => a === "discard" && ok).length;

for (const pick of ["deliver", "discard"])
  it(`the control: in the plain search field that was seen doing both, the late answer is replaced: ${pick}`, async () => {
    const s = app(pick);
    serve(s, { Oslo: 300, Lima: 300 });
    const ask = (q: string) => type(s, q, () => void s.fetch(`/api/search?q=${q}`).then(async (r) => (s.page.textContent = text((await r.json()) as never))));
    await teach(s, ask);
    ask("Lima");
    await s.clock.advance(60);
    ask("Lyon");
    await s.clock.advance(1000);
    expect([s.page.textContent, swaps(s)]).toEqual(pick === "discard" ? ["Lyon Street Lyon Avenue", 1] : ["Lima Street Lima Avenue", 0]);
  });

for (const how of ["Back", "an arrow key", "the pointer"])
  for (const pick of ["deliver", "discard"])
    it(`T13 the user goes back to an item with ${how}, which is no user action: each item keeps its own data: ${pick}`, async () => {
      const h = hears();
      const s = app(pick, { extraGlobal: h.extraGlobal });
      serve(s, { Lima: 900, Lyon: 80, Rome: 900, Oslo: 80 });
      const cache = new Map<string, { q: string; items: string[] }>();
      const flying = new Set<string>();
      let cur = "";
      // correct: one request per item, each answer kept under its item, only the current item shown
      const open = (id: string) => {
        cur = id;
        if (cache.has(id)) return void (s.page.textContent = text(cache.get(id)!));
        if (flying.has(id)) return;
        flying.add(id);
        void s.fetch(`/api/search?q=${id}`).then(async (r) => {
          const d = (await r.json()) as { q: string; items: string[] };
          cache.set(id, d);
          if (cur === id) s.page.textContent = text(d);
        });
      };
      const go = (id: string) => {
        if (how === "Back") h.press("popstate");
        else if (how === "an arrow key") h.press("keydown", { key: "ArrowUp" });
        else h.press("pointerover");
        open(id);
      };
      const first = (id: string) => (how === "the pointer" ? go(id) : click(s, id, () => open(id)));
      for (const [a, b] of [["Lima", "Lyon"], ["Rome", "Oslo"]]) {
        first(a);
        await s.clock.advance(150);
        first(b);
        await s.clock.advance(400);
        go(a); // still on its way: no second request
        await s.clock.advance(3000);
        expect(s.page.textContent).toBe(`${a} Street ${a} Avenue`);
      }
      expect([...cache].map(([k, v]) => [k, v.q])).toEqual([...cache.keys()].map((k) => [k, k]));
      // the app's own repaint is no proof that a late answer took the newer one's place
      expect(s.late.seen.get(fnv1a("GET /api/search"))?.flips ?? 0).toBe(0);
    });

for (const pick of ["deliver", "discard"])
  it(`T13b Back after typing in the very field that may be swapped: ${pick}`, async () => {
    const h = hears();
    const s = app(pick, { extraGlobal: h.extraGlobal });
    serve(s, { Oslo: 300, Lima: 500 });
    let shown = "";
    const ask = (q: string) =>
      type(s, q, () => void s.fetch(`/api/search?q=${q}`).then(async (r) => ((shown = q), (s.page.textContent = text((await r.json()) as never)))));
    await teach(s, ask);
    ask("Lima");
    await s.clock.advance(60);
    ask("Lyon");
    await s.clock.advance(200);
    h.press("popstate"); // back to ?q=Lima, whose answer is still on its way
    await s.clock.advance(1000);
    expect([shown, s.page.textContent]).toEqual(["Lima", "Lima Street Lima Avenue"]);
  });

for (const kind of ["other parameter names", "GraphQL over GET"])
  for (const pick of ["deliver", "discard"])
    it(`T14 one endpoint, two questions (${kind}), both asked while typing in one field: ${pick}`, async () => {
      const s = app(pick);
      const gql = kind !== "other parameter names";
      const path = gql ? "/graphql" : "/api/products";
      s.server.on("GET", path, ({ url }) => {
        const v = url.searchParams.get(gql ? "text" : "q") ?? "";
        const tips = gql ? url.searchParams.get("operationName") === "Tips" : url.searchParams.has("tips");
        return tips ? { body: { tips: ["Crimson red", "Navy blue"] }, latency: 500 } : { body: rows(v), latency: v === "Oslo" ? 300 : 80 };
      });
      const errors: string[] = [];
      let tips = "";
      const list = (q: string) =>
        type(s, q, () => void s.fetch(`${path}?${gql ? "operationName=Search&text" : "q"}=${q}`).then(async (r) => (s.page.textContent = text((await r.json()) as never))).catch((e) => errors.push(String(e))));
      // the field is emptied: the shop proposes something
      const empty = () =>
        type(s, "", () => void s.fetch(`${path}?${gql ? "operationName=Tips&text=" : "tips=1"}`).then(async (r) => (tips = ((await r.json()) as { tips: string[] }).tips.join())).catch((e) => errors.push(String(e))));
      await teach(s, list);
      empty();
      await s.clock.advance(60);
      list("Riga");
      await s.clock.advance(2000);
      expect([errors, tips]).toEqual([[], "Crimson red,Navy blue"]);
    });

for (const how of ["loaded ahead by a timer", "typed, shown on Enter only"])
  for (const pick of ["deliver", "discard"])
    it(`T15 the newer answer is not on the page (${how}): ${pick}`, async () => {
      const s = app(pick);
      serve(s, { Oslo: 300, Lima: 400 });
      const got = new Map<string, string>();
      const load = (q: string, show: boolean) =>
        void s.fetch(`/api/search?q=${q}`).then(async (r) => {
          const d = (await r.json()) as { q: string; items: string[] };
          got.set(q, d.q);
          if (show) s.page.textContent = text(d);
        });
      await teach(s, (q) => type(s, q, () => load(q, true)));
      type(s, "Lima", () => load("Lima", true));
      if (how === "loaded ahead by a timer") s.clock.setTimeout(() => load("Lyon", false), 60);
      else await s.clock.advance(60).then(() => type(s, "Lyon", () => load("Lyon", false)));
      await s.clock.advance(2000);
      expect([got.get("Lima"), s.page.textContent]).toEqual(["Lima", "Lima Street Lima Avenue"]);
    });

for (const pick of ["deliver", "discard"])
  it(`T16 every answer is shown, and kept by query: a query typed later shows its own rows: ${pick}`, async () => {
    const s = app(pick);
    serve(s, { Oslo: 300, Lima: 300 });
    const cache = new Map<string, { q: string; items: string[] }>();
    const ask = (q: string) =>
      type(s, q, async () => {
        if (!cache.has(q)) cache.set(q, (await (await s.fetch(`/api/search?q=${q}`)).json()) as never);
        s.page.textContent = text(cache.get(q)!);
      });
    await teach(s, ask);
    void ask("Lima");
    await s.clock.advance(60);
    void ask("Lyon");
    await s.clock.advance(1000);
    void ask("Lima");
    await s.clock.advance(1000);
    expect(s.page.textContent).toBe("Lima Street Lima Avenue");
    expect([...cache].filter(([k, v]) => v.q !== k)).toEqual([]);
  });

for (const pick of ["deliver", "discard"])
  it(`T17 one signal for the whole page: no answer leaves a listener on it: ${pick}`, async () => {
    const s = app(pick);
    serve(s, { Oslo: 300, Lima: 300 });
    const page = new AbortController();
    const ask = (q: string) =>
      type(s, q, () => void s.fetch(`/api/search?q=${q}`, { signal: page.signal }).then(async (r) => (s.page.textContent = text((await r.json()) as never))));
    await teach(s, ask);
    const n = getEventListeners(page.signal, "abort").length; // the fake server's own, one per request
    for (let i = 0; i < 5; i++) {
      ask("Lima");
      await s.clock.advance(60);
      ask("Lyon");
      await s.clock.advance(1000);
    }
    expect(swaps(s) > 0).toBe(pick === "discard"); // held, so there was something to leave
    expect(getEventListeners(page.signal, "abort").length - n).toBe(10);
  });

for (const pick of ["deliver", "defer"])
  it(`T18 an item is added while a filter's list could wait for an older one: ${pick}`, async () => {
    const s = app(pick);
    const db = ["Milk", "Eggs"];
    s.server.on("GET", "/api/todos", ({ url }) => {
      const f = url.searchParams.get("filter")!;
      return { body: { items: db.map((t) => `${t} ${f}`) }, latency: f === "all" ? 700 : 100 };
    });
    s.server.on("POST", "/api/todos", ({ body }) => ({ body: { title: JSON.parse(body!).title }, latency: 60 }));
    let cur = "";
    let items: string[] = [];
    // correct: the latest filter wins, and what the server made of the new item goes into the list
    const filter = (f: string) =>
      click(s, f, () => {
        cur = f;
        void s.fetch(`/api/todos?filter=${f}`).then(async (r) => {
          const d = (await r.json()) as { items: string[] };
          if (cur === f) items = d.items;
        });
      });
    filter("all");
    await s.clock.advance(60);
    filter("open");
    await s.clock.advance(120); // answered at 160
    click(s, "Add", () => void s.fetch("/api/todos", { method: "POST", body: '{"title":"Coffee"}' }).then(async (r) => (items = [...items, ((await r.json()) as { title: string }).title])));
    await s.clock.advance(3000);
    expect(items).toEqual(["Milk open", "Eggs open", "Coffee"]);
  });

for (const newest of ["HTTP 500", "network error", "reused answer"])
  for (const pick of ["deliver", "defer"])
    it(`T18b a newer request ends with a ${newest} while an answer is held: the held one goes first: ${pick}`, async () => {
      const s = app((o) => (o.includes("coalesce") ? "coalesce" : pick), { mode: "heal" });
      s.server.on("GET", "/api/search", ({ url }) => {
        const q = url.searchParams.get("q")!;
        if (q === "Rome") return newest === "HTTP 500" ? { status: 500, body: {}, latency: 80 } : { error: "network", latency: 80 };
        return { body: rows(q), latency: q === "Lima" ? 700 : 80 };
      });
      const order: string[] = [];
      const ask = (q: string) =>
        type(s, q, () => {
          void s.fetch(`/api/search?q=${q}`).then(
            async (r) => order.push(r.ok ? ((await r.json()) as { q: string }).q : `failed ${q}`),
            () => order.push(`failed ${q}`),
          );
        });
      ask("Lima");
      await s.clock.advance(60);
      ask("Lyon"); // answered at 140, and could wait for Lima
      await s.clock.advance(200);
      ask(newest === "reused answer" ? "Lima" : "Rome");
      await s.clock.advance(4000);
      if (newest !== "reused answer") expect(order).toEqual(["Lyon", "failed Rome", "Lima"]);
      else expect(order).toEqual(["Lyon", "Lima", "Lima"]);
      expect(s.server.hits.get("GET /api/search")).toBe(newest === "reused answer" ? 2 : 3);
    });

for (const pick of ["deliver", "defer"])
  it(`T20 the app's own timeout, made with an AbortController, does not hit an answer that is here: ${pick}`, async () => {
    const s = app(pick);
    serve(s, { Lima: 5000, Lyon: 700 });
    type(s, "Lima", () => void s.fetch("/api/search?q=Lima").catch(() => undefined));
    await s.clock.advance(60);
    let out = "";
    type(s, "Lyon", () => {
      const ac = new AbortController();
      const timer = s.clock.setTimeout(() => ac.abort(), 1000);
      void s.fetch("/api/search?q=Lyon", { signal: ac.signal }).then(
        async (r) => (s.clock.clearTimeout(timer), (out = text((await r.json()) as never))),
        (e) => (out = `failed: ${e.name}`),
      );
    });
    await s.clock.advance(710);
    expect(out).toBe("Lyon Street Lyon Avenue"); // at once, too
  });

describe("INTERCEPTION.md", () => {
  it("names every event that late.ts listens to, and what asked.ts watches", () => {
    const types = new Set<string>();
    const listen = (t: string) => void (/src\/reflex\/late\.ts/.test(new Error().stack!) && types.add(t));
    const s = setup({ extraGlobal: { addEventListener: listen, removeEventListener() {} } });
    s.rt.useLate(Late);
    s.rt.destroy();
    const rows = readFileSync(join(__dirname, "../INTERCEPTION.md"), "utf8").split("\n").filter((l) => l.startsWith("|"));
    const row = rows.find((l) => l.includes("src/reflex/late.ts) `Late`"))!;
    expect(types.size).toBe(10);
    expect([...types].filter((t) => !row.includes(`\`${t}\``))).toEqual([]);
    expect(rows.some((l) => l.startsWith("| `MutationObserver`") && l.includes("src/reflex/asked.ts"))).toBe(true);
  });
});
