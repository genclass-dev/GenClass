// The public sample dashboard (genclass.dev/dashboard/sample): simulated stats for a storefront, generated on each
// request relative to the current time, so the page always shows a full period. Nothing is stored and no real
// project is involved; the project name says it is simulated. Deterministic per day (a seeded generator), so a
// refresh does not reshuffle the chart. It shows the "possible issues" tier too (lower confidence, never counted as
// problems), with its own simulated counts, and interaction analytics (page views, time on page, scroll depth, clicks,
// rage and dead clicks per element; visits, their sources, devices, countries, entry and exit pages, and two funnels),
// as an app that turned them on would, and the measured visual checks (runtime 0.3.0-beta.5) with their runtime fixes,
// as an app with `visual: { on: true, fix: true }` in guard mode sends them.

import { dayKey, hourKey, RANGES, type Range, type Stats } from "./dashboard.js";
import type { BreakingItem, IssueCause } from "./platform/api.js";
import { impactOf, type IssueDetail, type IssueSample, type IssueSummary } from "./platform/issues.js";
import type { LogHour, LogLine } from "./platform/logs.js";
import type { MetricInfo, MetricPeriod } from "./platform/metrics.js";
import type { PCrumb, PSpan } from "./platform/model.js";
import type { MonitorRun, MonitorView } from "./platform/monitors.js";
import { rate, type PageSpeed, type PerfRegression, type SlowRoutes, type SpeedCause, type SpeedPart, type VitalSpeed } from "./platform/perf.js";
import type { ReleaseView } from "./platform/releases.js";
import type { MappedFrame, SourceMapInfo } from "./platform/sourcemaps.js";
import { analyse, type TraceService, type TraceSpan, type TraceSummary, type TraceView } from "./platform/traces.js";
import type { UpstreamView } from "./platform/upstream.js";
import { goodNews, sourceName, whoOf, type WinStats, type WinVisit } from "./wins.js";

export const SAMPLE_SECRET = "sample";
export const SAMPLE_PROJECT = { name: "Sample storefront (simulated data)", token: "gc_SAMPLEsampleSAMPLE00", created: "2026-10-01T00:00:00.000Z" };

