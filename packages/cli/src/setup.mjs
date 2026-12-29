// `genclass` and `genclass setup`: the one way to set GenClass up. It reads where the project stands (state.mjs),
// shows it in a few lines, does the next step (actions.mjs) and reads the state again, until nothing is left that
// this machine can do. `genclass status` prints the same view and stops.
//
// Invariants:
// - Simple first: the view is three or four lines (done, next, waiting, later) and one sentence about the next step.
// - Everything is one key away: d shows every part with what is known about it and the fuller explanation, and d
//   again folds it back. Nothing is hidden for good, and nothing is shown that the person did not ask for.
// - One next step at a time, always the first one open in the fixed order, and every run starts from what is true
//   now: stopping at any point and running `genclass` again continues where it left off, and a step done by hand or
//   by another tool counts.
// - Nothing in the setup asks for a paid plan: every command works on Free since genclass.dev's plans.json version 10.
//   On a server that still sells the command, the setup comes first and that plan's free trial after it (the owner's
//   call, 2026-11-24): its step is the last but the suggestions, which wait for it.
// - On a terminal a step starts on Enter, and Enter is the yes for what the step's sentence says it will write (s
//   skips it for this run, q stops). With --yes nothing is asked: every step that needs no person is done, and what
//   only a person can do (install the GitHub App, deploy) is printed with its address; the sign-in prints its link
//   and code and waits for the approval (up to ten minutes), so a coding agent can hand them to the person. Without a
//   terminal and without --yes nothing is done at all: the view and the next command are printed, which is what a
//   coding agent reads. Input that ends at a question (end of file) stops the walk: an empty answer is an Enter only
//   while someone can still type.
// - A step that fails or is skipped does not stop the ones after it that do not depend on it.

