// What somebody already tried on the site, from an access log the person hands to `genclass cyber --logs <file>`:
// addresses that carry an attack, how often, and whether the server answered them.
//
// Invariants:
// - The file is read here and nothing of it is sent anywhere, or printed beyond an address with its values cut.
// - An attack in an address says somebody tried, never that it worked. A 2xx answer is the one to look at first, and
//   that is all it says.
// - Plain words are no attack: somebody searches for "trade union select committee", "dog | cat" and "sleep (8 hours)".
//   Each pattern asks for a sign of code beside its words, such as a quote, a list with commas, a path or a comment.
// - Lines it cannot read are counted, not guessed at. Lines of JSON (Cloudflare, Vercel, pino) and the usual
//   "GET /path HTTP/1.1" 200 of web servers are read.

import { createReadStream } from "node:fs";
import { StringDecoder } from "node:string_decoder";
import { createGunzip } from "node:zlib";
import { hide } from "./hide.mjs";

const oneOf = (...list) => new RegExp(list.map((r) => r.source).join("|"), "i");
/** `union select`, and what may stand behind it in a query: nothing of it is said without one of these. */
const UNION = String.raw`\bunion\s+(?:all\s+|distinct\s+)?select\s+`;
// ' or 1=1, ' and 'a'='a, ') or ('1'='1, ' or '1, ' or 1--, ' and (select ...
const QUOTE = new RegExp(/['"]\s{0,9}\)*\s{0,9}(?:or|and)\s+(?:not\s+)?\(?(?:(?:['"][^'"&]{0,40}['"]|\w{1,30})\s*(?:(?:=|<|>|<>|!=)\s*['"\d(]|\blike\s*['"%])|(?:\d{1,9}|true)\s*(?:--|#|;|\/\*|\)|\blimit\b)|['"]\d{0,9}['"]?\s*(?:$|&)|\(\s*(?:select|case|\d))/, "gi");
/** Two fixed things held against each other: 1=1, '1'='1. No filter of an app asks that. */
const SAME = /^['"]\s{0,9}\)*\s{0,9}(?:or|and)\s+(?:not\s+)?\(?(?:\d{1,9}\s*(?:=|<|>|<>|!=)\s*\d|(['"])([^'"&]{0,40})\1\s*=\s*\1\2)/i;
/**
 * Whether a quote breaks out of a value, and "or" or "and" goes on behind it. A quote that closes a word is an ordinary
 * filter (`category:"Book" AND price > 10`, `"iphone 14" or "15"`), and one with nothing open before it is not (`x' and size>5`).
 */
