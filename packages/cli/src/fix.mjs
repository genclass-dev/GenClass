// `genclass fix`: the problems GenClass found on the live site, handed to the person's coding agent to fix. It lists
// them, takes a pick (one kind, or all of them), and starts the agent in the project folder with the prompt the
// dashboard's "Copy prompt" and "Fix all" buttons copy (kinds.mjs): what was found, where, how it is usually fixed,
// the fix from the code, then the steps that reproduce it and prove the fix with GenClass's MCP server when the agent
// has it (without it, the agent skips them and sets nothing up).
//
// Invariants:
// - GenClass itself changes no code. The fix is the agent's, in the person's own session with it, where they see and
//   approve what it does. This command only starts that session (or copies or prints the prompt).
// - Nothing starts without a key press: Enter starts the agent, c copies, p prints, q stops. Piped, with --print or
//   --json, the prompt is printed and nothing else happens, so an agent can run `genclass fix --print` itself.
// - The prompt names pages and counts from the dashboard. It holds nothing from the person's code, which this
//   command never reads, and it is sent nowhere: it goes to the agent on this machine, the clipboard or the screen.
// - An agent is started only when its command is on the PATH, in the app's own folder, with the terminal handed to
//   it; when it ends, this command carries on.
// - Claude Code and Codex start with GenClass's MCP server attached for that one session (their own flags:
//   --mcp-config, -c mcp_servers...), when the folder has none configured: the prompt's proof steps work at once, with
//   nothing installed, no restart and no file written (2026-11-25: a person's agent got stuck adding the server
//   mid-session, which an agent only sees in its next session). The server is this build's pinned @genclass/mcp, run
//   by npx on this machine.

import { spawn } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { c, interactive, out, sym } from "../../runtime/bin/lib/ui.mjs";
import { appView, KINDS, n, RANGE_WORDS, whatToFix } from "./app.mjs";
import { BUILD } from "./assets.mjs";
import { fixAllPrompt, fixPrompt, infoOf, problemList } from "./kinds.mjs";
import { agentSetup } from "./views.mjs";
import { clean, good, note, PROMPT, typed, warn, width, wrap } from "./tui.mjs";

/**
 * The coding agents this command can start, in the order they are looked for: [command, name, arguments for a prompt
 * and, when given, GenClass's MCP server for that session only]. Claude Code's --mcp-config takes several values, so
 * it comes after the prompt; Codex's -c values are TOML. Cursor's, Gemini CLI's and Grok Build's commands have no such
 * flag: they get the prompt alone, which works without the server.
 *
 * Grok Build is `grok`, the terminal agent of the product that was Cursor (docs.grok.com/build, read 2026-12-17). The
 * opening prompt is its one positional argument (`grok -w --ref main "fix the flaky test"` on its Worktrees page; -p
 * answers once and exits, so it is not used here). Its docs list no flag that adds an MCP server to one session; it
 * reads the project's .mcp.json and .cursor/mcp.json itself, which is where `genclass setup` writes GenClass's server.
 * It is looked for last: nothing here has run it yet, so it does not start ahead of a command that is known to work.
 * `cursor-agent` is what those docs now call the legacy CLI; it stays while they name it.
 */
export const AGENTS = [
  ["claude", "Claude Code", (p, m) => (m ? [p, "--mcp-config", JSON.stringify({ mcpServers: { genclass: m } })] : [p])],
  ["codex", "Codex", (p, m) => (m ? ["-c", `mcp_servers.genclass.command=${JSON.stringify(m.command)}`, "-c", `mcp_servers.genclass.args=${JSON.stringify(m.args)}`, p] : [p])],
  ["cursor-agent", "Cursor", (p) => [p]],
  ["gemini", "Gemini CLI", (p) => ["-i", p]],
  ["grok", "Grok Build", (p) => [p]],
];

/** The agents that take GenClass's MCP server for one session. */
export const SESSION_MCP = new Set(["claude", "codex"]);

/**
 * GenClass's MCP server for an agent's session in `cwd` ({ command, args }, this build's pinned version), or null when
 * the folder already has it configured (a second entry of the same name would only compete with the person's own).
 * Grok Build's project file does not count: neither of the agents that take a server for one session reads it.
 */
