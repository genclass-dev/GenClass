// CONTRACT §8 with Reflex. It decides in the same task, so before the page has done anything with an answer, and by itself
// names an old answer only once the page was seen to show it (its report gate for that is 1, `reportFlip` after a flip). And
// what is seen on the page (src/reflex/late.ts) counts for any model's report that waits: a page that shows an old answer in
// place of the newer one used it, whether GenClass can see its state or not.
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { ReflexProvider } from "../src/reflex/start.js";
import { ANSWER_WAIT_MS, type RuntimeImpl } from "../src/runtime.js";
import type { Decision } from "../src/types.js";
import { Late } from "../src/reflex/index.js";
import { FakeClock, FakeServer, ScriptedDecider, defaultScript, makeGlobal } from "./helpers.js";

const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: true };
let live: RuntimeImpl | undefined;
afterEach(() => live?.destroy());

type Search = { q: string; items: string[] };
/** What the page does with an answer: `newest` is what the visitor typed last. */
type Show = (d: Search, x: { set(items: string[]): void; page: { textContent: string }; newest: string }) => void;

/** What the scripted model says of each old answer, at once and as a likely finding. */
const says = () => new ScriptedDecider(defaultScript({ delivery: { diagnosis: "stale", action: "discard" } }));

/** A search field, typed into five times; the last time the older answer comes last. The real network, or `decider`. */
async function visit(show: Show, o: { decider?: ScriptedDecider; mode?: string } = {}) {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const page = { textContent: "" };
  const g = makeGlobal(server, { document: { title: "", visibilityState: "visible", hidden: false, body: page } });
  const provider = new ReflexProvider(() => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }));
  const rt = (live = createRuntime({ clock, global: g, decider: provider, mode: "observe", report: "silent", telemetry: false, observe: OBSERVE, ...o } as never) as RuntimeImpl);
  provider.rt = rt;
  if (o.decider) rt.useLate(Late); // (what looks at the page comes with the network)
  await rt.ready;
  const st = rt.atom("search", { items: [] as string[] });
  const told: { d: Decision; tier: string | undefined; at: number }[] = [];
  rt.on("decide", (d) => void (d.trigger === "delivery" && d.detection && told.push({ d, tier: d.detection, at: clock.now() })));
  const latency: Record<string, number> = { Lima: 400 };
  server.on("GET", "/api/search", ({ url }) => {
    const q = url.searchParams.get("q")!;
    return { body: { q, items: [`${q} Street`, `${q} Avenue`] }, latency: latency[q] ?? 80 };
  });
  let newest = "";
  let old = 0;
  const type = (q: string) =>
    rt.user({ kind: "type", target: 'input "Search"', value: q }, () => {
      newest = q;
      void (async () => {
        const d = (await (await (g.fetch as typeof fetch)(`/api/search?q=${q}`)).json()) as Search;
        if (q === "Lima") old = clock.now();
        show(d, { set: (items) => st.set({ items }), page, newest });
      })();
    });
  for (const q of ["Oslo", "Rome", "Bern"]) {
    type(q);
    await clock.advance(500);
  }
  type("Lima");
  await clock.advance(60);
  type("Lyon");
  await clock.advance(3000);
  return { told: told.map((t) => [t.tier, t.d.wroteNothing, t.at - old]), rt, page, st };
}

const text = (d: Search) => d.items.join(" ");
/** The page draws its state. */
const all: Show = (d, x) => (x.set(d.items), void (x.page.textContent = text(d)));
const guarded: Show = (d, x) => void (d.q === x.newest && all(d, x));
/** Its state is right, but every answer is written into the page. */
const html: Show = (d, x) => (d.q === x.newest && x.set(d.items), void (x.page.textContent = text(d)));

describe("observe, Reflex: an old answer is named once the page shows it", () => {
  it.each([["over its newer state", all], ["though its state is guarded", html], ["and no state can be seen", (d: Search, x: Parameters<Show>[1]) => void (x.page.textContent = text(d))]] as [string, Show][])("%s: likely, as soon as it is there", async (_name, show) => {
    const x = await visit(show);
    expect(x.page.textContent).toBe("Lima Street Lima Avenue");
    expect(x.told).toEqual([["likely", undefined, 120]]);
  });

  it("a page that leaves it out: asked about, not reported", async () => {
    const x = await visit(guarded);
    expect(x.page.textContent).toBe("Lyon Street Lyon Avenue");
    expect(x.rt.decisions().some((d) => d.trigger === "delivery" && d.diagnosis === "stale")).toBe(true);
    expect(x.told).toEqual([]);
  });

  it.each(["guard", "heal"])("%s: nothing waits", async (mode) => {
    const x = await visit(all, { mode });
    expect(x.rt.decisions().some((d) => d.trigger === "delivery")).toBe(true);
    expect((x.rt as unknown as { answers: Set<unknown> }).answers.size).toBe(0);
    expect(x.rt.decisions().filter((d) => d.wroteNothing)).toEqual([]);
  });
});

describe("observe, a model that names it at once: the wait knows what the page shows", () => {
  it("left out: a possible one, a second later", async () => {
    expect((await visit(guarded, { decider: says() })).told).toEqual([["possible", true, ANSWER_WAIT_MS]]);
  });

  it("the state is guarded, but the page shows it: told when it shows, and never called ignored", async () => {
    const x = await visit(html, { decider: says() });
    expect(x.st.get().items[0]).toBe("Lyon Street");
    // asked twice, as ever: when the answer came, and when the page had changed
    expect(x.told).toEqual([["likely", undefined, 120], ["likely", undefined, ANSWER_WAIT_MS]]);
  });
});
