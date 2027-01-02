// `genclass migrate sentry`: an app that reports to Sentry, moved to GenClass side by side. It finds the Sentry SDKs
// in this folder (package.json's @sentry/* packages, Python's sentry-sdk, the Sentry.init and sentry_sdk.init calls
// with the environment variables their DSN is read from, the .env files that set those), then prints the plan: keep
// Sentry first (the app's Sentry DSN saved in the dashboard's Sentry view, in the browser, so that GenClass sends
// Sentry one copy of each envelope it accepts, unchanged, in one try), then the exact DSN line for each variable,
// then deploy.
//
// Invariants:
// - Nothing is written without a yes typed at a terminal, given after step 1 is said to be done. --dry-run and --json
//   write nothing, and nor does a run without a terminal.
// - Only .env files that already set one of the DSN's variables to a Sentry DSN are changed, and only by a block at
//   their end between a `# genclass:init sentry start` and a `# genclass:init sentry end` line. The last definition of
//   a variable wins in dotenv, python-dotenv, Vite and Next.js, so the block points the SDK at GenClass, and taking it
//   out (planSentryRemoval, for `genclass remove`) gives the file back byte for byte. Code is never edited: a DSN
//   written in code is named, with the value to put there.
// - What is written comes from the file as it is after the yes, never from what was read before the question (the
//   person was in the browser for step 1 in between), and byte for byte, whatever its encoding (BYTES).
// - A file "already has" the lines only when its variables hold this app's DSN. An untouched block with another app's
//   key is replaced; one a person edited is named with what to change, never written over.
// - The app's Sentry DSN is set in the browser only: a terminal's route refuses it (telemetry-worker/src/platform/
//   api.ts upstream, AGENTS.md rule 12). Step 1 links the app's page; nothing here sends a Sentry DSN anywhere.
// - A variable is named (in the plan, and --json's `variables` and `lines`) only when it holds the DSN: an init call's
//   read that is its DSN's whole expression (perhaps with a fallback such as || ""), an .env file's Sentry DSN, or
//   SENTRY_DSN where an init names none. A read inside a condition (NODE_ENV === "production" ? ... : undefined) is
//   shown as the code has it, never as a variable to set.
// - A Sentry DSN found in a file is never printed whole: its key is masked.
// - Reads at most WALK_MAX files of at most FILE_MAX bytes, 8 folders deep, never in node_modules, build output or a
//   virtual environment.

import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { appendEnd } from "../../runtime/bin/lib/edit.mjs";
import { c, interactive, out } from "../../runtime/bin/lib/ui.mjs";
import { pickApp } from "./app.mjs";
import { dsnOf } from "./platform.mjs";
import { planName } from "./state.mjs";
import { bad, clean, good, header, note, pick, visible, width, wrap } from "./tui.mjs";

/** The first words of the lines around the block this command appends to an .env file. */
export const SENTRY_START = "# genclass:init sentry start";
export const SENTRY_END = "# genclass:init sentry end";
const START_LINE = `${SENTRY_START} (npx genclass remove takes this block out)`;

/** The .env files at the folder's root this reads, and may append to (never an example file). */
export const ENV_FILES = [".env", ".env.local", ".env.development", ".env.development.local", ".env.production", ".env.production.local"];
const WALK_MAX = 4000;
const FILE_MAX = 512 * 1024;
const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", ".nuxt", ".output", ".svelte-kit", ".vercel", ".netlify", ".turbo", ".cache", "coverage", "out", "target", "vendor", "venv", ".venv", "env", "__pycache__", ".tox", ".mypy_cache", "site-packages"]);
const CODE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py)$/;
const PY_DEPS = /^(?:requirements[\w.-]*\.txt|pyproject\.toml|Pipfile|setup\.cfg|setup\.py)$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** A Sentry DSN: https://<key>@<host>/<project id>, the host perhaps with a path before the id. */
const DSN_RE = /^https?:\/\/[^\s@/]+@[^\s/]+\/(?:[^\s]*\/)?\d+$/;

