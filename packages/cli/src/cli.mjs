// The `genclass` command's arguments: which command runs, and its help. Loaded by main.mjs after it has named this
// CLI to the runtime CLI's modules (packages/runtime/bin/lib), which every command here reuses.
//
// Invariants:
// - One way in: `genclass` with no command shows where the project stands and, on a terminal, walks the next step.
//   Every other command is a part of that walk that can also be run alone.
// - `login`, `logout`, `whoami`, `connect`, `init` and `scan` are the runtime CLI's own commands: this file hands
//   them their arguments. `genclass login` only signs in (the runtime login with --no-connect), says in one line that
//   the command works on the account's plan (no card: the setup comes first), and offers to connect this folder's app. `remove` is the runtime CLI's,
//   followed by what this command's other steps wrote (remove.mjs). `dashboard` is this command's own view
//   (app.mjs); signed out, in a folder with an app's private link, it prints that link (the runtime CLI's own).
//   `recordings`, `recording`, `live` and `heatmap` are Live Watch, Recordings and the Heatmap in the terminal (watch.mjs);
//   `brief` puts what goes wrong into one list with the code behind each (brief.mjs), and
//   `sessions` reads every recorded visit at once (sessions.mjs), and `logout` deletes what it kept on this machine.
//   `recordings`, `recording`, `live` and `heatmap` are Live Watch, Recordings and the Heatmap in the terminal (watch.mjs).
//   `issues`, `issue`, `resolve`, `ignore`, `reopen`, `traces`, `trace`, `speed`, `logs`, `monitors` (`add`,
//   `remove`), `releases` and `sourcemaps` (`upload`, `delete`) are the platform in the terminal (platform.mjs);
//   `migrate sentry` moves an app from Sentry side by side (migrate.mjs), and `remove` takes out the .env lines it
//   wrote. `sourcemaps upload` with GENCLASS_SECRET_KEY set is CI's: the app's secret key is its sign-in, so neither
//   the sign-in nor the plan gate is asked for.
// - Every command works with a free account since genclass.dev's plans.json version 10 (2026-12-04); plans differ in
//   apps, history, model runs and team. SETUP_COMMANDS need only the sign-in (paywall.mjs requireSignIn), and every
//   other command but FREE_COMMANDS passes paywall.mjs requirePro first (signed out: the sign-in, free; then the
//   server's answer), the home's commands (ctx.nested) included. A server that still sells the command (cli.paid
//   false) keeps its paywall there, and the walk (`genclass`, `setup`) has that plan as its own step once the setup's
//   steps are done (state.mjs; the owner's calls, 2026-11-13 and 2026-11-24).
// - What the website gives without an account, the command gives too (the owner's call, 2026-11-25, after a visitor
//   would not start a trial before getting a sample fixed): `scan <url>` and `fix <url>` need no sign-in.
//   genclass.dev decides what they see: without an account the score and the three worst findings in full, signed in
//   all of them.
// - Every opt-out keeps working without a sign-in or a plan (AGENTS.md rule 8): `init --no-telemetry`, `init --telemetry` and
//   `init --no-analytics` on an app that has GenClass change only that option, and pass without the gate; so does
//   `analytics off`, the same switch by its short name.
// - A command's own usage errors come before the gate: nothing is asked of genclass.dev for words that are wrong.
// - Nothing here reads the network but that gate, and nothing reads a file but the two checks before it (whether
//   the app has GenClass, for the opt-out; its private dashboard link, signed out): it parses and dispatches.

