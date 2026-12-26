// @vitest-environment happy-dom
// Two presses whose first write is sent as one share its answer, and both callers go on with it. What each of them sends
// next is one write only where it is the same step of the same press (src/observe/cache.ts, `step`). Every app here is
// correct: the same visit with GenClass in observe gives what the test asks for.
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { SENSES } from "../src/reflex/senses.js";
import { ReflexProvider } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { SubjectSpec } from "../src/situation/env.js";
import type { OpRec } from "../src/trace/ops.js";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { choice, drain, FakeClock, FakeServer, ScriptedDecider } from "./helpers.js";

const G = globalThis as unknown as Record<string, unknown>;
const real = { fetch: G.fetch };
const nobody = () => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }) as never;
let rt: RuntimeImpl | undefined;
let later = 0;

type Mode = "observe" | "guard" | "heal";
interface Got {
  path: string;
  body: string;
  headers: Headers;
}
interface Page {
  clock: FakeClock;
  server: FakeServer;
  rt: RuntimeImpl;
  /** The writes the server got, by address. */
  got(path: string): Got[];
}

/**
 * A page on the fake clock. `who`: the network that ships, or a decider that merges a request whose address says "token"
 * or "checkouts" whenever that is offered, and leaves everything else to the code.
 */
async function page(html: string, mode: Mode, who: "reflex" | "scripted" = "reflex", more: Record<string, unknown> = {}): Promise<Page> {
  const clock = new FakeClock();
  clock.t = later += 1_000_000;
  const server = new FakeServer(clock);
  const seen: Got[] = [];
  server.on("GET", "/api/me", { body: { ok: true }, latency: 90 });
  G.fetch = (u: string, i: RequestInit = {}) => {
    seen.push({ path: `${i.method ?? "GET"} ${u}`, body: String(i.body ?? ""), headers: new Headers(i.headers) });
    return server.fetch(u, i as never);
  };
  document.body.innerHTML = html;
  const script = (r: EvaluateRequest, op?: OpRec): Record<string, Answer> => {
    const all = (k: string) => Object.keys((r.questions[k] as { criteria: Record<string, string> } | undefined)?.criteria ?? {});
    const [kinds, offered] = [all("diagnosis"), all("action")];
    const merge = offered.includes("coalesce") && /token|checkouts/.test(op?.name ?? "");
    return { diagnosis: choice(merge ? "duplicate" : "expected", kinds), ...(offered.length ? { action: choice(merge ? "coalesce" : offered[0], offered) } : {}) };
  };
  const provider = new ReflexProvider(nobody);
  const decider = who === "reflex" ? provider : Object.assign(new ScriptedDecider(script), { senses: true, now: (r: EvaluateRequest, x: { spec: SubjectSpec }) => script(r, (x.spec as { op?: OpRec }).op) });
  rt = createRuntime({
    clock,
    global: globalThis,
    decider,
    mode,
    report: "silent",
    telemetry: false,
    observe: { fetch: true, xhr: false, user: true, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: true, untrustedEvents: true },
    // (whether a second press is heard at all is another question, asked first: test/reflex-double-click.test.ts)
    policy: { deny: ["skip"] },
    ...more,
  } as never) as RuntimeImpl;
  if (who === "reflex") provider.rt = rt;
  else rt.useSenses(SENSES);
  await rt.ready;
  void (G.fetch as typeof fetch)("/api/me");
  await clock.advance(1500);
  return { clock, server, rt, got: (p) => seen.filter((x) => x.path === p) };
}

const close = async () => {
  rt?.destroy();
  rt = undefined;
  Object.assign(G, real);
  document.body.innerHTML = "";
  await drain();
};
afterEach(close);

