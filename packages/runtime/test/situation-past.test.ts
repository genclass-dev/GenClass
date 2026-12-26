// What went wrong while the engine still loaded is judged later as of its moment (src/situation/past.ts). It must read
// the same then as it would have read at once: the same facts, the same text, the same numbers for Reflex. Random
// sessions, each situation read live at its trigger and once more from its moment one to five steps (up to about 6 s)
// later. (A field's last 16 writes are kept with their values: what was overwritten more often since has no value left.)
import { describe, expect, it } from "vitest";
import { Baselines } from "../src/learn/baselines.js";
import { Cadence } from "../src/learn/cadence.js";
import { reflexFeatures } from "../src/reflex/features.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { Moment, SitEnv, SubjectSpec } from "../src/situation/env.js";
import { situationCode as sit } from "../src/situation/index.js";
import type { BuildOptions } from "../src/situation/build.js";
import { setup } from "./helpers.js";

/** A small seeded generator: a session is the same each time. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Inside {
  env: SitEnv;
  moment(s: SubjectSpec): Moment;
  buildOpts(): BuildOptions;
  trigger: RuntimeImpl["trigger"];
}

function read(rt: Inside, env: SitEnv, spec: SubjectSpec): Record<string, unknown> {
  const facts = sit.computeFacts(env, spec);
  const built = sit.buildSituation(env, spec, rt.buildOpts(), facts);
  return JSON.parse(JSON.stringify({ facts, text: sit.stateText(built.situation.state), subject: built.situation.subject, actions: built.actions.map((a) => a.name), numbers: reflexFeatures(env, spec) })) as Record<string, unknown>;
}

async function session(seed: number): Promise<{ kinds: Record<string, number>; salient: number }> {
  const next = random(seed);
  const below = (n: number) => Math.floor(next() * n);
  const s = setup({ mode: "observe", observe: { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: true } });
  const rt = s.rt as unknown as Inside;
  let kept: { spec: SubjectSpec; moment: Moment; live: Record<string, unknown>; due: number }[] = [];
  let step = 0;
  const trigger = rt.trigger.bind(s.rt);
  rt.trigger = (spec, ctl, opts) => {
    if (spec.trigger !== "ask") kept.push({ spec, live: read(rt, rt.env, spec), moment: rt.moment(spec), due: step + 1 + below(5) });
    trigger(spec, ctl, opts);
  };
  const kinds: Record<string, number> = {};
  let salient = 0;
  const check = (all: boolean) => {
    for (const k of kept) {
      if (!all && k.due > step) continue;
      const was = sit.past(rt.env, k.moment, { base: new Baselines(), parts: new Baselines(), cadence: new Cadence() });
      expect(read(rt, was.env, was.spec), `seed ${seed}, ${k.spec.trigger} at ${k.moment.t}, read at ${s.clock.t}`).toEqual(k.live);
      kinds[k.spec.trigger] = (kinds[k.spec.trigger] ?? 0) + 1;
      if ((k.live.facts as { neutral?: boolean }[]).some((f) => !f.neutral)) salient++;
    }
    kept = kept.filter((k) => !all && k.due > step);
  };
  const list = s.rt.atom<{ items: { id: number; name: string }[]; total: number }>("list", { items: [], total: 0 });
  const draft = s.rt.atom("draft", { text: "", saved: 0 });
  const flag = s.rt.atom("busy", false);
  let n = 0;
  for (const path of ["/api/list", "/api/item", "/api/count"])
    s.server.on("GET", path, () => {
      n++;
      const r = next();
      return r < 0.1 ? { error: "network", latency: below(900) } : { status: r < 0.25 ? 500 : 200, body: { items: [{ id: n, name: `n${n}` }], total: n }, latency: 20 + below(1500) };
    });
  s.server.on("POST", "/api/item", () => ({ status: next() < 0.2 ? 503 : 201, body: { id: ++n, name: `made ${n}` }, latency: 50 + below(1200) }));
  s.server.on("PUT", "/api/draft", ({ body }) => ({ body: JSON.parse(String(body)) as unknown, latency: 50 + below(900) }));
  const ignore = () => undefined;
  const load = (path: string, signal?: AbortSignal) =>
    s.fetch(`${path}?q=${below(3)}`, signal ? { signal } : {}).then(async (r) => {
      const b = (await r.json()) as { items: { id: number; name: string }[]; total: number };
      if (r.ok) list.set({ items: b.items, total: b.total });
    }).catch(ignore);
  const steps = [
    () => void load("/api/list"),
    () => {
      const c = new AbortController();
      void load("/api/list", c.signal);
      s.clock.setTimeout(() => c.abort(), below(600));
    },
    () => void Promise.all([load("/api/list"), load("/api/item"), load("/api/count")]),
    () => {
      flag.set(true);
      void s.fetch("/api/item", { method: "POST", body: JSON.stringify({ name: `x${below(2)}` }) }).then(async (r) => {
        const b = (await r.json()) as { id: number; name: string };
        list.set({ ...list.get(), items: [...list.get().items, b] });
        flag.set(false);
      }).catch(ignore);
    },
    () => {
      draft.set({ ...draft.get(), text: `${draft.get().text}${String.fromCharCode(97 + below(26))}` });
      const text = draft.get().text;
      void s.fetch("/api/draft", { method: "PUT", body: JSON.stringify({ text }) }).then(async (r) => draft.set({ text: ((await r.json()) as { text: string }).text, saved: draft.get().saved + 1 })).catch(ignore);
    },
    () => draft.set({ ...draft.get(), text: `typed ${below(4)}` }),
    () => list.set({ items: [], total: 0 }),
  ];
  for (; step < 16; step++) {
    check(false);
    const go = steps[below(steps.length)];
    const how = next();
    // (a word typed fast is one event, which each key press changes)
    if (how < 0.3) for (let i = 0, k = 1 + below(5); i < k; i++, await s.clock.advance(below(200))) s.rt.user({ kind: "type", target: `field "f${below(2)}"`, value: "abcdef".slice(0, i + 1) }, i % 2 ? undefined : go);
    else if (how < 0.8) s.rt.user({ kind: next() < 0.3 ? "input" : "click", target: `button "b${below(4)}"` }, go);
    else go();
    await s.clock.advance(next() < 0.4 ? below(60) : below(1200));
  }
  check(true);
  s.rt.destroy();
  return { kinds, salient };
}

describe("a moment read later reads as it did", () => {
  it("random sessions: the same facts, text and numbers", async () => {
    const all: Record<string, number> = {};
    let salient = 0;
    for (let seed = 1; seed <= 60; seed++) {
      const r = await session(seed);
      for (const [k, v] of Object.entries(r.kinds)) all[k] = (all[k] ?? 0) + v;
      salient += r.salient;
    }
    // (enough of every kind for the comparison to mean something)
    for (const k of ["request", "delivery", "mutation", "failure"]) expect(all[k], k).toBeGreaterThan(20);
    expect(salient).toBeGreaterThan(200);
  }, 120_000);
});