function rng(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

const TYPES: [string, number, [string, number][]][] = [
  ["duplicate", 2.6, [["/checkout", 0.58], ["/cart", 0.32], ["/products/:id", 0.1]]],
  ["stale", 1.7, [["/search", 0.75], ["/products", 0.25]]],
  ["failing", 1.0, [["/products/:id", 0.62], ["/", 0.38]]],
  ["slow", 0.7, [["/products/:id", 1]]],
  ["conflict", 0.45, [["/cart", 1]]],
  ["transient", 0.35, [["/checkout", 1]]],
];
const ACT = { duplicate: "coalesce", stale: "discard" } as Record<string, string>;
/** The lower-confidence tier: per type, a daily rate and where it shows up (simulated). */
const POSSIBLE: [string, number, [string, number][]][] = [
  ["stale", 1.3, [["/search", 0.6], ["/products", 0.4]]],
  ["slow", 1.1, [["/products/:id", 0.7], ["/checkout", 0.3]]],
  ["duplicate", 0.8, [["/cart", 0.6], ["/account", 0.4]]],
  ["overload", 0.5, [["/search", 1]]],
  ["failing", 0.3, [["/orders", 1]]],
];

/** Measured visual checks (simulated): per check kind, a daily rate and where it shows up. */
const CHECKS: [string, number, [string, number][]][] = [
  ["scroll-lock-stuck", 1.5, [["/products/:id", 0.7], ["/", 0.3]]],
  ["text-invisible", 1.1, [["/checkout", 1]]],
  ["image-broken", 0.9, [["/products", 0.6], ["/products/:id", 0.4]]],
  ["click-blocked", 0.5, [["/cart", 1]]],
];
/** The share of each fixable kind's findings that got a runtime fix (the others had no inline declaration to remove). */
const CHECK_FIXED: Record<string, number> = { "scroll-lock-stuck": 0.8, "text-invisible": 0.6 };

/** Interaction analytics per page (simulated): share of page views, average engaged seconds, share reaching 25/50/75/100 %. */
const IX_PAGES: [string, number, number, number[]][] = [
  ["/", 0.27, 38, [0.88, 0.63, 0.41, 0.24]],
  ["/products", 0.2, 52, [0.92, 0.74, 0.52, 0.31]],
  ["/products/:id", 0.22, 71, [0.95, 0.78, 0.49, 0.27]],
  ["/search", 0.11, 44, [0.83, 0.55, 0.3, 0.16]],
  ["/cart", 0.09, 63, [0.97, 0.9, 0.81, 0.74]],
  ["/checkout", 0.06, 118, [0.99, 0.94, 0.86, 0.79]],
  ["/account", 0.03, 35, [0.9, 0.71, 0.5, 0.42]],
  ["/orders", 0.02, 29, [0.93, 0.66, 0.45, 0.37]],
];
/** Navigation (simulated, ANALYTICS.md section 11): steps per 100 page views with seconds before the step, paths per 100 page loads, first interactions. */
const IX_STEPS: [string, string, number, number][] = [
  ["/", "/products", 14, 31],
  ["/products", "/products/:id", 12, 44],
  ["/products/:id", "/cart", 5, 63],
  ["/", "/search", 6, 18],
  ["/search", "/products/:id", 5, 27],
  ["/cart", "/checkout", 4, 41],
  ["/products/:id", "/products", 4, 52],
  ["/checkout", "/orders", 1.5, 96],
];
const IX_PATHS: [string, number][] = [
  ["/", 34],
  ["/ > /products > /products/:id", 9],
  ["/products/:id", 8],
  ["/ > /search > /products/:id", 5],
  ["/ > /products > /products/:id > /cart > /checkout", 3],
  ["/products/:id > /cart > /checkout > /orders", 1.5],
];
const IX_FIRST: [string, string, number][] = [
  ["/", 'a[href="/products"]', 0.41],
  ["/products", '[data-genclass-name="filter-size"]', 0.38],
  ["/products/:id", '[data-genclass-name="add-to-cart"]', 0.36],
  ["/search", "input#q", 0.71],
  ["/cart", "button.qty-plus", 0.33],
  ["/checkout", "input#email", 0.68],
];
/** Clicks per 100 page views (simulated), and rage and dead clicks per 1,000, per page and element key. */
const IX_CLICKS: [string, string, number][] = [
  ["/", 'a[href="/products"]', 21],
  ["/", '[data-genclass-name="hero-shop"]', 17],
  ["/", "nav > ul > li:nth-of-type(3) > a", 6],
  ["/products", 'a[href="/products/:id"]', 58],
  ["/products", "button.filter-toggle", 9],
  ["/products/:id", '[data-genclass-name="add-to-cart"]', 34],
  ["/products/:id", "img.gallery-main", 26],
  ["/search", "input#q", 41],
  ["/cart", "button.qty-plus", 19],
  ["/cart", "button.promo-apply", 8],
  ["/checkout", "button#pay", 63],
];
const IX_RAGE: [string, string, number][] = [
  ["/checkout", "button#pay", 4.1],
  ["/products/:id", "img.gallery-main", 2.6],
];
const IX_DEAD: [string, string, number][] = [
  ["/cart", "button.promo-apply", 6.2],
  ["/account", "button#save-address", 1.4],
];

/** Visits (simulated): shares of the visits that started in the period, per source, device, browser, OS and country. */
const IX_SHARES: Record<string, [string, number][]> = {
  ix_ref: [["(direct)", 0.36], ["google.com", 0.27], ["news.ycombinator.com", 0.09], ["chatgpt.com", 0.04], ["perplexity.ai", 0.01], ["t.co", 0.07], ["duckduckgo.com", 0.04], ["reddit.com", 0.04], ["bing.com", 0.03], ["(other)", 0.05]],
  ix_utm_source: [["newsletter", 0.06], ["producthunt", 0.03]],
  ix_utm_medium: [["email", 0.06], ["social", 0.03]],
  ix_utm_campaign: [["autumn-sale", 0.06], ["launch", 0.03]],
  ix_device: [["desktop", 0.58], ["mobile", 0.37], ["tablet", 0.05]],
  ix_browser: [["Chrome", 0.61], ["Safari", 0.24], ["Edge", 0.06], ["Firefox", 0.06], ["Samsung Internet", 0.02], ["Other", 0.01]],
  ix_os: [["Windows", 0.31], ["iOS", 0.27], ["macOS", 0.21], ["Android", 0.15], ["Linux", 0.04], ["ChromeOS", 0.01], ["Other", 0.01]],
  ix_country: [["US", 0.38], ["DE", 0.09], ["GB", 0.08], ["IN", 0.07], ["CA", 0.05], ["FR", 0.05], ["NL", 0.03], ["BR", 0.03], ["AU", 0.03], ["(unknown)", 0.01]],
  ix_returning: [["new", 0.64], ["returning", 0.36]],
};
const ENTRY: [string, number][] = [["/", 0.46], ["/products/:id", 0.24], ["/products", 0.14], ["/search", 0.09], ["/account", 0.04], ["/orders", 0.03]];
const EXIT: [string, number][] = [["/products/:id", 0.31], ["/", 0.22], ["/checkout", 0.15], ["/cart", 0.12], ["/products", 0.1], ["/search", 0.07], ["/orders", 0.03]];
/** Funnels (simulated): per step, the share of visits that reached it in order. */
const FUNNELS: [string, string[], number[]][] = [
  ["Checkout", ["/products/:id", "/cart", "/checkout"], [0.52, 0.19, 0.09]],
  ["Search to product", ["/search", "/products/:id"], [0.17, 0.11]],
];

function split(n: number, routes: [string, number][], into: (route: string, c: number) => void): void {
  let left = n;
  routes.forEach(([route, f], i) => {
    const c = i === routes.length - 1 ? left : Math.min(left, Math.max(1, Math.round(n * f)));
    left -= c;
    if (c > 0) into(route, c);
  });
}

export function sampleStats(rangeParam: string | null, now: Date): Stats {
  const range: Range = rangeParam && (RANGES as string[]).includes(rangeParam) ? (rangeParam as Range) : "7d";
  const hourly = range === "24h";
  const span = hourly ? 24 : range === "7d" ? 7 : 30;
  const step = hourly ? 3_600_000 : 86_400_000;
  const buckets: string[] = [];
  for (let i = span - 1; i >= 0; i--) buckets.push(hourly ? hourKey(new Date(now.getTime() - i * step)) : dayKey(new Date(now.getTime() - i * step)));
  const scale = hourly ? 1 / 10 : 1;
  const tot: Record<string, number> = {};
  const typeSeries = buckets.map((b) => {
    const r = rng([...b].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7));
    const counts: Record<string, number> = {};
    for (const [k, w] of TYPES) {
      const n = hourly ? (r() < w / 7 ? 1 + (r() < 0.25 ? 1 : 0) : 0) : Math.max(0, Math.round(w * (0.35 + r() * 1.3)));
      if (n) {
        counts[k] = n;
        tot[k] = (tot[k] ?? 0) + n;
      }
    }
    return { bucket: b, counts };
  });
  const detections = Object.values(tot).reduce((a, b) => a + b, 0);
  const issue: { key: string; count: number }[] = [];
  const byRoute: Record<string, number> = {};
  for (const [k, , routes] of TYPES) {
    const n = tot[k] ?? 0;
    if (n) {
      split(n, routes, (route, c) => {
        issue.push({ key: `${k}\t${route}`, count: c });
        byRoute[route] = (byRoute[route] ?? 0) + c;
      });
    }
  }
  // possible issues: their own draw per bucket, their own counters
  const ptot: Record<string, number> = {};
  const possibleBy = buckets.map((b) => {
    const r = rng([...b].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 101));
    let n = 0;
    for (const [k, w] of POSSIBLE) {
      const x = hourly ? (r() < w / 8 ? 1 : 0) : Math.max(0, Math.round(w * (0.3 + r() * 1.4)));
      if (x) {
        ptot[k] = (ptot[k] ?? 0) + x;
        n += x;
      }
    }
    return n;
  });
  const possible = Object.values(ptot).reduce((a, b) => a + b, 0);
  const pissue: { key: string; count: number }[] = [];
  const pRoute: Record<string, number> = {};
  for (const [k, , routes] of POSSIBLE) {
    const n = ptot[k] ?? 0;
    if (n) {
      split(n, routes, (route, c) => {
        pissue.push({ key: `${k}\t${route}`, count: c });
        pRoute[route] = (pRoute[route] ?? 0) + c;
      });
    }
  }
  // measured visual checks: their own draw per bucket, their own counters (never in detections)
  const ctot: Record<string, number> = {};
  const checkSeries = buckets.map((b) => {
    const r = rng([...b].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 211));
    const counts: Record<string, number> = {};
    for (const [k, w] of CHECKS) {
      const n = hourly ? (r() < w / 7 ? 1 : 0) : Math.max(0, Math.round(w * (0.35 + r() * 1.3)));
      if (n) {
        counts[k] = n;
        ctot[k] = (ctot[k] ?? 0) + n;
      }
    }
    return { bucket: b, counts };
  });
  const checks = Object.values(ctot).reduce((a, b) => a + b, 0);
  const cissue: { key: string; count: number }[] = [];
  for (const [k, , routes] of CHECKS) if (ctot[k]) split(ctot[k]!, routes, (route, c) => cissue.push({ key: `${k}\t${route}`, count: c }));
  const fixesApplied = Object.entries(CHECK_FIXED).reduce((a, [k, f]) => a + Math.round((ctot[k] ?? 0) * f), 0);
  const perBucket = hourly ? 11 : 262;
  const r = rng(span * 17 + Math.floor(now.getTime() / 86_400_000));
  const series = buckets.map((b, i) => {
    const sessions = Math.round(perBucket * (0.82 + r() * 0.36));
    // a page load plus its in-app route changes
    const ix_views = Math.round(sessions * 1.36);
    return { bucket: b, sessions, decisions: Math.round(perBucket * 0.66 * (0.8 + r() * 0.4)), detections: Object.values(typeSeries[i]!.counts).reduce((a, x) => a + x, 0), acted: 0, possible: possibleBy[i]!, checks: Object.values(checkSeries[i]!.counts).reduce((a, x) => a + x, 0), ix_views, ix_sessions: Math.round(ix_views / 2.6) };
  });
  const visitCount = series.reduce((a, s) => a + s.ix_sessions, 0);
  const shareOf = (list: [string, number][]) => list.map(([key, f]) => ({ key, count: Math.max(1, Math.round(visitCount * f)) }));
  const sessions = series.reduce((a, s) => a + s.sessions, 0);
  const views = series.reduce((a, s) => a + s.ix_views, 0);
  const ixViews = IX_PAGES.map(([route, share, secs, reach]) => ({ route, n: Math.round(views * share), secs, reach }));
  const engagedMs = ixViews.reduce((a, p) => a + p.n * p.secs * 1000, 0);
  const per = (list: [string, string, number][], unit: number) => list.map(([route, k, rate]) => ({ key: `${route}\t${k}`, count: Math.max(1, Math.round((views * rate) / unit)) }));
  const ixClick = per(IX_CLICKS, 100), ixRage = per(IX_RAGE, 1000), ixDead = per(IX_DEAD, 1000);
  const total = (l: { count: number }[]) => l.reduce((a, x) => a + x.count, 0);
  const steps = IX_STEPS.map(([a, b, rate, secs]) => ({ key: `${a}\t${b}`, count: Math.round((views * rate) / 100), secs }));
  const entries = Math.max(1, views - total(steps));
  const viewsOf = (r0: string) => ixViews.find((p) => p.route === r0)?.n ?? 0;
  const entryOf = (r0: string) => Math.max(0, viewsOf(r0) - steps.filter((x) => x.key.endsWith(`\t${r0}`)).reduce((a, x) => a + x.count, 0));
  const exitOf = (r0: string) => Math.round(Math.max(0, viewsOf(r0) - steps.filter((x) => x.key.startsWith(`${r0}\t`)).reduce((a, x) => a + x.count, 0)) * 0.86);
  const ixEntry = ixViews.map((p) => ({ key: p.route, count: entryOf(p.route) }));
  const ixExit = ixViews.map((p) => ({ key: p.route, count: exitOf(p.route) }));
  const ixFirst = IX_FIRST.map(([r0, k, rate]) => ({ key: `${r0}\t${k}`, count: Math.round(viewsOf(r0) * rate) }));
  const coalesce = Math.round((tot.duplicate ?? 0) * 0.55), discard = Math.round((tot.stale ?? 0) * 0.4);
  const interventions = coalesce + discard;
  // the series' acted: the interventions spread over the buckets where the repeats and stale responses happened
  const actable = typeSeries.map((b) => (b.counts.duplicate ?? 0) + (b.counts.stale ?? 0));
  const actTotal = actable.reduce((a, x) => a + x, 0);
  let left = interventions;
  series.forEach((s, i) => {
    const n = i === series.length - 1 ? left : Math.min(left, actTotal ? Math.round((interventions * actable[i]!) / actTotal) : 0);
    s.acted = n;
    left -= n;
  });
  const undone = interventions > 6 ? 1 : 0;
  const ready = Math.round(sessions * 0.968), failed = Math.max(1, Math.round(sessions * 0.004));
  const recent: Record<string, unknown>[] = [];
  const rr = rng(Math.floor(now.getTime() / 600_000));
  const weighted = TYPES.flatMap(([k, w]) => Array(Math.max(1, Math.round(w * 4))).fill(k) as string[]);
  for (let i = 0; i < 24; i++) {
    const d = weighted[Math.floor(rr() * weighted.length)]!;
    const routes = TYPES.find((t) => t[0] === d)![2];
    const route = routes[Math.floor(rr() * routes.length)]![0];
    const acted = !!ACT[d] && rr() < 0.5;
    recent.push({
      t: new Date(now.getTime() - (i * 41 + Math.floor(rr() * 25)) * 60_000).toISOString(),
      route, fn: null,
      trigger: d === "duplicate" ? "request" : d === "stale" ? "delivery" : d === "conflict" ? "mutation" : "failure",
      diagnosis: d, action: ACT[d] ?? "deliver", ran: acted ? ACT[d] : "send",
      confidence: Math.round((0.82 + rr() * 0.17) * 100) / 100, mode: "guard", executed: true, acted, kind: acted ? "acted" : "detect",
    });
  }
  const from = buckets[0]!;
  const breakdowns: Stats["breakdowns"] = {
    detect_diagnosis: Object.entries(tot).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count),
    detect_issue: issue,
    detect_route: Object.entries(byRoute).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count),
    possible_diagnosis: Object.entries(ptot).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count),
    possible_issue: pissue,
    possible_route: Object.entries(pRoute).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count),
    page_route: ["/", "/products", "/products/:id", "/search", "/cart", "/checkout", "/account", "/orders"].map((key, i) => ({ key, count: Math.round(sessions / (i + 2)) })),
    intervention: [{ key: "coalesce", count: coalesce }, { key: "discard", count: discard }].filter((x) => x.count > 0),
    action_outcome: [{ key: "applied", count: interventions }, ...(undone ? [{ key: "undone", count: undone }] : [])],
    mode: [{ key: "guard", count: sessions }],
    backend: [{ key: "webgpu", count: Math.round(ready * 0.83) }, { key: "wasm", count: ready - Math.round(ready * 0.83) }],
    model_error_events: [{ key: "model card download failed: HTTP 429", count: Math.ceil(failed * 0.6) }, { key: "timeout", count: Math.floor(failed * 0.4) }].filter((x) => x.count > 0),
    runtime: [{ key: "0.3.0", count: sessions }],
    model_version: [{ key: "2.0.0-rc4t", count: sessions }],
    trigger: [{ key: "request", count: 610 }, { key: "delivery", count: 390 }, { key: "failure", count: 180 }],
    latency_bucket: [{ key: "<50 ms", count: 60 }, { key: "100-250 ms", count: 820 }, { key: "250-500 ms", count: 290 }],
    host: [{ key: "shop.example", count: sessions }],
    ix_views: ixViews.map((p) => ({ key: p.route, count: p.n })),
    ix_engaged_ms: ixViews.map((p) => ({ key: p.route, count: p.n * p.secs * 1000 })),
    ix_scroll: ixViews.flatMap((p) => [25, 50, 75, 100].map((m, i) => ({ key: `${p.route}\t${m}`, count: Math.round(p.n * p.reach[i]!) }))),
    ix_click: ixClick.sort((a, b) => b.count - a.count),
    ix_rage: ixRage.sort((a, b) => b.count - a.count),
    ix_dead: ixDead.sort((a, b) => b.count - a.count),
    ix_entry: ixEntry.sort((a, b) => b.count - a.count),
    ix_exit: ixExit.sort((a, b) => b.count - a.count),
    ix_nav: steps.map(({ key, count }) => ({ key, count })).sort((a, b) => b.count - a.count),
    ix_nav_ms: steps.map(({ key, count, secs }) => ({ key, count: count * secs * 1000 })),
    ix_arrive: [
      ...[["load", 0.78], ["push", 0.15], ["back", 0.04], ["back_forward", 0.02], ["reload", 0.01]].map(([k, f]) => ({ key: k as string, count: Math.round(views * (f as number)) })),
      ...ixViews.map((p) => ({ key: `${p.route}\tback`, count: Math.round(p.n * 0.04) })),
    ],
    ix_first: ixFirst.sort((a, b) => b.count - a.count),
    ix_first_n: IX_FIRST.map(([r0]) => ({ key: r0, count: Math.round(viewsOf(r0) * 0.8) })),
    ix_first_ms: IX_FIRST.map(([r0], i) => ({ key: r0, count: Math.round(viewsOf(r0) * 0.8) * (3200 + 1700 * i) })),
    ix_path: IX_PATHS.map(([key, rate]) => ({ key, count: Math.round((entries * rate) / 100) })),
    ...Object.fromEntries(Object.entries(IX_SHARES).map(([m, list]) => [m, shareOf(list)])),
    check_kind: Object.entries(ctot).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count),
    check_issue: cissue.sort((a, b) => b.count - a.count),
    check_fix: [{ key: "applied", count: fixesApplied }, ...(fixesApplied > 4 ? [{ key: "undone", count: 1 }] : [])].filter((x) => x.count > 0),
    check_tier: [{ key: "full", count: Math.round(sessions * 0.93) }, { key: "light", count: Math.round(sessions * 0.07) }],
    visual_setting: [{ key: "on", count: sessions }],
  };
  const out: Stats = {
    name: SAMPLE_PROJECT.name,
    token: SAMPLE_PROJECT.token,
    created: SAMPLE_PROJECT.created,
    lastEvent: new Date(now.getTime() - 3 * 60_000).toISOString(),
    range,
    from: hourly ? `${from}:00:00.000Z` : `${from}T00:00:00.000Z`,
    generated: now.toISOString(),
    totals: {
      sessions, decisions: series.reduce((a, s) => a + s.decisions, 0), detections, acted: interventions, executed: interventions, interventions,
      model_ready: ready, model_load_failed: failed, modelLoadAvgMs: 1340, latency_ms_n: Math.round(sessions * 0.66), latencyAvgMs: 168, failOpens: Math.round(sessions * 0.011), modelErrors: failed,
      detectionsWithPage: detections, possible, possibleWithPage: possible, hidden_skipped: Math.round(sessions * 0.05), model_dropped: hourly ? 0 : Math.round(sessions * 0.002), telemetry_dropped: 0,
      ix_views: views, ix_engaged_ms: engagedMs, ix_click: total(ixClick), ix_rage: total(ixRage), ix_dead: total(ixDead), ix_sessions: visitCount,
      ix_entry: total(ixEntry), ix_exit: total(ixExit),
      checks, checksWithPage: checks, check_loads: sessions, visual_fix: sessions, check_ms: Math.round(sessions * 38),
    },
    breakdowns,
    distinct: Object.fromEntries(Object.entries(breakdowns).map(([k, v]) => [k, v.length])),
    series,
    typeSeries,
    checkSeries,
    previous: { sessions: Math.round(sessions * 0.94), detections: Math.round(detections * 1.15), acted: Math.max(0, interventions - 2), checks: Math.round(checks * 1.3), ix_views: Math.round(views * 0.91), ix_sessions: Math.round(visitCount * 0.88) },
    recent,
    agent: sampleAgent(now),
    visits: { sessions: visitCount, pages: views, bounces: Math.round(visitCount * 0.41), entry: shareOf(ENTRY), exit: shareOf(EXIT) },
    funnels: FUNNELS.map(([name, steps, f]) => ({ name, steps, counts: f.map((x) => Math.round(visitCount * x)) })),
    wins: sampleWins(visitCount, breakdowns.ix_ref!, now, buckets[0]!, hourly),
  };
  out.good = goodNews(out);
  return out;
}

