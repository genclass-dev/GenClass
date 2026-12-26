// CONTRACT §8: in observe, a report about a delivered response waits for what the page does with it. The page wrote
// state from it: reported as decided. It wrote nothing within ANSWER_WAIT_MS of its body: reported at the possible
// tier, with Decision.wroteNothing. Whenever that cannot be told, reported as decided. The app never waits.
import { describe, expect, it, vi } from "vitest";
import { connectAgent } from "../src/agent/index.js";
import { ANSWER_WAIT_MS } from "../src/runtime.js";
import type { Decision, Detection, InitOptions, Report, SinkRecord } from "../src/types.js";
import { ManualDecider, defaultScript, setup } from "./helpers.js";

type Handle = (q: string, items: string[], x: ReturnType<typeof page>) => void;

const stale = defaultScript({ delivery: { diagnosis: "stale", action: "discard" }, mutation: { diagnosis: "stale", action: "discard" } });

/** A search page: "z" teaches what a search writes; "a" (600 ms) arrives after the newer "ab" (100 ms). */
function page(handle: Handle, opts: Partial<InitOptions> & { extraGlobal?: Record<string, unknown> } = {}) {
  const reports: Report[] = [];
  const s = setup({ mode: "observe", script: stale, report: (r) => void (r.kind === "detect" && reports.push(r)), ...opts });
  s.server.on("GET", "/api/search", (r) => ({ body: { items: [`${r.url.searchParams.get("q")}-1`] }, latency: r.url.searchParams.get("q") === "a" ? 600 : 100 }));
  s.server.on("GET", "/api/soon", { body: { ok: true }, latency: 400 });
  s.server.on("GET", "/api/more", { body: { ok: true }, latency: 3000 });
  const st = s.rt.atom("search", { items: [] as string[] });
  const other = s.rt.atom("other", { n: 0 });
  const decided: { d: Decision; tier: string | undefined; at: number }[] = [];
  s.rt.on("decide", (d) => void decided.push({ d, tier: d.detection, at: s.clock.now() }));
  const detected: Detection[] = [];
  s.rt.on("detect", (d) => void detected.push(d));
  const x = { ...s, st, other, reports, decided, detected, arrived: 0 };
  const load = (q: string) =>
    s.rt.user({ kind: "type", target: 'input "Search"', value: q }, () => {
      void (async () => {
        const res = await s.fetch(`/api/search?q=${q}`);
        if (q === "a") x.arrived = s.clock.now();
        const d = (await res.json()) as { items: string[] };
        if (q === "a") handle(q, d.items, x);
        else st.set({ items: d.items });
      })();
    });
  /** Until just after "a" arrived (1900). */
  const run = async () => {
    load("z");
    await s.clock.advance(300);
    load("a");
    await s.clock.advance(20);
    load("ab");
    await s.clock.advance(590);
  };
  return Object.assign(x, { run });
}

/** `fn` as a later step of the code running now (what the page schedules itself is not followed: timers are off here). */
function step(p: ReturnType<typeof page>, fn: () => void): () => void {
  const op = p.rt.internals.ctx.op();
  return () => p.rt.internals.ctx.run(op, fn);
}
/** `fn` under a timer that no action or request set. */
const tick = (p: ReturnType<typeof page>, fn: () => void) => p.rt.internals.ctx.run(p.rt.internals.ops.start("timer", "tick", { t: p.clock.now(), startSeq: 0, instant: true }), fn);

