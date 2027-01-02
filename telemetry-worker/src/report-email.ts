// The GenClass report as an email (src/report.ts builds it): a subject, an HTML body and a plain-text body. And the short
// email for a first or a round number (goodEmail; src/milestones.ts has its words).
//
// Invariants:
// - Pure: the same report gives the same email. Everything from outside (app and page names, the model's words,
//   design sites, pull request names) goes through esc() and is a line of text; links are https and built in
//   src/report.ts or here from the report's own origin.
// - Summary first (the owner, 2026-11-15): a headline, a few short sentences (what happened, what to do first) and at
//   most one button; the details follow below a rule. The model's summary leads only once an app has measured data;
//   before that the lead is written here from the report's own items. A critical problem comes first of all: it is the
//   headline and the subject's first words, whatever went well.
// - "To fix" next to "Going well" (the owner, 2026-12-23), once an app has sent data: at most three problems, by title
//   only, on the wider side, and at most two good things on the other. Never padded: an empty side says so in one line.
//   The good side, the traffic that opens the lead and the goal in the subject are src/wins.ts's words as they are; no
//   number of visits is worked out here. What stands there is not said again below (the counts under the lead, a visit
//   total under Visitors). Without good news to read (the recorded demo, an older report) the email is what it was.
// - Looks like genclass.dev: black and green, square corners (no border-radius anywhere), 1px rules between sections
//   instead of cards, no pills, dots or emoji. Light colours are inline; the dark ones come from one <style> block
//   (prefers-color-scheme, and Outlook.com's data-ogsc/data-ogsb) for the clients that read it.
// - Email-safe HTML: tables, inline styles, system fonts only, no script, one image (the mark, from genclass.dev), the
//   main button a table cell and the column a fixed 600 px table in Outlook.
// - Short to read: a prompt is a link to its signed page (/account/report/prompt), never a block of text, and the same
//   setup step on several apps is one row. Only without a signed link (no INTEGRATIONS_KEY, or past the 60 links a
//   report signs) is a prompt printed, and then only a short one; the plain-text body always has them all.
// - The details and their order, under the lead and its two lists: Free's half, what needs fixing (critical, then
//   important), setup when an app is not connected, the apps' numbers, code changes, visitors, security, setup
//   otherwise, worth a look, the cosmetic issues as one line with their names and counts (never counted in the subject,
//   the headline or a section), suggestions, website design, then one quiet line for the sections with nothing new, and
//   how to change or stop these emails. Every
//   section is about the account's own sites: while GenClass has measured none of them and has no genclass suggest
//   answer, the lead names the apps that send nothing yet and the details hold no generic ideas.
// - A setup reminder (nothing measured, src/report.ts setupOnly) has a layout of its own: the step as its subject, one
//   button, the steps, an example of a report that says it is one, and that it stops. No date and no schedule.
// - An app on Free is counted, not listed: its problems' count shows with Pro's box, never its pages or prompts.

import { esc } from "./escape.js";
import { byImpact, impactOf } from "./impact.js";
import type { Moment } from "./milestones.js";
import { DESIGN_CHECKS, EVERY_WORDS, isCosmetic, KINDS, measuredApps, PRIORITY_WORDS, setupOnly, showcasePrompt, words, type AppReport, type Every, type Item, type Mailed, type Priority, type Report } from "./report.js";
import { line } from "./suggest.js";
import { countWords, MAX_ITEMS, WIN_KINDS, type GoodItem, type WinKind } from "./wins.js";

/** Light colours (inline) and their dark twins (the <style> block): the dashboard's light theme and genclass.dev. */
// genclass.dev's palette (the 2026-11-24 redesign: warm paper, soft ink, sage green; "dev mode" at night), with the
// site's ink as the button, green for what GenClass fixed, coral and amber for what needs a look
const C = { bg: "#faf8f4", ink: "#15171f", ink2: "#4a4e5c", ink3: "#656a79", rule: "#e6e2d9", code: "#f2efe8", green: "#0a6a49", onGreen: "#ffffff", greenBg: "#eef2ef", red: "#c03e28", amber: "#8a5a00", grey: "#656a79", btn: "#15171f", onBtn: "#ffffff" };
const D = { bg: "#0c0e12", ink: "#e9ebf1", ink2: "#aeb4c2", ink3: "#858c9c", rule: "#232832", code: "#13161c", green: "#3ddc97", onGreen: "#0c0e12", greenBg: "#10241b", red: "#ff8a70", amber: "#f2c879", grey: "#858c9c", btn: "#e9ebf1", onBtn: "#0c0e12" };
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const MONO = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";
const P_COLOUR: Record<Priority, string> = { 0: C.red, 1: C.amber, 2: C.grey };
const P_LABEL: Record<Priority, string> = { 0: "P0 critical", 1: "P1 important", 2: "P2 worth a look" };
const ADJ: Record<Every, string> = { hourly: "hourly", daily: "daily", weekly: "weekly", monthly: "monthly", off: "" };
/** A prompt printed in the HTML when it has no link: longer ones are left to the plain-text body. */
const INLINE_PROMPT_MAX = 700;

const fmt = (x: number): string => Math.round(x).toLocaleString("en-US");
const plural = (k: number, one: string, many: string): string => `${fmt(k)} ${Math.round(k) === 1 ? one : many}`;
const day = (iso: string): string => new Date(iso).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const clock = (iso: string): string => `${iso.slice(11, 16)} UTC`;
/** "+40%" / "-12%" / "new" against the period before; "" when both are 0. */
function delta(now: number, before: number): string {
  if (!now && !before) return "";
  if (!before) return "new";
  const d = Math.round(((now - before) / before) * 100);
  return d === 0 ? "same" : `${d > 0 ? "+" : ""}${d}%`;
}
/** "a", "a and b", "a, b and c". */
const andList = (xs: string[]): string => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
/** "the last 24 hours" -> "24 hours", for "the 24 hours before". */
const span = (period: string): string => period.replace(/^the (last )?/, "");

const counts = (items: Item[]): Record<Priority, number> => {
  const c: Record<Priority, number> = { 0: 0, 1: 0, 2: 0 };
  for (const i of items) c[i.p]++;
  return c;
};
/** What the headline and the counts count: every item but setup steps below critical and the cosmetic ones. */
const counted = (r: Report): Item[] => r.items.filter((i) => (i.section !== "setup" || i.p === 0) && !isCosmetic(i));
const problemItems = (r: Report) => r.items.filter((i) => i.section === "problems" && !isCosmetic(i));
/** The cosmetic issues by name, added up over the apps, the most frequent first. */
function cosmeticOf(r: Report): { name: string; count: number }[] {
  const by = new Map<string, number>();
  for (const i of r.items.filter(isCosmetic)) by.set(i.name ?? i.title, (by.get(i.name ?? i.title) ?? 0) + (i.count ?? 0));
  return [...by].map(([name, count]) => ({ name, count })).sort((x, y) => y.count - x.count);
}
/** "3 cosmetic issues: Layout shifts (812), Stretched images (40), Fonts that failed (3)". "" without any. */
function cosmeticLine(r: Report): string {
  const list = cosmeticOf(r);
  return list.length ? `${plural(list.length, "cosmetic issue", "cosmetic issues")}: ${list.map((x) => `${x.name} (${fmt(x.count)})`).join(", ")}` : "";
}
const COSMETIC_NOTE = "They change how pages look, not what visitors can do.";
/** Nothing needs attention and something cosmetic was found. */
const onlyCosmetic = (r: Report): boolean => !reporting(r).length && !counted(r).some((i) => i.section === "problems") && !hiddenProblems(r) && cosmeticOf(r).length > 0;
const measured = measuredApps;
/** Whether GenClass knows anything about the account's sites: a measured app, or a genclass suggest answer. */
const knowsSites = (r: Report): boolean => measured(r).length > 0 || r.suggestions.length + r.suggestionsHidden + r.designs.length + r.designsHidden > 0;
/** "Harbor site" or "3 apps": what the report is about, by name when there is one. */
const appsName = (r: Report): string => (r.apps.length === 1 ? r.apps[0]!.name : plural(r.apps.length, "app", "apps"));
/** The headline when no app has measured data: the apps by name. */
const notSending = (r: Report): string => (r.apps.length === 1 ? `${r.apps[0]!.name} isn't sending data yet` : `${plural(r.apps.length, "app isn't", "apps aren't")} sending data yet`);
/** "1 critical · 2 worth a look": the counts that are not 0, or "" when all are. */
const countLine = (c: Record<Priority, number>): string => ([0, 1, 2] as Priority[]).filter((k) => c[k]).map((k) => `${fmt(c[k])} ${PRIORITY_WORDS[k].toLowerCase()}`).join(" · ");

/** An item's name with no page and no other recorded name in it: a subject and an alert's headline are read as GenClass's own words. */
const bareTitle = (i: Item): string => i.bare ?? i.title;

// --------------------------------------------------------------------------------------------- to fix, going well

/** The most problems "To fix" names. */
const MAX_FIX = 3;
/** Apps whose traffic stands on top of the two lists, when a report covers several. */
const MAX_LINES = 3;
/** The measured apps whose good news is known. */
const heard = (r: Report): AppReport[] => measured(r).filter((x) => x.good);
/** Whether the email has the two lists: a report about an app that sent data, not an alert, and not without good news to read. */
const twoSided = (r: Report): boolean => r.kind !== "alert" && heard(r).length > 0;

/**
 * What there is to fix, in the report's order: the apps' problems, their request storms (the Security section's) and what
 * keeps GenClass from working there. Not the cosmetic ones, traffic that jumped, account events or an app still to connect.
 */
const toFix = (r: Report): Item[] => r.items.filter((i) => i.appId && !isCosmetic(i) && (i.section === "problems" || i.rule.startsWith("kind:") || i.rule === "setup:stopped" || i.rule === "setup:model"));
/** How many things a row of the list stands for: one, or every error behind "5 more errors in recordings". */
const sized = (i: Item): number => (i.rule === "recorded:more" ? (i.count ?? 1) : 1);
const things = (groups: Item[][]): number => groups.reduce((k, g) => k + (g[0]!.rule === "recorded:more" ? g.reduce((n, i) => n + sized(i), 0) : 1), 0);
/** What an app past the plan's number of apps had: its dashboard is off, and no item of this report names any of it. */
const behindLock = (x: AppReport): number => (x.locked ? x.totals.problems + (x.totals.errors ?? 0) + x.checks.filter((c) => impactOf(c.kind) !== "cosmetic").reduce((k, c) => k + c.count, 0) : 0);
/** Problems this report counts and does not list (a plan's half, past its problems a month, an app past its apps): "nothing to fix" would be wrong. */
const unlisted = (r: Report): number => hiddenProblems(r) + limited(r).reduce((k, x) => k + x.limit!.held, 0) + measured(r).reduce((k, x) => k + behindLock(x), 0);
/** The apps that reported errors of their own (their Sentry SDK's): no item of this report names them, the dashboard does. */
const reporting = (r: Report): AppReport[] => heard(r).filter((x) => (x.totals.errors ?? 0) > 0);
/**
 * The apps nothing arrived from in the period and no item says it of: an app that is quiet for more than three days has
 * its own ("No data since"), and one that stopped after steady traffic is critical.
 */
