// What a brief must not carry: words that are about one visitor. A recording has no typed text in it (it is dots before it
// leaves the browser) and no e-mail address or long number, but the page itself can show a person's name on a button, and
// an error can quote what they sent. A brief is pasted into chats, issues and commits, so such words are taken out of
// the visits before anything is made of them. Used by `genclass brief` (brief.mjs).
//
// Invariants:
// - Pure: visits and code in, visits out; what comes in is never changed.
// - A control's words stay when they stand in this folder's code, or when visitors in different places saw the same ones
//   (a product's name). Otherwise only the parts that stand in the code stay, and the rest is "…".
// - An error is read word by word: a word stays when browsers use it in their own messages (SAID), when two of them stand
//   in the code beside each other, or when it is a name of the code's in a place where a browser puts one ("x.map is not a
//   function", "(reading 'state')"). Never by the error's type or its first words: an app throws a TypeError with any words
//   it likes. What an error quotes of an answer stays when it is the start of a web page, or stands in the code.
// - Addresses stay, without e-mails and long numbers, and without the name that follows "/users/", "/patients/" and
//   such. Another page's address can still name a person: that is the site's own public address, and the brief says where.
// - Seen twice proves nothing: one person comes back, on the phone and from another town too. CROWD visits, from as many
//   places.
// - One pass over each text, whatever is in it: anybody can send an event with words made to be slow to match.

