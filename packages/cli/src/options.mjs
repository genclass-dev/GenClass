// GenClass's options as this project's own files set them: how the app starts GenClass (the /auto import, a script tag,
// GenClass.init(), the Nuxt module, the Astro integration) and with which options. `genclass doctor` and
// `genclass privacy` both read them here.
//
// Invariants:
// - Reads files, runs none of them, and asks no network.
// - A value counts only when it is a plain literal in a place that certainly applies. Whatever else may set an option
//   (a variable, a spread, a condition, two places that disagree) makes it UNREAD, and `notRead` names the file and
//   line. UNREAD never means "off": who reads it says "not read".
// - An option one place sets and another place that starts GenClass leaves out is UNREAD too, unless it is the same
//   either way: `if (dev) init({ telemetry: false }) else init({})` is not "off".
// - Comments, tests and type declarations count for nothing.
// - The keys and the meaning of the meta tag and the data-* attributes are the runtime's (src/cdn/config.ts fromPairs).

import { dirname, relative, resolve, sep } from "node:path";
import { bundleOutput, readText } from "../../runtime/bin/lib/detect.mjs";

/** An option that something sets, in a way the text of the file does not say. */
export const UNREAD = Symbol("not read");
/** On an object: something in it (a spread, a computed key) may set any option. */
const REST = Symbol("rest");

