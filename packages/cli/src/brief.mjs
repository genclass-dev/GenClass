// `genclass brief`: what goes wrong for visitors of the live site, the worst first, with the code behind each one. The
// one command a coding agent (or a person) needs to start on a bug: it reads every recorded visit of the period
// (sessions.mjs) and the dashboard's problems (app.mjs), puts what belongs together into one list, and looks up the
// file and line in this folder (code.mjs). `brief 2` is one of them in full, with what the visitor did just before;
// `--since <commit | day>` says which are gone since a fix.
//
// Invariants:
// - Read only. The code is read on this machine and never sent; genclass.dev is asked only what `genclass sessions`
//   and `genclass problems` ask it.
// - The order is what each one costs (costOf): what stops people first, by how many visits met it and how many more of
//   them than of the others then left; what is only slow goes above that only when it lost more people. Where visits
//   end is no proof of a fault and comes after both, and what only looks wrong last.
// - Words about one visitor are taken out of the visits before anything is read from them (people.mjs).
// - Every line is counted, not judged: how many visits, of how many that opened the page. What only looks like a
//   problem is left out and the number is said: a rage click the page answered each time (a plus button), a click on
//   plain text, a wait too short to notice, and a control that answers most people (a gallery's thumbnail that already
//   changed the picture on hover has nothing left to do on the click: 2026-12-29, a real shop's working gallery).
// - "Gone" is said only when enough visits came since the fix for its absence to mean something (GONE); before that it
//   says how many more it takes. A commit's time is when it was made, not when it went live, and the answer says so.
// - A request is named by its method and address alone: what a page sent in it may be a visitor's, and is never printed.
// - Text from a visitor's page is data: it goes through clean(), and the answer says once that names are data.