const $ = (id: string) => document.getElementById(id)!;
/** (each thing has a place of its own: happy-dom draws nothing) */
const click = (id: string) => $(id).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 1, clientX: 40 * id.charCodeAt(0), clientY: 20 }));
const post = (path: string, body?: unknown, headers?: Record<string, string>) => (G.fetch as typeof fetch)(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(headers ? { headers } : {}) });
const ok = async (r: Response | Promise<Response>) => {
  const x = await r;
  if (!x.ok) throw new Error(`HTTP ${x.status}`);
  return x.json();
};
/** Presses `ids`, `gap` ms apart, and what follows. */
const visit = async (p: Page, ids: string[], gap: number) => {
  for (const id of ids) {
    click(id);
    await p.clock.advance(gap);
  }
  await p.clock.advance(5000);
};

describe("1. two things picked one after the other, each write asks for a token first", () => {
  // a hall plan, a day of a calendar, a list of accounts, chips with amounts: the visitor taps two of them
  const PICKS: [string, unknown, unknown][] = [
    ["two seats, by their UUID", { seat: "3f1c2a44-9b1d-4c5e-8f00-0a1b2c3d4e5f" }, { seat: "7d9e8b11-2c3d-4e5f-9a1b-5f4e3d2c1b0a" }],
    ["two hours of a day", { from: "2026-12-28T10:00:00Z" }, { from: "2026-12-28T11:00:00Z" }],
    ["two orders, by their number", { order: 1974208299030 }, { order: 1974208310987 }],
    ["two amounts in bitcoin", { amount: "0.00250000" }, { amount: "0.01000000" }],
    ["two pins on a picture", { x: 0.4132075471698113, y: 0.2207547169811321 }, { x: 0.7981132075471698, y: 0.6415094339622641 }],
  ];
  const run = async (mode: Mode, a: unknown, b: unknown, more = {}) => {
    const p = await page(`<table><tr><td id="a">10 A</td><td id="b">10 B</td></tr></table>`, mode, "reflex", more);
    const found: string[] = [];
    p.rt.on("detect", (d) => found.push(`${d.diagnosis} (${d.detection}): ${d.subject}`));
    p.server.on("POST", "/api/token", { body: { token: "k1" }, latency: 400 });
    p.server.on("POST", "/api/picks", { status: 201, body: { ok: true }, latency: 150 });
    const pick = async (id: string, body: unknown) => {
      $(id).className = "mine"; // (shown at once, taken back when it fails)
      try {
        await ok(post("/api/token"));
        await ok(post("/api/picks", body));
      } catch {
        $(id).className = "";
      }
    };
    $("a").addEventListener("click", () => void pick("a", a));
    $("b").addEventListener("click", () => void pick("b", b));
    await visit(p, ["a", "b"], 90);
    const r = { shown: document.querySelectorAll(".mine").length, saved: p.got("POST /api/picks").map((x) => JSON.parse(x.body)) };
    await close();
    return "requests" in more ? found.filter((x) => x.includes("/api/picks")) : r;
  };
  it("where the app protects that address both go out, and the second one is no duplicate", async () => {
    const [, a, b] = PICKS[0];
    expect(await run("observe", a, b, { requests: { protect: ["/api/picks"] } })).toEqual([]);
    expect(await run("guard", a, b, { requests: { protect: ["/api/picks"] } })).toEqual([]);
  });
  for (const [name, a, b] of PICKS)
    it(name, async () => {
      expect(await run("observe", a, b)).toEqual({ shown: 2, saved: [a, b] });
      for (const mode of ["guard", "heal"] as const) expect(await run(mode, a, b), mode).toEqual({ shown: 2, saved: [a, b] });
    });
});

