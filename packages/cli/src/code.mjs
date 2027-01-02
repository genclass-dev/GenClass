// Where in this folder's code the thing a visitor met most likely is: the file and line behind a page's address, a
// button's words, an element's id or a request. The live site says `"Place order" on /checkout`; the person (or their
// coding agent) needs `src/components/pay-form.tsx:88`. Used by `genclass brief` (brief.mjs).
//
// Invariants:
// - Read only, on this machine: the files git lists in the folder (without git, a plain walk), source files only,
//   never .env files, keys, tests, built output or dependencies. Nothing read here is sent anywhere.
// - It says "most likely", never more: a place is given only when the text, the id or the address really is on that
//   line, or the framework's own rule names the file. Words that are everywhere ("Save") count only in a file the page
//   uses. Nothing found is an empty list, never a guess.
// - No parser and no framework is loaded: regular expressions over text, with limits on files and bytes.
// - Pure once the files are read: the same folder and the same evidence give the same places.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";

const SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|html?|php|erb|ejs|hbs|liquid|twig|njk|py|rb|mdx)$/i;
const WORDS_FILE = /(?:^|\/)(?:locales?|i18n|lang|langs|messages|translations)\/.*\.json$/i;
const SKIP_DIR = /(?:^|\/)(?:node_modules|bower_components|dist|build|out|coverage|vendor|venv|__pycache__|tests?|__tests__|__mocks__|spec|e2e|cypress|fixtures|stories|migrations|\.[^/]+)\//i;
const SKIP_FILE = /(?:\.(?:test|spec|stories|min|bundle|d)\.[a-z]+|(?:^|\/)[\w.-]*\.config\.[cm]?[jt]s|(?:^|\/)\.[^/]+)$/i;
const MAX_FILES = 12_000;
const MAX_FILE = 1_500_000;
const MAX_ALL = 80_000_000;

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The folder's files as git sees them (tracked, and new ones it does not ignore), else a walk. Paths with "/". */
function listed(cwd) {
  try {
    const r = spawnSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], { cwd, encoding: "utf8", timeout: 8000, maxBuffer: 64_000_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    if (r.status === 0 && r.stdout) return [...new Set(r.stdout.split("\0").filter(Boolean))];
  } catch {
    /* no git: walk */
  }
  const out = [];
  const walk = (dir, depth) => {
    if (depth > 12 || out.length > MAX_FILES * 4) return;
    let names;
    try {
      names = readdirSync(join(cwd, dir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of names) {
      const p = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!SKIP_DIR.test(`${p}/`)) walk(p, depth + 1);
      } else if (e.isFile()) out.push(p);
    }
  };
  walk("", 0);
  return out;
}

/** Every source file of a folder: { files: Map(path -> text), words: Map(path -> text), alias: [[prefix, folder]] }. */
export function readCode(cwd) {
  const files = new Map();
  const words = new Map();
  let bytes = 0;
  for (const p of listed(cwd)) {
    const isWords = WORDS_FILE.test(p);
    if ((!SOURCE.test(p) && !isWords) || SKIP_DIR.test(p) || SKIP_FILE.test(p)) continue;
    if (files.size >= MAX_FILES || bytes > MAX_ALL) break;
    try {
      const st = statSync(join(cwd, p));
      if (!st.isFile() || st.size > MAX_FILE) continue;
      bytes += st.size;
      (isWords ? words : files).set(p, readFileSync(join(cwd, p), "utf8"));
    } catch {
      /* gone, or not ours to read */
    }
  }
  return { cwd, files, words, alias: aliases(cwd), graph: new Map() };
}