/** The sample app's good news (simulated): two pages its owner named, the visits that reached them, and named sources. */
function sampleWins(visits: number, refs: { key: string; count: number }[], now: Date, from: string, hourly: boolean): WinStats {
  const of = (f: number) => Math.max(1, Math.round(visits * f));
  const ago = (min: number) => new Date(now.getTime() - min * 60_000).toISOString();
  const seen = (v: Omit<WinVisit, "who">): WinVisit => ({ ...v, who: whoOf(v) });
  const recent = [
    seen({ kind: "purchase", name: null, step: "/orders/thank-you", at: ago(38), source: "chatgpt.com", country: "CA", again: false }),
    seen({ kind: "signup", name: null, step: "/welcome", at: ago(64), source: "google.com", country: "DE", again: false }),
    seen({ kind: "purchase", name: null, step: "/orders/thank-you", at: ago(171), source: "(direct)", country: "US", again: true }),
  ];
  return {
    config: { pages: [{ kind: "purchase", step: "/orders/thank-you" }, { kind: "signup", step: "/welcome" }], no: [] },
    guesses: [],
    counts: [
      { kind: "purchase", steps: ["/orders/thank-you"], name: null, count: of(0.031), previous: of(0.024), latest: recent[0]! },
      { kind: "signup", steps: ["/welcome"], name: null, count: of(0.045), previous: of(0.041), latest: recent[1]! },
    ],
    recent,
    sources: refs.flatMap(({ key, count }) => {
      const s = sourceName(key);
      return s ? [{ name: s.name, kind: s.kind, count, wins: Math.round(count * (s.kind === "ai" ? 0.06 : 0.03)) }] : [];
    }).sort((a, b) => b.count - a.count),
    first: new Date(Date.parse(hourly ? `${from}:00:00.000Z` : `${from}T00:00:00.000Z`) - 60 * 86_400_000).toISOString(),
    comparable: true,
    before: Math.round(visits * 0.88),
    capped: false,
    reached: [],
  };
}

/**
 * What a coding agent reported on the sample app: one problem proven fixed and closed (after a first fix that did not
 * hold), one reproduced and tested, one found; and the log those steps left, newest first.
 */
function sampleAgent(now: Date): Stats["agent"] {
  const t = (minAgo: number) => new Date(now.getTime() - minAgo * 60_000).toISOString();
  const findings: Stats["agent"]["findings"] = [
    { id: "f3", kind: "stale-write", route: "/search", found: t(310), explained: t(245), replayed: t(42), reproduced: false, reproducedN: 2, tested: t(240), proven: t(42), closed: true, updated: t(42) },
    { id: "f7", kind: "duplicate-request", route: "/checkout", found: t(95), explained: t(72), replayed: t(80), reproduced: true, reproducedN: 1, tested: t(70), proven: null, closed: false, updated: t(70) },
    { id: "f9", kind: "error", route: "/products/:id", found: t(12), explained: null, replayed: null, reproduced: null, reproducedN: 0, tested: null, proven: null, closed: false, updated: t(12) },
  ];
  const f3 = { id: "f3", kind: "stale-write", route: "/search" };
  const f7 = { id: "f7", kind: "duplicate-request", route: "/checkout" };
  const none = { id: null, kind: null, route: null };
  const row = (minAgo: number, t2: string, f: { id: string | null; kind: string | null; route: string | null }, x: Partial<Stats["agent"]["log"][number]> = {}): Stats["agent"]["log"][number] => ({
    at: t(minAgo), t: t2, id: f.id, kind: f.kind, route: f.route, reproduced: null, runs: null, races: null, what: null, ...x,
  });
  const log: Stats["agent"]["log"] = [
    row(12, "found", { id: "f9", kind: "error", route: "/products/:id" }),
    row(42, "replay", f3, { reproduced: false }),
    row(55, "armed", f3),
    row(70, "test", f7),
    row(72, "explain", f7),
    row(80, "replay", f7, { reproduced: true }),
    row(85, "armed", f7),
    row(95, "found", f7),
    row(120, "replay", f3, { reproduced: true }),
    row(130, "armed", f3),
    row(180, "explore", { ...none, route: "/search" }, { runs: 8, races: 1 }),
    row(240, "test", f3),
    row(245, "explain", f3),
    row(290, "replay", f3, { reproduced: true }),
    row(300, "armed", f3),
    row(310, "found", f3),
  ];
  return { findings, counts: { found: 3, reproduced: 2, tested: 2, proven: 1 }, stages: { found: 3, explained: 2, reproduced: 2, fixed: 1, closed: 1, open: 2, continued: 1 }, log, last: t(12) };
}

// --------------------------------------------------------------------------------------------- the platform's views

/** One answer of GET .../platform/issues/<id> (src/platform/api.ts issueOne). */
export interface SampleIssueAnswer {
  issue: IssueDetail;
  frames: MappedFrame[];
  mapped: number;
  traceId: string | null;
  trace: string | null;
  recording: { id: string; at: number | null } | null;
}

