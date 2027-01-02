// The holes a web app's own JavaScript or TypeScript can have, each followed from the visitor's input to the call
// that must not get it: scripts and HTML put on the page, SQL, commands, files, addresses, redirects, open admin routes
// and webhooks, keys sent to the browser. base.mjs holds the rules for these rules.

import { importsOf } from "../code.mjs";
import { argsAt, AUTH, CLIENT, collector, direct, ESCAPED, guardedBy, meant, openFile, place, SERVER, SIGNED, TOOLING, withHandlers } from "./base.mjs";
import { exprEnd, lineOf } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "script-json-visitor": {
    title: "What a visitor types can run as code on your page", score: 78, cwe: ["CWE-79"],
    why: "The page writes the visitor's own words into a script tag, and JSON.stringify leaves < as it is. Text with </script> in it closes the tag, and what follows runs. Someone only has to send a shopper the link: the code then acts as them on your site.",
    fix: "Escape < before it goes in: JSON.stringify(data).replace(/</g, \"\\\\u003c\"). Put that in one helper and use it for every script tag that holds JSON.",
  },
  "html-visitor": {
    title: "What a visitor types is put on the page as HTML", score: 78, cwe: ["CWE-79"],
    why: "The visitor's own words are written into the page as HTML, so a tag they type becomes a tag. A link can carry it to someone else, and the code then acts as them on your site.",
    fix: "Show it as text (the framework does that when you do not ask for raw HTML), or clean it with DOMPurify first.",
  },
  "script-json-stored": {
    title: "Stored text goes into a script tag without being escaped", score: 45, cwe: ["CWE-79"],
    why: "JSON.stringify leaves < as it is, so stored text with </script> in it (a product's title, a supplier's name, a profile) would run as code for everyone who opens the page.",
    fix: "Escape < before it goes in: JSON.stringify(data).replace(/</g, \"\\\\u003c\").",
  },
  "html-stored": {
    title: "Stored text is put on the page as HTML", score: 30, cwe: ["CWE-79"],
    why: "Whoever can write that text can put code on the page. It is fine when only you can, and a hole when a customer, a supplier or an import can.",
    fix: "Clean it with DOMPurify where it is shown, or keep it as Markdown and turn off raw HTML in the renderer.",
  },
  "sql-visitor": {
    title: "A visitor can change a database query", score: 85, cwe: ["CWE-89"],
    why: "The visitor's own words are pasted into the SQL, so a quote in them ends the value and the rest becomes part of the query. With that they can read or delete any row the app can.",
    fix: "Pass the value as a parameter (? or $1 with .bind(value), or your library's tagged sql`...`).",
  },
  "sql-pasted": {
    title: "A value is pasted into a database query", score: 45, cwe: ["CWE-89"],
    why: "The value sits between quotes inside the SQL text. If any part of it can come from outside, a quote in it changes the query.",
    fix: "Pass the value as a parameter (? or $1), as with every other value.",
  },
  "command-visitor": {
    title: "A visitor can run commands on your server", score: 92, cwe: ["CWE-78", "CWE-77"],
    why: "The visitor's own words are part of a shell command, so they can add a command of their own to it.",
    fix: "Use execFile or spawn with a list of arguments and no shell, and check the value against a list of what is allowed.",
  },
  "eval-visitor": {
    title: "What a visitor sends is run as code", score: 92, cwe: ["CWE-94", "CWE-95"],
    why: "eval and new Function run whatever they are given.",
    fix: "Parse the value (JSON.parse, a schema) instead of running it.",
  },
  "file-visitor": {
    title: "A visitor can choose which file your server opens", score: 75, cwe: ["CWE-22"],
    why: "The path is made from the visitor's own words, so ../ in it reaches files outside the folder.",
    fix: "Look the name up in a list of allowed files, or resolve the path and check it still starts with the folder.",
  },
  "fetch-visitor": {
    title: "A visitor can make your server open any address", score: 70, cwe: ["CWE-918"],
    why: "The server opens the address the visitor sent. That reaches what only the server can see, such as an internal admin page or the address where your cloud hands out its keys.",
    fix: "Check the host against a list of allowed ones, and do not follow redirects.",
  },
  "redirect-visitor": {
    title: "Your links can send people to another site", score: 50, cwe: ["CWE-601"],
    why: "The address to go to is taken from the link as it is. A link that starts with your own domain then opens a copy of your sign-in page somewhere else.",
    fix: "Allow only addresses on your own site: it starts with a single / and not with //.",
  },
  "admin-open": {
    title: "An admin route that asks for no sign-in", score: 75, cwe: ["CWE-306", "CWE-862"],
    why: "Nothing in this route, or in what it hands the request to, checks who is asking.",
    fix: "Check the admin's sign-in at the top of the route, before anything is read or changed.",
  },
  "webhook-unsigned": {
    title: "A webhook that believes anyone", score: 65, cwe: ["CWE-345", "CWE-347"],
    why: "The route acts on what is posted to it and never checks a signature, so anyone who finds the address can say \"paid\".",
    fix: "Verify the sender's signature on the raw body before acting (Stripe: webhooks.constructEvent).",
  },
  "secret-public": {
    title: "A secret is sent to every visitor's browser", score: 85, cwe: ["CWE-798", "CWE-200"],
    why: "The framework puts a variable with this prefix into the page's JavaScript, where anyone can read it.",
    fix: "Replace the secret, take the public prefix off its name, and use it on the server only.",
  },
  "cors-any": {
    title: "Any website can act as your signed-in visitor", score: 60, cwe: ["CWE-942", "CWE-346"],
    why: "The server allows whichever site is asking, and lets it send the visitor's cookies. Browsers hold back many of those cookies, but not all.",
    fix: "Answer only the sites on a list you write down.",
  },
  "jwt-unverified": {
    title: "A sign-in token is read without checking it", score: 70, cwe: ["CWE-347"],
    why: "Decoding a token does not check who made it. Anyone can write one that says they are an admin.",
    fix: "Use verify with your key, and name the algorithm you expect.",
  },
  "random-token": {
    title: "A secret is made with Math.random", score: 45, cwe: ["CWE-338", "CWE-330"],
    why: "Math.random can be predicted, so a token made with it can be guessed.",
    fix: "Use crypto.randomUUID() or crypto.getRandomValues().",
  },
  "tls-off": {
    title: "A connection does not check who it talks to", score: 45, cwe: ["CWE-295"],
    why: "With certificate checks off, anyone on the way can read and change what is sent.",
    fix: "Turn the check back on, and give the server's own certificate authority if it has one.",
  },
  "cookie-open": {
    title: "Any script on the page can read the sign-in cookie", score: 40, cwe: ["CWE-1004"],
    why: "The cookie is set without httpOnly, so one script that gets onto the page can take the session.",
    fix: "Set httpOnly: true, secure: true and sameSite: \"lax\".",
  },
};