import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { pollDeviceLogin, readCredentials, saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { detectProject } from "../../runtime/bin/lib/detect.mjs";
import { apiHost } from "../../runtime/bin/lib/host.mjs";
import { accountLabel } from "../../runtime/bin/lib/init.mjs";
import { c, err, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { addRuntime, addWorkflow, chooseAppPlan, choosePlan, connectAgent, connectGithubApp, showByHand, signIn, watchFirstPage } from "./actions.mjs";
import { reportOnboard } from "./api.mjs";
import { brand, canDraw } from "./art.mjs";
import { BUILD } from "./assets.mjs";
import { lookAtSite, siteOf, siteWords } from "./live-site.mjs";
import { newer } from "./name.mjs";
import { offerCommand, packageManager, repoCommand, runScript, updateLine } from "./repo.mjs";
import { appsBelow, planName, readState, stateJson } from "./state.mjs";
import { saveNotes } from "./store.mjs";
import { bad, barPara, card, checklist, header, hint, homeOpen, nextBlock, note, pick, PROMPT, rule, spinner, summary, typed, warn } from "./tui.mjs";

/**
 * Prints the header and the steps for a state: the short view, or with `details` every part and what is known
 * about it.
 */
export function show(state, details = false, welcome = false) {
  const h = { app: state.app.name, framework: state.app.framework, account: state.account?.label ?? null, plan: planName(state), host: state.host };
  // the first screen on a terminal is the welcome card; every later one, anything piped, and `status` typed in the
  // home (which showed the card once, at the top) is the two-line header
  if (welcome && canDraw() && !homeOpen()) card({ ...h, cwd: state.cwd, version: BUILD.version });
  else header(h);
  // a part that does not apply and has nothing to say ("Free") is no line
  if (details) checklist(state.steps.filter((s) => s.state !== "optional" || s.detail));
  else summary(state.steps);
  // the wrong folder is the first thing to know, whatever step comes next
  const blocked = state.steps.find((s) => s.state === "blocked");
  if (blocked) {
    out();
    const below = state.app.below ?? { apps: [], more: 0 };
    // without a terminal only --yes does anything, so that is the command named there
    const cmd = interactive() ? "npx genclass" : "npx genclass setup --yes";
    if (!below.apps.length) note(`${upper(blocked.detail)}. Run ${cmd} inside your web app's folder, or name it: ${c.cyan(`${cmd} --cwd <folder>`)}`);
    else {
      note(`${upper(blocked.detail)}. ${below.apps.length === 1 && !below.more ? "There is one below it:" : `Web apps below it${interactive() ? "" : " (each is set up on its own and gets its own dashboard)"}:`}`);
      const dirs = below.apps.map((a) => (/[^\w./@-]/.test(a.dir) ? `"${a.dir}"` : a.dir));
      const pad = Math.min(48, Math.max(...dirs.map((d) => d.length)) + 2);
      below.apps.forEach((a, i) => out(`    ${c.cyan(`${cmd} --cwd ${dirs[i].padEnd(pad)}`)}${c.gray(a.label)}`));
      if (below.more) out(`    ${c.gray(`and ${below.more} more`)}`);
    }
  }
}

const upper = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");

/**
 * In a folder that is not a web app but has some below it (a monorepo's root, the folder above the app): on a
 * terminal (`ask`) it asks which one, so the walk goes on there instead of ending at "no web app in this folder";
 * without one, the only app below is the one meant, and of several none is guessed (show() lists them). Returns the
 * folder to work in (the same one when nothing is picked, or nothing can be).
 */
async function whichApp(cwd, ask = true) {
  const here = resolve(cwd ?? process.cwd());
  let below = { apps: [], more: 0 };
  let library = false;
  try {
    const at = detectProject(here);
    // a workspace's root with a bundler of its own (esbuild, rollup) is no library, unless it is a package others install
    const workspace = !!at.pkg?.workspaces || existsSync(join(here, "pnpm-workspace.yaml"));
    library = !!at.refused && (!workspace || (!at.pkg?.private && !!(at.pkg?.exports || at.pkg?.main || at.pkg?.module)));
    if (!at.framework) below = appsBelow(here);
  } catch {
    return cwd;
  }
  if (!below.apps.length) return cwd;
  if (!ask) {
    if (below.apps.length > 1 || below.more) return cwd;
    const [only] = below.apps;
    // a library's example or a project's documentation is not the app somebody means
    if (library || /(?:^|\/)(?:examples?|demos?|docs?|samples?|playgrounds?|fixtures|tests?|e2e|templates?)(?:\/|$)/i.test(only.dir)) return cwd;
    note(`This folder is not a web app. The one below it is set up: ${c.bold(only.dir)} (${only.label})`);
    out();
    return join(here, only.dir);
  }
  out();
  out(`  ${c.bold(brand("GenClass"))}`);
  out();
  out(`  ${c.bold("This folder is not a web app.")} ${c.gray(below.apps.length === 1 && !below.more ? "There is one below it." : `There ${below.more ? "are web apps" : `are ${below.apps.length}`} below it.`)}`);
  if (below.more) note(`${below.more} more are not listed. Name one with ${c.cyan("npx genclass --cwd <folder>")}`);
  const stay = "none of these: stay in this folder";
  const i = await pick("Which one do you want to set up?", [...below.apps.map((a) => `${a.dir}  ${c.gray(a.label)}`), stay], 0);
  if (i === null || i >= below.apps.length) return cwd;
  const dir = below.apps[i].dir;
  note(`Working in ${dir}. Next time: ${c.cyan(`cd ${dir} && npx genclass`)}`);
  out();
  return join(here, dir);
}

/** What comes next, in one sentence; with `details`, the fuller explanation under it. */
function showNext(step, details) {
  nextBlock(step.doing, step.why);
  if (details && step.more) barPara(step.more);
}

/**
 * A step this folder cannot have yet (no GitHub repository, no Playwright tests), said with why: at the end of the
 * setup, before the prompt opens too (a person at a terminal saw the test workflow and the GitHub App vanish).
 */
function leftOut(state) {
  const skipped = state.steps.filter((s) => s.state === "optional" && s.detail);
  if (skipped.length) note(`Left out here: ${skipped.map((s) => `${s.title} (${s.detail})`).join(", ")}. npx genclass setup adds ${skipped.length === 1 ? "it" : "them"} once that changes.`);
}

/** The lines under the steps when nothing is left to walk through. `undone`: the steps this run could not finish. */
export function closing(state, undone = []) {
  out();
  const waiting = state.steps.filter((s) => s.state === "waiting");
  const blocked = state.steps.find((s) => s.state === "blocked");
  // the build fails until the person has done this: the last thing on the screen, never "nothing more to do"
  const byHand = state.steps.find((s) => s.byHand && s.state !== "done")?.byHand;
  if (blocked) {
    /* show() has said where to run it */
  } else if (!state.signedIn) {
    // the sign-in did not finish (the code expired, the browser said no): the way back is one command
    out(`  ${c.bold("Not signed in yet.")}`);
    note("Run npx genclass again for a new code: setup goes on from the sign-in.");
  } else if (byHand) {
    showByHand(byHand);
    return;
  } else if (state.complete) out(`  ${c.green("Everything is set up.")}`);
  else if (waiting.length) {
    out(`  ${c.bold("The setup is done. What is left is yours:")}`);
    for (const s of waiting) note(`${s.title}: ${s.human ?? s.detail}.`);
  }
  // a step this folder cannot have yet (no GitHub repository, no Playwright tests) is said, never left out without a
  // word (the 2026-11-25 walk: the test workflow and the GitHub App vanished from the screen)
  if (!blocked) leftOut(state);
  // the exit code says it did not finish, so the last lines do too, with what to do (a coding agent, 2026-12-29: exit
  // code 1 under a list of everyday commands)
  const rt = state.steps.find((s) => s.id === "runtime");
  if (undone.length && !blocked && state.signedIn) {
    out();
    warn(`Not finished: ${undone.map((s) => s.doing).join(", ")}.`);
    note(rt?.manual && rt.state !== "done" ? "Add the line above by hand, then npx genclass setup --yes again: it checks the line and does what is left." : "The reason is above. After that: npx genclass setup --yes goes on from here.");
    out();
    return;
  }
  out();
  out(`  ${c.gray("Day to day")}`);
  // the commands in one column with room after the longest, so the short name (genclass ...) keeps a gap too; on
  // Free only what works there (the 2026-11-25 onboarding walk: suggest and dashboard both opened the Pro card)
  const free = !!state.account?.cli && !state.account.cli.paid;
  out(`    ${c.cyan("npx genclass".padEnd(25))}${c.gray("the prompt: commands, questions")}`);
  if (free) {
    out(`    ${c.cyan("npx genclass fix <url>".padEnd(25))}${c.gray("your agent fixes a page's 3 worst problems")}`);
    out(`    ${c.cyan("npx genclass scan <url>".padEnd(25))}${c.gray("a page's score")}`);
    out(`    ${c.cyan("npx genclass upgrade".padEnd(25))}${c.gray("Solo Dev: every problem, dashboard, suggestions")}`);
  } else {
    out(`    ${c.cyan("npx genclass suggest".padEnd(25))}${c.gray("what your app is missing")}`);
    if (state.app.token) out(`    ${c.cyan("npx genclass dashboard".padEnd(25))}${c.gray("what it found on your site")}`);
  }
  out();
}

/** Whether the project keeps the command (repo.mjs), as the lines `status` prints: [] when there is nothing to say. */
export function commandLines(state) {
  const k = state.command;
  if (!state.app.isApp || !k) return [];
  if (k.version !== null) {
    const lines = [`genclass is in this project${k.script === "genclass" ? `: ${runScript(packageManager(state.cwd))}` : ""}. Everyone who installs the project has it.`];
    // npx genclass runs the project's copy, whatever newer one npm or this terminal has: said with the one line to run
    if (k.installed && newer(BUILD.version, k.installed)) lines.push(`Its copy is ${k.installed}, this one is ${BUILD.version}. To update it: ${updateLine(state.cwd, k)}`);
    return lines;
  }
  if (k.offer) return [`The genclass command is not in this project yet. ${c.cyan("npx genclass setup")} adds it.`];
  return !k.possible && state.app.token ? ["No package.json here, so the genclass command is not kept in the project."] : [];
}

/** `genclass status`: the steps (--all: every part), and the next one as a command. Exit code 0. */
export async function status(o = {}) {
  const state = await readState({ cwd: o.cwd });
  // installed and nothing ever arrived: the live site says why, when its address is known (live-site.mjs)
  const waits = state.steps.find((s) => s.id === "dashboard")?.state === "waiting" && !!state.app.token;
  const site = waits ? siteOf(state, o.url) : null;
  if (site && o.url) saveNotes(state.cwd, { site: site.href });
  const look = site ? await lookAtSite(site, state.app.token) : null;
  if (o.json) {
    out(JSON.stringify({ ...stateJson(state), ...(look ? { live_site: { address: site.href, genclass: look.found, scripts_read: look.scripts, says: siteWords(look) } } : {}) }, null, 2));
    return 0;
  }
  show(state, !!o.all, true);
  const step = state.next;
  if (step) {
    showNext(step, !!o.all);
    // inside the prompt a command is typed without npx genclass in front
    const cmd = commandFor(step, o);
    const typedHere = homeOpen() && cmd.startsWith("npx genclass ");
    if (step.byHand) {
      out();
      showByHand(step.byHand);
    } else barPara(`${c.gray(typedHere ? "Type" : "Run")} ${c.cyan(typedHere ? cmd.slice("npx genclass ".length) : cmd)}${step.human ? c.gray(`  (then: ${step.human})`) : ""}`, (l) => l);
    out();
    // `setup` typed where nobody can answer a question: it has only looked (the 2026-12-29 first-time users: a coding
    // agent ran it again and again, waiting for the change)
    if (o.asked) note(`This is not a terminal, so nothing was changed. ${c.cyan("npx genclass setup --yes")} does every step that needs no person, and prints the sign-in link for one.`);
    if (look) (look.found === "here" ? note : warn)(siteWords(look));
    else if (waits) note(`Published it already? ${hint("status --url <address>")} and I read the live site and say why nothing has arrived.`);
    for (const l of commandLines(state)) note(l);
    if (live(state)) out(`  ${c.gray("Bugs to fix, with their code:")} ${c.cyan(homeOpen() ? "brief" : "npx genclass brief")}`);
    if (!o.all) out(`  ${c.gray("Every part:")} ${c.cyan(homeOpen() ? "status --all" : "npx genclass status --all")}`);
    out();
  } else {
    const lines = commandLines(state);
    if (lines.length) out();
    for (const l of lines) note(l);
    if (live(state)) out(`  ${c.gray("Bugs to fix, with their code:")} ${c.cyan(homeOpen() ? "brief" : "npx genclass brief")}`);
    closing(state);
  }
  return 0;
}

/**
 * The command that does a step, as it can be run here: the walk (`setup`) for the sign-in, the runtime and every step
 * of its own; with --yes where nobody can answer a question, since without it nothing is written there.
 */
function commandFor(step, o = {}) {
  const run = step.run ?? "npx genclass setup";
  if (step.id !== "account" && step.id !== "runtime" && run !== "npx genclass setup") return run;
  return `npx genclass setup${interactive() ? "" : " --yes"}${o.noAnalytics ? " --no-analytics" : ""}${o.noWatch ? " --no-watch" : ""}`;
}

/** Whether this folder's app has sent something: only then is there anything to brief on. */
const live = (state) => !!state.app.token && state.steps.find((s) => s.id === "dashboard")?.state === "done";

/**
 * `genclass setup` (and `genclass` on a terminal): walks the steps. `runSuggest` runs the suggestions step (passed in
 * by cli.mjs, so this module does not load the checks until they are needed). Exit code 0, or 1 when a step failed.
 * @param {{ cwd?: string, yes?: boolean, noBrowser?: boolean, json?: boolean, all?: boolean, noAnalytics?: boolean, noWatch?: boolean }} o
 *   noAnalytics, noWatch: the runtime step adds GenClass without visitor analytics, without Live Watch (both are on by default)
 * @param {{ runSuggest?: (o: object) => Promise<number> }} [deps]
 */
export async function setup(o = {}, deps = {}) {
  const auto = !!o.yes;
  if (!auto && !interactive()) return status({ ...o, asked: true });
  // --json: the walk's view goes to stderr, so stdout is the JSON alone and parses
  if (o.json) {
    const write = process.stdout.write;
    process.stdout.write = process.stderr.write.bind(process.stderr);
    try {
      return await walk({ ...o, json: false }, deps, auto);
    } finally {
      process.stdout.write = write;
      out(JSON.stringify(stateJson(await readState({ cwd: o.cwd })), null, 2));
    }
  }
  return walk(o, deps, auto);
}

/** A code from Get started: the device flow's own secret (telemetry-worker src/auth.ts onboardCommand). */
const ONBOARD_CODE_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * `genclass onboard <code>`: the whole setup in one go, followed on genclass.dev (the owner, 2026-11-24: "the
 * onboarding system actually gives you a command for the CLI ... it goes through the entire setup ... the CLI should
 * connect to the dashboard and should show you a visualization of what's going on").
 * - The code is a sign-in the account approved by asking for it on Get started: it is swapped for this terminal's
 *   session at once, so nothing opens in the browser. Without a code the walk signs in the usual way.
 * - Then the walk runs as with --yes: every step that needs no person is done; what only a person can do (install the
 *   GitHub App, deploy, start the trial) is printed with its address.
 * - Before and after every step it says where the setup stands (POST /api/cli/onboard): the steps' ids, states and
 *   short words, nothing from the code. Get started draws them as they come. A report that fails changes nothing here.
 * Exit code: the walk's (0, or 1 when a step failed); 1 when the code did not sign in; 2 for a code that is not one.
 * @param {string | null} code
 * @param {{ cwd?: string, noBrowser?: boolean, noAnalytics?: boolean, noWatch?: boolean }} o
 * @param {{ fetchFn?: typeof fetch }} [deps]
 */
export async function onboard(code, o = {}, deps = {}) {
  out();
  out(`  ${c.bold(brand("GenClass"))} ${c.gray("· onboarding, shown live on your dashboard")}`);
  out();
  if (code) {
    if (!ONBOARD_CODE_RE.test(code)) {
      err(`genclass onboard: that is not a code from genclass.dev. Copy the whole command from ${c.cyan("genclass.dev/account/get-started")}`);
      return 2;
    }
    const sp = spinner("Signing in with the code from genclass.dev");
    const r = await pollDeviceLogin({ device_code: code, interval: 1, expires_in: 60 }, { fetchFn: deps.fetchFn });
    if (!r.ok) {
      sp.stop("bad", r.error === "expired_token" ? "That code has expired or was used already. Get a new one on genclass.dev/account/get-started." : `Could not sign in: ${r.reason}`);
      return 1;
    }
    saveCredentials({ host: apiHost(), access_token: r.access_token, account: r.account });
    sp.stop("ok", `Signed in as ${c.bold(accountLabel(r.account))}`);
  }
  const run = `run-${randomBytes(9).toString("base64url")}`;
  const send = async (body) => {
    const creds = readCredentials();
    if (!creds) return;
    try {
      await reportOnboard(creds, { run, ...body }, { fetchFn: deps.fetchFn });
    } catch {
      /* the dashboard shows less; the setup goes on */
    }
  };
  const report = async (ev) => {
    if (ev.type === "state") {
      const j = stateJson(ev.state);
      await send({ steps: j.steps.map((x) => ({ id: x.id, title: x.title, state: x.state, detail: x.detail ?? "" })), app: { name: ev.state.app.name ?? "", framework: ev.state.app.framework ?? "" } });
    } else if (ev.type === "step") await send({ step: { id: ev.step.id, doing: ev.step.doing, result: ev.result } });
  };
  note(`Your dashboard shows each step as it runs: ${apiHost().replace(/^https?:\/\//, "")}/account/get-started`);
  out();
  // which app is the one thing only a person knows: asked when there is one at the terminal, before the walk that asks
  // nothing
  if (interactive()) o = { ...o, cwd: await whichApp(o.cwd) };
  const exit = await walk({ ...o, yes: true, report }, {}, true);
  await report({ type: "state", state: await readState({ cwd: o.cwd, noAnalytics: o.noAnalytics, noWatch: o.noWatch }) });
  await send({ end: true, exit });
  return exit;
}

/** The walk itself (setup): every step in order until nothing is left that this machine can do. */
async function walk(o, deps, auto) {
  const skip = [];
  let failed = false;
  const undone = [];
  let details = !!o.all;
  o = { ...o, cwd: await whichApp(o.cwd, !auto) };
  let welcomed = false;
  let signInTries = 0;
  let offered = false;
  for (let turn = 0; turn < 14; turn++) {
    const state = await readState({ cwd: o.cwd, skip, noAnalytics: o.noAnalytics, noWatch: o.noWatch });
    const step = state.next;
    // genclass onboard: where the setup stands, for genclass.dev to show (a report that fails changes nothing here)
    if (o.report) await o.report({ type: "state", state });
    let go = auto;
    // an app set up before the command was kept in projects gets it here, asked once per run: no step of the list, so
    // a finished app still reads as finished
    const rt = state.steps.find((s) => s.id === "runtime");
    if (!offered && state.command.offer && (rt.state === "done" || skip.includes("runtime"))) {
      offered = true;
      if (!auto && !welcomed) {
        show(state, details, true);
        welcomed = true;
      }
      await offerCommand(state.cwd, { yes: auto }, o.deps);
      state.command = { ...repoCommand(state.cwd), offer: false };
      out();
      rule();
    }
    // the view, and (on a terminal) the keys: Enter starts the step, d unfolds or folds every part, s skips, q stops
    for (;;) {
      // the welcome card once, on the first screen of a walk someone is watching
      show(state, details, !auto && !welcomed);
      welcomed = true;
      if (!step) break;
      // Pro and the app's plan page are their own screens and ask their own question (the card, then Enter)
      if ((step.id === "plan" || step.id === "app-plan") && !auto) {
        go = true;
        break;
      }
      showNext(step, details);
      out();
      if (auto) break;
      // input that ended is a stop, never an Enter: nothing is started without someone at the keyboard
      const dot = c.gray("·");
      rule();
      const keys = `  ${PROMPT()} ${c.bold("Enter")} ${c.gray("to continue")} ${dot} ${c.bold("d")} ${c.gray(details ? "less" : "every part")} ${dot} ${c.bold("s")} ${c.gray("skip")} ${dot} ${c.bold("q")} ${c.gray("stop")}  `;
      const a = (await typed(keys)) ?? "q";
      if (/^d/i.test(a)) {
        details = !details;
        continue;
      }
      if (/^q/i.test(a)) {
        // leaving the walk is not leaving the command: its other commands are one prompt away
        if (o.home !== false && deps.home) {
          out();
          note("Setup stopped here. Type setup to go on with it.");
          return deps.home({ ...o, cwd: state.cwd, app: state.app.name ?? "" });
        }
        out();
        note(o.home === false ? "Setup stopped here. Type setup to go on with it." : "Stopped. Run npx genclass again any time: it continues from here.");
        out();
        return 0;
      }
      if (/^s/i.test(a)) skip.push(step.id);
      else go = true;
      break;
    }
    if (!step) {
      // someone is at a terminal: the command stays open (home.mjs); otherwise it says what is left and ends
      if (!auto && o.home !== false && deps.home) {
        const waiting = state.steps.filter((s) => s.state === "waiting");
        const byHand = state.steps.find((s) => s.byHand && s.state !== "done")?.byHand;
        if (byHand) {
          out();
          showByHand(byHand);
        } else if (state.complete) out(`\n  ${c.green("Everything is set up.")}`);
        else if (waiting.length) {
          out();
          for (const s of waiting) note(`${s.title}: ${s.human ?? s.detail}.`);
        }
        leftOut(state);
        return deps.home({ ...o, cwd: state.cwd, app: state.app.name ?? "" });
      }
      closing(state, auto ? undone : []);
      // nothing was set up here, or the build fails until two lines are in: a script or a coding agent must not read
      // that as done
      if (auto && (rt.state === "blocked" || rt.byHand)) failed = true;
      break;
    }
    if (!go) continue;
    // Enter (or --yes) is the yes for what the step's sentence says it writes
    const so = { ...o, confirmed: true };
    let result = "skipped";
    if (o.report) await o.report({ type: "step", step, result: "running" });
    if (step.id === "account") result = await signIn(so);
    else if (step.id === "plan" || step.id === "app-plan") {
      result = step.id === "plan" ? await choosePlan(state, so) : await chooseAppPlan(state, so);
      // with --yes, Pro's step comes after the setup is done: its line says where the trial starts, and the walk ends
      // as a finished setup does (exit code 0), since what is after it is Pro's
      if (result === "quit" && auto && step.id === "plan") result = "skipped";
      // what is after Pro is Pro's (paywall.mjs), and an app waits for its plan
      if (result === "quit") {
        // Pro's card has said how to start it later (one line is enough: the 0.3.9 user stories had three); the
        // plan page's wait said where the page is. Inside the prompt, setup is typed again, not npx genclass
        if (!auto && step.id !== "plan") {
          out();
          note(o.home === false ? "Setup stopped here. Type setup to go on with it." : "Stopped. Run npx genclass again any time: it continues from here.");
        }
        out();
        return auto ? 1 : 0;
      }
    }
    else if (step.id === "runtime") {
      // a fresh app gets the command with this step: a failed install is not asked about again in the same run
      if (!state.command.offer) offered = true;
      result = await addRuntime(state, so);
    }
    else if (step.id === "dashboard") result = await watchFirstPage(state, so);
    else if (step.id === "workflow") result = await addWorkflow(state, so);
    else if (step.id === "github-app") result = await connectGithubApp(state, so);
    else if (step.id === "agent") result = await connectAgent(state, so);
    else if (step.id === "suggestions") {
      if (auto || !deps.runSuggest) {
        note(`Run ${c.cyan("npx genclass suggest")} to see what your app is missing.`);
        result = "skipped";
      }
      // how many items the account's plan shows in full is the server's (the overview's suggestions.shown, null: all)
      else result = (await deps.runSuggest({ cwd: o.cwd, fromSetup: true, ...(state.account?.suggestions ? { shown: state.account.suggestions.shown } : {}) })) === 0 ? "done" : "failed";
    }
    if (o.report) await o.report({ type: "step", step, result });
    if (result === "failed") {
      failed = true;
      undone.push(step);
      // what went wrong is above, in the step's own words; this says that the walk goes on without it (not for the
      // sign-in: every step after it needs it, so "the others go on" would not be true)
      if (!auto && step.id !== "account") {
        out();
        warn(`${step.doing} did not finish. The steps that do not need it go on, and npx genclass offers it again next time.`);
      }
    }
    // done or not, a step is not offered twice in one run: the next reading of the state says where it stands. The
    // one exception is a sign-in that did not finish (the code expired, the browser said no) while someone is at the
    // keyboard: everything after it is better with an account, so it is offered once more
    if (step.id === "account" && result === "failed" && !auto && signInTries++ < 1) note("Enter tries the sign-in again with a new code.");
    else {
      if (step.id === "account" && result === "failed" && !auto) note(`Sign in any time: ${deps.home && o.home !== false ? "type login" : "npx genclass login"}.`);
      skip.push(step.id);
    }
    out();
    rule();
  }
  return failed ? 1 : 0;
}
