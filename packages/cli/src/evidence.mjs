// What the visits themselves say about why something went wrong: who met it and who did not, what people did just before
// it, whether they got any further, when it began, and which of the things that went wrong are one and the same. A
// coding agent reads code quickly; what it cannot read there is what happened. Used by `genclass brief` (brief.mjs).
//
// Invariants:
// - Pure: visits in, words and numbers out. No file, no network, no clock.
// - A difference is said only when it is too large to be chance (Fisher's exact test, CHANCE) and there are visits on
//   both sides to compare. "All 9 on phones" alone says nothing when everyone is on a phone, so the other side's number
//   is always given with it.
// - Counted, never judged: "right after", "on phones" and "then left" are what the recordings show, not a cause.
// - Only a page's address, a control's own words and the kind of device or country go into a sentence: nothing a visitor
//   typed is in a story, and a request's body is cut out before it gets here (api.mjs quietAll).

/** How likely a difference may be chance and still be said. */
export const CHANCE = 0.02;
/** What a person did this long before it can be what led to it. */
const JUST_BEFORE_MS = 15_000;
/** Two things that go wrong this close together in the same visits are one moment. */
const SAME_MOMENT_MS = 3000;
/** Who is still on the page this long after it did not leave because of it. */
const SOON_MS = 60_000;
/** A page left this soon was hardly read. */
const QUICK_MS = 3000;
const PRESSED = new Set(["a", "button", "input", "select", "summary"]);

const DEVICE = { mobile: "on phones", desktop: "on computers", tablet: "on tablets" };
const n = (v) => v.toLocaleString("en-US");

// ln(k!) by adding up: the numbers are visits, a few thousand at most
const LN = [0];
const lnFact = (k) => {
  for (let i = LN.length; i <= k; i++) LN[i] = LN[i - 1] + Math.log(i);
  return LN[k];
};
/** Fisher's exact test, one side: how likely at least `a` of `h` have it, when `b` of `f` others do and it makes no difference. */
export function byChance(a, h, b, f) {
  const all = h + f;
  const with_ = a + b;
  let p = 0;
  for (let k = a; k <= Math.min(h, with_); k++) {
    if (with_ - k > f) continue;
    p += Math.exp(lnFact(h) - lnFact(k) - lnFact(h - k) + (lnFact(f) - lnFact(with_ - k) - lnFact(f - with_ + k)) - (lnFact(all) - lnFact(with_) - lnFact(all - with_)));
  }
  return Math.min(1, p);
}

/** The view of a page in which it happened: the page of the visit that was open at `t`. */
const viewAt = (v, t) => v.story.pages.findLast((p) => p.t <= t + 50) ?? v.story.pages[0];
const timeIn = (x, v) => x.hit.get(v.rec) - Date.parse(v.started);

/** What a visit has that may tell the ones that met it from the ones that did not: { name: words }. `t`: when it was. */
function marks(v, view, x) {
  const i = v.story.pages.indexOf(view);
  const before = i > 0 ? v.story.pages.slice(0, i).findLast((p) => p.route !== view.route) : null;
  const from = before?.route ?? null;
  return {
    device: DEVICE[v.device] ?? null,
    // a page of an app that never loads a second time is always "opened inside the app": said only where both happen
    load: view.soft ? "opened the page from inside the app" : "loaded the page itself (its address, a reload or a link)",
    // two answers can cross when the second page is opened before the first one is there
    quick: before && before.ms < QUICK_MS ? `had left the page before it within ${QUICK_MS / 1000} s` : null,
    from: from ? `came from ${from}` : i > 0 ? null : "began their visit on it",
    ...(x.pages.length > 1 ? { page: `on ${view.route}` } : {}),
    country: v.country ? `from ${v.country}` : null,
  };
}

