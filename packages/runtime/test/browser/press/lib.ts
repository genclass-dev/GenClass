// GenClass for the pages of run.mjs, from the source: with a decider that answers at once and skips a second press
// whenever that is possible (`?d=skip`), or never (`?d=hear`). `?d=off`: without GenClass.
import { createRuntime } from "../../../src/index.js";
import { decide, load } from "../../../src/reflex/index.js";
import { reflexFeatures } from "../../../src/reflex/features.js";
import { SENSES } from "../../../src/reflex/senses.js";
import type { RuntimeImpl } from "../../../src/runtime.js";
import type { SitEnv, SubjectSpec } from "../../../src/situation/env.js";
import { PASSIVE } from "../../../src/situation/questions.js";
import type { Answer, DecisionProvider, EvaluateRequest, LiveTrace } from "../../../src/types.js";

const w = window as unknown as Record<string, unknown>;
const how = new URLSearchParams(location.search).get("d");
const asked: { why: string | null; gap: number; same: string; x: Record<string, number> }[] = [];
w.asked = asked;
/** What it was told of each request. */
const requests: Record<string, number>[] = [];
w.requests = requests;

const pick = (l: string, among: string[]): Answer => ({ type: "choice", choice: l, confidence: 0.97, probabilities: Object.fromEntries(among.map((a) => [a, a === l ? 0.97 : 0.03 / Math.max(1, among.length - 1)])) });

if (how !== "off") {
  const d: DecisionProvider & { senses: boolean } = {
    status: { state: "ready", model: how ?? "" },
    senses: true,
    ready: () => Promise.resolve(),
    evaluate: () => Promise.reject(new Error("asked for words")),
    now: (r: EvaluateRequest, l: LiveTrace) => {
      const offered = Object.keys((r.questions.action as { criteria?: object } | undefined)?.criteria ?? {});
      let act = PASSIVE[r.trigger];
      if (r.trigger === "press") {
        const s = l.spec as Extract<SubjectSpec, { trigger: "press" }>;
        const x = reflexFeatures(l.env as SitEnv, s);
        // (what the network itself would cost)
        if (w.net) decide(x, "mutation", r.questions);
        asked.push({ why: s.can!.skip, gap: Math.round(Math.expm1(x["k.gap"])), same: s.press2.same, x });
        if (how === "skip" && offered.includes("skip")) act = "skip";
      }
      if (r.trigger === "request") requests.push(reflexFeatures(l.env as SitEnv, l.spec as SubjectSpec) as Record<string, number>);
      return { diagnosis: pick(act === "skip" ? "duplicate" : "expected", Object.keys((r.questions.diagnosis as { criteria: object }).criteria)), action: pick(act, offered.length ? offered : [act]) };
    },
  };
  const rt = createRuntime({ decider: d, mode: "guard", report: "silent", observe: { untrustedEvents: /cost|less/.test(how!) } }) as RuntimeImpl;
  rt.useSenses(SENSES);
  w.rt = rt;
  // (GenClass without this sense)
  if (how === "less") (rt as unknown as { second: { off(): void } }).second.off();
  if (how === "cost") void load().then(() => (w.net = true));
}
