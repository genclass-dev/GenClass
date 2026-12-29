// Live Watch and recordings in the terminal: `genclass recordings` (the recorded visits), `genclass recording
// <number or id>` (one visit as a story), `genclass live` (who is on the site now; `live on | off`, the switch in the app's code, is actions.mjs's) and `genclass heatmap` (where
// visitors click, every page's first and largest contentful paint, what to fix, and the prompt for a coding agent).
// What the dashboard's Live Watch, Recordings and Heatmap show, for a terminal that was approved for it
// (telemetry-worker/src/cli.ts, the routes below CLI_WATCH_FROM).
//
// Invariants:
// - Read only. A terminal reads a visit as sentences and numbers, never a recording's chunks: nothing here draws a
//   visitor's page, and typed text is never recorded in the first place.
// - Every number is genclass.dev's answer: this file adds nothing up and rates nothing. A rating is shown as a word
//   ("Good", "Needs work", "Poor"), and only from five page loads on, as the dashboard does.
// - Text a visitor's page held (a button's words, an element's name, a page) is data: it goes through clean() before
//   it is printed, and the prompt tells the agent to treat it as data too. GenClass changes no code: the prompt is
//   handed to the person's own agent on a key press (fix-page.mjs handOff), copied or printed.
// - Every line fits the window (tui.mjs width(), 58 columns at the narrowest).
// - No dead end: an older sign-in is approved once more on the spot (session.mjs asking), and a plan that leaves a
//   part out is named with the command that starts it.

