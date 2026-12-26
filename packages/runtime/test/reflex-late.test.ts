// Overlapped answers when the app's state is not visible (src/reflex/late.ts, src/observe/fetch.ts lateHandle), end to
// end on the real runtime: a scripted decider, the injected clock, a page that is only `document.body.textContent`.
import { describe, expect, it } from "vitest";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { Late, reflexFeatures } from "../src/reflex/index.js";
import { fnv1a } from "../src/util.js";
import { choice, setup, type Setup } from "./helpers.js";

interface App extends Setup {
  page: { textContent: string };
  late: Late;
  /** What the model was asked, with its numeric inputs. */
  asked: { offered: string[]; x: Record<string, number> }[];
}

type Pick = string | ((r: EvaluateRequest, x: Record<string, number>) => string);

const options = (r: EvaluateRequest) => Object.keys((r.questions.action as { criteria: Record<string, string> } | undefined)?.criteria ?? { deliver: "" });

/** A guarded page without visible state; `pick` is what the scripted model wants for every overlapped delivery. */
function app(pick: Pick, o: Parameters<typeof setup>[0] = {}): App {
  const page = { textContent: "" };
  const asked: App["asked"] = [];
  const script = (r: EvaluateRequest): Record<string, Answer> => {
    const live = s.rt as unknown as { env: never; lastBuilt: { delivery: { spec: never } } };
    const x = r.trigger === "delivery" ? reflexFeatures(live.env, live.lastBuilt.delivery.spec) : {};
    const offered = options(r);
    if (r.trigger === "delivery") asked.push({ offered, x });
    const diagnosis = choice("stale", Object.keys((r.questions.diagnosis as { criteria: Record<string, string> }).criteria));
    if (!r.questions.action) return { diagnosis }; // nothing but the passive action can run
    const want = typeof pick === "function" ? pick(r, x) : pick;
    return { diagnosis, action: choice(offered.includes(want) ? want : offered[0], offered) };
  };
  const s = setup({ script, policy: { holdBudgetMs: 800 }, extraGlobal: { document: { title: "", visibilityState: "visible", hidden: false, body: page } }, ...o });
  s.rt.useLate(Late);
  return { ...s, page, asked, late: (s.rt as unknown as { late: Late }).late };
}

const SEARCH = "GET /api/search";
const rows = (q: string) => ({ q, items: [`${q} Street`, `${q} Avenue`] });
const text = (d: { items: string[] }) => d.items.join(" ");
/** /api/search answers with rows of its query after the latency of that query. */
function serve(s: App, lat: Record<string, number>, path = "/api/search"): void {
  s.server.on("GET", path, ({ url }) => ({ body: rows(url.searchParams.get("q")!), latency: lat[url.searchParams.get("q")!] ?? (url.searchParams.get("q") === "Oslo" ? 250 : 100) }));
}
const type = <T>(s: App, value: string, fn: () => T): T => s.rt.user({ kind: "type", target: 'input "Search"', value }, fn) as T;

/** The plain typeahead: whatever arrives is shown. */
function naive(s: App, path = "/api/search") {
  const got: { q: string; r: Response; d: { q: string; items: string[] } }[] = [];
  const search = (q: string) =>
    type(s, q, () => {
      void (async () => {
        const r = await s.fetch(`${path}?q=${q}`);
        const d = (await r.json()) as { q: string; items: string[] };
        s.page.textContent = text(d);
        got.push({ q, r, d });
      })();
    });
  return { search, got };
}

/**
 * What a swap needs to have seen: Oslo, asked first, arrives last and takes Rome off the page, and the user types Rome
 * again, which the app asks for again (it keeps no answers).
 */
async function teach(s: App, search: (q: string) => unknown): Promise<void> {
  search("Oslo");
  await s.clock.advance(60);
  search("Rome");
  await s.clock.advance(400);
  search("Rome");
  await s.clock.advance(400);
}

const seen = (s: App) => [...s.late.seen.entries()];