function brokenOut(s) {
  const open = { "'": 0, '"': 0 };
  let i = 0;
  for (const m of s.matchAll(QUOTE)) {
    for (; i < m.index; i++) {
      const ch = s[i];
      if (ch === "?" || ch === "&") open["'"] = open['"'] = 0;
      // (the one in o'neil and it's opens nothing)
      else if (ch === '"' || (ch === "'" && !(/[a-z]/i.test(s[i - 1] ?? "") && /[a-z]/i.test(s[i + 1] ?? "")))) open[ch] ^= 1;
    }
    if (!open[s[m.index]] || SAME.test(s.slice(m.index, m.index + 200))) return true;
  }
  return false;
}
const SQL = oneOf(
  // union select 1,2 / null / * / 'a','b' / version() / name,pass
  new RegExp(`${UNION}(?:null\\b|[-+]?\\d{1,9}\\s*(?:,|--|#|;|\\)|\\/|$|&|\\bfrom\\b)|\\*|@@|\\(|0x[\\da-f]|['"][^'"&]{0,60}['"]\\s*(?:,|--|#|$|&|\\bfrom\\b)|\\w{1,40}\\(|[\\w.]{1,60},[\\w.@('"*])`),
  // union select name, pass from users / union select pass from users--
  new RegExp(`${UNION}[\\w.]{1,60}(?:\\s*,\\s*[\\w.]{1,60}){1,20}\\s+from\\s+\\w`),
  new RegExp(`${UNION}[^&]{1,200}(?:--\\s*(?:$|&|[-+])|#\\s*(?:$|&)|;\\s*(?:$|&|--)|\\/\\*)`),
  new RegExp(`[=/]-?\\d{1,10}\\)*\\s+${UNION}[\\w.]{1,60}\\s+from\\s+\\w`),
  // ' union select password from users, x union select password from users (and not teachers' union select members from ottawa)
  new RegExp(`(?:^|[^a-z\\s])\\s{0,9}['"]\\s{0,9}\\)*\\s{0,9}${UNION}[\\w.]{1,60}\\s+from\\s+\\w|${UNION}(?:pass\\w{0,10}|user\\w{0,10}|login|e?mail|token|secret|hash|table_name|column_name)\\s+from\\s+(?:users?|accounts?|admins?|information_schema|sqlite_master|mysql|pg_\\w{1,30}|all_tables)\\b`),
  /\bunion(?:\s*\/\*[^&]{0,40}\*\/\s*)+(?:all\b|select\b)|\/\*!\d{0,6}\s*(?:union|select)\b/,
  // '; drop table users, 1; drop table users, ; drop table users;-- and ?id=; drop table users
  /[=/'")\d]\s*;\s*drop\s+table\s|;drop\s+table\s|;\s*drop\s+table\s+(?:if\s+exists\s+)?[^\s;&]{1,80}\s*(?:;|--|#|\/\*|\bcascade\b)/,
  // sleep(5), benchmark(5000000,md5(1)), pg_sleep(5), waitfor delay '0:0:5'
  /\bsleep\(\s*\d+(?:\.\d+)?\s*\)|(?:\bselect\s|[;'"(,|])\s*sleep\s*\(\s*\d+\s*\)|\bbenchmark\s*\(\s*\d+\s*,|\bpg_sleep\s*\(|\bwaitfor\s+delay\s+['"]/,
);
const COMMAND = oneOf(
  // ;cat /etc/hosts, |curl http://..., && wget -q ..., ;cat${IFS}/etc/hosts, |nc -e, ;/bin/sh
  /[;|&`]\s*(?:cat|head|tail|less|ls)(?:\s+|\$\{?IFS\}?|<\s*)(?:[/~.$*]|-\w|\w{1,60}\.(?:txt|php|env|conf|cnf|py|js|json|ya?ml|ini|log|pem|key|sql)\b)/,
  /[;|&`]\s*(?:curl|wget)(?:\s+|\$\{?IFS\}?)(?:-\w|https?:|\$|\d{1,3}(?:\.\d{1,3}){3}|[\w-]{1,60}(?:\.[\w-]{1,60}){1,5}\/)/,
  /[;|&`]\s*(?:(?:ba|z|da)?sh|nc|ncat|python\d?|perl|ruby|php)\s+-\w|[;|&`]\s*\/(?:usr\/)?bin\/\w/,
  // ;nc 192.0.2.1 4444 -e /bin/sh, ;sh x.sh, ;bash /tmp/x, and ;curl a.example at the start of a value or with |sh behind it
  /[;|&`]\s*(?:nc|ncat|netcat)\s+(?:\d{1,3}(?:\.\d{1,3}){3}|[\w-]{1,60}(?:\.[\w-]{1,60}){1,5})\s+\d{2,5}(?!\d)/,
  /[;|&`]\s*(?:ba|z|da)?sh\s+(?:[/~$]|\.{1,2}\/|[\w-]{1,60}\.sh\b)/,
  /[=/]\s*(?:[;|]{1,2}|&&)\s*(?:curl|wget)\s+[\w-]{1,60}(?:\.[\w-]{1,60}){1,5}|[;|&`]\s*(?:curl|wget)\s+[\w-]{1,60}(?:\.[\w-]{1,60}){1,5}[^\s;|&]{0,200}\s*\|\s*(?:ba|z|da)?sh\b/,
  // 1;id, 127.0.0.1|whoami, ?host=;id, ?host=a.example|id, `id`, $(id), and not the end of a list of fields (?sort=line1;id)
  /[=/]\s*(?:[;|]{1,2}|&&)\s*id\s*(?:$|[&;|#])|\b(?:host|hostname|ip|addr|address|target|dest|domain|server|cmd|exec|command)=[^&;|\s]{1,100}(?:[;|]{1,2}|&&)\s*id\s*(?:$|[&;|#])/,
  /(?:(?<![a-z_]\d{0,4})\d|['")])\s*[;|]{1,2}\s*id\s*(?:$|[&;|#])|[;|&]\s*whoami\b|`\s*(?:cat|curl|wget|id|whoami|bash|sh|nc)\b[^`&]{0,200}`|\$\(\s*(?:cat|curl|wget|id|whoami)\b/,
);

/** [kind, what it is, the pattern in the address as it was sent or once decoded] */
const TRIES = [
  ["script", "Script put into an address (cross-site scripting)", /<\/?script|<(?:img|svg|iframe|body)\b[^>]*\bon\w+\s*=|javascript:\s*[\w$.[\]'"]{1,80}[(=`]/i],
  ["sql", "Database code in an address (SQL injection)", { test: (s) => SQL.test(s) || brokenOut(s) }],
  ["path", "Climbing out of a folder (path traversal)", /(?:\.\.[/\\]){2}|\/etc\/passwd|\/proc\/self\//i],
  ["secrets", "Looking for a file with keys in it", /\/(?:\.env(?:\.[\w-]+)?|\.git\/(?:config|HEAD)|\.aws\/credentials|\.npmrc|id_rsa|wp-config\.php)(?:[?#]|$)/i],
  ["jndi", "Log4Shell", /\$\{\s*(?:jndi|\$\{)/i],
  ["vite", "The Vite dev server's holes (CVE-2025-30208 and later)", /\/@fs\/|__vite-(?:browser-external|optional-peer-dep):|\/@id\/__/i],
  ["command", "A shell command in an address", COMMAND],
];

/** Flaws whose attack stands in the address that is asked for, so that the kinds "jndi" and "vite" see it. Most are tried in a header or a body, which an access log does not hold. */
export const SEEN_IN_A_LOG = /^CVE-(?:2021-4(?:4228|5046)|2024-45811|2025-(?:30208|31125|31486|32395))$/;

const decode = (s) => {
  let t = s.replace(/\+/g, " ");
  for (let i = 0; i < 2; i++) {
    try {
      const d = decodeURIComponent(t);
      if (d === t) break;
      t = d;
    } catch {
      break;
    }
  }
  return t;
};

const PATHS = ["path", "url", "uri", "requestPath", "ClientRequestURI", "request_uri", "cs-uri-stem"];
const STATUS = ["status", "statusCode", "status_code", "EdgeResponseStatus", "responseStatusCode", "sc-status"];
const TIMES = ["time", "timestamp", "ts", "date", "datetime", "EdgeStartTimestamp", "eventTimestamp"];
const pickOf = (o, keys, test) => {
  for (const x of [o, o?.request, o?.req, o?.response, o?.res, o?.event?.request, o?.event?.response, o?.proxy, o?.event, o?.$workers?.event?.request, o?.$workers?.event?.response, o?.httpRequest]) {
    if (x && typeof x === "object") for (const k of keys) if (test(x[k])) return x[k];
  }
  return null;
};
const isPath = (v) => typeof v === "string" && /^(?:https?:\/\/|\/)/.test(v);
const isStatus = (v) => Number(v) >= 100 && Number(v) < 600;
const isTime = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v))) || (typeof v === "number" && v > 1e9);

/** One line: { url, status, at }, or null when it is not a request. */
export function logLine(line) {
  const t = line.trim();
  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t);
      const url = pickOf(o, PATHS, isPath);
      if (!url) return null;
      const at = pickOf(o, TIMES, isTime);
      const ms = typeof at === "number" ? (at > 1e17 ? at / 1e6 : at > 1e14 ? at / 1e3 : at > 1e11 ? at : at * 1000) : at ? Date.parse(at) : NaN;
      return { url, status: Number(pickOf(o, STATUS, isStatus)) || null, at: Number.isFinite(ms) ? new Date(ms).toISOString() : null };
    } catch {
      return null;
    }
  }
  const m = /"(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+([^\s"][^"]*)"\s+(\d{3})\b/.exec(t);
  if (!m) return null;
  const url = m[1].slice(0, 4000).replace(/ HTTP\/[\d.]+$/, "").trim();
  const d = /\[(\d{2})\/(\w{3})\/(\d{4}):(\d{2}:\d{2}:\d{2})\s*([+-]\d{4})?\]/.exec(t);
  const ms = d ? Date.parse(`${d[1]} ${d[2]} ${d[3]} ${d[4]} ${d[5] ?? "+0000"}`) : NaN;
  return { url, status: Number(m[2]), at: Number.isFinite(ms) ? new Date(ms).toISOString() : null };
}

/** A part of an address that is somebody's: a mail address, a number of theirs, a token. */
const theirs = (p) => /@/.test(p) || (p.length >= 8 && /\d/.test(p)) || p.length > 40 || hide(p) !== p;

/** An address fit to print: its path without the parts that are somebody's, and the names of its values without what they held. */
const shown = (url) => {
  const s = decode(url.slice(0, 4000)).replace(/^[a-z]+:\/\/[^/]*/i, "");
  const q = s.indexOf("?");
  // (what stands after ; or # in a path is a value too: ;jsessionid=...)
  const path = (q < 0 ? s : s.slice(0, q)).replace(/[;#].*$/, "").split("/").map((p) => (theirs(p) ? "..." : p)).join("/").slice(0, 80);
  if (q < 0) return path;
  const names = s.slice(q + 1).split("&").filter((p) => p.includes("=")).map((p) => p.split("=")[0]).filter((k) => /^[\w.[\]-]{1,30}$/.test(k) && !theirs(k));
  return `${path}?${names.slice(0, 4).join("&")}`;
};

/** What a log says, a line at a time: { line(text), done() -> { lines, read, from, to, tries: [{ kind, what, count, answered, first, last, address }] } }. */
export function logReader() {
  const by = new Map();
  const r = { lines: 0, read: 0, from: null, to: null };
  return {
    line(text) {
      if (!text.trim()) return;
      r.lines++;
      const x = logLine(text);
      if (!x) return;
      r.read++;
      if (x.at && (!r.from || x.at < r.from)) r.from = x.at;
      if (x.at && (!r.to || x.at > r.to)) r.to = x.at;
      // an attack is never thousands of characters into an address, and a regular expression should not have to look
      const url = decode(x.url.slice(0, 4000));
      const hit = TRIES.find(([, , re]) => re.test(url));
      if (!hit) return;
      const [kind, what] = hit;
      const t = by.get(kind) ?? { kind, what, count: 0, answered: 0, first: x.at, last: x.at, address: null };
      t.count++;
      const ok = x.status >= 200 && x.status < 300;
      if (ok) t.answered++;
      if (x.at && (!t.first || x.at < t.first)) t.first = x.at;
      if (x.at && (!t.last || x.at > t.last)) t.last = x.at;
      if (!t.address || (ok && t.answered === 1)) t.address = shown(x.url);
      by.set(kind, t);
    },
    done: () => ({ ...r, tries: [...by.values()].sort((a, b) => b.answered - a.answered || b.count - a.count) }),
  };
}

/** The longest part of a line that is read: a visitor writes part of every line, and may write a lot. */
const MAX_LINE = 20_000;

/** The same for a file of any size, `.gz` too: it is read as a stream, and no line is held whole. */
export async function readLogFile(path) {
  const raw = createReadStream(path);
  const input = /\.gz$/i.test(path) ? raw.pipe(createGunzip()) : raw;
  const r = logReader();
  await new Promise((done, fail) => {
    raw.on("error", fail);
    input.on("error", fail);
    const text = new StringDecoder("utf8");
    let line = "";
    const take = (t) => {
      const parts = t.split("\n");
      parts.forEach((p, i) => {
        if (line.length < MAX_LINE) line += p.slice(0, MAX_LINE - line.length);
        if (i === parts.length - 1) return;
        r.line(line);
        line = "";
      });
    };
    input.on("data", (d) => take(text.write(d)));
    input.on("end", () => {
      take(text.end());
      r.line(line);
      done();
    });
  });
  return r.done();
}
