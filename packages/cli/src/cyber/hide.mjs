// What a line of somebody's code may show: no key, password or long random text, whichever rule named the line. The
// terminal, --json and the coding agent's prompt all get their words through here.
//
// Invariants:
// - Too much is hidden rather than too little, and code stays readable: a name, a path or a call is not a key.
// - The whole line is read before it is cut: half a key has no closing quote and looks like nothing.
// - Linear in the line's length: a line is whatever a stranger wrote.

import { redactSecrets } from "../suggest/repo.mjs";

const HIDDEN = "[hidden]";
/** The longest line that is read, and the longest that is shown. */
const READ = 4000;
const SHOW = 160;

/** Keys a provider's own prefix gives away, beyond redactSecrets's. */
const known = (s) =>
  // (all that follows the first line of a private key is the key)
  redactSecrets(s.replace(/-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY(?: BLOCK)?-----[\s\S]*/, HIDDEN))
    .replace(/eyJ[\w-]{10,}(?:\.[\w-]*)*|\b(?:sb_secret_|npm_|whsec_|SG\.|re_|glpat-|xkeysib-|AIza)[\w.-]{12,}|\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g, HIDDEN)
    .replace(/(hooks\.slack\.com\/(?:services|workflows|triggers)\/|discord(?:app)?\.com\/api\/webhooks\/)[^\s"'`)]+/gi, `$1${HIDDEN}`);

/** Whether a run of letters and digits is nobody's word: `Zq1vX1Lm7Rt1Wp`, not `product-card-2026` or `sha256Digest`. */
function random(w) {
  if (/^[a-f0-9-]+$/i.test(w) && w.length >= 32 && /\d/.test(w)) return true;
  let turns = 0;
  let digits = 0;
  let was = -1;
  for (const ch of w) {
    const is = ch >= "0" && ch <= "9" ? 1 : /[A-Za-z]/.test(ch) ? 0 : -1;
    if (is < 0) continue;
    if (is) digits++;
    if (was >= 0 && is !== was) turns++;
    was = is;
  }
  return digits > 1 && turns >= (w.length >= 24 || (/[a-z]/.test(w) && /[A-Z]/.test(w)) ? 3 : 4);
}

const NAMED = "(?:secret|token|passw(?:or)?d|passphrase|pass|pwd|key|auth(?:orization)?|credentials?|session(?:id)?|cookie)";
/** A value that is code: a name, a call, a path to a field. A password that is one plain word looks the same. */
const isCode = (v) => /^[A-Za-z_$][\w$]*(?:[.(?[][\w$.()?[\]]*)?$/.test(v) && !(/\d/.test(v) && random(v));

/** What a comparison calls a key: also plain `key` and `code`, as in `req.query.key`, `Get("key")`, `params[:code]`. */
const HELD = "(?:secret|token|passw(?:or)?d|passphrase|pwd|\\bpass|\\bpin|(?:_|\\b)pw|auth|credentials?|signature|key|(?<![A-Za-z])code|(?:access|pass|invite|login|reset|verif\\w{1,8}|auth)_?code)";
/** `key"]`, `key")`, `key", "")`: what may stand between that name and the sign. */
const CLOSED = "[\"'`]?(?:\\s{0,3},\\s{0,3}(?:\"\"|''|None|null|nil))?[\\])]{0,3}";
/** What `event.key` and `err.code` are held against, which is no key of anybody. */
const NO_KEY = /\$\{|^\[redacted\]$|^(?:true|false|null|undefined|Enter|Escape|Esc|Tab|Space|Spacebar|Backspace|Delete|Insert|Home|End|Page(?:Up|Down)|Arrow(?:Up|Down|Left|Right)|Shift|Control|Ctrl|Alt|Meta|CapsLock|F\d{1,2}|Key[A-Z]|Digit\d|Numpad\w{1,12}|Bracket(?:Left|Right)|Slash|Comma|Period|Minus|Equal|E[A-Z]{3,20}|P\d{4})$/;
/** Something of a visitor's, in front of `.key` or `.code`. */
const SENT = /(?:quer(?:y|ies)|params?|headers?|body|args|form|cookies?|inputs?|fields?|req(?:uest)?|ctx|event|payload|GET|POST|REQUEST|COOKIE|SERVER)\b[\w$.?()[\]"']{0,40}$/i;
/** Whether `left`, up to the sign, is the `key` or `code` of a thing in the code itself (`item.key === "title"`, `err.code`, `typeof key`, `kindOf(key)`), held against a plain word. */
function ofCode(left, v) {
  if (/\btypeof\s[\w$.?[\]"':-]{0,80}\s*(?:[!=]==?\s*)?$/.test(left)) return /^(?:string|number|object|function|boolean|symbol|bigint)$/.test(v);
  const m = /([\w$\])]{1,40})(?:\??\.(?:key|code)|\([\w$.]{0,60}(?:key|code)\))\s*(?:[!=]==?\s*)?$/i.exec(left);
  if (!m || SENT.test(left.replace(/\s*(?:[!=]==?\s*)?$/, ""))) return false;
  return /^\d{3,6}$/.test(v) ? /^(?:e|ex|exc|err\w*|error\w*|exception|cause|reason)$/i.test(m[1]) : /^[A-Za-z_$][\w$/-]*$/.test(v) && !(/\d/.test(v) && random(v));
}
/** Whether a text says how something is signed or written, and is not what it is signed with. */
const HOW = /^(?:sha-?\d+|md5|hex|base64(?:url)?|utf-?8|ascii|latin1|binary|(?:HS|RS|ES|PS)\d+|EdDSA|none)$/i;
/** The texts in what a call is given, taken out: but a name something is asked by (`headers.get("x-key")`, `h["x-key"]`, `{ "sub": id }`). `own`: only one that is an argument by itself. */
const emptied = (args, own) => args.replace(/(["'`])([^"'`\n]*)\1/g, (all, q, v, at) => (v.length < 4 || HOW.test(v) || (own && !/[,(]\s*$/.test(args.slice(Math.max(0, at - 40), at))) || /(?:\[|(?<!\b(?:from|bytes?|encode|Bytes|new|String))\()\s*$/.test(args.slice(Math.max(0, at - 40), at)) || /^\s*:/.test(args.slice(at + all.length, at + all.length + 5)) ? all : `${q}${HIDDEN}${q}`));
/** `(...` up to the bracket that closes it, or as far as a call goes on. */
function given(line, open) {
  let deep = 0;
  const end = Math.min(line.length, open + 1000);
  for (let i = open; i < end; i++) if (line[i] === "(") deep++; else if (line[i] === ")" && --deep === 0) return i;
  return end;
}
/** What compares two keys, signs in or reads a token, with the texts it is given. */
const TAKES_KEY = /(?:\b(?:compare_digest|hash_equals|(?:fixed_length_)?secure_compare|ConstantTimeCompare|timingSafeEqual|safeCompare|safe_compare|constant_time_compare|SetBasicAuth|HTTPBasicAuth|basic_?auth|sign_?in|log_?in|authenticate)(?=\()|\bjwt\w{0,10}(?:\.|::)(?:encode|decode)|\bauth\s{0,3}=)\s{0,3}\(/gi;
function keysGiven(line) {
  let out = "";
  let from = 0;
  for (const m of line.matchAll(TAKES_KEY)) {
    const open = m.index + m[0].length - 1;
    if (open < from) continue;
    const to = given(line, open);
    // (the whole of what is given, and at once: a call in a call is not gone over a second time)
    const args = line.slice(open + 1, to);
    const both = /compare|equal/i.test(m[0]);
    const first = both ? 0 : args.indexOf(",");
    if (first < 0) continue;
    out += line.slice(from, open + 1 + first) + emptied(args.slice(first), !both && !/jwt/i.test(m[0]));
    from = to;
  }
  return out + line.slice(from);
}

/** A line of code as it may be shown or handed to a coding agent. */
export function hide(text) {
  return keysGiven(known(String(text ?? "")))
    // req.query.key !== "value", r.URL.Query().Get("key") != "value", key.equals("value"), and the other way round
    .replace(new RegExp(`(${HELD}${CLOSED}\\s{0,9}(?:[!=]==?|\\.(?:equals|equalsIgnoreCase|eql\\?|contentEquals)\\()\\s{0,9}[a-z]?)(["'\`])([^"'\`\\n]{4,})\\2`, "gi"), (all, a, q, v, at, line) => (NO_KEY.test(v) || ofCode(line.slice(Math.max(0, at - 120), at + a.length), v) ? all : `${a}${q}${HIDDEN}${q}`))
    .replace(new RegExp(`(["'\`])([^"'\`\\n]{4,})\\1(?=\\s{0,9}(?:[!=]==?\\s{0,9}|\\.(?:equals|equalsIgnoreCase|contentEquals)\\(\\s{0,9})([\\w$.?[\\]("':-]{0,80}?${HELD})(?![\\w$]))`, "gi"), (all, q, v, a) => (NO_KEY.test(v) || ofCode(a, v) ? all : `${q}${HIDDEN}${q}`))
    // const key = "value", key := "value"; a key made of other things is none (`${id}:${n}`)
    .replace(/((?:\b(?:const|let|var|val|final|string)\s{1,9}|\$)key\s{0,9}:?=\s{0,9}|^\s{0,99}key\s{1,9}:?=\s{1,9})(["'`])(?![^"'`\n]*\$\{|\[redacted\])[^"'`\n]{4,}\2/gi, `$1$2${HIDDEN}$2`)
    // ENV NAME value, NAME=value, NAME: value: a setting in capitals has no code behind it
    .replace(new RegExp(`((?:^|\\s)ENV\\s{1,9}\\w{0,40}?${NAMED}\\w{0,20}\\s{1,9})(?![\\s"'\`$[({<=])([^\\s"'\`]{4,})`, "gi"), `$1${HIDDEN}`)
    .replace(/((?<![\w$.-])[A-Z][A-Z0-9_]{0,40}(?:PASSWORD|PASSWD|SECRET|TOKEN|KEY|PASS|PWD)(?:=|:\s{1,9}))(?!(?:true|false|null|none|undefined|required|optional|string|number|boolean|process|self|this|str|int|bytes)\b)([a-z][\w-]{3,})(?![\w.([-])/g, `$1${HIDDEN}`)
    // --password value, ?token=value, key: "value" where it is no name
    .replace(/(\s--(?:pass(?:word|phrase)?|requirepass|token|secret)[\s=]{1,3})(?!id=)([^\s"'`$<{[(-][^\s"'`]{3,})/gi, `$1${HIDDEN}`)
    .replace(/([?&](?:(?:access_?|auth_?)?token|api_?key|key|secret|password|sig(?:nature)?)=)(?![\[$<{%])[^\s"'`&#)]{4,}/gi, `$1${HIDDEN}`)
    .replace(/(\bkey["']?\s{0,9}:\s{0,9})(["'`])(?=[^"'`\n]{0,200}\d)(?=[^"'`\n]{0,200}[a-z])(?=[^"'`\n]{0,200}[A-Z!@#$%^&*+=])[^"'`\s]{10,}\2/g, `$1$2${HIDDEN}$2`)
    // "Bearer value"
    .replace(/(["'`](?:Authorization:\s{0,9})?(?:Bearer|Basic)\s{1,9})(?!(?:token|realm|auth)\b)([\w.~+/=!@#-]{4,})(?=["'`])/gi, `$1${HIDDEN}`)
    // users: { admin: "value" }
    .replace(/(\busers["']?\s{0,9}(?:=>|[:=])\s{0,9}[{[])([^}\n]{0,400})/gi, (_, a, list) => a + list.replace(/((?::|=>)\s{0,9})(["'`])[^"'`\n]{4,}\2/g, `$1$2${HIDDEN}$2`))
    // password: "value", token = 'value'
    .replace(/((?:secret|token|passw(?:or)?d|passphrase|pwd|api_?key|private_?key|access_?key|credentials?|auth|\bpass\b|\bpin\b)\w*["'`\]]*\)?\s*(?::=|=>|[!=]==?|[:=,])\s*)(["'`])[^"'`\n]{4,}\2/gi, `$1$2${HIDDEN}$2`)
    // process.env.JWT_SECRET || "value": what stands in when the setting is missing
    .replace(/((?:secret|token|passw(?:or)?d|passphrase|pwd|_key|apikey)\w*["'`\]!)]*\s*(?:\|\||\?\?|\bor\b)\s*)(["'`])[^"'`\n]+\2/gi, `$1$2${HIDDEN}$2`)
    // the other way round, "value" === password; and what signs or checks: sign(data, "value"), createHmac("sha256", "value")
    .replace(/(["'`])[^"'`\n]{4,}\1(?=\s*[!=]==?\s*[\w$.?[\]]*(?:secret|token|passw(?:or)?d|passphrase|pwd|pin)\b)/gi, `$1${HIDDEN}$1`)
    .replace(/(\b(?:sign|verify|createHmac|createCipheriv|createDecipheriv|timingSafeEqual)\s*\([^\n]{0,300}?,\s*)(["'`])(?!sha\d|md5|hex|base64|utf-?8|HS\d|RS\d|ES\d)[^"'`\n]{4,}\2/gi, `$1$2${HIDDEN}$2`)
    // "...;Pwd=value;...", 'host=x password=value'
    .replace(/([;\s"'](?:pwd|password|accountkey|sharedaccesskey|passphrase)=)(?![\s"'`$[({<])[^\s;"'`,)&]{3,}(?=[;\s"'][\w ]*|$)/gi, (all, a, _i, line) => (/^\s/.test(a) && isCode(all.slice(a.length)) && !/\b(?:host|hostaddr|dbname|user|uid|server)=/i.test(line) ? all : `${a}${HIDDEN}`))
    // NAME=value and "X-Name: value", with no quotes of its own
    .replace(new RegExp(`((?<![\\w-])[\\w-]{0,40}?${NAMED}[\\w-]{0,20}(?:\\s*[=:]\\s*|\\s+is\\s+)(?:basic\\s+|bearer\\s+)?)(?![\\s"'\`$[({<])([^\\s"'\`,;&)}]{4,})`, "gi"), (all, a, v) => (isCode(v) || v === HIDDEN ? all : `${a}${HIDDEN}`))
    // -u name:value, --auth name:value, then -p value, --pass value and their like
    .replace(/((?:^|\s)(?:-u|--user|--auth|--proxy-user)[=\s]*[^\s:"'`]+:)([^\s"'`]{3,})/g, (all, a, v) => (/^\d+$/.test(v) ? all : `${a}${HIDDEN}`))
    .replace(/((?:^|\s)(?:-[puak]|--?(?:pass(?:word|phrase)?|auth|requirepass|token|secret|key))(?:\s+|=)?)([^\s"'`$]{5,})/gi, (all, a, v) => (/\d/.test(v) && !/^[\d:.]+(?:\/(?:tcp|udp))?$/.test(v) && !/^[./]/.test(v) ? `${a}${HIDDEN}` : all))
    // connect(host, user, "value")
    .replace(/(\b(?:mysqli?(?:_real)?_connect|mysqli|PDO|ftp_login|ssh2_auth_password|imap_open|ldap_bind|pymysql\.connect|MySQLdb\.connect)\s*\()([^)\n]*)/gi, (_, a, args) => a + args.split(",").map((x, i) => (i > 1 ? x.replace(/(["'])[^"']+\1/g, `$1${HIDDEN}$1`) : x)).join(","))
    .replace(/(["'`])(?=[^"'`\s]*\d)(?=[^"'`\s]*[A-Za-z])[A-Za-z0-9+/_=.-]{24,}\1/g, (all, q) => (/^.(?:[a-z]+[-_./])*[a-z]+.$|\//.test(all) && !/[A-Za-z0-9+]{32,}/.test(all) ? all : `${q}${HIDDEN}${q}`))
    // a long run that mixes letters and digits, in quotes or not
    .replace(/[A-Za-z0-9+_~-]{14,}={0,2}/g, (w) => (random(w) ? HIDDEN : w));
}

/** A line, read whole, then cut to what is shown. */
export const hideLine = (line) => hide(String(line ?? "").slice(0, READ)).slice(0, SHOW);

/** An address or a route: each part of it that is a key is taken out, the rest is left to be found. */
export const hideWay = (s) => String(s ?? "").split("/").map((p) => (/^[:[*{]/.test(p) ? p : hide(p))).join("/");

/** A file's name: only what is a provider's key without a doubt, so that the file can still be found. */
export const hideFile = (s) => known(String(s ?? ""));