import { hostConfig } from "../../runtime/bin/lib/host.mjs";
import { c, err, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { BUILD } from "./assets.mjs";
import { width, wrap } from "./tui.mjs";

/** The help's sections: [heading, [command, what it does]...]; usage() lays them out for the terminal's width. */
const HELP = [
  [null, [
    ["npx genclass", "the command's prompt, for commands and questions (the first time in a folder, the setup first)"],
    ["npx genclass setup", "the guided setup, any time, to add or change a part (--yes: no questions, for a coding agent; --no-analytics, --no-watch: add GenClass without visitor analytics or without Live Watch, which are on otherwise)"],
    ["npx genclass onboard <code>", "the whole setup in one go, with the code from Get started on genclass.dev, which shows each step as it runs"],
    ["npx genclass status", "what is done, what is next (--all: every part; --json)"],
  ]],
  ["See", [
    ["npx genclass brief", "what goes wrong on your live site, the worst first, with the file and line behind each one: where a coding agent starts (brief 1: one in full, with what the visitor did; brief /page; --since <commit or day>: is it gone since the fix; --range, --all, --json)"],
    ["npx genclass dashboard", "your app, whole: what to fix, what goes well, visitors, agent, GitHub App"],
    ["npx genclass problems", "every problem found, by kind and page, and what GenClass did about it"],
    ["npx genclass analytics", "visitors: visits, pages, time, where they come from, what they click (one part in full: analytics pages | sources | devices | clicks | paths | funnels; analytics on | off: count this app's visitors, or stop)"],
    ["npx genclass events", "the latest events, one per line (--all: each one's mode and trigger)"],
    ["npx genclass recordings", "recorded visits, newest first (recording <number or id>: one visit as a story, what they clicked and what did not answer)"],
    ["npx genclass sessions", 'every recorded visit read at once: where visits end, clicks that did nothing, what they ran into (sessions ends | dead | problems | pages | paths | list; sessions /page; sessions funnel /a /b; sessions find "words"; sessions read <id>; --page, --place, --device, --clicked, --with dead | rage | error | finding, --min-clicks, --from, --to, --only and --skip <file of visit ids>, --out visits.jsonl)'],
    ["npx genclass live", "who is on your site right now (Live Watch; live on | off: record this app's visits for it, or stop)"],
    ["npx genclass heatmap", "where visitors click, and every page's FCP and LCP, with what to fix and the prompt for your coding agent (heatmap /page; --device phone; --range 24h | 7d | 30d; --print, --copy)"],
    ["npx genclass health", "how GenClass itself runs on your pages (--all: every breakdown)"],
    ["npx genclass report", "the period as Markdown (--out report.md)"],
    ["npx genclass export", "every stored event, as a file (--from, --to, --format csv, --out)"],
  ]],
  ["Monitor", [
    ["npx genclass issues", "the errors your app reported, grouped, the most affected first (--all, --resolved, --ignored)"],
    ["npx genclass issue <id>", "one error: its stack with the source lines, what happened before it, its trace; hands the fix to your coding agent (--print, --copy)"],
    ["npx genclass resolve <id>", "mark an issue resolved (--release <name>: the release with the fix); ignore <id>, reopen <id>. A number is a row of the list issues shows: after --resolved, --ignored or --all there, add the same flag, as in npx genclass reopen 1 --resolved"],
    ["npx genclass traces", "requests and jobs, step by step, the newest first (--slow, --errors; trace <id>: one as a waterfall with its measured checks)"],
    ["npx genclass speed", "Web Vitals per page with their causes, the slowest routes, and what got slower with a release (--range, --device phone)"],
    ["npx genclass logs [words]", "log lines, newest first; words search them (--level warn)"],
    ["npx genclass monitors", "scheduled jobs and uptime checks (monitors add <address> --every 5 | monitors remove <name>)"],
    ["npx genclass releases", "each release's sessions, crash-free rate and share of the last day"],
    ["npx genclass sourcemaps", "uploaded source maps (sourcemaps upload <dir> --release <name>; from CI with GENCLASS_SECRET_KEY, the app's secret key; sourcemaps delete <id>)"],
    ["npx genclass symbols", "make crashes of an Android, iPhone, iPad, Mac or Apple TV app show the function, file and line: reads this project's release build (Gradle's mapping.txt, the newest Xcode archive), or the build you name, and sends its names and line numbers, never your source"],
    ["npx genclass migrate sentry", "keep Sentry and see its errors here too: what was found, the plan, the DSN line for each variable (--dry-run)"],
  ]],
  ["Act", [
    ["npx genclass fix", "hand a problem to your coding agent (fix 2 | fix stale | fix all; --print, --copy, --agent claude | codex | cursor-agent | gemini | grok)"],
    ["npx genclass fix <address>", "the page check's findings for one page, to your coding agent: no account needed, the three worst in full (signed in: all of them)"],
    ['npx genclass ask "..."', "ask about your app in plain words; the model answers from its numbers"],
    ["npx genclass suggest [url]", "what your app is missing, most important first (--yes, --no-model, --all; the site read's limits: --max-requests, --concurrency, --gap-ms)"],
    ["npx genclass scan <url>", "check one page on genclass.dev's page check: its score and the three worst problems, no account needed (signed in: all of them; --local: on this machine)"],
    ["npx genclass site <address>", "the site check: your site's pages from that address, their links, buttons and accessibility, signed in with a test account if you like (--user, --login-page, --out; --allow-writes=test-environment for a copy you marked a test environment)"],
  ]],
  ["Connect", [
    ["npx genclass connections", "where alerts go (Slack, Sentry, PostHog, Datadog, a webhook), GitHub, agent (connections add | test | on | off | remove <kind>)"],
    ["npx genclass agent", "your coding agent: is it connected, what it did (agent link: give it the live site's numbers)"],
    ["npx genclass funnels", 'funnels (funnels add "Name" /a /b /c | funnels remove "Name")'],
  ]],
  ["Just for fun", [
    ["npx genclass wrapped", "AI Wrapped: your year in AI (Claude Code, Codex, Cursor, Gemini CLI and more), read on this computer and opened in the browser. No account; nothing is uploaded (--import <ChatGPT or Claude export>, --last)"],
  ]],
  ["Account", [
    ["npx genclass apps", 'your apps (apps new "Name")'],
    ["npx genclass plan", "your plan, its limits and what is used (--open: billing in the browser)"],
    ["npx genclass upgrade", "a bigger plan, in the browser: more apps, history and model runs"],
    ["npx genclass profile", "your account and plan, as numbered choices"],
    ["npx genclass team", "who is on the plan (team invite)"],
    ["npx genclass login", "sign in (logout, whoami)"],
    ["npx genclass remove", "take GenClass out of this app again"],
  ]],
];

/**
 * The help, laid out for `cols` columns (the terminal's): a command and its words side by side on a wide terminal,
 * the words under the command on a narrow one (58 columns and up), every line within `cols`.
 */
export function usage(cols = width()) {
  const w = Math.max(40, cols - 2);
  const lines = [];
  const text = (t, indent = "") => {
    for (const l of wrap(t, w - indent.length)) lines.push(`${indent}${l}`);
  };
  text("genclass: GenClass in your terminal. Set it up, see what it finds, have it fixed.");
  lines.push("");
  text("Looking for a bug to fix, or a coding agent? Start with npx genclass brief: what goes wrong for visitors of the live site, the worst first, with the file and line behind each.", "  ");
  lines.push("");
  text("Every command works with a free genclass.dev account; scan <url> and fix <url> need none. Plans differ in apps, history, model runs and team: https://genclass.dev/pricing.", "  ");
  const side = w >= 78;
  const col = 30;
  for (const [head, rows] of HELP) {
    lines.push("");
    if (head) lines.push(`  ${head}`);
    for (const [cmd, what] of rows) {
      if (side) {
        const words = wrap(what, w - col);
        lines.push(`  ${cmd.padEnd(col - 2)}${words[0] ?? ""}`);
        for (const l of words.slice(1)) lines.push(`${" ".repeat(col)}${l}`);
      } else {
        lines.push(`  ${cmd}`);
        for (const l of wrap(what, w - 6)) lines.push(`      ${l}`);
      }
    }
  }
  lines.push("");
  text("Options: --app <name>  --range 24h|7d|30d|90d|180d|1y  --all  --json  --cwd <dir>  --yes  --no-browser  --help  --version", "  ");
  lines.push("");
  text('Run it in your web app\'s folder. Setup keeps the command in your project (package.json), so npx genclass runs it for everyone who installs it; "npm install -g genclass" makes it just "genclass". Every part GenClass sets up is listed by "npx genclass status --all". Docs: https://genclass.dev/docs/cli', "  ");
  return lines.join("\n");
}

/** The help at the default width (80 columns), for tests and anything that wants it as one string. */
export const USAGE = usage(80);

/**
 * One command's part of the help, for `genclass <command> --help` and a wrong option: a coding agent that gets one
 * option wrong should not have to read all of it. The whole help when the command is not in it.
 */
export function usageOf(cmd, cols = width()) {
  const rows = HELP.flatMap(([, r]) => r).filter(([line]) => line.split(" ").slice(2)[0] === cmd);
  if (!cmd || !rows.length) return usage(cols);
  const w = Math.max(40, cols - 2);
  return [...rows.flatMap(([line, what]) => [`  ${line}`, ...wrap(what, w - 6).map((l) => `      ${l}`)]), "", ...wrap("Options: --app <name>  --range 24h|7d|30d|90d|180d|1y  --all  --json  --cwd <dir>. Every command: npx genclass help", w - 2).map((l) => `  ${l}`)].join("\n");
}

const BOOL = { yes: "yes", y: "yes", json: "json", "no-browser": "noBrowser", "no-model": "noModel", "no-analytics": "noAnalytics", "no-watch": "noWatch", all: "all", help: "help", h: "help", version: "version", v: "version", open: "open", print: "print", copy: "copy", resolved: "resolved", ignored: "ignored", slow: "slow", errors: "errors", "dry-run": "dryRun" };
const VALUE = { cwd: "cwd", url: "url", app: "app", range: "range", from: "from", to: "to", format: "format", out: "out", agent: "agent", user: "user", "login-page": "loginPage", device: "device", "max-requests": "maxRequests", concurrency: "concurrency", "gap-ms": "gapMs", "allow-writes": "allowWrites", page: "page", place: "place", clicked: "clicked", with: "with", "min-clicks": "minClicks", only: "only", skip: "skip", level: "level", release: "release", every: "every", since: "since" };
/** Flags only one command takes: given to another, they are an unknown option there. */
const ONLY = { maxRequests: ["suggest", "--max-requests"], concurrency: ["suggest", "--concurrency"], gapMs: ["suggest", "--gap-ms"], allowWrites: ["site", "--allow-writes"], page: ["sessions", "--page"], place: ["sessions", "--place"], clicked: ["sessions", "--clicked"], with: ["sessions", "--with"], minClicks: ["sessions", "--min-clicks"], only: ["sessions", "--only"], skip: ["sessions brief", "--skip"], since: ["brief", "--since"] };

/** The flags this file knows, and what is left ({ o, rest }); an unknown flag stays in `rest` for the command it is for. */
export function parseArgs(argv) {
  const o = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const eq = a.startsWith("--") ? a.indexOf("=") : -1;
    const key = a.startsWith("-") ? (eq > 0 ? a.slice(0, eq) : a).replace(/^--?/, "") : null;
    if (key && BOOL[key] && eq < 0) o[BOOL[key]] = true;
    else if (key && VALUE[key]) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v === "") return { o, rest, error: `--${key} needs a value` };
      o[VALUE[key]] = v;
    } else rest.push(a);
  }
  return { o, rest };
}

