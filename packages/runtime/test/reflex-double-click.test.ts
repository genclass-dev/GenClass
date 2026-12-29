// @vitest-environment happy-dom
// How far apart two presses may be to count as one, with the network that ships, on a real (happy-dom) page. A network once
// passed every held-out table and never stopped a customer's first double order (2026-12-24): its training visits were too
// long, so nearly every write in them had been answered before.
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { graphql } from "../src/observe/fetch.js";
import { ReflexProvider } from "../src/reflex/start.js";
import { WEIGHTS } from "../src/reflex/weights.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { FakeClock, FakeServer, makeGlobal } from "./helpers.js";

const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: true };
const nobody = () => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }) as never;
/** Whether the network in the repository was trained on second presses (1.0.0 was not). */
const KNOWS = WEIGHTS.pairs.includes("press/skip");

let rt: RuntimeImpl | undefined;
let later = 0;
afterEach(() => {
  rt?.destroy();
  document.body.innerHTML = "";
});

interface Shop {
  mode?: "guard" | "heal";
  /** Whether the page has loaded something before. */
  used?: boolean;
  latency?: number;
  gap?: number;
  presses?: number;
  html?: string;
  /** What the page does at a press, before it sends. */
  draw?: (n: number) => void;
  /** A key typed between two presses. */
  key?: string;
  /** What the press does is a protect()ed function. */
  named?: boolean;
}
/** How many writes reach the server when the button is pressed `presses` times, `gap` ms apart. */
async function writes({ mode = "heal", used = false, latency = 400, gap = 140, presses = 2, html = '<main><h1>Basket</h1><p id="t">Desk lamp 2 pieces $58.00</p><input id="f"><button id="b">Place order</button></main>', draw, key, named = false }: Shop): Promise<number> {
  const clock = new FakeClock();
  clock.t = later += 1_000_000; // (one document for all of them: what looking at it may cost is counted there)
  const server = new FakeServer(clock);
  document.body.innerHTML = html;
  const g = Object.assign(makeGlobal(server), { document, MutationObserver, crypto: globalThis.crypto, addEventListener: window.addEventListener.bind(window), removeEventListener: window.removeEventListener.bind(window) });
  const provider = new ReflexProvider(nobody);
  rt = createRuntime({ clock, global: g, decider: provider, mode, report: "silent", telemetry: false, observe: { ...OBSERVE, user: true, untrustedEvents: true } } as never) as RuntimeImpl;
  provider.rt = rt;
  await rt.ready;
  const fetch = g.fetch as typeof globalThis.fetch;
  if (used) {
    for (const p of ["/api/me", "/api/cart"]) {
      server.on("GET", p, { body: { ok: true }, latency: 90 });
      await Promise.all([fetch(p), clock.advance(400)]);
    }
  }
  server.on("POST", "/api/orders", { body: { ok: true }, latency });
  await clock.advance(1500);
  let n = 0;
  const onClick = (e: Event) => {
    if (!(e.target as Element).closest("button")) return;
    draw?.(n++);
    const order = () => fetch("/api/orders", { method: "POST", body: '{"cart":"c_81"}' });
    void (named ? rt!.runProtected("place-order", order, null, []) : order());
  };
  document.body.addEventListener("click", onClick);
  try {
    for (let i = 0; i < presses; i++) {
      const o = { bubbles: true, cancelable: true, composed: true, clientX: 50, clientY: 50 };
      const b = document.querySelector("button")!;
      b.dispatchEvent(Object.assign(new MouseEvent("pointerdown", o), { pointerType: "mouse" }));
      b.dispatchEvent(new MouseEvent("click", { ...o, detail: 1 }));
      await clock.advance(gap / 2);
      if (!i && key) document.querySelector("#f")!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true }));
      await clock.advance(gap / 2);
    }
    await clock.advance(5000);
  } finally {
    document.body.removeEventListener("click", onClick);
  }
  rt.destroy();
  return server.hits.get("POST /api/orders") ?? 0;
}

