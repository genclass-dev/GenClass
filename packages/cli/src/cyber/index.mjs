// `genclass cyber`: Cyber Safe on the whole repository. It reads the code, the settings, the workflows, the packages and
// their history on this machine, links each hole to real attacks of its kind, and says how to close it and what shields
// the app until then. The parts: check.mjs (the check), report.mjs (the screen), prompt.mjs (the coding agent's words).
//
// Invariants:
// - Nothing in the project is changed. The code never leaves the machine (check.mjs says what is asked of whom).
// - Nothing is kept on genclass.dev.
// - `--logs` reads the file it is given and sends nothing of it.
// - Exit code: 0, or for --json, --print and no terminal 1 when something is to be fixed now; 2 when nothing was, and the
//   check itself failed in part (OSV or CISA did not answer, a list of packages could not be read, a set of rules broke)
//   or a word is wrong. What the project is like (a file too large, no lockfile, a long history) is said and is no 2.
//   What was not looked at is always said, and "no hole found" only when all of it was.

import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { c, interactive, out } from "../../../runtime/bin/lib/ui.mjs";
import { handOff } from "../fix-page.mjs";
import { bad, clean, header, note, spinner } from "../tui.mjs";
import { runCheck, tame } from "./check.mjs";
import { reviewOf } from "./doors.mjs";
import { readLogFile } from "./logs.mjs";
import { command, handlers } from "./program.mjs";
import { fixPrompt } from "./prompt.mjs";
import { readOwn } from "./repo.mjs";
import { printLogs, printReport, urgent } from "./report.mjs";

const isDir = (p) => statSync(p, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** Why `cyber`'s words are wrong, or null. */
export function cyberWordsError(o) {
  if (o.logs && (o.review || o.print || o.copy)) return "--logs reads an access log and nothing else: run it on its own";
  if (o.logs && !existsSync(resolve(o.cwd ?? ".", o.logs))) return `there is no file ${clean(o.logs, 80)}`;
  if (o.cwd && !isDir(resolve(o.cwd))) return `there is no folder ${clean(o.cwd, 80)}`;
  return null;
}

/** What package.json calls the project, or null. */
function nameOf(cwd) {
  try {
    const n = JSON.parse(readOwn(cwd, "package.json") ?? "null")?.name;
    return typeof n === "string" && n ? n : null;
  } catch {
    return null;
  }
}

/** The check as plain data, for --json: what report.mjs shows, without the parts that only the command needs. */
export function jsonOf(r) {
  const item = ({ package: p, ...x }) => ({ ...x, ...(p ? { package: { name: p.name, version: p.version, ecosystem: p.eco, to: p.to, jump: p.jump ?? null, left: p.left, dev: p.dev ?? null, direct: p.direct ?? null, via: p.via ?? null, counts: p.counts, flaws: p.flaws.map(({ impact: _, ...f }) => f), steps: p.steps } } : {}) });
  return { ok: r.checkedPackages && r.done, checked: r.checked, stack: r.stack, read: r.read, fix_now: urgent(r.items).length, items: r.items.map(item), doors: r.doors, gate: r.gate, ran: r.ran, shields: r.shields, updates: r.updates, sources: r.sources, not_checked: r.gaps };
}

/**
 * `genclass cyber`. Returns the exit code.
 * @param {{ cwd?: string, all?: boolean, json?: boolean, print?: boolean, copy?: boolean, agent?: string, review?: boolean, logs?: string }} o
 * @param {object} [deps]  { fetchFn, now, agents, start, copy } for tests
 */
export async function cyber(o = {}, deps = {}) {
  const cwd = resolve(o.cwd ?? ".");
  if (o.logs) {
    const l = tame(await readLogFile(resolve(cwd, o.logs)).catch((e) => ({ error: e?.message ?? String(e) })));
    if (l.error) {
      process.stderr.write(`genclass cyber: could not read ${clean(o.logs, 80)} (${clean(l.error, 120)})\n`);
      return 2;
    }
    // (a file in which no request could be read says nothing about attacks)
    if (o.json) out(JSON.stringify({ ok: l.read > 0, ...l }, null, 2));
    else printLogs(l, o.logs);
    return l.read ? 0 : 2;
  }
  const plain = !!o.json || !!o.print;
  if (!plain) {
    // (the other views' first lines ask genclass.dev about the account and the repository; this one says nothing about the project)
    header({ app: nameOf(cwd), account: "Read on this machine. Your code stays here." });
  }
  const spin = plain ? null : spinner("Reading your code");
  const r = await runCheck(cwd, { say: (s) => spin?.update(s.replace(/^./, (x) => x.toUpperCase())), deps });
  spin?.stop();
  r.at = o.cwd ? cwd : null;
  const code = urgent(r.items).length ? 1 : r.checkedPackages && r.done ? 0 : 2;
  if (o.json) {
    out(JSON.stringify(jsonOf(r), null, 2));
    return code;
  }
  const list = o.review && r.read.source ? reviewOf({ doors: r.doors, gate: r.gate, gates: r.gates }, r.found, { command: command("--json", r.at, true) }) : null;
  const ask = o.review ? list?.text ?? null : fixPrompt(r, !!o.all);
  if (o.print) {
    if (ask) out(ask);
    else process.stderr.write(`genclass cyber: ${o.review ? "there is no code here to review" : "nothing to fix was found"}\n`);
    for (const g of r.gaps) process.stderr.write(`genclass cyber: not checked: ${g}\n`);
    return o.review ? (ask ? 0 : 2) : code;
  }
  if (o.review) {
    if (!ask) {
      bad("There is no code in this folder, so there is nothing to go through.");
      out();
      return 2;
    }
    if (!interactive() && !o.copy) {
      out(`  ${c.gray("The prompt for a coding agent")}  ${c.cyan(command("--review --print", r.at))}`);
      return 0;
    }
    note(`Your coding agent ${r.doors.length ? `goes through ${list.left ? `the ${list.listed} riskiest of ${r.doors.length} ways` : r.doors.length === 1 ? "the one way" : r.doors.length === list.listed ? `all ${r.doors.length} ways` : `${list.listed} of ${r.doors.length} ways`} into the app${list.idle ? ` (the other${list.left ? "s" : ""} only show a page)` : ""}` : "finds the ways into the app, which the rules could not read here, goes through each"} and looks for what no rule can see: a record of somebody else's, a price the browser sends, a step that can be skipped.`);
    out();
    return handOff(ask, list.listed || 1, o, handlers(cwd, deps), { check: "Cyber Safe", again: "check again", local: true, command: command("", r.at), gives: r.doors.length ? "It gives the agent these ways in and the questions to answer for each." : "It gives the agent the questions to answer for each way in it finds." });
  }
  printReport(r, o);
  if (!ask) return code === 2 ? 2 : 0;
  if (!interactive() && !o.copy) {
    // a pipe or a coding agent: where its words are, and an exit code a script can act on
    out(`  ${c.gray("The prompt for a coding agent")}  ${c.cyan(command("--print", r.at))}`);
    return code;
  }
  const done = await handOff(ask, r.items.filter((x) => o.all || x.score >= 40).length || 1, o, handlers(cwd, deps), { check: "Cyber Safe", again: "check again", local: true, command: command("", r.at) });
  return code === 2 ? 2 : done;
}
