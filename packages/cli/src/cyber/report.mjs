// What `genclass cyber` prints: what to fix now in full, the rest in a line each, then the ways in, what the app ran
// before, the shields, and what is behind. Every number is check.mjs's: this file adds nothing up and rates nothing.
//
// Invariants:
// - Short by default: what to fix now is told in full (NOW of them), everything else is a line or a count, and --all
//   shows the rest.
// - A shield that is not seen in the repository is said so ("not seen here"), since a host may set it. A door with no
//   check seen is never called open.
// - What could not be checked is always printed, and "nothing found" only stands next to it.
// - Every line fits the window (tui.mjs width(), 58 columns at the narrowest).

import { c, out, sym } from "../../../runtime/bin/lib/ui.mjs";
import { linkLine as attackLine, NVD_NOTICE } from "../../../../telemetry-worker/src/cyber-exploits.mjs";
import { clean, good, note, visible, warn, width, wrap } from "../tui.mjs";
import { leftOut, upgradeCommands } from "./check.mjs";
import { SEEN_IN_A_LOG } from "./logs.mjs";
import { command } from "./program.mjs";

/** Told in full; the rest behind --all. */
const SEVERE = ["CRITICAL", "HIGH", "MODERATE", "LOW", "UNKNOWN"];
const NOW = 8;
const SOON = 8;
const n = (v) => Number(v).toLocaleString("en-US");
export const many = (v, one, more = `${one}s`) => `${n(v)} ${v === 1 ? one : more}`;
const day = (iso) => (iso ? String(iso).slice(0, 10) : "");
const PAINT = { "Act now": c.red, Today: c.yellow, "This week": c.cyan, Track: c.gray };

const block = (text, indent, next = indent, paint = (s) => s) => {
  wrap(text, width() - 2 - Math.max(visible(indent), visible(next))).forEach((l, i) => out(`${i ? next : indent}${paint(l)}`));
};
const title = (text, aside = "") => {
  out();
  out(`  ${c.bold(text)}${aside ? c.gray(`  ${aside}`) : ""}`);
};
const at = (p) => `${clean(p.file, 120)}${p.line > 1 || p.text ? `:${p.line}` : ""}`;

/** Items to fix now: "Act now" and "Today". */
export const urgent = (items) => items.filter((x) => x.score >= 60);
export const soon = (items) => items.filter((x) => x.score >= 40 && x.score < 60);
export const later = (items) => items.filter((x) => x.score < 40);

function full(x, i, wide, all) {
  const tab = " ".repeat(wide + 5);
  block(x.title, `  ${c.cyan(String(i).padStart(wide + 1))}  `, tab, c.bold);
  const places = x.places.slice(0, all ? 40 : 3);
  if (x.type !== "package") for (const p of places) block(`${at(p)}${p.route ? `  ${p.route}` : ""}${p.from ? `  (from ${p.from})` : ""}${p.note ? `  ${p.note}` : ""}${x.id.startsWith("secret-") && p.text ? `  ${clean(p.text, 90)}` : ""}`, tab, tab, c.cyan);
  if (x.type !== "package" && x.places.length > places.length) out(`${tab}${c.gray(`and ${many(x.places.length - places.length, "more place")}`)}`);
  if (all && x.type === "hole") out(`${tab}${c.gray(`rule ${x.id}`)}`);
  if (x.why) block(x.why, tab);
  if (x.type === "package" && x.package.kind !== "malware" && !x.package.unread) {
    // (what the step ends and what it leaves are two things: the worst one named first is one it ends)
    const stay = x.package.flaws.filter((f) => f.stays);
    for (const [list, one, more] of [[x.package.flaws.filter((f) => !f.stays), stay.length ? "It ends: " : "", stay.length ? "The worst it ends: " : "The worst: "], [stay, "What stays: ", "The worst that stays: "]]) {
      const worst = [...list].sort((a, b) => Number(b.kind === "exploited") - Number(a.kind === "exploited") || SEVERE.indexOf(a.severity) - SEVERE.indexOf(b.severity))[0];
      if (worst && !/^(?:GHSA|CVE|OSV|PYSEC|RUSTSEC|GO)-/.test(worst.title)) block(`${list.length > 1 ? more : one}${clean(worst.title, 160)}`, tab, tab, c.gray);
    }
  }
  if (x.held) block(x.fix, `${tab}${c.green("Do")}  `, `${tab}    `);
  if (x.fix && x.type !== "package") block(x.fix, `${tab}${c.green("Fix")}  `, `${tab}     `);
  if (x.package?.kind === "malware") block(x.fix, `${tab}${c.green("Do")}  `, `${tab}    `);
  if (x.in?.length) block(`in ${x.in.slice(0, all ? 40 : 6).map((f) => clean(f, 200)).join(", ")}${!all && x.in.length > 6 ? ` and ${n(x.in.length - 6)} more` : ""}`, tab, tab, c.gray);
  const line = x.attacks ? attackLine(x.attacks) : null;
  if (line) block(line, tab, tab, c.gray);
  if (x.stopgap && all) {
    block(`Until it is fixed (${x.stopgap.where}): ${x.stopgap.note}`, tab, tab, c.gray);
    out(`${tab}${c.cyan(x.stopgap.rule)}`);
  }
}