/** One checkout per tool: the server refuses a second one (as test/browser/harm/cases/next.mjs). */
describe("2. the server refuses the second press, so without GenClass the next step is taken once", () => {
  const OUT = "/api/tools/7/out";
  const nanoid = () => Array.from(crypto.getRandomValues(new Uint8Array(21)), (x) => "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict"[x & 63]).join("");
  const run = async (mode: Mode, o: { presses?: number; before?: (p: Page) => Promise<unknown>; body?: () => unknown; path?: () => string; answer?: Record<string, unknown> } = {}) => {
    const p = await page(`<button id="b">Check out</button><p id="m"></p>`, mode);
    let loans = 0;
    let outs = 0;
    p.server.on("POST", "/api/checkouts", () => (loans++ ? { status: 409, body: { error: "taken" }, latency: 900 } : { status: 201, body: { id: 9 }, latency: 800 }));
    const fetched = G.fetch as typeof fetch;
    p.server.on("POST", OUT, { body: { ok: true }, latency: 90, ...o.answer });
    $("b").addEventListener("click", async () => {
      try {
        await ok(post("/api/checkouts", { tool: 7 }));
        await o.before?.(p);
        await ok(o.path ? fetched(o.path(), { method: "PUT", body: "{}" }) : post(OUT, o.body?.()));
      } catch {
        $("m").textContent ||= "Taken";
      }
    });
    await visit(p, Array(o.presses ?? 2).fill("b"), 70);
    await p.clock.advance(15_000);
    outs = p.server.log.filter((x) => x.path === OUT || x.path.startsWith("/api/events/")).length;
    await close();
    return outs;
  };
  const once = async (o: Parameters<typeof run>[1]) => expect([await run("observe", o), await run("guard", o), await run("heal", o)]).toEqual([1, 1, 1]);

  it("three presses, a step without a body", () => once({ presses: 3 }));
  describe("the step's own answer cannot be shared", () => {
    it.each([
      ["it fails with a 504 (the work may have been done)", { status: 504, latency: 900 }],
      ["it takes more than 8 s", { latency: 9000 }],
      ["it is a stream of events (a chat's reply)", { headers: { "content-type": "text/event-stream" }, latency: 300 }],
      ["it is larger than 256 KB", { body: { x: "y".repeat(300_000) }, latency: 300 }],
    ])("%s", (_, answer) => once({ answer }));
  });
  describe("the step is not known for the same one", () => {
    // (the clock's own timer stands for a task whose cause nothing tells)
    it("a frame, a lazy chunk, IndexedDB or WebCrypto is awaited before it", () => once({ before: (p) => new Promise<void>((r) => p.clock.setTimeout(r, 16)) }));
    it("it carries a nanoid", () => once({ body: () => ({ event: nanoid() }) }));
    it("its UUID stands in the address", () => once({ path: () => `/api/events/${crypto.randomUUID()}` }));
  });
});

describe("3. each caller takes several steps at once", () => {
  const run = async (mode: Mode, body: () => unknown) => {
    const p = await page(`<button id="b">Attach three</button>`, mode);
    let n = 0;
    p.server.on("POST", "/api/token", { body: { token: "k1" }, latency: 400 });
    p.server.on("POST", "/api/uploads", () => ({ status: 201, body: { url: `/files/${++n}` }, latency: 150 }));
    const urls: string[][] = [];
    $("b").addEventListener("click", async () => {
      await ok(post("/api/token"));
      urls.push(await Promise.all([1, 2, 3].map(() => ok(post("/api/uploads", body())).then((u: { url: string }) => u.url))));
    });
    await visit(p, ["b", "b"], 70);
    await close();
    return urls.map((u) => new Set(u).size);
  };
  it.each([
    ["each with a UUID of its own", () => ({ id: crypto.randomUUID() })],
    ["all three alike", () => ({ kind: "image" })],
  ])("the three addresses of one caller are three: %s", async (_, body) => {
    expect([await run("observe", body), await run("guard", body), await run("heal", body)]).toEqual(Array(3).fill([3, 3]));
  });
});

