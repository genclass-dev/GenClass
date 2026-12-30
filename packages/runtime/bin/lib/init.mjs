// `genclass-runtime init` and `genclass-runtime remove` (also `npx @genclass/runtime init|remove`).
//
// init: detects the project, installs @genclass/runtime, adds the auto import as the first statement of the entry
// file, shows the diff and asks before writing. Nothing it adds draws on a page unless --devtools asks for the
// dev-only overlay. Every added line or created file carries the marker `genclass:init`, so `remove` can take out
// exactly that and nothing else (and refuses when a marked line or block was edited). Running init twice changes nothing; running it again with another --mode
// switches the marked import (or the script tag's data-mode) to that mode in place.
//
// Signed in (`login`, account.mjs), init asks before anything is sent whether a new app goes into the account
// (POST /api/account/projects) instead of getting a private dashboard link (POST /api/projects); without saved
// credentials it behaves exactly as before. `connect` (login.mjs) runs this same flow with an app of the account.

import { accessSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { detectCsp, detectProject, detectState, htmlFiles, littleToWatch, isDir, isFile, isRepoRoot, readJson, readText, walkSkipped, walkSources, versionOf, workspaceFlag } from "./detect.mjs";
import { keepFormat } from "./json-text.mjs";
import { keepBytes, writeText } from "./text.mjs";
import { MARK, hasMarker, isEmptyConfig, planRemoval, removeMarked, sinkBase, sinkNoEvidence, switchMetaConfig, switchMode, switchTagConfig, updateConfigText, writtenConfig } from "./edit.mjs";
import { AUTO, configFileChange, configFileFor, planInit, plannedFiles, scriptTag, tagSnippet } from "./plan.mjs";
import { CONFIG_FILE_RE, keepChange, keepNote, unkeepChange } from "./side-effects.mjs";
import { agentLinkLines, devCondition, planAgentLink, withAgentLink } from "./agent-link.mjs";
import { createAccountProject, readCredentials } from "./account.mjs";
import { apiHost, hostConfig, hostUrl } from "./host.mjs";
import { LOCAL_FILE, PENDING_TOKEN, START_URL, TOKEN_RE, createProject, readLocal, saveLocal, tellInstalled, tokenInFiles } from "./token.mjs";
import { SURE_KINDS, isPageFile, serverKind } from "./pages.mjs";
import { runProgram } from "./run.mjs";
import { banner, c, confirm, err, interactive, more, out, printChange, row, sym } from "./ui.mjs";
import { CMD, HOST_CLI, PKG, PKG_DIR, VERSION, compareVersions, distTags, installedVersion, versionInSpec, versionStatus } from "./version.mjs";

const MODES = ["observe", "guard", "heal"];

const REPO = "https://github.com/genclass-dev/GenClass/blob/main";
export const TELEMETRY_URL = `${REPO}/packages/runtime/TELEMETRY.md`;
export const INTERCEPTION_URL = "https://genclass.dev/docs/interception";
export const PRIVACY_URL = `${REPO}/PRIVACY.md`;
/** The plans page: forwarding to Sentry, PostHog and Datadog is not part of the free runtime; the genclass.dev collector does it for an account's apps. */
export const PRICING_URL = "https://genclass.dev/pricing";
/**
 * What a dashboard shows, said under every dashboard link the CLI prints. No plan is named here: what each plan shows
 * is genclass.dev's (billing/plans.json; since its version 10, 2026-12-04, Free has every problem, its fix prompts and
 * visitor analytics too), so the lines point at the plans page. Through a host CLI (`genclass`) they say where the
 * same is in the terminal.
 */
export const FREE_LINES = HOST_CLI
  ? ["Every problem, the pages it happens on, a fix prompt for each and visitor analytics, in the terminal:", `${CMD} dashboard`]
  : [
      "The dashboard: every problem, the pages it happens on, a fix prompt for each and visitor analytics.",
      `What each plan shows: ${PRICING_URL}. This link again: ${CMD} dashboard`,
    ];

export const USAGE = `Usage:
  genclass-runtime init   [--mode observe|guard|heal] [--token <gc_...> | --no-token]
                          [--no-telemetry | --telemetry] [--analytics | --no-analytics]
                          [--no-watch | --watch] [--model-url <url>]
                          [--sink console-json|webhook:<url>]
                          [--yes] [--dry-run] [--no-install] [--devtools] [--agent-link] [--no-network]
                          [--cwd <dir>]
  genclass-runtime remove [--yes] [--dry-run] [--keep-package] [--cwd <dir>]

init     finds your framework, installs ${PKG} (this version, ${VERSION}; an older one already in the
         project is upgraded), adds one import to your entry file, shows the diff and asks before
         writing. It draws nothing on your pages unless you pass --devtools. Running it again changes
         nothing; with another --mode it switches the import init added to that mode. It prints its own
         version and asks npm's dist-tags (at most 3 s) whether a newer release exists.
remove   takes out exactly what init added (the lines and blocks marked "${MARK}"; it changes nothing if
         one of them was edited, though attributes added to its script tag, such as defer, are fine) and
         uninstalls the package if nothing else imports it and no other GenClass package (such as
         @genclass/playwright) needs it.

  --mode <m>       observe (default: reports, never changes anything), guard or heal
  --token <gc_...> use this app token (no new app is made). By default, on a new setup and only once you
                   approve the changes (or pass --yes), init creates one at genclass.dev (sending
                   the app's name: package.json's, or the repository's or folder's when a starter
                   chose that one or it only names a part, like "web"), writes it into what it adds,
                   and saves the token and your private dashboard link in ${LOCAL_FILE} (the
                   dashboard is free, and \`dashboard\`
                   prints the link again; what each plan shows: ${PRICING_URL}). Signed in
                   (\`login\`), init first asks whether the new app goes into your GenClass account
                   instead (--yes or --in-account: it does)
                   Once its changes are written into an app with a token, init tells genclass.dev
                   (POST /api/v1/installed: the token, the framework it found, this version and the mode;
                   nothing of your code), so the app's Get started page and dashboard say it is
                   installed and ask for the live site (pages on localhost send nothing)
  --no-token       no token, no network (no dashboard; you can add one later: ${START_URL})
  --no-telemetry   turn off GenClass's anonymous diagnostics (on by default; see TELEMETRY.md and
                   PRIVACY.md). Written as an option file (genclass.config.ts/js, imported right before
                   the auto import), or data-telemetry="off" on a plain HTML script tag. Implies
                   --no-token (a dashboard only gets data while telemetry is on)
  --telemetry      undo --no-telemetry: back to the default (on, but never from local hosts); init
                   takes the opt-out out and writes no telemetry option of its own
  --analytics      turn on visitor analytics for this app's dashboard (off by default): page views, time
                   on a page, scroll depth, clicks per element (named from markup, never its text), where
                   visits come from and the device class. No cookies; one localStorage entry holds the
                   visit. They need the app's token and telemetry on, never run on localhost, and every
                   telemetry opt-out and Global Privacy Control turn them off. Written as analytics: true
                   in the option file, data-analytics="on" on a script tag, analytics=on in the Astro
                   meta line. Where the law asks for consent to analytics (the EU, EEA and UK), leave
                   them off and call runtime.analytics.start() once the visitor agrees (TELEMETRY.md)
  --no-analytics   undo --analytics: init takes the option out again (back to the default, off)
  --no-watch       leave Live Watch out. With an app's first token, init turns it on (watch: true next to the
                   token, data-watch="on" on a script tag, watch=on in the Astro meta line), says so and shows
                   it in the diff before it writes: each visit to the live site can be watched and replayed on
                   the app's dashboard. It sends the page's layout and text, clicks and scrolling; typed text is
                   dots, passwords and card fields are never read. Never from localhost, and no visit from the
                   EU, the EEA, the UK, Switzerland or Quebec is recorded. On an app that has it, --no-watch
                   takes the option out again (TELEMETRY.md)
  --watch          turn Live Watch on in an app init set up before; an app that has its token is never
                   switched on without this flag
  --model-url <u>  use a self-hosted model directory (made with \`fetch-model\`), e.g. /genclass-model/,
                   with ONNX Runtime from <u>ort/ (for a Content-Security-Policy without cdn.jsdelivr.net)
  --sink <name>    also send every detection and intervention to your own side, with no new dependency:
                   console-json (one JSON line per record on the console, for a log shipper) or
                   webhook:<url> (batched POSTs of the records to an endpoint you own). Repeat the flag or
                   separate names with commas; add :noevidence (console-json:noevidence) to send the
                   structured fields without the evidence text. Written as sinks: [...] in the option
                   file, data-sink on a script tag, sink= in the Astro meta line (README "See it where you
                   already look"). Forwarding to Sentry, PostHog or Datadog is not in the free
                   runtime (${PRICING_URL})
  --yes, -y        apply without asking
  --dry-run        show what would change; write nothing
  --no-install     do not run the package manager
  --devtools       also add the devtools overlay on your dev pages (off by default; --no-devtools
                   is still accepted and changes nothing)
  --agent-link     also add the dev-only lines that connect your running app to your coding agent
                   (GenClass's MCP server, npx -y @genclass/mcp init), right after the auto import:
                   import { connectAgent } from "@genclass/runtime/agent" and a call to it under
                   import.meta.env.DEV (Next.js and webpack: process.env.NODE_ENV === "development"), so a
                   production build drops them. On an app that already has GenClass, only those lines
  --no-network     do not ask npm for newer releases and do not tell genclass.dev the app is installed
                   (--dry-run, --no-token and --no-telemetry do neither)
  --keep-package   remove: leave ${PKG} installed
  --cwd <dir>      the project directory (default: the current directory)
  --from <spec>    install ${PKG} from this spec (a version, tag or tarball path)
  --cdn <url>      plain HTML: the script URL (default: jsDelivr, this version, with an SRI hash; other
                   URLs get no hash)
  --no-sri         plain HTML: no integrity attribute
  --sync           plain HTML: a blocking script tag (the default is defer: the page never waits for the
                   CDN; GenClass then starts after classic scripts that have neither defer nor async)`;

export class UsageError extends Error {}

const BOOL = {
  yes: "yes",
  y: "yes",
  "dry-run": "dryRun",
  "no-install": "noInstall",
  devtools: "devtools",
  "no-devtools": "noDevtools",
  "no-network": "noNetwork",
  "keep-package": "keepPackage",
  "no-sri": "noSri",
  sync: "sync",
  "no-telemetry": "noTelemetry",
  telemetry: "telemetry",
  analytics: "analytics",
  "no-analytics": "noAnalytics",
  watch: "watch",
  "no-watch": "noWatch",
  "no-token": "noToken",
  "in-account": "inAccount",
  "agent-link": "agentLink",
  brief: "brief",
  help: "help",
  h: "help",
};
const VALUE = { mode: "mode", from: "from", cdn: "cdn", cwd: "cwd", strategy: "strategy", "model-url": "modelUrl", token: "token" };
/** A --sink value: console-json (optionally :noevidence / :evidence), or webhook:<url> (src/cdn/sinks-fanout.ts parses the same). */
const SINK_RE = /^(?:console-json(?:[:=](?:no-?)?evidence)?|webhook[:=]\S+)$/;
/** sentry, posthog, datadog: not part of the free runtime (src/cdn/sinks.ts ignores those names with one console warning). */
const PRO_SINK_RE = /^(sentry|posthog|datadog)\b/i;

/** init's and remove's flags; `spec` replaces them ({ bool, value } maps of flag -> option name) for other commands. */
export function parse(argv, spec = { bool: BOOL, value: VALUE }) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("-")) throw new UsageError(`unexpected argument ${a}`);
    const eq = a.indexOf("=");
    const key = (eq > 0 ? a.slice(0, eq) : a).replace(/^--?/, "");
    if (spec.bool[key]) {
      o[spec.bool[key]] = true;
      continue;
    }
    if (key === "sink" && spec.value === VALUE) {
      // init's and remove's only: repeatable, and "console-json,webhook:/g" (a webhook URL holds no comma)
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`--sink needs a value`);
      for (const s of v.split(",").map((x) => x.trim()).filter(Boolean)) {
        if (PRO_SINK_RE.test(s)) throw new UsageError(`--sink ${s}: Sentry, PostHog and Datadog forwarding is not in the free runtime: ${PRICING_URL}. The sinks here are console-json (optionally :noevidence) and webhook:<url>`);
        if (!SINK_RE.test(s)) throw new UsageError(`--sink ${s}: the sinks are console-json (optionally :noevidence) and webhook:<url>`);
        if (!(o.sinks ??= []).includes(s)) o.sinks.push(s);
      }
      continue;
    }
    if (spec.value[key]) {
      const v = eq > 0 ? a.slice(eq + 1) : argv[++i];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`--${key} needs a value`);
      o[spec.value[key]] = v;
      continue;
    }
    throw new UsageError(`unknown option ${a}`);
  }
  if (o.mode && !MODES.includes(o.mode)) throw new UsageError(`--mode must be observe, guard or heal`);
  if (o.noTelemetry && o.telemetry) throw new UsageError(`--telemetry and --no-telemetry contradict each other`);
  if (o.analytics && o.noAnalytics) throw new UsageError(`--analytics and --no-analytics contradict each other`);
  if (o.analytics && o.noTelemetry) throw new UsageError(`--analytics needs telemetry on (visitor analytics are sent with it): drop --no-telemetry`);
  if (o.analytics && o.noToken) throw new UsageError(`--analytics needs the app's token (visitor analytics only feed its dashboard): drop --no-token`);
  if (o.watch && o.noWatch) throw new UsageError(`--watch and --no-watch contradict each other`);
  if (o.watch && o.noTelemetry) throw new UsageError(`--watch needs telemetry on (recordings are sent with it): drop --no-telemetry`);
  if (o.watch && o.noToken) throw new UsageError(`--watch needs the app's token (recordings only feed its dashboard): drop --no-token`);
  if (o.token !== undefined && o.noToken) throw new UsageError(`--token and --no-token contradict each other`);
  if (o.token !== undefined && o.noTelemetry) throw new UsageError(`--no-telemetry means no token (a dashboard only gets data while telemetry is on): drop --token`);
  if (o.token !== undefined && !TOKEN_RE.test(o.token)) throw new UsageError(`--token must be "gc_" followed by 22 letters or digits (get one: ${START_URL})`);
  if (o.strategy && !["instrumentation", "layout", "pages"].includes(o.strategy)) throw new UsageError(`--strategy must be instrumentation, layout or pages`);
  return o;
}

