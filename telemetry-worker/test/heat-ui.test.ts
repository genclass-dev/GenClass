// The heatmap's dashboard client (src/heat-ui.ts, docs/runtime/LIVE-WATCH.md section 12), run in happy-dom after
// Live Watch's client, from the keepNames bundle Wrangler ships (as test/watch.test.ts does for watch-ui). happy-dom
// has no canvas context and no layout: the clicks' picture is checked in a real browser, everything written as text
// is checked here.
import { beforeAll, describe, expect, it } from "vitest";

type Ui = { WATCH_JS: string; HEAT_JS: string; watchSections: () => string; heatSections: () => string };
let ui: Ui;
let bundleText = "";

beforeAll(async () => {
  const { build } = await import("esbuild");
  const { writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { fileURLToPath, pathToFileURL } = await import("node:url");
  const out = await build({
    stdin: { contents: `export { WATCH_JS, watchSections } from "./watch-ui.ts"; export { HEAT_JS, heatSections } from "./heat-ui.ts";`, resolveDir: fileURLToPath(new URL("../src", import.meta.url)), loader: "ts" },
    bundle: true,
    format: "esm",
    platform: "neutral",
    keepNames: true,
    write: false,
    logLevel: "silent",
  });
  bundleText = out.outputFiles[0]!.text;
  const file = join(tmpdir(), `genclass-heat-ui-${process.pid}.mjs`);
  writeFileSync(file, bundleText);
  ui = (await import(pathToFileURL(file).href)) as Ui;
  rmSync(file, { force: true });
});

const metric = (p75: number, n: number, good: number, poor: number, rating: string) => ({ n, p50: Math.round(p75 * 0.7), p75, good, mid: 100 - good - poor, poor, rating });

/** A real answer of GET <api>/watch/heat (schema genclass-heat/1), as src/watch-heat.ts heatAnswer gives it. */
function answer(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schema: "genclass-heat/1",
    now: "2026-12-02T12:00:00.000Z",
    days: 7,
    runtime: "0.3.0-beta.11",
    plan: { id: "solo-dev", name: "Solo Dev" },
    visits: { total: 12, read: 12, pending: 0 },
    measured: 14,
    pages: [
      { route: "/", visits: 9, views: 11, measured: 9, clicks: 31, rage: 1, dead: 4, stay_ms: 30000, depth: 900, devices: { desktop: 8, mobile: 3 }, fcp: metric(144, 9, 100, 0, "good"), lcp: metric(2716, 9, 44, 0, "needs-improvement"), ttfb: metric(12, 9, 100, 0, "good"), soft: null, largest: { key: "img#hero", tag: "img", url: "https://shop.example/hero-slow.svg", n: 8, share: 89, lcp: 2700 }, parts: { n: 8, ttfb: 12, delay: 30, load: 2604, render: 70 } },
      { route: "/sale", visits: 3, views: 3, measured: 3, clicks: 2, rage: 0, dead: 0, stay_ms: 8000, depth: 700, devices: { desktop: 3 }, fcp: metric(96, 3, 100, 0, "good"), lcp: metric(120, 3, 100, 0, "good"), ttfb: metric(8, 3, 100, 0, "good"), soft: null, largest: null, parts: null },
      { route: "/blog", visits: 6, views: 6, measured: 6, clicks: 0, rage: 0, dead: 0, stay_ms: 20000, depth: 1200, devices: { desktop: 6 }, fcp: metric(900, 6, 100, 0, "good"), lcp: metric(4300, 6, 0, 100, "poor"), ttfb: metric(300, 6, 100, 0, "good"), soft: null, largest: { key: "h1.title", tag: "h1", url: null, n: 6, share: 100, lcp: 4300 }, parts: { n: 6, ttfb: 300, delay: 0, load: 0, render: 4000 } },
    ],
    page: {
      route: "/",
      device: "desktop",
      devices: { desktop: 8, mobile: 3 },
      views: 8,
      clicks: 3,
      points: [[400, 300, 1280, 0, 500, 500], [410, 310, 1280, 0, 520, 480], [900, 640, 1280, -1, -1, -1]],
      elements: [
        { key: "button#buy", tag: "button", label: "Add to cart", clicks: 2, visits: 2, rage: 1, dead: 0, share: 67 },
        { key: "html", tag: "html", label: "", clicks: 1, visits: 1, rage: 0, dead: 0, share: 33 },
      ],
      reach: [{ share: 75, px: 720 }],
      backdrop: null,
    },
    findings: [
      { kind: "lcp", route: "/", severity: "needs-improvement", title: "/: the largest element paints slowly", detail: ["75% of 9 page loads showed their largest element within 2,716 ms (good is 2,500 ms or less)."], fix: ["The largest part is the image's download. Serve the image smaller."] },
      { kind: "rage", route: "/", severity: "poor", title: "/: visitors rage-click “Add to cart”", detail: ["1 click on it ended a run of three or more quick clicks in one place."], fix: ["Make every click show a result within a second."] },
    ],
    prompt: "Fix these measured problems in this app.\n1. /: the largest element paints slowly",
    ...over,
  };
}

