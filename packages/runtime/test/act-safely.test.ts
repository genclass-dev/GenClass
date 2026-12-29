// What an action may never do to a correct app, whatever the model says: here it always acts where it is offered.
// Every case comes from the second adversarial review of 0.4 (2026-12-24).
import { describe, expect, it } from "vitest";
import { Late } from "../src/reflex/late.js";
import { defaultScript, setup, type Setup } from "./helpers.js";

const act = (o: Parameters<typeof setup>[0] = {}) =>
  setup({
    mode: "heal",
    script: defaultScript({
      delivery: { diagnosis: "stale", action: "discard" },
      mutation: { diagnosis: "duplicate", action: "discard" },
      request: { diagnosis: "duplicate", action: "coalesce" },
      failure: { diagnosis: "failing", action: "retry" },
    }),
    ...o,
  });
const ran = (s: Setup) => s.rt.interventions().filter((r) => r.ok).map((r) => r.action);

describe("a late answer whose data is dropped: the app's own bookkeeping goes through", () => {
  interface S {
    items: string[];
    pending: number;
    finished: string[];
    running: string[];
    answers: number;
  }
  const rows: Record<string, string[]> = { z: ["zoo"], re: ["real", "read", "ream"], rea: ["real", "read"], none: [] };
  /** Three searches: the first teaches what an answer writes, the second is overtaken by the third. */
  async function race(guarded: boolean, old: string, fresh: string, map: (x: string) => string = (x) => x) {
    const s = act({ mode: "guard" });
    s.server.on("GET", "/api/search", ({ url }) => ({ body: { items: rows[url.searchParams.get("q")!].map((name, id) => ({ id, name })) }, latency: url.searchParams.get("q") === old ? 600 : 100 }));
    const st = s.rt.atom("search", { items: [], pending: 0, finished: [], running: [], answers: 0 } as S);
    let newest = 0;
    const search = (q: string) =>
      s.rt.user({ kind: "type", target: 'input "Search"', value: q }, () => {
        const me = ++newest;
        st.set((p) => ({ ...p, pending: p.pending + 1, running: [...p.running, q] }));
        void s
          .fetch(`/api/search?q=${q}`)
          .then((r) => r.json())
          .then((d: { items: { name: string }[] }) => {
            st.set((p) => ({
              ...p,
              pending: p.pending - 1,
              answers: p.answers + 1,
              finished: [...p.finished, q],
              running: p.running.filter((x) => x !== q),
              ...(guarded && me !== newest ? {} : { items: d.items.map((x) => map(x.name)) }),
            }));
          });
      });
    for (let i = 0; i < 2; i++) {
      search("z");
      await s.clock.advance(1000);
    }
    search(old);
    await s.clock.advance(20);
    search(fresh);
    await s.clock.advance(3000);
    return { s, st: st.get() };
  }

  it.each([["re", "rea"], ["rea", "re"], ["re", "none"], ["none", "re"]])("a box that shows whatever arrives: %s is overtaken by %s", async (old, fresh) => {
    for (const map of [undefined, (x: string) => `<b>${x}</b>`]) {
      const { s, st } = await race(false, old, fresh, map);
      expect(st).toEqual({ items: rows[fresh].map(map ?? ((x) => x)), pending: 0, finished: ["z", "z", fresh, old], running: [], answers: 4 });
      if (!map) expect(ran(s)).toContain("discard");
    }
  });

  it("a correct box, which only shows the newest answer: nothing changes", async () => {
    const { st } = await race(true, "re", "rea");
    expect(st).toEqual({ items: rows.rea, pending: 0, finished: ["z", "z", "rea", "re"], running: [], answers: 4 });
  });

  it("a page number goes with its rows: both of the late answer are dropped, or none", async () => {
    const s = act({ mode: "guard" });
    s.server.on("GET", "/api/list", ({ url }) => ({ body: { items: [`row ${url.searchParams.get("page")}`] }, latency: url.searchParams.get("page") === "3" ? 600 : 100 }));
    const st = s.rt.atom("list", { page: 0, items: [] as string[] });
    const go = (page: number) =>
      s.rt.user({ kind: "click", target: `button "${page}"` }, () => void s.fetch(`/api/list?page=${page}`).then(async (r) => st.set({ page, items: ((await r.json()) as { items: string[] }).items })));
    go(1);
    await s.clock.advance(1000);
    go(3);
    await s.clock.advance(20);
    go(2);
    await s.clock.advance(3000);
    expect(st.get()).toEqual({ page: 2, items: ["row 2"] });
    expect(ran(s)).toEqual(["discard"]);
  });

  it("an endless list: pages that arrive out of order are all added", async () => {
    const s = act({ mode: "guard" });
    s.server.on("GET", "/api/feed", ({ url }) => ({ body: { items: ["a", "b"].map((x) => x + url.searchParams.get("page")) }, latency: url.searchParams.get("page") === "2" ? 600 : 100 }));
    const st = s.rt.atom("feed", { items: [] as string[] });
    const more = (page: number) => s.rt.user({ kind: "click", target: "More" }, () => void s.fetch(`/api/feed?page=${page}`).then(async (r) => { const d = (await r.json()) as { items: string[] }; st.set((p) => ({ items: [...p.items, ...d.items] })); }));
    more(1);
    await s.clock.advance(1000);
    more(2);
    await s.clock.advance(20);
    more(3);
    await s.clock.advance(3000);
    expect(st.get().items).toEqual(["a1", "b1", "a3", "b3", "a2", "b2"]);
  });
});