describe("4. another write came in between", () => {
  const run = async (mode: Mode, who: "reflex" | "scripted", gap: number) => {
    const p = await page(`<div id="b" role="switch" aria-checked="false">Alerts</div>`, mode, who);
    let server = false;
    p.server.on("POST", "/api/token", { body: { token: "k1" }, latency: 900 });
    p.server.on("POST", "/api/alerts", ({ body }) => ((server = JSON.parse(body!).on), { body: { ok: true }, latency: 100 }));
    $("b").addEventListener("click", async () => {
      const on = $("b").getAttribute("aria-checked") !== "true";
      $("b").setAttribute("aria-checked", `${on}`);
      await ok(post("/api/token"));
      await ok(post("/api/alerts", { on }));
    });
    await visit(p, ["b", "b", "b"], gap);
    const r = [$("b").getAttribute("aria-checked"), `${server}`];
    await close();
    return r;
  };
  it("a list that each of the two asks for again after its own write (GraphQL: a POST) has that write in it", async () => {
    const go = async (mode: Mode) => {
      const p = await page(`<ul role="listbox"><li role="option" id="a">Olives</li><li role="option" id="b">Onions</li></ul><p id="m"></p>`, mode);
      const added: string[] = [];
      p.server.on("POST", "/api/token", { body: { token: "k1" }, latency: 400 });
      p.server.on("POST", "/graphql", ({ body }) => {
        const { operationName, variables } = JSON.parse(body!);
        if (operationName === "Toppings") return { body: { data: { toppings: [...added] } }, latency: 150 };
        const latency = variables.name === "Olives" ? 100 : 180;
        p.clock.setTimeout(() => added.push(variables.name), latency - 20);
        return { body: { data: { ok: true } }, latency };
      });
      const ql = async (operationName: string, kind: string, variables = {}) => (await ok(post("/graphql", { operationName, variables, query: `${kind} ${operationName} { ${operationName} }` }))).data;
      const add = async (name: string) => {
        await ok(post("/api/token"));
        await ql("AddTopping", "mutation", { name });
        $("m").textContent = (await ql("Toppings", "query")).toppings.join(" and ");
      };
      $("a").addEventListener("click", () => void add("Olives"));
      $("b").addEventListener("click", () => void add("Onions"));
      await visit(p, ["a", "b"], 90);
      const r = $("m").textContent;
      await close();
      return r;
    };
    expect([await go("observe"), await go("guard"), await go("heal")]).toEqual(Array(3).fill("Olives and Onions"));
  });
  it("on, off, on: the server keeps what the page shows", async () => {
    expect(await run("observe", "scripted", 250)).toEqual(["true", "true"]);
    expect([await run("guard", "scripted", 250), await run("guard", "reflex", 70), await run("heal", "reflex", 70)]).toEqual(Array(3).fill(["true", "true"]));
  });
});

describe("5. what is asked for stands in a header", () => {
  const run = async (mode: Mode) => {
    const p = await page(`<ul role="listbox"><li role="option" id="a">Mute</li><li role="option" id="b">Archive</li></ul>`, mode);
    p.server.on("POST", "/api/token", { body: { token: "k1" }, latency: 400 });
    p.server.on("POST", "/inbox", { body: { ok: true }, latency: 150 });
    // (a server action of Next.js: every one is a POST to the page's own address, its name is in Next-Action)
    const action = async (name: string) => {
      await ok(post("/api/token"));
      await ok(post("/inbox", ["c_42"], { "Next-Action": name }));
    };
    $("a").addEventListener("click", () => void action("7f3a-mute"));
    $("b").addEventListener("click", () => void action("91cc-archive"));
    await visit(p, ["a", "b"], 90);
    const r = p.got("POST /inbox").map((x) => x.headers.get("next-action"));
    await close();
    return r;
  };
  it("two actions with the same words are two", async () => {
    expect(await run("observe")).toEqual(["7f3a-mute", "91cc-archive"]);
    for (const mode of ["guard", "heal"] as const) expect(await run(mode), mode).toEqual(["7f3a-mute", "91cc-archive"]);
  });
});

