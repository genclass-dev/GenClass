// `genclass-runtime scan <url>` (alias `audit`; also `npx @genclass/runtime scan <url>`; owner: INSTALL).
//
// Audits one page with the runtime's measured visual checks (docs/runtime/VISUAL.md) and prints a report: a score,
// then each finding with its count, the element the runtime describes, its selector and the suggested CSS fix,
// grouped by severity. `--json` prints the same report as JSON on stdout and nothing else there.
//
// Local (the default): when Playwright (`playwright`, `playwright-core` or `@playwright/test`) resolves from the
// project, from this package or from the global node_modules, and its Chromium is installed, it loads the page in
// headless Chromium at desktop and phone sizes with the runtime's script-tag build (dist/genclass.global.min.js of
// this package) injected before the page's first script: observe mode, telemetry off, no model, visual checks on.
// The runtime's files are served from disk on a virtual same-origin path (as @genclass/playwright does), so the only
// requests are the page's own. It waits for the load and a quiet network, runs a check pass (rt.checkNow(), which
// includes the persistence re-checks) and reads rt.checks(). Observe never changes the page.
//
// Hosted (`--hosted`, or when Playwright or its Chromium is missing): the genclass.dev page check (genclass-scan, a
// Cloudflare browser that runs the same checks plus axe-core, speed, security and race probes) loads the page
// remotely; the report says so. A loopback or private address is never sent there. Playwright is detected with
// createRequire and imported only when found; it is never a dependency of this package (AGENTS.md rule 7).
//
// Limits on a site this computer does not run (docs/runtime/SCANNING.md; safeguards.mjs): a government site is never
// scanned, local or hosted. Before the browser loads the page, the address's redirects are followed here
// (walkRedirects: GET with the browser's own user agent and the cookies set on earlier hops, at most WALK_HOPS hops as
// Chromium, each checked against the government rule before it is asked), because Chromium follows redirects itself
// and Playwright never shows those hops to a route. A walk that ends on a government site scans nothing, and so does
// one that cannot end on a page (too many redirects, a Location that is not an address, another scheme). What the walk
// cannot see (its request failed, or the site redirects the browser elsewhere) is the browser's: a page that ends on a
// government site is dropped after its load. In the browser, a navigation of the page or of a popup to a government
// site (the page's own script moving it on) is aborted. The local scan starts at most SCAN_LIMITS.maxLoads page loads,
// SCAN_LIMITS.concurrency at once, at least SCAN_LIMITS.delayS apart on one host (flags change each; the walk's
// requests share the gap), and stops when the site shows strain (HTTP 429 or 503, Retry-After, two timeouts in a row,
// a first byte much slower than the first load's), keeping what it measured and saying so. A site on this machine or
// its network (safeguards.mjs isPrivateHost) is the person's own: no walk, no gap, no strain stop, the same budget. It
// never clicks, types or submits. Its browser says it is GenClassScan in its user agent, as the hosted check's does,
// unless --plain-ua.
//
// Exit code: 0 nothing found, 1 the checks found something, 2 an error (nothing was measured).

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readCredentials } from "./account.mjs";
import { GOV_MESSAGE, isGovernmentHost, isPrivateHost, limiter, pacer, SKIPPED_GOV, STOP_MESSAGE, strainWatch } from "./safeguards.mjs";
import { c, err, out, sym } from "./ui.mjs";
import { CMD, HOST_CLI } from "./version.mjs";

/**
 * The local scan's limits (each has a flag): the page loads it starts (desktop and phone, and each once more with the
 * page's Content-Security-Policy off when that refused the checks), how many run at once, and the least time in
 * seconds between two starts on one host. The page's own requests (its scripts, images and API calls) are a
 * browser's and are not counted.
 */
export const SCAN_LIMITS = { maxLoads: 4, concurrency: 1, delayS: 1 };
/** Added to the browser's user agent, as the hosted page check does, so a site can tell the scan from a person. */
export const UA_TOKEN = "GenClassScan/1.0 (+https://genclass.dev/scan)";

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG_DIR = resolve(HERE, "..", "..");
const VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(join(PKG_DIR, "package.json"), "utf8")).version);
  } catch {
    return "0.0.0";
  }
})();

/** The hosted page check. GENCLASS_SCAN_HOSTED points the CLI at a test copy (tests use a local mock). */
export const HOSTED = "https://genclass-scan.mehar-144.workers.dev";
/** Where a person reads a hosted report: genclass.dev shows the page check's reports under its own name. */
export const REPORT_PAGE = "https://genclass.dev/scan";
/** genclass.dev, which serves the page check's /api/scan too: asked there, with the sign-in, when this computer is signed in. */
export const SITE = "https://genclass.dev";
/** The virtual same-origin path the runtime's dist/ is served on inside the scanned page. */
export const RUNTIME_PATH = "/__genclass_scan__/";
export const INSTALL_LINE = "npx playwright install chromium";

