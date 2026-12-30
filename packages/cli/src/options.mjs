// GenClass's options as this project's own files set them: how the app starts GenClass (the /auto import, a script tag,
// GenClass.init(), the Nuxt module, the Astro integration) and with which options. `genclass doctor` and
// `genclass privacy` both read them here.
//
// Invariants:
// - Reads files, runs none of them, and asks no network.
// - A value counts only when it is a plain literal. Whatever else may set an option (a variable, a spread, a condition,
//   two places that disagree, a tag that code fills in) makes it UNREAD, and `notRead` names the file and line. UNREAD
//   never means "off": who reads it says "not read".
// - An option that turns something off, or sends it elsewhere (LIMITS), counts only when every start here gets it before
//   it runs, and that takes one of three things: it is the start's own (its attributes, its GenClass.init()); it stands
//   in the <head> of every page the start runs on, before it; or the file that starts GenClass imports it on a line
//   above, in a build that keeps the two in that order. Any other way is UNREAD, also where it would work.
// - A file that is not read and names GenClass (`blind`) may start it with other options: then nothing is off.
// - Comments, tests and type declarations count for nothing.
// - The keys and the meaning of the meta tag and the data-* attributes are the runtime's (src/cdn/config.ts fromPairs).
// - Every pattern here is linear in the text: a repeat that could start over at each place has a limit.

import { dirname, relative, resolve, sep } from "node:path";
import { bundleOutput, readText } from "../../runtime/bin/lib/detect.mjs";
import { keepChange } from "../../runtime/bin/lib/side-effects.mjs";

/** An option that something sets, in a way the text of the file does not say. */
export const UNREAD = Symbol("not read");
/** On an object: something in it (a spread, a computed key) may set any option. */
const REST = Symbol("rest");

/** The options doctor and privacy speak about. */
export const KEYS = ["enabled", "mode", "token", "telemetry", "analytics", "watch", "model", "vocabulary", "sinks", "learn", "sample"];
/** What an option that nothing sets means. */
const DEFAULTS = { enabled: true, telemetry: true, analytics: false, watch: false };
/** Options that turn something off or change where it goes: a start without them does more, or something else. */
const LIMITS = ["enabled", "telemetry", "model", "learn", "sample"];