for (const mode of ["guard", "heal"] as const) {
  for (const used of [false, true]) {
    describe(`${mode}, ${used ? "a page that has loaded data" : "the order is the page's first request"}`, () => {
      it.runIf(KNOWS)("two presses up to 140 ms apart are one order", async () => {
        for (const latency of [400, 900]) for (const gap of [70, 90, 110, 130, 140]) expect([latency, gap, await writes({ mode, used, latency, gap })]).toEqual([latency, gap, 1]);
      });
      it.runIf(KNOWS)("two presses on what is done once are one, up to 0.28 s apart", async () => {
        for (const label of ["Place order", "Send", "Save", "Refresh", "Jetzt bezahlen", "提交订单"]) for (const gap of [90, 200, 280]) {
          expect([label, gap, await writes({ mode, used, gap, html: `<main><h1>Basket</h1><p id="t">Desk lamp</p><button id="b">${label}</button></main>` })]).toEqual([label, gap, 1]);
        }
      });
      it.runIf(KNOWS)("the same inside protect()", async () => {
        for (const gap of [90, 200, 280]) expect([gap, await writes({ mode, used, gap, named: true })]).toEqual([gap, 1]);
        expect(await writes({ mode, used, gap: 600, named: true })).toBe(2);
      });
      it("two presses 0.3 s apart or more are two orders, once the first is answered or the page showed that it heard", async () => {
        for (const [latency, gap] of [[200, 300], [400, 900], [900, 1200], [900, 2400]]) expect([latency, gap, await writes({ mode, used, latency, gap })]).toEqual([latency, gap, 2]);
        const draw = () => void (document.getElementById("t")!.textContent += " (one ordered)");
        for (const [latency, gap] of [[400, 300], [900, 600], [4000, 2400]]) expect([latency, gap, await writes({ mode, used, latency, gap, draw })]).toEqual([latency, gap, 2]);
      });
      it("a second between the presses, and the page shows nothing: a + counts each press, and a third press always arrives", async () => {
        for (const label of ["+", "+1", "Add one", "Vote", "Clap", "Weiter", "7"]) {
          const html = `<main><p>Desk lamp <b id="t">1</b> <button>${label}</button></p></main>`;
          expect([label, await writes({ mode, used, latency: 4000, gap: 1000, presses: 5, html })]).toEqual([label, 5]);
        }
        // (whatever became of the second)
        for (const gap of [600, 1000, 1400]) expect(await writes({ mode, used, latency: 6000, gap, presses: 3 })).toBeGreaterThanOrEqual(2);
      });
      it("a button that says + counts each press", async () => {
        for (const label of ["+", "+1", "Add one", "Add to cart", "Vote", "Clap", "Weiter"]) for (const gap of [140, 200, 260, 320]) {
          const html = `<main><p>Desk lamp <b id="t">1</b> <button>${label}</button></p></main>`;
          const draw = (n: number) => void (document.getElementById("t")!.textContent = `${n + 2}`);
          for (const d of [draw, undefined]) expect([label, gap, !!d, await writes({ mode, used, gap, presses: 5, html, ...(d ? { draw: d } : {}) })]).toEqual([label, gap, !!d, 5]);
        }
      });
    });
  }
}

// "+1" pressed five times in a row. Every GraphQL request is long and goes to one address, so the network once took
// these for double orders where the same button over a plain address was left alone (2026-12-24).
const ql = (operationName: string, kind: string, variables: object = {}) => JSON.stringify({ operationName, variables, query: `${kind} ${operationName} { ${operationName} { id value } }` });

/** How many of five presses reach the server. */
async function presses(mode: "guard" | "heal", used: boolean, plain: boolean, gap: number, latency = 330): Promise<number> {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const g = makeGlobal(server);
  const provider = new ReflexProvider(nobody);
  const rt = createRuntime({ clock, global: g, decider: provider, mode, report: "silent", telemetry: false, observe: OBSERVE } as never) as RuntimeImpl;
  provider.rt = rt;
  await rt.ready;
  const fetch = g.fetch as typeof globalThis.fetch;
  const url = plain ? "/api/counter/increment" : "/graphql";
  server.on("POST", url, { body: { data: { ok: true } }, latency: 330 });
  server.on("GET", "/api/me", { body: { ok: true }, latency: 80 });
  if (used) await Promise.all([plain ? fetch("/api/me") : fetch(url, { method: "POST", body: ql("Start", "query") }), clock.advance(600)]);
  server.on("POST", url, { body: { data: { ok: true } }, latency });
  await clock.advance(1500);
  const before = server.hits.get(`POST ${url}`) ?? 0;
  for (let i = 0; i < 5; i++) {
    rt.user({ kind: "click", target: 'button "+1"', clicks: 1 }, () => void fetch(url, plain ? { method: "POST" } : { method: "POST", body: ql("Increment", "mutation") }));
    await clock.advance(gap);
  }
  await clock.advance(3000 + latency);
  rt.destroy();
  return server.hits.get(`POST ${url}`)! - before;
}

