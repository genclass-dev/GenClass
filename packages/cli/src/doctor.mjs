// `genclass doctor`: whether GenClass is set up correctly in this project, and how to fix what is not. It looks at what
// stops a setup from working on the live site: the package, the line that starts GenClass, the key, the build settings,
// a Content-Security-Policy, the coding agent's server.
//
// Invariants:
// - No sign-in and no plan. Read only: nothing is written without --fix, and --fix shows every change first and asks
//   (--yes: writes without asking; no terminal and no --yes: writes nothing).
// - --fix touches only GenClass's own marked lines (genclass:init). Everything else is said, with the command or the
//   place to change.
// - The one thing asked of the network is npm's newest version numbers; offline, this command's own are used.
// - "Broken" (exit code 1) is said only of what the files show for certain. What cannot be read, or may be right, is a
//   warning that says so.

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { detectCsp, readJson, readText } from "../../runtime/bin/lib/detect.mjs";
import { eolOf, insertTop } from "../../runtime/bin/lib/edit.mjs";
import { inspectProject } from "../../runtime/bin/lib/init.mjs";
import { nodeOnlyImport } from "../../runtime/bin/lib/plan.mjs";
import { CONFIG_FILE_RE, keepChange } from "../../runtime/bin/lib/side-effects.mjs";
import { TOKEN_RE } from "../../runtime/bin/lib/token.mjs";
import { compareVersions, distTags, installedVersion } from "../../runtime/bin/lib/version.mjs";
import { c, err, interactive, out, printChange, sym } from "../../runtime/bin/lib/ui.mjs";
import { BUILD } from "./assets.mjs";
import { DOCUMENT, generated, hostOf, importsOf, leads, optionsAfter, pick, readOptions, tagsOf, UNREAD, withoutComments } from "./options.mjs";
import { readSetup, readUnknown } from "./shared.mjs";
import { agentConfigs, appsBelow } from "./state.mjs";
import { agree, clean, para, rule } from "./tui.mjs";
import { planViteSettings } from "./vite.mjs";

