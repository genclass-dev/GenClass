// `genclass dashboard`: one app, whole, in the terminal. What GenClass found on the live site (problems by kind and
// page, measured visual checks), what was handled, visitors, what the coding agent did with the findings, and what
// the GitHub App is doing on the repository. The same numbers the browser dashboard shows, read with the CLI session.
//
// Invariants:
// - Read only: one GET for the state (state.mjs) and one for the app's numbers (api.mjs fetchApp). Nothing is
//   written, nothing is opened unless --open is passed.
// - Short first: one sentence (the visits and how many things there are to fix), at most three things to fix, at most
//   two that go well, a handful of numbers and one line per part. --all shows every row.
// - Every number is the server's. Nothing here adds, scales or guesses; a part with nothing to show says so in one
//   line, or what to do to fill it, and is never padded.
// - What is said about visits is the server's own words (telemetry-worker/src/wins.ts goodNews), printed as they are.
//   A server that sends none (an older one, the recorded demo) gets the view as it was before them.
// - "Nothing to fix" is said only when the lists can say so: one the plan leaves out or holds back is not an empty one.
// - Text from the server (app names, page routes, kinds) is data: it goes through tui.mjs clean() before printing.

import { basename, resolve } from "node:path";
import { readCredentialsFor } from "../../runtime/bin/lib/account.mjs";
import { hostConfig, hostUrl } from "../../runtime/bin/lib/host.mjs";
import { c, interactive, out, sym } from "../../runtime/bin/lib/ui.mjs";
import { openBrowser, planNow, signIn } from "./actions.mjs";
import { fetchApp, signInIsOld } from "./api.mjs";
import { impactOf, infoOf, problemList, RAGE_FEW } from "./kinds.mjs";
import { nameKey } from "./name.mjs";
import { planName, readState } from "./state.mjs";
import { ago, bad, clean, header, hint, linkLine, note, para, proBox, PROMPT, typed, visible, warn, width, wrap } from "./tui.mjs";

/**
 * The views an app's plan may leave out (the server sends their data only to a plan that has them; every plan has
 * them since plans.json version 10, so only an app past its plan's apps can be without them), and what the box says
 * about each, with the plan the server names.
 */
const PRO_VIEWS = {
  problems: (plan) => `Every problem, the pages it happens on and what GenClass did come with ${plan}.`,
  events: (plan) => `The latest events, one per line, come with ${plan}.`,
  report: (plan) => `The period as Markdown comes with ${plan}.`,
  fix: (plan) => `Handing problems to your coding agent, with a fix prompt for each, comes with ${plan}.`,
};
/** The plan a lock names, as the boxes say it (the server's name, or "a bigger plan" when it named none). */
const lockPlan = (lock) => clean(lock?.plan ?? "a bigger plan", 20);
/** The views that are the fix prompts themselves: a plan without them (entitlement prompts) gets the box. */
const PROMPT_VIEWS = new Set(["fix"]);

/** "Dec 1" for an ISO time (UTC). */
const monthDay = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso).slice(0, 10) : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
};

/** The model's default kinds in plain words (packages/runtime/src/situation/questions.ts DEFAULT_DIAGNOSES). */
export const KINDS = {
  __proto__: null, // a kind comes from outside: "constructor" is not one of these
  stale: "old data replaced newer data",
  conflict: "two operations competed over the same data",
  duplicate: "the same request went out twice",
  inconsistent: "the page's state contradicted itself",
  failing: "a request keeps failing",
  slow: "a request was far slower than usual",
  overload: "work was triggered far too often",
  unusual: "an operation behaved unlike it normally does",
  transient: "a one-off failure",
};

