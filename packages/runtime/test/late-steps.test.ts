// A late answer in a correct app: its rows are out of date, and the app itself leaves them out; what the app does with
// the answer besides is a step of its own (a count, a sum, a history, the drawer or the row it was about), and stays,
// whatever the model says. The apps are those of test/browser/harm/cases/whole-redux.mjs; here the model always says that
// the answer is stale and that its writes are to be dropped.
import { describe, expect, it } from "vitest";
import { defaultScript, setup } from "./helpers.js";

type State = Record<string, unknown> & { hits: string[]; last: number };
const ROWS: Record<string, string[]> = { "": ["offer", "oil bill", "holiday", "old photos"], o: ["offer", "oil bill", "holiday", "old photos"], oi: ["oil bill"], oil: ["oil bill"] };

/** "o", "oi" and "oil" are typed, "o" is answered last; `step` is what the app does with every answer besides showing it. */
async function typed(init: Record<string, unknown>, step: (p: State, q: string, d: { cost: number; hits: string[] }) => Record<string, unknown>, o: { guarded?: boolean; go?: (p: State) => Record<string, unknown>; words?: string[]; mode?: "observe" } = {}) {
  const told: string[] = [];
  const s = setup({ mode: o.mode ?? "heal", report: (r) => void told.push(`${r.decision?.trigger} ${r.message}`), script: defaultScript({ delivery: { diagnosis: "stale", action: "discard" }, mutation: { diagnosis: "stale", action: "discard" } }) });
  s.server.on("GET", "/api/find", ({ url }) => { const q = url.searchParams.get("q")!; return { body: { cost: 3 + q.length, hits: ROWS[q] }, latency: q === "o" ? 600 : 60 }; });
  const st = s.rt.atom("find", { hits: [], last: 0, ...init } as State);
  let n = 0;
  const ask = (q: string) =>
    s.rt.user({ kind: "type", target: 'input "Search"', value: q }, () => {
      const me = ++n;
      st.set((p) => ({ ...p, last: me, ...o.go?.(p) }));
      void s.fetch(`/api/find?q=${q}`).then((r) => r.json()).then((d: { cost: number; hits: string[] }) => st.set((p) => ({ ...p, ...step(p, q, d), ...(o.guarded === false || me === p.last ? { hits: d.hits } : {}) })));
    });
  ask("");
  await s.clock.advance(1000);
  for (const q of o.words ?? ["o", "oi", "oil"]) {
    ask(q);
    await s.clock.advance(90);
  }
  await s.clock.advance(4000);
  return { s, told, st: st.get(), did: s.rt.interventions().filter((r) => r.ok).map((r) => r.action) };
}

describe("a late answer in a correct search: the steps the app takes with it stay", () => {
  it("a history beside a count of what is under way: Searching ends", async () => {
    const { st } = await typed({ recent: [], busy: 0 }, (p, q) => ({ busy: (p.busy as number) - 1, recent: q ? [q, ...(p.recent as string[])] : p.recent }), { go: (p) => ({ busy: (p.busy as number) + 1 }) });
    expect(st).toMatchObject({ busy: 0, recent: ["o", "oil", "oi"], hits: ["oil bill"] });
  });
  it("a sum of what every answer cost", async () => {
    const { st } = await typed({ spent: 0 }, (p, _q, d) => ({ spent: (p.spent as number) + d.cost }));
    expect(st.spent).toBe(3 + 4 + 5 + 6);
  });
  it("the same sum, which the answers say in cents", async () => {
    const { st } = await typed({ spent: 0 }, (p, _q, d) => ({ spent: (p.spent as number) + d.cost / 10 }));
    expect(st.spent).toBeCloseTo(1.8);
  });
  it("a count of the answers, of which there were two before", async () => {
    const { st } = await typed({ answers: 0 }, (p) => ({ answers: (p.answers as number) + 1 }), { words: ["o", "oi"] });
    expect(st.answers).toBe(3);
  });
  it("a count of the rows seen so far", async () => {
    const { st } = await typed({ seen: 0 }, (p, _q, d) => ({ seen: (p.seen as number) + d.hits.length }));
    expect(st.seen).toBe(4 + 1 + 1 + 4);
  });
  it("the last three words, the oldest falls off", async () => {
    const { st } = await typed({ recent: ["c", "b", "a"] }, (p, q) => ({ recent: q ? [q, ...(p.recent as string[])].slice(0, 3) : p.recent }));
    expect(st.recent).toEqual(["o", "oil", "oi"]);
  });
  it("a drawer for each word", async () => {
    const { st } = await typed({ drawers: ["", "o", "oi", "oil"].map((q) => ({ q, n: null })) }, (p, q, d) => ({ drawers: (p.drawers as { q: string }[]).map((x) => (x.q === q ? { q, n: d.hits.length } : x)) }));
    expect(st.drawers).toEqual([{ q: "", n: 4 }, { q: "o", n: 4 }, { q: "oi", n: 1 }, { q: "oil", n: 1 }]);
  });
  it("a table of which rows came with which word, deeper than GenClass looks (RTK Query's tags)", async () => {
    type Tags = Record<string, string[]>;
    const { st } = await typed({ api: { provided: { tags: { Mail: {} } } } }, (p, q, d) => {
      const old = (p.api as { provided: { tags: { Mail: Tags } } }).provided.tags.Mail;
      const Mail: Tags = { ...old };
      for (const h of d.hits) Mail[h] = [...(Mail[h] ?? []), `find(${q})`];
      return { api: { provided: { tags: { Mail } } } };
    });
    const { Mail } = (st.api as { provided: { tags: { Mail: Tags } } }).provided.tags;
    expect(Mail["oil bill"]).toEqual(["find()", "find(oi)", "find(oil)", "find(o)"]);
    expect(Mail.offer).toEqual(["find()", "find(o)"]);
  });
});

