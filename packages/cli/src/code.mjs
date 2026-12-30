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

/** The folder's files as git sees them (tracked, and new ones it does not ignore), else a walk past `skip`. Paths with "/". */
export function listed(cwd, skip = SKIP_DIR) {
  try {
    const r = spawnSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], { cwd, encoding: "utf8", timeout: 8000, maxBuffer: 64_000_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    if (r.status === 0 && r.stdout) return [...new Set(r.stdout.split("\0").filter(Boolean))];
  } catch {
    /* no git: walk */
  }
  return walked(cwd, skip);
}

/** Every file of a folder by walking it, past `skip`; links are left out. */
export function walked(cwd, skip = SKIP_DIR) {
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
        if (!skip.test(`${p}/`)) walk(p, depth + 1);
      } else if (e.isFile()) out.push(p);
    }
  };
  walk("", 0);
  return out;
}

/** Every source file of a folder (of `paths` in it, when they are known already): { files: Map(path -> text), words: Map(path -> text), alias: [[prefix, folder]], left: how many source files were past the limits }. */
export function readCode(cwd, paths = listed(cwd)) {
  const files = new Map();
  const words = new Map();
  let bytes = 0;
  let left = 0;
  for (const p of paths) {
    const isWords = WORDS_FILE.test(p);
    if ((!SOURCE.test(p) && !isWords) || SKIP_DIR.test(p) || SKIP_FILE.test(p)) continue;
    if (files.size >= MAX_FILES || bytes > MAX_ALL) {
      if (!isWords) left++;
      continue;
    }
    try {
      const st = statSync(join(cwd, p));
      if (!st.isFile() || st.size > MAX_FILE) continue;
      bytes += st.size;
      (isWords ? words : files).set(p, readFileSync(join(cwd, p), "utf8"));
    } catch {
      /* gone, or not ours to read */
    }
  }
  return { cwd, files, words, alias: aliases(cwd), graph: new Map(), left };
}

