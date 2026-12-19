// Where a project stands with GenClass: every part of it as one step, each read from what is on disk and what
// genclass.dev answers, in order. `genclass` shows a short view of this list (what is done, what is next, what comes
// later), expands it on request, and walks it; `genclass status --json` prints all of it for a coding agent.
//
// Invariants:
// - Reading the state changes nothing: no file is written, nothing is installed, and the only requests are GETs to
//   genclass.dev with the saved CLI session (the account's overview, and what the GitHub App is doing on this
//   repository). Without a session, or offline, the steps that need the server say so and the rest are still read.
// - A step is "done" only on evidence: a file that is there, a session genclass.dev accepts, an event it received.
//   What cannot be checked from here is never shown as done.
// - The order is fixed and there is one next step: the first that is neither done, waiting on something outside this
//   machine, nor not applicable to this project.
// - Every part of GenClass is a step (account, runtime, dashboard, test workflow, GitHub App, coding agent,
//   suggestions), so nothing is set up somewhere this list does not show. A step that does not apply to a project
//   says why and never blocks the ones after it.
// - Every genclass command works with a free account since genclass.dev's plans.json version 10 (2026-12-04, the
//   owner: "keep pro limits on everything for the Free as well"): the server says so in `cli` (paid: true on Free).
//   "The command runs" (cli.paid) and "the account pays" (accountPaid: the account's plan is not Free) are two
//   questions. A server that still sells the command (cli.paid false: an older or self-hosted one) keeps its step:
//   the setup first, its plan after it (the owner's call, 2026-11-24), and only the suggestions wait for it.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { readCredentialsFor } from "../../runtime/bin/lib/account.mjs";
import { planAgentLink as planRuntimeLink } from "../../runtime/bin/lib/agent-link.mjs";
import { detectProject } from "../../runtime/bin/lib/detect.mjs";
import { hostConfig } from "../../runtime/bin/lib/host.mjs";
import { accountLabel, inspectProject } from "../../runtime/bin/lib/init.mjs";
import { installedRuntime, planAgentLink, seeItNow } from "./agentlink.mjs";
import { fetchOverview, fetchRepoStatus } from "./api.mjs";
import { gitInfo, renamedRepo } from "./git.mjs";
import { readNotes } from "./store.mjs";
import { ago, clean } from "./tui.mjs";
import { planViteSettings } from "./vite.mjs";

/** Where the one workflow file goes (docs/github-app/workflows/genclass.yml). */
export const WORKFLOW_PATH = ".github/workflows/genclass.yml";

/** @typedef {"done" | "next" | "waiting" | "todo" | "optional" | "blocked"} StepState */
/**
 * @typedef {Object} Step
 * @property {"account" | "runtime" | "dashboard" | "workflow" | "github-app" | "agent" | "suggestions"} id
 * @property {string} title    the part's name, one or two words
 * @property {string} doing    what doing the step is called ("Add GenClass to this app")
 * @property {StepState} state
 * @property {string} detail   what is known, in a few words
 * @property {string} why      what the step does, in one short sentence (shown when it is next)
 * @property {string} more     the fuller explanation (shown when the list is expanded)
 * @property {string | null} run    the command that does it, or null when a person has to do something else
 * @property {string | null} human  what a person has to do that no command can (approve in a browser, deploy)
 * @property {string} [now]   what can be seen right now while the step waits (the dashboard: the dev server and its console)
 */

const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

/** The workflow files of the repository that run GenClass on the tests (the one-file path, or the fixture). */
export function genclassWorkflows(root) {
  const dir = join(root, ".github", "workflows");
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => /\.ya?ml$/i.test(n));
  } catch {
    return [];
  }
  return names.filter((n) => /genclass-playwright-run|@genclass\/playwright|genclass-races/.test(read(join(dir, n)) ?? "")).map((n) => `.github/workflows/${n}`);
}

/** Whether the project has Playwright tests to run: the package, or a config file. */
export function hasPlaywright(cwd, project) {
  if (project?.has?.("@playwright/test") || project?.has?.("playwright")) return true;
  return ["ts", "js", "mjs", "cjs", "mts"].some((e) => existsSync(join(cwd, `playwright.config.${e}`)));
}

/**
 * What the command costs, said before the sign-in: the account is free, and the plans are genclass.dev's. No price,
 * seat, app or plan count is written here (plans.json changes them): once signed in, the server says them in its own
 * words (`cli`, `offer`, the plan's limits).
 */
export const PRO_TERMS = "The account is free. Plans and prices: genclass.dev/pricing.";