const quiet = (r: Report): AppReport[] => measured(r).filter((x) => x.silent && !r.items.some((i) => i.appId === x.id && (i.rule === "silent" || i.rule === "setup:stopped")));
/** "Nothing arrived from Shop"; "" when every app sent something. */
const quietText = (r: Report): string => {
  const q = quiet(r);
  return !q.length ? "" : `Nothing arrived from ${q.length > 2 ? `${q.length} of your ${r.apps.length} apps` : andList(q.map((x) => x.name))}`;
};
/** What "To fix" says under its items, or in place of them. */
function restToFix(r: Report): string[] {
  const listed = toFix(r).length > 0;
  const held = !listed && unlisted(r) ? `${plural(unlisted(r), "problem is", "problems are")} counted, not listed.` : "";
  const said = [held, errorsText(r), quietText(r) && `${quietText(r)} in ${measured(r)[0]!.period}.`].filter(Boolean);
  return said.length || listed ? said : ["Nothing to fix."];
}
/** "50 errors from Billing API, on the dashboard."; "" when no app reported any. */
function errorsText(r: Report): string {
  const from = reporting(r);
  return !from.length ? "" : `${plural(from.reduce((k, x) => k + x.totals.errors!, 0), "error", "errors")} from ${r.apps.length > 1 ? andList(from.map((x) => x.name)) : "your app"}, on the dashboard.`;
}

/**
 * The good things the email shows: at most MAX_ITEMS over all apps, in turn from each, so that one app does not take both
 * while another has news; in a turn, what a visit reached (a purchase first) before where visits came from.
 */
export function goodPicks(r: Report): { app: AppReport; item: GoodItem }[] {
  if (!twoSided(r)) return [];
  const rank = (i: GoodItem): number => (WIN_KINDS.includes(i.key as WinKind) ? WIN_KINDS.indexOf(i.key as WinKind) : WIN_KINDS.length);
  const turn = (k: number) => heard(r).flatMap((app) => (app.good!.items[k] ? [{ app, item: app.good!.items[k]! }] : [])).sort((x, y) => rank(x.item) - rank(y.item));
  return Array.from({ length: MAX_ITEMS }, (_, k) => turn(k)).flat().slice(0, MAX_ITEMS);
}
/** The apps whose traffic is said on top: the one app's opens the lead, several stand over the two lists. */
const onTop = (r: Report): AppReport[] => (twoSided(r) ? heard(r).filter((x) => x.good!.line).slice(0, MAX_LINES) : []);
/** "412 visits, up 38%. " to open the lead of a report about one app; "" when visits are not counted. */
const trafficText = (r: Report): string => (r.apps.length === 1 && onTop(r)[0] ? `${onTop(r)[0]!.good!.line}. ` : "");
/** One thing to do next, when every app is small. */
const nextOf = (r: Report): AppReport | null => (heard(r).every((x) => x.good!.next) ? heard(r)[0]! : null);

/** "9 purchases" or "first purchase" for the subject: the first goal shown (a purchase, a sign-up or a form), with its app when there are several. */
function goalOf(r: Report): string {
  const g = goodPicks(r).find((x) => x.item.key === "purchase" || x.item.key === "signup" || x.item.key === "form");
  // up to its first comma, which is not the one inside 1,234
  return g ? `${g.item.title.split(", ")[0]!.replace(/^Your first /, "first ")}${r.apps.length > 1 ? ` on ${g.app.name}` : ""}` : "";
}