/**
 * Runs the command line. Returns the exit code. `ctx.nested`: called from the home (home.mjs), so the setup walk
 * does not open a second home when it ends.
 */
export async function run(argv, ctx = {}) {
  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : null;
  const args = cmd ? argv.slice(1) : argv;

  // a command asks genclass.dev first whether it runs for the account (paywall.mjs requirePro: every plan's since
  // plans.json version 10), once its words are known to be right. Not: signing in and out, the plan, help, the
  // version, status (where things stand), remove, and the walk, whose own plan step comes once the setup is done. The setup's own commands
  // (SETUP_COMMANDS) need the sign-in only (paywall.mjs requireSignIn). A command typed in the home asks too: the
  // home opens on q at any step, the sign-in's included (once Pro is seen, it is not asked again)
  const asksHelp = args.some((a) => ["--help", "-h", "--version", "-v"].includes(a));
  const paid = async (setupOnly = SETUP_COMMANDS.includes(cmd)) => {
    if (asksHelp || FREE_COMMANDS.includes(cmd)) return 0;
    const h = hostConfig();
    if (h.error) {
      err(`genclass: ${h.error}`);
      return 2;
    }
    const paywall = await import("./paywall.mjs");
    return setupOnly ? paywall.requireSignIn(parseArgs(args).o) : paywall.requirePro(parseArgs(args).o);
  };

  // the runtime CLI's own commands, with their own flags and help
  if (cmd === "login" && !args.some((a) => a === "--help" || a === "-h")) {
    // a sign-in from before the command could show dashboards: "already signed in" would be a dead end for
    // `genclass dashboard`, which sends people here, so it is approved once more instead
    const again = await (await import("./app.mjs")).signInAgain(parseArgs(args).o);
    if (again !== null) return again;
  }
  // an app that login, connect or init put in the account opens its plan page next (actions.mjs planNow)
  const i = args.indexOf("--cwd");
  const po = { cwd: i >= 0 ? args[i + 1] : undefined, yes: args.includes("--yes") || args.includes("-y"), json: args.includes("--json"), noBrowser: args.includes("--no-browser") };
  const thenPlan = async (code) => {
    if (code !== 0) return code;
    await (await import("./actions.mjs")).planNow({ ...po, announce: true }).catch(() => "none");
    return code;
  };
  if (cmd === "logout" && !asksHelp) (await import("./sessions.mjs")).forgetVisits();
  if (["logout", "whoami"].includes(cmd)) return (await import("../../runtime/bin/lib/login.mjs")).run(cmd, args);
  if (cmd === "login") {
    // the sign-in only; then where the plan stands, in one line (paywall.mjs afterLogin: no card, the setup comes
    // first); then this folder's app is offered to the account (the runtime login's own question), on any plan
    const login = await import("../../runtime/bin/lib/login.mjs");
    const noConnect = args.includes("--no-connect");
    // on a terminal the sign-in is the setup's own step, so it looks like the rest of genclass (the 0.3.9 user
    // stories: typed in the prompt it was the runtime CLI's screen, which says "Ctrl-C to cancel"); other options
    // (--json, --host, ...) go to the runtime CLI's login
    const plain = args.every((a, i) => ["--cwd", "--no-connect", "--no-browser"].includes(a) || args[i - 1] === "--cwd");
    const code = !asksHelp && plain && interactive() ? await ownLogin(po) : await login.run(cmd, noConnect || asksHelp ? args : [...args, "--no-connect"]);
    if (code !== 0 || asksHelp) return code;
    await (await import("./paywall.mjs")).afterLogin(po).catch(() => true);
    return thenPlan(noConnect ? code : await afterSignIn(po, args, login).catch(() => 1));
  }
  if (cmd === "remove") return (await import("./remove.mjs")).remove(args);
  // AI Wrapped: read on this machine, no account and no network (wrapped.mjs)
  if (cmd === "wrapped") return (await import("./wrapped.mjs")).wrapped(args);
  // the whole setup in one go, with the code Get started gives (setup.mjs onboard): the code is its sign-in
  if (cmd === "onboard" && !asksHelp) {
    const h = hostConfig();
    if (h.error) {
      err(`genclass: ${h.error}`);
      return 2;
    }
    const words = args.filter((a, k) => !a.startsWith("-") && args[k - 1] !== "--cwd");
    if (words.length > 1) {
      err(`genclass onboard: one code, from genclass.dev/account/get-started\n\n${usageOf(cmd)}`);
      return 2;
    }
    return (await import("./setup.mjs")).onboard(words[0] ?? null, { cwd: po.cwd, noBrowser: po.noBrowser, noAnalytics: args.includes("--no-analytics"), noWatch: args.includes("--no-watch") });
  }
  if (["connect", "init", "scan", "audit"].includes(cmd)) {
    // words the command does not take: its own usage error, before anything is asked of genclass.dev
    if (!asksHelp && !(await argsRight(cmd, args))) {
      if (cmd === "connect") return (await import("../../runtime/bin/lib/login.mjs")).run(cmd, args);
      if (cmd === "init") return (await import("../../runtime/bin/lib/init.mjs")).run(cmd, args);
      return (await import("../../runtime/bin/lib/scan.mjs")).run(cmd, args);
    }
    // the opt-out the setup prints works for everyone (AGENTS.md rule 8): on an app with GenClass in it, init
    // --no-telemetry (or --telemetry, to undo it) changes that one option, here on this machine
    const optOut = cmd === "init" && telemetryOnly(args) && !(await import("../../runtime/bin/lib/init.mjs")).inspectProject({ cwd: po.cwd }).fresh;
    // a page check needs no account, as on the website: genclass.dev sends the free view without one (the score, the
    // 3 worst) and all of it signed in
    const gate = optOut || cmd === "scan" || cmd === "audit" ? 0 : await paid();
    if (gate !== 0) {
      if (cmd !== "scan" && cmd !== "audit") return gate;
      // a scan's exit code 1 means "problems found": a scan that did not run ends with 2, and says where the page
      // check is free
      if (!po.json && gate === 1) {
        const { REPORT_PAGE } = await import("../../runtime/bin/lib/scan.mjs");
        out(`  ${c.gray("The page check, on the website")}`);
        out(`    ${c.cyan(REPORT_PAGE)}`);
        out();
      }
      return 2;
    }
  }
  if (cmd === "connect") return thenPlan(await (await import("../../runtime/bin/lib/login.mjs")).run(cmd, args));
  if (cmd === "init") {
    const { inspectProject, run: init } = await import("../../runtime/bin/lib/init.mjs");
    const here = () => {
      try {
        return inspectProject({ cwd: po.cwd });
      } catch {
        return null;
      }
    };
    const fresh = !asksHelp && !!here()?.fresh;
    const code = await init(cmd, args);
    // a fresh app keeps the command, as with the setup (status names init for that step): asked, as init asks its own
    if (code === 0 && fresh && !["--no-install", "--dry-run", "--no-network"].some((a) => args.includes(a))) {
      const now = here();
      if (now && !now.fresh) await (await import("./repo.mjs")).offerCommand(now.cwd, { yes: po.yes });
    }
    return thenPlan(code);
  }
  if (cmd === "scan" || cmd === "audit") {
    // this command carries no copy of the runtime's script-tag build, so the page check runs on genclass.dev unless asked otherwise
    const withHost = args.includes("--local") || args.includes("--hosted") || args.includes("--help") ? args : [...args, "--hosted"];
    return (await import("../../runtime/bin/lib/scan.mjs")).run(cmd, withHost);
  }

  const { o, rest, error } = parseArgs(args);
  if (error) {
    err(`genclass: ${error}\n\n${usageOf(cmd)}`);
    return 2;
  }
  for (const [key, [only, flag]] of Object.entries(ONLY)) {
    if (o[key] !== undefined && !only.split(" ").includes(cmd)) {
      err(`genclass: unknown option ${c.bold(flag)}${cmd ? ` for ${cmd}` : ""} (it is for npx genclass ${only.replace(" ", " and ")})\n\n${usageOf(cmd)}`);
      return 2;
    }
  }
  if (o.version || cmd === "version") {
    out(`genclass ${BUILD.version}`);
    out(`installs @genclass/runtime ${BUILD.runtimeVersion}, @genclass/mcp ${BUILD.mcpVersion}`);
    return 0;
  }
  if (o.help || cmd === "help") {
    out(usageOf(cmd === "help" ? (rest[0] ?? null) : cmd));
    return 0;
  }
  const h = hostConfig();
  if (h.error) {
    err(`genclass: ${h.error}`);
    return 2;
  }
  const runSuggest = async (so) => (await import("./suggest/index.mjs")).suggest(so);
  // on Free, a command run on its own ends with one line saying so, and the way up (the home says it after each)
  const upsold = async (code, line = true) => {
    const c0 = await code;
    if (line && !ctx.nested && !o.json && !o.yes && interactive()) {
      try {
        await (await import("./manage.mjs")).freeLine(o);
      } catch {
        /* best effort */
      }
    }
    return c0;
  };
  if (cmd === "suggest") {
    const url = o.url ?? rest.find((a) => !a.startsWith("-")) ?? null;
    const unknown = rest.filter((a) => a.startsWith("-"));
    if (unknown.length) {
      err(`genclass suggest: unknown option ${unknown[0]}\n\n${usageOf(cmd)}`);
      return 2;
    }
    // the site read's limits (suggest/site.mjs SITE_LIMITS): whole numbers within its bounds, else a usage error
    const { SITE_BOUNDS } = await import("./suggest/site.mjs");
    const limits = {};
    for (const [key, [flag, min, max]] of Object.entries(SITE_BOUNDS)) {
      if (o[key] === undefined) continue;
      const n = Number(o[key]);
      if (!Number.isInteger(n) || n < min || n > max) {
        err(`genclass suggest: ${flag} must be a whole number from ${min} to ${max}`);
        return 2;
      }
      limits[key] = n;
    }
    const gate = await paid();
    if (gate !== 0) return gate;
    return upsold(runSuggest({ ...o, url, ...(Object.keys(limits).length ? { limits } : {}) }));
  }
  if (cmd !== null && !COMMANDS.includes(cmd)) {
    const near = nearest(cmd);
    // the way on, not the whole help: a coding agent that mistypes a word reads (and pays for) every line of it
    const ways = [[`npx genclass brief`, "what goes wrong on the live site, with the code behind it"], [`npx genclass ask "..."`, "a question about your app, in plain words"], [`npx genclass help`, "every command"]];
    err(`genclass: unknown command ${c.bold(cmd.slice(0, 60))}${near ? `. Did you mean ${c.cyan(`npx genclass ${near}`)}?` : ""}\n\n${ways.map(([a, b]) => `  ${c.cyan(a.padEnd(24))}${b}`).join("\n")}`);
    return 2;
  }
  // the commands that take words after their name: sections, picks, subcommands, a question
  const words = rest.filter((a) => !a.startsWith("-"));
  const flags = rest.filter((a) => a.startsWith("-"));
  const WORDY = ["analytics", "fix", "ask", "connections", "agent", "funnels", "apps", "team", "site", "recording", "sessions", "brief", "live", "heatmap", "issue", "resolve", "ignore", "reopen", "trace", "logs", "monitors", "sourcemaps", "symbols", "migrate"];
  if (flags.length || (words.length && !WORDY.includes(cmd))) {
    const bad = flags[0] ?? words[0];
    err(`genclass: unknown ${bad.startsWith("-") ? "option" : "command"} ${c.bold(bad)}\n\n${usageOf(cmd)}`);
    return 2;
  }
  // the words of the commands that take them, before anything is asked of genclass.dev
  const { ANALYTICS_SECTIONS } = cmd === "analytics" ? await import("./views.mjs") : { ANALYTICS_SECTIONS: [] };
  // `analytics on | off` and `live on | off`: the switches for this folder's app (actions.mjs switchOption)
  const toggle = (cmd === "analytics" || cmd === "live") && (words[0] === "on" || words[0] === "off") ? words[0] : null;
  if (cmd === "analytics" && words[0] && !toggle && !ANALYTICS_SECTIONS.includes(words[0])) {
    err(`genclass analytics: there is no part ${c.bold(words[0])}. The parts: ${ANALYTICS_SECTIONS.join(", ")}; and ${c.cyan("analytics on")} or ${c.cyan("analytics off")}`);
    return 2;
  }
  if (cmd === "live" && words.length && !toggle) {
    err(`genclass live: there is no ${c.bold(words[0])}. Try ${c.cyan("npx genclass live")}, or ${c.cyan("live on")} and ${c.cyan("live off")} for this folder's app`);
    return 2;
  }
  const flip = async (on) => (await import("./actions.mjs"))[cmd === "live" ? "switchWatch" : "switchAnalytics"](on, o);
  // off is an opt-out: like init --no-telemetry it works for everyone, with no sign-in and no Pro (AGENTS.md rule 8)
  if (toggle === "off") return flip(false);
  // on is the setup's switch (init --analytics, --watch): the sign-in, no Pro
  if (toggle === "on") {
    const gate = await paid(true);
    if (gate !== 0) return gate;
    return flip(true);
  }
  if (cmd === "agent" && words[0] && words[0] !== "link") {
    err(`genclass agent: there is no ${c.bold(words[0])}. Try ${c.cyan("npx genclass agent")} or ${c.cyan("npx genclass agent link")}`);
    return 2;
  }
  if (cmd === "site" && (words.length !== 1 || !(await import("./fix-page.mjs")).isAddress(words[0]))) {
    err(`genclass site: give your site's address, once. Try ${c.cyan("npx genclass site shop.example.com")}`);
    return 2;
  }
  // a government site, or --allow-writes with another value: before anything is asked of genclass.dev
  if (cmd === "site") {
    const wrong = (await import("./site.mjs")).siteWordsError(words[0], o.allowWrites);
    if (wrong) {
      err(`genclass site: ${wrong}`);
      return 2;
    }
  }
  // one visit: its number in the list, its id (or the start of it), or "latest"
  if (cmd === "recording" && (words.length > 1 || (words[0] && !/^(\d{1,3}|[0-9a-f]{4,16}|latest|last)$/i.test(words[0])))) {
    err(`genclass recording: name one visit by its number in ${c.cyan("npx genclass recordings")}, or by its id. Try ${c.cyan("npx genclass recording 1")}`);
    return 2;
  }
  if (cmd === "sessions") {
    const wrong = (await import("./sessions.mjs")).sessionsWordsError(o, words);
    if (wrong) {
      err(`genclass sessions: ${wrong}`);
      return 2;
    }
  }
  if (cmd === "brief") {
    const wrong = (await import("./brief.mjs")).briefWordsError(o, words);
    if (wrong) {
      err(`genclass brief: ${wrong}`);
      return 2;
    }
  }
  // one page, as the dashboard names it (a path), and a device the recorder knows
  if (cmd === "heatmap" && (words.length > 1 || (words[0] && !words[0].startsWith("/")))) {
    err(`genclass heatmap: name one page by its path. Try ${c.cyan("npx genclass heatmap /")}`);
    return 2;
  }
  if (cmd === "heatmap" && o.device && !["desktop", "phone", "mobile", "tablet"].includes(String(o.device).toLowerCase())) {
    err(`genclass heatmap: --device is desktop, phone or tablet`);
    return 2;
  }
  // the platform's commands (platform.mjs, migrate.mjs): each flag on the commands that take it, the words they take
  const usageErr = (text) => {
    err(`genclass ${cmd}: ${text}`);
    return 2;
  };
  // --resolved and --ignored (and --all, every command's) name the list of `issues` that a number counts in, so the
  // commands that take an issue's number take them too (platform.mjs findIssue)
  const ISSUE_CMDS = ["issues", "issue", "resolve", "ignore", "reopen"];
  const OWN = { resolved: ISSUE_CMDS, ignored: ISSUE_CMDS, slow: ["traces"], errors: ["traces"], dryRun: ["migrate"], level: ["logs"], release: ["resolve", "sourcemaps"], every: ["monitors"] };
  const FLAG = { resolved: "--resolved", ignored: "--ignored", slow: "--slow", errors: "--errors", dryRun: "--dry-run", level: "--level", release: "--release", every: "--every" };
  const stray = Object.keys(OWN).find((k) => o[k] !== undefined && !OWN[k].includes(cmd));
  if (stray) return usageErr(`${FLAG[stray]} is for ${OWN[stray].length > 2 ? `genclass ${OWN[stray].join(", ")}` : OWN[stray].map((x) => `genclass ${x}`).join(" and ")}`);
  if (ISSUE_CMDS.includes(cmd) && [o.all, o.resolved, o.ignored].filter(Boolean).length > 1) return usageErr("one of --all, --resolved and --ignored");
  if (cmd === "traces" && o.slow && o.errors) return usageErr("one of --slow and --errors");
  const ISSUE_WORD = /^(\d{1,3}|[0-9a-f]{4,16})$/i;
  // the list a number counts in: the flag's, else the open one (reopen's: every status)
  const listFlag = o.resolved ? " --resolved" : o.ignored ? " --ignored" : o.all ? " --all" : "";
  const listCmd = `npx genclass issues${listFlag || (cmd === "reopen" ? " --all" : "")}`;
  if (cmd === "issue" && (words.length > 1 || (words[0] && !ISSUE_WORD.test(words[0])))) return usageErr(`name one issue by its number in ${c.cyan(listCmd)}, or by its id. Try ${c.cyan(`npx genclass issue 1${listFlag}`)}`);
  if (["resolve", "ignore", "reopen"].includes(cmd) && (words.length !== 1 || !ISSUE_WORD.test(words[0]))) return usageErr(`name one issue by its number in ${c.cyan(listCmd)}, or by its id. Try ${c.cyan(`npx genclass ${cmd} 1${listFlag}`)}`);
  if (cmd === "trace" && (words.length > 1 || (words[0] && !/^[0-9a-f]{6,32}$/i.test(words[0])))) return usageErr(`name one trace by its id from ${c.cyan("npx genclass traces")}`);
  if (cmd === "logs" && o.level && !["fatal", "error", "warning", "warn", "info", "debug", "trace"].includes(String(o.level).toLowerCase())) return usageErr("--level is fatal, error, warn, info, debug or trace");
  if (cmd === "speed" && o.device && !["desktop", "phone", "mobile", "tablet"].includes(String(o.device).toLowerCase())) return usageErr("--device is desktop, phone or tablet");
  if (["speed", "releases"].includes(cmd) && o.range && !["24h", "7d", "30d", "90d", ...(cmd === "speed" ? ["180d", "1y"] : [])].includes(o.range)) return usageErr(`--range is 24h, 7d, 30d${cmd === "speed" ? ", 90d, 180d or 1y" : " or 90d"}`);
  if (cmd === "monitors" && words.length) {
    if (words[0] === "add" && (words.length !== 2 || !/^https:\/\/\S+$/i.test(words[1]))) return usageErr(`give one https address on your site. Try ${c.cyan("npx genclass monitors add https://example.com/health")}`);
    if (words[0] === "remove" && (words.length !== 2 || !/^[a-z0-9_-]{1,64}$/.test(words[1]))) return usageErr(`name one monitor as ${c.cyan("npx genclass monitors")} lists it`);
    if (!["add", "remove"].includes(words[0])) return usageErr(`there is no ${c.bold(words[0])}. Try ${c.cyan("npx genclass monitors")}, ${c.cyan("monitors add <address>")} or ${c.cyan("monitors remove <name>")}`);
  }
  if (o.every !== undefined && !(words[0] === "add" && /^\d{1,2}$/.test(String(o.every)) && Number(o.every) >= 1 && Number(o.every) <= 60)) return usageErr("--every is a number of minutes from 1 to 60, with monitors add");
  if (cmd === "sourcemaps" && words.length) {
    if (words[0] === "upload" && words.length !== 2) return usageErr(`name the build's folder. Try ${c.cyan("npx genclass sourcemaps upload dist")}`);
    if (words[0] === "delete" && (words.length !== 2 || !/^[0-9a-f]{32}$/.test(words[1]))) return usageErr(`name one map by its id from ${c.cyan("npx genclass sourcemaps")}`);
    if (!["upload", "delete"].includes(words[0])) return usageErr(`there is no ${c.bold(words[0])}. Try ${c.cyan("npx genclass sourcemaps upload dist")}`);
  }
  if (cmd === "sourcemaps" && o.release !== undefined && words[0] !== "upload") return usageErr("--release is for sourcemaps upload");
  if (cmd === "symbols" && words.length > 1) return usageErr(`name one build. Try ${c.cyan("npx genclass symbols path/to/mapping.txt")} or ${c.cyan("path/to/App.xcarchive")}, or ${c.cyan("npx genclass symbols")} for the newest one`);
  if (cmd === "migrate" && (words.length > 1 || (words[0] && words[0].toLowerCase() !== "sentry"))) return usageErr(`GenClass moves apps from Sentry. Try ${c.cyan("npx genclass migrate sentry")}`);
  // signed out, the runtime CLI's own command still knows an app's private dashboard link (.genclass.local): it is
  // printed as before, with no sign-in and no Pro (it is on this machine already)
  const fallback = async () => (await import("../../runtime/bin/lib/login.mjs")).run("dashboard", [...(o.cwd ? ["--cwd", o.cwd] : []), ...(o.open ? ["--open"] : [])]);
  if (cmd === "dashboard" && !o.json && !o.app && (await privateLinkHere(o.cwd))) return fallback();
  // `fix <address>` needs no account, as the page check on the website: the three worst findings without one, all signed in
  // (a local address too: it gets its own answer there, never a Pro card for the production problems)
  const pageFix = cmd === "fix" && words.length === 1 && (await import("./fix-page.mjs").then((m) => m.isAddress(words[0]) || m.isLocalPage(words[0])));
  // a source-map upload from CI carries the app's secret key, not a sign-in: genclass.dev checks the key
  const ciUpload = ((cmd === "sourcemaps" && words[0] === "upload") || cmd === "symbols") && !!process.env.GENCLASS_SECRET_KEY?.trim();
  if (cmd !== null && !["setup", "status"].includes(cmd) && !pageFix && !ciUpload) {
    const gate = await paid();
    if (gate !== 0) return gate;
  }
  if (cmd === "dashboard") return upsold((await import("./app.mjs")).dashboard(o, { fallback }));
  if (["problems", "events", "health", "report"].includes(cmd)) return upsold((await import("./views.mjs"))[cmd](o), cmd !== "report");
  if (cmd === "analytics") return upsold((await import("./views.mjs")).analytics({ ...o, section: words[0] ?? null }));
  if (cmd === "brief") return upsold((await import("./brief.mjs")).brief({ ...o, words }));
  if (cmd === "sessions") return upsold((await import("./sessions.mjs")).sessions({ ...o, words }));
  if (["recordings", "recording", "live", "heatmap"].includes(cmd)) return upsold((await import("./watch.mjs"))[cmd]({ ...o, what: words[0] ?? null }), !o.print);
  if (["issues", "issue", "resolve", "ignore", "reopen", "traces", "trace", "speed", "logs", "monitors", "releases", "sourcemaps", "symbols"].includes(cmd)) return upsold((await import("./platform.mjs"))[cmd]({ ...o, words }), !o.print && !ciUpload);
  if (cmd === "migrate") return upsold((await import("./migrate.mjs")).migrate({ ...o, what: words[0] ?? "sentry" }));
  if (cmd === "agent") {
    if (words[0] === "link") return (await import("./manage.mjs")).agentLink(o);
    return (await import("./views.mjs")).agent(o);
  }
  if (cmd === "fix") return upsold((await import("./fix.mjs")).fix({ ...o, what: words.join(" ") || null }));
  if (cmd === "ask") return upsold((await import("./ask.mjs")).ask({ ...o, question: words.join(" ") }));
  if (cmd === "site") return upsold((await import("./site.mjs")).site({ ...o, what: words[0] }));
  if (["apps", "plan", "team", "connections", "funnels", "profile", "upgrade"].includes(cmd)) return upsold((await import("./manage.mjs"))[cmd]({ ...o, args: words }), ["apps", "connections", "funnels"].includes(cmd));
  if (cmd === "export") return (await import("./manage.mjs")).exportEvents(o);
  const { setup, status } = await import("./setup.mjs");
  if (cmd === "status") return status(o);
  if (cmd === "setup" || cmd === null) {
    // on a terminal the command stays open when the walk ends: a prompt for commands and questions (home.mjs)
    const home = async (ho) => (await import("./home.mjs")).home(ho, { runCommand: (a) => run(a, { nested: true }), nearest, afterCommand: async () => (await import("./manage.mjs")).freeLine({ cwd: ho.cwd }) });
    // `genclass` alone works from the first run on, and stays current (home.mjs installShortName)
    if (!ctx.nested && !o.yes && !o.json) await (await import("./home.mjs")).installShortName();
    // `genclass` alone opens the command's prompt straight away (the owner's call, 2026-11-13: "genclass by itself
    // directly takes you to the genclass cli"); `npx genclass` does too once this folder is set up, and walks the
    // setup only before that. The walk itself is `genclass setup`, to change something
    if (cmd === null && !ctx.nested && !o.yes && !o.json && interactive()) {
      const { readState } = await import("./state.mjs");
      const state = await readState({ cwd: o.cwd }).catch(() => null);
      const ready = !!state?.signedIn && !!state?.app?.token;
      if (ready || !(await import("./name.mjs")).viaNpx()) {
        if (state) (await import("./home.mjs")).opening(state);
        // signed in without Pro: the prompt's short list is what works on Free; signed out too (the 2026-11-25
        // sandbox walk: a new person was shown nine commands that all need an account and Pro, and not the setup)
        const free = !state?.signedIn ? "out" : !!state?.account?.cli && !state.account.cli.paid;
        return home({ ...o, cwd: state?.cwd ?? o.cwd, app: state?.app?.name ?? "", free });
      }
    }
    return setup({ ...o, ...(ctx.nested ? { home: false } : {}) }, { runSuggest, home });
  }
  return 2;
}