/** How many apps Free covers, in words ("Free covers 3 apps"), from the number the server sent (offer.free.apps). */
export function freeCovers(free) {
  const apps = free?.apps;
  return `${clean(free?.name ?? "Free", 20)} covers ${apps === 1 ? "one app" : Number.isInteger(apps) && apps > 0 ? `${apps} apps` : "no more apps"}`;
}

/** Where more apps come from for an account whose plan covers no more: a bigger plan (Solo Dev's 10 go to Startup). */
export const MORE_APPS = "More apps come with a bigger plan: genclass.dev/pricing";

/** Free's limits as a few words ("3 apps, 7 days of history, your top 3 suggestions"), from the numbers the server sent. */
export function freeLimits(free) {
  const parts = [];
  if (free?.apps) parts.push(`${free.apps} app${free.apps === 1 ? "" : "s"}`);
  if (free?.historyDays) parts.push(`${free.historyDays} days of history`);
  if (free?.suggestionsShown) parts.push(`your top ${free.suggestionsShown} suggestion${free.suggestionsShown === 1 ? "" : "s"}`);
  if (free?.liveFixes) parts.push(`${free.liveFixes} live fixes a month`);
  return parts.join(", ");
}

const NOT_APPS = new Set(["node_modules", "dist", "build", "out", "coverage", "vendor", "tmp", "target"]);

/**
 * The web apps below `dir`, for a folder that is not one itself (a monorepo's root, the folder above the app):
 * `{ apps: [{ dir, label }], more }`, `dir` relative with forward slashes, in name order. Bounded: three folders
 * deep, at most `max` apps named (the rest counted in `more`) out of at most 400 folders read; hidden folders, build
 * output and the inside of an app are not looked at. Only reads package.json files and what the detector reads.
 */
export function appsBelow(dir, max = 8) {
  const apps = [];
  let more = 0;
  let seen = 0;
  const walk = (abs, rel, depth) => {
    let names = [];
    try {
      names = readdirSync(abs, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !NOT_APPS.has(d.name))
        .map((d) => d.name)
        .sort();
    } catch {
      return;
    }
    for (const name of names) {
      if (++seen > 400) return;
      const at = join(abs, name);
      const here = rel ? `${rel}/${name}` : name;
      let p = null;
      try {
        p = existsSync(join(at, "package.json")) ? detectProject(at) : null;
      } catch {
        p = null;
      }
      if (p && !p.refused && p.framework) {
        if (apps.length < max) apps.push({ dir: here, label: p.label || String(p.framework) });
        else more++;
      } else if (depth < 3) walk(at, here, depth + 1);
    }
  };
  walk(resolve(dir), "", 1);
  return { apps, more };
}

/** The MCP configuration files that name GenClass's server, relative to `dir`. */
export function agentConfigs(dir) {
  return [".mcp.json", ".cursor/mcp.json", ".vscode/mcp.json", ".codex/config.toml", ".gemini/settings.json"].filter((f) => /@genclass\/mcp|genclass-mcp/.test(read(join(dir, f)) ?? ""));
}

/**
 * The runtime CLI's own agent link (`genclass-runtime init --agent-link`, runtime bin/lib/agent-link.mjs: the dev-only
 * lines right after GenClass's import, or after a top-level GenClass.init() statement) for a setup that agentlink.mjs
 * leaves to the person (`link`, its plan for `st`, is "manual"): GenClass added by hand, as an unmarked /auto import
 * (GenClass's own starters) or a GenClass.init() call, where agentlink.mjs edits nothing (the owner, 2026-11-25: "the
 * mcp setup leaves the app unwired"). Null when agentlink.mjs plans the link itself or the app is linked; when the
 * runtime's upgrade comes first (agentlink.mjs found none with the agent entry: always for a setup init wrote, and for
 * one by hand when a runtime without it is installed, since the link would stop its dev server); and when the
 * runtime's planner has nothing to add either (a framework it cannot tell development builds in).
 * @param {object} st inspectProject's answer
 * @param {object | null} link agentlink.mjs planAgentLink(st)
 */
export function runtimeLinkPlan(st, link) {
  if (link?.state !== "manual" || !st || st.fresh || st.project?.refused || !st.project?.framework) return null;
  const byHand = st.handWritten || !(st.marked ?? []).length;
  try {
    if (link.upgrade && (!byHand || installedRuntime(st.cwd)?.agent === false)) return null;
    const plan = planRuntimeLink(st.project, st.cwd, st.files ?? []);
    return !plan.done && plan.changes.length ? plan : null;
  } catch {
    return null;
  }
}