/** "just now", "5 minutes ago", "3 hours ago", "2 days ago" at the time of the report; "" for no time. */
function ago(iso: string, at: string): string {
  const min = Math.floor((Date.parse(at) - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(min)) return "";
  if (min < 1) return "just now";
  return `${min < 60 ? plural(min, "minute", "minutes") : min < 48 * 60 ? plural(Math.floor(min / 60), "hour", "hours") : plural(Math.floor(min / 1440), "day", "days")} ago`;
}
/** "Latest: a new visitor from ChatGPT, in Canada, 2 hours ago." */
function latestText(r: Report, i: GoodItem): string {
  if (!i.latest) return "";
  const t = ago(i.latest.at, r.generated);
  return `Latest: ${i.latest.who}${t ? `, ${t}` : ""}.`;
}

/** The subject line. Pure. */
export function subjectOf(r: Report): string {
  const test = r.kind === "test" ? "[Test] " : "";
  const p0 = r.items.filter((i) => i.p === 0);
  if (r.kind === "alert" && p0[0]) return `${test}[P0] ${p0[0].app}: ${bareTitle(p0[0])}${p0.length > 1 ? ` (+${p0.length - 1} more)` : ""}`.slice(0, 200);
  if (isReminder(r)) return `${test}${reminderOf(r).subject}`.slice(0, 200);
  const c = counts(counted(r));
  const adj = ADJ[r.every] || "daily";
  if (!r.apps.length) return `${test}GenClass ${adj} report: add your first app`;
  const name = r.apps.length === 1 ? r.apps[0]!.name : `${r.apps.length} apps`;
  const lead = `${test}GenClass ${adj} report, ${name}`;
  const say = (...xs: string[]): string => `${lead}: ${xs.filter(Boolean).join(", ")}`.slice(0, 200);
  if (c[0] || (c[1] && measured(r).length)) return say(c[0] ? `${c[0]} critical` : "", c[1] ? `${c[1]} important` : "", goalOf(r));
  if (!measured(r).length) return `${lead}: finish setting up`;
  // one app is named before the colon
  return say(goalOf(r), smallOf(r) ? smallOf(r).toLowerCase() : r.apps.length === 1 ? "nothing arrived" : quietText(r).replace(/^N/, "n"));
}

const hiddenProblems = (r: Report): number => r.problemsHidden.reduce((n, x) => n + x.counts[0] + x.counts[1] + x.counts[2], 0);
/** The apps past their plan's problems a month (Free: 5,000): the problems held since, counted and not listed. */
const limited = (r: Report): AppReport[] => r.apps.filter((x) => !x.demo && x.limit && x.limit.held > 0);
const heldLine = (x: AppReport): string => `${x.plan ?? "Free"} lists up to ${fmt(x.limit!.limit)} problems a month. ${plural(x.limit!.held, "more problem", "more problems")} on ${x.name} since ${day(`${x.limit!.from}T00:00:00.000Z`)} ${x.limit!.held === 1 ? "is" : "are"} counted, not listed`;
/** What Free's half of this report leaves out, as short phrases (empty when nothing is left out). */
function leftOut(r: Report): string[] {
  const hp = hiddenProblems(r);
  return [
    r.items.some((i) => i.fixLocked) ? "how to fix each problem with a prompt for your coding agent" : "",
    hp ? `${plural(hp, "more problem", "more problems")} with ${hp === 1 ? "its" : "their"} pages and fix prompts` : "",
    limited(r).length ? `every problem past ${limited(r)[0]!.plan ?? "Free"}'s ${fmt(limited(r)[0]!.limit!.limit)} a month` : "",
    r.actionsHidden ? `${plural(r.actionsHidden, "next step", "next steps")} from the summary, each with a prompt` : "",
    r.suggestionsHidden ? plural(r.suggestionsHidden, "more suggestion", "more suggestions") : "",
    r.designsHidden ? plural(r.designsHidden, "more website design", "more website designs") : "",
    r.apps.some((x) => x.visitorsLimited && x.visitors) ? "where your visitors come from and what they read" : "",
  ].filter(Boolean);
}
/** "1 critical, 2 important" for counts by priority. */
const byP = (c: Record<Priority, number>): string => ([0, 1, 2] as Priority[]).filter((k) => c[k]).map((k) => `${fmt(c[k])} ${PRIORITY_WORDS[k].toLowerCase()}`).join(", ");

// --------------------------------------------------------------------------------------------- the lead

/** The headline when there is no model summary to lead with. */
function headlineOf(r: Report): string {
  const c = counts(counted(r));
  if (r.kind === "alert") return r.items.length === 1 ? bareTitle(r.items[0]!) : `${fmt(r.items.length)} critical problems`;
  if (c[0]) return `${plural(c[0], "critical problem", "critical problems")}${c[1] ? ` and ${plural(c[1], "important one", "important ones")}` : ""}`;
  if (!r.apps.length) return "Add your first app to GenClass";
  if (!measured(r).length) return notSending(r);
  if (c[1]) return `${plural(c[1], "important thing", "important things")} to look at`;
  return smallOf(r) ? `${smallOf(r)} on ${appsName(r)}` : quietText(r);
}
/**
 * What the subject and the headline say when nothing is critical or important. "All clear" does not stand over a list of
 * things to fix, nor over problems this plan counts and does not list, nor over errors the app reported itself, nor over
 * an app that sent nothing ("": quietText says it).
 */
function smallOf(r: Report): string {
  const fix = twoSided(r) ? things(grouped(toFix(r))) : 0;
  const found = fix ? `${plural(fix, "thing", "things")} to fix` : unlisted(r) ? "Problems found" : reporting(r).length ? "Errors found" : "";
  return found || (quiet(r).length ? "" : onlyCosmetic(r) ? "Only cosmetic issues" : "All clear");
}

/** A setup step, or the check that GenClass still reaches the live site ("silent"): its prompt is a setup prompt. */
const setupLike = (i: Item): boolean => i.section === "setup" || i.rule === "silent";
/** The listed items whose fix prompt the app's plan leaves out, and the line that says so (none: ""). */
function fixLockedLine(r: Report, listed: Item[]): string {
  const lost = listed.filter((i) => i.fixLocked);
  if (!lost.length) return "";
  const apps = [...new Set(lost.map((i) => i.app))];
  const which = lost.length === listed.length ? (listed.length === 1 ? "it" : "each of these") : `the problems on ${andList(apps)}`;
  return `How to fix ${which}, with a prompt for your coding agent, comes with ${r.upgrade?.plan ?? "a paid plan"}.`;
}
const firstItem = (r: Report): Item | undefined => r.items.find((i) => i.p <= 1 && i.rule !== "setup:first-app") ?? r.items.find((i) => i.rule === "setup:first-app");
/** An item's main action: its signed prompt, else its link. */
function itemAction(r: Report, i: Item): { href: string; label: string; prompt?: boolean } | null {
  const href = i.prompt ? r.promptLinks[i.prompt] : undefined;
  if (href) return { href, label: setupLike(i) ? "Copy the setup prompt" : "Copy the fix prompt", prompt: true };
  return i.link ? { href: i.link.href, label: i.link.label } : null;
}

/**
 * What happened, in a sentence or two, from the measured apps' numbers. Where every app's visits stand on top (onTop), the
 * page loads are left to the table: one number for the traffic. Nothing "broke" only when nothing is there to fix.
 */
function numbersText(r: Report): string {
  const m = measured(r);
  const tot = (f: (x: AppReport) => number) => m.reduce((s, x) => s + f(x), 0);
  const loads = tot((x) => x.totals.loads), before = tot((x) => x.totals.prevLoads);
  const problems = tot((x) => x.totals.problems), checks = tot((x) => x.totals.checks);
  const period = m[0]!.period;
  const d = before ? Math.round(((loads - before) / before) * 100) : 0;
  const vs = !before ? "" : d > 0 ? `, ${d}% more than the ${span(period)} before` : d < 0 ? `, ${-d}% fewer than the ${span(period)} before` : `, as many as the ${span(period)} before`;
  const who = m.length === 1 ? m[0]!.name : `Your ${m.length} apps`;
  // JavaScript errors and dead clicks: in no total, so said on their own
  const inRecordings = r.items.filter((i) => i.rule.startsWith("recorded:") && !isCosmetic(i)).reduce((k, i) => k + sized(i), 0);
  // how many of the checks only say how a page looks
  const cosm = m.reduce((s, x) => s + x.checks.filter((c) => impactOf(c.kind) === "cosmetic").reduce((k, c) => k + c.count, 0), 0);
  const ofThem = !cosm ? "" : cosm >= checks ? (checks === 1 ? ", a cosmetic one" : ", all of them cosmetic") : `, ${fmt(cosm)} of them cosmetic`;
  const visits = twoSided(r) && m.every((x) => onTop(r).includes(x));
  const when = visits ? ` in ${period}` : "";
  const found = problems && checks ? `GenClass found ${plural(problems, "problem", "problems")}${when}, and its measured checks fired ${plural(checks, "time", "times")}${ofThem}.` : problems ? `GenClass found ${plural(problems, "problem", "problems")}${when}.` : checks ? `GenClass's measured checks fired ${plural(checks, "time", "times")}${when}${ofThem}.` : toFix(r).length || reporting(r).length || unlisted(r) || quiet(r).length ? "" : `Nothing broke${when}.`;
  return [visits ? "" : `${who} had ${plural(loads, "page load", "page loads")} in ${period}${vs}.`, found, inRecordings ? `Recordings show ${found ? plural(inRecordings, "more problem", "more problems") : `${plural(inRecordings, "problem", "problems")}${when}`}.` : ""].filter(Boolean).join(" ");
}

/** What to do first, in a sentence. */
function firstText(r: Report, i: Item | undefined): string {
  if (i) return `First: ${i.title}${r.apps.length > 1 && i.appId && !i.title.includes(i.app) ? ` (${i.app})` : ""}.`;
  const p2 = problemItems(r).filter((x) => x.p === 2).length;
  // the list under the lead names them
  if (reporting(r).length || unlisted(r)) return "";
  return p2 ? `Nothing critical or important.${twoSided(r) ? "" : ` ${plural(p2, "problem is", "problems are")} worth a look below.`}` : onlyCosmetic(r) ? `Everything found is cosmetic. ${COSMETIC_NOTE}` : "";
}

interface Lead {
  headline: string;
  text: string;
  /** The model's next steps (Pro), in order. */
  steps: { title: string; why: string | null; prompt: string | null }[];
  /** The one button under the lead, or null; `prompt` when it opens a prompt the text part prints in full. */
  button: { href: string; label: string; prompt?: boolean } | null;
  /** A single alert's pages and its quiet second link: the lead is then the whole email. */
  pages: string[];
  link: { href: string; label: string } | null;
  /** The text is the model's. */
  model: boolean;
}

/** The headline, the traffic, the summary and the first thing to do. Pure. */
function leadOf(r: Report): Lead {
  const top = firstItem(r);
  const button = top ? itemAction(r, top) : null;
  if (r.kind === "alert") {
    const i = r.items[0];
    const one = r.items.length === 1;
    const text = !i ? "" : one ? `${i.app}: ${i.detail}` : `GenClass saw ${andList(r.items.slice(0, 3).map((x) => `${x.title} (${x.app})`))}${r.items.length > 3 ? ` and ${plural(r.items.length - 3, "more", "more")}` : ""}.`;
    const link = one && i?.link && i.link.href !== button?.href ? i.link : null;
    return { headline: headlineOf(r), text, steps: [], button, model: false, pages: one && i ? i.pages : [], link };
  }
  const none = { pages: [], link: null };
  if (!r.apps.length) return { headline: headlineOf(r), text: "Your GenClass account has no app yet. Add one and GenClass watches it for you: what breaks for your visitors and on which pages.", steps: [], button, model: false, ...none };
  if (!measured(r).length) {
    const one = r.apps.length === 1;
    const names = andList(r.apps.map((x) => x.name));
    const wait = r.items.find((i) => i.rule === "setup:no-data");
    const act = wait ? itemAction(r, wait) : button;
    return {
      headline: headlineOf(r),
      text: `GenClass hasn't had a page load from ${names} yet. Paste the setup prompt into your coding agent, or run npx genclass in ${one ? "the app's" : "each app's"} folder. Once ${one ? `${r.apps[0]!.name} sends its` : "they send their"} first page load, this email shows what breaks there and on which pages.`,
      steps: [],
      // several apps: the button is the first one's, by name (each app's own link is in the setup section)
      button: act && wait && !one ? { ...act, label: `${act.label} for ${wait.app}` } : act,
      model: false,
      ...none,
    };
  }
  const s = r.summary;
  if (s) return { headline: s.headline, text: trafficText(r) + s.text, steps: s.actions, button: s.actions.length || r.actionsHidden ? null : button, model: true, ...none };
  return { headline: headlineOf(r), text: (trafficText(r) + [numbersText(r), firstText(r, top)].filter(Boolean).join(" ")).trim(), steps: [], button, model: false, ...none };
}

// --------------------------------------------------------------------------------------------- html pieces

const GAP = "&nbsp;&nbsp;&nbsp;&nbsp;";
const a = (href: string, text: string, style = ""): string => `<a class="gc-a" href="${esc(href)}" style="color:${C.green};text-decoration:none;font-weight:600;${style}">${esc(text)}</a>`;
/** A quiet link (the footer). */
const qa = (href: string, text: string): string => `<a class="gc-i3" href="${esc(href)}" style="color:${C.ink3};text-decoration:underline">${esc(text)}</a>`;
const p = (html: string, style = ""): string => `<p class="gc-i2" style="margin:0;font-size:14px;line-height:21px;color:${C.ink2};${style}">${html}</p>`;
const note = (html: string, style = ""): string => `<p class="gc-i3" style="margin:10px 0 0;font-size:13px;line-height:19px;color:${C.ink3};${style}">${html}</p>`;
const strong = (t: string): string => `<strong class="gc-i1" style="color:${C.ink};font-weight:600">${esc(t)}</strong>`;
const code = (t: string): string => `<code class="gc-code" style="font-family:${MONO};font-size:13px;background:${C.code};color:${C.ink};padding:1px 4px">${esc(t)}</code>`;
const title = (t: string): string => `<p class="gc-i1" style="margin:0;font-size:15px;line-height:22px;font-weight:600;color:${C.ink}">${esc(t)}</p>`;
/** Links on one line under an item. */
const links = (xs: string[]): string => (xs.length ? `<p style="margin:10px 0 0;font-size:14px;line-height:21px">${xs.join(GAP)}</p>` : "");
const TABLE = `role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"`;

/** The one filled button: a table cell, so Outlook draws it too. */
const button = (href: string, text: string): string =>
  `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 0"><tr><td class="gc-btn" bgcolor="${C.btn}" style="background:${C.btn}"><a class="gc-btn-a" href="${esc(href)}" style="display:inline-block;padding:11px 18px;font-size:15px;line-height:20px;font-weight:600;color:${C.onBtn};text-decoration:none">${esc(text)}</a></td></tr></table>`;

/** A section of the details: a rule, a title (a quiet note on the right), the body. */
function section(name: string, body: string, meta = ""): string {
  if (!body) return "";
  return `<table ${TABLE}><tr><td style="height:36px;line-height:36px;font-size:0">&nbsp;</td></tr><tr><td class="gc-rule" style="border-top:1px solid ${C.rule};padding:18px 0 0">
<table ${TABLE}><tr><td style="vertical-align:baseline"><h2 class="gc-i1" style="margin:0;font-size:17px;line-height:24px;font-weight:700;color:${C.ink}">${esc(name)}</h2></td>${meta ? `<td class="gc-i3" style="vertical-align:baseline;text-align:right;font-size:13px;line-height:19px;color:${C.ink3};white-space:nowrap">${esc(meta)}</td>` : ""}</tr></table>${body}</td></tr></table>`;
}

/** Rows inside a section, a rule between them. */
function rows(parts: string[]): string {
  return parts.map((h, k) => `<table ${TABLE}><tr><td class="gc-rule" style="${k ? `border-top:1px solid ${C.rule};` : ""}padding:${k ? 16 : 12}px 0 ${k === parts.length - 1 ? 0 : 16}px">${h}</td></tr></table>`).join("");
}

/** An item's content beside a 3px bar in its priority's colour (a table cell: square, and drawn in every client). */
const barred = (pr: Priority, html: string): string =>
  `<table ${TABLE}><tr><td class="gc-p${pr}" width="3" bgcolor="${P_COLOUR[pr]}" style="width:3px;background:${P_COLOUR[pr]};font-size:0;line-height:0">&nbsp;</td><td style="padding:0 0 0 14px">${html}</td></tr></table>`;

/** "Critical · Shop" under an item's title: its priority in its colour, and where it is when that is not obvious. */
const meta = (r: Report, pr: Priority, where: string): string =>
  `<p style="margin:2px 0 6px;font-size:13px;line-height:19px"><span class="gc-c${pr}" style="color:${P_COLOUR[pr]};font-weight:600">${esc(PRIORITY_WORDS[pr])}</span>${where && (r.apps.length !== 1 || where !== r.apps[0]!.name) ? `<span class="gc-i3" style="color:${C.ink3}"> · ${esc(where)}</span>` : ""}</p>`;

/** A prompt as a link to its signed page; without one, a short prompt printed or a word that the text part has it. */
function promptBits(r: Report, prompt: string, label: string): { link: string; block: string } {
  const href = r.promptLinks[prompt];
  if (href) return { link: a(href, label), block: "" };
  if (prompt.length > INLINE_PROMPT_MAX) return { link: "", block: note("The full prompt is in the plain-text part of this email.") };
  return {
    link: "",
    block: `<div class="gc-code" style="margin:10px 0 0;padding:10px 12px;background:${C.code};border:1px solid ${C.rule};font-family:${MONO};font-size:12px;line-height:18px;color:${C.ink};white-space:pre-wrap;word-break:break-word">${esc(prompt)}</div>${note("Paste it into Claude Code, Codex or Cursor.", "margin-top:6px")}`,
  };
}

/** One line that says something is Pro's, with the upgrade link. */
function lockedLine(r: Report, html: string): string {
  const u = r.upgrade;
  return `<p class="gc-rule gc-i2" style="margin:14px 0 0;padding:10px 12px;border:1px solid ${C.rule};font-size:13px;line-height:20px;color:${C.ink2}">${html}${u ? `${GAP}${a(u.url, `Unlock with ${u.plan}`)}` : ""}</p>`;
}

function itemRow(r: Report, i: Item, actions: boolean): string {
  const pages = i.pages.length ? `<p class="gc-i2" style="margin:6px 0 0;font-family:${MONO};font-size:12px;line-height:18px;color:${C.ink2}">${i.pages.map(esc).join(" &nbsp;·&nbsp; ")}</p>` : "";
  const pr = actions && i.prompt ? promptBits(r, i.prompt, setupLike(i) ? "Copy the setup prompt" : "Copy the fix prompt") : { link: "", block: "" };
  const acts = links([pr.link, i.link ? a(i.link.href, i.link.label) : ""].filter(Boolean)) + pr.block;
  return barred(i.p, `${title(i.title)}${meta(r, i.p, i.app)}${p(esc(i.detail))}${pages}${acts}`);
}

/** The same step on several apps (one rule, one title): one row naming them, a link per app. */
function groupRow(r: Report, g: Item[]): string {
  const first = g[0]!;
  const per = g
    .map((i) => {
      const href = (i.prompt && r.promptLinks[i.prompt]) || i.link?.href;
      return href ? a(href, i.app) : esc(i.app);
    })
    .join(GAP);
  const linked = g.every((i) => i.prompt && r.promptLinks[i.prompt]);
  const what = linked ? (setupLike(first) ? "Copy the setup prompt for" : "Copy the fix prompt for") : first.link ? `${first.link.label}:` : "";
  const missing = !linked && g.some((i) => i.prompt) ? note("The prompts are in the plain-text part of this email.", "margin-top:6px") : "";
  return barred(first.p, `${title(first.title)}${meta(r, first.p, plural(g.length, "app", "apps"))}${p(esc(`On ${andList(g.map((i) => i.app))}. ${first.detail}`))}<p class="gc-i2" style="margin:10px 0 0;font-size:14px;line-height:21px;color:${C.ink2}">${esc(what)}${GAP}${per}</p>${missing}`);
}

/** Items in order, the same rule and title on several apps folded into one group; never one with its own app's evidence. */
function grouped(items: Item[]): Item[][] {
  const out: Item[][] = [];
  const at = new Map<string, Item[]>();
  for (const i of items) {
    const k = `${i.section}\t${i.rule}\t${i.title}\t${i.p}\t${i.seen ? i.appId : ""}`;
    const g = i.appId ? at.get(k) : undefined;
    if (g) g.push(i);
    else {
      const n = [i];
      out.push(n);
      if (i.appId) at.set(k, n);
    }
  }
  return out;
}
const itemRows = (r: Report, items: Item[], actions: boolean): string => rows(grouped(items).map((g) => (g.length > 1 ? groupRow(r, g) : itemRow(r, g[0]!, actions))));

/** The numbered steps (the model's next steps, the suggestions). */
function steps(r: Report, list: { title: string; why: string | null; prompt: string | null }[], label: string): string {
  return rows(
    list.map((s, k) => {
      const pr = s.prompt ? promptBits(r, s.prompt, label) : { link: "", block: "" };
      return `<table ${TABLE}><tr><td class="gc-a" width="24" style="width:24px;vertical-align:top;font-size:15px;line-height:22px;font-weight:700;color:${C.green}">${k + 1}.</td><td style="vertical-align:top">${title(s.title)}${s.why ? p(esc(s.why), "margin-top:2px") : ""}${links(pr.link ? [pr.link] : [])}${pr.block}</td></tr></table>`;
    }),
  );
}

// --------------------------------------------------------------------------------------------- the parts

/** The counts by priority under the lead; none where the two lists follow. */
const leadCounts = (r: Report): string => (r.kind === "alert" || !measured(r).length || twoSided(r) ? "" : countLine(counts(counted(r))));

/** The wider side's share of the 600 px: 58%. */
const LEFT = 348;
/** The small heading of a part of the lead: the two lists, and the steps under them. */
const sideTitle = (name: string): string => `<h2 class="gc-i1" style="margin:0;font-size:15px;line-height:22px;font-weight:700;color:${C.ink}">${esc(name)}</h2>`;
const WHAT_TO_DO = "What to do";
/** One of the two columns: beside the other from 600 px of room, under it with less (inline blocks; two cells in Outlook). */
const column = (name: string, width: number, pad: number, body: string): string =>
  `<div class="gc-col" style="display:inline-block;width:100%;max-width:${width}px;vertical-align:top"><table ${TABLE}><tr><td style="padding:26px ${pad}px 0 0">${sideTitle(name)}${body}</td></tr></table></div>`;

/** "To fix" next to "Going well", right under the lead; "" for an alert, before data, and without good news to read. */
function twoLists(r: Report): string {
  if (!twoSided(r)) return "";
  const several = r.apps.length > 1;
  const of = (names: string) => (several ? `<span class="gc-i3" style="color:${C.ink3};font-weight:400"> · ${esc(names)}</span>` : "");
  const plain = (t: string, name: string) => p(`${esc(t)}${of(name)}`, "margin:8px 0 0");
  const all = grouped(toFix(r));
  const left = all.length
    ? all.slice(0, MAX_FIX).map((g) => `<table ${TABLE}><tr><td style="padding:8px 0 0">${barred(g[0]!.p, `<p class="gc-i1" style="margin:0;font-size:14px;line-height:21px;color:${C.ink}">${esc(g[0]!.title)}${of(andList(g.map((i) => i.app)))}</p>`)}</td></tr></table>`).join("") + (all.length > MAX_FIX ? note(`${fmt(things(all.slice(MAX_FIX)))} more below.`, "margin-top:8px") : "") + restToFix(r).map((t) => note(esc(t), "margin-top:8px")).join("")
    : restToFix(r).map((t) => p(esc(t), "margin:8px 0 0")).join("");
  const picks = goodPicks(r), first = heard(r)[0]!, small = nextOf(r);
  const right = picks.map(({ app, item: i }) => {
    const seen = [i.detail, latestText(r, i)].filter(Boolean).map(esc);
    if (i.latest?.rec) seen.push(a(`${app.dashboard}?rec=${encodeURIComponent(i.latest.rec)}#recordings`, "Watch"));
    return `<p class="gc-i1" style="margin:${i === picks[0]!.item ? 8 : 12}px 0 0;font-size:14px;line-height:21px;font-weight:600;color:${C.ink}">${esc(i.title)}${of(app.name)}</p>${seen.length ? note(seen.join(" "), "margin:2px 0 0") : ""}`;
  });
  if (!picks.length) right.push(plain(first.good!.empty, first.name));
  if (small) right.push(note(`${strong("Next:")} ${esc(small.good!.next!)}${of(small.name)}`));
  const lines = several && onTop(r).length ? p(onTop(r).map((x) => `${strong(x.name)} ${esc(x.good!.line!)}`).join(" &nbsp;·&nbsp; "), "margin-top:20px") : "";
  // no space between the two blocks: together they are as wide as the column
  return `${lines}<table ${TABLE}><tr><td style="font-size:0;text-align:left">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0"><tr><td width="${LEFT}" valign="top"><![endif]-->${column("To fix", LEFT, 28, left)}<!--[if mso]></td><td width="${600 - LEFT}" valign="top"><![endif]-->${column("Going well", 600 - LEFT, 0, right.join(""))}<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>`;
}
function leadHtml(r: Report, l: Lead): string {
  const cl = leadCounts(r);
  const hidden = l.model && r.actionsHidden ? lockedLine(r, `${plural(r.actionsHidden, "next step", "next steps")}, each with a prompt for your coding agent, ${r.actionsHidden === 1 ? "comes" : "come"} with ${esc(r.upgrade?.plan ?? "a paid plan")}.`) : "";
  return `<h1 class="gc-i1" style="margin:0;font-size:25px;line-height:32px;font-weight:700;letter-spacing:-0.01em;color:${C.ink}">${esc(l.headline)}</h1>
${l.text ? `<p class="gc-i1" style="margin:12px 0 0;font-size:16px;line-height:25px;color:${C.ink}">${esc(l.text)}</p>` : ""}${l.pages.length ? `<p class="gc-i2" style="margin:8px 0 0;font-family:${MONO};font-size:13px;line-height:19px;color:${C.ink2}">${l.pages.map(esc).join(" &nbsp;·&nbsp; ")}</p>` : ""}${cl ? note(esc(cl), "margin-top:12px;font-size:14px;line-height:21px") : ""}${l.button ? button(l.button.href, l.button.label) : ""}${l.link ? links([a(l.link.href, l.link.label)]) : ""}${twoLists(r)}${l.steps.length ? `<table ${TABLE}><tr><td style="padding:${twoSided(r) ? 26 : 10}px 0 0">${twoSided(r) ? sideTitle(WHAT_TO_DO) : ""}${steps(r, l.steps, "Copy the prompt")}</td></tr></table>` : ""}${hidden}${l.model ? note("Summary written by a model from the numbers below. The priorities are GenClass's own rules.", "margin-top:14px") : ""}`;
}

/** For an account with a Free app: what this report leaves out, the plan that shows it, and the trial. */
function halfBox(r: Report): string {
  const u = r.upgrade;
  if (!u || !r.apps.length) return "";
  const out = leftOut(r);
  // nothing left out (every plan has what Pro had since plans.json version 10): no box
  if (!out.length) return "";
  const what = `${esc(u.plan)} adds ${esc(out.join(", "))}.`;
  return `<table ${TABLE}><tr><td style="height:28px;line-height:28px;font-size:0">&nbsp;</td></tr><tr><td class="gc-box" bgcolor="${C.greenBg}" style="background:${C.greenBg};border:1px solid ${C.green};padding:16px 18px">
${title("Part of this report comes with " + u.plan)}${p(what, "margin-top:4px")}${button(u.url, u.trialDays ? `Start the ${u.trialDays}-day free trial` : `Upgrade to ${u.plan}`)}${note(`${esc(u.price)}${u.trialDays ? `, ${u.trialDays} days free to start` : ""}. Cancel any time.`, "margin-top:8px")}</td></tr></table>`;
}

function needsSection(r: Report): string {
  const now = problemItems(r).filter((i) => i.p <= 1);
  // Free's half: the problems it leaves out, counted per app, never named
  const locked = r.problemsHidden.map((x) => lockedLine(r, `${plural(x.counts[0] + x.counts[1] + x.counts[2], "more problem", "more problems")} on ${strong(x.app)} (${esc(byP(x.counts))}), with ${x.counts[0] + x.counts[1] + x.counts[2] === 1 ? "its" : "their"} pages and fix prompts.`)).join("");
  const held = limited(r).map((x) => lockedLine(r, `${esc(heldLine(x))}: their pages and fix prompts come with ${esc(r.upgrade?.plan ?? "a paid plan")}.`)).join("");
  // a plan without the fix prompts (Free since 2026-11-30): the problems are all here, how to fix them is not
  const fl = fixLockedLine(r, now);
  const fix = fl ? lockedLine(r, esc(fl)) : "";
  if (now.length) return section(now.some((i) => i.p === 0) ? "Fix these first" : "Worth fixing", itemRows(r, now, true) + fix + locked + held, plural(now.length, "item", "items"));
  return locked || held ? section("More problems", locked + held) : "";
}

function appsSection(r: Report): string {
  if (!r.apps.length) return "";
  const hourly = r.every === "hourly";
  const fixed = r.apps.some((x) => !x.demo && x.totals.fixed > 0);
  const border = `border-bottom:1px solid ${C.rule}`;
  const th = (t: string, right = true) => `<th class="gc-i3 gc-rule" style="padding:0 0 8px 8px;font-size:12px;line-height:16px;font-weight:600;color:${C.ink3};text-align:${right ? "right" : "left"};${border};white-space:nowrap">${esc(t)}</th>`;
  const td = (h: string, right = true) => `<td class="gc-i1 gc-rule" style="padding:10px 0 10px 8px;font-size:14px;line-height:20px;color:${C.ink};text-align:${right ? "right" : "left"};${border};vertical-align:top${right ? ";white-space:nowrap" : ""}">${h}</td>`;
  const sub = (t: string) => (t ? `<br><span class="gc-i3" style="font-size:12px;line-height:16px;color:${C.ink3}">${esc(t)}</span>` : "");
  const name = (x: AppReport, status: string) => `<td class="gc-rule" style="padding:10px 0;font-size:14px;line-height:20px;text-align:left;${border};vertical-align:top">${a(x.dashboard, x.name)}${sub(`${x.plan ?? (x.pro ? "Paid" : "Free")} · ${status}`)}</td>`;
  const demo = r.apps.filter((x) => x.demo);
  if (!measured(r).length) {
    // nothing measured yet: the lead names one app; several get a row each with their state
    if (r.apps.length === 1) return "";
    const state = (x: AppReport) => (x.demo ? "sample data until real visits arrive" : x.lastEvent ? `last data ${day(x.lastEvent)}` : "not connected yet");
    return section("Your apps", `<table ${TABLE} style="border-collapse:collapse;margin:6px 0 0">${r.apps.map((x) => `<tr>${name(x, state(x))}</tr>`).join("")}</table>`);
  }
  const dash = `<span class="gc-i3" style="color:${C.ink3}">–</span>`;
  const list = r.apps
    .map((x) => {
      const t = x.totals;
      const status = !x.lastEvent ? "not connected" : x.demo ? "sample data" : `last data ${day(x.lastEvent)}`;
      // the recorded demo's estimate is not this app's numbers: none are printed as if measured
      if (x.demo || !x.lastEvent) return `<tr>${name(x, status)}${td(dash)}${td(dash)}${td(dash)}${fixed ? td(dash) : ""}${hourly ? td(dash) : ""}</tr>`;
      return `<tr>${name(x, status)}${td(`${fmt(t.loads)}${sub(delta(t.loads, t.prevLoads))}`)}${td(`${fmt(t.problems)}${sub(delta(t.problems, t.prevProblems))}`)}${td(`${fmt(t.checks)}${sub(delta(t.checks, t.prevChecks))}`)}${fixed ? td(fmt(t.fixed)) : ""}${hourly ? td(x.lastHour ? `${fmt(x.lastHour.problems + x.lastHour.checks)}${sub(`${fmt(x.lastHour.loads)} loads`)}` : dash) : ""}</tr>`;
    })
    .join("");
  const kinds = r.apps.map(kindsLine).filter(Boolean);
  return section(
    "Your apps",
    `<table ${TABLE} style="border-collapse:collapse;margin:8px 0 0"><tr><th class="gc-i3 gc-rule" style="padding:0 0 8px;font-size:12px;line-height:16px;font-weight:600;color:${C.ink3};text-align:left;${border}">App</th>${th("Page loads")}${th("Problems")}${th("Checks")}${fixed ? th("Fixed") : ""}${hourly ? th("Last hour") : ""}</tr>${list}</table>${kinds.map((l) => p(l, "margin:12px 0 0;font-size:13px;line-height:20px")).join("")}${note(
      `Problems are found by GenClass's model, checks are measured against fixed thresholds. Changes are against the ${esc(span(r.apps[0]?.period ?? "period"))} before.${demo.length ? ` ${esc(andList(demo.map((x) => x.name)))} ${demo.length === 1 ? "shows" : "show"} sample data until real visits arrive.` : ""}`,
    )}`,
  );
}

function kindsLine(x: AppReport): string {
  if (x.demo || !(x.problems ?? x.pro)) return "";
  // the cosmetic checks have their own line
  const parts = byImpact([...x.kinds, ...x.checks], (k) => k.kind, (k) => k.count).filter((k) => impactOf(k.kind) !== "cosmetic").map((k) => `${esc(k.name)} <span class="gc-i3" style="color:${C.ink3}">${fmt(k.count)}</span>`);
  return parts.length ? `${strong(x.name)}${GAP}${parts.join(" &nbsp;·&nbsp; ")}` : "";
}

/** What is said of a pull request with no open finding. What is stored holds the findings and not whether its tests could be checked, so it is no good news either: the check on GitHub says which. */
const noFinding = (pr: { unchecked: number }): string => (pr.unchecked ? `${plural(pr.unchecked, "earlier finding", "earlier findings")} not checked at the last commit` : "no open finding");

function prsSection(r: Report): string {
  const list = r.apps.flatMap((x) => x.prs.map((pr) => ({ x, pr })));
  if (!list.length) return "";
  const word = (t: string, c: string, cls: string) => `<span class="${cls}" style="color:${c};font-weight:600">${esc(t)}</span>`;
  return section(
    "Code changes GenClass reviewed",
    rows(
      list.map(
        ({ x, pr }) =>
          `<p style="margin:0;font-size:14px;line-height:21px">${a(pr.url, `${pr.repo}#${pr.number}`)}${GAP}${pr.flagged ? word(`${plural(pr.flagged, "race flagged", "races flagged")}${pr.fresh ? `, ${fmt(pr.fresh)} new` : ""}`, C.red, "gc-c0") : word(noFinding(pr), C.ink3, "gc-i3")}${pr.closed ? `<span class="gc-i3" style="color:${C.ink3}"> · closed</span>` : ""}</p>${note(`${esc(x.name)} · reviewed ${day(pr.updated)}`, "margin-top:2px")}`,
      ),
    ),
  );
}

function visitorsSection(r: Report): string {
  const withV = r.apps.filter((x) => x.visitors && x.visitors.visits + x.visitors.views > 0);
  if (!withV.length) return "";
  return section(
    "Visitors",
    rows(
      withV.map((x) => {
        const v = x.visitors!;
        const list = (l: { key: string; count: number }[]) => l.map((y) => `${esc(y.key)} <span class="gc-i3" style="color:${C.ink3}">${fmt(y.count)}</span>`).join(" &nbsp;·&nbsp; ");
        // the visits already stand on top, where they are
        const facts = [onTop(r).includes(x) ? "" : (x.good?.line ?? plural(v.visits, "visit", "visits")), plural(v.views, "page view", "page views"), v.seconds !== null ? `${fmt(v.seconds)} s a page` : "", v.rage ? plural(v.rage, "rage click", "rage clicks") : "", v.dead ? plural(v.dead, "dead click", "dead clicks") : ""].filter(Boolean);
        const line = (k: string, l: { key: string; count: number }[]) => (l.length ? `<p class="gc-i2" style="margin:4px 0 0;font-size:13px;line-height:20px;color:${C.ink2}"><span class="gc-i3" style="color:${C.ink3}">${k}</span>${GAP}${list(l)}</p>` : "");
        return `${withV.length > 1 || r.apps.length > 1 ? title(x.name) : ""}<p class="gc-i1" style="margin:0 0 4px;font-size:14px;line-height:21px;color:${C.ink}">${esc(facts.join(" · "))}</p>${line("Top pages", v.pages)}${line("From", v.sources)}${line("Countries", v.countries)}${line("Devices", v.devices)}${x.visitorsLimited ? lockedLine(r, "The pages they read, where they came from, their countries and devices are in the other half.") : ""}`;
      }),
    ),
  );
}

function securitySection(r: Report): string {
  const items = r.items.filter((i) => i.section === "security");
  return items.length ? section("Security", itemRows(r, items, true) + note("GenClass never stores a visitor's IP address: this reads patterns in the counts and your account's sign-ins."), plural(items.length, "item", "items")) : "";
}

/** Setup steps; the first app's step is the lead's own button. */
const setupItems = (r: Report): Item[] => r.items.filter((i) => i.section === "setup" && i.rule !== "setup:first-app");
function setupSection(r: Report): string {
  const items = setupItems(r);
  return items.length ? section("Finish setting up", itemRows(r, items, true), plural(items.length, "step", "steps")) : "";
}

function laterSection(r: Report): string {
  const p2 = problemItems(r).filter((i) => i.p === 2);
  const cosm = cosmeticLine(r) ? p(`${esc(cosmeticLine(r))}.`, `margin-top:${p2.length ? 18 : 10}px`) : "";
  if (p2.length) return section("Worth a look", itemRows(r, p2, false) + cosm, plural(p2.length, "item", "items"));
  return cosm ? section("Cosmetic", cosm + note(COSMETIC_NOTE, "margin-top:4px")) : "";
}

function suggestionsSection(r: Report): string {
  if (!r.suggestions.length && !r.suggestionsHidden) return section("Suggestions for your app", p(`Run ${code("npx genclass suggest")} in your app's folder once. From then on this email starts with what to fix first, a prompt for each.`, "margin-top:8px"));
  const more = r.suggestionsHidden && r.upgrade ? lockedLine(r, `${plural(r.suggestionsHidden, "more suggestion", "more suggestions")}, each with a prompt, ${r.suggestionsHidden === 1 ? "comes" : "come"} with ${esc(r.upgrade.plan)}.`) : "";
  return section("Suggestions for your app", `${steps(r, r.suggestions, "Copy the prompt")}${more}${note("From your last genclass suggest: measured checks ordered by a model, and the model's own ideas.")}`, plural(r.suggestions.length, "idea", "ideas"));
}