/** Never a part of the app: a test by its name, a type declaration. */
const TEST_FILE = /(?:^|\/)(?:__tests__|__mocks__|cypress|playwright|\.storybook)\/|\.(?:test|spec|stories|cy)\.[cm]?[jt]sx?$|\.d\.[cm]?ts$|(?:vitest|jest|playwright|cypress)\.(?:config|setup)\./i;
/** A folder of tests, or a page of the app at /test. */
const TEST_DIR = /(?:^|\/)(?:tests?|e2e|spec)\//i;
const TEST_RUNNER = /["'](?:vitest|jest|mocha|chai|cypress|node:test|bun:test|@jest\/|@testing-library\/|@playwright\/test)/;
/** GenClass itself, copied into the project (a script tag served from the app's own host). */
const OWN_COPY = /(?:^|\/)genclass[^/]*\.global(?:\.min)?\.js$/i;
const HASHED = /[.-](?=[\w-]*[A-Z\d])[\w-]{8,}\.[cm]?js$/;
const MARKUP = /\.(?:html?|vue|svelte|astro)$/i;
const PAGE = /\.html?$/i;

/** A file nobody wrote: a copy of GenClass, or a build's output with GenClass inside. The runtime's own words in it say nothing of this setup. */
export const generated = (rel, text) =>
  OWN_COPY.test(rel) || (!MARKUP.test(rel) && !/["']@genclass\/(?:runtime(?:\/auto[^"']*)?|nuxt|astro)["']/.test(text) && bundleOutput(`/${rel}`, () => text));

/** Why a source file is not read, in words; "" for one that is not the app's (a test, GenClass's own copy, a build's output); null: it is read. */
export function leftOut(rel, text) {
  if (TEST_FILE.test(rel) || OWN_COPY.test(rel)) return "";
  if (TEST_DIR.test(rel)) return TEST_RUNNER.test(text) ? "" : "its folder is named like tests";
  if (generated(rel, text)) return HASHED.test(rel) ? "" : "it has a very long line";
  return null;
}

/** What a file that is not read may do: `sets`, start GenClass or set its options (`pattern`: how such a file names it); `analytics`, `watch`: start that part. */
export const mentions = (text, pattern = null) => ({
  sets: (pattern ?? /@genclass\/(?:runtime|nuxt|astro)\b|\bGenClass\s?[?!]?\.[a-z]/).test(text) || /genclass[^\s"'`/]{0,99}\.global|\bGENCLASS_CONFIG\b|\bname\s?[=:]\s?["']?genclass\b/.test(text),
  analytics: SWITCH.analytics.test(text),
  watch: SWITCH.watch.test(text),
});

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

const REGEX = /\/(?![/*])(?:\\.|\[(?:\\.|[^\]\\\n]){0,400}\]|[^/\\\n[]){1,400}\/[a-z]*/y;

/** The end of the string or regular expression that starts at t[i], or -1 when none does. */
function skipLiteral(t, i) {
  if (quote(t[i])) return stringEnd(t, i);
  if (t[i] !== "/" || !/(?:^|[(,=:[!&|?{};]|=>|\breturn)$/.test(t.slice(Math.max(0, i - 40), i).trimEnd())) return -1;
  REGEX.lastIndex = i;
  const m = REGEX.exec(t);
  return m ? i + m[0].length : -1;
}

const blank = (s) => s.replace(/[^\r\n]/g, " ");

/** Code with its comments blanked out. */
function withoutCodeComments(text) {
  let o = "";
  const seen = {};
  // the next place of `s`: looked for once, however often it is asked
  const next = (s, from) => {
    if (!(seen[s] >= from)) seen[s] = text.indexOf(s, from) < 0 ? Infinity : text.indexOf(s, from);
    return seen[s];
  };
  while (o.length < text.length) {
    const i = o.length;
    let end = skipLiteral(text, i);
    if (end > i) {
      o += text.slice(i, end);
      continue;
    }
    // (not the // of an address, nor the /* of "image/*" in a page's text)
    if (text.startsWith("//", i) && text[i - 1] !== ":") end = Math.min(next("\n", i), text.length);
    else if (text.startsWith("/*", i)) end = next("*/", i + 2) + 2 > text.length || (/[\w*]/.test(text[i - 1] ?? "") && next("\n", i) < next("*/", i + 2)) ? i : next("*/", i + 2) + 2;
    o += end > i ? blank(text.slice(i, end)) : text[i];
  }
  return o;
}

/** `text` with its comments blanked out, every other character where it was. `name`: the file's (a page's text has no // comments). */
export function withoutComments(text, name = "") {
  if (!MARKUP.test(name)) return withoutCodeComments(text);
  // (inside a script, "<!--" is code)
  const t = text.replace(/<!--[\s\S]*?(?:-->|$)|<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, (m) => (m.startsWith("<!--") ? blank(m) : m));
  if (!PAGE.test(name)) return withoutCodeComments(t);
  let o = "";
  for (const g of tagsOf(t, name)) if (g.body > g.end) o += t.slice(o.length, g.end) + withoutCodeComments(t.slice(g.end, g.body));
  return o + t.slice(o.length);
}

const skip = (t, i) => {
  while (i < t.length && /\s/.test(t[i])) i++;
  return i;
};

/** Where the bracket at t[i] is closed. */
function closing(t, i) {
  for (let depth = 0; i < t.length; i++) {
    const lit = skipLiteral(t, i);
    if (lit > i) i = lit - 1;
    else if ("([{".includes(t[i])) depth++;
    else if (")]}".includes(t[i]) && --depth <= 0) return i + 1;
  }
  return i;
}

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

/** The value written at t[i] and where it ends: [value, end]. Anything but a plain literal is UNREAD, and so is what is nested deeper than anyone writes. */
function valueAt(t, i, depth = 0) {
  i = skip(t, i);
  let value = UNREAD;
  let end = i;
  if (depth > 30) return [UNREAD, exprEnd(t, i)];
  if (t[i] === "{") [value, end] = objectAt(t, i, depth + 1);
  else if (t[i] === "[") [value, end] = arrayAt(t, i, depth + 1);
  else if (quote(t[i])) {
    end = stringEnd(t, i);
    const raw = t.slice(i + 1, end - 1);
    if (t[i] !== "`" || !raw.includes("${")) value = raw.replace(/\\n/g, "\n").replace(/\\(.)/g, "$1");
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

function arrayAt(t, i, depth) {
  const list = [];
  let j = skip(t, i + 1);
  while (j < t.length && t[j] !== "]") {
    const [v, e] = valueAt(t, j, depth);
    list.push(v);
    j = skip(t, e);
    if (t[j] === ",") j = skip(t, j + 1);
    else if (t[j] !== "]") return [UNREAD, exprEnd(t, j)];
  }
  return [list, j + 1];
}

function objectAt(t, i, depth = 0) {
  const o = Object.create(null);
  let j = skip(t, i + 1);
  while (j < t.length && t[j] !== "}") {
    const head = t.slice(j, j + 200);
    const m = /^(?:([A-Za-z_$][\w$]*)|(["'])([\w$.-]+)\2)\s*:/.exec(head);
    const [v, e] = m ? valueAt(t, j + m[0].length, depth) : [UNREAD, exprEnd(t, j)];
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

/** Whether the statement at t[at] runs at once whenever its script (from t[from]) does: at the top, under no condition, after no await. */
function certain(t, from, at) {
  let depth = 0;
  for (let i = from; i < at; i++) {
    const lit = skipLiteral(t, i);
    if (lit > at) return false; // inside a string: code that is written out somewhere else
    if (lit > i) i = lit - 1;
    else if ("([{".includes(t[i])) depth++;
    else if (")]}".includes(t[i])) depth--;
  }
  const before = t.slice(from, at).trimEnd();
  if (depth || /\bawait\b/.test(before)) return false;
  if (!before || /[;}]$/.test(before)) return true;
  if (!t.slice(from + before.length, at).includes("\n") || /[&|?:=,(<>+-]$|\b(?:else|do)$/.test(before)) return false;
  // `if (...)` on the lines before, without braces
  let open = before.length;
  if (before.endsWith(")")) for (let n = 0; open-- > 0; ) if ((n += before[open] === ")" ? 1 : before[open] === "(" ? -1 : 0) === 0) break;
  return !/\b(?:if|for|while)\s*$/.test(before.slice(Math.max(0, open - 200), Math.max(0, open)));
}

// ------------------------------------------------------------------------------------------------ tags and imports

const NAME = /[^\s=/>"'{}<]+/y;
const VALUE = /[^\s>]+/y;
/** An attribute that a framework computes (:src, v-bind:src, @load, x-bind:src, [src]), or template code between two attributes. */
const COMPUTED = /^(?:[vx]-|:)|[^\w:.-]/;

/**
 * The tags of a markup file (in code: only <script> and <meta>), in order: { name, at, end, attrs, plain, body, close }.
 * `plain`: every attribute is written out; `body`: where the text of a script, a style or a title ends, `close`: where
 * the whole element does. One pass: a tag that is never closed takes the rest of the text.
 */
export function tagsOf(t, file = "") {
  const tags = [];
  const open = MARKUP.test(file) ? /<([/!]?[a-z][\w:.-]*)/gi : /<(script|meta)(?![\w:.-])/gi;
  for (let m; (m = open.exec(t)); ) {
    const attrs = Object.create(null);
    let plain = true;
    let i = m.index + m[0].length;
    const template = () => {
      plain = false;
      const e = t.indexOf(`${t[i + 1]}>`, i + 2);
      i = e < 0 ? t.length : e + 2;
    };
    while (i < t.length && t[i] !== ">") {
      if (t[i] === "<") {
        if (!/[%?]/.test(t[i + 1] ?? "")) break;
        template();
      } else if (t[i] === "{") {
        plain = false;
        i = closing(t, i);
      } else if (/[\s=/"'}]/.test(t[i])) {
        plain &&= /[\s/]/.test(t[i]);
        i++;
      } else {
        NAME.lastIndex = i;
        const name = NAME.exec(t)[0];
        plain &&= !COMPUTED.test(name);
        i += name.length;
        let value = "";
        const j = skip(t, i);
        if (t[j] === "=") {
          const from = (i = skip(t, j + 1));
          if (t[i] === '"' || t[i] === "'") {
            const e = t.indexOf(t[i], i + 1);
            value = t.slice(i + 1, e < 0 ? t.length : e);
            i = e < 0 ? t.length : e + 1;
          } else {
            if (t[i] === "{") i = closing(t, i);
            else if (t[i] === "<") template();
            else {
              VALUE.lastIndex = i;
              i += VALUE.exec(t)?.[0].length ?? 0;
            }
            value = t.slice(from, i);
          }
        }
        attrs[name.toLowerCase()] ??= value;
      }
    }
    const g = { name: m[1], at: m.index, end: Math.min(i + (t[i] === ">" ? 1 : 0), t.length), attrs, plain };
    g.body = g.close = g.end;
    if (t[i] === ">" && MARKUP.test(file) && /^(?:script|style|title|textarea)$/i.test(g.name) && (PAGE.test(file) || t[i - 1] !== "/")) {
      const shut = new RegExp(`</${g.name}\\s*>`, "gi");
      shut.lastIndex = g.end;
      const e = shut.exec(t);
      g.body = e?.index ?? t.length;
      g.close = e ? shut.lastIndex : t.length;
    }
    if (t[i] === ">") tags.push(g);
    open.lastIndex = g.close;
  }
  return tags;
}

const isScript = (g) => /^script$/i.test(g.name);
/** Whether a script tag certainly runs, and in its turn: not one that waits for a consent tool (type="text/plain"). */
const runs = (g) => g.plain && !("async" in g.attrs) && !("nomodule" in g.attrs) && /^(?:module|(?:text|application)\/javascript|)$/i.test(g.attrs.type ?? "");
/** Whether a script tag runs after the whole page is parsed, in order with the others that do. */
const deferred = (g) => (("defer" in g.attrs && "src" in g.attrs) || /^module$/i.test(g.attrs.type ?? "")) && !("async" in g.attrs);

/**
 * Where the part of a page's <head> ends in which every tag is certainly in the page: before the first thing that is not
 * a plain tag of a head (template code, a condition, <noscript>, a tag that makes the browser close the head).
 */
function headEnd(t, tags, file) {
  let at = -1;
  for (const g of tags) {
    if (at < 0 && !/^(?:!doctype|html|head)$/i.test(g.name)) continue;
    if (at >= 0 && t.slice(at, g.at).replace(/%[\w.]+%/g, "").trim()) break;
    if (!/^(?:!doctype|html|head|title|meta|link|\/link|\/meta|base|script|style)$/i.test(g.name) && (PAGE.test(file) || !/^\/?[A-Z]/.test(g.name))) break;
    at = g.close;
  }
  return at;
}

/** The static imports of a text, in order: { at, end, spec, clause, bare, type }. */
export function importsOf(t) {
  const found = [];
  for (const m of t.matchAll(/(?<![\w$.])(import|from)\s{0,99}(["'])([^"'\n]{1,500})\2/g)) {
    let at = m.index;
    let clause = "";
    if (m[1] === "from") {
      const before = t.slice(Math.max(0, at - 5000), at);
      const k = before.lastIndexOf("import");
      clause = before.slice(k + 6);
      if (k < 0 || !/^[\s{*]/.test(clause) || /[^\w$*{},\s]/.test(clause)) continue;
      at += k - before.length;
    }
    // a statement of its own, not words in a line of text
    const lead = t.slice(Math.max(0, at - 200), at).replace(/[^\S\n]+$/, "");
    if (lead ? /[\n;>}]$/.test(lead) : at <= 200) found.push({ at, end: m.index + m[0].length, spec: m[3], clause, bare: m[1] === "import", type: /^\s+type\s+[\w$*{]/.test(clause) });
  }
  return found;
}

const AUTO = /^@genclass\/runtime\/auto(?:\/(observe|guard|heal))?$/;
const CONFIG_FILE = /(?:^|\/)genclass\.config(?:\.[cm]?[jt]s)?$/;

/** Whether a file imports genclass.config after GenClass (an import sorter does that): GenClass then starts without its options. */
export function optionsAfter(text) {
  const imports = importsOf(withoutComments(text));
  const auto = imports.find((i) => AUTO.test(i.spec));
  return !!auto && (imports.find((i) => i.bare && CONFIG_FILE.test(i.spec))?.at ?? -1) > auto.at;
}

// ------------------------------------------------------------------------------------------------ one file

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
const CODE = /^\{|\{\{|<[%?]|\$\{|^%[\w.]+%$/;
/** Every key the runtime knows in a meta tag. */
const PAIRS = /^(?:mode|model|modelurl|baseurl|device|preload|ort|ortwasmpaths|worker|report|debug|triage|detect|devtools|autostate|state|token|scope|telemetry|sinks?|analytics|watch|visual)$/;
const plainKey = (k) => k.trim().toLowerCase().replace(/[-_\s]/g, "");

/** The key and value pairs of data-* attributes as options (src/cdn/config.ts fromPairs). */
function fromPairs(pairs) {
  const o = Object.create(null);
  const model = {};
  for (const [name, raw] of pairs) {
    const k = plainKey(name);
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
  if (o.model === undefined && Object.keys(model).length) o.model = model;
  return o;
}

/** A meta tag's content as options, or UNREAD when some of it is not what the runtime reads (a placeholder the build fills in). */
function fromMeta(content) {
  if (typeof content !== "string" || CODE.test(content)) return UNREAD;
  const pairs = content.split(/[,;\s]+/).filter(Boolean).map((p) => [p.split("=")[0], p.includes("=") ? p.slice(p.indexOf("=") + 1) : ""]);
  if (!pairs.every(([k]) => PAIRS.test(plainKey(k)))) return UNREAD;
  const o = fromPairs(pairs);
  // the runtime ignores addresses on another host in a meta tag
  if (isObject(o.model)) for (const k of Object.keys(o.model)) if (elsewhere(o.model[k])) delete o.model[k];
  if (isObject(o.model) && !Object.keys(o.model).length) delete o.model;
  if (Array.isArray(o.sinks)) o.sinks = o.sinks.filter((s) => !elsewhere(webhookOf(s) ?? ""));
  return o;
}

const SET = /(?:\(\s{0,99}(?:globalThis|window|self)\s{1,99}as\b[^=]{0,300}?\)|\b(?:globalThis|window|self))\s{0,99}(?:\.\s{0,99}GENCLASS_CONFIG|\[\s{0,99}["']GENCLASS_CONFIG["']\s{0,99}\])\s{0,99}=(?![=>])/g;
const TAG_SRC = /genclass[^/"'\s]{0,99}\.global(?:\.min)?\.js|@genclass\/runtime(?:@[^/"'\s]{0,99})?\/?(?:$|[?#])/i;
const escaped = (s) => s.replace(/[\\^$.|?*+()[\]{}]/g, "\\$&");

/** GenClass's names in a text, as a pattern: also `import gc from "@genclass/runtime"`, `const g = window.GenClass`. */
function namesOf(t, imports) {
  const names = new Set(["GenClass"]);
  for (const i of imports) if (i.spec === "@genclass/runtime" && !i.type && /^\s+[\w$]/.test(i.clause)) names.add(/[\w$]+/.exec(i.clause)[0]);
  for (const m of t.matchAll(/\bGenClass\s{0,99}(?:\bas\b|:)\s{0,99}([\w$]{1,99})|(?<![\w$])([\w$]{1,99})\s{0,99}=[^=;\n]{0,300}?\bGenClass\b["'\]]{0,2}\s{0,99}(?=[;,\n)]|$)/g)) if (names.size < 50) names.add(m[1] ?? m[2]);
  return [...names].map(escaped).join("|");
}

/**
 * Every call of GenClass.init in a text, under any of its `names` or by one of its own (`const { init } = GenClass`): a
 * pattern that ends where the options start, with [1] when there are none.
 */
function initCalls(t, names) {
  const re = (s) => new RegExp(s.replaceAll("~", "\\s{0,99}"), "g");
  const any = `(?<![\\w$])(?:${names})["'\\]]{0,2}~[?!]?~`;
  const own = new Set();
  for (const m of t.matchAll(re(`\\{[^{}]{0,300}\\binit\\b(?:~:~([\\w$]{1,99}))?[^{}]{0,300}\\}~=[^=;\\n]{0,300}?${any}|(?<![\\w$])([\\w$]{1,99})~=~[^=;\\n(]{0,300}?${any}\\.~init\\b(?!~(?:\\?\\.~)?\\()`))) if (own.size < 50) own.add(m[1] ?? m[2] ?? "init");
  return re(`(?:${any}(?:\\.~init|(?:\\.~)?\\[~["']init["']~\\])${own.size ? `|(?<![\\w$.])(?:${[...own].map(escaped).join("|")})` : ""})~(?:\\?\\.~)?\\(~(\\))?`);
}

/** rt.watch.start(), rt["watch"]?.start(), watch["start"]() */
const SWITCH = Object.fromEntries(["analytics", "watch"].map((k) => [k, new RegExp(`\\b${k}\\b["'\`]?[\\s\\])?!.]{0,99}[.[]\\s{0,99}["'\`]?start\\b`)]));
/** The part taken out of the runtime (`const { watch } = rt`, `const w = rt.watch`, `rt["watch"]` passed on), to be started under another name. */
const TAKEN = Object.fromEntries(
  ["analytics", "watch"].map((k) => [
    k,
    new RegExp(
      `(?<!\\.\\.)\\.\\s{0,99}${k}\\b(?!\\s{0,99}(?:[(:]|=(?!=)|\\{|[?!]?\\.\\s{0,99}(?:stop|enabled|reason|recording)\\b))|\\[\\s{0,99}["'\`]${k}["'\`]\\s{0,99}\\](?!\\s{0,99}=(?!=))|\\{[^{}]{0,400}\\b${k}\\b[^{}]{0,400}\\}[\\s}]{0,99}(?:=(?![=>])|\\)\\s{0,99}(?:=>|\\{))`,
    ),
  ]),
);

/** Where a text may start the runtime's consent switch `k` ("analytics" or "watch"), or -1. `ours`: it names GenClass. */
function mayStart(t, k, ours) {
  const direct = t.search(SWITCH[k]);
  if (direct >= 0) return direct;
  // under another name: in a file that starts something, or GenClass's own
  const starts = /\.\s{0,99}start\b/.test(t);
  if (!ours && !starts && !/\{[^{}]{0,400}\bstart\b[^{}]{0,400}\}\s{0,99}=(?![=>])/.test(t)) return -1;
  const taken = t.search(TAKEN[k]);
  // rt[name], in GenClass's own file that starts something: it may be either
  return taken >= 0 || !ours || !starts ? taken : t.search(/[\w$)]\s{0,99}(?:\?\.)?\[\s{0,99}[^"'`\d\s\]]/);
}

/**
 * What one file's text says of GenClass: `starts` [{ kind: "auto" | "tag" | "module" | "init" | "code", at, ... }],
 * `sets` [{ kind, at, opts, sure }] (`opts`: an object, or UNREAD for "may set any option"; `sure`: it is set whenever
 * its file or its page is loaded) and `calls` (the consent switches the app may start itself), with `at` an offset in
 * the text; `named`: where it names GenClass's package or calls GenClass, or -1; `loose`: where it may start GenClass in
 * a way that is not read, or -1. `tags`, `imports` and `head` (where the certain part of a page's head ends) as above.
 */
export function readFileText(text, name = "") {
  const t = withoutComments(text, name);
  const calls = {};
  for (const k of ["analytics", "watch"]) {
    const at = mayStart(t, k, /genclass/i.test(t));
    if (at >= 0) calls[k] = at;
  }
  const markup = MARKUP.test(name);
  const tags = tagsOf(t, name);
  const imports = importsOf(t);
  const head = markup ? headEnd(t, tags, name) : -1;
  const starts = [];
  const sets = [];
  const r = { starts, sets, calls, named: -1, loose: -1, tags, imports, head };
  if (!/genclass/i.test(t)) return r;
  const add = (kind, at, opts, more) => sets.push({ kind, at, opts, ...more });
  // each match is looked at in full, so only so many: a file with more was not written by hand
  const each = (re) => {
    const list = [...t.matchAll(re)];
    if (list.length > 50) add("code", list[50].index, UNREAD);
    return list.slice(0, 50);
  };
  /** What is understood below, as [from, to]: the rest of the text is searched for other ways to start GenClass. */
  const known = [];

  // the scripts of a markup file; the whole text of any other
  const units = markup ? tags.filter((g) => isScript(g) && g.body > g.end && !/json|importmap|rules/i.test(g.attrs.type ?? "")) : [{ end: 0, body: t.length }];
  const unitOf = (at) => units.find((u) => at >= u.end && at < u.body);
  for (const g of tags) if (/^link$/i.test(g.name) || (g.body > g.end && !units.includes(g))) known.push([g.at, g.body]);
  for (const i of imports) {
    const u = unitOf(i.at);
    const mode = AUTO.exec(i.spec);
    if (i.type || mode || /\bGenClass\b/.test(i.clause)) known.push([i.at, i.end]);
    // (Astro bundles a <script> as a module unless it is inline)
    if (mode && u && !i.type && !starts.some((s) => unitOf(s.at) === u)) starts.push({ kind: "auto", at: i.at, mode: mode[1] ?? null, deferred: !!u.attrs && (deferred(u) || (/\.astro$/i.test(name) && !("is:inline" in u.attrs))) });
  }
  for (const g of tags) {
    const a = g.attrs;
    if (/^meta$/i.test(g.name) && a.name?.toLowerCase() === "genclass") {
      add("meta", g.at, g.plain ? fromMeta(a.content) : UNREAD, { sure: g.at < head });
      known.push([g.at, g.end]);
    } else if (isScript(g) && TAG_SRC.test(a.src ?? "")) {
      const manual = a["data-manual"] !== undefined && a["data-manual"] !== "false";
      starts.push({ kind: "tag", at: g.at, src: a.src, host: hostOf(a.src), version: /@genclass\/runtime@([^/"'\s]+)/.exec(a.src)?.[1] ?? null, npm: /@genclass\/runtime/.test(a.src), manual, deferred: deferred(g) });
      add("tag", g.at, g.plain ? fromPairs(Object.entries(a).filter(([k]) => k.startsWith("data-")).map(([k, v]) => [k.slice(5), v])) : UNREAD, { sure: g.at < head, deferred: deferred(g) });
      known.push([g.at, g.end]);
    }
  }
  // a framework writes the tag: { name: "genclass", content: "..." }, or Next's other: { genclass: "..." }
  const nuxt = /["']@genclass\/nuxt["']\s{0,99}(,\s{0,99}(?=\{))?/.exec(t);
  for (const m of each(/\bname["']?\s{0,99}:\s{0,99}["'`]genclass["'`]|(?<=[{,\s])(["']?)genclass\1\s{0,99}:\s{0,99}(?=[^\s{])/g)) {
    if (!unitOf(m.index) && PAGE.test(name)) continue;
    const from = t.lastIndexOf("{", m.index);
    if (/^name/.test(m[0])) add("meta", m.index, fromMeta(from < 0 || from < m.index - 2000 ? null : pick(objectAt(t, from)[0], "content")));
    else if (!nuxt) add("meta", m.index, fromMeta(valueAt(t, m.index + m[0].length)[0]));
    known.push([m.index, m.index + m[0].length]);
  }

  // window.GENCLASS_CONFIG = {...}; every other use of the name may change it
  const taken = [];
  for (const m of each(SET)) {
    const [v, end] = valueAt(t, m.index + m[0].length);
    taken.push([m.index, end]);
    const unit = unitOf(m.index);
    const ok = !!unit && isObject(v) && certain(t, unit.end, m.index);
    // the /auto import of the same module runs first, whatever line it is on: the options come too late to be read
    const late = ok && starts.some((s) => s.kind === "auto" && unitOf(s.at) === unit);
    // (a file that imports others waits for them, and GenClass's own file may not)
    const sure = ok && (markup ? m.index < head && runs(unit) : imports.every((i) => i.type));
    add("config", m.index, ok ? v : UNREAD, { whole: true, sure, deferred: markup && !!unit && deferred(unit), ...(late ? { late } : {}) });
  }
  for (const m of each(/\bGENCLASS_CONFIG\b(?!\s{0,99}\?\s{0,99}:)(?:\s{0,99}!)?(?:\s{0,99}\.\s{0,99}([A-Za-z_$][\w$]*))?/g)) {
    if (!taken.some(([a, b]) => m.index >= a && m.index < b)) add("config", m.index, m[1] ? { [m[1]]: UNREAD } : UNREAD);
  }

  // the Nuxt module and the Astro integration take the mode, the key and telemetry, nothing else
  const integration = (at, i) => {
    const v = i === null ? {} : valueAt(t, i)[0];
    const read = isObject(v);
    const opts = Object.create(null);
    for (const k of ["mode", "token", "telemetry"]) if (!read || k in v || v[REST]) opts[k] = read && k in v ? v[k] : UNREAD;
    starts.push({ kind: "module", at });
    add("module", at, opts, { whole: true });
  };
  if (nuxt) {
    const keys = each(/\bgenclass["']?\s{0,99}:\s{0,99}/g).map((m) => m.index + m[0].length);
    // two of them, or Nuxt's $development and $production: which one the live site gets is not read
    if (nuxt[1]) keys.unshift(nuxt.index + nuxt[0].length);
    integration(nuxt.index, !keys.length ? null : keys.length > 1 || /\$(?:development|production|env)\b/.test(t) ? nuxt.index : keys[0]);
  }
  const astro = imports.find((i) => i.spec === "@genclass/astro" && /^\s+[\w$]+\s*$/.test(i.clause));
  if (astro) for (const m of each(new RegExp(`(?<![\\w$.])${escaped(astro.clause.trim())}\\s{0,99}\\(\\s{0,99}(\\))?`, "g"))) integration(m.index, m[1] ? null : m.index + m[0].length);

  // (`npm`: from the package. Without any import it is the script tag's global, whose init() takes the page's options too)
  const npm = /["']@genclass\/runtime["']/.test(t);
  const page = !npm && !imports.some((i) => /\bGenClass\b/.test(i.clause));
  const names = namesOf(t, imports);
  for (const m of each(initCalls(t, npm ? `${names}|default` : names))) {
    const v = m[1] ? Object.create(null) : valueAt(t, m.index + m[0].length)[0];
    starts.push({ kind: "init", at: m.index, options: !m[1], npm, page });
    add("init", m.index, isObject(v) ? v : UNREAD, { whole: true });
    known.push([m.index, m.index + m[0].length]);
  }

  // started some other way: createRuntime(...), init passed on, an import() of /auto, a script made in code
  let rest = "";
  for (const [a, b] of known.sort((x, y) => x[0] - y[0])) if (b > rest.length) rest += t.slice(rest.length, Math.max(a, rest.length)) + blank(t.slice(Math.max(a, rest.length), b));
  rest += t.slice(rest.length);
  const has = (kind) => starts.some((s) => s.kind === kind);
  const auto = /["'`]@genclass\/runtime\/auto(?:\/\w+)?["'`](?!\s{0,99}:)/.exec(rest);
  const passed = /\b(?:createRuntime|RuntimeImpl)\s{0,99}\(|(?<!\bif\s{0,9})[(,]\s{0,99}(?:window\s{0,9}\.\s{0,9})?GenClass\s{0,9}[?!]?\s{0,9}\.\s{0,9}init\s{0,99}[,)]|\bGenClass\s{0,9}[?!]?\s{0,9}\.\s{0,9}init\s{0,9}\.\s{0,9}(?:call|apply|bind)\b/.exec(rest) ?? (has("init") ? null : /\bGenClass\s{0,9}[?!]?\s{0,9}(?:\.\s{0,9}init\b|\[)|\binit\b[^{}]{0,300}\}\s{0,99}=[^=;\n]{0,300}\bGenClass\b/.exec(rest));
  const script = /["'`][^"'`\s]{0,300}genclass[^/"'`\s]{0,99}\.global(?:\.min)?\.js/.exec(rest);
  const other = auto ?? passed ?? script;
  if (other) {
    starts.push({ kind: "code", at: other.index, npm: !!auto || (npm && !!passed), ...(other === script ? { script: true } : {}) });
    add("code", other.index, UNREAD);
  }
  // options given to a tag or a meta tag by code
  for (const u of units) {
    const m = /["'`]genclass[_-]?["'`](?!\s{0,99}:)|["'`]data-(?:watch|analytics|telemetry|token|sinks?)["'`]|\bdataset\s{0,9}(?:\[|\.\s{0,9}(?:watch|analytics|telemetry|token|sinks?)\b)/i.exec(rest.slice(u.end, u.body));
    if (m) add("code", u.end + m.index, UNREAD);
  }
  r.named = t.replace(/\b(?:import|export)\s{1,99}type\b[^;"'\n]{0,500}["'][^"'\n]{0,500}["']/g, blank).search(/["'`][^"'`\s]{0,300}@genclass\/(?:runtime|nuxt|astro)\b|\bGenClass\s{0,9}[?!]?\s{0,9}(?:\.\s{0,9}[a-z]|\[)/);
  // GenClass from an address, by an import() whose init is not seen, handed on or exported
  const handed = new RegExp(`["'\`](?:https?:)?//[^"'\`\\s]{0,300}@genclass/runtime|\\bexport\\b[^;"'\`=()]{0,500}\\bfrom\\s{0,99}["']@genclass/runtime["']|(?:[(,:[]|=\\{|\\bdefault\\s|\\.[\\w$]{1,99}\\s{0,9}=|\\bexport\\s{0,9}\\{[^{}]{0,300})\\s{0,99}(?:${names})\\s{0,99}[,);\\]}\\n]`).exec(rest);
  r.loose = handed?.index ?? (has("init") ? -1 : rest.search(/\b(?:import|require)\s{0,99}\(\s{0,99}["'`]@genclass\/runtime["'`]/));
  return r;
}

// ------------------------------------------------------------------------------------------------ the project

const posix = (p) => p.split(sep).join("/");
/** A file or an import without what an import may leave out: its extension, /index. */
export const bare = (p) => posix(p).replace(/\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?)$/i, "").replace(/\/index$/, "");

/** Whether `spec`, as the file `from` writes it, leads to `file` ("./x", "/src/x.js", "@/x"). */
export function leads(spec, from, file) {
  const p = spec.replace(/[?#].*/, "");
  if (!/[./]/.test(p) || elsewhere(p)) return false; // a word, or another site
  if (p.startsWith(".") || (PAGE.test(from) && /^\w/.test(p))) return bare(resolve(dirname(from), p)) === bare(file);
  const end = `/${bare(p.replace(/^(?:[@~$#][\w-]*)?\//, ""))}`;
  if (!bare(file).endsWith(end)) return false;
  // an address on the page's own site: from the top of a folder that holds the page, or from one that is served as it is
  return !PAGE.test(from) || !p.startsWith("/") || posix(from).startsWith(`${bare(file).slice(0, -end.length).replace(/\/(?:public|static)$/, "")}/`);
}

/** The one page of an app whose framework puts the app's scripts in it. */
export const DOCUMENT = { sveltekit: "src/app.html", angular: "src/index.html", cra: "public/index.html", vite: "index.html" };
/** Build settings that can put GenClass and its options in two files, GenClass's first (TELEMETRY.md, "Opting out"). */
const CHUNKS = /\b(?:manualChunks|advancedChunks|codeSplitting|splitVendorChunk\w{0,20})\b|\bchunk-?split/i;
const BUILD_FILE = /(?:^|\/)(?:vite|rollup|rolldown|astro|nuxt|svelte)[\w.-]{0,40}\.[cm]?[jt]s$/;

const WHY = {
  without: "GenClass may start here without it.",
  late: "GenClass starts before this is set.",
  chunks: 'This build setting can start GenClass before its options. Options in <meta name="genclass"> in the <head> of the page work in every build.',
  dropped: '"sideEffects" in package.json can leave this file out of your live site.',
  loose: "GenClass may start here in a way that is not read.",
};

/**
 * GenClass's setup in the files of a project (`st`: the runtime CLI's inspectProject) and in `more` files outside it:
 * `files` (that hold GenClass), `starts` and `sets` with `file`, `rel` and `line`, `opts` (each option's value; absent
 * when nothing sets it, or UNREAD), `notRead` [{ option, at: "file:line", why? }], `calls` (where the app may start
 * analytics or Live Watch itself), `named` (where a file names GenClass with no start that is read here, or null) and
 * `blind` [{ at, why }]: what may start GenClass or set its options and is not read (given: shared.mjs finds them);
 * `scripts`: those a page with GenClass loads that are not in these files.
 * `outside(spec, file)`: whether an import leads to code that is not read. `late` on a set: GenClass starts without it.
 * true: set in the file that imports GenClass; "file": that file imports it after GenClass; "": no file here imports it.
 */
export function readOptions(st, more = [], { blind = [], outside = () => false } = {}) {
  const starts = [];
  const sets = [];
  const calls = {};
  const files = new Map();
  const list = [...new Set([...(st.files ?? []), ...more])];
  blind = [...blind];
  let key = null;
  let named = null;
  let imported = false;
  let after = null;
  let chunks = null;
  for (const file of list) {
    const rel = posix(relative(st.cwd, file));
    const text = readText(file);
    if (text === null) blind.push({ at: rel, why: "It is not read: it cannot be opened." });
    if (!text) continue;
    const line = (at) => text.slice(0, at).split("\n").length;
    const split = text.search(CHUNKS);
    if (split >= 0) chunks ??= `${rel}:${line(split)}`;
    else if (BUILD_FILE.test(rel) && importsOf(text).some((i) => i.spec.startsWith("..") && outside(i.spec, file))) chunks ??= rel;
    const ours = /genclass/i.test(text);
    // a page counts without the word (it may load what starts GenClass), and so does code that starts something
    if (!ours && !PAGE.test(rel) && !(/\b(?:analytics|watch)\b/.test(text) && /\bstart\b/.test(text))) continue;
    const why = leftOut(rel, text);
    if (why !== null) {
      const m = why ? mentions(text) : {};
      if (m.sets) blind.push({ at: rel, why: `It is not read: ${why}.` });
      for (const k of ["analytics", "watch"]) if (m[k]) calls[k] ??= rel;
      continue;
    }
    const r = readFileText(text, rel);
    for (const [k, at] of Object.entries(r.calls)) calls[k] ??= `${rel}:${line(at)}`;
    files.set(file, r);
    if (!ours) continue;
    const code = withoutComments(text, rel);
    imported ||= /["'][^"'\n]{0,300}\bgenclass\.config(?:\.[cm]?[jt]s)?["']/.test(code);
    if (!MARKUP.test(rel) && optionsAfter(text)) after ??= rel;
    if (r.named >= 0) named ??= `${rel}:${line(r.named)}`;
    if (r.loose >= 0) blind.push({ at: `${rel}:${line(r.loose)}`, why: WHY.loose });
    const seen = code.search(/\bgc_[A-Za-z0-9]{22}\b/);
    if (seen >= 0) key ??= `${rel}:${line(seen)}`;
    for (const s of r.starts) starts.push({ ...s, file, rel, line: line(s.at) });
    for (const s of r.sets) sets.push({ ...s, file, rel, line: line(s.at) });
    // what is imported above GenClass may set its options
    for (const s of r.starts) if (s.kind === "auto") for (const i of r.imports) if (i.at < s.at && !i.type && outside(i.spec, file)) blind.push({ at: `${rel}:${line(i.at)}`, why: `${i.spec} is not read.` });
  }
  if (after || !imported) for (const s of sets) if (s.kind === "config" && /(?:^|\/)genclass\.config\.[cm]?[jt]s$/.test(s.rel)) s.late ??= after ?? "";
  // the scripts a page with GenClass loads from its own site, and that are not here: one that runs before GenClass may set its options
  const page = DOCUMENT[st.project?.framework];
  const scripts = [];
  for (const [file, p] of files) {
    if (!PAGE.test(file)) continue;
    const rel = posix(relative(st.cwd, file));
    const srcs = p.tags.filter((g) => isScript(g) && g.attrs.src);
    const own = starts.find((s) => s.file === file);
    if (!own && rel !== page && !srcs.some((g) => starts.some((s) => leads(g.attrs.src, file, s.file)))) continue;
    for (const g of srcs) {
      const src = g.attrs.src.replace(/^%[\w.]+%/, "");
      if (elsewhere(src) || TAG_SRC.test(src) || list.some((f) => leads(src, file, f))) continue;
      scripts.push(src);
      if (!own || g.at < own.at || own.deferred) blind.push({ at: `${rel}:${readText(file).slice(0, g.at).split("\n").length}`, why: `${src} is not read.` });
    }
  }
  const { opts, notRead } = merge(starts, sets, { files, list, blind, chunks, cwd: st.cwd, page });
  // a key that is written somewhere, in no place read above
  if (starts.length && key && opts.token === undefined) {
    opts.token = UNREAD;
    notRead.push({ option: "token", at: key });
  }
  return { files: [...new Set([...starts, ...sets].map((s) => s.rel))], starts, sets, calls, opts, notRead, named, blind, scripts };
}

/** What a set says of an option: its value, UNREAD, or undefined when it leaves the option out. */
function valueIn(s, k) {
  const v = s.opts === UNREAD ? UNREAD : k in s.opts ? s.opts[k] : s.opts[REST] ? UNREAD : undefined;
  if (k !== "token" || typeof v !== "string") return v;
  // the runtime trims it; text that is no key is a place the build or the server fills in ("__GENCLASS_KEY__")
  return !v.trim() ? undefined : /^gc_\w*$/.test(v.trim()) ? v.trim() : UNREAD;
}

/** A value as text, to compare two: what is not read inside it counts. */
const written = (v) => JSON.stringify(v, (_, x) => (x === UNREAD ? "(not read)" : isObject(x) && x[REST] ? { ...x, "(rest)": true } : x));

/**
 * One value per option, from every place that sets it and every place that starts GenClass. GenClass that starts by
 * itself comes before a GenClass.init(...), whose options are then ignored on that page.
 */
function merge(starts, sets, { files, list, blind, chunks, cwd, page }) {
  const opts = {};
  const notRead = [];
  const itself = starts.some((s) => s.kind === "auto" || s.kind === "module" || (s.kind === "tag" && !s.manual));
  // the package's own GenClass.init() reads no page options (a meta tag, window.GENCLASS_CONFIG)
  if (starts.length && starts.every((s) => s.kind === "init" && !s.page)) sets = sets.filter((s) => s.kind === "init");
  // window.GenClass.init() takes the options of a script tag, and no tag is in these files: it may set any
  const unseen = itself || starts.some((s) => s.kind === "tag" || s.script) ? [] : starts.filter((s) => s.kind === "init" && s.page);
  const configs = new Set(sets.filter((s) => s.kind === "config" && !MARKUP.test(s.rel)).map((s) => s.file));
  // (the package.json that counts is the one nearest to the file, which may be outside the app's folder)
  const dropped = (s) => !!keepChange(s.file, resolve(cwd, /^(?:\.\.[\\/])*/.exec(relative(cwd, s.file))[0] || "."));
  /** Whether an import or an address leads to this file, and to no other one here. */
  const to = (spec, from, file) => leads(spec, from, file) && !list.some((f) => f !== file && leads(spec, from, f));

  /** Every page the start may run on, with where its script stands there; null when that is not certain. */
  const spots = (start) => {
    if (/\.(?:html?|astro)$/i.test(start.file)) return [[start.file, start]];
    // a page without a script loads nothing, unless the build puts the scripts in it (Angular's may have another name)
    const main = (f) => posix(relative(cwd, f)) === page || (page === DOCUMENT.angular && /^src\/[^/]+$/.test(posix(relative(cwd, f))));
    const found = [...files].filter(([f, p]) => PAGE.test(f) && (main(f) || p.tags.some(isScript)));
    const spot = ([f, p]) => {
      const loads = (g) => leads(g.attrs.src ?? "", f, start.file) || p.imports.some((i) => i.at >= g.end && i.at < g.body && leads(i.spec, f, start.file));
      // no script here is known to load it: then it may be in the first one that is not read
      const g = p.tags.find((x) => isScript(x) && loads(x)) ?? p.tags.find((x) => isScript(x) && x.attrs.src && !deferred(x) && !list.some((y) => leads(x.attrs.src, f, y)));
      return g ? { at: g.at, deferred: deferred(g), known: loads(g) } : { at: -1, deferred: true };
    };
    const all = found.map((x) => [x[0], spot(x)]);
    return all.some(([f, x]) => x.known || main(f)) ? all : null;
  };
  const before = (x, spot) => (x.deferred ? spot.deferred && x.at < spot.at : x.at < spot.at || spot.deferred);
  /** Whether a page has set `s` before the script at `spot` runs: in its own head, or in a file its head loads. */
  const onPage = (s, [f, spot]) => {
    const p = files.get(f);
    if (s.file === f) return before(s, spot);
    const g = p.tags.find((x) => isScript(x) && to(x.attrs.src ?? "", f, s.file));
    return !!g && runs(g) && g.at < p.head && before({ at: g.at, deferred: deferred(g) }, spot);
  };
  /** Whether the start certainly has one of `found` when it runs. */
  const gets = (start, found) => {
    if (found.some((s) => s.file === start.file && s.at === start.at)) return start.kind !== "module" || !chunks;
    if (start.kind === "code" || start.kind === "module") return false;
    if (start.kind === "init" && !start.page) return false;
    const sure = found.filter((s) => s.sure && (s.kind === "meta" || s.kind === "config" || (s.kind === "tag" && start.kind === "init")));
    const { imports, tags } = files.get(start.file);
    const script = (at) => tags.find((g) => at >= g.end && at < g.body);
    const above = (s) => imports.some((i) => i.bare && i.at < start.at && script(i.at) === script(start.at) && to(i.spec, start.file, s.file));
    if (start.kind === "auto" && configs.size === 1 && !chunks && sure.some((s) => configs.has(s.file) && above(s) && !dropped(s))) return true;
    const pages = sure.length ? spots(start) : null;
    return !!pages && pages.every((spot) => sure.some((s) => onPage(s, spot)));
  };

  for (const k of KEYS) {
    const unread = (at, why) => {
      opts[k] = UNREAD;
      if (!notRead.some((n) => n.option === k && n.at === at)) notRead.push({ option: k, at, ...(why ? { why } : {}) });
    };
    const at = (s) => `${s.rel}:${s.line}`;
    const found = sets.filter((s) => valueIn(s, k) !== undefined);
    const lone = unseen.filter((s) => !found.some((f) => f.file === s.file && f.at === s.at));
    if (lone.length) unread(at(lone[0]));
    else if (found.length) {
      const late = (s) => s.late !== undefined || (s.kind === "init" && itself);
      const value = (s) => (late(s) ? UNREAD : valueIn(s, k));
      const v = value(found[0]);
      const code = found.filter((s) => value(s) === UNREAD);
      const differ = found.some((s) => written(value(s)) !== written(v));
      // left out where GenClass starts too, or where its options are written a second time
      const without = v === DEFAULTS[k] || code.length ? [] : [
        ...(itself && !LIMITS.includes(k) ? [] : starts.filter((s) => !s.manual && !gets(s, found))),
        ...sets.filter((s) => s.whole && !(s.kind === "init" && itself) && !found.includes(s) && found.some((f) => f.kind === s.kind)),
      ];
      opts[k] = v;
      for (const s of code) unread(at(s), late(s) ? WHY.late : null);
      if (!code.length && differ) for (const s of found) unread(at(s));
      if (without.length) {
        const file = found.find((s) => configs.has(s.file) || s.kind === "module");
        if (file && chunks) unread(chunks, WHY.chunks);
        else if (file && dropped(file)) unread(at(file), WHY.dropped);
        else for (const s of [...found, ...without]) unread(at(s), without.includes(s) ? WHY.without : null);
      }
    }
    // what is not read may turn more on, or give it a key: only what is on here stays as it is
    const on = k === "enabled" || k === "telemetry" ? !(k in opts) || opts[k] === true : k in opts && opts[k] !== DEFAULTS[k] && !LIMITS.includes(k);
    if (starts.length && !on) for (const b of blind.slice(0, 5)) unread(b.at, b.why);
  }
  return { opts, notRead };
}