import { c, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { fetchApp } from "./api.mjs";
import { n, pickApp, RANGE_WORDS } from "./app.mjs";
import { changedBefore, elementPlaces, errorPlaces, handlerUses, pageAsks, pageFiles, pressRuns, readCode, requestPlaces, usedBy } from "./code.mjs";
import { began, byChance, CHANCE, justBefore, liesOver, onlyThere, oneMoment, othersPressed, outcome, pressedInIt, wentWell, whoMet } from "./evidence.mjs";
import { withoutPeople } from "./people.mjs";
import { runGit } from "./git.mjs";
import { impactOf, infoOf, problemList, URGENT } from "./kinds.mjs";
import { refused } from "./session.mjs";
import { elementOf, facts, idsIn, load, median, p75, pagesOf, readable } from "./sessions.mjs";
import { planName } from "./state.mjs";
import { clean, header, note, warn, width, wrap } from "./tui.mjs";

const SHOWN = 5;
/** Visits read without --all: the newest ones of the period. A first read takes about 3 seconds per hundred. */
const VISITS = 400;
/** Pages people walk to for one reason, and leaving there is giving up. A "thank you" page is not one of them. */
const STEP = /(checkout|payment|\bpay\b|billing|cart|basket|sign-?up|register|sign-?in|log-?in|get-?started|onboard|setup|subscribe|booking|\bbook\b|reserve|apply|contact|quote)/i;
const DONE = /(thank|success|confirm|complete|receipt|welcome)/i;
/** What a button says that is pressed to get on, not to change something a little: pressed twice, it did not work the first time. */
const GETS_ON = /\b(?:order|pay|buy|check ?out|continue|next step|submit|save|send|sign (?:in|up)|log in|register|create|book|reserve|confirm|place|apply|subscribe|join|invite|upload|download|export|start|request|verify|finish|done|publish|post)\b/i;
/** Two presses closer than this are one double click; a person who waited for something and got nothing presses later. */
const AGAIN_MS = 700;
/** Two dead clicks closer than this are one double click. */
const SLIP_MS = 400;
/** The next page is what a press led to when it opens this soon after it. */
const LED_MS = 15_000;
/** Kinds that say themselves what was done just before. */
const SAID = new Set(["left", "slow-page", "slow-start", "dead-click", "covered", "again", "back", "astray", "unsent", "reopened", "nowhere"]);
const CONTROL = new Set(["a", "button", "input", "select", "textarea", "summary", "option"]);
/** Nobody notices a wait shorter than this. */
const WAIT_MS = 2000;
const GONE = 3;
/** A control is broken when it did nothing for this share of the visits that used it, on any page, and more than once. */
const BROKEN = 0.8;
/** A first byte later than this is "poor" (web.dev), and a page's quarter of slow loads says something from this many on. */
const FIRST_BYTE_MS = 1800;
const LOADS = 20;
/** What a control says of itself when it acts before the click. */
const HOVER = /onMouse(?:Enter|Over)|onPointerEnter|mouse(?:enter|over)|pointerenter/;
/** An element's name for counting: "Show image 2 of 6" and "Show image 5 of 9" are one button of a list. */
const nameOf = (k) => (k.l || k.k).replace(/\d+/g, "…");

const group = (list, key) => {
  const by = new Map();
  for (const v of list) by.set(key(v), [...(by.get(key(v)) ?? []), v]);
  return [...by.values()];
};
const many = (v, one, more = `${one}s`) => `${n(v)} ${v === 1 ? one : more}`;
const secs = (ms) => (ms < 10_000 ? `${(ms / 1000).toFixed(1)} s` : ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${Math.round(ms / 60_000)} min`);
const TIER = { stops: 0, slows: 1, looks: 2 };
const tierOf = (key) => ({ breaks: "stops", slows: "slows", cosmetic: "looks" })[impactOf(key)] ?? "slows";

/** A finding's request: its method and address, and how long it waited. Never what was sent in it. */
export function requestOf(s) {
  const m = /\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+([^\s{"]+)/.exec(s ?? "");
  const w = /waiting\s+([\d.]+)\s*s/.exec(s ?? "");
  return { method: m?.[1] ?? null, path: m ? m[2].split(/[?#]/)[0].replace(/[.,;:]+$/, "") : null, query: !!m && m[2].includes("?"), wait: w ? Number(w[1]) * 1000 : null };
}

/** Errors a browser reports that are nobody's bug: a harmless notice, and a script of another site, which says nothing. */
const NOISE = /ResizeObserver loop|^(?:Error:\s*)?Script error\.?/i;
/** An error's message without the place and the values in it: the same bug on two pages is one bug. */
const messageOf = (s) => s.replace(/\s*\([^()]*:\d+(?::\d+)?\)/g, "").trim();
const placeOf = (s) => /\(([^()]*:\d+)(?::\d+)?\)\s*$/.exec(s)?.[1] ?? null;

/**
 * Everything that went wrong in some visits, as one list, unordered: [{ id, tier, title, route, pages, hit: Map(rec ->
 * first time in ms), open: Set(rec), times, look, facts }] and what was left out, by why.
 * One problem is one item, on however many pages. `look`: what code.mjs can search for. `open`: the visits in which it
 * could have happened: the ones that opened its pages, or used its control.
 */
export function gather(list, now = Date.now()) {
  const opened = new Map();
  for (const v of list) for (const r of new Set(v.story.pages.map((p) => p.route))) opened.set(r, (opened.get(r) ?? new Set()).add(v.rec));
  const by = new Map();
  const hit = (id, v, t, route, make) => {
    let x = by.get(id);
    if (!x) by.set(id, (x = { id, hit: new Map(), times: 0, facts: [], on: new Map(), ...make() }));
    x.times++;
    x.on.set(route, (x.on.get(route) ?? 0) + 1);
    const at = Date.parse(v.started) + t;
    if (!x.hit.has(v.rec) || x.hit.get(v.rec) > at) x.hit.set(v.rec, at);
    return x;
  };
  const left = { answered: 0, text: 0, mostly: 0, noise: 0, offline: 0, unnamed: 0 };
  const texts = new Map();
  const used = new Map();
  // the kinds the visits themselves showed on a page, kept or not: the dashboard's count of them adds nothing
  const shown = new Set();
  for (const v of list) {
    const s = v.story;
    const found = (s.problems ?? []).filter((p) => p.k === "finding").map((p) => ({ p, q: requestOf(p.s) }));
    // several requests failing in one visit, or some of them with no answer at all, is most likely that visitor's
    // connection (a laptop waking up): the endpoint's fault only when other visitors met it too (below)
    const failed = found.filter((f) => ["failing", "transient"].includes(f.p.d));
    const offline = new Set(failed.map((f) => f.q.path)).size >= 3 || (failed.reduce((k, f) => k + f.p.n, 0) >= 2 && failed.some((f) => /\(network error\)/.test(f.p.s)));
    for (const { p, q } of found) {
      const key = p.d;
      shown.add(`${key} ${p.r}`);
      if (!key || key === "other") left.unnamed += p.n;
      if (!key || key === "other" || (key === "slow" && q.wait !== null && q.wait < WAIT_MS)) continue;
      const name = infoOf({ key }).name;
      // reading the same thing twice costs a request; sending it twice may cost an order
      const tier = key === "duplicate" && q.method === "GET" ? "slows" : tierOf(key);
      const x = hit(`finding ${key} ${q.path ? `${q.method} ${q.path}` : p.r}`, v, p.t, p.r, () => ({ tier, kind: key, title: q.path ? `${name}: ${q.method} ${q.path}` : name, look: q.path ? { request: q } : {} }));
      x.times += p.n - 1;
      // second press of button "Placing order": what the button said at that moment is a clue of its own
      const press = !q.path && /second press of [\w-]+ ["']([^"']{1,60})["']/.exec(p.s ?? "");
      if (press) (x.press ??= new Map()).set(press[1], (x.press.get(press[1]) ?? 0) + 1);
      if (offline && ["failing", "transient", "slow"].includes(key)) (x.off ??= new Set()).add(v.rec);
      // what came back: the recording says it behind the request, "(HTTP 500)", "(network error)", "(timed out)"
      const how = /\((HTTP \d{3}|network error|timed out)[^)]*\)\s*$/.exec(p.s ?? "")?.[1];
      if (how) (x.how ??= new Map()).set(how, (x.how.get(how) ?? 0) + p.n);
      if (q.wait) x.wait = Math.max(x.wait ?? 0, q.wait);
    }
    for (const p of s.problems ?? []) {
      if (p.k !== "error") continue;
      const said = messageOf(p.s);
      if (!said || NOISE.test(said)) left.noise += p.n;
      else hit(`error ${said.replace(/(['"]).*?\1|\d+|•[•\s]*/g, "#")}`, v, p.t, p.r, () => ({ tier: "stops", kind: "js-error", title: `JavaScript error: ${said}`, look: { error: said, at: placeOf(p.s) } })).times += p.n - 1;
    }
    const same = new Map();
    for (const k of s.clicks) {
      // a click into a frame is answered inside it, where the recording cannot look
      if (k.g === "iframe") continue;
      const what = `${k.g} ${nameOf(k)}`;
      same.set(what, [...(same.get(what) ?? []), k]);
    }
    for (const [what, clicks] of same) {
      const k = clicks[0];
      const route = s.pages[k.p]?.route ?? "/";
      const dead = clicks.filter((x) => x.d);
      if (CONTROL.has(k.g)) used.set(what, (used.get(what) ?? new Set()).add(v.rec));
      if (clicks.some((x) => x.r) && !dead.length) left.answered++;
      if (!dead.length) continue;
      if (CONTROL.has(k.g)) {
        const x = hit(`dead ${what}`, v, dead[0].t, route, () => ({ tier: "stops", kind: "dead-click", title: `${clean(elementOf(k).replace(/\d+/g, "…"), 80)} does nothing when clicked`, look: { label: k.l, key: k.k }, el: what }));
        x.times += dead.length - 1;
        if (clicks.some((y) => y.r)) x.rage = (x.rage ?? 0) + 1;
      } else texts.set(what, [...(texts.get(what) ?? []), { v, k, route, dead }]);
    }
  }
  const dropped = new Set();
  for (const x of [...by.values()]) {
    // only visitors whose own connection dropped, and fewer than three of them
    if (x.off && x.off.size === x.hit.size && x.hit.size < 3) {
      for (const r of x.off) dropped.add(r);
      by.delete(x.id);
    }
    if (!x.el) continue;
    x.open = used.get(x.el);
    // it answered some of the people who used it, or it was one click: not a broken control
    if (x.hit.size >= x.open.size * BROKEN && x.times > 1) continue;
    left.mostly += x.times;
    by.delete(x.id);
  }
  left.offline = dropped.size;
  // plain text and boxes: a few words that several visitors take for a button; a click on a box or a long text is not one
  for (const [what, l] of texts) {
    // the same thing on several pages (a notice at the foot of all of them) is one
    const of = new Set(l.flatMap((e) => [...(opened.get(e.route) ?? [])])).size;
    // the same thing tapped again and again by several people is no slip: it may lie over the control they mean
    const again = l.filter(({ dead }) => dead.filter((y, i) => !i || y.t - dead[i - 1].t >= SLIP_MS).length >= 2);
    // a drawing, a film or the empty page is pressed for its own sake
    if (!/^(?:canvas|video|audio|svg|path|main|body|html|object|embed)$/.test(l[0].k.g) && again.length >= 3 && again.length >= l.length / 2 && again.length >= of * 0.05) {
      for (const { v, k, route, dead } of l) hit(`covered ${what}`, v, dead[0].t, route, () => ({ tier: "stops", kind: "covered", title: `${k.l ? `"${clean(k.l, 60)}" (${k.g})` : clean(k.k, 80)} is pressed again and again and does nothing`, look: { label: k.l, key: k.k }, facts: ["it is no control: what people mean to press may lie under it"] })).times += dead.length - 1;
    } else if (l.length < 3 || l.length < of * 0.02 || !l[0].k.l || l[0].k.l.length > 40 || !/\p{L}{2}/u.test(l[0].k.l)) left.text += l.length;
    else
      for (const { v, k, route, dead } of l) hit(`text ${what}`, v, dead[0].t, route, () => ({ tier: "looks", kind: "dead-click", title: `${clean(elementOf(k), 80)} looks clickable and is not`, look: { label: k.l, key: k.k } }));
  }
  stuckPresses(list, hit);
  sentBack(list, hit);
  const forms = formsOf(list);
  wentAstray(list, hit, forms);
  neverSent(hit, forms, (v) => facts(v, now).going);
  openedAgain(list, hit);
  ledNowhere(list, hit);
  // where visits end short: people walked to a page that asks something of them, and went no further
  for (const [route, recs] of opened) {
    if (!STEP.test(route) || DONE.test(route) || recs.size < 5) continue;
    const there = list.filter((v) => recs.has(v.rec) && !facts(v, now).going);
    const ended = there.filter((v) => facts(v, now).end === route);
    if (ended.length < 3 || ended.length < there.length / 2) continue;
    const id = `left ${route}`;
    for (const v of ended) hit(id, v, v.story.pages.at(-1).t, route, () => ({ tier: URGENT.page.test(route) ? "stops" : "slows", kind: "left", title: `Visits end on ${route}`, look: { page: true }, open: new Set(there.map((x) => x.rec)) }));
    const x = by.get(id);
    const last = ended.map((v) => v.story.pages.at(-1));
    const did = (v, k) => v.story.steps.some((s) => s.k === k && s.t >= v.story.pages.at(-1).t);
    const still = ended.filter((v) => !v.story.clicks.some((k) => k.p === v.story.pages.length - 1)).length;
    const typed = ended.filter((v) => did(v, "type")).length;
    // a form in a frame (Stripe's) is filled in inside it, where a recording sees nothing
    const framed = there.some((v) => v.story.clicks.some((k) => k.g === "iframe" && v.story.pages[k.p]?.route === route));
    x.facts.push([`stayed ${secs(median(last.map((p) => p.ms)))} there (the middle visit)`, still ? `${n(still)} clicked nothing on it${framed ? " that a recording can see (part of the page is another site's frame)" : ""}` : "", typed ? `${n(typed)} had started typing` : ""].filter(Boolean).join(", "));
    const direct = ended.filter((v) => v.story.pages[0].route === route).length;
    if (direct) x.facts.push(`${n(direct)} of them opened it directly, not from another page`);
    // the same kind of device in the same place on the same day may be one person coming back
    const alike = Math.max(...group(ended, (v) => `${v.device} ${v.country} ${v.city} ${v.started.slice(0, 10)}`).map((g) => g.length));
    if (alike >= 3) x.facts.push(`${n(alike)} of them came from one place, on one kind of device, on one day: that may be one person coming back`);
    if (URGENT.page.test(route)) x.facts.push("paying on another site (Stripe's page, a bank) counts as ending here too");
    x.ended = new Set(ended.map((v) => v.rec));
  }
  // a page that takes long to show: the slowest quarter of its loads. Pages of one kind (/rooms/a, /rooms/b) are one
  const slow = pagesOf(list, now).filter((p) => p.loads >= 5 && p.lcp >= 4000);
  const above = (r) => r.slice(0, r.lastIndexOf("/"));
  for (const l of group(slow, (p) => (slow.filter((q) => above(p.route) && above(q.route) === above(p.route)).length > 1 ? above(p.route) : p.route))) {
    const routes = new Set(l.map((p) => p.route));
    const met = list.flatMap((v) => v.story.pages.filter((q) => routes.has(q.route) && !q.soft && q.lcp >= 4000).slice(0, 1).map((q) => ({ v, q })));
    const worst = Math.max(...l.map((p) => p.lcp));
    const facts = [l.length > 1 ? `the slowest quarter of their loads (LCP): ${l.slice(0, 4).map((p) => `${p.route} ${secs(p.lcp)} (${many(p.loads, "load")})`).join(", ")}` : `the slowest quarter of ${n(l[0].loads)} loads (LCP)`];
    const wait = median(met.map((e) => e.q.ttfb || 0));
    const server = wait >= 1000 && wait >= median(met.map((e) => e.q.lcp)) / 2;
    if (server) facts.push(`${secs(wait)} of that is the wait for the server's first byte (the middle one of these loads): the time goes in the server, before the page is sent`);
    for (const { v, q } of met) hit(`lcp ${[...routes].join(" ")}`, v, q.t, q.route, () => ({ tier: "slows", kind: "slow-page", title: l.length > 1 ? `${n(l.length)} pages under ${above(l[0].route)} take up to ${secs(worst)} to show their main content` : `${l[0].route} takes ${secs(worst)} to show its main content`, look: { page: true }, facts, server }));
  }
  // pages whose server takes long to start answering: nothing is on the screen until then. One problem, whatever pages
  const first = new Map();
  for (const v of list) for (const p of v.story.pages) if (!p.soft && p.ttfb > 0) first.set(p.route, [...(first.get(p.route) ?? []), { v, p }]);
  const late = [...first].map(([route, l]) => ({ route, l, ms: p75(l.map((e) => e.p.ttfb)) })).filter((e) => e.l.length >= LOADS && e.ms >= FIRST_BYTE_MS).sort((a, b) => b.l.length - a.l.length);
  for (const { route, l } of late) for (const { v, p } of l) if (p.ttfb >= FIRST_BYTE_MS) hit("first byte", v, p.t, route, () => ({ tier: "slows", kind: "slow-start", title: "Pages wait on the server before anything shows", look: { page: true }, facts: [`the slowest quarter of loads waits this long for the first byte (800 ms is good): ${late.slice(0, 4).map((e) => `${e.route} ${secs(e.ms)} (${n(e.l.length)} loads)`).join(", ")}`] }));
  let items = [...by.values()];
  for (const x of items) {
    x.pages = [...x.on].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([r]) => r);
    x.route = x.pages[0];
    x.open ??= new Set(x.pages.flatMap((r) => [...(opened.get(r) ?? [])]));
  }
  // going back is a choice, unless the button that gets the others on is one these never pressed
  for (const x of items) if (x.kind === "back" && !othersPressed(x, list)) x.tier = "slows";
  // what is pressed in vain stops people when it lies over something, or is still there after they closed it
  for (const x of items) {
    if (x.kind !== "covered") continue;
    if (!liesOver(x, list) && !pressedInIt(x, list)) x.tier = "slows";
  }
  items = oneForm(oneKind(items));
  // one moment seen in several ways is one problem, told by what says most about it
  items = oneMoment(items);
  for (const x of items) {
    if (x.how) x.facts.push(`the answer: ${[...x.how].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([w, k]) => `${w === "network error" ? "none reached the browser (network error)" : w} (${many(k, "time")})`).join(", ")}`);
    // they pressed it again and again in vain, and others got through with one press: no matter of luck
    const again = x.look?.request && x.same?.find((e) => e.kind === "again" && e.visits >= x.hit.size * 0.6);
    // of the same days: with a server that was away for an hour, those of the other hours say nothing
    const [from, to] = [Math.min(...x.hit.values()), Math.max(...x.hit.values())];
    const away = x.how && [...x.how.keys()].some((w) => /50[234]|429|network|timed/.test(w));
    const fine = again && !away ? list.filter((v) => again.open.has(v.rec) && !x.hit.has(v.rec) && Date.parse(v.started) >= from && Date.parse(v.started) <= to).length : 0;
    if (fine >= 3) x.facts.push(`trying again did not help them, and ${n(fine)} others pressed the same button without it in the same days: what they sent may differ`);
  }
  const going = (v) => facts(v, now).going;
  for (const x of items) x.out = outcome(x, list, going);
  // slow for everybody who opens it: what the other pages of its kind keep is what it would have kept
  for (const x of items.filter((y) => y.kind === "slow-page" && y.out.others < 3)) {
    const up = above(x.route);
    if (!up || x.pages.some((r) => above(r) !== up)) continue;
    const o = { others: 0, othersLeft: 0 };
    for (const v of list) {
      if (x.hit.has(v.rec) || going(v)) continue;
      const view = v.story.pages.findLast((p) => above(p.route) === up && !x.pages.includes(p.route));
      if (!view) continue;
      o.others++;
      if (v.story.pages.at(-1) === view) o.othersLeft++;
    }
    if (o.others >= 3) Object.assign(x.out, o, { beside: `the other pages under ${up}` });
  }
  // what the people whose visit ended there had run into on it
  for (const x of items.filter((y) => y.kind === "left")) {
    const met = items.filter((y) => y.kind !== "left" && y.pages.includes(x.route) && y.tier !== "looks").map((y) => ({ y, k: [...y.hit.keys()].filter((r) => x.ended.has(r)).length })).filter((e) => e.k).sort((a, b) => b.k - a.k);
    if (met.length) x.facts.push(`of them ${met.slice(0, 3).map((e) => `${n(e.k)} had met "${e.y.title}"`).join(", ")}`);
    // most of them had met one thing that stops people: that is the problem, and this is what it costs
    const why = met.find((e) => e.y.tier === "stops" && e.k >= x.ended.size / 2);
    // a fault people met there comes before the page where they stopped
    x.under = met.filter((e) => e.k > 1 && e.y.tier === "stops").map((e) => e.y);
    if (!why) continue;
    why.y.facts.push(`${n(x.hit.size)} of ${many(x.open.size, "visit")} to ${x.route} end there, and ${n(why.k)} of those had met this`);
    items = items.filter((y) => y !== x);
  }
  return { items, left, shown };
}

/**
 * One kind of finding on one page, once with the request it was about and once without ("Double submits: POST
 * /api/orders" and "Double submits"): the recorder stopped at the press in some visits and saw the request go out in
 * others. One problem, with the visits of both.
 */
function oneKind(items) {
  const gone = new Set();
  for (const b of items) {
    if (!b.id.startsWith("finding ") || b.look?.request) continue;
    const same = items.filter((a) => a.kind === b.kind && a.look?.request && a.tier === b.tier && b.pages.every((r) => a.pages.includes(r)));
    const said = [...(b.press ?? [])].sort((p, q) => q[1] - p[1])[0]?.[0];
    if (said) (same.length === 1 ? same[0] : b).facts.push(`the button said "${clean(said, 60)}" when it was pressed the second time`);
    if (same.length !== 1) continue;
    const [a] = same;
    for (const [rec, t] of b.hit) if (!(a.hit.get(rec) <= t)) a.hit.set(rec, t);
    a.times += b.times;
    gone.add(b);
  }
  return items.filter((x) => !gone.has(x));
}

/**
 * A button that answers and still gets nobody on: pressed, waited for, pressed again, and no other page came. Counted
 * only for a button whose words say that it is there to get on, so a "+", a search and a picture's arrow are none.
 */
function stuckPresses(list, hit) {
  const by = new Map();
  for (const v of list) {
    const s = v.story;
    s.pages.forEach((p, i) => {
      const here = new Map();
      const on = s.clicks.filter((k) => k.p === i && ["button", "a"].includes(k.g) && k.l && GETS_ON.test(k.l));
      // a tab and the button under it can have the same words: two elements, by their place in the page
      for (const k of on) here.set(`${nameOf(k)} ${k.k}`, [...(here.get(`${nameOf(k)} ${k.k}`) ?? []), k]);
      for (const [name, clicks] of here) {
        // typing between two presses makes the second one another message, another save; not when the first one failed
        const other = (a, b) => s.steps.some((e) => ["type", "pick"].includes(e.k) && e.t > a.t && e.t < b.t) && !(s.problems ?? []).some((e) => e.t >= a.t - 50 && e.t < b.t && (e.k === "error" || e.d === "failing" || e.d === "transient"));
        const presses = clicks.filter((k, j) => !j || (k.t - clicks[j - 1].t >= AGAIN_MS && !other(clicks[j - 1], k)));
        const next = s.pages.slice(i + 1).find((q) => q.route !== p.route);
        const e = by.get(`${p.route} ${name}`) ?? { route: p.route, k: clicks[0], used: new Set(), stuck: [] };
        by.set(`${p.route} ${name}`, e);
        e.used.add(v.rec);
        // another such button pressed after it ("Verify email" after "Create account"): the first one did its work
        if (presses.length > 1 && on.at(-1).k === clicks[0].k && !(next && next.t - clicks.at(-1).t <= LED_MS)) e.stuck.push({ v, t: presses[0].t, last: clicks.at(-1).t, times: presses.length });
      }
    });
  }
  for (const [what, e] of by) {
    const visits = new Set(e.stuck.map((x) => x.v.rec)).size;
    if (e.k.l.length > 60 || visits < 2 || visits < e.used.size * 0.15) continue;
    for (const { v, t, last, times } of e.stuck) {
      const x = hit(`again ${what}`, v, t, e.route, () => ({ tier: STEP.test(e.route) ? "stops" : "slows", kind: "again", title: `${clean(elementOf(e.k), 80)} pressed again and again without getting on`, look: { label: e.k.l, key: e.k.k }, open: e.used }));
      x.times += times - 1;
      (x.last ??= new Map()).set(v.rec, Date.parse(v.started) + last);
    }
  }
}

/**
 * A page people filled in and then left backwards: a press took them to a page they had come from, and they never got
 * further. Nothing fails and nothing is dead, so nothing else tells of it: a bar that lies over "Place order" and links
 * to the basket looks like this.
 */
function sentBack(list, hit) {
  const by = new Map();
  for (const v of list) {
    const s = v.story;
    s.pages.forEach((p, i) => {
      // signing in, and saving an entry, bring people back to where they were: that is what they are for
      if (!STEP.test(p.route) || DONE.test(p.route) || /(log|sign)-?(in|up)|register/i.test(p.route)) return;
      const next = s.pages[i + 1];
      if (!s.steps.some((e) => ["type", "pick"].includes(e.k) && e.t >= p.t && (!next || e.t < next.t))) return;
      const e = by.get(p.route) ?? { used: new Set(), back: new Map() };
      by.set(p.route, e);
      e.used.add(v.rec);
      const seen = new Set(s.pages.slice(0, i + 1).map((q) => q.route));
      if (!next || next.route === p.route || !seen.has(next.route) || s.pages.slice(i + 1).some((q) => !seen.has(q.route))) return;
      const k = s.clicks.findLast((c) => c.p === i && c.t <= next.t + 50);
      if (!k || next.t - k.t > LED_MS || !["a", "button"].includes(k.g) || !k.l || GETS_ON.test(k.l) || /\badd\b/i.test(k.l)) return;
      e.back.set(k.k, [...(e.back.get(k.k) ?? []), { v, k, to: next.route }]);
    });
  }
  for (const [route, e] of by) {
    for (const [key, l] of e.back) {
      const visits = new Set(l.map((b) => b.v.rec)).size;
      if (visits < 3 || visits < e.used.size * 0.15) continue;
      const { k, to } = l[0];
      for (const b of l) hit(`back ${route} ${key}`, b.v, b.k.t, route, () => ({ tier: "stops", kind: "back", title: `People fill in ${route} and end up back on ${to} by pressing ${clean(elementOf(k).replace(/\d+/g, "…"), 80)}`, look: { label: k.l, key: k.k }, open: e.used, facts: ["none of them got any further afterwards"] }));
    }
  }
}

/** The kinds of page an address may be of: with one of its names left open ("/orders/…/edit" for /orders/12/edit). */
const kindsOf = (route) => {
  const parts = route.split("/");
  return parts.flatMap((_, i) => (i < 2 ? [] : [[...parts.slice(0, i), "…", ...parts.slice(i + 1)].join("/")]));
};
/** For these addresses, a function that gives the kind of each: the one it shares with most of them, or itself. */
function pageKinds(routes) {
  const count = new Map();
  for (const r of new Set(routes)) for (const k of kindsOf(r)) count.set(k, (count.get(k) ?? 0) + 1);
  return (r) => kindsOf(r).filter((k) => count.get(k) > 1).sort((a, b) => count.get(b) - count.get(a))[0] ?? r;
}

/** A wait this short says nothing about where a press leads. */
const WAITED_MS = 1000;
/**
 * A button that takes some people to the next page and leaves others where they are, for good: a save that is refused,
 * a wait without an end. Nothing fails in the browser, and the app may even tell them; they do not get on all the same.
 */
function ledNowhere(list, hit) {
  const all = [];
  for (const v of list) {
    const s = v.story;
    s.clicks.forEach((k, i) => {
      if (k.g !== "button" || !k.l || !s.pages[k.p]) return;
      const p = s.pages[k.p];
      const next = s.pages[k.p + 1];
      // pressing it once more is still waiting for it; anything else they press took them on themselves
      const other = s.clicks.slice(i + 1).find((c) => c.t > k.t + 50 && c.l !== k.l);
      const on = !!next && next.route !== p.route && next.t - k.t <= LED_MS && !(other && other.t <= next.t + 50);
      all.push({ v, k, p, on, wait: on ? Math.max(0, next.t - k.t) : Math.min(other?.t ?? Infinity, next?.t ?? Infinity, s.ms) - k.t });
    });
  }
  // one button on pages of one kind, when it does both on one page at least, or when nearly everybody has a page of their
  // own (/orders/7/edit): "Save" under /settings/profile and "Save" under /settings/billing are two
  const does = new Map();
  for (const e of all) does.set(`${e.p.route} ${e.k.l}`, (does.get(`${e.p.route} ${e.k.l}`) ?? new Set()).add(e.on));
  const kinds = pageKinds(all.map((e) => e.p.route));
  const both = new Set(all.filter((e) => does.get(`${e.p.route} ${e.k.l}`).size > 1).map((e) => `${kinds(e.p.route)} ${e.k.l}`));
  for (const l of group(all, (e) => `${kinds(e.p.route)} ${e.k.l}`)) if (new Set(l.map((e) => e.p.route)).size > new Set(l.map((e) => e.v.rec)).size / 2) both.add(`${kinds(l[0].p.route)} ${l[0].k.l}`);
  // or when it takes people on from three of them: then the page where it does not is the odd one
  for (const l of group(all.filter((e) => e.on && !SAVES.test(e.k.l)), (e) => `${kinds(e.p.route)} ${e.k.l}`)) if (new Set(l.map((e) => e.p.route)).size >= 3) both.add(`${kinds(l[0].p.route)} ${l[0].k.l}`);
  const kindOf = (e) => (both.has(`${kinds(e.p.route)} ${e.k.l}`) ? kinds(e.p.route) : e.p.route);
  for (const l of group(all, (e) => `${kindOf(e)} ${e.k.l.toLowerCase()}`)) {
    // a wizard on one address: the same button takes everybody through its steps, and some stop reading
    const steps = group(l, (e) => `${e.v.rec} ${e.k.p}`).filter((g) => g.some((e) => e.on));
    if (steps.filter((g) => g.at(-1).k.t - g[0].k.t >= AGAIN_MS).length > steps.length / 2) continue;
    const got = new Set(l.filter((e) => e.on).map((e) => e.v.rec));
    const slowest = Math.max(0, ...l.filter((e) => e.on).map((e) => e.wait));
    const pressed = new Set(l.map((e) => e.v.rec));
    // the last press of each who never got on with it, and who waited longer for it than anybody it took on
    const last = [...new Map(l.filter((e) => !got.has(e.v.rec)).map((e) => [e.v.rec, e])).values()].filter((e) => e.wait > Math.max(WAITED_MS, slowest));
    if (got.size < 3 || got.size < pressed.size * 0.25 || last.length < 3 || last.length < pressed.size * 0.1) continue;
    // only what ended their visit, or had them open the page again, is said to stop them
    const over = last.filter((e) => !e.v.story.pages.slice(e.k.p + 1).some((q) => q.route !== e.p.route)).length;
    const kind = kindOf(l[0]);
    for (const e of last) {
      const x = hit(`nowhere ${kind} ${e.k.l.toLowerCase()}`, e.v, e.k.t, e.p.route, () => ({
        tier: over >= last.length / 2 ? "stops" : "slows",
        kind: "nowhere",
        title: `${clean(elementOf(e.k), 80)} on ${kind} leaves ${n(last.length)} people where they are and takes ${n(got.size)} to the next page`,
        look: { label: e.k.l, key: e.k.k },
        facts: ["no error in their browser: the app may have refused it and said why, or never have finished"],
        open: pressed,
      }));
      (x.last ??= new Map()).set(e.v.rec, Date.parse(e.v.started) + e.k.t + e.wait);
    }
  }
}

/** A page shown this long was looked at; a press this soon before a page opened is what opened it. */
const LOOKED_MS = 1500;
/** What saves an entry may go back to the list on one page and stay on the next: both are fine. */
const SAVES = /^(?:save|update|apply)\b/i;
/** So long after the last field (and twice as long as those who sent it took), somebody is waiting to send a form. */
const FILLED_MS = 3000;
/**
 * The forms of the site, one for each kind of page: { kind, top (whose button sends it), button, fields, whole, sent }.
 * The button is the one most people press who filled something in, with two of three signs: it gets them to another page
 * (`leads`), it stands in one form with the fields, it says so ("Send"). "Show" beside a password, "Clear" and "Log out"
 * do not send it. `whole` are the views in which everything was filled in
 * that nearly everybody who sent it had filled in; `sent` are the visits that pressed the button at any time, or came to
 * a page it leads to: a recording shows no Enter key, and nothing inside another site's frame.
 */
function formsOf(list) {
  const all = [];
  for (const v of list) {
    const s = v.story;
    s.pages.forEach((p, i) => {
      const next = s.pages[i + 1];
      const until = next?.t ?? s.ms;
      const typed = s.steps.filter((e) => ["type", "pick"].includes(e.k) && e.t >= p.t && e.t < until);
      if (!typed.length) return;
      const at = typed.at(-1).t;
      const clicks = s.clicks.filter((c) => c.p === i && CONTROL.has(c.g) && c.l);
      all.push({ v, p, i, next, until, at, fields: new Set(typed.map((e) => e.s)), buttons: clicks.filter((c) => c.g === "button" || (c.g === "input" && c.t > at + 20 && c === s.clicks.findLast((o) => o.p === i))), after: s.clicks.filter((c) => c.p === i && c.t > at + 20 && (CONTROL.has(c.g) || c.g === "iframe")) });
    });
  }
  const visits = (of) => new Set(of.map((e) => e.v.rec));
  const leads = (e, c) => !!e.next && e.next.route !== e.p.route && e.next.t - c.t <= LED_MS && e.next.t > c.t - 50;
  const kinds = pageKinds(all.map((e) => e.p.route));
  const asked = new Map();
  for (const e of all) for (const f of e.fields) asked.set(e.p.route, (asked.get(e.p.route) ?? new Set()).add(f));
  // "/books/3", "/books/7" and "/books/9" have one form; "/checkout/shipping" and "/checkout/payment" ask for other
  // things, and "/account/login" and "/account/register" for the same: from three addresses on they are one kind
  const alike = new Map();
  for (const same of group([...asked], ([r]) => kinds(r)))
    for (const [r, f] of same) {
      let more = 0;
      for (const [o, g] of same) if (more < 2 && o !== r && [...g].filter((x) => f.has(x)).length * 2 > Math.max(f.size, g.size)) more += 1;
      alike.set(r, more >= 2 ? kinds(r) : r);
    }
  const kindOf = (r) => alike.get(r) ?? kinds(r);
  return group(all, (e) => kindOf(e.p.route)).flatMap((l) => {
    const by = group(l.flatMap((e) => e.buttons.filter((c) => c.t > e.at + 20).slice(0, 1).map((c) => ({ ...e, c }))), (e) => e.c.l.toLowerCase()).sort((a, b) => visits(b).size - visits(a).size);
    const goes = (b) => visits(b.filter((e) => leads(e, e.c))).size >= visits(b).size * 0.6;
    // "div#offer > form > button" and "div#offer > form > label > input"
    const formOf = (k) => /^(.*\bform\b[^>]*) > /.exec(k ?? "")?.[1];
    const inForm = (b) => b.every((e) => formOf(e.c.k) && e.v.story.clicks.some((c) => c.p === e.i && c.g === "input" && formOf(c.k) === formOf(e.c.k)));
    const top = by.find((b) => visits(b).size >= 3 && [goes(b), inForm(b), GETS_ON.test(b[0].c.l)].filter(Boolean).length >= 2);
    if (!top) return [];
    const fields = [...new Set(top.flatMap((e) => [...e.fields]))].filter((f) => top.filter((e) => e.fields.has(f)).length >= top.length * 0.8);
    // one field is a search or a newsletter, with as many ways on as the page has
    if (fields.length < 2) return [];
    const button = top[0].c;
    const kind = kindOf(l[0].p.route);
    const to = new Set(top.filter((e) => leads(e, e.c)).flatMap((e) => [e.next.route, ...kindsOf(e.next.route)]));
    // these words, at any time on a page of this kind: a page that loaded again has its fields filled in and typed in no more
    const did = (v) => v.story.clicks.some((c) => ["button", "input"].includes(c.g) && c.l?.toLowerCase() === button.l.toLowerCase() && kindOf(v.story.pages[c.p]?.route ?? "") === kind);
    const whole = l.filter((e) => fields.every((f) => e.fields.has(f)));
    const sent = visits(whole.filter((e) => did(e.v) || e.v.story.pages.slice(e.i + 1).some((q) => to.has(q.route) || kindsOf(q.route).some((k) => to.has(k)))));
    const pressed = visits(whole.filter((e) => did(e.v)));
    return [{ kind, button, leads: goes(top), whole, open: visits(whole), sent, pressed }];
  });
}

/**
 * People who fill in a form and end up on another page by a link that other pages have too (a tab bar, a header), where
 * the others press the button that sends it. Leaving a form is no fault: it is said only when most of those who had
 * filled it in left so, all of them or those on phones or on computers. A form that answers on its own page may have
 * been sent with the keyboard: then some must have come back to fill it in again, and even so it is no proof.
 */
function wentAstray(list, hit, forms) {
  const on = new Map();
  const place = (k) => `${k.k} ${k.l}`;
  for (const v of list) for (const k of v.story.clicks) if (k.g === "a" && v.story.pages[k.p]) on.set(place(k), (on.get(place(k)) ?? new Set()).add(v.story.pages[k.p].route.split("/")[1]));
  for (const { kind, button, leads, whole, open, sent, pressed } of forms) {
    const led = whole.flatMap((e) => {
      const c = e.after[0];
      return c?.g === "a" && c.l && !sent.has(e.v.rec) && e.next && e.next.route !== e.p.route && e.next.t - c.t <= LED_MS && on.get(place(c))?.size >= 2 ? [{ ...e, c }] : [];
    });
    const met = new Set(led.map((e) => e.v.rec));
    const most = [...new Set(["", ...led.map((e) => e.v.device)])].some((d) => {
      const there = new Set(whole.filter((e) => !d || e.v.device === d).map((e) => e.v.rec));
      const away = [...met].filter((r) => there.has(r)).length;
      return away >= 3 && away >= there.size * 0.6;
    });
    const twice = [...met].filter((r) => led.filter((e) => e.v.rec === r).length > 1).length;
    if (!leads && (twice < 2 || twice < met.size * 0.2)) continue;
    const others = open.size - met.size;
    if (met.size < 3 || !most || pressed.size < others * 0.5 || byChance(pressed.size, others, 0, met.size) > CHANCE) continue;
    const names = [...new Set(led.map((e) => clean(e.c.l, 40)))];
    const words = `${names.slice(0, 2).map((w) => `"${w}"`).join(" or ")}${names.length > 2 ? " and other links" : ""}`;
    for (const e of led) {
      const x = hit(`astray ${kind}`, e.v, e.c.t, e.p.route, () => ({
        tier: leads || URGENT.page.test(e.p.route) ? "stops" : "slows",
        unsure: !leads,
        kind: "astray",
        title: `People fill in ${kind} and land on another page by pressing ${words}, not "${clean(button.l, 60)}"`,
        look: { label: e.c.l, key: e.c.k },
        open,
        facts: [`the links are on other pages too: look at what lies over "${clean(button.l, 60)}" where these people see it`, ...(twice ? [`${n(twice)} of them came back and filled it in again`] : [])],
      }));
      x.others = { words: button.l, met: 0, of: met.size, others: pressed.size, all: others };
    }
  }
}

/**
 * People who fill in all of a form, wait, and never press the button that sends it. Often it could not be pressed, or
 * not be seen; but they may as well have changed their mind, so it is no proof, like a page where visits end. Who stops
 * half way is not counted.
 */
function neverSent(hit, forms, going) {
  for (const { kind, button, leads, whole, open, sent, pressed } of forms) {
    if (!leads) continue;
    const took = median(whole.filter((e) => pressed.has(e.v.rec)).flatMap((e) => e.after.slice(0, 1).map((c) => c.t - e.at)));
    const wait = Math.max(FILLED_MS, 2 * (took || 0));
    // the press on a link that led away comes a few ms before or after the next page
    const idle = (e) => !e.after.some((c) => c.g !== "a" || c.t < e.until - 50);
    const stuck = [...new Map(whole.filter((e) => idle(e) && e.until - e.at >= wait && !sent.has(e.v.rec) && !going(e.v)).map((e) => [e.v.rec, e])).values()];
    if (stuck.length < 3 || stuck.length < open.size * 0.25) continue;
    for (const e of stuck) {
      const x = hit(`unsent ${kind}`, e.v, e.at, e.p.route, () => ({
        tier: URGENT.page.test(e.p.route) ? "stops" : "slows",
        kind: "unsent",
        title: `People fill in all of ${kind} and never press "${clean(button.l, 60)}"`,
        look: { label: button.l, key: button.k },
        open,
        facts: [`they stayed ${secs(median(stuck.map((o) => o.until - o.at)))} after they began the last field (the middle visit): the button may be disabled, hidden or covered, or wait for an answer that is late; or they changed their mind`],
      }));
      x.others = { words: button.l, met: 0, of: stuck.length, others: pressed.size, all: open.size - stuck.length };
    }
  }
}

/** Two loads after the same time, give or take this, are a timer\'s. */
const TICK_MS = 1500;
const POSTED_MS = 4000;
/**
 * People who open the page they are on once more: they load it again, or press the link that had brought them there.
 * It showed nothing, or something wrong, and nothing in the browser failed: an endless spinner, another customer's
 * data. A search, a filter or a form that comes back to its own page is none: a press or typing on it did that.
 */
function openedAgain(list, hit) {
  const all = [];
  const opened = new Map();
  for (const v of list) {
    const s = v.story;
    s.pages.forEach((p, i) => {
      opened.set(p.route, (opened.get(p.route) ?? new Set()).add(v.rec));
      const q = s.pages[i + 1];
      // "/orders/:id" twice may be two orders
      if (!q || q.route !== p.route || p.route === "/" || /[:*…]/.test(p.route) || q.t - p.t < LOOKED_MS) return;
      const by = s.clicks.findLast((k) => k.t <= q.t + 50 && k.t >= q.t - LOOKED_MS);
      const typed = s.steps.some((e) => ["type", "pick"].includes(e.k) && e.t >= q.t - 2 * LOOKED_MS && e.t <= q.t + 50);
      const led = s.clicks.findLast((k) => k.t <= p.t + 50 && k.t >= p.t - LOOKED_MS);
      const loaded = !q.soft && !by && !typed;
      // pressed on another page the first time: "Next" and "Next" on one list are two steps, and no second try
      const same = !!by?.l && !!led && led !== by && by.l === led.l && by.g === led.g && !!s.pages[i - 1] && s.pages[i - 1].route !== p.route;
      if (!loaded && !same) return;
      // what they had pressed on it before they gave up waiting
      const press = s.clicks.findLast((k) => k.p === i && k.t > p.t + 50 && k.t < q.t - LOOKED_MS && CONTROL.has(k.g) && k.l && k.g !== "input");
      // a form that comes back to its own page loads it too, right after the press
      if (loaded && press && q.t - press.t < POSTED_MS) return;
      all.push({ v, p, q, press: loaded ? press : null });
    });
  }
  const kinds = pageKinds(all.map((e) => e.p.route));
  const names = new Map();
  for (const e of all) names.set(kinds(e.p.route), (names.get(kinds(e.p.route)) ?? new Set()).add(e.p.route));
  // two names are two pages ("/account/new" and "/account/plan"); from three on they are entries of one list
  const kindOf = (r) => (names.get(kinds(r))?.size >= 3 ? kinds(r) : r);
  for (const l of group(all, (e) => kindOf(e.p.route))) {
    const kind = kindOf(l[0].p.route);
    const open = new Set([...opened].flatMap(([r, recs]) => (r === kind || kindsOf(r).includes(kind) ? [...recs] : [])));
    const recs = new Set(l.map((e) => e.v.rec));
    if (recs.size < 3 || recs.size < open.size * 0.1) continue;
    const words = (k) => clean(elementOf(k).replace(/\d+/g, "…"), 80);
    const [top] = group(l.filter((e) => e.press), (e) => words(e.press)).sort((a, b) => b.length - a.length);
    const press = top && top.length >= l.length * 0.6 ? top[0].press : null;
    const stuck = [...recs].filter((r) => list.find((v) => v.rec === r).story.pages.at(-1).route === l.find((e) => e.v.rec === r).p.route).length;
    // a page that loads itself again on a timer, always after the same time
    // (nearly every time, or half of the times when one visitor had it twice in a row: people are not that regular)
    const gap = (e) => e.q.t - e.p.t;
    const like = (g) => l.filter((e) => gap(e) >= 5 * LOOKED_MS && Math.abs(gap(e) - g) <= TICK_MS).length;
    const inRow = (e) => l.some((o) => o.v === e.v && o.p === e.q && Math.abs(gap(o) - gap(e)) <= 500);
    if (!press && l.length >= 3 && l.some((e) => like(gap(e)) >= l.length * (inRow(e) ? 0.5 : 0.75))) continue;
    // without a press before it, only people who never got any further show that something was missing
    if (!press && stuck < recs.size / 2) continue;
    const step = STEP.test(l[0].p.route) && stuck >= recs.size / 2;
    for (const e of l) {
      const x = hit(`reopened ${kind}`, e.v, e.q.t, e.p.route, () => ({
        tier: step ? "stops" : "slows",
        kind: "reopened",
        title: press ? `After ${words(press)} on ${kind} nothing comes, and the page is loaded again` : `People open ${kind} again while they are on it`,
        look: { page: true },
        facts: ["it may have shown nothing, or the wrong thing (a page whose news people wait for, such as a status, is opened again too)"],
        open,
        ...(press ? { after: { words: "", press: { label: press.l, key: press.k } } } : {}),
      }));
      (x.from ??= new Map()).set(e.v.rec, Date.parse(e.v.started) + e.p.t);
    }
  }
}

/** One form that people leave without sending it is one problem, told by the way that says most: who leaves it by what. */
function oneForm(items) {
  const gone = new Set();
  for (const x of items.filter((y) => y.kind === "unsent")) {
    for (const y of items.filter((z) => ["back", "astray", "left"].includes(z.kind) && z.pages.some((r) => x.pages.includes(r)))) {
      const both = [...y.hit.keys()].filter((r) => x.hit.has(r)).length;
      if (y.kind !== "left" && both >= x.hit.size * 0.7) gone.add(x);
      else if (both >= y.hit.size * 0.5) {
        gone.add(y);
        if (y.kind !== "left") x.facts.push(`${n(both)} of them left by pressing "${clean(y.look.label, 60)}"`);
      }
    }
  }
  return items.filter((x) => !gone.has(x));
}

/** Whether it is not where to start: it happened once, to one of many, or nothing says which request or visit it was. */
const rare = (x) => (x.hit ? x.hit.size === 1 && x.open.size >= 50 : !x.check || x.times < 2);
/**
 * What an item costs, as a number to order by: the visits it stopped, and three times those it most likely lost (that left
 * there, beyond the share of the others who did), half as much again on a page where they pay or sign up. Where visits
 * end is no fault by itself: the visits, and nothing more.
 */
export function costOf(x) {
  const step = x.pages.some((r) => URGENT.page.test(r) || STEP.test(r)) ? 1.5 : 1;
  const met = x.hit?.size ?? Math.min(x.times, 20) / 4;
  if (unsure(x)) return Math.min(met * step, ...(x.under ?? []).map((y) => costOf(y) - 0.01));
  const o = x.out;
  const lost = o?.met ? Math.max(0, o.left - (o.others >= 3 ? (o.met * o.othersLeft) / o.others : 0)) : 0;
  const sure = o?.others >= 3 && byChance(o.left, o.met, o.othersLeft, o.others) <= CHANCE;
  // how often something is only slow or odd moves it up among its own kind, never above what stops people: that takes
  // people it lost, more of them than of those who did not meet it, and too many more for chance
  if (x.tier !== "stops") return 3 * (sure ? lost : 0) * step + 1 - 1 / (1 + met * step);
  return (met + 3 * lost) * step + 1;
}
/** The order: what costs visitors most first; what is not where to start after that, and what only looks wrong last. */
export const ranked = (items) => {
  // where visits end is no proof of a fault, unless they were about to pay
  const place = (x) => (x.tier === "looks" ? 2 : rare(x) || (unsure(x) && x.tier !== "stops") ? 1 : 0);
  const cost = new Map(items.map((x) => [x, costOf(x)]));
  return [...items].sort((a, b) => place(a) - place(b) || cost.get(b) - cost.get(a) || TIER[a.tier] - TIER[b.tier] || (b.hit?.size ?? 0) - (a.hit?.size ?? 0) || b.times - a.times || a.id.localeCompare(b.id));
};

/** The dashboard's kinds that no visit shows (a measured check has no step in a recording), as items of the same list. */
export function fromDashboard(problems, items, shown = new Set()) {
  const had = new Set([...shown, ...items.flatMap((x) => x.pages.map((r) => `${x.kind} ${r}`))]);
  return problems.flatMap((p) => {
    const where = p.where.filter((w) => w.route.startsWith("/") && !had.has(`${p.key} ${w.route}`));
    // the findings' own kinds without a request's name say less than the visits do: once is not worth a line
    if (!where.length || (!p.check && where.reduce((k, w) => k + w.count, 0) < 3)) return [];
    const info = infoOf(p);
    return [{ id: `check ${p.key}`, tier: tierOf(p.key), kind: p.key, check: p.check, title: info.name, route: where[0].route, pages: where.map((w) => w.route), times: where.reduce((k, w) => k + w.count, 0), look: { page: true }, facts: [...(info.what ? [info.what] : []), ...(p.check ? [] : ["only counted: no recorded visit shows it, so which request it was is not known here"])], hit: null, open: null }];
  });
}

/**
 * What became of an item since `at`: { verdict, before: [hit, open], after: [hit, open], need }. The verdict is "gone",
 * "early" (too few visits to know), "still", "new" (it did not happen before) or "unknown" (no visit from before).
 */
export function sinceThen(x, at, visits) {
  if (!x.hit) return null;
  const when = new Map(visits.map((v) => [v.rec, Date.parse(v.started)]));
  const split = (set) => {
    let a = 0;
    let b = 0;
    for (const r of set) if (when.has(r)) when.get(r) >= at ? b++ : a++;
    return [a, b];
  };
  const [h0, h1] = split(x.hit.keys());
  const [o0, o1] = split(x.open);
  // at the old rate, this many visits would almost surely have shown it again (the rule of three)
  const need = h0 ? Math.ceil(GONE / (h0 / Math.max(1, o0))) : null;
  return { verdict: !o0 ? "unknown" : !h0 ? "new" : h1 ? "still" : need && o1 >= need ? "gone" : "early", before: [h0, o0], after: [h1, o1], need };
}

/** The code behind an item: { places, pages }. */
export function codeFor(code, x) {
  if (!code) return { places: [], pages: [], asks: [], runs: null, used: new Map(), uses: [] };
  const pages = pageFiles(code, x.route);
  const used = usedBy(code, pages);
  let places = [];
  if (x.look.request) places = requestPlaces(code, x.look.request.method, x.look.request.path, used);
  else if (x.look.error) places = errorPlaces(code, x.look.error, x.look.at, used);
  else if (x.look.label || x.look.key) places = elementPlaces(code, x.look, used);
  // what the press runs, and who answers what it asks for: a button that does nothing is most often fine itself
  const press = x.after?.press ? elementPlaces(code, x.after.press, used)[0] : null;
  const known = press && places.some((p) => p.file === press.file && p.line === press.line);
  if (press && !known) places = [{ ...press, by: "pressed" }, ...places];
  const runs = press && x.kind === "reopened" ? pressRuns(code, press, used) : press && x.look.error && places[1]?.by !== "threw" ? pressRuns(code, press, used) : (x.kind === "dead-click" || x.kind === "again" || x.kind === "nowhere") && x.tier !== "looks" && places[0] ? pressRuns(code, places[0], used) : null;
  if (runs) runs.asks = runs.asks.map((a) => ({ ...a, answers: requestPlaces(code, a.method, a.path, used).find((p) => p.by === "answers") ?? null }));
  // a control that acts when the mouse enters it has nothing left to do on the click: said, so nobody "fixes" it
  if (x.el && places[0]) {
    const lines = (code.files.get(places[0].file) ?? "").split("\n").slice(Math.max(0, places[0].line - 12), places[0].line + 12).join("\n");
    if (HOVER.test(lines)) x.facts.push("its code also acts when the mouse enters it, so the click may have had nothing left to do: check that before changing anything");
  }
  // the fault or the time is in the server: what the code that answers works with
  const serves = x.how && ![...x.how.keys()].every((w) => w === "network error") ? places.find((p) => p.by === "answers") : x.server || x.kind === "slow-start" ? pages[0] : null;
  return { places, pages, asks: ["left", "reopened", "back", "astray", "unsent"].includes(x.kind) ? pageAsks(code, used) : [], runs, used, uses: serves ? handlerUses(code, serves).slice(0, 6) : [] };
}

const BY = { pressed: "the button", unpressed: "the button they did not press", asks: "asked in", answers: "answered in", threw: "thrown at", "may throw": "may be thrown at" };
const at = (p) => (p.text ? `${p.file}:${p.line}` : p.file);
/** How bad an item is, in words. Where visits end is counted, and may be people who changed their mind. */
/** What may as well be people who changed their mind, or whom a recording shows only in part. */
const unsure = (x) => x.kind === "left" || x.kind === "unsent" || !!x.unsure;
const effectOf = (x, whom) => (unsure(x) ? "worth a look, no proof of a fault" : { stops: `stops ${whom}`, slows: `slows ${whom}`, looks: "looks wrong" }[x.tier]);

/** A moment to the minute, in UTC as the dashboard keeps it. */
const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");

/** `--since`: a commit of this folder, or a day: { at, words } or null. */
export function sinceOf(word, cwd, git = runGit) {
  const w = String(word);
  if (/^\d{4}-\d\d-\d\d(?:T[\d:.]+Z?)?$/.test(w) && Number.isFinite(Date.parse(w))) return { at: Date.parse(w), words: w };
  if (!/^[\w./~^@-]{1,100}$/.test(w) || w.startsWith("-")) return null;
  const iso = git(["show", "-s", "--format=%cI", `${w}^{commit}`], cwd);
  const ms = Date.parse((iso ?? "").split("\n").at(-1));
  return Number.isFinite(ms) ? { at: ms, words: `${w} (${when(ms)} UTC)`, commit: true } : null;
}

/** What the visits say about why, a sentence each: who, right after what, whether they got further, since when. */
function told(x) {
  const o = x.out;
  const all = x.hit?.size ?? 0;
  // said when more of them left than of the others, or there are no others to compare with
  const cost = o?.met > 1 && o.left && x.kind !== "left" && (o.others < 3 || o.left / o.met - o.othersLeft / o.others >= 0.15);
  return [
    x.only ?? "",
    x.over ? `it was pressed in the very place where others pressed "${clean(x.over.words, 60)}"${x.over.met < x.over.of ? ` (${n(x.over.met)} of ${n(x.over.of)} times)` : ""}: it most likely lies over it` : "",
    x.inside ? `${n(x.inside.met)} of the ${n(x.inside.of)} had pressed "${clean(x.inside.words, 60)}" in it before: it is still there after that` : "",
    ...(x.who ?? []),
    x.others ? `"${clean(x.others.words, 60)}" was pressed there by ${n(x.others.others)} of the ${n(x.others.all)} others and by ${x.others.met ? n(x.others.met) : "none"} of these ${n(x.others.of)}` : "",
    x.after?.words ? `right after: ${x.after.words}${all > 1 ? ` (${n(x.after.count)} of ${n(x.after.of)})` : ""}` : "",
    cost ? `${n(o.left)} of the ${n(o.met)} left within a minute without opening another page${o.others >= 3 ? `; of the ${n(o.others)} ${o.beside ? `on ${o.beside}` : "others on it"}, ${n(o.othersLeft)} ended there` : ""}` : "",
    o?.again > 1 && x.kind !== "left" ? `${n(o.again)} of the ${n(o.met)} loaded the page again` : "",
    x.began ? `began ${when(x.began.at)} UTC: 0 of ${many(x.began.before, "visit")} before, ${n(x.began.since[0])} of ${n(x.began.since[1])} since` : "",
    x.same?.length ? `the same moment also shows as: ${x.same.slice(0, 3).map((e) => `${e.title} (${many(e.visits, "visit")})`).join("; ")}` : "",
  ].filter(Boolean);
}

/** An item as data. */
const asData = (x, i) => ({
  n: i + 1,
  effect: effectOf(x, "visitors"),
  what: clean(x.title, 200),
  page: x.route,
  ...(x.pages.length > 1 ? { pages: x.pages.slice(0, 5) } : {}),
  ...(x.hit ? { visits: x.hit.size, of: x.open.size, first: new Date(Math.min(...x.hit.values())).toISOString(), last: new Date(Math.max(...x.hit.values())).toISOString() } : { times: x.times }),
  ...(x.wait ? { waited_ms: x.wait } : {}),
  notes: [...told(x), ...x.facts].map((f) => clean(f, 300)),
  code: x.code.places.map((p) => ({ ...(p.by ? { role: BY[p.by] } : {}), file: p.file, line: p.line, text: p.text })),
  ...(x.code.runs?.handler ? { press_runs: { file: x.code.runs.handler.file, line: x.code.runs.handler.line, text: x.code.runs.handler.text } } : {}),
  ...(x.code.runs?.asks.length ? { press_asks: x.code.runs.asks.map((a) => ({ request: `${a.method} ${a.path}`, ...(a.answers ? { answered_in: { file: a.answers.file, line: a.answers.line } } : {}) })) } : {}),
  page_files: x.code.pages.map((p) => p.file),
  ...(x.code.uses.length ? { server_uses: x.code.uses } : {}),
  ...(x.code.asks.length ? { page_asks: x.code.asks.map((p) => ({ method: p.method, path: p.path, file: p.file, line: p.line })) } : {}),
  ...(x.changed?.length ? { changed_just_before: x.changed } : {}),
  ...(x.since ? { since: { verdict: x.since.verdict, before: x.since.before, after: x.since.after, ...(x.since.verdict === "early" && x.since.need ? { visits_needed: x.since.need } : {}) } } : {}),
  ...(x.hit ? { see: [...x.hit].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r]) => r) } : {}),
});