const h3 = (t: string): string => `<p class="gc-i1" style="margin:20px 0 0;font-size:14px;line-height:20px;font-weight:700;color:${C.ink}">${esc(t)}</p>`;

function designSection(r: Report): string {
  const out: string[] = [];
  const all = r.apps.flatMap((x) => (x.pro ? x.checks.filter((c) => DESIGN_CHECKS.has(c.kind)).map((c) => ({ x, c })) : []));
  // the cosmetic ones are named once, in their own line
  const design = all.filter(({ c }) => impactOf(c.kind) !== "cosmetic");
  if (design.length) {
    out.push(p(`Measured on your visitors' screens: ${design.map(({ x, c }) => `${esc(c.name)} ${fmt(c.count)}${r.apps.length > 1 ? ` (${esc(x.name)})` : ""}`).join(" · ")}.${design.some(({ c }) => c.kind === "text-invisible") ? " Invisible text means a contrast under 1.5:1; aim for 4.5:1 for body text." : ""}`, "margin-top:8px"));
  } else if (!all.length && r.apps.some((x) => x.pro && !x.demo && x.totals.loads > 0)) {
    out.push(p("No contrast, layout or font problems measured on your visitors' screens.", "margin-top:8px"));
  }
  if (r.designs.length) {
    out.push(h3("Picked for your company"));
    out.push(
      rows(
        r.designs.map((d) => {
          const pr = promptBits(r, d.prompt, "Copy the redesign prompt");
          return `${title(d.title)}${note(`Inspired by ${a(d.inspired_by, d.inspired_by.replace(/^https:\/\/(www\.)?/, "").replace(/\/$/, ""))}`, "margin:0 0 4px")}${d.why ? p(esc(d.why)) : ""}${links(pr.link ? [pr.link] : [])}${pr.block}`;
        }),
      ),
    );
  } else if (r.designsHidden && r.upgrade) {
    out.push(p(`${plural(r.designsHidden, "design", "designs")} picked for your company, each with a full redesign prompt, ${r.designsHidden === 1 ? "comes" : "come"} with ${esc(r.upgrade.plan)}.`, "margin-top:12px"));
  } else {
    out.push(p(`For designs picked for your company, run ${code("npx genclass suggest")} once: it reads what your site is about and finds the best sites in your field.`, "margin-top:12px"));
  }
  if (r.designs.length && r.designsHidden) out.push(lockedLine(r, `${plural(r.designsHidden, "more design", "more designs")} picked for your company, each with a redesign prompt, ${r.designsHidden === 1 ? "comes" : "come"} with ${esc(r.upgrade?.plan ?? "a paid plan")}.`));
  const name = r.apps[0]?.name ?? "my app";
  out.push(h3("Sites to learn from"));
  out.push(
    rows(
      r.showcase.map((s) => {
        const link = r.promptLinks[showcasePrompt(s, name)];
        return `<p style="margin:0;font-size:15px;line-height:22px">${a(s.site, s.name)}${s.three ? `<span class="gc-i3" style="color:${C.ink3};font-size:13px"> · 3D</span>` : ""}</p>${p(esc(s.take), "margin-top:2px")}${link ? links([a(link, `Prompt: redesign ${name} this way`)]) : ""}`;
      }),
    ),
  );
  return section("Website design", out.join(""));
}