const room = () => width() - 2;
const posix = (p) => p.split(sep).join("/");
const read = (path, encoding = "utf8") => {
  try {
    return statSync(path).size <= FILE_MAX ? readFileSync(path, encoding) : null;
  } catch {
    return null;
  }
};
/**
 * How an .env file is read and written when it is changed: one character per byte, so a file that is not UTF-8 keeps
 * every byte. The block and all this looks for in the file are ASCII.
 */
const BYTES = "latin1";
/** A DSN with its key masked: https://…@o1.ingest.sentry.io/42. */
export const maskDsn = (v) => clean(String(v).replace(/\/\/[^@/\s]+@/, "//…@"), 120);
/** Text with the key (the user part) of every address in it masked, before it is cut to length. */
const maskKeys = (v) => String(v).replace(/\/\/[^@/\s"'`]+@/g, "//…@");
const block = (text, indent, next = indent, paint = (s) => s) => {
  const lines = wrap(text, room() - Math.max(visible(indent), visible(next)));
  lines.forEach((l, i) => out(`${i ? next : indent}${paint(l)}`));
};

/** The files a bounded walk finds: code, package.json files and Python's dependency files. */
function walk(cwd) {
  const found = { code: [], pkgs: [], py: [] };
  let seen = 0;
  const go = (dir, depth) => {
    if (depth > 8 || seen >= WALK_MAX) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (seen >= WALK_MAX) return;
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP.has(e.name) && !(e.name.startsWith(".") && e.name !== ".config")) go(p, depth + 1);
        continue;
      }
      if (!e.isFile()) continue;
      seen++;
      if (e.name === "package.json") found.pkgs.push(p);
      else if (PY_DEPS.test(e.name)) found.py.push(p);
      else if (CODE.test(e.name)) found.code.push(p);
    }
  };
  go(cwd, 0);
  return found;
}

/** The text of a call from its opening parenthesis to the one that closes it (strings skipped), at most 3,000 characters. */
function callText(text, open) {
  let depth = 0;
  let quote = null;
  const end = Math.min(text.length, open + 3000);
  for (let i = open; i < end; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")" && --depth === 0) return text.slice(open, i + 1);
  }
  return text.slice(open, end);
}

/**
 * The expression that starts at `from` in an init call's text, up to the comma, bracket or parenthesis that ends it
 * (strings, nested brackets and comments skipped: `//` and `/* *\/`, and `#` in Python), on one line. Reads at most
 * 400 characters.
 */