/**
 * After `genclass login` with Pro on, on a terminal: what this folder's app needs next, in this command's words. An
 * app already in the account needs nothing; an app without GenClass (or without its Vite settings) is pointed at
 * setup, which shows its change first; only an app with GenClass in its code but not in the account is offered the
 * runtime CLI's connect (the 0.3.9 user stories: its question ran its own picker and init in a folder without
 * GenClass, and was asked for an app already connected). With --yes, or without a terminal, it is connect's as before.
 */
async function afterSignIn(po, args, login) {
  if (po.yes || !interactive()) return login.offerConnect(args);
  let state = null;
  try {
    state = await (await import("./state.mjs")).readState({ cwd: po.cwd });
  } catch {
    state = null;
  }
  if (!state?.signedIn) return login.offerConnect(args);
  const rt = state.steps.find((x) => x.id === "runtime");
  if (!state.app.isApp || !rt || rt.state === "done") return 0;
  if (rt.run === "npx genclass connect") return login.offerConnect(args);
  const { hint, note } = await import("./tui.mjs");
  out();
  note(`Next: ${hint("setup")} to ${rt.vite ? "add the two Vite settings this app needs" : "add GenClass to this app"}. It shows the change first.`);
  return 0;
}

/**
 * `genclass login` on a terminal: the header, then the setup's sign-in step (actions.mjs signIn: the link, the code,
 * the browser, Enter stops the wait). Already signed in: says so, and how to switch. Returns the exit code.
 */