export function sessionMcp(cwd, setup = agentSetup) {
  try {
    if (setup(cwd).files.some((f) => f !== ".grok/config.toml")) return null;
  } catch {
    /* unreadable: attach it */
  }
  return { command: "npx", args: ["-y", `@genclass/mcp@${BUILD.mcpVersion}`] };
}

/** The full path of a command on the PATH, or null. */
export function onPath(name, env = process.env, platform = process.platform) {
  const names = platform === "win32" ? [`${name}.cmd`, `${name}.exe`, `${name}.bat`] : [name];
  for (const dir of String(env.PATH ?? env.Path ?? "").split(platform === "win32" ? ";" : delimiter)) {
    if (!dir) continue;
    for (const f of names) {
      try {
        const file = join(dir, f);
        if (!statSync(file).isFile()) continue;
        if (platform !== "win32") accessSync(file, constants.X_OK);
        return file;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/** The agents installed on this machine: [{ cmd, name, args }]. `only`: a command or a name, to pick one. */
export function findAgents(only = null, find = onPath) {
  const want = only ? String(only).toLowerCase() : null;
  return AGENTS.filter(([cmd, name]) => !want || cmd === want || name.toLowerCase() === want || name.toLowerCase().split(" ")[0] === want)
    .filter(([cmd]) => find(cmd))
    .map(([cmd, name, args]) => ({ cmd, name, args }));
}

/** Puts `text` on the clipboard. Resolves whether it worked. */
export function copyText(text, platform = process.platform, run = spawn) {
  const tries = platform === "darwin" ? [["pbcopy", []]] : platform === "win32" ? [["clip", []]] : [["wl-copy", []], ["xclip", ["-selection", "clipboard"]], ["xsel", ["--clipboard", "--input"]]];
  const attempt = (i) =>
    new Promise((done) => {
      if (i >= tries.length) return done(false);
      let child;
      try {
        child = run(tries[i][0], tries[i][1], { stdio: ["pipe", "ignore", "ignore"] });
      } catch {
        return done(attempt(i + 1));
      }
      child.on("error", () => done(attempt(i + 1)));
      child.on("close", (code) => done(code === 0 ? true : attempt(i + 1)));
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(text);
    });
  return attempt(0);
}

/**
 * Starts an agent with the prompt in `cwd`, the terminal handed to it, with GenClass's MCP server for that session
 * when the agent takes one and the folder has none (sessionMcp). Resolves its exit code (null: it did not start).
 */
export function startAgent(agent, prompt, cwd, run = spawn, mcp = sessionMcp(cwd)) {
  return new Promise((done) => {
    let child;
    try {
      child = run(process.platform === "win32" ? `${agent.cmd}.cmd` : agent.cmd, agent.args(prompt, SESSION_MCP.has(agent.cmd) ? mcp : null), { cwd, stdio: "inherit" });
    } catch {
      return done(null);
    }
    child.on("error", () => done(null));
    child.on("close", (code) => done(code ?? 0));
  });
}

/** Which problem a typed word means: its number in the list, its key, or "all" (also "a"); null when none. */
export function pickProblem(list, word) {
  const w = String(word ?? "").trim().toLowerCase();
  if (!w) return null;
  if (w === "all" || w === "a") return "all";
  if (/^\d+$/.test(w)) return list[Number(w) - 1] ?? null;
  return list.find((x) => x.key === w) ?? list.find((x) => infoOf(x).name.toLowerCase() === w) ?? null;
}

function listProblems(list, shown) {
  const top = list.slice(0, shown);
  const wNum = String(top.length).length;
  top.forEach((x, i) => {
    const info = infoOf(x);
    out(`    ${c.cyan(String(i + 1).padStart(wNum))}  ${c.bold(clean(info.name, 40))}  ${c.gray(`${n(x.count)} time${x.count === 1 ? "" : "s"}${x.check ? ", visual check" : ""}`)}`);
    const pages = x.where.slice(0, 3).map((w) => clean(w.route, 40)).join(", ");
    // the dashboard's words for the same kind, so the two screens name it the same way (the 0.3.9 user stories)
    const plain = KINDS[x.key];
    const under = [plain, pages && `on ${pages}`].filter(Boolean).join(", ");
    if (under) for (const l of wrap(under, width() - 2 - 6 - wNum)) out(`    ${" ".repeat(wNum + 2)}${c.gray(l)}`);
  });
  if (list.length > shown) out(`    ${c.gray(`and ${n(list.length - shown)} more: add --all`)}`);
}

/**
 * `genclass fix [number | kind | all | <address>]` (an address: fix-page.mjs). Exit code 0; 1 when the app's numbers could not be read or the agent did
 * not start; 2 when the word after `fix` names no problem.
 * @param {{ what?: string, print?: boolean, copy?: boolean, agent?: string, all?: boolean, json?: boolean, range?: string, cwd?: string, app?: string }} o
 * @param {{ agents?: Function, start?: Function, copy?: Function }} [deps]
 */
export function fix(o = {}, deps = {}) {
  // `genclass fix shop.example.com`: a page's address (no problem's number or kind has a dot): its page check's findings
  // `genclass fix localhost:5173` too: a local page gets its own answer (fix-page.mjs isLocalPage), not "no problem localhost"
  if (typeof o.what === "string" && (o.what.includes(".") || /^(https?:\/\/)?(localhost|\[)/i.test(o.what.trim()))) return import("./fix-page.mjs").then((m) => m.fixPage(o, deps));
  const promptFor = (target, app, list, pick) => (pick === "all" ? fixAllPrompt(target.name, app.range, list) : fixPrompt(target.name, app.range, pick));
  return appView(o, deps, {
    name: "fix",
    // the prompt alone when it is asked for as text: nothing else on the screen
    plain: !!o.print || (!interactive() && !o.copy),
    json: (app, _s, target) => {
      const list = problemList(app.more.breakdowns);
      const pick = o.what ? pickProblem(list, o.what) : "all";
      return { ok: true, app: target.name, range: app.range, problems: list.map((x) => ({ key: x.key, name: infoOf(x).name, count: x.count, visual_check: x.check, pages: x.where.slice(0, 10) })), prompt: list.length && pick ? promptFor(target, app, list, pick) : null };
    },
    show: async (app, state, target) => {
      const list = problemList(app.more.breakdowns);
      const plain = !!o.print || (!interactive() && !o.copy);
      if (!list.length) {
        if (plain) process.stderr.write(`genclass fix: no problems found in the ${RANGE_WORDS[app.range] ?? app.range}\n`);
        else {
          out(`  ${c.gray(RANGE_WORDS[app.range] ?? app.range)}`);
          out();
          // rage clicks, an SDK's errors and what only recordings show have no fix prompt here; "nothing to fix" would be wrong
          const todo = whatToFix(app);
          if (todo.fix || todo.unsure) note("None of what there is to fix has a prompt here. See it with: npx genclass dashboard");
          else good("No problems found in this period, so there is nothing to fix.");
          if (app.totals.possible) note(`${n(app.totals.possible)} possible problems (lower confidence) are listed by: npx genclass problems --all`);
          out();
        }
        return 0;
      }
      let pick = o.what ? pickProblem(list, o.what) : null;
      if (o.what && !pick) {
        const said = `No problem "${clean(o.what, 40)}" in this period. Use a number from the list, a kind (${list.slice(0, 3).map((x) => x.key).join(", ")}) or all.`;
        if (plain) process.stderr.write(`genclass fix: ${said}\n`);
        else {
          warn(said);
          out();
          listProblems(list, list.length);
          out();
        }
        return 2;
      }
      if (plain) {
        out(promptFor(target, app, list, pick ?? "all"));
        return 0;
      }
      const here = state.app.token === target.token;
      out(`  ${c.gray(RANGE_WORDS[app.range] ?? app.range)}${app.demo ? c.gray(` ${sym.dot} sample data`) : ""}`);
      out();
      if (!pick) {
        out(`  ${c.bold("What GenClass found on the live site")}`);
        listProblems(list, o.all ? list.length : 8);
        out();
        if (list.length === 1) pick = list[0];
        else {
          const a = await typed(`  ${PROMPT()} ${c.gray("a number, or")} ${c.bold("Enter")} ${c.gray("for all of them ·")} ${c.bold("q")} ${c.gray("stop")} `);
          if (a === null || /^q/i.test(a)) return 0;
          pick = a === "" ? "all" : pickProblem(list, a);
          if (!pick) {
            warn(`"${clean(a, 20)}" is not in the list.`);
            out();
            return 2;
          }
        }
      }
      const prompt = promptFor(target, app, list, pick);
      const what = pick === "all" ? `all ${n(list.length)} kinds of problem` : infoOf(pick).name.toLowerCase();
      // the prompt works without GenClass's MCP server; with it, the agent can also prove each fix (Claude Code and
      // Codex get it for the session they are started in, below)
      const agentsHere = here ? (deps.agents ?? findAgents)(o.agent ?? null) : [];
      if (here && !agentSetup(state.cwd, deps.home).files.length && !(agentsHere[0] && SESSION_MCP.has(agentsHere[0].cmd))) {
        note("Your agent can fix these without GenClass's MCP server. With it, it can also replay each one and prove the fix: npx genclass setup adds it (the coding agent step), for the agent's next session.");
        out();
      }
      if (o.copy) {
        if (await (deps.copy ?? copyText)(prompt)) {
          good(`Copied the prompt for ${what}.`);
          note("Paste it to your coding agent, in the app's folder.");
        } else {
          warn("Could not reach the clipboard, so here it is:");
          out();
          out(prompt);
        }
        out();
        return 0;
      }
      const agents = agentsHere;
      if (!here) note(`This folder is not ${clean(target.name, 40)}'s. Run this in the app's folder and its coding agent can be started on the code from here.`);
      else if (!agents.length) note(o.agent ? `No ${clean(o.agent, 20)} command on this machine.` : "No coding agent's command found on this machine (claude, codex, cursor-agent, gemini, grok).");
      const agentLine = agents.length ? `${c.bold("Enter")} ${c.gray(`start ${agents[0].name} ·`)} ` : "";
      out(`  ${c.bold(`A prompt for ${what} is ready.`)}`);
      note(`It tells the agent what was found, where, how it is usually fixed, and how to reproduce it and prove the fix. GenClass changes no code: the agent does, with you watching.`);
      const a = await typed(`  ${PROMPT()} ${agentLine}${c.bold("c")} ${c.gray("copy ·")} ${c.bold("p")} ${c.gray("print ·")} ${c.bold("q")} ${c.gray("stop")} `);
      if (a === null || /^q/i.test(a)) return 0;
      if (/^p/i.test(a)) {
        out();
        out(prompt);
        out();
        return 0;
      }
      if (/^c/i.test(a) || !agents.length) {
        if (await (deps.copy ?? copyText)(prompt)) {
          good("Copied the prompt.");
          note("Paste it to your coding agent, in the app's folder.");
        } else {
          warn("Could not reach the clipboard, so here it is:");
          out();
          out(prompt);
        }
        out();
        return 0;
      }
      out();
      out(`  ${c.gray(sym.arrow)} Starting ${c.bold(agents[0].name)} in this folder, with the prompt${SESSION_MCP.has(agents[0].cmd) && sessionMcp(state.cwd) ? " and GenClass's MCP server for this session (nothing is installed)" : ""}.`);
      note("When you leave it, you are back here.");
      out();
      // the terminal is the agent's until it ends
      await new Promise((r) => setTimeout(r, 30));
      const code = await (deps.start ?? startAgent)(agents[0], prompt, state.cwd);
      out();
      if (code === null) {
        warn(`${agents[0].name} did not start. The prompt, to paste by hand:`);
        out();
        out(prompt);
        out();
        return 1;
      }
      good(`Back from ${agents[0].name}.`);
      note("A fix shows here once it is deployed and the live site has been used again.");
      out(`  ${c.gray("What is left:")} ${c.cyan("npx genclass problems")}`);
      out();
      return 0;
    },
  });
}