const RUNTIME = "@genclass/runtime";
const MARKED = /\/\/[ \t]*genclass:init\s*$/;
const CONFIG_IMPORT = /^([ \t]*)import\s+(["'])([^"']*genclass\.config(?:\.[cm]?[jt]s)?)\2(;?)[ \t]*\/\/[ \t]*genclass:init[ \t]*(?=\r?$)/m;
const older = (a, b) => compareVersions(a, b) === -1;
const list = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);

const install = (pm, spec) => `${pm === "pnpm" || pm === "yarn" || pm === "bun" ? `${pm} add` : "npm install"} ${spec}`;

// ------------------------------------------------------------------------------------------------ the marked lines

/** Whether GenClass's import comes before every other import that runs code (types and styles do not). */
export function importedFirst(text) {
  const first = importsOf(withoutComments(text)).find((i) => !i.type && !/\.(?:css|scss|sass|less)$/.test(i.spec));
  return !first || /@genclass\/|genclass\.config/.test(first.spec);
}

/** A line that holds one of GenClass's own marked imports and nothing else. */
const OURS = /^[ \t]*import\s+(["'])(?:@genclass\/runtime\/auto[^"']*|[^"']*genclass\.config[^"']*)\1[ \t]*;?[ \t]*\/\/[ \t]*genclass:init\s*$/;
const BOM = "\uFEFF";

/** Why --fix leaves a file's marked imports where they are, as a sentence to add; "" when nothing keeps it. */
const leftAlone = (text) =>
  text.startsWith(BOM)
    ? " --fix leaves this file alone: it starts with an invisible mark (a byte order mark)."
    : text.split("\n").some((l) => MARKED.test(l) && !OURS.test(l) && /@genclass\/runtime\/auto|genclass\.config/.test(l))
      ? " --fix leaves this file alone: a line marked genclass:init holds other code too."
      : "";

/**
 * A file's text with GenClass's own marked imports put right: the runtime's import back after the marked import of
 * genclass.config (as observe, the mode that changes nothing), and both before the file's other imports, the options
 * first. Every other line keeps its own bytes.
 */
export function repaired(text) {
  let t = text;
  if (t.startsWith(BOM)) return t;
  const eol = eolOf(t);
  const m = CONFIG_IMPORT.exec(t);
  if (m && !/@genclass\/runtime\/auto/.test(withoutComments(t))) {
    const end = m.index + m[0].length;
    t = `${t.slice(0, end)}${eol}${m[1]}import ${m[2]}${RUNTIME}/auto${m[2]}${m[4]} // genclass:init${t.slice(end)}`;
  }
  if (importedFirst(t) && !optionsAfter(t)) return t;
  const lines = t.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const ours = lines.filter((l) => OURS.test(l));
  // (the same line twice: one may be text in a string)
  if (!ours.some((l) => l.includes(`${RUNTIME}/auto`)) || new Set(ours).size < ours.length) return t;
  const options = (l) => (/genclass\.config/.test(l) ? 0 : 1);
  return insertTop(lines.filter((l) => !ours.includes(l)).join(""), ours.map((l) => l.trim()).sort((a, b) => options(a) - options(b)));
}

// ------------------------------------------------------------------------------------------------ the policy

const KINDS = { "connect-src": "connectSrc", "script-src": "scriptSrc", "script-src-elem": "scriptSrcElem", "default-src": "defaultSrc" };

/** One directive's sources in a text, one list per place that writes it; UNREAD where code makes some of it. */
function directive(text, name) {
  const found = [];
  // a source list ends at ; or a closing quote, or where the next line of a header file starts another path or header
  const known = new RegExp(`(?<![\\w-])(?:${name}|${KINDS[name]})(?![\\w-])(["']?\\s*:\\s*\\[([^\\]]*)\\]|\\s(?:(?!\\n\\s{0,99}(?:[/#[]|[\\w-]{1,99}\\s{0,9}[:=]\\s))[^;"\`])*)?(["\`]\\s*\\+)?`, "g");
  for (const [, rest, items, joined] of text.matchAll(known)) {
    if (items !== undefined) {
      const parts = [...items.matchAll(/"([^"]*)"|'([^']*)'|`([^`]*)`/g)].map((x) => x[1] ?? x[2] ?? x[3]);
      const other = items.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, "").replace(/[\s,]/g, "");
      found.push(other || parts.some((x) => x.includes("${")) ? UNREAD : parts);
    } else {
      const words = (rest ?? "").replace(/\\'/g, "'").split(/\s+/).filter(Boolean);
      found.push(joined || !words.length || /\$\{|[+{]/.test(rest) ? UNREAD : words);
    }
  }
  return found;
}

/** Whether a source list lets https://<host> through: *, https:, https://*, *:*, *.example.com, the host itself. */
const allows = (sources, host) =>
  sources.some((s) => {
    const m = /^(?:(https?):(?:\/\/|$))?([^/:]*)(?::(?:443|\*))?(?:\/|$)/.exec(s.toLowerCase().replace(/[',]+$/, ""));
    return !!m && (m[2] ? m[2] === "*" || m[2] === host || (m[2].startsWith("*.") && host.endsWith(m[2].slice(1))) : !!m[1]);
  });
/** Hosts that are nobody's own site: for any other, 'self' may be that host. */
const NOT_SELF = /^(?:genclass\.dev|cdn\.jsdelivr\.net|unpkg\.com|esm\.sh)$/;

/** Whether a file's policy certainly covers a page with GenClass: a tag in that page (`pages`), or a header for every path. */
const everyPage = (f, text, pages) =>
  pages.includes(f) || (/(?:^|\/)_headers$/.test(f) && text.split(/\n(?=\S)/).every((b) => !/Content-Security-Policy/i.test(b) || /^\/\*\s/.test(b)));

/**
 * What a Content-Security-Policy in the project's files does to GenClass: null without one, else { files, blocked,
 * unsure, pages } with the [directive, source] pairs it certainly leaves out, and those it may. `needs`: [directives,
 * source, host, maybe], `maybe` when GenClass may do without it. `pages`: it certainly covers a page with GenClass (a
 * server's policy is often for its API or its images only).
 */
export function policyCheck(st, needs, pages = []) {
  const csp = detectCsp(st.cwd, st.files, st.project.pkg);
  const read = (csp?.files ?? [])
    .map((f) => {
      const text = readText(join(st.cwd, f));
      // a header file has no comments of this kind ("/*" is every page in _headers)
      if (text && generated(f, text)) return { text: " " };
      const code = text && /\.(?:[cm]?[jt]sx?|html?|vue|svelte|astro)$/i.test(f) ? withoutComments(text, f) : text;
      // Next's images.contentSecurityPolicy, a string, is sent with its optimised images only
      return { file: f.replace(/ \(.*/, ""), text: code && /(?:^|\/)next\.config\./.test(f) ? code.replace(/\bcontentSecurityPolicy\s*:\s*(["'`])(?:(?!\1)[^\\]|\\.)*\1/g, "") : code };
    })
    .filter((x) => !x.text || /Content-Security-Policy|contentSecurityPolicy|helmet/i.test(x.text));
  if (!read.length) return null;
  const all = read.map((x) => x.text ?? "").join("\n");
  // Report-Only blocks nothing, a nonce or 'strict-dynamic' changes what script-src means, and several files may set
  // policies for different pages: then nothing is said for certain
  const plain = read.length === 1 && !!read[0].text && !/Report-Only/i.test(all);
  const blocked = [];
  const unsure = [];
  for (const [names, source, host, maybe] of needs) {
    const lists = names.map((n) => directive(all, n)).find((l) => l.length) ?? [];
    if (lists.length && lists.every((l) => l !== UNREAD && (host ? allows(l, host) : l.some((s) => s === source || s === "'unsafe-eval'")))) continue;
    if (!lists.length && plain && !/helmet/i.test(all)) continue; // no such directive and no default-src: not limited
    const certain = !maybe && plain && lists.length === 1 && lists[0] !== UNREAD && !(host && !NOT_SELF.test(host) && lists[0].includes("'self'")) && !(names[0] !== "connect-src" && /nonce-|sha\d{3}-|strict-dynamic/.test(lists[0].join(" ")));
    (certain ? blocked : unsure).push([names[0], source]);
  }
  return { files: read.map((x) => x.file), blocked, unsure, pages: plain && everyPage(read[0].file, read[0].text, pages) };
}

// ------------------------------------------------------------------------------------------------ the checks

/** Whether Yarn keeps this project's packages outside node_modules (.pnp.cjs, here or above). */
function plugAndPlay(dir) {
  for (let d = dir; ; d = dirname(d)) {
    if (existsSync(join(d, ".pnp.cjs"))) return true;
    if (dirname(d) === d) return false;
  }
}

/** Whether package.json, here or further up in the same repository, lists the runtime. */
function declared(dir) {
  for (let d = dir; ; d = dirname(d)) {
    const pkg = readJson(join(d, "package.json"));
    if (["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].some((k) => pkg?.[k]?.[RUNTIME])) return true;
    if (existsSync(join(d, ".git")) || dirname(d) === d) return false;
  }
}

/** Names of files that a framework or a page loads without another file saying so. */
const ENTRY = /(?:^|\/)(?:main|index|app|_app|application|root|\+?layout|page|client|entry|entry[.-]client|hooks\.client|instrumentation-client|boot)\.[cm]?[jt]sx?$|(?:^|\/)(?:plugins?|pages|routes|boot|layouts?)\//i;

/** Whether anything here names the file: an import, a page, a build setting, or a name that a framework looks for. */
function loaded(st, file) {
  if (!/\.[cm]?[jt]sx?$/i.test(file) || ENTRY.test(relative(st.cwd, file).split(sep).join("/"))) return true;
  const settings = readdirSync(st.cwd).filter((f) => /\.json$/i.test(f)).map((f) => join(st.cwd, f));
  return [...st.files, ...settings].some((f) => f !== file && [...(readText(f) ?? "").matchAll(/["'`=]([^"'`\s>]{1,300})/g)].some(([, spec]) => leads(spec, f, file)));
}

/** An option read from an environment variable that only this computer's files set: { name, file }, or null. */
function localOnlyKey(st, r) {
  for (const { option, at } of r.notRead) {
    if (option !== "token") continue;
    const text = readText(join(st.cwd, at.replace(/:\d+$/, ""))) ?? "";
    const name = /\btoken["']?\s{0,99}[:=]\s{0,99}[{(]{0,9}\s{0,99}(?:process\.env|import\.meta\.env)\.(\w+)/i.exec(withoutComments(text))?.[1];
    if (!name) continue;
    const has = (f) => new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*\\S`, "m").test(readText(join(st.cwd, f)) ?? "");
    if ([".env", ".env.production"].some(has)) return null;
    const file = [".env.local", ".env.development.local", ".env.development", ".env.production.local"].find(has);
    if (file) return { name, file };
  }
  return null;
}

/**
 * Every check of the project at `cwd`, as rows { id, label, state: "ok" | "warn" | "bad", detail, fix? }, and the
 * changes --fix may write. `deps` replaces Node's version and npm's answer in tests.
 */
export async function checkSetup(o = {}, deps = {}) {
  const st = inspectProject({ cwd: o.cwd });
  const rows = [];
  const changes = [];
  const add = (id, label, state, detail = "", fix = null) => rows.push({ id, label, state, detail, ...(fix ? { fix } : {}) });
  const rel = (f) => relative(st.cwd, f).split(sep).join("/");
  let fills = false;
  const done = () => ({ cwd: st.cwd, fills, app: st.project.name ?? null, framework: st.project.label || null, ok: !rows.some((r) => r.state === "bad"), rows, changes });

  const node = deps.node ?? process.versions.node;
  if (Number(node.split(".")[0]) < 20) add("node", "Node", "bad", `Node ${node} is too old for GenClass's commands.`, "Install Node 20 or newer: https://nodejs.org");
  else add("node", "Node", "ok", node);

  if (st.project.refused || !st.project.framework) {
    const { apps, more } = appsBelow(st.cwd);
    const x = apps.length ? null : readUnknown(st)?.r;
    if (x) add("app", "Web app", "warn", `This command does not know this kind of app, so nothing else was checked. GenClass is in ${x.elsewhere ?? `${x.starts[0].rel}:${x.starts[0].line}`}.`, "npx genclass status --url <your site's address> looks for it on the live site.");
    else add("app", "Web app", "bad", `There is no web app in this folder.${apps.length ? ` There is one in ${list(apps.map((a) => a.dir))}${more ? ` and ${more} more` : ""}.` : ""}`, apps.length ? `npx genclass doctor --cwd ${apps[0].dir}` : "Run it in your app's folder.");
    return done();
  }

  const r = readOptions(st);
  const deps_ = st.project.deps ?? {};
  const installed = installedVersion(st.cwd);
  const tags = r.starts.filter((s) => s.kind === "tag");
  const tag = tags[0];
  const npm = r.starts.filter((s) => s.kind !== "tag" && (s.kind === "auto" || s.kind === "module" || s.npm));
  const started = r.starts.length > 0;
  const lostImport = started ? null : st.marked.find((f) => CONFIG_IMPORT.test(readText(f) ?? ""));
  // a start that this command does not follow, or one outside this folder, is never "missing"
  const whole = readSetup(st);
  const elsewhere = !started && whole.starts.length ? (whole.elsewhere ?? `${whole.starts[0].rel}:${whole.starts[0].line}`) : null;
  if (elsewhere) {
    add("start", "Start", "warn", `This command cannot see GenClass start in this folder, but ${elsewhere} may start it. The other checks were left out.`, "Look there. If it does not start GenClass in this app: npx genclass setup");
    return done();
  }
  if (!started && !lostImport) {
    if (RUNTIME in deps_) add("start", "GenClass", "bad", `${RUNTIME} is in package.json, but no file starts it.`, "npx genclass setup");
    else add("start", "GenClass", "bad", "It is not in this app yet.", "npx genclass setup");
    return done();
  }
  const latest = (await (deps.tags ?? distTags)())?.latest ?? BUILD.runtimeVersion;

  // the package, and its version
  const pm = st.project.pm ?? "npm";
  // (an import map in a page names the package's address: nothing to install)
  const mapped = st.files.some((f) => {
    const page = /\.html?$/i.test(f) ? (readText(f) ?? "") : "";
    return /importmap/i.test(page) && tagsOf(page, f).some((g) => /^importmap$/i.test(g.attrs.type ?? "") && page.slice(g.end, g.body).includes(RUNTIME));
  });
  if ((npm.length || lostImport) && !mapped) {
    if (!(RUNTIME in deps_) && !declared(st.cwd) && !r.starts.some((s) => s.kind === "module"))
      add("package", "Package", installed ? "warn" : "bad", `Your code imports ${RUNTIME}, but package.json does not list it, so a build on another computer can fail.`, install(pm, RUNTIME));
    else if (!installed && plugAndPlay(st.cwd)) add("package", "Package", "ok", `${RUNTIME}, in Yarn's Plug'n'Play`);
    else if (!installed) add("package", "Package", "bad", `${RUNTIME} is not installed in this folder.`, `${pm} install`);
    else if (older(installed, latest)) add("package", "Package", "warn", `${RUNTIME} ${installed} is installed. The newest is ${latest}.`, install(pm, `${RUNTIME}@latest`));
    else add("package", "Package", "ok", `${RUNTIME} ${installed}`);
  }
  const fixed = (t) => (/^\d+\.\d+\.\d+/.test(t.version ?? "") ? t.version : null);
  const npmTags = tags.filter((t) => t.npm);
  const behind = npmTags.filter((t) => !fixed(t) || older(fixed(t), latest));
  if (npmTags.length && !behind.length) add("tag", "Script tag", "ok", `${RUNTIME} ${npmTags[0].version}`);
  else if (behind.length) {
    // setup's own tags can be pinned; not one with an integrity attribute, whose hash is that version's
    const ours = behind.filter((t) => {
      const text = readText(t.file) ?? "";
      const line = text.split("\n")[t.line - 1] ?? "";
      // (nor one that shares its line with anything else)
      if (!/^\s*<script\b[^<]*<\/script>\s*<!--\s*genclass:init\s*-->\s*$/i.test(line) || /\bintegrity\s*=/.test(line) || !line.includes(t.src)) return false;
      let ch = changes.find((x) => x.path === t.file);
      if (!ch) changes.push((ch = { file: t.rel, path: t.file, kind: "modify", before: text, after: text }));
      // at the tag's own place: the tags before it in this file may have changed the length
      const at = t.at + ch.after.length - text.length;
      ch.after = ch.after.slice(0, at) + ch.after.slice(at).replace(t.src, () => t.src.replace(/@genclass\/runtime(?:@[^/"'\s]*)?/, `${RUNTIME}@${latest}`));
      return true;
    });
    const t = behind[0];
    const at = `${t.rel}:${t.line}${behind.length > 1 ? ` (and ${behind.length - 1} more)` : ""}`;
    add(
      "tag",
      "Script tag",
      "warn",
      fixed(t) ? `${at} loads ${fixed(t)}. The newest is ${latest}.` : `${at} names no fixed version, so a new release changes your live site without you.`,
      ours.length ? "npx genclass doctor --fix" : fixed(t) && st.marked.includes(t.file) ? "npx genclass remove, then npx genclass setup, writes the newest tag. --fix leaves this one alone: it changes only a line with setup's own tag and nothing else, not one with a hash of that version." : `Write ${RUNTIME}@${latest} in the tag's address.`,
    );
  }

  // the line that starts it
  const wrong = [];
  for (const f of new Set([...npm.filter((s) => s.kind === "auto").map((s) => s.file), ...(lostImport ? [lostImport] : [])])) {
    if (/\.(?:html?|vue|svelte|astro)$/i.test(f)) continue;
    const text = readText(f) ?? "";
    const lost = f === lostImport;
    const first = importedFirst(text);
    if (!lost && first && !optionsAfter(text)) continue;
    const after = repaired(text);
    const mended = importedFirst(after) && !optionsAfter(after) && after !== text;
    if (mended) changes.push({ file: rel(f), path: f, kind: "modify", before: text, after });
    wrong.push(f);
    if (!lost && first) continue; // the options after it: the key's row says so
    if (lost) add("start", "Start", "bad", `${rel(f)} imports GenClass's options but not GenClass, so it never starts.`, mended ? "npx genclass doctor --fix" : "npx genclass setup");
    else add("order", "Order", "warn", `${rel(f)} imports other code before GenClass. What that code asks for first is not watched.`, mended ? "npx genclass doctor --fix" : `Move GenClass's import to the first line of the file.${leftAlone(text)}`);
  }
  const afterOther = (t) =>
    tagsOf(withoutComments(readText(t.file) ?? "", t.rel), t.rel).some(({ name, at, attrs: a }) => at < t.at && /^script$/i.test(name) && ("src" in a || /^module$/i.test(a.type ?? "")) && !("async" in a) && !/genclass\.config\./i.test(a.src ?? ""));
  const second = tags.find(afterOther);
  if (second) {
    wrong.push(second.file);
    add("order", "Order", "warn", `${second.rel} loads another script before GenClass. What that script asks for first is not watched.`, "Move GenClass's tag above the other scripts in <head>.");
  }
  if (tag && !tag.manual && npm.length) {
    wrong.push(tag.file);
    add("twice", "Started twice", "warn", `${tag.rel}:${tag.line} loads GenClass as a script and ${npm[0].rel}:${npm[0].line} starts it from the package. On one page that is two copies, and what visitors do is counted twice.`, "Keep one of the two.");
  }
  const auto = r.starts.find((s) => s.kind === "auto" || s.kind === "module" || (s.kind === "tag" && !s.manual));
  const init = r.starts.find((s) => s.kind === "init" && s.options);
  if (auto && init) {
    wrong.push(init.file);
    // (an opt-out button calls it later: the same options for every page load would turn GenClass off for everyone)
    const given = r.sets.find((s) => s.kind === "init" && s.file === init.file && s.at === init.at)?.opts;
    const optOut = ["telemetry", "enabled"].some((k) => [false, UNREAD].includes(pick(given, k)));
    add(
      "options",
      "Options",
      "warn",
      `GenClass starts by itself (${auto.rel}:${auto.line}), so the options in GenClass.init() at ${init.rel}:${init.line} may be ignored.`,
      optOut
        ? 'If they are for a visitor who opts out, run localStorage.setItem("genclass.telemetry", "off") there and reload the page. Do not move them to window.GENCLASS_CONFIG: that would turn GenClass off for everyone.'
        : "Put them in window.GENCLASS_CONFIG, in a file imported before GenClass.",
    );
  }
  // in files that no browser gets, as far as these files show
  const idle = (s) => {
    if (s.kind !== "auto" && s.kind !== "init") return null;
    // (without its blank lines: the pattern there starts over at each)
    const server = nodeOnlyImport((readText(s.file) ?? "").replace(/\s+/g, (m) => (m.includes("\n") ? "\n" : " ")));
    return server ? `${s.rel} imports ${server}, so it runs on a server. GenClass only works in a browser.` : loaded(st, s.file) ? null : `No file read here loads ${s.rel}, so GenClass may never start.`;
  };
  if (started && r.starts.every(idle)) {
    wrong.push(r.starts[0].file);
    add("start", "Start", "warn", idle(r.starts[0]), "Import GenClass on the first line of the file that your page loads.");
  }
  if (started && !wrong.length) add("start", "Start", "ok", `${r.starts[0].rel}:${r.starts[0].line}`);

  // the options, and the key
  const { token, telemetry, enabled } = r.opts;
  const late = r.sets.find((s) => s.late !== undefined);
  const dropped = st.marked.filter((f) => CONFIG_FILE_RE.test(f)).find((f) => keepChange(f, st.cwd));
  const envKey = localOnlyKey(st, r);
  const hidden = token === undefined ? whole.notRead.find((n) => n.option === "token")?.at : null;
  if (enabled === false) add("off", "Switched off", "warn", "enabled: false turns GenClass off in this app.", "Take it out to turn GenClass on.");
  if (late?.late === "") add("key", "Key", "warn", `No file read here imports ${late.rel}, so GenClass may start without your key and options.`, `Import ${late.rel} on the line above GenClass's import.`);
  else if (late && late.late !== true) add("key", "Key", "bad", `${late.late} imports ${late.rel} after GenClass. Imports run in order, so GenClass starts without your key and options.`, changes.some((ch) => ch.file === late.late) ? "npx genclass doctor --fix" : "Move that import to the line above GenClass's.");
  else if (late) add("key", "Key", "bad", `The options at ${late.rel}:${late.line} are set in the same file as GenClass's import. Imports run first, so GenClass starts without them.`, "Move them to a file of their own, imported on the line above GenClass's.");
  else if (dropped) add("key", "Key", "bad", `"sideEffects" in package.json makes a production build leave out ${rel(dropped)}, and your key with it.`, "npx genclass init");
  else if (envKey) add("key", "Key", "warn", `The key comes from ${envKey.name}. Of the files here only ${envKey.file} sets it, and that file stays on this computer.`, `Set ${envKey.name} where your site is built too (your host's settings). Without it the live site has no key.`);
  else if (token === UNREAD) add("key", "Key", "warn", `The key is set in a way this command cannot follow (${r.notRead.find((n) => n.option === "token")?.at}).`, "npx genclass status --url <your site's address> looks for it on the live site.");
  else if (typeof token === "string" && TOKEN_RE.test(token)) add("key", "Key", "ok", "in your app's code");
  else if (typeof token === "string") add("key", "Key", "bad", "The key in your code is not a GenClass key (gc_ and 22 letters or digits), so nothing reaches your dashboard.", "Copy it from your app's page on genclass.dev.");
  else if (hidden) add("key", "Key", "warn", `No key was found in the files read here. It may be in ${hidden}.`, "npx genclass status --url <your site's address> looks for it on the live site.");
  else if (st.local?.token) add("key", "Key", "bad", `The key is only in .genclass.local, a file that stays on this computer. The live site has no key, so your dashboard stays empty.`, "npx genclass init");
  else add("key", "Key", "warn", "No key was found in the files read here. Without one, findings show in the browser console and not on a dashboard.", "npx genclass setup");
  if (telemetry === false && token) add("telemetry", "Diagnostics", "warn", "telemetry: false is set, so nothing reaches your dashboard.", st.marked.length ? "npx genclass init --telemetry" : "Take telemetry: false out.");

  // telemetry: true, or its options, sends from localhost as well
  fills = telemetry === undefined && enabled !== false && rows.some((x) => x.id === "key" && x.state === "ok");

  const vite = npm.length ? planViteSettings(st.cwd, st.project) : null;
  if (vite) add("vite", "Vite", "warn", `Vite ${vite.major} needs two build settings for GenClass.`, "npx genclass setup");

  // a Content-Security-Policy: genclass.dev for what is sent, the script tag's host, the text model's files
  const endpoint = pick(telemetry, "endpoint");
  const to = typeof endpoint === "string" ? (hostOf(endpoint) ?? "genclass.dev") : "genclass.dev";
  const needs = [];
  const connect = ["connect-src", "default-src"];
  const maybe = [telemetry, enabled, endpoint].includes(UNREAD) || pick(telemetry, "transport") !== undefined;
  if (telemetry !== false && enabled !== false) needs.push([connect, `https://${to}`, to, maybe]);
  if (tag?.host) needs.push([["script-src", "script-src-elem", "default-src"], `https://${tag.host}`, tag.host]);
  const runtime = npm.length ? installed : tag?.version;
  if (r.opts.model !== false && (pick(r.opts.model, "engine") === "text" || (runtime && older(runtime, "1.0.0")))) needs.push([connect, "https://cdn.jsdelivr.net", "cdn.jsdelivr.net"], [["script-src", "default-src"], "'wasm-unsafe-eval'", null]);
  const policy = policyCheck(st, needs, [...r.starts.map((s) => s.rel), DOCUMENT[st.project.framework]]);
  const words = (pairs) => list(pairs.map(([d, s]) => `${s} in ${d}`));
  if (policy?.blocked.length && policy.pages) add("csp", "Security policy", "bad", `The Content-Security-Policy in ${list(policy.files)} blocks GenClass.`, `Allow ${words(policy.blocked)}.`);
  else if (policy?.blocked.length) add("csp", "Security policy", "warn", `The Content-Security-Policy in ${list(policy.files)} leaves GenClass out. On a page it covers, GenClass is blocked.`, `If it covers your pages, allow ${words(policy.blocked)}.`);
  else if (policy?.unsure.length) add("csp", "Security policy", "warn", `${list(policy.files)} sets a Content-Security-Policy that could not be read for certain.`, `Check that it allows ${words(policy.unsure)}.`);
  else if (policy) add("csp", "Security policy", "ok", "it lets GenClass through");

  // the coding agent's server, pinned to a version by the setup
  for (const f of agentConfigs(st.cwd)) {
    const v = /@genclass\/mcp@(\d+\.\d+\.\d+(?:-[\w.-]+)?)/.exec(readText(join(st.cwd, f)) ?? "")?.[1];
    if (v && older(v, BUILD.mcpVersion)) add("agent", "Coding agent", "warn", `${f} runs @genclass/mcp ${v}. The newest is ${BUILD.mcpVersion}.`, `Write @genclass/mcp@${BUILD.mcpVersion} there.`);
    else add("agent", "Coding agent", "ok", f);
  }
  return done();
}

// ------------------------------------------------------------------------------------------------ the command

const MARKS = { ok: () => c.green(sym.ok), warn: () => c.yellow(sym.warn), bad: () => c.red(sym.cross) };

function print(res) {
  out();
  out(`  ${c.bold(c.magenta("GenClass"))}${res.app ? ` ${c.gray(sym.dot)} ${c.bold(clean(res.app, 40))}` : ""}${res.framework ? `  ${c.gray(clean(res.framework, 30))}` : ""}`);
  rule();
  for (const r of res.rows) {
    if (r.state === "ok") {
      out(`  ${MARKS.ok()} ${c.bold(r.label)}${r.detail && r.label.length + r.detail.length < 50 ? `  ${c.gray(clean(r.detail, 60))}` : ""}`);
      continue;
    }
    out(`  ${MARKS[r.state]()} ${c.bold(r.label)}`);
    para(clean(r.detail, 600), "    ");
    if (r.fix) para(`${sym.arrow} ${r.fix}`, "    ", c.cyan);
  }
  out();
  const bad = res.rows.filter((r) => r.state === "bad").length;
  const warn = res.rows.filter((r) => r.state === "warn").length;
  if (bad) para(`${bad} ${bad === 1 ? "thing is" : "things are"} broken${warn ? `, ${warn} to look at` : ""}.`);
  else {
    para(warn ? `Nothing here is broken. ${warn} ${warn === 1 ? "thing" : "things"} to look at.` : "GenClass is set up correctly in these files.");
    if (res.fills) para("Nothing is sent from localhost: your dashboard fills once the live site has the change. npx genclass status --url <address> checks the live site.", "  ", c.gray);
  }
}

/** A change as it is shown: without the whole key. */
const masked = (ch) => {
  const mask = (s) => s.replace(/\b(gc_\w{3})\w{19}\b/g, "$1...");
  return { ...ch, before: mask(ch.before), after: mask(ch.after) };
};

/** Writes the changes, each only when its file is still as it was read, byte for byte (not one in another encoding). Returns how many were written. */
function write(changes) {
  let n = 0;
  for (const ch of changes) {
    try {
      if (!readFileSync(ch.path).equals(Buffer.from(ch.before))) continue;
      writeFileSync(ch.path, ch.after);
      n++;
    } catch {
      /* cannot be written: doctor says a file was left as it was */
    }
  }
  return n;
}

/** `genclass doctor [--fix] [--yes] [--json] [--cwd <dir>]`. Exit code: 0 nothing broken, 1 something is, 2 the folder cannot be read. */
export async function doctor(o = {}, deps = {}) {
  let res;
  try {
    res = await checkSetup(o, deps);
  } catch (e) {
    err(`genclass doctor: ${clean(e?.message ?? e, 200)}`);
    return 2;
  }
  const { changes } = res;
  let wrote = 0;
  if (!o.json) print(res);
  if (o.fix && changes.length) {
    if (!o.json) {
      out();
      for (const ch of changes) printChange(masked(ch));
    }
    if (o.yes || (!o.json && interactive() && (await agree(changes.length === 1 ? "Write this change?" : `Write these ${changes.length} changes?`)))) {
      wrote = write(changes);
      res = await checkSetup(o, deps);
      if (!o.json) print(res);
      if (!o.json && wrote < changes.length) para("A file was left as it was: it cannot be written, it changed meanwhile, or it is not UTF-8 text.");
    } else if (!o.json) para(interactive() ? "Nothing was written." : "Nothing was written: there is no terminal to ask in. Add --yes to write it.");
  } else if (o.fix && !o.json) para("There is nothing here that --fix can write: it only touches GenClass's own marked lines.");
  if (o.json) out(JSON.stringify({ ok: res.ok, app: res.app, framework: res.framework, checks: res.rows, fixable: res.changes.map((ch) => ch.file), wrote }, null, 2));
  else out();
  return res.ok && !(o.fix && changes.length && !wrote) ? 0 : 1;
}