describe("five presses of a +1 button", () => {
  for (const mode of ["guard", "heal"] as const) {
    it(`${mode}: 200 ms apart or more, all count, GraphQL or not`, async () => {
      for (const used of [false, true]) for (const plain of [true, false]) for (const gap of [200, 240, 320]) expect([used, plain, gap, await presses(mode, used, plain, gap)]).toEqual([used, plain, gap, 5]);
    });
  }

  it("a second apart, and the server takes four: all count, GraphQL or not", async () => {
    for (const mode of ["guard", "heal"] as const) for (const used of [false, true]) for (const plain of [true, false]) expect([mode, used, plain, await presses(mode, used, plain, 1000, 4000)]).toEqual([mode, used, plain, 5]);
  });

  it("GraphQL bodies: the operation's name, and the size of its variables only", () => {
    expect(graphql(ql("Like", "mutation"))).toEqual({ said: 0, name: '"Like"', asks: false });
    expect(graphql(ql("Like", "mutation", { id: "a1" }))).toEqual({ said: 11, name: '"Like"', asks: false });
    expect(graphql('{"query":"\\n  # all\\n { items { id } }"}')?.said).toBe(0);
    expect(graphql(`[${ql("A", "query", { n: 1 })},${ql("B", "query", { n: 2 })}]`)).toEqual({ said: 14, name: '"A""B"', asks: true });
    expect(graphql('{"operationName":"A","variables":{"n":1},"extensions":{"persistedQuery":{"version":1,"sha256Hash":"ab"}}}')).toEqual({ said: 7, name: '"A"', asks: false });
    for (const other of ['{"query":"red shoes"}', '{"cart":"c_81"}', "query=1", "[]", '{"query":', "[null]"]) expect(graphql(other)).toBeUndefined();
  });

  it("reads a search text full of # in no time (it looks like the comments before a query)", () => {
    const t = performance.now();
    expect(graphql(JSON.stringify({ query: "#".repeat(20_000) + " heading" }))).toBeUndefined();
    expect(graphql(JSON.stringify({ query: "# a\n, # b\n".repeat(2_000) + "query A { a }" }))?.said).toBe(0);
    expect(performance.now() - t).toBeLessThan(200);
  });
});

// The same request twice, close together, can be one wish or two. What tells them apart is on the page: whether it
// counted the first press, and whether something was typed in between.
describe("the second press asks for something new", () => {
  const says = (text: string) => void (document.getElementById("t")!.textContent = text);

  it.runIf(KNOWS)("a page that says it is busy did not count: one order", async () => {
    expect(await writes({ draw: () => says("Desk lamp 2 pieces $58.00 Placing your order") })).toBe(1);
  });

  it.runIf(KNOWS)("a price that only leaves the page while it waits is no count: one order", async () => {
    // "Pay $496" says "Paying" from the first press on (seen on a demo shop: charged twice, 2026-12-25)
    for (const gap of [130, 140, 160]) for (const after of ["Desk lamp 2 pieces Paying", "Placing your order", "Desk lamp $58.00 2 pieces"])
      // (drawn once the handler has run, as React does: the first request leaves while the price is still there)
      expect([gap, after, await writes({ gap, draw: () => void Promise.resolve().then(() => says(after)) })]).toEqual([gap, after, 1]);
  });

  it.runIf(KNOWS)("a clock on the page is no count: one order", async () => {
    expect(await writes({ draw: (n) => says(`Held for 9:${59 - n} Desk lamp 2 pieces`) })).toBe(1);
  });

  // Nobody has seen what the page shows of the first press within 0.2 s, so what it shows says nothing about whether the
  // second one was meant. What is pressed does: one more of something may be wanted twice, the same order is not.
  it("a page that counts what is pressed again and again: both are sent", async () => {
    const html = '<main><p id="t">Desk lamp 2 pieces $58.00</p><button id="b">Add to cart</button></main>';
    for (const draw of [
      (n: number) => says(`Desk lamp ${3 + n} pieces Pay $${87 + 29 * n}.00`),
      (n: number) => says(n ? "Lamp 1 left" : "Lamp 2 left"),
      (n: number) => says(`${n + 1} in your basket. Adding`),
      // an app that draws after its handler has run shows the first press only once its request has left
      (n: number) => void Promise.resolve().then(() => says(`Desk lamp ${3 + n} pieces`)),
    ]) expect(await writes({ html, draw })).toBe(2);
  });

  it("typed again before the second press: both are sent", async () => {
    expect(await writes({ key: "7" })).toBe(2);
  });
});