async function ownLogin(po) {
  const { readCredentialsFor } = await import("../../runtime/bin/lib/account.mjs");
  const { accountLabel, inspectProject } = await import("../../runtime/bin/lib/init.mjs");
  const { fetchOverview } = await import("./api.mjs");
  const { bad, header, note } = await import("./tui.mjs");
  const h = hostConfig();
  let project = null;
  try {
    project = inspectProject({ cwd: po.cwd }).project;
  } catch {
    project = null;
  }
  const saved = readCredentialsFor().creds;
  const me = saved ? await fetchOverview(saved) : null;
  header({ app: project?.name ?? null, framework: project?.label ?? null, account: me?.ok ? accountLabel(me.account) : null, host: h.overridden && !h.error ? h.host : null });
  if (me?.ok) {
    note(`Already signed in as ${accountLabel(me.account)}. To switch accounts: logout, then login.`);
    return 0;
  }
  if (me && me.status !== 401) {
    bad(`Could not reach genclass.dev (${me.reason}).`);
    return 1;
  }
  if (me) note("The saved sign-in no longer works: signing in again.");
  const r = await (await import("./actions.mjs")).signIn(po);
  return r === "done" ? 0 : 1;
}

/** init's options that leave what it does at the telemetry switch: where, whether to ask, and what not to run. */
const TOGGLE_WITH = new Set(["--yes", "-y", "--dry-run", "--no-install", "--no-network"]);