describe("late answers: discard", () => {
  it("typeahead: the older answer arrives last and the app gets the newer one again", async () => {
    const s = app("discard");
    serve(s, { Lima: 300, Lyon: 80 });
    const a = naive(s);
    await teach(s, a.search);
    a.search("Lima");
    await s.clock.advance(20);
    a.search("Lyon");
    await s.clock.advance(1000);
    expect(s.page.textContent).toBe("Lyon Street Lyon Avenue");
    const old = a.got.find((g) => g.q === "Lima")!;
    expect(old.d).toEqual(rows("Lyon")); // its promise settled, with the newer body
    expect(s.rt.interventions().map((r) => [r.action, r.ok])).toEqual([["discard", true]]);
    expect(s.rt.interventions()[0].changed).toMatch(/^The answer to GET \/api\/search\?q=Lima \(#\d+\) arrived .* after the newer GET \/api\/search\?q=Lyon/);
    expect(old.r.headers.get("x-genclass")).toBe("newer");
  });

  it("the response the app gets is a whole one: status, ok, headers, clone, text, json, one read each", async () => {
    const s = app("discard");
    serve(s, { Lima: 300, Lyon: 80 });
    await teach(s, naive(s).search);
    let old!: Promise<Response>;
    type(s, "Lima", () => (old = s.fetch("/api/search?q=Lima")));
    await s.clock.advance(20);
    type(s, "Lyon", () => void s.fetch("/api/search?q=Lyon").then(async (r) => (s.page.textContent = text((await r.json()) as never))));
    await s.clock.advance(1000);
    const r = await old;
    expect([r.status, r.ok, r.bodyUsed, r.headers.get("content-type")]).toEqual([200, true, false, "application/json"]);
    const c = r.clone();
    expect(JSON.parse(await c.text())).toEqual(rows("Lyon"));
    expect(await r.json()).toEqual(rows("Lyon"));
    expect(r.bodyUsed).toBe(true);
    await expect(r.text()).rejects.toThrow();
  });
});

describe("late answers: what is never offered", () => {
  it("the newer answer never waits for the older one, and a read a write overlapped is not asked again", async () => {
    const s = app("defer", { mode: "heal" });
    serve(s, { Lima: 200, Lyon: 80 });
    s.server.on("PUT", "/api/search", { body: {}, latency: 30 });
    const a = naive(s);
    a.search("Lima");
    await s.clock.advance(20);
    const t0 = s.clock.now();
    let at = 0;
    type(s, "Lyon", () => void s.fetch("/api/search?q=Lyon").then(() => (at = s.clock.now() - t0)));
    void s.fetch("/api/search", { method: "PUT", body: "{}" });
    await s.clock.advance(3000);
    expect(at).toBe(80);
    expect(s.server.hits.get(SEARCH)).toBe(2);
    expect(s.rt.interventions()).toEqual([]);
    for (const x of s.asked) expect(x.offered).toEqual(["deliver"]);
  });
});

describe("late answers: correct apps are untouched, whatever the model says", () => {
  /** The model that always acts, the worst one a correct app can meet. */
  const eager: Pick = (r) => options(r).find((a) => a === "discard") ?? options(r)[0];
  const swapped = (s: App) => s.rt.interventions().filter((r) => r.action === "discard" && r.ok).length;

  it("AbortController: the older request is given up, nothing overlaps, nothing is asked or held", async () => {
    const s = app(eager);
    serve(s, { Lima: 300, Lyon: 80 });
    let ac = new AbortController();
    const at: number[] = [];
    const errors: string[] = [];
    const search = (q: string) =>
      type(s, q, () => {
        ac.abort();
        ac = new AbortController();
        s.fetch(`/api/search?q=${q}`, { signal: ac.signal }).then(
          async (r) => (at.push(s.clock.now()), (s.page.textContent = text((await r.json()) as never))),
          (e) => errors.push(e.name),
        );
      });
    search("Lima");
    await s.clock.advance(20);
    search("Lyon");
    await s.clock.advance(1000);
    expect(s.asked).toHaveLength(0);
    expect(at).toEqual([1100]);
    expect(errors).toEqual(["AbortError"]);
    expect(s.page.textContent).toBe("Lyon Street Lyon Avenue");
  });

  it("AbortController: a request given up while its answer is held rejects at once, and is never answered later", async () => {
    const { s, calls } = manual("discard");
    seenBefore(s);
    const ac = new AbortController();
    const out: unknown[] = [];
    type(s, "Lima", () => void s.fetch("/api/search?q=1", { signal: ac.signal }).then(() => out.push("answered"), (e) => out.push(e.name, s.clock.now())));
    await s.clock.advance(20);
    type(s, "Lyon", () => void s.fetch("/api/search?q=2").then(async (r) => (s.page.textContent = text((await r.json()) as never))));
    calls[1].done(json(rows("Lyon")));
    await s.clock.advance(20);
    let end!: () => void;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (end = () => (c.enqueue(new TextEncoder().encode(JSON.stringify(rows("Lima")))), c.close())) });
    calls[0].done(new Response(body, { headers: { "content-type": "application/json" } }));
    await s.clock.advance(50); // the answer is here and waits for its body to be read
    expect(out).toEqual([]);
    ac.abort();
    await s.clock.advance(5);
    expect(out).toEqual(["AbortError", 1090]);
    end();
    await s.clock.advance(3000);
    expect(out).toHaveLength(2);
  });

  /** Correct ways to keep answers, with what each may never get wrong. */
  const kinds: Record<string, (s: App) => { ask: (q: string) => void; check: (last: string) => void }> = {
    "request-id guard": (s) => {
      let id = 0;
      return {
        ask: (q) => void type(s, q, async () => {
          const me = ++id;
          const d = (await (await s.fetch(`/api/search?q=${q}`)).json()) as { items: string[] };
          if (me === id) s.page.textContent = text(d);
        }),
        check: (last) => expect(s.page.textContent).toBe(text(rows(last))),
      };
    },
    "keyed cache": (s) => {
      const cache = new Map<string, { q: string; items: string[] } | "loading">();
      let cur = "";
      const show = () => {
        const v = cache.get(cur);
        s.page.textContent = !v || v === "loading" ? "Loading" : text(v);
      };
      return {
        ask: (q) => void type(s, q, async () => {
          cur = q;
          const has = cache.has(q);
          if (!has) cache.set(q, "loading");
          show();
          if (has) return;
          cache.set(q, (await (await s.fetch(`/api/search?q=${q}`)).json()) as never);
          show();
        }),
        check: (last) => {
          for (const [q, v] of cache) expect(v).toEqual(rows(q));
          expect(s.page.textContent).toBe(text(rows(last)));
        },
      };
    },
    "keyed cache that shows the previous answer while it loads": (s) => {
      const cache = new Map<string, { q: string; items: string[] }>();
      const asked = new Set<string>();
      let cur = "";
      const show = () => cache.has(cur) && (s.page.textContent = text(cache.get(cur)!));
      return {
        ask: (q) => void type(s, q, async () => {
          cur = q;
          show();
          if (asked.has(q)) return;
          asked.add(q);
          cache.set(q, (await (await s.fetch(`/api/search?q=${q}`)).json()) as never);
          show();
        }),
        check: (last) => {
          for (const [q, v] of cache) expect(v).toEqual(rows(q));
          expect(s.page.textContent).toBe(text(rows(last)));
        },
      };
    },
    "pages that are appended as they come": (s) => {
      const got: string[] = [];
      const asked: string[] = [];
      return {
        ask: (q) => void type(s, q, async () => {
          if (asked.includes(q)) return;
          asked.push(q);
          got.push(text((await (await s.fetch(`/api/search?q=${q}`)).json()) as never));
          s.page.textContent = got.join(" ");
        }),
        check: () => expect([...got].sort()).toEqual(asked.map((q) => text(rows(q))).sort()),
      };
    },
    "one widget per URL": (s) => {
      const w: Record<string, string> = {};
      return {
        ask: (q) => void type(s, q, async () => {
          w[q] = text((await (await s.fetch(`/api/search?q=${q}`)).json()) as never);
          s.page.textContent = Object.values(w).join(" ");
        }),
        check: () => {
          for (const [q, v] of Object.entries(w)) expect(v).toBe(text(rows(q)));
        },
      };
    },
  };
  for (const [name, make] of Object.entries(kinds))
    it(`${name}: 20 random sessions, no answer under the wrong key, no swap`, async () => {
      const names = ["Lima", "Lyon", "Oslo", "Rome", "Bonn", "Kyiv", "Bern", "Riga"];
      let late = 0;
      for (let seed = 1; seed <= 20; seed++) {
        let r = seed * 7919;
        const rnd = (n: number) => ((r = (Math.imul(r, 1103515245) + 12345) >>> 0), (r >>> 8) % n);
        const s = app(eager, { mode: "heal", policy: { holdBudgetMs: 800, actionLimits: { perSubject: 1000, perMinute: 1000 } } });
        s.server.on("GET", "/api/search", ({ url }) => ({ body: rows(url.searchParams.get("q")!), latency: 40 + rnd(400) }));
        const a = make(s);
        let last = "";
        for (let i = 0; i < 14; i++) {
          a.ask((last = names[rnd(names.length)]));
          await s.clock.advance(10 + rnd(rnd(3) ? 150 : 700));
        }
        await s.clock.advance(3000);
        a.check(last);
        expect(swapped(s)).toBe(0);
        late += s.asked.filter((x) => x.x["y.newer"]).length;
        s.rt.destroy();
      }
      expect(late).toBeGreaterThan(5); // the sessions do contain answers that arrive late
    }, 20_000);

  it("a late answer that nothing can be done about is not held", async () => {
    const s = app(eager);
    serve(s, { Lima: 300, Lyon: 80 });
    const at: Record<string, number> = {};
    for (const q of ["Lima", "Lyon"]) {
      type(s, q, () => void s.fetch(`/api/search?q=${q}`).then(() => (at[q] = s.clock.now() - 1000)));
      await s.clock.advance(20);
    }
    await s.clock.advance(1000);
    expect(at).toEqual({ Lyon: 100, Lima: 300 });
    expect(s.asked.at(-1)!.offered).toEqual(["deliver"]); // judged after the fact, for detection
  });

  it("several reads of one intent (Promise.all, also at page load) are peers in any order", async () => {
    for (const load of [(s: App, f: () => void) => type(s, "all", f), (_: App, f: () => void) => f()]) {
      const s = app(eager);
      serve(s, { Lima: 300, Lyon: 80, Oslo: 150 });
      let out: unknown[] = [];
      load(s, () => {
        void Promise.all(["Lima", "Lyon", "Oslo"].map(async (q) => (await s.fetch(`/api/search?q=${q}`)).json())).then((v) => (out = v));
      });
      await s.clock.advance(1000);
      expect(out).toEqual([rows("Lima"), rows("Lyon"), rows("Oslo")]);
      expect(s.asked).toHaveLength(0);
      expect(s.clock.now()).toBe(2000);
    }
  });

  it("polling: every poll is answered, once and with its own answer", async () => {
    const s = app(eager);
    let v = 0;
    s.server.on("GET", "/api/status", () => ({ body: { status: `Version ${++v} is live` }, latency: [80, 150, 150, 450, 60, 60][v - 1] ?? 60 }));
    const shown: string[] = [];
    const poll = () =>
      void s.fetch("/api/status").then(async (r) => {
        s.page.textContent = ((await r.json()) as { status: string }).status;
        shown.push(s.page.textContent);
      });
    for (let i = 0; i < 8; i++) {
      s.rt.op("poll", poll);
      await s.clock.advance(120);
    }
    await s.clock.advance(1000);
    expect(shown.map((t) => Number(t.split(" ")[1])).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(s.rt.interventions()).toEqual([]);
  });

  it("a queue read with one URL (every answer holds other messages): nothing is lost or doubled", async () => {
    const s = app(eager);
    const all = ["Hello Ada", "Hi Bob", "Ciao Eve", "Salut Max", "Hola Pia", "Ahoj Jan"];
    const lat = [100, 150, 250, 60, 200, 60];
    s.server.on("GET", "/api/next", ({ n }) => ({ body: { messages: [all[n - 1]] }, latency: lat[n - 1] }));
    const log: string[] = [];
    for (let i = 0; i < 6; i++) {
      s.rt.op("poll", () => void s.fetch("/api/next").then(async (r) => (log.push(...((await r.json()) as { messages: string[] }).messages), (s.page.textContent = log.join(" ")))));
      await s.clock.advance(70);
    }
    await s.clock.advance(1000);
    expect([...log].sort()).toEqual([...all].sort());
  });

  /** One GET by hand: answers in the order the test resolves them. */
  function manual(pick: Pick, o: Parameters<typeof setup>[0] = {}) {
    const calls: { url: string; init?: RequestInit; done: (r: Response) => void }[] = [];
    const s = app(pick, { ...o, extraGlobal: { document: { body: { textContent: "" } }, fetch: (url: string, init?: RequestInit) => new Promise<Response>((done) => calls.push({ url, init, done })) } });
    (s as { page: unknown }).page = (s.g.document as { body: unknown }).body;
    return { s, calls };
  }
  /** Everything a swap needs to have seen of the search field; what is left is the answers themselves. */
  const seenBefore = (s: App, name = SEARCH) => {
    s.late.seen.set(fnv1a(name), { flips: 3, kept: 0, took: 0, left: 0, repeat: 1 });
    const l = s.late as unknown as { proof: Set<string>; place(user: unknown): string };
    const at = l.place({ meta: { action: { kind: "type", target: 'input "Search"' } } });
    for (const p of ["http://app.test/api/search?q", "http://app.test/api/search?q q"]) l.proof.add(fnv1a(at + p));
  };
  const json = (v: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" }, ...init });

  it("binary, partial, empty, streaming and differently typed answers never stand in for another", async () => {
    const png = (n: number) => new Response(new Uint8Array([137, 80, 78, 71, n]), { headers: { "content-type": "image/png" } });
    const txt = (t: string) => new Response(t, { headers: { "content-type": "text/plain" } });
    const part = (t: string) => new Response(t, { status: 206, headers: { "content-type": "text/plain", "content-range": "bytes 0-3/9" } });
    const sse = (t: string) => new Response(`data: ${t}\n\n`, { headers: { "content-type": "text/event-stream" } });
    const csv = (t: string) => new Response(t, { headers: { "content-type": "text/csv" } });
    const pairs: [string, Response, Response][] = [
      ["image", png(1), png(2)],
      ["part", part("aaaa"), part("bbbb")],
      ["events", sse("a"), sse("b")],
      ["other type", csv("a,b"), json({ b: "newer" })],
      ["no type", new Response(new TextEncoder().encode("older")), new Response(new TextEncoder().encode("newer"))],
      ["no content", json({ a: 1 }), new Response(null, { status: 204 })],
      ["text", txt("older"), txt("newer")], // the control: this one does get the newer answer
    ];
    for (const [name, older, newer] of pairs) {
      const { s, calls } = manual(eager);
      seenBefore(s);
      const want = [...new Uint8Array(await older.clone().arrayBuffer())];
      let got: Response | undefined;
      type(s, "Lima", () => void s.fetch("/api/search?q=1").then((r) => (got = r)));
      await s.clock.advance(20);
      type(s, "Lyon", () => void s.fetch("/api/search?q=2").then(async (r) => (s.page.textContent = await r.text())));
      calls[1].done(newer);
      await s.clock.advance(900); // past any wait for the older one
      calls[0].done(older);
      await s.clock.advance(900);
      if (name === "text") {
        expect([await got!.text(), swapped(s)]).toEqual(["newer", 1]);
        continue;
      }
      expect(got, name).toBe(older);
      expect([...new Uint8Array(await got!.arrayBuffer())], name).toEqual(want);
      expect(swapped(s), name).toBe(0);
    }
  });

  it("a stream that is still open is delivered while it is open", async () => {
    const { s, calls } = manual(eager);
    seenBefore(s);
    let push!: (t: string) => void;
    const body = new ReadableStream<Uint8Array>({ start: (c) => void (push = (t) => c.enqueue(new TextEncoder().encode(t))) });
    let got: Response | undefined;
    type(s, "Lima", () => void s.fetch("/api/search?q=1").then((r) => (got = r)));
    await s.clock.advance(20);
    type(s, "Lyon", () => void s.fetch("/api/search?q=2").then(async (r) => (s.page.textContent = await r.text())));
    calls[1].done(new Response("newer words", { headers: { "content-type": "text/plain" } }));
    await s.clock.advance(850);
    calls[0].done(new Response(body, { headers: { "content-type": "text/plain" } }));
    push("first ");
    await s.clock.advance(50);
    expect(got).toBeUndefined(); // held: the newer answer could take its place
    await s.clock.advance(70); // the wait for its body is over, and nobody knows what it says
    expect(swapped(s)).toBe(0);
    const reader = got!.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first ");
    push("second");
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("second");
  });

  it("HEAD requests and errors pass", async () => {
    const { s, calls } = manual(eager);
    seenBefore(s);
    seenBefore(s, "HEAD /api/search");
    for (const method of ["HEAD", "GET"]) {
      const at = calls.length;
      const got: number[] = [];
      for (const q of [1, 2]) {
        type(s, String(q), () => void s.fetch(`/api/search?q=${q}`, { method }).then((r) => got.push(r.status)));
        await s.clock.advance(20);
      }
      calls[at + 1].done(new Response(null, { status: method === "HEAD" ? 200 : 404 }));
      await s.clock.advance(900);
      calls[at].done(method === "HEAD" ? new Response(null, { status: 200 }) : json({ a: "old" }));
      await s.clock.advance(900);
      expect(got).toEqual(method === "HEAD" ? [200, 200] : [404, 200]);
    }
    expect(swapped(s)).toBe(0);
  });

  it("deliver leaves the app's Response as it is: the same object, unread, cloneable", async () => {
    for (const mode of ["observe", "guard"] as const) {
      const { s, calls } = manual("deliver", { mode });
      const got: Response[] = [];
      for (const q of [1, 2]) {
        type(s, String(q), () => void s.fetch(`/api/search?q=${q}`).then((r) => got.push(r)));
        await s.clock.advance(20);
      }
      const newer = json({ v: "newer" });
      const older = json({ v: "older" }, { status: 201, statusText: "Made" });
      calls[1].done(newer);
      await s.clock.advance(900);
      calls[0].done(older);
      await s.clock.advance(900);
      expect(s.asked.length).toBeGreaterThan(0);
      expect(got[0]).toBe(newer);
      expect(got[1]).toBe(older);
      expect([older.bodyUsed, older.status, older.statusText, older.headers.get("x-genclass")]).toEqual([false, 201, "Made", null]);
      expect(await older.clone().text()).toBe('{"v":"older"}');
      expect(await older.json()).toEqual({ v: "older" });
    }
  });
});

describe("late answers: what is learned, and for how long", () => {
  it("flips, kept, took and left are counted per endpoint and reach the model", async () => {
    const s = app("deliver");
    const guard = (() => {
      let id = 0;
      return (q: string) =>
        type(s, q, async () => {
          const me = ++id;
          const d = (await (await s.fetch(`/api/guarded?q=${q}`)).json()) as { items: string[] };
          if (me === id) s.page.textContent = text(d);
        });
    })();
    const a = naive(s);
    for (const [path, search] of [["/api/search", a.search], ["/api/guarded", guard]] as const) {
      serve(s, { Lima: 300, Lyon: 80, Bern: 300, Bonn: 80, Oslo: 100 }, path);
      for (const pair of [["Lima", "Lyon"], ["Bern", "Bonn"], ["Oslo", "Rome"]]) {
        void search(pair[0]);
        await s.clock.advance(50);
        void search(pair[1]);
        await s.clock.advance(1000);
        if (pair[0] !== "Lima") continue;
        void search(pair[1]); // typed again, asked again
        await s.clock.advance(1000);
      }
    }
    expect(seen(s)).toEqual([
      [fnv1a(SEARCH), { flips: 2, kept: 0, took: 1, left: 0, repeat: 1 }],
      [fnv1a("GET /api/guarded"), { flips: 0, kept: 2, took: 0, left: 1, repeat: 1 }],
    ]);
    const newer = s.asked.filter((x) => x.x["y.newer"]).map((x) => [x.x["y.flips"], x.x["y.kept"], x.x["y.shown"], x.x["y.mine"], x.x["y.acts"], x.offered.includes("discard")]);
    expect(newer).toEqual([
      [0, 0, 1, 0, 0, false], // the first of an endpoint: nothing is known about it
      [1, 0, 1, 0, 0, true],
      [1, 0, 1, 0, 0, false], // the model let it through and it did the damage: asked once more, about that
      [0, 0, 1, 0, 0, false],
      [0, 1, 1, 0, 0, false],
    ]);
  });

  it("an app that asks again for what it already had is told from one that keeps answers by key", async () => {
    const s = app("deliver");
    const a = naive(s);
    serve(s, {});
    for (const q of ["Lima", "Lyon", "Lima", "Lyon"]) {
      a.search(q);
      await s.clock.advance(300);
    }
    expect(s.late.seen.get(fnv1a(SEARCH))).toMatchObject({ repeat: 2 });
  });

  it("observe judges a late answer after the page shows what it did, and holds nothing", async () => {
    const s = app("discard", { mode: "observe" });
    serve(s, { Lima: 300, Lyon: 80 });
    const a = naive(s);
    a.search("Lima");
    await s.clock.advance(20);
    a.search("Lyon");
    await s.clock.advance(1000);
    expect(a.got.map((g) => g.q)).toEqual(["Lyon", "Lima"]);
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0].x["y.flipped"]).toBe(1);
    expect(s.rt.interventions()).toHaveLength(0);
  });

  it("a flip that was seen is reported from a threshold of its own; without one, or before the page flips, from the usual one", async () => {
    const run = async (mode: "observe" | "guard", gate: object) => {
      const s = app("deliver", { mode, detect: "likely" });
      s.decider.status = { state: "ready", model: "m", gate: { kind: "gain", report: 0.99, ...gate } } as never; // the script says stale at .97
      serve(s, { Lima: 300, Lyon: 80 });
      const a = naive(s);
      if (mode === "guard") await teach(s, a.search); // a page that has flipped before is asked about while the answer is held
      a.search("Lima");
      await s.clock.advance(20);
      a.search("Lyon");
      await s.clock.advance(1000);
      expect(s.asked.length).toBeGreaterThan(0);
      const of = (i: number) => [s.asked.at(i)!.x["y.flipped"], s.rt.decisions().filter((d) => d.trigger === "delivery").at(i)!.detection];
      return mode === "guard" ? [of(-2), of(-1)] : of(-1);
    };
    expect(await run("observe", { reportFlip: 0.7 })).toEqual([1, "likely"]);
    expect(await run("observe", {})).toEqual([1, undefined]);
    // while the answer is held nothing has flipped yet; let through, it did, and that is a question of its own
    expect(await run("guard", { reportFlip: 0.7 })).toEqual([[undefined, undefined], [1, "likely"]]);
  });

  it("an answer older than 30 s is no longer compared; endpoints and answers are bounded", async () => {
    const s = app("deliver");
    const recs = (s.late as unknown as { recs: Map<string, unknown[]> }).recs;
    const total = () => [...recs.values()].reduce((n, l) => n + l.length, 0);
    s.server.on("GET", "/api/search", ({ url }) => ({ body: rows("Lima"), latency: Number(url.searchParams.get("l")) }));
    type(s, "a", () => void s.fetch("/api/search?q=1&l=40000"));
    await s.clock.advance(10);
    type(s, "b", () => void s.fetch("/api/search?q=2&l=50"));
    await s.clock.advance(45_000);
    expect(s.asked.filter((x) => x.x["y.newer"])).toHaveLength(0);
    for (let e = 0; e < 60; e++) {
      const path = `/api/${"abcdefghijklmnopqrstuvwxyz"[e % 26]}x${"abcdefghijklmnopqrstuvwxyz"[(e / 26) | 0]}`;
      s.server.on("GET", path, { body: rows("Lima"), latency: 5 });
      for (let k = 0; k < 8; k++) {
        type(s, "c", () => void s.fetch(`${path}?k=${k}`));
        await s.clock.advance(6);
      }
    }
    expect(recs.size).toBeLessThanOrEqual(48);
    expect(total()).toBeLessThanOrEqual(64);
    expect(Math.max(...[...recs.values()].map((l) => l.length))).toBeLessThanOrEqual(5);
    await s.clock.advance(31_000);
    s.server.on("GET", "/api/last", { body: {}, latency: 5 });
    void s.fetch("/api/last");
    await s.clock.advance(10);
    expect(total()).toBe(1); // the next answer clears what is too old
  });

  it("the newest answer is never the one that is forgotten", async () => {
    const s = app("deliver");
    const lat: Record<string, number> = { Rome: 50 };
    const old = ["Lima", "Lyon", "Oslo", "Bonn", "Kyiv", "Bern", "Riga"];
    old.forEach((q, i) => (lat[q] = 400 + i * 200));
    serve(s, lat);
    for (const q of [...old, "Rome"]) {
      type(s, q, () => void s.fetch(`/api/search?q=${q}`));
      await s.clock.advance(5);
    }
    await s.clock.advance(3000);
    const n = s.asked.filter((x) => x.x["y.newer"]);
    expect(n).toHaveLength(7);
    // the newest request is Rome for all of them, so its distance falls by 5 ms each time
    expect(n.map((x) => Math.round(Math.expm1(x.x["y.gap"])))).toEqual([35, 30, 25, 20, 15, 10, 5]);
  });

  it("destroy: no timer is left, held answers go to the app, nothing is kept", async () => {
    // each stops at another moment: while watching the page, right after an answer in order
    for (const [pick, mode, at] of [["deliver", "observe", 310], ["discard", "guard", 330]] as const) {
      const s = app(pick, { mode });
      serve(s, { Lima: 300, Lyon: 80 });
      const got: string[] = [];
      for (const q of ["Lima", "Lyon"]) {
        type(s, q, () => void s.fetch(`/api/search?q=${q}`).then(async (r) => got.push(((await r.json()) as { q: string }).q)));
        await s.clock.advance(20);
      }
      await s.clock.advance(at - 40);
      const L = s.late as unknown as { timers: Map<unknown, unknown>; held: Map<unknown, unknown>; recs: Map<unknown, unknown> };
      expect(L.timers.size + L.held.size, pick).toBeGreaterThan(0);
      s.rt.destroy();
      await s.clock.flush();
      expect([L.timers.size, L.held.size, L.recs.size], pick).toEqual([0, 0, 0]);
      expect(got, pick).toContain("Lyon");
      await s.clock.advance(5000);
      expect([...got].sort(), pick).toEqual(["Lima", "Lyon"]);
      expect(s.clock.pending, pick).toBe(0);
      expect(L.recs.size).toBe(0);
    }
  });
});