/** Who met it, against who could have and did not: at most two sentences, the clearest first. */
export function whoMet(x, visits, others = "did not meet it") {
  const met = [];
  const not = [];
  for (const v of visits) {
    if (!x.open.has(v.rec) || !v.story.pages.length) continue;
    // the page it happened on: a press that led to another page is not of that one, and one opened twice went wrong first
    const t = x.from?.has(v.rec) ? x.from.get(v.rec) - Date.parse(v.started) : x.hit.has(v.rec) ? timeIn(x, v) : null;
    if (t !== null) met.push(marks(v, v.story.pages.findLast((p) => x.pages.includes(p.route) && p.t <= t + 50) ?? viewAt(v, t), x));
    else not.push(marks(v, v.story.pages.findLast((p) => x.pages.includes(p.route)) ?? v.story.pages.at(-1), x));
  }
  if (met.length < 3 || not.length < 3) return [];
  const found = [];
  for (const name of new Set(met.flatMap((m) => Object.keys(m)))) {
    const by = new Map();
    for (const m of met) if (m[name]) by.set(m[name], (by.get(m[name]) ?? 0) + 1);
    for (const [words, a] of by) {
      const b = not.filter((m) => m[name] === words).length;
      if (a / met.length < 0.8 || a / met.length - b / not.length < 0.3) continue;
      const p = byChance(a, met.length, b, not.length);
      if (p <= CHANCE) found.push({ p, name, words: `${a === met.length ? `all ${n(a)}` : `${n(a)} of the ${n(met.length)}`} ${words}; of the ${n(not.length)} who ${others}, ${n(b)}` });
    }
  }
  return found.sort((a, b) => a.p - b.p).slice(0, 2).map((f) => f.words);
}

const plain = (s) => s.replace(/,? \d+ times\b.*$/, "").replace(/, and nothing on the page changed.*$/, "").replace(/\d+/g, "…");
/** What most people did last before it: { words, count, of } or null. */
export function justBefore(x, visits) {
  const by = new Map();
  const press = new Map();
  let of = 0;
  for (const v of visits) {
    if (!x.hit.has(v.rec)) continue;
    of++;
    const t = timeIn(x, v);
    const act = v.story.steps.findLast((s) => ["click", "type", "pick", "open", "go"].includes(s.k) && s.t <= t + 50 && s.t >= t - JUST_BEFORE_MS);
    if (!act) continue;
    by.set(plain(act.s), (by.get(plain(act.s)) ?? 0) + 1);
    // the control itself, for its place in the code
    const k = act.k === "click" ? v.story.clicks.findLast((c) => Math.abs(c.t - act.t) <= 50 && PRESSED.has(c.g)) : null;
    if (k?.l) press.set(plain(act.s), { label: k.l, key: k.k });
  }
  const [top] = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return top && (top[1] >= 2 || of === 1) && top[1] / of >= 0.6 ? { words: top[0], count: top[1], of, ...(press.has(top[0]) ? { press: press.get(top[0]) } : {}) } : null;
}

/** Whether a visit went no further than the page where it was: it opened no other one, and was over soon after. */
function ended(v, view, t, soon = SOON_MS) {
  const i = v.story.pages.indexOf(view);
  return !v.story.pages.slice(i + 1).some((p) => p.route !== view.route) && v.story.ms - t <= soon;
}
/** Taps are this inexact, in pixels: beside the box others pressed in, and above or under it. */
const BESIDE = 24;
const ABOVE = 10;
/**
 * What lies under it: the control pressed in the very place where these pressed `x`, by others or by them another time,
 * on the same page at the same width.
 * { words, met, of } or null. Two controls of one page never share a place, unless one covers the other.
 */
export function liesOver(x, visits) {
  const boxes = new Map();
  const mine = [];
  for (const v of visits) {
    if (!x.open.has(v.rec)) continue;
    const t = x.hit.has(v.rec) ? timeIn(x, v) : null;
    for (const k of v.story.clicks) {
      const route = v.story.pages[k.p]?.route;
      if (!x.pages.includes(route) || !(k.w > 0)) continue;
      if (t !== null && Math.abs(k.t - t) <= 50) mine.push({ ...k, route });
      else if (k.l && !k.d && ["a", "button", "input"].includes(k.g)) {
        const id = JSON.stringify([route, k.w, plain(k.l), k.k]);
        boxes.set(id, [...(boxes.get(id) ?? []), { ...k, route }]);
      }
    }
  }
  if (mine.length < 2) return null;
  const by = new Map();
  for (const l of boxes.values()) {
    const xs = l.map((k) => k.x);
    const ys = l.map((k) => k.y);
    // pressed at very different heights: the page was another one each time, and a place in it says nothing
    if (Math.max(...ys) - Math.min(...ys) > 80) continue;
    for (const m of mine) {
      if (m.route !== l[0].route || m.w !== l[0].w || m.k === l[0].k) continue;
      if (m.x < Math.min(...xs) - BESIDE || m.x > Math.max(...xs) + BESIDE || m.y < Math.min(...ys) - ABOVE || m.y > Math.max(...ys) + ABOVE) continue;
      by.set(plain(l[0].l), (by.get(plain(l[0].l)) ?? new Set()).add(m));
    }
  }
  const [top] = [...by].sort((a, b) => b[1].size - a[1].size);
  return top && top[1].size >= 2 && top[1].size >= mine.length * 0.3 ? { words: top[0], met: top[1].size, of: mine.length } : null;
}