const VIEWS = {
  desktop: { id: "desktop", width: 1280, height: 800, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  phone: { id: "phone", width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};
const SEVERITIES = ["critical", "high", "serious", "medium", "moderate", "low", "minor"];
const SEV_RANK = Object.fromEntries(SEVERITIES.map((s, i) => [s, i]));

// The hosted check's "Visual bugs" category (scan-worker src/score.ts and catalog.ts, scan-score/4), so a local score
// and the hosted category agree on the same findings: high/medium/low read as serious/moderate/minor, and the kinds
// that make the whole page unusable are critical when measured as high.
const POINTS = { critical: 50, serious: 25, moderate: 15, minor: 12 };
const FOUR_LEVEL = { high: "serious", medium: "moderate", low: "minor" };
const CRITICAL_KINDS = new Set(["page-blank", "pointer-events-leak", "scroll-lock-stuck"]);
const SCORE_BASIS = "the visual checks scored like the Visual bugs category of the genclass.dev page check (scan-score/4)";

/** How this command is called: `genclass` inside the genclass command, `genclass-runtime` in this package's own bin. */
const NAME = HOST_CLI ? "genclass" : "genclass-runtime";

export const USAGE = `Usage:
  ${NAME} scan <url> [--json] [--phone] [--timeout <s>] [--hosted | --local]
  ${NAME} audit <url> ...   (the same command)

Check your own site or one you have permission to check. GenClass does not check government websites.

Audits one page with GenClass's 23 measured visual checks (unreadable text, broken images, fonts and
stylesheets, sideways scrolling, layers that swallow clicks, covered dialogs, template leaks, ...) and prints
a score and each problem with the element, its selector and a suggested CSS fix, worst first.

${
  HOST_CLI
    ? `By default the page is checked by the genclass.dev page check (${HOSTED}),
which also runs accessibility, speed and security audits; localhost and private addresses are never sent there.
With --local it runs on this computer: headless Chromium through Playwright, at desktop (1280x800) and phone
(390x844) sizes, with the runtime injected in observe mode (telemetry off, no model; nothing is sent). That
needs both in the project: npm i -D @genclass/runtime playwright && ${INSTALL_LINE}`
    : `By default it runs on this computer: headless Chromium through Playwright, at desktop (1280x800) and phone
(390x844) sizes, with the runtime injected in observe mode (telemetry off, no model; nothing is sent). It
needs Playwright's Chromium: npm i -D playwright && ${INSTALL_LINE}
Without it, or with --hosted, the page is checked remotely by the genclass.dev page check
(${HOSTED}), which also runs accessibility, speed and security audits; localhost and private
addresses are never sent there.`
}

  --json         the report as JSON on stdout (nothing else on stdout)
  --phone        the phone size only
  --timeout <s>  page load timeout per size (default 30; hosted: the whole scan, default 120)
  --hosted       run on the genclass.dev page check instead of locally
  --local        never use the hosted check: without Playwright's Chromium, stop (exit 2)

Limits of a local scan (a site that slows down or answers 429 or 503 stops it early):
  --max-loads <n>    page loads it may start (default ${SCAN_LIMITS.maxLoads}: two sizes, each once more if the CSP refused the checks)
  --concurrency <n>  page loads at once (default ${SCAN_LIMITS.concurrency}, at most 4)
  --delay <s>        least seconds between two requests to one host, page loads and the redirect walk's
                     GETs (default ${SCAN_LIMITS.delayS}; none for a site on this machine or its network)
  --plain-ua         leave GenClassScan out of the browser's user agent (for your own site)

Exit code: 0 nothing found, 1 problems found, 2 error.`;

class UsageError extends Error {}

/** The scan's flags and its one URL (throws UsageError); the genclass command checks a scan's words with it too. */
export function parseArgs(argv) {
  const o = { json: false, phone: false, hosted: false, local: false, help: false, timeout: null, url: null, cwd: process.cwd(), plainUa: false, limits: { ...SCAN_LIMITS } };
  const number = (key, v, min, max, whole) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n))) throw new UsageError(`${key} must be ${whole ? "a whole number" : "a number"} from ${min} to ${max}`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.indexOf("=");
    const key = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
    const value = () => {
      const v = eq > 0 && a.startsWith("--") ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") throw new UsageError(`${key} needs a value`);
      return v;
    };
    if (a === "-h" || a === "--help") o.help = true;
    else if (a === "--json") o.json = true;
    else if (a === "--phone") o.phone = true;
    else if (a === "--hosted") o.hosted = true;
    else if (a === "--local") o.local = true;
    else if (key === "--timeout") {
      const n = Number(value());
      if (!Number.isFinite(n) || n <= 0 || n > 600) throw new UsageError("--timeout must be a number of seconds between 1 and 600");
      o.timeout = n;
    } else if (key === "--max-loads") o.limits.maxLoads = number(key, value(), 1, 20, true);
    else if (key === "--concurrency") o.limits.concurrency = number(key, value(), 1, 4, true);
    else if (key === "--delay") o.limits.delayS = number(key, value(), 0, 60, false);
    else if (a === "--plain-ua") o.plainUa = true;
    else if (key === "--cwd") o.cwd = resolve(value());
    else if (a.startsWith("-")) throw new UsageError(`unknown option ${a}`);
    else if (o.url === null) o.url = a;
    else throw new UsageError(`one URL at a time (got ${o.url} and ${a})`);
  }
  return o;
}