/**
 * Whether `init`'s arguments only turn the anonymous diagnostics off (--no-telemetry) or back on (--telemetry), or
 * visitor analytics or Live Watch off (--no-analytics, --no-watch): the opt-outs, which pass without Pro.
 */
export function telemetryOnly(args) {
  let toggle = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--cwd") i++;
    else if (a.startsWith("--cwd=")) continue;
    else if (a === "--no-telemetry" || a === "--telemetry" || a === "--no-analytics" || a === "--no-watch") toggle = true;
    else if (!TOGGLE_WITH.has(a)) return false;
  }
  return toggle;
}

/** Whether a runtime command's words are ones it takes (a parse only: nothing is read or sent). */
async function argsRight(cmd, args) {
  try {
    if (cmd === "init") {
      const { parse } = await import("../../runtime/bin/lib/init.mjs");
      parse(args);
      return true;
    }
    if (cmd === "connect") return (await import("../../runtime/bin/lib/login.mjs")).argsError("connect", args) === null;
    // scan and audit: their flags (the scan's own parser, so a new flag is known here too), and one address that is a URL
    const { normaliseUrl, parseArgs: parseScan } = await import("../../runtime/bin/lib/scan.mjs");
    const so = parseScan(args);
    if (so.url === null) return false;
    normaliseUrl(so.url);
    return true;
  } catch {
    return false;
  }
}

