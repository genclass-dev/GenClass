// Turning GenClass off ends what it holds at once: an answer or a message that a `defer` keeps back, and a request that
// waits for the text model. (A failed write: test/reflex-writes.test.ts; a press: test/reflex-one-press.test.ts.)
import { describe, expect, it } from "vitest";
import { SENSES } from "../src/reflex/senses.js";
import { defaultScript, ManualDecider, setup, type Setup } from "./helpers.js";

class FakeWS extends EventTarget {
  static last: FakeWS;
  constructor(public url: string) {
    super();
    FakeWS.last = this;
  }
  send() {}
  emit(data: unknown) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data) }));
  }
}
const OFF: Record<string, (s: Setup, flag: (on: boolean) => void) => void> = {
  "pause()": (s) => s.rt.pause(),
  observe: (s) => s.rt.setMode("observe"),
  "enabled: false": (_s, f) => f(false),
  "disable()": (s) => s.rt.disable(),
  "destroy()": (s) => s.rt.destroy(),
};

async function held(what: "message" | "answer to a GET" | "answer to a POST", senses: boolean, off?: (s: Setup, flag: (on: boolean) => void) => void) {
  let flag: (on: boolean) => void = () => undefined;
  const s = setup({
    mode: "heal",
    script: defaultScript({ delivery: { diagnosis: "stale", action: "defer" } }),
    enabled: { get: () => true, subscribe: (f) => ((flag = f), () => undefined) },
    observe: { fetch: true, websocket: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, timers: false },
    extraGlobal: { WebSocket: FakeWS },
  });
  if (senses) {
    Object.assign(s.decider, { senses: true, now: (r: never) => s.decider.script(r) });
    s.rt.useSenses(SENSES);
  }
  s.server.on("PATCH", "/api/cards/c1", ({ n }) => ({ body: { rev: n }, latency: n === 1 ? 10 : 5000 }));
  const reply = ({ n }: { n: number }) => ({ body: n === 1 ? { card: "c2", col: "doing" } : { card: "c1", col: "todo" }, latency: 100 });
  s.server.on("GET", "/api/cards", reply);
  s.server.on("POST", "/api/cards", reply);
  const b = s.rt.atom("board", { cards: { c1: "todo", c2: "todo" } as Record<string, string>, rev: 0 });
  const seen: number[] = [];
  const take = (m: { card: string; col: string }) => (seen.push(s.clock.t), b.set((v) => ({ ...v, cards: { ...v.cards, [m.card]: m.col } })));
  const save = (col: string) => {
    b.set((v) => ({ ...v, cards: { ...v.cards, c1: col } }));
    void s.fetch("/api/cards/c1", { method: "PATCH", body: JSON.stringify({ col }) }).then(async (r) => b.set({ ...b.get(), rev: ((await r.json()) as { rev: number }).rev }));
  };
  s.rt.user({ kind: "click", target: "Move" }, () => save("todo")); // learn that a save writes the board, too
  await s.clock.advance(100);
  new (s.g.WebSocket as typeof FakeWS)("ws://app.test/live");
  FakeWS.last.addEventListener("message", (e) => take(JSON.parse((e as MessageEvent).data as string) as never));
  const get = (method: string) => void s.fetch("/api/cards", { method }).then(async (r) => take((await r.json()) as never));
  let k = 0;
  const bring = () => (what === "message" ? FakeWS.last.emit(k++ ? { card: "c1", col: "todo" } : { card: "c2", col: "doing" }) : get(what === "answer to a GET" ? "GET" : "POST"));
  bring(); // learn what it writes
  await s.clock.advance(200);
  if (what !== "message") bring();
  await s.clock.advance(20);
  s.rt.user({ kind: "click", target: "Move" }, () => save("done"));
  await s.clock.advance(20);
  if (what === "message") bring();
  await s.clock.advance(80); // it is here now, and kept back
  const n = seen.length;
  const t = s.clock.t;
  off?.(s, (x) => flag(x));
  await s.clock.advance(0);
  await s.clock.advance(3000);
  return { heldBefore: n === 1, after: seen.length > 1 ? seen[1] - t : null };
}

describe.each([true, false])("what a defer keeps back, senses: %s", (senses) => {
  it.each(["message", "answer to a GET", "answer to a POST"] as const)("%s", async (what) => {
    const plain = await held(what, senses);
    expect(plain.heldBefore).toBe(true);
    expect(plain.after).toBeGreaterThan(0);
    for (const [how, off] of Object.entries(OFF)) expect([how, (await held(what, senses, off)).after]).toEqual([how, 0]);
  });
});

describe("a request that waits for the text model's answer", () => {
  it.each(Object.keys(OFF))("%s", async (how) => {
    let flag: (on: boolean) => void = () => undefined;
    const s = setup({ decider: new ManualDecider(), triage: "always", enabled: { get: () => true, subscribe: (f) => ((flag = f), () => undefined) } });
    s.server.on("GET", "/api/a", { body: {}, latency: 10 });
    void s.fetch("/api/a");
    await s.clock.advance(50);
    expect(s.server.log).toHaveLength(0); // held
    OFF[how](s, (x) => flag(x));
    await s.clock.advance(0);
    expect(s.server.log).toHaveLength(1);
    await s.clock.advance(3000);
    expect(s.server.log).toHaveLength(1);
  });
});