describe("observe: a report about a delivered response waits for what the page does with it (CONTRACT §8)", () => {
  it("the page writes it over the newer data: reported at once, as decided", async () => {
    const x = page((_q, items, p) => p.st.set({ items }));
    await x.run();
    expect(x.st.get().items).toEqual(["a-1"]);
    expect(x.decided.map((e) => e.tier)).toEqual(["likely"]);
    expect(x.decided[0].at - x.arrived).toBeLessThan(5);
    expect(x.decided[0].d.wroteNothing).toBeUndefined();
    expect(x.detected).toHaveLength(1);
    expect(x.reports[0].message).not.toMatch(/wrote nothing|\(possible\)/);
    await x.clock.advance(5000);
    expect(x.decided).toHaveLength(1);
  });

  it("the page ignores it: nothing for a second, then a possible detection that says so; the app is not delayed", async () => {
    const x = page(() => undefined, { detect: "possible" });
    await x.run();
    expect(x.arrived).toBe(1900); // sent at 1300, 600 ms on the network
    expect(x.decided).toEqual([]);
    expect(x.rt.decisions()).toHaveLength(1); // recorded, no tier yet
    expect(x.rt.decisions()[0].detection).toBeUndefined();
    await x.clock.advance(ANSWER_WAIT_MS + 10);
    expect(x.decided.map((e) => [e.tier, e.d.wroteNothing, e.at - x.arrived])).toEqual([["possible", true, ANSWER_WAIT_MS]]);
    expect(x.reports.map((r) => r.message)).toEqual([expect.stringMatching(/ The page wrote nothing from this response\. \(stale, 0\.97\) \(possible\)$/)]);
    expect(x.rt.explain(x.decided[0].d.id)!.message).toBe(x.reports[0].message);
    expect(x.rt.summary()).toMatchObject({ detections: {}, possibleDetections: { stale: 1 } });
    expect(x.st.get().items).toEqual(["ab-1"]);
    expect(x.rt.interventions()).toEqual([]);
  });

  it("by default an ignored one does not reach the detect event or a report function (possible ones never do)", async () => {
    const x = page(() => undefined);
    await x.run();
    await x.clock.advance(2000);
    expect(x.decided.map((e) => e.tier)).toEqual(["possible"]);
    expect([x.detected, x.reports]).toEqual([[], []]);
  });

  it("the page writes after a second request: reported as decided, also when that request takes most of the second", async () => {
    const soon = page((_q, items, p) => void p.fetch("/api/soon").then(() => p.st.set({ items })));
    await soon.run();
    expect(soon.decided).toEqual([]);
    await soon.clock.advance(450);
    expect(soon.decided.map((e) => e.tier)).toEqual(["likely"]);
    // answered 400 ms after "a", written 1,000 ms later: the time is doubled once such a request is answered
    const later = page((_q, items, p) => void p.fetch("/api/soon").then(() => p.clock.setTimeout(step(p, () => p.st.set({ items })), 1000)));
    await later.run();
    await later.clock.advance(1500);
    expect(later.decided.map((e) => [e.tier, e.at - later.arrived])).toEqual([["likely", 1400]]);
    // and it wrote nothing after that one either
    const none = page((_q, _items, p) => void p.fetch("/api/soon"));
    await none.run();
    await none.clock.advance(2500);
    expect(none.decided.map((e) => [e.tier, e.d.wroteNothing, e.at - none.arrived])).toEqual([["possible", true, 2 * ANSWER_WAIT_MS]]);
  });

  it("a request its handler started is still on its way when the time is over: it cannot be told, reported as decided", async () => {
    const x = page((_q, items, p) => void p.fetch("/api/more").then(() => p.st.set({ items })));
    await x.run();
    await x.clock.advance(ANSWER_WAIT_MS + 10);
    expect(x.decided.map((e) => [e.tier, e.d.wroteNothing])).toEqual([["likely", undefined]]);
  });

  it("the page writes the old answer only after it was reported as ignored: that write is decided and reported on its own", async () => {
    const held: { go?: () => void } = {};
    const x = page((_q, items, p) => void (held.go = step(p, () => p.st.set({ items }))));
    await x.run();
    await x.clock.advance(1500);
    expect(x.decided.map((e) => [e.d.trigger, e.tier])).toEqual([["delivery", "possible"]]);
    held.go!();
    await x.clock.advance(50);
    expect(x.st.get().items).toEqual(["a-1"]);
    expect(x.decided.map((e) => [e.d.trigger, e.tier])).toEqual([["delivery", "possible"], ["mutation", "likely"]]);
    expect(x.detected).toHaveLength(1);
  });

  it("a poll started by a timer that writes the same store is no unknown write; a timer's own write is", async () => {
    const poll = page((_q, _items, p) => void p.clock.setTimeout(() => tick(p, () => void p.fetch("/api/soon").then(() => p.st.set({ items: ["fresh"] }))), 100));
    await poll.run();
    await poll.clock.advance(3000);
    expect(poll.st.get().items).toEqual(["fresh"]);
    expect(poll.decided[0]).toMatchObject({ tier: "possible", d: { trigger: "delivery", wroteNothing: true } });
    const queue = page((_q, items, p) => void p.clock.setTimeout(() => tick(p, () => p.st.set({ items })), 100));
    await queue.run();
    await queue.clock.advance(3000);
    expect(queue.decided[0]).toMatchObject({ tier: "likely", d: { trigger: "delivery" } });
  });

  it("a write to its store that nothing known made is not proof that the page ignored it; one to another store is", async () => {
    const own = page(() => undefined);
    await own.run();
    own.st.set({ items: ["a-1"] }); // outside any operation
    await own.clock.advance(1);
    expect(own.decided.map((e) => [e.tier, e.d.wroteNothing])).toEqual([["likely", undefined]]);
    const other = page(() => undefined);
    await other.run();
    other.other.set({ n: 1 });
    other.rt.user({ kind: "click", target: "x" }, () => other.st.set({ items: ["mine"] })); // a user's own write
    await other.clock.advance(ANSWER_WAIT_MS + 10);
    expect(other.decided.map((e) => [e.tier, e.d.wroteNothing])).toEqual([["possible", true]]);
  });

  it("the runtime ends first: reported as decided, before telemetry's last flush", async () => {
    const x = page(() => undefined);
    await x.run();
    let at = -1;
    x.rt.addTeardown(() => (at = x.decided.length));
    x.rt.destroy();
    expect(at).toBe(1);
    expect(x.decided.map((e) => [e.tier, e.d.wroteNothing])).toEqual([["likely", undefined]]);
    await x.clock.advance(3000);
    expect(x.decided).toHaveLength(1);
  });

  it("the page is left or hidden first: reported as decided, and counted in the summary sent then", async () => {
    for (const how of ["pagehide", "visibilitychange"]) {
      const on = new Map<string, () => void>();
      const document = { visibilityState: "visible", addEventListener: (t: string, f: () => void) => void on.set(t, f), removeEventListener: () => undefined };
      const sent: SinkRecord[] = [];
      const x = page(() => undefined, {
        sinks: [{ send: (r) => void sent.push(...[r].flat()) }],
        extraGlobal: { document, addEventListener: (t: string, f: () => void) => void on.set(t, f), removeEventListener: () => undefined },
      });
      await x.run();
      document.visibilityState = "hidden";
      on.get(how)!();
      expect(x.decided.map((e) => [e.tier, e.d.wroteNothing]), how).toEqual([["likely", undefined]]);
      await x.clock.flush();
      expect(sent.filter((r) => r.kind === "summary").map((r) => r.summary?.detections), how).toEqual([{ stale: 1 }]);
    }
  });

  it("nothing waits when the tab was hidden before the model answered: its timers are throttled there", async () => {
    const document = { visibilityState: "visible", addEventListener: () => undefined, removeEventListener: () => undefined };
    const decider = new ManualDecider();
    const x = page(() => undefined, { decider, extraGlobal: { document } } as never);
    await x.run();
    expect(decider.pending).toHaveLength(1);
    document.visibilityState = "hidden";
    decider.answer(stale);
    await x.clock.advance(1);
    expect(x.decided.map((e) => [e.tier, e.d.wroteNothing])).toEqual([["likely", undefined]]);
  });

  it("a request whose writes are not known yet: nothing says what to look for, so nothing waits", async () => {
    const x = page(() => undefined, { triage: "always" });
    x.server.on("GET", "/api/first", { body: { v: 1 }, latency: 10 });
    void x.fetch("/api/first");
    await x.clock.advance(150);
    expect(x.decided.filter((e) => e.d.trigger === "delivery").map((e) => [e.tier, e.d.wroteNothing])).toEqual([["likely", undefined]]);
  });

  it('detect: "likely" and policy.thresholds.report turn the wait off, detect: "possible" keeps it with a threshold', async () => {
    const at = async (o: Partial<InitOptions>) => {
      const x = page(() => undefined, o);
      await x.run();
      const now = x.decided.map((e) => e.tier);
      await x.clock.advance(2000);
      return [now, x.decided.map((e) => e.tier)];
    };
    const thresholds = { report: 0.9 };
    expect(await at({ detect: "likely" })).toEqual([["likely"], ["likely"]]);
    expect(await at({ policy: { thresholds } })).toEqual([["likely"], ["likely"]]);
    expect(await at({ policy: { thresholds }, detect: "possible" })).toEqual([[], ["possible"]]);
  });

  it("a write in observe, and a guard decision that does not act, are reported at once", async () => {
    const w = page(() => undefined, { triage: "always", detect: "possible" });
    void w.rt.op("w", () => w.other.set({ n: 1 }));
    await w.clock.advance(50);
    expect(w.decided.map((e) => [e.d.trigger, e.tier])).toEqual([["mutation", "likely"]]);
    const g = page(() => undefined, { mode: "guard", detect: "possible", policy: { deny: ["discard"] } });
    await g.run();
    await g.clock.advance(300);
    expect(g.decided.map((e) => [e.d.trigger, e.tier, e.d.ran])).toEqual([["delivery", "likely", "deliver"]]);
    expect(g.decided[0].at - g.arrived).toBeLessThan(100);
  });

  it("a page whose console throws: the app never sees it, and destroy() still ends the runtime", async () => {
    const x = page(() => undefined, { report: "console" });
    await x.run();
    const spies = (["groupCollapsed", "log", "warn", "info", "debug"] as const).map((m) =>
      vi.spyOn(console, m).mockImplementation(() => {
        throw new Error("console blocked");
      }),
    );
    try {
      expect(() => x.rt.destroy()).not.toThrow();
      expect(spies.some((y) => y.mock.calls.length > 0)).toBe(true);
    } finally {
      for (const y of spies) y.mockRestore();
    }
    expect(x.rt.destroyed).toBe(true);
  });

  it("an onAnswer handler that ends the runtime: nothing is reported later", async () => {
    const x = page(() => undefined);
    x.rt.question({ id: "q", on: ["delivery"], question: { type: "binary", question: "?" } as never, always: true, onAnswer: () => x.rt.destroy() });
    await x.run();
    const n = x.decided.length;
    await x.clock.advance(3000);
    expect(x.decided).toHaveLength(n);
    expect(x.decided.every((e) => e.at < 2000)).toBe(true);
  });

  it("the agent link counts a waiting report as part of the run: whenSettled() comes after it", async () => {
    const posts: string[] = [];
    const x = page(() => undefined);
    const plain = x.g.fetch as typeof fetch;
    x.g.fetch = ((u: string, i?: RequestInit) => (String(u).includes("47357") ? (posts.push(String(i?.body ?? "")), Promise.resolve(new Response("{}"))) : plain(u, i))) as typeof fetch;
    x.g.location = { pathname: "/", hostname: "localhost", href: "http://localhost/" };
    const c = connectAgent(x.rt, { schedule: "natural", settleMs: 100 });
    await x.run();
    let at = 0;
    void c.whenSettled(10_000).then(() => (at = x.clock.now()));
    await x.clock.advance(5000);
    expect(x.decided.map((e) => e.tier)).toEqual(["possible"]);
    expect(at).toBeGreaterThanOrEqual(x.decided[0].at);
    c.disconnect?.();
  });

  it("the same inputs give the same decisions, times and text (rule 5)", async () => {
    const once = async () => {
      const x = page(() => undefined, { detect: "possible" });
      await x.run();
      await x.clock.advance(3000);
      return JSON.stringify([x.decided, x.reports.map((r) => r.message), x.rt.explain("d1")!.situationText]);
    };
    expect(await once()).toBe(await once());
  });
});
