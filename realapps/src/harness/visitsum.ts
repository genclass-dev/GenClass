// What a file of whole visits (visits.ts) says: the damage of each condition against the visits without help, what it
// repaired and what it broke, with intervals that resample APPS, not visits: thirty visits of one app are one opinion.

import { Rng } from "../../../sim/src/rng.js";
import { W } from "../../../sim/src/oracle/cost.js";
import { accidental, type PressAgain } from "../shared/types.js";
import { BLOCKED, type CostBreakdown } from "./cost.js";

/** One condition of one visit. */
export interface Outcome {
  /** How the page had GenClass (apps/_shared/way.ts); absent in files from before there were ways: wired. */
  sight?: string;
  cost: CostBreakdown;
  /** Distance of the text on the page from the ideal run's: at the end, and summed over the visit's seconds. */
  text: number;
  textS: number;
  /** Error messages on the page, uncaught errors, requests sent. */
  errs: number;
  uncaught: number;
  sent: number;
  /** Steps of the user that ran, and that found nothing to act on. */
  steps: [number, number];
  /** Pushed messages the app got, and on topics with marks: copies, older ones, ones its list had already. */
  heard?: { all: number; copy?: number; older?: number; held?: number };
  /** The copies and older messages, one by one (types.ts RunResult.odd). */
  odd?: { t: number; topic: string; type: string; id: string; copy: boolean; older: boolean; after: number; conn: number; kept: boolean }[];
  /** Questions per kind; actions that ran per kind, without the passive ones; why the others did not run. */
  asked: Record<string, number>;
  ran: Record<string, number>;
  why: Record<string, number>;
  /** The stores GenClass found by itself: name, what it can do with it, where it found it. */
  found?: string[];
  /** The end of the visit as keys: two that are equal ended the same. */
  end?: { page: string; server: string; stores: string; sent: string };
  acts?: { t: number; kind: string; ran: string; subject: string }[];
  diff?: { extra: string[]; missing: string[] };
  /** The presses that came again on the same spot (world/user.ts). */
  second?: PressAgain[];
  /** The same run once more gave the same visit, byte for byte (some visits only). */
  again?: boolean;
  ms: number;
}
export interface Visit {
  app: string;
  seed: number;
  split: string;
  chaos: string;
  framework: string;
  /** What keeps the app's state (way.ts stateOf), and whether it was built with its devtools on. */
  state?: string;
  devtools?: boolean;
  /** Troubles of the newer world this visit had. */
  troubles: string[];
  s: number;
  /** Even in the ideal run the app sent and heard nothing, or the user could do nothing. */
  dead?: boolean;
  error?: string;
  res?: Record<string, Outcome | { error: string }>;
}

/** A visit ends wrong when the page or the server differs from the ideal run's by more than this. */
export const WRONG = 0.05;
export const wrong = (o: Outcome): boolean => o.cost.finalClient > WRONG || o.cost.finalServer > WRONG;
/** A visit that needed no help: right at the end, and next to no damage on the way. */
export const fine = (o: Outcome): boolean => !wrong(o) && o.cost.total < 1;
/** A change of a visit's damage worth counting. */
export const FELT = 0.5;
/** A few visits carry most of the damage. `capped` counts each visit's damage up to this much. */
export const CAP = 30;

export interface Line {
  visits: number;
  apps: number;
  /** Damage without help, and the change in percent of it with its 95% interval over apps. */
  damage: number;
  pct: number;
  lo: number;
  hi: number;
  /** The change left when the most helpful app is taken out. */
  pctWithoutBest: number;
  /** The change when every visit counts CAP at most. */
  capped: number;
  textPct: number;
  wrong: number;
  fixed: number;
  broken: number;
  /** Of these, what the server holds at the end. */
  serverWrong: number;
  serverFixed: number;
  serverBroken: number;
  better: number;
  worse: number;
  worst: number;
  /** Visits that were fine without help: how many, and how many of them became worse. */
  fine: number;
  fineWorse: number;
  /** Visits in which anything but the passive action ran. */
  acted: number;
}

const ok = (o: Outcome | { error: string } | undefined): o is Outcome => !!o && !("error" in o);

/** The visits that every one of `conds` finished, the last line of each visit counting. */
export function complete(lines: Visit[], conds: string[]): Visit[] {
  const by = new Map<string, Visit>();
  for (const v of lines) by.set(`${v.app}|${v.seed}`, v);
  return [...by.values()].filter((v) => v.res && conds.every((c) => ok(v.res![c])));
}