/** Before GenClass knows the account's sites: how to get ideas for them now. */
function ideasSection(r: Report): string {
  if (!r.apps.length) return "";
  return section("Ideas before the data", p(`Run ${code("npx genclass suggest")} in ${r.apps.length === 1 ? "the app's" : "an app's"} folder: GenClass checks the repository and the live site, then suggests what to fix and website designs from sites in your field.`, "margin-top:8px"));
}

/** One quiet line for the sections that have nothing new. */
function quietLine(r: Report): string {
  const parts = [
    r.items.some((i) => i.section === "security") ? "" : "Security: nothing unusual on your account or apps.",
    !r.apps.length || setupItems(r).length || !measured(r).length ? "" : "Setup: every app is reporting.",
  ].filter(Boolean);
  return parts.length ? `<table ${TABLE}><tr><td style="height:36px;line-height:36px;font-size:0">&nbsp;</td></tr><tr><td class="gc-rule" style="border-top:1px solid ${C.rule};padding:14px 0 0">${note(esc(parts.join(" ")), "margin:0")}</td></tr></table>` : "";
}

/**
 * For an address its mailbox confirmed (Google did not vouch for it): what stopping does, exactly. After a stop nothing
 * goes to it but the question itself, a few times at most, and that has "This wasn't me" (src/report-confirm.ts).
 */
