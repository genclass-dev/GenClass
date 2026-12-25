// Stand-ins for a report's inputs (src/report.ts): stats and an app with only what a test sets.
import type { Stats } from "../src/dashboard.js";
import { CHECK_KINDS, KINDS, type AppReport } from "../src/report.js";

export const NOW = new Date("2026-10-13T12:00:00Z");

/** Stats as src/dashboard.ts stats() returns them, with only what a test sets. */
export function fakeStats(o: Partial<Stats> & { kinds?: [string, string, number][]; checks?: [string, string, number][]; hours?: { sessions?: number; detections?: number; checks?: number }[] } = {}): Stats {
  const breakdowns: Stats["breakdowns"] = { ...(o.breakdowns ?? {}) };
  if (o.kinds) {
    const by = new Map<string, number>();
    for (const [k, , c] of o.kinds) by.set(k, (by.get(k) ?? 0) + c);
    breakdowns.detect_diagnosis = [...by].map(([key, count]) => ({ key, count }));
    breakdowns.detect_issue = o.kinds.map(([k, p, c]) => ({ key: `${k}\t${p}`, count: c }));
  }
  if (o.checks) {
    const by = new Map<string, number>();
    for (const [k, , c] of o.checks) by.set(k, (by.get(k) ?? 0) + c);
    breakdowns.check_kind = [...by].map(([key, count]) => ({ key, count }));
    breakdowns.check_issue = o.checks.map(([k, p, c]) => ({ key: `${k}\t${p}`, count: c }));
  }
  const hours = o.hours ?? Array.from({ length: 24 }, () => ({}));
  return {
    name: "Shop",
    token: "gc_AAAAAAAAAAAAAAAAAAAAAA",
    created: "2026-10-01T00:00:00.000Z",
    lastEvent: "2026-10-13T11:00:00.000Z",
    range: "24h",
    from: "2026-10-12T13:00:00.000Z",
    generated: "2026-10-13T12:00:00.000Z",
    totals: {},
    distinct: {},
    series: hours.map((h, i) => ({ bucket: String(i), sessions: h.sessions ?? 0, decisions: 0, detections: h.detections ?? 0, acted: 0, possible: 0, checks: h.checks ?? 0, ix_views: 0, ix_sessions: 0 })),
    typeSeries: [],
    checkSeries: [],
    previous: { sessions: 0, detections: 0, acted: 0, checks: 0, ix_views: 0, ix_sessions: 0 },
    recent: [],
    visits: { sessions: 0, pages: 0, bounces: 0, entry: [], exit: [] },
    funnels: [],
    agent: { findings: [], log: [], stages: {} } as unknown as Stats["agent"],
    ...o,
    breakdowns,
  } as Stats;
}

export function fakeApp(s: Stats, over: Partial<AppReport> = {}): AppReport {
  const b = s.breakdowns;
  return {
    id: "0123456789abcdef",
    name: "Shop",
    token: "gc_AAAAAAAAAAAAAAAAAAAAAA",
    pro: true,
    analytics: true,
    locked: false,
    demo: !!s.demo,
    created: "2026-10-10T00:00:00.000Z",
    range: s.range,
    period: "the last 24 hours",
    dashboard: "https://genclass.dev/account/apps/0123456789abcdef",
    lastEvent: s.lastEvent,
    totals: { loads: Number(s.totals.sessions ?? 0), problems: 0, possible: 0, checks: 0, fixed: 0, prevLoads: s.previous.sessions, prevProblems: 0, prevChecks: 0 },
    lastHour: null,
    kinds: (b.detect_diagnosis ?? []).map((x) => ({ kind: x.key, name: KINDS[x.key]?.name ?? x.key, count: x.count })),
    checks: (b.check_kind ?? []).map((x) => ({ kind: x.key, name: CHECK_KINDS[x.key]?.name ?? x.key, count: x.count })),
    pages: [],
    visitors: null,
    prs: [],
    ...over,
  };
}