// ------------------------------------------------------------------------------------- package manager

const runCmd = (pm, script) => (pm === "npm" ? `npm run ${script}` : pm === "yarn" ? `yarn ${script}` : `${pm} run ${script}`);

/** The package manager's command that adds the package to the project in `cwd` (a workspace's root needs a flag for it). */
function installArgs(pm, spec, cwd) {
  const flag = cwd ? workspaceFlag(pm, cwd) : null;
  const extra = flag ? [flag] : [];
  if (pm === "pnpm") return ["pnpm", ["add", ...extra, spec]];
  if (pm === "yarn") return ["yarn", ["add", ...extra, spec]];
  if (pm === "bun") return ["bun", ["add", spec]];
  return ["npm", ["install", spec, "--no-audit", "--no-fund"]];
}

function uninstallArgs(pm, cwd) {
  if (pm === "pnpm") return ["pnpm", ["remove", PKG]];
  if (pm === "yarn") return ["yarn", ["remove", ...(cwd && workspaceFlag(pm, cwd) ? ["-W"] : []), PKG]];
  if (pm === "bun") return ["bun", ["remove", PKG]];
  return ["npm", ["uninstall", PKG, "--no-audit", "--no-fund"]];
}

/** The lowest majors the runtime's optional helpers work with (package.json's peerDependencies). */
export const PEERS = { react: 18, redux: 4, zustand: 4 };
/** "React 17" when npm would refuse the package for it: npm stops at an optional peer that is there and too old. */
function oldPeer(project, cwd) {
  if (project.pm !== "npm") return null;
  for (const [name, min] of Object.entries(PEERS)) {
    const v = project.has(name) ? versionOf(cwd, name, project.deps[name]) : null;
    if (v && v.major < min) return `${name[0].toUpperCase()}${name.slice(1)} ${v.major}`;
  }
  return null;
}

function spawn(cmd, args, cwd) {
  out(`  ${c.gray(sym.arrow)} ${c.gray([cmd, ...args].join(" "))}`);
  // Package managers write package.json afresh (sorted, reindented); what they changed goes into the file as it was, so
  // the app's own diff is the dependency alone and remove gives back the exact file.
  const pj = join(cwd, "package.json");
  const before = readText(pj);
  const r = runProgram(cmd, args, cwd);
  if (r.error) err(`  ${c.red(sym.cross)} ${r.error.message}`);
  const after = readText(pj);
  if (before !== null && after !== null && before !== after) {
    try {
      const kept = keepFormat(before, after);
      if (kept !== after) writeText(pj, kept);
    } catch {
      /* the package manager's own text stays */
    }
  }
  return r.status === 0;
}

const DEP_KEYS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
/** Whether the package.json in `cwd` names the package. */
const namesPackage = (cwd) => {
  const pkg = readJson(join(cwd, "package.json"));
  return DEP_KEYS.some((k) => typeof pkg?.[k]?.[PKG] === "string");
};
/** The version the project in `cwd` really has: named in its package.json and there in node_modules. Else null. */
const presentVersion = (cwd) => (namesPackage(cwd) ? installedVersion(cwd) : null);

/** The folder pnpm keeps its files in for the project in `cwd`: this one, or the workspace's root above it. */
function pnpmRoot(cwd) {
  for (let d = resolve(cwd); ; d = dirname(d)) {
    if (isFile(join(d, "pnpm-workspace.yaml")) || isFile(join(d, "pnpm-lock.yaml"))) return d;
    if (isRepoRoot(d) || dirname(d) === d) return cwd;
  }
}

/** The packages whose install script pnpm left out and wants a yes or no for, by name (node_modules/.modules.yaml, which pnpm writes as JSON). */
function pendingBuilds(cwd) {
  const list = readJson(join(pnpmRoot(cwd), "node_modules", ".modules.yaml"))?.ignoredBuilds;
  return Array.isArray(list) ? list.filter((x) => typeof x === "string").map((x) => x.replace(/(.)@.*$/, "$1")) : [];
}

/**
 * The line under a package manager's error when the work was done all the same. pnpm 11 and later end every install
 * with an error while a package's install script waits for a yes or no (ERR_PNPM_IGNORED_BUILDS), also in a fresh
 * clone and in a deploy, until the answer is in pnpm-workspace.yaml. That answer is the person's: nothing is approved
 * here. onnxruntime-web brings one such package, protobufjs; its script only prints a version warning, and the
 * builds the runtime loads (onnxruntime-web/webgpu, /wasm) do not have the package in them, so it can stay off.
 */
function explainError(pm, cwd) {
  const pending = pm === "pnpm" ? pendingBuilds(cwd) : [];
  if (!pending.length) {
    out(`  ${c.yellow(sym.warn)} ${pm} ended with an error, but the change was made.`);
    return;
  }
  out(`  ${c.yellow(sym.warn)} pnpm install fails until you run ${c.cyan("pnpm approve-builds")}`);
  out(`    ${pending.includes("protobufjs") ? "(leave protobufjs off) " : ""}and commit pnpm-workspace.yaml.`);
}

/**
 * Installs (or upgrades) the package. True when the project has it afterwards: what counts is that it is there, not
 * the exit code alone (explainError). After a real failure the files the package manager may have touched are as they
 * were.
 */
function installPackage(project, spec, cwd) {
  const had = presentVersion(cwd);
  const root = pnpmRoot(cwd);
  const files = [join(cwd, "package.json"), ...(project.pm === "pnpm" ? [join(root, "pnpm-lock.yaml"), join(root, "pnpm-workspace.yaml")] : [])].map((f) => ({ file: f, there: isFile(f), before: readText(f) }));
  if (spawn(...installArgs(project.pm, spec, cwd), cwd)) return true;
  const has = presentVersion(cwd);
  if (has !== null && has !== had) {
    explainError(project.pm, cwd);
    return true;
  }
  for (const { file, there, before } of files) {
    try {
      if (!there) rmSync(file, { force: true });
      else if (before !== null && readText(file) !== before) writeText(file, before);
    } catch {
      /* the package manager's own message says what went wrong */
    }
  }
  return false;
}

/** Uninstalls the package. True when it is gone afterwards, whatever the exit code (as installPackage). */
function uninstallPackage(project, cwd) {
  if (spawn(...uninstallArgs(project.pm, cwd), cwd)) return true;
  if (namesPackage(cwd) || isDir(join(cwd, "node_modules", PKG))) return false;
  explainError(project.pm, cwd);
  return true;
}

function installSpec(o) {
  if (o.from) {
    // a local tarball or directory: absolute, so the package manager resolves it from the project
    if (/^(\.{0,2}[\\/]|[a-zA-Z]:\\)/.test(o.from) || /\.tgz$/.test(o.from)) return resolve(o.from);
    return o.from.startsWith(PKG) || o.from.includes(":") ? o.from : `${PKG}@${o.from}`;
  }
  return /^\d+\.\d+\.\d+/.test(VERSION) ? `${PKG}@^${VERSION}` : PKG;
}

// ------------------------------------------------------------------------------------------- helpers

/** The project directory: --cwd, else the current directory, else the nearest parent with a package.json. */
export function projectDir(o) {
  const start = resolve(o.cwd ?? process.cwd());
  if (o.cwd || isFile(join(start, "package.json")) || htmlFiles(start).length || isRepoRoot(start) || serverKind(start)) return start;
  // never the home folder itself: a package.json left there by accident is no project
  for (let d = dirname(start); d !== dirname(d) && d !== resolve(homedir()); d = dirname(d)) {
    const kind = isFile(join(d, "package.json")) ? null : serverKind(d);
    if (!kind && isFile(join(d, "package.json"))) return d;
    // a requirements.txt in a folder of projects does not make them one: only a repository's own, or a sure sign
    if (kind && (SURE_KINDS.has(kind.id) || isRepoRoot(d))) return d;
    if (isRepoRoot(d)) break;
  }
  return start;
}