const NOT_YOURS = "You confirmed this address for these emails. Not your account? Stop them: only you can start them again, by confirming this address again.";

function footer(r: Report): string {
  const s = r.links.settings;
  const often = s
    ? (["hourly", "daily", "weekly", "monthly"] as Every[])
        .map((e) => (e === r.every ? `<strong class="gc-i1" style="color:${C.ink};font-weight:600">${esc(EVERY_WORDS[e])}</strong>` : qa(`${s}&every=${e}`, EVERY_WORDS[e])))
        .join(" &nbsp;·&nbsp; ")
    : "";
  const alerts = r.every === "off" || r.alerts === false ? "" : r.kind === "alert" ? "You get alerts like this one when GenClass sees something critical. " : `You also get an email as soon as GenClass sees something critical${heard(r).some((x) => x.good!.counted) ? ", and for a first purchase, sign-up or visit from an AI assistant" : ""}. `;
  return footOf(r.account, r.links.origin, `${often ? `<p style="margin:0 0 8px">How often: ${often}</p>` : ""}<p style="margin:0 0 8px">${alerts}${stopLink(r)}</p>`);
}

/** The end of every email: why it came and how to stop it (`why`), whose it is, and who sent it. */
function footOf(to: Report["account"], origin: string, why: string): string {
  const who = to.verified ? "" : ` ${esc(NOT_YOURS)}`;
  return `<table ${TABLE}><tr><td style="height:40px;line-height:40px;font-size:0">&nbsp;</td></tr><tr><td class="gc-rule gc-i3" style="border-top:1px solid ${C.rule};padding:16px 0 0;font-size:12px;line-height:19px;color:${C.ink3}">
${why}
<p style="margin:0">Sent to ${esc(to.email)} for your GenClass account.${who} Reply to reach a person.<br>GenClass, Inc. · ${qa(`${origin}/privacy`, "Privacy")}</p>
</td></tr></table>`;
}

// --------------------------------------------------------------------------------------------- the setup reminder
//
// A scheduled report with nothing measured in it is not a report, and is not dressed as one: it is a short reminder
// with one thing to do, the steps, an example of what a report holds, and a line that says it stops (src/report.ts
// setupReminderDue sends at most three). Someone who signed up and did not finish decides here whether GenClass is
// worth a minute or is spam. An account Karan writes to gets none (src/founder.ts).

/** What the reminder's layout has a place for; the GitHub App waits for the first report. */
const REMINDER_RULES = new Set(["setup:first-app", "setup:no-data", "setup:github", "account:web"]);
/** The reminder layout: nothing measured, and either no app yet or an app waiting for its first page load. */
function isReminder(r: Report): boolean {
  return r.kind !== "alert" && setupOnly(r) && r.items.every((i) => REMINDER_RULES.has(i.rule)) && (!r.apps.length || r.items.some((i) => i.rule === "setup:no-data"));
}

/** Three problems and two good things in the rules' own words (src/report.ts KINDS and appItems, src/wins.ts goodNews), as an example of a report. */
const EXAMPLE: { p: Priority; title: string; detail: string }[] = [
  { p: 0, title: `${KINDS.duplicate!.name} on a payment page (/checkout)`, detail: "On a page that takes money, this can charge someone twice or lose an order." },
  { p: 0, title: `${KINDS.failing!.name} on /products`, detail: KINDS.failing!.what },
  { p: 1, title: `${KINDS.stale!.name} on /search`, detail: KINDS.stale!.what },
];
const EXAMPLE_GOOD = [countWords({ kind: "purchase", name: null, steps: [] }, 9), "38 visits came from ChatGPT"];
const EXAMPLE_NOTE = "An example, not your data. Your report lists each problem with the pages it happened on and how often, and what went well.";
/** What ends the silence is src/report.ts setupReminderDue: data from an app, or a new app, which starts reminders of its own. */
const REMINDER_STOPS = "This is a setup reminder, not a daily email. GenClass sends it at most three times, then stays quiet until you add or connect an app.";
/** When the first report comes once an app sends data: the account's own schedule (src/report.ts nextSlot). */
const FIRST_REPORT: Record<Every, string> = {
  hourly: "Your first report follows when GenClass has something to tell you.",
  daily: "Your first report follows within a day.",
  weekly: "Your first report follows on Monday.",
  monthly: "Your first report follows on the 1st of the month.",
  off: "What GenClass finds shows on your dashboard.",
};

interface Reminder extends Lead {
  subject: string;
  stepsTitle: string;
  /** Each step's title and its line: `html` for the HTML part, `text` for the plain one. */
  todo: { title: string; html: string; text: string }[];
  /** The apps waiting for their first page load, with their setup prompts (in full in the text part). */
  waiting: Item[];
}

/** What the reminder says. Pure. */
function reminderOf(r: Report): Reminder {
  const npx = (text: boolean): string => (text ? "npx genclass" : code("npx genclass"));
  const then = `Visits on localhost are not sent. The first page load on your live site connects it. ${FIRST_REPORT[r.every] ?? FIRST_REPORT.daily}`;
  const last = { title: "Publish it, then open your site once", html: then, text: then };
  const lead = { steps: [], pages: [], model: false };
  if (!r.apps.length) {
    const add = r.items.find((i) => i.rule === "setup:first-app");
    const step2 = (text: boolean): string => `Run ${npx(text)} in the app's folder, or paste the setup prompt into your coding agent.`;
    return {
      ...lead,
      subject: "Add your first app to GenClass",
      headline: "Add your first app to GenClass",
      text: "Your account is ready and has no app yet. Add one and GenClass watches your live site for you: what breaks for your visitors, and on which pages.",
      button: add?.link ?? { href: r.links.account, label: "Add your first app" },
      link: null,
      stepsTitle: "Three steps",
      todo: [{ title: "Name your app", html: "On genclass.dev, in your account.", text: "On genclass.dev, in your account." }, { title: "Add GenClass to it", html: step2(false), text: step2(true) }, last],
      waiting: [],
    };
  }
  const waiting = r.items.filter((i) => i.rule === "setup:no-data");
  const first = waiting[0]!;
  const one = waiting.length === 1;
  const act = itemAction(r, first);
  const per = (text: boolean): string =>
    one
      ? ""
      : text
        ? " Each app has its own prompt, below."
        : ` Each app has its own: ${waiting.map((i) => { const href = (i.prompt && r.promptLinks[i.prompt]) || i.link?.href; return href ? a(href, i.app) : esc(i.app); }).join(GAP)}`;
  const step1 = (text: boolean): string => `Paste the setup prompt into Claude Code, Codex or Cursor, or run ${npx(text)} in ${one ? "the app's" : "each app's"} folder.${per(text)}`;
  const connect = one ? `Connect ${first.app} to GenClass` : `Connect your ${waiting.length} apps to GenClass`;
  return {
    ...lead,
    subject: connect,
    headline: connect,
    text: `${andList(waiting.map((i) => i.app))} ${one ? "is" : "are"} in your account, but GenClass has not had a page load from ${one ? "it" : "them"} yet. Once it has, GenClass tells you what breaks for your visitors, and on which pages.`,
    button: act && !one ? { ...act, label: `${act.label} for ${first.app}` } : act,
    link: first.link && first.link.href !== act?.href ? { href: first.link.href, label: "Already added it? Check the connection" } : null,
    stepsTitle: "What is left",
    todo: [{ title: one ? `Add GenClass to ${first.app}` : "Add GenClass to each app", html: step1(false), text: step1(true) }, last],
    waiting,
  };
}