/** One tab: its storages outlive the page (a Map behind the Storage methods the runtime uses). */
function tabStorage(): Storage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, String(v)),
    removeItem: (k: string) => void data.delete(k),
    clear: () => data.clear(),
  };
}

describe("late answers: what the next page knows", () => {
  const KEY = "genclass:learn:late";
  const page = (tab: { sessionStorage: Storage; localStorage: Storage }, pick: Pick = "discard", o: Parameters<typeof setup>[0] = {}) => {
    const body = { textContent: "" };
    const s = app(pick, { extraGlobal: { ...tab, document: { title: "", visibilityState: "visible", hidden: false, body } }, ...o });
    s.page = body;
    serve(s, { Lima: 300, Lyon: 80 });
    return s;
  };
  const tab = () => ({ sessionStorage: tabStorage(), localStorage: tabStorage() });
  const late = async (s: App) => {
    const a = naive(s);
    a.search("Lima");
    await s.clock.advance(20);
    a.search("Lyon");
    await s.clock.advance(1000);
    return s.page.textContent;
  };

  it("one page saw it: the next page knows, and replaces an answer only once it has seen it itself", async () => {
    const t = tab();
    const s1 = page(t);
    await teach(s1, naive(s1).search);
    s1.rt.destroy();
    const s2 = page(t);
    expect(await late(s2)).toBe("Lima Street Lima Avenue");
    const first = s2.asked.find((a) => a.x["y.newer"])!;
    expect([first.x["y.flips"], first.x["y.repeat"], first.offered]).toEqual([1, 1, ["deliver"]]);
    expect(s2.rt.interventions()).toEqual([]);
    await teach(s2, naive(s2).search);
    expect(await late(s2)).toBe("Lyon Street Lyon Avenue");
    expect(s2.rt.interventions().map((r) => [r.action, r.ok])).toEqual([["discard", true]]);
  });

  const swapped = (s: App) => s.rt.interventions().filter((r) => r.action === "discard" && r.ok).length;
  /** A correct search box: every answer is kept under its own query, the page shows the current one's. */
  const keyed = (s: App, user: { target?: string; el?: number } = {}) => {
    const cache = new Map<string, string>();
    let cur = "";
    const show = () => (s.page.textContent = cache.get(cur) ?? "Loading");
    const search = (q: string) =>
      s.rt.user({ kind: "type", target: 'input "Search"', ...user, value: q }, () => {
        cur = q;
        show();
        if (!cache.has(q)) void s.fetch(`/api/search?q=${q}`).then(async (r) => (cache.set(q, ((await r.json()) as { q: string }).q), show()));
      });
    return { cache, search };
  };
  const race = async (s: App, search: (q: string) => unknown) => {
    search("Lima");
    await s.clock.advance(20);
    search("Lyon");
    await s.clock.advance(1000);
  };
  const right = [["Lima", "Lima"], ["Lyon", "Lyon"]];
  const at = (s: App, pathname: string) => void ((s.g.location as { pathname: string }).pathname = pathname);

  it("a next page that keeps its answers by query gets each one under its own, on another path and on the same one", async () => {
    for (const path of ["/other", "/search"]) {
      const t = tab();
      const s1 = page(t);
      for (let i = 0; i < 4; i++) await teach(s1, naive(s1).search);
      s1.rt.destroy();
      const s2 = page(t);
      at(s2, path);
      const k = keyed(s2);
      await race(s2, k.search);
      expect([...k.cache].sort(), path).toEqual(right);
      expect(swapped(s2), path).toBe(0);
    }
  });

  it("one page, two views of one endpoint: what one field or route did says nothing about the other", async () => {
    const other: [string, { target?: string; el?: number }, string][] = [
      ["another label", { target: 'input "Find"' }, "/search"],
      ["the same label, another element", { el: 2 }, "/search"],
      ["the same field after a change of route", { el: 1 }, "/people"],
    ];
    for (const [name, user, path] of other) {
      const s = page(tab());
      const racy = (q: string) => s.rt.user({ kind: "type", target: 'input "Search"', el: 1, value: q }, () => void s.fetch(`/api/search?q=${q}`).then(async (r) => (s.page.textContent = text((await r.json()) as never))));
      await teach(s, racy);
      await race(s, racy);
      expect([s.page.textContent, swapped(s)], name).toEqual(["Lyon Street Lyon Avenue", 1]); // the field that was seen to do it
      at(s, path);
      const k = keyed(s, user);
      await race(s, k.search);
      expect([...k.cache].sort(), name).toEqual(right);
      expect(swapped(s), name).toBe(1);
    }
    // an id in the path is no other route
    const s = page(tab());
    at(s, "/teams/12/search");
    await teach(s, naive(s).search);
    at(s, "/teams/34/search");
    expect(await late(s)).toBe("Lyon Street Lyon Avenue");
  });

  it("it is written while the page lives (a page that is closed runs nothing more)", async () => {
    const t = tab();
    const s = page(t);
    await teach(s, naive(s).search);
    expect(t.sessionStorage.getItem(KEY)).not.toBeNull();
  });

  it("no address, no word of the user and no answer is stored", async () => {
    const t = tab();
    const s = page(t);
    await teach(s, naive(s).search);
    s.rt.destroy();
    const v = JSON.parse(t.sessionStorage.getItem(KEY)!) as { version: string; seen: [string, number[]][] };
    expect(Object.keys(v).sort()).toEqual(["seen", "version"]);
    for (const [k, n] of v.seen) {
      expect(k).toMatch(/^[0-9a-f]{8}$/);
      expect(n.every(Number.isInteger)).toBe(true);
    }
    expect(t.sessionStorage.getItem(KEY)).not.toMatch(/search|Oslo|Rome|Street/);
  });

  it("the tab by default, localStorage with learn.persist, nothing with false", async () => {
    for (const [persist, where] of [[undefined, "session"], ["session", "session"], [true, "local"], ["local", "local"], [false, ""]] as const) {
      const t = tab();
      const s = page(t, "deliver", persist === undefined ? {} : { learn: { persist } });
      await teach(s, naive(s).search);
      s.rt.destroy();
      expect([!!t.sessionStorage.getItem(KEY), !!t.localStorage.getItem(KEY)], String(persist)).toEqual([where === "session", where === "local"]);
    }
  });

  it("another version of the app starts over, and so does whatever cannot be read", async () => {
    const t = tab();
    const s1 = page(t, "deliver", { learn: { version: "1" } });
    await teach(s1, naive(s1).search);
    s1.rt.destroy();
    const kept = t.sessionStorage.getItem(KEY)!;
    expect(page(t, "deliver", { learn: { version: "1" } }).late.seen.size).toBeGreaterThan(0);
    expect(page(t, "deliver", { learn: { version: "2" } }).late.seen.size).toBe(0);
    const v = JSON.parse(kept) as { version: string };
    for (const bad of ["", "{", "null", "[]", "7", JSON.stringify({ version: v.version }), JSON.stringify({ ...v, seen: [["a", [1, -1, 0, 0, 0]]] }), JSON.stringify({ ...v, seen: [["a", ["x"]]] }), JSON.stringify({ ...v, seen: 3 })]) {
      t.sessionStorage.setItem(KEY, bad);
      const s = page(t, "discard", { learn: { version: "1" } });
      expect(s.late.seen.size, bad).toBe(0);
      expect(await late(s), bad).toBe("Lima Street Lima Avenue");
    }
  });

  it("old counts are capped, so the app's new behaviour outvotes them", async () => {
    const t = tab();
    const s1 = page(t, "deliver");
    await teach(s1, naive(s1).search);
    s1.rt.destroy();
    const v = JSON.parse(t.sessionStorage.getItem(KEY)!) as { seen: [string, number[]][] };
    v.seen[0][1] = [900, 0, 0, 0, 900];
    t.sessionStorage.setItem(KEY, JSON.stringify(v));
    expect(page(t).late.seen.get(fnv1a(SEARCH))).toEqual({ flips: 5, kept: 0, took: 0, left: 0, repeat: 5 });
  });

  it("learn.clear() forgets it, here and in the store", async () => {
    const t = tab();
    const s = page(t);
    await teach(s, naive(s).search);
    s.rt.learn.clear();
    expect([s.late.seen.size, t.sessionStorage.getItem(KEY)]).toEqual([0, null]);
    await s.clock.advance(5000);
    s.rt.destroy();
    expect(t.sessionStorage.getItem(KEY)).toBeNull();
    expect(await late(page(t))).toBe("Lima Street Lima Avenue");
  });

  it("a tab without storage, or a full one, works as before", async () => {
    const full = tabStorage();
    full.setItem = () => {
      throw new Error("QuotaExceededError");
    };
    for (const sessionStorage of [undefined, full]) {
      const s = page({ sessionStorage: sessionStorage as unknown as Storage, localStorage: tabStorage() });
      await teach(s, naive(s).search);
      expect(await late(s)).toBe("Lyon Street Lyon Avenue");
      s.rt.destroy();
    }
  });
});