describe("6. two presses that both count", () => {
  const run = async (mode: Mode, who: "reflex" | "scripted", gap: number, more = {}, label = "+") => {
    const p = await page(`<button id="b">${label}</button>`, mode, who, more);
    let n = 0;
    p.server.on("GET", "/api/token", { body: { token: "k1" }, latency: 90 });
    p.server.on("POST", "/api/cart/lamp/one-more", () => ({ body: { n: ++n }, latency: 150 }));
    let shown = 0;
    $("b").addEventListener("click", async () => {
      shown++;
      await ok((G.fetch as typeof fetch)("/api/token"));
      await ok(post("/api/cart/lamp/one-more"));
    });
    await visit(p, ["b", "b"], gap);
    await close();
    return [shown, n];
  };
  it("a write that says by how much (default level, shipped network)", async () => {
    const go = async (mode: Mode) => {
      const p = await page(`<button id="b">More</button><b id="n">0</b>`, mode);
      let n = 0;
      p.server.on("POST", "/api/token", { body: { token: "k1" }, latency: 400 });
      p.server.on("POST", "/api/cart/lamp", ({ body }) => ((n += JSON.parse(body!).add), { body: { ok: true }, latency: 150 }));
      $("b").addEventListener("click", async () => {
        await ok(post("/api/token"));
        await ok(post("/api/cart/lamp", { add: 1 }));
        $("n").textContent = `${+$("n").textContent! + 1}`;
      });
      await visit(p, ["b", "b"], 90);
      const r = [+$("n").textContent!, n];
      await close();
      return r;
    };
    expect([await go("observe"), await go("guard"), await go("heal")]).toEqual([[2, 2], [2, 2], [2, 2]]);
  });
  it("each press of +, after a read that both share", async () => {
    expect(await run("observe", "scripted", 600)).toEqual([2, 2]);
    expect([await run("guard", "scripted", 600), await run("heal", "scripted", 1200), await run("heal", "reflex", 95, { aggressiveness: "eager" })]).toEqual([[2, 2], [2, 2], [2, 2]]);
  });
});

describe("7. one control that stands for many things", () => {
  /** The pass is asked for by a write that looks like any other, so nothing but the presses tells the two apart. */
  const run = async (mode: Mode, places: [number, number][], body: (n: number, e: MouseEvent) => unknown, before?: (p: Page) => void, gap = 90) => {
    const p = await page(`<div id="b" role="img" aria-label="Hall">plan</div>`, mode);
    p.server.on("GET", "/api/queue", { body: [{ id: ID[0] }, { id: ID[1] }], latency: 50 });
    p.server.on("POST", "/api/start", { body: { ok: true }, latency: 400 });
    p.server.on("POST", "/api/picks", { status: 201, body: { ok: true }, latency: 150 });
    before?.(p);
    await p.clock.advance(500);
    let n = 0;
    $("b").addEventListener("click", async (e) => {
      const what = body(n++, e);
      await ok(post("/api/start", { for: "hall" }));
      await ok(post("/api/picks", what));
    });
    for (const [clientX, clientY] of places) {
      $("b").dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 1, clientX, clientY }));
      await p.clock.advance(gap);
    }
    await p.clock.advance(5000);
    const r = p.got("POST /api/picks").length;
    await close();
    return r;
  };
  const ID = ["3f1c2a44-9b1d-4c5e-8f00-0a1b2c3d4e5f", "7d9e8b11-2c3d-4e5f-9a1b-5f4e3d2c1b0a"];
  const all = async (...a: Parameters<typeof run> extends [Mode, ...infer R] ? R : never) => [await run("observe", ...a), await run("guard", ...a), await run("heal", ...a)];

  it("two seats of a plan that is one element: two places, two seats", async () => {
    expect(await all([[40, 40], [90, 40]], (n) => ({ seat: ID[n] }))).toEqual([2, 2, 2]);
  });
  it("the next one of a list that was read: its id is not made up", async () => {
    const read = () => void ok((G.fetch as typeof fetch)("/api/queue"));
    expect(await all([[40, 40], [40, 40]], (n) => ({ approve: ID[n] }), read)).toEqual([2, 2, 2]);
  });
  it("a double click there, each with an id of its own, is not looked into: both are sent", async () => {
    expect(await all([[40, 40], [42, 41]], () => ({ id: crypto.randomUUID() }))).toEqual([2, 2, 2]);
  });
  it("two days that are a day apart, two orders by their number", async () => {
    const day = (n: number) => ({ from: `2026-12-2${n}T10:00:00Z` });
    expect(await all([[40, 40], [40, 40]], day)).toEqual([2, 2, 2]);
    expect(await all([[40, 40], [40, 40]], (n) => ({ order: 1974208299030 + n * 11957 }))).toEqual([2, 2, 2]);
  });
});