/** So many visits, from as many places, show that words are the page's and not one person's. */
const CROWD = 3;
const HIDDEN = "…";
const EMAIL = /[\w.!#$&'*+/=?^`{|}~-]+(?:@|%40)[a-z\d-]+(?:\.[a-z\d-]+)+/gi;
/** Seven digits or more, with what people write between them: a phone, an order, a card. */
const LONG_NUMBER = /\+?\d(?:[\s().-]{0,3}\d){6,}/g;
/** Words browsers, and the loaders bundlers add, use in their own messages. None of them is a person's name. */
const SAID = new Set(
  `a aborted access accessed accessing add after allowed already an and any are argument arguments array as assign
  assignment at attempted attempting await be because been before being bigint blocked boolean but by call called can
  can't cannot character characters child chunk circular class cloned closed code collection column completed const
  constant construct constructor contains content convert converted converting could count cross-origin css currency
  cyclic data date dead declaration define defined definition delete denied destructure destructured did digits
  document does double-quoted during dynamically element elements empty end eof error errors evaluating exceeded
  execute expected explicit export expression extends extensible failed fetch fetching fewer file find first focused
  for format found frame from function generator get getter group handler has here hex hooks html http https hydration
  identifier iframe illegal immutable import imported importing in incorrect index infinite information initial
  initialization initialize input insecure instance insufficient interrupted invalid is it iterable iterator its json
  key keyword language large left left-hand length lexical limit limits line list literal load loaded loading locale
  loop malformed many match maximum memory message method minified missing mix module more much must name need network
  new no node non-whitespace not notifications null number object objects of offline on only operand operation operator
  option or origin other out outside parameter parent parse pattern pause permission play position precision prevent
  primitive private promise properties property prototype provided quota radix range react read read-only reading
  readonly reason recursion redeclare redefine reduce reference regular rejected removed render rendered renders
  request requires reserved resizeobserver resource response return right script search security selector send server
  set setter setting side signal size source sources spread stack state statement status storage stream strict string
  structure style such suitable super supported symbol syntax target template text than that the then there this throw
  time timed timeout to token too transaction true try type types unable undefined undelivered unexpected unhandled
  unhandledrejection unknown unsupported unterminated uri url use used user using valid value values variable visit was
  when while window with without word xml you`.split(/\s+/),
);
/** A name in the code: a variable, a property, a call. */
const NAME = /^[\w$][\w$.[\]()?]{0,60}$/;
/** What stands right after a name when a browser says what is wrong with it. */
const WRONG = /^\s*is (?:not (?:a function|defined|a constructor|iterable|an object|extensible)|undefined\b|null\b|read-only)/;
/** What stands right before a quoted name of the code's. */
const NAMED = /(?:\((?:reading|setting|evaluating) |\b(?:propert(?:y|ies)|property:|execute|construct|variable:|operator to search for|lexical declaration|access|failed to (?:read|set) the|execute '[\w$]{1,40}' on|property '[\w$]{1,40}' (?:of|on|from)|the '[\w$]{1,40}' property (?:on|from)) )$/i;
/** What a number that is nobody's comes after. */
const NUMBERED = /\b(?:position|line|column|chunk|status|code|https?|length|size|index|than|of|to|error) \(?$/i;
/** The runtime's own words for what a finding is about, beside a browser's. */
const FOUND = new Set([...SAID, ..."about after answer app away before button clicked click clicks control double finding flight form from hidden http left link links listener listeners made message messages order over page pages poll polling press presses pressed question relation repeated reload retries retry same scroll second socket store submit submits suspense tab timer timers times twice update updates waiting write writes".split(" ")]);
/** A request at the start of what a finding is about. */
const ASKED = /^(?:response to |question about )?(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|WS|SSE)\b/;
/** The ids and the values in a control's place in the page: `#id`, `="value"`, `=value`. */
const KEYED = /(#)([^\s>:[\].#]+)|(=\s*)(?:(["'])(.*?)\4(?=\])|([^"'\]]+))/g;
const PAGE = /^\s*<(?:!doctype|html|\?xml|head|body)/i;
/** What comes before the words of an error: "Uncaught TypeError: ". */
const TYPE = /^(?:Uncaught\s+)?(?:\(in promise\)\s*)?(?:[\w$]*(?:Error|Exception|Warning)\b:?\s*)?/;
/** Pages about people: what follows in the address may name one of them. */
const ABOUT = /^(?:u|users?|patients?|customers?|clients?|members?|profiles?|people|persons?|contacts?|accounts?|employees?|students?|teachers?|doctors?|staff|team|guests?|hosts?|owners?|agents?|sellers?|leads?|candidates?|authors?|drivers?|tenants?|residents?|families|family|friends?|chats?|messages?|dm|inbox|search|find|lookup)$/i;
/** Words an app itself puts there. */
const ACTIONS = /^(?:new|edit|all|list|search|me|create|add|invite|import|export|settings|login|signin|signup|register|logout|profile|details?|history|orders?|invoices?|billing|security|password|reset|verify|archive|active|inactive|page|by|by-name|by-id|statement|bill|notes?|tags?|groups?|roles?|find|view|show|update|delete|remove|open|summary|activity|reports?|files?|documents?|bookings?|appointments?|visits?)$/i;

const flat = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Addresses and long numbers out of a text. */
export const quiet = (s) => s.replace(EMAIL, HIDDEN).replace(LONG_NUMBER, HIDDEN);

/**
 * Whether words stand in the code one after the other, as a function; without code nothing does. One word alone has to
 * stand there as a whole text ("Save" between quotes or tags): "will" and "max" are in all code, and are names too.
 * `texts`: everything that will be asked for. The code is read once, and only the pairs of these words are kept.
 */
function standsIn(code, texts) {
  if (!code) return () => false;
  let pairs = null;
  let alone = null;
  const read = () => {
    const need = new Set(texts().flatMap((t) => flat(t).split(" ")));
    pairs = new Set();
    alone = new Set();
    for (const text of [...code.files.values(), ...(code.words?.values() ?? [])]) {
      const low = text.toLowerCase();
      let was = "";
      for (const [w] of low.matchAll(/[\p{L}\p{N}]+/gu)) {
        const now = need.has(w) ? w : "";
        if (was && now) pairs.add(`${was} ${now}`);
        was = now;
      }
      // as it is written: "Max" is no `type="max"`
      for (const [, w] of text.matchAll(/["'`>]\s*([\p{L}\p{N}]{1,40})[.:!?…]*\s*(?=["'`<])/gu)) if (need.has(w.toLowerCase())) alone.add(w);
    }
  };
  return (s) => {
    const l = flat(s).split(" ");
    if (!l[0]) return true;
    if (!pairs) read();
    return l.length === 1 ? alone.has(/[\p{L}\p{N}]+/u.exec(s)[0]) : l.every((w, i) => !i || pairs.has(`${l[i - 1]} ${w}`));
  };
}

/** The parts of a text, two words or more, that stand in the code; everything else is "…". */
function knownParts(s, stands) {
  const words = s.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  const kept = [];
  for (let i = 0; i < words.length; ) {
    let k = i + 1;
    while (k < words.length && stands(`${words[k - 1]} ${words[k]}`)) k++;
    if (k - i >= 2) kept.push(...words.slice(i, k));
    else if (kept.at(-1) !== HIDDEN) kept.push(HIDDEN);
    i = k;
  }
  return kept.join(" ");
}

/** The pieces of an error: quoted text, or a run without spaces. An apostrophe inside a word opens and closes nothing. */
const PIECE = /"[^"]*"|(?<![\p{L}\p{N}])'(?:[^']|'(?=\p{L}))*'|“[^”]*”|`[^`]*`|\/[^\s/][^/]*\/[a-z]*(?=: )|[^\s"“”`]+|["“”`]/gu;

/** An error's message with only the words that say nothing about a visitor. One pass, a few steps for each piece. */
function errorWords(s, stands, address, own = SAID) {
  const pieces = [...s.matchAll(PIECE)].map((m) => ({ s: m[0], at: m.index, end: m.index + m[0].length }));
  // the pieces that are words, for pairs that stand in the code; brackets and commas around them are no part of a word
  const bare = pieces.map((p) => p.s.replace(/^[([{<,;:]+|(?:\(\))?[)\]}>,;:.!?]*$/g, ""));
  const pair = (i, k) => !!bare[i] && !!bare[k] && /[\p{L}\p{N}]/u.test(bare[i]) && /[\p{L}\p{N}]/u.test(bare[k]) && flat(bare[i]).includes(" ") === false && flat(bare[k]).includes(" ") === false && stands(`${bare[i]} ${bare[k]}`);
  let out = "";
  let last = 0;
  pieces.forEach((p, i) => {
    out += s.slice(last, p.at);
    last = p.end;
    const quote = /^["'“`]/.test(p.s) && p.s.length > 1;
    const word = quote ? p.s.slice(1, -1) : bare[i];
    // a pattern somebody's search was put into: what is between the slashes counts, not the flags after them
    const pattern = /^\/(?!\/)(.*)\/[a-z]*$/s.exec(p.s);
    let keep;
    if (pattern && /regular expression: $/i.test(s.slice(Math.max(0, p.at - 24), p.at))) keep = !/•/.test(pattern[1]) && stands(pattern[1]);
    else if (!/[\p{L}\p{N}]/u.test(word)) keep = true;
    else if (quote) keep = PAGE.test(word) || word.length === 1 || own.has(word.toLowerCase()) || stands(word) || (NAME.test(word) && !/\d{4}/.test(word) && NAMED.test(s.slice(Math.max(0, p.at - 90), p.at)));
    else if (/^(?:https?:)?\//.test(word)) keep = /^https?:\/\/(?:[^/]+\/?$|react\.dev\/)/.test(word) || /\.(?:m?js|css|wasm|json)(?:[?#:].*)?$/.test(word) || stands(word);
    else keep = own.has(word.toLowerCase()) || (/^#?\d{1,4}$/.test(word) && (word[0] === "#" || NUMBERED.test(s.slice(Math.max(0, p.at - 12), p.at)))) || (NAME.test(word) && ((!i || /,$/.test(pieces[i - 1].s)) ? WRONG.test(s.slice(p.end, p.end + 40)) : i === 3 && /^Can't find variable: $/.test(s.slice(0, p.at)))) || pair(i - 1, i) || pair(i, i + 1);
    // an address that stays for its ending still goes by the rule for addresses
    if (keep) out += !quote && /^(?:https?:)?\//.test(word) ? address(p.s) : p.s;
    else if (pattern) out += `/${HIDDEN}${p.s.slice(p.s.lastIndexOf("/"))}`;
    else if (quote) out += p.s[0] + HIDDEN + p.s.at(-1);
    else {
      const lead = /^[([{<,;:]*/.exec(p.s)[0];
      const rest = /[)\]}>,;:.!?]*$/.exec(p.s)[0];
      out += lead + HIDDEN + rest;
    }
  });
  return (out + s.slice(last)).replace(/…(?:[\s,]+…)+/g, HIDDEN);
}

/**
 * The same visits without words that are about one visitor. `code`: readCode's answer for the app's folder, or null.
 */
export function withoutPeople(visits, code) {
  const said = () => visits.flatMap((v) => [...(v.story.clicks ?? []).flatMap((k) => [k.l ?? "", k.k ?? ""]), ...(v.story.problems ?? []).map((p) => p.s ?? ""), ...(v.story.steps ?? []).map((x) => x.s ?? ""), ...v.story.pages.map((p) => p.route ?? "")]);
  const stands = standsIn(code, said);
  const seen = new Map();
  const see = (words, v) => {
    if (!words) return;
    const e = seen.get(words) ?? { visits: new Set(), places: new Set() };
    e.visits.add(v.rec);
    // a phone and a laptop in one town may be one person's; so may home and the phone's network, in two
    e.places.add(`${v.country} ${v.city}`);
    seen.set(words, e);
  };
  for (const v of visits) {
    for (const k of v.story.clicks ?? []) {
      see(k.l, v);
      for (const m of (k.k ?? "").matchAll(KEYED)) see(`key ${m[2] ?? m[5] ?? m[6]}`, v);
    }
    for (const p of v.story.problems ?? []) if (p.k === "error") see(p.s, v);
  }
  const crowd = (words) => {
    const e = seen.get(words);
    return !!e && e.visits.size >= CROWD && e.places.size >= CROWD;
  };
  const cache = new Map();
  const once = (kind, s, make) => {
    const key = `${kind} ${s}`;
    if (!cache.has(key)) cache.set(key, make());
    return cache.get(key);
  };
  const label = (s) => (s ? once("l", s, () => (crowd(s) || stands(s) ? quiet(s) : quiet(knownParts(s, stands)))) : (s ?? ""));
  /** An address: without what reads as a name after "/patients/". */
  const address = (s) =>
    s
      ? once("a", s, () => {
          let about = false;
          // what somebody searched for
          return s
            .replace(/\?[^#]+/s, `?${HIDDEN}`)
            .split("/")
            .map(quiet)
            .map((part) => {
              const hide = part.startsWith("@") || (about && /\p{L}{2,}/u.test(part) && !ACTIONS.test(part) && !part.startsWith(":") && !stands(part));
              about ||= ABOUT.test(part);
              return hide ? HIDDEN : part;
            })
            .join("/");
        })
      : (s ?? "");
  /**
   * Where a control stands in the page, without an id or a test id that names somebody ("#patient-ada-lovelace"): a
   * letter in its place, always the same one for one id, so that two controls stay two.
   */
  const ids = new Map();
  // letters: a title folds numbers, and rows that differ in one are one control
  const lettered = (i) => (i >= 26 ? lettered(Math.floor(i / 26) - 1) : "") + String.fromCharCode(97 + (i % 26));
  const numbered = (id) => {
    const name = id.replace(/\d+/g, "0");
    return HIDDEN + lettered(ids.get(name) ?? ids.set(name, ids.size).get(name));
  };
  const key = (s) => (s ? once("k", s, () => quiet(s.replace(KEYED, (m, a, id, b, q, value, bare) => ((id ?? value ?? bare) && !crowd(`key ${id ?? value ?? bare}`) && !stands(id ?? value ?? bare) ? (a ?? b + (q ?? "")) + numbered(id ?? value ?? bare) + (q ?? "") : m)))) : (s ?? ""));
  const addresses = (s) => s.replace(/(?<![\w<])\/[^\s"“”()]+/g, address);
  const error = (s) =>
    s
      ? once("e", s, () => {
          // "(app.js:120:7)" is the place, and no words
          const [, words, place] = /^(.*?)((?:\s*\((?:unhandledrejection|in promise|[^()]*:\d+(?::\d+)?)\))*)$/s.exec(s) ?? [null, s, ""];
          if (crowd(s)) return quiet(words) + (place ?? "");
          const head = TYPE.exec(words)?.[0] ?? "";
          return quiet(head + errorWords(words.slice(head.length), stands, address)) + (place ?? "");
        })
      : (s ?? "");
  // nothing left of its words: the control goes by its place in the page, so two of them stay two
  const named = (l) => (/[\p{L}\p{N}]/u.test(l) ? l : "");
  /** What stands between quotes in a sentence about a press is the control's words. */
  const quoted = (s) =>
    s
      .replace(/“([^”]*)”/g, (_, w) => `“${label(w)}”`)
      // the last one is open when the sentence was cut
      .replace(/(["'])(.*)$/s, (_, q, w) => {
        const end = w.lastIndexOf(q);
        return end < 0 ? q + label(w) + q : q + label(w.slice(0, end)) + w.slice(end);
      });
  /** A finding: its name, and then a request, a press ("second press of …"), an error or something of the app's own. */
  const finding = (s) => {
    const [, name, rest] = /^((?:GenClass finding: )?[^:"'“/]{1,60}: )(.*)$/s.exec(s ?? "") ?? [];
    if (rest && TYPE.exec(rest)?.[0]) return name + error(rest);
    if (rest && !ASKED.test(rest) && !/^second press of /.test(rest)) return name + quiet(errorWords(rest, stands, address, FOUND));
    return quiet(addresses(quoted(s ?? "")));
  };
  const step = (x) => {
    const s = x.s ?? "";
    if (x.k === "error") return { ...x, s: s.replace(/^((?:JavaScript error: )?)(.*)$/s, (_, a, b) => a + error(b)) };
    if (["click", "rage", "type", "pick"].includes(x.k)) return { ...x, s: s.replace(/“([^”]*)”/g, (_, w) => `“${label(w)}”`) };
    return { ...x, s: finding(s) };
  };
  return visits.map((v) => ({
    ...v,
    story: {
      ...v.story,
      pages: v.story.pages.map((p) => ({ ...p, route: address(p.route) })),
      clicks: (v.story.clicks ?? []).map((k) => ({ ...k, l: named(label(k.l)), k: key(k.k) })),
      steps: (v.story.steps ?? []).map(step),
      problems: (v.story.problems ?? []).map((p) => ({ ...p, r: address(p.r), s: p.k === "error" ? error(p.s) : finding(p.s) })),
    },
  }));
}