/** Text written into the page as HTML: where, and what. */
const SINKS = [
  /dangerouslySetInnerHTML\s*=\s*\{\{\s*__html\s*:\s*/g,
  /\bset:html\s*=\s*\{\s*/g,
  /\{@html\s+/g,
  /\bv-html\s*=\s*"/g,
  /\.(?:innerHTML|outerHTML)\s*\+?=(?!=)\s*/g,
  /\.insertAdjacentHTML\s*\(\s*["'`]\w+["'`]\s*,\s*/g,
  /\bdocument\.write(?:ln)?\s*\(\s*/g,
];

/**
 * The text of the project's own function that a value goes through last, `jsonForScript(data)`: here, in a file this one
 * imports, or behind an index file. "" when the value is not one such call, or the function is not found.
 */
function lastStep(code, cache, file, f, expr) {
  const m = /^\s*(?:[A-Za-z_$][\w$]*\.)?([A-Za-z_$][\w$]*)\s*\(/.exec(expr);
  if (!m || /^(?:JSON|String|stringify|toString|join|replace|trim|slice)$/.test(m[1])) return "";
  let deep = 0;
  for (let i = m[0].length - 1; i < expr.length; i++) if (expr[i] === "(") deep++; else if (expr[i] === ")" && --deep === 0 && expr.slice(i + 1).trim()) return "";
  const name = m[1].replace(/\$/g, "\\$");
  const made = new RegExp(`\\bfunction\\s+${name}\\s*[(<]|\\b(?:const|let|var)\\s+${name}\\s*(?::[^=\\n]{1,120})?=|^[ \\t]*(?:static\\s+|async\\s+)*${name}\\s*\\([^()\\n]{0,200}\\)[^{;\\n]{0,80}\\{`, "m");
  const near = importsOf(code, file);
  for (const p of [file, ...near, ...near.flatMap((x) => (/(?:^|\/)index\.[cm]?[jt]sx?$/.test(x) ? importsOf(code, x) : []))]) {
    const g = p === file ? f : openFile(code, cache, p);
    const at = g.bare.search(made);
    if (at < 0) continue;
    const step = g.code.slice(at, ownEnd(g.bare, at, made.exec(g.bare.slice(at))[0]));
    return `${step}${chainOf(g, step)}`;
  }
  return "";
}

/**
 * What a processor that a text uses was put together from, where it is a constant of the same file:
 * `const processor = unified().use(rehypeSanitize)`.
 */
function chainOf(f, text) {
  let out = "";
  for (const m of [...text.matchAll(/\b([A-Za-z_$][\w$]*)\s*\.\s*process(?:Sync)?\s*\(/g)].slice(0, 5)) {
    const at = f.bare.search(new RegExp(`\\b(?:const|let|var)\\s+${m[1].replace(/\$/g, "\\$")}\\s*(?::[^=\\n]{1,120})?=`));
    if (at < 0) continue;
    const from = f.bare.indexOf("=", at) + 1;
    out += ` ${f.code.slice(from, exprEnd(f.bare, from, 4000))}`;
  }
  return out;
}

/** Where a function that starts at `at` ends by itself: the bracket of its body, or the end of an arrow's expression. */
function ownEnd(bare, at, head) {
  const most = Math.min(bare.length, at + 4000);
  let k = at + head.length;
  if (/=\s*$/.test(head)) {
    // const f = (a) => ..., const f = function (a) { ... }
    const arrow = /^\s*(?:async\s*)?(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|[\w$]+)\s*(?::[^={}\n]{1,120})?=>\s*/.exec(bare.slice(k, most));
    if (arrow && bare[k + arrow[0].length] !== "{") return exprEnd(bare, k + arrow[0].length, 4000);
    k = arrow ? k + arrow[0].length : bare.indexOf("{", k);
  } else {
    // past the arguments, which can hold braces of their own, to the body
    let deep = head.endsWith("(") ? 1 : 0;
    if (!head.endsWith("{")) {
      for (; k < most && (deep || bare[k] !== "{" || /[:|&<]\s*$/.test(bare.slice(Math.max(at, k - 20), k))); k++) {
        if ("([{".includes(bare[k])) deep++;
        else if (")]}".includes(bare[k])) deep--;
      }
    } else k--;
  }
  if (k < 0 || bare[k] !== "{") return most;
  for (let deep = 0; k < most; k++) {
    if (bare[k] === "{") deep++;
    else if (bare[k] === "}" && --deep === 0) return k + 1;
  }
  return most;
}

/** Words of a helper that sound like escaping and are not: an option switched off, a pattern's own escaping, and what takes escapes out again. */
const NO_ESCAPE = /\b(?:sanitize|escape)\w*\s*:\s*false\b|\brehypeSanitize\b(?=[\s\S]{0,2000}\brehypeRaw\b)|\b(?:unescape|decode)\w*\s*\(|\bescapeReg(?:Exp?|ex)?\w*\b|\b(?:escape|sanitize)(?:Csv|Sql|Shell|Path|FileName|Filename|Url|Uri)\w*\b|\.replace(?:All)?\s*\(\s*(?:\/[^/\n]*(?:&(?:lt|gt|amp|quot|#\d+);)[^/\n]*\/\w*|["'`]&\w+;["'`])\s*,/gi;
const escapes = (step) => ESCAPED.test(step.replace(NO_ESCAPE, " "));

function htmlSinks(add, code, cache, file, f) {
  for (const re of SINKS) {
    for (const m of f.code.matchAll(re)) {
      const at = m.index + m[0].length;
      const raw = m[0].startsWith("v-html") ? f.code.slice(at, f.code.indexOf('"', at)) : f.code.slice(at, exprEnd(f.bare, at));
      const expr = meant(f, raw);
      if (!expr || ESCAPED.test(expr) || ESCAPED.test(raw) || escapes(chainOf(f, expr))) continue;
      // (one helper that escapes, used for every tag, is what the fix asks for)
      const step = lastStep(code, cache, file, f, expr);
      if (escapes(step)) continue;
      const json = /JSON\.stringify\s*\(/.test(expr) || /JSON\.stringify\s*\(/.test(step);
      const inner = /JSON\.stringify/.test(expr) ? expr.slice(expr.indexOf("JSON.stringify") + 14) : expr;
      let kind = f.names.kind(inner);
      let from = null;
      if (kind === "unknown") {
        // a component that is given the data: what do the pages that use it give?
        from = given(code, cache, file, f, m.index, inner);
        if (from?.constant) continue;
      }
      if (kind === "constant" && !from) continue;
      if (from) kind = "visitor";
      if (json) {
        // JSON is dangerous where the browser reads tags: a script element, or a page's own HTML
        const p = place(file, f.text, m.index, from?.place ? { from: from.place } : {});
        add(kind === "visitor" ? "script-json-visitor" : "script-json-stored", p);
      } else if (kind === "visitor") add("html-visitor", place(file, f.text, m.index, from?.place ? { from: from.place } : {}));
      // a component's own prop, or a page's own string, says nothing about where the text is from
      // (`.innerHTML =` is how plain pages draw everything: only the frameworks' own "raw HTML, please" is named)
      else if (kind === "stored" && /^(?:dangerously|set:html|\{@html|v-html)/.test(m[0])) add("html-stored", place(file, f.text, m.index));
    }
  }
}

/** Where a component is given a visitor's words: { place }, { constant } when every use gives a constant, or null. */
function given(code, cache, file, f, i, expr) {
  const before = f.bare.slice(0, i);
  const name = [...before.matchAll(/\b(?:function|const|class)\s+([A-Z]\w*)/g)].at(-1)?.[1];
  if (!name) return null;
  let uses = 0;
  let fixed = 0;
  for (const [p, text] of code.files) {
    if (!text.includes(`<${name}`)) continue;
    const g = openFile(code, cache, p);
    for (const m of g.bare.matchAll(new RegExp(`<${name}\\b`, "g"))) {
      uses++;
      let attrs = 0;
      let constant = 0;
      for (let k = m.index + m[0].length; k < g.bare.length && k < m.index + 4000; ) {
        const a = /^\s*([\w:-]+)\s*=\s*\{|^\s*\{\s*\.\.\.|^\s*[\w:-]+\s*=\s*["'][^"']*["']|^\s*[\w:-]+(?=[\s/>])/.exec(g.bare.slice(k, k + 400));
        if (!a) break;
        if (!a[0].endsWith("{") && !a[0].endsWith("...")) {
          k += a[0].length;
          continue;
        }
        const at = k + a[0].length;
        const end = exprEnd(g.bare, at);
        const v = g.code.slice(at, end);
        // the visitor's words in the prop this sink reads, or in any prop when the sink reads them all
        if (g.names.kind(v) === "visitor" && (!a[1] || new RegExp(`\\b${a[1]}\\b`).test(expr))) return { place: `${p}:${lineOf(g.text, at)}` };
        attrs++;
        if (g.names.kind(v) === "constant") constant++;
        k = end + 1;
      }
      if (attrs === constant) fixed++;
    }
  }
  return uses > 0 && uses === fixed ? { constant: true } : null;
}

const SQL = /^\s*(?:SELECT\s[\s\S]*?\bFROM\b|INSERT\s+(?:OR\s+\w+\s+)?INTO\b|UPDATE\s+[\w"`.$ {}]+\s+SET\b|DELETE\s+FROM\b|WITH\s+\w+\s+AS\b)/i;

function sql(add, file, f) {
  for (const m of f.code.matchAll(/(?<![\w$)\]>])`|(?<=[\s(=,:+?&|]|^)["'](?=\s*(?:SELECT|INSERT|UPDATE|DELETE)\b)/g)) {
    const at = m.index;
    if (m[0] === "`") {
      const end = templateEnd(f.bare, at);
      const t = f.code.slice(at + 1, end);
      if (!SQL.test(t)) continue;
      for (const x of t.matchAll(/(['"]%?)?\$\{/g)) {
        const from = at + 1 + x.index + x[0].length;
        const expr = f.code.slice(from, exprEnd(f.bare, from)).trim();
        const kind = f.names.kind(meant(f, expr));
        if (/escape|quote|sanit|placeholders?|\?/i.test(expr) || kind === "constant") continue;
        if (direct(f, expr) || (kind === "visitor" && viaSchema(f, expr))) add("sql-visitor", place(file, f.text, from));
        // the quote before it opens a text, not closes one ('export/%'${more})
        else if (x[1] && t.slice(0, x.index + 1).split(x[1][0]).length % 2 === 0 && !/^[A-Z][A-Z0-9_.]*$/.test(expr)) add("sql-pasted", place(file, f.text, from));
      }
    } else {
      // "SELECT ... WHERE id = '" + id + "'"
      const expr = f.code.slice(at, exprEnd(f.bare, at));
      if (!/["']\s*\+/.test(expr) || !SQL.test(expr.slice(1))) continue;
      const parts = [...f.bare.slice(at, at + expr.length).matchAll(/\+\s*([A-Za-z_$][\w$.]*(?:\([^)]*\))?)/g)].map((x) => x[1]);
      if (parts.some((p) => direct(f, p) || viaSchema(f, p))) add("sql-visitor", place(file, f.text, at));
      else if (/'["']\s*\+\s*(?!["'])/.test(expr) && parts.some((p) => f.names.kind(meant(f, p)) !== "constant" && !/escape|quote/i.test(p))) add("sql-pasted", place(file, f.text, at));
    }
  }
}

/** A name taken out of a body that a schema only checked the shape of: still the visitor's own words. */
const viaSchema = (f, expr) => {
  const d = /^([A-Za-z_$][\w$]*)(?:\.[\w$]+)*$/.exec(expr.trim());
  const v = d ? f.names.valueOf(d[1]) : null;
  return !!v && f.names.visitor.has(d[1]) && /^(?:await\s+)?[\w$.]*\.(?:parse|safeParse|parseAsync)\s*\(/.test(v.expr.trim());
};

function templateEnd(bare, i) {
  let depth = 0;
  for (let k = i + 1; k < bare.length; k++) {
    if (bare[k] === "{") depth++;
    else if (bare[k] === "}") depth--;
    else if (bare[k] === "`" && depth === 0) return k;
  }
  return bare.length;
}

/** The most calls of one kind that are read in a file: a file with more is not one somebody wrote. */
const MAX_CALLS = 1000;

/** A call that must not be given a visitor's words, unless something near it checks them. */
function calls(add, id, re, checked, file, f, o = {}) {
  let left = MAX_CALLS;
  for (const m of f.bare.matchAll(re)) {
    if (!left--) return;
    const { at, expr } = argsAt(f, m.index + m[0].length - 1);
    const first = o.all ? expr + f.code.slice(at + expr.length, exprEnd(f.bare, at + expr.length + 1)) : expr;
    if (!first.trim() || f.names.kind(first) !== "visitor") continue;
    if (o.whole && !direct(f, first)) continue;
    if ((checked && checked.test(f.code)) || guardedBy(f, first)) continue;
    add(id, place(file, f.text, m.index));
  }
}

const API_ROUTE = /(?:^|\/)app\/(?:(.+)\/)?route\.[cm]?[jt]sx?$|(?:^|\/)pages\/(api\/.+)\.[cm]?[jt]sx?$|(?:^|\/)routes\/(?:(.+)\/)?\+server\.[cm]?[jt]s$|(?:^|\/)server\/((?:api|routes)\/.+)\.[cm]?[jt]s$/;

function routes(add, code, file, f, guarded) {
  const m = API_ROUTE.exec(file);
  if (!m) return;
  const path = `/${(m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").replace(/\((?:[^)]*)\)\/?/g, "")}`;
  const last = path.split("/").at(-1);
  const handler = f.bare.search(/\bexport\s+(?:default|async\s+function|function|const)\b/);
  if (handler < 0) return;
  if (/(?:^|\/)(?:admin|internal|backoffice|staff|debug)(?:\/|$)/i.test(path) && !/^(?:login|logout|signin|signup|sign-in|sign-up|register|callback|session|health|status)(?:\.|$)/i.test(last) && !guarded && !AUTH.test(withHandlers(code, file, f).replace(/["'`][^"'`\n]*\badmin\b[^"'`\n]*["'`]/gi, ""))) add("admin-open", place(file, f.text, handler, { route: path }));
  if (/webhook/i.test(path) && /\bPOST\b|export\s+default|\.post\.[jt]s$/.test(f.code + file) && !SIGNED.test(withHandlers(code, file, f))) add("webhook-unsigned", place(file, f.text, handler, { route: path }));
}

/** Every hole of these kinds in the source files: Map(rule -> places). `repo`: repo.mjs readRepo. */
export function holes(repo) {
  const { found, add } = collector();
  const code = repo.code;
  const cache = repo.cache;
  const files = [...code.files.keys()].filter((p) => /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i.test(p) && !TOOLING.test(p) && (code.files.get(p) ?? "").length < 600_000);
  // a gate in front of every route: which ones it covers cannot be read for sure, so a route without its own check is not named
  const guarded = files.some((p) => /(?:^|\/)(?:middleware|proxy|hooks\.server)\.[cm]?[jt]s$|(?:^|\/)server\/middleware\//.test(p) && /admin|auth|session/i.test(code.files.get(p)) && AUTH.test(code.files.get(p)));
  for (const file of files) {
    const f = openFile(code, cache, file);
    if (f.text.split("\n", 3).some((l) => l.length > 20_000)) continue;
    const server = SERVER.test(file) && !CLIENT.test(f.text);
    htmlSinks(add, code, cache, file, f);
    sql(add, file, f);
    if (/child_process/.test(f.code)) calls(add, "command-visitor", /(?<![\w$.)])(?:(?:cp|child_process|childProcess)\.)?(?:exec|execSync)\s*\(/g, null, file, f, { all: true });
    calls(add, "eval-visitor", /(?<![\w$.])eval\s*\(|\bnew\s+Function\s*\(/g, null, file, f, { all: true });
    if (server) {
      // (Express keeps a file inside `root` by itself)
      calls(add, "file-visitor", /\b(?:readFile|readFileSync|createReadStream|sendFile(?!\s*\([^()]{0,200}(?:\([^()]*\)[^()]{0,100})?,\s*\{[^{}]{0,200}\broot\s*[:,}])|unlink|unlinkSync|writeFile|writeFileSync)\s*\(/g, /basename\(|startsWith\(|allow|normalize|sanitize|isSafe/i, file, f);
      calls(add, "fetch-visitor", /(?<![\w$.])(?:fetch|axios(?:\.(?:get|post))?|got|ky)\s*\(/g, /allow|\.host(?:name)?\b|startsWith\(|isSafe|isPublic|publicHost|whitelist|\.origin\b|\.test\(|\.has\(/i, file, f, { whole: true });
      if (/jwt\.decode\s*\(|\bjwtDecode\s*\(|\bdecodeJwt\s*\(/.test(f.bare) && !/verif/i.test(f.code)) add("jwt-unverified", place(file, f.text, f.bare.search(/jwt\.decode\s*\(|\bjwtDecode\s*\(|\bdecodeJwt\s*\(/)));
      if (/Access-Control-Allow-Credentials["'`]?\s*[,:]\s*["'`]?true/i.test(f.code)) {
        const at = f.code.search(/Access-Control-Allow-Origin/i);
        const near = at < 0 ? "" : f.code.slice(at, at + 200);
        if (/headers\.get\(\s*["']origin|\borigin\b(?!s)/i.test(near.replace(/Access-Control-Allow-Origin/i, "")) && !/includes\(|\.has\(|allow(?!-)|===|\.test\(|endsWith\(/i.test(f.code.replace(/Access-Control-Allow-\w+/gi, ""))) add("cors-any", place(file, f.text, at));
      }
      const any = f.code.search(/\bcors\s*\(\s*\{[^}]*origin\s*:\s*true[^}]*credentials\s*:\s*true/);
      if (any >= 0) add("cors-any", place(file, f.text, any));
    }
    calls(add, "redirect-visitor", /(?<![\w$])(?:redirect|permanentRedirect|sendRedirect|(?:NextResponse|Response|res|c|reply)\.redirect|location\.(?:assign|replace)|router\.(?:push|replace))\s*\(/g, /startsWith\(\s*["'`]\/|\.origin\b|allow|isSafe|safe[A-Z]|sanitize|isRelative|isInternal|validate|normaliz/i, file, f, { whole: true });
    routes(add, code, file, f, guarded);
    for (const m of f.code.matchAll(/(?<![\w$])\w*(?:token|secret|password|otp|api_?key|reset_?code|verification_?code|invite_?code)\w*\s*[:=]\s*[^;\n]*Math\.random\(\)/gi)) if (!CLIENT.test(f.text)) add("random-token", place(file, f.text, m.index));
    for (const m of f.code.matchAll(/rejectUnauthorized["']?\s*:\s*false|NODE_TLS_REJECT_UNAUTHORIZED["'\]]*\s*[:=]\s*["']?0/g)) add("tls-off", place(file, f.text, m.index));
    for (const m of f.code.matchAll(/\b(?:cookies\(\)|cookieStore|cookies|res)\)?\.(?:set|cookie)\s*\(\s*["'`]([\w.-]*(?:sess|token|auth|jwt)[\w.-]*)["'`]/gi)) {
      const args = f.code.slice(f.code.indexOf("(", m.index + m[0].indexOf("(")) + 1);
      const from = m.index + m[0].length;
      const call = args && f.code.slice(from, closing(f.bare, from));
      // options in a variable, a spread or a cookie that is being taken away say nothing here
      if (server && /\{/.test(call) && !/httpOnly/i.test(call) && !/\.\.\.|maxAge\s*:\s*0|csrf|xsrf/i.test(call + m[1])) add("cookie-open", place(file, f.text, m.index));
    }
    for (const m of f.code.matchAll(/\b(?:NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|NUXT_PUBLIC_|EXPO_PUBLIC_|GATSBY_)(?:\w*(?:SECRET|PRIVATE_KEY|SERVICE_ROLE|PASSWORD)\w*|(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GROQ|MISTRAL|DEEPSEEK|OPENROUTER|ELEVENLABS|REPLICATE|RESEND|SENDGRID)_?(?:API_?)?(?:KEY|TOKEN)\b)/g)) if (!/(?:^|_)HAS_|_ENABLED$/.test(m[0])) add("secret-public", place(file, f.text, m.index));
  }
  return found;
}

/** Where the bracket that is open at `i` closes. */
function closing(bare, i) {
  let depth = 1;
  for (let k = i; k < bare.length; k++) {
    if (bare[k] === "(") depth++;
    else if (bare[k] === ")" && --depth === 0) return k;
  }
  return bare.length;
}
