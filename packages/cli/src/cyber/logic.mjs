// The holes in what a JavaScript or TypeScript app does, rather than in how it handles text: a price the browser
// names, a body saved as it came, a sign-up that picks its own role, a password kept readable, a sign-in key with a
// spare in the code, a paid service anybody can call. web.mjs has the ones where text turns into code.
//
// Invariants:
// - Each rule looks at one route at a time (a request handler, a server action, a procedure, a callable function) and
//   follows a value by the scopes of that file: the `item` of the visitor's list is not the `item` of the database's.
// - What was looked up, recomputed, picked by a schema, compared with something the app knows, or asked of a person who
//   signed in as staff is not named. A value that cannot be followed is not a visitor's.
// - Bounded: a file is read further only when a word a rule needs is in it, and each file is taken apart once.
// base.mjs holds the rules for these rules.

import { importsOf, resolveImport } from "../code.mjs";
import { CLIENT, collector, place, SERVER, TOOLING } from "./base.mjs";
import { exprEnd, mask, namesOf } from "./read.mjs";

/** @type {Record<string, import("./base.mjs").Rule>} */
export const RULES = {
  "price-visitor": {
    title: "A shopper can choose what they pay", score: 82, cwe: ["CWE-472", "CWE-602"],
    why: "The amount you charge comes from the browser, and your server does not check it. Anyone can change it before it is sent and buy the same thing for next to nothing.",
    fix: "Send only the product's id and the quantity. Look the price up on your server (your database, or a Stripe price id) and charge that.",
  },
  "portal-visitor": {
    title: "Anyone can open another customer's billing page", score: 72, cwe: ["CWE-639", "CWE-862"],
    why: "The request itself says whose page to open. Whoever sends another customer's id or email sees their invoices and can cancel their plan.",
    fix: "Take the Stripe customer id from the signed-in person's own record, never from the request.",
  },
  "order-total-visitor": {
    title: "An order is saved with the total the browser sent", score: 52, cwe: ["CWE-472", "CWE-602"],
    why: "The total is taken from the browser as it is, so an order can say it cost less than it did. Refunds, invoices and reports then trust that number.",
    fix: "Add the total up on your server from your own prices, and save that.",
  },
  "role-visitor": {
    title: "A visitor can make themselves an admin", score: 82, cwe: ["CWE-269", "CWE-915"],
    why: "The account's role is taken from what the browser sent. Someone who adds role: \"admin\" to that request gets an admin account.",
    fix: "Set the role yourself (role: \"user\") and change it only in a route that asks for an admin first.",
  },
  "body-saved-user": {
    title: "A visitor can change any field of an account", score: 72, cwe: ["CWE-915"],
    why: "Everything the browser sends is saved on the account as it came. A field your form never shows, like role, plan or credits, is saved too.",
    fix: "Name the fields you accept: const { name, email } = body, or a schema that picks them, and save only those.",
  },
  "body-saved": {
    title: "A visitor can fill in fields your form never shows", score: 45, cwe: ["CWE-915"],
    why: "Everything the browser sends is saved as it came, so the owner or the price of a record can be set along with the rest.",
    fix: "Name the fields you accept, or a schema that picks them, and set the owner from the signed-in person.",
  },
  "plan-visitor": {
    title: "Someone can give themselves a paid plan or credits", score: 70, cwe: ["CWE-602", "CWE-285"],
    why: "The plan or the credits are saved from what the browser sent, and no payment is checked. One changed request is a free upgrade.",
    fix: "Change the plan only in your payment provider's webhook, after its signature is checked.",
  },
  "plan-browser": {
    title: "The page itself sets the plan or the credits in your database", score: 66, cwe: ["CWE-602", "CWE-285"],
    why: "If your page may write that column, so may anyone who opens the browser's tools on it, with any number they like.",
    fix: "Take the right to change that column away from signed-in users, and change it only from server code, after the payment or the use is checked.",
  },
  "cookie-fixed": {
    title: "Anyone can write themselves the cookie that means signed in", score: 78, cwe: ["CWE-565", "CWE-287"],
    why: "The cookie always holds the same word, and the server only looks for that. A person can add it in their own browser and skip the password.",
    fix: "Give each sign-in its own random value kept on your server, or a signed token, and check it on every request.",
  },
  "user-id-visitor": {
    title: "The server believes whoever the browser says it is", score: 66, cwe: ["CWE-639", "CWE-306"],
    why: "The user's id is taken from the request, and nothing checks that the person asking is that user. Anyone can put in another customer's id.",
    fix: "Take the user's id from the signed-in session, never from the body or the address.",
  },
  "action-open": {
    title: "Anyone can change or delete your data here, signed in or not", score: 66, cwe: ["CWE-862", "CWE-306"],
    why: "A function marked \"use server\" can be called by anyone, not only from the page that shows its button. This one changes data and never asks who is calling.",
    fix: "Ask for the signed-in user on its first line, and check the record is theirs before changing it.",
  },
  "procedure-open": {
    title: "Anyone can change or delete your data without signing in", score: 64, cwe: ["CWE-862", "CWE-306"],
    why: "A publicProcedure answers anyone. This one changes data and never asks who is calling.",
    fix: "Use your protected procedure for it, and check the record belongs to the person asking.",
  },
  "sign-secret-code": {
    title: "The key that protects every sign-in is written in the code", score: 74, cwe: ["CWE-798", "CWE-321"],
    why: "Anyone who has seen this code, or guesses the word, can make a sign-in for any user, an admin too.",
    fix: "Make a new long random key (openssl rand -base64 32), keep it in an environment variable, and use it from there.",
  },
  "secret-fallback": {
    title: "When a secret is missing, the app uses one written in the code", score: 62, cwe: ["CWE-798", "CWE-1188"],
    why: "If the setting is ever missing where the app runs, it quietly uses the word in the code. Anyone who knows that word gets in.",
    fix: "Take the spare out and stop the app when the setting is missing: if (!process.env.NAME) throw new Error(\"NAME is not set\").",
  },
  "nosql-visitor": {
    title: "A visitor can change what your database looks for", score: 68, cwe: ["CWE-943"],
    why: "The value goes into the Mongo query as it came. Sending {\"$ne\": null} in place of a word matches every record, which can sign someone in without the right answer.",
    fix: "Make it text first: String(req.body.email), or check the body with a schema. sanitizeFilter in Mongoose stops it everywhere.",
  },
  "password-plain": {
    title: "Passwords are kept as people typed them", score: 78, cwe: ["CWE-256", "CWE-312"],
    why: "One look at the database gives every password, and people use the same one for their email and their bank.",
    fix: "Save bcrypt.hash(password, 12) instead and check with bcrypt.compare. Ask people for a new password after the change.",
  },
  "password-fast-hash": {
    title: "Passwords are scrambled in a way that is quick to guess", score: 56, cwe: ["CWE-916", "CWE-327"],
    why: "MD5 and the SHA family are made to be fast. If the database leaks, someone can try billions of guesses a second, and the simple passwords fall first.",
    fix: "Use bcrypt, scrypt or argon2 for passwords, and move each account over the next time it signs in.",
  },
  "password-code": {
    title: "A password is written in the code", score: 74, cwe: ["CWE-798", "CWE-259"],
    why: "Anyone who sees this file knows it. When the file is part of a page, that is every visitor: the browser downloads the code and shows it to whoever looks.",
    fix: "Choose a new password now. Check it on your server, against a bcrypt hash of it kept in an environment variable.",
  },
  "password-returned": {
    title: "The password column is sent to the browser", score: 60, cwe: ["CWE-200", "CWE-522"],
    why: "The whole user record goes into the answer, and it has the password in it (scrambled or not). Whoever reads the answer can take their time to crack it.",
    fix: "Choose what to send: select: { id: true, name: true, email: true }, or take the password out before answering.",
  },
  "code-returned": {
    title: "The one-time code is sent back to whoever asks for it", score: 78, cwe: ["CWE-200", "CWE-640"],
    why: "The answer holds the same code that was sent to the owner's phone or inbox. Anyone can ask for a code for somebody else's account and read it here.",
    fix: "Answer only that a code was sent.",
  },
  "unserialize-visitor": {
    title: "What a visitor sends is turned back into live code", score: 90, cwe: ["CWE-502"],
    why: "This way of reading data also brings functions back to life, so whoever sends it can run their own code on your server.",
    fix: "Use JSON.parse, or yaml.load with its default schema in js-yaml 4 or later.",
  },
  "run-visitor": {
    title: "What a visitor sends runs on your server", score: 90, cwe: ["CWE-94", "CWE-95"],
    why: "The visitor's own text is run as code. Node's vm module is not a wall: code in it can reach the rest of the server.",
    fix: "Do not run it. If people must run code, do it in a separate sandbox service that holds none of your keys.",
  },
  "template-visitor": {
    title: "A visitor can write the template your server fills in", score: 86, cwe: ["CWE-1336", "CWE-94"],
    why: "Template languages can run code. When the template itself comes from a visitor, that code is theirs.",
    fix: "Keep the template in your own files and pass the visitor's words in as data.",
  },
  "merge-visitor": {
    title: "One request can change how your whole server behaves", score: 55, cwe: ["CWE-1321"],
    why: "What the visitor sends is copied in field by field, and a field called __proto__ reaches every object in the program. A check like user.isAdmin can then be true for everyone.",
    fix: "Skip the fields __proto__, constructor and prototype, or copy only the fields you name.",
  },
  "message-any-origin": {
    title: "Your page obeys messages from any website", score: 46, cwe: ["CWE-346", "CWE-940"],
    why: "Another site can open or frame your page and send it a message, and this code acts on it without looking at who sent it.",
    fix: "Start the listener with: if (event.origin !== \"https://your-site.com\") return.",
  },
  "message-token-any": {
    title: "A sign-in token is handed to whichever site is listening", score: 62, cwe: ["CWE-346", "CWE-200"],
    why: "The message goes to \"*\", so any site that opened this page gets the token and can act as your visitor.",
    fix: "Put your own address in place of \"*\": postMessage(data, \"https://your-site.com\").",
  },
  "model-open": {
    title: "Anyone can run up your bill for language model calls", score: 58, cwe: ["CWE-770", "CWE-306"],
    why: "This route calls a paid model with your key and asks for no sign-in and sets no limit. A script can call it all night.",
    fix: "Ask for a sign-in, or limit calls for each person and address, and set a monthly spending cap at the provider.",
  },
  "model-key-page": {
    title: "A paid service's key is sent to every visitor", score: 84, cwe: ["CWE-200", "CWE-522"],
    why: "The page itself holds the key, so anyone can read it in the browser and spend on your account until you notice.",
    fix: "Make a new key and turn this one off. Call the service from a route on your server, with the key in a variable that does not start with NEXT_PUBLIC_ or VITE_.",
  },
  "sms-open": {
    title: "Anyone can make you send paid text messages", score: 62, cwe: ["CWE-770", "CWE-306"],
    why: "This route texts whatever number it is given, with no sign-in, limit or captcha. Fraud rings use such routes to send to numbers they earn from.",
    fix: "Limit it for each number and address, allow only the countries you serve, and add a captcha.",
  },
  "mail-open": {
    title: "Anyone can send mail in your name", score: 60, cwe: ["CWE-770", "CWE-306"],
    why: "This route sends the visitor's own words to whatever address they give, from your domain. That is all a scammer needs, and your real mail then lands in spam.",
    fix: "Send only to your own address or to the signed-in person, and limit how often it can be called.",
  },
  "upload-own-name": {
    title: "A visitor can put a web page of their own on your site", score: 60, cwe: ["CWE-434"],
    why: "Uploads are saved in a public folder with the ending the visitor gave them. An .html or .svg file then opens on your address and can act as your signed-in visitors.",
    fix: "Allow only the types you need, choose the name and the ending yourself, and serve uploads from storage on another domain.",
  },
  "jwt-none": {
    title: "The server accepts sign-in tokens that nobody signed", score: 88, cwe: ["CWE-347", "CWE-327"],
    why: "Anyone can write such a token and say they are any user.",
    fix: "Verify with your key and name one algorithm: jwt.verify(token, key, { algorithms: [\"HS256\"] }).",
  },
  "electron-node": {
    title: "A web page in your desktop app can control the computer", score: 74, cwe: ["CWE-829", "CWE-94"],
    why: "nodeIntegration gives the website this window opens the same rights as your app. One bad script on that site can read files and run programs.",
    fix: "Set nodeIntegration: false and contextIsolation: true, and offer what the page needs through a preload script.",
  },
  "stack-shown": {
    title: "Error details are shown to visitors", score: 30, cwe: ["CWE-209"],
    why: "The full error text tells a stranger your folder names, your libraries and where the code broke. That helps them plan the next try.",
    fix: "Write the error to your own log, and answer with a short message.",
  },
  "session-cookie-plain": {
    title: "The sign-in cookie may travel without encryption", score: 34, cwe: ["CWE-614"],
    why: "With secure: false the cookie is also sent over plain http, where someone on the same Wi-Fi can read it.",
    fix: "Set secure: process.env.NODE_ENV === \"production\", and httpOnly: true with it.",
  },
  "token-storage": {
    title: "The sign-in token is kept where any script can read it", score: 22, cwe: ["CWE-922"],
    why: "localStorage is open to every script on the page. One bad package or ad script can take the token and stay signed in as the visitor.",
    fix: "Keep it in a cookie with httpOnly, secure and sameSite set by your server.",
  },
};

// ------------------------------------------------------------------------------------------------ a file, taken apart

const JS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;
/** One long route is asked the same question for each call in it: the answers about a text are kept for a while. */
const keep = (f) => {
  const kept = new Map();
  return (t) => {
    let v = kept.get(t);
    if (v === undefined) {
      if (kept.size > 200) kept.clear();
      kept.set(t, (v = f(t)));
    }
    return v;
  };
};
const WORDS = new Set(["if", "for", "while", "switch", "catch", "return", "function", "await", "typeof", "new", "with", "super", "import"]);

/** The file, masked once and shared with the other sets; which names are a visitor's is worked out only when asked. */
function open(repo, file) {
  if (!repo.cache.has(file)) {
    const text = repo.code.files.get(file) ?? "";
    const m = mask(text);
    let names = null;
    repo.cache.set(file, { text, ...m, get names() { return (names ??= namesOf(m.code, m.bare)); } });
  }
  return repo.cache.get(file);
}

/**
 * Where every bracket of a file closes, its functions, and what each name is set to and where that holds:
 * { bare, code, match, around, fns, defs, sets }. `match`: the other end of a bracket (-1: none); `around`: the bracket
 * a position is inside of (-1: none).
 */
function apart(file, f) {
  const { bare, code } = f;
  const n = bare.length;
  const match = new Int32Array(n).fill(-1);
  const around = new Int32Array(n);
  const opens = [];
  const stack = [];
  const other = { ")": "(", "]": "[", "}": "{" };
  for (let i = 0; i < n; i++) {
    const c = bare[i];
    if (c === "(" || c === "[" || c === "{") {
      around[i] = stack.length ? stack.at(-1) : -1;
      stack.push(i);
      opens.push(i);
      continue;
    }
    if (c === ")" || c === "]" || c === "}") {
      // a bracket in a page's words ("1) ...") closes nothing: look back a little, else leave it
      let k = stack.length - 1;
      while (k >= 0 && k > stack.length - 4 && bare[stack[k]] !== other[c]) k--;
      if (k >= 0 && bare[stack[k]] === other[c]) {
        match[i] = stack[k];
        match[stack[k]] = i;
        stack.length = k;
      }
    }
    around[i] = stack.length ? stack.at(-1) : -1;
  }
  const s = { file, text: f.text, bare, code, n, match, around, fns: [], defs: new Map(), sets: new Map(), calls: null };
  functions(s, opens);
  names(s);
  return s;
}

const skipWs = (t, i) => {
  while (i < t.length && /\s/.test(t[i])) i++;
  return i;
};
const backWs = (t, i) => {
  while (i > 0 && /\s/.test(t[i - 1])) i--;
  return i;
};

/** Every function: { name, at, params: [from, to], body: [from, to], arrow, call }; `call`: the bracket it is an argument in. */
function functions(s, opens) {
  const { bare, match } = s;
  const add = (at, params, body, name, arrow) => s.fns.push({ name, at, params, body, arrow, call: s.around[at] >= 0 && bare[s.around[at]] === "(" ? s.around[at] : -1 });
  const bodyAt = (k) => (bare[k] === "{" ? [k + 1, match[k] < 0 ? s.n : match[k]] : [k, exprEnd(bare, k)]);
  for (const i of opens) {
    if (bare[i] !== "(" || match[i] < 0) continue;
    const j = match[i];
    const after = bare.slice(j + 1, j + 300);
    const before = bare.slice(Math.max(0, i - 120), i);
    const arrow = /^\s*(?::[^;=]{1,200}?)?=>\s*/.exec(after);
    if (arrow) {
      const head = /(?:(?<![\w$.])(?:const|let|var)\s+([\w$]+)\s*(?::[^=;]{1,100})?=\s*|([\w$]+)\s*:\s*|(?:exports|module\.exports)\.([\w$]+)\s*=\s*)?(?:async\s*)?(?:<[^()]{1,60}>\s*)?$/.exec(before);
      add(i, [i + 1, j], bodyAt(j + 1 + arrow[0].length), head?.[1] ?? head?.[2] ?? head?.[3] ?? null, true);
      continue;
    }
    const said = /\bfunction\b\s*\*?\s*([\w$]*)\s*(?:<[^()]{1,80}>)?\s*$/.exec(before);
    const method = said ? null : /(?:^|[{},;\n])\s*(?:(?:public|private|protected|static|async|override)\s+)*([\w$]+)\s*(?:<[^()]{1,80}>)?\s*$/.exec(before);
    if (!said && (!method || WORDS.has(method[1]))) continue;
    const body = /^\s*(?::[^;={}]{0,120}(?:<[^;=]{0,160}>)?[^;={}<>]{0,20})?\s*\{/.exec(after);
    if (!body) continue;
    const named = said?.[1] || method?.[1] || /(?:(?:const|let|var)\s+([\w$]+)\s*=|exports\.([\w$]+)\s*=)\s*(?:async\s+)?function\b[^(]*$/.exec(before)?.slice(1).find(Boolean) || null;
    add(i, [i + 1, j], bodyAt(j + body[0].length), named, false);
  }
  for (const m of bare.matchAll(/(?<![\w$.)\]])([A-Za-z_$][\w$]*)\s*=>\s*/g)) {
    if (m[1] === "async") continue;
    add(m.index, [m.index, m.index + m[1].length], bodyAt(m.index + m[0].length), null, true);
  }
  s.fns.sort((a, b) => a.body[0] - b.body[0]);
}