/** New browser sign-ins, as one quiet line (a reminder has no security section). */
function activityLine(r: Report, text: boolean): string {
  const i = r.items.find((x) => x.rule === "account:web");
  if (!i) return "";
  const what = `Account activity: ${i.title}, ${i.detail}`;
  if (text) return `${what}${i.link ? ` ${i.link.label}: ${i.link.href}` : ""}`;
  return note(`${esc(what)}${i.link ? ` ${qa(i.link.href, i.link.label)}` : ""}`, "margin:8px 0 0");
}

/** The link that stops these emails. */
const stopLink = (r: Report): string => (r.links.settings ? qa(`${r.links.settings}&every=off`, "Stop these emails") : qa(r.links.account, "Change how often"));

/** The reminder's body, as docOf() takes it. */
function reminderHtml(r: Report, m: Reminder): string {
  const numbered = rows(
    m.todo.map((s, k) => `<table ${TABLE}><tr><td class="gc-a" width="28" style="width:28px;vertical-align:top;font-size:15px;line-height:22px;font-weight:700;color:${C.green}">${k + 1}.</td><td style="vertical-align:top">${title(s.title)}${p(s.html, "margin-top:2px")}</td></tr></table>`),
  );
  // a framed panel, so nobody reads the example as findings on their own site
  const fix = rows(EXAMPLE.map((x) => barred(x.p, `${title(x.title)}${meta(r, x.p, "")}${p(esc(x.detail))}`)));
  const good = EXAMPLE_GOOD.map((t) => `<p class="gc-i1" style="margin:8px 0 0;font-size:14px;line-height:21px;font-weight:600;color:${C.ink}">${esc(t)}</p>`).join("");
  const example = `${note(esc(EXAMPLE_NOTE), "margin:4px 0 0")}<table ${TABLE} style="margin:14px 0 0"><tr><td class="gc-code" bgcolor="${C.code}" style="background:${C.code};border:1px solid ${C.rule};padding:16px 18px">${sideTitle("To fix")}${fix}<table ${TABLE}><tr><td style="padding:20px 0 0">${sideTitle("Going well")}${good}</td></tr></table></td></tr></table>`;
  const stops = `<table ${TABLE}><tr><td style="height:36px;line-height:36px;font-size:0">&nbsp;</td></tr><tr><td class="gc-rule" style="border-top:1px solid ${C.rule};padding:14px 0 0">${note(esc(REMINDER_STOPS), "margin:0")}${activityLine(r, false)}</td></tr></table>`;
  return `${leadHtml(r, m)}</td></tr></table>${section(m.stepsTitle, numbered)}${section("What a report looks like", example)}${stops}${footOf(r.account, r.links.origin, `<p style="margin:0 0 8px">${stopLink(r)}</p>`)}`;
}

function reminderText(r: Report, m: Reminder): string {
  const out: string[] = [m.headline, "", m.text, ""];
  if (m.button && !m.button.prompt) out.push(`${m.button.label}: ${m.button.href}`, "");
  out.push(m.stepsTitle.toUpperCase(), ...m.todo.map((s, k) => `${k + 1}. ${s.title}. ${s.text}`), "");
  for (const i of m.waiting) {
    if (i.prompt) out.push(`Setup prompt for ${i.app}:`, ...promptLines(i.prompt).map((l) => `  ${l}`.trimEnd()));
    if (i.link) out.push(`Check the connection: ${i.link.href}`);
    out.push("");
  }
  out.push("WHAT A REPORT LOOKS LIKE", EXAMPLE_NOTE, "To fix:", ...EXAMPLE.map((x) => `- ${PRIORITY_WORDS[x.p]}: ${x.title}. ${x.detail}`), "Going well:", ...EXAMPLE_GOOD.map((t) => `- ${t}`), "", REMINDER_STOPS);
  const act = activityLine(r, true);
  if (act) out.push(act);
  out.push("", "--", sentTo(r), r.links.settings ? `Stop these emails: ${r.links.settings}&every=off` : `Change how often: ${r.links.account}`, "Reply to reach a person at GenClass.");
  return out.join("\n");
}

/** The dark colours, for clients that read a <style> block: prefers-color-scheme, and Outlook.com's dark mode. */
const darkRules = (pre: string, bgPre: string): string =>
  [
    `${bgPre}body,${bgPre}.gc-bg{background:${D.bg}!important}`,
    `${pre}.gc-i1{color:${D.ink}!important}`,
    `${pre}.gc-i2{color:${D.ink2}!important}`,
    `${pre}.gc-i3{color:${D.ink3}!important}`,
    `${pre}.gc-a{color:${D.green}!important}`,
    `${pre}.gc-c0{color:${D.red}!important}`,
    `${pre}.gc-c1{color:${D.amber}!important}`,
    `${pre}.gc-c2{color:${D.grey}!important}`,
    `${pre}.gc-rule{border-color:${D.rule}!important}`,
    `${bgPre}.gc-p0{background:${D.red}!important}`,
    `${bgPre}.gc-p1{background:${D.amber}!important}`,
    `${bgPre}.gc-p2{background:${D.grey}!important}`,
    `${bgPre}.gc-btn{background:${D.btn}!important}`,
    `${pre}.gc-btn-a{color:${D.onBtn}!important}`,
    `${bgPre}.gc-box{background:${D.greenBg}!important;border-color:${D.green}!important}`,
    `${bgPre}.gc-code{background:${D.code}!important;border-color:${D.rule}!important;color:${D.ink}!important}`,
  ].join("\n");
const DARK = `<style>
:root{color-scheme:light dark;supported-color-schemes:light dark}
@media (max-width:639px){.gc-col{max-width:100%!important}}
@media (prefers-color-scheme:dark){
${darkRules("", "")}
}
${darkRules("[data-ogsc] ", "[data-ogsb] ")}
</style>`;