/** The URL to scan: https:// added to a bare host; http(s) only; no credentials. Throws UsageError. */
export function normaliseUrl(raw) {
  let s = String(raw).trim();
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `${/^(localhost|127\.|\[::1\])/i.test(s) ? "http" : "https"}://${s}`;
  let u;
  try {
    u = new URL(s);
  } catch {
    throw new UsageError(`not a URL: ${raw}`);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new UsageError(`only http and https pages can be scanned (got ${u.protocol})`);
  if (u.username || u.password) throw new UsageError("leave credentials out of the URL");
  return u.href;
}

/**
 * A loopback, private or link-local address (or a name only this network knows): never sent to the hosted check, and
 * scanned with no redirect walk, gap or strain stop (safeguards.mjs isPrivateHost). Throws on a string that is not a URL.
 */
export function privateHost(href) {
  return isPrivateHost(new URL(href).hostname);
}

// ------------------------------------------------------------------------------------------- Playwright

/** Where a global npm install keeps its packages, without spawning npm. */
function globalRoots() {
  const roots = [];
  for (const p of String(process.env.NODE_PATH || "").split(process.platform === "win32" ? ";" : ":")) if (p) roots.push(p);
  if (process.env.npm_config_prefix) roots.push(join(process.env.npm_config_prefix, process.platform === "win32" ? "node_modules" : join("lib", "node_modules")));
  const bin = dirname(process.execPath);
  roots.push(process.platform === "win32" ? join(bin, "node_modules") : join(bin, "..", "lib", "node_modules"));
  return roots;
}

/**
 * The first Playwright package that resolves from the project, from this package or globally: { name, path }, or
 * null. GENCLASS_SCAN_PLAYWRIGHT=none pretends there is none (tests).
 */
export function findPlaywright(cwd) {
  if (process.env.GENCLASS_SCAN_PLAYWRIGHT === "none") return null;
  const bases = [join(cwd, "package.json"), join(PKG_DIR, "package.json"), ...globalRoots().map((r) => join(r, "noop.js"))];
  for (const base of bases) {
    const req = createRequire(base);
    for (const name of ["playwright", "playwright-core", "@playwright/test"]) {
      try {
        return { name, path: req.resolve(name) };
      } catch {
        /* next */
      }
    }
  }
  return null;
}

const CONTENT_TYPES = { ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8", ".map": "application/json; charset=utf-8" };

/** The init script: the runtime's configuration, then the script-tag build with a stand-in tag for data-base. */
function initScript(distDir) {
  const global = readFileSync(join(distDir, "genclass.global.min.js"), "utf8");
  const config = { mode: "observe", telemetry: false, model: false, visual: { on: true }, analytics: false, devtools: false, report: "silent", sinks: [] };
  return `(function () {
  try { if (window.top !== window) return; } catch (e) { return; }
  if (!/^https?:$/.test(location.protocol) || window.__GENCLASS_SCAN__) return;
  window.__GENCLASS_SCAN__ = true;
  window.GENCLASS_CONFIG = ${JSON.stringify(config)};
  var tag = document.createElement("script");
  tag.dataset.base = ${JSON.stringify(RUNTIME_PATH)};
  Object.defineProperty(document, "currentScript", { configurable: true, get: function () { return tag; } });
  try {
    (function () {
${global}
    })();
  } catch (e) {
    window.__GENCLASS_SCAN_ERROR__ = String(e && e.message || e);
  } finally {
    delete document.currentScript;
  }
})();\n`;
}

/** The file inside dist/ a request for RUNTIME_PATH names, or null. */
function runtimeFile(distDir, url) {
  let path;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  const i = path.indexOf(RUNTIME_PATH);
  if (i < 0) return null;
  const rel = path.slice(i + RUNTIME_PATH.length);
  if (!/^[A-Za-z0-9_.-]+(\/[A-Za-z0-9_.-]+)*$/.test(rel) || rel.split("/").some((s) => s === "." || s === "..")) return null;
  const abs = resolve(distDir, ...rel.split("/"));
  return abs.startsWith(resolve(distDir) + sep) && existsSync(abs) ? abs : null;
}

// Runs in the page: the first check pass (it loads the checks' chunk if needed, with its persistence re-checks).
// Serialised with toString(): no closures over this module.
async function firstPassInPage() {
  const w = window;
  const rt = w.GenClass && w.GenClass.runtime;
  if (!rt || typeof rt.checkNow !== "function") return { error: w.__GENCLASS_SCAN_ERROR__ || "the runtime did not start on this page" };
  try {
    await rt.checkNow();
    return { error: null };
  } catch (e) {
    return { error: String((e && e.message) || e) };
  }
}

// Runs in the page: whether the page is scrolled to its end.
function atEndInPage() {
  const d = document.scrollingElement || document.documentElement;
  return d.scrollTop + window.innerHeight >= d.scrollHeight - 2;
}

// Runs in the page: whether its main region shows no text, so page-blank may still be looking (VISUAL.md 3.17).
function looksBlankInPage() {
  const root = document.querySelector("main, [role=main]") || document.body;
  if (!root) return false;
  const walk = document.createTreeWalker(root, 4 /* text */);
  for (let i = 0; i < 5000 && walk.nextNode(); i++) {
    const el = walk.currentNode.parentElement;
    if (!walk.currentNode.data.trim() || !el || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName)) continue;
    if (el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
  }
  return true;
}

// Runs in the page: every finding the runtime kept, as plain data, and what the checks covered.
function collectInPage() {
  const w = window;
  const rt = w.GenClass && w.GenClass.runtime;
  if (!rt || typeof rt.checks !== "function") return { error: w.__GENCLASS_SCAN_ERROR__ || "the runtime did not start on this page" };
  const s = rt.summary && rt.summary();
  const v = (s && s.visual) || null;
  const plain = (o) => {
    const r = {};
    for (const [k, x] of Object.entries(o || {})) if (typeof x === "number" || typeof x === "string" || typeof x === "boolean") r[k] = x;
    return r;
  };
  const findings = rt.checks(200).map((f) => ({
    kind: f.kind,
    severity: f.severity,
    target: f.target,
    selector: f.selector,
    message: f.message,
    count: f.count || 1,
    route: f.route || null,
    measured: plain(f.measured),
    threshold: f.threshold ? { value: f.threshold.value, unit: f.threshold.unit, source: f.threshold.source } : null,
    suggestion: f.suggestion ? { selector: f.suggestion.selector, css: f.suggestion.css, note: f.suggestion.note || null } : null,
  }));
  return {
    error: v ? null : "the visual checks did not run on this page",
    findings,
    passes: v ? v.passes : 0,
    elements: v ? v.elements : 0,
    partial: v ? v.partial : 0,
    unsupported: v ? v.unsupported : [],
    tier: v ? v.tier : null,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** page.evaluate with a deadline (a page that never yields must not hang the scan). */
const evaluateWithin = (page, fn, ms) =>
  Promise.race([page.evaluate(`(${fn.toString()})()`), new Promise((r) => setTimeout(() => r({ error: "the check pass did not finish in time" }), ms).unref())]);

/**
 * What the hosted check does between its first pass and reading the findings, so the interaction checks have
 * something to see: Tab four times on the desktop (focus-obscured), then wheel down over the middle of the page to
 * its end (control-unreachable under fixed bars, layout shifts on scroll). Moves focus and scroll only.
 */
async function interact(page, view) {
  if (!view.isMobile) {
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press("Tab").catch(() => undefined);
      await sleep(250);
    }
  }
  await page.mouse.move(view.width / 2, view.height / 2).catch(() => undefined);
  for (let i = 0; i < 4; i++) {
    if (await page.evaluate(`(${atEndInPage.toString()})()`).catch(() => true)) break;
    await page.mouse.wheel(0, 700).catch(() => undefined);
    await sleep(300);
  }
  // control-unreachable measures 500 ms after scrolling stops, in an idle callback, and confirms 1,000 ms later
  // (VISUAL.md 3.21); 2.5 s caught it on the scanner's fixture page half the time, 4 s every time
  await sleep(4000);
  // page-blank's third look is 7 s after the page settled, about 6 s after the first pass: worth waiting for only when
  // the page looks blank now
  if (await page.evaluate(`(${looksBlankInPage.toString()})()`).catch(() => false)) await sleep(3500);
}

/** The phone size's user agent (a Pixel on Chrome `major`). */
const phoneUa = (major) => `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Mobile Safari/537.36`;

/**
 * The user agent of each size: Chromium's own on the desktop and a Pixel's on the phone, each followed by UA_TOKEN
 * unless `plain`. Chromium's own is read from a blank page (no request); undefined (Playwright's default) without it.
 * The redirect walk sends the first size's, so the site answers it as it answers the browser.
 */
async function userAgents(browser, plain) {
  const major = String(browser.version()).split(".")[0];
  const tag = (ua) => (plain ? ua : `${ua} ${UA_TOKEN}`);
  let base = null;
  const ctx = await browser.newContext().catch(() => null);
  if (ctx) {
    try {
      const page = await ctx.newPage();
      base = String(await page.evaluate("navigator.userAgent"));
    } catch {
      base = null;
    } finally {
      await ctx.close().catch(() => undefined);
    }
  }
  return { desktop: base ? tag(base) : undefined, phone: tag(phoneUa(major)) };
}

/**
 * The route that aborts a top-level navigation to a government site: the page's own (a typed address is refused before
 * this; this is the page's script moving it on, or a link it follows) or a popup's. Only requests to a government host
 * reach the handler; anything else of theirs that the page embeds (an iframe, a script, an image) is the page's own and
 * goes on. A navigation whose frame does not exist yet (a popup's first one: Playwright's request.frame() throws) is
 * taken as top-level, and so is a request that cannot be read. `skipped()` counts the aborts.
 */
export function governmentRoute(skipped) {
  return {
    match: (u) => isGovernmentHost(u.hostname),
    handler: async (route) => {
      let nav = true;
      try {
        const req = route.request();
        nav = req.isNavigationRequest();
        if (nav) {
          let parent = null;
          try {
            parent = req.frame().parentFrame();
          } catch {
            parent = null;
          }
          nav = !parent;
        }
      } catch {
        nav = true;
      }
      try {
        if (nav) {
          skipped();
          await route.abort("blockedbyclient");
        } else await route.fallback();
      } catch {
        /* the page closed */
      }
    },
  };
}

async function scanView(browser, distDir, script, url, view, timeoutMs, bypassCSP, ua, local = false) {
  const started = Date.now();
  const context = await browser.newContext({
    viewport: { width: view.width, height: view.height },
    deviceScaleFactor: view.deviceScaleFactor,
    isMobile: view.isMobile,
    hasTouch: view.hasTouch,
    ...(ua ? { userAgent: ua } : {}),
    bypassCSP,
  });
  // status, firstByteMs, retryAfter, timedOut and finalUrl are what loadViews reads for its limits
  const res = { id: view.id, width: view.width, height: view.height, status: null, ok: false, ms: 0, passes: 0, elements: 0, unsupported: [], error: null, findings: [], firstByteMs: null, retryAfter: null, timedOut: false, finalUrl: null, skippedGov: 0 };
  try {
    const gov = governmentRoute(() => res.skippedGov++);
    await context.route(gov.match, gov.handler);
    await context.route(`**${RUNTIME_PATH}**`, async (route) => {
      try {
        const file = runtimeFile(distDir, route.request().url());
        if (!file) return await route.fulfill({ status: 404, contentType: "text/plain", body: "not found" });
        await route.fulfill({ status: 200, headers: { "content-type": CONTENT_TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" }, body: readFileSync(file) });
      } catch {
        /* the page closed */
      }
    });
    await context.addInitScript({ content: script });
    const page = await context.newPage();
    const response = await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
    res.status = response ? response.status() : null;
    res.finalUrl = page.url();
    if (response) {
      res.retryAfter = response.headers()["retry-after"] ?? null;
      // the time to the first byte, or none (the strain watch then has no time to compare): the whole load is not one
      try {
        const t = response.request().timing();
        res.firstByteMs = t && t.responseStart > 0 ? t.responseStart : null;
      } catch {
        res.firstByteMs = null;
      }
    }
    // a page that ended on a government site is dropped unread; a site that is busy or asked to wait is not measured
    if (isGovernmentHost(res.finalUrl)) {
      res.error = GOV_MESSAGE;
      return res;
    }
    // the person's own dev server answering 503 while it compiles is still measured (safeguards.mjs isPrivateHost)
    if (!local && (res.status === 429 || res.status === 503 || res.retryAfter)) {
      res.error = `${STOP_MESSAGE} (HTTP ${res.status}${res.retryAfter ? `, Retry-After ${String(res.retryAfter).slice(0, 40)}` : ""})`;
      return res;
    }
    await page.waitForLoadState("networkidle", { timeout: Math.min(5000, timeoutMs) }).catch(() => undefined);
    const first = await evaluateWithin(page, firstPassInPage, Math.max(15000, timeoutMs));
    if (!first.error) await interact(page, view);
    // the page's own script may have moved it on since the load
    if (isGovernmentHost(page.url())) {
      res.finalUrl = page.url();
      res.error = GOV_MESSAGE;
      return res;
    }
    const r = first.error ? first : await evaluateWithin(page, collectInPage, 5000);
    Object.assign(res, { passes: r.passes ?? 0, elements: r.elements ?? 0, unsupported: r.unsupported ?? [], findings: r.findings ?? [], error: r.error ?? null });
    res.ok = !res.error;
  } catch (e) {
    res.error = String(e?.message || e).split("\n")[0];
    res.timedOut = e?.name === "TimeoutError" || /Timeout \d+ms exceeded/.test(res.error);
  } finally {
    res.ms = Date.now() - started;
    await context.close().catch(() => undefined);
  }
  return res;
}

/** Findings of every view merged: one per kind and element (or suggested selector), with the views it showed in. */
export function mergeFindings(views) {
  const by = new Map();
  for (const v of views) {
    for (const f of v.findings) {
      const key = `${f.kind}\u0000${f.suggestion?.selector || f.selector}`;
      const m = by.get(key);
      if (!m) {
        by.set(key, { ...f, views: [v.id] });
        continue;
      }
      if (!m.views.includes(v.id)) m.views.push(v.id);
      m.count = Math.max(m.count, f.count);
      if (SEV_RANK[f.severity] < SEV_RANK[m.severity]) m.severity = f.severity;
    }
  }
  return [...by.values()].sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity] || b.count - a.count || a.kind.localeCompare(b.kind));
}

/** 0..100 from merged local findings (the hosted check's Visual bugs formula); null when nothing was measured. */
export function visualScore(findings) {
  const rules = new Map();
  for (const f of findings) {
    const four = FOUR_LEVEL[f.severity] === "serious" && CRITICAL_KINDS.has(f.kind) ? "critical" : FOUR_LEVEL[f.severity] || "minor";
    const r = rules.get(f.kind) || { severity: four, n: 0 };
    if (POINTS[four] > POINTS[r.severity]) r.severity = four;
    r.n += f.count || 1;
    rules.set(f.kind, r);
  }
  let p = 1;
  for (const r of rules.values()) p *= 1 - (POINTS[r.severity] * Math.min(3, 1 + Math.log10(Math.max(1, r.n)))) / 100;
  return Math.round(100 * Math.max(0, p));
}

const summaryOf = (findings) => {
  const s = { total: findings.length };
  for (const f of findings) s[f.severity] = (s[f.severity] || 0) + 1;
  return s;
};

const hasBuild = (dir) => existsSync(join(dir, "genclass.global.min.js")) && existsSync(join(dir, "visual", "index.js"));

/**
 * The runtime's dist/ with the script-tag build the scan puts on the page: this package's own, else (inside the
 * genclass command, which carries no copy) the one installed in the project at `cwd`. Null when there is none.
 */
export function runtimeDist(cwd, own = join(PKG_DIR, "dist")) {
  if (hasBuild(own)) return own;
  // the package has no "require" export, so it is found the way Node finds it: node_modules, this folder upwards
  for (let dir = resolve(cwd), i = 0; i < 40; i++) {
    const d = join(dir, "node_modules", "@genclass", "runtime", "dist");
    if (hasBuild(d)) return d;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

async function scanLocal(pw, url, o, notes) {
  const distDir = runtimeDist(o.cwd);
  if (!distDir) {
    if (HOST_CLI) return { missing: true, reason: "@genclass/runtime is not installed in this folder", install: "npm i -D @genclass/runtime" };
    throw new Error(`${join(PKG_DIR, "dist")} has no script-tag build (genclass.global.min.js and visual/index.js); run npm run build -w @genclass/runtime`);
  }
  const mod = await import(pathToFileURL(pw.path).href);
  const chromium = mod.chromium ?? mod.default?.chromium;
  if (!chromium) throw new Error(`${pw.name} has no chromium launcher`);
  // nothing is asked of the site when this computer cannot load it anyway (the hosted check is then offered instead)
  try {
    const exe = chromium.executablePath();
    if (exe && !existsSync(exe)) return { missing: true, reason: `${pw.name} is installed but its Chromium is not` };
  } catch {
    /* the launch below says */
  }
  const lim = o.limits ?? SCAN_LIMITS;
  const t = { now: () => Date.now(), wait: sleep };
  const pace = scanPacer(url, lim, t);
  const sizes = o.phone ? [VIEWS.phone] : [VIEWS.desktop, VIEWS.phone];
  const local = privateHost(url);
  // the browser starts first (that asks nothing of the site), so the redirect walk can send its user agent
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (e) {
    const m = String(e?.message || e);
    if (/Executable doesn't exist|playwright install/i.test(m)) return { missing: true, reason: `${pw.name} is installed but its Chromium is not` };
    throw e;
  }
  try {
    const ua = await userAgents(browser, o.plainUa);
    // before any page load: where the address's redirects end, asked here hop by hop (never a government hop)
    if (!local) {
      const walk = await walkRedirects(url, { pace, ua: ua[sizes[0].id] ?? (o.plainUa ? `genclass-runtime/${VERSION}` : UA_TOKEN) });
      if (walk.gov) return { gov: true, views: [] };
      if (walk.busy) {
        notes.push(`${STOP_MESSAGE} The page was not loaded.`);
        const why = `${STOP_MESSAGE} (HTTP ${walk.status}${walk.retryAfter ? `, Retry-After ${String(walk.retryAfter).slice(0, 40)}` : ""})`;
        return { browser: `Chromium ${browser.version()}`, gov: false, views: sizes.map((v) => notLoaded(v, why)) };
      }
      // a chain the walk could not follow to a page could take the browser where nothing was checked: nothing loads
      // (a failed request is different: the browser tries, and the check after its load is the backstop)
      if (walk.error && !walk.failed) {
        const why = `not loaded: its redirects could not be followed to a page (${walk.error})`;
        notes.push(`The page was not loaded: GenClass follows a page's redirects before loading it, and these did not end on a page (${walk.error}).`);
        return { browser: `Chromium ${browser.version()}`, gov: false, views: sizes.map((v) => notLoaded(v, why)) };
      }
    }
    const script = initScript(distDir);
    const timeoutMs = (o.timeout ?? 30) * 1000;
    const got = await loadViews(url, sizes, (view, bypassCSP) => scanView(browser, distDir, script, url, view, timeoutMs, bypassCSP, ua[view.id], local), lim, notes, t, pace);
    return { browser: `Chromium ${browser.version()}`, ...got };
  } finally {
    await browser.close().catch(() => undefined);
  }
}

/** A size that was not loaded, and why. */
const notLoaded = (view, why) => ({ id: view.id, width: view.width, height: view.height, status: null, ok: false, ms: 0, passes: 0, elements: 0, unsupported: [], error: why, findings: [] });

/** The redirects the walk follows at most: Chromium's own limit, so the walk sees every hop the browser would follow. */
export const WALK_HOPS = 20;
/** The redirect walk's own requests, at most: the address and WALK_HOPS hops. They share the scan's gap; --max-loads counts page loads only. */
const WALK_REQUESTS = WALK_HOPS + 1;

/**
 * The cookies a site sets during the redirect walk, sent back on its later hops as a browser would, so a site that
 * redirects until it sees its cookie ends the walk where it ends the browser. Name and value only: host-only unless a
 * Domain the host is in is named; Secure ones over https only; an expired one is dropped. Path and SameSite are not
 * read. Nothing is kept after the walk.
 */
function cookieJar() {
  const jar = new Map();
  return {
    /** @param {URL} u @param {Headers} headers */
    take(u, headers) {
      const host = u.hostname.toLowerCase();
      const one = headers.get("set-cookie");
      const lines = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : one ? [one] : [];
      for (const line of lines.slice(0, 50)) {
        const [pair, ...attrs] = String(line).split(";");
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        const value = pair.slice(eq + 1).trim();
        let domain = host;
        let hostOnly = true;
        let secure = false;
        let gone = false;
        let refused = false;
        for (const a of attrs) {
          const at = a.indexOf("=");
          const key = (at < 0 ? a : a.slice(0, at)).trim().toLowerCase();
          const val = at < 0 ? "" : a.slice(at + 1).trim();
          if (key === "domain" && val) {
            const d = val.replace(/^\./, "").toLowerCase();
            // a browser refuses a cookie for a domain the host is not in
            if (d.includes(".") && (host === d || host.endsWith(`.${d}`))) {
              domain = d;
              hostOnly = false;
            } else refused = true;
          } else if (key === "secure") secure = true;
          else if (key === "max-age" && Number(val) <= 0) gone = true;
          else if (key === "expires" && Date.parse(val) <= Date.now()) gone = true;
        }
        if (refused) continue;
        const k = `${domain}\u0000${hostOnly}\u0000${name}`;
        if (gone) jar.delete(k);
        else if (jar.size < 200 || jar.has(k)) jar.set(k, { domain, hostOnly, name, value, secure });
      }
    },
    /** @param {URL} u */
    header(u) {
      const host = u.hostname.toLowerCase();
      const out = [];
      for (const c of jar.values()) {
        if (c.secure && u.protocol !== "https:") continue;
        if (host === c.domain || (!c.hostOnly && host.endsWith(`.${c.domain}`))) out.push(`${c.name}=${c.value}`);
      }
      return out.join("; ");
    },
  };
}

/**
 * One scan's pacer: the redirect walk and the page loads share its gap on a host (none on this machine or its
 * network). Its budget is --max-loads plus the walk's own WALK_REQUESTS; loadViews keeps the page loads to --max-loads.
 */
export function scanPacer(url, lim, t = { now: () => Date.now(), wait: sleep }) {
  return pacer({ budget: lim.maxLoads + WALK_REQUESTS, gapMs: privateHost(url) ? 0 : lim.delayS * 1000, now: t.now, wait: t.wait });
}

/**
 * Where an address's redirects end, asked from Node before a browser loads it: GET with `redirect: "manual"`, at most
 * `maxHops` hops (WALK_HOPS, Chromium's limit), each through `pace` (the scan's budget and gap) and checked against the
 * government rule before it is asked, so a redirect to a government site is never requested. It sends `ua` (the
 * browser's own user agent) and the cookies the site set on earlier hops. The body of an answer is not read.
 * Returns `{ finalUrl, gov, busy, status, retryAfter, error, failed }`: `gov` when a hop is a government site's; `busy`
 * when an answer was 429 or 503, or a page (not a redirect) carried Retry-After; `error` when the walk could not end
 * on a page: `failed` when that is because a request failed (a timeout, a refused connection: the browser then tries,
 * and the check after its load is the backstop), else the chain itself cannot end on a page (too many redirects, a
 * Location that is not an address, another scheme) and nothing should load it.
 * @param {string} url
 * @param {{ pace: { take(): boolean, turn(host: string): Promise<void> }, fetchFn?: typeof fetch, maxHops?: number, timeoutMs?: number, ua?: string }} o
 */
export async function walkRedirects(url, o) {
  const fetchFn = o.fetchFn ?? globalThis.fetch;
  const maxHops = o.maxHops ?? WALK_HOPS;
  const jar = cookieJar();
  const end = (finalUrl, more) => ({ finalUrl, gov: false, busy: false, status: null, retryAfter: null, error: null, failed: false, ...more });
  let at = url;
  for (let hop = 0; ; hop++) {
    let u;
    try {
      u = new URL(at);
    } catch {
      return end(at, { error: "not an address" });
    }
    if (isGovernmentHost(u.hostname)) return end(at, { gov: true });
    if (u.protocol !== "http:" && u.protocol !== "https:") return end(at, { error: "not an http or https address" });
    if (hop > maxHops) return end(at, { error: "too many redirects" });
    if (!o.pace.take()) return end(at, { error: "budget" });
    await o.pace.turn(u.hostname);
    const cookie = jar.header(u);
    let r;
    try {
      r = await fetchFn(at, { method: "GET", redirect: "manual", headers: { "user-agent": o.ua ?? UA_TOKEN, accept: "text/html,*/*;q=0.8", ...(cookie ? { cookie } : {}) }, signal: AbortSignal.timeout(o.timeoutMs ?? 15_000) });
    } catch (e) {
      return end(at, { error: String(e?.cause?.code || e?.name || "request failed"), failed: true });
    }
    try {
      await r.body?.cancel();
    } catch {
      /* nothing to cancel */
    }
    const status = r.status;
    const retryAfter = r.headers.get("retry-after");
    const redirect = status >= 300 && status < 400;
    // 429 and 503 ask to wait; Retry-After on a redirect only says when to follow it, and a browser follows at once
    if (status === 429 || status === 503 || (retryAfter && !redirect)) return end(at, { busy: true, status, retryAfter });
    try {
      jar.take(u, r.headers);
    } catch {
      /* a cookie that cannot be read is not sent */
    }
    const location = redirect ? r.headers.get("location") : null;
    if (!location) return end(at, { status });
    try {
      at = new URL(location, at).href;
    } catch {
      return end(at, { status, error: "a redirect to something that is not an address" });
    }
  }
}

/**
 * The page loads of a local scan within its limits: `load(view, bypassCSP)` loads one size (scanView). At most
 * `lim.maxLoads` loads, `lim.concurrency` at once, `lim.delayS` apart; a size the page's CSP refused the checks on is
 * loaded once more with the CSP off. After strain (safeguards.mjs strainWatch) or a spent budget nothing more starts,
 * and the sizes not loaded say why; a load that ended on a government site drops every result (`{ gov: true }`). A
 * site on this machine or its network gets no gap and no strain stop (its budget stays). `t` passes the clock and the
 * timer in (tests); `pace` is the scan's (scanPacer, shared with the redirect walk). Returns `{ views, gov }` and adds
 * its notes to `notes`.
 */
export async function loadViews(url, sizes, load, lim, notes, t = { now: () => Date.now(), wait: sleep }, pace = scanPacer(url, lim, t)) {
  const host = new URL(url).hostname;
  const local = privateHost(url);
  const strain = strainWatch();
  let gov = false;
  let spent = false;
  let loads = 0;
  let skippedGov = 0;
  const once = async (view, bypassCSP) => {
    if (gov || strain.stopped) return null;
    if (loads >= lim.maxLoads || !pace.take()) {
      spent = true;
      return null;
    }
    loads++;
    await pace.turn(host);
    if (gov || strain.stopped) return null;
    const r = await load(view, bypassCSP);
    if (r.error === GOV_MESSAGE || (r.finalUrl && isGovernmentHost(r.finalUrl))) gov = true;
    skippedGov += r.skippedGov || 0;
    if (!local) strain.record({ status: r.status, retryAfter: r.retryAfter, ms: r.firstByteMs, timedOut: r.timedOut });
    return r;
  };
  const csp = new Set();
  const slot = limiter(lim.concurrency);
  const views = await Promise.all(sizes.map((view) => slot(async () => {
    let r = await once(view, false);
    // a strict Content-Security-Policy can refuse the checks' chunk: measure again with the page's CSP off
    if (r && !r.ok && r.status !== null && /did not run|did not start/.test(r.error || "")) {
      const again = await once(view, true);
      if (again?.ok) {
        r = again;
        csp.add(view.id);
      }
    }
    const why = strain.stopped ? STOP_MESSAGE : `not loaded: the scan may start ${lim.maxLoads} page load${lim.maxLoads === 1 ? "" : "s"} (--max-loads)`;
    return r ?? notLoaded(view, why);
  })));
  if (gov) return { gov: true, views: [] };
  for (const v of sizes) if (csp.has(v.id)) notes.push(`${v.id}: the page's Content-Security-Policy refused the checks, so this size was measured with it off (csp-blocked cannot be measured there)`);
  if (skippedGov) notes.push(`The page tried to go to a government site, which was not loaded (${SKIPPED_GOV}: ${skippedGov}). GenClass does not check government websites.`);
  if (strain.stopped) notes.push(`${STOP_MESSAGE} What was measured before that is reported.`);
  else if (spent) notes.push(`The scan reached its limit of ${lim.maxLoads} page load${lim.maxLoads === 1 ? "" : "s"} (--max-loads).`);
  return { gov: false, views };
}

/** The local report from the views' raw results. */
export function localReport(url, views, browserName, notes) {
  const measured = views.filter((v) => v.ok);
  const findings = mergeFindings(measured).map((f) => ({
    kind: f.kind,
    severity: f.severity,
    count: f.count,
    views: f.views,
    target: f.target,
    selector: f.selector,
    // without the runtime's "[GenClass] Check (measured):" prefix, and without its closing suggestion (it is `fix`)
    message: String(f.message || "")
      .replace(/^\[GenClass\]\s*(Check \(measured\):\s*)?/, "")
      .replace(f.suggestion ? /\s*Suggested CSS: .*$/ : /$^/, ""),
    fix: f.suggestion ? `${f.suggestion.selector} { ${f.suggestion.css} }` : null,
    fixNote: f.suggestion?.note ?? null,
    measured: f.measured,
    threshold: f.threshold,
    route: f.route,
  }));
  for (const v of measured) if (v.status >= 400) notes.push(`${v.id}: the page answered HTTP ${v.status}, so this is the error page that was checked`);
  return {
    format: "genclass-scan/1",
    url,
    ranAt: "local",
    runtime: VERSION,
    browser: browserName,
    score: measured.length ? { value: visualScore(findings), basis: SCORE_BASIS } : { value: null, basis: SCORE_BASIS },
    summary: summaryOf(findings),
    views: views.map((v) => ({ id: v.id, width: v.width, height: v.height, status: v.status, ok: v.ok, ms: v.ms, passes: v.passes, elements: v.elements, unsupported: v.unsupported, error: v.error })),
    findings,
    notes,
  };
}

// ------------------------------------------------------------------------------------------------ hosted

async function readStream(res, onProgress) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (value) buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.type === "progress") onProgress(m.step);
      else if (m.type === "done") return { report: m.report };
      else if (m.type === "error") return { error: `${m.message || "the hosted scan failed"}${m.code ? ` (${m.code})` : ""}` };
    }
    if (done) return { error: "the hosted scan ended without a report" };
  }
}

/**
 * POST /api/scan on the hosted check: its report (a cache hit or the end of the stream), or { error }. When a scan of
 * the same page is already running there (someone else's, or one of yours a moment ago), it waits as long as the
 * check says and asks again, within the command's own time limit: that scan's report is then the answer.
 */
/**
 * Where the hosted check is asked, and with which sign-in. Signed in to genclass.dev (`genclass login`), it is asked on
 * genclass.dev with that sign-in, so the account gets the whole report (every plan's since genclass.dev's plans.json
 * version 10; the free view without one) and the sign-in goes to genclass.dev only; otherwise the check's own address,
 * with none. A test copy (GENCLASS_SCAN_HOSTED) is asked as it is, with no sign-in.
 */
export function hostedTarget(env = process.env, creds = undefined) {
  if (env.GENCLASS_SCAN_HOSTED) return { base: env.GENCLASS_SCAN_HOSTED.replace(/\/+$/, ""), token: null };
  let who = creds;
  if (who === undefined) {
    try {
      who = readCredentials(SITE);
    } catch {
      who = null;
    }
  }
  return who && who.host === SITE && who.access_token ? { base: SITE, token: who.access_token } : { base: HOSTED, token: null };
}

async function fetchHosted(url, o, progress) {
  const { base, token } = hostedTarget();
  const until = Date.now() + (o.timeout ?? 120) * 1000;
  for (;;) {
    let res;
    try {
      res = await fetch(`${base}/api/scan`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, application/x-ndjson", "user-agent": `genclass-runtime-cli/${VERSION}`, ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ url }),
        signal: AbortSignal.timeout(Math.max(1000, until - Date.now())),
      });
    } catch (e) {
      return { error: `could not reach the hosted page check at ${base}: ${e?.cause?.code || e?.cause?.message || e?.message || e}` };
    }
    const type = res.headers.get("content-type") || "";
    if (type.includes("ndjson") && res.body) return { base, ...(await readStream(res, progress)) };
    let j = null;
    try {
      j = await res.json();
    } catch {
      j = null;
    }
    if (j && j.ok && j.report) return { base, report: j.report };
    const retry = res.headers.get("retry-after");
    const wait = Math.min(30, Math.max(1, Number(retry) || 0)) * 1000;
    if (j?.code === "in-progress" && retry && Date.now() + wait < until) {
      progress("a scan of this page is already running; waiting for it");
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    return { error: `${j?.message || `the hosted page check answered HTTP ${res.status}`}${j?.code ? ` (${j.code})` : ""}${retry ? `; try again in ${retry} s` : ""}` };
  }
}

/** The common report shape from the hosted check's report (scan-worker src/report.ts Report). */
export function hostedReport(url, r, base) {
  const findings = (Array.isArray(r.findings) ? r.findings : [])
    // a finding the free view locks keeps only its number, category and severity (r.gate): counted, not listed
    .filter((f) => !f.unscored && !f.locked)
    .map((f) => ({
      kind: f.rule || f.kind,
      severity: f.severity,
      category: f.category,
      count: f.count || 1,
      views: f.views || [],
      target: f.what || "",
      selector: f.selector || "",
      message: f.measured || f.why || "",
      fix: f.fix || null,
      fixNote: null,
      standards: (f.standards || []).map((s) => s.label || s.id || s.url).filter(Boolean),
    }))
    .sort((a, b) => (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9) || b.count - a.count);
  const unscored = (Array.isArray(r.findings) ? r.findings : []).filter((f) => f.unscored).length;
  const notes = [];
  if (r.scoreNote) notes.push(r.scoreNote);
  if (unscored) notes.push(`${unscored} more listed but not scored on the full report`);
  for (const [cat, why] of Object.entries(r.notMeasured || {})) notes.push(`${cat} not measured: ${why}`);
  return {
    format: "genclass-scan/1",
    url,
    ranAt: "hosted",
    runtime: r.runtime || null,
    browser: r.chrome ? `Chromium ${r.chrome} (genclass.dev page check)` : "genclass.dev page check",
    score: { value: r.score?.value ?? null, basis: `the genclass.dev page check's overall score (${r.score?.version || "scan-score"})` },
    categories: (r.score?.categories || []).map((cat) => ({ id: cat.id, label: cat.label, value: cat.value, measured: cat.measured, count: cat.count, ...(cat.measured ? {} : { why: r.notMeasured?.[cat.id] ?? null }) })),
    top: (r.top || []).map((t) => ({ rule: t.rule, category: t.category, what: t.what, severity: t.severity, count: t.count, points: t.points })),
    summary: summaryOf(findings),
    views: (r.views || []).map((v) => ({ id: v.id, width: v.width, height: v.height, status: v.status ?? null, ok: !!v.ok, ms: v.ms ?? null, error: v.error ?? null })),
    findings,
    blocked: r.blocked ? r.blocked.message : null,
    fullReport: `${base === HOSTED || base === SITE ? REPORT_PAGE : `${base}/scan`}?url=${encodeURIComponent(url)}`,
    // the free view (the report without an account): how many problems and how serious; the rest comes with one
    locked: r.gate?.locked ? { total: Number(r.gate.total) || 0, severities: r.gate.severities && typeof r.gate.severities === "object" ? r.gate.severities : {} } : null,
    scannedAt: r.scannedAt || null,
    // a score over part of the page check is said as one: how many parts were measured, and whether time ran out
    partial: partialOf(r),
    notes,
  };
}

/** `{ measured, of, labels, timedOut }` when the hosted check could not measure every part of its score, else null. */
function partialOf(r) {
  const why = r.notMeasured && typeof r.notMeasured === "object" ? r.notMeasured : {};
  // a part that had nothing to try on this page (no search box and no form for the race probe) did not fail
  const cats = (Array.isArray(r.score?.categories) ? r.score.categories : []).filter((cat) => cat.measured || !/nothing to try/i.test(String(why[cat.id] ?? "")));
  const done = cats.filter((cat) => cat.measured);
  if (!cats.length || done.length === cats.length) return null;
  return { measured: done.length, of: cats.length, labels: done.map((cat) => String(cat.label)), timedOut: r.timedOut === true };
}

// ---------------------------------------------------------------------------------------------- printing

/** The width long lines fold to: the window's, kept between 50 and 110 columns (100 when there is no window). */
const cols = () => Math.max(50, Math.min(110, Number(process.stdout.columns) || 100));

/** `text` folded to the window, every line after the first behind `indent`. Words longer than a line stay whole. */
function fold(text, indent, first = indent.length) {
  const out = [];
  for (const para of String(text).split(/\n+/)) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const room = cols() - (out.length ? indent.length : first);
      if (line && line.length + 1 + word.length > room) {
        out.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
  }
  return out.join(`\n${indent}`);
}

/** "a", "a and b", "a, b and c". */
const list = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

const SEV_COLOR = { critical: c.red, high: c.red, serious: c.red, medium: c.yellow, moderate: c.yellow, low: c.gray, minor: c.gray };

/** The report as terminal text. */
export function formatReport(rep) {
  const lines = [];
  const p = (s = "") => lines.push(s);
  p();
  p(`  ${c.bold(c.magenta("GenClass scan"))} ${c.gray(sym.dot)} ${c.bold(rep.url)}`);
  const sizes = rep.views.map((v) => `${v.id} ${v.width}x${v.height}`).join(", ");
  if (rep.ranAt === "local") p(c.gray(`  ${fold(`ran locally: ${rep.browser}, ${sizes}; @genclass/runtime ${rep.runtime} visual checks in observe mode (no telemetry, no model, nothing sent)`, "  ")}`));
  else p(c.gray(`  ${fold(`ran remotely on the genclass.dev page check (${sizes || "desktop and phone"}): the page was loaded by its browser, not this computer`, "  ")}`));
  for (const v of rep.views) if (v.error) p(`  ${c.yellow(sym.warn)} ${v.id}: ${v.error}`);
  p();
  const n = rep.findings.length;
  const counts = SEVERITIES.filter((s) => rep.summary[s]).map((s) => `${rep.summary[s]} ${s}`).join(", ");
  const part = rep.partial ?? null;
  const locked = rep.locked ?? null;
  const lockedCounts = locked ? SEVERITIES.filter((s) => locked.severities[s]).map((s) => `${locked.severities[s]} ${s}`).join(", ") : "";
  // the free view has the score and its breakdown since 2026-11-15 (only the details need an account); an older one did not
  const score = locked && rep.score.value === null ? `Score ${c.bold("with a free account")}` : rep.score.value === null ? "no score" : `${rep.ranAt === "local" ? "Visual score" : "Score"} ${c.bold(`${rep.score.value}/100`)}${part ? c.yellow(` over ${part.measured} of ${part.of} parts`) : ""}`;
  // nothing found means something only when everything was looked at
  const nothing = !!part && part.measured === 0;
  const found = locked ? `${locked.total} problem${locked.total === 1 ? "" : "s"}${lockedCounts ? ` (${lockedCounts})` : ""}` : nothing ? "nothing was measured" : n === 0 ? (part ? `no problems in what was measured` : c.green(`${sym.ok} no problems found`)) : `${n} problem${n === 1 ? "" : "s"} (${counts})`;
  p(`  ${score}  ${c.gray(sym.dot)}  ${found}`);
  if (rep.blocked) p(`  ${c.yellow(sym.warn)} ${rep.blocked}`);
  if (part && !rep.blocked) {
    const why = part.timedOut ? "The page was still loading when the page check's time ran out" : "The page check could not finish every part on this page";
    const what = part.measured ? `the score covers ${list(part.labels)} only` : "nothing could be scored";
    p(`  ${c.yellow(sym.warn)} ${fold(`${why}, so ${what}.`, "    ", 4)}`);
    p(`    ${fold("The visual checks can run on this computer instead, with no time limit:", "    ")}`);
    p(`    ${c.cyan(`${CMD} scan ${rep.url} --local`)}`);
  }
  // with nothing measured, eight lines of "not measured" and eight notes saying why add nothing to the sentence above
  if (rep.categories?.length && !nothing) {
    p();
    for (const cat of rep.categories) p(`  ${cat.label.padEnd(20)} ${cat.measured ? (locked && (cat.value === null || cat.value === undefined) ? `${String(cat.count ?? 0).padStart(3)} found` : String(cat.value).padStart(3)) : "  -"}${cat.measured ? "" : c.gray(/nothing to try/i.test(String(cat.why ?? "")) ? "  nothing to try on this page" : "  not measured")}`);
  }
  if (rep.top?.length) {
    p();
    p(`  ${c.bold("Top issues")}`);
    // the free view keeps a locked issue's numbers, not its words: it is named by its category, and said to be locked
    for (const t of rep.top) p(`  ${sym.dot} ${t.what || c.gray(`${t.category ? `${t.category} problem` : "A problem"}, details with a free account`)} ${c.gray(`(${t.severity}${t.count > 1 ? `, ${t.count}` : ""}, costs ${Math.round(t.points)} points)`)}`);
  }
  let sev = null;
  for (const f of rep.findings) {
    if (f.severity !== sev) {
      sev = f.severity;
      p();
      p(`  ${SEV_COLOR[sev] ? SEV_COLOR[sev](c.bold(sev.toUpperCase())) : c.bold(sev.toUpperCase())}`);
    }
    const where = f.views?.length ? c.gray(` (${f.views.join(", ")})`) : "";
    p(`  ${(SEV_COLOR[f.severity] || ((s) => s))(sym.cross)} ${c.bold(f.kind)}${f.count > 1 ? ` x${f.count}` : ""}${where}`);
    if (f.target) p(`      ${f.target}${f.selector ? c.gray(`  ${f.selector}`) : ""}`);
    else if (f.selector) p(`      ${c.gray(f.selector)}`);
    const msg = f.message;
    if (msg && msg !== f.target) p(`      ${fold(msg, "        ", 6)}`);
    if (f.fix) p(`      ${c.green("fix:")} ${fold(f.fix, "        ", 11)}${f.fixNote ? c.gray(`  (${f.fixNote})`) : ""}`);
  }
  if (locked && locked.total > n) {
    p();
    p(`  ${c.yellow(sym.warn)} ${fold(`The free view: ${n} of ${locked.total} findings in full. What the others are and how to fix them come with a free genclass.dev account: npx genclass login. Your coding agent can fix ${n === 1 ? "this one" : `these ${n}`} now:`, "    ", 4)}`);
    p(`    ${c.cyan(`npx genclass fix ${rep.url}`)}`);
  }
  const notes = (rep.notes ?? []).filter((note) => !(nothing && / not measured: /.test(note)));
  if (notes.length) {
    p();
    for (const note of notes) p(c.gray(`  note: ${fold(note, "        ", 8)}`));
  }
  p();
  if (rep.ranAt === "local") p(c.gray(`  Score: ${rep.score.basis}. Accessibility, speed and security too: add --hosted.`));
  else p(c.gray(`  Full report: ${rep.fullReport}`));
  p();
  return lines.join("\n");
}

// ------------------------------------------------------------------------------------------------- run

/** `scan` / `audit`: returns the exit code. */
export async function run(cmd, argv) {
  let o;
  let url;
  try {
    o = parseArgs(argv);
    if (o.help) {
      out(USAGE);
      return 0;
    }
    if (!o.url) throw new UsageError(`${cmd} needs a URL`);
    if (o.hosted && o.local) throw new UsageError("--hosted and --local contradict each other");
    url = normaliseUrl(o.url);
  } catch (e) {
    if (e instanceof UsageError) {
      err(`${NAME} ${cmd}: ${e.message}\n\n${USAGE}`);
      return 2;
    }
    throw e;
  }
  // before anything is loaded here or sent to the hosted check
  if (isGovernmentHost(url)) {
    err(`${NAME} ${cmd}: ${GOV_MESSAGE} (${new URL(url).hostname})`);
    return 2;
  }
  const say = (s) => err(c.gray(s));
  const notes = [];
  let rep = null;
  try {
    let hosted = o.hosted;
    if (!hosted) {
      const pw = findPlaywright(o.cwd);
      let missing = pw ? null : "Playwright is not installed here";
      let install = `npm i -D playwright && ${INSTALL_LINE}`;
      if (pw) {
        const r = await scanLocal(pw, url, o, notes);
        if (r.missing) {
          missing = r.reason;
          if (r.install) install = r.install;
        } else if (r.gov) {
          err(`${NAME} ${cmd}: ${url} led to a government site, so nothing it showed is reported. ${GOV_MESSAGE}`);
          return 2;
        } else rep = localReport(url, r.views, r.browser, notes);
      }
      if (missing) {
        err(`${c.yellow(sym.warn)} ${missing}, so this scan cannot run on this computer. To run it locally:`);
        err(`    ${install}`);
        if (o.local) {
          err(`${NAME} ${cmd}: --local: not scanned (without --local, a public page is checked on the genclass.dev page check instead).`);
          return 2;
        }
        if (privateHost(url)) {
          err(`${NAME} ${cmd}: ${new URL(url).host} is a local address, which the hosted page check cannot reach (and is never sent to it); install Playwright as above.`);
          return 2;
        }
        say(`  Checking it on the genclass.dev page check instead (the URL is sent to ${hostedTarget().base.replace(/^https?:\/\//, "")}; it runs more checks, takes about a minute).`);
        hosted = true;
      }
    }
    if (hosted) {
      if (privateHost(url)) {
        // a host CLI (genclass) asks for the hosted check itself, so the way to a local run there is --local
        err(`${NAME} ${cmd}: ${new URL(url).host} is a local address: the hosted page check cannot reach it and it is never sent there. ${HOST_CLI ? "Add --local" : "Run without --hosted"} to check it on this machine (needs Playwright's Chromium: ${INSTALL_LINE}).`);
        return 2;
      }
      const tty = process.stderr.isTTY;
      const got = await fetchHosted(url, o, (step) => {
        if (tty && !o.json) process.stderr.write(`\r\x1b[K  ${c.gray(`hosted check: ${step}`)}`);
      });
      if (tty && !o.json) process.stderr.write("\r\x1b[K");
      if (got.error) {
        err(`${NAME} ${cmd}: ${got.error}`);
        return 2;
      }
      rep = hostedReport(url, got.report, got.base);
    }
  } catch (e) {
    err(`${NAME} ${cmd}: ${e?.message || e}`);
    return 2;
  }
  if (o.json) out(JSON.stringify(rep, null, 2));
  else out(formatReport(rep));
  if (rep.blocked || !rep.views.some((v) => v.ok)) {
    const why = rep.views.map((v) => v.error).filter(Boolean)[0] || (rep.partial?.timedOut ? "the page did not finish loading within the page check's time" : "the page did not load");
    if (!o.json) err(`${NAME} ${cmd}: nothing was measured${rep.blocked ? "" : `: ${why}`}`);
    return 2;
  }
  return rep.findings.length ? 1 : 0;
}