/** The names a pattern sets: [{ name, path, rest, omit }], from `{ a, b: c, d: { e }, f = 1, ...g }` between its braces. */
function pattern(s, a, b, path = []) {
  const { bare, code, match } = s;
  const out = [];
  const taken = [];
  for (let k = skipWs(bare, a); k < b; k = skipWs(bare, k)) {
    if (bare[k] === ",") {
      k++;
      continue;
    }
    const rest = /^\.\.\.\s*([\w$]+)/.exec(bare.slice(k, k + 80));
    if (rest) {
      out.push({ name: rest[1], path, rest: true, omit: taken });
      k += rest[0].length;
      continue;
    }
    const key = /^(?:["']([\w$-]+)["']|([\w$]+))\s*/.exec(code.slice(k, k + 120));
    if (!key) break;
    const name = key[1] ?? key[2];
    taken.push(name);
    let at = k + key[0].length;
    if (bare[at] === ":") {
      at = skipWs(bare, at + 1);
      if (bare[at] === "{" && match[at] > 0) {
        out.push(...pattern(s, at + 1, match[at], [...path, name]));
        at = match[at] + 1;
      } else {
        const to = /^[\w$]+/.exec(bare.slice(at, at + 80));
        if (to) out.push({ name: to[0], path: [...path, name] });
        at += to ? to[0].length : 1;
      }
    } else out.push({ name, path: [...path, name] });
    at = skipWs(bare, at);
    if (bare[at] === "=") at = exprEnd(bare, at + 1);
    k = Math.max(at, k + 1);
  }
  return out;
}

/** Past a type written after a name (`: { amount: number }`): where its `=`, comma or bracket is, or -1. */
function typeEnd(s, k) {
  const { bare, match } = s;
  const from = k;
  for (; k < s.n && k < from + 2000; k++) {
    const c = bare[k];
    if ("([{".includes(c)) {
      if (match[k] < 0) return -1;
      k = match[k];
    } else if (c === "=" && bare[k + 1] === ">") k++;
    else if (c === "=" || c === "," || c === ")") return k;
    else if (c === ";" || c === "}") return -1;
    else if (c === "\n" && bare.slice(from, k).trim() && !/[|&:,<(]\s*$/.test(bare.slice(Math.max(from, k - 40), k)) && !/^\s*[|&=>]/.test(bare.slice(k, k + 80))) return -1;
  }
  return -1;
}

/** The names, params and loops of a file, each with the part of the text it holds in. */
function names(s) {
  const { bare, match, around } = s;
  const def = (d) => {
    if (!s.defs.has(d.name)) s.defs.set(d.name, []);
    s.defs.get(d.name).push(d);
  };
  /** One name or a pattern at `k`: [[{ name, path, rest, omit }], end]. */
  const pat = (k) => {
    if (bare[k] === "{" && match[k] > 0) return [pattern(s, k + 1, match[k]), match[k] + 1];
    if (bare[k] === "[" && match[k] > 0) return [[...bare.slice(k + 1, match[k]).matchAll(/[A-Za-z_$][\w$]*/g)].map((m) => ({ name: m[0], path: null })), match[k] + 1];
    const m = /^[A-Za-z_$][\w$]*/.exec(bare.slice(k, k + 120));
    return m ? [[{ name: m[0], path: [] }], k + m[0].length] : [[], k];
  };
  for (const m of bare.matchAll(/(?<![\w$.])(?:const|let|var)\s+/g)) {
    const [list, end] = pat(m.index + m[0].length);
    if (!list.length) continue;
    let k = skipWs(bare, end);
    const type = bare[k] === ":" ? k + 1 : -1;
    if (type > 0) k = typeEnd(s, type);
    let b = around[m.index];
    let to = s.n;
    let of = null;
    let expr = null;
    if (k >= 0 && bare[k] === "=" && bare[k + 1] !== "=") {
      const from = skipWs(bare, k + 1);
      expr = [from, exprEnd(bare, from)];
    } else if (b >= 0 && bare[b] === "(" && /^of\s/.test(bare.slice(k, k + 3))) of = [k + 3, match[b] < 0 ? s.n : match[b]];
    if (b >= 0 && bare[b] === "(") {
      // a loop's own name holds in the loop
      const after = skipWs(bare, (match[b] < 0 ? s.n : match[b]) + 1);
      to = bare[after] === "{" && match[after] > 0 ? match[after] : exprEnd(bare, after);
    } else {
      while (b >= 0 && bare[b] !== "{") b = around[b];
      if (b >= 0 && match[b] > 0) to = match[b];
    }
    for (const x of list) def({ ...x, at: m.index, a: Math.max(b, 0), b: to, expr, of, type: type > 0 ? [type, k < 0 ? type : k] : null });
  }
  for (const fn of s.fns) {
    let k = skipWs(bare, fn.params[0]);
    for (let i = 0; k < fn.params[1] && i < 8; i++) {
      const lead = /^(?:(?:public|private|readonly)\s+|\.\.\.\s*|@\w+(?:\([^()]*\))?\s*)+/.exec(bare.slice(k, k + 80));
      const [list, end] = pat(k + (lead ? lead[0].length : 0));
      let e = skipWs(bare, end);
      if (bare[e] === "?") e = skipWs(bare, e + 1);
      const type = bare[e] === ":" ? e + 1 : -1;
      if (type > 0) e = typeEnd(s, type);
      if (e < 0) break;
      for (const x of list) def({ ...x, at: fn.at, a: fn.body[0], b: fn.body[1], fn, param: i, expr: null, of: null, type: type > 0 ? [type, e] : null });
      if (bare[e] === "=") e = exprEnd(bare, e + 1);
      if (bare[e] !== ",") break;
      k = skipWs(bare, e + 1);
    }
  }
  for (const m of bare.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*(\+|-|\?\?|\|\|)?=(?![=>])\s*/g)) {
    if (/\b(?:const|let|var)\s+$|:\s*$/.test(bare.slice(Math.max(0, m.index - 8), m.index)) || !s.defs.has(m[1])) continue;
    const d = lookup(s, m[1], m.index);
    if (!d || d.at === m.index) continue;
    const from = m.index + m[0].length;
    (d.sets ??= []).push({ at: m.index, op: m[2] ?? "", expr: [from, exprEnd(bare, from)] });
  }
}

/** What a name stands for at a place: the declaration nearest around it, or null. */
function lookup(s, name, pos) {
  let best = null;
  for (const d of s.defs.get(name) ?? []) {
    if (d.a > pos || pos >= d.b) continue;
    if (!best || d.a > best.a || (d.a === best.a && d.at <= pos)) best = d;
  }
  return best;
}

/** A range without the space, the `await`, the brackets and the `as Type` around it. */
function peel(s, a, b) {
  const { bare, match } = s;
  for (let go = 0; go < 8; go++) {
    a = skipWs(bare, a);
    b = backWs(bare, b);
    if (b <= a) return [a, a];
    const w = /^await\s+/.exec(bare.slice(a, a + 40));
    if (w) {
      a += w[0].length;
      continue;
    }
    if (bare[a] === "(" && match[a] === b - 1) {
      a++;
      b--;
      continue;
    }
    if (bare[b - 1] === "!") {
      b--;
      continue;
    }
    const as = topOp(s, a, b, "as");
    if (as >= 0) {
      b = as;
      continue;
    }
    break;
  }
  return [a, b];
}

/** Where an operator stands at the top of an expression: "as", "?" (a choice), "or" (|| and ??), "sum" (+ - * / % < > = &&). -1: nowhere. */
function topOp(s, a, b, what) {
  const { bare, match } = s;
  for (let k = a; k < b; k++) {
    const c = bare[k];
    if ("([{".includes(c)) {
      if (match[k] < 0 || match[k] > b) return -1;
      k = match[k];
    } else if (c === "`") {
      for (k++; k < b && bare[k] !== "`"; k++) if (bare[k] === "{" && match[k] > 0) k = match[k];
    } else if (what === "as" && c === "a" && /\s/.test(bare[k - 1] ?? "") && /^as\s/.test(bare.slice(k, k + 3))) return k;
    else if (what === "as" && c === "s" && /\s/.test(bare[k - 1] ?? "") && /^satisfies\s/.test(bare.slice(k, k + 10))) return k;
    else if (what === "or" && ((c === "|" && bare[k + 1] === "|") || (c === "?" && bare[k + 1] === "?"))) return k;
    else if (c === "?" && (bare[k + 1] === "?" || bare[k + 1] === ".")) k++;
    else if (what === "?" && c === "?") return k;
    else if (what === "sum" && k > a && /[+\-*/%<>=&]/.test(c)) return k;
  }
  return -1;
}

/** The two values of `x ? y : z` whose `?` is at `q`. */
function sides(s, q, b) {
  let open = 0;
  for (let k = q + 1; k < b; k++) {
    const c = s.bare[k];
    if ("([{".includes(c) && s.match[k] > 0) k = s.match[k];
    else if (c === "?" && (s.bare[k + 1] === "." || s.bare[k + 1] === "?")) k++;
    else if (c === "?") open++;
    else if (c === ":" && open-- === 0) return [[q + 1, k], [k + 1, b]];
  }
  return [[q + 1, b]];
}

/** The keys at the top of an object literal: [{ key, from, to, spread }]; `at`: its `{`. A shorthand key is its own value. */
function keys(s, at) {
  const { bare, code, match } = s;
  const out = [];
  const end = match[at];
  if (bare[at] !== "{" || end < 0) return out;
  for (let k = skipWs(bare, at + 1); k < end; k = skipWs(bare, k)) {
    if (bare[k] === ",") {
      k++;
      continue;
    }
    if (bare.startsWith("...", k)) {
      const to = exprEnd(bare, k + 3);
      out.push({ key: null, from: k + 3, to, spread: true });
      k = Math.max(to, k + 4);
      continue;
    }
    const m = /^(?:async\s+)?(?:["'`]([^"'`\n]{1,60})["'`]|([\w$]+)|\[[^\]\n]{1,80}\])\s*/.exec(code.slice(k, k + 140));
    if (!m) {
      k = Math.max(exprEnd(bare, k + 1), k + 1);
      continue;
    }
    const name = m[1] ?? m[2] ?? null;
    let e = k + m[0].length;
    if (bare[e] === ":") {
      const from = skipWs(bare, e + 1);
      const to = exprEnd(bare, from);
      out.push({ key: name, from, to });
      e = to;
    } else if (bare[e] === "(") e = exprEnd(bare, e);
    else out.push({ key: name, from: k, to: k + (m[2]?.length ?? 0), short: true });
    k = Math.max(e, k + 1);
  }
  return out;
}

/** The arguments of a call whose bracket is at `p`: [[from, to]]. */
function args(s, p) {
  const out = [];
  const end = s.match[p];
  if (end < 0) return out;
  for (let k = skipWs(s.bare, p + 1); k < end && out.length < 8; ) {
    const to = Math.min(exprEnd(s.bare, k, 20_000), end);
    // a line break inside the brackets ends nothing
    let e = to;
    while (e < end && s.bare[e] !== ",") e = Math.min(exprEnd(s.bare, e + 1, 20_000), end);
    out.push([k, e]);
    k = skipWs(s.bare, e + 1);
  }
  return out;
}

/** The calls that follow one another from `k` (just past a value): [{ name, p, to }]; `p`: the call's bracket, or -1. */
function chain(s, k) {
  const out = [];
  for (let go = 0; go < 24; go++) {
    const m = /^\s*(?:!\s*)?(?:\?\.|\.)\s*([\w$]+)\s*(?:<[^()]{1,120}>)?\s*/.exec(s.bare.slice(k, k + 400));
    if (!m) break;
    const p = k + m[0].length;
    if (s.bare[p] === "(" && s.match[p] > 0) {
      out.push({ name: m[1], p, to: s.match[p] + 1 });
      k = s.match[p] + 1;
    } else {
      out.push({ name: m[1], p: -1, to: p });
      k = p;
    }
  }
  return out;
}

/** Where the value that ends at `k` starts: back over names, dots and brackets. */
function valueStart(s, k) {
  for (let go = 0; go < 60; go++) {
    let i = backWs(s.bare, k);
    if (s.bare[i - 1] === "!" || s.bare[i - 1] === "?") i--;
    const c = s.bare[i - 1];
    if ((c === ")" || c === "]") && s.match[i - 1] >= 0) {
      k = s.match[i - 1];
      continue;
    }
    if (c === "." && go) {
      k = i - 1;
      continue;
    }
    const m = /[\w$]+$/.exec(s.bare.slice(Math.max(0, i - 80), i));
    if (!m) return k;
    k = i - m[0].length;
    const dot = backWs(s.bare, k);
    if (s.bare[dot - 1] !== ".") return k;
    k = dot - 1;
  }
  return k;
}

// ------------------------------------------------------------------------------------------------ what a visitor sent

const REQ = "(?:_?req(?:uest)?|(?:c|ctx|context|event|e|evt|args)\\.(?:req|request)|ctx|event)";
/** The body, the query, the path's parts, a form: read from the request in the usual spellings. */
const BODY = new RegExp(`^(?:${REQ}\\.(?:json|formData|parseBody)\\s*(?:<[^()]{1,300}>)?\\(\\s*\\)|(?:readBody|readFormData)\\s*(?:<[^()]{1,300}>)?\\(\\s*\\w+\\s*\\)|(?:_?req(?:uest)?|ctx\\.request)\\.body(?![\\w$]))`);
const TEXT = new RegExp(`^(?:${REQ}\\.(?:text|rawBody)\\b(?:\\(\\s*\\))?|(?:event|evt|e)\\.body(?![\\w$])|(?:_?req(?:uest)?|ctx\\.request)\\.(?:body|rawBody)(?![\\w$]))`);
const QUERY = new RegExp(`^(?:${REQ}\\.(?:query(?:StringParameters)?)(?![\\w$(])|getQuery\\s*(?:<[^()]{1,200}>)?\\(\\s*\\w+\\s*\\))`);
const PARAMS = new RegExp(`^(?:(?:_?req(?:uest)?|ctx|context|event|args|props)\\.(?:params|pathParameters)(?![\\w$]))`);
const PARSES = /(?:^|\.)(?:parse|parseAsync|safeParse|safeParseAsync|validateAsync|validateSync|validate|cast|assert)$/;
/** The value itself after these, as text (a call an object does not have: one would have failed there). */
const AS_TEXT = /^(?:trim|toString|toLowerCase|toUpperCase|normalize|substring|slice|replace|replaceAll|padStart|trimStart|trimEnd|at)$/;
const SAME_LIST = /^(?:filter|slice|sort|reverse|flat|concat|toSorted|values|entries)$/;

/** One step into what a visitor sent: `.data` of a checked result, a field of a body, a field of a field. */
function step(v, name) {
  if (v.fields) return v.fields.get(name) ?? null;
  if (v.safe && (name === "data" || name === "value" || name === "output")) return { ...v, safe: false };
  if (v.safe || name === "length" || name === "size") return null;
  return { ...v, v: "field", key: name, safe: false, omit: undefined };
}

/**
 * What an expression is when it is what the visitor sent, as they sent it, else null: { v: "whole" | "field" | "arg",
 * key, json, parsed, str, num, omit }. `whole`: all of a body, a query or a form; `field`: one value of it; `arg`: what a
 * server action was given; `json`: it may be an object where text is expected; `parsed`: a schema picked it.
 */
function source(s, a, b, deep = 0) {
  [a, b] = peel(s, a, b);
  if (deep > 10 || b <= a) return null;
  const { bare, code, match } = s;
  const q = topOp(s, a, b, "?");
  if (q >= 0) {
    for (const [x, y] of sides(s, q, b)) {
      const v = source(s, x, y, deep + 1);
      if (v) return v;
    }
    return null;
  }
  const or = topOp(s, a, b, "or");
  if (or >= 0) return source(s, a, or, deep + 1);
  if (topOp(s, a, b, "sum") >= 0) return null;
  const t = bare.slice(a, Math.min(b, a + 600));
  let v = null;
  let k = a;
  let m;
  if (bare[a] === "(" && match[a] > 0) {
    // (await req.json()).email
    v = source(s, a + 1, match[a], deep + 1);
    k = match[a] + 1;
  } else if ((m = BODY.exec(t))) {
    v = { v: "whole", key: null, json: !/formData|parseBody/i.test(m[0]), form: /formData|parseBody/i.test(m[0]) };
    k = a + m[0].length;
  } else if ((m = QUERY.exec(t))) {
    v = { v: "whole", key: null, json: false, query: true };
    k = a + m[0].length;
  } else if ((m = PARAMS.exec(t))) {
    v = { v: "whole", key: null, json: false, param: true };
    k = a + m[0].length;
  } else if ((m = /^c\.req\.(query|param|valid|header)\s*\(/.exec(t))) {
    const p = a + m[0].length - 1;
    const key = /^\s*["'`]([^"'`]+)["'`]\s*\)/.exec(code.slice(p + 1, p + 80))?.[1];
    if (m[1] === "header" || match[p] < 0) return null;
    v = m[1] === "valid" ? { v: "whole", key: null, json: true, parsed: true } : key ? { v: "field", key, json: false, str: true, param: m[1] === "param" } : { v: "whole", key: null, json: false, param: m[1] === "param" };
    k = match[p] + 1;
  } else if ((m = /^(?:readValidatedBody|getValidatedQuery)\s*\(/.exec(t))) {
    v = { v: "whole", key: null, json: true, parsed: true };
    k = match[a + m[0].length - 1] + 1;
  } else if ((m = /^getRouterParam\s*\(/.exec(t))) {
    const p = a + m[0].length - 1;
    v = { v: "field", key: /,\s*["'`]([^"'`]+)/.exec(code.slice(p, p + 80))?.[1] ?? "id", json: false, str: true, param: true };
    k = match[p] + 1;
  } else if ((m = /^(?:new URL\([^()]{1,120}\)\.|[\w$]+\??\.)*(?:searchParams|formData|FormData|form|fd|data|body|formdata|params|query)\??\.(?:get|getAll)\s*\(/.exec(t))) {
    const p = a + m[0].length - 1;
    const root = /^[\w$]*/.exec(t)[0];
    const d = /searchParams\??\./.test(m[0]) ? { form: true } : root === m[0].slice(0, m[0].search(/\W/)) ? whatIs(s, root, a, deep + 1) : null;
    if ((!d?.form && !d?.query) || match[p] < 0) return null;
    v = { v: "field", key: /^\s*["'`]([^"'`]+)["'`]/.exec(code.slice(p + 1, p + 80))?.[1] ?? null, json: false, str: true };
    k = match[p] + 1;
  } else if ((m = /^Object\.fromEntries\s*\(|^structuredClone\s*\(/.exec(t))) {
    const p = a + m[0].length - 1;
    if (/searchParams/.test(bare.slice(p, match[p] < 0 ? p : match[p]))) v = { v: "whole", key: null, json: false, query: true };
    else {
      const [x] = args(s, p);
      const inner = x ? source(s, x[0], x[1], deep + 1) : null;
      v = inner?.v === "whole" ? { ...inner, form: false } : null;
    }
    k = match[p] + 1;
  } else if ((m = /^JSON\.parse\s*\(/.exec(t))) {
    const p = a + m[0].length - 1;
    const [x] = args(s, p);
    if (x && isText(s, x[0], x[1], deep + 1)) v = { v: "whole", key: null, json: true };
    k = match[p] + 1;
  } else if ((m = /^(?:String|Number|parseInt|parseFloat|Number\.parseInt|Number\.parseFloat|BigInt)\s*\(/.exec(t))) {
    const p = a + m[0].length - 1;
    const [x] = args(s, p);
    const inner = x ? source(s, x[0], x[1], deep + 1) : null;
    if (inner && inner.v !== "whole") v = { ...inner, v: "field", json: false, ...(m[0].startsWith("String") ? { str: true } : { num: true }) };
    k = match[p] + 1;
  } else if ((m = /^[A-Za-z_$][\w$]*/.exec(t))) {
    // a schema's own answer is still what the visitor sent, with only the fields it names
    const call = /^[\w$.\s]*?[\w$]+\s*(?:<[^()]{1,100}>)?\(/.exec(t);
    const callee = call?.[0].replace(/\s*(?:<[^()]*>)?\($/, "").replace(/\s/g, "");
    if (callee && PARSES.test(callee) && callee !== "JSON.parse" && callee.includes(".")) {
      const p = a + call[0].length - 1;
      const [x] = args(s, p);
      const inner = x ? source(s, x[0], x[1], deep + 1) : null;
      if (inner) v = { ...inner, parsed: true, form: false, safe: /safeParse|validate$/.test(callee) };
      k = match[p] + 1;
    } else {
      v = whatIs(s, m[0], a, deep + 1);
      k = a + m[0].length;
    }
  }
  if (!v || k <= a) return null;
  // the steps after it: .user.email, ["email"], ?.trim()
  while (k < b) {
    k = skipWs(bare, k);
    if (k >= b) break;
    const seg = /^!?\s*(?:\?\.|\.)?\s*(?:\[\s*(?:["'`]([\w$-]+)["'`]|([\w$.]+))\s*\]|(?<=\.\s*)([\w$]+))/.exec(code.slice(k, Math.min(b, k + 120)));
    if (!seg) return bare[k] === "!" && k === b - 1 ? v : null;
    k += seg[0].length;
    const name = seg[1] ?? seg[2] ?? seg[3];
    if (bare[k] === "(") {
      if (match[k] < 0) return null;
      const next = match[k] + 1;
      if (AS_TEXT.test(name) && v.v !== "whole") v = { ...v, v: "field", str: true, json: false };
      else if (SAME_LIST.test(name) || name === "catch") {
        /* the same values */
      } else if (name === "toFixed") v = { ...v, num: true, json: false };
      else return null;
      k = next;
    } else {
      v = step(v, name);
      if (!v) return null;
    }
  }
  return v;
}

/** Whether an expression is the body before it is read: `await req.text()`, `event.body`, or a name for it. */
function isText(s, a, b, deep) {
  [a, b] = peel(s, a, b);
  const or = topOp(s, a, b, "or");
  if (or >= 0) [a, b] = peel(s, a, or);
  const t = s.bare.slice(a, Math.min(b, a + 200));
  if (TEXT.test(t)) return true;
  const d = /^[\w$]+$/.test(t) ? lookup(s, t, a) : null;
  return !!d?.expr && deep < 8 && isText(s, d.expr[0], d.expr[1], deep + 1);
}

/** What a name holds, when it is something a visitor sent. */
function whatIs(s, name, pos, deep) {
  if (deep > 10) return null;
  const d = lookup(s, name, pos);
  if (!d) return name === "searchParams" ? { v: "whole", key: null, json: false, query: true } : null;
  if (d.path === null) return null;
  let base = null;
  if (d.fn) base = given(s, d, deep);
  else if (d.of) {
    const v = source(s, d.of[0], d.of[1], deep + 1);
    base = v && v.v !== "whole" ? { ...v, v: "field", key: null } : null;
  } else {
    let e = d.expr;
    // `let body; try { body = await req.json() }`: what it is set to before this place, the last one
    const last = (d.sets ?? []).filter((x) => x.at < pos && !x.op).at(-1);
    if (last && !(pos >= last.expr[0] && pos < last.expr[1])) e = last.expr;
    if (e && !(pos >= e[0] && pos < e[1])) base = source(s, e[0], e[1], deep + 1);
  }
  if (!base) return null;
  if (d.param !== undefined && base.done) return { ...base, done: false };
  for (const p of d.path) {
    base = step(base, p);
    if (!base) return null;
  }
  return d.rest ? (base.v === "field" ? null : { ...base, omit: d.omit }) : base;
}

const PRIMITIVE = /^\s*(?:string|number|boolean|bigint|Date)\b/;

/** What a function's parameter is given, by the kind of function: a route's params, an action's arguments, a list's items. */
function given(s, d, deep) {
  const { bare, code, around } = s;
  const fn = d.fn;
  const kind = kindOf(s, fn);
  if (kind === "http" || kind === "call") {
    const first = d.path[0];
    if (kind === "call" && d.param === 0) return { v: "whole", key: null, json: true };
    if (first === "params" || first === "searchParams" || first === "query") return { v: "whole", key: null, json: false, param: first === "params", query: first !== "params", safe: false, done: d.path.length === 1 };
    return null;
  }
  if (kind === "given") {
    const got = fn.takes[d.param];
    if (!got?.fields) return got ?? null;
    if (!d.path.length) return got;
    const v = got.fields.get(d.path[0]);
    return v ? { ...v, done: d.path.length === 1 } : null;
  }
  if (kind === "trpc") return d.param === 0 && d.path[0] === "input" ? { v: "whole", key: null, json: true, parsed: true, done: d.path.length === 1 } : null;
  if (kind === "action") {
    const type = d.type ? code.slice(d.type[0], d.type[1]) : "";
    if (/^\s*FormData\b/.test(type) || /^(?:formData|fd)$/i.test(d.name)) return { v: "whole", key: null, json: false, form: true };
    if (/^_?prev|state/i.test(d.name)) return null;
    if (d.path.length) return { v: "whole", key: null, json: true };
    return { v: "arg", key: d.name, json: true, plain: PRIMITIVE.test(type) };
  }
  // a list's own callback: items.map((item) => ...), items.reduce((sum, item) => ...)
  const p = around[fn.at];
  if (p < 0 || bare[p] !== "(") return null;
  const m = /\.\s*(map|forEach|filter|flatMap|some|every|find|reduce)\s*(?:<[^()]{1,120}>)?\s*$/.exec(bare.slice(Math.max(0, p - 160), p));
  if (!m || d.param !== (m[1] === "reduce" ? 1 : 0)) return null;
  const dot = Math.max(0, p - 160) + m.index;
  const v = source(s, valueStart(s, dot), dot, deep + 1);
  return v && v.v !== "whole" ? { ...v, v: "field", key: null } : null;
}

/** A file whose place gives it an address: Next's app and pages folders, SvelteKit, Nuxt. */
const ROUTE_FILE = /(?:^|\/)app\/(?:(.+)\/)?route\.[cm]?[jt]sx?$|(?:^|\/)pages\/(api\/.+)\.[cm]?[jt]sx?$|(?:^|\/)routes\/(?:(.+)\/)?\+(?:page\.)?server\.[cm]?[jt]s$|(?:^|\/)server\/((?:api|routes)\/.+)\.[cm]?[jt]s$/;
const addressOf = (file) => {
  const m = ROUTE_FILE.exec(file);
  return m ? `/${(m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").replace(/\([^)]*\)\/?/g, "")}` : null;
};

/**
 * What a function is to a visitor: "http" a route, "action" a server action, "trpc" a procedure, "call" a callable
 * function, "given" a function of the app's own while a route hands it what it was sent (lend), null.
 */
function kindOf(s, fn) {
  if (fn.kind !== undefined) return fn.kind;
  const { bare, code } = s;
  const params = bare.slice(fn.params[0], fn.params[1]).trim();
  const callee = fn.call >= 0 ? /([\w$.]+)\s*(?:<[^()]{1,120}>)?\s*$/.exec(bare.slice(Math.max(0, fn.call - 160), fn.call))?.[1] ?? "" : "";
  const body = () => bare.slice(fn.body[0], fn.body[1]);
  let kind = null;
  const one = /^(?:([\w$]+)|\{)/.exec(params);
  if (/^['"]use server['"]/.test(code.slice(skipWs(code, fn.body[0]), fn.body[1]).slice(0, 14))) kind = "action";
  else if (s.useServer === undefined) s.useServer = /^\s*["']use server["']/.test(code);
  if (!kind && s.useServer && !ROUTE_FILE.test(s.file) && s.around[fn.at] === -1 && /\bexport\s+(?:default\s+)?(?:async\s+function|const)\b[^\n]*$/.test(bare.slice(Math.max(0, fn.at - 160), fn.at))) kind = "action";
  if (!kind && /(?:^|\.)(?:mutation|query)$/.test(callee) && /[pP]rocedure\b/.test(bare.slice(Math.max(0, fn.call - 3000), fn.call))) kind = "trpc";
  if (!kind && (/(?:^|\.)onCall$/.test(callee) || (fn.name === "authorize" && /^(?:credentials|\{)/.test(params)))) kind = "call";
  if (!kind && /^(?:GET|POST|PUT|PATCH|DELETE)$/.test(fn.name ?? "") && ROUTE_FILE.test(s.file)) kind = "http";
  if (!kind && one) {
    const p = one[1] ?? "";
    if (/^_?req(?:uest)?$/.test(p) || /^_?(?:req|request)\b/.test(params.replace(/^_?err(?:or)?\s*,\s*/, ""))) kind = "http";
    else if (/^(?:c|ctx|context)$/.test(p)) kind = new RegExp(`\\b${p}\\.(?:req|request|json|body|query|params|throw)\\b`).test(body()) ? "http" : null;
    else if (/^(?:event|evt|e|args)$/.test(p)) kind = new RegExp(`(?:readBody|readFormData|getQuery|getRouterParams?|readValidatedBody|createError)\\s*(?:<[^()]*>)?\\(\\s*(?:${p}|\\{)|\\b${p}\\.(?:request|body|queryStringParameters|pathParameters|params|locals)\\b`).test(body()) || /^(?:defineEventHandler|eventHandler|defineCachedEventHandler)$/.test(callee) ? "http" : null;
    else if (!p && /^\{[^}]*\b(?:request|locals|cookies)\b/.test(params)) kind = "http";
  }
  return (fn.kind = kind);
}

/** The route a place is in: the innermost function a visitor can reach, or null. */
function routeAt(s, i) {
  let best = null;
  for (const fn of s.fns) {
    if (fn.body[0] > i) break;
    if (i < fn.body[1] && kindOf(s, fn)) best = fn;
  }
  return best;
}

// ------------------------------------------------------------------------------------------------ what the app does with it

const MONEY = /(?:price|amount|total|cost|subtotal|discount|fee)/i;
const NOT_MONEY = /(?:id|ids|(?<!dis)count|items|pages?|qty|quantity|code|type|name|label|currency|paid|discounted|method|key)$|^(?:is|has)[A-Z_]|_id_|coupon/i;
const isMoney = (key) => !!key && MONEY.test(key) && !NOT_MONEY.test(key);
/** Functions that give back the number they were given, in other clothes. */
const SAME_NUMBER = /^(?:Math\.(?:round|floor|ceil|trunc|max|min|abs)|Number|parseInt|parseFloat|Number\.parse(?:Int|Float)|String|BigInt|new|Big|Decimal|BigNumber|dinero|toFixed|toString|map|reduce|flatMap|filter|forEach|times|mul|multipliedBy|multiply|plus|add|minus|sub|\w*(?:[tT]o|as|in)_?(?:[cC]ents|[mM]inor)\w*|\w*(?:formatAmount|convertTo)\w*)$/;
/** Shops where the visitor is meant to pick the amount: a gift, a top-up, an invoice they pay. */
const OWN_AMOUNT = /donat|\btips?\b|tip_?amount|top_?-?up|deposit|pledge|pay_?-?what|contribut|sponsor|wallet|fund(?:s|ing|rais)|gift|\binvoices?\b(?!_creation)|custom_?-?amount|\bcredits?\b(?!_?-? ?card)|buy_?credits|refill|recharge|payout|withdraw|refund|\bbid\b|\bbids\b|auction|\boffer(?:s|ed)?_?(?:amount|price)?\b|negotiat|quote/i;
const STAFF = /admin|staff|\brole\b|isOwner|permission|superuser|\bmoderator|backoffice|\.role\b|hasRole|internal|\bemployee_?id\b/i;
/** Where the people who sign in are the staff, a customer's id in the address is their work. */
const STAFF_SESSION = /\b(?:session|user|auth|account)\??\.(?:staff|employee|admin|operator)_?[iI]d\b/;
/** A header compared with a secret of the app's own: another program of theirs is asking, not a visitor. */
const OWN_PROGRAM = /headers?\b[^;\n]{0,120}[!=]==?\s*(?:`Bearer \$\{)?\s*(?:process\.env|import\.meta\.env|env|Deno\.env)\b|(?:process\.env|import\.meta\.env)[\w.!\[\]"']{1,60}\s*[!=]==?[^;\n]{0,80}headers?\b/;
/** The database client that skips the row rules is called "admin" too: that is not a check of who asks. */
const ADMIN_CLIENT = /\b\w*(?:supabase|firebase|firestore|db|prisma|sb)_?admin\w*|\badmin(?:Client|Supabase|Db|Auth|App|Firestore|Sdk)\b|\b(?:create|get)\w*Admin(?:Client|Supabase|Db)?\b|\badmin\s*\.\s*(?:firestore|auth|from|database|messaging|storage|credential|initializeApp|apps)\b|firebase-admin/gi;
const forStaff = keep((t) => STAFF.test(t.replace(ADMIN_CLIENT, " ")));
/** The same, where a role is written: the role that is being saved is not a question about who is asking. */
const asksForStaff = keep((t) => forStaff(t.replace(/(?:\b(?:req|request|body|input|data|values|payload|user|params)\.){0,4}\b(?:role|is_?[aA]dmin)\b(?!\s*(?:[!=]==?|\())/g, " ")));
/** The same beside a model call, where `role: "system"` is a part of the chat. */
const forStaffBesideChat = keep((t) => forStaff(t.replace(/\brole\b\s*:/g, " ").replace(/\.role\b/g, " ")));
/** Something looks at the body before it is saved. */
const looks = keep((t) => /(?:validat|sanitiz|pick|allow|whitelist|assertValid|checkSchema|celebrate|zValidator|joi|yup|ajv)/i.test(t.replace(/runValidators/g, "")) || /\bschema\s*:\s*(?:\{[^{}]{0,200}\bbody\b|[A-Za-z_$])/.test(t) || /\.(?:parse|safeParse|parseAsync|safeParseAsync)\s*\(/.test(t.replace(/JSON\.parse/g, "")));

/** The visitor's own amount an expression is worked out from: { name, key } of the first one, or null. */
function moneyIn(s, a, b, deep = 0, seen = new Set()) {
  if (deep > 6) return null;
  const { bare, around } = s;
  for (const m of bare.slice(a, b).matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)((?:\s*!?(?:\?\.|\.)\s*[\w$]+|\s*\[\s*["'`\w ]+\s*\])*)/g)) {
    const at = a + m.index;
    let end = at + m[0].length;
    if (/^(?:await|new|return|const|let|var|typeof|as|true|false|null|undefined|Math|Number|JSON|Object)$/.test(m[1])) continue;
    // a key of an object, not a value
    if (/^\s*:(?!:)/.test(bare.slice(end, end + 6)) && /[{,]\s*$/.test(bare.slice(Math.max(0, at - 6), at))) continue;
    // inside a call that may look the number up: only the ones that pass it on count
    let ok = true;
    for (let p = around[at]; p >= a && ok; p = around[p]) {
      if (bare[p] !== "(") continue;
      const callee = /([\w$]+(?:\.[\w$]+)?)\s*$/.exec(bare.slice(Math.max(a, p - 60), p))?.[1];
      if (callee && !SAME_NUMBER.test(callee) && !SAME_NUMBER.test(callee.split(".").at(-1))) ok = false;
    }
    // an index looks a value up: PRICES[body.plan]
    if (ok && around[at] >= a && bare[around[at]] === "[" && /[\w$)\]]$/.test(bare.slice(Math.max(a, around[at] - 1), around[at]))) ok = false;
    if (!ok) continue;
    if (bare[skipWs(bare, end)] === "(") {
      // the last word is a call on the value: amount.toFixed(2)
      const last = /(?:\?\.|\.)\s*[\w$]+$/.exec(m[0]);
      if (!last) continue;
      end -= last[0].length;
    }
    const v = source(s, at, end);
    if (v) {
      if (v.v !== "whole" && isMoney(v.key)) return { name: s.code.slice(at, end), key: v.key, root: m[1], last: s.code.slice(at, end).split(/[.?[]/).filter(Boolean).at(-1).replace(/["'`\]]/g, "") };
      continue;
    }
    // a name worked out before: const total = items.reduce(...), total += item.price * item.quantity
    const d = lookup(s, m[1], at);
    if (!d || seen.has(d) || d.fn || d.of) continue;
    seen.add(d);
    const path = m[2].replace(/[\s!?]/g, "").split(/[.[]/).filter(Boolean);
    let e = d.expr;
    if (path.length && e && bare[e[0]] === "{") {
      const k = keys(s, e[0]).find((x) => x.key === path[0]);
      if (!k) continue;
      e = [k.from, k.to];
    } else if (path.length || d.path === null || d.path.length) continue;
    const later = (d.sets ?? []).filter((x) => x.at < at);
    // set again from something the app knows: the visitor's number is gone
    const last = later.filter((x) => !x.op).at(-1);
    if (last) e = last.expr;
    for (const [x, y] of [e, ...later.filter((x) => x.op === "+" || x.op === "-").map((x) => x.expr)].filter(Boolean)) {
      if (at >= x && at < y) continue;
      const hit = moneyIn(s, x, y, deep + 1, seen);
      if (hit) return { ...hit, via: [...(hit.via ?? []), m[1]] };
    }
  }
  return null;
}

/** Whether a route compares the visitor's number with one the app knows, or looks for it on a list. */
function compared(text, hit) {
  for (const n of new Set([hit.last, hit.key, ...(hit.via ?? [])])) {
    const x = n.replace(/\$/g, "\\$");
    if (new RegExp(`(?<![\\w$])${x}\\b[\\s)]*(?:!==?|===?|<=?|>=?)\\s*\\(?\\s*(?!null\\b|undefined\\b|NaN\\b|MIN|MAX|min[A-Z_]|max[A-Z_])[A-Za-z_$]`).test(text)) return true;
    if (new RegExp(`(?<!typeof\\s)(?<![\\w$.])(?!MIN|MAX|min[A-Z_]|max[A-Z_]|typeof\\b)[A-Za-z_$][\\w$.\\])]*\\s*(?:!==?|===?|(?<!=)<=?|(?<!=)>=?)\\s*(?:[\\w$]+\\.|[\\w$.]+\\()*${x}\\b`).test(text)) return true;
    if (new RegExp(`(?:includes|has|indexOf|get)\\(\\s*(?:[\\w$]+\\.|Number\\()*${x}\\b|[\\w$]\\[\\s*(?:[\\w$]+\\.)*${x}\\s*\\]|Math\\.abs\\([^)\\n]*\\b${x}\\b|(?:verify|validate|check(?!_?out)|assert|confirm|recalc|recompute)\\w{0,40}\\([^)\\n]{0,300}\\b${x}\\b`, "i").test(text)) return true;
  }
  return false;
}

/** An object handed to a database that holds everything the visitor sent: { omit, after } or null. */
function everything(s, a, b, deep = 0) {
  [a, b] = peel(s, a, b);
  if (b <= a || deep > 5) return null;
  if (s.bare[a] === "{" && s.match[a] === b - 1) {
    const list = keys(s, a);
    for (const [i, k] of list.entries()) {
      if (k.spread || k.key === "$set" || k.key === "$setOnInsert" || k.key === "$push") {
        const v = everything(s, k.from, k.to, deep + 1);
        if (v) return { ...v, after: [...(v.after ?? []), ...list.slice(i + 1).map((x) => x.key).filter(Boolean)] };
      }
    }
    return null;
  }
  if (s.bare[a] === "[" && s.match[a] === b - 1) return everything(s, a + 1, exprEnd(s.bare, a + 1), deep + 1);
  const v = source(s, a, b);
  if (v) return !v.parsed && !v.param && ((v.v === "whole" && !v.query) || (v.v === "arg" && !v.plain)) ? { omit: v.omit ?? [], after: [] } : null;
  const d = /^[\w$]+$/.test(s.bare.slice(a, b)) ? lookup(s, s.bare.slice(a, b), a) : null;
  return d?.expr && !d.path?.length && s.bare[d.expr[0]] === "{" ? everything(s, d.expr[0], d.expr[1], deep + 1) : null;
}

const NOT_MODEL = /^(?:Object|Array|Promise|Math|JSON|Date|Number|String|Reflect|Map|Set|Symbol|Buffer|URL|Response|NextResponse|Request|Intl|Stripe|React|Error|Schema|Types|Zod|Yup|Joi|Router|Storage|Email|Logger|Cache|Redis|Alert|Notifications?|FileSystem|SecureStore|Animated|StyleSheet|Platform)$/;
const VERB = { create: "create", createMany: "create", createManyAndReturn: "create", insertMany: "create", insertOne: "create", bulkCreate: "create", insert: "create", add: "create", update: "update", updateMany: "update", updateOne: "update", replaceOne: "update", upsert: "upsert", findByIdAndUpdate: "update", findOneAndUpdate: "update", findOneAndReplace: "update", set: "update", delete: "delete", deleteMany: "delete", deleteOne: "delete", findByIdAndDelete: "delete", findByIdAndRemove: "delete", findOneAndDelete: "delete", findOneAndRemove: "delete", destroy: "delete", findUnique: "read", findUniqueOrThrow: "read", findFirst: "read", findFirstOrThrow: "read", findMany: "read", findOne: "read", find: "read", findById: "read", findByPk: "read", findAll: "read", count: "read", countDocuments: "read", exists: "read", select: "read" };
const ops = Object.keys(VERB).join("|");
// (it may start at every dot of a long chain of names, so only a few names are read in front)
const PRISMA = new RegExp(`(?<![\\w$])((?:[\\w$]+\\.){0,6}(?:\\w*[pP]risma\\w*|db|DB|tx|trx|orm|database)(?:\\(\\))?)\\.(?:query\\.)?([a-zA-Z]\\w*)\\.(${ops})\\s*(?:<[^()]{1,120}>)?\\(`, "g");
const MODEL = new RegExp(`(?<![\\w$.])([A-Z]\\w*)\\.(${ops})\\s*(?:<[^()]{1,120}>)?\\(`, "g");
const NATIVE = /\.\s*(insertOne|insertMany|updateOne|updateMany|replaceOne|findOneAndUpdate|findOneAndReplace|deleteOne|deleteMany|findOneAndDelete|findOne|find|countDocuments)\s*(?:<[^()]{1,120}>)?\(/g;

/**
 * The database calls of a file: [{ at, lib, table, op, data: [[from, to]], where: [from, to] | null, eqs, call }].
 * `lib`: prisma, drizzle, supabase, mongo, firestore, knex; `where` an object for prisma and mongo, else the condition's own
 * text; `eqs`: supabase's .eq() pairs [{ key, from, to }].
 */
function dbCalls(s) {
  if (s.calls) return s.calls;
  const { bare, code, match } = s;
  const out = [];
  const add = (c) => out.push({ data: [], where: null, eqs: [], ...c });
  const text = (p) => /^\s*["'`]([\w.$-]+)["'`]/.exec(code.slice(p + 1, p + 90))?.[1] ?? null;
  if (/(?:prisma\w*|\b(?:db|tx|trx|orm|database))(?:\(\))?\./i.test(bare)) for (const m of bare.matchAll(PRISMA)) {
    const p = m.index + m[0].length - 1;
    const [x] = args(s, p);
    if (!x && VERB[m[3]] === "read" && /[pP]risma/.test(m[1])) {
      add({ at: m.index, lib: "prisma", table: m[2], op: "read", verb: m[3], call: [m.index, match[p] + 1], picks: false, many: true });
      continue;
    }
    if (!x || bare[x[0]] !== "{") continue;
    const list = keys(s, x[0]);
    const of = (k) => list.filter((y) => y.key === k).map((y) => [y.from, y.to]);
    if (!list.some((y) => /^(?:where|data|create|update|select|include|columns|with|orderBy|take)$/.test(y.key ?? ""))) continue;
    add({ at: m.index, lib: "prisma", table: m[2], op: VERB[m[3]], verb: m[3], data: [...of("data"), ...of("create"), ...of("update")], where: of("where")[0] ?? null, picks: list.some((y) => /^(?:select|omit|columns)$/.test(y.key ?? "")), call: [m.index, match[p] + 1], many: m[3] === "findMany" });
  }
  if (/mongo|Schema\b|sequelize|DataTypes/i.test(s.text) || s.mongo) {
    for (const m of bare.matchAll(MODEL)) {
      if (NOT_MODEL.test(m[1]) || !s.mongo) continue;
      const p = m.index + m[0].length - 1;
      const list = args(s, p);
      const verb = m[2];
      const byId = /ById|ByPk/.test(verb);
      const op = VERB[verb];
      const data = op === "create" ? list.slice(0, 1) : op === "update" || op === "upsert" ? (verb === "update" && list[1] && /\bwhere\b/.test(bare.slice(...list[1])) ? list.slice(0, 1) : list.slice(1, 2)) : [];
      add({ at: m.index, lib: "mongo", table: m[1], op, verb, data, where: op === "create" ? null : (list[0] ?? null), byId, call: [m.index, match[p] + 1], picks: chain(s, match[p] + 1).some((c) => c.name === "select" || c.name === "lean") || list.length > 1 });
    }
    for (const m of bare.matchAll(/\bnew\s+([A-Z]\w*)\s*\(/g)) {
      const p = m.index + m[0].length - 1;
      const [x] = args(s, p);
      if (!x || !s.mongo || NOT_MODEL.test(m[1]) || !/\.save\s*\(/.test(bare.slice(p, p + 3000))) continue;
      add({ at: m.index, lib: "mongo", table: m[1], op: "create", verb: "new", data: [x], call: [m.index, match[p] + 1] });
    }
    for (const m of bare.matchAll(NATIVE)) {
      const from = valueStart(s, m.index);
      let head = code.slice(from, m.index);
      const d = /^[\w$]+$/.test(head) ? lookup(s, head, from) : null;
      if (d?.expr) head = code.slice(d.expr[0], Math.min(d.expr[1], d.expr[0] + 200));
      const table = /\.collection\s*(?:<[^()]*>)?\(\s*["'`]([\w.-]+)["'`]/.exec(head)?.[1];
      if (!table) continue;
      const p = m.index + m[0].length - 1;
      const list = args(s, p);
      const op = VERB[m[1]];
      add({ at: from, lib: "mongo", table, op, verb: m[1], data: op === "create" ? list.slice(0, 1) : op === "update" ? list.slice(1, 2) : [], where: op === "create" ? null : (list[0] ?? null), call: [from, match[p] + 1], picks: list.length > 1 });
    }
  }
  // supabase: .from("orders").update({ ... }).eq("id", id)
  for (const m of bare.matchAll(/\.\s*from\s*\(\s*["'`]/g)) {
    const p = bare.indexOf("(", m.index);
    const table = text(p);
    if (!table || match[p] < 0) continue;
    const next = chain(s, match[p] + 1);
    const verb = next.find((c) => /^(?:insert|update|upsert|delete|select)$/.test(c.name) && c.p > 0);
    if (!verb) continue;
    const eqs = next.filter((c) => c.name === "eq" || c.name === "match" || c.name === "in").map((c) => ({ key: text(c.p), from: args(s, c.p)[1]?.[0] ?? c.p, to: args(s, c.p)[1]?.[1] ?? c.p, name: c.name }));
    const from = valueStart(s, m.index);
    add({ at: from, lib: "supabase", table, op: VERB[verb.name], verb: verb.name, data: verb.name === "select" || verb.name === "delete" ? [] : args(s, verb.p).slice(0, 1), eqs, root: code.slice(from, m.index), call: [from, next.at(-1).to], picks: true });
  }
  // drizzle and kysely: db.update(users).set({ ... }).where(eq(users.id, id)); db.select().from(users).where(...)
  for (const m of bare.matchAll(/(?<![\w$])(?:[\w$]+\.){0,6}(?:\w*[dD]b|tx|trx|database|drizzle)(?:\(\s*\))?\s*\.\s*(insert|update|delete|insertInto|updateTable|deleteFrom|select)\s*\(/g)) {
    const p = m.index + m[0].length - 1;
    if (match[p] < 0) continue;
    const next = chain(s, match[p] + 1);
    let table = /^\s*(?:schema\.)?["'`]?([\w$]+)["'`]?\s*\)?$/.exec(code.slice(p + 1, match[p]))?.[1] ?? null;
    const picks = m[1] === "select" && !!code.slice(p + 1, match[p]).trim();
    if (m[1] === "select") {
      const f = next.find((c) => c.name === "from" && c.p > 0);
      table = f ? code.slice(f.p + 1, f.to - 1).trim().replace(/^schema\./, "").replace(/["'`]/g, "") : null;
    }
    if (!table || !/^[\w$]+$/.test(table)) continue;
    const put = next.find((c) => /^(?:values|set)$/.test(c.name) && c.p > 0);
    const where = next.find((c) => c.name === "where" && c.p > 0);
    if (!put && !where && m[1] !== "delete" && m[1] !== "select") continue;
    const op = /^insert/.test(m[1]) ? "create" : /^update/.test(m[1]) ? "update" : /^delete/.test(m[1]) ? "delete" : "read";
    add({ at: m.index, lib: "drizzle", table, op, verb: m[1], data: put ? args(s, put.p).slice(0, 1) : [], where: where ? [where.p + 1, where.to - 1] : null, call: [m.index, next.length ? next.at(-1).to : match[p] + 1], picks, many: true });
  }
  // knex: db("users").where({ id }).update({ ... })
  for (const m of bare.matchAll(/(?<![\w$.])(?:knex|db|trx)\s*\(\s*["'`]/g)) {
    const p = bare.indexOf("(", m.index);
    const table = text(p);
    if (!table || match[p] < 0) continue;
    const next = chain(s, match[p] + 1);
    const verb = next.find((c) => /^(?:insert|update|del|delete|select|first)$/.test(c.name) && c.p > 0);
    if (!verb) continue;
    const where = next.find((c) => c.name === "where" && c.p > 0);
    add({ at: m.index, lib: "knex", table, op: { insert: "create", update: "update", del: "delete", delete: "delete" }[verb.name] ?? "read", verb: verb.name, data: /insert|update/.test(verb.name) ? args(s, verb.p).slice(0, 1) : [], where: where ? [where.p + 1, where.to - 1] : null, call: [m.index, next.at(-1).to], picks: verb.name === "select" });
  }
  // firestore on the server: db.collection("users").doc(id).update({ ... })
  for (const m of bare.matchAll(/\.\s*collection\s*\(\s*["'`]/g)) {
    const p = bare.indexOf("(", m.index);
    const table = text(p);
    if (!table || match[p] < 0) continue;
    const next = chain(s, match[p] + 1);
    const verb = next.find((c) => /^(?:set|update|add|delete|get|create)$/.test(c.name) && c.p > 0);
    if (!verb || (!next.some((c) => c.name === "doc") && verb.name !== "add")) continue;
    const doc = next.find((c) => c.name === "doc" && c.p > 0);
    const from = valueStart(s, m.index);
    add({ at: from, lib: "firestore", table, op: { set: "update", update: "update", add: "create", create: "create", delete: "delete", get: "read" }[verb.name], verb: verb.name, data: /set|update|add|create/.test(verb.name) ? args(s, verb.p).slice(0, 1) : [], doc: doc ? args(s, doc.p)[0] ?? null : null, call: [from, next.at(-1).to], picks: false });
  }
  if (/getRepository|\bRepository\s*</.test(bare)) repositoryCalls(s, add);
  sqlCalls(s, add);
  return (s.calls = out.sort((a, b) => a.at - b.at));
}

/** TypeORM: `getRepository(User).findOneBy({ id })`, a name set to one, or one a class is given (`users: Repository<User>`). */
function repositoryCalls(s, add) {
  const { bare, match } = s;
  const of = new Map();
  for (const m of bare.matchAll(/(?<![\w$.])([\w$]+)\s*(?::[^=;\n]{1,80})?=\s*[\w$.\s]{0,80}\bgetRepository\s*\(\s*([A-Z]\w*)\s*\)\s*(?![.\s]*\w)/g)) of.set(m[1], m[2]);
  for (const m of bare.matchAll(/(?<![\w$.])([\w$]+)\s*:\s*Repository\s*<\s*([A-Z]\w*)\s*>/g)) of.set(m[1], m[2]);
  for (const m of bare.matchAll(/(?:\bgetRepository\s*\(\s*([A-Z]\w*)\s*\)|(?<![\w$.])(?:this\.)?([\w$]+))\s*\.\s*(find|findBy|findOne|findOneBy|findOneOrFail|findOneByOrFail|update|delete|softDelete|save|insert|create|merge)\s*\(/g)) {
    const table = m[1] ?? of.get(m[2]);
    const p = m.index + m[0].length - 1;
    if (!table || match[p] < 0) continue;
    const list = args(s, p);
    const verb = m[3];
    const op = /^find/.test(verb) ? "read" : /elete$/.test(verb) ? "delete" : /^(?:update|merge)$/.test(verb) ? "update" : "create";
    const first = list[0] ?? null;
    const isObject = !!first && bare[first[0]] === "{";
    let where = op === "create" || verb === "merge" ? null : first;
    let picks = false;
    if (/^find(?:One|OneOrFail)?$/.test(verb) && isObject) {
      const own = keys(s, first[0]);
      const w = own.find((k) => k.key === "where");
      where = w ? [w.from, w.to] : null;
      picks = own.some((k) => k.key === "select");
    }
    add({ at: m.index, lib: "typeorm", table, op, verb, data: op === "create" ? list.slice(0, 1) : op === "update" ? list.slice(1, 2) : [], where, byId: !!where && !isObject, picks, many: /^find(?:By)?$/.test(verb), call: [m.index, match[p] + 1] });
  }
}

/**
 * SQL written out, with its values beside it: query("... $1", [a, b]), prepare("... ?").bind(a, b), sql`... ${a}`. Its
 * columns and what each is given go the same way as an object's keys: `sets` written, `eqs` asked for.
 */
function sqlCalls(s, add) {
  const { bare, code, match } = s;
  for (const m of code.matchAll(/(["'`])\s*(SELECT|INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s/gi)) {
    const at = m.index;
    if (bare[at] !== m[1]) continue;
    let end = at + 1;
    if (m[1] === "`") for (; end < s.n && bare[end] !== "`"; end++) end = bare[end] === "{" && match[end] > 0 ? match[end] : end;
    else end = bare.indexOf(m[1], at + 1);
    if (end < 0 || end - at > 6000) continue;
    const t = code.slice(at + 1, end);
    const table = /^\s*(?:SELECT\s[\s\S]{0,2000}?\bFROM|INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+(?:["`]?\w+["`]?\.)?["`]?(\w+)/i.exec(t)?.[1];
    if (!table) continue;
    // the values beside it, in order
    let vals = [];
    let k = skipWs(bare, end + 1);
    if (bare[k] === ",") {
      k = skipWs(bare, k + 1);
      if (bare[k] === "[") vals = args(s, k);
    } else if (bare[k] === ")") {
      const next = chain(s, k + 1).find((c) => /^(?:bind|run|get|all|first|execute|values)$/.test(c.name) && c.p > 0);
      const list = next ? args(s, next.p) : [];
      vals = list.length === 1 && bare[list[0][0]] === "[" ? args(s, list[0][0]) : list;
    }
    const nth = (i) => t.slice(0, i).split("?").length - 1;
    /** What a column is given at offset `i` of the text: a place in the file, or null for a fixed word. */
    const valueAt = (i) => {
      const x = /^\s*(?:\?(\d*)|\$(\d+)|\$\{)/.exec(t.slice(i, i + 40));
      if (!x) return null;
      if (x[0].endsWith("{")) return [at + 1 + i + x[0].length, match[at + i + x[0].length]];
      return vals[x[2] ? Number(x[2]) - 1 : x[1] ? Number(x[1]) - 1 : nth(i)] ?? null;
    };
    const pairs = (a, b) => [...t.slice(a, b).matchAll(/(?:\w+\.)?["`]?(\w+)["`]?\s*=(?=\s*(?:\?|\$))/g)].map((x) => [x[1], valueAt(a + x.index + x[0].length)]).filter((x) => x[1]).map(([key, [from, to]]) => ({ key, from, to }));
    const w = t.search(/\bWHERE\b/i);
    const sets = [];
    if (/^\s*INSERT/i.test(t)) {
      const x = /\(([^()]*)\)\s*VALUES\s*\(/i.exec(t);
      if (x) {
        const cols = x[1].split(",").map((c) => c.trim().replace(/["`]/g, ""));
        let i = x.index + x[0].length;
        for (const col of cols) {
          const v = valueAt(i);
          if (v) sets.push({ key: col, from: v[0], to: v[1] });
          let d = 0;
          for (; i < t.length && !(d === 0 && (t[i] === "," || t[i] === ")")); i++) d += "({".includes(t[i]) ? 1 : ")}".includes(t[i]) ? -1 : 0;
          i++;
        }
      }
    } else if (/^\s*UPDATE/i.test(t)) sets.push(...pairs(0, w < 0 ? t.length : w));
    const eqs = w < 0 ? [] : pairs(w, t.length);
    // more is asked than these: another condition, a join, a fixed word
    if (w >= 0 && (t.slice(w).match(/\b(?:AND|OR)\b/gi) ?? []).length + 1 !== eqs.length || /\bJOIN\b/i.test(t)) eqs.push({ key: "...", from: -1, to: -1 });
    add({ at, lib: "sql", table, op: /^\s*S/i.test(t) ? "read" : /^\s*I/i.test(t) ? "create" : /^\s*U/i.test(t) ? "update" : "delete", verb: "sql", sets, eqs, picks: !/\b(?:select|returning)\s+(?:\w+\.)?\*/i.test(t), call: [at, end + 1] });
  }
}

/** The fields a call writes, by name, also through an object with a name of its own: [{ key, from, to }]. */
function written(s, call) {
  if (call.sets) return call.sets;
  const out = [];
  const into = (a, b, deep) => {
    [a, b] = peel(s, a, b);
    if (s.bare[a] === "[") a = skipWs(s.bare, a + 1);
    if (s.bare[a] === "{") {
      for (const k of keys(s, a)) {
        if (k.key === "$set" || k.key === "$setOnInsert") into(k.from, k.to, deep + 1);
        else if (!k.spread) out.push(k);
        else if (deep < 3) into(k.from, k.to, deep + 1);
      }
      return;
    }
    const d = /^[\w$]+$/.test(s.bare.slice(a, b)) ? lookup(s, s.bare.slice(a, b), a) : null;
    if (d?.expr && !d.path?.length && deep < 3) into(d.expr[0], d.expr[1], deep + 1);
  };
  for (const [a, b] of call.data) into(a, b, 0);
  return out;
}

// ------------------------------------------------------------------------------------------------ what the project has

const one = (t) => t.toLowerCase().replace(/_/g, "").replace(/(?:ies)$/, "y").replace(/s$/, "");
const PEOPLE = /^(?:auth\.)?(?:users?|profiles?|user_?profiles?|accounts?|members?|admins?|staff|employees?|customers?|teachers?|students?|authors?|sellers?|vendors?)(?:_?(?:table|model|schema))?$/i;
const PLANS = /^(?:user_?)?(?:subscriptions?|credits?|plans?|wallets?|balances?|licen[cs]es?|memberships?|entitlements?|organi[sz]ations?|workspaces?|teams?|tenants?|compan(?:y|ies)|usage)(?:_?table)?$/i;
const OWNER = /^(?:user|owner|author|created_?by|creator|customer|member|account|seller|profile|teacher|student|org|organi[sz]ation|workspace|team|tenant|company)(?:_?id|_?email)?$/i;
const RANK = /^(?:role|roles|is_?admin|is_?super_?admin|is_?staff|admin|permissions?|user_?role)$/i;
const PLAN = /^(?:plan|tier|is_?pro|is_?premium|is_?paid|is_?subscribed|premium|subscription(?:_?(?:status|plan|tier|type))?|credits?|(?:credits?|token|tokens|coins?)_?(?:balance|remaining|left)|balance|coins|membership)$/i;
const SECRET_COLUMN = /^(?:password|pass|passwd|pwd|password_?hash|hashed_?password|hash(?:ed)?_?pass(?:word)?)$/i;

/** The parts of a bracket at `at`, split at its own commas, comments left out: a schema's fields, a table's columns. */
function pieces(t, at) {
  const out = [];
  let d = 0;
  let from = at + 1;
  let word = "";
  const stop = Math.min(t.length, at + 12_000);
  for (let i = at; i < stop; i++) {
    const c = t[i];
    const pair = t.slice(i, i + 2);
    if (pair === "//" || pair === "--" || pair === "/*") {
      const end = t.indexOf(pair === "/*" ? "*/" : "\n", i);
      word += t.slice(from, i);
      if (end < 0) break;
      i = pair === "/*" ? end + 1 : end;
      from = i + 1;
    } else if (c === '"' || c === "'" || c === "`") {
      const end = t.indexOf(c, i + 1);
      if (end < 0) break;
      i = end;
    } else if ("{[(".includes(c)) d++;
    else if ("}])".includes(c) && --d > 0) continue;
    else if (d === 0 || (c === "," && d === 1)) {
      const x = (word + t.slice(from, i)).trim();
      if (x) out.push(x);
      word = "";
      from = i + 1;
      if (d === 0) break;
    }
  }
  return out;
}

/** The columns of each table the project's own files describe: Map(singular name -> { keys: Set, text }). */
function tables(repo) {
  const all = new Map();
  const add = (name, list, text) => {
    const k = one(name);
    if (!all.has(k)) all.set(k, { keys: new Set(), text: "" });
    const t = all.get(k);
    for (const x of list) t.keys.add(x);
    t.text += text.slice(0, 6000);
  };
  const sql = (text) => {
    for (const m of text.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:["`]?\w+["`]?\.)?["`]?(\w+)["`]?\s*\(/gi)) {
      const cols = pieces(text, m.index + m[0].length - 1);
      add(m[1], cols.map((x) => /^["`]?(\w+)["`]?\s+\w+/.exec(x)?.[1]).filter((x) => x && !/^(?:primary|foreign|unique|constraint|check|key|index)$/i.test(x)), cols.join("\n"));
    }
  };
  for (const [p, text] of repo.conf) {
    if (/\.prisma$/.test(p)) {
      for (const m of text.matchAll(/^model\s+(\w+)\s*\{([^}]*)\}/gm)) {
        const cols = [...m[2].matchAll(/^[ \t]*(\w+)\s+[\w[\]?]+/gm)].map((x) => x[1]);
        add(m[1], cols, m[2]);
        // db.user, and the table's own name when it has another
        const map = /@@map\("([^"]+)"\)/.exec(m[2])?.[1];
        if (map) add(map, cols, m[2]);
      }
    } else if (/\.sql$/.test(p)) sql(text);
  }
  for (const [p, text] of repo.code.files) {
    if (JS.test(p) && /create table/i.test(text)) sql(text);
    if (/(?:pg|mysql|sqlite)Table\s*\(/.test(text)) for (const m of text.matchAll(/(?:const\s+(\w+)\s*=\s*)?\w*Table\s*\(\s*["'`](\w+)["'`]\s*,\s*(?:\(\w*\)\s*=>\s*\(?)?\{/g)) {
      const body = text.slice(m.index + m[0].length, m.index + m[0].length + 4000).split(/\n\s{0,2}\}/)[0];
      const cols = [...body.matchAll(/^[ \t]*(\w+)\s*:/gm)].map((x) => x[1]);
      for (const n of new Set([m[1], m[2]].filter(Boolean))) add(n, cols, body);
    }
    if (/\bSchema\s*(?:<[^>]*>)?\s*\(\s*\{/.test(text) && /mongoose/.test(text)) {
      const name = /\bmodel\s*(?:<[^()]*>)?\s*\(\s*["'`](\w+)["'`]/.exec(text)?.[1];
      const m = /\bSchema\s*(?:<[^>]*>)?\s*\(\s*\{/.exec(text);
      if (name) add(name, pieces(text, m.index + m[0].length - 1).map((x) => /^["']?(\w+)["']?\s*:/.exec(x)?.[1]).filter(Boolean), text.slice(m.index, m.index + 12_000));
    }
    // TypeORM: @Entity() class User { @Column({ default: false }) isAdmin: boolean }
    if (/@Entity\s*\(/.test(text)) for (const part of text.split(/\bclass\s+(?=[A-Z])/).slice(1)) add(/^\w+/.exec(part)[0], [...part.matchAll(/@(?:\w*Column|ManyToOne|OneToOne)\s*\([\s\S]{0,300}?\)\s*(?:(?:public|private|readonly)\s+)*(\w+)\s*[!?]?\s*:/g)].map((m) => m[1]), part);
    // the types Supabase writes for a project
    if (/Tables\s*:\s*\{/.test(text) && /Row\s*:\s*\{/.test(text)) for (const m of text.matchAll(/(\w+)\s*:\s*\{\s*Row\s*:\s*\{([^}]{0,6000})\}/g)) add(m[1], [...m[2].matchAll(/(\w+)\s*:/g)].map((x) => x[1]), "");
  }
  return all;
}

const SIGN_IN_LIB = /["'](?:next-auth|@auth\/[\w-]+|@clerk\/[\w-]+|better-auth|lucia|iron-session|@supabase\/(?:ssr|auth-helpers[\w-]*)|passport|express-session|express-jwt|@hono\/clerk-auth|jsonwebtoken|jose|@kinde[\w/-]*|@workos[\w/-]*|@auth0\/[\w-]+|express-openid-connect|firebase(?:-admin)?\/auth|firebase-admin|@react-native-firebase\/auth|@stackframe\/\w+)["']|\.auth\s*\.\s*(?:signIn\w*|signUp|onAuthStateChange)\s*\(/;
/** Words in a route's own text that say it asks who is calling. */
const ASKS = /\b(?:auth|getAuth|\w*[aA]uthenticat\w*|\w*[aA]uthori[sz]\w+|get(?:Server)?(?:Auth)?Session|\w*[sS]ession\w*|getUser\w*|getCurrent\w+|currentUser|currentProfile|validateRequest|verif(?:y|ied)\w*|(?:require|ensure|assert|check|protect|with)(?!Response|Status|Timeout|Retr|Cors|CORS|Env|Json|JSON|Body|Input|Param|Field|Error|Log|Cache|Method|Ok\b|Structured|Available|Exists|Health)[A-Z]\w*|is(?:Admin|Auth|LoggedIn|SignedIn|Owner|Allowed)\w*|protect(?:ed)?|\w*[gG]uard\w*|(?:parse|decode)Token|\w*Token|token)\b|\b(?:locals|req|request|ctx|context)\.(?:user|auth|session|userId|profile)\b|\b(?:[cC]lerk|jwt|JWT|passport|signature|hmac|timingSafe\w*|[fF]orbidden|permissions?|bearer|x-api-key|x-internal\w*|csrf|passcode|\w*_SECRET|secret)\b|[uU]nauthori[sz]ed|\b40[13]\b|c\.get\(\s*["'`]\w*(?:user|session|auth)/;
const LIMITS = /rate[ _-]?limit|limiter|throttl|upstash|captcha|turnstile|quota|\b429\b|slow_?down|arcjet|botid|check_?bot|too[ _]many|(?:daily|hourly|monthly|remaining|free|user|ip)_?(?:requests|calls|messages|usage|limit|count)|(?:check|track|increment|record|consume|deduct|reserve)_?\w{0,40}(?:usage|limit|credit)|usage_?(?:limit|count)|\bcredits?\b/i;
/** `.use(requireAuth)`: a gate in front of the routes after it. `.use("/auth", authRoutes)` and `.use("/auth", auth)` are the sign-in itself, `.use(authLimiter)` counts tries. */
const USES_GATE = /auth(?!\w*Rout|\w*[lL]imit|_rout|\.rout|\w*Controller|\w*Api|Handler)|protect|requireUser|requireLogin|verifyToken|isLoggedIn|ensureLogged|\bjwt|clerk|bearer/i;
/** The gates a file puts in front with `.use(...)`: [{ on, path }]; `path` null: in front of all of it. */
function gateLines(t) {
  const out = [];
  for (const m of t.matchAll(/(?:(?<![\w$.])([\w$]+))?\s*\.use\s*\(/g)) {
    const from = m.index + m[0].length;
    const all = t.slice(from, from + 400);
    let d = 1;
    let i = 0;
    for (; i < all.length && d > 0; i++) d += all[i] === "(" ? 1 : all[i] === ")" ? -1 : 0;
    const given = all.slice(0, i);
    if (!/^\s*["'`][\w/-]{0,200}\/(\w+)["'`]\s*,\s*\1\s*\)/.test(given) && USES_GATE.test(given.replace(/(["'`])[^"'`\n]*\1/g, ""))) out.push({ on: m[1] ?? "", path: /^\s*["'`]\/?([^"'`*]*)[^"'`]*["'`]\s*,/.exec(given)?.[1].replace(/\/$/, "") || null });
  }
  return out;
}

/**
 * What stands in front of the routes: { files, some, fronts }. `files`: the ones a `.use(requireAuth)` is in, or is in
 * front of (what that file imports, three steps deep); `some`: of those, the ones with a gate for a few addresses only
 * (`.use("/account", requireAuth)`); `fronts`: the framework's own middleware, each a question about an address.
 */
function gates(repo) {
  const files = new Set();
  const some = new Map();
  const behind = new Set();
  const fronts = [];
  for (const [p, t] of repo.code.files) {
    if (!JS.test(p) || TOOLING.test(p)) continue;
    const lines = t.includes(".use(") ? gateLines(open(repo, p).code) : [];
    if (lines.length) {
      if (lines.every((x) => x.on && x.path)) some.set(p, lines);
      let edge = [p];
      const seen = new Set();
      for (let i = 0; i < 4 && edge.length; i++) {
        edge.forEach((x) => (files.add(x), seen.add(x), i && behind.add(x)));
        edge = edge.flatMap((x) => importsOf(repo.code, x)).filter((x) => !seen.has(x));
      }
    }
    if (/(?:^|\/)(?:middleware|proxy)\.[cm]?[jt]s$/.test(p) && ASKS.test(t)) fronts.push(front(t));
    // SvelteKit and Nuxt: it only fills in who is asking unless it also turns people away
    if (/(?:^|\/)hooks\.server\.[cm]?[jt]s$|(?:^|\/)server\/middleware\//.test(p) && ASKS.test(t) && /redirect\s*\(|\berror\s*\(|createError|40[13]/.test(t)) fronts.push(() => true);
  }
  for (const p of behind) some.delete(p);
  return { files, some, fronts };
}

/** Whether a route given to a router (`app.post("/chat", ...)`) is outside all the addresses its file's gates are for. */
function outside(lines, s, fn) {
  if (fn.call < 0) return false;
  const m = /^([\w$]+)\s*\.\s*(?:get|post|put|patch|delete|all)\s*(?:<[^()]{1,120}>)?\(\s*["'`]\/([^"'`]*)["'`]/.exec(s.code.slice(valueStart(s, fn.call), fn.call + 200));
  return !!m && lines.every((x) => x.on === m[1] && !`${m[2]}/`.startsWith(`${x.path}/`) && !/[:*]/.test(x.path));
}

/** The most limits that are looked at in one file. */
const MOST_LIMITS = 40;
/** The limits for a whole app: `app.use(limiter)`, and Fastify's own, which is registered. */
const USES_LIMIT = /(?<![\w$])([\w$]+)\s*\.use\s*\((?=[^)\n]{0,300}(?:rate_?limit|limiter|throttl))(?:\s*["'`](\/[^"'`\n]*)["'`]\s*,)?/gi;
/** What a file calls a limit of its own, whatever that is: `const guard = rateLimit({ max: 10 });`. */
const NAMES_LIMIT = /\b(?:const|let|var)\s{1,9}([\w$]{1,80})\s{0,9}(?::[^=;\n]{1,80})?=\s{0,9}(?:new\s{1,9})?(?:[\w$]{1,40}\.)?\w{0,40}(?:rate_?limit|limiter|throttl|slowDown)\w{0,40}\s{0,4}\(/gi;
const FASTIFY_LIMIT = /["'](?:@fastify\/|fastify-)rate-limit["']/;
/** `{ config: { rateLimit: false } }`: this one route is left out of it. */
const LIMIT_OFF = /\brateLimit["']?\s{0,3}:\s{0,3}false\b/g;
const nameIn = (name) => name.replace(/\$/g, "\\$");
/** The names a file gives to what it takes from others: [{ name, spec }], the first name of an import and those in braces. */
const taken = (code) => [...code.matchAll(/\b(?:import|const|let|var)\s{1,9}([\w$]{0,80})\s{0,9},?\s{0,9}(?:\{([^}]{0,600})\})?\s{0,9}(?:from|=\s{0,9}(?:await\s{1,9}import|require)\s{0,9}\()\s{0,9}["']([^"'\n]{1,300})["']/g)].flatMap((m) => [m[1], ...(m[2] ?? "").split(",").map((n) => /([\w$]+)\s*$/.exec(n)?.[1])].filter(Boolean).map((name) => ({ name, spec: m[3] })));

/**
 * The limits of a repository, each a question about a route: (s, fn) => whether it stands in front of it. A limit is one
 * app's (the folder of the nearest package.json), and one that a router or a Fastify plugin puts on itself stays in
 * there: with what that file brings in, three steps deep. `fp(async (app) => ...)` and a function that is only called
 * put it on the app they are given.
 */
function limits(repo) {
  const names = new Map([...repo.conf].filter(([p]) => /(?:^|\/)package\.json$/.test(p)).map(([p, t]) => [p.slice(0, -"package.json".length), t]));
  const home = (file) => [...names.keys()].filter((dir) => file.startsWith(dir)).sort((a, b) => b.length - a.length)[0] ?? "";
  // (`import { limits } from "@pears/limits"`: what a package of the project's puts on the app it is given)
  const brings = (app, other) => ((name) => !!name && (names.get(app) ?? "").includes(`"${name}"`))(/"name"\s*:\s*"([^"]+)"/.exec(names.get(other) ?? "")?.[1]);
  const files = [...repo.code.files].filter(([p]) => JS.test(p) && !TOOLING.test(p));
  const from = (file, spec) => resolveImport(repo.code, file, spec);
  const behind = ({ file, from: a, to: z, s }) => {
    const seen = new Set([file]);
    const text = s.code.slice(a, z);
    const first = [...taken(s.code).filter((t) => new RegExp(`(?<![\\w$.])${nameIn(t.name)}(?![\\w$])`).test(text)).map((t) => t.spec), ...[...text.matchAll(/\b(?:require|import)\s*\(\s*["']([^"'\n]+)["']/g)].map((m) => m[1])];
    const next = first.map((spec) => from(file, spec)).filter((f) => f && f !== file);
    next.forEach((f) => seen.add(f));
    for (let i = 0, edge = [...new Set(next)]; i < 2 && edge.length; i++) edge = edge.flatMap((f) => importsOf(repo.code, f)).filter((f) => !seen.has(f) && seen.add(f));
    return seen;
  };
  /** Where a limit put on `on` at `i` holds: [{ s, file, from, to }], a piece of a file and what it brings in, or null for the whole app. */
  const where = (s, i, on, deep = 0) => {
    if (new RegExp(`(?<![\\w$.])${nameIn(on)}\\s*(?::[^=;\\n]{1,80})?=\\s*(?:new\\s+)?(?:[\\w$]+\\s*(?:\\([^()\\n]{0,60}\\)\\s*)?\\.\\s*)?Router\\s*[(<]`).test(s.bare)) return { in: [{ s, file: s.file, from: 0, to: s.n }] };
    const g = s.fns.findLast((f) => f.body[0] <= i && i < f.body[1] && new RegExp(`^\\s*${nameIn(on)}(?![\\w$])`).test(s.bare.slice(...f.params)));
    if (!g) return { in: null };
    const own = { in: [{ s, file: s.file, from: g.body[0], to: g.body[1] }] };
    const caller = g.call >= 0 ? (/([\w$]+)\s*$/.exec(s.bare.slice(Math.max(0, g.call - 60), g.call))?.[1] ?? "") : "";
    if (caller === "register") return own;
    const wraps = `(?:${["fp", "fastifyPlugin", ...taken(s.code).filter((t) => t.spec === "fastify-plugin").map((t) => nameIn(t.name))].join("|")})`;
    const wrapped = new RegExp(`^${wraps}$`).test(caller) || (!!g.name && new RegExp(`(?<![\\w$.])${wraps}\\s*\\(\\s*${nameIn(g.name)}(?![\\w$])`).test(s.bare)) || /skip-override/.test(s.code);
    const main = /(?:export\s+default|module\.exports\s*=)\s*(?:async\s+)?(?:function\b\s*[\w$]*\s*)?$/.test(s.bare.slice(Math.max(0, g.at - 120), g.at)) || (!!g.name && new RegExp(`(?:export\\s+default|module\\.exports\\s*=)\\s+${nameIn(g.name)}(?![\\w$])`).test(s.bare));
    // where it is registered, or called, in this file and in those that bring it in
    const at = [];
    let called = false;
    for (const [p] of files) {
      if (p !== s.file && !importsOf(repo.code, p).includes(s.file)) continue;
      const o = p === s.file ? s : apart(p, open(repo, p));
      for (const { name } of p === s.file ? [{ name: g.name }] : taken(o.code).filter((t) => from(p, t.spec) === s.file && (main || wrapped || t.name === g.name))) {
        if (!name) continue;
        called ||= new RegExp(`(?<![\\w$.]|function\\s{1,5})${nameIn(name)}\\s*\\(`).test(o.bare);
        for (const m of o.bare.matchAll(new RegExp(`(?<![\\w$])([\\w$]+)\\s*\\.register\\s*\\(\\s*${nameIn(name)}(?![\\w$])`, "g"))) at.push([o, m.index, m[1]]);
      }
    }
    if (!wrapped) return at.length || (main && !called) ? own : { in: null, given: true };
    const all = deep < 2 ? at.map(([o, k, app]) => where(o, k, app, deep + 1).in) : [];
    return { in: all.length && all.every(Boolean) ? all.flat() : null, given: true };
  };
  const out = [];
  let left = 0;
  const puts = (s, i, on, path, inOrder = false) => {
    if (left-- <= 0) return;
    const inner = (s.inner ??= new Map());
    const around = (k) => (inner.has(k) ? inner : inner.set(k, s.fns.findLast((f) => f.body[0] <= k && k < f.body[1]))).get(k);
    const sent = new RegExp(`(?<![\\w$.])${nameIn(on)}\\s{0,9}\\.\\s{0,9}(?:get|post|put|patch|delete|all)\\s{0,4}$`);
    const held = where(s, i, on);
    const dir = home(s.file);
    const inside = held.in?.map((a) => ({ ...a, files: behind(a) }));
    // (`app.use("/auth", limiter)`, and `app.use("/chat", chat)`: where the route's own file is put)
    const mounts = path ? [...s.code.matchAll(/\.use\s*\(\s*["'`](\/[^"'`\n]*)["'`]\s*,([^\n]{0,300})/g)] : [];
    const brought = path ? taken(s.code) : [];
    const elsewhere = (file) => {
      const to = mounts.filter((m) => [...m[2].matchAll(/require\s*\(\s*["']([^"'\n]+)["']|([\w$]+)/g)].some((w) => (w[1] ? from(s.file, w[1]) === file : brought.some((t) => t.name === w[2] && from(s.file, t.spec) === file))));
      return to.length > 0 && to.every((m) => !`${m[1]}/`.startsWith(`${path}/`) && !`${path}/`.startsWith(`${m[1]}/`.replace("//", "/")));
    };
    out.push((r, fn) => {
      const app = home(r.file);
      if (app !== dir && !(held.given && brings(app, dir))) return false;
      // (Express and Hono: a limit is for the routes that are written after it)
      if (inOrder && r.file === s.file && fn.call >= 0 && fn.call < i && sent.test(s.bare.slice(Math.max(0, fn.call - 160), fn.call)) && around(fn.call) === around(i)) return false;
      if (inside && !inside.some((a) => (r.file === a.file ? a.from <= fn.body[0] && fn.body[1] <= a.to : a.files.has(r.file)))) return false;
      return !path || (r.file === s.file ? !outside([{ on, path: path.slice(1) }], r, fn) : !elsewhere(r.file));
    });
  };
  for (const [p, t] of files) {
    const fastify = FASTIFY_LIMIT.test(t) && /\.register\s*\(/.test(t);
    if (!fastify && !(t.includes(".use") && /rate_?limit|limiter|throttl/i.test(t))) continue;
    const s = apart(p, open(repo, p));
    left = MOST_LIMITS;
    // (a limit by another name, made here or in a file of limits: `import { guard } from "./limits.js"`)
    const own = [...new Set([...[...s.bare.matchAll(NAMES_LIMIT)].map((m) => m[1]), ...taken(s.code).filter((n) => /limits?(?:er)?s?(?:\.\w{2,3})?$|throttl/i.test(n.spec)).map((n) => n.name)])].filter((n) => !/rate_?limit|limiter|throttl/i.test(n)).slice(0, MOST_LIMITS).map((n) => new RegExp(`(?<![\\w$])([\\w$]+)\\s*\\.use\\s*\\((?=[^)\\n]{0,300}(?<![\\w$.])${nameIn(n)}(?![\\w$]))(?:\\s*["'\`](\\/[^"'\`\\n]*)["'\`]\\s*,)?`, "g"));
    for (const re of [USES_LIMIT, ...own]) for (const m of s.code.matchAll(re)) if (s.bare[m.index] === s.code[m.index]) puts(s, m.index, m[1], m[2] && m[2] !== "/" && !/[:*]/.test(m[2]) ? m[2].replace(/\/$/, "") : null, true);
    if (!fastify) continue;
    const its = new Set(taken(s.code).filter((n) => FASTIFY_LIMIT.test(`"${n.spec}"`)).map((n) => n.name));
    for (const m of s.bare.matchAll(/(?<![\w$])([\w$]+)\s*\.register\s*\(/g)) {
      const [what, opts] = args(s, m.index + m[0].length - 1);
      const said = what ? s.code.slice(...what).trim() : "";
      if (!its.has(said) && !(/^\(?\s*(?:await\s+)?(?:require|import)\b/.test(said) && FASTIFY_LIMIT.test(said))) continue;
      const set = opts ? s.code.slice(...opts).trim() : "";
      const kept = /^[\w$]+$/.test(set) ? (new RegExp(`(?<![\\w$.])${nameIn(set)}\\s*(?::[^=;\\n]{1,80})?=\\s*(\\{[^;]{0,600})`).exec(s.code)?.[1] ?? "") : set;
      if (!/\bglobal\s*:\s*false\b/.test(kept)) puts(s, m.index, m[1], null);
    }
  }
  return out;
}

/** Which addresses Next's middleware may ask a sign-in for: it says no only when its own lists leave the address out. */
function front(t) {
  const under = (list, path) => list.some((x) => path.startsWith(x.replace(/[(:*[\\].*$/, "").replace(/\/$/, "")) || /^\/[(:*]/.test(x));
  const words = (x) => [...x.matchAll(/(["'`])(\/[^"'`\n]*)\1/g)].map((m) => m[2]);
  const matcher = words(/\bmatcher\s*:\s*(\[[^\]]*(?:\][^\]]*){0,6}?\]\s*[,}]|["'`][^"'`\n]+["'`])/.exec(t)?.[1] ?? "");
  const asked = words(/createRouteMatcher\s*\(\s*\[([^;]*?)\]\s*\)/.exec(t)?.[1] ?? "");
  const starts = [...t.matchAll(/(!\s*(?:[\w$]+\.)*)?\bstartsWith\(\s*["'`](\/[^"'`]*)/g)];
  const isOpen = /public|isOpen|unprotected|whitelist|allow/i.test(t);
  return (path) => {
    if (!path) return true;
    if (/clerkMiddleware\(\s*\)/.test(t)) return false;
    // "/((?!api|_next/static).*)" leaves every address under /api out
    if (matcher.length && matcher.every((x) => (/\(\?!/.test(x) ? /\(\?![^)]*\bapi\b/.test(x) && /^\/api\b/.test(path) : !under([x], path)))) return false;
    if (asked.length && !isOpen && !under(asked, path)) return false;
    if (starts.length && !isOpen && !asked.length && starts.every((m) => !m[1]) && !starts.some((m) => path.startsWith(m[2]))) return false;
    return true;
  };
}

/** What is true for the whole project, each worked out once and only when a rule asks. */
function project(repo) {
  const memo = new Map();
  const once = (k, make) => () => (memo.has(k) ? memo.get(k) : (memo.set(k, make()), memo.get(k)));
  const code = repo.code.files;
  const some = (re, only = JS) => [...code].some(([p, t]) => only.test(p) && !TOOLING.test(p) && re.test(t));
  const manifests = [...repo.conf].filter(([p]) => /(?:^|\/)package\.json$/.test(p)).map(([, t]) => t).join("\n");
  return {
    manifests,
    /** Functions that make a paid model call, for the routes of other files: [{ file, name }]. */
    paid: [],
    mongo: /"(?:mongoose|mongodb|sequelize|@typegoose\/typegoose)"/.test(manifests),
    tables: once("tables", () => tables(repo)),
    signIn: once("signIn", () => SIGN_IN_LIB.test(manifests) || some(SIGN_IN_LIB)),
    gates: once("gates", () => gates(repo)),
    /** Whether something in front of a file's routes may ask for the sign-in. */
    gated(file, s = null, fn = null) {
      if (fn?.gated !== undefined) return fn.gated;
      const g = this.gates();
      if (g.files.has(file) && !(fn && g.some.has(file) && outside(g.some.get(file), s, fn))) return true;
      return g.fronts.some((f) => f(addressOf(file)));
    },
    cleansMongo: once("cleansMongo", () => /mongo-?sanitize/i.test(manifests) || some(/sanitizeFilter|mongo-?sanitize/i)),
    /** A model that scrambles the password itself before it is saved. */
    hashes: once("hashes", () => some(/\.pre\(\s*\[?\s*["'](?:save|validate)|before(?:Create|Save|Insert)|BeforeInsert|\$extends|\$use\(/)),
    hidesPassword: once("hidesPassword", () => some(/\bomit\s*:\s*\{\s*user\s*:|toJSON\s*[:(=]|select\s*:\s*false/)),
    /** Whether a header with the user's id comes from the browser as it is: a file route, and nothing of the project (a middleware, a proxy) that sets it. */
    plainHeader(file, name) {
      if (!name || !ROUTE_FILE.test(file)) return false;
      const re = new RegExp(`(?:set|append|setHeader|add_header|proxy_set_header|header_up)\\s*\\(?\\s*["'\`]?${name}`, "i");
      const k = `header ${name.toLowerCase()}`;
      if (!memo.has(k)) memo.set(k, some(re) || [...repo.conf.values()].some((t) => re.test(t)));
      return !memo.get(k);
    },
    adminRole: once("adminRole", () => some(/["'`](?:admin|ADMIN|superadmin|owner)["'`]|is_?admin/i)),
    /** Whether a limit stands in front of the whole app this route is in. */
    limited(s, fn) {
      const own = fn.call >= 0 ? s.code.slice(fn.call, s.match[fn.call]) : "";
      return own.search(LIMIT_OFF) < 0 && this.limits().some((stands) => stands(s, fn));
    },
    limits: once("limits", () => limits(repo)),
    /** The lines that give a handler to a route, with whatever stands before it: router.post("/x", requireAuth, create). */
    routeLines: once("routeLines", () => {
      const out = [];
      for (const [p, t] of code) if (JS.test(p) && /\.(?:get|post|put|patch|delete|all)\s*\(/.test(t)) for (const m of t.matchAll(/\.(?:get|post|put|patch|delete|all)\s*\(\s*["'`][^\n]{0,300}/g)) out.push(m[0]);
      return out.join("\n");
    }),
  };
}

/** A function of the project by name: the text of its body, from this file or one it imports. */
function helperText(repo, s, name) {
  const re = new RegExp(`(?:\\bfunction\\s+|\\b(?:const|let|var)\\s+)${name.replace(/\$/g, "\\$")}\\b`);
  const here = re.exec(s.code);
  if (here) return s.code.slice(here.index, here.index + 2500);
  if (!new RegExp(`import[^;]{0,600}\\b${name.replace(/\$/g, "\\$")}\\b|require\\(`).test(s.code)) return "";
  for (const to of importsOf(repo.code, s.file)) {
    const t = repo.code.files.get(to) ?? "";
    const m = re.exec(t);
    if (m) return t.slice(m.index, m.index + 2500);
  }
  return "";
}

/**
 * All a route does before and around its work: its own text from the start of the call or line it stands in, the line
 * that gives it to a router, and (with `deep`) the project's own functions it calls.
 */
function gateOf(repo, env, s, fn, deep = false) {
  if (fn.gate?.[deep ? 1 : 0] !== undefined) return fn.gate[deep ? 1 : 0];
  const { bare, code } = s;
  let from = fn.at;
  for (let p = fn.call; p >= 0 && bare[p] === "("; p = s.around[p]) from = valueStart(s, p);
  from = Math.max(code.lastIndexOf("\n", from) + 1, 0);
  // the words of a long text (a prompt, a letter) say nothing about who may call
  let text = code.slice(from, fn.body[1]);
  const hide = (a, b) => (text = text.slice(0, a) + text.slice(a, b).replace(/[^\n]/g, " ") + text.slice(b));
  for (const m of bare.slice(from, fn.body[1]).matchAll(/\s{60,}/g)) hide(m.index, m.index + m[0].length);
  // what it does when the other service says no is not a check of its own: if (response.status === 429) { ... }
  for (const m of bare.slice(from, fn.body[1]).matchAll(/\.\s*status(?:Code)?\s*===?\s*4\d\d\s*\)\s*/g)) {
    const k = from + m.index + m[0].length;
    hide(m.index, (bare[k] === "{" && s.match[k] > 0 ? s.match[k] + 1 : exprEnd(bare, k)) - from);
  }
  if (fn.name) {
    const x = fn.name.replace(/\$/g, "\\$");
    for (const m of code.matchAll(new RegExp(`(?:export\\s+default|module\\.exports\\s*=|exports\\.\\w+\\s*=|export\\s+const\\s+\\w+\\s*=)[^\\n;]{0,200}\\b${x}\\b[^\\n;]{0,200}`, "g"))) text += `\n${m[0]}`;
    if (!/^(?:GET|POST|PUT|PATCH|DELETE|handler|default|fetch|action|loader)$/.test(fn.name)) for (const l of env.routeLines().split("\n")) if (new RegExp(`\\b${x}\\b`).test(l)) text += `\n${l}`;
  }
  if (deep) {
    const seen = new Set();
    for (const m of bare.slice(fn.body[0], fn.body[1]).matchAll(/(?<![\w$.])([a-z_$][\w$]{2,})\s*\(/g)) {
      if (seen.size > 40 || seen.has(m[1]) || WORDS.has(m[1])) continue;
      seen.add(m[1]);
      text += `\n${helperText(repo, s, m[1])}`;
    }
  }
  (fn.gate ??= [])[deep ? 1 : 0] = text;
  return text;
}

/** A route's text without the words that only look like a check: max_tokens, the app's own keys for other services. */
const plainly = keep((t) => t.replace(/checkout\??\.sessions|\b\w*[aA]piToken\b|\b(?:max|min|total|prompt|input|output|completion|num|n|top)_?(?:\w*_)?tokens?\b|\btokens?_?(?:count|used|usage)\b|process\.env(?:\.\w+|\[[^\]]*\])|Deno\.env\.get\([^)]*\)|\benv\.[A-Z_0-9]+|["'`](?:Authorization|x-api-key|api-key)["'`]\s*:|\bAuthorization\s*:|\bBearer\b|\bapiKey\s*:/gi, " "));
const asks = keep((t) => ASKS.test(plainly(t)));

// ------------------------------------------------------------------------------------------------ the rules

/** Where money is asked for: the keys and calls of the payment services. */
const CHARGE = /(?<![\w$])(?:[\w$]+\??\.){0,6}(paymentIntents|charges|paymentLinks|invoiceItems|payments|orders|order)\s*\.\s*create\s*\(/g;
const PAY_SERVICE = /stripe|paypal|razorpay|mollie|square|paystack|flutterwave|braintree|mercadopago|adyen|checkout\.com|lemonsqueezy/i;

/** The text up to and with the bracket of the nearest call a place stands in: `stripe.prices.create(`. */
function callBefore(s, i) {
  let p = s.around[i];
  while (p >= 0 && s.bare[p] !== "(") p = s.around[p];
  return p >= 0 ? s.bare.slice(Math.max(0, p - 80), p + 1) : "";
}

function money(add, repo, env, s, only = null) {
  const { bare, code } = s;
  if (!PAY_SERVICE.test(s.text)) return;
  const seen = new Set();
  const test = (from, to, at) => {
    const fn = routeAt(s, at);
    if (!fn || (only && fn !== only)) return;
    const hit = moneyIn(s, from, to);
    if (!hit || seen.has(fn)) return;
    const text = gateOf(repo, env, s, fn);
    if (OWN_AMOUNT.test(s.file) || OWN_AMOUNT.test(text) || STAFF.test(s.file) || forStaff(text) || compared(text, hit)) return;
    seen.add(fn);
    add("price-visitor", place(s.file, s.text, at));
  };
  for (const m of code.matchAll(/(?<![\w$.])["'`]?(?:\w+\[\d*\]\[price_data\]\[)?unit_amount(?:_decimal)?\]?["'`]?\s*:\s*/g)) {
    const from = m.index + m[0].length;
    // a seller writes a price into the catalogue: nobody is charged here, unless the same route sells it straight away
    if (/\b(?:prices|products)\s*\.\s*(?:create|update)\s*\($/.test(callBefore(s, m.index))) {
      const fn = routeAt(s, m.index);
      if (!fn || !/checkout\s*\.\s*sessions|paymentLinks|paymentIntents|subscriptions\s*\.\s*create/.test(bare.slice(fn.at, fn.body[1]))) continue;
    }
    test(from, exprEnd(bare, from), m.index);
  }
  for (const m of bare.matchAll(CHARGE)) {
    const p = m.index + m[0].length - 1;
    let [x] = args(s, p);
    const d = x && /^[\w$]+$/.test(bare.slice(...x).trim()) ? lookup(s, bare.slice(...x).trim(), x[0]) : null;
    if (d?.expr) x = d.expr;
    if (!x || bare[x[0]] !== "{") continue;
    // the service's own client, not the app's `orders` table
    if (/^(?:orders?|payments)$/.test(m[1]) && !/razorpay|rzp|paypal|mollie|square|instance|paystack/i.test(m[0])) continue;
    amounts(s, x[0], (from, to, at) => test(from, to, at));
  }
  for (const m of bare.matchAll(/\bpurchase_units\s*:\s*\[/g)) {
    const at = skipWs(bare, m.index + m[0].length);
    if (/createOrder|actions\.order/.test(bare.slice(Math.max(0, m.index - 400), m.index)) && CLIENT.test(s.text)) continue;
    amounts(s, at, (from, to, where) => test(from, to, where));
  }
}

/** The billing page Stripe makes for one customer, opened for whichever customer the request names. */
function portals(add, repo, env, s) {
  for (const m of s.bare.matchAll(/\bbillingPortal\.sessions\.create\s*\(/g)) {
    const [x] = args(s, m.index + m[0].length - 1);
    const fn = routeAt(s, m.index);
    const who = x && fn ? keys(s, x[0]).find((k) => k.key === "customer") : null;
    if (!who || STAFF.test(s.file)) continue;
    const v = source(s, who.from, who.to);
    const text = gateOf(repo, env, s, fn, true);
    if (v) {
      if (v.v !== "whole" && !forStaff(text) && !(v.key && checkedValue(text, v.key))) add("portal-visitor", place(s.file, s.text, m.index));
      continue;
    }
    // stripe.customers.list({ email }), with the email from the request and nobody asked to sign in
    const list = /\bcustomers\.(?:list|search)\s*\(/.exec(s.bare.slice(fn.body[0], m.index));
    const [y] = list ? args(s, fn.body[0] + list.index + list[0].length - 1) : [];
    const mail = y ? keys(s, y[0]).find((k) => k.key === "email") : null;
    if (mail && source(s, mail.from, mail.to) && !env.gated(s.file, s, fn) && !asks(text)) add("portal-visitor", place(s.file, s.text, m.index));
  }
}

/** The amounts inside an object given to a payment service, at any depth of `amount: { value }`. */
function amounts(s, at, test) {
  for (const k of keys(s, at)) {
    if (!k.key) continue;
    if (/^(?:amount|value|unit_amount|amount_total|total)$/.test(k.key) && s.bare[k.from] !== "{") test(k.from, k.to, k.from);
    else if (/^(?:amount|amountMoney|amount_money|breakdown|item_total)$/.test(k.key)) amounts(s, k.from, test);
  }
}

const ORDERS = /^(?:orders?|purchases?|bookings?|reservations?|sales)(?:_?table)?$/i;
const TRADE = /\b(?:symbol|ticker|limit_?price|side|buy_?sell|stop_?loss|leverage|exchange)\b/i;

/** Object.assign(user, req.body), with the user read from the database before and saved after: an update like the others. */
function copiedOnto(s) {
  const out = [];
  if (!s.bare.includes("Object.assign")) return out;
  for (const m of s.bare.matchAll(/\bObject\.assign\s*\(\s*([\w$]+)\s*,/g)) {
    const d = lookup(s, m[1], m.index);
    const c = d?.expr && !d.path?.length ? dbCalls(s).find((y) => y.op === "read" && d.expr[0] <= y.at && y.at < d.expr[1]) : null;
    const x = m[1].replace(/\$/g, "\\$");
    if (c && new RegExp(`(?<![\\w$.])${x}\\.save\\s*\\(|\\.(?:save|persist|persistAndFlush)\\(\\s*${x}\\s*\\)`).test(s.bare.slice(m.index, m.index + 3000))) out.push({ at: m.index, lib: c.lib, table: c.table, op: "update", data: args(s, s.bare.indexOf("(", m.index)).slice(1), eqs: [], call: c.call });
  }
  return out;
}

/** What a database call is given from a visitor. */
function saves(add, repo, env, s, only = null) {
  for (const c of [...dbCalls(s), ...copiedOnto(s)]) {
    if (!["create", "update", "upsert"].includes(c.op)) continue;
    const fn = routeAt(s, c.at);
    if (!fn || (only && fn !== only)) continue;
    const text = () => gateOf(repo, env, s, fn);
    const staff = () => STAFF.test(s.file) || asksForStaff(text());
    const person = PEOPLE.test(c.table);
    const cols = () => env.tables().get(one(c.table.replace(/(?:_?table|_?model|_?schema)$/i, "")));
    // the whole of it, as it came
    const all = c.data.map(([a, b]) => everything(s, a, b)).find(Boolean);
    if (all && !browserRows(s, c)) {
      const pinned = all.after.some((k) => OWNER.test(k));
      const dropped = all.omit.some((k) => RANK.test(k) || OWNER.test(k) || PLAN.test(k));
      const known = cols();
      const grave = known ? [...known.keys].some((k) => RANK.test(k) || PLAN.test(k)) : person;
      const owned = known ? [...known.keys].some((k) => OWNER.test(k) || /price|amount|total|paid|approved|verified/i.test(k)) : PLANS.test(c.table);
      const checked = looks(text()) || OWN_PROGRAM.test(text());
      if (!dropped && !checked && !staff()) {
        if ((person || PLANS.test(c.table)) && grave) add("body-saved-user", place(s.file, s.text, c.at));
        else if (owned && !pinned) add("body-saved", place(s.file, s.text, c.at));
      }
      continue;
    }
    for (const k of written(s, c)) {
      if (!k.key) continue;
      const v = RANK.test(k.key) || PLAN.test(k.key) || SECRET_COLUMN.test(k.key) ? source(s, k.from, k.to) : null;
      if (v && v.v !== "whole" && !v.param) {
        const said = v.key ?? k.key;
        if (person && RANK.test(k.key) && env.adminRole() && !checkedValue(text(), said) && !(v.parsed && schemaNarrows(repo, s, said)) && !staff()) add("role-visitor", place(s.file, s.text, k.from));
        else if (PLAN.test(k.key) && c.op !== "create" && (person || PLANS.test(c.table)) && !browserRows(s, c) && !staff() && !/stripe|webhook|signature|secret|paypal|paddle|lemon|razorpay|revenuecat|payment|invoice|charge|trial|\bfree\b|downgrade|cancel/i.test(text()) && !checkedValue(text(), said)) add("plan-visitor", place(s.file, s.text, k.from));
        else if (SECRET_COLUMN.test(k.key) && /pass|pwd/i.test(v.key ?? "") && (person || (cols() && PEOPLE.test(c.table))) && !(c.lib === "mongo" && env.hashes()) && !env.hashes() && !/\bhash|bcrypt|argon|scrypt|pbkdf|encrypt/i.test(text())) add("password-plain", place(s.file, s.text, k.from));
      }
      if (ORDERS.test(c.table) && c.op === "create" && /^(?:total|sub_?total|grand_?total|total_?(?:amount|price|cost|cents)|amount_?total|amount|price)$/i.test(k.key)) {
        const hit = moneyIn(s, k.from, k.to);
        if (hit && !staff() && !TRADE.test(text()) && !OWN_AMOUNT.test(text()) && !compared(text(), hit)) add("order-total-visitor", place(s.file, s.text, k.from));
      }
    }
  }
}

/** Supabase with the visitor's own key: its row rules decide who may write, and another set reads those. */
const browserRows = (s, c) => c.lib === "supabase" && !/service_?role|supabaseAdmin|createAdminClient|adminClient|getAdmin|supabase_admin|\badmin\b/i.test(s.code) && !/admin|service/i.test(c.root ?? "");

/** Whether a route looks at a value before using it: a list it must be on, a choice, a comparison with a word. */
function checkedValue(text, name) {
  const x = name.replace(/\$/g, "\\$");
  return new RegExp(`\\b${x}\\b\\s*\\)?\\s*[!=]==?|[!=]==?\\s*(?:[\\w$]+\\.)*${x}\\b|(?:includes|has|indexOf|test)\\(\\s*(?:[\\w$]+\\.)*${x}\\b|\\[\\s*(?:[\\w$]+\\.)*${x}\\s*\\]|\\b\\w*(?:[vV]alid|[aA]llow|[cC]heck|[sS]anitize|[nN]ormalize)\\w*\\(\\s*(?:[\\w$]+\\.)*${x}\\b|\\b${x}["']?\\s*:\\s*z\\.(?:enum|literal|nativeEnum|union)|\\bin\\([^)]*${x}`).test(text);
}

/** Whether the schemas of this file, or of the ones it uses, allow only certain words for a field. */
function schemaNarrows(repo, s, name) {
  const re = new RegExp(`\\b${name.replace(/\$/g, "\\$")}["']?\\s*:\\s*[\\w.]*(?:\\w*[eE]num|literal|union|oneOf|valid|picklist)\\b`);
  return re.test(s.code) || importsOf(repo.code, s.file).some((p) => re.test(repo.code.files.get(p) ?? ""));
}

/** Records found only by an id from the request; people named by the request itself; queries a visitor can bend. */
function finds(add, repo, env, s, only = null) {
  for (const c of dbCalls(s)) {
    const fn = routeAt(s, c.at);
    if (!fn || (only && fn !== only)) continue;
    const own = () => gateOf(repo, env, s, fn);
    const wants = c.where ? conditions(s, c) : c.eqs.map((e) => ({ key: e.key, from: e.from, to: e.to })).concat(c.doc ? [{ key: "id", from: c.doc[0], to: c.doc[1] }] : []);
    if (c.lib === "mongo" && c.where && !env.cleansMongo()) {
      const raw = everything(s, ...c.where);
      const loose = raw ? { key: null } : wants.find((w) => {
        const v = !c.byId && w.from >= 0 ? source(s, w.from, w.to) : null;
        return v && v.json && !v.str && !v.num && !v.parsed && !v.plain && !(v.key && textual(own(), v.key)) && !(v.key && checkedValue(own().replace(/[!=]==?\s*(?:undefined|null|["'`]["'`])/g, ""), v.key));
      });
      if (loose && !/validat|sanitiz|checkSchema|celebrate|zValidator|\bjoi\b|\byup\b|\bajv\b/i.test(own())) add("nosql-visitor", place(s.file, s.text, c.at));
    }
    for (const w of wants) {
      if (!SECRET_COLUMN.test(w.key ?? "") || /hash/i.test(w.key) || w.from < 0) continue;
      const v = source(s, w.from, w.to);
      if (v && v.v !== "whole" && /pass|pwd/i.test(v.key ?? "") && !/bcrypt|argon|scrypt|pbkdf/i.test(s.code)) add("password-plain", place(s.file, s.text, c.at));
    }
    if (browserRows(s, c)) continue;
    // a person's public page: found by their id, with the columns to show picked
    if (c.op === "read" && c.picks && PEOPLE.test(c.table)) continue;
    const owners = wants.concat(c.op === "create" ? written(s, c).filter((k) => OWNER.test(k.key ?? "")) : []).filter((w) => w.from >= 0);
    const who = owners.find((w) => /^(?:user_?id|uid|account_?id|customer_?id|owner_?id|member_?id)$/i.test(source(s, w.from, w.to)?.key ?? "")) ?? owners.find((w) => env.plainHeader(s.file, headerOf(s, w.from, w.to)));
    if (who && !env.gated(s.file, s, fn) && env.signIn() && fn.kind !== "trpc" && !asks(s.file.replace(/\w*route\w*/, "")) && !/webhook|cron|internal|public|share/i.test(s.file) && !asks(gateOf(repo, env, s, fn, true)) && !forStaff(own()) && !forStaff(gateOf(repo, env, s, fn, true)) && !STAFF_SESSION.test(s.code) && ![...repo.code.files].some(([p, t]) => p !== s.file && t.includes(".") && STAFF_SESSION.test(t))) add("user-id-visitor", place(s.file, s.text, c.at));
  }
}

/** The header that says who is asking (`x-user-id`) when an expression is read from one, else null. */
function headerOf(s, a, b) {
  [a, b] = peel(s, a, b);
  const d = /^[\w$]+$/.test(s.bare.slice(a, b)) ? lookup(s, s.bare.slice(a, b), a) : null;
  if (d?.expr && !d.path?.length) [a, b] = peel(s, ...d.expr);
  return /^(?:[\w$.]+(?:\(\s*\))?\)?\s*\.\s*)?(?:headers\s*(?:\(\s*\))?\)?\s*\.\s*get|header|get)\s*\(\s*["'`]((?:x-)?(?:user|customer|account|member)-?_?(?:id)?)["'`]|^[\w$.]*headers\s*\[\s*["'`]((?:x-)?(?:user|customer|account|member)-?_?(?:id)?)["'`]/i.exec(s.code.slice(a, b))?.slice(1).find(Boolean) ?? null;
}

/** Whether a route uses a value as text before the query does: an object would have failed there. */
const textual = (text, name) => new RegExp(`typeof\\s+(?:[\\w$]+\\.)*${name}\\b|\\b${name}\\??\\.(?:trim|toLowerCase|toUpperCase|includes|match|split|replace|startsWith|endsWith|slice|substring|length|test|normalize|indexOf)\\b|\\.test\\(\\s*(?:[\\w$]+\\.)*${name}\\b|isEmail\\(|isValidObjectId\\(|ObjectId\\(`).test(text);

/** The fields a condition asks for: [{ key, from, to }], in an object or in drizzle's eq(users.id, id). */
function conditions(s, c) {
  const [a0, b0] = peel(s, ...c.where);
  let a = a0;
  if (s.bare[a] !== "{") {
    const d = /^[\w$]+$/.test(s.bare.slice(a0, b0)) ? lookup(s, s.bare.slice(a0, b0), a0) : null;
    if (d?.expr && s.bare[d.expr[0]] === "{") a = d.expr[0];
  }
  if (c.byId) return [{ key: "id", from: a0, to: b0 }];
  if (s.bare[a] === "{") {
    const out = [];
    for (const k of keys(s, a)) {
      if (k.spread) out.push({ key: "...", from: -1, to: -1 });
      else if (s.bare[k.from] === "{" && !/^\$/.test(k.key ?? "")) {
        const inner = keys(s, k.from);
        const eq = inner.find((x) => x.key === "equals" || x.key === "$eq");
        out.push(eq ? { key: k.key, from: eq.from, to: eq.to } : { key: inner.length ? inner.map((x) => x.key).join("_") : k.key, from: -1, to: -1 });
      } else out.push({ key: k.key, from: k.from, to: k.to });
    }
    return out;
  }
  const out = [];
  for (const m of s.bare.slice(...c.where).matchAll(/\beq\s*\(/g)) {
    const list = args(s, c.where[0] + m.index + m[0].length - 1);
    if (list.length === 2) out.push({ key: s.code.slice(...list[0]).trim().split(".").at(-1), from: list[1][0], to: list[1][1] });
  }
  const words = s.bare.slice(...c.where).replace(/\b(?:eq|and)\b/g, "");
  if (/\b(?:or|ne|inArray|sql|exists|gt|lt|like|ilike|isNull)\b/.test(words)) out.push({ key: "...", from: -1, to: -1 });
  return out;
}

const FOR_ANYONE = /contact|subscri|newsletter|sign_?-?(?:up|in|out)|log_?-?(?:in|out)|register|forgot|reset|wait_?list|feedback|track|view|visit|impression|click|like|vote|rsvp|cart|guest|comment|cookie|locale|theme|seed|cron|webhook|verif|confirm|otp|invite|token|share|public|anonymous|demo/i;

/** Server actions and public procedures that change or delete what is there and never ask who is calling. */
function openChanges(add, repo, env, s) {
  for (const c of dbCalls(s)) {
    if (!["update", "delete", "upsert"].includes(c.op) || browserRows(s, c)) continue;
    const fn = routeAt(s, c.at);
    // SvelteKit's form actions are the same thing by another name
    const kind = fn && /\+page\.server\.[jt]s$/.test(s.file) ? "action" : fn ? kindOf(s, fn) : null;
    if (kind !== "action" && kind !== "trpc") continue;
    if (!env.signIn() || env.gated(s.file) || FOR_ANYONE.test(`${fn.name ?? ""} ${c.table}`) || FOR_ANYONE.test(s.file.split("/").slice(-2).join("/"))) continue;
    if (kind === "trpc" && !/\bpublicProcedure\b(?:(?!\b\w*Procedure\b)[\s\S])*$/.test(s.bare.slice(Math.max(0, fn.call - 3000), fn.call))) continue;
    const text = gateOf(repo, env, s, fn, true);
    if (asks(text) || forStaff(text)) continue;
    // changed by what the caller sent: a job that tidies up by itself is another matter
    const wants = c.where ? conditions(s, c) : c.eqs.concat(c.doc ? [{ from: c.doc[0], to: c.doc[1] }] : []);
    // the row must also be the one a cookie names: a guest's own basket
    if (wants.length > 1 && /\bcookies\s*\(|\bcookieStore\b/.test(text)) continue;
    if (!wants.some((w) => w.from >= 0 && source(s, w.from, w.to))) continue;
    if (kind === "action") add("action-open", place(s.file, s.text, c.at));
    else if ([...repo.code.files.values()].some((t) => /\b(?:protected|authed|private|auth)Procedure\b/.test(t))) add("procedure-open", place(s.file, s.text, c.at));
  }
}

/** Secrets of the app's own: the ones it signs, checks or lets people in with (another service's key only fails to work). */
const OWN_SECRET = /^(?:\w*(?:JWT|SESSION|COOKIE|AUTH|TOKEN|SIGNING|SIGN|CSRF|HMAC|WEBHOOK|CRON|APP|INTERNAL|ACCESS|REFRESH|MASTER|SERVICE|API)_(?:SIGNING_)?SECRET(?:_KEY)?|(?:NEXT)?AUTH_SECRET|JWT_(?:KEY|PRIVATE_KEY|SECRET\w*)|SECRET(?:_KEY(?:_BASE)?)?|\w*ENCRYPTION_(?:KEY|SECRET)|\w*ADMIN_(?:PASS(?:WORD|CODE)?|TOKEN|SECRET|KEY|API_KEY)|\w*(?:ACCESS|INVITE)_CODE|(?:INTERNAL|SERVICE|CRON|MASTER|SITE|APP|DASHBOARD)_(?:API_)?(?:KEY|TOKEN|PASSWORD)|SESSION_KEYS?|COOKIE_KEYS?)$/;
const NOT_OWN = /CLIENT_SECRET|PUBLIC|_URL|_ID$|EXPIR|_TTL|_NAME|HEADER|OPENAI|ANTHROPIC|GOOGLE|AWS_|TWITTER|TWILIO|SHOPIFY_API|GITHUB_(?!WEBHOOK)/;
const FROM_ENV = /(?:process\.env(?:\.|\[\s*["'])|import\.meta\.env\.|\b(?:c\.)?env\.|\bconfig\.|Deno\.env\.get\(\s*["'])([A-Z][A-Z0-9_]*)(?:["']\s*\]|["']\s*\))?\s*!?\s*(?:\|\||\?\?)\s*(["'`])([^"'`\n]{1,200})\2/g;

function secrets(add, s) {
  const { code, bare } = s;
  const stops = (name) => {
    // production is refused without it, or the app stops
    if (/NODE_ENV|isProd|IS_PROD|production/i.test(code) && /\bthrow\b|process\.exit|Error\(/.test(code)) return true;
    return new RegExp(`!\\s*(?:process\\.env|env)\\.${name}\\b[\\s\\S]{0,200}(?:throw|process\\.exit)`).test(code);
  };
  const named = (name, value) => OWN_SECRET.test(name) && !NOT_OWN.test(name) && !/^\s*$|\$\{/.test(value);
  for (const m of code.matchAll(FROM_ENV)) if (named(m[1], m[3]) && !stops(m[1])) add("secret-fallback", place(s.file, s.text, m.index));
  for (const m of code.matchAll(/\b([A-Z][A-Z0-9_]*)\s*:\s*z\s*\.string\(\)[^,\n]{0,120}?\.default\(\s*(["'`])([^"'`\n]{1,200})\2/g)) if (named(m[1], m[3]) && !stops(m[1])) add("secret-fallback", place(s.file, s.text, m.index));
  for (const m of code.matchAll(/\{([^{}]{1,2000})\}\s*=\s*process\.env\b/g)) for (const x of m[1].matchAll(/\b([A-Z][A-Z0-9_]*)\s*(?::\s*\w+\s*)?=\s*(["'`])([^"'`\n]{1,200})\2/g)) if (named(x[1], x[3]) && !stops(x[1])) add("secret-fallback", place(s.file, s.text, m.index + 1 + x.index));

  // jwt.sign(user, "secret"), session({ secret: "keyboard cat" }), new TextEncoder().encode("my-key")
  const literal = (a, b, deep = 0) => {
    [a, b] = peel(s, a, b);
    if (/^["'`][^"'`$\n]+["'`]$/.test(code.slice(a, b))) return a;
    const enc = /^(?:new\s+TextEncoder\(\)\.encode|Buffer\.from|createSecretKey|new\s+Uint8Array)\s*\(/.exec(bare.slice(a, b));
    if (enc) {
      const [x] = args(s, a + enc[0].length - 1);
      return x ? literal(x[0], x[1], deep + 1) : -1;
    }
    const d = /^[\w$]+$/.test(bare.slice(a, b)) ? lookup(s, bare.slice(a, b), a) : null;
    return d?.expr && !d.path?.length && !d.sets && deep < 4 ? literal(d.expr[0], d.expr[1], deep + 1) : -1;
  };
  const hit = (range, m) => {
    const at = range ? literal(range[0], range[1]) : -1;
    if (at >= 0) add("sign-secret-code", place(s.file, s.text, at));
  };
  if (/jsonwebtoken|\bjwt\b/i.test(code)) for (const m of bare.matchAll(/(?<![\w$.])(?:jwt|jsonwebtoken|JWT)\.(sign|verify)\s*\(/g)) hit(args(s, m.index + m[0].length - 1)[1]);
  if (/["']jose["']|SignJWT/.test(code)) for (const m of bare.matchAll(/(?:\.sign|\bjwtVerify)\s*\(/g)) hit(args(s, m.index + m[0].length - 1)[m[0].startsWith(".") ? 0 : 1]);
  if (/express-session|cookie-session|cookie-parser|iron-session|next-auth|better-auth|@auth\//.test(code)) {
    for (const m of bare.matchAll(/(?<![\w$.])(?:session|expressSession|cookieSession|NextAuth|betterAuth|getIronSession|cookieParser)\s*(?:<[^()]{1,80}>)?\(/g)) {
      const p = m.index + m[0].length - 1;
      const [x] = args(s, p);
      if (!x) continue;
      if (/cookieParser/.test(m[0])) hit(x);
      else if (bare[x[0]] === "{") hit(((k) => k && [k.from, k.to])(keys(s, x[0]).find((k) => k.key === "secret" || k.key === "password")));
      if (/^(?:session|expressSession|cookieSession)/.test(m[0]) && bare[x[0]] === "{") {
        const cookie = keys(s, x[0]).find((k) => k.key === "cookie");
        const secure = cookie && bare[cookie.from] === "{" ? keys(s, cookie.from).find((k) => k.key === "secure") : null;
        if (secure && code.slice(secure.from, secure.to).trim() === "false") add("session-cookie-plain", place(s.file, s.text, secure.from));
      }
    }
  }
  const none = code.search(/\balgorithms?["']?\s*:\s*(?:\[[^\]\n]{0,120})?["'`]none["'`]/i);
  if (none >= 0 && /jwt|jose|jsonwebtoken/i.test(code) && !/(?:reject|forbid|disallow|block|deny)\w*[^\n]{0,40}none/i.test(code)) add("jwt-none", place(s.file, s.text, none));
  for (const m of bare.matchAll(/(?<![\w$.])(?:jwt|jsonwebtoken|JWT)\.verify\s*\(/g)) {
    const key = args(s, m.index + m[0].length - 1)[1];
    if (key && /^(?:null|undefined|false|""|''|``)$/.test(code.slice(...key).trim())) add("jwt-none", place(s.file, s.text, m.index));
  }
}

/** A sign-in cookie whose value is a word in the code, read back somewhere on the server. */
function fixedCookies(add, repo, s) {
  const seen = new Set();
  for (const m of s.code.matchAll(/(?:\bcookies(?:\(\s*\)\)?)?|\bcookieStore|\bcookieJar|\bres(?:ponse)?|\breply)\s*\.\s*(?:set|cookie|setCookie)\s*\(\s*(["'`])([\w.-]*(?:sess|auth|admin|logged|login|signed|token|role)[\w.-]*)\1\s*,\s*(["'`])([\w-]{1,40})\3/gi)) {
    const fn = s.fns.filter((f) => f.body[0] <= m.index && m.index < f.body[1]).at(-1);
    const same = `${fn?.at} ${m[2]}`;
    if (seen.has(same)) continue;
    seen.add(same);
    const near = fn ? s.code.slice(...fn.body) : s.code.slice(m.index, m.index + 400);
    if (/^(?:null|none|deleted|expired|false|0|undefined)$/i.test(m[4]) || /csrf|xsrf|theme|hint|redirect|return|next|state/i.test(m[2])) continue;
    const call = near.slice(near.indexOf(m[0]), near.indexOf(m[0]) + 400);
    if (/maxAge\s*:\s*(?:0|-1)\b|expires\s*:\s*new Date\(0\)/.test(call.slice(0, call.indexOf(")", m[0].length) + 1))) continue;
    // a mark for the page beside a real one: another cookie here holds a value that was made
    const x = m[2].replace(/[.$]/g, "\\$&");
    if (/(?:set|cookie|setCookie)\s*\(\s*["'`][\w.-]*(?:sess|auth|token|jwt|sid)[\w.-]*["'`]\s*,\s*[A-Za-z_$]/i.test(near) || /signedCookies|signed\s*:\s*true/.test(near)) continue;
    const read = new RegExp(`cookies?(?:\\(\\s*\\)\\)?)?\\s*(?:\\.\\s*(?:get|has)\\s*\\(\\s*["'\`]${x}["'\`]|\\.${x}\\b|\\[\\s*["'\`]${x}["'\`])|[gG]etCookie\\([^)\\n]{0,40}["'\`]${x}["'\`]|cookieStore\\.(?:get|has)\\(\\s*["'\`]${x}["'\`]`);
    if ([...repo.code.files].some(([p, t]) => JS.test(p) && !CLIENT.test(t) && read.test(t))) add("cookie-fixed", place(s.file, s.text, m.index));
  }
}

const PASSWORD_HELPER = /^_?(?:hash|verify|check|compare|encrypt|encode|digest|make|create|match)_?(?:user_?)?pass(?:word|wd)?$|^pass(?:word|wd)?_?(?:hash|digest|matches)$/i;
/** Words beside a password field that are no password: a type, a state, an answer. */
const NOT_A_WORD = /^(?:string|undefined|object|function|number|null|true|false|text|weak|fair|good|medium|strong|invalid|valid|required|missing|error|incorrect|wrong|mismatch|password|hidden|visible|enabled|disabled|optional|expired|reset|changed|updated|saved|masked|unset|(?:demo|test|guest|example)\w*)$/i;

/** Whether a place only runs on a developer's machine: a stand-in for the server, or inside `if (import.meta.env.DEV)`. */
function forDevelopers(s, i) {
  if (/(?:^|\/)(?:__)?(?:mocks?|fixtures?|stories|storybook|cypress|e2e)(?:__)?\/|\bmock\w*\.[cm]?[jt]sx?$|\.stories\.|["']msw(?:\/\w+)?["']/i.test(s.file + s.code.slice(0, 3000))) return true;
  for (let p = s.around[i]; p >= 0; p = s.around[p]) {
    if (s.bare[p] !== "{") continue;
    const q = s.code.slice(Math.max(0, p - 160), p);
    if (/\bif\s*\([^{};]*(?:\bDEV\b|__DEV__|\bis_?Dev\w*|NODE_ENV\s*!==?\s*["'`]production|NODE_ENV\s*===?\s*["'`](?:dev|test))[^{};]*\)\s*$/i.test(q)) return true;
  }
  return false;
}

/** Passwords compared as text or scrambled with a fast hash; whole people sent back with theirs; codes sent back. */
function passwords(add, repo, env, s) {
  const { bare, code } = s;
  const mine = (t) => /\bpass(?:word|wd)?\b|\w+[pP]assword\b|\bpwd\b/.test(t) && !/salt|pepper|process\.env|\benv\.|[A-Z]{3,}_PASS|adminPassword|sitePassword/i.test(t);
  if (!/pwned|haveibeenpwned/i.test(code)) {
    for (const m of code.matchAll(/createHash\(\s*["'`](?:md5|sha-?1|sha-?256|sha-?512|sha-?384)["'`]\s*\)\s*\.update\s*\(|\bCryptoJS\.(?:MD5|SHA1|SHA256|SHA512)\s*\(|(?<![\w$.])(?:md5|sha1|sha256|sha512)\s*\(|\bsubtle\.digest\s*\(\s*["'`]SHA-\d+["'`]\s*,\s*/gi)) {
      const open = m[0].endsWith("(") ? m.index + m[0].length - 1 : bare.lastIndexOf("(", m.index + m[0].length - 1);
      const list = args(s, open);
      const x = /digest/i.test(m[0]) ? list[1] : list[0];
      if (!x) continue;
      let t = code.slice(...x);
      const d = /^[\w$]+$/.test(t.trim()) ? lookup(s, t.trim(), x[0]) : null;
      if (d?.expr) t = code.slice(...d.expr);
      const fn = s.fns.filter((f) => f.body[0] <= m.index && m.index < f.body[1]).at(-1);
      const around = fn ? code.slice(fn.at, fn.body[1]) : t;
      // hashPassword(plain): the function's own name says what it is given
      const named = PASSWORD_HELPER.test(fn?.name ?? "") && /^[\w$]+$/.test(t.trim()) && !!lookup(s, t.trim(), x[0])?.fn;
      if ((named || mine(t.replace(/["'`][^"'`]*["'`]/g, ""))) && !/salt|pepper|pbkdf|scrypt|bcrypt|argon|iterations|timingSafeEqual/i.test(around)) add("password-fast-hash", place(s.file, s.text, m.index));
    }
  }
  if (/\.(?:password|passwd|pwd)\b/.test(bare)) for (const m of bare.matchAll(/(?<![\w$.])((?:[\w$]+(?:\[\d\])?(?:\?\.|!?\.))+(?:password|passwd|pwd))\s*(?:===?|!==?)\s*((?:[\w$]+(?:\?\.|\.))*[\w$]+)|(?<![\w$.])((?:[\w$]+(?:\?\.|\.))*[\w$]+)\s*(?:===?|!==?)\s*((?:[\w$]+(?:\[\d\])?(?:\?\.|!?\.))+(?:password|passwd|pwd))(?![\w$(])/g)) {
    const kept = m[1] ?? m[4];
    const typed = m[2] ?? m[3];
    const at = m.index + m[0].indexOf(typed, m[1] ? kept.length : 0);
    const v = source(s, at, at + typed.length);
    if (!v || v.v === "whole" || !/pass|pwd/i.test(v.key ?? "") || !routeAt(s, m.index)) continue;
    const k = m.index + m[0].indexOf(kept);
    if (source(s, k, k + kept.length) || !/user|account|admin|member|customer|teacher|student|person|row|found|existing|result|^u\b|employee|staff/i.test(kept) || /config|settings|env|options/i.test(kept)) continue;
    add("password-plain", place(s.file, s.text, m.index));
  }
  // password === "letmein", or a name for such a word in this file
  const isWord = (word, at) => !!word && /[a-z\d]/i.test(word) && !/^(.)\1+$/.test(word) && !NOT_A_WORD.test(word) && !/demo|example|NODE_ENV/i.test(code.slice(Math.max(0, at - 200), at + 200)) && !forDevelopers(s, at);
  const wordOf = (name, at) => {
    const d = lookup(s, name, at);
    return d?.expr && !d.sets ? /^(["'`])([^"'`\n$]{3,60})\1$/.exec(code.slice(...d.expr).trim())?.[2] : null;
  };
  for (const m of code.matchAll(/(?:[pP]ass(?:word|code|phrase)?|pwd|PASSWORD|\bpin(?:Code)?|\baccessCode|\bsecretCode)(?:Input|Value|Attempt|Entered)?(?:\.(?:trim\(\)|value|current\.value))?\s*===?\s*(?:(["'`])([^"'`\n$]{3,60})\1|([A-Za-z_$][\w$]*)(?![\w$.(\[]))/g)) {
    // `password`, `form.password`, `enteredPassword`; not `showPassword` or `lostPassword`
    if (!/(?<![\w$])(?:admin|user|entered|input|typed|site|given)?_?$/.test(code.slice(Math.max(0, m.index - 12), m.index))) continue;
    // a setting of something else is called password too: login.methods.password
    const of = /([\w$]+)\??\.$/.exec(code.slice(Math.max(0, m.index - 40), m.index))?.[1];
    if (of && !/form|data|value|state|body|cred|input|field|query|user|param|payload|props|target|json/i.test(of)) continue;
    if (isWord(m[2] ?? (/pass|pin|code|secret|pwd/i.test(m[3]) ? wordOf(m[3], m.index) : null), m.index)) add("password-code", place(s.file, s.text, m.index));
  }
  // input === ADMIN_PASSWORD, with the word beside it in the file (a cheap look first: the expression tries every word)
  if (/=\s*\w*pass(?:word|code|phrase)/i.test(code)) for (const m of code.matchAll(/(?<![\w$.])((?:[\w$]+\??\.){0,3}[\w$]+)(?:\.trim\(\))?\s*===?\s*((?:the|my|our|admin|site|correct|secret|master|owner|staff|valid|required|expected|access|app|page|gate|dashboard|private|super|root)?_?(?:password|passcode|passphrase))(?![\w$.(\[])/gi)) {
    if (/pass|pwd|type(?!d)|mode|view|step|kind|status|action|provider|method|field|name|key|label|id$/i.test(m[1])) continue;
    if (isWord(wordOf(m[2], m.index), m.index)) add("password-code", place(s.file, s.text, m.index));
  }
  // users.push({ email, password }), then written to a file
  if (/s\.push\s*\(/.test(bare)) for (const m of bare.matchAll(/(?<![\w$.])(?:[\w$]+\.)*(?:users|accounts|members|admins)\.push\s*\(/g)) {
    const [x] = args(s, m.index + m[0].length - 1);
    const fn = x ? routeAt(s, m.index) : null;
    const word = fn ? written(s, { data: [x] }).find((k) => SECRET_COLUMN.test(k.key ?? "")) : null;
    if (word && /pass|pwd/i.test(source(s, word.from, word.to)?.key ?? "") && !/\bhash|bcrypt|argon|scrypt|pbkdf/i.test(gateOf(repo, env, s, fn))) add("password-plain", place(s.file, s.text, word.from));
  }
  // a whole person in the answer
  for (const m of bare.matchAll(/(?:\bres(?:ponse)?(?:\??\.status\([^()\n]*\))?\??\.(?:json|send)|\b(?:NextResponse|Response)\.json|(?<![\w$.])c\.json|(?<![\w$.])reply(?:\.\w+\([^()\n]*\))*\.send|(?<![\w$.])json)\s*(?:<[^()]{1,80}>)?\(/g)) {
    const [x] = args(s, m.index + m[0].length - 1);
    if (!x) continue;
    const fn = routeAt(s, m.index);
    if (!fn) continue;
    const inside = (at, deep) => keys(s, at).flatMap((k) => (deep < 2 && k.key && bare[k.from] === "{" ? inside(k.from, deep + 1) : [k]));
    const list = bare[x[0]] === "{" ? inside(x[0], 0) : [{ key: null, from: x[0], to: x[1] }];
    for (const k of list) {
      const t = bare.slice(k.from, k.to).trim();
      if (/^[\w$]+(?:\.rows)?(?:\[0\])?$/.test(t) && sendsPassword(env, s, t, k.from, fn)) add("password-returned", place(s.file, s.text, k.from));
      if (!k.key || !/^(?:otp|otp_?code|one_?time_?code|verification_?code|confirmation_?code|sms_?code|reset_?code|reset_?token|reset_?(?:url|link))$/i.test(k.key) || /^["'`\d]|^(?:true|false|null|undefined)$/.test(code.slice(k.from, k.to).trim())) continue;
      const text = gateOf(repo, env, s, fn);
      if (source(s, k.from, k.to) || /NODE_ENV|isDev|development|sandbox|test_?mode|debug/i.test(text) || forStaff(text) || (/reset/i.test(k.key) && !/forgot|request/i.test(s.file + text))) continue;
      if (/random|generate|create|nanoid|uuid/i.test(text)) add("code-returned", place(s.file, s.text, k.from));
    }
  }
}

function sendsPassword(env, s, name, pos, fn) {
  const rows = /[.[]/.test(name);
  name = /^[\w$]+/.exec(name)[0];
  const d = lookup(s, name, pos);
  if (!d?.expr || d.path === null || (d.path.length && !/^(?:rows|0|rows,0)$/.test(d.path.join())) || d.at < fn.body[0]) return false;
  const c = dbCalls(s).find((y) => d.expr[0] <= y.at && y.at < d.expr[1]);
  if ((rows || d?.path.length) && c?.lib !== "sql") return false;
  if (!c || c.picks || c.lib === "supabase" || c.lib === "firestore" || c.verb === "count" || (c.op === "update" && c.lib === "drizzle") || c.op === "delete") return false;
  // what is after the call changes what the name holds: .then(...), .map(...)
  if (/\S/.test(s.bare.slice(c.call[1], d.expr[1]).replace(/\.\s*(?:lean|exec|limit|sort|skip|returning)\s*\(\s*[^()]*\)|[()!;]/g, ""))) return false;
  const known = env.tables().get(one(c.table));
  if (!known || ![...known.keys].some((k) => SECRET_COLUMN.test(k))) return false;
  if (/select\s*:\s*false|toJSON|transform/.test(known.text) || env.hidesPassword()) return false;
  const body = s.code.slice(...fn.body);
  return !new RegExp(`delete\\s+${name}\\b|${name}\\.\\w*(?:password|hash)\\w*\\s*=|\\.\\.\\.\\s*\\w+\\s*\\}\\s*=\\s*${name}\\b`, "i").test(body);
}

/** Calls that must never get what a visitor sent as it is: readers that make code, runners, templates. */
function runs(add, s) {
  const { bare, code } = s;
  const visitor = (x) => {
    if (!x) return null;
    const v = source(s, ...x);
    if (v) return v;
    // built around it: `this.name == '${req.query.name}'`
    for (const m of bare.slice(...x).matchAll(/\$\{\s*([^{}]{1,120})\}/g)) {
      const at = x[0] + m.index + m[0].indexOf(m[1]);
      const w = source(s, at, at + m[1].length);
      if (w && !w.num) return w;
    }
    return null;
  };
  // unpacked on the way: Buffer.from(req.cookies.profile, "base64").toString()
  const ofRequest = (x, deep = 0) => {
    const t = bare.slice(...x);
    if (/\breq(?:uest)?\.(?:body|query|params|cookies|headers)\b/.test(t)) return true;
    return deep < 3 && [...t.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].some((m) => {
      const d = lookup(s, m[0], x[0]);
      return d?.expr && d.expr[1] <= x[0] && ofRequest(d.expr, deep + 1);
    });
  };
  const call = (re, id, pick, need = null) => {
    if (need && !need.test(code)) return;
    for (const m of bare.matchAll(re)) {
      if (!routeAt(s, m.index)) continue;
      const x = pick(args(s, m.index + m[0].length - 1), m);
      if (visitor(x) || (id === "unserialize-visitor" && x && ofRequest(x))) add(id, place(s.file, s.text, m.index));
    }
  };
  call(/(?:\bserialize\.unserialize|(?<![\w$.])unserialize)\s*\(/g, "unserialize-visitor", (l) => l[0], /node-serialize|serialize-to-js|funcster/);
  call(/\b(?:yaml|YAML|jsyaml)\.load(?:All)?\s*\(/g, "unserialize-visitor", (l) => (l.some((x) => /DEFAULT_FULL_SCHEMA|js-yaml-js-types/.test(code.slice(...x))) ? l[0] : null));
  call(/\bvm\d?\.(?:runInContext|runInNewContext|runInThisContext|compileFunction)\s*\(|\bnew\s+(?:vm\.)?Script\s*\(/g, "run-visitor", (l) => l[0], /["'](?:node:)?vm["']/);
  call(/(?<![\w$.])ejs\.(?:render|compile)\s*\(|\b[hH]andlebars\.compile\s*\(|(?<![\w$.])pug\.(?:render|compile)\s*\(|\bnunjucks\.renderString\s*\(|(?<![\w$])(?:_|lodash)\.template\s*\(|\bdoT\.template\s*\(|\bEta?\w*\.renderString\s*\(/g, "template-visitor", (l) => l[0]);
  for (const m of code.matchAll(/["']?\$where["']?\s*:\s*/g)) if (routeAt(s, m.index) && visitor([m.index + m[0].length, exprEnd(bare, m.index + m[0].length)])) add("run-visitor", place(s.file, s.text, m.index));
  // settings[body.section][body.key] = body.value
  for (const m of bare.matchAll(/\[([^[\]\n]{1,80})\]\s*\[([^[\]\n]{1,80})\]\s*=(?![=>])/g)) {
    const a = m.index + 1;
    const b = m.index + m[0].indexOf(m[2], m[1].length + 2);
    const x = source(s, a, a + m[1].length);
    const y = source(s, b, b + m[2].length);
    if (x && y && !x.num && !y.num && !x.param && routeAt(s, m.index) && !/__proto__|hasOwn|Object\.create\(null\)|includes\(|\.has\(|allow/i.test(code)) add("merge-visitor", place(s.file, s.text, m.index));
  }
}

/** Functions that copy one object into another key by key, into the object itself, with no look at the key: their names. */
function deepCopies(s) {
  const out = [];
  for (const fn of s.fns) {
    if (!fn.name || fn.body[1] - fn.body[0] > 2500) continue;
    const t = s.bare.slice(...fn.body);
    const params = [...s.bare.slice(...fn.params).matchAll(/(?:^|,)\s*([\w$]+)/g)].map((m) => m[1]);
    if (params.length < 2 || !new RegExp(`\\b${fn.name.replace(/\$/g, "\\$")}\\s*\\(`).test(t) || !/\bfor\s*\(|\.forEach\s*\(/.test(t)) continue;
    const into = /(?<![\w$.])([\w$]+)\s*\[\s*([\w$]+)\s*\]\s*=(?!=)/.exec(t);
    if (into?.[1] !== params[0] || /__proto__|constructor|hasOwn|prototype|Object\.create\(\s*null/.test(s.code.slice(...fn.body))) continue;
    // any question about the key itself: a list it is on, a name it must not have
    const key = into[2].replace(/\$/g, "\\$");
    if (new RegExp(`\\bif\\s*\\([^{;\\n]{0,200}(?<![\\w$.])${key}\\b`).test(t.replace(new RegExp(`\\[\\s*${key}\\s*\\]|(?<![\\w$.])${key}\\s+in\\b`, "g"), " ")) || /\bObject\.(?:keys|entries)\([^()]*\)\s*\.filter\(/.test(t)) continue;
    if (new RegExp(`(?<![\\w$.])${into[1]}\\s*=\\s*(?:\\{|Object\\.assign|structuredClone)`).test(t)) continue;
    out.push(fn.name);
  }
  return out;
}

const ACTS = /innerHTML|insertAdjacentHTML|\beval\s*\(|new\s+Function|(?<![\w$])location(?:\.href)?\s*=(?!=)|location\.(?:assign|replace)\s*\(|window\.open\s*\(|(?:local|session)Storage\.setItem|document\.cookie\s*=|\bset(?:Access|Auth|Id)?(?:Token|Session|User|Auth)\w*\s*\(|\.setSession\s*\(|\bsignIn\w*\s*\(|(?<![\w$.])fetch\s*\(|\baxios\b|router\.(?:push|replace)\s*\(|navigate\s*\(/;

/** Messages between windows: a listener that acts on anyone's, a token sent to anyone. */
function messages(add, s) {
  const { bare, code } = s;
  for (const m of code.matchAll(/(?:window|globalThis|top|parent)\s*\.\s*(?:addEventListener\s*\(\s*["'`]message["'`]\s*,\s*|onmessage\s*=\s*)/g)) {
    const from = m.index + m[0].length;
    let fn = s.fns.find((f) => f.at >= from && f.at <= from + 12 && !/[,;]/.test(bare.slice(from, f.at)));
    if (!fn) {
      const name = /^[\w$]+/.exec(bare.slice(from, from + 80))?.[0];
      const list = s.fns.filter((f) => f.name === name);
      fn = list.filter((f) => f.at < from).at(-1) ?? list[0];
    }
    if (!fn) continue;
    const t = code.slice(fn.at, fn.body[1]);
    if (/origin|\.source\b|isTrusted|\.ports\b/i.test(t) || !/\bdata\b/.test(t) || !ACTS.test(bare.slice(fn.at, fn.body[1]))) continue;
    // a helper of the app's own is given the whole event: it may be the one that looks
    const event = /^[\w$]+/.exec(bare.slice(...fn.params).trim())?.[0];
    if (event && new RegExp(`[\\w$]\\(\\s*${event}\\s*[,)]`).test(t.slice(fn.params[1] - fn.at + 1))) continue;
    add("message-any-origin", place(s.file, s.text, m.index));
  }
  for (const m of code.matchAll(/\bpostMessage\s*\(/g)) {
    const near = code.slice(m.index, m.index + 900);
    const sent = /^postMessage\s*\(((?:(?!postMessage)[\s\S]){1,700}?),\s*(["'`])\*\2\s*,?\s*\)/.exec(near)?.[1];
    if (!sent || /csrf|xsrf|pushToken|tokenCount|maxTokens/i.test(sent)) continue;
    if (/(?:^|[{,(\s.$])["']?(?:access_?token|id_?token|refresh_?token|auth_?token|session_?token|token|jwt|api_?key|password|secret|credentials?)["']?\s*(?=[,:}\s)])(?!\s*:\s*(?:null|true|false|\d))/i.test(sent.replace(/(["'`])(?:(?!\1)[^\n:{}]){1,80}\1(?!\s*:)/g, " "))) add("message-token-any", place(s.file, s.text, m.index));
  }
}

const MODEL_CALL = /\.chat\.completions\.(?:create|parse|stream)\s*\(|\.responses\.(?:create|stream)\s*\(|\.messages\.(?:create|stream)\s*\(|(?<![\w$.])(?:generateText|streamText|generateObject|streamObject|generateImage)\s*\(|\.generateContent(?:Stream)?\s*\(|\.images\.(?:generate|edit)\s*\(|\.create(?:ChatCompletion|Completion|Image)\s*\(|\breplicate\.(?:run|predictions\.create)\s*\(|\bfal\.(?:run|subscribe)\s*\(/g;
const MODEL_ADDRESS = /["'`]https:\/\/(?:api\.openai\.com\/v1|api\.anthropic\.com\/v1|openrouter\.ai\/api|generativelanguage\.googleapis\.com|api\.groq\.com|api\.mistral\.ai|api\.perplexity\.ai|api\.together\.xyz|api\.deepseek\.com|api\.x\.ai|ai\.gateway\.lovable\.dev|api\.elevenlabs\.io|api\.replicate\.com)/g;

/** Paid calls a stranger can make the app pay for: a language model, text messages, mail to anyone. */
function bills(add, repo, env, s, only = -1) {
  const { bare, code } = s;
  const open = (i) => {
    const fn = routeAt(s, i);
    // it only answers its own machine: a tool for one person
    if (/\.listen\s*\([^()\n]{0,80}["'`](?:127\.0\.0\.1|localhost|::1)["'`]/.test(code)) return null;
    if (!fn || env.gated(s.file, s, fn) || env.limited(s, fn) || /cron|webhook|internal|worker|queue|scheduled/i.test(s.file) || STAFF.test(s.file)) return null;
    // Supabase asks for a key in front of a function unless the project turned that off
    const edge = /(?:^|\/)supabase\/functions\/([\w-]+)\//.exec(s.file)?.[1];
    if (edge && ![...repo.conf].some(([p, t]) => /supabase\/config\.toml$/.test(p) && new RegExp(`\\[functions\\.["']?${edge}["']?\\][^[]*verify_jwt\\s*=\\s*false`).test(t))) return null;
    const text = gateOf(repo, env, s, fn, true);
    if (asks(text) || LIMITS.test(plainly(text).replace(LIMIT_OFF, "")) || forStaffBesideChat(text)) return null;
    // the visitor brings a key of their own, so it is their money
    if (/\bapi_?key\b/i.test(bare.slice(...fn.body)) && [...bare.slice(...fn.body).matchAll(/\bapi_?key\b\s*(:)?/gi)].some((m) => {
      const at = fn.body[0] + m.index;
      const k = m[1] ? skipWs(bare, at + m[0].length) : at;
      const v = source(s, k, exprEnd(bare, k));
      return v && v.v !== "whole";
    })) return null;
    // it does what a stranger's request says
    return /\b(?:req|request)\b\s*\.\s*(?:json|body|formData|text|query)|c\.req\.|readBody|getQuery|event\.body|\bformData\b|searchParams/.test(bare.slice(...fn.body)) || ["action", "call", "trpc"].includes(kindOf(s, fn)) ? fn : null;
  };
  const said = new Set();
  const name = (id, i) => {
    for (const at of reached(s, i, env)) {
      const here = routeAt(s, at);
      if (!here || said.has(here)) continue;
      said.add(here);
      if (!open(at)) continue;
      add(id, place(s.file, s.text, at));
    }
  };
  if (only >= 0) return name("model-open", only);
  for (const m of bare.matchAll(MODEL_CALL)) {
    const [x] = args(s, m.index + m[0].length - 1);
    if (/messages/.test(m[0]) && !(x && bare[x[0]] === "{" && keys(s, x[0]).some((k) => /^(?:model|max_tokens)$/.test(k.key ?? "")))) continue;
    name("model-open", m.index);
  }
  for (const m of code.matchAll(MODEL_ADDRESS)) if (/fetch\s*\(|axios|\bky\b|\bgot\b|\brequest\s*\(/.test(bare) && !/\/models["'`?]/.test(code.slice(m.index, m.index + 120))) name("model-open", m.index);
  for (const m of bare.matchAll(/\.messages\.create\s*\(|\.emails\.send\s*\(|\.sendMail\s*\(|\b(?:sgMail|sendgrid|mailgun|postmark\w*)\.(?:send|sendEmail)\s*\(/g)) {
    const [x] = args(s, m.index + m[0].length - 1);
    if (!x || bare[x[0]] !== "{") continue;
    const list = keys(s, x[0]);
    const to = list.find((k) => k.key === "to" || k.key === "To");
    if (!to || list.some((k) => k.key === "model")) continue;
    const at = bare[to.from] === "[" ? [to.from + 1, exprEnd(bare, to.from + 1)] : [to.from, to.to];
    if (!source(s, ...at)) continue;
    if (/messages/.test(m[0])) name("sms-open", m.index);
    else if (list.some((k) => /^(?:subject|html|text|body|react)$/.test(k.key ?? "") && fromVisitor(s, k))) name("mail-open", m.index);
  }
}

/**
 * Where a route of this file reaches a place: the place itself, or the calls of the function (or the uses of the name)
 * it is in. A function other files import is kept in `env.paid` for them.
 */
function reached(s, i, env) {
  if (routeAt(s, i)) return [i];
  const fn = s.fns.find((f) => f.body[0] <= i && i < f.body[1]);
  const name = fn ? fn.name : /(?:const|let|var)\s+([\w$]+)\s*(?::[^=\n]{1,60})?=\s*$/.exec(s.bare.slice(Math.max(0, i - 120), i))?.[1];
  if (!name) return [];
  const x = name.replace(/\$/g, "\\$");
  if (fn && new RegExp(`export\\s+(?:default\\s+)?(?:async\\s+)?(?:function|const)\\s+${x}\\b|exports\\.${x}\\b|module\\.exports\\s*=\\s*(?:\\{[^}]*\\b)?${x}\\b|export\\s*\\{[^}]*\\b${x}\\b`).test(s.bare)) env.paid.push({ file: s.file, name });
  return [...s.bare.matchAll(new RegExp(`(?<![\\w$.])${x}${fn ? "\\s*\\(" : "\\b"}`, "g"))].map((m) => m.index).filter((k) => routeAt(s, k)).slice(0, 20);
}

const PAGE_KEY = /\b(?:NEXT_PUBLIC|VITE|REACT_APP|EXPO_PUBLIC|NUXT_PUBLIC|GATSBY|PUBLIC)_\w*(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GROQ|OPENROUTER|MISTRAL|REPLICATE|ELEVEN_?LABS|PERPLEXITY|DEEPSEEK|STABILITY|HUGGING_?FACE|TOGETHER|RESEND|SENDGRID|TWILIO_AUTH)\w*(?:KEY|TOKEN)\b/;

/** A paid service's key that the framework puts into the page. A name read only by a route stays on the server. */
function pageKeys(add, s) {
  if (/^\s*["']use server["']/.test(s.code) || ROUTE_FILE.test(s.file) || SERVER.test(s.file) || /(?:^|\/)(?:server|api|functions|scripts)\/|\.server\./.test(s.file)) return;
  const m = PAGE_KEY.exec(s.code);
  if (m && !/_HAS_|_ENABLED$/.test(m[0])) add("model-key-page", place(s.file, s.text, m.index));
}

/** Whether a letter's subject or words are the visitor's own, whole or inside a template (a name in a greeting is not). */
function fromVisitor(s, k) {
  const v = source(s, k.from, k.to);
  if (v) return true;
  for (const m of s.bare.slice(k.from, k.to).matchAll(/\$\{\s*([^{}]{1,120})\}/g)) {
    const at = k.from + m.index + m[0].indexOf(m[1]);
    const w = source(s, at, at + m[1].length);
    if (w && /message|body|content|html|text|note|description|comment/i.test(w.key ?? "")) return true;
  }
  return false;
}

/** Uploads kept under the visitor's own ending in a folder the site serves. */
function uploads(add, repo, env, s) {
  const { bare, code } = s;
  const looks = /mime|allowed|whitelist|fileFilter|sharp\s*\(|file-type|fileTypeFrom|sanitiz|basename|\.endsWith\(|\.type\s*(?:[!=]==|\.startsWith)|image\/|\.includes\(\s*(?:ext|file|type)|\.replace\(/i;
  if (looks.test(code)) return;
  const spelled = (a, b, deep = 0) => {
    let t = code.slice(a, b);
    if (deep < 4) for (const m of bare.slice(a, b).matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)) {
      const d = lookup(s, m[0], a + m.index);
      if (d?.expr && !(a >= d.expr[0] && a < d.expr[1]) && t.length < 4000) t += ` ${spelled(d.expr[0], d.expr[1], deep + 1)}`;
    }
    return t;
  };
  // the folder has an address: a static handler for it, or the answer gives `/uploads/${name}` back
  const served = (folder) => !!folder && !/^(?:tmp|temp|data|private|storage)$/i.test(folder) && (new RegExp(`(?:url|src|path|link|location)\\w*["']?\\s*[:=]\\s*["'\`]/${folder}/`, "i").test(code) || [...repo.code.files.values()].some((x) => x.includes(folder) && new RegExp(`(?:express\\.static|serveStatic|[sS]taticAssets|fastifyStatic|fastify/static)[^;]{0,200}\\b${folder}\\b`).test(x)));
  for (const m of bare.matchAll(/(?<![\w$])(?:writeFile|writeFileSync|createWriteStream|mv)\s*\(/g)) {
    const [x] = args(s, m.index + m[0].length - 1);
    const fn = routeAt(s, m.index);
    if (!x || !fn) continue;
    const t = spelled(x[0], x[1]);
    if (/(?:file|upload|image|photo|avatar|document|\w*File)\w*(?:\?\.|!?\.)(?:name|originalname|originalFilename)\b|(?:data|part|file|upload)\w*(?:\?\.|!?\.)filename\b/.test(t) && (/["'`/]public(?:["'`/]|$)|static/.test(t) || served(/["'`](?:\.?\/)?([\w-]{3,40})["'`/]/.exec(t)?.[1])) && !forStaff(gateOf(repo, env, s, fn))) add("upload-own-name", place(s.file, s.text, m.index));
  }
  if (/multer/.test(code) && /diskStorage/.test(code)) {
    const m = /filename\s*:?\s*(?:function\s*)?\(?[^)]{0,80}\)?\s*(?:=>)?\s*\{?[\s\S]{0,400}?cb\(\s*null\s*,[^\n]{0,200}originalname/.exec(code);
    const folder = /destination\s*:?[\s\S]{0,200}?["'`]\.?\/?([\w./-]+)["'`]/.exec(code)?.[1]?.replace(/\/$/, "").split("/").at(-1);
    if (m && folder && (/(?:^|\/)public(?:\/|$)/.test(code.slice(m.index - 300 < 0 ? 0 : m.index - 300, m.index)) || [...repo.code.files.values()].some((t) => new RegExp(`express\\.static\\([^\\n]{0,120}${folder}\\b`).test(t)))) add("upload-own-name", place(s.file, s.text, m.index));
  }
}

/** The page's own code that writes a plan, credits or a role: Supabase and Firestore called from the browser. */
function browserWrites(add, s) {
  if (/admin|service_?role|"use server"/i.test(s.file + s.code)) return;
  const name = (list) => {
    const k = list.find((x) => x.key && PLAN.test(x.key) && !/^["'`]?(?:free|0|false|null)["'`]?$/.test(s.code.slice(x.from, x.to).trim()));
    if (k) add("plan-browser", place(s.file, s.text, k.from));
  };
  for (const c of dbCalls(s)) if (c.lib === "supabase" && (["update", "upsert"].includes(c.op) ? PEOPLE.test(c.table) || PLANS.test(c.table) : c.op === "create" && /^(?:user_?)?(?:subscriptions?|credits?|licen[cs]es?|entitlements?|memberships?)$/i.test(c.table) && !/trial|\bfree\b/i.test(s.code))) name(written(s, c));
  if (/firebase\/firestore/.test(s.code)) for (const m of s.bare.matchAll(/(?<![\w$.])(?:updateDoc|setDoc)\s*\(/g)) {
    const [ref, data] = args(s, m.index + m[0].length - 1);
    if (!ref || !data) continue;
    let t = s.code.slice(...ref);
    const d = /^[\w$]+$/.test(t.trim()) ? lookup(s, t.trim(), ref[0]) : null;
    if (d?.expr) t = s.code.slice(...d.expr);
    const table = /\bdoc\s*\(\s*[\w$.]+\s*,\s*["'`]([\w-]+)/.exec(t)?.[1];
    if (table && (PEOPLE.test(table) || PLANS.test(table))) name(written(s, { data: [data] }));
  }
}

/** The error's own text for developers in an answer, outside of a check that this is a developer's machine. */
function stacks(add, s) {
  // a server only this machine can reach shows them to its developer
  if (/\.listen\s*\([^\n)]*["'`](?:127\.0\.0\.1|localhost)["'`]/.test(s.code)) return;
  for (const m of s.bare.matchAll(/(?<![\w$.])(?:[\w$]+(?:\?\.|\.))+stack\b/g)) {
    if (!/err|ex|\be\b|fail/i.test(m[0]) || !routeAt(s, m.index)) continue;
    let answers = false;
    for (let p = s.around[m.index]; p >= 0; p = s.around[p]) {
      if (s.bare[p] !== "(") continue;
      const callee = /([\w$.]+(?:\([^()\n]*\)\.\w+)?)\s*$/.exec(s.bare.slice(Math.max(0, p - 80), p))?.[1] ?? "";
      if (/console|log|capture|report|track|insert|save|create/i.test(callee)) break;
      if (/(?:^|\.)(?:json|send|end|write)$|^Response$/.test(callee)) {
        answers = true;
        break;
      }
    }
    if (answers && !/NODE_ENV|isDev|isProd|development|DEBUG|debug|__DEV__/.test(s.code.slice(Math.max(0, m.index - 600), m.index + 200))) add("stack-shown", place(s.file, s.text, m.index));
  }
}

/** The names a file takes from the project's other files: Map(name here -> { file, name }), "*" for all of a file. */
function bindings(repo, s) {
  const out = new Map();
  for (const m of s.code.matchAll(/\bimport\s+([^"'`;()]{1,2000}?)\s+from\s*["']([^"'\n]+)["']|\b(?:const|let|var)\s+(\{[^{}]{1,1000}\}|[\w$]+)\s*=\s*require\(\s*["']([^"'\n]+)["']\s*\)/g)) {
    const file = resolveImport(repo.code, s.file, m[2] ?? m[4]);
    if (!file) continue;
    const said = m[1] ?? m[3];
    for (const x of (/\{([^}]*)\}/.exec(said)?.[1] ?? "").matchAll(/(?:^|,)\s*(?:type\s+)?([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?/g)) out.set(x[2] ?? x[1], { file, name: x[1] });
    const whole = /^\s*(?:\*\s+as\s+)?([\w$]+)/.exec(said)?.[1];
    if (whole) out.set(whole, { file, name: "*" });
  }
  return out;
}

/** The functions of a file by their names. */
function called(s) {
  if (!s.called) {
    s.called = new Map();
    for (const f of s.fns) if (f.name) (s.called.get(f.name) ?? s.called.set(f.name, []).get(f.name)).push(f);
  }
  return s.called;
}

const TOUCHES = /unit_amount|purchase_units|paymentIntents|\.\s*(?:create|insert|insertOne|update\w*|upsert|save|set|find\w*|select|query|execute|prepare)\s*(?:<[^()]*>)?\(|\bsql`/;

/**
 * A route that hands what it was sent to a function of the app's own (`createUser(req.body)`, `createCheckout(cart)`):
 * that function is read once more, with what it is given, and the route's checks count for it. Said at the route's
 * line, where the visitor's value goes in. `open(file)`: another file, taken apart.
 */
function lend(add, repo, env, s, openOther) {
  if (/cron|webhook|internal|worker|queue|scheduled/i.test(s.file) || STAFF.test(s.file)) return;
  let names = null;
  let left = 60;
  for (const m of s.bare.matchAll(/(?<![\w$.])(?:([A-Za-z_$][\w$]*)\.)?([A-Za-z_$][\w$]*)\s*\(/g)) {
    if (WORDS.has(m[2]) || m[1] === "this") continue;
    names ??= bindings(repo, s);
    // the file a function is in: this one, the one its name comes from, or the one its object (or its class) comes from
    let to = null;
    if (!m[1]) to = names.get(m[2]) ?? { file: s.file, name: m[2] };
    else {
      const made = names.has(m[1]) ? null : /^new\s+([A-Z][\w$]*)/.exec(s.bare.slice(...(lookup(s, m[1], m.index)?.expr ?? [0, 0])))?.[1];
      const of = names.get(made ?? m[1]);
      if (of) to = { file: of.file, name: m[2] };
    }
    if (!to || to.name === "*") continue;
    const route = routeAt(s, m.index);
    if (!route || route.kind === "given") continue;
    const own = to.file === s.file;
    let t = own ? s : openOther(to.file);
    const find = (x) => x && called(x).get(to.name)?.find((f) => !kindOf(x, f));
    let fn = find(t);
    // a file that only passes others on: index.js
    if (!fn && t && t !== s && (t.passes ??= /\bexport\s*(?:\*|\{)|module\.exports/.test(t.bare))) for (const next of importsOf(repo.code, to.file).slice(0, 12)) if (!fn && (repo.code.files.get(next) ?? "").includes(to.name)) fn = find((t = openOther(next)));
    if (!fn || !TOUCHES.test(t.bare.slice(...fn.body))) continue;
    const takes = args(s, m.index + m[0].length - 1).map((x) => handed(s, ...x));
    if (!takes.some(Boolean) || left-- <= 0) continue;
    const texts = [false, true].map((deep) => `${gateOf(repo, env, s, route, deep)}\n${gateOf(repo, env, t, fn, deep)}`);
    const was = { gate: fn.gate, kind: fn.kind };
    Object.assign(fn, { kind: "given", takes, gate: texts, gated: env.gated(s.file, s, route) });
    const say = (id) => add(id, place(s.file, s.text, m.index));
    saves(say, repo, env, t, fn);
    finds(say, repo, env, t, fn);
    money(say, repo, env, t, fn);
    delete fn.takes;
    delete fn.gated;
    Object.assign(fn, was);
  }
}

/** What an argument is, when a visitor's value is in it: the value itself, or an object with some of them in it. */
function handed(s, a, b) {
  const v = source(s, a, b);
  if (v) return v;
  const [x] = peel(s, a, b);
  if (s.bare[x] !== "{") return null;
  if (everything(s, a, b)) return { v: "whole", key: null, json: true };
  const fields = new Map();
  for (const k of keys(s, x)) {
    const w = k.key ? source(s, k.from, k.to) : null;
    if (w) fields.set(k.key, w);
  }
  return fields.size ? { v: "made", key: null, fields } : null;
}

const OUTSIDE = /(?:localStorage|AsyncStorage)\s*\.\s*setItem\s*\(\s*["'`]((?:[\w.:-]*[_.:-])?(?:access|auth|id|refresh|session|jwt|bearer|user|teacher|admin|api)?[_-]?(?:[tT]oken|jwt))["'`]/;

/** Every hole of these kinds in the source files: Map(rule -> places). `repo`: repo.mjs readRepo. */
export function holes(repo) {
  const { found, add } = collector();
  const env = project(repo);
  const copies = new Set();
  const later = [];
  let kept = false;
  for (const [file, text] of repo.code.files) {
    if (!JS.test(file) || TOOLING.test(file) || text.length > 600_000) continue;
    // a page or a component answers nobody: only the few rules about the browser read it
    const page = CLIENT.test(text) || (/\.(?:[jt]sx|vue|svelte|astro)$/i.test(file) && !SERVER.test(file) && !/["']use server["']/.test(text)) || !(ROUTE_FILE.test(file) || ANSWERS.test(text) || PAID.test(text));
    // the project's own way of copying objects, kept in a file of its own
    if (page && COPIES.test(text) && /\]\s*=(?!=)/.test(text) && !CLIENT.test(text) && /\.[cm]?[jt]s$/i.test(file) && text.length < 100_000) for (const n of deepCopies(apart(file, open(repo, file)))) copies.add(n);
    if (!(page ? BROWSER : WANTED).test(text) || text.split("\n", 3).some((l) => l.length > 20_000)) continue;
    const f = open(repo, file);
    let s = null;
    const parts = () => {
      if (!s) {
        s = apart(file, f);
        s.mongo = env.mongo || /["'](?:mongoose|mongodb)["']/.test(text);
      }
      return s;
    };
    if (/postMessage|onmessage|["'`]message["'`]/.test(text)) messages(add, parts());
    if (!kept && !SERVER.test(file)) {
      const m = OUTSIDE.exec(f.code);
      // a value the page makes up itself is a name for this browser, not a sign-in
      if (m && !/csrf|xsrf|push|device|fcm|design/i.test(m[1]) && !/^[^\n]{0,40}(?:random|uuid|nanoid)/i.test(f.code.slice(m.index + m[0].length, m.index + m[0].length + 200))) {
        add("token-storage", place(file, text, m.index));
        kept = true;
      }
    }
    if (/nodeIntegration["']?\s*:\s*true/.test(f.code) && /\.loadURL\(\s*["'`]https?:\/\/(?!localhost|127\.|0\.0\.0\.0|\[::1\])/.test(f.code)) add("electron-node", place(file, text, f.code.search(/nodeIntegration["']?\s*:\s*true/)));
    if (/_?SECRET|_KEY|_PASS|_TOKEN|secret|jwt|jose|none["'`]/.test(text) && !CLIENT.test(text)) secrets(add, parts());
    if (!SERVER.test(file) && /\.from\s*\(|updateDoc|setDoc/.test(text) && (CLIENT.test(text) || /["']firebase\/firestore["']/.test(text) || /\.(?:[jt]sx|vue|svelte)$/.test(file) || /(?:^|\/)(?:hooks|components|contexts|pages|stores?)\//.test(file)) && !/export\s+default\s+async\s+function/.test(text)) browserWrites(add, parts());
    if (PAGE_KEY.test(text)) pageKeys(add, parts());
    if (/pass|pwd|\bpin|code|\botp|token|\.(?:json|send)\s*\(/i.test(f.bare)) passwords(add, repo, env, parts());
    if (page) continue;
    if (/\.(?:create|insert|update|upsert|set|save|find\w*|delete\w*|values|select|add|where|insertOne|updateOne|get|run|query|execute|prepare)\s*(?:<[^()]*>)?\(|\bsql`/.test(f.bare)) {
      saves(add, repo, env, parts());
      finds(add, repo, env, parts());
      if (/["']use server["']|[pP]rocedure\b/.test(text) || /\+page\.server\.[jt]s$/.test(file)) openChanges(add, repo, env, parts());
    }
    if (/cookie/i.test(f.bare)) fixedCookies(add, repo, parts());
    if (/unit_amount|amount|purchase_units/.test(f.bare)) money(add, repo, env, parts());
    if (/billingPortal/.test(f.bare)) portals(add, repo, env, parts());
    if (/serialize|yaml|\bvm|\$where|template|render|compile|\]\s*=/i.test(f.code)) runs(add, parts());
    if (s === null && (/\b(?:req|request|event|c)\b/.test(f.bare) || /["']use server["']/.test(text))) parts();
    if (/[cC]ompletion|messages|responses|generate|stream(?:Text|Object)|replicate|fal\.|https:\/\/|emails|sendMail|sgMail|send/.test(f.code)) bills(add, repo, env, parts());
    if (/writeFile|createWriteStream|multer|\.mv\s*\(/.test(f.bare)) uploads(add, repo, env, parts());
    if (/\.stack\b/.test(f.bare)) stacks(add, parts());
    if (/\bfor\s*\(|\.forEach/.test(f.bare) && /\]\s*=/.test(f.bare)) for (const n of deepCopies(parts())) copies.add(n);
    if (s) later.push(s);
  }
  const others = new Map(later.map((s) => [s.file, s]));
  const openOther = (file) => {
    if (!others.has(file)) {
      const text = repo.code.files.get(file) ?? "";
      const reads = JS.test(file) && !TOOLING.test(file) && text.length <= 600_000 && TOUCHES.test(text) || /\bexport\s*(?:\*|\{)|module\.exports/.test(text.slice(0, 5000)) && text.length < 20_000;
      const s = reads ? apart(file, open(repo, file)) : null;
      if (s) s.mongo = env.mongo || /["'](?:mongoose|mongodb)["']/.test(text);
      others.set(file, s);
    }
    return others.get(file);
  };
  for (const s of later) lend(add, repo, env, s, openOther);
  // a route that calls another file's function for a paid model
  for (const { file, name } of env.paid) for (const s of later) {
    if (s.file === file || !new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}\\s*\\(`).test(s.bare) || !importsOf(repo.code, s.file).includes(file)) continue;
    const at = [...s.bare.matchAll(new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$")}\\s*\\(`, "g"))].map((m) => m.index).find((k) => routeAt(s, k));
    if (at !== undefined) bills(add, repo, env, s, at);
  }
  // one of the project's own copies, given a visitor's object somewhere
  if (copies.size) for (const s of later) for (const m of s.bare.matchAll(new RegExp(`(?<![\\w$.])(?:${[...copies].map((x) => x.replace(/\$/g, "\\$")).join("|")})\\s*\\(`, "g"))) {
    if (!routeAt(s, m.index)) continue;
    const from = args(s, m.index + m[0].length - 1)[1];
    const v = from ? source(s, ...from) : null;
    if (v && v.json && !v.parsed && !v.str) add("merge-visitor", place(s.file, s.text, m.index));
  }
  return found;
}

/** Something in the file answers a request, an action or a call. */
const ANSWERS = /\bcookies\s*\(|\b_?req(?:uest)?\b|["']use server["']|\bc\.req\b|defineEventHandler|eventHandler|onCall|Procedure\b|\bformData\b|\bctx\b|\bevent\.(?:body|queryStringParameters|request)|express-session|cookie-session|cookie-parser/;
/** A paid model's own words, in a file the routes may call. */
const PAID = /\.chat\.completions\.|\.create(?:Chat)?Completion\s*\(|\.responses\.create|\.messages\.create|generateContent|(?:generate|stream)(?:Text|Object)\s*\(|https:\/\/api\.(?:openai|anthropic)\.com/;
const COPIES = /(?:function|const)\s+\w*(?:merge|extend|assign|deep|defaults|mixin)/i;
/** A word some rule needs: a file with none of them is not taken apart. */
const OF_BOTH = String.raw`postMessage|onmessage|["'\x60]message["'\x60]|\balgorithms?\b|\bjwt\.|setItem|nodeIntegration|updateDoc|setDoc|\.from\s*\(|(?:[pP]ass(?:word|code)?|PASSWORD|\bpin(?:Code)?|accessCode)\w{0,40}(?:\.\w+(?:\(\))?)?\s*===?|===?\s*\w{0,40}(?:[pP]ass(?:word|code|phrase)|PASS(?:WORD|CODE|PHRASE))|_SECRET|SECRET_|_KEY|_PASS|_TOKEN|_CODE|jsonwebtoken|["']jose["']|createHash|CryptoJS|subtle\.digest`;
const BROWSER = new RegExp(OF_BOTH);
const WANTED = new RegExp(`${OF_BOTH}|\\b(?:create|insert\\w*|update\\w*|upsert|delete\\w*|find\\w*|save|set|add|push|select|run|query|execute|prepare)\\s*(?:<[^()\\n]*>)?\\(|sql\\x60|\\$\\{|unit_amount|purchase_units|billingPortal|unserialize|yaml|\\bvm\\b|\\$where|template|render|compile|[cC]ompletion|messages|generate|stream|https://|emails|sendMail|sgMail|writeFile|createWriteStream|multer|[mM]erge|[eE]xtend|["']use server["']|\\.stack\\b|\\.(?:json|send)\\s*\\(|\\bfor\\s*\\(|session`);