/**
 * The control inside it that most of them had pressed before it: "Got it" on a notice that is still there afterwards.
 * { words, met, of } or null.
 */
export function pressedInIt(x, visits) {
  const key = x.look?.key;
  if (!key) return null;
  const by = new Map();
  let of = 0;
  for (const v of visits) {
    if (!x.hit.has(v.rec)) continue;
    of++;
    for (const words of new Set(v.story.clicks.filter((k) => k.t < timeIn(x, v) && k.l && k.k?.startsWith(`${key} > `) && !k.d && PRESSED.has(k.g)).map((k) => plain(k.l)))) by.set(words, (by.get(words) ?? 0) + 1);
  }
  const [top] = [...by].sort((a, b) => b[1] - a[1]);
  return top && top[1] >= 2 && top[1] >= of * 0.5 ? { words: top[0], met: top[1], of } : null;
}

/**
 * Pages of one kind (/p/oak, /p/elm: the same file, other data), when the problem is on some of them and never on the
 * others: "only on 6 pages under /p: ...; never on the 9 others there (31 visits)". It says that the data decides.
 */
export function onlyThere(x, visits) {
  if (!x.hit || x.hit.size < 2) return null;
  const above = (r) => r.slice(0, r.lastIndexOf("/"));
  const up = above(x.pages[0]);
  if (!up || x.pages.some((r) => above(r) !== up || /\/(?::\w+|\*|…)$/.test(r))) return null;
  // each page: how many visits opened it, and in how many of them it went wrong on it first
  const on = new Map();
  const add = (r, met) => {
    const e = on.get(r) ?? { all: 0, met: 0 };
    e.all++;
    if (met) e.met++;
    on.set(r, e);
  };
  for (const v of visits) {
    const t = x.hit.has(v.rec) ? timeIn(x, v) : Infinity;
    const at = t < Infinity ? v.story.pages.findLast((p) => x.pages.includes(p.route) && p.t <= t + 50)?.route : null;
    const seen = new Set(v.story.pages.filter((p) => above(p.route) === up && p.t <= t + 50).map((p) => p.route));
    for (const r of seen) add(r, r === at);
  }
  const pages = [...on.values()];
  const mine = pages.filter((e) => e.met);
  const others = pages.length - mine.length;
  const visitsTo = pages.reduce((k, e) => k + (e.met ? 0 : e.all), 0);
  if (!mine.length || !others || visitsTo < 3) return null;
  // the pages were picked because it happened there once, so that once proves nothing: what counts is whether it
  // happened to the others who opened the same page
  const more = mine.reduce((k, e) => k + e.all - 1, 0);
  const again = mine.reduce((k, e) => k + e.met - 1, 0);
  const share = pages.reduce((k, e) => k + e.met, 0) / pages.reduce((k, e) => k + e.all, 0);
  if (more < 2 || again < more * 0.8 || atLeast(again, more, share) > CHANCE) return null;
  const names = [...on].filter(([, e]) => e.met).map(([r]) => r.slice(up.length + 1));
  return `only on ${mine.length === 1 ? "this page" : `${n(mine.length)} pages`} under ${up}${mine.length === 1 ? "" : ` (${names.slice(0, 8).join(", ")}${names.length > 8 ? ", …" : ""})`}, to ${n(again + mine.length)} of ${n(more + mine.length)} who opened ${mine.length === 1 ? "it" : "them"}, and never on the ${others === 1 ? "other one" : `${n(others)} others`} there (${n(visitsTo)} visits): compare their data`;
}
/** How likely `k` or more of `n` are when each has the chance `p`. */
function atLeast(k, n, p) {
  if (p >= 1) return 1;
  let one = (1 - p) ** n;
  let below = 0;
  for (let i = 0; i < k; i++) {
    below += one;
    one *= ((n - i) / (i + 1)) * (p / (1 - p));
  }
  return Math.max(0, 1 - below);
}