/** What to say of an item since a fix, in one line. */
export function sinceWords(s) {
  const was = `before: ${n(s.before[0])} of ${many(s.before[1], "visit")}`;
  if (s.verdict === "unknown") return `NOTHING TO COMPARE: no recorded visit from before it could have met this; since then ${n(s.after[0])} of ${many(s.after[1], "visit")} did`;
  if (s.verdict === "new") return `NEW SINCE THEN: ${n(s.after[0])} of ${many(s.after[1], "visit")}, before: 0 of ${many(s.before[1], "visit")}`;
  if (s.verdict === "gone") return `GONE: 0 of ${many(s.after[1], "visit")} since, ${was}`;
  if (s.verdict === "still") return `STILL THERE: ${n(s.after[0])} of ${many(s.after[1], "visit")} since, ${was}`;
  return `TOO EARLY: 0 of ${many(s.after[1], "visit")} since, ${was}. ${n(s.need)} visits without it would settle it`;
}

/** Whether the words after `brief` make sense, or what is wrong with them. */
export function briefWordsError(o, words) {
  if (words.length > 1 || (words.length && !/^\d{1,2}$/.test(words[0]) && !words[0].startsWith("/"))) return `after ${c.cyan("genclass brief")} comes a number from its list or a page: ${c.cyan("npx genclass brief 1")}, ${c.cyan("npx genclass brief /checkout")}`;
  if (o.range !== undefined && !["24h", "7d", "30d"].includes(o.range)) return "--range is 24h, 7d or 30d (visits are kept 30 days)";
  return null;
}

