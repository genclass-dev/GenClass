// GenClass's options as this project's own files set them: how the app starts GenClass (the /auto import, a script tag,
// GenClass.init(), the Nuxt module, the Astro integration) and with which options. `genclass doctor` and
// `genclass privacy` both read them here.
//
// Invariants:
// - Reads files, runs none of them, and asks no network.
// - A value counts only when it is a plain literal in a place that certainly applies. Whatever else may set an option
//   (a variable, a spread, a condition, two places that disagree) makes it UNREAD, and `notRead` names the file and
//   line. UNREAD never means "off": who reads it says "not read".
// - Comments, tests and type declarations count for nothing.
// - The keys and the meaning of the meta tag and the data-* attributes are the runtime's (src/cdn/config.ts fromPairs).

import { relative, sep } from "node:path";
import { bundleOutput, readText } from "../../runtime/bin/lib/detect.mjs";

/** An option that something sets, in a way the text of the file does not say. */
export const UNREAD = Symbol("not read");
/** On an object: something in it (a spread, a computed key) may set any option. */
const REST = Symbol("rest");

/** The options doctor and privacy speak about. */
const KEYS = ["enabled", "mode", "token", "telemetry", "analytics", "watch", "model", "vocabulary", "sinks", "learn", "sample"];
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|__mocks__|e2e|spec|cypress|playwright|\.storybook)\/|\.(?:test|spec|stories|cy)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$|(?:vitest|jest|playwright|cypress)\.(?:config|setup)\./i;
/** GenClass itself, copied into the project (a script tag served from the app's own host). */
const OWN_COPY = /(?:^|\/)genclass[^/]*\.global(?:\.min)?\.js$/i;
const MARKUP = /\.(?:html?|vue|svelte|astro)$/i;

/** A file nobody wrote: a copy of GenClass, or a build's output with GenClass inside. The runtime's own words in it say nothing of this setup. */
export const generated = (rel, text) =>
  OWN_COPY.test(rel) || (!MARKUP.test(rel) && !/["']@genclass\/(?:runtime(?:\/auto[^"']*)?|nuxt|astro)["']/.test(text) && bundleOutput(`/${rel}`, () => text));

// ------------------------------------------------------------------------------------------------ scanning text

const quote = (ch) => ch === '"' || ch === "'" || ch === "`";

/** The end of the string that starts at t[i]; a quote that is not closed on its line ends there (an apostrophe in text). */
function stringEnd(t, i) {
  for (let j = i + 1; j < t.length; j++) {
    if (t[j] === "\\") j++;
    else if (t[j] === t[i]) return j + 1;
    else if (t[j] === "\n" && t[i] !== "`") return j;
  }
  return t.length;
}

const REGEX = /\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/[a-z]*/y;