/** The overview's answer (src/platform/api.ts overview), as the sample storefront's. */
export interface SampleOverview {
  app: { id: string | null; name: string };
  generated: string;
  happening: { errors24h: number; issuesOpen: number; newIssues24h: number; regressed7d: number; tracesKept1h: number; sessions24h?: number };
  breaking: BreakingItem[];
  cause: IssueCause[];
  fixed: {
    resolved7d: number;
    resolvedByPerson7d: number | null;
    closedQuiet7d: number | null;
    resolved: { id: string; title: string; culprit: string; resolvedAt: string | null; resolvedBy: string | null; release: string | null; link: string }[];
    corrections7d: number;
  };
  attention: BreakingItem[];
}

/**
 * Every answer the dashboard's platform views read (src/platform/ui.ts), for the sample storefront: the answers of
 * src/platform/api.ts's resources, built from the stores' own types. On the sample dashboard the platform routes
 * answer { sample: true } and the views read these instead (with the filters applied in the page).
 */
export interface SamplePlatform {
  overview: SampleOverview;
  /** Every issue, whatever its status; the view filters and sorts them as the route does. */
  issues: IssueSummary[];
  counts: { open: number; new24h: number; regressed7d: number; unhandledOpen: number; overflow: number };
  issue: Record<string, SampleIssueAnswer>;
  traces: TraceSummary[];
  usage: { hour: string; kept: number; dropped: number; budget: number; share: number };
  trace: Record<string, TraceView>;
  /** Page speed for every device together ("") and per device. */
  speed: Record<"" | "mobile" | "tablet" | "desktop", PageSpeed>;
  slow: { server: SlowRoutes; browser: SlowRoutes };
  regressions: PerfRegression[];
  /** Newest first. */
  logs: LogLine[];
  hours: LogHour[];
  metrics: MetricInfo[];
  metric: Record<string, { hour: MetricPeriod[]; day: MetricPeriod[] }>;
  monitors: MonitorView[];
  releases: ReleaseView[];
  sourcemaps: { maps: SourceMapInfo[]; count: number; bytes: number };
  upstream: UpstreamView;
}

const MIN_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
const LINK = "/api/projects/sample/platform/";
const RELEASES = ["shop@2.14.0", "shop@2.13.2", "shop@2.13.1"] as const;

/** A fixed id of `len` hex characters from a name (FNV-1a, salted per 8 characters): the same name, the same id. */
function hexOf(name: string, len: number): string {
  let out = "";
  for (let salt = 0; out.length < len; salt++) {
    let h = 0x811c9dc5 ^ salt;
    for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 0x01000193);
    out += (h >>> 0).toString(16).padStart(8, "0");
  }
  return out.slice(0, len);
}

/** Days of a trend ending today: the counts given for the last days, zeros before them. */
const trendOf = (last: number[]): number[] => [...new Array(Math.max(0, 14 - last.length)).fill(0), ...last.slice(-14)];

interface SpanDef {
  id: string;
  parent?: string;
  name: string;
  kind: PSpan["kind"];
  op?: string;
  /** Ms from the trace's start, and the duration. */
  at: number;
  ms: number;
  error?: boolean;
  service: string;
  attrs?: PSpan["attrs"];
}

/** A sample trace from its spans: the list's row and the view (tree order, depth, offset, own time, services, checks). */
function sampleTrace(key: string, start: number, defs: SpanDef[], release: string): { summary: TraceSummary; view: TraceView } {
  const traceId = hexOf(`trace ${key}`, 32);
  const sid = (id: string): string => hexOf(`span ${key} ${id}`, 16);
  const spans: PSpan[] = defs.map((d) => ({
    traceId,
    spanId: sid(d.id),
    ...(d.parent ? { parentId: sid(d.parent) } : {}),
    name: d.name,
    kind: d.kind,
    ...(d.op ? { op: d.op } : {}),
    start: start + d.at,
    ms: d.ms,
    status: d.error ? ("error" as const) : ("ok" as const),
    service: d.service,
    ...(d.attrs ? { attrs: d.attrs } : {}),
  }));
  const kids = (parent: string | undefined): SpanDef[] => defs.filter((d) => d.parent === parent).sort((a, b) => a.at - b.at);
  const ordered: TraceSpan[] = [];
  const walk = (d: SpanDef, depth: number): void => {
    const children = kids(d.id);
    // own time: its duration less the union of its children's time inside it
    let covered = 0;
    let reach = d.at;
    for (const c of children) {
      const from = Math.max(reach, c.at);
      const to = Math.min(d.at + d.ms, c.at + c.ms);
      if (to > from) covered += to - from;
      reach = Math.max(reach, to);
    }
    const s = spans[defs.indexOf(d)]!;
    ordered.push({ ...s, depth, offset: d.at, self: Math.max(0, d.ms - covered), ...(d.parent ? { under: sid(d.parent) } : {}) });
    for (const c of children) walk(c, depth + 1);
  };
  for (const r of kids(undefined)) walk(r, 0);
  const root = defs.find((d) => !d.parent)!;
  const end = Math.max(...defs.map((d) => d.at + d.ms));
  const byService = new Map<string, TraceService>();
  for (const s of ordered) {
    const name = s.service ?? "";
    const sv = byService.get(name) ?? { name, spans: 0, errors: 0, ms: 0, release, environment: "production" };
    sv.spans++;
    if (s.status === "error") sv.errors++;
    sv.ms += s.self;
    byService.set(name, sv);
  }
  const services = [...byService.values()].sort((a, b) => b.ms - a.ms);
  const errors = ordered.filter((s) => s.status === "error").length;
  const summary: TraceSummary = {
    traceId,
    started: start,
    ms: end,
    name: root.name,
    kind: root.kind,
    op: root.op ?? null,
    rootMs: root.ms,
    route: typeof root.attrs?.route === "string" ? root.attrs.route : null,
    services: services.map((s) => s.name).sort(),
    spans: ordered.length,
    errors,
    dropped: 0,
    parts: 1,
    slow: root.ms >= 1000,
    cut: false,
    linked: false,
    received: start + end + 1500,
  };
  return {
    summary,
    view: { traceId, summary, started: start, ms: end, spans: ordered, linked: [], services, totals: { spans: ordered.length, errors, traces: 1, orphans: 0, dropped: 0 }, findings: analyse(spans) },
  };
}

/** The sample storefront's traces: an N+1 on a product page, a failed checkout, a search made of requests one after another, and three quiet ones. */
function sampleTraces(nowMs: number): { summary: TraceSummary; view: TraceView }[] {
  const db = (q: string, op: string): PSpan["attrs"] => ({ db: "postgresql", "db.op": op, "db.query": q });
  const http = (method: string, route: string, status: number): PSpan["attrs"] => ({ method, route, status });
  const reviews: SpanDef[] = Array.from({ length: 9 }, (_, i) => ({ id: `rv${i}`, parent: "srv", name: "SELECT reviews", kind: "client", op: "db", at: 232 + i * 72, ms: 68, service: "api", attrs: db("SELECT * FROM reviews WHERE product_id = ? AND page = ?", "SELECT") }));
  return [
    sampleTrace("cart", nowMs - 14 * MIN_MS, [
      { id: "root", name: "GET /cart", kind: "browser", op: "pageload", at: 0, ms: 820, service: "web", attrs: { route: "/cart" } },
      { id: "req", parent: "root", name: "GET /api/cart", kind: "browser", op: "http", at: 120, ms: 140, service: "web", attrs: http("GET", "/api/cart", 200) },
      { id: "srv", parent: "req", name: "GET /api/cart", kind: "server", op: "http", at: 130, ms: 110, service: "api", attrs: http("GET", "/api/cart", 200) },
      { id: "q", parent: "srv", name: "SELECT cart_items", kind: "client", op: "db", at: 140, ms: 30, service: "api", attrs: db("SELECT * FROM cart_items WHERE cart_id = ?", "SELECT") },
      { id: "render", parent: "root", name: "render Cart", kind: "browser", op: "render", at: 300, ms: 90, error: true, service: "web", attrs: { error: "TypeError", fn: "Cart" } },
    ], RELEASES[0]),
    sampleTrace("home", nowMs - 26 * MIN_MS, [
      { id: "root", name: "GET /", kind: "browser", op: "pageload", at: 0, ms: 640, service: "web", attrs: { route: "/" } },
      { id: "req", parent: "root", name: "GET /api/featured", kind: "browser", op: "http", at: 90, ms: 120, service: "web", attrs: http("GET", "/api/featured", 200) },
      { id: "srv", parent: "req", name: "GET /api/featured", kind: "server", op: "http", at: 100, ms: 90, service: "api", attrs: http("GET", "/api/featured", 200) },
      { id: "q", parent: "srv", name: "SELECT products", kind: "client", op: "db", at: 110, ms: 20, service: "api", attrs: db("SELECT * FROM products WHERE featured = ? LIMIT ?", "SELECT") },
    ], RELEASES[0]),
    sampleTrace("checkout", nowMs - 41 * MIN_MS, [
      { id: "root", name: "submit order", kind: "browser", op: "ui.action", at: 0, ms: 2650, service: "web", attrs: { route: "/checkout" } },
      { id: "req", parent: "root", name: "POST /api/orders", kind: "browser", op: "http", at: 20, ms: 2600, error: true, service: "web", attrs: http("POST", "/api/orders", 502) },
      { id: "srv", parent: "req", name: "POST /api/orders", kind: "server", op: "http", at: 40, ms: 2540, error: true, service: "api", attrs: http("POST", "/api/orders", 502) },
      { id: "cart", parent: "srv", name: "SELECT carts", kind: "client", op: "db", at: 50, ms: 22, service: "api", attrs: db("SELECT * FROM carts WHERE id = ?", "SELECT") },
      { id: "fn", parent: "srv", name: "reserveStock", kind: "internal", op: "function", at: 80, ms: 2380, error: true, service: "api", attrs: { fn: "reserveStock", error: "DatabaseError" } },
      { id: "q", parent: "fn", name: "UPDATE stock", kind: "client", op: "db", at: 90, ms: 2310, error: true, service: "api", attrs: { ...db("UPDATE stock SET reserved = reserved + ? WHERE sku = ?", "UPDATE"), error: "DatabaseError" } },
    ], RELEASES[0]),
    sampleTrace("add", nowMs - 52 * MIN_MS, [
      { id: "root", name: "add to cart", kind: "browser", op: "ui.action", at: 0, ms: 210, service: "web", attrs: { route: "/products/:id" } },
      { id: "req", parent: "root", name: "POST /api/cart", kind: "browser", op: "http", at: 10, ms: 182, service: "web", attrs: http("POST", "/api/cart", 200) },
      { id: "srv", parent: "req", name: "POST /api/cart", kind: "server", op: "http", at: 25, ms: 150, service: "api", attrs: http("POST", "/api/cart", 200) },
      { id: "q1", parent: "srv", name: "INSERT cart_items", kind: "client", op: "db", at: 40, ms: 12, service: "api", attrs: db("INSERT INTO cart_items (cart_id, sku, quantity) VALUES (?, ?, ?)", "INSERT") },
      { id: "q2", parent: "srv", name: "UPDATE carts", kind: "client", op: "db", at: 60, ms: 9, service: "api", attrs: db("UPDATE carts SET updated_at = ? WHERE id = ?", "UPDATE") },
    ], RELEASES[0]),
    sampleTrace("product", nowMs - 2 * HOUR_MS - 7 * MIN_MS, [
      { id: "root", name: "GET /products/:id", kind: "browser", op: "pageload", at: 0, ms: 1420, service: "web", attrs: { route: "/products/:id" } },
      { id: "req", parent: "root", name: "GET /api/products/:id", kind: "browser", op: "http", at: 180, ms: 960, service: "web", attrs: http("GET", "/api/products/:id", 200) },
      { id: "srv", parent: "req", name: "GET /api/products/:id", kind: "server", op: "http", at: 200, ms: 900, service: "api", attrs: http("GET", "/api/products/:id", 200) },
      { id: "p", parent: "srv", name: "SELECT products", kind: "client", op: "db", at: 210, ms: 18, service: "api", attrs: db("SELECT * FROM products WHERE id = ?", "SELECT") },
      ...reviews,
      { id: "tpl", parent: "srv", name: "renderProduct", kind: "internal", op: "function", at: 890, ms: 190, service: "api", attrs: { fn: "renderProduct" } },
      { id: "paint", parent: "root", name: "render ProductPage", kind: "browser", op: "render", at: 1160, ms: 240, service: "web" },
    ], RELEASES[0]),
    sampleTrace("search", nowMs - 3 * HOUR_MS - 12 * MIN_MS, [
      { id: "root", name: "GET /search", kind: "browser", op: "navigation", at: 0, ms: 1180, service: "web", attrs: { route: "/search" } },
      { id: "a", parent: "root", name: "GET /api/search", kind: "browser", op: "http", at: 40, ms: 320, service: "web", attrs: http("GET", "/api/search", 200) },
      { id: "srv", parent: "a", name: "GET /api/search", kind: "server", op: "http", at: 50, ms: 290, service: "api", attrs: http("GET", "/api/search", 200) },
      { id: "q", parent: "srv", name: "SELECT products", kind: "client", op: "db", at: 60, ms: 240, service: "api", attrs: db("SELECT id, name FROM products WHERE search @@ to_tsquery(?)", "SELECT") },
      { id: "b", parent: "root", name: "GET /api/search/facets", kind: "browser", op: "http", at: 361, ms: 280, service: "web", attrs: http("GET", "/api/search/facets", 200) },
      { id: "c", parent: "root", name: "GET /api/recommendations", kind: "browser", op: "http", at: 642, ms: 410, service: "web", attrs: http("GET", "/api/recommendations", 200) },
      { id: "paint", parent: "root", name: "render SearchResults", kind: "browser", op: "render", at: 1060, ms: 110, service: "web" },
    ], RELEASES[1]),
  ];
}

