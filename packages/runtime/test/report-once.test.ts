// A request that keeps being sent without end is one bug: it is told once a minute for its address, not once a round.
import { expect, it } from "vitest";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { choice, setup } from "./helpers.js";

/** Calls every request `name`, and leaves it alone. */
const says = (name: string) => (req: EvaluateRequest): Record<string, Answer> => {
  const out: Record<string, Answer> = {};
  for (const [k, q] of Object.entries(req.questions)) if (q.type === "choice") out[k] = choice(k === "diagnosis" ? name : Object.keys(q.criteria)[0], Object.keys(q.criteria), 0.99);
  return out;
};
const told = async (name: string, urls: (i: number) => string, rounds: number, ms: number) => {
  const s = setup({ mode: "observe", triage: "always", script: says(name), policy: { thresholds: { report: 0.5 } } } as never);
  const out: string[] = [];
  s.rt.on("detect", (d) => d.trigger === "request" && out.push(d.diagnosis));
  for (let i = 0; i < rounds; i++) {
    void s.fetch(urls(i)).catch(() => undefined);
    await s.clock.advance(ms);
  }
  s.rt.destroy();
  return out.length;
};

it("a loop is told once a minute", async () => {
  expect(await told("overload", () => "/api/cottages", 20, 600)).toBe(1);
  expect(await told("overload", () => "/api/cottages", 13, 10_000)).toBe(3);
});
it("two addresses are two findings, and other names are told each time", async () => {
  expect(await told("overload", (i) => (i % 2 ? "/api/cottages" : "/api/prices"), 20, 600)).toBe(2);
  expect(await told("duplicate", () => "/api/cottages", 5, 600)).toBeGreaterThan(1);
});