/** The options doctor and privacy speak about. */
export const KEYS = ["enabled", "mode", "token", "telemetry", "analytics", "watch", "model", "vocabulary", "sinks", "learn", "sample"];
const TEST_FILE = /(?:^|\/)(?:tests?|__tests__|__mocks__|e2e|spec|cypress|playwright|\.storybook)\/|\.(?:test|spec|stories|cy)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$|(?:vitest|jest|playwright|cypress)\.(?:config|setup)\./i;
/** GenClass itself, copied into the project (a script tag served from the app's own host). */
const OWN_COPY = /(?:^|\/)genclass[^/]*\.global(?:\.min)?\.js$/i;
const MARKUP = /\.(?:html?|vue|svelte|astro)$/i;
const PAGE = /\.html?$/i;
/** What an option that nothing sets means. */
const DEFAULTS = { enabled: true, telemetry: true, analytics: false, watch: false };
/** Options that turn something off or change where it goes: a start without them does more, or something else. */
const LIMITS = ["enabled", "telemetry", "model", "learn", "sample"];
/** A key that the build or the server fills in ("__GENCLASS_KEY__", "$KEY"). */
const FILLED_IN = /^(?:__\w+__|\$\w+|@\w+@)$/;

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
  if (!t.slice(from + before.length, at).includes("\n") || /[&|?:=,(<>+-]$|\b(?:else|do)$/.test(before)) return false;
  // `if (...)` on the lines before, without braces
  let open = before.length;
  if (before.endsWith(")")) for (let n = 0; open-- > 0; ) if ((n += before[open] === ")" ? 1 : before[open] === "(" ? -1 : 0) === 0) break;
  return !/\b(?:if|for|while)\s*$/.test(before.slice(0, Math.max(0, open)));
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

/** An attribute that code or a template fills in: data-token={token}, "{{ key }}", "<%= key %>", `${key}`, "%VITE_KEY%". */
const CODE = /^\{|\{\{|<%|\$\{|^%[\w.]+%$/;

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

/** The key and value pairs of a meta tag's content. */
const pairsOf = (content) =>
  content
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map((p) => (p.includes("=") ? [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)] : [p, ""]));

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
 * Every call of GenClass.init in a text, also under another name (`import gc from "@genclass/runtime"`, `const g =
 * window.GenClass`) or by a name of its own (`const { init } = GenClass`): [{ at, end, empty }], `end` where its
 * options start.
 */
function initCalls(t) {
  const names = ["GenClass"];
  if (/["']@genclass\/runtime["']/.test(t)) names.push("default");
  for (const m of t.matchAll(/\bGenClass\s+as\s+([\w$]+)|\bGenClass\s*:\s*([\w$]+)|\bimport\s+([\w$]+)\s*(?:,\s*\{[^}]*\}\s*)?from\s*["']@genclass\/runtime["']|([\w$]+)\s*=[^=;\n]*\bGenClass\b["'\]]*\s*(?=[;,\n)]|$)/g)) names.push(m[1] ?? m[2] ?? m[3] ?? m[4]);
  const any = `(?<![\\w$])(?:${names.map(escaped).join("|")})["'\\]]*\\s*[?!]?\\s*`;
  const own = [];
  for (const m of t.matchAll(new RegExp(`\\{[^{}]*\\binit\\b(?:\\s*:\\s*([\\w$]+))?[^{}]*\\}\\s*=[^=;\\n]*?${any}|([\\w$]+)\\s*=\\s*[^=;\\n(]*?${any}\\.\\s*init\\b(?!\\s*(?:\\?\\.\\s*)?\\()`, "g"))) own.push(m[1] ?? m[2] ?? "init");
  const call = `${any}(?:\\.\\s*init|(?:\\.\\s*)?\\[\\s*["']init["']\\s*\\])${own.length ? `|(?<![\\w$.])(?:${own.map(escaped).join("|")})` : ""}`;
  return [...t.matchAll(new RegExp(`(?:${call})\\s*(?:\\?\\.\\s*)?\\(\\s*(\\))?`, "g"))].map((m) => ({ at: m.index, end: m.index + m[0].length, empty: !!m[1] }));
}

const escaped = (s) => s.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");

/** Where a text may start the runtime's consent switch `k` ("analytics" or "watch"), or -1. `ours`: it names GenClass. */
function mayStart(t, k, ours) {
  // rt.watch.start(), rt["watch"]?.start(), watch["start"]()
  const direct = t.search(new RegExp(`\\b${k}\\b["'\`]?[\\s\\])?!.]*[.[]\\s*["'\`]?start\\b`));
  if (direct >= 0) return direct;
  // const { watch } = rt; const w = rt.watch; rt[name].start(): in a file that starts something, or GenClass's own
  if (!ours && !/\.\s*start\b|\{[^{}]*\bstart\b[^{}]*\}\s*=(?![=>])/.test(t)) return -1;
  const taken = t.search(new RegExp(`(?<!\\.\\.)\\.\\s*${k}\\b(?!\\s*(?:[(:]|=(?!=)|\\{|[?!]?\\.\\s*(?:stop|enabled|reason|recording)\\b))|\\[\\s*["'\`]${k}["'\`]\\s*\\](?!\\s*=(?!=))|\\{[^{}]*\\b${k}\\b[^{}]*\\}[\\s}]*(?:=(?![=>])|\\)\\s*(?:=>|\\{))`));
  return taken >= 0 || !ours ? taken : t.search(/[^"'`\d\s\]]\s*\]\s*[?!]?\s*\.\s*start\b/);
}

/**
 * What one file's text says of GenClass: `starts` [{ kind: "auto" | "tag" | "module" | "init" | "code", at, ... }],
 * `sets` [{ kind, at, opts }] (`opts`: an object, or UNREAD for "may set any option") and `calls` (the consent
 * switches the app may start itself), with `at` an offset in the text; `named`: where it names GenClass's package or
 * calls GenClass without a start that is read here, or -1.
 */
export function readFileText(text, name = "") {
  const t = withoutComments(text);
  const calls = {};
  for (const k of ["analytics", "watch"]) {
    const at = mayStart(t, k, /genclass/i.test(t));
    if (at >= 0) calls[k] = at;
  }
  if (!/genclass/i.test(t)) return { starts: [], sets: [], calls, named: -1 };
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
    add("meta", m.index, /^\{/.test(a.content ?? "") ? UNREAD : fromPairs(pairsOf(a.content ?? ""), true));
  }
  // a framework writes the tag: { name: "genclass", content: "..." }, or Next's other: { genclass: "..." }
  for (const m of t.matchAll(/\bname["']?\s*:\s*["'`]genclass["'`]|\bgenclass["']?\s*:\s*(?=["'`])/g)) {
    const v = /^name/.test(m[0]) ? pick(objectAt(t, t.lastIndexOf("{", m.index))[0], "content") : valueAt(t, m.index + m[0].length)[0];
    if (v !== undefined) add("meta", m.index, typeof v === "string" ? fromPairs(pairsOf(v), true) : UNREAD);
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
    sets.push({ kind: "config", at: m.index, opts: ok ? v : UNREAD, whole: true, ...(late ? { late } : {}) });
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
    sets.push({ kind: "module", at, opts, whole: true });
  };
  const nuxt = /["']@genclass\/nuxt["']\s*(,\s*(?=\{))?/.exec(t);
  if (nuxt) {
    const keys = [...t.matchAll(/\bgenclass["']?\s*:\s*/g)].map((m) => m.index + m[0].length);
    // two of them, or Nuxt's $development and $production: which one the live site gets is not read
    if (nuxt[1]) keys.unshift(nuxt.index + nuxt[0].length);
    integration(nuxt.index, !keys.length ? null : keys.length > 1 || /\$(?:development|production|env)\b/.test(t) ? nuxt.index : keys[0]);
  }
  const astro = /\bimport\s+([\w$]+)\s+from\s+["']@genclass\/astro["']/.exec(t);
  if (astro) {
    const from = astro.index + astro[0].length;
    for (const call of t.slice(from).matchAll(new RegExp(`(?<![\\w$.])${escaped(astro[1])}\\s*\\(\\s*(\\))?`, "g"))) integration(from + call.index, call[1] ? null : from + call.index + call[0].length);
  }

  // (`npm`: from the package. Without any import it is the script tag's global, whose init() takes the page's options too)
  const npm = /["']@genclass\/runtime["']/.test(t);
  const page = !npm && !/\bimport\b[^;"']*\bGenClass\b/.test(t);
  for (const { at, end, empty } of initCalls(t)) {
    const v = empty ? Object.create(null) : valueAt(t, end)[0];
    starts.push({ kind: "init", at, options: !empty, npm, page });
    sets.push({ kind: "init", at, opts: isObject(v) ? v : UNREAD, whole: true });
  }
  // started some other way: createRuntime(...), init passed on, an import() of /auto, a script made in code
  const has = (kind) => starts.some((s) => s.kind === kind);
  const code = t.replace(/\b(?:import|export)\s+type\b[^;"']*["'][^"'\n]*["']/g, (x) => " ".repeat(x.length));
  const auto = has("auto") ? null : /["'`]@genclass\/runtime\/auto(?:\/\w+)?["'`](?!\s*:)/.exec(code);
  const passed = /\bcreateRuntime\s*\(|(?<!\bif\s*)[(,]\s*(?:window\s*\.\s*)?GenClass\s*[?!]?\s*\.\s*init\s*[,)]|\bGenClass\s*[?!]?\s*\.\s*init\s*\.\s*(?:call|apply|bind)\b/.exec(code) ?? (has("init") ? null : /\bGenClass\s*[?!]?\s*(?:\.\s*init\b|\[)|\binit\b[^{}]*\}\s*=[^=;\n]*\bGenClass\b/.exec(code));
  const script = starts.length ? null : /["'`][^"'`\s]*genclass[^/"'`\s]*\.global(?:\.min)?\.js/.exec(t);
  const other = auto ?? passed ?? script;
  if (other) {
    starts.push({ kind: "code", at: other.index, npm: !!auto || (npm && !!passed), ...(other === script ? { script: true } : {}) });
    add("code", other.index, UNREAD);
  }
  const named = code.search(/["'`][^"'`\s]*@genclass\/(?:runtime|nuxt|astro)\b|\bGenClass\s*[?!]?\s*(?:\.\s*[a-z]|\[)/);
  return { starts, sets, calls, named };
}

// ------------------------------------------------------------------------------------------------ the project

const posix = (p) => p.split(sep).join("/");
const bare = (p) => posix(p).replace(/\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?)$/i, "").replace(/\/index$/, "");

/** Whether the text of `from` loads `file`: a path in quotes that leads to it ("./x", "/src/x.js", "@/x"). */
function loads(text, from, file) {
  for (const [, spec] of (text ?? "").matchAll(/["'`]([^"'`\s]+)["'`]/g)) {
    const p = spec.replace(/[?#].*/, "");
    if (!/[./]/.test(p)) continue; // a word, not a path
    if (p.startsWith(".") || (PAGE.test(from) && /^\w/.test(p)) ? bare(resolve(dirname(from), p)) === bare(file) : bare(file).endsWith(`/${bare(p.replace(/^(?:[@~$#][\w-]*)?\//, ""))}`)) return true;
  }
  return false;
}

/**
 * GenClass's setup in the files of a project (`st`: the runtime CLI's inspectProject) and in `more` files outside it:
 * `files` (that hold GenClass), `starts` and `sets` with `file`, `rel` and `line`, `opts` (each option's value; absent
 * when nothing sets it, or UNREAD), `notRead` [{ option, at: "file:line" }], `calls` (where the app may start analytics
 * or Live Watch itself) and `named` (where a file names GenClass with no start that is read here, or null).
 * `late` on a set: GenClass starts without it. true: set in the file that imports GenClass; "file": that file imports
 * it after GenClass; "": no file here imports it.
 */
export function readOptions(st, more = []) {
  const starts = [];
  const sets = [];
  const calls = {};
  const texts = new Map();
  let key = null;
  let named = null;
  let built = null;
  let imported = false;
  let after = null;
  for (const file of new Set([...(st.files ?? []), ...more])) {
    const rel = relative(st.cwd, file).split(sep).join("/");
    const text = TEST_FILE.test(rel) ? null : readText(file);
    const ours = !!text && /genclass/i.test(text);
    // a page counts without the word (it may load what starts GenClass), and so does code that starts something
    if (!text || (!ours && !PAGE.test(rel) && !(/\b(?:analytics|watch)\b/.test(text) && /\bstart\b/.test(text)))) continue;
    if (generated(rel, text)) {
      if (!OWN_COPY.test(rel) && /\bGenClass\b/.test(text)) built ??= rel;
      continue;
    }
    const r = readFileText(text, rel);
    const line = (at) => text.slice(0, at).split("\n").length;
    for (const [k, at] of Object.entries(r.calls)) calls[k] ??= `${rel}:${line(at)}`;
    const code = withoutComments(text);
    texts.set(file, code);
    if (!ours) continue;
    imported ||= CONFIG_FROM.test(code);
    if (!MARKUP.test(rel) && optionsAfter(text)) after ??= rel;
    if (r.named >= 0) named ??= `${rel}:${line(r.named)}`;
    const seen = code.search(/\bgc_[A-Za-z0-9]{22}\b/);
    if (seen >= 0) key ??= `${rel}:${line(seen)}`;
    for (const s of r.starts) starts.push({ ...s, file, rel, line: line(s.at) });
    for (const s of r.sets) sets.push({ ...s, file, rel, line: line(s.at) });
  }
  if (after || !imported) for (const s of sets) if (s.kind === "config" && /(?:^|\/)genclass\.config\.[cm]?[jt]s$/.test(s.rel)) s.late ??= after ?? "";
  const { opts, notRead } = merge(starts, sets, texts);
  // a key that is written somewhere, in no place read above
  if (starts.length && key && opts.token === undefined) {
    opts.token = UNREAD;
    notRead.push({ option: "token", at: key });
  }
  return { files: [...new Set([...starts, ...sets].map((s) => s.rel))], starts, sets, calls, opts, notRead, named: named ?? built };
}

/** What a set says of an option: its value, UNREAD, or undefined when it leaves the option out. */
function valueIn(s, k) {
  const v = s.opts === UNREAD ? UNREAD : k in s.opts ? s.opts[k] : s.opts[REST] ? UNREAD : undefined;
  return k === "token" && typeof v === "string" && (CODE.test(v.trim()) || FILLED_IN.test(v.trim())) ? UNREAD : v;
}

/** A value as text, to compare two: what is not read inside it counts. */
const written = (v) => JSON.stringify(v, (_, x) => (x === UNREAD ? "(not read)" : isObject(x) && x[REST] ? { ...x, "(rest)": true } : x));

/**
 * One value per option, from every place that sets it and every place that starts GenClass. GenClass that starts by
 * itself comes before a GenClass.init(...), whose options are then ignored on that page.
 */
function merge(starts, sets, texts) {
  const opts = {};
  const notRead = [];
  const itself = starts.some((s) => s.kind === "auto" || s.kind === "module" || (s.kind === "tag" && !s.manual));
  // the package's own GenClass.init() reads no page options (a meta tag, window.GENCLASS_CONFIG)
  if (starts.length && starts.every((s) => s.kind === "init" && !s.page)) sets = sets.filter((s) => s.kind === "init");
  const pages = [...texts.keys()].filter((f) => PAGE.test(f));
  // window.GenClass.init() takes the options of a script tag, and no tag is in these files: it may set any
  const unseen = itself || starts.some((s) => s.kind === "tag" || s.script) ? [] : starts.filter((s) => s.kind === "init" && s.page);

  /** Whether one of `found` is among the options this start gets. */
  const reached = (start, found) => {
    if (found.some((s) => s.file === start.file && s.at === start.at)) return true;
    if (start.kind === "init" && !start.page) return itself && starts.some((s) => s.kind === "auto" && s.file === start.file);
    const page = found.filter((s) => s.kind === "meta" || s.kind === "config" || (s.kind === "tag" && start.kind !== "auto"));
    const sees = (file) => page.some((s) => s.file === file || (!PAGE.test(s.file) && (loads(texts.get(file), file, s.file) || loads(texts.get(s.file), s.file, file))));
    if (sees(start.file)) return true;
    if (PAGE.test(start.file)) return false;
    const from = pages.filter((p) => loads(texts.get(p), p, start.file));
    return from.length ? from.every(sees) : pages.length === 1 && sees(pages[0]);
  };

  for (const k of KEYS) {
    const found = sets.filter((s) => valueIn(s, k) !== undefined);
    const blind = unseen.filter((s) => !found.some((f) => f.file === s.file && f.at === s.at));
    if (blind.length) {
      opts[k] = UNREAD;
      notRead.push({ option: k, at: `${blind[0].rel}:${blind[0].line}` });
    }
    if (!found.length || blind.length) continue;
    const value = (s) => (s.late !== undefined || (s.kind === "init" && itself) ? UNREAD : valueIn(s, k));
    const v = value(found[0]);
    const unread = found.filter((s) => value(s) === UNREAD);
    const differ = found.some((s) => written(value(s)) !== written(v));
    // left out where GenClass starts too, or where its options are written a second time
    const without = v === DEFAULTS[k] ? [] : [
      ...(itself && !LIMITS.includes(k) ? [] : starts.filter((s) => !s.manual && !reached(s, found))),
      ...sets.filter((s) => s.whole && !(s.kind === "init" && itself) && !found.includes(s) && found.some((f) => f.kind === s.kind)),
    ];
    opts[k] = unread.length || differ || without.length ? UNREAD : v;
    if (opts[k] === UNREAD) for (const at of new Set((unread.length ? unread : [...found, ...without]).map((s) => `${s.rel}:${s.line}`))) notRead.push({ option: k, at });
  }
  return { opts, notRead };
}