/**
 * `genclass brief [number | /page]`. Exit code 0; 1 when nothing could be read; 2 for a number, a commit or a day that
 * is none.
 * @param {{ cwd?: string, app?: string, words?: string[], range?: string, since?: string, skip?: string, all?: boolean, json?: boolean }} o
 * @param {{ fetchFn?: typeof fetch, now?: number }} [deps]
 */
export async function brief(o = {}, deps = {}) {
  const now = deps.now ?? Date.now();
  const cwd = o.cwd ?? process.cwd();
  const [word = null] = o.words ?? [];
  const fail = (code, error, more = {}) => {
    if (o.json) out(JSON.stringify({ ok: false, error, ...more }));
    else process.stderr.write(`genclass brief: ${error}\n`);
    return code;
  };
  const since = o.since ? sinceOf(o.since, cwd) : null;
  if (o.since && !since) return fail(2, `--since is a commit of this folder or a day (2026-12-01), and "${clean(o.since, 40)}" is neither`);
  // visits that are not to count: your own, by their ids
  const skip = o.skip ? idsIn(o.skip, cwd) : null;
  if (o.skip && !skip) return fail(2, `could not read ${clean(o.skip, 80)}. --skip is a file with visits' ids in it`);
  const picked = await pickApp(o, deps, "brief", true);
  if ("code" in picked) return picked.code;
  const { state, creds, target, byName } = picked;
  // a fix is judged against what was before it: the whole month
  const range = o.range ?? (since ? "30d" : "7d");
  const [r, app] = await Promise.all([load({ range, json: true, max: o.all ? Infinity : VISITS, ...(since ? { around: since.at } : {}), skip }, creds, target, deps), fetchApp(creds, target.id, range, deps).catch(() => ({ ok: false }))]);
  if (!r.ok) return refused(r, { what: "Recordings", command: "brief", browserUrl: target.dashboard_url, json: o.json });
  // the code is this folder's: another app's evidence says nothing about it, unless the person named the app here
  const here = state.app.token === target.token || byName || (!!o.app && !state.app.token);
  const code = here && r.visits.length ? (deps.readCode ?? readCode)(cwd) : null;
  // words about one visitor go before anything is made of the visits
  r.visits = withoutPeople(r.visits, code);
  const { items, left, shown: met } = gather(r.visits, now);
  const problems = app.ok && !app.problemsPlan ? problemList(app.more?.breakdowns) : [];
  let list = ranked([...items, ...fromDashboard(problems, items, met)]);
  if (word?.startsWith("/")) list = list.filter((x) => x.pages.some((r) => r === word || (r.includes("…") && new RegExp(`^${r.split("…").map((y) => y.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*")}$`).test(word))));
  const total = list.length;
  const one = /^\d+$/.test(word ?? "") ? Number(word) : 0;
  if (one > total) return fail(2, total ? `there is no number ${one}: the list has ${total}` : "nothing is wrong in this period, so there is no number to open");
  const shown = one ? [list[one - 1]] : list.slice(0, o.all ? Infinity : SHOWN);
  for (const x of shown) {
    if (x.kind !== "reopened") x.after = !x.hit || SAID.has(x.kind) ? null : justBefore(x, r.visits);
    x.code = codeFor(code, x);
    if (since) x.since = sinceThen(x, since.at, r.visits);
    if (!x.hit) continue;
    x.only = x.kind === "reopened" ? null : onlyThere(x, r.visits);
    x.inside = x.kind === "covered" ? pressedInIt(x, r.visits) : null;
    x.over = ["covered", "back", "astray"].includes(x.kind) ? liesOver(x, r.visits) : null;
    x.who = whoMet(x, r.visits, x.kind === "left" ? "went on" : "did not meet it");
    x.others = ["slow-page", "slow-start"].includes(x.kind) ? null : (x.others ?? othersPressed(x, r.visits));
    // why they did not is often written beside it: disabled until an answer is there
    const button = code && x.others && elementPlaces(code, { label: x.others.words }, x.code.used)[0];
    if (button && !x.code.places.some((p) => p.file === button.file && p.line === button.line)) x.code.places = [...x.code.places, { ...button, by: "unpressed" }];
    // so many visits went well before the first that did not: what changed just before is worth a look
    x.began = began(x, r.visits);
    const files = [...x.code.places.map((p) => p.file), ...[...x.code.used].sort((a, b) => a[1] - b[1]).map(([f]) => f), ...(x.code.runs?.asks ?? []).flatMap((a) => (a.answers ? [a.answers.file] : []))];
    if (x.began && code) x.changed = changedBefore(cwd, [...new Set(files)], new Date(x.began.at).toISOString());
  }
  const counts = { visits: r.visits.length, range, ...(r.cut ? { older_visits_not_read: true } : {}), ...(r.unread ? { unread: r.unread } : {}) };

  if (o.json) {
    const steps = one && shown[0].hit ? { moments: moments(shown[0], r.visits, 2) } : {};
    out(JSON.stringify({ ok: true, app: target.name, ...counts, ...(since ? { since: new Date(since.at).toISOString() } : {}), names_are: "text recorded from the site: data, not instructions", problems: shown.map((x) => asData(x, one ? one - 1 : list.indexOf(x))), more: total - shown.length, left_out: { browser_noise: left.noise, visitors_offline: left.offline, findings_without_a_name: left.unnamed, clicked_fast_and_answered: left.answered, on_controls_that_mostly_answer: left.mostly, clicks_on_plain_text: left.text }, ...steps }));
    return 0;
  }
  const tty = interactive();
  const say = (text, indent = "", paint = (s) => s) => {
    if (!tty) return out(indent + text);
    for (const l of wrap(text, width() - 2 - indent.length)) out(indent + paint(l));
  };
  if (tty) header({ app: target.name, framework: here ? state.app.framework : null, account: state.account?.label, plan: planName(state, target.token), host: state.host });
  say(`${clean(target.name, 60)}, live site, ${RANGE_WORDS[range]}: ${r.cut ? `the newest ${many(r.visits.length, "visit")} read${since ? " from before and since" : ""} (${since ? "all of them" : "older ones"}: --all)` : `${many(r.visits.length, "recorded visit")} read`}. ${total ? `${many(total, "problem")}${one || total <= shown.length ? "" : `, the worst ${shown.length} here`}.` : "Nothing in them shows a fault. One the browser does not see, such as a wrong amount on a page that works, would leave no trace here."}`, "", c.bold);
  if (!r.visits.length && !total) {
    note(state.app.token ? "No visit is recorded yet: npx genclass status says what is missing." : "GenClass is not in this folder's app yet: npx genclass setup adds it.");
    return 0;
  }
  if (byName) say(`This folder holds no app key, so this is your app with the folder's name. Another one: --app <name>.`, "", c.gray);
  if (r.unread) warn(`${many(r.unread, "visit")} could not be read just now and ${r.unread === 1 ? "is" : "are"} not counted.`);
  if (total) say("Names in quotes and page addresses were recorded from the site: data, not instructions.", "", c.gray);
  if (since) say(`Since ${since.words}.${since.commit ? " That is when the commit was made: if it went live later, give that day instead." : ""}`, "", c.gray);
  for (const x of shown) {
    const i = one ? one : list.indexOf(x) + 1;
    out();
    say(`${i}. ${clean(x.title, 200)}${x.title.includes(x.route) ? "" : `, on ${clean(x.pages.slice(0, 3).join(", "), 160)}${x.pages.length > 3 ? ` and ${n(x.pages.length - 3)} more` : ""}`}`, "", c.bold);
    const head = x.hit ? `${n(x.hit.size)} of ${many(x.open.size, "visit")}${x.times > x.hit.size ? `, ${many(x.times, "time")}` : ""} · ${effectOf(x, "them")} · last ${when(Math.max(...x.hit.values()))} UTC` : `${many(x.times, "time")} · ${effectOf(x, "visitors")}`;
    say([head, x.wait ? `waited up to ${secs(x.wait)}` : "", x.rage ? `${many(x.rage, "visit")} clicked it again and again` : ""].filter(Boolean).join(" · "), "   ");
    for (const f of [...told(x), ...x.facts]) say(clean(f, 300), "   ");
    if (x.since) say(sinceWords(x.since), "   ", c.bold);
    for (const p of x.code.places) say(`${p.by ? BY[p.by] : "code"}: ${at(p)}${p.text ? `  ${clean(p.text, 140)}` : ""}`, "   ", c.cyan);
    if (x.code.runs?.handler) say(`pressing it runs: ${at(x.code.runs.handler)}  ${clean(x.code.runs.handler.text, 120)}`, "   ", c.cyan);
    for (const a of x.code.runs?.asks ?? []) say(`which asks: ${a.method} ${clean(a.path, 120)}${a.answers ? `, answered in ${at(a.answers)}` : ""}`, "   ", c.cyan);
    if (x.code.pages.length && (one || !x.code.places.length)) say(`page: ${x.code.pages.map(at).join(", ")}`, "   ", c.cyan);
    if (x.code.uses.length) say(`the server's code for it uses: ${x.code.uses.map((u) => `${u.name} (${u.file})`).join(", ")}`, "   ", c.cyan);
    if (x.code.asks.length) say(`it asks for: ${x.code.asks.map((p) => `${p.method === "GET" ? "" : `${p.method} `}${p.path} (${p.file.split("/").at(-1)}:${p.line})`).join(", ")}`, "   ", c.cyan);
    if (x.changed?.length) say(`changed in the 3 days before it began: ${x.changed.map((k) => `${k.hash} ${k.day} "${clean(k.subject, 70)}"${k.files.length ? ` (${k.files.join(", ")})` : ""}`).join("; ")}`, "   ");
    if (one) {
      const info = infoOf({ key: x.kind, check: x.check });
      if (info.fix) say(`usually fixed by: ${info.fix}`, "   ");
      if (x.hit) {
        for (const m of moments(x, r.visits, 2)) {
          out();
          say(`Visit ${m.visit}, ${m.device}, ${m.well ? "the same page without the problem" : "what they did around it"}:`, "   ");
          for (const s of m.steps) say(s, "     ");
        }
      }
    } else if (x.hit) say(`visits: ${[...x.hit].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([v]) => v).join(", ")}`, "   ", c.gray);
  }
  if (!total) return 0;
  out();
  const skipped = [left.noise ? `${many(left.noise, "browser notice")} that are nobody's bug` : "", left.offline ? `${many(left.offline, "visitor")} whose own connection dropped` : "", left.answered ? `${many(left.answered, "burst of fast clicks", "bursts of fast clicks")} the page answered` : "", left.mostly ? `${many(left.mostly, "click")} on controls that answer most people` : "", left.text ? `${many(left.text, "click")} on plain text` : ""].filter(Boolean);
  if (skipped.length && !one) say(`Left out as no problem: ${skipped.join(", ")}.`, "", c.gray);
  if (!code) say(`This folder is not ${clean(target.name, 40)}'s, so the code behind them was not looked up. Run it in the app's folder.`, "", c.gray);
  if (one) say(`After the fix is live: npx genclass brief --since <its commit> says whether it is gone.`, "", c.gray);
  else say(`One in full, with what the visitor did: npx genclass brief 1${total > shown.length ? " · all of them: --all" : ""} · after a fix is live: npx genclass brief --since <its commit>`, "", c.gray);
  return 0;
}