/** The document around an email's parts: the mark with the date, the inbox's preview line, one column of 600 px. */
function docOf(o: { subject: string; preview: string; origin: string; when: string }, body: string): string {
  const head = `<table ${TABLE}><tr>
<td style="vertical-align:middle;white-space:nowrap"><a class="gc-i1" href="${esc(o.origin)}" style="text-decoration:none;color:${C.ink};font-size:16px;line-height:24px;font-weight:700"><img src="https://genclass.dev/brand/mark-64.png?v=11" width="24" height="24" alt="" style="vertical-align:-6px;border:0;margin-right:8px">GenClass</a></td>
<td class="gc-i3" style="vertical-align:middle;text-align:right;font-size:13px;line-height:19px;color:${C.ink3}">${esc(o.when)}</td></tr></table>`;
  // the inbox's preview line: the summary, not the header's words
  const preview = `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${C.bg};opacity:0">${esc(o.preview.slice(0, 180))}${"&#8204;&nbsp;".repeat(40)}</div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${esc(o.subject)}</title>${DARK}</head>
<body class="gc-bg" style="margin:0;padding:0;background:${C.bg};font-family:${FONT}">${preview}
<table ${TABLE} class="gc-bg" bgcolor="${C.bg}" style="background:${C.bg}"><tr><td align="center" style="padding:28px 20px 40px">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table ${TABLE} style="max-width:600px"><tr><td style="font-family:${FONT};text-align:left;word-break:break-word;overflow-wrap:anywhere">
${head}<table ${TABLE}><tr><td style="padding:32px 0 0">${body}
</td></tr></table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
}

/** The HTML body. Pure. */
export function htmlOf(r: Report): string {
  if (isReminder(r)) {
    const m = reminderOf(r);
    // not a dated report: the corner says "Test" when it is one, else nothing
    return docOf({ subject: subjectOf(r), preview: m.text, origin: r.links.origin, when: r.kind === "test" ? "Test" : "" }, reminderHtml(r, m));
  }
  const l = leadOf(r);
  // the date (the subject says which report); the hour too when reports come hourly or this is an alert
  const when = `${r.kind === "alert" ? "Alert · " : r.kind === "test" ? "Test · " : ""}${day(r.generated)}${r.kind === "alert" || r.every === "hourly" ? `, ${clock(r.generated)}` : ""}`;
  // a new account's first step is to connect its app: that section comes before the empty numbers
  const setupFirst = !measured(r).length || r.items.some((i) => i.section === "setup" && i.p === 0);
  // a single alert is all lead (its text, pages, prompt and dashboard); several get a row each below it, and so does
  // one whose prompt has no link (it is printed there)
  const details =
    r.kind === "alert"
      ? r.items.length > 1 || r.items.some((i) => i.prompt && !r.promptLinks[i.prompt])
        ? section(r.items.length > 1 ? "What GenClass saw" : "The fix prompt", itemRows(r, r.items, true))
        : ""
      : [
          halfBox(r),
          needsSection(r),
          setupFirst ? setupSection(r) : "",
          appsSection(r),
          prsSection(r),
          visitorsSection(r),
          securitySection(r),
          setupFirst ? "" : setupSection(r),
          laterSection(r),
          knowsSites(r) ? suggestionsSection(r) : "",
          knowsSites(r) ? designSection(r) : ideasSection(r),
          quietLine(r),
        ].join("");
  return docOf({ subject: subjectOf(r), preview: l.text, origin: r.links.origin, when }, `${leadHtml(r, l)}</td></tr></table>${details}${footer(r)}`);
}

// --------------------------------------------------------------------------------------------- plain text

/** A prompt's lines, each wrapped at 96 characters or so where it has a space; a longer word stays whole. */
const promptLines = (t: string): string[] => t.split("\n").flatMap((l) => (l ? (l.match(/\S(?:.{0,95}(?=\s|$)|\S*)/g) ?? []) : [""]));

function textItem(i: Item): string[] {
  const out = [`[${P_LABEL[i.p]}] ${i.app}: ${i.title}`, `  ${i.detail}`];
  if (i.pages.length) out.push(`  Pages: ${i.pages.join(", ")}`);
  if (i.prompt) out.push("  Prompt for your coding agent:", ...promptLines(i.prompt).map((l) => `    ${l}`.trimEnd()));
  if (i.link) out.push(`  ${i.link.label}: ${i.link.href}`);
  return [...out, ""];
}

/** Whose email it is, in the plain-text footer. */
const sentTo = (r: Report): string => `Sent to ${r.account.email} for your GenClass account.${r.account.verified ? "" : ` ${NOT_YOURS}`}`;

/** "TO FIX" and "GOING WELL" as text; none where the HTML has no two lists. */
function twoTexts(r: Report): string[] {
  if (!twoSided(r)) return [];
  const several = r.apps.length > 1;
  const of = (names: string) => (several ? ` (${names})` : "");
  const all = grouped(toFix(r)), picks = goodPicks(r), first = heard(r)[0]!, small = nextOf(r);
  return [
    ...(several && onTop(r).length ? [...onTop(r).map((x) => `${x.name}: ${x.good!.line}`), ""] : []),
    "TO FIX",
    ...(all.length ? all.slice(0, MAX_FIX).map((g) => `- ${g[0]!.title}${of(andList(g.map((i) => i.app)))}`) : []),
    ...(all.length > MAX_FIX ? [`${fmt(things(all.slice(MAX_FIX)))} more below.`] : []),
    ...restToFix(r),
    "",
    "GOING WELL",
    ...(picks.length ? picks.flatMap(({ app, item: i }) => [`- ${i.title}${of(app.name)}`, ...[i.detail, latestText(r, i)].filter(Boolean).map((t) => `  ${t}`)]) : [`${first.good!.empty}${of(first.name)}`]),
    ...(small ? [`Next: ${small.good!.next}${of(small.name)}`] : []),
    "",
  ];
}

/** The plain-text body: the same lead first, then every section with its prompts in full. Pure. */
export function textOf(r: Report): string {
  if (isReminder(r)) return reminderText(r, reminderOf(r));
  const adj = ADJ[r.every] || "daily";
  const l = leadOf(r);
  const cl = leadCounts(r);
  const out: string[] = [`${r.kind === "alert" ? "GenClass alert" : `GenClass ${adj} report${r.kind === "test" ? " (test)" : ""}`} · ${day(r.generated)}, ${clock(r.generated)}`, "", l.headline, ""];
  if (l.text) out.push(l.text, "");
  if (cl) out.push(cl, "");
  // a prompt's link is long and its text is printed in full below
  if (l.button && !l.button.prompt) out.push(`${l.button.label}: ${l.button.href}`, "");
  out.push(...twoTexts(r));
  if (twoSided(r) && l.steps.length) out.push(WHAT_TO_DO.toUpperCase());
  l.steps.forEach((x, k) => out.push(`${k + 1}. ${x.title}${x.why ? `. ${x.why}` : ""}`, ...(x.prompt ? [`   Prompt: ${x.prompt}`] : []), ""));
  if (l.model && r.actionsHidden) out.push(`${plural(r.actionsHidden, "next step", "next steps")} with prompts: with ${r.upgrade?.plan ?? "a paid plan"}.`, "");
  if (r.upgrade && r.apps.length && r.kind !== "alert" && leftOut(r).length) {
    const lo = leftOut(r);
    out.push(`Part of this report comes with ${r.upgrade.plan}. It adds ${lo.join(", ")}. ${r.upgrade.price}${r.upgrade.trialDays ? `, ${r.upgrade.trialDays} days free to start` : ""}: ${r.upgrade.url}`, "");
  }
  out.push("----", "");
  const now = problemItems(r).filter((i) => i.p <= 1);
  if (now.length) out.push("FIX THESE FIRST", "", ...now.flatMap(textItem));
  const fl = fixLockedLine(r, now);
  if (fl) out.push(`Locked: ${fl}${r.upgrade ? ` ${r.upgrade.url}` : ""}`, "");
  for (const x of r.problemsHidden) out.push(`Locked: ${plural(x.counts[0] + x.counts[1] + x.counts[2], "more problem", "more problems")} on ${x.app} (${byP(x.counts)}): with ${r.upgrade?.plan ?? "a paid plan"}.`, "");
  for (const x of limited(r)) out.push(`Locked: ${heldLine(x)}. Their pages and fix prompts: with ${r.upgrade?.plan ?? "a paid plan"}.`, "");
  const setup = setupItems(r);
  if (r.kind !== "alert") {
    if (r.apps.length) {
      out.push("YOUR APPS");
      for (const x of r.apps) {
        const t = x.totals;
        if (x.demo) { out.push(`- ${x.name} (${x.plan ?? (x.pro ? "Paid" : "Free")}): sample data until real visits arrive. ${x.dashboard}`); continue; }
        if (!x.lastEvent) { out.push(`- ${x.name} (${x.plan ?? (x.pro ? "Paid" : "Free")}): not connected yet. ${x.dashboard}`); continue; }
        out.push(`- ${x.name} (${x.plan ?? (x.pro ? "Paid" : "Free")}): ${fmt(t.loads)} page loads, ${fmt(t.problems)} problems, ${fmt(t.checks)} checks, ${fmt(t.fixed)} fixed live. ${x.dashboard}`);
      }
      out.push("");
    }
    const prs = r.apps.flatMap((x) => x.prs);
    if (prs.length) out.push("CODE CHANGES GENCLASS REVIEWED", ...prs.map((pr) => `- ${pr.repo}#${pr.number}: ${pr.flagged ? plural(pr.flagged, "race flagged", "races flagged") : noFinding(pr)} ${pr.url}`), "");
    const sec = r.items.filter((i) => i.section === "security");
    out.push("SECURITY", ...(sec.length ? sec.flatMap(textItem) : ["Nothing unusual.", ""]));
  }
  if (setup.length) out.push("SETUP", "", ...setup.flatMap(textItem));
  if (r.kind !== "alert") {
    const p2 = problemItems(r).filter((i) => i.p === 2);
    if (p2.length) out.push("WORTH A LOOK", "", ...p2.flatMap(textItem));
    if (cosmeticLine(r)) out.push("COSMETIC", `${cosmeticLine(r)}. ${COSMETIC_NOTE}`, "");
    if (r.suggestions.length) out.push("SUGGESTIONS", ...r.suggestions.flatMap((s) => [`- ${s.title}${s.why ? `: ${s.why}` : ""}`, ...(s.prompt ? [`  Prompt: ${s.prompt}`] : [])]), "");
    if (knowsSites(r)) {
      out.push("WEBSITE DESIGN");
      for (const d of r.designs) out.push(`- ${d.title} (inspired by ${d.inspired_by})`, `  Prompt: ${d.prompt}`);
      for (const s of r.showcase) out.push(`- ${s.name} ${s.site}${s.three ? " (3D)" : ""}: ${s.take}`);
      out.push("");
    } else if (r.apps.length) {
      out.push("IDEAS BEFORE THE DATA", "Run npx genclass suggest in the app's folder: it suggests what to fix and website designs from sites in your field.", "");
    }
  }
  out.push("--", sentTo(r), r.links.settings ? `Change how often, or stop these emails: ${r.links.settings}` : `Change how often: ${r.links.account}`, "Reply to reach a person at GenClass.");
  return out.join("\n");
}

/** Subject, HTML and text. Pure. */
export function renderReport(r: Report): { subject: string; html: string; text: string } {
  return { subject: subjectOf(r), html: htmlOf(r), text: textOf(r) };
}

// --------------------------------------------------------------------------------------------- good news alone

/**
 * The email for what an account's apps just reached (src/milestones.ts claimMoments, the most important first): that one
 * as the headline, the rest a line each, one button, and why it came. Pure.
 */
export function goodEmail(o: Omit<Mailed, "kind"> & { generated: string }, list: readonly Moment[]): { subject: string; html: string; text: string } {
  const m = list.map((x) => ({ ...x, app: line(x.app, 80) ?? "Your app", title: words(x.title, 160), detail: words(x.detail, 200) }));
  const top = m[0]!, rest = m.slice(1);
  const subject = `${top.app}: ${top.title.charAt(0).toLowerCase()}${top.title.slice(1)}${rest.length ? ` and ${fmt(rest.length)} more` : ""}`.slice(0, 200);
  const several = m.some((x) => x.projectId !== top.projectId);
  const open = `${o.links.origin}/account/apps/${encodeURIComponent(top.projectId)}`;
  const why = "You get this for a first (a purchase, a sign-up, a visit from an AI assistant) and at 10, 100 and 1,000, at most once a day.";
  const stop = o.links.settings ?? o.links.account;
  const when = `${top.app} · ${day(o.generated)}`;
  const also = (x: Moment): string => `<p class="gc-i2" style="margin:${x === rest[0] ? 18 : 8}px 0 0;font-size:14px;line-height:21px;color:${C.ink2}">${strong(x.title)}${several ? `<span class="gc-i3" style="color:${C.ink3}"> · ${esc(x.app)}</span>` : ""}${x.detail ? `<br>${esc(x.detail)}` : ""}</p>`;
  const html = docOf(
    { subject, preview: [top.detail, ...rest.map((x) => `${x.title}.`)].filter(Boolean).join(" ") || top.title, origin: o.links.origin, when },
    `<h1 class="gc-i1" style="margin:0;font-size:25px;line-height:32px;font-weight:700;letter-spacing:-0.01em;color:${C.ink}">${esc(top.title)}</h1>
${top.detail ? `<p class="gc-i1" style="margin:12px 0 0;font-size:16px;line-height:25px;color:${C.ink}">${esc(top.detail)}</p>` : ""}${rest.map(also).join("")}${button(open, "Open the dashboard")}</td></tr></table>${footOf(o.account, o.links.origin, `<p style="margin:0 0 8px">${esc(why)} ${qa(stop, "Change or stop these emails")}</p>`)}`,
  );
  const text = [
    `GenClass · ${when}`,
    "",
    top.title,
    ...(top.detail ? [top.detail] : []),
    "",
    ...(rest.length ? [...rest.map((x) => `- ${x.title}${several ? ` (${x.app})` : ""}${x.detail ? `. ${x.detail}` : ""}`), ""] : []),
    `Open the dashboard: ${open}`,
    "",
    "--",
    why,
    `Change or stop these emails: ${stop}`,
    `Sent to ${o.account.email} for your GenClass account. Reply to reach a person at GenClass.`,
  ].join("\n");
  return { subject, html, text };
}