import { c, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { fetchHeat, fetchRecordings, fetchStory } from "./api.mjs";
import { n, pickApp } from "./app.mjs";
import { handOff } from "./fix-page.mjs";
import { asking, refused } from "./session.mjs";
import { planName } from "./state.mjs";
import { ago, clean, header, linkLine, note, proBox, PROMPT, typed, visible, warn, width, wrap } from "./tui.mjs";

const room = () => width() - 2;
const DEVICE = { desktop: "desktop", mobile: "phone", tablet: "tablet" };
/** The days a `--range` asks for: recordings are kept 30 days, so that is the longest. */
const DAYS = { "24h": 1, "7d": 7, "30d": 30 };
const PERIOD = { 1: "last 24 hours", 7: "last 7 days", 30: "last 30 days" };
/** Page loads before a rating is shown (the server's MIN_VIEWS, the dashboard's MIN). */
const MIN_LOADS = 5;
const RATING = { good: ["Good", c.green], "needs-improvement": ["Needs work", c.yellow], poor: ["Poor", c.red] };
const ms = (v) => `${n(Math.round(v))} ms`;
const many = (v, one, more = `${one}s`) => `${n(v)} ${v === 1 ? one : more}`;
/** "45 s", "1 min 05 s" from milliseconds. */
const stay = (v) => {
  const s = Math.max(0, Math.round(v / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
};
const top = (state, target) => header({ app: target.name, framework: state.app.token === target.token ? state.app.framework : null, account: state.account?.label, plan: planName(state, target.token), host: state.host });
const title = (text, aside = "") => {
  out();
  out(`  ${c.bold(text)}${aside ? c.gray(`  ${aside}`) : ""}`);
};
/** Text printed behind `indent`, wrapped to the window; the lines after the first behind `next`. */
const block = (text, indent, next = indent, paint = (s) => s) => {
  const lines = wrap(text, room() - Math.max(visible(indent), visible(next)));
  lines.forEach((l, i) => out(`${i ? next : indent}${paint(l)}`));
};
const where = (v) => [v.city, v.country].filter(Boolean).join(", ");

/** Which app, with its card; or { code } when there is none to act on (app.mjs pickApp says why). */
async function open(o, deps, name) {
  const picked = await pickApp(o, deps, name);
  if ("code" in picked) return picked;
  if (!o.json && !o.print) top(picked.state, picked.target);
  return picked;
}

/** One visit in a list: its number and id, when, the device; under it the page it started on and what happened. */
function visitRow(v, i, now, live = false) {
  const when = live ? `on the site ${stay(v.durMs)}` : ago(v.lastAt, now) || "";
  out(`  ${c.gray(String(i + 1).padStart(2))}  ${c.bold(v.rec)}  ${when}  ${c.gray(DEVICE[v.device] ?? "")}`.trimEnd());
  const facts = [clean(v.entry ?? "", 40) || null, many(v.pages, "page"), many(v.clicks, "click"), live ? null : stay(v.durMs), where(v) ? clean(where(v), 40) : null].filter(Boolean);
  block(facts.join(" · "), "      ", "      ", c.gray);
  if (!v.flags) return;
  // what the problems were, where the visit has been read: the most frequent first
  if (v.problems?.length) v.problems.slice(0, 3).forEach((p) => block(problemLine(p), `      ${c.red("!")} `, "        "));
  else out(`      ${c.red(many(v.flags, "problem"))}`);
  if (v.problems && v.problems.length > 3) out(`        ${c.gray(`and ${n(v.problems.length - 3)} more: npx genclass recording ${i + 1}`)}`);
}

const KIND_MANY = { error: ["JavaScript error", "JavaScript errors"], finding: ["GenClass finding", "GenClass findings"], rage: ["rage click", "rage clicks"] };
const KIND_ONE = { error: "Error", finding: "Finding", rage: "Rage click" };
/** A problem as one line: what it was and how often, or how many of its kind when the recording does not say. */
function problemLine(p) {
  if (p.named) return `${clean(p.what, 200)}${p.count > 1 ? c.gray(` x${n(p.count)}`) : ""}`;
  const k = KIND_MANY[p.kind] ?? ["problem", "problems"];
  return `${n(p.count)} ${p.count === 1 ? k[0] : k[1]}`;
}

/** What visitors ran into: rage clicks, JavaScript errors and GenClass findings, the most visits first. */
function problems(h, o) {
  title("Problems visitors ran into", "in these visits");
  if (!h.problems.length) {
    block(h.visits.pending ? "The visits are still being read." : "No rage click, JavaScript error or GenClass finding in these visits.", "    ", "    ", c.gray);
    return;
  }
  const shown = o.all ? h.problems.length : Math.min(8, h.problems.length);
  h.problems.slice(0, shown).forEach((p, i) => {
    const what = p.named ? clean(p.what, 200) : p.kind === "rage" ? "On an element with no words" : `${KIND_MANY[p.kind]?.[1] ?? "Problems"}`.replace(/^./, (x) => x.toUpperCase());
    block(`${p.kind === "error" ? c.red(KIND_ONE.error) : p.kind === "finding" ? c.yellow(KIND_ONE.finding) : KIND_ONE.rage}  ${c.bold(what)}`, `  ${c.gray(String(i + 1).padStart(2))}  `, "      ");
    block(`${clean(p.route ?? "/", 60)} · ${many(p.visits, "visit")} · ${many(p.count, "time")}`, "      ", "      ", c.gray);
    if (p.rec) out(`      ${c.gray("The newest")}  ${c.cyan(`npx genclass recording ${p.rec}`)}`);
  });
  if (h.problems.length > shown) out(`      ${c.gray(`and ${n(h.problems.length - shown)} more: add --all`)}`);
  if (h.problems.some((p) => !p.named && p.kind !== "rage")) block(`Which error or finding it was is recorded from @genclass/runtime ${clean(h.runtime ?? "", 20) || "0.3.0-beta.11"} on.`, "    ", "    ", c.gray);
}

// ------------------------------------------------------------------------------------------------ recordings

/**
 * `genclass recordings`: the app's recorded visits, newest first. Exit code 0; 1 when they could not be read.
 * @param {{ cwd?: string, app?: string, all?: boolean, json?: boolean }} o
 * @param {{ fetchFn?: typeof fetch, now?: number }} [deps]
 */
export async function recordings(o = {}, deps = {}) {
  const picked = await open(o, deps, "recordings");
  if ("code" in picked) return picked.code;
  const { creds, target } = picked;
  const r = await asking(o, creds, (cr) => fetchRecordings(cr, target.id, deps), deps);
  if (!r.ok) return refused(r, { what: "Recordings", command: "recordings", browserUrl: target.dashboard_url, json: o.json });
  if (o.json) {
    out(JSON.stringify({ ok: true, app: target.name, plan: r.plan, recordings: r.recordings, live: r.live }, null, 2));
    return 0;
  }
  listVisits(r, o, deps);
  if (r.recordings.length) {
    out();
    out(`  ${c.gray("One visit as a story")}  ${c.cyan("npx genclass recording 1")}`);
    out(`  ${c.gray("Where they click")}      ${c.cyan("npx genclass heatmap")}`);
  }
  out();
  return 0;
}

/** Why there is no recorded visit, and before which command it goes. */
const noVisits = (r) =>
  `No recorded visit in the last 30 days. Visits show once your live site runs GenClass with Live Watch on (watch: true, @genclass/runtime ${clean(r.runtime ?? "", 20) || "0.3.0-beta.8"} or later). It never records what a visitor types. To turn it on in this folder's app:`;

/** The list of `genclass recordings`: the month's count, then the visits (8, or all of them with --all). */
function listVisits(r, o, deps) {
  const used = r.plan.limit !== null ? `${n(r.plan.used)} of ${n(r.plan.limit)} this month` : `${n(r.plan.used)} this month`;
  title("Recorded visits", used);
  if (!r.recordings.length) {
    block(noVisits(r), "    ", "    ", c.gray);
    out(`    ${c.cyan("npx genclass live on")}`);
    return;
  }
  const shown = o.all ? r.recordings.length : Math.min(8, r.recordings.length);
  r.recordings.slice(0, shown).forEach((v, i) => visitRow(v, i, deps.now));
  if (r.recordings.length > shown) out(`      ${c.gray(`and ${n(r.recordings.length - shown)} more: add --all`)}`);
  if (r.plan.limit !== null && r.plan.used >= r.plan.limit) {
    out();
    block(`This month's ${n(r.plan.limit)} recordings are used: new visits are recorded again ${r.plan.resets ? `from ${clean(r.plan.resets, 40).slice(0, 10)}` : "next month"}.${r.upgrade?.plan && r.upgrade.limit ? ` ${clean(r.upgrade.plan, 20)} records ${n(r.upgrade.limit)} a month: npx genclass upgrade` : ""}`, "    ", "    ", c.gray);
  }
}

/** The visit a word names in the list: its number there, its id, the start of its id, or "latest". Null: none, or more than one. */
export function pickVisit(list, word) {
  const w = String(word ?? "").trim().toLowerCase();
  if (!w || w === "latest" || w === "last") return list[0] ?? null;
  if (/^\d{1,3}$/.test(w)) return list[Number(w) - 1] ?? null;
  if (!/^[0-9a-f]{4,16}$/.test(w)) return null;
  const hits = list.filter((v) => v.rec.startsWith(w));
  return hits.length === 1 ? hits[0] : null;
}

/**
 * `genclass recording [number | id | latest]`: one visit as a story, in sentences: the pages, what was clicked, what
 * did not answer, how fast each page painted. With no word: asks on a terminal, else the newest visit. Exit code 0;
 * 1 when it could not be read; 2 when the word names no visit.
 * @param {{ what?: string | null, cwd?: string, app?: string, json?: boolean }} o
 */
export async function recording(o = {}, deps = {}) {
  const picked = await open(o, deps, ["recording", o.what].filter(Boolean).join(" "));
  if ("code" in picked) return picked.code;
  const { creds, target } = picked;
  let rec = /^[0-9a-f]{16}$/.test(String(o.what ?? "")) ? o.what : null;
  if (!rec) {
    // a number, the start of an id, or nothing: from the list as it is now
    const r = await asking(o, creds, (cr) => fetchRecordings(cr, target.id, deps), deps);
    if (!r.ok) return refused(r, { what: "Recordings", command: "recording", browserUrl: target.dashboard_url, json: o.json });
    let word = o.what;
    if (!word && r.recordings.length > 1 && !o.json && interactive()) {
      listVisits(r, o, deps);
      out();
      const a = await typed(`  ${PROMPT()} ${c.gray("a number, or")} ${c.bold("Enter")} ${c.gray("for the newest ·")} ${c.bold("q")} ${c.gray("stop")} `);
      if (a === null || /^q/i.test(a)) return 0;
      word = a.trim() || "latest";
    }
    const v = pickVisit(r.recordings, word);
    if (!v) {
      const said = !r.recordings.length ? "No recorded visit in the last 30 days." : `No visit "${clean(word, 20)}" in the list. Use a number from genclass recordings, or a visit's id.`;
      if (o.json) out(JSON.stringify({ ok: false, error: said, run: "npx genclass recordings" }));
      else {
        out();
        warn(said);
        if (r.recordings.length) out(`    ${c.cyan("npx genclass recordings")}`);
        out();
      }
      return r.recordings.length ? 2 : 0;
    }
    rec = v.rec;
  }
  const s = await asking(o, creds, (cr) => fetchStory(cr, target.id, rec, deps), deps);
  if (!s.ok) {
    if (s.missing && !o.json) {
      out();
      warn(`No visit ${clean(rec, 16)} in this app (a recording is kept 30 days).`);
      out(`    ${c.cyan("npx genclass recordings")}`);
      out();
      return 2;
    }
    return refused(s, { what: "The visit", command: `recording ${rec}`, browserUrl: target.dashboard_url, json: o.json });
  }
  if (o.json) {
    out(JSON.stringify({ ok: true, app: target.name, recording: s.recording, story: s.story, text: s.text, ...(s.error ? { error: s.error } : {}) }, null, 2));
    return 0;
  }
  out();
  if (!s.text) {
    warn(`This visit could not be read just now${s.error ? ` (${clean(s.error, 120)})` : ""}. Try again in a minute.`);
    out();
    return 1;
  }
  for (const line of s.text.split("\n")) storyLine(line);
  out();
  out(`  ${c.gray("Every visit, added up")}  ${c.cyan("npx genclass heatmap")}`);
  if (s.dashboardUrl) linkLine("Watch it in the browser", `${s.dashboardUrl}#recordings`);
  out();
  return 0;
}

/** One line of a story: a page's heading in bold, a step behind its time, anything else as it is. */
function storyLine(raw) {
  const line = clean(raw, 600);
  if (!line) return out();
  const step = /^(\d+:\d\d)\s+(.*)$/.exec(line);
  if (step) return block(step[2], `    ${c.gray(step[1].padStart(5))}  `, " ".repeat(11));
  if (/^Page \d+: /.test(line)) return block(line, "  ", "    ", c.bold);
  return block(line, "  ", "  ", /^\(/.test(line) || /^(Text in quotes|Everything below was recorded)/.test(line) ? c.gray : (x) => x);
}

// ------------------------------------------------------------------------------------------------------ live

/**
 * `genclass live`: who is on the site right now (Live Watch). Exit code 0; 1 when it could not be read.
 * @param {{ cwd?: string, app?: string, json?: boolean }} o
 */
export async function live(o = {}, deps = {}) {
  const picked = await open(o, deps, "live");
  if ("code" in picked) return picked.code;
  const { creds, target } = picked;
  const r = await asking(o, creds, (cr) => fetchRecordings(cr, target.id, deps), deps);
  if (!r.ok) return refused(r, { what: "Live Watch", command: "live", browserUrl: target.dashboard_url, json: o.json });
  const on = r.live === null ? null : r.live.map((id) => r.recordings.find((v) => v.rec === id)).filter(Boolean);
  if (o.json) {
    if (on === null) out(JSON.stringify({ ok: false, locked: true, error: `Live Watch comes with ${r.upgrade?.plan ?? "a paid plan"}`, plan: r.upgrade?.plan ?? null, trial_days: r.upgrade?.trialDays ?? null, upgrade_url: r.upgrade?.upgradeUrl ?? null, run: "npx genclass upgrade" }, null, 2));
    else out(JSON.stringify({ ok: true, app: target.name, now: r.now, live: on }, null, 2));
    return 0;
  }
  if (on === null) {
    proBox(`Live Watch comes with ${clean(r.upgrade?.plan ?? "Solo Dev", 20)}: who is on your site right now, and what each of them is doing.`, { plan: r.upgrade?.plan, trialDays: r.upgrade?.trialDays, upgradeUrl: r.upgrade?.upgradeUrl });
    out();
    out(`  ${c.gray("Recorded visits, on every plan")}  ${c.cyan("npx genclass recordings")}`);
    out();
    return 0;
  }
  title("On your site now", many(on.length, "visitor"));
  if (!on.length) {
    const last = r.recordings[0];
    block(`Nobody is on your site right now.${last ? ` The latest visit ended ${ago(last.lastAt, deps.now) || "a while ago"}.` : ""}`, "    ", "    ", c.gray);
    if (last) out(`    ${c.cyan("npx genclass recordings")}`);
    else {
      block(noVisits(r), "    ", "    ", c.gray);
      out(`    ${c.cyan("npx genclass live on")}`);
    }
    out();
    return 0;
  }
  on.forEach((v, i) => visitRow(v, i, deps.now, true));
  out();
  out(`  ${c.gray("What one of them has done so far")}`);
  out(`    ${c.cyan(`npx genclass recording ${on[0].rec.slice(0, 8)}`)}`);
  if (r.dashboardUrl) linkLine("Watch them in the browser", `${r.dashboardUrl}#live`);
  out();
  return 0;
}

// --------------------------------------------------------------------------------------------------- heatmap

/** A paint timing as words: "1,240 ms Good", or the exact number alone while there are too few loads to rate. */
function timing(label, m) {
  if (!m) return `${label} not measured`;
  const r = m.n >= MIN_LOADS ? RATING[m.rating] : null;
  return `${label} ${c.bold(ms(m.p75))}${r ? ` ${r[1](r[0])}` : ""}`;
}

/** An element as people would say it: its words in quotes, else its tag; a click on the page itself said plainly. */
const nameOf = (e) => (e.tag === "html" || e.tag === "body" ? "an empty part of the page" : e.label ? `“${clean(e.label, 40)}”` : clean(e.tag || "element", 20));

/** The prompt as the agent gets it: every line without control characters, its indent kept. */
const promptText = (p) =>
  String(p)
    .split("\n")
    .map((l) => `${/^ */.exec(l)[0]}${clean(l, 1200)}`)
    .join("\n");

/**
 * `genclass heatmap [/page]`: where visitors click on one page, every page's first and largest contentful paint, the
 * measured findings with their fixes, and the prompt for a coding agent (--print: the prompt alone; --copy: copied).
 * Exit code 0; 1 when it could not be read; 2 for a word it does not take.
 * @param {{ what?: string | null, device?: string, range?: string, all?: boolean, json?: boolean, print?: boolean, copy?: boolean, agent?: string, cwd?: string, app?: string }} o
 * @param {{ fetchFn?: typeof fetch, sleep?: (ms: number) => Promise<void>, agents?: Function, start?: Function, copy?: Function }} [deps]
 */
export async function heatmap(o = {}, deps = {}) {
  const device = o.device ? ({ phone: "mobile", mobile: "mobile", desktop: "desktop", tablet: "tablet" })[String(o.device).toLowerCase()] : null;
  const days = o.range ? (DAYS[o.range] ?? 30) : 7;
  const picked = await open(o, deps, ["heatmap", o.what].filter(Boolean).join(" "));
  if ("code" in picked) return picked.code;
  const { creds, target } = picked;
  const q = { days, route: o.what ?? null, device };
  let h = await asking(o, creds, (cr) => fetchHeat(cr, target.id, q, deps), deps);
  // visits not read yet are read by the next answers, a few at a time
  const sleep = deps.sleep ?? ((t) => new Promise((r) => setTimeout(r, t)));
  for (let i = 0; h.ok && h.visits.pending > 0 && i < 12; i++) {
    await sleep(1500);
    const next = await fetchHeat(creds, target.id, q, deps);
    if (!next.ok) break;
    h = next;
  }
  if (!h.ok) return refused(h, { what: "The heatmap", command: "heatmap", browserUrl: target.dashboard_url, json: o.json });
  const prompt = h.prompt ? promptText(h.prompt) : null;
  if (o.json) {
    out(JSON.stringify({ ok: true, app: target.name, days: h.days, visits: h.visits, measured: h.measured, pages: h.pages, page: h.page, problems: h.problems, findings: h.findings, prompt, ...(h.lock ? { locked: { prompts: { plan: h.lock.plan, trial_days: h.lock.trialDays, upgrade_url: h.lock.upgradeUrl, run: "npx genclass upgrade" } } } : {}) }, null, 2));
    return 0;
  }
  // the prompt alone, as text: for a pipe or an agent that asked for it
  if (o.print) {
    if (prompt) out(prompt);
    else process.stderr.write(`genclass heatmap: ${h.lock ? `the prompt comes with ${clean(h.lock.plan ?? "Solo Dev", 20)} (npx genclass upgrade)` : h.findings.length ? "no prompt for these findings" : "nothing to fix was measured in these visits"}\n`);
    return prompt ? 0 : 1;
  }
  out(`  ${c.gray(`${many(h.visits.read, "visit")} read, ${PERIOD[h.days] ?? "last 7 days"}`)}${h.visits.pending ? c.gray(` · ${n(h.visits.pending)} more still being read: run it again`) : h.visits.total > h.visits.read ? c.gray(` · the newest ${n(h.visits.read)} of ${n(h.visits.total)}`) : ""}`);
  if (o.range && !DAYS[o.range]) note("Recordings are kept 30 days, so that is the longest period here.");
  if (!h.visits.total) {
    out();
    block(`No recorded visit in the ${PERIOD[h.days] ?? "last 7 days"}. The heatmap is made from recordings.`, "  ", "  ", c.gray);
    out(`    ${c.cyan("npx genclass recordings")}`);
    out();
    return 0;
  }
  paint(h, o);
  clicks(h, o);
  problems(h, o);
  const code = await fixes(h, prompt, o, deps);
  if (h.dashboardUrl) linkLine("The page with its clicks drawn on it", `${h.dashboardUrl}#heat`);
  out();
  return code;
}

/** Every page's first and largest contentful paint: the 75th percentile, exact, with its rating in words. */
function paint(h, o) {
  title("How fast each page paints", "75th percentile of real loads");
  if (!h.measured) block(`No paint timing yet. Every page load is measured once your app runs @genclass/runtime ${clean(h.runtime ?? "", 20)} or later: npm install @genclass/runtime`, "    ", "    ", c.gray);
  const shown = o.all ? h.pages.length : Math.min(6, h.pages.length);
  for (const p of h.pages.slice(0, shown)) {
    const loads = p.lcp?.n ?? p.fcp?.n ?? 0;
    out(`    ${c.cyan(clean(p.route, room() - 22))}  ${c.gray(loads ? many(loads, "load") : many(p.views, "view"))}`);
    if (p.fcp || p.lcp) {
      block(`${timing("FCP", p.fcp)} · ${timing("LCP", p.lcp)}${loads && loads < MIN_LOADS ? c.gray(` · ${MIN_LOADS} loads for a rating`) : ""}`, "      ");
      const slow = p.lcp && p.lcp.n >= MIN_LOADS && p.lcp.rating !== "good";
      if (p.largest && (o.all || slow)) block(`Largest element: ${clean(p.largest.key, 80)} in ${p.largest.share}% of loads${p.largest.url ? `, the image ${clean(p.largest.url, 120)}` : ""}`, "      ", "        ", c.gray);
      // a largest element that is text has no image to ask for: its two image parts are left out
      const image = p.parts && (!!p.largest?.url || p.parts.delay > 0 || p.parts.load > 0);
      if (p.parts && (o.all || slow)) block(`A middle load: first byte ${ms(p.parts.ttfb)}${image ? `, wait before the image was requested ${ms(p.parts.delay)}, image download ${ms(p.parts.load)}` : ""}, wait until drawn ${ms(p.parts.render)}`, "      ", "        ", c.gray);
      if (o.all && p.ttfb) block(timing("Server's first byte", p.ttfb), "      ");
    } else out(`      ${c.gray(p.soft?.lcp || p.soft?.fcp ? "no full page load measured" : "not measured")}`);
    // a page opened inside the app, without a reload: measured where the browser reports it
    if (p.soft?.lcp || p.soft?.fcp) block(`Opened without a reload: ${[p.soft.fcp ? `first paint ${ms(p.soft.fcp.p75)}` : null, p.soft.lcp ? `largest ${ms(p.soft.lcp.p75)}` : null].filter(Boolean).join(", ")}`, "      ", "        ", c.gray);
  }
  if (h.pages.length > shown) out(`    ${c.gray(`and ${many(h.pages.length - shown, "more page")}: add --all`)}`);
  block("FCP: first contentful paint, good is 1,800 ms or less. LCP: largest contentful paint, good is 2,500 ms or less.", "    ", "    ", c.gray);
}

/** The most clicked elements of the page asked for, and how far down its views got. */
function clicks(h, o) {
  const pg = h.page;
  if (!pg) return;
  title("Where visitors click", `${clean(pg.route, 30)} on ${DEVICE[pg.device] ?? pg.device}`);
  out(`    ${c.gray(`${many(pg.clicks, "click")} in ${many(pg.views, "view")} of this page`)}`);
  if (!pg.elements.length) out(`    ${c.gray("No click on this page in these visits.")}`);
  const shown = o.all ? pg.elements.length : Math.min(8, pg.elements.length);
  const wCount = Math.max(1, ...pg.elements.slice(0, shown).map((e) => n(e.clicks).length));
  pg.elements.slice(0, shown).forEach((e, i) => {
    const tags = [e.rage ? c.red(many(e.rage, "rage click")) : null, e.dead ? c.yellow(`${n(e.dead)} changed nothing`) : null].filter(Boolean).join(c.gray(" · "));
    const name = nameOf(e);
    const wName = Math.max(10, room() - 4 - 4 - wCount - 2 - 4 - 2);
    out(`    ${c.gray(String(i + 1).padStart(2))}  ${clean(name, wName).padEnd(wName)}  ${c.bold(n(e.clicks).padStart(wCount))}  ${c.gray(`${e.share}%`.padStart(4))}`.trimEnd());
    if (tags) out(`        ${tags}`);
    if (o.all || tags) block(clean(e.key, 160), "        ", "          ", c.gray);
  });
  if (pg.elements.length > shown) out(`        ${c.gray(`and ${n(pg.elements.length - shown)} more: add --all`)}`);
  // how far down views got; depths that are the same are said once, with the larger share
  const reach = pg.reach.filter((x, i) => pg.reach.findIndex((y) => y.px === x.px) === i);
  if (reach.length) block(`${reach.map((x) => `${x.share}% of views saw down to ${n(x.px)} px`).join(", ")}.`, "    ", "    ", c.gray);
  const others = h.pages.filter((p) => p.views && p.route !== pg.route);
  if (others.length) out(`    ${c.gray("Another page")}  ${c.cyan(`npx genclass heatmap ${clean(others[0].route, 60)}`)}`);
  const devs = Object.entries(pg.devices).filter(([d, v]) => v && d !== pg.device);
  if (devs.length) out(`    ${c.gray(`On a ${DEVICE[devs[0][0]]}`)}  ${c.cyan(`npx genclass heatmap --device ${DEVICE[devs[0][0]]}`)}`);
}

/** What to fix: each measured finding, its fix where the plan has them, and the prompt handed to the coding agent. */
async function fixes(h, prompt, o, deps) {
  title("What to fix", "measured in these visits");
  if (!h.findings.length) {
    block(h.visits.pending ? "The visits are still being read." : "No slow paint, rage click, dead click, error or finding was measured in these visits.", "    ", "    ", c.gray);
    out();
    return 0;
  }
  h.findings.forEach((f, i) => {
    const sev = f.severity === "poor" ? c.red("Poor") : c.yellow("Needs work");
    block(`${sev}  ${c.bold(clean(f.title, 200))}`, `  ${c.gray(String(i + 1).padStart(2))}  `, "      ");
    for (const d of f.detail) block(clean(d, 600), "      ", "      ", c.gray);
    for (const x of f.fix) block(`${c.bold("Fix:")} ${clean(x, 800)}`, "      ");
  });
  out();
  if (!prompt) {
    if (h.lock) {
      proBox(`How to fix each one, with a prompt for your coding agent, comes with ${clean(h.lock.plan ?? "Solo Dev", 20)}.`, h.lock);
      out();
    }
    return 0;
  }
  // nobody at a terminal: where the prompt is, as a command that runs as typed
  if (!o.copy && !interactive()) {
    out(`  ${c.gray("The prompt for your coding agent")}`);
    out(`    ${c.cyan("npx genclass heatmap --print")}`);
    return 0;
  }
  return handOff(prompt, h.findings.length, o, deps, { check: "GenClass's recordings", again: "read the heatmap again", command: "npx genclass heatmap" });
}
