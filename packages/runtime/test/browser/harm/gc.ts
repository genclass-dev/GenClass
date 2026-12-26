// GenClass on a page of the lab: the real network, but whatever a sense of the Reflex chunk offers is taken (TAKE). That
// is the ceiling for harm: what the code calls safe is done every time. window.__model: the network alone decides.
import { createRuntime } from "../../../src/index";
import { decide, load, reflexFeatures, SENSES } from "../../../src/reflex/index";

const w = window as any;
const TAKE: Record<string, string[]> = w.__model ? {} : w.__take ?? {
  failure: ["retry"],
  delivery: ["discard", "again"],
  inconsistency: ["resync"],
  stall: ["hedge"],
};
const asked: unknown[] = (w.__asked = []);
let subs: ((s: unknown) => void)[] = [];
const decider: any = {
  status: { state: "loading" },
  senses: true,
  ready: () => p,
  onStatus: (f: any) => (subs.push(f), () => (subs = subs.filter((x) => x !== f))),
  read: (x: any) => reflexFeatures(x.env, x.spec),
  evaluate: () => Promise.reject(new Error("words are for the text model")),
};
const p = load().then((i) => {
  decider.now = (r: any, x: any) => {
    const f = x.seen ?? decider.read(x);
    const a = decide(f, r.trigger, r.questions);
    const c = Object.keys(r.questions.action?.criteria ?? {});
    // what only the senses offer, and nothing else: conflicts in visible state are the business of the round before
    const mine = r.trigger !== "delivery" || Object.keys(f).some((k) => k.startsWith("u.") || k.startsWith("y."));
    const want = mine ? TAKE[r.trigger]?.find((k) => c.includes(k)) : undefined;
    asked.push({ t: Math.round(performance.now()), trigger: r.trigger, offered: c, took: want ?? (a.action as any)?.choice, no: (rt as any).lastBuilt?.[r.trigger]?.situation?.notOffered });
    // (a decision counts only with a name for what is wrong; which one makes no difference to what is done)
    const names = Object.keys((r.questions.diagnosis as any)?.criteria ?? {}).filter((k) => k !== "expected");
    if (want && names.length) a.diagnosis = { type: "choice", choice: names[0], confidence: 0.97, probabilities: { [names[0]]: 0.97, expected: 0.03 } } as any;
    if (want) a.action = { type: "choice", choice: want, confidence: 0.97, probabilities: Object.fromEntries(c.map((k) => [k, k === want ? 1 - 4e-5 : 4e-5 / Math.max(1, c.length - 1)])) } as any;
    return a;
  };
  // The weights of 1.0.0 were made before these actions and keep them shut (a margin of 99): open for what is taken here.
  const { profiles: _, ...open } = i.gate as any;
  open.heal = { ...open.heal, byTrigger: { ...open.heal.byTrigger, delivery: 30 } };
  const gate = w.__model ? i.gate : open;
  decider.status = { state: "ready", model: "GenClass Reflex", gate };
  subs.forEach((f) => f(decider.status));
});
// (--model: the network decides in every case)
const rt = createRuntime({ mode: "heal", report: "silent", telemetry: false, visual: false, decider, ...(w.__gcOptions ?? {}), ...(w.__model ? { decider } : {}) } as any);
(rt as any).useSenses(SENSES);
w.__rt = rt;
w.__ready = p;
