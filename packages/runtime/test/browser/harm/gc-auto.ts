// GenClass as most people install it: the one line, first in the app's entry (test/browser/harm/lab.mjs, `auto`), from
// dist/. The engine comes when it comes: the app runs already. window.__model: the network alone decides; without it
// whatever only the senses offer is taken every time, as in gc.ts.
import rt from "../../../dist/auto.js";

const w = window as any;
w.__rt = rt;
w.__asked = [];
const d = (rt as any).decider;
w.__ready = Promise.resolve(rt.ready).then(() => (w.__engine = Math.round(performance.now()))).catch(() => undefined);
if (d && !w.__model) {
  const TAKE: Record<string, string[]> = w.__take ?? { failure: ["retry"], delivery: ["discard", "again"], inconsistency: ["resync"], stall: ["hedge"] };
  let now: any;
  Object.defineProperty(d, "now", {
    get: () => now,
    set(f) {
      now = (r: any, x: any) => {
        const seen = x.seen ?? d.read(x);
        const a = f(r, { ...x, seen });
        if (!a) return a;
        const c = Object.keys(r.questions.action?.criteria ?? {});
        const mine = r.trigger !== "delivery" || Object.keys(seen).some((k) => k.startsWith("u.") || k.startsWith("y."));
        const want = mine ? TAKE[r.trigger]?.find((k) => c.includes(k)) : undefined;
        w.__asked.push({ t: Math.round(performance.now()), trigger: r.trigger, offered: c, took: want ?? a.action?.choice });
        const names = Object.keys(r.questions.diagnosis?.criteria ?? {}).filter((k) => k !== "expected");
        if (want && names.length) a.diagnosis = { type: "choice", choice: names[0], confidence: 0.97, probabilities: { [names[0]]: 0.97, expected: 0.03 } };
        if (want) a.action = { type: "choice", choice: want, confidence: 0.97, probabilities: Object.fromEntries(c.map((k) => [k, k === want ? 1 - 4e-5 : 4e-5 / Math.max(1, c.length - 1)])) };
        return a;
      };
    },
  });
  const status = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(d), "status")!.get!;
  Object.defineProperty(d, "status", {
    get() {
      const s = status.call(d);
      if (!s.gate) return s;
      const { profiles: _, ...open } = s.gate;
      return { ...s, gate: { ...open, heal: { ...open.heal, byTrigger: { ...open.heal.byTrigger, delivery: 30 } } } };
    },
  });
}