const posix = (p) => p.split(sep).join("/");
// GenClass in a file outside init's markers: the runtime imported or required, the script-tag build, or one of the
// framework integrations (@genclass/nuxt in nuxt.config, @genclass/astro in astro.config), which add the runtime
// themselves
const REF_RE = /(?:from\s+|import\s*\(?\s*|require\s*\(\s*)['"]@genclass\/(?:runtime(?:\/[\w/-]+)?|nuxt|astro)['"]|['"]@genclass\/nuxt['"]|genclass\.global(?:\.min)?\.js/;

// GenClass packages that need the runtime installed beside them (it is their peer dependency): the Playwright fixture
// loads its script-tag build into every test page, the Nuxt and Astro integrations add its import
const NEEDS_RUNTIME = new Set(["@genclass/playwright", "@genclass/nuxt", "@genclass/astro"]);

/** One key per file on disk, however its path is written. */
function fileId(f) {
  try {
    const st = statSync(f, { bigint: true });
    return `${st.dev}:${st.ino}`;
  } catch {
    return resolve(f);
  }
}

/** The project's other @genclass/* packages that need the runtime (known ones, or a peer dependency in their installed package.json). */
function runtimeNeeders(project) {
  return Object.keys(project.deps ?? {})
    .filter((n) => n !== PKG && n.startsWith("@genclass/"))
    .filter((n) => {
      if (NEEDS_RUNTIME.has(n)) return true;
      const peers = readJson(join(project.dir, "node_modules", ...n.split("/"), "package.json"))?.peerDependencies;
      return !!peers && Object.prototype.hasOwnProperty.call(peers, PKG);
    })
    .sort();
}

/** Files that use GenClass outside init's markers (a hand-written setup). */
export function manualRefs(files) {
  const found = [];
  for (const f of files) {
    const t = readText(f);
    if (t === null || !REF_RE.test(t)) continue;
    if (REF_RE.test(removeMarked(t))) found.push(f);
  }
  return found;
}

function writeChange(ch) {
  if (ch.kind === "delete") {
    rmSync(ch.file, { force: true });
    return;
  }
  // package.json: the install that ran since the plan was made wrote to it too, so the edit is made on what is there now
  const after = ch.edit ? ch.edit(readText(ch.file) ?? ch.before) : ch.after;
  if (after === null) return;
  mkdirSync(dirname(ch.file), { recursive: true });
  writeText(ch.file, after);
}

/**
 * Writes `changes`, all of them or none. Null when it is done; else what a person is told: which file could not be
 * written and why, and that every file is as it was, or which are not and where a copy of each is. A file somebody saved
 * since the preview (while it asked, or during the install) is not written over: then nothing is.
 */
export function writeChanges(changes) {
  let at = null;
  const saved = changes.find((ch) => !ch.edit && (ch.kind === "create" ? isFile(ch.file) : typeof ch.before === "string" && readText(ch.file) !== ch.before));
  if (saved) return `${saved.rel} was changed after the preview was made, so nothing was written`;
  const putBack = [];
  try {
    for (at of changes) putBack.push(keepBytes([at.file]));
    for (at of changes) writeChange(at);
    return null;
  } catch (e) {
    const rel = (file) => changes.find((ch) => ch.file === file)?.rel ?? file;
    const lost = putBack.flatMap((back) => back());
    return `Could not write ${at.rel} (${e?.message ?? e}). ${
      lost.length ? `These could not be put back as they were: ${lost.map((x) => `${rel(x.file)}${x.copy ? ` (a copy from before: ${x.copy})` : ""}`).join(", ")}` : "Your files are as they were"
    }`;
  }
}

/** Removes directories left empty by deleted files, up to (not including) root. */
function pruneEmptyDirs(file, root) {
  let d = dirname(file);
  while (d.startsWith(root + sep) && d !== root) {
    try {
      if (readdirSync(d).length) break;
      rmdirSync(d);
    } catch {
      break;
    }
    d = dirname(d);
  }
}

/**
 * The changes as diffs. A site of many pages gets the same line in each: the first page's diff, then the others by
 * name, so the change can be read whole (every file is named).
 */
function printChanges(changes) {
  const added = (ch) => {
    const was = new Set((ch.before ?? "").split(/\r?\n/));
    return ch.kind === "modify" ? (ch.after ?? "").split(/\r?\n/).filter((l) => !was.has(l)).join("\n").trim() : null;
  };
  const first = changes.find((ch) => ch.kind === "modify");
  const line = first ? added(first) : null;
  const same = line ? changes.filter((ch) => ch !== first && added(ch) === line) : [];
  const folded = new Set(same.length > 1 ? same : []);
  for (const ch of changes) if (!folded.has(ch)) printChange({ ...ch, file: ch.rel });
  if (folded.size) {
    out(`  ${c.bold(`The same line in ${folded.size} more pages`)}`);
    for (const ch of folded) out(`    ${ch.rel}`);
    out();
  }
}

/** The files a run changed, in a few words: all of them, or the first ones and how many more. */
const changedFiles = (changes) => (changes.length > 4 ? `${changes.slice(0, 3).map((ch) => ch.rel).join(", ")} and ${changes.length - 3} more` : changes.map((ch) => ch.rel).join(", "));

/**
 * The first change that cannot be written, as `{ rel, why }`, or null: asked before anything is installed, sent or
 * written, so a read-only file never leaves a project half set up.
 */
function unwritable(changes) {
  for (const ch of changes) {
    let at = ch.file;
    while (!existsSync(at) && dirname(at) !== at) at = dirname(at);
    try {
      accessSync(at, constants.W_OK);
    } catch (e) {
      return { rel: ch.rel, why: at === ch.file ? "it is read-only" : `its folder cannot be written to (${e?.code ?? "no access"})` };
    }
  }
  return null;
}

/**
 * Where init cannot make the change itself: the one line that adds GenClass, with the app's own key in it, where it
 * goes (`place`, plan.mjs tagSnippet), and the command that sees it is there. In the person's account the app is made
 * first, on their yes (`tk.pending`), so nothing in the line is left to fill in. Returns the exit code: 1, because
 * GenClass is not in the app yet.
 */
async function byHand(o, project, cwd, { why, place, lead }, tk, cfg) {
  out(`  ${c.yellow(sym.warn)} ${lead ?? `GenClass has to go in by hand here: ${why}`}.`);
  out();
  const mine = !!tk.account && !!tk.pending && !o.dryRun;
  if (mine && !o.yes) {
    briefLines(`The app goes into ${accountWhere(tk.account.account)} as "${String(tk.name ?? "").slice(0, 80) || "unnamed"}", and its key into the line to add.`);
    const ok = await confirm("Make the app and show me the line?");
    out();
    if (ok === false) {
      out("  Nothing changed.");
      out();
      return 0;
    }
    if (ok === null) tk = { why: "not a terminal" };
  }
  if (mine && tk.pending) tk = (await settleToken(tk, [], () => [])).tk;
  const token = tk.token ?? null;
  const { token: _t, ...options } = cfg;
  const tag = scriptTag({ mode: o.mode, cdn: o.cdn, sri: false, config: token ? { ...options, token } : withoutToken(options) }, PKG_DIR, VERSION);
  const { where, lines } = tagSnippet(place ?? "head", tag);
  out(`  ${c.bold(`${where}:`)}`);
  // printed whole, one line each: a wrapped line cannot be copied
  for (const l of lines) out(`    ${c.cyan(l)}`);
  out();
  if (token) {
    briefLines("The key in it is public: it ships in your page.");
    briefWhatIsOn(options, { analytics: "leave out data-analytics", watch: "leave out data-watch", telemetry: 'add data-telemetry="off"' });
  }
  out();
  out(`  Not connected yet. When the line is in: ${c.cyan(HOST_CLI ? `${CMD} status` : `${CMD} doctor`)}`);
  out();
  return 1;
}

/** The import a person adds to a project init leaves alone (refused, or not recognised). */
function manualHelp(project) {
  out(`  Add GenClass by hand: one import as the ${c.bold("first")} line of your entry file`);
  out(`    ${c.cyan(`import "${AUTO()}";`)}`);
  out(`  or, without a bundler, one tag first in <head>`);
  out(`    ${c.cyan(scriptTag({}, PKG_DIR, VERSION).replace(/ integrity="[^"]*" crossorigin="anonymous"/, ""))}`);
  if (project?.pkg) out(`  and install it: ${c.cyan(installArgs(project.pm ?? "npm", installSpec({}), project.dir).flat().join(" "))}`);
  out();
}

function recommendations(project, state) {
  const recs = [];
  // Redux Toolkit (devTools on by default) and createStore + the Redux DevTools compose/enhancer are discovered by the
  // auto import (autoState) as full adapters: the manual enhancer is for stores created without them
  if (state.redux) {
    const line =
      state.redux.kind === "toolkit"
        ? `configureStore({ reducer, enhancers: (getDefault) => getDefault().concat(genclassEnhancer(GenClass.runtime, { name: "app" })) })`
        : `createStore(reducer, genclassEnhancer(GenClass.runtime, { name: "app" }))`;
    recs.push({
      title: `Redux store in ${state.redux.file} (found automatically when created with Redux Toolkit or the Redux DevTools compose; otherwise)`,
      lines: [`import { GenClass } from "${PKG}";`, `import { genclassEnhancer } from "${PKG}/redux";`, line],
    });
  }
  if (state.zustand) {
    recs.push({
      title: `Zustand store in ${state.zustand.file} (a devtools() store is observed automatically; to let GenClass hold or drop its writes)`,
      lines: [`import { GenClass } from "${PKG}";`, `import { genclass } from "${PKG}/zustand";`, `create(genclass(GenClass.runtime, "store")((set) => ({ /* your store */ })))`],
    });
  }
  if (project.has("react") && state.useState > 0 && !state.redux && !state.zustand) {
    recs.push({
      title: `React state (${state.useState} useState call${state.useState === 1 ? "" : "s"} in ${state.useStateFiles} file${state.useStateFiles === 1 ? "" : "s"}) is observed automatically; for state GenClass should be able to protect (carts, results, saved forms)`,
      lines: [`import { useGenClassState } from "${PKG}/react";`, `const [cart, setCart] = useGenClassState("cart", initialCart); // instead of useState(initialCart)`],
    });
  }
  for (const other of state.others) {
    recs.push({
      title: `${other} store`,
      lines: [`GenClass.runtime.guard("store", { get: () => /* read it */, set: (v) => /* write it */, subscribe: (fn) => /* listen */ });`],
    });
  }
  return recs;
}

/** Payment SDKs: a project that depends on one has a money flow GenClass should only observe. */
const PAYMENT_DEPS = [
  "stripe",
  "@stripe/stripe-js",
  "@stripe/react-stripe-js",
  "@paypal/paypal-js",
  "@paypal/react-paypal-js",
  "braintree-web",
  "@braintree/browser-drop-in",
  "@adyen/adyen-web",
  "@square/web-sdk",
  "@paddle/paddle-js",
  "@lemonsqueezy/lemonsqueezy.js",
  "@recurly/recurly-js",
  "@mollie/api-client",
  "@shopify/storefront-api-client",
];
/** Source paths named like a money flow (a checkout page, a payments module). */
const MONEY_PATH = /(^|[\\/])(checkout|payments?|billing|subscriptions?)([\\/._-]|$)/i;

/** Evidence of a payment flow: the payment SDKs the project depends on and up to 3 source paths named like one. */
export function moneyFlows(project, files) {
  const deps = PAYMENT_DEPS.filter((d) => project.has?.(d));
  const paths = files.map((f) => posix(relative(project.dir, f))).filter((r) => MONEY_PATH.test(r)).slice(0, 3);
  return deps.length || paths.length ? { deps, paths } : null;
}

/**
 * Suggest requests.protect for payment and sign-in endpoints (an opt-in preset; nothing is applied): protected
 * requests, their responses and what those responses write are observe-only in every mode (INTERCEPTION.md).
 */
function printMoneyAdvice(money, cfgFile) {
  if (!money) return;
  const found = [...money.deps, ...money.paths].slice(0, 3).join(", ");
  out(`  ${c.bold("Payments")} ${c.gray(`(found ${found}; not applied)`)}`);
  out(`    GenClass recommends keeping checkout and sign-in requests observe-only in every mode: it then never holds,`);
  out(`    retries, caches, coalesces or drops them, nor what their responses write. Add to GenClass's options`);
  out(`    (${cfgFile ? `${cfgFile}, ` : ""}window.GENCLASS_CONFIG or GenClass.init({ ... })):`);
  out(`        ${c.cyan(`requests: { protect: ["preset:payments", "preset:auth"] }`)}`);
  out(`    Details: ${INTERCEPTION_URL}#money-and-identity-flows`);
  out();
}

/** The scan command (cli-scan): a headless pass of the measured checks over a URL. */
// inside the `genclass` command it is that command's own scan
export const SCAN_CMD = HOST_CLI ? `${CMD} scan <url>` : "npx @genclass/runtime scan <url>";

/** One sentence when the project looks mostly static (issue 94): GenClass has little to find there. */
function printLittleToWatch(kind) {
  if (!kind) return;
  const why = kind === "none" ? "No fetch, XHR, WebSocket or EventSource call was found in your sources" : "Your page has one script";
  out(`  ${c.bold("Note")} ${why}, so GenClass will have little to find here. For a mostly static site, try ${c.cyan(SCAN_CMD)}.`);
  out();
}

function printRecommendations(recs) {
  if (!recs.length) return;
  out(`  ${c.bold("Optional")} ${c.gray("(not applied: the auto import already finds your app state; these let GenClass hold, drop or roll back writes to it)")}`);
  for (const r of recs) {
    out(`    ${sym.dot} ${r.title}:`);
    for (const l of r.lines) out(`        ${c.cyan(l)}`);
  }
  out();
}

// ----------------------------------------------------------------------------------------- options

/** The options init writes: { token?, telemetry?, analytics?, watch?, model?, sinks? } (empty: none). init() adds `watch: true` with an app's first token. */
export function configOf(o, token) {
  const c = {};
  if (token) c.token = token;
  if (o.noTelemetry) c.telemetry = false;
  else if (o.telemetry) c.telemetry = true;
  if (o.analytics) c.analytics = true;
  else if (o.noAnalytics) c.analytics = false;
  if (o.watch) c.watch = true;
  else if (o.noWatch) c.watch = false;
  if (o.modelUrl) {
    const u = o.modelUrl.endsWith("/") ? o.modelUrl : `${o.modelUrl}/`;
    c.model = { baseUrl: u, ortWasmPaths: `${u}ort/` };
  }
  if (o.sinks?.length) c.sinks = [...o.sinks];
  return c;
}

/** What each sink does, for the notices. */
const SINK_WHAT = {
  "console-json": "one JSON line per record on the console",
  webhook: "batched POSTs of the records to your endpoint (route, diagnosis, action and the evidence text GenClass prints; nothing else)",
};
/** Where findings go besides the console: the sinks init writes and what each sends. */
function sinksNotice(cfg, where) {
  if (!cfg.sinks?.length) return;
  row("Findings", `${c.bold(cfg.sinks.join(", "))} ${c.gray(`(--sink${where ? `, written to ${where}` : ""})`)}`);
  more("Every detection, intervention, undo and breaker trip goes there as well as to the console:");
  for (const s of cfg.sinks) more(`${sym.dot} ${s}: ${SINK_WHAT[sinkBase(s)] ?? ""}${sinkNoEvidence(s) ? " (the structured fields only, no evidence text)" : ""}`);
}

/** Telemetry disclosure: it is on by default, what it sends, how to turn it off, where the policy is. */
function telemetryNotice(cfg, where) {
  if (cfg.telemetry === false) {
    row("Telemetry", `off ${c.gray(`(--no-telemetry${where ? `, written to ${where}` : ""})`)}`);
    return;
  }
  row("Telemetry", `${c.bold("on")}${cfg.telemetry ? c.gray(" (--telemetry)") : c.gray(" (the default)")}`);
  more(`Anonymous counts and decisions go to GenClass's maintainers: no page text, cookies or IP addresses, never from localhost. Off: ${c.cyan(`${CMD} init --no-telemetry`)}`);
  more(`What is sent: ${TELEMETRY_URL}`);
  more(`Privacy: ${PRIVACY_URL}`);
}

/** What visitor analytics count and keep, in one sentence (TELEMETRY.md "Interaction analytics" is the full list). */
const ANALYTICS_WHAT = "page views, time on a page, scroll depth, clicks per element (never its text), where visits come from and the device class go to this app's dashboard. No cookies; one localStorage entry holds the visit. Never from localhost.";
/** The consent advice of TELEMETRY.md, said wherever init turns analytics on. */
const ANALYTICS_CONSENT = "Where the law asks for a visitor's consent to analytics (the EU, EEA and UK), turn them off and call runtime.analytics.start() once the visitor agrees.";
export const ANALYTICS_URL = `${TELEMETRY_URL}#interaction-analytics`;
/** The command that turns them off again: the `genclass` command has a short name for init's own flag. */
const ANALYTICS_OFF = HOST_CLI ? `${CMD} analytics off` : `${CMD} init --no-analytics`;

/** Visitor analytics disclosure (--analytics): that they are on, what is counted and kept, consent, how to turn them off. */
function analyticsNotice(cfg, where) {
  if (cfg.analytics === undefined) return;
  if (cfg.analytics === false) {
    row("Analytics", `off ${c.gray("(--no-analytics)")}`);
    return;
  }
  row("Analytics", `${c.bold("on")} ${c.gray(`(--analytics${where ? `, written to ${where}` : ""})`)}`);
  more(`Visitor analytics: ${ANALYTICS_WHAT}`);
  more(ANALYTICS_CONSENT);
  // on a line of its own, so a narrow terminal never breaks the command in two
  more(`Off: ${c.cyan(ANALYTICS_OFF)}`);
  more(`What is sent: ${ANALYTICS_URL}`);
}

/** What Live Watch records and never reads, in a few words (TELEMETRY.md "Live Watch and recordings" is the full list). */
const WATCH_WHAT = "you can watch and replay each visit to your live site on this app's dashboard. It sends the page's layout and text, clicks and scrolling. What people type is dots, and passwords and card fields are never read. Kept 30 days. Never from localhost.";
/** What the developer owes the visitors, and where nothing is recorded (LIVE-WATCH.md section 2). */
const WATCH_CONSENT = "Say in your privacy page that visits are recorded. Visits from the EU, the EEA, the UK, Switzerland and Quebec are not. Where you ask visitors first, turn it off and call runtime.watch.start() once they agree.";
export const WATCH_URL = `${TELEMETRY_URL}#live-watch-and-recordings-beta`;
/** The command that turns it off again: the `genclass` command has a short name for init's own flag. */
const WATCH_OFF = HOST_CLI ? `${CMD} live off` : `${CMD} init --no-watch`;

/** Live Watch disclosure: that it is on, what it records and never reads, what to tell visitors, how to turn it off. */
function watchNotice(cfg, where) {
  if (cfg.watch === undefined) return;
  if (cfg.watch === false) {
    row("Live Watch", `off ${c.gray("(--no-watch)")}`);
    return;
  }
  row("Live Watch", `${c.bold("on")}${where ? c.gray(` (written to ${where})`) : ""}`);
  more(`Live Watch: ${WATCH_WHAT}`);
  more(WATCH_CONSENT);
  more(`Off: ${c.cyan(WATCH_OFF)}`);
  more(`What is sent: ${WATCH_URL}`);
}

/**
 * The three disclosures for --brief (the `genclass` command's walk), as one list: what is on, what it holds and how to
 * turn it off, then what the person owes their visitors. Everything telemetryNotice, analyticsNotice and watchNotice
 * say is here once ("a wall of text", two first-time users of 2026-12-29). `off`: how each goes off where the line is
 * added by hand (an attribute, no command).
 */
function briefWhatIsOn(cfg, off = {}) {
  const on = { analytics: cfg.analytics === true, watch: cfg.watch === true, telemetry: cfg.telemetry !== false };
  if (!on.telemetry) briefLines("Anonymous diagnostics are off (--no-telemetry).");
  if (!on.analytics && !on.watch && !on.telemetry) return;
  out();
  briefLines("On from your live site's first visit, never on localhost:", (l) => l);
  // the switch stays whole on a line of its own, so it can be copied
  const item = (text, how) => {
    const cols = Math.max(40, Math.min(100, Number(process.stdout.columns) || Number(process.env.COLUMNS) || 100)) - 6;
    fold(text, cols).forEach((l, i) => out(`  ${i ? " " : sym.dot} ${c.gray(l)}`));
    out(`    ${c.gray("Off:")} ${c.cyan(how)}`);
  };
  if (on.analytics) item("Visitor analytics: page views, time on a page, scroll depth, clicks per element (never its text), where visits come from and the device class, on this app's dashboard. No cookies; one localStorage entry holds the visit.", off.analytics ?? ANALYTICS_OFF);
  if (on.watch) item("Live Watch: records visits, to watch and replay on this app's dashboard. It sends the page's layout and text, clicks and scrolling. What people type is dots, and passwords and card fields are never read. Kept 30 days.", off.watch ?? WATCH_OFF);
  if (on.telemetry) item("Anonymous diagnostics: counts and decisions go to GenClass's maintainers, with no page text, cookies or IP addresses.", off.telemetry ?? `${CMD} init --no-telemetry`);
  out();
  if (on.watch) briefLines("Say in your privacy page that visits are recorded. Visits from the EU, the EEA, the UK, Switzerland and Quebec are not.");
  const start = [on.analytics && "runtime.analytics.start()", on.watch && "runtime.watch.start()"].filter(Boolean);
  if (start.length) briefLines(`Where a visitor has to agree first (${on.analytics ? "for analytics the law asks it in the EU, EEA and UK" : "or where you ask them"}), turn ${start.length > 1 ? "those two" : "it"} off and call ${start.join(" and ")} once they do.`);
  briefLines("What is sent:");
  out(`  ${c.gray(TELEMETRY_URL)}`);
}

/**
 * A command shown as what will run: on its label's line when it fits the window, else under it, folded between its
 * words (a narrow terminal would otherwise break a word of it in two, "--n" and "o-audit").
 */
function commandLine(label, cmd) {
  const cols = Math.max(40, Math.min(100, Number(process.stdout.columns) || Number(process.env.COLUMNS) || 100));
  if (2 + label.length + 2 + cmd.length <= cols) {
    out(`  ${c.bold(label)}  ${c.cyan(cmd)}`);
    return;
  }
  out(`  ${c.bold(label)}`);
  let line = "";
  for (const w of cmd.split(" ")) {
    if (line && 4 + line.length + 1 + w.length > cols) {
      out(`    ${c.cyan(line)}`);
      line = w;
    } else line = line ? `${line} ${w}` : w;
  }
  if (line) out(`    ${c.cyan(line)}`);
}

/** A grey sentence of the compact (--brief) output, folded to the window (40 to 100 columns), every line indented. */
function briefLines(text, paint = c.gray) {
  const cols = Math.max(40, Math.min(100, Number(process.stdout.columns) || Number(process.env.COLUMNS) || 100)) - 4;
  for (const line of fold(text, cols)) out(`  ${paint(line)}`);
}

/** `text` in lines of at most `cols` characters, broken between words. */
function fold(text, cols) {
  const lines = [];
  for (const word of String(text).split(/\s+/).filter(Boolean)) {
    if (lines.length && lines.at(-1).length + 1 + word.length <= cols) lines[lines.length - 1] += ` ${word}`;
    else lines.push(word);
  }
  return lines;
}

/** Where to put the self-hosted model: the folder the framework serves as-is. */
const publicDir = (project) => (project.framework === "sveltekit" ? "static" : project.framework === "angular" && isDir(join(project.dir, "src", "assets")) && !isDir(join(project.dir, "public")) ? "src/assets" : "public");

/**
 * A Content-Security-Policy: what GenClass needs in it, or the browser blocks it without a word on the page. The
 * default engine is part of the script, so that is the script's own address (a script tag's; a bundler's import is
 * served from the app's own) and, with a key, the address the dashboard's data goes to. Only the text model (its files
 * on --model-url, or jsDelivr) needs more (README, "Content-Security-Policy").
 */
function cspAdvice(project, files, cfg) {
  const csp = detectCsp(project.dir, files, project.pkg);
  if (!csp) return;
  const needs = [];
  if (project.framework === "html" && !csp.cdnMentioned) needs.push(["script-src", "https://cdn.jsdelivr.net"]);
  if (cfg.telemetry !== false && !csp.hostMentioned) needs.push(["connect-src", apiHost()]);
  if (cfg.model && !csp.wasmEval) needs.push(["script-src", "'wasm-unsafe-eval'"]);
  if (cfg.model) needs.push(["worker-src", "'self' blob:"]);
  if (!needs.length) return;
  out();
  out(`  ${c.yellow(sym.warn)} ${c.bold("This app has a Content-Security-Policy")} ${c.gray(`(${csp.files.slice(0, 4).join(", ")}${csp.files.length > 4 ? ", ..." : ""})`)}`);
  briefLines(`Add ${needs.length === 1 ? "this" : "these"} to it, or the browser blocks ${project.framework === "html" && !csp.cdnMentioned ? "GenClass" : cfg.model ? "its model" : "what GenClass sends to your dashboard"}:`, (l) => l);
  for (const [name, value] of needs) out(`    ${c.cyan(`${name} ${value}`)}`);
}

/**
 * init with options on a project init already set up: the options file (or the script tag's attributes, or the
 * Astro meta line) changes in place, or is added next to the marked auto import. `marked` may also be a hand-written
 * setup's files (keyFitsHandWritten): the options file then goes right before its own `/auto` import, and the line
 * that imports it is marked, so `remove` takes out both and leaves the person's import. Returns the changes (may be
 * empty).
 */
function planConfigSwitch(project, cwd, marked, cfg, readText) {
  const changes = [];
  const rel = (f) => posix(relative(cwd, f));
  const cfgFile = marked.find((f) => /genclass\.config\.[cm]?[jt]s$/.test(f));
  if (cfgFile) {
    const before = readText(cfgFile) ?? "";
    const after = updateConfigText(before, cfg);
    if (after !== before) changes.push({ file: cfgFile, rel: rel(cfgFile), kind: "modify", before, after });
    return { changes, where: rel(cfgFile) };
  }
  let where = null;
  for (const f of marked) {
    const before = readText(f) ?? "";
    let after = before;
    if (isPageFile(f)) after = switchTagConfig(before, cfg);
    else if (/\.astro$/.test(f)) after = switchMetaConfig(before, cfg);
    else if (!isEmptyConfig(writtenConfig(cfg))) {
      // the JS line init wrote: put the options import right before it
      const lines = before.split("\n");
      // (a marked line, or a line inside a block init created)
      const at = lines.findIndex((l) => /^\s*import\b[^;]*["']@genclass\/runtime\/auto(?:\/\w+)?["']/.test(l));
      if (at < 0) continue;
      const file = configFileFor(project, f);
      if (isFile(file) || setsOwnConfig(cwd)) continue;
      const q = lines[at].includes("'") ? "'" : '"';
      const semi = /;\s*(?:\/\/.*)?\r?$/.test(lines[at]) ? ";" : "";
      let spec = posix(relative(dirname(f), file)).replace(/\.[cm]?[jt]sx?$/, "");
      if (!spec.startsWith(".")) spec = `./${spec}`;
      const indent = /^\s*/.exec(lines[at])[0];
      // marked like the line it goes before, and always in a file init did not write (inside a block init created,
      // the block's own markers cover it)
      const markIt = lines[at].includes(`// ${MARK}`) || !hasMarker(before);
      lines.splice(at, 0, `${indent}import ${q}${spec}${q}${semi}${markIt ? ` // ${MARK}` : ""}`);
      after = lines.join("\n");
      const ch = configFileChange(file, cfg);
      changes.push({ ...ch, rel: rel(file) });
      where = rel(file);
    }
    if (after !== before) {
      changes.push({ file: f, rel: rel(f), kind: "modify", before, after });
      where ??= rel(f);
    }
  }
  return { changes, where };
}

/**
 * Whether the app sets window.GENCLASS_CONFIG in lines of its own. An options file next to its import would replace
 * that whole object, with the person's token and mode in it: nothing is written then.
 */
const setsOwnConfig = (cwd) => walkSources(cwd).some((f) => /GENCLASS_CONFIG/.test(removeMarked(readText(f) ?? "")));

/**
 * Whether a hand-written setup (`manual`: its files, manualRefs) can be given its key without touching the person's
 * code: it brings GenClass in with `import "@genclass/runtime/auto"` (or /auto/<mode>) in a JS or TS module and has no
 * options file next to it yet, so the key goes into init's own options file, imported right before that line. A
 * GenClass.init() call, a script tag, or the Nuxt and Astro integrations take the key in their own options: no.
 */
export function keyFitsHandWritten(project, cwd, manual) {
  if (!manual?.length) return false;
  try {
    return planConfigSwitch(project, cwd, manual, { token: PENDING_TOKEN }, readText).changes.length > 0;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------------------ init

/**
 * init --mode <m> / --no-telemetry / ... on a project init already set up: rewrite the marked code in place. A
 * pending token (`connect` creating a new app) is created after the approval. Returns { code, applied, tk }.
 */
async function switchModes(o, project, planned, install, spec, cwd, what, tk) {
  let changes = planned;
  if (what.mode) row("Mode", `${o.mode} ${c.gray("(switching what init added)")}`);
  if (what.options) row("Options", `${what.options} ${c.gray(what.byHand ? "(in a file of its own, imported right before your GenClass import)" : "(changing what init added)")}`);
  if (what.kept) row("Build", what.kept, c.yellow(sym.warn));
  out();
  out(`  ${c.bold("Changes")}`);
  out();
  for (const ch of changes) printChange({ ...ch, file: ch.rel });
  if (install) commandLine("Install", installArgs(project.pm, spec, cwd).flat().join(" "));
  out();
  if (o.dryRun) {
    out(`  ${c.gray("Dry run: nothing was written.")}`);
    out();
    return { code: 0, applied: false, tk };
  }
  if (!o.yes) {
    const ok = await confirm(what.mode ? `Switch to ${o.mode} mode${what.options ? ` (${what.options})` : ""}?` : what.options ? `Apply ${what.options}?` : "Change package.json?");
    if (ok === null) {
      out(`  Not a terminal, so nothing was written. Re-run with ${c.bold("--yes")} to apply.`);
      out();
      return { code: 1, applied: false, tk };
    }
    if (!ok) {
      out(`  Nothing changed.`);
      out();
      return { code: 0, applied: false, tk };
    }
    out();
  }
  if (install && !installPackage(project, spec, cwd)) {
    err(`  ${c.red(sym.cross)} Installing ${PKG} failed, so no files were changed.`);
    return { code: 1, applied: false, tk };
  }
  if (tk?.pending) {
    const settled = await settleToken(tk, changes, () => []);
    tk = settled.tk;
    changes = settled.changes;
    if (!changes.length) {
      err(`  ${c.red(sym.cross)} No app was created, so no files were changed.`);
      out();
      return { code: 1, applied: false, tk };
    }
  }
  const failed = writeChanges(changes);
  if (failed) {
    err(`  ${c.red(sym.cross)} ${failed}.`);
    out();
    return { code: 1, applied: false, tk };
  }
  const done = [what.mode ? `now starts in ${o.mode} mode` : null, what.options ? `options: ${what.options}` : null, what.kept && !what.mode && !what.options ? "keeps its options in production builds" : null].filter(Boolean).join("; ");
  out(`  ${c.green(sym.ok)} ${c.bold(`GenClass Runtime ${done}.`)} ${c.gray(`(${changes.map((ch) => ch.rel).join(", ")})`)}`);
  out();
  return { code: 0, applied: true, tk };
}

/**
 * `init --agent-link` on an app that already has GenClass: the dev-only lines that connect its pages to the coding
 * agent's MCP server (agent-link.mjs), shown and asked first (--yes applies, --dry-run only shows). Returns the exit
 * code: 0 when they are there (added now, or already), 1 when they could not be placed (the lines are printed).
 */
async function addAgentLink(o, project, cwd, files) {
  const plan = planAgentLink(project, cwd, files);
  if (plan.done) {
    row("Agent link", `already in ${plan.where}`);
    out();
    return 0;
  }
  if (!plan.changes.length) {
    out(`  ${c.yellow(sym.warn)} Could not add the agent link here: ${plan.manual}.`);
    out(`  Add these lines where the app starts, in a part only development builds run:`);
    for (const l of agentLinkLines(devCondition(project) ?? undefined)) out(`    ${c.cyan(l)}`);
    out();
    return 1;
  }
  // the agent entry ships from 0.3.0-beta.1: an older runtime in the project would fail the dev build's import
  const have = project.has?.(PKG) ? (installedVersion(cwd) ?? versionInSpec(project.deps[PKG])) : null;
  if (!project.has?.(PKG)) out(`  ${c.yellow(sym.warn)} ${PKG} is not in package.json: install it (${CMD} init does) for these lines to build.`);
  else if (have && compareVersions(have, "0.3.0-beta.1") === -1) out(`  ${c.yellow(sym.warn)} ${PKG} ${have} has no agent entry (0.3.0-beta.1 and later): ${CMD} init upgrades it.`);
  row("Agent link", `${plan.changes[0].rel} ${c.gray("(development builds only: a production build drops these lines)")}`);
  out();
  out(`  ${c.bold("Changes")}`);
  out();
  for (const ch of plan.changes) printChange({ ...ch, file: ch.rel });
  out();
  if (o.dryRun) {
    out(`  ${c.gray("Dry run: nothing was written.")}`);
    out();
    return 0;
  }
  if (!o.yes) {
    const ok = await confirm("Add these lines?");
    if (ok === null) {
      out(`  Not a terminal, so nothing was written. Re-run with ${c.bold("--yes")} to add them.`);
      out();
      return 1;
    }
    if (!ok) {
      out(`  Nothing changed.`);
      out();
      return 0;
    }
  }
  const failed = writeChanges(plan.changes);
  if (failed) {
    err(`  ${c.red(sym.cross)} ${failed}.`);
    out();
    return 1;
  }
  out(`  ${c.green(sym.ok)} ${c.bold("Agent link added.")} ${c.gray(`(${plan.changes.map((ch) => ch.rel).join(", ")}; ${CMD} remove takes it out)`)}`);
  out();
  return 0;
}

/** "the new app's token, telemetry off, model /genclass-model/, sinks webhook:/genclass" */
const describeConfig = (cfg) =>
  [
    cfg.token ? (cfg.token === PENDING_TOKEN ? "the new app's token" : `token ${cfg.token}`) : null,
    cfg.telemetry === false ? "telemetry off" : cfg.telemetry ? "telemetry on" : null,
    cfg.analytics === true ? "visitor analytics on" : cfg.analytics === false ? "visitor analytics off" : null,
    cfg.watch === true ? "Live Watch on" : cfg.watch === false ? "Live Watch off" : null,
    cfg.model ? `model ${cfg.model.baseUrl}` : null,
    cfg.sinks?.length ? `sinks ${cfg.sinks.join(", ")}` : null,
  ]
    .filter(Boolean)
    .join(", ");

/**
 * Telemetry, visitor analytics and Live Watch as the marked files set them (an existing setup): `telemetry: false` when
 * init wrote the opt-out, `analytics: true` and `watch: true` when it wrote those.
 */
function currentConfig(files) {
  const cur = {};
  for (const f of files) {
    const t = readText(f) ?? "";
    if (/GENCLASS_CONFIG\s*=\s*\{[^;]*\btelemetry\s*:\s*false/.test(t) || /data-telemetry=["']?off/.test(t) || /<meta[^>]*name=["']genclass["'][^>]*telemetry=off/.test(t)) cur.telemetry = false;
    if (analyticsIn(t)) cur.analytics = true;
    if (watchIn(t)) cur.watch = true;
  }
  return cur;
}

/** Whether a file's text turns visitor analytics on: the options init writes, or `analytics: true` in a hand-written GenClass.init(). */
const analyticsIn = (t) =>
  /GENCLASS_CONFIG\s*=\s*\{[^;]*\banalytics\s*:\s*true\b/.test(t) ||
  /GenClass\.init\(\s*\{[^)]*\banalytics\s*:\s*true\b/.test(t) ||
  /data-analytics=["']?on\b/.test(t) ||
  /<meta[^>]*name=["']genclass["'][^>]*\banalytics=on\b/.test(t);

/** Whether a file's text turns Live Watch on, the same way (`watch: true`, or options of its own: `watch: { sample: 0.25 }`). */
const watchIn = (t) =>
  /GENCLASS_CONFIG\s*=\s*\{[^;]*\bwatch\s*:\s*(?:true\b|\{)/.test(t) ||
  /GenClass\.init\(\s*\{[^)]*\bwatch\s*:\s*(?:true\b|\{)/.test(t) ||
  /data-watch=["']?on\b/.test(t) ||
  /<meta[^>]*name=["']genclass["'][^>]*\bwatch=on\b/.test(t);

/**
 * --model-url pointing into the app's public folder that `fetch-model --ort wasm` filled: no WebGPU ONNX Runtime
 * there, so the model must run on WASM (device "wasm"), else WebGPU devices would fail to load it.
 */
function withLocalDevice(cfg, project) {
  if (!cfg.model || !/^\//.test(cfg.model.baseUrl)) return cfg;
  try {
    const rec = JSON.parse(readFileSync(join(project.dir, publicDir(project), cfg.model.baseUrl, "ort", "ort.json"), "utf8"));
    const files = Object.keys(rec?.files ?? {});
    if (files.length && !files.some((f) => /asyncify\.wasm$/.test(f))) return { ...cfg, model: { ...cfg.model, device: "wasm" } };
  } catch {
    /* not fetched there (yet): leave the device to the runtime */
  }
  return cfg;
}

// ------------------------------------------------------------------------------------- token, dashboard

/**
 * The app token init writes: { token?, write (put it into what init adds), source, local?, pending? (a new project
 * is created once the user approves the changes; `name` is what it is called), why? (no token), wouldCreate?
 * (dry run), hint? (an existing setup without one) }. Never touches the network: `settleToken` creates the project,
 * after the user said yes. A new project is only proposed for a new setup (`fresh`), never with --token, --no-token,
 * --no-telemetry or --dry-run, or when this project already has a token.
 */
function planToken(o, project, cwd, marked, fresh) {
  if (o.noTelemetry) return { why: "--no-telemetry" };
  if (o.noToken) return { why: "--no-token" };
  const inFiles = tokenInFiles(marked);
  const local = readLocal(cwd);
  if (o.token) return { token: o.token, write: o.token !== inFiles, source: "--token", local: local?.token === o.token ? local : null };
  if (inFiles) return { token: inFiles, write: false, source: "already in your setup", local: local?.token === inFiles ? local : null };
  if (local) return { token: local.token, write: true, source: LOCAL_FILE, local };
  if (!o.telemetry && currentConfig(marked).telemetry === false) return { why: "telemetry is off in your setup" };
  // a setup init made earlier without a token (offline, --no-token, or before tokens existed): never a new project
  // as a side effect of another change (a mode switch, a re-run)
  if (!fresh) return { why: "none in your setup", hint: true };
  if (o.dryRun) return { why: "dry run", wouldCreate: true };
  return { pending: true, name: project.name };
}

/**
 * cfg without its token (what init writes when no token could be created), and without the opt-ins of analytics and Live
 * Watch: both only feed the app's dashboard, so without a token the runtime would warn on every page and record nothing.
 */
const withoutToken = (cfg) => {
  const { token: _t, analytics: _a, watch: _w, ...rest } = cfg;
  return rest;
};

/**
 * After the user approved (or --yes) and the install succeeded: create the pending project (one POST to
 * genclass.dev: in the signed-in account when `tk.account` is set, else with a private dashboard link) and put its
 * token where the planned changes hold PENDING_TOKEN. When that fails, say so and return `replan()`: the same
 * changes without a token. Returns { tk, changes }.
 */
async function settleToken(tk, changes, replan) {
  if (!tk.pending) return { tk, changes };
  const r = tk.account ? await createAccountProject(tk.account, tk.name) : await createProject(tk.name);
  if (r.ok) {
    const put = (ch) => (typeof ch.after === "string" ? { ...ch, after: ch.after.split(PENDING_TOKEN).join(r.token) } : ch);
    return { tk: { token: r.token, write: true, source: tk.account ? "account" : "new", created: r, account: tk.account }, changes: changes.map(put) };
  }
  const failed = { why: r.reason, failed: true, account: tk.account };
  tokenRow(failed);
  out();
  return { tk: failed, changes: replan() };
}

/** "dev@example.com" (or the GitHub login, or the account id) for a saved session. */
export const accountLabel = (account) => account?.email || (account?.github_login ? `GitHub ${account.github_login}` : account?.id ? `account ${account.id}` : "your account");

/**
 * Where a new app of the signed-in account goes, in words: "your account (dev@example.com)". A host CLI that knows
 * better says so through HOST_CLI.into (`genclass`: a member of a paying team with no plan of their own adds apps to
 * the team's account, which genclass.dev puts them in).
 */
export const accountWhere = (account) => (typeof HOST_CLI?.into === "string" && HOST_CLI.into ? HOST_CLI.into : `your account (${accountLabel(account)})`);

/** The command running init's flow ("init", or "connect"), for the messages that say what it will send. */
let actor = "init";

function tokenRow(tk) {
  const name = c.bold(String(tk.name ?? "").slice(0, 80) || "unnamed");
  if (tk.pending && tk.account) {
    row("Token", `a new app in ${accountWhere(tk.account.account)} ${c.gray("once you apply these changes")}`);
    more(`${actor} then sends this app's name (${name}) to ${c.cyan(hostUrl("/api/account/projects"))} with your CLI session and gets back the app's public token. ${c.cyan("--no-token")}: no token, no network.`);
    return;
  }
  if (tk.pending) {
    row("Token", `a new one for this app, created at genclass.dev ${c.gray("once you apply these changes")}`);
    more(`init then sends this app's name (${name}) to ${c.cyan(hostUrl("/api/projects"))} and gets back a public token and your private dashboard link. ${c.cyan("--no-token")}: no token, no network.`);
    return;
  }
  if (tk.token) {
    const from = tk.source === "new" ? "created for this app at genclass.dev" : tk.source === "account" ? `a new app in ${accountWhere(tk.account?.account)}` : tk.source;
    row("Token", `${tk.token} ${c.gray(`(${from})`)}`);
    more(`Public (it ships in your page). The diagnostics above also feed this app's ${tk.app || tk.source === "account" ? "dashboard in your account" : "private dashboard"}.`);
    return;
  }
  if (tk.wouldCreate) {
    const where = tk.account ? `, in your account (${accountLabel(tk.account.account)})${tk.chosen ? "" : " if you agree"}` : "";
    // connect --dry-run has read the account's apps (GET /api/me) to get here; init --dry-run sends nothing
    row("Token", `${c.gray(`a new one would be created at genclass.dev${where} (dry run: ${tk.chosen ? "nothing is created" : "no network"})`)}`);
    return;
  }
  if (tk.failed) {
    row("Token", `none: could not create one (${tk.why})`, c.yellow(sym.warn));
    // the account's plan is why (its app limit): signing in again would hit the same limit, so the way on is one of
    // the apps it has, or more room
    if (tk.account && /^upgrade needed/.test(String(tk.why))) {
      more(`GenClass works without it; you only miss the dashboard. Use one of your apps instead: ${c.cyan(`${CMD} connect`)} and pick it, or make room at ${c.cyan(hostUrl("/account"))}`);
      return;
    }
    // a network error is not the sign-in: the session is fine, so the way on is to run it again
    const net = /^network error|^no answer within/.test(String(tk.why));
    more(`GenClass works without it; you only miss the dashboard. ${tk.account ? (net ? "The app is not in your account yet: run" : `Run ${c.cyan(`${CMD} login`)} again, then`) : `Get a token at ${c.cyan(START_URL)}`} ${tk.account ? c.cyan(`${CMD} connect`) : `and run ${c.cyan(`${CMD} init --token gc_...`)}`}${tk.account && net ? " again when genclass.dev answers." : ""}`);
    return;
  }
  if (tk.hint) {
    row("Token", c.gray(`none in your setup (for a dashboard: get a token at ${START_URL}, then ${CMD} init --token gc_...)`));
    return;
  }
  row("Token", c.gray(`none (${tk.why})`));
}

/**
 * A project created in this run with a private link: save its token and the link to .genclass.local. saveLocal's
 * result, or { error }. An app in the account has no secret link: nothing is saved for it.
 */
function persistCreated(tk, cwd) {
  if (tk.created?.account) return null;
  try {
    return saveLocal(cwd, { token: tk.token, dashboardUrl: tk.created.dashboardUrl, name: tk.created.name, created: tk.created.created });
  } catch (e) {
    return { error: e?.message ?? String(e) };
  }
}

const SAVED_WHERE = {
  added: " (added to .gitignore)",
  created: " (git did not ignore it: added to a new .gitignore here)",
  listed: " (git already ignores it)",
  none: " (no git repository and no .gitignore here: keep it out of version control)",
};

/**
 * After init wrote its changes (`applied`): the dashboard link. `saved`: what persistCreated did for a project created
 * in this run (it runs before any file is written, so a failed write cannot lose the link). `remind`: a run with
 * nothing to do may repeat the link from .genclass.local. A run that wrote nothing never created a project and prints
 * no link.
 */
function dashboardNotice(tk, cwd, applied, remind = false, saved = null) {
  if (tk.created?.account || tk.app) {
    if (!applied || !tk.token) return;
    const link = tk.created?.dashboardUrl ?? tk.app?.dashboard_url ?? hostUrl("/account");
    out(`  ${c.bold("Your dashboard")}  ${c.bold(c.cyan(link))}`);
    more(c.gray(`In ${HOST_CLI?.into ? HOST_CLI.into : `your GenClass account (${accountLabel(tk.account?.account)})`}: sign in at ${new URL(apiHost()).host} to open it.`), 2);
    for (const l of FREE_LINES) out(`  ${c.gray(l)}`);
    out(`  ${c.gray("It fills once your deployed app runs with telemetry on. Local hosts (localhost, *.local, *.test, private")}`);
    out(`  ${c.gray("networks) do not send by default (telemetry: true opts them in), and visitors who opt out or send")}`);
    out(`  ${c.gray("Global Privacy Control are not counted.")}`);
    out();
    return;
  }
  const link = tk.created?.dashboardUrl ?? tk.local?.dashboardUrl;
  if (!tk.token || !link) return;
  if (!applied && !(remind && tk.local && !tk.created)) return;
  if (tk.created && saved?.error) err(`  ${c.yellow(sym.warn)} Could not write ${LOCAL_FILE} (${saved.error}): copy the link below now.`);
  out(`  ${c.bold("Your dashboard")}  ${c.bold(c.cyan(link))}`);
  out(`  ${c.yellow("Keep this link private; it is the only way to open your dashboard.")}`);
  for (const l of FREE_LINES) out(`  ${c.gray(l)}`);
  if (tk.created && saved && !saved.error) out(`  ${c.gray(`Saved in ${LOCAL_FILE}${SAVED_WHERE[saved.gitignore] ?? ""}.`)}`);
  else if (tk.local) out(`  ${c.gray(`(from ${LOCAL_FILE})`)}`);
  out(`  ${c.gray("It fills once your deployed app runs with telemetry on. Local hosts (localhost, *.local, *.test, private")}`);
  out(`  ${c.gray("networks) do not send by default (telemetry: true opts them in), and visitors who opt out or send")}`);
  out(`  ${c.gray("Global Privacy Control are not counted.")}`);
  out();
}

/**
 * Prints the GENCLASS_HOST in use when it is not genclass.dev (tests, a local wrangler dev). Every command that can
 * reach the network calls it first.
 */
export function hostNotice() {
  const h = hostConfig();
  if (h.overridden && !h.error) row("Host", `${h.host} ${c.gray("(GENCLASS_HOST is set: for tests only, instead of https://genclass.dev)")}`, c.yellow(sym.warn));
}

/**
 * The version line: this CLI's version and the npm dist-tag that points at it, and a warning when a dist-tag points at
 * a newer release (npm asked once, at most 3 s; not with --dry-run, --no-network, --no-token or --no-telemetry, nothing
 * when offline).
 */
export async function versionNotice(o) {
  const asked = !o.dryRun && !o.noNetwork && !o.noToken && !o.noTelemetry;
  const st = versionStatus(VERSION, asked ? await distTags() : null);
  const from = st.tag ? c.gray(` (npm dist-tag ${st.tag})`) : asked ? "" : c.gray(" (npm dist-tags not checked)");
  row("Version", `${PKG} ${VERSION}${from}`);
  if (st.newer) {
    // inside a host CLI (genclass), that CLI pins the runtime it installs: the way to the newer one is a newer CLI
    if (HOST_CLI) row("Newer", `${PKG} ${st.newer.version} is on npm (dist-tag ${st.newer.tag}): the newest ${HOST_CLI.name ?? "command"} installs it (${c.cyan(`npx ${HOST_CLI.name ?? "genclass"}@latest`)})`, c.yellow(sym.warn));
    else {
      const run = st.newer.tag === "latest" ? `npx ${PKG}` : `npx ${PKG}@${st.newer.tag}`;
      row("Newer", `${PKG} ${st.newer.version} is on npm (dist-tag ${st.newer.tag}): run ${c.cyan(`${run} init`)} instead`, c.yellow(sym.warn));
    }
  }
}

/** The version of ${PKG} the project has (installed, else the one its package.json names) when it is older than this CLI's. */
function olderRuntime(project, cwd) {
  if (!project.pkg || !project.has(PKG)) return null;
  const have = installedVersion(cwd) ?? versionInSpec(project.deps[PKG]);
  return have && compareVersions(have, VERSION) === -1 ? have : null;
}

// the devtools overlay in what init added: an import of the devtools entry, or a script tag's data-devtools
const OVERLAY_RE = /["']@genclass\/runtime\/devtools["']|\sdata-devtools\b/;

/**
 * The files init set up that still load the devtools overlay: init of @genclass/runtime 0.3.0-beta.6 and earlier
 * added it by default (since then only with --devtools), so a re-run says how to take it out.
 */
export function overlayFiles(marked) {
  return marked.filter((f) => OVERLAY_RE.test(readText(f) ?? ""));
}

/** The one-row hint for overlayFiles(), or null when there is nothing to say. */
export function overlayHint(project, rels) {
  if (!rels.length) return null;
  const how = project.framework === "html" ? `delete data-devtools="local" from its script tag` : `delete the statement that imports @genclass/runtime/devtools`;
  return `${rels.join(", ")} still ${rels.length === 1 ? "draws" : "draw"} the devtools overlay on dev pages. GenClass no longer adds it. To drop it, ${how}.`;
}

/** What init finds in the project directory (no writes, no network). */
export function inspectProject(o) {
  const cwd = projectDir(o);
  const project = detectProject(cwd);
  const files = project.refused || !project.framework ? [] : walkSources(cwd);
  const marked = files.filter((f) => hasMarker(readText(f) ?? ""));
  const manual = marked.length ? [] : manualRefs(files);
  const local = readLocal(cwd);
  // the key: in init's markers, else in a hand-written setup's files (GenClass.init({ token }), a meta tag, the
  // integrations' options), else in .genclass.local
  // visitor analytics: on when init's options, or a hand-written setup's own, turn them on
  const analytics = (marked.length ? marked : manual).some((f) => analyticsIn(readText(f) ?? ""));
  // Live Watch (recordings and the live screens), the same way
  const watch = (marked.length ? marked : manual).some((f) => watchIn(readText(f) ?? ""));
  const handWritten = !marked.length && manual.length > 0;
  // keyFits: a hand-written setup that connect can give its key without touching the person's code (keyFitsHandWritten)
  return { cwd, project, files, marked, handWritten, keyFits: handWritten && keyFitsHandWritten(project, cwd, manual), fresh: !marked.length && !manual.length, token: tokenInFiles(marked) ?? tokenInFiles(manual) ?? local?.token ?? null, local, analytics, watch };
}

/**
 * Signed in and about to create a new app (a fresh setup): ask whether it goes into the account. --yes, or no
 * terminal (then nothing is sent anyway: init stops before applying), means yes. Asks before anything is sent.
 */
async function offerAccount(o, tk) {
  if (!tk.pending && !tk.wouldCreate) return tk;
  const creds = readCredentials();
  if (!creds) return tk;
  // --in-account: the caller already has the person's word that the app goes into their account (the `genclass`
  // command asks for the sign-in one step before this one)
  if (tk.wouldCreate || o.yes || o.inAccount || !interactive()) return { ...tk, account: creds };
  const ok = await confirm(`Signed in as ${accountLabel(creds.account)}: create this app in your GenClass account?`);
  if (ok === false) {
    out(`  ${c.gray("Not in your account: init creates the app with a private dashboard link instead, as without an account.")}`);
    return tk;
  }
  return { ...tk, account: creds };
}

/**
 * `init`, and the second half of `connect` (ctx: { creds, app } to use an app of the account, or { creds, create:
 * name } to create one once the changes are approved; banner: false when the caller printed its own; also: { changes:
 * [{ rel, file, kind, before, after, why }], install: [command] }, what a command that sets up more writes with it:
 * shown in the same preview, under the same question, and written with the rest). Returns the exit code.
 */
/**
 * After a run that wrote GenClass into an app with a token: tell genclass.dev (token.mjs tellInstalled), so the app's
 * Get started page and dashboard stop waiting with no word of why. Not with --dry-run or --no-network, and not on a run
 * with nothing to write. Whether it was told (a failure says nothing: the dashboard still fills once the live site
 * sends).
 */
async function reportInstalled(o, tk, project) {
  if (!tk?.token || !TOKEN_RE.test(tk.token) || o.dryRun || o.noNetwork) return false;
  const r = await tellInstalled(tk.token, { framework: project.label || project.framework || undefined, runtime: VERSION, ...(o.mode ? { mode: o.mode } : {}) });
  return r.ok;
}

/** The line after a report that reached genclass.dev, and the step a person with a token takes next. */
const INSTALLED_LINE = "Your GenClass dashboard now shows this app as installed.";
const PUBLISH_STEP = "Publish the change and open your live site: visits from localhost are not sent, so your dashboard fills from the live site.";

export async function init(o, ctx = {}) {
  actor = ctx.cmd ?? "init";
  const cwd = projectDir(o);
  // --brief: the `genclass` command's walk has printed its own header, host and version; the facts below come in
  // a few lines instead of rows, and the ending is short. Every warning is still printed.
  const brief = !!o.brief;
  if (ctx.banner !== false && !brief) banner("init");
  if (ctx.banner !== false && !brief) hostNotice();
  if (ctx.banner !== false && !brief) await versionNotice(o);
  const project = detectProject(cwd);
  let cfg = withLocalDevice(configOf(o), project);
  if (project.refused) {
    out(`  ${c.yellow(sym.warn)} Not adding GenClass to ${c.bold(cwd)}: ${project.refused}.`);
    out(`  If this is a browser app, add the import as the first line of its browser entry file yourself:`);
    out(`    ${c.cyan(`import "${AUTO()}";`)}`);
    out();
    return 1;
  }
  if (!project.framework) {
    out(`  ${c.yellow(sym.warn)} Could not recognise the project in ${c.bold(cwd)}.`);
    if (project.pkg?.workspaces) out(`  It looks like a monorepo root: run init inside your app's directory (or pass --cwd apps/web).`);
    out();
    manualHelp(project);
    return 1;
  }
  if (!brief) {
    row("Project", `${c.bold(project.name)} ${c.gray(`(${project.label}${project.ts ? ", TypeScript" : ""})`)}`);
    if (project.pm) row("Packages", project.pm);
  }

  const files = walkSources(cwd);
  const marked = files.filter((f) => hasMarker(readText(f) ?? ""));
  // a hand-written setup (no init markers): init leaves the code alone, so no token is created for it
  const manual = marked.length ? [] : manualRefs(files);
  const handWritten = !marked.length && manual.length > 0;
  const fresh = !marked.length && !manual.length;
  // --agent-link on an app that already has GenClass (init's or its own): only the lines that connect it to the agent
  if (o.agentLink && !fresh) return addAgentLink(o, project, cwd, files);
  // ...except its key, when one is given for it (connect: the account's app, or a new one; --token) and it fits
  // without touching the person's code (keyFitsHandWritten: `import "@genclass/runtime/auto"`, as GenClass's starter
  // templates have it). The key goes into init's options file, imported right before that line, shown first
  const keyed = handWritten && (!!o.token || ctx.create !== undefined) && !o.noToken && !o.noTelemetry && keyFitsHandWritten(project, cwd, manual);
  // no network here: a new project (tk.pending) is created only after the user approved the changes (settleToken)
  let tk;
  if (handWritten && !keyed) tk = { why: "GenClass is set up by hand here: pass token to GenClass.init()" };
  else if (ctx.create !== undefined && !o.dryRun) tk = { pending: true, name: ctx.create, account: ctx.creds };
  else if (ctx.create !== undefined) tk = { why: "dry run", wouldCreate: true, account: ctx.creds, chosen: true };
  else {
    tk = planToken(o, project, cwd, marked, fresh);
    if (ctx.app && tk.token === ctx.app.token) tk = { ...tk, source: `your account's app "${ctx.app.name}"`, app: ctx.app, account: ctx.creds };
  }
  if (tk.write) cfg = { token: tk.token, ...cfg };
  // (a dry run of connect on a hand-written setup shows the change it would make, with the stand-in for the key)
  else if (tk.pending || (keyed && tk.wouldCreate)) cfg = { token: PENDING_TOKEN, ...cfg };
  // --analytics on a setup that has no token and gets none here (telemetry off, set up by hand, made without one):
  // the option is not written, since the runtime would record nothing and warn on every page
  const noAnalytics = cfg.analytics === true && !tk.token && !tk.pending && !tk.wouldCreate;
  if (noAnalytics) {
    const { analytics: _a, ...rest } = cfg;
    cfg = rest;
    row("Analytics", `not turned on: visitor analytics need this app's token and telemetry on (${tk.why ?? "no token"}). ${HOST_CLI ? `${CMD} setup` : `${CMD} connect`} gives the app one.`, c.yellow(sym.warn));
  }
  // --watch the same way
  if (cfg.watch === true && !tk.token && !tk.pending && !tk.wouldCreate) {
    const { watch: _w, ...rest } = cfg;
    cfg = rest;
    row("Live Watch", `not turned on: it needs this app's token and telemetry on (${tk.why ?? "no token"}). ${HOST_CLI ? `${CMD} setup` : `${CMD} connect`} gives the app one.`, c.yellow(sym.warn));
  }
  // Live Watch comes on with an app's first token (the owner, 2026-12-23: part of the onboarding, on by default), said
  // and shown in the diff before anything is written; --no-watch leaves it out. An app that has its token is never
  // switched on by a re-run: its owner may have turned it off, and its visitors' pages would be sent without a word
  const firstToken = (tk.write || tk.pending || tk.wouldCreate) && !tokenInFiles(marked);
  if (firstToken && cfg.watch === undefined && !currentConfig(marked).watch) cfg = { ...cfg, watch: true };
  // an older @genclass/runtime in the project (0.2.x from `npx @genclass/runtime init` without @beta) is upgraded:
  // without that, this init would write options and imports the installed runtime does not have
  const older = project.framework !== "html" ? olderRuntime(project, cwd) : null;
  const needsPackage = !!project.pkg && project.framework !== "html" && (!project.has(PKG) || !!older);
  const install = needsPackage && !o.noInstall;
  if (older) row("Package", `${PKG} ${older} is older than this init (${VERSION})${install ? "; init upgrades it" : ": upgrade it (--no-install)"}`, c.yellow(sym.warn));
  const spec = installSpec(o);

  if (marked.length || manual.length) {
    const where = (marked.length ? marked : manual).map((f) => posix(relative(cwd, f)));
    row("Setup", marked.length ? `already added by init in ${where.join(", ")}` : `GenClass is already imported in ${where.join(", ")}; ${actor} ${keyed ? "adds this app's key next to it and leaves that import as it is" : isEmptyConfig(writtenConfig(cfg)) ? "leaves your code alone" : "leaves that import as it is"}`);
    // `init --mode <m>` again: switch what init added to that mode, in place (GenClass.init() keeps the first
    // runtime's options, so a later GenClass.init({ mode }) in app code would not change it)
    const switches = o.mode
      ? marked
          .map((f) => {
            const before = readText(f) ?? "";
            return { file: f, rel: posix(relative(cwd, f)), kind: "modify", before, after: switchMode(before, o.mode) };
          })
          .filter((ch) => ch.after !== ch.before)
      : [];
    // --no-telemetry / --telemetry / --model-url again: change (or add) the options init wrote, on top of a mode switch
    // (on a hand-written setup too when they were asked for and fit next to its import, like its key)
    const asked = handWritten && !keyed && !isEmptyConfig(writtenConfig(cfg));
    let wrote = false;
    if ((marked.length || keyed || asked) && !isEmptyConfig(cfg)) {
      const byFile = new Map(switches.map((ch) => [ch.file, ch]));
      const sw = planConfigSwitch(project, cwd, marked.length ? marked : manual, cfg, (f) => byFile.get(f)?.after ?? readText(f));
      wrote = sw.changes.length > 0;
      for (const ch of sw.changes) {
        const prev = byFile.get(ch.file);
        byFile.set(ch.file, prev ? { ...ch, before: prev.before } : ch);
      }
      switches.splice(0, switches.length, ...[...byFile.values()].filter((ch) => ch.after !== ch.before));
    }
    // the options file, there already or added just now, in an app whose "sideEffects" drops it from production builds:
    // a setup made by 0.3.4 or earlier runs without its key there, and this repairs it
    const keeps = [...marked, ...switches.filter((ch) => ch.kind === "create").map((ch) => ch.file)].filter((f) => CONFIG_FILE_RE.test(f)).map((f) => [keepChange(f, cwd), posix(relative(cwd, f))]).filter(([ch]) => ch);
    // init's import without an options file, in an app that sets the options in lines of its own (planConfigSwitch)
    const theirs = !!marked.length && !isEmptyConfig(writtenConfig(cfg)) && marked.every((f) => /\.[cm]?[jt]sx?$/.test(f) && !CONFIG_FILE_RE.test(f)) && setsOwnConfig(cwd);
    const unwritten = !wrote && (asked || theirs);
    if (unwritten) cfg = {};
    const optionsChanged = switches.some((ch) => !o.mode || ch.kind === "create" || switchMode(ch.before, o.mode) !== ch.after);
    switches.push(...keeps.map(([ch]) => ch));
    out();
    telemetryNotice(isEmptyConfig(cfg) ? currentConfig(marked) : { ...currentConfig(marked), ...cfg }, null);
    analyticsNotice({ ...currentConfig(marked), ...cfg }, null);
    watchNotice({ ...currentConfig(marked), ...cfg }, null);
    tokenRow(tk);
    if (unwritten) row("Options", `not written: ${theirs ? "your own code sets GenClass's options" : "GenClass is set up by hand here"}, so they go into your own GenClass.init(), GENCLASS_CONFIG or script tag (${o.noTelemetry ? 'telemetry: false, or data-telemetry="off"' : "docs/runtime/API.md"})`, c.yellow(sym.warn));
    const overlay = o.devtools && !HOST_CLI ? null : overlayHint(project, overlayFiles(marked).map((f) => posix(relative(cwd, f))));
    if (overlay) row("Overlay", overlay, c.yellow(sym.warn));
    if (tk.token && !tk.app && !ctx.creds && readCredentials()) more(c.gray(`Signed in: ${CMD} connect adds this app to your account if it is not there yet.`));
    sinksNotice(cfg, null);
    cspAdvice(project, files, cfg);
    out();
    if (switches.length) {
      const r = await switchModes(o, project, switches, install, spec, cwd, { mode: !!o.mode && switches.some((ch) => switchMode(ch.before, o.mode) !== ch.before), options: optionsChanged && !isEmptyConfig(cfg) ? describeConfig(cfg) : null, byHand: keyed || asked, kept: keeps.length ? keepNote(...keeps[0]) : null }, tk);
      dashboardNotice(r.tk ?? tk, cwd, r.applied);
      return r.code || (unwritten ? 1 : 0);
    }
    if (!install) {
      if (older) out(`  ${c.yellow(sym.warn)} --no-install: upgrade it yourself: ${c.cyan(installArgs(project.pm, spec, cwd).flat().join(" "))}`);
      if (!unwritten) out(`  ${c.green("Nothing to do.")}${marked.length ? ` To take it out: ${c.cyan(`${CMD} remove`)}` : ""}`);
      out();
      dashboardNotice(tk, cwd, false, true);
      return unwritten ? 1 : 0;
    }
    out();
    out(`  ${older ? `${PKG} ${older} is older than this init.` : `${PKG} is not in package.json yet.`} Will run: ${c.cyan(installArgs(project.pm, spec, cwd).flat().join(" "))}`);
    if (o.dryRun) return unwritten ? 1 : 0;
    if (!o.yes) {
      const ok = await confirm(older ? "Upgrade it?" : "Install it?");
      if (ok === null) {
        out(`  Not a terminal: re-run with ${c.bold("--yes")}.`);
        return 1;
      }
      if (!ok) return 0;
    }
    return installPackage(project, spec, cwd) && !unwritten ? 0 : 1;
  }

  // nothing init sets up is drawn on a page unless asked for (--devtools; never through a host CLI such as genclass):
  // findings go to the console and the dashboard. --no-devtools, the opt-out of 0.3.0-beta.6 and earlier, is a no-op
  const devtools = !!o.devtools && !o.noDevtools && !HOST_CLI;
  const planFor = (config) => {
    const p = planInit(project, { mode: o.mode, devtools, cdn: o.cdn, sri: !o.noSri, sync: !!o.sync, strategy: o.strategy, config }, { pkgDir: PKG_DIR, version: VERSION });
    // --agent-link: the dev-only lines that connect the running app to the coding agent, after the auto import
    if (!o.agentLink || p.manual || !p.changes.length) return p;
    const linked = withAgentLink(project, p.changes);
    return linked ? { ...p, changes: linked } : { ...p, notes: [...(p.notes ?? []), `The agent link was not added (${devCondition(project) ? "no auto import to put it after" : "no known way to tell this project's development builds"}). By hand, in a development-only part of the app: ${agentLinkLines().join(" ")}`] };
  };
  const plan = planFor(cfg);
  if (plan.manual || !plan.changes.length) {
    // the account is known before the line is printed: the app's key goes into it
    if (!ctx.creds) tk = await offerAccount(o, tk);
    return byHand(o, project, cwd, { why: plan.manual ?? "nothing to change", place: plan.place }, tk, cfg);
  }
  const also = ctx.also?.changes ?? [];
  const stuck = o.dryRun ? null : unwritable([...plan.changes, ...also]);
  if (stuck) {
    out(`  ${c.red(sym.cross)} ${c.bold(stuck.rel)} cannot be changed: ${stuck.why}. Nothing was written.`);
    out(`  Make it writable, then run this again.`);
    out();
    return 1;
  }
  if (!brief) {
    row("Entry", posix(relative(cwd, plan.entry)));
    row("Mode", `${o.mode ?? "observe"}${o.mode ? "" : c.gray(" (default: reports only, never changes anything; --mode guard lets it act)")}`);
  }
  const cfgAtOf = (changes, config) => changes.find((ch) => /genclass\.config\.[cm]?[jt]s$/.test(ch.file))?.rel ?? (config.telemetry === false || config.analytics === true || config.watch === true || config.sinks?.length ? changes[0]?.rel : null);
  let cfgAt = cfgAtOf(plan.changes, cfg);
  if (brief) {
    out();
    out(`  ${c.bold(project.name)} ${c.gray(`${sym.dot} ${project.label}${project.pm ? ` ${sym.dot} ${project.pm}` : ""} ${sym.dot} ${posix(relative(cwd, plan.entry))}`)}`);
    briefLines(`Adds ${PKG} ${VERSION} in ${o.mode ?? "observe"} mode${o.mode ? "" : ": it reports and never changes anything"}.`, (l) => l);
    briefWhatIsOn(cfg);
    out();
  } else {
    telemetryNotice(cfg, cfgAt);
    analyticsNotice(cfg, cfgAt);
    watchNotice(cfg, cfgAt);
  }
  if (!ctx.creds) tk = await offerAccount(o, tk);
  if (brief && tk.pending && tk.account) briefLines(`The app goes into ${accountWhere(tk.account.account)} as "${String(tk.name ?? "").slice(0, 80) || "unnamed"}".`);
  else tokenRow(tk);
  sinksNotice(cfg, cfgAt);
  cspAdvice(project, files, cfg);
  out();
  out(`  ${c.bold("Changes")}`);
  out();
  printChanges(plan.changes);
  for (const ch of also) {
    if (ch.why) briefLines(ch.why, (l) => l);
    printChange({ ...ch, file: ch.rel });
  }
  if (install) commandLine("Install", installArgs(project.pm, spec, cwd).flat().join(" "));
  else if (needsPackage) out(`  ${c.yellow(sym.warn)} --no-install: ${older ? `upgrade ${PKG} yourself (${installArgs(project.pm, spec, cwd).flat().join(" ")})` : `add ${PKG} to your dependencies yourself`}.`);
  for (const cmd of (install && ctx.also?.install) || []) commandLine("And", cmd);
  for (const n of [...(plan.notes ?? []), ...(ctx.also?.notes ?? [])]) out(`  ${c.yellow(sym.warn)} ${n}`);
  out();

  const recs = recommendations(project, detectState(project, files));
  const money = moneyFlows(project, files);
  const quiet = littleToWatch(project, files);
  if (o.dryRun) {
    printRecommendations(recs);
    printMoneyAdvice(money, cfgAt);
    printLittleToWatch(quiet);
    out(`  ${c.gray("Dry run: nothing was written.")}`);
    out();
    return 0;
  }
  if (!o.yes) {
    // declined or not a terminal: nothing is written and nothing is sent (no project is created)
    const ok = await confirm("Apply these changes?");
    if (ok === null) {
      out(`  Not a terminal, so nothing was written. Re-run with ${c.bold("--yes")} to apply (or ${c.bold("--dry-run")} to preview).`);
      out();
      return 1;
    }
    if (!ok) {
      out(`  Nothing changed.`);
      out();
      return 0;
    }
    out();
  }

  if (install && !installPackage(project, spec, cwd)) {
    out();
    err(`  ${c.red(sym.cross)} ${project.pm} could not install ${PKG}, so no files were changed.`);
    const old = oldPeer(project, cwd);
    if (old) {
      // npm refuses it here in every later install too, also in the build that deploys the site: the tag needs no package
      return byHand(o, project, cwd, { place: "page", lead: `npm refuses it because of ${old}: GenClass's helper for it wants ${old.split(" ")[0]} ${PEERS[old.split(" ")[0].toLowerCase()]}. GenClass itself does not need it, and as a line in the page there is nothing to install` }, tk, cfg);
    }
    err(`  Its own message is above. Once ${c.cyan(installArgs(project.pm, spec, cwd).flat().join(" "))} works, run this again.`);
    out();
    return 1;
  }
  const settled = await settleToken(tk, plan.changes, () => {
    const p = planFor(withoutToken(cfg));
    return p.manual ? [] : p.changes;
  });
  tk = settled.tk;
  const changes = settled.changes;
  if (!changes.length) {
    err(`  ${c.red(sym.cross)} Could not set GenClass up without a token, so no files were changed. Re-run init.`);
    return 1;
  }
  if (changes !== plan.changes) cfgAt = cfgAtOf(changes, tk.token ? cfg : withoutToken(cfg));
  // no token could be made: the analytics opt-in was left out with it (withoutToken)
  const analyticsOn = cfg.analytics === true && !!tk.token;
  if (cfg.analytics === true && !tk.token) out(`  ${c.yellow(sym.warn)} Visitor analytics were left off: they need the app's token. Once the app has one: ${c.cyan(`${CMD} init --analytics`)}`);
  const watchOn = cfg.watch === true && !!tk.token;
  if (cfg.watch === true && !tk.token) out(`  ${c.yellow(sym.warn)} Live Watch was left off: it needs the app's token. It comes on when the app gets one: ${c.cyan(`${CMD} connect`)}`);
  // a project created just now: keep its private link before writing anything else (it is shown only once)
  const saved = tk.created ? persistCreated(tk, cwd) : null;
  const failed = writeChanges([...changes, ...also]);
  if (failed) {
    err(`  ${c.red(sym.cross)} ${failed}${install ? `; ${PKG} is installed` : ""}. Once it can be written, run ${c.cyan(CMD)} again${tk.token && !tk.account ? ` with ${c.cyan(`init --token ${tk.token}`)} to keep this app's token` : ""}.`);
    out();
    dashboardNotice(tk, cwd, true, false, saved);
    return 1;
  }

  out();
  // GenClass is in the app now: its Get started page and dashboard say so (before any line below, which may end the run)
  const told = await reportInstalled(o, tk, project);
  // --brief, with the app in the person's account (no private link to show once): three lines, and the walk goes on
  if (brief && (tk.created?.account || tk.app)) {
    const site = project.framework === "html";
    out(`  ${c.green(sym.ok)} ${c.bold(site ? `GenClass is in your ${changes.length === 1 ? "page" : `${changes.length} pages`}.` : "GenClass is in your app.")}`);
    briefLines(`Changed: ${changedFiles([...changes, ...also])}`);
    // how to see it run, then what is left: with a key on localhost the runtime always says one line (src/index.ts)
    const dev = project.pkg?.scripts?.dev ? "dev" : project.pkg?.scripts?.start ? "start" : null;
    briefLines(`To see it: ${site || !dev ? "open your site on this computer" : `${runCmd(project.pm, dev)}, open the app`}, ${process.platform === "darwin" ? "press Option+Command+J (F12 on Windows)" : "press F12"} and look for the line that starts with [GenClass] in the console.`);
    briefLines(`Your dashboard starts with your live site: ${site ? `upload or deploy the changed file${changes.length === 1 ? "" : "s"}` : "commit and deploy"}, then open the site once.`);
    if (analyticsOn && HOST_CLI) briefLines(`Visitors are counted from then on too: ${CMD} analytics`);
    if (watchOn && HOST_CLI) briefLines(`And you can watch them: ${CMD} live, ${CMD} recordings`);
    // left out by the person's own choice: the answer they came for is that it is off
    if (o.noWatch && !watchOn && tk.token) briefLines("Visits are not recorded.");
    if (o.noAnalytics && !analyticsOn && tk.token) briefLines("Visitors are not counted.");
    printMoneyAdvice(money, cfgAt);
    // the address part and the command each stay whole on a line of their own
    out(`  ${c.gray("Off for one page: ?genclass=off")}`);
    out(`  ${c.gray(`Undo: ${CMD} remove`)}`);
    out();
    return 0;
  }
  out(`  ${c.green(sym.ok)} ${c.bold("GenClass Runtime is set up.")} ${c.gray(`(${changedFiles(changes)})`)}`);
  if (told) out(`  ${c.green(sym.ok)} ${INSTALLED_LINE}`);
  out();
  dashboardNotice(tk, cwd, true, false, saved);
  out(`  ${c.bold("Next")}`);
  const script = project.pkg?.scripts?.dev ? "dev" : project.pkg?.scripts?.start ? "start" : null;
  if (project.framework === "html") out(`    ${sym.dot} Open your page. ${o.sync ? "GenClass starts before your other scripts." : "GenClass starts once the page is parsed, before your deferred and module scripts (--sync: before every script)."}`);
  else if (script) out(`    ${sym.dot} Run ${c.cyan(runCmd(project.pm, script))} and open the app.`);
  if (devtools && changes.some((ch) => /devtools/.test(ch.after))) out(`    ${sym.dot} An overlay at the bottom right of dev pages shows what GenClass sees (${c.bold("Alt+Shift+G")}).`);
  out(`    ${sym.dot} Findings also appear in the browser console as ${c.cyan("[GenClass] ...")} lines.`);
  if (cfg.sinks?.length) out(`    ${sym.dot} They also reach ${c.cyan(cfg.sinks.join(", "))}: ${cfg.sinks.map((s) => SINK_WHAT[sinkBase(s)] ?? s).join("; ")}.`);
  if (analyticsOn) out(`    ${sym.dot} Visitors are counted on your dashboard once the site is deployed (never from localhost).`);
  if (watchOn) out(`    ${sym.dot} Live Watch shows who is on your live site, and Recordings replays each visit, on your dashboard.`);
  if (tk.token) out(`    ${sym.dot} ${PUBLISH_STEP}`);
  out();
  printMoneyAdvice(money, cfgAt);
  printLittleToWatch(quiet);
  if (recs.length) out(`  ${c.gray(`${recs.length} optional upgrade${recs.length === 1 ? "" : "s"}:`)} ${c.cyan(`${CMD} init --dry-run`)}`);
  out(`  Off for one page: ${c.cyan("?genclass=off")}. Undo: ${c.cyan(`${CMD} remove`)}`);
  out();
  return 0;
}

// ---------------------------------------------------------------------------------------------- remove

/** The lines that bring GenClass in outside init's markers: [{ rel, line, text }], what a person or an agent wrote. */
function ownLines(users, cwd, after) {
  const found = [];
  for (const f of users) {
    const lines = (after.has(f) ? after.get(f) : readText(f) ?? "").split(/\r?\n/);
    lines.forEach((l, i) => {
      if (REF_RE.test(l)) found.push({ rel: posix(relative(cwd, f)), line: i + 1, text: l.trim() });
    });
  }
  return found;
}

/**
 * `remove`. `ctx` is for a command that has set up more than init did (`genclass`): `also` ({ changes: [{ kind, file,
 * what }], kept: [{ file, why }] }) is listed in the same preview and falls under the same yes, and `ctx.applied` is
 * set when the person said it, so that command then takes its own part out.
 */
export async function remove(o, ctx = {}) {
  const cwd = projectDir(o);
  const also = ctx.also ?? { changes: [], kept: [] };
  banner("remove");
  const project = detectProject(cwd);
  const files = walkSources(cwd);
  const changes = [];
  const after = new Map();
  const problems = [];
  for (const f of files) {
    const before = readText(f);
    if (before === null || !hasMarker(before)) continue;
    const { text: next, problems: p } = planRemoval(before);
    for (const x of p) problems.push(`${posix(relative(cwd, f))}:${x.line}: ${x.reason}`);
    if (next === before) continue;
    const rel = posix(relative(cwd, f));
    const created = before.includes(`${MARK} start`) && next.trim() === "";
    changes.push(created ? { file: f, rel, kind: "delete", before, after: "" } : { file: f, rel, kind: "modify", before, after: next });
    after.set(f, created ? "" : next);
    // the options file goes, and with it its entry in package.json's "sideEffects"
    const unkept = created && CONFIG_FILE_RE.test(f) ? unkeepChange(f, cwd) : null;
    if (unkept) changes.push(unkept);
  }
  if (problems.length) {
    out(`  ${c.yellow(sym.warn)} Not removing anything: these places carry init's marker but are not what init wrote, so`);
    out(`  taking them out could delete your code or leave half a statement behind.`);
    for (const p of problems) out(`    ${sym.dot} ${p}`);
    out();
    out(`  Restore them to what init wrote, or delete GenClass's lines there by hand (and their "${MARK}" markers), then`);
    out(`  run ${c.cyan(`${CMD} remove`)} again.`);
    out();
    return 1;
  }
  const users = files.filter((f) => REF_RE.test(after.has(f) ? after.get(f) : readText(f) ?? ""));
  const hasPkg = !!project.pkg && project.has(PKG);
  // the entry init would edit, wherever it is: one outside the project (an init before planInit refused those edited it)
  // is not in walkSources, and its import would stay under an uninstalled package. The same file on disk reached another
  // way (a link, another case in the path) was read above.
  if (hasPkg && !o.keepPackage) {
    const known = new Set(files.map(fileId));
    for (const f of plannedFiles(project, { pkgDir: PKG_DIR, version: VERSION })) if (!known.has(fileId(f)) && REF_RE.test(readText(f) ?? "")) users.push(f);
  }
  // also the places walkSources skips (.storybook, tmp, out, build, ...): read only, never edited
  if (hasPkg && !users.length && !o.keepPackage) for (const f of walkSkipped(cwd)) if (REF_RE.test(readText(f) ?? "")) users.push(f);
  // another GenClass package needs it beside it (@genclass/playwright's fixture fails without it)
  const needers = hasPkg ? runtimeNeeders(project) : [];
  const stillUsed = users.length > 0 || needers.length > 0;
  const uninstall = hasPkg && !o.keepPackage && !stillUsed && !o.noInstall;
  const own = ownLines(users, cwd, after);

  // what a person (or their agent) wrote is theirs to delete: where it is, and the way to finish
  const notAll = () => {
    out(`  ${c.yellow(sym.warn)} ${c.bold("GenClass is still in your app:")} ${own.length === 1 ? "this line was" : "these lines were"} not added by this command, so ${own.length === 1 ? "it stays" : "they stay"}.`);
    for (const x of own.slice(0, 10)) out(`    ${x.rel}:${x.line}  ${c.gray(x.text.slice(0, 100))}`);
    if (own.length > 10) out(`    ${c.gray(`and ${own.length - 10} more`)}`);
    out(`  Delete ${own.length === 1 ? "it" : "them"}, then run ${c.cyan(`${CMD} remove`)} again${hasPkg && !o.keepPackage ? `: that takes ${PKG} out of package.json too` : ""}.`);
  };
  const keptBecause = () => {
    const why = [];
    if (users.length) why.push(`still imported in ${users.slice(0, 10).map((f) => posix(relative(cwd, f))).join(", ")}${users.length > 10 ? ` and ${users.length - 10} more` : ""}`);
    if (needers.length) why.push(`${needers.join(", ")} need${needers.length === 1 ? "s" : ""} it`);
    out(`  ${c.gray(`${PKG} stays installed${why.length ? `: ${why.join("; ")}` : ""}.`)}`);
  };

  if (!changes.length && !uninstall && !also.changes.length) {
    if (own.length) notAll();
    else out(`  Nothing to remove: no lines marked ${c.bold(MARK)} in ${c.bold(cwd)}.`);
    if (hasPkg && stillUsed) keptBecause();
    for (const k of also.kept) out(`  ${c.gray(`${k.file} stays: ${k.why}.`)}`);
    out();
    return 0;
  }
  if (changes.length) {
    out(`  ${c.bold("Changes")}`);
    out();
    for (const ch of changes) printChange({ ...ch, file: ch.rel });
  }
  if (uninstall) commandLine("Uninstall", uninstallArgs(project.pm, cwd).flat().join(" "));
  else if (hasPkg) keptBecause();
  if (also.changes.length || also.kept.length) {
    if (changes.length || uninstall) out();
    out(`  ${c.bold("Also set up by this command")}`);
    for (const ch of also.changes) out(`    ${ch.kind === "delete" ? c.red("delete") : c.yellow("edit  ")}  ${c.bold(ch.file)}  ${c.gray(ch.what)}`);
    for (const k of also.kept) out(`    ${c.gray("keep  ")}  ${k.file}  ${c.gray(k.why)}`);
  }
  out();
  if (o.dryRun) {
    out(`  ${c.gray("Dry run: nothing was written.")}`);
    out();
    return 0;
  }
  const stuck = unwritable([...changes, ...also.changes.map((ch) => ({ rel: ch.file, file: ch.path, kind: ch.kind }))]);
  if (stuck) {
    err(`  ${c.red(sym.cross)} ${c.bold(stuck.rel)} cannot be changed: ${stuck.why}. Nothing was removed.`);
    err(`  Make it writable, then run this again.`);
    out();
    return 1;
  }
  if (!o.yes) {
    const ok = await confirm("Remove GenClass?");
    if (ok === null) {
      out(`  Not a terminal, so nothing was changed. Re-run with ${c.bold("--yes")}.`);
      out();
      return 1;
    }
    if (!ok) {
      out(`  Nothing changed.`);
      out();
      return 0;
    }
    out();
  }
  const failed = writeChanges(changes);
  if (failed) {
    err(`  ${c.red(sym.cross)} ${failed}. GenClass is still in your app.`);
    out();
    return 1;
  }
  ctx.applied = true;
  for (const ch of changes) if (ch.kind === "delete") pruneEmptyDirs(ch.file, cwd);
  if (uninstall && !uninstallPackage(project, cwd)) {
    err(`  ${c.red(sym.cross)} The files were restored, but uninstalling ${PKG} failed; run ${uninstallArgs(project.pm, cwd).flat().join(" ")} yourself.`);
    return 1;
  }
  out();
  if (own.length) {
    if (changes.length) out(`  ${c.green(sym.ok)} Took out what ${CMD} added ${c.gray(`(${changes.map((ch) => ch.rel).join(", ")})`)}`);
    notAll();
  } else if (changes.length || uninstall) out(`  ${c.green(sym.ok)} ${c.bold("GenClass Runtime is removed.")}${changes.length ? ` ${c.gray(`(${changes.map((ch) => ch.rel).join(", ")})`)}` : ""}`);
  // the files here are clean, the published ones are not yet: a person who uploaded them reads "removed" as gone
  if (changes.length && !own.length) out(`  ${c.gray(`Your live site keeps GenClass until you ${project.framework === "html" && !project.pkg ? `upload the changed file${changes.length === 1 ? "" : "s"} again` : "deploy this"}.`)}`);
  if (isFile(join(cwd, LOCAL_FILE)))
    out(`  ${c.gray(`${LOCAL_FILE} stays (your token and private dashboard link), and so does its .gitignore line, so the link never ends up in git; delete both when you no longer need the dashboard.`)}`);
  out();
  return 0;
}

/** The name this command goes by: the host CLI's (`npx genclass`) when one runs it, else the runtime package's own. */
const SELF = HOST_CLI ? CMD : "genclass-runtime";
/** The usage text, with the commands written the way they are typed here. */
const usage = () => (HOST_CLI ? USAGE.replace(/^ {2}genclass-runtime /gm, `  ${CMD} `) : USAGE);

/** Entry from bin/genclass-runtime.mjs. Returns the exit code. `ctx`: init's or remove's, from a command that sets up more. */
export async function run(cmd, argv, ctx = {}) {
  let o;
  try {
    o = parse(argv);
  } catch (e) {
    if (e instanceof UsageError) {
      err(`${SELF} ${cmd}: ${e.message}\n\n${usage()}`);
      return 2;
    }
    throw e;
  }
  if (o.help) {
    out(usage());
    return 0;
  }
  const h = hostConfig();
  if (cmd === "init" && h.error) {
    err(`${SELF} ${cmd}: ${h.error}`);
    return 2;
  }
  return cmd === "remove" ? remove(o, ctx) : init(o, ctx);
}