/** The end of the string or regular expression that starts at t[i], or -1 when none does. */
function skipLiteral(t, i) {
  if (quote(t[i])) return stringEnd(t, i);
  if (t[i] !== "/" || !/(?:^|[(,=:[!&|?{};]|=>|\breturn)$/.test(t.slice(Math.max(0, i - 40), i).trimEnd())) return -1;
  REGEX.lastIndex = i;
  const m = REGEX.exec(t);
  return m ? i + m[0].length : -1;
}

/** `text` with its comments blanked out, every other character where it was. */
export function withoutComments(text) {
  let o = "";
  const blank = (to) => text.slice(o.length, to).replace(/[^\r\n]/g, " ");
  const upTo = (s, from) => {
    const e = text.indexOf(s, from);
    return e < 0 ? text.length : e + (s === "\n" ? 0 : s.length);
  };
  while (o.length < text.length) {
    const i = o.length;
    const end = skipLiteral(text, i);
    if (end > i) o += text.slice(i, end);
    else if (text.startsWith("<!--", i)) o += blank(upTo("-->", i));
    else if (text.startsWith("/*", i)) o += blank(upTo("*/", i + 2));
    else if (text.startsWith("//", i) && text[i - 1] !== ":") o += blank(upTo("\n", i));
    else o += text[i];
  }
  return o;
}

const skip = (t, i) => {
  while (i < t.length && /\s/.test(t[i])) i++;
  return i;
};

/** Where the expression at t[i] ends: the `,`, `;` or closing bracket after it. */
function exprEnd(t, i) {
  for (let depth = 0; i < t.length; i++) {
    const lit = skipLiteral(t, i);
    if (lit > i) i = lit - 1;
    else if ("([{".includes(t[i])) depth++;
    else if (")]}".includes(t[i])) {
      if (!depth--) return i;
    } else if (!depth && (t[i] === "," || t[i] === ";")) return i;
  }
  return i;
}

const WORDS = { true: true, "!0": true, false: false, "!1": false, null: null, undefined };

/** The value written at t[i] and where it ends: [value, end]. Anything but a plain literal is UNREAD. */
function valueAt(t, i) {
  i = skip(t, i);
  let value = UNREAD;
  let end = i;
  if (t[i] === "{") [value, end] = objectAt(t, i);
  else if (t[i] === "[") [value, end] = arrayAt(t, i);
  else if (quote(t[i])) {
    end = stringEnd(t, i);
    const raw = t.slice(i + 1, end - 1);
    if (t[i] !== "`" || !raw.includes("${")) value = raw.replace(/\\(.)/g, "$1");
  } else {
    const word = /^(?:true|false|null|undefined|!0|!1|-?\d+(?:\.\d+)?)(?![\w$.])/.exec(t.slice(i, i + 40))?.[0];
    if (word) [value, end] = [word in WORDS ? WORDS[word] : Number(word), i + word.length];
  }
  // an expression that goes on after the literal ("a" + b, {...}.x) is not that literal; `as const` changes nothing
  const next = t.slice(end, end + 200);
  if (end > i && /^\s*(?:$|[,}\]);])/.test(next)) return [value, end];
  if (end > i && /^\s*(?:as|satisfies)\b/.test(next)) return [value, exprEnd(t, end)];
  if (end > i && /^[^\S\n]*\n\s*[\w$"'@<]/.test(next)) return [value, end];
  return [UNREAD, exprEnd(t, i)];
}

function arrayAt(t, i) {
  const list = [];
  let j = skip(t, i + 1);
  while (j < t.length && t[j] !== "]") {
    const [v, e] = valueAt(t, j);
    list.push(v);
    j = skip(t, e);
    if (t[j] === ",") j = skip(t, j + 1);
    else if (t[j] !== "]") return [UNREAD, exprEnd(t, j)];
  }
  return [list, j + 1];
}

function objectAt(t, i) {
  const o = Object.create(null);
  let j = skip(t, i + 1);
  while (j < t.length && t[j] !== "}") {
    const head = t.slice(j, j + 200);
    const m = /^(?:([A-Za-z_$][\w$]*)|(["'])([\w$.-]+)\2)\s*:/.exec(head);
    const [v, e] = m ? valueAt(t, j + m[0].length) : [UNREAD, exprEnd(t, j)];
    // `token,` and `redact(k, v) { ... }` name one option; a spread or a computed key may set any, those before it too
    const name = m ? (m[1] ?? m[3]) : /^(?:async\s+)?([A-Za-z_$][\w$]*)\s*[(,}]/.exec(head)?.[1];
    if (name) o[name] = v;
    else {
      for (const k of Object.keys(o)) o[k] = UNREAD;
      o[REST] = true;
    }
    j = skip(t, e);
    if (t[j] === ",") j = skip(t, j + 1);
    else if (t[j] !== "}") return [UNREAD, exprEnd(t, j)];
  }
  return [o, j + 1];
}

const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** One key of an option's value: its value, UNREAD when the text does not say, undefined when nothing sets it. */
export const pick = (o, key) => (o === UNREAD ? UNREAD : !isObject(o) ? undefined : key in o ? o[key] : o[REST] ? UNREAD : undefined);

/** Whether the statement at t[at] runs whenever its script (from t[from]) does: at the top, under no condition. */
function certain(t, from, at) {
  let depth = 0;
  for (let i = from; i < at; i++) {
    const lit = skipLiteral(t, i);
    if (lit > at) return false; // inside a string: code that is written out somewhere else
    if (lit > i) i = lit - 1;
    else if ("([{".includes(t[i])) depth++;
    else if (")]}".includes(t[i])) depth--;
  }
  if (depth) return false;
  const before = t.slice(from, at).trimEnd();
  if (!before || /[;}]$/.test(before)) return true;
  const line = before.slice(before.lastIndexOf("\n") + 1);
  return t.slice(from + before.length, at).includes("\n") && !/[&|?:=,(<+-]$/.test(before) && !/^\s*(?:if|else|for|while|do)\b/.test(line);
}

// ------------------------------------------------------------------------------------------------ one file

const attrsOf = (tag) => {
  const a = {};
  for (const m of tag.replace(/^<[\w:-]+/, "").replace(/\/?>$/, "").matchAll(/([^\s=/>"'{}]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|(\{[^}]*\}|[^\s"'>]+)))?/g)) a[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  return a;
};
const isOff = (v) => /^(?:false|0|off|no|none)$/.test(v);
const elsewhere = (url) => /^\s*(?:[a-z][a-z\d+.-]*:|[\\/]{2})/i.test(String(url));

/** The address in "webhook:<url>" (or "webhook=<url>"), or null. */
export const webhookOf = (sink) => /^\s*webhook\s*[:=]\s*(\S+)/i.exec(String(sink))?.[1] ?? null;

/** The host of an address on another site, or null for one on the app's own. */
export function hostOf(url) {
  try {
    return elsewhere(url) ? new URL(String(url), "https://site.invalid").host || null : null;
  } catch {
    return null;
  }
}

/** An attribute that code or a template fills in: data-token={token}, "{{ key }}", "<%= key %>", `${key}`. */
const CODE = /^\{|\{\{|<%|\$\{/;

/** The key and value pairs of a meta tag or of data-* attributes as options (src/cdn/config.ts fromPairs). */
function fromPairs(pairs, meta = false) {
  const o = Object.create(null);
  const model = {};
  for (const [name, raw] of pairs) {
    const k = name.trim().toLowerCase().replace(/[-_\s]/g, "");
    const v = String(raw ?? "").trim();
    const low = v.toLowerCase();
    if (CODE.test(v) && KEYS.includes(k)) o[k] = UNREAD;
    else if (k === "mode" && /^(?:observe|guard|heal)$/.test(low)) o.mode = low;
    else if (k === "model" && isOff(low)) o.model = false;
    else if (["model", "modelurl", "baseurl"].includes(k) && v && !/^(?:true|1|on|yes)$/.test(low)) model.baseUrl = v;
    else if (["ort", "ortwasmpaths"].includes(k) && v) model.ortWasmPaths = v;
    else if (k === "token" && v) o.token = v;
    else if (k === "telemetry" && isOff(low)) o.telemetry = false;
    else if (k === "analytics" || k === "watch") o[k] = !isOff(low);
    else if (k === "sink" || k === "sinks") o.sinks = isOff(low) ? [] : v.split(/[,+|\s]+/).filter(Boolean);
  }
  // the runtime ignores addresses on another host in a meta tag
  if (meta) {
    for (const k of Object.keys(model)) if (elsewhere(model[k])) delete model[k];
    if (Array.isArray(o.sinks)) o.sinks = o.sinks.filter((s) => !elsewhere(webhookOf(s) ?? ""));
  }
  if (o.model === undefined && Object.keys(model).length) o.model = model;
  return o;
}

const AUTO = /(?:^|[\n;>])\s*import\s*(?:[\w$*{}\s,]+?\s*from\s*)?(["'])@genclass\/runtime\/auto(?:\/(observe|guard|heal))?\1/;
const CONFIG_FROM = /["'][^"']*\bgenclass\.config(?:\.[cm]?[jt]s)?["']/;

/** Whether a file imports genclass.config after GenClass (an import sorter does that): GenClass then starts without its options. */
export function optionsAfter(text) {
  const t = withoutComments(text);
  const auto = t.search(/^\s*import\b[^;"']*["']@genclass\/runtime\/auto/m);
  return auto >= 0 && t.search(/^\s*import\s*["'][^"']*\bgenclass\.config(?:\.[cm]?[jt]s)?["']/m) > auto;
}

const SET = /(?:\(\s*(?:globalThis|window|self)\s+as\b[^=]*?\)|\b(?:globalThis|window|self))\s*(?:\.\s*GENCLASS_CONFIG|\[\s*["']GENCLASS_CONFIG["']\s*\])\s*=(?![=>])/g;
const TAG_SRC = /genclass[^/"'\s]*\.global(?:\.min)?\.js|@genclass\/runtime(?:@[^/"'\s]*)?\/?(?:$|[?#])/i;

/** The scripts of a markup file as [start, end]; the whole text of any other file. */
function unitsOf(t, markup) {
  if (!markup) return [[0, t.length]];
  return [...t.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)].map((m) => [m.index + m[0].indexOf(">") + 1, m.index + m[0].length]);
}

/**
 * What one file's text says of GenClass: `starts` [{ kind: "auto" | "tag" | "module" | "init" | "code", at, ... }],
 * `sets` [{ kind, at, opts }] (`opts`: an object, or UNREAD for "may set any option") and `calls` (the consent
 * switches the app calls itself), with `at` an offset in the text.
 */
export function readFileText(text, name = "") {
  const t = withoutComments(text);
  const units = unitsOf(t, MARKUP.test(name));
  const starts = [];
  const sets = [];
  const add = (kind, at, opts) => sets.push({ kind, at, opts });

  for (const [a, b] of units) {
    const m = AUTO.exec(t.slice(a, b));
    if (m) starts.push({ kind: "auto", at: a + m.index + m[0].indexOf("import"), mode: m[2] ?? null });
  }
  for (const m of t.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    if (a.name?.toLowerCase() !== "genclass") continue;
    const pairs = String(a.content ?? "").split(/[,;\s]+/).filter(Boolean).map((p) => (p.includes("=") ? [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)] : [p, ""]));
    add("meta", m.index, /^\{/.test(a.content ?? "") ? UNREAD : fromPairs(pairs, true));
  }
  for (const m of t.matchAll(/<script\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    if (!TAG_SRC.test(a.src ?? "")) continue;
    const manual = a["data-manual"] !== undefined && a["data-manual"] !== "false";
    starts.push({ kind: "tag", at: m.index, src: a.src, host: hostOf(a.src), version: /@genclass\/runtime@([^/"'\s]+)/.exec(a.src)?.[1] ?? null, npm: /@genclass\/runtime/.test(a.src), manual });
    add("tag", m.index, /\{\s*\.\.\./.test(m[0]) ? UNREAD : fromPairs(Object.entries(a).filter(([k]) => k.startsWith("data-")).map(([k, v]) => [k.slice(5), v])));
  }

  // window.GENCLASS_CONFIG = {...}; every other use of the name may change it
  const taken = [];
  for (const m of t.matchAll(SET)) {
    const [v, end] = valueAt(t, m.index + m[0].length);
    taken.push([m.index, end]);
    const unit = units.find(([a, b]) => m.index >= a && m.index < b);
    const ok = !!unit && isObject(v) && certain(t, unit[0], m.index);
    // the /auto import of the same module runs first, whatever line it is on: the options come too late to be read
    const late = ok && starts.some((s) => s.kind === "auto" && s.at >= unit[0] && s.at < unit[1]);
    sets.push({ kind: "config", at: m.index, opts: ok ? v : UNREAD, ...(late ? { late } : {}) });
  }
  for (const m of t.matchAll(/\bGENCLASS_CONFIG\b(?!\s*\?\s*:)(?:\s*!)?(?:\s*\.\s*([A-Za-z_$][\w$]*))?/g)) {
    if (!taken.some(([a, b]) => m.index >= a && m.index < b)) add("config", m.index, m[1] ? { [m[1]]: UNREAD } : UNREAD);
  }

  // the Nuxt module and the Astro integration take the mode, the key and telemetry, nothing else
  const integration = (at, i) => {
    const v = i === null ? {} : valueAt(t, i)[0];
    const known = isObject(v);
    const opts = Object.create(null);
    for (const k of ["mode", "token", "telemetry"]) if (!known || k in v || v[REST]) opts[k] = known && k in v ? v[k] : UNREAD;
    starts.push({ kind: "module", at });
    add("module", at, opts);
  };
  const nuxt = /["']@genclass\/nuxt["']\s*(,\s*(?=\{))?/.exec(t);
  if (nuxt) {
    const key = /\bgenclass\s*:\s*/.exec(t);
    integration(nuxt.index, nuxt[1] ? nuxt.index + nuxt[0].length : key ? key.index + key[0].length : null);
  }
  const astro = /\bimport\s+([\w$]+)\s+from\s+["']@genclass\/astro["']/.exec(t);
  if (astro) {
    const from = astro.index + astro[0].length;
    const call = new RegExp(`(?<![\\w$.])${astro[1].replace(/\$/g, "\\$")}\\s*\\(\\s*(\\))?`).exec(t.slice(from));
    if (call) integration(astro.index, call[1] ? null : from + call.index + call[0].length);
  }

  for (const m of t.matchAll(/\bGenClass\s*\??\.\s*init\s*(?:\?\.\s*)?\(\s*(\))?/g)) {
    const v = m[1] ? Object.create(null) : valueAt(t, m.index + m[0].length)[0];
    // (without the import it is the script tag's global)
    starts.push({ kind: "init", at: m.index, options: !m[1], npm: /["']@genclass\/runtime["']/.test(t) });
    add("init", m.index, isObject(v) ? v : UNREAD);
  }
  // started some other way: createRuntime(...), GenClass under another name, an import() of /auto, a script made in code
  if (!starts.length) {
    const script = /["'`][^"'`\s]*genclass[^/"'`\s]*\.global(?:\.min)?\.js/.exec(t);
    const other = /["']@genclass\/runtime\/auto(?:\/\w+)?["']/.exec(t) ?? (/\bcreateRuntime\s*\(|\bGenClass\s+as\b/.test(t) ? /["']@genclass\/runtime["']/.exec(t) : null) ?? script;
    if (other) {
      starts.push({ kind: "code", at: other.index, ...(other === script ? { script: true } : {}) });
      add("code", other.index, UNREAD);
    }
  }
  const calls = {};
  for (const k of ["analytics", "watch"]) {
    const at = t.search(new RegExp(`\\.\\s*${k}\\s*[?!]?\\s*\\.\\s*start\\s*\\(`));
    if (at >= 0) calls[k] = at;
  }
  return { starts, sets, calls };
}

// ------------------------------------------------------------------------------------------------ the project

/**
 * GenClass's setup in the files of a project (`st`: the runtime CLI's inspectProject): `files` (that hold GenClass),
 * `starts` and `sets` with `file`, `rel` and `line`, `opts` (each option's value; absent when nothing sets it, or
 * UNREAD), `notRead` [{ option, at: "file:line" }] and `calls` (where the app starts analytics or Live Watch itself).
 * `late` on a set: GenClass starts without it. true: set in the file that imports GenClass; "file": that file imports
 * it after GenClass; "": no file here imports it.
 */
export function readOptions(st) {
  const starts = [];
  const sets = [];
  const calls = {};
  let key = null;
  let imported = false;
  let after = null;
  for (const file of st.files ?? []) {
    const rel = relative(st.cwd, file).split(sep).join("/");
    const text = TEST_FILE.test(rel) ? null : readText(file);
    if (!text || !/genclass/i.test(text) || generated(rel, text)) continue;
    const r = readFileText(text, rel);
    imported ||= CONFIG_FROM.test(withoutComments(text));
    if (!MARKUP.test(rel) && optionsAfter(text)) after ??= rel;
    const line = (at) => text.slice(0, at).split("\n").length;
    const seen = withoutComments(text).search(/\bgc_[A-Za-z0-9]{22}\b/);
    if (seen >= 0) key ??= `${rel}:${line(seen)}`;
    for (const s of r.starts) starts.push({ ...s, file, rel, line: line(s.at) });
    for (const s of r.sets) sets.push({ ...s, file, rel, line: line(s.at) });
    for (const [k, at] of Object.entries(r.calls)) calls[k] ??= `${rel}:${line(at)}`;
  }
  if (after || !imported) for (const s of sets) if (s.kind === "config" && /(?:^|\/)genclass\.config\.[cm]?[jt]s$/.test(s.rel)) s.late ??= after ?? "";
  const started = starts.some((s) => s.kind === "auto" || s.kind === "module" || (s.kind === "tag" && !s.manual));
  const { opts, notRead } = merge(sets, started);
  // a key that is written somewhere, in no place read above
  if (starts.length && key && opts.token === undefined) {
    opts.token = UNREAD;
    notRead.push({ option: "token", at: key });
  }
  return { files: [...new Set([...starts, ...sets].map((s) => s.rel))], starts, sets, calls, opts, notRead };
}

/** One value per option, from every place that sets it. `started`: GenClass starts by itself, so a GenClass.init(...) comes second and its options are ignored. */
function merge(sets, started) {
  const opts = {};
  const notRead = [];
  for (const k of KEYS) {
    const found = [];
    for (const s of sets) {
      const v = s.opts === UNREAD ? UNREAD : k in s.opts ? s.opts[k] : s.opts[REST] ? UNREAD : undefined;
      if (v !== undefined) found.push({ v: s.late !== undefined || (s.kind === "init" && started) ? UNREAD : v, at: `${s.rel}:${s.line}` });
    }
    if (!found.length) continue;
    const unread = found.filter((f) => f.v === UNREAD);
    const agree = !unread.length && found.every((f) => JSON.stringify(f.v) === JSON.stringify(found[0].v));
    opts[k] = agree ? found[0].v : UNREAD;
    if (!agree) for (const f of unread.length ? unread : found) notRead.push({ option: k, at: f.at });
  }
  return { opts, notRead };
}
