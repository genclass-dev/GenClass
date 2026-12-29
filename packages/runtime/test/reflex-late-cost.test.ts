// What looking at the page costs (src/reflex/late.ts page, worth): on the real runtime with a page whose text takes time
// to read. The injected clock moves on during a read, as performance.now() does.
import { describe, expect, it } from "vitest";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { Late, pageText } from "../src/reflex/index.js";
import { fnv1a } from "../src/util.js";
import { choice, setup } from "./helpers.js";

/** A page that takes `ms` to read, and a model that takes every repair it is offered. */
function slow(ms: number, mode: "observe" | "guard" = "observe") {
  const page = { ms, text: "", reads: 0 };
  const body = {
    get textContent() {
      page.reads++;
      s.clock.t += page.ms;
      return page.text;
    },
  };
  const script = (r: EvaluateRequest): Record<string, Answer> => {
    const keys = (q: string) => Object.keys((r.questions[q] as { criteria: Record<string, string> } | undefined)?.criteria ?? {});
    const offered = keys("action");
    return { diagnosis: choice("stale", keys("diagnosis")), ...(offered.length ? { action: choice(offered.includes("discard") ? "discard" : offered[0], offered) } : {}) };
  };
  const s = setup({ script, mode, policy: { holdBudgetMs: 800 }, extraGlobal: { document: { title: "", visibilityState: "visible", hidden: false, body } } });
  s.rt.useLate(Late);
  const late = (s.rt as unknown as { late: Late }).late;
  const swapped = () => s.rt.interventions().filter((r) => r.action === "discard" && r.ok).length;
  return { ...s, page, late, swapped };
}
type Slow = ReturnType<typeof slow>;

const items = (q: string) => [`${q} Street`, `${q} Avenue`];
/** The plain typeahead: whatever arrives is shown. */
function typeahead(s: Slow, lat: Record<string, number>) {
  s.server.on("GET", "/api/search", ({ url }) => ({ body: items(url.searchParams.get("q")!), latency: lat[url.searchParams.get("q")!] ?? 80 }));
  return (q: string) => s.rt.user({ kind: "type", target: 'input "Search"', value: q }, () => void s.fetch(`/api/search?q=${q}`).then(async (r) => (s.page.text = ((await r.json()) as string[]).join(" "))));
}
/** Asked first, arrives last. */
async function race(s: Slow, search: (q: string) => unknown, first: string, then: string): Promise<string> {
  search(first);
  await s.clock.advance(60);
  search(then);
  await s.clock.advance(700);
  return s.page.text;
}
/** One widget per URL: every request brings a row of its own, a few are always on their way. */
async function widgets(s: Slow, n: number, from = 0): Promise<void> {
  for (let i = from; i < from + n; i++) {
    s.server.on("GET", `/api/rows/${i}`, { body: { name: `Row${i} words` }, latency: 250 + ((i * 37) % 100) });
    void s.fetch(`/api/rows/${i}`).then(async (r) => (s.page.text += ` ${((await r.json()) as { name: string }).name}`));
    await s.clock.advance(40);
  }
  await s.clock.advance(1000);
}