function short(x, all = false) {
  const p = x.places[0];
  block(x.title, `  ${PAINT[x.band]?.(sym.dot) ?? sym.dot} `, "    ");
  if (x.type !== "package" && p) block(`${at(p)}${x.places.length > 1 ? ` and ${many(x.places.length - 1, "more place")}` : ""}${all === true ? `  rule ${x.id}` : ""}`, "    ", "    ", c.gray);
}

const RAN = {
  malware: (x) => `${x.name} ${x.version} is malicious, and was in your lockfile ${x.last ? `from ${day(x.first)} to ${day(x.last)}` : `since ${day(x.first)}, and still is`}. Treat every key on the machines that installed it as stolen.`,
  exploited: (x) => `${x.name} ${x.version} was in your lockfile for ${[x, ...(x.others ?? [])].map((y) => `${many(Math.max(1, y.days), "day")} after ${y.cves[0] ?? y.id} was known`).join(", and ")}${x.last ? "" : ", and still is"}. Attackers use ${x.others ? "those flaws" : "that flaw"}.${x.dev ? " Only your developer tools had it." : ""}`,
  open: (x) => `${x.name} ${x.version} kept ${x.more ? `${x.more + 1} critical flaws` : "a critical flaw"} for ${x.more ? "up to " : ""}${many(Math.max(1, x.days), "day")} after ${x.more ? "they were" : "it was"} public, until ${day(x.last)}: ${clean(x.title, 110)}${x.more ? `, and ${x.more} more` : ""}.`,
};

/** What was seen in a way in, in a few words: "check seen: requireAuth". */
function sawIn(x) {
  const by = x.by ? clean(x.by, 80) : "";
  if (x.auth === "none seen") return `no check seen${by ? ` (${by})` : ""}`;
  return `${{ signature: "signature check seen", secret: "secret or password check seen" }[x.auth] ?? "check seen"}${by ? `: ${by}` : ""}`;
}

/** What the ways in come to: { total, checked, signed, quiet, risky } (`risky`: nothing seen, and they change, send or pay). */
export function doorCount(doors) {
  const by = (k) => doors.filter((d) => k.includes(d.auth)).length;
  const quiet = doors.filter((d) => d.auth === "none seen");
  const does = ["writes", "deletes", "pays", "sends", "model", "files", "runs"];
  return { total: doors.length, checked: by(["checked", "gate"]), signed: by(["signature", "secret"]), quiet: quiet.length, risky: quiet.filter((d) => d.does?.some((x) => does.includes(x))) };
}