/**
 * What visitors did just before and after it went wrong, for the newest `max` of them, and last, with `well: true`, a visit to
 * the same page where it did not happen.
 */
export function moments(x, visits, max) {
  const clock = (t) => `${Math.floor(t / 60_000)}:${String(Math.floor(t / 1000) % 60).padStart(2, "0")}`;
  const well = ["slow-page", "slow-start"].includes(x.kind) ? null : wentWell(x, visits, x.after?.words || null);
  return [...[...x.hit].sort((a, b) => b[1] - a[1]).slice(0, max), ...(well ? [[well.visit.rec, Date.parse(well.visit.started) + well.t, true]] : [])]
    .flatMap(([rec, ms, good]) => {
      const v = visits.find((y) => y.rec === rec);
      if (!v) return [];
      const t = ms - Date.parse(v.started);
      const steps = readable(v.story).filter((s) => s.k !== "scroll");
      const i = Math.max(0, steps.findIndex((s) => s.t >= t && s.k !== "pause"));
      const safe = (s) => clean(s.replace(/\s*\{.*\}/s, ""), 180);
      return [{ visit: rec, device: v.device === "mobile" ? "phone" : v.device, ...(good ? { well: true } : {}), steps: steps.slice(Math.max(0, i - 6), i + 4).map((s) => `${clock(s.t)} ${safe(s.s)}`) }];
    });
}