const get = (v: Visit, c: string): Outcome => v.res![c] as Outcome;

/** `cond` against `base` over `vs` (all complete). */
export function compare(vs: Visit[], cond: string, base: string, resamples = 4000): Line {
  const apps = [...new Set(vs.map((v) => v.app))].sort();
  const at = new Map(apps.map((a, i) => [a, i]));
  const b = apps.map(() => 0);
  const d = apps.map(() => 0);
  const l: Line = { visits: vs.length, apps: apps.length, damage: 0, pct: 0, lo: 0, hi: 0, pctWithoutBest: 0, capped: 0, textPct: 0, wrong: 0, fixed: 0, broken: 0, serverWrong: 0, serverFixed: 0, serverBroken: 0, better: 0, worse: 0, worst: 0, fine: 0, fineWorse: 0, acted: 0 };
  let text0 = 0;
  let text1 = 0;
  let cap0 = 0;
  let cap1 = 0;
  for (const v of vs) {
    const n = get(v, base);
    const x = get(v, cond);
    const c = x.cost.total - n.cost.total;
    const i = at.get(v.app)!;
    b[i]! += n.cost.total;
    d[i]! += c;
    text0 += n.textS;
    text1 += x.textS;
    cap0 += Math.min(CAP, n.cost.total);
    cap1 += Math.min(CAP, x.cost.total);
    const sn = n.cost.finalServer > WRONG;
    const sx = x.cost.finalServer > WRONG;
    if (sn) l.serverWrong++;
    if (sn && !sx) l.serverFixed++;
    if (!sn && sx) l.serverBroken++;
    if (wrong(n)) l.wrong++;
    if (wrong(n) && !wrong(x)) l.fixed++;
    if (!wrong(n) && wrong(x)) l.broken++;
    if (c <= -FELT) l.better++;
    if (c >= FELT) l.worse++;
    l.worst = Math.max(l.worst, c);
    if (fine(n)) {
      l.fine++;
      if (c >= FELT || wrong(x)) l.fineWorse++;
    }
    if (Object.keys(x.ran).length) l.acted++;
  }
  const sum = (xs: number[]) => xs.reduce((p, q) => p + q, 0);
  const share = (x: number, of: number) => (of > 0 ? (100 * x) / of : 0);
  l.damage = sum(b);
  l.pct = share(sum(d), l.damage);
  l.textPct = share(text1 - text0, text0);
  l.capped = share(cap1 - cap0, cap0);
  const best = d.indexOf(Math.min(...d));
  l.pctWithoutBest = apps.length > 1 ? share(sum(d) - d[best]!, l.damage - b[best]!) : 0;
  const R = new Rng(1);
  const xs: number[] = [];
  for (let k = 0; k < resamples && apps.length > 1; k++) {
    let sb = 0;
    let sd = 0;
    for (let j = 0; j < apps.length; j++) {
      const i = Math.floor(R.next() * apps.length);
      sb += b[i]!;
      sd += d[i]!;
    }
    xs.push(share(sd, sb));
  }
  xs.sort((p, q) => p - q);
  l.lo = xs[Math.floor(xs.length * 0.025)] ?? l.pct;
  l.hi = xs[Math.floor(xs.length * 0.975)] ?? l.pct;
  return l;
}

/** The visits by family: one visit can be in several groups of a table. */
export const FAMILIES: Record<string, (v: Visit) => string[]> = {
  network: (v) => [v.chaos],
  framework: (v) => [v.framework],
  state: (v) => [v.state === undefined ? "?" : v.state + (v.devtools === undefined ? "" : v.devtools ? ", devtools on" : ", devtools off")],
  "set of apps": (v) => [/^(x2|oss|a|b|h)-/.exec(v.app)?.[0] ?? "(the older ones)"],
  trouble: (v) => (v.troubles.length ? v.troubles : ["(none of the newer ones)"]),
  sight: (v) => [...new Set(Object.values(v.res ?? {}).map((o) => ("error" in o ? "?" : (o.sight ?? "wired"))))],
};

