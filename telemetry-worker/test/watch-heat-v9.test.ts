// The heatmap and recordings' problems on plans.json version 9's plans (test/fixtures/plans-v9.json): what a plan
// without the entitlement `prompts` reads (src/watch-heat.ts heatAnswer; docs/runtime/LIVE-WATCH.md sections 12 and
// 14). Version 10 (2026-12-04) gives Free the fix prompts (test/watch-heat.test.ts); the code still reads the
// entitlement from the plan file, and these tests keep its mechanics: every number and finding, never how to fix it.
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { resetWatchCaches } from "../src/watch.js";
import { bucket, call, createApp, now, ORIGIN, resetClock, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";

vi.mock("../../billing/plans.json", async () => ({ default: (await import("./fixtures/plans-v9.json")).default }));

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetWatchCaches();
});

function r2() {
  const b = bucket();
  let gets = 0;
  const get = b.get.bind(b);
  return Object.assign(b, {
    gets: () => gets,
    async get(key: string) {
      gets++;
      return get(key);
    },
    async list(o: { prefix: string; startAfter?: string; limit?: number }) {
      const keys = [...b.objects.keys()].filter((k) => k.startsWith(o.prefix) && (!o.startAfter || k > o.startAfter)).sort();
      const lim = o.limit ?? 1000;
      return { objects: keys.slice(0, lim).map((key) => ({ key })), truncated: keys.length > lim };
    },
  });
}
function env(over: Partial<Env> = {}) {
  const sql = d1();
  const b = r2();
  return { env: { BUCKET: b, DB: sql.api, ...over } as Env, sql, r2: b };
}
const REC = (i: number) => `b${String(i).padStart(15, "0")}`;
async function chunk(e: Env, token: string, o: { rec?: string; s?: number; events: unknown[]; q?: Record<string, string> }) {
  const q = new URLSearchParams({ t: token, r: o.rec ?? REC(1), s: String(o.s ?? 0), z: "1", d: "9000", n: "1", c: "0", g: "0", dev: "desktop", w: "1280", h: "800", u: "/", ...(o.q ?? {}) });
  const r = await handle(new Request(`${ORIGIN}/api/v1/watch?${q}`, { method: "POST", body: gzipSync(JSON.stringify(o.events)), headers: { "content-type": "text/plain" } }), e, { now });
  expect(r.status).toBe(202);
}

/** A product page as the recorder sends it: a heading, a button with a test id, a price, a link, a field, a list. */
const page = (route: string, o: { t?: number; load?: number; dev?: string; w?: number; h?: number } = {}): unknown[] => [
  "S",
  o.t ?? 0,
  { w: o.w ?? 1280, h: o.h ?? 800, url: `https://shop.example${route}`, route, dev: o.dev ?? "desktop", load: o.load ?? 1 },
  [
    [1, 0, 1, "html", {}],
    [2, 1, 1, "body", {}],
    [3, 2, 1, "main", { id: "app" }],
    [4, 3, 1, "h1", {}],
    [5, 4, 3, "Winter tyres"],
    [6, 3, 1, "button", { class: "btn buy", "data-testid": "add-to-cart" }],
    [7, 6, 1, "span", {}],
    [8, 7, 3, "Add to cart"],
    [9, 3, 1, "div", { class: "price" }],
    [10, 9, 3, "$129"],
    [11, 3, 1, "a", { href: "/cart" }],
    [12, 11, 3, "Cart"],
    [13, 3, 1, "input", { type: "email", placeholder: "Email", ":value": "" }],
    [14, 3, 1, "ul", {}],
    [15, 14, 1, "li", {}],
    [16, 15, 3, "One"],
    [17, 14, 1, "li", {}],
    [18, 17, 3, "Two"],
  ],
  [0, 0],
];

/** One visit to /pricing: a click that is answered, a click on the price that is not, the page's paint timings. */
const visit = async (e: Env, token: string, i: number, lcp: number) => {
  await chunk(e, token, {
    rec: REC(i),
    events: [page("/pricing"), ["C", 1000, 100, 200, 8, 500, 500], ["M", 1100, [["t", 8, "Added"]]], ["C", 3000, 300, 400, 10], ["T", 4000, { n: 1, v: 0, r: "/pricing", fcp: 900, lcp, tag: "img", key: "img.hero", url: "https://cdn.example/hero.jpg?x=1", ttfb: 300, rd: 1500, rl: 1900, ed: 200 }]],
    q: { u: "/pricing" },
  });
  await chunk(e, token, { rec: REC(i), s: 1, events: [["X", 9000]], q: { e: "1", u: "/pricing" } });
};

/** A visit to /checkout with three kinds of problem, as recorder 0.3.0-beta.11 sends them. */
const troubled = (o: { named?: boolean } = {}): unknown[] => [
  page("/checkout"),
  ["C", 1000, 100, 200, 8],
  ["C", 1100, 100, 200, 8],
  ["C", 1200, 100, 200, 8],
  ["F", 1200, "rage"],
  ["F", 2000, "error", ...(o.named === false ? [] : [{ m: "TypeError: x is not a function", s: "app.js:120" }])],
  ["F", 2500, "error", ...(o.named === false ? [] : [{ m: "TypeError: x is not a function", s: "app.js:120" }])],
  ["F", 3000, "finding", ...(o.named === false ? [] : [{ d: "stale", w: "GET /api/search was answered." }])],
  ["X", 9000],
];

describe("the heatmap's reads on plans.json version 9's plans: Free without the entitlement prompts (LIVE-WATCH.md sections 12 and 14)", () => {
  it("Free: every number and finding, never how to fix it", async () => {
    const { env: e } = env();
    const { cookie } = await signedIn(e);
    const app = await createApp(e, cookie);
    for (let i = 1; i <= 5; i++) await visit(e, app.token, i, 5000);
    const heat = (await (await call(e, "GET", `/api/account/projects/${app.id}/watch/heat`, { cookie })).json()) as any;
    expect(heat.plan.id).toBe("free");
    expect(heat.pages[0].lcp).toMatchObject({ n: 5, p75: 5000, rating: "poor" });
    expect(heat.findings.map((f: any) => f.kind)).toEqual(["lcp", "dead"]);
    expect(heat.findings.every((f: any) => f.fix === undefined)).toBe(true);
    expect(heat.prompt).toBeNull();
    expect(heat.locked.prompts).toMatchObject({ plan: "Solo Dev" });
    expect(JSON.stringify(heat)).not.toMatch(/What to do|fetchpriority/);
  });

  it("Free and a private link read what the problems were too (the facts are free; how to fix them is the plan's)", async () => {
    const { env: e } = env();
    const p = await createProject(e.DB!, "Shop", now());
    await chunk(e, p.token, { rec: REC(1), events: troubled(), q: { u: "/checkout", g: "4" } });
    const list = (await (await call(e, "GET", `/api/projects/${p.secret}/watch`)).json()) as any;
    expect(list.recordings[0].problems.map((x: any) => x.kind)).toEqual(["error", "finding", "rage"]);
    const heat = (await (await call(e, "GET", `/api/projects/${p.secret}/watch/heat`)).json()) as any;
    expect(heat.problems).toHaveLength(3);
    expect(heat.findings.find((f: any) => f.kind === "error").fix).toBeUndefined();
  });
});
