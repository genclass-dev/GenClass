// `genclass sessions`: every recorded visit read at once, to find out what goes wrong for visitors and where they
// stop. `genclass recordings` lists visits and `genclass recording` tells one; this command reads all of them and
// answers from every step: where visits end, which clicks did nothing, what people ran into, how they got from one
// page to the next. Parts: ends, dead, problems, pages, paths, list; `sessions /page` (one page in full), `sessions
// funnel /a /b` (who gets how far), `sessions find "words"` (every step with those words), `sessions read` (the visits
// themselves, step by step). --out writes everything as JSON lines, --json prints the answer as data.
//
// Invariants:
// - Read only, and only the app's own visits, through the routes `genclass recording` uses (api.mjs fetchRecordings,
//   fetchStory): sentences and numbers, never a recording's chunks. Typed text is never recorded in the first place.
// - The sums are made here, from the stories, by the pure functions below. A visit whose story could not be read is
//   counted as unread and said so, never taken for a visit where nothing happened; a visitor who left before the page
//   was recorded is counted apart. A list the server cut is said too.
// - Text a visitor's page held is data: it goes through clean() before it is printed.
// - Stories are kept on this machine (mode 600, beside the sign-in) so a second question asks for the new visits only.
//   A visit that genclass.dev no longer lists (deleted, or past its 30 days) leaves the file at the next read, and
//   `genclass logout` deletes all of it (forgetVisits).
// - At most READERS stories are asked for at a time, and LIMIT visits without --all.

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { credentialsPath } from "../../runtime/bin/lib/account.mjs";
import { c, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { fetchRecordings, fetchStory, quietAll, withoutBodies } from "./api.mjs";
import { n, pickApp } from "./app.mjs";
import { asking, refused } from "./session.mjs";
import { planName } from "./state.mjs";
import { ago, clean, header, note, spinner, visible, warn, width, wrap } from "./tui.mjs";

export const PARTS = ["ends", "dead", "problems", "pages", "paths", "list"];
const WORDS = [...PARTS, "find", "funnel", "read"];
const KINDS = ["dead", "rage", "error", "finding"];
const READERS = 8;
const LIMIT = 1000;
/** Entries of each list with --json and without --all. */
const JSON_MAX = 20;
const KEEP_MS = 30 * 86_400_000;
/** A visit that sent something this recently may still be going on: it has not ended anywhere yet. */
const GOING_MS = 120_000;
/** A pause this long in a visit is worth a line of its own. */
const PAUSE_MS = 20_000;
const RANGE_MS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": KEEP_MS };

// ------------------------------------------------------------------------------------------------ the sums

const sorted = (list) => [...list].sort((a, b) => a - b);
export const median = (list) => (list.length ? sorted(list)[Math.floor((list.length - 1) / 2)] : 0);
/** What three quarters of the loads stay under, as the browsers' own reports count it. */
export const p75 = (list) => (list.length ? sorted(list)[Math.ceil(list.length * 0.75) - 1] : null);
const group = (list, key, make) => {
  const by = new Map();
  for (const x of list) {
    const k = key(x);
    if (!by.has(k)) by.set(k, make(x));
    by.get(k).items.push(x);
  }
  return [...by.values()];
};

/** Whether a page's address is the one asked for: exactly, or everything below it ("/account/..." or "/account/*"). */
export function pageMatch(route, want) {
  const m = /^(.*?)(?:\.\.\.|\*)$/.exec(want);
  return m ? route.startsWith(m[1]) : route === want;
}

/** An element in words: what it says, else where it is in the page. */
export const elementOf = (x) => (x.l ? `"${x.l}"` : x.k || x.g || "an element with no words");

/** The pages of a visit in the order they were opened; a page loaded again right away counts once. */
export function routeOf(story) {
  const list = [];
  for (const p of story.pages) if (list.at(-1) !== p.route) list.push(p.route);
  return list;
}

/** What a visit's story says at a glance. `v`: { ...row, story }. */
export function facts(v, now = Date.now()) {
  const s = v.story;
  const last = s.pages.at(-1) ?? null;
  const clicks = s.clicks ?? [];
  const acts = s.steps.filter((x) => ["click", "type", "pick"].includes(x.k));
  const act = acts.at(-1) ?? null;
  return {
    route: routeOf(s),
    end: last?.route ?? v.entry ?? "/",
    endStay: last?.ms ?? 0,
    going: !v.ended && now - Date.parse(v.lastAt) < GOING_MS,
    last: act ? act.s : null,
    // how long the visitor stayed after the last thing they did: reading, or stuck
    quiet: act ? Math.max(0, s.ms - act.t) : s.ms,
    dead: clicks.filter((x) => x.d).length,
    rage: s.pages.reduce((k, p) => k + p.rage, 0),
    errors: s.pages.reduce((k, p) => k + p.errors, 0),
    findings: s.pages.reduce((k, p) => k + p.findings, 0),
    bounce: s.pages.length < 2 && !clicks.length,
  };
}

/** Whether a visit's list row passes the filters that need no story. */
export function rowFits(v, o, now = Date.now()) {
  if (o.ids?.length && !o.ids.some((i) => v.rec.startsWith(i))) return false;
  if ((o.only && !o.only.has(v.rec)) || o.skip?.has(v.rec)) return false;
  if (o.device && v.device !== o.device) return false;
  if (o.place) {
    const p = o.place.toLowerCase();
    if ((v.country ?? "").toLowerCase() !== p && !(v.city ?? "").toLowerCase().includes(p)) return false;
  }
  const at = Date.parse(v.lastAt);
  if (o.range && at < now - RANGE_MS[o.range]) return false;
  if (o.from && at < Date.parse(o.from)) return false;
  // a day given alone means the whole of it
  if (o.to && Date.parse(v.started) >= Date.parse(o.to) + (/^\d{4}-\d\d-\d\d$/.test(o.to) ? 86_400_000 : 0)) return false;
  return !(o.minClicks && v.clicks < o.minClicks);
}

/** Whether a visit's story passes the rest of them. */
export function storyFits(v, o, now) {
  const f = facts(v, now);
  if (o.page && !v.story.pages.some((p) => pageMatch(p.route, o.page))) return false;
  if (o.clicked) {
    const w = o.clicked.toLowerCase();
    if (!v.story.clicks.some((x) => `${x.l} ${x.k}`.toLowerCase().includes(w))) return false;
  }
  if (o.with) return { dead: f.dead, rage: f.rage, error: f.errors, finding: f.findings }[o.with] > 0;
  return true;
}

/** Where visits end: per page, how many reached it, how many ended there, how long they stayed, the last thing done. */
export function ends(list, now) {
  const reached = new Map();
  for (const v of list) for (const r of new Set(v.story.pages.map((p) => p.route))) reached.set(r, (reached.get(r) ?? 0) + 1);
  const over = list.map((v) => ({ v, f: facts(v, now) })).filter((x) => !x.f.going);
  return group(over, (x) => x.f.end, (x) => ({ route: x.f.end, items: [] }))
    .map((g) => ({
      route: g.route,
      reached: reached.get(g.route) ?? g.items.length,
      ended: g.items.length,
      stay: median(g.items.map((x) => x.f.endStay)),
      last: tally(g.items.map((x) => x.f.last ?? "Nothing clicked"), 3),
      recs: g.items.map((x) => x.v.rec).slice(0, 5),
    }))
    .sort((a, b) => b.ended - a.ended || a.route.localeCompare(b.route));
}

/** The most frequent of some words: [{ what, count }]. */
function tally(words, max) {
  const by = new Map();
  for (const w of words) by.set(w, (by.get(w) ?? 0) + 1);
  return [...by].map(([what, count]) => ({ what, count })).sort((a, b) => b.count - a.count || a.what.localeCompare(b.what)).slice(0, max);
}

/** Clicks after which nothing changed on the page, by element and page: the most visits first. */
export function deadClicks(list) {
  const all = list.flatMap((v) => v.story.clicks.map((x) => ({ x, rec: v.rec, route: v.story.pages[x.p]?.route ?? "/" })));
  const key = (e) => `${e.route}\n${e.x.l || e.x.k}`;
  const total = new Map();
  for (const e of all) total.set(key(e), (total.get(key(e)) ?? 0) + 1);
  return group(all.filter((e) => e.x.d), key, (e) => ({ route: e.route, what: elementOf(e.x), tag: e.x.g, key: e.x.k, id: key(e), items: [] }))
    .map(({ items, id, ...g }) => {
      const recs = [...new Set(items.map((e) => e.rec))];
      return { ...g, visits: recs.length, dead: items.length, clicks: total.get(id), recs: recs.slice(0, 5) };
    })
    .sort((a, b) => b.visits - a.visits || b.dead - a.dead || a.route.localeCompare(b.route));
}

/** What visitors ran into (rage clicks, JavaScript errors, GenClass findings), by what it was and where. */
export function troubles(list) {
  const all = list.flatMap((v) => (v.story.problems ?? []).map((p) => ({ p, rec: v.rec, what: withoutBodies(p.s).replace(/\s*\(#\d+\)/, "").replace(/,\s*waiting [\d.]+ ?m?s\b/, "") })));
  // the same request is one line, whatever its number in the visit and however long it waited
  return group(all, (e) => `${e.p.k}\n${e.what}\n${e.p.r}`, (e) => ({ kind: e.p.k, what: e.what || null, route: e.p.r, items: [] }))
    .map(({ items, ...g }) => {
      const recs = [...new Set(items.map((e) => e.rec))];
      return { ...g, visits: recs.length, count: items.reduce((k, e) => k + e.p.n, 0), recs: recs.slice(0, 5) };
    })
    .sort((a, b) => b.visits - a.visits || b.count - a.count || a.route.localeCompare(b.route));
}

/** Every page: visits, how long they stay, how many end there, clicks that did nothing, problems, paint timings. */
export function pagesOf(list, now) {
  const end = new Map(ends(list, now).map((e) => [e.route, e.ended]));
  return group(list.flatMap((v) => v.story.pages.map((p) => ({ p, rec: v.rec }))), (e) => e.p.route, (e) => ({ route: e.p.route, items: [] }))
    .map(({ route, items }) => {
      const sum = (f) => items.reduce((k, e) => k + (f(e.p) || 0), 0);
      const lcp = items.filter((e) => !e.p.soft && e.p.lcp).map((e) => e.p.lcp);
      return { route, visits: new Set(items.map((e) => e.rec)).size, views: items.length, stay: median(items.map((e) => e.p.ms)), ended: end.get(route) ?? 0, clicks: sum((p) => p.clicks), dead: sum((p) => p.dead), rage: sum((p) => p.rage), errors: sum((p) => p.errors), findings: sum((p) => p.findings), lcp: p75(lcp), loads: lcp.length };
    })
    .sort((a, b) => b.visits - a.visits || a.route.localeCompare(b.route));
}

/** The ways through the site: the pages of a visit in order, the most visits first. */
export const paths = (list) =>
  group(list, (v) => routeOf(v.story).join("\n"), (v) => ({ route: routeOf(v.story), items: [] }))
    .map(({ route, items }) => ({ route, visits: items.length, stay: median(items.map((v) => v.story.ms)), recs: items.map((v) => v.rec).slice(0, 5) }))
    .sort((a, b) => b.visits - a.visits || a.route.length - b.route.length || a.route.join().localeCompare(b.route.join()));

/** One page: where visitors came from and went, what they clicked there and whether it answered, how they left. */
export function onePage(list, want, now) {
  const from = [];
  const next = [];
  const stays = [];
  const clicked = [];
  const words = [];
  for (const v of list) {
    const pages = v.story.pages;
    pages.forEach((p, i) => {
      if (!pageMatch(p.route, want)) return;
      stays.push(p.ms);
      if (!i || !pageMatch(pages[i - 1].route, want)) from.push(i ? pages[i - 1].route : "(the visit began here)");
      if (pages[i + 1] ? !pageMatch(pages[i + 1].route, want) : !facts(v, now).going) next.push(pages[i + 1]?.route ?? "(the visit ended here)");
      for (const x of v.story.clicks) if (x.p === i) clicked.push({ x, rec: v.rec });
      for (const s of v.story.steps) if (["error", "finding"].includes(s.k) && s.t >= p.t && s.t < p.t + p.ms) words.push(s.s);
    });
  }
  const visits = list.filter((v) => v.story.pages.some((p) => pageMatch(p.route, want)));
  const left = visits.map((v) => ({ v, f: facts(v, now) })).filter((e) => !e.f.going && pageMatch(e.f.end, want));
  return {
    page: want,
    visits: visits.length,
    views: stays.length,
    stay: median(stays),
    from: tally(from, 8),
    next: tally(next, 8),
    clicks: group(clicked, (e) => e.x.l || e.x.k, (e) => ({ what: elementOf(e.x), tag: e.x.g, items: [] }))
      .map(({ items, ...g }) => ({ ...g, visits: new Set(items.map((e) => e.rec)).size, clicks: items.length, dead: items.filter((e) => e.x.d).length }))
      .sort((a, b) => b.visits - a.visits || b.clicks - a.clicks),
    problems: tally(words, 12),
    left: { visits: left.length, last: tally(left.map((e) => e.f.last ?? "Nothing clicked"), 8), quiet: median(left.map((e) => e.f.quiet)), recs: left.map((e) => e.v.rec).slice(0, 10) },
  };
}

/** Who gets how far through some pages in that order (other pages in between are fine), and where the others stopped. */
export function funnel(list, steps, now) {
  const at = list.map((v) => {
    const times = [];
    let i = 0;
    for (const p of v.story.pages) if (i < steps.length && pageMatch(p.route, steps[i])) times[i++] = p.t;
    return { v, times };
  });
  return steps.map((page, i) => {
    const here = at.filter((x) => x.times.length > i);
    const stopped = here.filter((x) => x.times.length === i + 1 && i + 1 < steps.length && !facts(x.v, now).going);
    return {
      page,
      visits: here.length,
      took: i ? median(here.map((x) => x.times[i] - x.times[i - 1])) : null,
      stopped: stopped.length,
      ended: tally(stopped.map((x) => facts(x.v, now).end), 5),
      last: tally(stopped.map((x) => facts(x.v, now).last ?? "Nothing clicked"), 5),
      recs: stopped.map((x) => x.v.rec).slice(0, 10),
    };
  });
}

/** Every step with these words in it: [{ rec, t, k, s }], and the visits they are in. */
export function find(list, words) {
  const w = words.toLowerCase();
  return list.map((v) => ({ v, steps: v.story.steps.filter((s) => s.s.toLowerCase().includes(w)) })).filter((x) => x.steps.length);
}

/**
 * A visit to read: the steps, without what only repeats. Window changes are left out, scrolling in a row is its last
 * step, and a long pause is a step.
 */
export function readable(story) {
  const list = [];
  let before = 0;
  for (const s of story.steps) {
    if (s.k === "resize") continue;
    const prev = list.at(-1);
    if (s.t - before >= PAUSE_MS) list.push({ t: before, k: "pause", s: `Nothing for ${time(s.t - before)}` });
    before = s.t;
    if (s.k === "scroll" && prev?.k === "scroll" && list.at(-1) === prev) list.pop();
    // a field and its label are clicked at the same moment: once is enough
    if (s.k === prev?.k && s.s === prev.s && s.t - prev.t < 50) continue;
    list.push({ t: s.t, k: s.k, s: s.s });
  }
  return list;
}

// ------------------------------------------------------------------------------------------------ the reading

const dirOf = () => join(dirname(credentialsPath()), "visits");
const fileOf = (id) => join(dirOf(), `${String(id).replace(/[^\w-]/g, "")}.json.gz`);

/** The stories kept of an app: { rec: { at, story } }. A file that cannot be read is nothing kept. */
function kept(id) {
  try {
    const j = JSON.parse(gunzipSync(readFileSync(fileOf(id))).toString("utf8"));
    return j && j.v === 1 && j.visits && typeof j.visits === "object" ? j.visits : {};
  } catch {
    return {};
  }
}
function keep(id, visits) {
  try {
    mkdirSync(dirOf(), { recursive: true, mode: 0o700 });
    const tmp = `${fileOf(id)}.${process.pid}`;
    writeFileSync(tmp, gzipSync(JSON.stringify({ v: 1, visits })), { mode: 0o600 });
    renameSync(tmp, fileOf(id));
  } catch {
    /* best effort: the next read asks genclass.dev again */
  }
}
/** Deletes every story kept on this machine (`genclass logout`). */
export function forgetVisits() {
  try {
    rmSync(dirOf(), { recursive: true, force: true });
  } catch {
    /* nothing kept, or not ours to delete */
  }
}

/** Whether a story has the parts the sums read; one with no page is a visitor who left before the page was recorded. */
const sound = (s) => !!s && Array.isArray(s.pages) && Array.isArray(s.steps) && Array.isArray(s.clicks);

/** The visits a file names (--only, --skip): every recording's id in it, whatever is around them. Null: no such file. */
export function idsIn(file, cwd) {
  try {
    return new Set(readFileSync(resolve(cwd ?? ".", file), "utf8").toLowerCase().match(/\b[0-9a-f]{16}\b/g) ?? []);
  } catch {
    return null;
  }
}

/** Every visit genclass.dev lists, newest first, page after page. `cut`: there are older ones it did not give. */
async function everyVisit(o, creds, id, max, deps) {
  const list = new Map();
  let before = null;
  let first = null;
  for (;;) {
    const r = await asking(o, creds, (cr) => fetchRecordings(cr, id, { ...deps, before }), deps);
    if (!r.ok) return first ? { ...first, recordings: [...list.values()], cut: true } : r;
    first ??= r;
    const had = list.size;
    for (const v of r.recordings) if (!list.has(v.rec)) list.set(v.rec, v);
    // a server from before paging gives its newest 200 and no cursor
    if (!r.older) return { ...first, recordings: [...list.values()], cut: r.recordings.length >= 200 && r.older === undefined };
    if (list.size === had) return { ...first, recordings: [...list.values()], cut: true };
    if (list.size >= max) return { ...first, recordings: [...list.values()].slice(0, max), cut: true, capped: true };
    before = r.older;
  }
}

/**
 * The visits that pass the filters, each with its story. `o.max`: the newest so many. `o.around` (a moment in ms): so
 * many from before it and so many since, so a fix is compared with what really was before it.
 */
export async function load(o, creds, target, deps) {
  const now = deps.now ?? Date.now();
  const spin = o.json || !interactive() ? null : spinner("Reading the visits");
  try {
    const r = await everyVisit(o, creds, target.id, o.around !== undefined ? Infinity : (o.max ?? (o.all ? Infinity : LIMIT)), deps);
    if (!r.ok) return r;
    let rows = r.recordings.filter((v) => rowFits(v, o, now));
    if (o.around !== undefined) {
      const fits = rows.length;
      const side = (since) => rows.filter((v) => Date.parse(v.started) >= o.around === since).slice(0, o.max ?? LIMIT);
      rows = [...side(true), ...side(false)];
      if (rows.length < fits) r.cut = r.capped = true;
    }
    const had = kept(target.id);
    const got = new Map();
    const ask = [];
    for (const v of rows) {
      const k = had[v.rec];
      if (k && k.at === v.lastAt && sound(k.story)) got.set(v.rec, quietAll(k.story));
      else ask.push(v);
    }
    let i = 0;
    await Promise.all(
      Array.from({ length: Math.min(READERS, ask.length) }, async () => {
        while (i < ask.length) {
          const v = ask[i++];
          const s = await fetchStory(creds, target.id, v.rec, deps).catch(() => null);
          if (s?.ok && sound(s.story)) got.set(v.rec, s.story);
        }
      }),
    );
    // what is kept: the visits genclass.dev still lists; when its list was cut, the older ones too, for their 30 days
    const listed = new Map(r.recordings.map((v) => [v.rec, v]));
    const oldest = Math.min(...r.recordings.map((v) => Date.parse(v.lastAt)));
    const next = {};
    for (const [rec, k] of Object.entries(had)) {
      const at = Date.parse(k?.at);
      if (listed.has(rec) || (r.cut && at < oldest && at > now - KEEP_MS)) next[rec] = { ...k, story: quietAll(k.story) };
    }
    for (const [rec, story] of got) next[rec] = { at: listed.get(rec).lastAt, story };
    keep(target.id, next);
    const told = rows.filter((v) => got.has(v.rec)).map((v) => ({ ...v, story: got.get(v.rec) }));
    const read = told.filter((v) => v.story.pages.length);
    return { ok: true, total: r.recordings.length, cut: !!r.cut, capped: !!r.capped, unread: rows.length - told.length, gone: told.length - read.length, visits: read.filter((v) => storyFits(v, o, now)) };
  } finally {
    spin?.stop();
  }
}

// ------------------------------------------------------------------------------------------------ the words

const room = () => width() - 2;
const many = (v, one, more = `${one}s`) => `${n(v)} ${v === 1 ? one : more}`;
const time = (v) => {
  const s = Math.max(0, Math.round(v / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s` : `${Math.floor(s / 3600)} h ${String(Math.floor((s % 3600) / 60)).padStart(2, "0")} min`;
};
const clock = (v) => `${Math.floor(v / 60_000)}:${String(Math.floor(v / 1000) % 60).padStart(2, "0")}`;
const share = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "0%");
const title = (text, aside = "") => {
  out();
  out(`  ${c.bold(text)}`);
  if (aside) block(aside, "  ", "  ", c.gray);
};
const block = (text, indent, next = indent, paint = (s) => s) => {
  wrap(text, room() - Math.max(visible(indent), visible(next))).forEach((l, i) => out(`${i ? next : indent}${paint(l)}`));
};
const row = (i, head, lines) => {
  block(head, `  ${c.gray(String(i + 1).padStart(3))}  `, "       ");
  for (const l of lines) if (l) block(l, "       ", "       ", c.gray);
};
const see = (recs) => (recs.length ? `see: ${recs.slice(0, 3).join(", ")}` : "");
const KIND = { error: "Error", finding: "Finding", rage: "Rage click" };
const more = (all, shown) => {
  if (all > shown) out(`       ${c.gray(`and ${n(all - shown)} more: add --all`)}`);
};
const told = (list) => list.map((x) => `${clean(x.what, 90)}${x.count > 1 ? ` x${n(x.count)}` : ""}`).join("; ");

const show = {
  ends(list, o, now, max) {
    const all = ends(list, now);
    title("Where visits end", "how many reached the page, how many of them ended there, and the last thing they did");
    all.slice(0, max).forEach((e, i) => row(i, `${c.bold(clean(e.route, 70))}  ${n(e.ended)} of ${n(e.reached)} ended here (${share(e.ended, e.reached)})`, [`stayed ${time(e.stay)} (the middle visit) · last: ${told(e.last)}`, see(e.recs)]));
    more(all.length, max);
  },
  dead(list, o, now, max) {
    const all = deadClicks(list);
    title("Clicks that did nothing", "nothing on the page changed within a second");
    if (!all.length) out(`    ${c.gray("None in these visits.")}`);
    all.slice(0, max).forEach((d, i) => row(i, `${c.bold(clean(d.what, 90))} ${c.gray(`(${clean(d.tag, 20)})`)}`, [`${clean(d.route, 60)} · ${many(d.visits, "visit")} · ${n(d.dead)} of ${many(d.clicks, "click")}`, see(d.recs)]));
    more(all.length, max);
  },
  problems(list, o, now, max) {
    const all = troubles(list);
    title("What visitors ran into");
    if (!all.length) block("No rage click, JavaScript error or GenClass finding in these visits.", "    ", "    ", c.gray);
    all.slice(0, max).forEach((p, i) => row(i, `${KIND[p.kind] ?? "Problem"}  ${c.bold(clean(p.what ?? "the recording does not say which", 200))}`, [`${clean(p.route, 60)} · ${many(p.visits, "visit")} · ${many(p.count, "time")}`, see(p.recs)]));
    more(all.length, max);
  },
  pages(list, o, now, max) {
    const all = pagesOf(list, now);
    title("Pages");
    all.slice(0, max).forEach((p, i) => row(i, `${c.bold(clean(p.route, 70))}  ${many(p.visits, "visit")}`, [[`stayed ${time(p.stay)}`, `${n(p.ended)} ended here`, `${n(p.dead)} of ${many(p.clicks, "click")} did nothing`, p.rage ? many(p.rage, "rage click") : "", p.errors ? many(p.errors, "error") : "", p.findings ? many(p.findings, "finding") : "", p.loads >= 5 ? `LCP ${n(p.lcp)} ms (p75)` : ""].filter(Boolean).join(" · ")]));
    more(all.length, max);
  },
  paths(list, o, now, max) {
    const all = paths(list);
    title("Ways through the site");
    all.slice(0, max).forEach((p, i) => row(i, `${many(p.visits, "visit")}  ${p.route.slice(0, 12).map((r) => clean(r, 60)).join(c.gray(" > "))}${p.route.length > 12 ? c.gray(` > ${n(p.route.length - 12)} more`) : ""}`, [`${time(p.stay)} (the middle visit)`, see(p.recs)]));
    more(all.length, max);
  },
  list(list, o, now, max) {
    title("Visits");
    list.slice(0, max).forEach((v, i) => row(i, visitHead(v, now), [`${facts(v, now).route.slice(0, 8).map((r) => clean(r, 50)).join(" > ")}`]));
    more(list.length, max);
  },
};

/** A visit in one line: its id, when, where from, how long, and what went wrong. */
function visitHead(v, now) {
  const f = facts(v, now);
  const wrong = [f.dead ? `${n(f.dead)} did nothing` : "", f.rage ? many(f.rage, "rage click") : "", f.errors ? many(f.errors, "error") : "", f.findings ? many(f.findings, "finding") : ""].filter(Boolean).join(", ");
  return `${c.bold(v.rec)}  ${c.gray([v.started?.slice(0, 16).replace("T", " "), ago(v.lastAt, now), v.device === "mobile" ? "phone" : v.device, [v.city, v.country].filter(Boolean).map((x) => clean(x, 40)).join(", "), time(v.story.ms), many(v.clicks, "click")].filter(Boolean).join(" · "))}${wrong ? `  ${c.yellow(wrong)}` : ""}`;
}

function showPage(d, max) {
  title(clean(d.page, 80), `${many(d.visits, "visit")} · ${many(d.views, "view")} · stayed ${time(d.stay)} (the middle view)`);
  const part = (name, list) => {
    if (!list.length) return;
    title(name);
    for (const x of list) block(`${String(n(x.count)).padStart(5)}  ${clean(x.what, 160)}`, "  ", "         ");
  };
  part("Came from", d.from);
  part("Went to", d.next);
  title("Clicked there");
  if (!d.clicks.length) out(`    ${c.gray("Nothing.")}`);
  d.clicks.slice(0, max).forEach((x, i) => row(i, `${c.bold(clean(x.what, 90))} ${c.gray(`(${clean(x.tag, 20)})`)}`, [`${many(x.visits, "visit")} · ${many(x.clicks, "click")}${x.dead ? ` · ${n(x.dead)} did nothing` : ""}`]));
  more(d.clicks.length, max);
  part("Went wrong there", d.problems);
  part("The last thing before leaving the site", d.left.last);
  if (d.left.visits) block(`${many(d.left.visits, "visit")} ended here, ${time(d.left.quiet)} after the last click (the middle visit). ${see(d.left.recs)}`, "  ", "  ", c.gray);
}

function showFunnel(list) {
  title("Who gets how far", "in this order; other pages in between are fine");
  list.forEach((s, i) => {
    row(i, `${c.bold(clean(s.page, 70))}  ${many(s.visits, "visit")}${i ? ` (${share(s.visits, list[i - 1].visits)} of the step before, ${share(s.visits, list[0].visits)} of the first)` : ""}`, [
      s.took === null ? "" : `after ${time(s.took)} (the middle visit)`,
      s.stopped ? `${many(s.stopped, "visit")} went no further: ended on ${told(s.ended)}` : "",
      s.stopped ? `last: ${told(s.last)}` : "",
      s.stopped ? see(s.recs) : "",
    ]);
  });
}

function showVisit(v, now) {
  out();
  block(visitHead(v, now), "  ", "    ");
  for (const s of readable(v.story)) {
    const paint = s.k === "open" || s.k === "go" ? c.bold : ["rage", "error", "finding"].includes(s.k) || s.s.includes("nothing on the page changed") ? c.yellow : ["pause", "scroll", "leave", "away", "back"].includes(s.k) ? c.gray : (x) => x;
    block(clean(s.s, 300), `  ${c.gray(clock(s.t).padStart(6))}  `, "          ", paint);
  }
}

// ------------------------------------------------------------------------------------------------ the command

const DEVICES = { desktop: "desktop", phone: "mobile", mobile: "mobile", tablet: "tablet" };
const day = (v) => /^\d{4}-\d\d-\d\d(T[\d:.]+Z?)?$/.test(v) && Number.isFinite(Date.parse(v));

/** What is wrong with the words and options of `genclass sessions`, or null. Before anything is asked of genclass.dev. */
export function sessionsWordsError(o, words) {
  const [w, ...rest] = words;
  if (w && !WORDS.includes(w) && !w.startsWith("/")) return `there is no part ${c.bold(w)}. The parts: ${WORDS.join(", ")}; or a page, as ${c.cyan("npx genclass sessions /pricing")}`;
  if (w === "find" && !rest.length) return `say which words. Try ${c.cyan('npx genclass sessions find "sign in"')}`;
  if (w === "funnel" && (rest.length < 2 || rest.length > 8 || rest.some((x) => !x.startsWith("/")))) return `a funnel is 2 to 8 pages. Try ${c.cyan("npx genclass sessions funnel / /pricing /sign-up")}`;
  if (w === "read" && rest.some((x) => !/^[0-9a-f]{4,16}$/i.test(x))) return `read takes visits by their id. Try ${c.cyan("npx genclass sessions list")}`;
  if (w && !["find", "funnel", "read"].includes(w) && rest.length) return `${c.bold(rest[0])} is one word too many`;
  if (o.page !== undefined && !String(o.page).startsWith("/")) return `--page is a path, as ${c.cyan("--page /pricing")} (${c.cyan("--page /account/...")}: everything below it)`;
  if (o.device !== undefined && !DEVICES[String(o.device).toLowerCase()]) return "--device is desktop, phone or tablet";
  if (o.with !== undefined && !KINDS.includes(o.with)) return `--with is ${KINDS.join(", ")}`;
  if (o.range !== undefined && !RANGE_MS[o.range]) return "--range is 24h, 7d or 30d (visits are kept 30 days)";
  if (o.minClicks !== undefined && !/^\d{1,4}$/.test(o.minClicks)) return "--min-clicks is a whole number";
  for (const k of ["from", "to"]) if (o[k] !== undefined && !day(o[k])) return `--${k} is a day, as 2026-12-01`;
  return null;
}

/**
 * `genclass sessions [part | /page | find | funnel | read]`. Exit code 0; 1 when the visits could not be read.
 * @param {{ cwd?: string, app?: string, all?: boolean, json?: boolean, out?: string, words?: string[], page?: string, place?: string, device?: string, range?: string, from?: string, to?: string, clicked?: string, with?: string, minClicks?: string, only?: string, skip?: string }} o
 * @param {{ fetchFn?: typeof fetch, now?: number }} [deps]
 */
export async function sessions(o = {}, deps = {}) {
  const [w = null, ...rest] = o.words ?? [];
  const files = {};
  for (const k of ["only", "skip"]) {
    if (!o[k]) continue;
    files[k] = idsIn(o[k], o.cwd);
    if (files[k]) continue;
    if (o.json) out(JSON.stringify({ ok: false, error: `could not read ${o[k]}` }));
    else warn(`Could not read ${clean(o[k], 80)}. --${k} is a file with visits' ids in it.`);
    return 2;
  }
  const picked = await pickApp(o, deps, "sessions");
  if ("code" in picked) return picked.code;
  const { state, creds, target } = picked;
  const now = deps.now ?? Date.now();
  const q = { ...o, ...files, device: o.device ? DEVICES[String(o.device).toLowerCase()] : null, minClicks: Number(o.minClicks ?? 0), ids: w === "read" ? rest.map((x) => x.toLowerCase()) : [] };
  const r = await load(q, creds, target, deps);
  if (!r.ok) return refused(r, { what: "Recordings", command: "sessions", browserUrl: target.dashboard_url, json: o.json });
  const list = r.visits;
  const words = rest.join(" ");
  const answer = () => {
    if (w === "find") return { find: find(list, words).map((x) => ({ rec: x.v.rec, started: x.v.started, steps: x.steps })) };
    if (w === "funnel") return { funnel: funnel(list, rest, now) };
    if (w === "read") return { visits: list };
    if (w?.startsWith("/")) return { page: onePage(list, w, now) };
    const all = { ends: () => ends(list, now), dead: () => deadClicks(list), problems: () => troubles(list), pages: () => pagesOf(list, now), paths: () => paths(list), list: () => list.map(({ story, ...v }) => ({ ...v, ...facts({ ...v, story }, now) })) };
    return Object.fromEntries((w ? [w] : PARTS.filter((p) => p !== "list")).map((p) => [p, all[p]()]));
  };
  // as data, the first JSON_MAX of every list and how many more there are: a coding agent reads all it is given, and
  // every visit of a busy month is more than it can hold (2026-12-29: 168,000 tokens). --all gives everything
  const bounded = (a) => {
    if (o.all) return a;
    const more = {};
    const cut = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, Array.isArray(v) && v.length > JSON_MAX ? ((more[k] = v.length - JSON_MAX), v.slice(0, JSON_MAX)) : v]));
    return Object.keys(more).length ? { ...cut, more, everything: "add --all, or --out visits.jsonl for a file" } : cut;
  };
  const counts = { visits: list.length, listed: r.total, unread: r.unread, left_before_recorded: r.gone, older_visits_left_out: r.cut };
  if (o.out) {
    const file = resolve(o.cwd ?? ".", o.out);
    try {
      writeFileSync(file, list.map((v) => `${JSON.stringify({ ...v, facts: facts(v, now) })}\n`).join(""), { mode: 0o600 });
    } catch (e) {
      if (o.json) out(JSON.stringify({ ok: false, error: `could not write ${o.out}` }));
      else warn(`Could not write ${clean(o.out, 80)}: ${clean(e?.code ?? "", 20)}`);
      return 1;
    }
    if (!o.json) {
      note(`${many(list.length, "visit")} with every step written to ${clean(o.out, 80)}, one per line. It holds your visitors' visits: keep it out of the repository.`);
      return 0;
    }
  }
  if (o.json) {
    out(JSON.stringify({ ok: true, app: target.name, ...counts, ...bounded(answer()) }));
    return 0;
  }
  header({ app: target.name, framework: state.app.token === target.token ? state.app.framework : null, account: state.account?.label, plan: planName(state, target.token), host: state.host });
  const quick = list.filter((v) => facts(v, now).bounce).length;
  block(`${many(list.length, "visit")} read${list.length < r.total ? ` of ${n(r.total)}` : ""}${list.length ? ` · ${n(quick)} saw one page and clicked nothing` : ""}${r.gone ? ` · ${n(r.gone)} more left before the page was recorded` : ""}`, "  ");
  if (r.unread) warn(`${many(r.unread, "visit")} could not be read just now and ${r.unread === 1 ? "is" : "are"} not counted here. Run it again to read ${r.unread === 1 ? "it" : "them"}.`);
  if (r.cut) note(r.capped ? `The newest ${n(LIMIT)} visits. Add --all to read the older ones too.` : "There are older visits that genclass.dev did not list, so they are not counted here.");
  if (!list.length) {
    note(r.total ? "No visit fits these options." : "No recorded visits yet. They need Live Watch on in your app: npx genclass live on");
    out();
    return 0;
  }
  const max = o.all ? Infinity : w ? 20 : 5;
  if (w === "find") {
    const hits = find(list, words);
    title(`"${clean(words, 60)}"`, `${many(hits.reduce((k, x) => k + x.steps.length, 0), "step")} in ${many(hits.length, "visit")}`);
    hits.slice(0, max).forEach((x, i) => row(i, visitHead(x.v, now), x.steps.slice(0, 4).map((s) => `${clock(s.t)}  ${clean(s.s, 200)}`)));
    more(hits.length, max);
  } else if (w === "funnel") showFunnel(funnel(list, rest, now));
  else if (w === "read") {
    list.slice(0, max).forEach((v) => showVisit(v, now));
    if (list.length > max) out();
    more(list.length, max);
  } else if (w?.startsWith("/")) showPage(onePage(list, w, now), max);
  else for (const p of w ? [w] : ["ends", "dead", "problems"]) show[p](list, o, now, max);
  out();
  if (!w) {
    out(`  ${c.gray("One page in full")}  ${c.cyan(`npx genclass sessions ${clean(ends(list, now)[0]?.route ?? "/", 40)}`)}`);
    out(`  ${c.gray("Read the visits")}   ${c.cyan("npx genclass sessions read --with dead")}`);
    out(`  ${c.gray("Everything")}        ${c.cyan("npx genclass sessions --out all.jsonl")}`);
    out();
  }
  return 0;
}