export interface ActionLine {
  visits: number;
  times: number;
  /** Change of damage of the visits it ran in; `alone`: of those in which nothing else ran. */
  change: number;
  alone: number;
  aloneVisits: number;
  fixed: number;
  broken: number;
}
export function actions(vs: Visit[], cond: string, base: string): Map<string, ActionLine> {
  const m = new Map<string, ActionLine>();
  for (const v of vs) {
    const x = get(v, cond);
    const n = get(v, base);
    const kinds = Object.entries(x.ran);
    const c = x.cost.total - n.cost.total;
    for (const [k, times] of kinds) {
      const a = m.get(k) ?? { visits: 0, times: 0, change: 0, alone: 0, aloneVisits: 0, fixed: 0, broken: 0 };
      m.set(k, a);
      a.visits++;
      a.times += times;
      a.change += c;
      if (kinds.length === 1) {
        a.alone += c;
        a.aloneVisits++;
      }
      if (wrong(n) && !wrong(x)) a.fixed++;
      if (!wrong(n) && wrong(x)) a.broken++;
    }
  }
  return m;
}

type Part = Exclude<keyof CostBreakdown, "total" | "swallowed">;
/** What a part of the cost counts in the total (cost.ts). */
const PARTS: Record<Part, number> = { area: W.area, finalClient: W.finalClient, finalServer: 1, relationS: W.relation, relationFinal: W.relationFinal, shownErrors: W.shownError, uncaught: W.uncaught, wasted: W.wasted, latencyS: W.latency, blocked: BLOCKED };

const sg = (x: number, d = 1) => `${x > 0 ? "+" : ""}${x.toFixed(d)}`;
const tally = (vs: Visit[], c: string, k: "asked" | "ran" | "why") => {
  const m: Record<string, number> = {};
  for (const v of vs) for (const [a, n] of Object.entries(get(v, c)[k])) m[a] = (m[a] ?? 0) + n;
  return Object.entries(m).sort((p, q) => q[1] - p[1]);
};

const pc = (n: number, of: number) => `${of ? Math.round((100 * n) / of) : 0}%`;
const quantiles = (xs: number[]): string => {
  const s = [...xs].sort((a, b) => a - b);
  return [0.1, 0.5, 0.9].map((q) => Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))]!)).join(" / ");
};

/** The second presses of the visits: how many nobody meant, on what, how fast; and which ones a condition kept from the
 * app. A meant press that was eaten is the worst this repair can do, so the apps it happened in are named. */
export function presses(vs: Visit[], cond: string): string[] {
  const all = vs.flatMap((v) => (get(v, cond).second ?? []).map((p) => ({ ...p, app: v.app })));
  if (!all.length) return [];
  const out: string[] = [];
  const own = all.filter((p) => p.how === "own");
  const ps = all.filter((p) => p.how !== "own");
  const acc = ps.filter(accidental);
  const meant = ps.filter((p) => !accidental(p));
  const quick = (xs: PressAgain[]) => xs.filter((p) => p.gap <= 1000).length;
  out.push(`\npressed again on the same spot (${cond}): ${ps.length} times in ${vs.filter((v) => (get(v, cond).second ?? []).some((p) => p.how !== "own")).length} visits; ${acc.length} by accident, ${meant.length} meant (within a second: ${quick(acc)} and ${quick(meant)}); something else stood there in ${ps.filter((p) => p.moved).length}`);
  const table = (name: string, of: (p: PressAgain) => string) => {
    const g = new Map<string, PressAgain[]>();
    for (const p of ps) (g.get(of(p)) ?? g.set(of(p), []).get(of(p))!).push(p);
    out.push(`  by ${name} (accident, meant; ms after the press before, 10% / half / 90%)`);
    for (const [k, xs] of [...g].sort((a, b) => b[1].length - a[1].length)) out.push(`    ${k.padEnd(24)} ${String(xs.filter(accidental).length).padStart(4)} ${String(xs.filter((p) => !accidental(p)).length).padStart(4)}   ${quantiles(xs.map((p) => p.gap))}`);
  };
  table("why", (p) => p.how);
  table("control", (p) => p.on);
  const no = acc.filter((p) => !p.sent);
  out.push(`  of those by accident ${acc.filter((p) => p.off).length} met a disabled control, ${no.length} came when the press before had sent nothing (${no.filter((p) => p.later).length}: not yet)`);
  const asked = all.filter((p) => p.ran);
  if (!asked.length) return out;
  const kept = asked.filter((p) => p.ran === "skip");
  const [bad, good] = [asked.filter(accidental), asked.filter((p) => !accidental(p))];
  const eaten = good.filter((p) => p.ran === "skip");
  out.push(`  asked about ${asked.length}: kept from the app ${pc(kept.length - eaten.length, bad.length)} of the ${bad.length} by accident, ${pc(eaten.length, good.length)} of the ${good.length} meant (${own.length} of them steps of their own)`);
  const by = new Map<string, number>();
  for (const p of eaten) by.set(p.app, (by.get(p.app) ?? 0) + 1);
  if (by.size) out.push(`  meant presses eaten, by app: ${[...by].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([a, n]) => `${a} ${n}`).join(", ")}`);
  return out;
}