/** Prints the whole report. `o.all`: everything, not only the worst. */
export function printReport(r, o = {}) {
  const now = urgent(r.items);
  const next = soon(r.items);
  const rest = later(r.items);
  let first = null;
  title("Cyber Safe", [many(r.read.source, "source file"), many(r.read.packages, "package"), many(r.doors.length, "way in", "ways in")].join(", "));
  if (now.length) {
    out(`  ${c.red(`${n(now.length)} to fix now`)}${next.length ? c.gray(`, ${n(next.length)} this week`) : ""}${rest.length ? c.gray(`, ${n(rest.length)} can wait${o.all ? "" : " (add --all to see)"}`) : ""}`);
    // (a hole in the project's own code is not left behind a row of packages)
    const some = o.all ? now : [...now.filter((x) => x.type !== "package"), ...now.filter((x) => x.type === "package")].slice(0, NOW);
    const shown = now.filter((x) => some.includes(x));
    // (the first one there is something to do about: a package with no fixed version has no step)
    first = shown.find((x) => (x.type === "package" ? x.package.to || x.package.kind === "malware" : x.fix)) ?? null;
    const wide = String(shown.length).length;
    shown.forEach((x, i) => {
      out();
      full(x, i + 1, wide, o.all);
    });
    if (now.length > shown.length) {
      out();
      out(`  ${c.gray(`and ${n(now.length - shown.length)} more to fix now: add --all`)}`);
    }
  } else if (r.checkedPackages && r.whole) good(next.length ? `Nothing urgent. ${many(next.length, "thing")} to plan for this week${rest.length ? `, ${n(rest.length)} can wait (add --all)` : ""}.` : rest.length ? `Nothing urgent. ${many(rest.length, "thing")} can wait: add --all to see ${rest.length === 1 ? "it" : "them"}.` : r.read.packages ? "The rules found no hole in the code, and there is no known flaw to fix now." : "The rules found no hole in the code.");
  else if (!r.read.source && !r.read.config && !r.read.packages) warn("Nothing was checked: see Not checked, at the end.");
  else warn("Nothing to fix now in what could be read. Not everything could: see Not checked, at the end.");
  if (!now.length && rest.length && !o.all && !(r.checkedPackages && r.whole)) note(`${many(rest.length, "thing")} can wait: add --all to see ${rest.length === 1 ? "it" : "them"}.`);
  if (next.length) {
    title("This week", n(next.length));
    const shown = o.all ? next : next.slice(0, SOON);
    if (o.all) shown.forEach((x, i) => (out(), full(x, i + 1, String(shown.length).length, true)));
    else for (const x of shown) short(x);
    if (next.length > shown.length) out(`    ${c.gray(`and ${n(next.length - shown.length)} more: add --all`)}`);
  }
  if (rest.length && o.all) {
    title("Can wait", n(rest.length));
    for (const x of rest) short(x, true);
  }
  const steps = r.items.filter((x) => x.type === "package" && (o.all || x.score >= 40)).map((x) => x.package);
  const cmds = upgradeCommands(steps, r.stack.manager, r.items, r.stack.spaces);
  const bad = r.items.some((x) => x.type === "mark" || x.package?.kind === "malware");
  if (bad) note("No command that installs anything is given while something here may be malicious.");
  if (cmds.length) {
    title("The upgrades, in one go");
    const some = o.all ? cmds : cmds.slice(0, 8);
    for (const x of some) {
      block(x.what, "  ", "  ", c.gray);
      out(`  ${c.cyan(x.run)}`);
    }
    if (cmds.length > some.length) note(`and ${cmds.length - some.length} more: add --all`);
  }
  const out_of = bad ? [] : leftOut(steps);
  if (out_of.length) block(`${cmds.length ? "Not in these commands" : "Upgrades to make by hand"}: ${out_of.map((x) => `${clean(x.steps.slice(0, o.all ? 40 : 6).join(", "), 600)}${!o.all && x.steps.length > 6 ? ` and ${x.steps.length - 6} more` : ""} (${x.why})`).join("; ")}.`, "  ", "  ", c.gray);
  if (r.doors.length) {
    const d = doorCount(r.doors);
    title("Ways into your app", n(d.total));
    // (what was seen, never a promise: a check in the wrong place can read like one in the right place)
    const seen = [[d.checked, "a check of who is asking"], [d.signed, "a check of a password, a signature or a secret"], [d.quiet, "no check"]].filter(([k]) => k);
    block(`${seen.map(([k, what], i) => `${i ? "in" : "In"} ${n(k)} ${i ? "" : "we saw "}${what}`).join(", ")}.`, "  ");
    const row = (x, more = "") => block(`${x.method ? `${x.method} ` : ""}${clean(x.way, 70)}  ${clean(x.file, 120)}:${x.line}${more}`, `  ${c.gray(sym.dot)} `, "    ");
    const risky = d.risky.slice(0, o.all ? undefined : 5);
    if (risky.length) {
      block(d.risky.length === 1 ? "One of those changes something, sends something or costs money. It may be meant to be open, like a cart. Look at it first:" : `${n(d.risky.length)} of those change something, send something or cost money. Some are meant to be open, like a cart. Look at these first:`, "  ", "  ", c.gray);
      for (const x of risky) row(x, o.all ? `, ${sawIn(x)}` : "");
    }
    if (o.all && r.doors.length > risky.length) {
      if (risky.length) block("The others, with what was seen in each:", "  ", "  ", c.gray);
      for (const x of r.doors) if (!risky.includes(x)) row(x, `, ${sawIn(x)}`);
    } else if (!o.all) note("Each of them, with what was seen in it: add --all");
  }
  if (r.read.source) {
    title("Go deeper");
    block("Rules find part of the holes. The others need somebody who understands what your app is for: whose record this is, which price is right, which step must not be skipped. Your coding agent can go through the ways in, the riskiest first, and look for those:", "  ");
    out(`  ${c.cyan(command("--review", r.at))}`);
  }
  if (r.ran) {
    title("What this app has run", `${many(r.ran.versions, "version")} since ${day(r.ran.from)}`);
    const list = r.ran.exposures;
    if (!list.some((x) => x.what === "malware") && !r.ran.cut) good("No version in your lockfile's history is known to be malicious.");
    const seen = new Map();
    for (const x of list) {
      const k = `${x.what}|${x.name}|${x.version}`;
      seen.set(k, seen.has(k) ? { ...seen.get(k), more: (seen.get(k).more ?? 0) + 1, others: [...(seen.get(k).others ?? []), x] } : x);
    }
    const shown = [...seen.values()].slice(0, o.all ? 40 : 4);
    for (const x of shown) (x.what === "malware" ? block : warn)(RAN[x.what](x), `  ${c.red(sym.cross)} `, "    ");
    if (seen.size > shown.length) out(`    ${c.gray(`and ${n(seen.size - shown.length)} more: add --all`)}`);
    // (a server's log says nothing about a tool on a developer's machine)
    const tried = [...new Set(list.filter((x) => !x.dev && [x.id, ...x.cves].some((id) => SEEN_IN_A_LOG.test(id))).map((x) => x.name))];
    if (tried.length) note(`To see if somebody tried the ${tried.join(" or ")} flaw on you, run this on your server's access log: npx genclass cyber --logs <file>`);
  }
  if (r.shields.length) {
    title("Shields");
    for (const s of r.shields) {
      const mark = s.state === "on" ? c.green(sym.ok) : s.state === "partly" ? c.yellow(sym.warn) : c.gray(sym.dot);
      block(`${s.title}${s.state === "on" ? "" : s.state === "partly" ? ": only part of it" : ": not seen here"}`, `  ${mark} `, "    ");
      if (s.state === "on") continue;
      block(s.stops, "    ", "    ", c.gray);
      if (o.all) {
        block(s.how, "    ", "    ");
        if (s.put) {
          out(`    ${c.cyan(s.put.file)}`);
          for (const l of s.put.text.split("\n")) out(`      ${l}`);
        }
      }
    }
    if (!o.all && r.shields.some((s) => s.put && s.state !== "on")) note("The exact text to put each one up, for this app: add --all");
  }
  const behind = r.updates.filter((u) => u.latest);
  const gone = r.updates.filter((u) => u.deprecated);
  for (const u of r.updates.filter((x) => x.malicious)) warn(`${u.name} ${u.malicious}, its newest release, is malicious. Stay on ${u.version}.`, `  ${c.red(sym.cross)} `, "    ");
  if (behind.length || gone.length) {
    title("Newer releases", many(behind.length, "package") + " behind");
    // (what is told above, with the version to go to, is not told a second time)
    const above = new Set(r.items.filter((x) => x.type === "package").map((x) => x.package.name));
    const rest = behind.filter((u) => !above.has(u.name));
    const major = rest.filter((u) => u.jump === "major");
    const list = o.all ? behind : (major.length ? major : rest).slice(0, 6);
    if (!o.all && major.length) block(`${n(major.length)} by a major version. Read its notes before you move:`, "  ", "  ", c.gray);
    if (!list.length && behind.length) note("Told above, with the version to go to.");
    for (const u of list) block(`${u.name} ${u.version} to ${u.latest}${u.at ? c.gray(`  out since ${day(u.at)}`) : ""}${u.flaws ? c.gray(`  ends ${many(u.flaws, "known flaw")}`) : ""}`, `  ${c.gray(sym.dot)} `, "    ");
    if (!o.all && list.length && behind.length > list.length) out(`    ${c.gray(`and ${n(behind.length - list.length)} more: add --all`)}`);
    if (gone.length) block(`No longer looked after by its author: ${gone.map((u) => `${u.name} ${u.version}`).join(", ")}.`, "  ");
  }
  if (r.gaps.length) {
    title("Not checked");
    for (const g of r.gaps) block(g, `  ${c.yellow(sym.warn)} `, "    ");
  }
  if (r.read.aside) note(`${many(r.read.aside, "line")} set aside by a genclass-ignore comment.`);
  out();
  const s = r.sources;
  note([`Read on this computer: your code was not sent anywhere.`, s.osv ? "Known flaws: OSV, asked now." : "", s.kev ? `Real attacks: CISA's list of ${day(s.kev_date)}.` : "", s.epss_date ? `Chances: EPSS of ${day(s.epss_date)}.` : ""].filter(Boolean).join(" "));
  // (NVD asks for this sentence wherever its counts are shown)
  if (r.items.some((x) => x.attacks?.published)) note(NVD_NOTICE);
  note("Rules find what can be read in code. They do not replace somebody trying to break in with your permission.");
  // (the list is far above by now, and this is what the eye lands on)
  if (first) {
    // (the title of a package is a step, "Upgrade pears 1.0.0 to 1.1.0", the title of a hole is what is wrong)
    const word = first.type === "package" ? "Do first" : "Fix first";
    out();
    block(`${clean(first.title, 160)}. ${now.length > 1 ? `Why and how, and ${n(now.length - 1)} more to fix now: at the top.` : "Why and how: at the top."}`, `  ${c.bold(word)}  `, " ".repeat(word.length + 4));
  }
  out();
}

/** Prints what an access log says (logs.mjs readLogFile). */
export function printLogs(l, file) {
  title("Attacks in your log", `${many(l.read, "request")}${l.from ? `, ${day(l.from)} to ${day(l.to)}` : ""}`);
  if (!l.read) {
    warn(`No request could be read in ${clean(file, 60)}. It reads the access logs of web servers, and Cloudflare's and Vercel's lines of JSON.`);
    out();
    return;
  }
  if (!l.tries.length) good("No known kind of attack in the addresses asked for.");
  for (const t of l.tries) {
    block(`${t.what}: ${many(t.count, "try", "tries")}${t.first ? `, ${day(t.first)} to ${day(t.last)}` : ""}`, `  ${t.answered ? c.yellow(sym.warn) : c.gray(sym.dot)} `, "    ");
    block(`${t.answered ? `Your server answered ${n(t.answered)} of them with a page. Look at those first` : "None was answered with a page"}: ${t.address}`, "    ", "    ", c.gray);
  }
  if (l.tries.length) note("A try is somebody knocking, not somebody inside. Every public site gets them.");
  if (l.lines > l.read) note(`${many(l.lines - l.read, "line")} could not be read.`);
  out();
}