interface IssueDef {
  key: string;
  title: string;
  message: string | null;
  culprit: string;
  level: IssueSummary["level"];
  handled: boolean | null;
  status: IssueSummary["status"];
  source: IssueSummary["source"];
  platform: string;
  service: string;
  sdk: string;
  release: string;
  firstRelease: string;
  /** Ms ago first and last seen. */
  first: number;
  last: number;
  events: number;
  sessions: number;
  events24h: number;
  events7d: number;
  sessions7d: number;
  trend: number[];
  regressedAgo?: number;
  resolved?: { ago: number; by: "user" | "auto"; release: string | null };
  route: string;
  trace?: string;
  frames: MappedFrame[];
  crumbs?: PCrumb[];
}

/** Lines of the sample app's own source around one line, as an uploaded map's sourcesContent gives them. */
const ctx = (pre: string[], line: string, post: string[]) => ({ pre, line, post });

function sampleIssueDefs(): IssueDef[] {
  const web = { source: "browser" as const, platform: "javascript", service: "web", sdk: "sentry.javascript.browser" };
  const api = { source: "sentry" as const, platform: "node", service: "api", sdk: "sentry.javascript.node" };
  const vendor = (fn: string, col: number, ofn: string, line: number): MappedFrame => ({ fn, file: "/assets/vendor-4f3a2b1c.js", line: 2, col, orig: { file: "node_modules/react-dom/cjs/react-dom.production.js", line, col: 22, fn: ofn, lib: true } });
  return [
    {
      key: "cart-price", title: "TypeError", message: "Cannot read properties of undefined (reading 'price')", culprit: "renderLineItem (src/cart/LineItem.tsx)",
      level: "error", handled: false, status: "open", ...web, release: RELEASES[0], firstRelease: RELEASES[0], first: 3 * DAY_MS + 2 * HOUR_MS, last: 12 * MIN_MS,
      events: 412, sessions: 188, events24h: 96, events7d: 412, sessions7d: 188, trend: trendOf([40, 120, 156, 96]), route: "/cart", trace: "cart",
      frames: [
        vendor("Bn", 51200, "renderWithHooks", 8432),
        vendor("Zt", 48011, "updateFunctionComponent", 9120),
        { fn: "Cart", file: "/assets/index-9c1d7e2a.js", line: 1, col: 18822, app: true, orig: { file: "src/cart/Cart.tsx", line: 41, col: 9, fn: "Cart", context: ctx(["  const { items } = useCart();", "  return ("], "    <ul>{items.map((item) => renderLineItem(item))}</ul>", ["  );", "}"]) } },
        {
          fn: "Li", file: "/assets/index-9c1d7e2a.js", line: 1, col: 17310, app: true,
          orig: { file: "src/cart/LineItem.tsx", line: 23, col: 30, fn: "renderLineItem", context: ctx(["export function renderLineItem(item: CartItem) {", "  // a product removed from the shop since it was added"], "  const total = item.product.price * item.quantity;", ["  return <li key={item.sku}>{item.name}: {money(total)}</li>;", "}"]) },
        },
      ],
      crumbs: [
        { ago: 48_200, kind: "nav", label: "/products/:id" },
        { ago: 30_400, kind: "click", label: "button#add-to-cart" },
        { ago: 30_100, kind: "request", label: "POST /api/cart", status: 200, ms: 182 },
        { ago: 6_300, kind: "nav", label: "/cart" },
        { ago: 5_900, kind: "request", label: "GET /api/cart", status: 200, ms: 140 },
      ],
    },
    {
      key: "orders-502", title: "RequestFailed", message: "POST /api/orders answered 502", culprit: "submitOrder (src/checkout/submit.ts)",
      level: "error", handled: true, status: "open", ...web, release: RELEASES[0], firstRelease: RELEASES[2], first: 11 * DAY_MS, last: 41 * MIN_MS,
      events: 233, sessions: 141, events24h: 38, events7d: 61, sessions7d: 52, trend: trendOf([9, 14, 3, 0, 0, 0, 0, 0, 0, 6, 17, 38]), regressedAgo: 22 * HOUR_MS,
      route: "/checkout", trace: "checkout",
      frames: [
        { fn: "Pr", file: "/assets/index-9c1d7e2a.js", line: 1, col: 29011, app: true, orig: { file: "src/checkout/CheckoutForm.tsx", line: 64, col: 7, fn: "onSubmit" } },
        {
          fn: "So", file: "/assets/index-9c1d7e2a.js", line: 1, col: 30201, app: true,
          orig: { file: "src/checkout/submit.ts", line: 58, col: 11, fn: "submitOrder", context: ctx(["  const res = await fetch(\"/api/orders\", { method: \"POST\", body: JSON.stringify(order) });", "  if (!res.ok) {"], "    throw new RequestFailed(`POST /api/orders answered ${res.status}`);", ["  }", "  return res.json();"]) },
        },
      ],
      crumbs: [
        { ago: 21_000, kind: "nav", label: "/checkout" },
        { ago: 4_100, kind: "input", label: "input#card-name" },
        { ago: 2_700, kind: "click", label: "button#place-order" },
        { ago: 20, kind: "request", label: "POST /api/orders", status: 502, ms: 2600 },
      ],
    },
    {
      key: "deadlock", title: "DatabaseError", message: "deadlock detected", culprit: "reserveStock (src/inventory/reserve.ts)",
      level: "error", handled: true, status: "open", ...api, release: RELEASES[0], firstRelease: RELEASES[0], first: 5 * HOUR_MS, last: 41 * MIN_MS,
      events: 17, sessions: 0, events24h: 17, events7d: 17, sessions7d: 0, trend: trendOf([17]), route: "POST /api/orders", trace: "checkout",
      frames: [
        { fn: "createOrder", file: "/app/src/orders/create.ts", line: 31, col: 18, app: true },
        { fn: "reserveStock", file: "/app/src/inventory/reserve.ts", line: 77, col: 13, app: true },
        { fn: "Client.query", file: "/app/node_modules/pg/lib/client.js", line: 526, col: 17 },
      ],
    },
    {
      key: "chunk", title: "ChunkLoadError", message: "Loading chunk 812 failed.", culprit: "Loading chunk * failed.",
      level: "error", handled: false, status: "open", ...web, release: RELEASES[1], firstRelease: RELEASES[1], first: 6 * DAY_MS, last: 9 * HOUR_MS,
      events: 29, sessions: 27, events24h: 3, events7d: 29, sessions7d: 27, trend: trendOf([2, 9, 6, 4, 3, 2, 3]), route: "/products/:id", frames: [],
      crumbs: [{ ago: 900, kind: "nav", label: "/products/:id" }],
    },
    {
      key: "search-timeout", title: "TimeoutError", message: "GET /api/search took longer than 10000 ms", culprit: "searchProducts (src/search/api.ts)",
      level: "warning", handled: true, status: "open", ...web, release: RELEASES[0], firstRelease: RELEASES[1], first: 8 * DAY_MS, last: 3 * HOUR_MS,
      events: 46, sessions: 39, events24h: 4, events7d: 19, sessions7d: 17, trend: trendOf([3, 2, 4, 1, 0, 2, 3, 1, 1, 2, 3, 4]), route: "/search", trace: "search",
      frames: [{ fn: "Sq", file: "/assets/index-9c1d7e2a.js", line: 1, col: 40110, app: true, orig: { file: "src/search/api.ts", line: 19, col: 5, fn: "searchProducts" } }],
    },
    {
      key: "json", title: "SyntaxError", message: "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON", culprit: "loadOrders (src/account/orders.ts)",
      level: "error", handled: false, status: "resolved", ...web, release: RELEASES[1], firstRelease: RELEASES[2], first: 12 * DAY_MS, last: 3 * DAY_MS,
      events: 88, sessions: 61, events24h: 0, events7d: 31, sessions7d: 24, trend: trendOf([12, 9, 8, 2, 0, 0, 0]), route: "/orders",
      resolved: { ago: 2 * DAY_MS + 4 * HOUR_MS, by: "user", release: RELEASES[0] },
      frames: [{ fn: "Lo", file: "/assets/index-9c1d7e2a.js", line: 1, col: 52011, app: true, orig: { file: "src/account/orders.ts", line: 12, col: 22, fn: "loadOrders" } }],
    },
    {
      key: "date", title: "RangeError", message: "Invalid time value", culprit: "formatDelivery (src/orders/delivery.ts)",
      level: "error", handled: true, status: "resolved", ...web, release: RELEASES[2], firstRelease: RELEASES[2], first: 20 * DAY_MS, last: 15 * DAY_MS,
      events: 7, sessions: 6, events24h: 0, events7d: 0, sessions7d: 0, trend: trendOf([]), route: "/orders",
      resolved: { ago: DAY_MS + 3 * HOUR_MS, by: "auto", release: null },
      frames: [{ fn: "Fd", file: "/assets/index-9c1d7e2a.js", line: 1, col: 61002, app: true, orig: { file: "src/orders/delivery.ts", line: 8, col: 10, fn: "formatDelivery" } }],
    },
    {
      key: "resize", title: "Error", message: "ResizeObserver loop completed with undelivered notifications.", culprit: "ResizeObserver loop completed with undelivered notifications.",
      level: "warning", handled: null, status: "ignored", ...web, release: RELEASES[0], firstRelease: RELEASES[2], first: 25 * DAY_MS, last: 2 * HOUR_MS,
      events: 1310, sessions: 702, events24h: 61, events7d: 402, sessions7d: 233, trend: trendOf([55, 61, 49, 70, 58, 48, 61]), route: "/products", frames: [],
    },
  ];
}

