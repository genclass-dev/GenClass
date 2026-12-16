// `genclass-runtime scan <url>` / `audit` (bin/lib/scan.mjs): the report's pieces (URL handling, merging, the score,
// the hosted report's mapping), the CLI against a mock hosted page check on loopback (the fallback message without
// Playwright, exit codes, --json on stdout only), and one real local scan of a fixture page in headless Chromium
// when Playwright's Chromium is installed (skipped otherwise; CI's main job has none). No test reaches the network.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM module without types
import { formatReport, governmentRoute, HOSTED, hostedReport, hostedTarget, loadViews, localReport, mergeFindings, normaliseUrl, parseArgs, privateHost, run as runScan, RUNTIME_PATH, runtimeDist, SCAN_LIMITS, scanPacer, SITE, UA_TOKEN, USAGE, visualScore, WALK_HOPS, walkRedirects } from "../../bin/lib/scan.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BIN = resolve(HERE, "..", "..", "bin", "genclass-runtime.mjs");
const DIST = resolve(HERE, "..", "..", "dist");

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

/** The CLI, asynchronously (the mock servers below run in this process). */
function cli(env: Record<string, string>, ...args: string[]): Promise<Run> {
  return new Promise((done) => {
    execFile(process.execPath, [BIN, ...args], { env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", ...env }, timeout: 120000 }, (e, stdout, stderr) => {
      done({ code: e ? Number((e as { code?: number }).code ?? 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

function listen(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<{ server: Server; url: string }> {
  return new Promise((ok) => {
    const server = createServer(handler);
    server.listen(0, "127.0.0.1", () => ok({ server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }));
  });
}

const finding = (kind: string, severity: string, extra: Record<string, unknown> = {}) => ({
  kind,
  severity,
  target: `p "Hello"`,
  selector: "p.x",
  message: `[GenClass] Check (measured): ${kind} on p.x. Suggested CSS: p.x { color: #767676; }`,
  count: 1,
  route: "/",
  measured: { ratio: 1.04 },
  threshold: { value: 1.5, unit: ":1", source: "WCAG" },
  suggestion: { selector: "p.x", css: "color: #767676;", note: null },
  ...extra,
});

/** A hosted report as scan-worker's src/report.ts writes it (the fields the CLI reads). */
const HOSTED_REPORT = {
  v: 16,
  url: "https://example.com/",
  runtime: "0.3.0-beta.0",
  chrome: "140.0.0.0",
  scannedAt: "2026-10-25T00:00:00.000Z",
  views: [
    { id: "desktop", label: "Desktop", width: 1366, height: 768, ok: true, status: 200, ms: 4000 },
    { id: "phone", label: "Phone", width: 390, height: 844, ok: true, status: 200, ms: 3000 },
  ],
  findings: [
    { n: 1, kind: "text-invisible", rule: "text-invisible", category: "visual", severity: "serious", count: 2, views: ["desktop", "phone"], selector: "p.fine", what: "Text that is almost invisible", measured: "contrast 1.08:1", fix: "p.fine { color: #767676; }", unscored: null, standards: [{ label: "WCAG 1.4.3" }] },
    { n: 2, kind: "axe", rule: "axe:image-alt", category: "accessibility", severity: "critical", count: 1, views: ["desktop"], selector: "img", what: "Images must have alternative text", measured: "", why: "no alt", fix: "Add alt text", unscored: null, standards: [] },
    { n: 3, kind: "console-error", rule: "console-error", category: "reliability", severity: "minor", count: 1, views: ["phone"], selector: "", what: "A console error", measured: "", fix: "", unscored: "may come from the scanner's stand-in answers", standards: [] },
  ],
  score: { version: "scan-score/4", value: 41, mean: 50, cap: null, categories: [{ id: "visual", label: "Visual bugs", weight: 20, measured: true, value: 63, raw: 63, count: 1, rules: [] }, { id: "speed", label: "Speed", weight: 12, measured: false, value: null, raw: null, count: 0, rules: [] }] },
  scoreNote: null,
  top: [{ rule: "axe:image-alt", category: "accessibility", what: "Images must have alternative text", severity: "critical", count: 1, n: 2, points: 12.4 }],
  notMeasured: { speed: "no DevTools session" },
  blocked: null,
};

describe("scan: report pieces (bin/lib/scan.mjs)", () => {
  it("normalises URLs: https:// for bare hosts, http:// for loopback, refuses other schemes and credentials", () => {
    expect(normaliseUrl("example.com/pricing")).toBe("https://example.com/pricing");
    expect(normaliseUrl("localhost:5173")).toBe("http://localhost:5173/");
    expect(normaliseUrl("http://127.0.0.1:8080/a?b=1")).toBe("http://127.0.0.1:8080/a?b=1");
    expect(() => normaliseUrl("ftp://example.com")).toThrow(/http and https/);
    expect(() => normaliseUrl("https://user:pw@example.com")).toThrow(/credentials/);
  });

  it("knows the addresses the hosted check must never get", () => {
    for (const u of ["http://localhost:3000/", "http://127.0.0.1/", "http://192.168.1.4/", "http://10.0.0.2/", "http://172.20.0.1/", "http://[::1]:5173/", "http://app.test/", "http://intranet/", "http://dev.local/"]) expect(privateHost(u), u).toBe(true);
    for (const u of ["https://example.com/", "https://172.32.0.1/", "https://genclass-scan-fixture.mehar-144.workers.dev/"]) expect(privateHost(u), u).toBe(false);
  });

  it("merges views (one finding per kind and element, with its views and the largest count) and sorts worst first", () => {
    const merged = mergeFindings([
      { id: "desktop", findings: [finding("image-broken", "medium"), finding("text-invisible", "high", { count: 2 })] },
      { id: "phone", findings: [finding("text-invisible", "high", { count: 5 }), finding("page-overflow-x", "high", { selector: "div.wide", suggestion: null })] },
    ]);
    expect(merged.map((f: { kind: string }) => f.kind)).toEqual(["text-invisible", "page-overflow-x", "image-broken"]);
    expect(merged[0]).toMatchObject({ count: 5, views: ["desktop", "phone"] });
    expect(merged[1].views).toEqual(["phone"]);
  });

  it("scores like the hosted check's Visual bugs category: one serious rule 75, a critical kind 50, nothing 100", () => {
    expect(visualScore([])).toBe(100);
    expect(visualScore([{ kind: "text-invisible", severity: "high", count: 1 }])).toBe(75);
    expect(visualScore([{ kind: "page-blank", severity: "high", count: 1 }])).toBe(50);
    expect(visualScore([{ kind: "image-broken", severity: "medium", count: 1 }, { kind: "text-placeholder", severity: "low", count: 1 }])).toBe(75); // 0.85 x 0.88
    // ten instances double a rule's points (1 + log10(10)); never below 0
    expect(visualScore([{ kind: "text-invisible", severity: "high", count: 10 }])).toBe(50);
    expect(visualScore(Array.from({ length: 6 }, (_, i) => ({ kind: `k${i}`, severity: "high", count: 1000 })))).toBe(0);
  });

  it("builds the local report: genclass-scan/1, messages without the prefix or the repeated suggestion, the fix as CSS", () => {
    const views = [{ id: "desktop", width: 1280, height: 800, status: 200, ok: true, ms: 10, passes: 2, elements: 40, unsupported: [], error: null, findings: [finding("text-invisible", "high")] }];
    const r = localReport("https://example.com/", views, "Chromium 1", []);
    expect(r).toMatchObject({ format: "genclass-scan/1", ranAt: "local", url: "https://example.com/", score: { value: 75 }, summary: { total: 1, high: 1 } });
    expect(r.findings[0]).toMatchObject({ kind: "text-invisible", message: "text-invisible on p.x.", fix: "p.x { color: #767676; }", views: ["desktop"] });
    const text = formatReport(r);
    expect(text).toContain("Visual score 75/100");
    expect(text).toContain("fix: p.x { color: #767676; }");
    expect(localReport("https://example.com/", [{ ...views[0], ok: false, error: "boom", findings: [] }], "Chromium 1", []).score.value).toBeNull();
  });

  it("asks genclass.dev with the sign-in when this computer is signed in there, else the check's own address with none", () => {
    expect(hostedTarget({}, { host: SITE, access_token: "gcs_abc" })).toEqual({ base: SITE, token: "gcs_abc" });
    expect(hostedTarget({}, null)).toEqual({ base: HOSTED, token: null });
    expect(hostedTarget({}, { host: "http://localhost:8797", access_token: "gcs_abc" })).toEqual({ base: HOSTED, token: null });
    expect(hostedTarget({ GENCLASS_SCAN_HOSTED: "https://scan.example/" }, { host: SITE, access_token: "gcs_abc" })).toEqual({ base: "https://scan.example", token: null });
  });

  it("the free view as it is now: the score and its breakdown, the sample, and where the rest is", () => {
    const free = {
      ...HOSTED_REPORT,
      findings: [HOSTED_REPORT.findings[0], { n: 9, category: "visual", severity: "serious", locked: true }],
      gate: { locked: true, shown: 1, total: 5, severities: { critical: 1, serious: 3, minor: 1 } },
    };
    const text = formatReport(hostedReport("https://example.com/", free, SITE));
    expect(text).toContain("Score 41/100");
    expect(text).toContain("5 problems (1 critical, 3 serious, 1 minor)");
    expect(text).not.toMatch(/null|undefined|with Pro|Solo Dev/);
    // plans.json version 10: every genclass.dev account gets the whole report, Free too
    expect(text.replace(/\s+/g, " ")).toContain("What the others are and how to fix them come with a free genclass.dev account: npx genclass login.");
  });

  it("an older free view (no score): how many problems, the sample, and where the rest is; never a score of null", () => {
    const free = {
      ...HOSTED_REPORT,
      score: { locked: true, categories: [{ id: "visual", label: "Visual bugs", measured: true, count: 2 }, { id: "speed", label: "Speed", measured: false, count: 0 }] },
      top: [],
      findings: [HOSTED_REPORT.findings[0], { n: 9, category: "visual", severity: "serious", locked: true }],
      gate: { locked: true, shown: 1, total: 5, severities: { critical: 1, serious: 3, minor: 1 } },
    };
    const r = hostedReport("https://example.com/", free, SITE);
    expect(r.locked).toEqual({ total: 5, severities: { critical: 1, serious: 3, minor: 1 } });
    expect(r.fullReport).toBe("https://genclass.dev/scan?url=https%3A%2F%2Fexample.com%2F");
    const text = formatReport(r);
    expect(text).toContain("Score with a free account");
    expect(text).toContain("5 problems (1 critical, 3 serious, 1 minor)");
    expect(text).toMatch(/Visual bugs\s+2 found/);
    expect(text).not.toMatch(/null|undefined/);
    expect(text.replace(/\s+/g, " ")).toContain("The free view: 1 of 5 findings in full.");
    expect(text).toContain("npx genclass fix https://example.com/");
  });

  it("maps the hosted report: scored findings worst first, categories, top issues, notes for the unscored and unmeasured", () => {
    const r = hostedReport("https://example.com/", HOSTED_REPORT, "https://scan.example");
    expect(r).toMatchObject({ format: "genclass-scan/1", ranAt: "hosted", score: { value: 41 }, summary: { total: 2, critical: 1, serious: 1 }, fullReport: "https://scan.example/scan?url=https%3A%2F%2Fexample.com%2F" });
    expect(r.findings.map((f: { kind: string }) => f.kind)).toEqual(["axe:image-alt", "text-invisible"]);
    expect(r.findings[1]).toMatchObject({ category: "visual", count: 2, fix: "p.fine { color: #767676; }", standards: ["WCAG 1.4.3"] });
    expect(r.notes.join(" ")).toContain("1 more listed but not scored");
    expect(r.notes.join(" ")).toContain("speed not measured");
    const text = formatReport(r);
    expect(text).toContain("ran remotely on the genclass.dev page check");
    expect(text).toContain("Score 41/100");
    expect(text).toContain("Top issues");
    // a score over part of the check says so, next to the number, and names what was measured
    expect(r.partial).toEqual({ measured: 1, of: 2, labels: ["Visual bugs"], timedOut: false });
    expect(text).toContain("Score 41/100 over 1 of 2 parts");
    expect(text).toContain("the score covers Visual bugs only");
    expect(text).toContain("scan https://example.com/ --local");
    // a person reads the full report on genclass.dev; another host's check keeps its own address
    expect(hostedReport("https://example.com/", HOSTED_REPORT, "https://genclass-scan.mehar-144.workers.dev").fullReport).toBe("https://genclass.dev/scan?url=https%3A%2F%2Fexample.com%2F");
    expect(r.fullReport).toBe("https://scan.example/scan?url=https%3A%2F%2Fexample.com%2F");
  });

  it("hostedReport(): a page the check ran out of time on, and one it measured whole", () => {
    const all = { ...HOSTED_REPORT.score, categories: HOSTED_REPORT.score.categories.map((cat) => ({ ...cat, measured: true, value: 90 })) };
    const whole = hostedReport("https://example.com/", { ...HOSTED_REPORT, findings: [], top: [], notMeasured: {}, score: { ...all, value: 100 } }, "https://scan.example");
    expect(whole.partial).toBeNull();
    const fine = formatReport(whole);
    expect(fine).toContain("no problems found");
    expect(fine).not.toContain("parts");
    const none = { ...HOSTED_REPORT.score, value: 83, categories: [{ id: "visual", label: "Visual bugs", measured: false, value: null, count: 0 }, { id: "speed", label: "Speed", measured: true, value: 85, count: 0 }, { id: "security", label: "Security", measured: true, value: 88, count: 0 }] };
    const slow = hostedReport("https://example.com/", { ...HOSTED_REPORT, findings: [], top: [], timedOut: true, score: none }, "https://scan.example");
    expect(slow.partial).toEqual({ measured: 2, of: 3, labels: ["Speed", "Security"], timedOut: true });
    const text = formatReport(slow);
    expect(text).toContain("Score 83/100 over 2 of 3 parts");
    expect(text).toContain("no problems in what was measured");
    expect(text).not.toContain("no problems found");
    // long lines fold to the window, so the sentence is compared with its line breaks taken out
    const flat = (t: string) => t.replace(/\s+/g, " ");
    expect(flat(text)).toContain("still loading when the page check's time ran out, so the score covers Speed and Security only");
    expect(Math.max(...text.split("\n").map((l) => l.length))).toBeLessThanOrEqual(100);
    // nothing measured at all: one sentence, not a table of dashes and a note per part
    const dead = hostedReport("https://example.com/", { ...HOSTED_REPORT, views: [], findings: [], top: [], timedOut: true, notMeasured: { visual: "No view loaded.", speed: "No view loaded." }, score: { ...none, value: null, categories: none.categories.map((cat) => ({ ...cat, measured: false, value: null })) } }, "https://scan.example");
    const empty = formatReport(dead);
    expect(empty).toContain("no score");
    expect(empty).toContain("nothing was measured");
    expect(empty).toContain("so nothing could be scored");
    expect(empty).not.toContain("not measured");
    expect(empty).toContain("Full report: https://scan.example/scan?url=");
    // a part with nothing to try on this page (no search box, no form) is not a part that failed
    const quiet = { ...HOSTED_REPORT.score, value: 91, categories: [{ id: "visual", label: "Visual bugs", measured: true, value: 100, count: 0 }, { id: "races", label: "Races", measured: false, value: null, count: 0 }] };
    const plain = hostedReport("https://example.com/", { ...HOSTED_REPORT, findings: [], top: [], notMeasured: { races: "The page has no search box and no form that posts, so the race probe had nothing to try." }, score: quiet }, "https://scan.example");
    expect(plain.partial).toBeNull();
    const calm = formatReport(plain);
    expect(calm).toContain("Score 91/100");
    expect(calm).not.toContain("parts");
    expect(calm).toContain("no problems found");
    expect(calm).toMatch(/Races\s+-\s+nothing to try on this page/);
    // and the same part when the probe did not run at all is one that failed
    expect(hostedReport("https://example.com/", { ...HOSTED_REPORT, findings: [], top: [], notMeasured: { races: "The race probe did not run." }, score: quiet }, "https://scan.example").partial).toMatchObject({ measured: 1, of: 2 });
  });
});

describe("scan: limits on a site this computer does not run (loadViews, flags; SCANNING.md)", () => {
  const D = { id: "desktop", width: 1280, height: 800 };
  const P = { id: "phone", width: 390, height: 844 };
  const ok = (v: { id: string }, extra: Record<string, unknown> = {}) => ({ id: v.id, width: 1, height: 1, status: 200, ok: true, ms: 10, passes: 1, elements: 1, unsupported: [], error: null, findings: [], firstByteMs: 100, retryAfter: null, timedOut: false, finalUrl: "https://shop.example/", ...extra });
  const clock = () => {
    let t = 0;
    const waits: number[] = [];
    return { waits, t: { now: () => t, wait: async (ms: number) => void (waits.push(ms), (t += ms)) } };
  };

  it("defaults keep today's scan: both sizes, one at a time, nothing to wait for on a healthy site", async () => {
    expect(SCAN_LIMITS).toEqual({ maxLoads: 4, concurrency: 1, delayS: 1 });
    const c = clock();
    const loads: string[] = [];
    const notes: string[] = [];
    const r = await loadViews("https://shop.example/", [D, P], async (v: { id: string }) => (loads.push(v.id), ok(v)), SCAN_LIMITS, notes, c.t);
    expect(loads).toEqual(["desktop", "phone"]);
    expect(r.gov).toBe(false);
    expect(r.views.map((v: { ok: boolean }) => v.ok)).toEqual([true, true]);
    expect(notes).toEqual([]);
    // the fake clock does not move while a page loads, so the second start waits the whole gap (1 s)
    expect(c.waits).toEqual([1000]);
  });

  it("a site that answers 503 stops the scan: the other size is not loaded, and the note says so in plain words", async () => {
    const loads: string[] = [];
    const notes: string[] = [];
    const r = await loadViews("https://shop.example/", [D, P], async (v: { id: string }) => (loads.push(v.id), ok(v, { ok: false, status: 503, error: "busy" })), SCAN_LIMITS, notes, clock().t);
    expect(loads).toEqual(["desktop"]);
    expect(r.views[1]).toMatchObject({ id: "phone", ok: false, error: "Stopped early: the site started to slow down or asked us to wait." });
    expect(notes.join(" ")).toContain("Stopped early: the site started to slow down or asked us to wait.");
  });

  it("a much slower first byte keeps what was measured and loads nothing more; two timeouts in a row stop it too", async () => {
    const notes: string[] = [];
    const slow = await loadViews("https://shop.example/", [D, P, { id: "third", width: 1, height: 1 }], async (v: { id: string }) => ok(v, { firstByteMs: v.id === "desktop" ? 200 : 9000 }), SCAN_LIMITS, notes, clock().t);
    expect(slow.views.map((v: { ok: boolean }) => v.ok)).toEqual([true, true, false]);
    expect(notes.join(" ")).toContain("Stopped early");
    const loads: string[] = [];
    const late = await loadViews("https://shop.example/", [D, P, { id: "third", width: 1, height: 1 }], async (v: { id: string }) => (loads.push(v.id), ok(v, { ok: false, status: null, error: "page.goto: Timeout 30000ms exceeded.", timedOut: true })), SCAN_LIMITS, [], clock().t);
    expect(loads).toEqual(["desktop", "phone"]);
  });

  it("a page that lands on a government site drops every result", async () => {
    const r = await loadViews("https://shop.example/", [D, P], async (v: { id: string }) => ok(v, { finalUrl: "https://www.canada.ca/en.html" }), SCAN_LIMITS, [], clock().t);
    expect(r).toEqual({ gov: true, views: [] });
  });

  it("--max-loads caps the loads (the CSP retry counts), --concurrency runs sizes at once, --delay sets the gap", async () => {
    const loads: string[] = [];
    const notes: string[] = [];
    const csp = async (v: { id: string }, bypass: boolean) => (loads.push(`${v.id}${bypass ? "+csp" : ""}`), bypass ? ok(v) : ok(v, { ok: false, error: "the visual checks did not run on this page" }));
    const r = await loadViews("https://shop.example/", [D, P], csp, { maxLoads: 3, concurrency: 1, delayS: 0 }, notes, clock().t);
    expect(loads).toEqual(["desktop", "desktop+csp", "phone"]);
    expect(r.views.map((v: { ok: boolean }) => v.ok)).toEqual([true, false]);
    expect(notes.join(" ")).toContain("limit of 3 page loads (--max-loads)");
    expect(notes.join(" ")).toContain("desktop: the page's Content-Security-Policy refused the checks");
    // two at once: both start before either ends
    let active = 0;
    let most = 0;
    await loadViews("https://shop.example/", [D, P], async (v: { id: string }) => {
      most = Math.max(most, ++active);
      await new Promise((done) => setTimeout(done, 5));
      active--;
      return ok(v);
    }, { maxLoads: 4, concurrency: 2, delayS: 0 }, [], clock().t);
    expect(most).toBe(2);
    const c = clock();
    await loadViews("https://shop.example/", [D, P], async (v: { id: string }) => ok(v), { maxLoads: 4, concurrency: 1, delayS: 2.5 }, [], c.t);
    expect(c.waits).toEqual([2500]);
  });

  it("a dev server on this machine is the person's own: a 503 while it compiles is still measured, with no gap and no stop", async () => {
    const c = clock();
    const loads: string[] = [];
    const notes: string[] = [];
    const r = await loadViews("http://localhost:5173/", [D, P], async (v: { id: string }) => (loads.push(v.id), ok(v, { status: 503, finalUrl: "http://localhost:5173/" })), SCAN_LIMITS, notes, c.t);
    expect(loads).toEqual(["desktop", "phone"]);
    expect(r.views.map((v: { ok: boolean; status: number }) => [v.ok, v.status])).toEqual([[true, 503], [true, 503]]);
    expect(notes.join(" ")).not.toContain("Stopped early");
    expect(c.waits).toEqual([]);
    // the budget still holds
    const few: string[] = [];
    await loadViews("http://app.test/", [D, P], async (v: { id: string }) => (few.push(v.id), ok(v)), { maxLoads: 1, concurrency: 1, delayS: 1 }, [], clock().t);
    expect(few).toEqual(["desktop"]);
  });

  it("the redirect walk shares the scan's gap but not --max-loads: a site that redirects still gets both sizes", async () => {
    const c = clock();
    const pace = scanPacer("https://shop.example/", SCAN_LIMITS, c.t);
    const asked: string[] = [];
    const fetchFn = async (u: string) => (asked.push(u), u === "https://shop.example/" ? new Response(null, { status: 301, headers: { location: "https://www.shop.example/" } }) : new Response("ok"));
    const walk = await walkRedirects("https://shop.example/", { pace, fetchFn });
    expect(walk).toMatchObject({ finalUrl: "https://www.shop.example/", gov: false, busy: false, status: 200, error: null });
    const loads: string[] = [];
    const r = await loadViews("https://shop.example/", [D, P], async (v: { id: string }) => (loads.push(v.id), ok(v)), SCAN_LIMITS, [], c.t, pace);
    expect(loads).toEqual(["desktop", "phone"]);
    expect(r.views.every((v: { ok: boolean }) => v.ok)).toBe(true);
    // shop.example: the walk's first request, then a gap before each page load; www.shop.example is another host
    expect(c.waits).toEqual([1000, 1000]);
  });

  it("parses the limit flags and --plain-ua, refuses values out of range, and the usage names them", () => {
    const o = parseArgs(["https://shop.example", "--max-loads", "2", "--concurrency=2", "--delay", "0.5", "--plain-ua"]);
    expect(o).toMatchObject({ url: "https://shop.example", plainUa: true, limits: { maxLoads: 2, concurrency: 2, delayS: 0.5 } });
    expect(parseArgs(["https://shop.example"])).toMatchObject({ plainUa: false, limits: SCAN_LIMITS });
    for (const bad of [["--max-loads", "0"], ["--max-loads", "2.5"], ["--concurrency", "9"], ["--delay", "-1"], ["--delay", "x"]]) expect(() => parseArgs(["https://shop.example", ...bad]), bad.join(" ")).toThrow(/must be/);
    for (const flag of ["--max-loads <n>", "--concurrency <n>", "--delay <s>", "--plain-ua", "GenClass does not check government websites."]) expect(USAGE).toContain(flag);
    expect(UA_TOKEN).toBe("GenClassScan/1.0 (+https://genclass.dev/scan)");
  });
});

describe("scan: a redirect to a government site is never requested (walkRedirects, governmentRoute)", () => {
  const pace = () => scanPacer("https://moved.example/", { maxLoads: 4, concurrency: 1, delayS: 0 }, { now: () => 0, wait: async () => undefined });

  it("follows redirects here, hop by hop, and stops before asking a government host", async () => {
    const asked: { url: string; redirect?: string; ua?: string | null }[] = [];
    const fetchFn = async (u: string, init: RequestInit = {}) => {
      asked.push({ url: u, redirect: init.redirect, ua: new Headers(init.headers).get("user-agent") });
      if (u === "https://moved.example/") return new Response(null, { status: 301, headers: { location: "/en/" } });
      if (u === "https://moved.example/en/") return new Response(null, { status: 302, headers: { location: "https://www.canada.ca/en.html" } });
      return new Response("should never be asked");
    };
    const walk = await walkRedirects("https://moved.example/", { pace: pace(), fetchFn });
    expect(walk).toMatchObject({ gov: true, finalUrl: "https://www.canada.ca/en.html" });
    expect(asked.map((a) => a.url)).toEqual(["https://moved.example/", "https://moved.example/en/"]);
    expect(asked.every((a) => a.redirect === "manual" && a.ua === UA_TOKEN)).toBe(true);
  });

  it("a busy answer stops the walk; a loop ends after Chromium's 20 hops; a failed request leaves the browser to try", async () => {
    const busy = await walkRedirects("https://moved.example/", { pace: pace(), fetchFn: async () => new Response("busy", { status: 503, headers: { "retry-after": "60" } }) });
    expect(busy).toMatchObject({ busy: true, status: 503, retryAfter: "60", gov: false });
    expect(WALK_HOPS).toBe(20);
    let n = 0;
    const loop = await walkRedirects("https://moved.example/", { pace: pace(), fetchFn: async () => (n++, new Response(null, { status: 302, headers: { location: `/x${n}` } })) });
    expect(loop).toMatchObject({ error: "too many redirects", gov: false, failed: false });
    // the address and 20 redirects asked, the 21st redirect not followed (Chromium stops there too)
    expect(n).toBe(21);
    const failed = await walkRedirects("https://moved.example/", { pace: pace(), fetchFn: async () => Promise.reject(Object.assign(new Error("x"), { cause: { code: "ENOTFOUND" } })) });
    expect(failed).toMatchObject({ gov: false, busy: false, error: "ENOTFOUND", failed: true });
    const nowhere = await walkRedirects("https://moved.example/", { pace: pace(), fetchFn: async () => new Response(null, { status: 302, headers: { location: "mailto:x@example.com" } }) });
    expect(nowhere).toMatchObject({ error: "not an http or https address", failed: false });
  });

  it("a redirect with Retry-After is followed (a browser follows it at once); a page with Retry-After is busy", async () => {
    const asked: string[] = [];
    const walk = await walkRedirects("https://moved.example/", {
      pace: pace(),
      fetchFn: async (u: string) => (asked.push(u), u === "https://moved.example/" ? new Response(null, { status: 301, headers: { location: "/home", "retry-after": "120" } }) : new Response("ok")),
    });
    expect(walk).toMatchObject({ busy: false, finalUrl: "https://moved.example/home", status: 200, error: null });
    expect(asked).toEqual(["https://moved.example/", "https://moved.example/home"]);
    const page = await walkRedirects("https://moved.example/", { pace: pace(), fetchFn: async () => new Response("ok", { headers: { "retry-after": "5" } }) });
    expect(page).toMatchObject({ busy: true, status: 200, retryAfter: "5" });
  });

  it("sends the browser's user agent and the cookies the site set on earlier hops, as a browser would", async () => {
    const seen: { url: string; ua: string | null; cookie: string | null }[] = [];
    const fetchFn = async (u: string, init: RequestInit = {}) => {
      const h = new Headers(init.headers);
      seen.push({ url: u, ua: h.get("user-agent"), cookie: h.get("cookie") });
      if (u === "https://moved.example/") {
        const r = new Headers({ location: "/check" });
        r.append("set-cookie", "seen=1; Path=/; HttpOnly");
        r.append("set-cookie", "wide=2; Domain=moved.example; Secure");
        r.append("set-cookie", "other=3; Domain=elsewhere.example");
        return new Response(null, { status: 302, headers: r });
      }
      // a site that sends a visitor without its cookie back to the start (a browser ends here with the cookie)
      if (u === "https://moved.example/check") return h.get("cookie")?.includes("seen=1") ? new Response(null, { status: 302, headers: { location: "https://cdn.moved.example/" } }) : new Response(null, { status: 302, headers: { location: "/" } });
      return new Response("ok");
    };
    const walk = await walkRedirects("https://moved.example/", { pace: pace(), fetchFn, ua: "Mozilla/5.0 FakeChrome/140 GenClassScan/1.0" });
    expect(walk).toMatchObject({ finalUrl: "https://cdn.moved.example/", status: 200, error: null });
    expect(seen.map((x) => x.url)).toEqual(["https://moved.example/", "https://moved.example/check", "https://cdn.moved.example/"]);
    expect(seen.every((x) => x.ua === "Mozilla/5.0 FakeChrome/140 GenClassScan/1.0")).toBe(true);
    expect(seen.map((x) => x.cookie)).toEqual([null, "seen=1; wide=2", "wide=2"]);
  });

  it("in the browser, a main-frame navigation to a government host is aborted and counted; anything else of theirs goes on", async () => {
    let skipped = 0;
    const r = governmentRoute(() => skipped++);
    expect(r.match(new URL("https://www.canada.ca/en.html"))).toBe(true);
    expect(r.match(new URL("https://shop.example/"))).toBe(false);
    const done: string[] = [];
    const route = (nav: boolean, parent: unknown) => ({
      request: () => ({ isNavigationRequest: () => nav, frame: () => ({ parentFrame: () => parent }) }),
      abort: async (code: string) => void done.push(`abort ${code}`),
      fallback: async () => void done.push("fallback"),
    });
    await r.handler(route(true, null));
    await r.handler(route(true, {}));
    await r.handler(route(false, null));
    expect(done).toEqual(["abort blockedbyclient", "fallback", "fallback"]);
    expect(skipped).toBe(1);
    // a popup's first navigation has no frame yet (Playwright's request.frame() throws): a top-level one, aborted
    const popup = {
      request: () => ({
        isNavigationRequest: () => true,
        frame: () => {
          throw new Error("Frame for this navigation request is not available, because the request was issued before the frame is created.");
        },
      }),
      abort: async (code: string) => void done.push(`abort ${code}`),
      fallback: async () => void done.push("fallback"),
    };
    await r.handler(popup);
    expect(done.at(-1)).toBe("abort blockedbyclient");
    expect(skipped).toBe(2);
  });

  it("a load that counted an aborted navigation says so in the notes", async () => {
    const notes: string[] = [];
    await loadViews("https://shop.example/", [{ id: "desktop", width: 1, height: 1 }], async () => ({ id: "desktop", width: 1, height: 1, status: 200, ok: true, ms: 1, passes: 1, elements: 1, unsupported: [], error: null, findings: [], firstByteMs: 10, retryAfter: null, timedOut: false, finalUrl: "https://shop.example/", skippedGov: 1 }), { maxLoads: 4, concurrency: 1, delayS: 0 }, notes, { now: () => 0, wait: async () => undefined });
    expect(notes.join(" ")).toContain("skipped: government site: 1");
  });
});

// The whole local path in this process (run("scan", ...)): a stand-in Playwright found from --cwd, whose Chromium
// records what it is asked, and a stubbed fetch for the redirect walk. It shows the order the safeguards need: the
// walk before any page load, and the government route on every context that loads the page.
describe("scan: the local path in order (run, with a stand-in Playwright and fetch)", () => {
  interface Fake {
    launches: number;
    closed: number;
    gotos: { url: string; ua?: string }[];
    contexts: { routes: { match: unknown; handler: unknown }[]; ua?: string }[];
    status: number;
    finalUrl: string | null;
  }
  const root = mkdtempSync(join(tmpdir(), "gc-scan-fake-"));
  const pw = join(root, "node_modules", "playwright");
  mkdirSync(pw, { recursive: true });
  writeFileSync(join(pw, "package.json"), JSON.stringify({ name: "playwright", version: "0.0.0-fake", type: "module", main: "index.js" }));
  writeFileSync(
    join(pw, "index.js"),
    `const s = () => globalThis.__GC_FAKE_PW__;
export const chromium = {
  executablePath: () => process.execPath,
  launch: async () => {
    s().launches++;
    return {
      version: () => "140.0.7339.16",
      newContext: async (opts = {}) => {
        const ctx = { routes: [], ua: opts.userAgent };
        s().contexts.push(ctx);
        return {
          route: async (match, handler) => void ctx.routes.push({ match, handler }),
          addInitScript: async () => undefined,
          newPage: async () => {
            let at = "about:blank";
            return {
              goto: async (url) => {
                s().gotos.push({ url, ua: opts.userAgent });
                at = s().finalUrl ?? url;
                const status = s().status;
                return { status: () => status, headers: () => ({}), request: () => ({ timing: () => ({ responseStart: 20 }) }) };
              },
              url: () => at,
              evaluate: async (expr) => (expr === "navigator.userAgent" ? "Mozilla/5.0 FakeChrome/140" : String(expr).includes("firstPassInPage") ? { error: "the stand-in browser runs no checks" } : true),
              waitForLoadState: async () => undefined,
              keyboard: { press: async () => undefined },
              mouse: { move: async () => undefined, wheel: async () => undefined },
            };
          },
          close: async () => undefined,
        };
      },
      close: async () => void s().closed++,
    };
  },
};
`,
  );
  // a build to inject, for a checkout where the runtime is not built (this package's own dist/ wins when it is)
  const dist = join(root, "node_modules", "@genclass", "runtime", "dist");
  mkdirSync(join(dist, "visual"), { recursive: true });
  writeFileSync(join(dist, "genclass.global.min.js"), "");
  writeFileSync(join(dist, "visual", "index.js"), "");
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const BROWSER_UA = `Mozilla/5.0 FakeChrome/140 ${UA_TOKEN}`;
  /** One in-process scan: its exit code, what it printed, what the stand-ins were asked. */
  async function scan(url: string, answer: (u: string) => Response, page: Partial<Fake> = {}, ...flags: string[]) {
    const fake: Fake = { launches: 0, closed: 0, gotos: [], contexts: [], status: 200, finalUrl: null, ...page };
    (globalThis as { __GC_FAKE_PW__?: Fake }).__GC_FAKE_PW__ = fake;
    const asked: { url: string; ua: string | null }[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: string | URL, init: RequestInit = {}) => {
      asked.push({ url: String(u), ua: new Headers(init.headers).get("user-agent") });
      return answer(String(u));
    }) as typeof fetch;
    let stdout = "";
    let stderr = "";
    const o = vi.spyOn(process.stdout, "write").mockImplementation((c: string | Uint8Array) => ((stdout += String(c)), true));
    const e = vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => ((stderr += String(c)), true));
    try {
      const code = await runScan("scan", [url, "--json", "--delay", "0", "--cwd", root, ...flags]);
      return { code, stdout, stderr, asked, fake };
    } finally {
      o.mockRestore();
      e.mockRestore();
      globalThis.fetch = real;
      delete (globalThis as { __GC_FAKE_PW__?: Fake }).__GC_FAKE_PW__;
    }
  }
  const ok = () => new Response("<!doctype html><title>ok</title>");

  it("a redirect to a government site: the walk asks the site with the browser's user agent, never canada.ca, and no page loads", async () => {
    const r = await scan("https://shop.example/", (u) => (u === "https://shop.example/" ? new Response(null, { status: 301, headers: { location: "https://www.canada.ca/en.html" } }) : ok()));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("GenClass does not check government websites.");
    expect(r.stdout).toBe("");
    expect(r.asked).toEqual([{ url: "https://shop.example/", ua: BROWSER_UA }]);
    expect(r.fake.gotos).toEqual([]);
    // the browser was started (that asks nothing of the site) and closed
    expect([r.fake.launches, r.fake.closed]).toEqual([1, 1]);
  });

  it("a site that redirects more than Chromium follows, or to something that is not an address, is not loaded", async () => {
    let n = 0;
    const loop = await scan("https://shop.example/", () => new Response(null, { status: 302, headers: { location: `/x${++n}` } }));
    expect(loop.code).toBe(2);
    expect(loop.asked).toHaveLength(WALK_HOPS + 1);
    expect(loop.fake.gotos).toEqual([]);
    expect(JSON.parse(loop.stdout).views.map((v: { error: string }) => v.error)).toEqual(["not loaded: its redirects could not be followed to a page (too many redirects)", "not loaded: its redirects could not be followed to a page (too many redirects)"]);
    const odd = await scan("https://shop.example/", () => new Response(null, { status: 302, headers: { location: "javascript:alert(1)" } }));
    expect(odd.code).toBe(2);
    expect(odd.fake.gotos).toEqual([]);
  });

  it("the walk's 429 or 503 stops before any load; a redirect that carries Retry-After still scans", async () => {
    const busy = await scan("https://shop.example/", () => new Response("busy", { status: 429, headers: { "retry-after": "30" } }));
    expect(busy.code).toBe(2);
    expect(busy.fake.gotos).toEqual([]);
    const j = JSON.parse(busy.stdout);
    expect(j.views[0].error).toBe("Stopped early: the site started to slow down or asked us to wait. (HTTP 429, Retry-After 30)");
    expect(j.notes).toContain("Stopped early: the site started to slow down or asked us to wait. The page was not loaded.");
    const moved = await scan("https://shop.example/", (u) => (u === "https://shop.example/" ? new Response(null, { status: 301, headers: { location: "https://www.shop.example/", "retry-after": "120" } }) : ok()));
    expect(moved.asked.map((a) => a.url)).toEqual(["https://shop.example/", "https://www.shop.example/"]);
    expect(moved.fake.gotos.map((g) => g.url)).toEqual(["https://shop.example/", "https://shop.example/"]);
  });

  it("a healthy site: every context that loads the page has the government route and the runtime's route; then it loads", async () => {
    const r = await scan("https://shop.example/", () => ok());
    expect(r.asked).toEqual([{ url: "https://shop.example/", ua: BROWSER_UA }]);
    expect(r.fake.gotos).toEqual([
      { url: "https://shop.example/", ua: BROWSER_UA },
      { url: "https://shop.example/", ua: expect.stringMatching(/Android 14; Pixel 8.*Chrome\/140\.0\.0\.0 Mobile Safari\/537\.36 GenClassScan\/1\.0/) },
    ]);
    // the first context only reads the browser's user agent from a blank page; the two that load the page route first
    const loading = r.fake.contexts.filter((c) => c.routes.length);
    expect(loading).toHaveLength(2);
    for (const c of loading) {
      const gov = c.routes.find((x) => typeof x.match === "function")!;
      expect((gov.match as (u: URL) => boolean)(new URL("https://www.canada.ca/en.html"))).toBe(true);
      expect((gov.match as (u: URL) => boolean)(new URL("https://shop.example/"))).toBe(false);
      expect(c.routes.some((x) => typeof x.match === "string" && x.match.includes(RUNTIME_PATH))).toBe(true);
    }
    // the stand-in browser measures nothing: exit 2, with its reason
    expect(r.code).toBe(2);
    expect(JSON.parse(r.stdout).views.map((v: { error: string }) => v.error)).toEqual(["the stand-in browser runs no checks", "the stand-in browser runs no checks"]);
  });

  it("a page whose load still ends on a government site drops everything; --plain-ua: the walk sends the browser's plain user agent", async () => {
    const r = await scan("https://shop.example/", () => ok(), { finalUrl: "https://www.canada.ca/en.html" });
    expect(r.code).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("led to a government site");
    const plain = await scan("https://shop.example/", () => ok(), {}, "--plain-ua", "--phone");
    expect(plain.asked[0]!.ua).toMatch(/Pixel 8.*Mobile Safari\/537\.36$/);
    expect(plain.fake.gotos.map((g) => g.ua)).toEqual([plain.asked[0]!.ua]);
  });

  it("the browser's 503: a public site stops after one size; the person's own dev server is measured as it answers, with no walk", async () => {
    const pub = await scan("https://shop.example/", () => ok(), { status: 503 });
    expect(pub.fake.gotos).toHaveLength(1);
    expect(JSON.parse(pub.stdout).views[0].error).toMatch(/^Stopped early: the site started to slow down or asked us to wait\. \(HTTP 503\)/);
    const dev = await scan("http://127.0.0.1:5173/", () => ok(), { status: 503 });
    expect(dev.asked).toEqual([]);
    expect(dev.fake.gotos).toHaveLength(2);
    expect(JSON.parse(dev.stdout).views.map((v: { error: string; status: number }) => [v.status, v.error])).toEqual([[503, "the stand-in browser runs no checks"], [503, "the stand-in browser runs no checks"]]);
  });
});

describe("scan: where the script-tag build comes from (runtimeDist)", () => {
  it("this package's own build, else the one installed in the project or a folder above it, else none", () => {
    const root = mkdtempSync(join(tmpdir(), "gc-dist-"));
    try {
      const build = (dir: string) => {
        mkdirSync(join(dir, "visual"), { recursive: true });
        writeFileSync(join(dir, "genclass.global.min.js"), "");
        writeFileSync(join(dir, "visual", "index.js"), "");
        return dir;
      };
      const none = join(root, "no-build");
      const app = join(root, "repo", "apps", "web");
      mkdirSync(app, { recursive: true });
      expect(runtimeDist(app, none)).toBeNull();
      // a workspace keeps node_modules at the repository root: found from the app's folder
      const installed = build(join(root, "repo", "node_modules", "@genclass", "runtime", "dist"));
      expect(runtimeDist(app, none)).toBe(installed);
      // the package's own build wins when it is there (the runtime CLI run from its own package)
      const own = build(join(root, "own"));
      expect(runtimeDist(app, own)).toBe(own);
      // half a build is no build
      rmSync(join(installed, "visual"), { recursive: true });
      expect(runtimeDist(app, none)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("scan: the CLI with a mock hosted page check", () => {
  let hosted: { server: Server; url: string };
  const seen: { method?: string; path?: string; body: string; ua?: string }[] = [];
  let answer: (res: ServerResponse) => void = () => undefined;
  beforeAll(async () => {
    hosted = await listen((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        seen.push({ method: req.method, path: req.url, body, ua: req.headers["user-agent"] });
        answer(res);
      });
    });
  });
  afterAll(() => hosted.server.close());
  const env = () => ({ GENCLASS_SCAN_HOSTED: hosted.url, GENCLASS_SCAN_PLAYWRIGHT: "none" });
  const ndjson = (lines: unknown[]) => (res: ServerResponse) => {
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.end(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  };

  it("--help, a missing URL and an unknown option", async () => {
    const h = await cli({}, "scan", "--help");
    expect(h.code).toBe(0);
    expect(h.stdout).toContain("genclass-runtime scan <url>");
    const top = await cli({}, "--help");
    expect(top.stdout).toContain("scan <url>");
    expect((await cli({}, "audit")).code).toBe(2);
    const bad = await cli({}, "scan", "https://example.com", "--nope");
    expect(bad.code).toBe(2);
    expect(bad.stderr).toContain("unknown option --nope");
  });

  it("without Playwright: says how to install it; a local address is never sent to the hosted check (exit 2)", async () => {
    seen.length = 0;
    const r = await cli(env(), "scan", "http://localhost:5173/");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("npx playwright install chromium");
    expect(r.stderr).toContain("local address");
    expect(seen).toHaveLength(0);
    const h = await cli(env(), "scan", "http://127.0.0.1:5173/", "--hosted");
    expect(h.code).toBe(2);
    // --local: a public page is not sent either
    const l = await cli(env(), "scan", "https://example.com/", "--local");
    expect(l.code).toBe(2);
    expect(l.stderr).toContain("npx playwright install chromium");
    expect(seen).toHaveLength(0);
    expect((await cli(env(), "scan", "https://example.com/", "--local", "--hosted")).code).toBe(2);
  });

  it("a government site is refused before anything is loaded or sent, local or hosted", async () => {
    seen.length = 0;
    for (const args of [["https://www.canada.ca/en.html"], ["foo.gov", "--hosted"], ["https://x.gouv.qc.ca/", "--local", "--json"]]) {
      const r = await cli(env(), "scan", ...args);
      expect(r.code, args.join(" ")).toBe(2);
      expect(r.stderr).toContain("GenClass does not check government websites.");
      expect(r.stdout).toBe("");
    }
    expect(seen).toHaveLength(0);
  });

  it("without Playwright, a public page falls back to the hosted check: the stream's report, exit 1 when it found something", async () => {
    seen.length = 0;
    answer = ndjson([{ type: "progress", step: "check" }, { type: "progress", step: "desktop" }, { type: "done", report: HOSTED_REPORT }]);
    const r = await cli(env(), "scan", "example.com");
    expect(r.code).toBe(1);
    expect(r.stderr).toContain("npx playwright install chromium");
    expect(r.stderr).toContain("genclass.dev page check instead");
    expect(r.stdout).toContain("ran remotely");
    expect(r.stdout).toContain("axe:image-alt");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "POST", path: "/api/scan" });
    expect(JSON.parse(seen[0].body)).toEqual({ url: "https://example.com/" });
    expect(seen[0].ua).toMatch(/^genclass-runtime-cli\//);
  });

  it("--json: only the report on stdout; a cached JSON answer works too; nothing found is exit 0", async () => {
    answer = (res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, cached: true, report: { ...HOSTED_REPORT, findings: [], top: [], score: { ...HOSTED_REPORT.score, value: 100 } } }));
    };
    const r = await cli(env(), "scan", "https://example.com/", "--hosted", "--json");
    expect(r.code).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j).toMatchObject({ format: "genclass-scan/1", ranAt: "hosted", findings: [], score: { value: 100 } });
  });

  it("a scan of the same page that is already running is waited for; with no time to wait the refusal is the answer", async () => {
    seen.length = 0;
    let n = 0;
    const busyThenDone = (res: ServerResponse) => {
      if (n++ === 0) {
        res.writeHead(409, { "content-type": "application/json", "retry-after": "1" });
        res.end(JSON.stringify({ ok: false, code: "in-progress", message: "A scan of this page is already running." }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, cached: true, report: { ...HOSTED_REPORT, findings: [], top: [], score: { ...HOSTED_REPORT.score, value: 100 } } }));
    };
    answer = busyThenDone;
    const r = await cli(env(), "scan", "https://example.com/", "--hosted", "--json");
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ranAt: "hosted", score: { value: 100 } });
    expect(seen).toHaveLength(2);
    n = 0;
    const late = await cli(env(), "scan", "https://example.com/", "--hosted", "--timeout", "1");
    expect(late.code).toBe(2);
    expect(late.stderr).toContain("already running. (in-progress); try again in 1 s");
    expect(seen).toHaveLength(3);
  });

  it("errors are exit 2: a refusal with retry-after, an error line in the stream, a blocked page, an unreachable check", async () => {
    answer = (res) => {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
      res.end(JSON.stringify({ ok: false, code: "rate", message: "You have started five scans in the last minute." }));
    };
    const a = await cli(env(), "scan", "https://example.com/", "--hosted");
    expect(a.code).toBe(2);
    expect(a.stderr).toContain("five scans in the last minute. (rate); try again in 60 s");
    answer = ndjson([{ type: "progress", step: "check" }, { type: "error", code: "robots", message: "robots.txt asks GenClassScan not to load this page" }]);
    const b = await cli(env(), "scan", "https://example.com/", "--hosted", "--json");
    expect(b.code).toBe(2);
    expect(b.stdout).toBe("");
    expect(b.stderr).toContain("(robots)");
    answer = ndjson([{ type: "done", report: { ...HOSTED_REPORT, findings: [], top: [], blocked: { message: "A bot check was shown instead of the page.", status: 403, marks: [] } } }]);
    const c = await cli(env(), "scan", "https://example.com/", "--hosted");
    expect(c.code).toBe(2);
    expect(c.stdout).toContain("A bot check was shown");
    const d = await cli({ GENCLASS_SCAN_HOSTED: "http://127.0.0.1:9", GENCLASS_SCAN_PLAYWRIGHT: "none" }, "scan", "https://example.com/", "--hosted");
    expect(d.code).toBe(2);
    expect(d.stderr).toContain("could not reach the hosted page check");
  });
});

// The real local path: Playwright's Chromium, the built script-tag build, a fixture page with planted problems.
const chromium = (() => {
  try {
    const req = createRequire(join(HERE, "..", "..", "package.json"));
    const pw = req("playwright") as { chromium: { executablePath(): string } };
    return existsSync(pw.chromium.executablePath()) && existsSync(join(DIST, "genclass.global.min.js")) && existsSync(join(DIST, "visual", "index.js"));
  } catch {
    return false;
  }
})();

describe.skipIf(!chromium)("scan: a real local scan in headless Chromium", () => {
  let site: { server: Server; url: string };
  const root = mkdtempSync(join(tmpdir(), "gc-scan-"));
  const page = (body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>t</title><style>body{font-family:sans-serif;margin:0;padding:16px;background:#fff}.ghost{color:#fdfdfd;font-size:18px}</style></head><body>${body}</body></html>`;
  writeFileSync(join(root, "bad.html"), page(`<h1>Fixture</h1><p class="ghost">This sentence is nearly white on a white page.</p><p>Total: $NaN</p><img src="/missing.png" alt="missing" width="120" height="80">`));
  writeFileSync(join(root, "clean.html"), page(`<h1>Fine</h1><p>Readable text on a white page.</p>`));
  const requests: string[] = [];
  beforeAll(async () => {
    site = await listen((req, res) => {
      requests.push(String(req.url));
      const name = String(req.url).replace(/^\//, "").split("?")[0];
      const file = join(root, name);
      if (/^[a-z]+\.html$/.test(name) && existsSync(file)) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(readFileSync(file));
      } else {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("not found");
      }
    });
  });
  afterAll(() => {
    site.server.close();
    rmSync(root, { recursive: true, force: true });
  });
  it("finds the planted problems at both sizes (--json), and the runtime's files never reach the site", async () => {
    const r = await cli({}, "scan", `${site.url}/bad.html`, "--json");
    expect(r.code, r.stderr).toBe(1);
    const j = JSON.parse(r.stdout);
    expect(j).toMatchObject({ format: "genclass-scan/1", ranAt: "local" });
    expect(j.views.map((v: { id: string; ok: boolean }) => [v.id, v.ok])).toEqual([["desktop", true], ["phone", true]]);
    const kinds = j.findings.map((f: { kind: string }) => f.kind);
    expect(kinds).toEqual(expect.arrayContaining(["text-invisible", "text-template-leak", "image-broken"]));
    const ti = j.findings.find((f: { kind: string }) => f.kind === "text-invisible");
    expect(ti).toMatchObject({ severity: "high", selector: "p.ghost", views: ["desktop", "phone"] });
    expect(ti.fix).toMatch(/^p\.ghost \{ color: #[0-9a-f]{6}; \}$/);
    expect(j.score.value).toBeLessThan(75);
    expect(requests.some((u) => u.includes("__genclass_scan__"))).toBe(false);
  }, 120000);

  it("a clean page is exit 0 with a score of 100 (--phone: one size)", async () => {
    const r = await cli({}, "scan", `${site.url}/clean.html`, "--phone", "--json");
    expect(r.code, r.stdout + r.stderr).toBe(0);
    const j = JSON.parse(r.stdout);
    expect(j.views.map((v: { id: string }) => v.id)).toEqual(["phone"]);
    expect(j).toMatchObject({ findings: [], score: { value: 100 }, summary: { total: 0 } });
  }, 120000);
});