/** "heal:installed@old": its name without the way, and the way ("" when the whole file ran one way). */
const parted = (c: string): [name: string, way: string] => {
  const [, name = c, way = "", build = ""] = /^([^:@]+)(?::([^@]+))?(@.+)?$/.exec(c) ?? [];
  return [name + build, way];
};

/** Conditions in which GenClass does not act: do their visits end the same, whichever way the page has it? */
export function sameEnds(vs: Visit[], conds: string[]): string[] {
  const idle = conds.filter((c) => /^(off|none)([:@]|$)/.test(c) && vs.some((v) => get(v, c).end));
  const out: string[] = [];
  for (const c of idle.slice(1)) {
    const both = vs.filter((v) => get(v, c).end && get(v, idle[0]!).end);
    const other = (...ks: (keyof NonNullable<Outcome["end"]>)[]) => both.filter((v) => ks.some((k) => get(v, c).end![k] !== get(v, idle[0]!).end![k]));
    const bad = other("page", "server");
    out.push(`  ${c}: page and server at the end as in ${idle[0]} in ${both.length - bad.length} of ${both.length}, the same requests in ${both.length - other("sent").length}, the app's own state in ${both.length - other("stores").length}${bad.length ? `; NOT: ${bad.slice(0, 12).map((v) => `${v.app}:${v.seed}`).join(" ")}` : ""}`);
    const d = both.map((v) => Math.abs(get(v, c).cost.total - get(v, idle[0]!).cost.total)).sort((a, b) => a - b);
    out.push(`    its damage: ${both.reduce((s, v) => s + get(v, c).cost.total, 0).toFixed(1)} against ${both.reduce((s, v) => s + get(v, idle[0]!).cost.total, 0).toFixed(1)}; visits that differ by ${FELT} or more: ${d.filter((x) => x >= FELT).length}, most ${(d[d.length - 1] ?? 0).toFixed(2)}`);
  }
  return out;
}

/** The same visits wired and as installed, side by side. */
function bothWays(vs: Visit[], conds: string[], base: string): string[] {
  const out: string[] = [];
  const names = [...new Set(conds.map((c) => parted(c)[0]))].filter((n) => conds.filter((c) => parted(c)[0] === n).length > 1);
  const has = (n: string, w: string) => conds.find((c) => parted(c)[0] === n && parted(c)[1] === w);
  for (const n of names) {
    if (n === parted(base)[0] || /^off/.test(n)) continue;
    const [a, b] = [has(n, "wired"), has(n, "installed")];
    if (!a || !b) continue;
    const l = compare(vs, b, a);
    out.push(`  ${n}: as installed the damage is ${sg(l.pct)}% (${sg(l.lo)} to ${sg(l.hi)}) against wired; ends wrong ${l.wrong} wired, ${l.wrong - l.fixed + l.broken} as installed`);
    const [ask, ran] = (["asked", "ran"] as const).map((k) => [a, b].map((c) => new Map(tally(vs, c, k))));
    const of = (m: Map<string, number>, t: string) => [...m].filter(([k]) => k.startsWith(`${t}/`)).map(([k, x]) => `${k.slice(t.length + 1)} ${x}`);
    out.push(`    ${"asked, and what ran".padEnd(24)} ${"wired".padEnd(46)} as installed`);
    for (const t of new Set([...ask![0]!.keys(), ...ask![1]!.keys()])) {
      const [w, i] = [0, 1].map((j) => `${String(ask![j]!.get(t) ?? 0).padStart(6)}  ${of(ran![j]!, t).join(", ") || "-"}`);
      out.push(`    ${t.padEnd(24)} ${w!.padEnd(46)} ${i}`);
    }
  }
  return out;
}

/** The report, as text. `conds`: every condition of the file; `base`: what they are compared with, `none:installed` for
 * those that ran as installed. */