function exprAt(text, from, hashComments = false) {
  let depth = 0;
  let quote = null;
  let s = "";
  const end = Math.min(text.length, from + 400);
  const lineEnd = (i) => {
    const nl = text.indexOf("\n", i);
    return nl < 0 || nl >= end ? end : nl - 1;
  };
  for (let i = from; i < end; i++) {
    const ch = text[i];
    if (quote) {
      s += ch;
      if (ch === "\\" && i + 1 < end) s += text[++i];
      else if (ch === quote) quote = null;
      continue;
    }
    if ((ch === "/" && text[i + 1] === "/") || (ch === "#" && hashComments)) {
      i = lineEnd(i);
      s += " ";
      continue;
    }
    if (ch === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close < 0 || close >= end ? end : close + 1;
      s += " ";
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") quote = ch;
    else if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if (ch === ")" || ch === "]" || ch === "}") {
      if (depth === 0) break;
      depth--;
    } else if (ch === "," && depth === 0) break;
    s += ch;
  }
  return s.replace(/\s+/g, " ").trim();
}

// What may follow an environment read in an expression that is still only that read: TypeScript's `!` or `as string`,
// then one fallback that holds no DSN of its own (|| "", ?? undefined, Python's or "" / or None), then `as string`.
// A fallback with an address in it (|| "https://<key>@...") is a DSN written in the code: that expression is "other",
// shown with its key masked, so the plan names the DSN the code holds (the module's invariants)
const NO_URL_STR = String.raw`(?:"(?![^"]*:\/\/)[^"]*"|'(?![^']*:\/\/)[^']*')`;
const TAIL = String.raw`(?:\s*!|\s+as\s+string)?(?:\s*(?:\|\||\?\?|\bor\b)\s*(?:${NO_URL_STR}|\x60(?![^\x60]*:\/\/)[^\x60$]*\x60|undefined|null|None))?(?:\s+as\s+string)?$`;
const NAME_RE = "([A-Za-z_][A-Za-z0-9_]*)";
/** An expression that is one environment variable's read, whole (with TAIL): the variable's name is group 1. */
const ENV_READS = [
  new RegExp(String.raw`^process\.env\.${NAME_RE}${TAIL}`),
  new RegExp(String.raw`^process\.env\[\s*["'\x60]${NAME_RE}["'\x60]\s*\]${TAIL}`),
  new RegExp(String.raw`^import\.meta\.env\.${NAME_RE}${TAIL}`),
  new RegExp(String.raw`^os\.environ\[\s*["']${NAME_RE}["']\s*\]${TAIL}`),
  new RegExp(String.raw`^(?:os\.environ\.get|(?:os\.)?getenv)\s*\(\s*["']${NAME_RE}["']\s*(?:,\s*(?:${NO_URL_STR}|None)\s*)?\)${TAIL}`),
  // a name the framework puts in the code (SvelteKit's $env/static: PUBLIC_SENTRY_DSN)
  new RegExp(String.raw`^([A-Z][A-Z0-9_]*DSN[A-Z0-9_]*)${TAIL}`),
];

/** Where a DSN expression's value comes from: one environment variable read whole, a DSN written there, or something else. */
function sourceOf(expr) {
  for (const re of ENV_READS) {
    const env = re.exec(expr);
    if (env) return { kind: "env", name: env[1] };
  }
  const lit = /^["'`](https?:\/\/[^"'`\s]+)["'`]/.exec(expr);
  if (lit) return { kind: "literal", masked: maskDsn(lit[1]) };
  // a read inside a larger expression (NODE_ENV === "production" ? ... : undefined) does not hold the DSN, and a DSN
  // can sit inside one (isProd ? "https://<key>@..." : undefined): the expression is shown, its keys masked, long
  // enough that the variable a condition picks shows too (NODE_ENV === "production" ? process.env.<the DSN's> : ...)
  return { kind: "other", text: clean(maskKeys(expr), 120) };
}

/**
 * Where an init call's DSN comes from: an environment variable, a DSN written in the code, something else, or none.
 * `call` is the call's text from its opening parenthesis. An environment variable is named only when its read is the
 * whole expression (perhaps with a fallback such as `|| ""`); a read inside a larger one (a condition on NODE_ENV)
 * is "other". Python's sentry_sdk.init also takes the DSN as its first argument; the JavaScript SDKs take an options
 * object only (`lang` "js": that form is not read).
 * @param {string} call
 * @param {"js" | "python"} [lang]
 */
export function dsnSource(call, lang) {
  const text = String(call ?? "");
  const py = lang === "python";
  if (lang !== "js" && text.startsWith("(")) {
    const first = exprAt(text, 1, py);
    // the first argument, when it is not a keyword argument, **options or an object
    if (first && !/^[A-Za-z_][A-Za-z0-9_]*\s*=(?!=)/.test(first) && !/^[*{]/.test(first)) return sourceOf(first);
  }
  const short = /[{,(]\s*dsn\s*[,}]/.exec(text);
  const m = /\bdsn\s*[:=](?!=)\s*/.exec(text);
  if (!m) return short ? { kind: "other", text: "dsn" } : { kind: "none" };
  const expr = exprAt(text, m.index + m[0].length, py);
  return expr ? sourceOf(expr) : { kind: "none" };
}

/** An .env file's definitions, the last of each name: { name: value } (quotes off, a trailing comment off). */
export function envValues(text) {
  const vals = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m) continue;
    let v = m[2];
    // the closing quote may have a comment after it
    const q = /^(['"`])(.*?)\1\s*(?:#.*)?$/.exec(v);
    v = q ? q[2] : v.replace(/\s+#.*$/, "");
    vals[m[1]] = v;
  }
  return vals;
}

/**
 * What of Sentry is in the folder: the @sentry/* packages, sentry-sdk in Python's dependency files, the init calls
 * with where their DSN comes from, and the .env files that set a DSN variable (their values masked).
 * @param {string} cwd
 * @returns {{ packages: { file: string, names: string[] }[], python: { file: string }[], inits: { file: string, line: number, lang: "js" | "python", dsn: { kind: "env", name: string } | { kind: "literal", masked: string } | { kind: "other", text: string } | { kind: "none" } }[], env: { file: string, name: string, value: string | null, sentry: boolean, raw: string | null }[] }}
 *   `env`: every variable with DSN in its name; `value` (masked) and `raw` only for a Sentry DSN, null for any other.
 */
export function detectSentry(cwd) {
  const files = walk(cwd);
  const rel = (p) => posix(relative(cwd, p)) || ".";
  const packages = [];
  for (const p of files.pkgs) {
    let j = null;
    try {
      j = JSON.parse(read(p) ?? "null");
    } catch {
      j = null;
    }
    if (!j || typeof j !== "object") continue;
    const names = [...new Set(["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.keys(j[k] && typeof j[k] === "object" ? j[k] : {})).filter((x) => x.startsWith("@sentry/")))].sort();
    if (names.length) packages.push({ file: rel(p), names });
  }
  const python = files.py.filter((p) => /(?:^|[\s"'[,=])sentry[-_]sdk\b/im.test(read(p) ?? "")).map((p) => ({ file: rel(p) }));
  const inits = [];
  for (const p of files.code) {
    const text = read(p);
    if (!text || !/(?:Sentry|sentry_sdk)\s*\.\s*init\s*\(/.test(text)) continue;
    for (const m of text.matchAll(/\b(Sentry|sentry_sdk)\s*\.\s*init\s*\(/g)) {
      const open = m.index + m[0].length - 1;
      const lang = p.endsWith(".py") ? "python" : "js";
      inits.push({ file: rel(p), line: text.slice(0, m.index).split("\n").length, lang, dsn: dsnSource(callText(text, open), lang) });
      if (inits.length >= 50) break;
    }
  }
  return { packages, python, inits, env: envDsns(cwd) };
}

/** The variables with DSN in their name that the folder's .env files set (detectSentry's `env`). */
function envDsns(cwd) {
  const env = [];
  for (const f of ENV_FILES) {
    const text = read(join(cwd, f));
    if (text === null) continue;
    for (const [name, value] of Object.entries(envValues(text))) {
      if (!/DSN/i.test(name)) continue;
      // another DSN (a database's: postgres://user:password@...) is named, never shown or kept
      const sentry = DSN_RE.test(value);
      env.push({ file: f, name, value: sentry ? maskDsn(value) : null, sentry, raw: sentry ? value : null });
    }
  }
  return env;
}

/**
 * The variables the DSN is read from: the init calls' (only a read that is the DSN's whole expression), the Sentry DSN
 * variables of the .env files, and SENTRY_DSN where an init names no DSN or no init was found. Empty when every init
 * has its DSN in the code or in an expression: no variable is named that does not hold the DSN.
 */
function variablesOf(found) {
  const vars = new Set();
  for (const i of found.inits) if (i.dsn.kind === "env" && NAME.test(i.dsn.name)) vars.add(i.dsn.name);
  for (const e of found.env) if (e.sentry && /SENTRY/i.test(e.name)) vars.add(e.name);
  // the Node and Python SDKs read SENTRY_DSN when init names no DSN
  const plain = found.inits.some((i) => i.dsn.kind === "none") || (!found.inits.length && (found.packages.length || found.python.length));
  if (plain || (!vars.size && !found.inits.length)) vars.add("SENTRY_DSN");
  return [...vars];
}

/** Whether a value already points at this GenClass with this app's key. */
const ours = (value, dsn) => value === dsn;
/** A DSN with a GenClass project key, whichever app's and host's. */
const GENCLASS_DSN = /^https?:\/\/gc_[A-Za-z0-9_-]{8,64}@[^\s/]+(?:\/[^\s]*)?\/1$/;
/** Where an .env file's Sentry DSN points, in words: another app's key is masked, so its address says nothing. */
const pointsAt = (e, dsn) => (ours(e.raw, dsn) ? "GenClass's DSN already" : GENCLASS_DSN.test(e.raw) ? "another GenClass app's DSN" : e.value);

/** The file an .env file is a link to, null when it is a file of its own. */
function linkedTo(cwd, e) {
  try {
    const real = realpathSync(e.path);
    return real === join(realpathSync(cwd), e.file) ? null : real;
  } catch {
    return null;
  }
}

/**
 * What to change in each .env file, read from the disk now: the variables it sets to a Sentry DSN that is not this
 * app's GenClass DSN. `edits`: the file's text without the block it may have (`text`, in BYTES), the variables the new
 * block sets, and whether it takes the place of another app's (`replaces`). `has`: files where they all hold this
 * app's DSN by the block. `edited`: files whose block a person changed and whose variables point somewhere else.
 */
function editsFor(cwd, env, vars, dsn) {
  const edits = [];
  const has = [];
  const edited = [];
  for (const f of ENV_FILES) {
    const path = join(cwd, f);
    const text = read(path, BYTES);
    if (text === null) continue;
    const away = env.filter((e) => e.file === f && e.sentry && vars.includes(e.name) && !ours(e.raw, dsn));
    const names = away.map((e) => e.name);
    const b = blockIn(text);
    if (!b) {
      if (names.length) edits.push({ file: f, path, text, names, replaces: false });
    } else if (b.why) {
      if (names.length) edited.push({ file: f, names, value: pointsAt(away[0], dsn) });
      else has.push(f);
    } else if (names.length || b.lines.some(([, value]) => !ours(value, dsn))) {
      edits.push({ file: f, path, text: b.after, names: [...new Set([...b.lines.map(([name]) => name), ...names])], replaces: true });
    } else has.push(f);
  }
  return { edits, has, edited };
}

/** The block appended to an .env file. */
const blockLines = (names, dsn) => [START_LINE, ...names.map((v) => `${v}=${dsn}`), SENTRY_END];

/**
 * `genclass migrate sentry [--dry-run]`: finds Sentry in this folder and prints the plan, side by side first; on a
 * terminal, once step 1 is done, offers to write step 2 into the .env files that set the DSN. Exit code 0; 1 when a
 * file could not be written.
 * @param {{ what?: string | null, cwd?: string, app?: string, dryRun?: boolean, json?: boolean }} o
 * @param {{ fetchFn?: typeof fetch, now?: number }} [deps]
 */
export async function migrate(o = {}, deps = {}) {
  const cwd = o.cwd ?? process.cwd();
  const picked = await pickApp(o, deps, "migrate sentry");
  if ("code" in picked) return picked.code;
  const { state, creds, target } = picked;
  const dsn = dsnOf(creds.host, target.token);
  const found = detectSentry(cwd);
  const any = found.packages.length || found.python.length || found.inits.length || found.env.some((e) => e.sentry);
  const vars = any ? variablesOf(found) : [];
  const { edits, has, edited } = any ? editsFor(cwd, found.env, vars, dsn) : { edits: [], has: [], edited: [] };
  // the app's Sentry setting itself (the dashboard's #sentry view, under Project Settings)
  const page = target.dashboard_url ? `${target.dashboard_url}#sentry` : `${creds.host}/account`;
  if (o.json) {
    out(JSON.stringify({ ok: true, app: target.name, found: { packages: found.packages, python: found.python, inits: found.inits, env: found.env.map(({ raw: _raw, ...e }) => e) }, dsn, variables: vars, lines: vars.map((v) => `${v}=${dsn}`), steps: { keepSentry: { where: "browser", url: page }, files: edits.map((e) => e.file), already: has, edited: edited.map((e) => e.file) }, written: [], dryRun: !!o.dryRun }, null, 2));
    return 0;
  }
  header({ app: target.name, framework: state.app.token === target.token ? state.app.framework : null, account: state.account?.label, plan: planName(state, target.token), host: state.host });
  out();
  out(`  ${c.bold("Moving from Sentry")}${c.gray("  side by side first")}`);
  if (!any) {
    out();
    block("No Sentry SDK in this folder: no @sentry/ package, no sentry-sdk, no Sentry.init call. Run this in the app's folder. To send to GenClass with a Sentry SDK, set its DSN to:", "  ", "  ", c.gray);
    out(`    ${c.cyan(dsn)}`);
    out();
    return 0;
  }
  foundRows(found, dsn);
  steps(found, vars, dsn, page, edits, !!target.shared);
  if (has.length) note(`${has.join(", ")} already ${has.length === 1 ? "has" : "have"} the lines this writes.`);
  for (const e of edited) note(`${e.file} is left as it is: the lines this wrote there were edited, and ${e.names.join(", ")} point${e.names.length === 1 ? "s" : ""} at ${e.value}. Set ${e.names.length === 1 ? "it" : "them"} to the value above, or take those lines out and run this again.`);
  if (o.dryRun) {
    note("Dry run: nothing was written.");
    out();
    return 0;
  }
  if (!edits.length) {
    out();
    return 0;
  }
  if (!interactive()) {
    note(`Nothing was written. At a terminal, once step 1 is done, this offers to write step 2 into ${edits.map((e) => e.file).join(", ")}.`);
    out();
    return 0;
  }
  out();
  block(`Step 2 can go into ${edits.map((e) => e.file).join(", ")}: a few lines at the end, which npx genclass remove takes out again. Until step 1 is done, Sentry gets nothing once you deploy them.`, "  ", "  ", c.gray);
  const moved = edits.filter((e) => e.replaces).map((e) => e.file);
  if (moved.length) block(`${moved.join(", ")} ${moved.length === 1 ? "has" : "have"} these lines already, with another DSN: they are replaced.`, "  ", "  ", c.gray);
  for (const e of edits) {
    const real = linkedTo(cwd, e);
    if (real) block(`${e.file} is a link to ${clean(real, 300)}: every app that reads that file gets these lines.`, "  ", "  ", c.gray);
  }
  out();
  const i = await pick("Is step 1 done?", ["Yes: write step 2 into the files", "Not now"], 1);
  if (i !== 0) {
    out();
    note("Nothing was written.");
    out();
    return 0;
  }
  out();
  let failed = 0;
  // the question can wait for minutes (step 1 is in the browser): the files are read again, so that a change made in
  // the meantime stays, and one that no longer needs these lines is left alone
  const fresh = editsFor(cwd, envDsns(cwd), vars, dsn);
  for (const { file } of edits) {
    const e = fresh.edits.find((x) => x.file === file);
    if (!e) {
      const why = fresh.has.includes(file) ? "it has these lines now" : fresh.edited.some((x) => x.file === file) ? "these lines were edited there" : "it sets no Sentry DSN now";
      note(`${file} changed while this waited (${why}), so it was left as it is.`);
      continue;
    }
    try {
      writeFileSync(e.path, appendEnd(e.text, blockLines(e.names, dsn)), BYTES);
      good(`${e.file}: ${e.names.join(", ")} now point${e.names.length === 1 ? "s" : ""} at GenClass.`);
    } catch (err) {
      failed++;
      bad(`${e.file} could not be written (${clean(err?.message ?? String(err), 120)}).`);
    }
  }
  note("Deploy, and set the same values where your host or CI sets these variables.");
  out();
  return failed ? 1 : 0;
}

/** What was found, one line each. */
function foundRows(found, dsn) {
  out();
  out(`  ${c.bold("Found")}`);
  for (const p of found.packages) block(`${c.cyan(clean(p.file, 80))}  ${clean(p.names.join(", "), 200)}`, "    ", "      ");
  for (const p of found.python) block(`${c.cyan(clean(p.file, 80))}  sentry-sdk`, "    ", "      ");
  for (const i of found.inits.slice(0, 12)) {
    const call = i.lang === "python" ? "sentry_sdk.init" : "Sentry.init";
    const from = i.dsn.kind === "env" ? `reads ${clean(i.dsn.name, 60)}` : i.dsn.kind === "literal" ? `has its DSN in the code (${i.dsn.masked})` : i.dsn.kind === "other" ? `takes its DSN from ${i.dsn.text}` : "names no DSN";
    block(`${c.cyan(`${clean(i.file, 80)}:${i.line}`)}  ${call} ${from}`, "    ", "      ");
  }
  if (found.inits.length > 12) out(`    ${c.gray(`and ${found.inits.length - 12} more init calls`)}`);
  for (const e of found.env.filter((x) => x.sentry)) block(`${c.cyan(e.file)}  sets ${clean(e.name, 60)} to ${pointsAt(e, dsn)}`, "    ", "      ");
}

/**
 * The plan: keep Sentry (in the browser), point the SDK at GenClass (the lines), deploy. `shared`: the app is a
 * team's, and only its owner can save the Sentry DSN (the page offers the form to the owner only).
 */
function steps(found, vars, dsn, page, edits, shared = false) {
  const step = (k, head) => {
    out();
    out(`  ${c.bold(String(k))}  ${c.bold(head)}`);
  };
  step(1, "Keep Sentry");
  block(
    `${shared ? "The app's owner saves your Sentry DSN in the dashboard's Sentry view, under Copy to your Sentry: you are on its team, and only the owner can." : "Save your Sentry DSN in the dashboard's Sentry view, under Copy to your Sentry."} Only the browser can set it.`,
    "     ",
    "     ",
  );
  out(`     ${c.cyan(page)}`);
  block(
    // src/platform/upstream.ts teeUpstream, called by collector.ts sentryIngest once the envelope is accepted (an
    // envelope refused with 429, 413 or 400 is not copied); sentry-tee.ts sends it once, ok only on a 2xx. A copy
    // reaches Sentry from GenClass's address, so an IP that Sentry fills in from the request is GenClass's
    "GenClass then sends Sentry one copy of each envelope it accepts, unchanged, in one try with no retry: when Sentry does not answer or refuses it, that envelope is missing there. Sentry sees GenClass's server address, not your users': an IP address or country it reads from the request is not theirs.",
    "     ",
    "     ",
    c.gray,
  );
  step(2, "Point the SDK at GenClass");
  // no variable holds the DSN (it is written in the code, or in an expression): the value alone, for the lines below
  if (!vars.length) {
    block("This app's GenClass DSN:", "     ", "     ", c.gray);
    out(`     ${c.cyan(dsn)}`);
  }
  for (const v of vars) {
    const files = found.env.filter((e) => e.name === v && e.sentry).map((e) => e.file);
    block(files.length ? `In ${files.join(", ")}, and where your host sets ${v}:` : `Where your environment sets ${v} (your host's or CI's settings, or an .env file):`, "     ", "     ", c.gray);
    out(`     ${c.cyan(`${v}=${dsn}`)}`);
  }
  for (const i of found.inits.filter((x) => x.dsn.kind === "literal" || x.dsn.kind === "other")) {
    block(`${clean(i.file, 80)}:${i.line} ${i.dsn.kind === "literal" ? "has its DSN in the code" : `takes its DSN from ${i.dsn.text}`}: set it to the value above. This command never edits code.`, "     ", "     ", c.gray);
  }
  if (found.inits.some((i) => i.dsn.kind === "none") || !found.inits.length) block("Sentry's Node and Python SDKs read SENTRY_DSN when init names no DSN; a browser SDK needs it passed to init.", "     ", "     ", c.gray);
  step(3, "Deploy");
  block("Then see the same errors here: npx genclass issues (and traces, logs, monitors).", "     ", "     ");
  out();
  block(edits.length ? "To undo: npx genclass remove takes out the lines this writes; or set the DSN back to Sentry's." : "To undo: set the DSN back to Sentry's.", "  ", "  ", c.gray);
}

/**
 * The block `migrate sentry` appended to an .env file's text: null when there is none; { why } when it has no end line
 * or a person edited it; else its lines as [name, value] and the text without it, as it was before (the line break
 * before a block at the end of a file without one goes too, as appendEnd added it).
 * @param {string} text
 * @returns {{ why: string, lines?: undefined, after?: undefined } | { why: null, lines: [string, string][], after: string } | null}
 */
function blockIn(text) {
  let i = text.indexOf(SENTRY_START);
  while (i > 0 && text[i - 1] !== "\n") i = text.indexOf(SENTRY_START, i + 1);
  if (i < 0) return null;
  const startEnd = text.indexOf("\n", i);
  const j = startEnd < 0 ? -1 : text.indexOf(SENTRY_END, startEnd);
  if (j < 0 || text[j - 1] !== "\n") return { why: "its genclass block has no end line; take it out by hand" };
  const inner = text
    .slice(startEnd + 1, j)
    .split(/\r?\n/)
    .filter((l) => l !== "")
    .map((l) => /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(l));
  const endLine = text.indexOf("\n", j);
  const tail = text.slice(j + SENTRY_END.length, endLine < 0 ? text.length : endLine).replace(/\r$/, "");
  if (tail !== "" || !inner.length || !inner.every((m) => m && GENCLASS_DSN.test(m[2]))) return { why: "its genclass block was edited; take it out by hand" };
  const lines = inner.map((m) => [m[1], m[2]]);
  if (endLine >= 0) return { why: null, lines, after: text.slice(0, i) + text.slice(endLine + 1) };
  // at the end of a file that had no line break there: appendEnd added the one before the block
  const cut = i >= 2 && text.slice(i - 2, i) === "\r\n" ? i - 2 : i >= 1 ? i - 1 : i;
  return { why: null, lines, after: text.slice(0, cut) };
}

/**
 * What `genclass remove` takes out of the .env files: the block `migrate sentry` appended, the rest of each file as it
 * was. A block whose lines were edited is kept and named.
 * @param {string} cwd
 * @returns {{ changes: { file: string, path: string, kind: "modify", after: string, encoding: "latin1", what: string }[], kept: { file: string, why: string }[] }}
 *   `after` is to be written with `encoding`, one character per byte.
 */
export function planSentryRemoval(cwd) {
  const changes = [];
  const kept = [];
  for (const file of ENV_FILES) {
    const path = join(cwd, file);
    const text = read(path, BYTES);
    const b = text === null ? null : blockIn(text);
    if (!b) continue;
    if (b.why) kept.push({ file, why: b.why });
    else changes.push({ file, path, kind: "modify", after: b.after, encoding: BYTES, what: "the Sentry DSN lines genclass migrate sentry wrote; the rest of the file stays" });
  }
  return { changes, kept };
}