describe("a list for each address, and a count of what is under way", () => {
  const LISTS: Record<string, number[]> = { family: [1, 2], friends: [2, 3, 4], work: [1, 4, 5] };
  async function lists(mode: "heal" | "observe", open?: Record<string, number>) {
    const [stale, fine] = [defaultScript({ delivery: { diagnosis: "stale", action: "discard" }, mutation: { diagnosis: "stale", action: "discard" } }), defaultScript()];
    const late: string[] = []; // what is asked about the answer that comes last
    const s = setup({ mode, script: (r) => (/lists\/friends \(#\d+\), started/.test(JSON.stringify(r.state)) ? (late.push(r.trigger), stale(r)) : fine(r)) });
    for (const l of Object.keys(LISTS)) s.server.on("GET", `/api/lists/${l}`, { body: { ids: LISTS[l], open: open?.[l] }, latency: l === "friends" ? 600 : 60 });
    const st = s.rt.atom("people", { ids: [] as number[], open: 0, lists: {} as Record<string, number[]> });
    for (const [l, ms] of [["family", 500], ["friends", 200], ["work", 4000]] as const) {
      s.rt.user({ kind: "click", target: l }, () => {
        if (!open) st.set((p) => ({ ...p, open: p.open + 1 }));
        void s.fetch(`/api/lists/${l}`).then((r) => r.json()).then((d: { ids: number[]; open?: number }) => st.set((p) => ({ open: d.open ?? p.open - 1, lists: { ...p.lists, [l]: d.ids }, ids: [...new Set([...p.ids, ...d.ids])] })));
      });
      await s.clock.advance(ms);
    }
    return { late, st: st.get() };
  }
  it("Loading ends, although this address answers for the first time", async () => {
    expect((await lists("heal")).st).toEqual({ ids: [1, 2, 4, 5, 3], open: 0, lists: LISTS });
  });
  it("and it is no stale write", async () => {
    expect((await lists("observe")).late).not.toContain("mutation");
  });
  it("a number that goes down with every answer, and that nothing put up for this one, is data", async () => {
    expect((await lists("observe", { family: 3, work: 2, friends: 1 })).late).toContain("mutation");
  });
});

describe("what is told of a correct search", () => {
  const history = (p: State, q: string) => ({ recent: q ? [q, ...(p.recent as string[])] : p.recent });
  it("nothing was prevented when the app itself passed over the late answer", async () => {
    for (const step of [() => ({}), history]) {
      const { s, st, told } = await typed({ recent: [] }, step);
      expect(st.hits).toEqual(["oil bill"]);
      expect(s.decider.calls.map((c) => c.trigger)).toContain("delivery"); // (it was asked, and said: drop it)
      expect(told).toEqual([]);
      expect(s.rt.interventions()).toEqual([]);
      expect(s.rt.summary().interventions).toEqual({});
    }
  });
  it("what was dropped is told when it was, by its own name", async () => {
    const { s, told } = await typed({ recent: [] }, history, { guarded: false });
    expect(told).toHaveLength(1);
    expect(told[0]).toContain("dropped the state changes it makes over newer data (find.hits).");
    expect(s.rt.interventions().map((a) => a.dropped)).toEqual([["find.hits"]]);
    expect(s.rt.summary().interventions).toEqual({ discard: 1 });
  });
  it("in observe the write that adds a word to the history is no stale write", async () => {
    const { s, told } = await typed({ recent: [] }, history, { mode: "observe" });
    expect(s.decider.calls.filter((c) => c.trigger === "mutation")).toEqual([]);
    expect(told.filter((t) => t.startsWith("mutation"))).toEqual([]);
    // (one that puts the late rows over the newer ones is)
    const bad = await typed({ recent: [] }, history, { mode: "observe", guarded: false });
    expect(bad.told.filter((t) => /stale/.test(t)).length).toBeGreaterThan(0);
  });
});

describe("a late answer in a search that shows whatever arrives: its data is still dropped", () => {
  it.each([
    ["the rows", {}, () => ({}), {}],
    ["the rows and their number", { total: 0 }, (_p: State, _q: string, d: { hits: string[] }) => ({ total: d.hits.length }), { total: 1 }],
    ["the rows and the word they belong to", { shown: "" }, (_p: State, q: string) => ({ shown: q }), { shown: "oil" }],
    ["the rows and what this answer cost", { cost: 0 }, (_p: State, _q: string, d: { cost: number }) => ({ cost: d.cost }), { cost: 6 }],
    ["the rows as a list of its own", { list: [] }, (_p: State, _q: string, d: { hits: string[] }) => ({ list: d.hits.map((x) => ({ text: x })) }), { list: [{ text: "oil bill" }] }],
  ] as [string, Record<string, unknown>, Parameters<typeof typed>[1], Record<string, unknown>][])("%s", async (_n, init, step, end) => {
    const { st, did } = await typed(init, step, { guarded: false });
    expect(st).toMatchObject({ hits: ["oil bill"], ...end });
    expect(did).toContain("discard");
  });
});