export function report(lines: Visit[], conds: string[], base: string): string {
  const ways = [...new Set(conds.map((c) => parted(c)[1]))];
  const baseOf = (way: string) => conds.find((c) => parted(c)[0] === parted(base)[0] && parted(c)[1] === way);
  if (ways.length < 2 || !ways.some((w) => w && baseOf(w))) return reportOn(lines, conds, base);
  const vs = complete(lines, conds);
  const out = [`${vs.length} visits, each in every way\n`, ...sameEnds(vs, conds), "", ...bothWays(vs, conds, base)];
  for (const w of ways) {
    const mine = conds.filter((c) => parted(c)[1] === w);
    if (!baseOf(w) || mine.length < 2) continue;
    // the same visits in each part: those that finished in every way
    const only = (v: Visit): Visit => ({ ...v, ...(v.res ? { res: Object.fromEntries(mine.filter((c) => v.res![c]).map((c) => [c, v.res![c]!])) } : {}) });
    out.push(`\n================ ${w || "(no way named)"}`, reportOn(vs.length ? vs.map(only) : lines.map(only), mine, baseOf(w)!));
  }
  return out.join("\n");
}

function reportOn(lines: Visit[], conds: string[], base: string): string {
  const out: string[] = [];
  const vs = complete(lines, conds);
  const all = new Map(lines.map((v) => [`${v.app}|${v.seed}`, v]));
  const noIdeal = [...all.values()].filter((v) => v.error);
  out.push(`${vs.length} visits of ${new Set(vs.map((v) => v.app)).size} apps in every condition; ${noIdeal.length} without an ideal run`);
  // a run that fails in one condition only would leave the count without a word: say which
  for (const c of conds) {
    const f = [...all.values()].filter((v) => v.res && !ok(v.res[c]));
    if (f.length) out.push(`  FAILED in ${c}: ${f.length}, e.g. ${f.slice(0, 3).map((v) => `${v.app}:${v.seed} ${(v.res![c] as { error?: string } | undefined)?.error?.slice(0, 120) ?? "not run"}`).join(" | ")}`);
    const again = vs.filter((v) => get(v, c).again !== undefined);
    const bad = again.filter((v) => !get(v, c).again);
    if (again.length) out.push(`  ${c} run twice: ${again.length - bad.length} of ${again.length} the same${bad.length ? `; NOT: ${bad.slice(0, 5).map((v) => `${v.app}:${v.seed}`).join(" ")}` : ""}`);
  }
  // an app that dies at its first line looks perfect: nothing goes wrong in it, with or without help
  const dead = vs.filter((v) => v.dead);
  if (dead.length) out.push(`  DEAD: ${dead.length} visits in which the app sent and heard nothing, or the user could do nothing, even in the ideal run: ${[...new Set(dead.map((v) => v.app))].join(", ")}`);
  if (!vs.length) return out.join("\n");
  // "off" is a check, not a rival: who waits for what is told by the library's own trace, which "off" does not have
  const offs = conds.filter((c) => /^off([:@]|$)/.test(c) && c !== base);
  for (const c of offs) {
    const same = vs.filter((v) => {
      const [a, b] = [get(v, c), get(v, base)];
      return a.sent === b.sent && a.text === b.text && a.cost.finalClient === b.cost.finalClient && a.cost.finalServer === b.cost.finalServer;
    });
    out.push(`  without the library (${c}) ${same.length} of ${vs.length} visits end as with ${base}: same page, same server, as many requests`);
  }
  out.push(`\ncompared with ${base}: damage ${vs.reduce((s, v) => s + get(v, base).cost.total, 0).toFixed(0)}, ${vs.filter((v) => wrong(get(v, base))).length} visits end wrong, ${vs.filter((v) => fine(get(v, base))).length} need no help`);
  const heard = (k: "all" | "copy" | "older" | "held") => vs.reduce((s, v) => s + (get(v, base).heard?.[k] ?? 0), 0);
  if (heard("all")) out.push(`pushed messages the apps got: ${heard("all")}; on topics with marks, copies ${heard("copy")}, older than one before ${heard("older")}, in a list already ${heard("held")}`);
  const cs = conds.filter((c) => c !== base && !offs.includes(c));
  const row = (n: string, l: Line) =>
    `${n.padEnd(22)} damage ${sg(l.pct)}% (${sg(l.lo)} to ${sg(l.hi)}), text ${sg(l.textPct)}%, without its best app ${sg(l.pctWithoutBest)}%, visits capped at ${CAP} ${sg(l.capped)}% | wrong ${l.wrong}: fixed ${l.fixed}, broken ${l.broken} (server ${l.serverWrong}: ${l.serverFixed}, ${l.serverBroken}) | better ${l.better}, worse ${l.worse} (worst ${sg(l.worst)}) | fine ${l.fine}: worse ${l.fineWorse} | acted in ${l.acted}`;
  for (const c of cs) out.push(row(c, compare(vs, c, base)));
  for (const c of cs) {
    const a = [...actions(vs, c, base)].sort((p, q) => q[1].visits - p[1].visits);
    if (!a.length) continue;
    out.push(`\n${c}: what ran (visits, times; change of damage in those visits, and where nothing else ran)`);
    for (const [k, x] of a) out.push(`  ${k.padEnd(30)} ${String(x.visits).padStart(4)} ${String(x.times).padStart(5)}  ${sg(x.change).padStart(7)}  alone ${sg(x.alone)} in ${x.aloneVisits}  fixed ${x.fixed} broken ${x.broken}`);
    const parts = Object.entries(PARTS).map(([k, w]) => [k, w * vs.reduce((s, v) => s + get(v, c).cost[k as Part] - get(v, base).cost[k as Part], 0)] as const);
    out.push(`  by part of the damage: ${parts.filter(([, x]) => Math.abs(x) >= 0.5).map(([k, x]) => `${k} ${sg(x, 0)}`).join(", ") || "nothing"}`);
    out.push(`  asked: ${tally(vs, c, "asked").map(([k, n]) => `${k} ${n}`).join(", ")}`);
    out.push(`  wanted and not run: ${tally(vs, c, "why").slice(0, 8).map(([k, n]) => `${k} ${n}`).join(", ") || "nothing"}`);
  }
  for (const c of [base, ...cs]) if (c === base || vs.some((v) => get(v, c).second?.some((p) => p.ran))) out.push(...presses(vs, c));
  const few = new Set(vs.map((v) => v.app)).size <= 40;
  for (const [name, of] of [...Object.entries(FAMILIES), ...(few ? [["app", (v: Visit) => [v.app]] as const] : [])]) {
    const g = new Map<string, Visit[]>();
    for (const v of vs) for (const k of new Set(of(v))) (g.get(k) ?? g.set(k, []).get(k)!).push(v);
    out.push(`\nby ${name} (visits, damage, wrong at the end; change, with its interval from 5 apps on, fixed/broken)`);
    for (const [k, xs] of [...g].sort((p, q) => q[1].length - p[1].length)) {
      const ls = cs.map((c) => [c, compare(xs, c, base, 1000)] as const);
      out.push(`  ${k.padEnd(24)} ${String(xs.length).padStart(4)} ${xs.reduce((s, v) => s + get(v, base).cost.total, 0).toFixed(0).padStart(6)} ${String(xs.filter((v) => wrong(get(v, base))).length).padStart(4)}  ${ls.map(([c, l]) => `${c} ${sg(l.pct)}%${l.apps < 5 ? "" : ` (${sg(l.lo)} to ${sg(l.hi)})`} ${l.fixed}/${l.broken}`).join("  ")}`);
    }
  }
  for (const c of cs) {
    const ch = vs.map((v) => ({ v, d: get(v, c).cost.total - get(v, base).cost.total })).filter((x) => Math.abs(x.d) >= FELT).sort((p, q) => q.d - p.d);
    const say = ({ v, d }: { v: Visit; d: number }) => `  ${sg(d).padStart(6)} ${v.app}:${v.seed} ${v.chaos} ${Object.entries(get(v, c).ran).map(([k, n]) => `${k} ${n}`).join(", ") || "nothing ran"}${wrong(get(v, c)) && !wrong(get(v, base)) ? "  BROKEN" : ""}`;
    const harm = ch.filter((x) => x.d > 0).slice(0, 8);
    if (harm.length) out.push(`\n${c}: visits it made worse\n${harm.map(say).join("\n")}`);
    const help = ch.filter((x) => x.d < 0).reverse().slice(0, 5);
    if (help.length) out.push(`${c}: visits it helped most\n${help.map(say).join("\n")}`);
  }
  return out.join("\n");
}