/** The dashboard page with both clients run, the heat route answered with `heat` (or what it makes of the address asked). Returns the page and what was asked. */
async function page(url: string, project: Record<string, unknown>, heat: unknown, wait = 120, o: { more?: string; list?: unknown; seen?: (u: string, doc: any) => void; slow?: (u: string) => number } = {}) {
  const { Window } = await import("happy-dom");
  const win = new Window({ url, settings: { disableIframePageLoading: true, disableJavaScriptFileLoading: true, disableCSSFileLoading: true } } as never);
  const doc = win.document;
  doc.body.innerHTML = `<script type="application/json" id="project">${JSON.stringify(project)}</script>` + (o.more ?? "") + ui.watchSections() + ui.heatSections();
  const asked: string[] = [];
  const errors: unknown[] = [];
  const fetchStub = async (u: string) => {
    asked.push(String(u));
    o.seen?.(String(u), doc);
    const ms = o.slow?.(String(u)) ?? 0;
    if (ms) await new Promise((r) => setTimeout(r, ms));
    const body = /\/watch\/heat(\?|$)/.test(String(u)) ? (typeof heat === "function" ? heat(String(u)) : heat) : project.sample ? { sample: true } : (o.list ?? { recordings: [], live: null });
    return new win.Response(JSON.stringify(body), { status: 200 });
  };
  (win as any).fetch = fetchStub;
  (win as any).addEventListener("error", (e: any) => errors.push(e.error ?? e.message));
  const raf = (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16);
  try {
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", ui.WATCH_JS)(win, doc, win.location, fetchStub, raf, undefined);
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", ui.HEAT_JS)(win, doc, win.location, fetchStub, raf);
  } catch (e) {
    errors.push(e);
  }
  await new Promise((r) => setTimeout(r, wait));
  const heatEl = doc.getElementById("heat")!;
  const text = () => heatEl.textContent!.replace(/\s+/g, " ");
  const close = async () => {
    await win.happyDOM.abort();
    win.close();
  };
  return { win, doc, heatEl, asked, errors, text, close };
}

const APP = "https://genclass.dev/account/apps/0123456789abcdef#heat";
const ACCOUNT = { name: "Shop", token: "gc_abcdefghijklmnopqrstuv", account: true, id: "0123456789abcdef" };