/** Signed out, in a folder whose app has a private dashboard link (init without an account wrote it). */
async function privateLinkHere(cwd) {
  try {
    const { readCredentialsFor } = await import("../../runtime/bin/lib/account.mjs");
    if (readCredentialsFor().creds) return false;
    const st = (await import("../../runtime/bin/lib/init.mjs")).inspectProject({ cwd });
    return !!st.local?.dashboardUrl && (!st.token || st.local.token === st.token);
  } catch {
    return false;
  }
}

/** The commands that never ask whether the command runs for the account: signing in and out, the plan itself, where things stand, help, the version, and taking GenClass out. */
export const FREE_COMMANDS = ["login", "logout", "whoami", "plan", "upgrade", "profile", "status", "remove", "help", "version", "wrapped"];

/**
 * The setup's commands: they need the sign-in, not Pro (the owner's call, 2026-11-24: set the app up first, start
 * the trial after). The walk itself (`genclass`, `setup`) signs in as its first step; `analytics on` and `live on` are
 * init's --analytics and --watch and pass the same way.
 */
export const SETUP_COMMANDS = ["setup", "init", "connect", "apps", "onboard"];

/** Every command, for the "did you mean" of a mistyped one. */
export const COMMANDS = [
  "setup", "onboard", "status", "suggest", "dashboard", "problems", "analytics", "events", "recordings", "recording", "sessions", "brief", "live", "heatmap", "health", "report", "export", "fix", "ask", "scan", "site", "connections", "agent", "funnels",
  "apps", "plan", "upgrade", "profile", "team", "login", "logout", "whoami", "connect", "init", "remove", "help", "version", "wrapped",
  // the platform's last, so that a mistyped older command keeps its meaning on a tie ("logn" is login, not logs)
  "issues", "issue", "resolve", "ignore", "reopen", "traces", "trace", "speed", "logs", "monitors", "releases", "sourcemaps", "symbols", "migrate",
];

/** The command a mistyped one is closest to (at most two edits away), or null. */
export function nearest(word) {
  const w = String(word).toLowerCase();
  let best = null;
  let bestD = 3;
  for (const cmd of COMMANDS) {
    const d = edits(w, cmd);
    if (d < bestD) {
      best = cmd;
      bestD = d;
    }
  }
  return best;
}

/** Levenshtein distance. */
function edits(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