/** The import prefixes tsconfig.json or jsconfig.json names ("@/*" -> "src/*"), then the usual ones. */
function aliases(cwd) {
  const list = [];
  for (const f of ["tsconfig.json", "jsconfig.json", "tsconfig.app.json"]) {
    try {
      const t = readFileSync(join(cwd, f), "utf8");
      for (const m of t.matchAll(/"([^"*\s]+)\*"\s*:\s*\[\s*"([^"*]*)\*"/g)) list.push([m[1], m[2].replace(/^\.\//, "")]);
    } catch {
      /* none */
    }
  }
  return [...list, ["@/", "src/"], ["@/", ""], ["~/", "src/"], ["~/", "app/"], ["~/", ""], ["$lib/", "src/lib/"]];
}

const lineAt = (text, i) => {
  let n = 1;
  for (let k = text.indexOf("\n"); k >= 0 && k < i; k = text.indexOf("\n", k + 1)) n++;
  return n;
};
const lineText = (text, i) => {
  const a = text.lastIndexOf("\n", i - 1) + 1;
  const b = text.indexOf("\n", i);
  return text.slice(a, b < 0 ? undefined : b).trim();
};
/** Whether `i` is where no visitor sees it: a comment, or a page's meta tags. */
const unseen = (text, i) => /^(?:\/\/|\*|\/\*|\{\/\*|<!--|#\s|<meta\b|<title\b|<link\b)/.test(lineText(text, i)) || text.lastIndexOf("/*", i) > text.lastIndexOf("*/", i) || text.lastIndexOf("<!--", i) > text.lastIndexOf("-->", i);
/** The first match of `re` in `text` that is on the page, or null. */
const seen1 = (re, text) => {
  const g = new RegExp(re.source, "g");
  for (let m = g.exec(text), n = 0; m && n < 50; m = g.exec(text), n++) {
    if (!unseen(text, m.index + (m[1]?.length ?? 0))) return m;
    if (!m[0]) g.lastIndex++;
  }
  return null;
};
/** Whether a file is the built copy of another one here: `public/pricing.html` of `src/pages/pricing.html`. */
const builtOf = (code, p) => {
  const m = /^((?:.*\/)?)(?:public|static|site|docs|www)\/(.+)$/.exec(p);
  return !!m && ["src/", "src/pages/", "pages/", "app/", "content/", "templates/"].some((d) => code.files.has(`${m[1]}${d}${m[2]}`));
};
/** A place: its file, its line, and that line cut around what was found. */
const place = (code, file, i, extra = {}) => {
  const text = code.files.get(file) ?? code.words.get(file) ?? "";
  const line = lineText(text, i);
  const at = Math.max(0, i - (text.lastIndexOf("\n", i - 1) + 1) - (text.slice(text.lastIndexOf("\n", i - 1) + 1).length - text.slice(text.lastIndexOf("\n", i - 1) + 1).trimStart().length));
  const from = line.length > 120 && at > 60 ? at - 40 : 0;
  return { file, line: lineAt(text, i), text: `${from ? "…" : ""}${line.slice(from, from + 120)}${line.length > from + 120 ? "…" : ""}`, ...extra };
};

// ------------------------------------------------------------------------------------------------ pages

const parts = (route) => String(route).split(/[?#]/)[0].split("/").filter(Boolean);
const wild = (s) => s.startsWith(":") || s === "*";

/** The address a file answers by its framework's own rule, as parts ("*" one of anything, "**" the rest), or null. */
export function fileRoute(p) {
  let m;
  let list;
  if ((m = /(?:^|\/)app\/(?:(.*)\/)?page\.(?:[jt]sx?|mdx)$/.exec(p))) list = (m[1] ?? "").split("/");
  else if ((m = /(?:^|\/)routes\/(?:(.*)\/)?\+page\.svelte$/.exec(p))) list = (m[1] ?? "").split("/");
  else if ((m = /(?:^|\/)app\/routes\/(.+?)(?:\/(?:route|index))?\.[jt]sx?$/.exec(p))) list = m[1].split(/[./]/).filter((s) => s !== "_index");
  else if ((m = /(?:^|\/)src\/routes\/(.+?)\.[jt]sx$/.exec(p))) list = m[1].split(/[./]/);
  else if ((m = /(?:^|\/)pages\/(.+)\.(?:[jt]sx?|vue|astro|mdx|html?|php)$/.exec(p))) {
    if (/^(?:api\/|_app$|_document$|_error$)/.test(m[1])) return null;
    list = m[1].split("/");
  } else if ((m = /^(?:(?:public|site|static|www|web|src|client|app|frontend)\/)*(.+)\.(?:html?|php)$/.exec(p))) list = m[1].split("/");
  else return null;
  if (["index", "home"].includes(list.at(-1))) list = list.slice(0, -1);
  return list
    .filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@"))
    .map((s) => (/^\[\[?\.\.\./.test(s) || s === "$" ? "**" : /^\[|^\$|^_(?=[a-z])/.test(s) ? "*" : s.replace(/_$/, "")));
}

/** How well a file's address fits a page's: 0 is not at all. A literal part must be the same; a variable one may be anything. */
export function routeScore(have, want) {
  let s = 1;
  for (let i = 0; i < Math.max(have.length, want.length); i++) {
    if (have[i] === "**") return s + 0.5;
    if (have[i] === undefined || want[i] === undefined) return 0;
    if (have[i] === "*") s += wild(want[i]) ? 3 : 1;
    else if (wild(want[i]) || have[i].toLowerCase() !== want[i].toLowerCase()) return 0;
    else s += 3;
  }
  return s;
}

/** An address as it is written in code: a variable part in any of the usual spellings. */
const inCode = (route) => parts(route).map((s) => (wild(s) ? String.raw`(?::\w+\??|\$\{[^}]*\}|\[\w+\]|\{\w+\}|<[^>\s]+>|\*|\(\[\^/\]\+\)|["'${"`"}]\s*\+\s*[\w.()]+\s*\+\s*["'${"`"}])` : esc(s))).join("/");

/** The files that make the page at `route`: by the framework's rule, else where a router names the address. */
export function pageFiles(code, route) {
  const want = parts(route);
  let best = 0;
  let list = [];
  for (const p of code.files.keys()) {
    const have = fileRoute(p);
    const s = have ? routeScore(have, want) : 0;
    if (s > best) [best, list] = [s, [p]];
    else if (s && s === best) list.push(p);
  }
  // a page a rule names in several folders is a repository of several sites: that names none of them
  if (list.length > 1) list = list.filter((p) => !builtOf(code, p));
  // an app with no pages folder and no router: the one component it starts from
  if (!list.length && !want.length) list = [...code.files.keys()].filter((p) => /^(?:src\/|app\/)?app\.(?:vue|svelte|[jt]sx)$/i.test(p));
  if (list.length) return list.length > 3 ? [] : list.map((p) => ({ file: p, line: 1, text: "" }));
  if (!want.length) return routed(code, "");
  // the address as it is; else with its last part a variable one: "/rooms/blue-room" is written `/rooms/:slug`
  for (const last of want.length > 1 && !wild(want.at(-1)) ? [want.at(-1), ":x"] : [want.at(-1)]) {
    const found = routed(code, inCode([...want.slice(0, -1), last].join("/")));
    if (found.length) return found;
  }
  return [];
}
/** The pages a router or a server names at an address, given as a pattern. */
function routed(code, address) {
  const list = [];
  // the start page is written "/"; an empty text is anything
  const lit = address ? `/?${address}/?` : "/";
  const re = new RegExp(String.raw`(?:path|route)\s*[:=]\s*\{?\s*["'${"`"}]${lit}["'${"`"}]`, "g");
  for (const [p, text] of code.files) {
    re.lastIndex = 0;
    const m = re.exec(text);
    if (!m) continue;
    // the component the router names there: `element={<Checkout`, `component: Checkout`, `import("./Checkout.vue")`
    const after = text.slice(m.index, m.index + 300);
    const lazy = /import\(\s*["']([^"']+)["']/.exec(after);
    const name = /(?:element|component|Component)\s*[:=]\s*\{?\s*<?\s*([A-Z]\w*)/.exec(after)?.[1];
    const from = lazy?.[1] ?? (name ? new RegExp(String.raw`(?:import\s+(?:\{[^}]*\b${name}\b[^}]*\}|${name})\s+from\s+|const\s+${name}\s*=[^;]*?import\(\s*)["']([^"']+)["']`).exec(text)?.[1] : null);
    const file = from ? resolveImport(code, p, from) : null;
    list.push(file ? { file, line: 1, text: "" } : place(code, p, m.index));
  }
  if (list.length) return list.length > 3 ? [] : list;
  // a server that names its pages: `app.get("/pricing"`, `@app.route("/pricing")`, `case "/pricing":`, `pathname === "/pricing"`
  const named = new RegExp(String.raw`(?:\.(?:get|all|use|route|view)\(\s*|@\w+\.(?:route|get)\(\s*|\bpath\(\s*r?|Route::\w+\(\s*|\bcase\s+|(?:pathname|path|url)\s*===?\s*)["'${"`"}]${lit}["'${"`"}]`);
  for (const [p, text] of code.files) {
    const m = seen1(named, text);
    if (m) list.push({ ...place(code, p, m.index), only: /===?\s*["'`]/.test(m[0]) });
  }
  // `path === "/"` may only light up a menu's link: it counts when nothing else names the address
  const sure = list.some((p) => !p.only) ? list.filter((p) => !p.only) : list;
  return sure.length > 3 ? [] : sure.map(({ only, ...p }) => p);
}

// ------------------------------------------------------------------------------------------------ what a page uses

const TRY = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".vue", ".svelte", ".astro", "/index.tsx", "/index.ts", "/index.jsx", "/index.js", "/index.vue"];
function resolveImport(code, from, spec) {
  const bases = spec.startsWith(".") ? [posix.join(posix.dirname(from), spec)] : code.alias.filter(([a]) => spec.startsWith(a)).map(([a, to]) => posix.join(to, spec.slice(a.length)));
  for (const b of bases) for (const base of [b, b.replace(/\.[cm]?js$/, "")]) for (const t of TRY) if (code.files.has(base + t)) return base + t;
  return null;
}
/** A folder whose files a site serves as they are. */
const SERVED = /(?:^|\/)(?:public|static|assets|www|wwwroot)\//;
/** What a file brings in, by the name it has there: Map(name -> file). */
function importNames(code, file) {
  const from = new Map();
  for (const m of (code.files.get(file) ?? "").matchAll(/\bimport\s+([^"';]+?)\s+from\s*["']([^"'\n]+)["']|\b(?:const|let|var)\s+([^=;]+?)\s*=\s*require\(\s*["']([^"'\n]+)["']/g)) {
    const to = resolveImport(code, file, m[2] ?? m[4]);
    if (to) for (const part of (m[1] ?? m[3]).replace(/[{}]/g, ",").split(",")) from.set(part.trim().split(/\s+as\s+|\s*:\s*/).at(-1), to);
  }
  return from;
}
/** Scripts a page made on a server names, by address or by their bare name (`scripts: ["checkout"]`), and its templates. */
function namedIn(code, file) {
  const text = code.files.get(file) ?? "";
  if (!/<script|\bscripts?\b|\brender\s*\(/.test(text)) return [];
  code.served ??= [...code.files.keys()].filter((p) => /\.m?js$/.test(p) && SERVED.test(p));
  const list = code.served.filter((p) => {
    const name = p.split("/").at(-1);
    return new RegExp(String.raw`["'/]${esc(name)}["'?]|["']${esc(name.replace(/\.m?js$/, ""))}["']`).test(text);
  });
  for (const m of text.matchAll(/\brender\w*\s*\(\s*(?:\w+\s*,\s*)?["']([\w./-]+)["']/g))
    for (const p of code.files.keys()) if (/(?:^|\/)(?:views|templates)\//.test(p) && p.replace(/\.\w+$/, "").endsWith(`/${m[1].replace(/\.\w+$/, "")}`)) list.push(p);
  return list;
}
function importsOf(code, file) {
  if (!code.graph.has(file)) {
    const list = new Set();
    for (const m of (code.files.get(file) ?? "").matchAll(/(?:\bfrom|\bimport|\brequire|<script[^>]*\bsrc=)\s*\(?\s*["']([^"'\n]+)["']/g)) {
      // a page's own script: `<script type="module" src="/src/main.jsx">` is from the folder of the page
      const to = resolveImport(code, file, m[0].startsWith("<script") ? `./${m[1].replace(/^\.?\//, "")}` : m[1]);
      if (to) list.add(to);
    }
    for (const to of namedIn(code, file)) list.add(to);
    code.graph.set(file, [...list]);
  }
  return code.graph.get(file);
}
/** The files a page is made of: Map(file -> how many imports away). */
export function usedBy(code, pages, deep = 6) {
  const seen = new Map(pages.map((p) => [p.file, 0]));
  let edge = [...seen.keys()];
  // one file that answers many pages: what this page's own handler names comes first, the rest of that file's far behind
  const far = new Set();
  for (const p of pages) {
    const text = code.files.get(p.file) ?? "";
    if (!p.text || (text.match(/\.(?:get|all)\s*\(\s*["'`]\//g) ?? []).length < 3) continue;
    const from = importNames(code, p.file);
    const args = callAt(text, text.split("\n").slice(0, p.line - 1).join("\n").length, 3000);
    const near = new Set((args.match(/\b[A-Za-z_$][\w$]*/g) ?? []).flatMap((w) => (from.has(w) ? [from.get(w)] : [])));
    if (!near.size) continue;
    for (const to of importsOf(code, p.file)) if (!near.has(to)) far.add(to);
    for (const to of near) far.delete(to);
  }
  for (let d = 1; d <= deep && edge.length; d++) {
    const next = [];
    for (const f of edge) for (const to of importsOf(code, f)) if (!seen.has(to) && !far.has(to)) seen.set(to, d), next.push(to);
    edge = next;
  }
  for (const f of far) if (!seen.has(f)) seen.set(f, deep + 1);
  return seen;
}

/**
 * What a server's handler works with: [{ name, file }], what only it uses before what the whole file uses. `at`: the
 * place of the route (`pages.get("/rooms/:slug", ...)`), or of a file that is one handler.
 */
export function handlerUses(code, at) {
  const text = code.files.get(at.file);
  if (!text) return [];
  const from = importNames(code, at.file);
  const start = text.split("\n").slice(0, at.line - 1).join("\n").length;
  const line = text.slice(start).trimStart().split("\n")[0];
  const body = /\.\s*(?:get|post|put|patch|delete|all|route|use)\s*\(/.test(line) ? callAt(text, start, 4000) : text.replace(/^\s*import\b[^;\n]*(?:;|$)/gm, "");
  const names = [...new Set(body.match(/\b[A-Za-z_$][\w$]*/g) ?? [])].filter((w) => from.has(w));
  const often = (w) => (text.match(new RegExp(String.raw`(?<![\w$])${esc(w)}(?![\w$])`, "g")) ?? []).length;
  return names.map((name) => ({ name, file: from.get(name), n: often(name) })).sort((a, b) => a.n - b.n).map(({ name, file }) => ({ name, file }));
}

// ------------------------------------------------------------------------------------------------ elements

/**
 * The runs of words in an element's text that may stand in the code as they are: without the masked and the changing
 * parts (dots, numbers, prices), and without the last word of a text that was cut.
 */
export function wordRuns(label) {
  const cut = label.length >= 58;
  const runs = label.split(/[•…·→|]+|[$€£]?\d[\d.,:%]*/).map((s) => s.trim().split(/\s+/).filter(Boolean));
  if (cut && runs.length) runs[runs.length - 1] = runs.at(-1).slice(0, -1);
  return runs.filter((r) => r.join(" ").replace(/[^\p{L}]/gu, "").length >= 3);
}
const wordsRe = (list) => list.map((w) => esc(w).replace(/['’]/g, "(?:'|’|&apos;|&#39;|&rsquo;|\\\\')").replace(/&(?![\w#]+;)/g, "(?:&|&amp;)")).join("\\s+");
const EDGE_A = "(?:[>\"'`}\\n]\\s*)";
const EDGE_B = "(?=\\s*(?:[<\"'`{\\n]|$))";

/** Whether a line near `i` is a control: a button, a link, a click handler. */
const nearControl = (text, i) => /<(?:button|a|input|select|label|summary|[A-Z]\w*(?:Button|Link|Btn|Tab|Item))\b|onClick|onPress|@click|on:click|onclick|\bhref=|role=["']button/.test(text.slice(Math.max(0, i - 400), i + 120));

/**
 * The places of an element: by its id or test id, then by its words. `x`: { label, key }; `used`: usedBy() of its page.
 * At most two, the best first.
 */
export function elementPlaces(code, x, used = new Map()) {
  const found = new Map();
  const add = (file, i, score) => {
    const near = used.has(file) ? 6 - Math.min(3, used.get(file)) : 0;
    const s = score + near - (builtOf(code, file) ? 6 : 0);
    if (!found.has(file) || found.get(file).s < s) found.set(file, { file, i, s, near });
  };
  // the element's own id, or the nearest one above it: `div#tp-fw > div:nth(2)`
  const own = /^(?:[a-z][\w-]*#([\w-]+)|\[data-(?:testid|genclass-name)="([^"]+)"\])/i.exec(x.key ?? "");
  const id = own?.[1] ?? own?.[2];
  const exact = id && !(x.key ?? "").includes(" > ");
  if (id) {
    const re = new RegExp(String.raw`\b(?:id|data-testid|data-test-id|data-genclass-name)\s*[=:]\s*\{?\s*\\?["'${"`"}]${esc(id)}\\?["'${"`"}]`);
    for (const [p, text] of code.files) {
      const m = seen1(re, text);
      // an empty element an app is put into (`<div id="root"></div>`): what is in it stands somewhere else
      if (m && (exact || !/^[^<>]*>\s*<\//.test(text.slice(m.index)))) add(p, m.index, exact ? 12 : 7);
    }
  }
  const runs = wordRuns(x.label ?? "");
  const byLength = [...runs].sort((a, b) => b.join(" ").length - a.join(" ").length).slice(0, 3);
  const inWords = (map, on) => {
    for (const run of byLength) {
      for (let n = run.length; n >= Math.min(2, run.length); n--) {
        const some = run.slice(0, n);
        const said = some.join(" ");
        // one short word is everywhere: only where it is the whole of a text or a string
        const re = new RegExp(n > 1 || said.length > 14 ? `(${EDGE_A})?${wordsRe(some)}(${EDGE_B})?` : `(${EDGE_A})${wordsRe(some)}(${EDGE_B})`);
        let hits = 0;
        for (const [p, text] of map) {
          if (!text.includes(some[0].split(/['’&]/)[0])) continue;
          const m = seen1(re, text);
          if (!m) continue;
          hits++;
          on(p, m.index + (m[1]?.length ?? 0), Math.min(6, said.length / 6) + (m[2] !== undefined && m[1] ? 2 : 0) + (n === run.length ? 1 : 0), n);
        }
        if (hits) return hits;
      }
    }
    return 0;
  };
  const files = inWords(code.files, (p, i, s) => add(p, i, s + (nearControl(code.files.get(p), i) ? 2 : 0)));
  // the words are in a translations file: the code has their key
  if (![...found.values()].some((f) => f.near) && code.words.size && x.label) {
    for (const [p, text] of code.words) {
      const key = keyOf(text, x.label);
      if (!key) continue;
      const re = new RegExp(String.raw`["'${"`"}](?:[\w-]+[:.])?(${esc(key)}|${esc(key.split(".").slice(-2).join("."))}|${esc(key.split(".").at(-1))})["'${"`"}]`);
      for (const [f, t] of code.files) {
        const m = re.exec(t);
        // the key in full, however its first part was read: `t("checkout.submit")`, `t("shop:checkout.submit")`
        const full = !!m && m[0].slice(1, -1).replace(/^[\w-]+:/, "") === key;
        if (m && (full || used.has(f))) add(f, m.index, full ? 7 : 4);
      }
      if (found.size) break;
    }
  }
  const all = [...found.values()].sort((a, b) => b.s - a.s || a.file.localeCompare(b.file));
  if (!all.length) return [];
  // words in many files that the page does not use say nothing about which one it was
  const many = files > 4 && !all[0].near && !id;
  const oneWord = runs.length && Math.max(...runs.map((r) => r.length)) === 1;
  if (many || (oneWord && !all[0].near && !id && all.length > 1)) return [];
  return all.filter((f) => f.s >= all[0].s * 0.8).slice(0, 2).map((f) => place(code, f.file, f.i));
}

/** The key of a text in a translations file: "checkout.submit", or null. */
function keyOf(text, label) {
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const stack = [["", json]];
  for (let n = 0; stack.length && n < 50_000; n++) {
    const [at, v] = stack.pop();
    if (typeof v === "string") {
      if (v.trim() === label) return at;
    } else if (v && typeof v === "object") for (const k of Object.keys(v)) stack.push([at ? `${at}.${k}` : k, v[k]]);
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ requests

const API_FILE = [
  /(?:^|\/)app\/(.+)\/route\.[jt]s$/,
  /(?:^|\/)pages\/(api\/.+)\.[jt]s$/,
  /(?:^|\/)routes\/(.+)\/\+server\.[jt]s$/,
  /(?:^|\/)server\/((?:api|routes)\/.+?)(?:\.(?:get|post|put|patch|delete))?\.[jt]s$/,
];
const apiRoute = (p) => {
  for (const re of API_FILE) {
    const m = re.exec(p);
    if (m) return fileRoute(`pages/x/${m[1]}.tsx`)?.slice(1) ?? null;
  }
  return null;
};

/** The text between the "(" at or after `i` and the ")" that closes it, at most `max` characters. */
function callAt(text, i, max = 1200) {
  const a = text.indexOf("(", i);
  if (a < 0) return "";
  let deep = 0;
  for (let k = a; k < Math.min(text.length, a + max); k++) {
    if (text[k] === "(") deep++;
    else if (text[k] === ")" && !--deep) return text.slice(a + 1, k);
  }
  return text.slice(a + 1, a + max);
}
const MADE_ROUTER = /\b(?:const|let|var)\s+(\w+)\s*=\s*(?:await\s+)?(?:new\s+)?(?:\w+\.)?(?:express|Router|Hono|OpenAPIHono|Elysia|fastify|Fastify|Koa|KoaRouter|polka)\s*(?:<[^>]*>)?\(/g;
const GIVEN_ROUTER = /(?:\bfunction\b[^(\n]{0,40}|=\s*(?:async\s*)?|\(\s*(?:async\s*)?)\(\s*(app|router|server|fastify|api)\s*[,):]/g;

/**
 * The addresses a server made of routers answers (Express, Hono, Fastify, Koa): [{ file, i, method, parts }], each with
 * the prefixes its router is mounted under, in whatever file: `app.use("/api/members", members)` and
 * `members.get("/:id/bill")` are "/api/members/:id/bill".
 */
function serverRoutes(code) {
  if (code.routes) return code.routes;
  const own = new Map();
  for (const [file, text] of code.files) {
    if (!/\.[cm]?[jt]s$/.test(file) || !/\.(?:get|post|put|patch|delete|all|use|route|register)\s*\(/.test(text)) continue;
    const names = new Set([...text.matchAll(MADE_ROUTER), ...text.matchAll(GIVEN_ROUTER)].map((m) => m[1]));
    if (names.size) own.set(file, names);
  }
  // who mounts whom: "file name" of a router, or the file alone when it is brought in under another name
  const mounts = new Map();
  const mount = (key, by) => mounts.set(key, [...(mounts.get(key) ?? []), by]);
  const routes = [];
  for (const [file, names] of own) {
    const text = code.files.get(file);
    const from = importNames(code, file);
    for (const m of text.matchAll(/\b(\w+)\s*\.\s*(get|post|put|patch|delete|all|use|route|register)\s*\(/g)) {
      if (!names.has(m[1]) || unseen(text, m.index)) continue;
      const args = callAt(text, m.index);
      const first = /^\s*["'`]([^"'`\n]*)["'`]/.exec(args)?.[1];
      if (["use", "route", "register"].includes(m[2])) {
        const prefix = first ?? /\bprefix\s*:\s*["'`]([^"'`]+)/.exec(args)?.[1] ?? "";
        for (const w of new Set(args.replace(/["'`][^"'`\n]*["'`]/g, "").match(/\b[A-Za-z_$][\w$]*/g) ?? [])) {
          if (from.has(w)) mount(from.get(w), { file, name: m[1], prefix });
          else if (names.has(w) && w !== m[1]) mount(`${file} ${w}`, { file, name: m[1], prefix });
        }
      } else if (first?.startsWith("/") || first === "") routes.push({ file, name: m[1], i: m.index, method: m[2].toUpperCase(), path: first });
    }
  }
  const under = (file, name, deep = 0) => {
    const by = mounts.get(`${file} ${name}`) ?? mounts.get(file) ?? [];
    return !by.length || deep > 3 ? [""] : by.flatMap((b) => (b.file === file && b.name === name ? [] : under(b.file, b.name, deep + 1).map((x) => `${x}/${b.prefix}`))).slice(0, 6);
  };
  code.routes = routes.flatMap((r) => under(r.file, r.name).map((x) => ({ file: r.file, i: r.i, method: r.method, parts: parts(`${x}/${r.path}`).map((w) => (/^:\w+\??$/.test(w) ? "*" : w.startsWith("*") ? "**" : w)) })));
  return code.routes;
}
/** An address without what a wrapper most often puts before it: "/api/v1/orders" is asked for as `api("/orders")`. */
const withoutPrefix = (list) => {
  const k = list.findIndex((w) => !/^(?:api|rest|rpc|backend|v\d+)$/i.test(w));
  return k > 0 ? list.slice(k) : null;
};

/**
 * The two ends of a request: where the page asks (`by: "asks"`; two places when one file asks twice and nothing tells
 * them apart) and where the server answers (`by: "answers"`). `path` as the runtime names it: "/api/orders/:id".
 */
export function requestPlaces(code, method, path, used = new Map()) {
  const want = parts(path);
  if (!want.length) return [];
  const out = [];
  let answers = null;
  let best = 0;
  for (const p of code.files.keys()) {
    const have = apiRoute(p);
    const s = have?.some((x) => !x.startsWith("*")) ? routeScore(have, want) : 0;
    if (s > best) {
      best = s;
      const m = new RegExp(String.raw`\bexport\s+(?:async\s+function|const|function)\s+${esc(method || "GET")}\b`).exec(code.files.get(p));
      answers = place(code, p, m?.index ?? 0, { by: "answers" });
    }
  }
  if (!answers) {
    let top = 0;
    for (const r of serverRoutes(code)) {
      if (r.method !== "ALL" && r.method !== (method || "GET") && !(method === "HEAD" && r.method === "GET")) continue;
      // "*" for everything is a page's fallback, no endpoint
      const s = r.parts.some((w) => !w.startsWith("*")) ? routeScore(r.parts, want) : 0;
      if (s > top) {
        top = s;
        answers = place(code, r.file, r.i, { by: "answers" });
      }
    }
  }
  // a page asked for by address (a link, a framework's own page data): the page is what answers
  if (!answers && !/(?:^|\/)(?:api|graphql|trpc|rpc|v\d+)(?:\/|$)/i.test(path)) {
    const page = pageFiles(code, path)[0];
    if (page) return [{ ...page, by: "answers" }];
  }
  const asks = [];
  const literal = want.length - 1 - [...want].reverse().findIndex(wild);
  // the whole address; else without the prefix a wrapper puts before it, as the first thing a call is given; else, when
  // it is put together from parts, what follows its last variable part
  const short = withoutPrefix(want);
  for (const re of [new RegExp(String.raw`["'${"`"}}]/?${inCode(path)}(?!/["'${"`"}]\s*\+|/\$\{)/?(?=["'${"`"}?#]|\$\{)`, "g"), ...(short ? [new RegExp(String.raw`(?<=\(\s*(?:["'${"`"}][A-Z]+["'${"`"}]\s*,\s*)?)["'${"`"}]/?${inCode(short.join("/"))}(?!/["'${"`"}]\s*\+|/\$\{)/?(?=["'${"`"}?#]|\$\{)`, "g")] : []), ...(want.some(wild) && want.length - literal > 2 ? [new RegExp(String.raw`["'${"`"}}]/${want.slice(literal + 1).map(esc).join("/")}(?=["'${"`"}?#]|\$\{)`, "g")] : [])]) {
    if (asks.length) break;
    for (const [p, text] of code.files) {
      re.lastIndex = 0;
      for (let m = re.exec(text), n = 0; m && n < 20; m = re.exec(text), n++) {
        // a router's own line, known above: it asks for nothing
        if (serverRoutes(code).some((r) => r.file === p && m.index > r.i && m.index - r.i < 60)) continue;
        const around = text.slice(Math.max(0, m.index - 160), m.index + 220);
        const before = text.slice(Math.max(0, m.index - 60), m.index + 1);
        const isServer = new RegExp(String.raw`\.(?:get|post|put|patch|delete|all|use|route)\(\s*["'${"`"}]$|@\w+\.(?:route|get|post)\(\s*["']$|path\(\s*["']$|(?:pathname|path)\s*===?\s*["']$|\bcase\s+["']$`, "i").test(before) && !/\b(?:axios|http|ky|api|client|\$)\.\w+\(\s*["'`]$/i.test(before);
        // the call itself, right before the address: `fetch("/api/x"`, `gcPost("/api/x"`
        const call = /([\w$.]*)\(\s*["'`]$/.exec(before)?.[1] ?? "";
        const calls = (/fetch|post|get|put|patch|delete|request|axios|ajax|\bky\b|api/i.test(call) ? 4 : 0) + (method && new RegExp(method, "i").test(call) ? 3 : 0);
        // a bare fetch reads: it is not the one that sent something
        const reads = /fetch$/i.test(call) && !!method && method !== "GET" && !/\bmethod\b/.test(text.slice(m.index, m.index + 220).split(/\)\s*[.;\n]/)[0]);
        if (isServer) answers ??= place(code, p, m.index, { by: "answers" });
        else asks.push({ p, i: m.index, s: calls - (reads ? 5 : 0) + (used.has(p) ? 8 - Math.min(4, used.get(p)) : 0) + (/\bfetch\b|axios|\bky\b|useSWR|useQuery|\$fetch|request|XMLHttp|sendBeacon/i.test(around) ? 3 : 0) + (method && method !== "GET" && around.includes(method) ? 2 : 0) });
      }
    }
  }
  asks.sort((a, b) => b.s - a.s || a.p.localeCompare(b.p));
  if (asks.length && (asks[0].s >= 3 || asks.length === 1)) for (const a of asks.filter((x) => x.p === asks[0].p && x.s === asks[0].s).slice(0, 2)) out.push(place(code, a.p, a.i, { by: "asks" }));
  if (answers) out.push(answers);
  return out;
}

/** What sends a request, by its name, and what only goes to a page. */
const SENDS = /(?:^|\.)(?:fetch|\$fetch|useFetch|useSWR|ky|axios|ajax|request)$|(?:api|http|client|fetch|request)\w*$|^(?:get|post|put|patch|delete|send)[A-Z]\w*$|\.(?:get|post|put|patch|delete)$/i;
const GOES = /(?:^|\.)(?:push|replace|navigate|redirect|goto|href|link|to|open|require|import|join|resolve|test|match|includes|startsWith|endsWith|use|route|on|querySelector\w*|setItem|getItem)$/i;
/**
 * The requests in a piece of code: every call that is given an address, when its name says that it sends, or the
 * server of this folder answers that address (with the prefix a wrapper adds, or without): [{ i, method, path }].
 */
function asksIn(code, text) {
  const routes = serverRoutes(code);
  const out = [];
  for (const m of text.matchAll(/([\w$]+(?:\.[\w$]+)*)(?:<[^>()]*>)?\(\s*(?:["'`]([A-Z]{3,7})["'`]\s*,\s*)?["'`](\/[^"'`\s?#]{1,120})/g)) {
    if (GOES.test(m[1]) || /\.(?:png|jpe?g|svg|webp|css|js|html?|json|ico)$/i.test(m[3]) || unseen(text, m.index)) continue;
    // the one line of a wrapper that every request goes through ("/api${path}") names none of them
    if (/^\/(?:[\w.-]+\/)*[\w.-]*\$\{\s*(?:path|url|endpoint|route|uri|pathname)\b/i.test(m[3])) continue;
    const path = m[3].replace(/\$\{[^}]*\}?/g, ":id").replace(/\/+$/, "") || "/";
    const verb = m[2] ?? /\bmethod\s*:\s*["'`](\w+)/i.exec(callAt(text, m.index, 400))?.[1] ?? /(?:^|\.)(post|put|patch|delete|get)(?:[A-Z]\w*)?$/.exec(m[1])?.[1] ?? "GET";
    const method = verb.toUpperCase();
    const want = parts(path);
    const met = routes.find((r) => (r.method === method || r.method === "ALL") && r.parts.some((w) => !w.startsWith("*")) && (routeScore(r.parts, want) > 0 || (withoutPrefix(r.parts) && routeScore(withoutPrefix(r.parts), want) > 0)));
    // a router's own line answers, it does not ask
    if (/\(\s*(?:_?req|ctx|c|request)\b[^()]*\)\s*(?:=>|\{)/.test(callAt(text, m.index, 300))) continue;
    if (!met && !SENDS.test(m[1])) continue;
    // the address as the browser asks for it, so the two ends are found under one name
    const full = met && !(routeScore(met.parts, want) > 0) ? `/${met.parts.slice(0, met.parts.length - withoutPrefix(met.parts).length).join("/")}${path}` : path;
    out.push({ i: m.index, method, path: full });
  }
  return out;
}

/**
 * What a page asks its server for, by the files it is made of, the nearest first: [{ file, line, text, path, method }].
 * The way in when a page is where visits end and no request of it is known to have failed.
 */
export function pageAsks(code, used, max = 6) {
  const found = new Map();
  for (const [file, away] of [...used].filter(([, d]) => d <= 3)) {
    for (const a of asksIn(code, code.files.get(file) ?? "")) {
      const key = `${a.method} ${a.path}`;
      if (!found.has(key)) found.set(key, { ...place(code, file, a.i), path: a.path, method: a.method, away });
    }
  }
  return [...found.values()].sort((a, b) => a.away - b.away).slice(0, max).map(({ away, ...p }) => p);
}

// ------------------------------------------------------------------------------------------------ errors

const NAME = "[A-Za-z_$][\\w$]*";
/** What an error's message says of the code that threw it: { prop, fn, name, json, chunk, said }. */
export function errorParts(said) {
  const s = said.replace(/^(?:Uncaught\s+)?(?:\w*Error|DOMException|Error):\s*/, "").replace(/\s*\(unhandledrejection\)\s*$/, "");
  const one = (re) => re.exec(s)?.[1] ?? null;
  return {
    // Chrome and Edge, Safari, Firefox, in this order
    prop: one(new RegExp(String.raw`(?:reading|setting) '(${NAME})'`)) ?? one(new RegExp(String.raw`(?:undefined|null) is not an object \(evaluating '[^']*?\.(${NAME})'`)) ?? one(new RegExp(String.raw`can't access property "(${NAME})"`)),
    fn: one(new RegExp(String.raw`(?:^|[\s.(])(${NAME})(?:\(\.\.\.\))? is not (?:a function|iterable)`)),
    name: one(new RegExp(String.raw`^(?:Can't find variable: )?(${NAME})(?: is not defined|$)`)),
    json: /\bJSON\b|Unexpected token|Unexpected end of (?:JSON )?input|not valid JSON/i.test(s),
    chunk: /dynamically imported module|Loading (?:CSS )?chunk|Importing a module script failed/i.test(s),
    said: s,
  };
}

/**
 * Where an error most likely was thrown: the line its own place names when that file is one of these (a page's script
 * that is served as it is written), else the lines of the page's files that do what the message says failed. `at`: the
 * error's place, "checkout.js:120". At most three, the best first; none when the message fits everywhere.
 */
export function errorPlaces(code, said, at, used = new Map()) {
  const m = /([\w@$.-]+\.(?:[cm]?[jt]sx?|vue|svelte|html?)):(\d+)/.exec(at ?? "");
  if (m) {
    const same = [...code.files.keys()].filter((p) => p.split("/").at(-1) === m[1] && !builtOf(code, p));
    const near = same.filter((p) => used.has(p));
    const file = near.length === 1 ? near[0] : same.length === 1 ? same[0] : null;
    const lines = file ? code.files.get(file).split("\n") : [];
    const line = Number(m[2]);
    if (line >= 1 && line <= lines.length && lines[line - 1].trim()) return [{ file, line, text: lines[line - 1].trim().slice(0, 140), by: "threw" }];
  }
  const e = errorParts(said);
  const inPage = [...code.files].filter(([p]) => used.has(p));
  const tries = [];
  if (e.prop) tries.push(new RegExp(String.raw`(?<!\?)\.${esc(e.prop)}\b(?!\s*:)`, "g"), new RegExp(String.raw`\{[^{}=]*\b${esc(e.prop)}\b[^{}=]*\}\s*=`, "g"));
  else if (e.fn) tries.push(new RegExp(String.raw`(?<!\?)\b${esc(e.fn)}\s*\(|(?:of|\.\.\.)\s*[\w.$]*\b${esc(e.fn)}\b`, "g"));
  else if (e.json) tries.push(/JSON\.parse\(/g, /\.json\(\)/g);
  else if (e.chunk) tries.push(/\bimport\(\s*["'`]/g);
  else if (e.name) tries.push(new RegExp(String.raw`\b${esc(e.name)}\b`, "g"));
  // a message somebody wrote: `throw new Error("No price for this size")`
  const words = wordRuns(e.said)[0] ?? [];
  if (!tries.length && words.length >= 2) tries.push(new RegExp(`["'\`][^"'\`\\n]*${wordsRe(words.slice(0, 6))}`, "g"));
  for (const re of tries) {
    const found = [];
    for (const [p, text] of inPage.length ? inPage : [...code.files]) {
      re.lastIndex = 0;
      for (let h = re.exec(text), k = 0; h && k < 30; h = re.exec(text), k++) if (!unseen(text, h.index)) found.push({ p, i: h.index, away: used.get(p) ?? 9 });
    }
    // one place a line, the page's own files first; on many lines the message says nothing about which
    const at1 = new Map(found.map((f) => [`${f.p}:${lineAt(code.files.get(f.p), f.i)}`, f]));
    if (!at1.size) continue;
    if (at1.size > 12) return [];
    return [...at1.values()].sort((a, b) => a.away - b.away || a.p.localeCompare(b.p) || a.i - b.i).slice(0, 3).map((f) => place(code, f.p, f.i, { by: "may throw" }));
  }
  return [];
}

/**
 * The commits that changed any of `files` in the `days` before `iso`, newest first, the most telling three:
 * [{ hash, day, subject, files }], `files` being the ones of the list it changed.
 */
export function changedBefore(cwd, files, iso, days = 3) {
  const end = Date.parse(iso);
  const list = [files].flat().slice(0, 60);
  if (!Number.isFinite(end) || !list.length) return [];
  try {
    const r = spawnSync("git", ["log", "-3", "--no-merges", "--relative", "--name-only", `--since=${new Date(end - days * 86_400_000).toISOString()}`, `--until=${new Date(end).toISOString()}`, "--format=%x01%h%x09%cs%x09%s", "--", ...list], { cwd, encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    if (r.status !== 0) return [];
    return r.stdout.split("\x01").filter((l) => l.trim()).map((l) => {
      const [head, ...names] = l.split("\n").filter(Boolean);
      const [hash, day, ...s] = head.split("\t");
      return { hash, day, subject: s.join(" ").slice(0, 90), files: names.slice(0, 4) };
    });
  } catch {
    return [];
  }
}

// ------------------------------------------------------------------------------------------------ what a press runs

/** The text of the block that starts at or after `i`: from its first "{" to the "}" that closes it, at most 6,000 characters. */
function blockAt(text, i) {
  const a = text.indexOf("{", i);
  if (a < 0 || a - i > 300) return "";
  let deep = 0;
  for (let k = a; k < Math.min(text.length, a + 6000); k++) {
    if (text[k] === "{") deep++;
    else if (text[k] === "}" && !--deep) return text.slice(a, k + 1);
  }
  return text.slice(a, a + 6000);
}
/** Where a function of this name is made in a file, or -1. */
const madeAt = (text, name) => new RegExp(String.raw`(?:\bfunction\s+${esc(name)}\b|\b(?:const|let|var)\s+${esc(name)}\s*=|\basync\s+${esc(name)}\s*\(|^\s*${esc(name)}\s*\([^)]*\)\s*\{)`, "m").exec(text)?.index ?? -1;

const ON_PRESS = /(?:onClick|onPress|@click(?:\.\w+)*|v-on:click|on:click(?:\|\w+)*|onclick|data-action|wire:click|x-on:click)\s*=\s*(?:\{|["'])\s*(?:(?:async\s*)?\([^)]*\)\s*=>\s*\{?\s*(?:void\s+|return\s+)?)?(?:await\s+)?([\w$.]+)/g;
const ON_SUBMIT = /(?:onSubmit|@submit(?:\.\w+)*|v-on:submit(?:\.\w+)*|on:submit(?:\|\w+)*|onsubmit|use:enhance|action)\s*=\s*(?:\{|["'])\s*(?:handleSubmit\(\s*)?(?:(?:async\s*)?\([^)]*\)\s*=>\s*\{?\s*(?:void\s+|return\s+)?)?(?:await\s+)?([\w$.]+)/g;

/** The tag that opens before `i` in a text: where it starts and its whole text, "<Button type=\"submit\" ...>". */
function tagAt(text, i) {
  const a = Math.max(text.lastIndexOf("<", i), 0);
  let deep = 0;
  for (let k = a; k < Math.min(text.length, a + 1500); k++) {
    if (text[k] === "{") deep++;
    else if (text[k] === "}") deep--;
    else if (text[k] === ">" && deep <= 0 && text[k - 1] !== "=") return { a, tag: text.slice(a, k + 1) };
  }
  return { a, tag: text.slice(a, a + 300) };
}

/** Where a page's script takes hold of an element that its markup only names (`data-send`, an id): { file, i } or null. */
function takenHold(code, tag, used) {
  const names = [...tag.matchAll(/\bid=["']([\w-]+)["']/g)].map((m) => [`#${m[1]}`, m[1]]).concat([...tag.matchAll(/\s(data-[\w-]+)/g)].map((m) => [`[${m[1]}`, `[${m[1]}`]));
  for (const [css, bare] of names)
    for (const [file, text] of [...code.files].sort((a, b) => (used.get(a[0]) ?? 9) - (used.get(b[0]) ?? 9))) {
      if (!/\.[cm]?[jt]s$|\.html?$|\.vue$|\.svelte$|\.astro$/.test(file)) continue;
      const m = new RegExp(String.raw`(?:querySelector(?:All)?|closest|matches|\$)\(\s*["'\`][^"'\`]*${esc(css)}(?![\w-])|getElementById\(\s*["'\`]${esc(bare)}["'\`]`).exec(text);
      if (m && !unseen(text, m.index)) return { file, i: m.index };
    }
  return null;
}

/**
 * What pressing a control runs: its handler, or its form's, or what a page's script does with it, and the requests
 * that makes, through at most two more functions of this folder: { handler: place | null, asks: [{ method, path }] }.
 */
export function pressRuns(code, at, used = new Map()) {
  const text = code.files.get(at.file);
  if (!text) return { handler: null, asks: [] };
  const start = text.split("\n").slice(0, at.line - 1).join("\n").length + (at.line > 1 ? 1 : 0);
  // the words of a control can stand a few lines under its tag
  const inLine = start + Math.max(0, (text.slice(start).split("\n")[0] ?? "").search(/\S/));
  const { a, tag } = tagAt(text, text[inLine] === "<" ? inLine + 1 : inLine);
  const seen = new Set();
  const asks = [];
  let handler = null;
  const look = (file, body, deep) => {
    for (const q of asksIn(code, body)) if (!asks.some((x) => x.path === q.path && x.method === q.method)) asks.push({ method: q.method, path: q.path });
    if (deep >= 3) return;
    for (const m of body.matchAll(/\b([a-zA-Z_$][\w$]*)\s*\(/g)) {
      const f = m[1];
      if (seen.has(f) || /^(?:if|for|while|switch|catch|return|function|await|set[A-Z]\w*|console|Number|String|Boolean|Math|JSON|Object|Array|fetch|then|map|filter|find|some|every|preventDefault)$/.test(f)) continue;
      seen.add(f);
      for (const g of [file, ...importsOf(code, file)]) {
        const t = code.files.get(g) ?? "";
        const i = madeAt(t, f);
        if (i < 0) continue;
        look(g, blockAt(t, i), deep + 1);
        break;
      }
    }
  };
  const follow = (hit, from) => {
    const name = hit[1].split(".").at(-1);
    seen.add(name);
    const i = madeAt(text, name);
    if (i >= 0) {
      handler = place(code, at.file, i + /^\s*/.exec(text.slice(i))[0].length);
      look(at.file, blockAt(text, i), 0);
    } else look(at.file, text.slice(from + hit.index, from + hit.index + 300).split(/[>\n]/)[0], 0);
  };
  ON_PRESS.lastIndex = 0;
  ON_SUBMIT.lastIndex = 0;
  const press = ON_PRESS.exec(tag);
  if (press) follow(press, a);
  else {
    // a form's button: the form it stands in
    const open = text.lastIndexOf("<form", a);
    const form = open >= 0 && text.lastIndexOf("</form", a) < open ? tagAt(text, open + 1) : null;
    const submit = form ? ON_SUBMIT.exec(form.tag) : null;
    if (submit) follow(submit, form.a);
    else {
      const hold = takenHold(code, tag, used) ?? (form ? takenHold(code, form.tag, used) : null);
      if (hold) {
        handler = place(code, hold.file, hold.i);
        const script = code.files.get(hold.file);
        // the script of one page: what it asks for, from there on
        look(hold.file, script.slice(hold.i, hold.i + 6000), 1);
      }
    }
  }
  return { handler, asks: asks.slice(0, 3) };
}