/**
 * @param {{ cwd?: string, offline?: boolean, skip?: string[] }} [o]
 * @param {{ fetchFn?: typeof fetch, runGit?: (args: string[], cwd: string) => string | null, now?: number }} [deps]
 */
export async function readState(o = {}, deps = {}) {
  const st = inspectProject({ cwd: o.cwd });
  const { cwd, project } = st;
  const host = hostConfig();
  const { creds, otherHost } = readCredentialsFor();
  const git = gitInfo(cwd, deps.runGit);
  const now = deps.now ?? Date.now();

  // ---- the server's side (two GETs at most)
  let me = null;
  let offline = null;
  if (creds && !o.offline) {
    const r = await fetchOverview(creds, deps);
    if (r.ok) me = r;
    else offline = r.status === 401 ? "expired" : r.reason;
  }
  const app = me && st.token ? (me.projects.find((p) => p.token === st.token) ?? null) : null;
  const playwright = hasPlaywright(cwd, project);
  const workflows = git.root ? genclassWorkflows(git.root) : [];
  let repo = null;
  if (me && git.github) {
    repo = await fetchRepoStatus(creds, git.github, deps);
    // genclass.dev knows a repository by the name GitHub has for it now. A checkout cloned before a rename still
    // carries the old one, under which the app looks "not installed": ask GitHub for the current name and ask again.
    // (With a server given by a test there is no GitHub to ask, unless the test says what it would answer.)
    if (repo.ok && repo.known && repo.installed === false) {
      const lookup = deps.renamedRepo ?? (deps.fetchFn ? null : renamedRepo);
      const current = lookup ? await lookup(git.github) : null;
      if (current) {
        const again = await fetchRepoStatus(creds, current, deps);
        if (again.ok) {
          repo = again;
          git.renamedFrom = git.github;
          git.github = current;
        }
      }
    }
  }

  /** @type {Step[]} */
  const steps = [];
  // whether the command works for this account (every plan's since plans.json version 10): null when the server does
  // not say. Whether the account pays is another question: accountPaid
  const cli = me?.cli ?? null;
  // what this command remembers about the project between runs (store.mjs): its site, the last suggestions, the plan chosen
  const notes = readNotes(cwd);
  const isApp = !project.refused && !!project.framework;
  // the coding agent: GenClass's MCP server in a configuration here (or at the repository's root), and the dev page's
  // link to it (agentlink.mjs: read from the files, nothing written)
  const agents = [...new Set([...agentConfigs(cwd), ...(git.root && git.root !== cwd ? agentConfigs(git.root) : [])])];
  let link = null;
  try {
    link = isApp ? planAgentLink(st) : null;
  } catch {
    link = null;
  }

  // 1. the account
  steps.push({
    id: "account",
    title: "Account",
    doing: "Sign in",
    state: me ? "done" : creds && offline && offline !== "expired" ? "done" : "todo",
    detail: me
      ? `${accountLabel(me.account)}${me.plan ? ` · ${me.plan.name} plan` : ""}`
      : creds && offline === "expired"
        ? "the saved session expired: sign in again"
        : creds && offline
          ? `${accountLabel(creds.account)} (not checked: ${offline})`
          : otherHost
            ? `the saved session is for ${otherHost}`
            : "",
    // said before anyone signs up: the account is free (plans.json version 10: every command works on Free)
    // the host the sign-in opens (genclass.dev, or GENCLASS_HOST in a test)
    // someone signing in again (a saved session, or an app set up in this folder) already has an account and maybe a
    // plan: nothing about plans is said to them (the 0.3.9 user stories: a price was quoted to a payer after logout)
    why: creds || st.token
      ? `Opens ${host.overridden && !host.error ? new URL(host.host).host : "genclass.dev"} to sign you in again.`
      : `Opens ${host.overridden && !host.error ? new URL(host.host).host : "genclass.dev"}. The account is free, and so is the setup.`,
    more: `Your account is where your apps, their dashboards and your plan live. New here? It is made on that page. Nothing is typed in the terminal. ${PRO_TERMS}`,
    run: "npx genclass login",
    human: "approve the sign-in in your browser",
  });

  // 2. the runtime in this app
  const linked = !!st.token && (!me || !!app);
  // added and in the account, but on Vite 7 or earlier without the build setting the model's worker needs (vite.mjs)
  let vite = null;
  try {
    vite = isApp && !st.fresh && linked ? planViteSettings(cwd, project) : null;
  } catch {
    vite = null;
  }
  steps.push({
    id: "runtime",
    title: "Runtime",
    doing: st.fresh ? "Add GenClass to this app" : vite ? "Add two Vite settings" : "Put this app in your account",
    state: !isApp ? "blocked" : st.fresh ? "todo" : vite ? "todo" : linked ? "done" : "todo",
    ...(vite ? { vite: true } : {}),
    detail: !isApp
      ? (project.refused ?? "no web app in this folder")
      : st.fresh
        ? project.label
        : !st.token
          ? "added, with no dashboard yet"
          : me && !app
            ? "added, but this app is not in your account yet"
            : vite
              ? `added · Vite ${vite.major} needs two build settings`
              : `${st.handWritten ? "added by hand" : "added"}${app ? ` · app "${app.name}"` : ""}`,
    why: st.fresh
      ? o.noAnalytics
        ? "One import and the package. You see the change first. Nothing is drawn on your pages."
        : "One import and the package. It counts visitors too. You see it first. Nothing is drawn on pages."
      : vite
        ? `Without them "vite build" fails on Vite ${vite.major}. You see the change first.`
        : "Gives the app its place in your account, so what it finds shows on your dashboard.",
    more: `The runtime watches the page in your users' browsers for lost edits, double submits and old data shown over new. It only reports, to the browser console and your dashboard: it never holds, delays or changes anything your app does, and it puts nothing on the page.${st.fresh && !o.noAnalytics ? " Visitor analytics are on too: page views, time on a page, clicks per element (never its text) and where visits come from, with no cookies. Without them: npx genclass setup --no-analytics. Where the law asks for a visitor's consent to analytics (the EU, EEA and UK), set up without them and start them once the visitor agrees." : ""}`,
    // the command that does what the sentence above says: init turns visitor analytics on only when asked to
    run: st.fresh ? (o.noAnalytics ? "npx genclass init" : "npx genclass init --analytics") : vite ? "npx genclass setup" : "npx genclass connect",
    human: null,
  });

  // 2b. this app's plan page (genclass.dev/account/billing?project=<id>): an app past the apps its plan covers waits
  // there (past Free's: Solo Dev; past a paid plan's: a bigger plan), and a paying account's new app may continue
  // with its plan there once (never required). A Free app within Free's apps has nothing to choose (plans.json version
  // 10): no page opens for it. An app of a team the account is in has nothing to choose: its owner does. On a server
  // that still sells the command (cli.paid false), its plan's step, once the setup is done, covers the app (the
  // owner's call, 2026-11-24: no paywall before the setup). A genclass.dev that sells nothing (self-hosted, or a local
  // `wrangler dev`: cli.via "open") has no plan page to wait on
  const proLater = !!cli && !cli.paid;
  const appOffer = proLater || cli?.via === "open" ? null : appPlanOffer(app, me?.offer ?? null, accountPaid(me));
  steps.push({
    id: "app-plan",
    title: "App plan",
    doing: appOffer?.current ? `Continue with ${appOffer.current} for this app` : "Choose this app's plan",
    // an app the account's plan already covers (paid, in its trial, GenClass's grant) has its plan: the step is done,
    // so no page opens and nothing waits (the 0.3.9 user stories: a third browser page right after paying, and a
    // setup that stopped there). Its plan page stays one link away, in the detail
    // an app with its plan is done: paid, granted, or on Free within Free's apps where the command runs on Free
    // (plans.json version 10), never "left out"
    state: proLater ? "optional" : appOffer ? (appOffer.current && !appOffer.needs ? "done" : "todo") : app?.plan && !app.needsPlan && !app.shared && (app.plan.source || cli?.paid) ? "done" : "optional",
    blocking: !(appOffer?.current && !appOffer.needs),
    detail: !me || !app?.plan
      ? (app?.shared ? "the team's owner chooses it" : "")
      : proLater && !app.shared
        ? `with ${cli.plan}, after the setup`
        : appOffer
        ? appOffer.needs
          ? appOffer.paying
            ? `${appOffer.current ?? "Your plan"} covers no more apps`
            : `${freeCovers(appOffer.free)}: this one needs ${appOffer.plan.name}`
          : appOffer.current
            ? `covered by ${appOffer.current}`
            : appOffer.price ? `${appOffer.plan.name}, ${appOffer.price}` : appOffer.plan.name
        : `${app.plan.name}${app.plan.source === "comp" ? " (set up by GenClass)" : ""}`,
    why: appOffer?.needs && appOffer.paying
      ? `Your plan covers no more apps. ${MORE_APPS}.`
      : appOffer?.current
        ? `Every new app has its plan page once. ${appOffer.current} covers this one: continue with it there.`
        : "This app's plan, on its page in your browser.",
    more: "Every app has its plan page: genclass.dev/account/billing. Plans and prices: genclass.dev/pricing.",
    run: "npx genclass setup",
    human: appOffer ? `open this app's plan page: ${appOffer.checkoutUrl}` : null,
    ...(appOffer ? { offer: appOffer } : {}),
    // the plan page is the app's: the walk asks once the app is in the account
    after: "runtime",
  });

  // 3. the dashboard: the first page seen
  steps.push({
    id: "dashboard",
    title: "Dashboard",
    doing: "See your first page",
    state: !isApp ? "optional" : app?.last_event ? "done" : app ? "waiting" : "todo",
    detail: !isApp ? "" : app?.last_event ? `last page ${ago(app.last_event, now)}` : app ? "deploy, then open your site once" : "",
    why: "It fills once your live site has been opened.",
    more: `GenClass sends nothing from localhost, so the dashboard starts with your deployed site. Deploy as you normally do, open the site, and run npx genclass again. ${seeItNow(project, { agent: agents.length > 0 })}`,
    run: null,
    human: "deploy your app and open the live site once",
    now: seeItNow(project, { agent: agents.length > 0 }),
    // nothing to watch for until the app is in the account: the walk does not offer it before
    after: "runtime",
  });

  // 4. the test workflow
  const wf = { state: /** @type {StepState} */ ("todo"), detail: "" };
  if (!isApp) wf.state = "optional";
  else if (!git.repo) Object.assign(wf, { state: "optional", detail: "not a git repository yet" });
  else if (!git.github) Object.assign(wf, { state: "optional", detail: "the repository is not on GitHub" });
  else if (workflows.length) Object.assign(wf, { state: "done", detail: workflows[0] });
  else if (!playwright) Object.assign(wf, { state: "optional", detail: "no Playwright tests yet" });
  else Object.assign(wf, { state: "todo", detail: "Playwright found · no workflow file yet" });
  steps.push({
    id: "workflow",
    title: "Test workflow",
    doing: "Add the test workflow",
    ...wf,
    why: `One new file, ${WORKFLOW_PATH}. Your tests are not changed.`,
    more: "On each pull request it runs your Playwright tests once more with slow and reordered responses, in a job of its own that is allowed to fail, and uploads small race files. It needs no secret.",
    run: "npx genclass setup",
    human: null,
  });

  // 5. the GitHub App
  const gh = { state: /** @type {StepState} */ ("todo"), detail: "", run: /** @type {string | null} */ ("npx genclass setup"), human: /** @type {string | null} */ (null) };
  if (!isApp || !git.github) Object.assign(gh, { state: "optional", detail: !isApp ? "" : git.repo ? "the repository is not on GitHub" : "not a git repository yet" });
  // a genclass.dev with no GitHub App (a collector someone hosts themselves): nothing to connect
  else if (me?.github && me.github.app === false) Object.assign(gh, { state: "optional", detail: "this genclass.dev has no GitHub App" });
  else if (!me) Object.assign(gh, { detail: "sign in to check" });
  else if (!repo || !repo.ok) Object.assign(gh, repo?.missing ? { state: "waiting", detail: "check it at genclass.dev/account/github", run: null } : { detail: `could not check${repo ? ` (${repo.reason})` : ""}` });
  else if (!repo.known) Object.assign(gh, { detail: "continue with GitHub to check", human: "install the GitHub App and continue with GitHub in your browser" });
  else if (!repo.installed) Object.assign(gh, { detail: `not on ${git.github} yet`, human: "install the GitHub App on this repository" });
  // every plan reviews private repositories since plans.json version 10: an installation the server cannot tie to a
  // plan is one not connected to this account yet
  else if (repo.needsPlan) Object.assign(gh, { state: "waiting", detail: "private repository: connect this installation to your genclass.dev account (genclass.dev/account/github)", run: null });
  else if (repo.paused) Object.assign(gh, { state: "waiting", detail: "paused on your GitHub page at genclass.dev", run: null });
  else if (repo.evidence) Object.assign(gh, { state: "done", detail: repo.prs ? `reviewing · ${repo.prs} pull request${repo.prs === 1 ? "" : "s"} so far` : "reviewing" });
  else Object.assign(gh, { state: "waiting", detail: "installed · open a pull request and the first review appears", run: null, human: workflows.length ? "commit the workflow file and open a pull request" : "open a pull request" });
  steps.push({
    id: "github-app",
    title: "GitHub App",
    doing: "Connect the GitHub App",
    ...gh,
    why: "It comments on a pull request when a page ends up wrong. It cannot read or change your code.",
    more: `The app reads the race files the test workflow uploads and posts one check and one comment, with the steps to see the problem. You install it on GitHub in your browser; this command only waits for GitHub's answer.${git.renamedFrom ? ` GitHub now calls this repository ${git.github} (this checkout's remote still says ${git.renamedFrom}); to update it: git remote set-url origin https://github.com/${git.github}.git` : ""}`,
  });

  // 6. the coding agent: done once its MCP server is configured and the dev page is linked to it, or the link cannot
  // be planned here (a framework neither link knows, GenClass not added yet): then the MCP server is all this step
  // writes, and it says what to add. An app with GenClass and a known place for the link is not connected until it is
  // there (the owner, 2026-11-25: "the mcp setup leaves the app unwired"). A setup init wrote gets the link as a file
  // of its own (agentlink.mjs: the app's code is never parsed); one GenClass was added to by hand, which agentlink.mjs
  // leaves to the person, gets the runtime CLI's own dev-only lines in its entry (`init --agent-link`, runtime
  // bin/lib/agent-link.mjs; runtimeLinkPlan)
  const linkOpen = link?.state === "planned";
  const linkFiles = linkOpen ? link.changes.map((ch) => ch.rel) : [];
  // the link's own file and the entry that imports it (agentlink.mjs planAgentLink), or Astro's layouts
  const linkMade = linkOpen ? link.changes.filter((ch) => ch.kind === "create").map((ch) => ch.rel) : [];
  const linkEdited = linkOpen ? link.changes.filter((ch) => ch.kind !== "create").map((ch) => ch.rel) : [];
  const linkWhere = linkMade.length
    ? `A dev-only file, ${linkMade.join(", ")}${linkEdited.length ? `, imported right after GenClass's import in ${linkEdited.join(", ")},` : ""}`
    : `A dev-only line after GenClass's import in ${linkFiles.join(", ")}`;
  const byInit = runtimeLinkPlan(st, link);
  const unlinked = !!byInit;
  steps.push({
    id: "agent",
    title: "Coding agent",
    doing: agents.length && linkOpen ? "Link your dev page to your coding agent" : agents.length && unlinked ? "Connect your running app to the agent" : "Connect your coding agent",
    state: !isApp ? "optional" : agents.length && !linkOpen && !unlinked ? "done" : "todo",
    detail: agents.length ? `${agents.join(", ")}${link?.state === "linked" ? " · dev page linked" : linkOpen ? " · dev page not linked yet" : unlinked ? " · your app is not connected yet" : link?.state === "manual" ? " · dev page: link by hand" : ""}` : "",
    why: agents.length && linkOpen
      ? `${linkWhere} lets your agent see the page you run. You see it first.`
      : agents.length && unlinked
        ? `Adds three dev-only lines to ${byInit.changes[0].rel}, so the agent sees your running app. You see them first.`
        : `Adds GenClass's tools and its skill to Claude Code, Cursor and other agents in this project${linkOpen ? ", and links your dev page to them" : unlinked ? ", and the dev-only lines that connect your running app" : ""}.`,
    more: `It adds GenClass's MCP server to the project's agent configuration (.mcp.json) and the skill that tells the agent how to use it (.claude/skills/genclass/SKILL.md). The server runs on your machine and lets an agent ask what went wrong on a page, replay it and check its fix.${linkOpen ? ` It also links your dev page to it: ${linkWhere.replace(/^A/, "a")} calls connectAgent in development builds only (a production build leaves it out, and npx genclass remove takes it out), so the agent sees each click, request and response on localhost and can run them again in another order.` : unlinked ? " It also adds three lines to your app's entry that only development builds run: they connect your dev pages to that server. A production build drops them, and npx genclass remove takes them out." : link?.state === "manual" ? ` The link from your dev page to it is not added here (${link.why}): ask the agent "is GenClass connected?" and it shows the dev-only lines for this app.` : ""}`,
    run: "npx genclass setup",
    human: null,
  });

  // 6b. the plan. Since plans.json version 10 every plan has the whole command (`cli` paid on Free too): the step is
  // done on a paid plan, a grant or a team's seat, and optional on Free and signed out (a bigger plan is a choice,
  // never a wait). A server that still sells the command (cli.paid false: an older or self-hosted one) keeps the step
  // as it was (the owner's calls, 2026-11-13 and 2026-11-24): once the setup is done the account starts that plan in
  // the browser, its free trial first, and the steps after it wait for it. A server that does not say (`cli`) has no
  // step to do.
  const sells = !!cli && !cli.paid;
  const paying = accountPaid(me);
  const planTitle = sells ? cli.plan : clean(me?.plan?.name ?? "Plan", 20);
  steps.push({
    id: "plan",
    title: planTitle,
    doing: sells ? (cli.trialDays ? `Start your ${cli.trialDays}-day free trial` : `Start ${cli.plan}`) : planTitle,
    // done on a plan that pays (or a team's) and on a genclass.dev with every plan open (it sells nothing)
    state: !me || !cli ? "optional" : sells ? "todo" : paying || cli.via === "open" ? "done" : "optional",
    // nothing is said on Free or signed out (an optional step's detail is read as "left out here")
    detail: !me
      ? ""
      : sells
        ? `${cli.price ?? cli.plan}${cli.trialDays ? `, ${cli.trialDays} days free` : ""}`
        : cli?.via === "team" || me.plan?.via === "team"
          ? "through your team's plan"
          : cli?.via === "open"
            ? "open on this genclass.dev"
            : "",
    why: sells
      ? `The dashboard, problems, fixes and suggestions come with ${cli.plan}${cli.trialDays ? `, ${cli.trialDays} days free to start` : ""}.`
      : me && cli
        ? "Every genclass command works on your plan. Plans and prices: genclass.dev/pricing."
        : PRO_TERMS,
    more: `${sells && cli.trialDays ? `The trial opens in your browser and the card is asked for there, on Stripe: nothing is charged if you cancel before the ${cli.trialDays} days end. ` : "A paid plan opens in your browser and is paid there, on Stripe. "}Plans differ in apps, history, model runs and team. Plans and prices: genclass.dev/pricing.`,
    run: "npx genclass upgrade",
    human: sells ? `start ${cli.plan} in your browser: ${cli.checkoutUrl}` : null,
    ...(cli ? { cli } : {}),
    after: "account",
  });

  // 7. suggestions
  const s = notes.suggest;
  steps.push({
    id: "suggestions",
    title: "Suggestions",
    doing: "See what your app is missing",
    // run once, it is done only when nothing is left on the list; until then it waits on the person, not on a command
    state: !s ? "todo" : s.failed ? "waiting" : "done",
    detail: !s ? "" : s.failed ? `${s.failed} to do${s.urgent ? `, ${s.urgent} urgent` : ""} · checked ${ago(s.at, now)}` : `nothing to do · checked ${ago(s.at, now)}`,
    why: "Checks your repository and your live site, and tells you what to do first.",
    more: "It measures what a launched app needs (search engines and AI assistants can read it, payments are live, secrets are safe, people can see the price) and explains each thing in plain words, with a prompt for your coding agent.",
    run: "npx genclass suggest",
    human: s?.failed ? "work through the list: npx genclass suggest" : null,
  });

  // the first step to do that is not skipped and does not wait on a step that is not done (dashboard: the runtime).
  // Every step waits for the sign-in, so skipping it skips them too. The setup (every step before Pro's) needs no
  // Pro; the steps after Pro's are Pro's and wait for it (a server that sells nothing, or cannot be reached, leaves
  // Pro's step optional and locks nothing)
  const signedIn = steps.find((y) => y.id === "account").state === "done";
  const pro = steps.find((y) => y.id === "plan");
  const proReady = pro.state === "done" || pro.state === "optional";
  const ready = (x) => (x.id === "account" || (signedIn && (steps.indexOf(x) <= steps.indexOf(pro) || proReady))) && (!x.after || steps.find((y) => y.id === x.after)?.state === "done");
  const next = steps.find((x) => x.state === "todo" && !(o.skip ?? []).includes(x.id) && ready(x)) ?? null;
  if (next) next.state = "next";
  return {
    cwd,
    host: host.overridden && !host.error ? host.host : null,
    app: { name: app?.name ?? project.name ?? null, framework: project.label || null, isApp, token: st.token ?? null, analytics: !!st.analytics, dashboardUrl: app?.dashboard_url ?? st.local?.dashboardUrl ?? null, site: notes.site ?? null, ...(isApp ? {} : { below: appsBelow(cwd) }) },
    account: me ? { label: accountLabel(me.account), plan: me.plan, suggestions: me.suggestions, billingUrl: me.billingUrl, github: me.github, offer: me.offer ?? null, cli: me.cli ?? null, teamPlan: me.account?.teamPlan ?? null } : null,
    /** the saved session's account when genclass.dev could not be asked (offline): the Account step counts it as
     * done, so the header names it (as not checked); `account` stays null, since nothing confirmed the session */
    savedAccount: !me && creds && offline && offline !== "expired" ? accountLabel(creds.account) : null,
    signedIn: !!me,
    /** the account's apps as genclass.dev lists them ([] signed out) */
    projects: me?.projects ?? [],
    sessionProblem: creds && !me ? offline : null,
    git: { repo: git.repo, github: git.github, root: git.root, branch: git.branch, ...(git.renamedFrom ? { renamedFrom: git.renamedFrom } : {}) },
    playwright,
    workflows,
    repo: repo?.ok ? repo : null,
    steps,
    next,
    complete: steps.every((x) => x.state === "done" || x.state === "optional" || x.blocking === false),
  };
}

/**
 * The account pays (a paid plan, in its trial, GenClass's grant) or works on a paying team's plan. Read from the
 * account's own plan (the overview's `plan`: the team's for a member, the grant's for a grant), never from `cli.paid`,
 * which says only that the command runs (true on Free since plans.json version 10). A server that sends no plan:
 * `cli.paid` is all there is.
 * @param {{ plan?: { id: string, via?: string } | null, cli?: { paid: boolean, via?: string | null } | null } | null} me
 */
export const accountPaid = (me) => !!me && (me.plan ? me.plan.id !== "free" || me.plan.via === "team" || me.cli?.via === "team" : !!me.cli?.paid);

/**
 * What one app's plan page is for, from the account's overview: null when the app has nothing to choose there (no
 * such app, a team's app, a choice made and covered, a Free app within the apps Free covers, a server that sells
 * nothing). Else the offer the page shows: `current` (the plan that covers it: Continue), `needs` (past the apps its
 * plan covers: the server's needs_plan), `paying` (accountPaid), and the page itself as `checkoutUrl`.
 * @param {object | null} app the app as the overview lists it (api.mjs withPlan)
 * @param {object | null} accountOffer the overview's `offer` (the account on Free)
 * @param {boolean} paying accountPaid
 */
export function appPlanOffer(app, accountOffer, paying) {
  if (!app || app.shared || !app.plan || !app.planUrl || (app.planChosen && !app.needsPlan)) return null;
  // on Free and within the apps Free covers (plans.json version 10: everything but the app count, history and model
  // runs): nothing to choose, whatever plan_chosen says
  if (!app.needsPlan && !app.plan.source) return null;
  const covered = !!app.plan.source && !app.needsPlan;
  if (!covered && !accountOffer && !paying) return null;
  const base = accountOffer ?? { plan: { name: "a bigger plan" }, price: "", summary: null, features: [], free: { name: "Free", apps: null } };
  return { ...base, checkoutUrl: `${app.planUrl}&from=cli`, project: { id: app.id, name: app.name, token: app.token }, needs: app.needsPlan === true, current: covered ? app.plan.name : null, paying: !!paying, chosen: app.planChosen === true };
}

/** The plan of the app with `token` (plans are per project), else the account's: what a header shows. */
export const planName = (state, token = state?.app?.token) => (state?.projects ?? []).find((p) => p.token === token && p.plan)?.plan?.name ?? state?.account?.plan?.name ?? null;

/** The state as plain data for `--json`: what a coding agent reads to know where things stand and what to run. */
/** The command for a step as a coding agent runs it: without a terminal the walk does a step only with --yes. */
// init and connect too: without --yes they write nothing, so an agent told "npx genclass init" would read the same
// state and be told it again, for ever (the 0.3.9 user stories); setup --yes does the step the way the walk does it
const forAgent = (run) => (["npx genclass setup", "npx genclass init", "npx genclass init --analytics", "npx genclass connect"].includes(run) ? "npx genclass setup --yes" : run);

export function stateJson(s) {
  // a step that waits on nothing (an app the plan already covers: its page's Continue is offered, not required) is
  // never what a coding agent is told to do next: `setup --yes` cannot click it, and would be run again and again
  const agentNext = s.next && s.next.blocking === false ? (s.steps.find((x) => x !== s.next && x.state === "todo" && x.blocking !== false) ?? null) : s.next;
  return {
    app: s.app,
    signed_in: s.signedIn,
    account: s.account ? { label: s.account.label, plan: s.account.plan } : null,
    github: s.git.github,
    // a step that does not apply here (optional: no git repository, no tests) has nothing for an agent to run
    steps: s.steps.map((x) => ({ id: x.id, title: x.title, state: x.blocking === false && x.state !== "done" ? "optional" : x.state, detail: x.detail, run: x.state === "done" || x.state === "optional" || x.blocking === false ? null : forAgent(x.run), human: x.state === "done" || x.state === "optional" ? null : x.human , ...(x.now && x.state === "waiting" ? { now: x.now } : {}) })),
    next: agentNext ? { id: agentNext.id, title: agentNext.doing, run: forAgent(agentNext.run), human: agentNext.human, why: agentNext.why } : null,
    complete: s.complete,
  };
}