describe("late answers: what looking at the page costs", () => {
  it("at most 2 % of the time, however often answers overlap and whatever they teach", async () => {
    const s = slow(5);
    const search = typeahead(s, { Oslo: 250 });
    const t = s.clock.now();
    for (let i = 0; i < 400; i++) await race(s, search, "Oslo", "Rome"); // takes a newer answer off the page each time
    const spent = s.page.reads * 5;
    expect(s.page.reads).toBeGreaterThan(100);
    // (and what may be spent ahead of it: 20 ms, and the ends of the comparisons that have begun)
    expect(spent).toBeLessThanOrEqual((s.clock.now() - t) * 0.02 + 40);
  });

  it("one widget per URL: a few looks, then hardly any, even where a look costs nothing", async () => {
    const s = slow(0);
    await widgets(s, 100);
    const learned = s.page.reads;
    expect(learned).toBeGreaterThan(0);
    await widgets(s, 1000, 100); // 41 s, each answer overlaps six others
    expect(s.page.reads - learned).toBeLessThan(60);
    expect([...s.late.seen.values()][0].flips).toBe(0);
  });

  it("an endpoint whose answers in order have nothing left to teach is still watched for a late one", async () => {
    const s = slow(0);
    const search = typeahead(s, { Lima: 250 });
    for (let i = 0; i < 40; i++) {
      search(["Oslo", "Rome", "Bern", "Riga"][i % 4]);
      await s.clock.advance(50);
    }
    await s.clock.advance(500);
    expect(s.late.seen.get(fnv1a("GET /api/search"))!.flips).toBe(0);
    await race(s, search, "Lima", "Lyon");
    expect(s.late.seen.get(fnv1a("GET /api/search"))!.flips).toBe(1);
  });

  it("no look, no evidence: nothing is replaced while the page may not be read", async () => {
    const s = slow(0, "guard");
    const search = typeahead(s, { Oslo: 250, Lima: 250 });
    await race(s, search, "Oslo", "Rome");
    search("Rome");
    await s.clock.advance(700);
    expect(await race(s, search, "Lima", "Lyon")).toBe("Lyon Street Lyon Avenue");
    expect(s.swapped()).toBe(1);
    s.page.ms = 60; // the page has grown: the look that found out has to be made up for first (3 s)
    await race(s, search, "Lima", "Lyon");
    const { reads } = s.page;
    const swaps = s.swapped();
    expect(await race(s, search, "Lima", "Lyon")).toBe("Lima Street Lima Avenue");
    expect([s.page.reads, s.swapped()]).toEqual([reads, swaps]);
    s.page.ms = 0;
    await s.clock.advance(30_000);
    expect(await race(s, search, "Lima", "Lyon")).toBe("Lyon Street Lyon Avenue");
    expect(s.swapped()).toBe(swaps + 1);
  });

  it("a write in the app's click handler: the page is read once, and not at all while an earlier reading has to be made up for", async () => {
    const s = slow(60);
    s.server.on("POST", "/api/likes", { body: { ok: true }, latency: 20 });
    const like = async () => {
      s.rt.user({ kind: "click", target: "button" }, () => void s.fetch("/api/likes", { method: "POST", body: "{}" }));
      await s.clock.advance(300);
    };
    await like();
    expect(s.page.reads).toBe(1);
    await like();
    await like();
    expect(s.page.reads).toBe(1);
    await s.clock.advance(5000);
    await like();
    expect(s.page.reads).toBe(2);
  });

  it("a page that is too much to read is unknown, not empty: too many nodes, too much text, too much time", () => {
    const doc = (nodes: number, data: string, elements = 0) => {
      let left = nodes;
      let walked = 0;
      const body = { querySelector: () => null, querySelectorAll: () => Array.from({ length: elements }, () => ({ localName: "p" })) };
      const g = { document: { body, createTreeWalker: () => ({ nextNode: () => (left-- > 0 ? (walked++, { data }) : null) }) } };
      return { g, walked: () => walked };
    };
    expect(pageText(doc(1000, "a").g)).toBe("a ".repeat(1000));
    const many = doc(1_000_000, " ");
    expect(pageText(many.g)).toBeNull();
    expect(many.walked()).toBeLessThan(61_000);
    const long = doc(1_000_000, "word ".repeat(200));
    expect(pageText(long.g)).toBeNull();
    expect(long.walked()).toBeLessThan(300);
    expect(pageText(doc(10, "a", 100_000).g)).toBeNull();
    let asked = 0;
    const late = doc(1_000_000, "a");
    expect(pageText(late.g, () => ++asked > 3)).toBeNull();
    expect(late.walked()).toBeLessThan(1100);
  });
});