describe("Heatmap: the dashboard client (LIVE-WATCH.md section 12)", () => {
  it("is one self-contained script with its own __name, next to Live Watch's", () => {
    expect(bundleText).toContain("__name");
    expect(ui.HEAT_JS.startsWith("(function(__name){")).toBe(true);
    expect(ui.HEAT_JS.endsWith("})(function(t){return t;});")).toBe(true);
    expect(ui.HEAT_JS).not.toMatch(/<\/script/i);
    expect(ui.heatSections()).toContain('id="heat"');
  });

  it("the sample dashboard says Sample data, shows every page's numbers and gives no prompt to copy", async () => {
    const p = await page("https://genclass.dev/dashboard/sample#heat", { name: "Sample", token: "gc_x", sample: true }, { sample: true });
    expect(p.errors).toEqual([]);
    expect(p.asked.some((u) => /\/watch\/heat\?days=7&read=0$/.test(u))).toBe(true);
    expect(p.text()).toContain("Sample data");
    expect(p.text()).toContain("Sample numbers on a sample store, made up to show the heatmap.");
    expect([...p.heatEl.querySelectorAll(".hm-vt .hm-route")].map((e) => e.textContent)).toEqual(["/", "/products/:id", "/winter", "/sale"]);
    expect(p.text()).toContain("3,820 ms");
    // four loads are too few for a rating
    expect(p.text()).toContain("4 loads so far, 5 for a rating");
    // the made-up findings are shown, but no prompt is made from them
    expect(p.heatEl.querySelectorAll(".hm-f").length).toBe(4);
    expect(p.heatEl.querySelector("[data-copy]")).toBeNull();
    expect((p.heatEl.querySelector(".hm-fixbar button") as unknown as HTMLButtonElement).disabled).toBe(true);
    expect(p.text()).toContain("Sample data. The prompt is written from your own visits.");
    // the page behind the clicks is Live Watch's script-free frame
    const frames = [...p.heatEl.querySelectorAll("iframe")];
    expect(frames.length).toBe(1);
    expect(frames[0]!.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(frames[0]!.getAttribute("src")).toBe("/dashboard-frame");
    await p.close();
  });

  it("an app's answer is shown as it is: exact milliseconds, a rating in words, the largest element and where its time goes", async () => {
    const p = await page(APP, ACCOUNT, answer());
    expect(p.errors).toEqual([]);
    expect(p.asked).toContain("/api/account/projects/0123456789abcdef/watch/heat?days=7&read=0");
    expect(p.text()).not.toContain("Sample");
    expect(p.heatEl.querySelector(".hm-sum b")!.textContent).toBe("12");
    expect(p.text()).toContain("visits read, the last 7 days");
    const rows = [...p.heatEl.querySelectorAll(".hm-vt tbody tr")];
    const home = rows[0]!.textContent!.replace(/\s+/g, " ");
    expect(home).toContain("144 ms");
    expect(home).toContain("Good");
    expect(home).toContain("2,716 ms");
    expect(home).toContain("Needs work");
    expect(home).toContain("44% good, 56% need work, 0% poor");
    // the row under it: what the largest paint is, and the largest part of its time in bold
    const sub = rows[1]!;
    expect(sub.classList.contains("hm-sub")).toBe(true);
    expect(sub.textContent).toContain("Largest element: img#hero in 89% of loads, the image https://shop.example/hero-slow.svg.");
    expect(sub.querySelector("b")!.textContent).toBe("image download 2,604 ms");
    // a largest element that is text: no image parts
    const text = [...p.heatEl.querySelectorAll("tr.hm-sub")].map((r) => r.textContent!).find((t) => t.includes("h1.title"))!;
    expect(text).toContain("Largest element: h1.title in 100% of loads. A middle load: first byte 300 ms, wait until drawn 4,000 ms");
    expect(text).not.toMatch(/image/);
    // three loads: the exact numbers, no rating yet
    const sale = rows[2]!;
    expect(sale.textContent).toContain("96 ms");
    expect(sale.textContent).toContain("3 loads so far, 5 for a rating");
    expect(sale.querySelector(".bdg")).toBeNull();
    expect(sale.querySelector(".hm-dist")).toBeNull();
    // the clicked elements, most clicked first; a click on the page itself is said plainly
    const els = [...p.heatEl.querySelectorAll(".hm-els tbody tr")].map((r) => r.textContent!.replace(/\s+/g, " "));
    expect(els.length).toBe(2);
    expect(els[0]).toContain("“Add to cart”");
    expect(els[0]).toContain("button#buy");
    expect(els[0]).toContain("1 rage click");
    expect(els[1]).toContain("An empty part of the page");
    await p.close();
  });

  it("what to fix: every finding with its fix, and one prompt for the coding agent", async () => {
    const p = await page(APP, ACCOUNT, answer());
    const items = [...p.heatEl.querySelectorAll(".hm-f")];
    expect(items.length).toBe(2);
    expect(items[0]!.querySelector(".bdg")!.textContent).toBe("Needs work");
    expect(items[1]!.querySelector(".bdg")!.textContent).toBe("Poor");
    expect(items[0]!.querySelector(".hm-fix")!.textContent).toBe("Fix: The largest part is the image's download. Serve the image smaller.");
    const copy = p.heatEl.querySelector(".hm-fixbar [data-copy]")!;
    expect(copy.textContent).toBe("Copy prompt for your coding agent");
    expect(copy.getAttribute("data-copy")).toBe("Fix these measured problems in this app.\n1. /: the largest element paints slowly");
    // a rage click can be shown on the page; a paint finding has no place on it
    expect(items[1]!.querySelector("button")!.textContent).toBe("Show on the page");
    expect(items[0]!.querySelector("button")).toBeNull();
    await p.close();
  });

  it("a plan without fix prompts gets the findings, no fix and no prompt, and the way to the plan that has them", async () => {
    const locked = { prompts: { plan: "Solo Dev", upgrade_url: "/account/billing?plan=solo-dev", trial_days: 7, price: "US$25 a month" } };
    const findings = (answer().findings as Record<string, unknown>[]).map((f) => ({ ...f, fix: undefined }));
    const p = await page(APP, ACCOUNT, answer({ plan: { id: "free", name: "Free" }, prompt: null, findings, locked }));
    expect(p.errors).toEqual([]);
    expect(p.heatEl.querySelectorAll(".hm-f").length).toBe(2);
    expect(p.heatEl.querySelector("[data-copy]")).toBeNull();
    expect(p.heatEl.querySelector(".hm-fix")).toBeNull();
    expect(p.text()).toContain("How to fix each one, with a prompt for your coding agent, comes with Solo Dev. 7 days free, then US$25 a month. Cancel any time.");
    const a = p.heatEl.querySelector(".hm-fixbar a")!;
    expect(a.textContent).toBe("Start your 7-day free trial");
    expect(a.getAttribute("href")).toBe("/account/billing?plan=solo-dev");
    await p.close();
    // an address that is not the site's own or https is never made a link
    const bad = await page(APP, ACCOUNT, answer({ prompt: null, findings, locked: { prompts: { ...locked.prompts, upgrade_url: "javascript:alert(1)" } } }));
    expect(bad.heatEl.querySelector(".hm-fixbar a")!.getAttribute("href")).toBeNull();
    await bad.close();
  });

  it("text from a visitor's page is only ever text", async () => {
    const a = answer();
    (a.page as any).elements[0].label = '<img src=x onerror="window.pwned=1">';
    (a.page as any).elements[0].key = '<b id="k">key</b>';
    (a.findings as any)[0].title = "<script>window.pwned=1</script>";
    (a.pages as any)[0].largest.url = '"><img src=x onerror="window.pwned=1">';
    const p = await page(APP, ACCOUNT, a);
    expect(p.errors).toEqual([]);
    expect(p.heatEl.querySelector("#k")).toBeNull();
    expect(p.heatEl.querySelectorAll("img").length).toBe(0);
    expect(p.heatEl.querySelectorAll("script").length).toBe(0);
    expect((p.win as any).pwned).toBeUndefined();
    expect(p.text()).toContain('<img src=x onerror="window.pwned=1">');
    await p.close();
  });

  it("the period, the page and the device are asked of the server, never worked out here", async () => {
    // the server answers for the page it was asked for
    const p = await page(APP, ACCOUNT, (u: string) => {
      const a = answer();
      const route = new URL(u, "https://genclass.dev").searchParams.get("route");
      if (route) (a.page as any).route = route;
      return a;
    });
    const press = (label: string) => ([...p.heatEl.querySelectorAll("button")].find((b) => b.textContent === label) as unknown as HTMLButtonElement).click();
    press("30 days");
    await new Promise((r) => setTimeout(r, 40));
    expect(p.asked[p.asked.length - 1]).toBe("/api/account/projects/0123456789abcdef/watch/heat?days=30&read=0");
    const sel = p.heatEl.querySelector("select") as unknown as HTMLSelectElement;
    expect([...sel.options].map((o) => o.value)).toEqual(["/", "/sale", "/blog"]);
    sel.value = "/sale";
    sel.dispatchEvent(new p.win.Event("change") as never);
    await new Promise((r) => setTimeout(r, 40));
    expect(p.asked[p.asked.length - 1]).toBe("/api/account/projects/0123456789abcdef/watch/heat?days=30&route=%2Fsale&read=0");
    press("Phone");
    await new Promise((r) => setTimeout(r, 40));
    expect(p.asked[p.asked.length - 1]).toBe("/api/account/projects/0123456789abcdef/watch/heat?days=30&route=%2Fsale&dev=mobile&read=0");
    await p.close();
  });

  it("visits not read yet are read in the background: the view is drawn from what is read, never dimmed, and drawn once more when they are in", async () => {
    const HEAT = "/api/account/projects/0123456789abcdef/watch/heat?days=7";
    let reads = 0;
    // what the view looked like at each request: was it dimmed, which page was drawn
    const seen: [string, boolean, unknown][] = [];
    const p = await page(
      APP,
      ACCOUNT,
      (u: string) => {
        // three visits are not read yet; each background read brings one in
        if (u.includes("part=read")) return { schema: "genclass-heat/1", part: "read", days: 7, visits: { total: 12, read: 9 + ++reads, pending: 3 - reads, behind: 0 } };
        const a = answer({ visits: { total: 12, read: 9 + reads, pending: 3 - reads, behind: 0 } });
        // by then the newest visit of the page is another one
        (a.page as any).backdrop = { rec: reads ? "b000000000000002" : "b000000000000001", chunks: 1, from: 0, to: 0, t: 0, until: 9000, w: 1280, h: 800 };
        return a;
      },
      200,
      { seen: (u, doc) => /\/watch\/heat\?/.test(u) && seen.push([u, doc.getElementById("hm-body").classList.contains("hm-busy"), doc.querySelector(".hm-port")]) },
    );
    expect(p.errors).toEqual([]);
    // one answer at once from what is read, three background reads, one more answer when they are in: no timer, no more
    expect(seen.map((x) => x[0])).toEqual([HEAT + "&read=0", HEAT + "&part=read", HEAT + "&part=read", HEAT + "&part=read", HEAT + "&read=0"]);
    expect(seen.map((x) => x[1])).toEqual([false, false, false, false, false]);
    // the page behind the clicks stayed the one drawn first, through the reads and the last answer
    const port = p.heatEl.querySelector(".hm-port");
    expect(port).not.toBeNull();
    expect(seen.slice(1).every((x) => x[2] === port)).toBe(true);
    expect(p.heatEl.querySelector(".hm-sum b")!.textContent).toBe("12");
    expect(p.text()).not.toContain("more in the background");
    expect(p.text()).not.toContain("not read yet");
    await p.close();
  });

  it("a period the developer picks dims the view only when its answer takes a moment; opening the view again never does", async () => {
    let ms = 0;
    const p = await page(APP, ACCOUNT, answer(), 120, { slow: (u) => (u.includes("/watch/heat?") ? ms : 0) });
    const body = p.doc.getElementById("hm-body")!;
    const busy = () => body.classList.contains("hm-busy");
    const press = (label: string) => ([...p.heatEl.querySelectorAll("button")].find((b) => b.textContent === label) as unknown as HTMLButtonElement).click();
    // an answer that comes at once: the view changes without a flash
    let dimmed = 0;
    const watch = new (p.win as any).MutationObserver(() => busy() && dimmed++);
    watch.observe(body, { attributes: true });
    press("30 days");
    await new Promise((r) => setTimeout(r, 60));
    expect(p.asked[p.asked.length - 1]).toBe("/api/account/projects/0123456789abcdef/watch/heat?days=30&read=0");
    expect(dimmed).toBe(0);
    // an answer that takes a moment: dimmed after a quarter of a second, until it comes
    ms = 600;
    press("24 hours");
    await new Promise((r) => setTimeout(r, 120));
    expect(busy()).toBe(false);
    await new Promise((r) => setTimeout(r, 300));
    expect(busy()).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(busy()).toBe(false);
    expect(dimmed).toBe(1);
    // the view opened again: asked again, what was drawn stays as it is until the answer is in
    const port = p.heatEl.querySelector(".hm-port");
    const n = p.asked.length;
    p.doc.dispatchEvent(new (p.win as any).CustomEvent("gc:view", { detail: "recordings" }));
    p.doc.dispatchEvent(new (p.win as any).CustomEvent("gc:view", { detail: "heat" }));
    await new Promise((r) => setTimeout(r, 400));
    expect(busy()).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect(p.asked.slice(n).filter((u) => u.includes("/watch/heat?"))).toEqual(["/api/account/projects/0123456789abcdef/watch/heat?days=1&read=0"]);
    expect(dimmed).toBe(1);
    expect(p.heatEl.querySelector(".hm-port")).toBe(port);
    expect(p.errors).toEqual([]);
    watch.disconnect();
    await p.close();
  });

  it("while visits are read the line that counts them says so; reads that bring nothing in stop, and the line says what is left", async () => {
    const lines: string[] = [];
    const p = await page(
      APP,
      ACCOUNT,
      // the storage does not answer: every read leaves the same three
      (u: string) => (u.includes("part=read") ? { schema: "genclass-heat/1", part: "read", days: 7, visits: { total: 12, read: 9, pending: 3, behind: 0 } } : answer({ visits: { total: 12, read: 9, pending: 3, behind: 0 } })),
      200,
      { seen: (u, doc) => u.includes("part=read") && lines.push(doc.querySelector(".hm-sum .more").textContent) },
    );
    expect(p.errors).toEqual([]);
    expect(lines).toEqual(["Reading 3 more in the background.", "Reading 3 more in the background."]);
    expect(p.asked.filter((u) => u.includes("part=read"))).toHaveLength(2);
    expect(p.heatEl.querySelector(".hm-sum .more")!.textContent).toBe("3 more not read yet.");
    expect(p.heatEl.querySelector(".hm-sum b")!.textContent).toBe("9");
    await p.close();
  });

  it("no visit read yet: the first ones are shown as soon as they are read", async () => {
    let reads = 0;
    const p = await page(
      APP,
      ACCOUNT,
      (u: string) => {
        if (u.includes("part=read")) return { schema: "genclass-heat/1", part: "read", days: 7, visits: { total: 12, read: 6 * ++reads, pending: 12 - 6 * reads, behind: 0 } };
        return reads ? answer({ visits: { total: 12, read: 6 * reads, pending: 12 - 6 * reads, behind: 0 } }) : answer({ visits: { total: 12, read: 0, pending: 12, behind: 0 }, measured: 0, pages: [], page: null, findings: [], prompt: null });
      },
      200,
    );
    expect(p.errors).toEqual([]);
    const HEAT = "/api/account/projects/0123456789abcdef/watch/heat?days=7";
    expect(p.asked.filter((u) => u.includes("/watch/heat?"))).toEqual([HEAT + "&read=0", HEAT + "&part=read", HEAT + "&read=0", HEAT + "&part=read", HEAT + "&read=0"]);
    expect(p.heatEl.querySelector(".hm-sum b")!.textContent).toBe("12");
    await p.close();
  });

  it("no recorded visit: one line and the way to Recordings; an answer that did not come: one line, nothing made up", async () => {
    const none = await page(APP, ACCOUNT, answer({ visits: { total: 0, read: 0, pending: 0 }, measured: 0, pages: [], page: null, findings: [], prompt: null }));
    expect(none.errors).toEqual([]);
    expect(none.text()).toContain("No recorded visit in the last 7 days. The heatmap is made from recordings.");
    expect(none.heatEl.querySelector('a[data-goto="recordings"]')!.getAttribute("href")).toBe("#recordings");
    expect(none.heatEl.querySelector(".hm-vt")).toBeNull();
    await none.close();
    const failed = await page(APP, ACCOUNT, null);
    expect(failed.errors).toEqual([]);
    expect(failed.text()).toContain("The heatmap could not be loaded. Try again in a minute.");
    expect(failed.heatEl.querySelector(".hm-vt")).toBeNull();
    await failed.close();
  });

  it("an app whose runtime is older says which version measures paint, and still shows the clicks", async () => {
    const a = answer({ measured: 0 });
    for (const pg of a.pages as any[]) Object.assign(pg, { fcp: null, lcp: null, ttfb: null, largest: null, parts: null, measured: 0 });
    const p = await page(APP, ACCOUNT, a);
    expect(p.errors).toEqual([]);
    expect(p.text()).toContain("No paint timing yet. Every page load is measured once your app runs @genclass/runtime 0.3.0-beta.11 or later: npm install @genclass/runtime");
    expect(p.heatEl.querySelectorAll(".hm-els tbody tr").length).toBe(2);
    await p.close();
  });

  const PROBLEMS = [
    { kind: "error", what: "TypeError: x is not a function (app.js:120)", named: true, route: "/checkout", count: 14, visits: 9, rec: "00000000000000aa", t: 42000 },
    { kind: "rage", what: "Rage click on “Pay now”", named: true, route: "/checkout", count: 7, visits: 6, rec: "00000000000000ab", t: 8000 },
    { kind: "finding", what: "GenClass finding", named: false, route: "/search", count: 3, visits: 3, rec: "00000000000000ac", t: 1000 },
  ];
  const HOSTS = '<div id="advisor"><div class="none"><p>Nothing broke in the last 7 days.</p></div></div><section class="blk hidden" id="rp-overview" data-v="overview"></section><section class="blk hidden" id="rp-health" data-v="health"></section>';

  it("problems visitors ran into: what each one was, its page, in how many visits, and the visit to watch", async () => {
    const list = { recordings: [{ rec: "00000000000000aa", started: "2026-12-02T11:00:00.000Z", last_at: "2026-12-02T11:05:00.000Z", device: "desktop", entry: "/checkout", dur_ms: 60000, pages: 1, clicks: 3, flags: 2, chunks: 1, ended: 1 }], live: null };
    const p = await page(APP, ACCOUNT, answer({ problems: PROBLEMS }), 120, { list });
    const rows = [...p.heatEl.querySelectorAll("table.hm-pt tbody tr")];
    expect(rows.map((r) => [...r.querySelectorAll("td")].slice(0, 4).map((td) => td.textContent))).toEqual([
      ["ErrorTypeError: x is not a function (app.js:120)", "/checkout", "9", "14"],
      ["Rage clickRage click on “Pay now”", "/checkout", "6", "7"],
      ["FindingGenClass findings", "/search", "3", "3"],
    ]);
    expect(p.text()).toContain("Problems visitors ran into");
    // an older recorder's visits say only that one happened, and the page says from which version it is named
    expect(p.text()).toContain("Which error or finding it was is recorded from @genclass/runtime 0.3.0-beta.11 on.");
    // Watch opens that visit's player
    (rows[0]!.querySelector("button") as any).click();
    await new Promise((r) => setTimeout(r, 60));
    expect(p.doc.getElementById("rc-player")!.classList.contains("on")).toBe(true);
    expect(p.asked.some((u) => u.includes("/watch/00000000000000aa"))).toBe(true);
    expect(p.errors).toEqual([]);
    await p.close();
  });

  it("a finding about an error opens the visit it happened in, found by the error and not by its title's words", async () => {
    const list = { recordings: [{ rec: "00000000000000aa", started: "2026-12-02T11:00:00.000Z", last_at: "2026-12-02T11:05:00.000Z", device: "desktop", entry: "/checkout", dur_ms: 60000, pages: 1, clicks: 3, flags: 2, chunks: 1, ended: 1 }], live: null };
    const what = 'Error: "x" said “y” (app.js:120)';
    // as src/watch-heat.ts writes them: the title has the words in quotes they cannot close, `what` is the problem's own
    const finding = (over: Record<string, unknown>) => ({ kind: "error", route: "/checkout", severity: "poor", title: `/checkout: JavaScript error "Error: 'x' said 'y' (app.js:120)"`, what, detail: [], fix: [], ...over });
    const problems = [{ ...PROBLEMS[0]!, rec: "00000000000000ff", what: "Error: another (app.js:1)" }, { ...PROBLEMS[0]!, what }];
    const p = await page(APP, ACCOUNT, answer({ problems, findings: [finding({}), finding({ route: "/other" }), finding({ what: "Error: a third" })] }), 120, { list });
    const items = [...p.heatEl.querySelectorAll(".hm-f")];
    expect(items.map((li) => [...li.querySelectorAll("button")].map((b) => b.textContent))).toEqual([["Watch the visit"], [], []]);
    (items[0]!.querySelector("button") as any).click();
    await new Promise((r) => setTimeout(r, 60));
    expect(p.asked.some((u) => u.includes("/watch/00000000000000aa"))).toBe(true);
    expect(p.asked.some((u) => u.includes("00000000000000ff"))).toBe(false);
    expect(p.errors).toEqual([]);
    await p.close();
  });

  it("Overview and Health show the same problems of the last 7 days, read without the clicks; nothing recorded, no block", async () => {
    const part = { schema: "genclass-heat/1", part: "problems", days: 7, runtime: "0.3.0-beta.11", visits: { total: 40, flagged: 12, read: 12, pending: 0 }, problems: PROBLEMS };
    const p = await page("https://genclass.dev/account/apps/0123456789abcdef", ACCOUNT, (u: string) => (u.includes("part=problems") ? part : answer()), 120, { more: HOSTS });
    expect(p.asked.filter((u) => u.includes("/watch/heat"))).toEqual(["/api/account/projects/0123456789abcdef/watch/heat?part=problems&days=7"]);
    for (const id of ["rp-overview", "rp-health"]) {
      const host = p.doc.getElementById(id)!;
      expect(host.classList.contains("hidden")).toBe(false);
      expect(host.querySelector("h2")!.textContent).toBe("Problems in recordings");
      expect(host.querySelector(".aside")!.textContent).toBe("12 visits with a problem, the last 7 days");
      expect(host.querySelectorAll("tbody tr").length).toBe(3);
      expect(host.textContent).toContain("TypeError: x is not a function (app.js:120)");
    }
    // "Nothing broke" was about GenClass's own findings: with problems in the recordings the line says so, also after
    // the dashboard writes it again
    const adv = p.doc.getElementById("advisor")!;
    expect(adv.textContent).toBe("GenClass reported nothing in the last 7 days. Recordings of the last 7 days show 3 problems, listed below.");
    adv.innerHTML = '<div class="none"><p>Nothing broke in the last 24 hours.</p></div>';
    await new Promise((r) => setTimeout(r, 30));
    expect(adv.textContent).toBe("GenClass reported nothing in the last 24 hours. Recordings of the last 7 days show 3 problems, listed below.");
    await p.close();
    const none = await page("https://genclass.dev/account/apps/0123456789abcdef", ACCOUNT, { ...part, visits: { total: 0, flagged: 0, read: 0, pending: 0 }, problems: [] }, 120, { more: HOSTS });
    expect(none.doc.getElementById("rp-overview")!.classList.contains("hidden")).toBe(true);
    await none.close();
    const clean = await page("https://genclass.dev/account/apps/0123456789abcdef", ACCOUNT, { ...part, visits: { total: 40, flagged: 0, read: 0, pending: 0 }, problems: [] }, 120, { more: HOSTS });
    expect(clean.doc.getElementById("rp-health")!.textContent).toContain("No rage click, JavaScript error or GenClass finding in the visits recorded in the last 7 days.");
    expect(clean.doc.getElementById("advisor")!.textContent).toBe("Nothing broke in the last 7 days.");
    await clean.close();
  });

  it("the sample dashboard's problems are marked Sample and have no visit to watch", async () => {
    const p = await page("https://genclass.dev/dashboard/sample", { name: "Sample", token: "gc_sample", sample: true }, { sample: true }, 120, { more: HOSTS });
    const host = p.doc.getElementById("rp-overview")!;
    expect(host.classList.contains("hidden")).toBe(false);
    expect(host.querySelector(".aside")!.textContent).toBe("Sample");
    expect(host.querySelectorAll("tbody tr").length).toBe(4);
    expect(host.querySelector("tbody button")).toBeNull();
    await p.close();
  });

  it("a problem's text from a visitor's page is only ever text", async () => {
    const evil = [{ kind: "error", what: 'Error: <img src=x onerror="window.pwned=1">', named: true, route: "/<b>x</b>", count: 1, visits: 1, rec: "00000000000000aa", t: 0 }];
    const p = await page(APP, ACCOUNT, answer({ problems: evil }));
    expect(p.heatEl.querySelector("table.hm-pt img")).toBeNull();
    expect(p.heatEl.querySelector("table.hm-pt b")).toBeNull();
    expect((p.win as any).pwned).toBeUndefined();
    expect(p.heatEl.querySelector("table.hm-pt .hm-pwt")!.textContent).toBe('Error: <img src=x onerror="window.pwned=1">');
    await p.close();
  });
});