/**
 * Whether people got any further: of the visits that met it, how many ended there within a minute, and how many of the
 * others who were on the page ended on it. { left, met, others, othersLeft, again }, `again` being those who loaded the
 * same page once more right after it.
 */
export function outcome(x, visits, going = () => false) {
  const o = { left: 0, met: 0, others: 0, othersLeft: 0, again: 0 };
  for (const v of visits) {
    if (!x.open.has(v.rec) || !v.story.pages.length || going(v)) continue;
    if (x.hit.has(v.rec)) {
      o.met++;
      const t = timeIn(x, v);
      const view = viewAt(v, t);
      if (ended(v, view, t)) o.left++;
      // ("/products/:id" after "/products/:id" is most often another product)
      const next = v.story.pages[v.story.pages.indexOf(view) + 1];
      if (next && !next.soft && next.route === view.route && !next.route.includes(":") && next.t - t <= SOON_MS) o.again++;
    } else {
      const view = v.story.pages.findLast((p) => x.pages.includes(p.route));
      if (!view) continue;
      o.others++;
      if (ended(v, view, view.t, Infinity)) o.othersLeft++;
    }
  }
  return o;
}

/**
 * When it began: { at, before, since: [hit, open] }, when so many visits went well before the first that did not that
 * this is hardly chance. Null: it may have been there all along.
 */
export function began(x, visits) {
  if (x.hit.size < 3) return null;
  const at = Math.min(...x.hit.values());
  let before = 0;
  let open = 0;
  for (const v of visits) if (x.open.has(v.rec)) Date.parse(v.started) + v.story.ms < at ? before++ : open++;
  // all of `hit` among the later ones and none among the earlier, if it had been there all along
  return before >= 5 && byChance(x.hit.size, open, 0, before) <= CHANCE ? { at, before, since: [x.hit.size, open] } : null;
}

/**
 * What the others pressed on the page and the ones that met it never did, or never with an answer: { words, met, of,
 * others, all } or null. A control people can no longer reach shows here and nowhere else; one they had pressed before
 * it happened (the fields of the form they were sending) is none.
 */
export function othersPressed(x, visits) {
  const by = new Map();
  let of = 0;
  let all = 0;
  for (const v of visits) {
    if (!x.open.has(v.rec)) continue;
    const views = new Set(v.story.pages.flatMap((p, i) => (x.pages.includes(p.route) ? [i] : [])));
    if (!views.size) continue;
    const met = x.hit.has(v.rec);
    met ? of++ : all++;
    for (const words of new Set(v.story.clicks.filter((k) => views.has(k.p) && k.l && PRESSED.has(k.g)).map((k) => plain(k.l)))) {
      const e = by.get(words) ?? { met: 0, others: 0 };
      met ? e.met++ : e.others++;
      by.set(words, e);
    }
  }
  if (of < 3 || all < 5) return null;
  const found = [...by].filter(([, e]) => e.others >= all * 0.5 && e.met <= of * 0.2).map(([words, e]) => ({ words, ...e, p: byChance(e.others, all, e.met, of) })).filter((e) => e.p <= CHANCE);
  const [top] = found.sort((a, b) => a.p - b.p || b.others - a.others);
  return top ? { words: top.words, met: top.met, of, others: top.others, all } : null;
}

/**
 * A visit to the same page in which it did not happen, the most like the ones that met it, to lay next to them:
 * { visit, t } with `t` the moment to look at, or null. Best is one where the visitor did the same thing just before
 * and got to another page.
 */