/** The vitals of one sample page: p75s for every device together, a factor for each device. */
const SPEED_PAGES: [string, number, Record<string, number>][] = [
  ["/", 2140, { LCP: 1980, INP: 120, CLS: 0.04, FCP: 1150, TTFB: 380 }],
  ["/products", 1610, { LCP: 2310, INP: 160, CLS: 0.08, FCP: 1290, TTFB: 420 }],
  ["/products/:id", 2420, { LCP: 3120, INP: 240, CLS: 0.19, FCP: 1580, TTFB: 610 }],
  ["/search", 880, { LCP: 2260, INP: 310, CLS: 0.03, FCP: 1220, TTFB: 540 }],
  ["/cart", 610, { LCP: 1720, INP: 140, CLS: 0.02, FCP: 990, TTFB: 300 }],
  ["/checkout", 390, { LCP: 2050, INP: 520, CLS: 0.06, FCP: 1130, TTFB: 690 }],
];
const DEVICE_FACTOR: Record<string, number> = { "": 1, mobile: 1.32, tablet: 1.12, desktop: 0.78 };
const DEVICE_SHARE: Record<string, number> = { "": 1, mobile: 0.58, tablet: 0.07, desktop: 0.35 };

function sampleSpeed(nowMs: number, device: "" | "mobile" | "tablet" | "desktop"): PageSpeed {
  const f = DEVICE_FACTOR[device]!;
  const share = DEVICE_SHARE[device]!;
  const units: Record<string, VitalSpeed["unit"]> = { LCP: "ms", INP: "ms", CLS: "score", FCP: "ms", TTFB: "ms" };
  const routes = SPEED_PAGES.map(([route, n, p75s], ri) => {
    const samples = Math.max(0, Math.round(n * share));
    const vitals: VitalSpeed[] = Object.entries(p75s).map(([name, base], vi) => {
      const p75 = name === "CLS" ? Math.round(base * (0.6 + 0.4 * f) * 1000) / 1000 : Math.round(base * f);
      const previous = name === "CLS" ? Math.round(p75 * 0.9 * 1000) / 1000 : Math.round(p75 * (ri === 2 && name === "LCP" ? 0.76 : 0.97 + vi * 0.01));
      const changePct = previous ? Math.round(((p75 - previous) / previous) * 1000) / 10 : null;
      const causes: SpeedCause[] =
        name === "LCP"
          ? [{ kind: "target", cause: ri === 2 ? "img.product-photo" : "img.hero", count: Math.round(samples * 0.8), share: 0.8, avg: p75 }, { kind: "file", cause: ri === 2 ? "/images/products/812-2400w.jpg" : "/images/hero-2400w.jpg", count: Math.round(samples * 0.7), share: 0.7, avg: p75 }]
          : name === "INP"
            ? [{ kind: "script", cause: ri === 5 ? "validateCard (src/checkout/card.ts)" : "onFilterChange (src/search/filters.ts)", file: ri === 5 ? "src/checkout/card.ts" : "src/search/filters.ts", fn: ri === 5 ? "validateCard" : "onFilterChange", count: Math.round(samples * 0.3), share: 0.3, avg: Math.round(p75 * 0.6) }, { kind: "target", cause: ri === 5 ? "button#place-order" : "input#q", count: Math.round(samples * 0.25), share: 0.25, avg: p75 }]
            : name === "CLS"
              ? [{ kind: "target", cause: ri === 2 ? "section.reviews" : "div.banner", count: Math.round(samples * 0.4), share: 0.4, avg: p75 }]
              : [];
      const parts: SpeedPart[] =
        name === "LCP"
          ? [["loadTime", 0.46], ["ttfb", 0.24], ["renderDelay", 0.18], ["loadDelay", 0.12]].map(([part, s]) => ({ part: part as string, ms: Math.round(p75 * (s as number)), share: s as number }))
          : name === "INP"
            ? [["processing", 0.58], ["presentation", 0.27], ["inputDelay", 0.15]].map(([part, s]) => ({ part: part as string, ms: Math.round(p75 * (s as number)), share: s as number }))
            : [];
      return {
        name: name as VitalSpeed["name"],
        unit: units[name]!,
        p75,
        rating: rate(name, p75),
        samples,
        trend: samples >= 20 && previous ? { previous, changePct, direction: changePct === null || Math.abs(changePct) < 5 ? "same" : changePct > 0 ? "worse" : "better" } : null,
        causes,
        parts,
        dominant: parts.length ? { part: parts[0]!.part, share: parts[0]!.share } : null,
      };
    });
    return { route, samples, vitals: samples >= 20 ? vitals : [] };
  }).filter((r) => r.vitals.length);
  return { days: 7, device: device || null, from: new Date(nowMs - 6 * DAY_MS).toISOString().slice(0, 10), to: new Date(nowMs).toISOString().slice(0, 10), routes };
}

function sampleSlow(nowMs: number, scope: "server" | "browser"): SlowRoutes {
  const rows: [string, number, number, number, number, number, number | null][] =
    scope === "server"
      ? [["POST /api/orders", 1210, 2300, 3900, 1620, 0.061, 58.6], ["GET /api/products/:id", 410, 880, 1500, 21400, 0.002, 12.4], ["GET /api/search", 190, 290, 760, 6810, 0.004, -3.1], ["GET /api/recommendations", 240, 380, 610, 5220, 0, 1.2], ["POST /api/cart", 90, 150, 290, 4310, 0.001, null], ["GET /api/cart", 70, 110, 220, 9870, 0, -1.8]]
      : [["POST /api/orders", 1290, 2600, 4200, 1650, 0.061, 54.9], ["GET /api/products/:id", 520, 960, 1700, 21900, 0.003, 10.7], ["GET /api/recommendations", 280, 410, 700, 5300, 0, 2.1], ["GET /api/search", 230, 320, 820, 6900, 0.005, -2.4], ["GET /api/search/facets", 180, 280, 520, 6880, 0, 0.6], ["POST /api/cart", 120, 182, 340, 4390, 0.001, null]];
  return {
    scope,
    days: 7,
    from: new Date(nowMs - 6 * DAY_MS).toISOString().slice(0, 10),
    to: new Date(nowMs).toISOString().slice(0, 10),
    routes: rows.map(([route, p50, p75, p95, count, errorRate, changePct]) => ({
      key: scope === "server" ? `api\t${route}` : route,
      service: scope === "server" ? "api" : null,
      route,
      p50,
      p75,
      p95,
      count,
      errorRate,
      previous: changePct === null ? null : { p75: Math.round(p75 / (1 + changePct / 100)), count: Math.round(count * 0.95) },
      changePct,
    })),
  };
}