export const RANGE_WORDS = { "24h": "last 24 hours", "7d": "last 7 days", "30d": "last 30 days", "90d": "last 90 days", "180d": "last 180 days", "1y": "last year" };
const BARS = ["▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];
export const n = (v) => Number(v).toLocaleString("en-US");
const plural = (v, one, many = `${one}s`) => `${n(v)} ${v === 1 ? one : many}`;

/** A row of bars for a series of counts: the tallest is the full block, zero is the lowest. "" for an empty series. */
export function spark(series) {
  if (!series.length) return "";
  const max = Math.max(...series);
  if (max <= 0) return "";
  return series.map((v) => BARS[Math.min(BARS.length - 1, Math.round((v / max) * (BARS.length - 1)))]).join("");
}

/** "duplicate TAB /checkout" rows as { kind, page, count }, largest first as the server sent them. */
const rows = (list) =>
  list.map((x) => {
    const i = x.key.indexOf("\t");
    return { kind: clean(i < 0 ? x.key : x.key.slice(0, i), 40), page: clean(i < 0 ? "" : x.key.slice(i + 1), 60), count: x.count };
  });

/**
 * A list of counts, largest first: how many, what happened in plain words (a kind the model's vocabulary does not
 * have keeps its own name), and the page. Nothing is cut short: a row that does not fit puts the page on the line
 * under it. With `all`, the kind's own name follows the page.
 */
function table(title, list, shown, describe, all, cols) {
  if (!list.length) return;
  out();
  out(`  ${c.bold(title)}`);
  const top = [...list]
    .sort((a, b) => b.count - a.count)
    .slice(0, shown)
    .map((r) => ({ count: r.count, what: describe?.[r.kind] ?? r.kind, tail: `${c.cyan(r.page || "(page unknown)")}${all && describe?.[r.kind] ? c.gray(`  ${r.kind}`) : ""}` }));
  draw(top, cols);
  if (list.length > shown) out(`    ${c.gray(`and ${n(list.length - shown)} more: npx genclass dashboard --all`)}`);
}

/** Rows of { count, what, tail } in columns, as they come; one longer than `cols` puts its tail on the line under it. */
function draw(top, cols) {
  const wCount = Math.max(...top.map((r) => n(r.count).length));
  const room = cols - 4 - wCount - 2;
  const wWhat = Math.max(...top.map((r) => r.what.length));
  for (const r of top) {
    const lead = `    ${c.bold(n(r.count).padStart(wCount))}  `;
    const row = `${r.what.padEnd(wWhat)}  ${r.tail}`;
    if (visible(row) <= room) out(`${lead}${row}`.trimEnd());
    else {
      out(`${lead}${r.what}`);
      out(`${" ".repeat(4 + wCount + 2)}${r.tail}`);
    }
  }
}

/** The most things to fix the short view names (the server sends at most two that go well). */
const FIX_SHOWN = 3;
/** The most lines "Going well" takes before the page it asks about is left to the dashboard: the short view is one screen. */
const GOOD_LINES = 6;

/**
 * What there is to fix, as rows of { count, what, page, note, cosmetic }: every kind of problem in the order it matters
 * to a visitor (kinds.mjs problemList), with the page it was on most, then the errors an app with no web page reports
 * through its Sentry SDK (one row per type and place, as the dashboard counts them), then rage clicks as one row, when
 * there are enough and no recording lists them, then what is only cosmetic.
 * `listed`: how many of the rows are not cosmetic. `recorded`: how many more only the app's recordings show; they have
 * no row here, the dashboard has them. `fix`: both, as the dashboard counts them. `unsure`: there are problems in the
 * totals and none to list, because the plan leaves the lists out or holds them back, or they came without a kind; that
 * is not "nothing to fix".
 */
export function whatToFix(app) {
  const t = app.totals;
  const b = app.more?.breakdowns;
  const on = { model: rows(app.problems), checks: rows(app.checks) };
  const page = (x) => {
    const at = on[x.check ? "checks" : "model"].filter((r) => r.kind === x.key && r.page && r.page !== "(unknown)").sort((p, q) => q.count - p.count);
    return at.length ? `${at[0].page}${at.length > 1 ? ` and ${n(at.length - 1)} more` : ""}` : "(page unknown)";
  };
  const kinds = problemList(b).map((x) => {
    const cosmetic = impactOf(x.key) === "cosmetic";
    // the dashboard's names of the checks start with a capital; in a column with the model's kinds they do not
    const what = (x.check ? null : KINDS[x.key]) ?? infoOf(x).name.replace(/^./, (l) => l.toLowerCase());
    return { count: x.count, what, page: page(x), note: `${x.key}${cosmetic ? ", cosmetic" : ""}`, cosmetic };
  });
  const errors = rows(b?.error_issue ?? []).map((r) => ({ count: r.count, what: r.kind, page: r.page || "(unknown)", note: "", cosmetic: false }));
  const clicks = app.more?.totals?.ix_rage ?? 0;
  const clicked = new Map();
  for (const r of rows(b?.ix_rage ?? [])) clicked.set(r.kind, (clicked.get(r.kind) ?? 0) + r.count);
  const most = [...clicked].sort((p, q) => q[1] - p[1]);
  const rage = clicks >= RAGE_FEW && !app.recordedRage ? [{ count: clicks, what: "people clicked the same spot again and again", page: most.length ? `${most[0][0]}${most.length > 1 ? ` and ${n(most.length - 1)} more` : ""}` : "(page unknown)", note: "rage-click", cosmetic: false }] : [];
  const list = [...kinds.filter((x) => !x.cosmetic), ...errors, ...rage, ...kinds.filter((x) => x.cosmetic)];
  const listed = list.filter((x) => !x.cosmetic).length;
  const recorded = app.recorded ?? 0;
  // rage clicks say nothing about the problems that are not listed
  const unsure = listed === rage.length && (t.found > 0 || (t.checks > 0 && list.length === rage.length) || (app.more?.totals?.errors ?? 0) > 0 || !!app.problemsLimit?.held);
  return { list, listed, recorded, fix: listed + recorded, unsure };
}

/**
 * "To fix": one row per kind of problem. The short view leaves the cosmetic ones to --all and says how many there are;
 * --all has every kind, with its own name. What only recordings show is one line. Returns whether it named --all.
 */
function toFix({ list, listed, recorded }, all) {
  out();
  out(`  ${c.bold("To fix")}`);
  if (!list.length) {
    out(recorded ? `    ${n(recorded)} in recordings, on the dashboard` : "    No problems found in this period.");
    return false;
  }
  const shown = all ? list.length : Math.min(FIX_SHOWN, listed);
  // on a narrow window the short view cuts a very long page (after the count's columns); --all never does
  const page = (p) => (all ? p : clean(p, width() - 16));
  if (shown) draw(list.slice(0, shown).map((x) => ({ ...x, tail: `${c.cyan(page(x.page))}${all && x.note ? c.gray(`  ${x.note}`) : ""}` })), width() - 2);
  const rest = list.length - shown;
  if (rest) {
    const looks = list.length - listed;
    const more = !shown ? (recorded ? plural(looks, "cosmetic one") : `Only cosmetic ones (${n(looks)})`) : `and ${n(rest)} more${looks === rest ? " (cosmetic)" : looks ? ` (${n(looks)} cosmetic)` : ""}`;
    para(`${more}: npx genclass dashboard --all`, "    ", c.gray);
  }
  if (recorded) out(`    ${c.gray(`${n(recorded)} more in recordings, on the dashboard`)}`);
  return rest > 0;
}

/**
 * "Going well": what the server says went well, each with its one line more; with nothing, the server's line for that.
 * Then its one next step, and that a page waits for an answer. `quiet`: nothing was seen in the period, which was just
 * said.
 */
function goingWell(app, quiet, all, now) {
  const g = app.good;
  let used = 0;
  const say = (text, pad, paint) => {
    const room = width() - 2 - pad.length;
    // a very long host or page is cut to the line, as "To fix" cuts its pages; --all never does
    const shown = all ? text : text.split(" ").map((w) => clean(w, room)).join(" ");
    used += wrap(shown, room).length;
    para(shown, pad, paint);
  };
  const none = !g.items.length && !!g.empty && !quiet;
  if (g.items.length || none) {
    out();
    out(`  ${c.bold("Going well")}`);
  }
  for (const it of g.items) {
    say(it.title, "    ");
    const when = it.latest ? ago(it.latest.at, now) : "";
    const more = it.latest ? `Latest: ${it.latest.who}${when ? `, ${when}` : ""}.` : it.detail;
    if (more) say(more, "      ", c.gray);
  }
  if (none) {
    say(g.empty, "    ");
    // the line names the plan; this is the way to it
    if (app.visitorsPlan?.upgradeUrl) out(`    ${c.cyan(app.visitorsPlan.upgradeUrl)}`);
  }
  if (g.next) {
    if (quiet) out();
    say(`Next: ${g.next}`, quiet ? "  " : "    ");
  }
  // answered on the dashboard only: this command changes nothing there
  if (g.ask && (all || used < GOOD_LINES)) {
    const line = "A page is waiting for your answer on the dashboard";
    const named = `${line}: ${g.ask.step}`;
    para(named.length <= width() - 6 ? named : `${line}.`, "    ", c.gray);
  }
}

/** A series folded into at most `max` buckets (each the sum of its part), so its chart fits the window. */
export function fit(series, max) {
  if (series.length <= max || max < 1) return series;
  const size = Math.ceil(series.length / max);
  const out = [];
  for (let i = 0; i < series.length; i += size) out.push(series.slice(i, i + size).reduce((a, b) => a + b, 0));
  return out;
}

/** The app's numbers as the lines of the view. Exported for the tests: pure, prints with out(). */
export function render(app, state, o = {}) {
  const all = !!o.all;
  const t = app.totals;
  // the chart is as wide as the window allows and never wider
  const line = spark(fit(app.series, Math.max(8, width() - 4 - 15 - 17)));
  const cell = (label, value) => `${c.gray(label.padEnd(15))}${c.bold(String(value).padEnd(9))}`;
  const g = app.good ?? null;
  const todo = g ? whatToFix(app) : null;
  // every line within width() - 2, as tui.mjs has it; the view without the server's words keeps the two columns it had
  const list = (title, pairs, shown, describe) => table(title, pairs, shown, describe, all, width() - (g ? 2 : 0));
  // nothing seen at all is not "nothing to fix"
  const quiet = !t.visits && !t.found && !t.checks && !(g && (t.pageViews || g.items.length || todo.list.length));
  if (g) {
    const say = [g.line ? `${g.line}.` : "", quiet || todo.unsure ? "" : todo.fix ? `${plural(todo.fix, "thing")} to fix.` : "Nothing to fix."].filter(Boolean).join(" ");
    if (say) para(say, "  ", c.bold);
  }
  out(`  ${c.gray(RANGE_WORDS[app.range] ?? app.range)}${app.lastEvent ? c.gray(` · last page ${ago(app.lastEvent, o.now)}`) : ""}`);
  // every part below that has a heading of its own starts with an empty line
  if (!g) out();
  // past this month's live fixes: GenClass observes only, and the way on is the app's plan
  const u = app.usage;
  if (u?.observeOnly && u.limit !== null) {
    if (g) out();
    const [first = "", ...rest] = wrap(`Observing only. This app used its ${n(u.limit)} live fixes for the month, so GenClass finds and reports problems and fixes none${u.resets ? ` until ${monthDay(u.resets)}` : ""}. A paid plan has no limit: npx genclass plan`, width() - 6);
    out(`  ${c.yellow(sym.warn)} ${c.bold(first)}`);
    for (const l of rest) out(`    ${l}`);
    if (!g) out();
  }
  const nothing = () => {
    out();
    note(app.lastEvent ? "Nothing in this period. Try a longer one: npx genclass dashboard --range 30d" : "Nothing received yet. GenClass sends nothing from localhost: deploy your app, open the live site once, and run this again.");
  };
  // a plan without the problem lists: the totals, and the way to the rest
  const locked = () => proBox(`The problems, the pages they happen on and a fix prompt for each come with ${lockPlan(app.problemsPlan)}. This app's plan shows the totals.`, app.problemsPlan);
  let pointed = false;
  if (g) {
    if (quiet) nothing();
    else if (app.problemsPlan) locked();
    else if (!todo.unsure) pointed = toFix(todo, all);
    else {
      if (!all) list("Problems", rows([...app.problems, ...app.checks]), 5, KINDS);
      if (todo.recorded) toFix({ ...todo, list: [] }, all);
    }
    goingWell(app, quiet, all, o.now);
    out();
  }
  // the dashboard page's own words: a page load is one page GenClass watched
  out(`  ${cell("Page loads", n(t.visits))}  ${cell("Problems found", n(t.found))}`.trimEnd());
  out(`  ${cell("Handled", n(t.handled))}  ${cell("Visual checks", n(t.checks))}`.trimEnd());
  if (line) out(`  ${c.gray("Problems".padEnd(15))}${c.green(line)}  ${c.gray("over the period")}`);

  // without the server's words: the view as it was before them
  if (!g) {
    if (quiet) nothing();
    else if (!t.found && !t.checks) {
      out();
      out(`  ${c.green(sym.ok)} No problems found in this period.`);
    }
    if (app.problemsPlan) locked();
  }
  // "To fix" has said the short view's problems and checks
  if (!app.problemsPlan && (all || !g)) list("Problems", rows(app.problems), all ? 200 : 5, KINDS);
  // a plan past its problems a month: the lists stop at the day that took it past, the totals above do not
  if (app.problemsLimit?.held) {
    const L = app.problemsLimit;
    const since = new Date(`${L.from}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
    proBox(`This app's plan lists up to ${n(L.limit)} problems a month. The ${n(L.held)} found since ${since} are in the totals above, not the lists: their pages and fix prompts come with ${lockPlan(L)}.`, L);
  }
  if (all) list("Possible problems (lower confidence)", rows(app.possible), 200, KINDS);
  if (all || !g) list("Visual checks", rows(app.checks), all ? 200 : 3, null);
  if (all && app.recent.length) {
    out();
    out(`  ${c.bold("Latest")}`);
    for (const r of app.recent) out(`    ${c.gray(ago(r.at, o.now).padEnd(15))}${clean(r.kind ?? "", 22).padEnd(22)}  ${c.cyan(clean(r.route ?? "", 40))}${r.handled ? c.gray("  handled") : ""}`.trimEnd());
  }

  // one line per other part of GenClass, right under the numbers in the short view (it stays on one screen)
  const short = !!g && !all;
  if (!short || app.problemsLimit?.held) out();
  const part = (label, text) => {
    const [first = "", ...rest] = wrap(text, width() - 4 - 15);
    out(`  ${c.bold(label.padEnd(15))}${first}`);
    for (const l of rest) out(`  ${" ".repeat(15)}${l}`);
  };
  // the first line says how many visits there were, 0 included, and an empty "Going well" which plan counts them: neither
  // is said twice
  const told = !!g && (app.visitors ? !app.visitors.visits && (!!g.line || !state.app) : !g.items.length && !quiet);
  if (app.visitors && !told) {
    const v = app.visitors;
    const bounce = v.visits ? ` · ${Math.round((v.bounces / (v.kept || v.visits)) * 100)}% left after one page` : "";
    part("Visitors", v.visits ? `${g?.line ? "" : `${plural(v.visits, "visit")} · `}${plural(v.pages, "page view")}${bounce}` : c.gray(!state.app ? "none counted in this period" : state.app.analytics ? "none counted in this period (the deployed site only)" : "off in this app: npx genclass analytics on"));
    const cameIn = (k) => wrap(`came in on ${v.entry.slice(0, k).map((e) => `${clean(e.key, 30)} (${n(e.count)})`).join(", ")}`, width() - 4 - 15);
    let k = all ? 10 : 3;
    // as many of the three as one line holds
    while (short && k > 1 && cameIn(k).length > 1) k--;
    if (v.visits && v.entry.length) for (const l of cameIn(k)) out(`  ${" ".repeat(15)}${c.gray(l)}`);
  } else if (app.visitorsPlan && !told) part("Visitors", c.gray(`visitor analytics come with the ${clean(app.visitorsPlan.plan ?? "Solo Dev", 20)} plan${app.visitorsPlan.upgradeUrl ? `: ${app.visitorsPlan.upgradeUrl}` : ""}`));
  if (u && u.limit !== null) part("Live fixes", u.observeOnly ? c.yellow(`${n(u.used)} of ${n(u.limit)} this month · observing only`) : `${n(u.used)} of ${n(u.limit)} this month`);
  else if (u?.used) part("Live fixes", `${n(u.used)} this month · no limit`);
  const a = app.agent;
  const agentStep = state?.steps?.find((s) => s.id === "agent");
  part("Coding agent", a.found ? `${n(a.found)} found · ${n(a.reproduced)} reproduced · ${n(a.fixed)} fixed · ${n(a.closed)} with a test` : agentStep?.state === "done" ? c.gray("connected · nothing reported in this period") : c.gray("not connected yet: npx genclass setup"));
  const gh = state?.steps?.find((s) => s.id === "github-app");
  if (gh) part("GitHub App", gh.state === "done" ? clean(gh.detail, 60) : c.gray(gh.detail ? clean(gh.detail, 60) : gh.state === "optional" ? "not used in this project" : "not connected yet: npx genclass setup"));
  const sg = state?.steps?.find((s) => s.id === "suggestions");
  if (sg) part("Suggestions", sg.detail ? (sg.state === "done" ? clean(sg.detail, 60) : `${clean(sg.detail, 60)}${c.gray(" · npx genclass suggest")}`) : c.gray("not run yet: npx genclass suggest"));
  out();
  if (app.dashboardUrl) linkLine("In the browser", app.dashboardUrl);
  if (!all && !pointed) out(`  ${c.gray("Every row:")} ${c.cyan("npx genclass dashboard --all")}`);
  out();
}

/**
 * `genclass login` when the saved sign-in is from before the command could do what it does now (show dashboards;
 * the plan, alerts, stored events, questions): says so and signs in again (one approval in the browser). Returns the exit code, or null when the sign-in is fine, missing or cannot be
 * checked, and the usual login command should run.
 * @param {{ noBrowser?: boolean }} o
 * @param {{ fetchFn?: typeof fetch, signIn?: (o: object) => Promise<string> }} [deps]
 */
export async function signInAgain(o = {}, deps = {}) {
  if (hostConfig().error) return null;
  const { creds } = readCredentialsFor();
  if (!creds || !(await signInIsOld(creds, deps))) return null;
  out();
  note("You are signed in, from before the command could do all it does now. One more approval in the browser adds that: the page lists what the terminal can do.");
  return (await (deps.signIn ?? signIn)(o)) === "done" ? 0 : 1;
}

/**
 * `genclass dashboard`. Exit code 0, or 1 when the app's numbers could not be read.
 * @param {{ cwd?: string, app?: string, range?: string, all?: boolean, json?: boolean, open?: boolean, noBrowser?: boolean }} o
 * @param {{ fetchFn?: typeof fetch, runGit?: Function, now?: number, fallback?: () => Promise<number> }} [deps]
 */
export async function dashboard(o = {}, deps = {}) {
  return appView(o, deps, {
    name: "dashboard",
    json: (app, state, target) => ({ ok: true, app: target.name, ...app, more: undefined, github_app: state.steps.find((s) => s.id === "github-app")?.detail ?? null }),
    // the agent, GitHub App and suggestions lines are this folder's: shown when the app is this folder's app
    show: (app, state, target) => render(app, state.app.token === target.token ? state : { steps: [] }, { all: o.all, now: deps.now }),
  });
}

/** How an app is named after --app: its name in quotes, or its id when another app has the same name. */
/** An app as a choice in a list: its name, and its id's start when the name is shared or there is none. */
export const appLabel = (p, projects) =>
  p.name === "unnamed" || projects.filter((x) => x.name.toLowerCase() === p.name.toLowerCase()).length > 1 ? `${p.name === "unnamed" ? "unnamed app" : p.name} (${String(p.id).slice(0, 6)})` : p.name;

export const appArg = (p, projects) => {
  const name = clean(p.name, 200);
  // a name that is shared, cut, or holds a quote is not typed: the id always works
  return projects.filter((x) => x.name.toLowerCase() === p.name.toLowerCase()).length > 1 || name !== p.name || /["\\$`]/.test(name) ? p.id : `"${name}"`;
};

/**
 * Which app a command is about, for a signed-in account: --app by name or id, else this folder's app, else the
 * account's only one. Returns { state, creds, target } or, when there is none to act on, { code } after saying why
 * and what to type instead (signed out, no app yet, which app). `name`: the command, for those hints. `guess`: a folder
 * without a key may be taken for the one app with its name (`byName` in the answer); only for a command that reads and
 * says which app it took, never for one that changes something.
 */
export async function pickApp(o = {}, deps = {}, name = "dashboard", guess = false) {
  const state = await readState({ cwd: o.cwd }, deps);
  if (!state.signedIn) {
    // signed out, an app can still have a private dashboard link: the runtime CLI's own command knows it
    if (!o.json && deps.fallback) return { code: await deps.fallback() };
    if (o.json) out(JSON.stringify({ ok: false, error: "not signed in", run: "npx genclass login" }));
    else {
      header({ app: state.app.name, framework: state.app.framework, host: state.host });
      note(state.sessionProblem && state.sessionProblem !== "expired" ? `Could not reach genclass.dev (${state.sessionProblem}).` : "Sign in to see your app here: npx genclass login (or just npx genclass, which walks you through it).");
      out();
    }
    return { code: 1 };
  }
  const { creds } = readCredentialsFor();
  const projects = state.projects;
  // which app: --app by id or by name, else this folder's, else the account's only one
  const byId = o.app ? projects.filter((p) => p.id === o.app) : [];
  // a web app here without GenClass is not the account's only app: on a terminal it is asked, not shown as if it
  // were this one (the 0.3.9 user stories: a second folder showed the first app's numbers)
  const unsetHere = !state.app.token && state.app.isApp && !o.json && !o.yes && interactive();
  let wanted = byId.length ? byId : o.app ? projects.filter((p) => p.name.toLowerCase() === String(o.app).toLowerCase()) : state.app.token ? projects.filter((p) => p.token === state.app.token) : projects.length === 1 && !unsetHere ? projects : [];
  // a folder whose app has its key in the hosting's settings holds none: the one app with the folder's own name is it
  // (its package's name, the folder's, or its repository's); two of them are asked about as before
  let byName = false;
  if (guess && !wanted.length && !o.app && !state.app.token) {
    const keys = new Set([state.app.name, basename(resolve(o.cwd ?? ".")), state.git?.github?.split("/")[1]].filter(Boolean).map(nameKey).filter((k) => k.length > 2));
    const same = projects.filter((p) => keys.has(nameKey(p.name)));
    if (same.length === 1) [wanted, byName] = [same, true];
  }
  // on a terminal: the apps as numbered choices, and the number picks one
  if (wanted.length !== 1 && projects.length && !o.json && !o.yes && interactive()) {
    const list = (wanted.length > 1 ? wanted : projects).slice(0, 30);
    header({ app: state.app.name, framework: state.app.framework, account: state.account?.label, plan: planName(state), host: state.host });
    note(wanted.length > 1 ? `More than one app is named "${clean(o.app, 40)}". Which one?` : o.app ? `No app named "${clean(o.app, 40)}". Which one?` : state.app.token ? "This folder's app is not in your account yet. Which app?" : unsetHere ? `GenClass is not in this folder's app yet: ${hint("setup")} to add it. Which app do you want to see?` : "Which app?");
    list.forEach((p, i) => out(`  ${c.gray(String(i + 1).padStart(2))}  ${c.bold(clean(appLabel(p, projects), 34))}${p.last_event ? c.gray(`  last page ${ago(p.last_event, deps.now)}`) : ""}`));
    out();
    const a = await typed(`  ${PROMPT()} ${c.gray("a number ·")} ${c.bold("q")} ${c.gray("stop")}  `);
    const i = a !== null && /^\d+$/.test(a.trim()) ? Number(a.trim()) - 1 : -1;
    if (list[i]) return { state, creds, target: list[i] };
    out();
    return { code: 2 };
  }
  if (wanted.length !== 1) {
    if (o.json) out(JSON.stringify({ ok: false, error: projects.length ? "which app" : "no app yet", apps: projects.map((p) => p.name) }));
    else {
      header({ app: state.app.name, framework: state.app.framework, account: state.account?.label, plan: planName(state), host: state.host });
      if (!projects.length) note("No app in your account yet. Run npx genclass in your web app's folder: it adds GenClass and gives the app its dashboard.");
      else {
        note(wanted.length > 1 ? `More than one app is named "${clean(o.app, 40)}". Name it by its id:` : o.app ? `No app named "${clean(o.app, 40)}" in your account. Your apps:` : state.app.token ? "This folder's app is not in your account yet (genclass puts it there). Your apps:" : "Which app? Run this in the app's folder, or name one:");
        for (const p of (wanted.length > 1 ? wanted : projects).slice(0, 30)) out(`    ${c.cyan(`npx genclass ${name} --app ${appArg(p, projects)}`)}${p.last_event ? c.gray(`  last page ${ago(p.last_event, deps.now)}`) : ""}`);
      }
      out();
    }
    return { code: projects.length ? 2 : 1 };
  }
  return { state, creds, target: wanted[0], byName };
}

/**
 * One view of one app (the dashboard, and views.mjs: analytics, problems, events). Finds which app is meant, reads
 * its numbers, and hands them to `view.show(app, state, target)`; with --json prints `view.json(...)` instead.
 * Everything that can go wrong on the way is said the same for every view: signed out, which app, an older
 * sign-in, a server without the route. Exit code 0, 1 when the numbers could not be read, 2 when no app is named.
 * @param {{ name: string, show: Function, json?: Function }} view
 */
export async function appView(o = {}, deps = {}, view) {
  const range = ["24h", "7d", "30d", "90d", "180d", "1y"].includes(o.range) ? o.range : "7d";
  const picked = await pickApp(o, deps, view.name);
  if ("code" in picked) return picked.code;
  let { state } = picked;
  const { creds, target } = picked;
  // an app past the apps its plan covers opens its plan page first, as its page on genclass.dev does. An app the
  // account's plan covers (Free's within Free's apps too) goes on; one past what a paying account's plan covers has
  // said so (a bigger plan), and its numbers are not the plan's
  if (!o.json && interactive()) {
    const p = await planNow({ cwd: o.cwd, yes: o.yes, noBrowser: o.noBrowser }, deps, target.id);
    if (p === "locked") {
      out();
      return 1;
    }
    if (p === "open") {
      out();
      note(`${clean(target.name, 40)} needs its plan first. Run this again once it is chosen.`);
      out();
      return 1;
    }
    if (p === "chosen") state = await readState({ cwd: o.cwd }, deps);
  }
  if (o.open && target.dashboard_url) openBrowser(target.dashboard_url, o);
  let app = await fetchApp(creds, target.id, range, deps);
  if (!app.ok && app.reauth && !o.json && interactive()) {
    // signed in before the command could show dashboards: one more approval in the browser, then it is shown
    header({ app: target.name, framework: state.app.framework, account: state.account?.label, plan: planName(state, target.token), host: state.host });
    note("This sign-in is from before the command could show dashboards, so it was not approved for that. Signing in once more fixes it.");
    const a = await typed(`  ${c.bold("Enter")} ${c.gray("to sign in again ·")} ${c.bold("q")} ${c.gray("stop")} `);
    if (a === null || /^q/i.test(a)) return 1;
    if ((await signIn(o)) !== "done") return 1;
    const again = readCredentialsFor().creds;
    state = await readState({ cwd: o.cwd }, deps);
    app = await fetchApp(again, target.id, range, deps);
  }
  // the genclass command is Pro's: an account without it is told where Pro starts, as every command says it
  if (!app.ok && app.needsPro) {
    if (!o.json) header({ app: target.name, framework: state.app.framework, account: state.account?.label, plan: planName(state, target.token), host: state.host });
    return (await import("./session.mjs")).refused(app, { what: "The dashboard", command: view.name, json: o.json });
  }
  if (!app.ok) {
    if (o.json) out(JSON.stringify({ ok: false, error: app.reauth ? "sign in again" : app.reason, run: app.reauth ? "npx genclass login" : null, dashboard_url: target.dashboard_url }));
    else {
      header({ app: target.name, framework: state.app.framework, account: state.account?.label, plan: planName(state, target.token), host: state.host });
      if (app.reauth) warn(`This sign-in is from before the command could show dashboards. Run ${c.cyan("npx genclass login")} once, then ${c.cyan(`npx genclass ${view.name}`)}.`);
      else if (app.missing) note("This genclass.dev cannot show a dashboard in the terminal yet.");
      else bad(`Could not read the dashboard: ${clean(app.reason, 200)}`);
      if (target.dashboard_url) linkLine("In the browser", target.dashboard_url);
      else out(`  ${c.gray("Your apps")}  ${c.cyan(hostUrl("/account"))}`);
      out();
    }
    return 1;
  }
  // the plan that this view needs: the problem lists' (a plan without them), or the fix prompts' for genclass fix (Free
  // since 2026-11-30: the problems, never how to fix them)
  const needs = app.problemsPlan && PRO_VIEWS[view.name] ? app.problemsPlan : app.promptsPlan && PROMPT_VIEWS.has(view.name) ? app.promptsPlan : null;
  if (o.json) {
    if (needs) {
      out(JSON.stringify({ ok: false, locked: true, error: PRO_VIEWS[view.name](lockPlan(needs)), plan: needs.plan, trial_days: needs.trialDays, upgrade_url: needs.upgradeUrl, run: "npx genclass upgrade" }, null, 2));
      return 0;
    }
    out(JSON.stringify((view.json ?? ((a, st, t) => ({ ok: true, app: t.name, ...a })))(app, state, target), null, 2));
    return 0;
  }
  // a plan without what this view shows (the server left it out): said, with the plan the server names and the way to it
  if (needs) {
    header({ app: target.name, framework: state.app.token === target.token ? state.app.framework : null, account: state.account?.label, plan: planName(state, target.token), host: state.host });
    proBox(PRO_VIEWS[view.name](lockPlan(needs)), needs);
    out();
    return 0;
  }
  // a view whose output is meant to be piped or pasted (the report) has no card over it
  if (!view.plain) header({ app: target.name, framework: state.app.token === target.token ? state.app.framework : null, account: state.account?.label, plan: planName(state, target.token), host: state.host });
  const code = await view.show(app, state, target, readCredentialsFor().creds ?? creds);
  return typeof code === "number" ? code : 0;
}
