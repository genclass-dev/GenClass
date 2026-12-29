// @vitest-environment happy-dom
// Correct apps that a held write harms (src/observe/fetch.ts `unused`, cache.ts `goes`, `led`): the second request waits
// for the answer of the first one, and is sent after all, but too late, or gets nothing in time. Each visit is right in
// observe. All of it is decided by the network that ships. In a real browser: test/browser/harm/cases/held.mjs.
import { afterEach, describe, expect, it } from "vitest";
import { $, click, close, get, lost, ok, page, post, type Mode, type Page } from "./answer-page.js";
import { makeXHR, Progress, type Net } from "./fake-xhr.js";

const G = globalThis as unknown as Record<string, unknown>;
const was = { XMLHttpRequest: G.XMLHttpRequest, ProgressEvent: G.ProgressEvent };
afterEach(async () => {
  await close();
  Object.assign(G, was);
});
const MODES: Mode[] = ["observe", "guard", "heal"];
/** What the visit gives in observe, guard and heal: it must be right in all three. */
const all = async <T>(run: (m: Mode) => Promise<T>, right: T): Promise<void> => {
  const r: T[] = [];
  for (const m of MODES) {
    r.push(await run(m));
    await close();
  }
  expect(Object.fromEntries(MODES.map((m, i) => [m, r[i]]))).toEqual({ observe: right, guard: right, heal: right });
};
const twice = async (p: Page, id = "b", gap = 70, after = 9000): Promise<void> => {
  click(id);
  await p.clock.advance(gap);
  click(id);
  await p.clock.advance(after);
};
const json = (body: string | null) => JSON.parse(body!);
/** AbortSignal.timeout on the fake clock. */
const limit = (p: Page, ms: number): AbortSignal => {
  const c = new AbortController();
  p.clock.setTimeout(() => c.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
  return c.signal;
};

describe("1. a newer write overtakes the held one in the task between `held.delete` and the send", () => {
  // (which one comes first depends on how many promises the app's own code awaits; with XMLHttpRequest in Chrome it is always so)
  it("two saves, the first one fails, the newer text is saved next: the server keeps the newer text", async () => {
    await all(async (m) => {
      const p = await page(`<button id="b">Save</button><p id="m"></p>`, m);
      let n = 0;
      let saved = "";
      p.server.on("POST", "/api/notes/9", ({ body }) => {
        if (!n++) return { status: 500, body: { error: "busy" }, latency: 400 };
        saved = json(body).text;
        return { body: { ok: true }, latency: 200 };
      });
      let text = "one";
      let changed = false;
      const api = async (path: string, body: unknown) => {
        const r = await post(path, body);
        const said = await r.json();
        if (!r.ok) throw new Error(said.error);
        return said;
      };
      const save = async (): Promise<void> => {
        changed = false;
        try {
          await api("/api/notes/9", { text });
          $("m").textContent = "Saved";
        } catch {
          $("m").textContent = "Not saved";
        } finally {
          if (changed) void save();
        }
      };
      $("b").addEventListener("click", () => void save());
      await twice(p, "b", 70, 100);
      text = "two"; // (typed)
      changed = true;
      await p.clock.advance(9000);
      return saved;
    }, "two");
  });

  it("GenClass is destroyed, and the app saves the newer text in the same task", async () => {
    await all(async (m) => {
      const p = await page(`<button id="b">Save</button>`, m);
      let saved = "";
      p.server.on("POST", "/api/notes/9", ({ body }) => ((saved = json(body).text), { body: { ok: true }, latency: 900 }));
      $("b").addEventListener("click", () => void post("/api/notes/9", { text: "one" }));
      await twice(p, "b", 70, 400);
      p.rt.destroy();
      void post("/api/notes/9", { text: "two" });
      await p.clock.advance(9000);
      return saved;
    }, "two");
  });
});

it("2. reserve, read the price for 0.7 s, pay: one reservation is paid once", async () => {
  await all(async (m) => {
    const p = await page(`<button id="b">Reserve and pay</button><p id="m"></p>`, m);
    let taken = 0;
    let paid = 0;
    p.server.on("POST", "/api/reservations", () => (taken++ ? { status: 409, body: {}, latency: 400 } : { status: 201, body: { id: 9 }, latency: 400 }));
    p.server.on("GET", "/api/reservations/9/price", { body: { eur: 5 }, latency: 700 });
    p.server.on("POST", "/api/payments", () => (paid++, { status: 201, body: {}, latency: 300 }));
    $("b").addEventListener("click", async () => {
      try {
        const { id } = await ok(post("/api/reservations", { seat: 7 }));
        const { eur } = await ok(get(`/api/reservations/${id}/price`));
        await ok(post("/api/payments", { id, eur, key: crypto.randomUUID() }));
        $("m").textContent = "Paid";
      } catch {
        $("m").textContent ||= "Taken";
      }
    });
    await twice(p);
    return paid;
  }, 1);
});

it("3. the server refuses a second order while the first one is being placed: one order, one payment", async () => {
  await all(async (m) => {
    const p = await page(`<button id="b">Place order</button><p id="m"></p>`, m);
    let busy = false;
    let orders = 0;
    let paid = 0;
    p.server.on("POST", "/api/orders", () => {
      if (busy) return { status: 409, body: { error: "one is being placed" }, latency: 60 };
      busy = true;
      p.clock.setTimeout(() => (busy = false), 790);
      return { status: 201, body: { id: ++orders }, latency: 800 };
    });
    p.server.on("POST", "/api/payments", () => (paid++, { status: 201, body: {}, latency: 300 }));
    $("b").addEventListener("click", async () => {
      try {
        const { id } = await ok(post("/api/orders", { cart: 7 }));
        await ok(post("/api/payments", { order: id }));
        $("m").textContent = "Paid";
      } catch {
        $("m").textContent ||= "Being placed";
      }
    });
    await twice(p);
    return { orders, paid };
  }, { orders: 1, paid: 1 });
});

it("4. the server gives the cart's open order again, and a frame is awaited before the payment: charged once", async () => {
  await all(async (m) => {
    const p = await page(`<button id="b">Buy</button><p id="m"></p>`, m);
    let open = 0;
    let n = 0;
    let charged = 0;
    p.server.on("POST", "/api/orders", () => ({ body: { id: (open ||= ++n) }, latency: 400 }));
    p.server.on("POST", "/api/payments", ({ body }) => {
      if (json(body).order !== open) return { status: 409, body: { error: "paid already" }, latency: 60 };
      open = 0;
      charged++;
      return { status: 201, body: {}, latency: 60 };
    });
    $("b").addEventListener("click", async () => {
      try {
        const { id } = await ok(post("/api/orders", { cart: 7 }));
        await lost(p, 16);
        await ok(post("/api/payments", { order: id }));
        $("m").textContent = "Paid";
      } catch {
        $("m").textContent ||= "Paid already";
      }
    });
    await twice(p);
    return charged;
  }, 1);
});

it("5. Lock twice, then Unlock (/lock and /unlock), each followed by a line in the log: the door is open", async () => {
  await all(async (m) => {
    const p = await page(`<button id="a">Lock</button><button id="b">Unlock</button><p id="m"></p>`, m);
    const order: string[] = [];
    const door = (what: string, latency: number) => () => (order.push(what), { body: { ok: true }, latency });
    p.server.on("POST", "/api/doors/1/lock", door("lock", 800));
    p.server.on("POST", "/api/doors/1/unlock", door("unlock", 200));
    p.server.on("POST", "/api/activity", { status: 201, body: {}, latency: 50 });
    const go = (what: string) => async () => {
      $("m").textContent = what;
      await ok(post(`/api/doors/1/${what}`));
      await ok(post("/api/activity", { what }));
    };
    $("a").addEventListener("click", () => void go("lock")());
    $("b").addEventListener("click", () => void go("unlock")());
    await twice(p, "a", 70, 430);
    click("b");
    await p.clock.advance(9000);
    return { page: $("m").textContent, order };
  }, { page: "unlock", order: ["lock", "lock", "unlock"] });
});

it("6. the last text goes out with sendBeacon, and the first save is lost on the way: the server keeps the last text", async () => {
  await all(async (m) => {
    const p = await page(`<button id="b">Save</button>`, m);
    let n = 0;
    let saved = "";
    p.server.on("POST", "/api/notes/9", ({ body }) => {
      if (!n++) return { error: "network", latency: 900 };
      saved = json(body).text;
      return { body: {}, latency: 100 };
    });
    $("b").addEventListener("click", () => void post("/api/notes/9", { text: "one" }).catch(() => undefined));
    await twice(p, "b", 70, 400);
    // navigator.sendBeacon("/api/notes/9", …) as the tab is hidden: GenClass does not see it
    void p.server.fetch("/api/notes/9", { method: "POST", body: JSON.stringify({ text: "two" }) });
    await p.clock.advance(9000);
    return saved;
  }, "two");
});

describe("7. the app's own time limit", () => {
  const run = async (m: Mode, ms: number, routes: (p: Page) => void, after?: () => Promise<unknown>) => {
    const p = await page(`<button id="b">Add</button>`, m);
    routes(p);
    const got: string[] = [];
    $("b").addEventListener("click", async () => {
      try {
        got.push(`${(await post("/api/tasks", { text: "Milk" }, { signal: limit(p, ms) })).status}`);
        await after?.();
      } catch (e) {
        got.push((e as Error).name);
      }
    });
    await twice(p);
    return got.sort();
  };
  it("the answer was there after 0.7 s of 1 s: the second caller gets it, though the first one reads its list again", async () => {
    await all((m) => run(m, 1000, (p) => {
      p.server.on("POST", "/api/tasks", { status: 201, body: { id: 1 }, latency: 700 });
      p.server.on("GET", "/api/tasks", { body: [], latency: 350 });
    }, () => ok(get("/api/tasks"))), ["201", "201"]);
  });
  it("the first request is stuck until its limit of 3 s: the second one, sent at once, is answered", async () => {
    await all((m) => {
      let n = 0;
      return run(m, 3000, (p) => p.server.on("POST", "/api/tasks", () => ({ status: 201, body: { id: 1 }, latency: n++ ? 400 : 60_000 })));
    }, ["201", "TimeoutError"]);
  });
});

describe("8. what is told of a held request that was no repair", () => {
  it("XMLHttpRequest: sent after all, before a newer write", async () => {
    const run = async (m: Mode) => {
      const net = { sent: [], on: () => ({ body: "{}", latency: 900 }) } as unknown as Net;
      Object.assign(G, { XMLHttpRequest: makeXHR(net), ProgressEvent: Progress });
      const told: string[] = [];
      const p = await page(`<button id="b">Save</button>`, m, "reflex", {
        observe: { fetch: true, xhr: true, user: true, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: true, untrustedEvents: true },
        report: (r: { kind: string; message: string }) => r.kind === "intervene" && told.push(r.message),
      });
      net.clock = p.clock;
      const save = (text: string) => {
        const x = new (G.XMLHttpRequest as typeof XMLHttpRequest)();
        x.open("POST", "/api/notes/9");
        x.send(JSON.stringify({ text }));
      };
      $("b").addEventListener("click", () => save("one"));
      await twice(p, "b", 70, 100);
      save("two");
      await p.clock.advance(9000);
      return { sent: net.sent.map((x) => json(String(x.body)).text), repairs: p.rt.interventions().filter((a) => a.ok).map((a) => a.changed), told: told.filter((x) => !/failed/.test(x)) };
    };
    await all(run, { sent: ["one", "one", "two"], repairs: [], told: [] });
  });
  it("fetch: the app got its AbortError, no answer", async () => {
    await all(async (m) => {
      const p = await page(`<button id="b">Save</button>`, m);
      p.server.on("POST", "/api/notes/9", { body: {}, latency: 900 });
      const cs: AbortController[] = [];
      const got: string[] = [];
      $("b").addEventListener("click", () => {
        const c = new AbortController();
        cs.push(c);
        post("/api/notes/9", { text: "one" }, { signal: c.signal }).then((r) => got.push(`${r.status}`), (e) => got.push(e.name));
      });
      await twice(p, "b", 70, 100);
      cs[1].abort();
      await p.clock.advance(9000);
      return { got, repairs: p.rt.interventions().filter((a) => a.ok).map((a) => a.changed) };
    }, { got: ["AbortError", "200"], repairs: [] });
  });
});

it("9. a GraphQL query is no write: its second caller does not wait for what the first one asks next", async () => {
  await all(async (m) => {
    const p = await page(`<button id="b">Find</button>`, m);
    p.server.on("POST", "/graphql", ({ body }) => ({ body: { data: {} }, latency: /More/.test(body!) ? 450 : 200 }));
    const t0 = p.clock.now();
    const at: number[] = [];
    $("b").addEventListener("click", async () => {
      await ok(post("/graphql", { query: "query Find { find { id } }" }));
      at.push(p.clock.now() - t0);
      if (at.length < 2) await ok(post("/graphql", { query: "query More { more { id } }" }));
    });
    await twice(p);
    return at[1] <= 300; // (270 ms without GenClass)
  }, true);
});