describe("numbers that grow evenly", () => {
  it("a poll whose answers bring the same step is not taken back", async () => {
    const [repeat, plain] = [defaultScript({ mutation: { diagnosis: "duplicate", action: "discard" } }), defaultScript()];
    let asked = 0;
    const s = act({ script: (r) => (r.trigger === "mutation" && /An identical change to/.test(JSON.stringify(r.state)) ? (asked++, repeat(r)) : plain(r)), triage: "always" });
    s.server.on("GET", "/api/doc", ({ n }) => ({ body: { views: n * 2 }, latency: n % 2 ? 100 : 700 }));
    const doc = s.rt.atom("doc", { views: 0, polls: 0 });
    for (let i = 0; i < 9; i++) {
      s.rt.op("poll", () => void s.fetch("/api/doc").then(async (r) => { const d = (await r.json()) as { views: number }; doc.set((p) => ({ views: Math.max(p.views, d.views), polls: p.polls + 1 })); }));
      await s.clock.advance(300);
    }
    await s.clock.advance(3000);
    expect(doc.get()).toEqual({ views: 18, polls: 9 });
    expect(asked).toBeGreaterThan(0);
  });

  it("one answer that is applied twice still is", async () => {
    const s = act();
    s.server.on("GET", "/api/points", { body: { add: 5 }, latency: 50 });
    const st = s.rt.atom("game", { points: 0 });
    void s.fetch("/api/points").then(async (r) => {
      const d = (await r.json()) as { add: number };
      st.set((p) => ({ points: p.points + d.add }));
      st.set((p) => ({ points: p.points + d.add }));
    });
    await s.clock.advance(1000);
    expect(st.get().points).toBe(5);
    expect(ran(s)).toContain("discard");
  });
});

describe("pressing + again", () => {
  /** Presses at these times; the answer takes `latency`. Returns what the server counted. */
  const press = async (latency: number, at: number[]) => {
    const s = act({ mode: "guard" });
    let qty = 0;
    s.server.on("POST", "/api/cart/7/plus", () => ({ body: { qty: ++qty }, latency }));
    let t = 0;
    for (const x of at) {
      await s.clock.advance(x - t);
      t = x;
      s.rt.user({ kind: "click", target: 'button "+"' }, () => void s.fetch("/api/cart/7/plus", { method: "POST", body: '{"by":1}' }));
    }
    await s.clock.advance(5000);
    return qty;
  };
  it("after the answer to the first press is here", async () => {
    expect(await press(80, [0, 120, 240, 360])).toBe(4);
  });
  it("when presses before it went through", async () => {
    expect(await press(300, [0, 1000, 1120, 1240])).toBe(4);
  });
  it("(a double click on something new is still sent once)", async () => {
    expect(await press(300, [0, 120])).toBe(1);
  });
});