function sampleLogs(nowMs: number, traces: Record<string, string>): { lines: LogLine[]; hours: LogHour[] } {
  const r = rng(Math.floor(nowMs / DAY_MS) * 7 + 3);
  const kinds: [LogLine["level"], string, string, Record<string, string | number | boolean>, string?][] = [
    ["info", "api", "order created", { orders: 1, total_cents: 5480 }],
    ["info", "api", "cart updated", { items: 3 }],
    ["debug", "api", "cache miss for product 812", { cache: "miss" }],
    ["info", "web", "page view /products/:id", { route: "/products/:id" }],
    ["warning", "api", "stock reservation took 2,140 ms", { sku: "SKU-0812", ms: 2140 }, "checkout"],
    ["error", "api", "payment provider answered 502", { provider: "payments", status: 502 }, "checkout"],
    ["error", "api", "deadlock detected while reserving stock", { sku: "SKU-0812" }, "checkout"],
    ["info", "api", "search answered 24 results", { results: 24 }, "search"],
    ["warning", "web", "image /images/products/812-2400w.jpg is 1.8 MB", { bytes: 1_843_000 }],
    ["info", "api", "nightly-export finished", { rows: 18_204 }],
  ];
  const lines: LogLine[] = [];
  let t = nowMs - 40_000;
  for (let i = 0; i < 80 && t > nowMs - DAY_MS; i++) {
    const [level, service, body, attrs, trace] = kinds[Math.floor(r() * kinds.length)]!;
    lines.push({ ts: Math.round(t), seq: i, level, body, attrs, service, release: RELEASES[0], environment: "production", ...(trace && traces[trace] ? { traceId: traces[trace] } : {}) });
    t -= 120_000 + r() * 1_800_000;
  }
  const hours: LogHour[] = [];
  const top = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  for (let h = 23; h >= 0; h--) {
    const start = top - h * HOUR_MS;
    const row: LogHour = { t: start, fatal: 0, error: 0, warning: 0, info: 0, debug: 0, trace: 0 };
    for (const l of lines) if (l.ts >= start && l.ts < start + HOUR_MS) row[l.level]++;
    hours.push(row);
  }
  return { lines, hours };
}

function sampleMetrics(nowMs: number): { metrics: MetricInfo[]; metric: SamplePlatform["metric"] } {
  const defs: [string, MetricInfo["type"], string, string[], number, number][] = [
    ["orders.created", "counter", "", ["payment"], 14, 0.5],
    ["checkout.duration", "distribution", "millisecond", ["step"], 1850, 0.25],
    ["cart.items", "gauge", "", [], 3.2, 0.15],
    ["queue.depth", "gauge", "", ["queue"], 42, 0.6],
  ];
  const metrics: MetricInfo[] = [];
  const metric: SamplePlatform["metric"] = {};
  const top = Math.floor(nowMs / HOUR_MS) * HOUR_MS;
  const today = Math.floor(nowMs / DAY_MS) * DAY_MS;
  for (const [name, type, unit, tagKeys, base, wave] of defs) {
    const r = rng(name.length * 977 + Math.floor(nowMs / DAY_MS));
    const period = (t: number, hours: number): MetricPeriod => {
      const daily = 1 + wave * Math.sin(((t / HOUR_MS) % 24) / 24 * Math.PI * 2 - 1.2);
      const v = Math.max(0, base * daily * (0.85 + r() * 0.3));
      const count = type === "counter" ? Math.round(v * hours) : Math.round((type === "distribution" ? 30 : 12) * hours * daily);
      const round = (x: number): number => Math.round(x * 10) / 10;
      const avg = type === "counter" ? 1 : round(v);
      return {
        t,
        count,
        sum: type === "counter" ? count : round(v * count),
        min: type === "counter" ? 1 : round(v * 0.4),
        max: type === "counter" ? 1 : round(v * (type === "distribution" ? 3.1 : 1.6)),
        avg,
        last: type === "counter" ? 1 : round(v * (0.9 + r() * 0.2)),
        ...(type === "distribution" ? { p50: round(v * 0.82), p75: round(v * 1.15), p95: round(v * 2.2) } : {}),
      };
    };
    const hour = Array.from({ length: 24 }, (_, i) => period(top - (23 - i) * HOUR_MS, 1));
    const day = Array.from({ length: 14 }, (_, i) => period(today - (13 - i) * DAY_MS, 24));
    metric[name] = { hour, day };
    const lastP = hour[hour.length - 1]!;
    metrics.push({ name, type, unit, tagKeys, series: tagKeys.length ? 3 : 1, last: lastP.last, lastTs: nowMs - 2 * MIN_MS });
  }
  return { metrics, metric };
}

function sampleMonitors(nowMs: number): MonitorView[] {
  const iso = (ms: number): string => new Date(ms).toISOString();
  const runs = (slug: string, every: number, n: number, fail: (i: number) => boolean, ms: (i: number) => number, uptime: boolean): MonitorRun[] =>
    Array.from({ length: n }, (_, k) => {
      const i = n - 1 - k;
      const failed = fail(i);
      return { id: hexOf(`${slug} ${i}`, 16), at: iso(nowMs - (i + 1) * every + 20_000), status: failed ? "error" : "ok", ms: ms(i), code: uptime ? (failed ? 503 : 200) : null };
    });
  const view = (v: Partial<MonitorView> & Pick<MonitorView, "slug" | "kind" | "state" | "schedule" | "runs">): MonitorView => ({
    since: v.runs[0]?.at ?? iso(nowMs),
    cron: null,
    timezone: null,
    marginMin: 5,
    maxRuntimeMin: 30,
    url: null,
    intervalMin: null,
    nextExpected: null,
    overdue: false,
    fails: 0,
    lastRun: v.runs[v.runs.length - 1] ?? null,
    uptime: null,
    created: iso(nowMs - 30 * DAY_MS),
    ...v,
  });
  const nightly = runs("nightly-export", DAY_MS, 14, () => false, (i) => 41_000 + i * 900, false);
  const sync = runs("sync-inventory", 15 * MIN_MS, 30, (i) => i < 2, (i) => (i < 2 ? 9_400 : 3_100 + (i % 5) * 120), false);
  const home = runs("shop-home", 5 * MIN_MS, 30, () => false, (i) => 180 + (i % 7) * 11, true);
  const health = runs("shop-health", MIN_MS, 30, (i) => i === 17, (i) => 95 + (i % 4) * 6, true);
  return [
    view({ slug: "nightly-export", kind: "cron", state: "ok", schedule: "every day at 03:00 UTC", cron: { type: "crontab", value: "0 3 * * *" }, timezone: "UTC", nextExpected: iso(Math.ceil(nowMs / DAY_MS) * DAY_MS + 3 * HOUR_MS), runs: nightly, since: nightly[0]!.at }),
    view({ slug: "sync-inventory", kind: "cron", state: "failing", schedule: "every 15 minutes", cron: { type: "interval", value: 15, unit: "minute" }, fails: 2, nextExpected: iso(nowMs + 9 * MIN_MS), runs: sync, since: sync[sync.length - 2]!.at }),
    view({ slug: "shop-home", kind: "uptime", state: "ok", schedule: "every 5 minutes", url: "https://shop.example/", intervalMin: 5, nextExpected: iso(nowMs + 2 * MIN_MS), uptime: 100, runs: home }),
    view({ slug: "shop-health", kind: "uptime", state: "ok", schedule: "every minute", url: "https://shop.example/api/health", intervalMin: 1, nextExpected: iso(nowMs + 40_000), uptime: 96.7, runs: health }),
  ];
}

function sampleReleases(nowMs: number): ReleaseView[] {
  const iso = (ms: number): string => new Date(ms).toISOString();
  const rel = (release: string, first: number, last: number, deployed: number | null, counts: ReleaseView["counts"], adoption: number | null): ReleaseView => {
    const sessions = counts.ok + counts.errored + counts.crashed + counts.abnormal;
    const pct = (n: number): number => Math.round((n / sessions) * 10_000) / 100;
    return { release, firstSeen: iso(nowMs - first), lastSeen: iso(nowMs - last), deployedAt: deployed === null ? null : iso(nowMs - deployed), environment: "production", sessions, counts, crashFree: sessions >= 20 ? pct(sessions - counts.crashed) : null, errored: sessions >= 20 ? pct(counts.errored) : null, adoption };
  };
  return [
    rel(RELEASES[0], 26 * HOUR_MS, 2 * MIN_MS, 26 * HOUR_MS + 4 * MIN_MS, { ok: 2911, errored: 162, crashed: 98, abnormal: 4 }, 91.4),
    rel(RELEASES[1], 5 * DAY_MS, 3 * HOUR_MS, 5 * DAY_MS + 9 * MIN_MS, { ok: 6120, errored: 151, crashed: 22, abnormal: 9 }, 8.6),
    rel(RELEASES[2], 12 * DAY_MS, 5 * DAY_MS, 12 * DAY_MS + 6 * MIN_MS, { ok: 4310, errored: 98, crashed: 15, abnormal: 3 }, null),
  ];
}

/**
 * The platform's answers for the sample storefront, relative to `now`: issues of every state (one not caught, one
 * back after a resolve, one new on the server, resolved and ignored ones), traces whose measured checks are the
 * traces store's own (analyse), page speed per page and device rated as perf.ts rates it, logs, metrics, two jobs and
 * two uptime checks, three releases, source maps and a Sentry copy that is set. Simulated: nothing is stored.
 */