/** The import prefixes tsconfig.json or jsconfig.json names ("@/*" -> "src/*"), then the usual ones. */
export function aliases(cwd) {
  const list = [];
  for (const f of ["tsconfig.json", "jsconfig.json", "tsconfig.app.json"]) {
    try {
      const st = statSync(join(cwd, f));
      if (!st.isFile() || st.size > MAX_FILE) continue;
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
  if (!want.length) return [];
  const re = new RegExp(String.raw`(?:path|route)\s*[:=]\s*\{?\s*["'${"`"}]/?${inCode(route)}/?["'${"`"}]`, "g");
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
  const named = new RegExp(String.raw`(?:\.(?:get|all|use|route|view)\(\s*|@\w+\.(?:route|get)\(\s*|\bpath\(\s*r?|Route::\w+\(\s*|\bcase\s+|(?:pathname|path|url)\s*===?\s*)["'${"`"}]/?${inCode(route)}/?["'${"`"}]`);
  for (const [p, text] of code.files) {
    const m = seen1(named, text);
    if (m) list.push(place(code, p, m.index));
  }
  return list.length > 3 ? [] : list;
}

// ------------------------------------------------------------------------------------------------ what a page uses

const TRY = ["", ".tsx", ".ts", ".jsx", ".js", ".mjs", ".vue", ".svelte", ".astro", "/index.tsx", "/index.ts", "/index.jsx", "/index.js", "/index.vue"];
export function resolveImport(code, from, spec) {
  // (`apps`: a repository of several apps, each with prefixes of its own; the innermost folder counts first)
  const alias = spec.startsWith(".") ? [] : [...(code.apps ?? []).filter((a) => from.startsWith(`${a.dir}/`)).flatMap((a) => a.alias), ...code.alias];
  const bases = spec.startsWith(".") ? [posix.join(posix.dirname(from), spec)] : alias.filter(([a]) => spec.startsWith(a)).map(([a, to]) => posix.join(to, spec.slice(a.length)));
  for (const b of bases) for (const base of [b, b.replace(/\.[cm]?js$/, "")]) for (const t of TRY) if (code.files.has(base + t)) return base + t;
  return null;
}
export function importsOf(code, file) {
  if (!code.graph.has(file)) {
    const list = new Set();
    for (const m of (code.files.get(file) ?? "").matchAll(/(?:\bfrom|\bimport|\brequire|<script[^>]*\bsrc=)\s*\(?\s*["']([^"'\n]+)["']/g)) {
      // a page's own script: `<script type="module" src="/src/main.jsx">` is from the folder of the page
      const to = resolveImport(code, file, m[0].startsWith("<script") ? `./${m[1].replace(/^\.?\//, "")}` : m[1]);
      if (to) list.add(to);
    }
    code.graph.set(file, [...list]);
  }
  return code.graph.get(file);
}
/** The files a page is made of: Map(file -> how many imports away). */
export function usedBy(code, pages, deep = 6) {
  const seen = new Map(pages.map((p) => [p.file, 0]));
  let edge = [...seen.keys()];
  for (let d = 1; d <= deep && edge.length; d++) {
    const next = [];
    for (const f of edge) for (const to of importsOf(code, f)) if (!seen.has(to)) seen.set(to, d), next.push(to);
    edge = next;
  }
  return seen;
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
      if (m) add(p, m.index, exact ? 12 : 7);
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
  // a page asked for by address (a link, a framework's own page data): the page is what answers
  if (!answers && !/(?:^|\/)(?:api|graphql|trpc|rpc|v\d+)(?:\/|$)/i.test(path)) {
    const page = pageFiles(code, path)[0];
    if (page) return [{ ...page, by: "answers" }];
  }
  const asks = [];
  const literal = want.length - 1 - [...want].reverse().findIndex(wild);
  // the whole address; else, when it is put together from parts, what follows its last variable part
  for (const re of [new RegExp(String.raw`["'${"`"}}]/?${inCode(path)}(?!/["'${"`"}]\s*\+|/\$\{)/?(?=["'${"`"}?#]|\$\{)`, "g"), ...(want.some(wild) && want.length - literal > 2 ? [new RegExp(String.raw`["'${"`"}}]/${want.slice(literal + 1).map(esc).join("/")}(?=["'${"`"}?#]|\$\{)`, "g")] : [])]) {
    if (asks.length) break;
    for (const [p, text] of code.files) {
      re.lastIndex = 0;
      for (let m = re.exec(text), n = 0; m && n < 20; m = re.exec(text), n++) {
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

/**
 * What a page asks its server for, by the files it is made of, the nearest first: [{ file, line, text, path }]. The
 * way in when a page is where visits end and no request of it is known to have failed.
 */
export function pageAsks(code, used, max = 6) {
  const found = new Map();
  for (const [file, away] of [...used].filter(([, d]) => d <= 3)) {
    const text = code.files.get(file) ?? "";
    for (const m of text.matchAll(/(?:\b(?:fetch|\$fetch|useSWR|ky|axios)|\.(?:get|post|put|patch|delete))(?:<[^>()]*>)?\(\s*["'`](\/[^"'`\s?#]{2,120})/g)) {
      const path = m[1].replace(/\$\{[^}]*\}?/g, ":id");
      if (!found.has(path) && !unseen(text, m.index)) found.set(path, { ...place(code, file, m.index), path, away });
    }
  }
  return [...found.values()].sort((a, b) => a.away - b.away).slice(0, max).map(({ away, ...p }) => p);
}

/** The commits that changed `file` in the `days` before `iso`, newest first: [{ hash, day, subject }]. */
export function changedBefore(cwd, file, iso, days = 3) {
  const end = Date.parse(iso);
  if (!Number.isFinite(end)) return [];
  try {
    const r = spawnSync("git", ["log", "-3", "--no-merges", `--since=${new Date(end - days * 86_400_000).toISOString()}`, `--until=${new Date(end).toISOString()}`, "--format=%h%x09%cs%x09%s", "--", file], { cwd, encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    return r.status === 0 ? r.stdout.split("\n").filter(Boolean).map((l) => l.split("\t")).map(([hash, day, ...s]) => ({ hash, day, subject: s.join(" ").slice(0, 90) })) : [];
  } catch {
    return [];
  }
}