describe("a write that is sent again", () => {
  // the first copy was stored, only its answer got lost
  it.each([
    ["PUT", 412],
    ["DELETE", 404],
    ["DELETE", 410],
  ])("%s: %i is the work of the first copy, so the app hears of the first failure", async (method, status) => {
    const s = act();
    s.server.on(method, "/api/doc/5", ({ n }) => (n === 1 ? { status: 503, body: { first: true }, latency: 100 } : { status, body: {}, latency: 100 }));
    let got: Response | undefined;
    void s.fetch("/api/doc/5", { method, headers: { "if-match": '"v1"' }, body: "x" }).then((r) => (got = r));
    await s.clock.advance(5000);
    expect(s.server.hits.get(`${method} /api/doc/5`)).toBe(2);
    expect([got?.status, await got?.json()]).toEqual([503, { first: true }]);
  });
  it("PUT: 404 or a success of the second copy reaches the app", async () => {
    for (const status of [200, 404]) {
      const s = act();
      s.server.on("PUT", "/api/doc/5", ({ n }) => ({ status: n === 1 ? 503 : status, body: {}, latency: 100 }));
      let got = 0;
      void s.fetch("/api/doc/5", { method: "PUT", body: "x" }).then((r) => (got = r.status));
      await s.clock.advance(5000);
      expect(got).toBe(status);
    }
  });
});

describe("rt.learn.clear()", () => {
  it("clears what is known of late answers before anything has read it", () => {
    const data = new Map([["genclass:learn:late", "{}"], ["mine", "1"]]);
    const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k), key: () => null, length: 0, clear: () => data.clear() };
    const s = setup({ extraGlobal: { sessionStorage: store, localStorage: store } });
    s.rt.learn.clear();
    expect([...data.keys()]).toEqual(["mine"]);
  });
});

describe("a search box that keeps its answers for a while", () => {
  it("asking again after they ran out is no proof that it keeps none", async () => {
    const page = { textContent: "" };
    const s = act({ mode: "guard", policy: { holdBudgetMs: 800 }, extraGlobal: { document: { title: "", visibilityState: "visible", hidden: false, body: page } } });
    s.rt.useLate(Late);
    const lat: Record<string, number> = {};
    s.server.on("GET", "/api/search", ({ url }) => ({ body: { items: [`${url.searchParams.get("q")} Street`] }, latency: lat[url.searchParams.get("q")!] ?? 60 }));
    const kept = new Map<string, { t: number; text: string }>();
    const search = (q: string) =>
      s.rt.user({ kind: "type", target: 'input "Search"', value: q }, () => {
        const k = kept.get(q);
        if (k && s.clock.now() - k.t < 3000) return void (page.textContent = k.text);
        void s.fetch(`/api/search?q=${q}`).then(async (r) => {
          const text = ((await r.json()) as { items: string[] }).items.join(" ");
          kept.set(q, { t: s.clock.now(), text });
          page.textContent = text;
        });
      });
    for (const [q, ms, wait] of [["Oslo", 250, 20], ["Rome", 60, 4000], ["Rome", 60, 1000], ["Lima", 400, 60], ["Lyon", 60, 1000]] as const) {
      lat[q] = ms;
      search(q);
      await s.clock.advance(wait);
    }
    for (const [q, k] of kept) expect(k.text).toBe(`${q} Street`);
    expect(ran(s)).toEqual([]);
  });
});

describe("an answer that is given twice", () => {
  it("tells the app where it came from, and so does its clone", async () => {
    const s = act({ mode: "guard" });
    s.server.on("POST", "/login", { body: { ok: true }, latency: 100 });
    const real = (r: Response) => Object.defineProperties(r, { url: { value: "http://app.test/home" }, redirected: { value: true }, type: { value: "basic" } });
    const wire = setup({ mode: "guard", script: s.decider.script, extraGlobal: { fetch: (u: string, i?: RequestInit) => s.server.fetch(u, i as never).then(real) } });
    const got: Response[] = [];
    for (let i = 0; i < 2; i++) wire.rt.user({ kind: "click", target: "Sign in" }, () => void wire.fetch("/login", { method: "POST", body: "{}" }).then((r) => got.push(r)));
    for (let i = 0; i < 10; i++) {
      await s.clock.advance(50);
      await wire.clock.advance(50);
    }
    expect(s.server.hits.get("POST /login")).toBe(1);
    expect(got[1].headers.get("x-genclass")).toBe("coalesced");
    for (const r of [got[0], got[1], got[1].clone(), got[1].clone().clone()]) expect([r.url, r.redirected, r.type, r instanceof Response]).toEqual(["http://app.test/home", true, "basic", true]);
    expect(await got[1].clone().json()).toEqual({ ok: true });
    expect(await got[1].json()).toEqual({ ok: true });
  });
});