export function samplePlatform(now: Date): SamplePlatform {
  const nowMs = now.getTime();
  const iso = (ms: number): string => new Date(ms).toISOString();
  const built = sampleTraces(nowMs);
  const traceIds: Record<string, string> = {};
  for (const [k, t] of [["cart", built[0]!], ["home", built[1]!], ["checkout", built[2]!], ["add", built[3]!], ["product", built[4]!], ["search", built[5]!]] as const) traceIds[k] = t.summary.traceId;
  const trace: Record<string, TraceView> = {};
  for (const t of built) trace[t.summary.traceId] = t.view;

  const defs = sampleIssueDefs();
  const issues: IssueSummary[] = [];
  const issue: Record<string, SampleIssueAnswer> = {};
  for (const d of defs) {
    const id = hexOf(`issue ${d.key}`, 16);
    const regressedAt = d.regressedAgo !== undefined ? iso(nowMs - d.regressedAgo) : null;
    const isNew = d.first < DAY_MS;
    const summary: IssueSummary = {
      id, title: d.title, culprit: d.culprit, message: d.message, level: d.level, handled: d.handled, status: d.status, source: d.source, platform: d.platform, release: d.release,
      firstSeen: iso(nowMs - d.first), lastSeen: iso(nowMs - d.last), events: d.events, sessions: d.sessions, events24h: d.events24h, events7d: d.events7d, sessions7d: d.sessions7d,
      trend: d.trend, isNew, regressedAt,
      impact: impactOf({ events24h: d.events24h, events7d: d.events7d, sessions7d: d.sessions7d, handled: d.handled, level: d.level, isNew, regressed: !!regressedAt && d.regressedAgo! < 7 * DAY_MS }),
    };
    issues.push(summary);
    const traceId = d.trace ? traceIds[d.trace] ?? null : null;
    const plain = d.frames.map((f) => ({ ...(f.fn ? { fn: f.fn } : {}), ...(f.file ? { file: f.file } : {}), ...(f.line ? { line: f.line } : {}), ...(f.col ? { col: f.col } : {}), ...(f.app ? { app: true as const } : {}) }));
    const samples: IssueSample[] = [0, 1, 2].map((k) => ({
      id: hexOf(`event ${d.key} ${k}`, 16),
      at: iso(nowMs - d.last - k * 47 * MIN_MS),
      ts: nowMs - d.last - k * 47 * MIN_MS - 400,
      type: d.title,
      message: d.message,
      level: d.level,
      handled: d.handled,
      release: d.release,
      environment: "production",
      route: d.route,
      ...(traceId && k === 0 ? { traceId } : {}),
      frames: plain,
      ...(d.crumbs ? { crumbs: d.crumbs } : {}),
    }));
    issue[id] = {
      issue: {
        ...summary, environment: "production", sdk: d.sdk, service: d.service, firstRelease: d.firstRelease,
        resolvedAt: d.resolved ? iso(nowMs - d.resolved.ago) : null, resolvedRelease: d.resolved?.release ?? null, resolvedBy: d.resolved?.by ?? null,
        regressions: regressedAt ? 1 : 0, samples,
      },
      frames: d.frames,
      mapped: d.frames.filter((f) => f.orig).length,
      traceId,
      trace: traceId ? `${LINK}traces/${traceId}` : null,
      recording: null,
    };
  }
  const open = issues.filter((i) => i.status === "open");
  const counts = {
    open: open.length,
    new24h: issues.filter((i) => i.isNew).length,
    regressed7d: issues.filter((i) => i.regressedAt && Date.parse(i.regressedAt) >= nowMs - 7 * DAY_MS).length,
    unhandledOpen: open.filter((i) => i.handled === false).length,
    overflow: 0,
  };

  const speed = { "": sampleSpeed(nowMs, ""), mobile: sampleSpeed(nowMs, "mobile"), tablet: sampleSpeed(nowMs, "tablet"), desktop: sampleSpeed(nowMs, "desktop") };
  const regs: PerfRegression[] = [
    { kind: "check", scope: "server", key: "api\tPOST /api/orders", release: RELEASES[0], previous: RELEASES[1], before: 1450, after: 2300, changePct: 58.6, samples: 1210 },
    { kind: "check", scope: "vital", key: "/products/:id\tLCP\tmobile", name: "LCP", route: "/products/:id", device: "mobile", release: RELEASES[0], previous: RELEASES[1], before: 3180, after: 4120, changePct: 29.6, samples: 640 },
  ];
  const { lines, hours } = sampleLogs(nowMs, traceIds);
  const { metrics, metric } = sampleMetrics(nowMs);
  const monitors = sampleMonitors(nowMs);
  const releases = sampleReleases(nowMs);
  // the traces of the current UTC clock hour, as traces.ts traceUsage counts them (the dashboard says "this hour
  // (UTC)"); the list holds every sample trace
  const kept = built.filter((t) => t.summary.started >= Math.floor(nowMs / HOUR_MS) * HOUR_MS).length;
  const usage = { hour: iso(nowMs).slice(0, 13), kept, dropped: 0, budget: 3000, share: 1 };

  // the overview, as src/platform/api.ts overview words it
  const plural = (n: number, one: string): string => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;
  const words = { new: "new in the last 24 hours", regressed: "back after it was resolved", unhandled: "not caught by the app" } as const;
  const issueItems: BreakingItem[] = [];
  for (const i of [...open].sort((a, b) => b.impact - a.impact)) {
    const regressed = !!i.regressedAt && Date.parse(i.regressedAt) >= nowMs - 7 * DAY_MS;
    const why = ([i.isNew ? "new" : null, regressed ? "regressed" : null, i.handled === false && i.events7d > 0 ? "unhandled" : null] as const).filter((x): x is "new" | "regressed" | "unhandled" => x !== null);
    if (!why.length) continue;
    const said = why.map((x) => words[x]).join(", ");
    issueItems.push({
      kind: "issue", id: i.id, title: i.message ? `${i.title}: ${i.message}`.slice(0, 200) : i.title,
      detail: `${said.charAt(0).toUpperCase()}${said.slice(1)}. ${plural(i.events24h, "event")} in 24 hours, ${plural(i.sessions7d, "session")} in 7 days.`,
      since: regressed && !i.isNew ? i.regressedAt : i.firstSeen, link: `${LINK}issues/${i.id}`, why: [...why], impact: i.impact, culprit: i.culprit,
    });
  }
  const jobItems: BreakingItem[] = monitors
    .filter((m) => m.kind === "cron" && m.state === "failing")
    .map((m) => ({ kind: "job", id: m.slug, slug: m.slug, title: `${m.slug} is failing`, detail: `${plural(m.fails, "failed run")} in a row (${m.schedule}).`, since: m.since, link: `${LINK}monitors/${m.slug}` }));
  const checkItems: BreakingItem[] = regs.map((r) => {
    const v = (x: number): string => `${Math.round(x).toLocaleString("en-US")} ms`;
    const what = r.scope === "vital" ? `${r.name} on ${r.route}${r.device ? ` (${r.device})` : ""}` : r.key.replace(/\t/g, " ");
    return { kind: "check", id: r.key, check: r.scope === "vital" ? "page-speed" : "request-time", title: `${what} got slower`, detail: `Measured p75 went from ${v(r.before)} in ${r.previous} to ${v(r.after)} in ${r.release} (+${Math.round(r.changePct ?? 0)}%), over ${plural(r.samples, "sample")}.`, since: null, link: `${LINK}regressions` };
  });
  const breaking = [...jobItems, ...issueItems, ...checkItems].slice(0, 10);
  const cause: IssueCause[] = breaking
    .filter((b) => b.kind === "issue")
    .map((b) => {
      const tid = issue[b.id]?.traceId ?? null;
      return { issue: b.id, culprit: b.culprit ?? "", traceId: tid, finding: tid ? trace[tid]?.findings[0] ?? null : null };
    });
  const week = issues.filter((i) => i.status === "resolved" && issue[i.id]!.issue.resolvedAt && Date.parse(issue[i.id]!.issue.resolvedAt!) >= nowMs - 7 * DAY_MS);
  const st = sampleStats("7d", now);
  const corrections7d = (st.totals.interventions ?? 0) + (st.breakdowns.check_fix?.find((x) => x.key === "applied")?.count ?? 0);
  const overview: SampleOverview = {
    app: { id: null, name: SAMPLE_PROJECT.name },
    generated: iso(nowMs),
    happening: {
      errors24h: issues.reduce((a, i) => a + i.events24h, 0),
      issuesOpen: counts.open,
      newIssues24h: counts.new24h,
      regressed7d: counts.regressed7d,
      tracesKept1h: kept,
      sessions24h: 1842,
    },
    breaking,
    cause,
    fixed: {
      resolved7d: week.length,
      resolvedByPerson7d: week.filter((i) => issue[i.id]!.issue.resolvedBy === "user").length,
      closedQuiet7d: week.filter((i) => issue[i.id]!.issue.resolvedBy === "auto").length,
      resolved: week.map((i) => {
        const d = issue[i.id]!.issue;
        return { id: i.id, title: i.title, culprit: i.culprit, resolvedAt: d.resolvedAt, resolvedBy: d.resolvedBy, release: d.resolvedRelease, link: `${LINK}issues/${i.id}` };
      }),
      corrections7d,
    },
    attention: breaking.filter((b) => b.kind === "uptime" || b.kind === "job" || (b.kind === "issue" && (b.why ?? []).some((x) => x === "unhandled" || x === "regressed"))),
  };

  const maps: SourceMapInfo[] = [
    ["assets/index-9c1d7e2a.js", RELEASES[0], 26, 1_204_311, 214_880, 12],
    ["assets/vendor-4f3a2b1c.js", RELEASES[0], 26, 3_811_002, 702_114, 12],
    ["assets/index-77ab01ce.js", RELEASES[1], 5 * 24, 1_190_884, 212_007, 3 * 24],
    ["assets/vendor-4f3a2b1c.js", RELEASES[1], 5 * 24, 3_809_440, 701_552, 4 * 24],
  ].map(([file, release, upH, raw, size, usedH]) => ({
    id: hexOf(`map ${file} ${release}`, 32),
    debugId: null,
    file: file as string,
    release: release as string,
    size: size as number,
    raw: raw as number,
    uploaded: iso(nowMs - (upH as number) * HOUR_MS),
    lastUsed: iso(nowMs - (usedH as number) * HOUR_MS),
  }));

  return {
    overview,
    issues,
    counts,
    issue,
    traces: built.map((t) => t.summary).sort((a, b) => b.started - a.started),
    usage,
    trace,
    speed,
    slow: { server: sampleSlow(nowMs, "server"), browser: sampleSlow(nowMs, "browser") },
    regressions: regs,
    logs: lines,
    hours,
    metrics,
    metric,
    monitors,
    releases,
    sourcemaps: { maps, count: maps.length, bytes: maps.reduce((a, m) => a + m.size, 0) },
    upstream: { set: true, host: "o4508.ingest.sentry.io", project: "4508123", savedAt: iso(nowMs - 9 * DAY_MS), lastSent: iso(nowMs - 12 * MIN_MS), lastError: null, lastErrorAt: null, available: true },
  };
}