export function wentWell(x, visits, after = null) {
  let best = null;
  const met = visits.filter((v) => x.hit.has(v.rec));
  const did = new Map();
  for (const v of met) for (const s of new Set(v.story.steps.filter((y) => ["click", "type", "pick"].includes(y.k)).map((y) => plain(y.s)))) did.set(s, (did.get(s) ?? 0) + 1);
  for (const v of visits) {
    if (!x.open.has(v.rec) || x.hit.has(v.rec)) continue;
    const view = v.story.pages.findLast((p) => x.pages.includes(p.route));
    if (!view) continue;
    const here = v.story.steps.filter((y) => y.t >= view.t && y.t <= view.t + view.ms + 50);
    const acts = here.filter((y) => ["click", "type", "pick"].includes(y.k));
    if (!acts.length) continue;
    const same = after && acts.findLast((y) => plain(y.s) === after);
    const on = v.story.pages.some((p) => p.t > view.t && p.route !== view.route);
    const like = [...new Set(acts.map((y) => plain(y.s)))].reduce((k, y) => k + (did.get(y) ?? 0), 0) / Math.max(1, met.length);
    const score = (same ? 100 : 0) + (on ? 10 : 0) + like;
    if (!best || score > best.score || (score === best.score && v.started > best.visit.started)) best = { visit: v, t: (same || acts.at(-1)).t, score };
  }
  return best && best.score >= 1 ? { visit: best.visit, t: best.t } : null;
}

/** What names a cause best: an error's own words, then a request, then a control. Anything else is no moment (3). */
const SAYS = (x) => (x.kind === "js-error" ? 0 : x.look?.request ? 1 : ["dead-click", "covered", "again"].includes(x.kind) && x.tier !== "looks" ? 2 : x.kind === "nowhere" ? 2.3 : x.kind === "reopened" ? 2.6 : 3);
/** Whether `b` can be `a` seen another way: a press and what it caused, a request and the error after it, one request twice. */
const oneThing = (a, b) => SAYS(b) < 3 && (SAYS(a) < SAYS(b) || (SAYS(a) === 1 && SAYS(b) === 1 && a.look.request.path === b.look.request.path && a.look.request.method === b.look.request.method) || (SAYS(a) === 2 && SAYS(b) === 2 && !!a.look?.key && a.look.key === b.look?.key && a.pages.some((r) => b.pages.includes(r))));
/**
 * One moment seen in several ways is one problem: a button that "does nothing" and the error its press threw. The items
 * without the ones that say less about a moment another item has; that one's `same` names them.
 */
export function oneMoment(items) {
  const list = [...items].sort((a, b) => SAYS(a) - SAYS(b) || b.hit?.size - a.hit?.size);
  const gone = new Set();
  // only items that share a visit can be one thing: thousands of errors that nobody shares are not worth comparing
  const of = new Map();
  list.forEach((x, i) => { for (const r of x.hit?.keys() ?? []) of.get(r)?.push(i) ?? of.set(r, [i]); });
  for (const a of list) {
    if (gone.has(a) || !a.hit) continue;
    const beside = [...new Set([...a.hit.keys()].flatMap((r) => of.get(r)))].sort((i, j) => i - j).map((i) => list[i]);
    for (const b of beside) {
      if (a === b || gone.has(b) || !b.hit || !oneThing(a, b)) continue;
      // presses that go on for a while: what they met may come with any of them
      const near = (r, t) => a.hit.has(r) && (Math.abs(a.hit.get(r) - t) <= SAME_MOMENT_MS || (b.from?.has(r) && a.hit.get(r) >= b.from.get(r) - SAME_MOMENT_MS && a.hit.get(r) <= t) || (b.last?.has(r) && a.hit.get(r) >= t && a.hit.get(r) <= b.last.get(r) + JUST_BEFORE_MS));
      const both = [...b.hit].filter(([r, t]) => near(r, t)).length;
      if (both < b.hit.size * 0.7 || (both < 2 && b.hit.size > 1)) continue;
      // an error on every page load is near everything: it explains what most of those who met it ran into
      // (people who opened one page again are measured against those who met it on that page)
      const met = b.kind === "reopened" && b.open ? [...a.hit.keys()].filter((r) => b.open.has(r)).length : a.hit.size;
      if (both < met * (SAYS(b) === 1 ? 0.5 : 0.3)) continue;
      gone.add(b);
      (a.same ??= []).push({ title: b.title, visits: both, tier: b.tier, look: b.look, kind: b.kind, open: b.open });
    }
  }
  return items.filter((x) => !gone.has(x));
}
