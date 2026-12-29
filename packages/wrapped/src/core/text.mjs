// What a typed prompt says about the person who typed it, without keeping the prompt: a handful of counters per
// message (shouting, "make it better", corrections, threats, politeness...), the redaction every quote goes through,
// and the check that keeps sensitive messages out of the quote pool entirely.
//
// Invariants:
// - Pure and isomorphic: runs in Node (the CLI's collectors) and in the browser (an export dropped on the page).
// - Nothing here keeps text. analyzePrompt returns numbers and flags; quote text is produced only by redact(), and a
//   message that looksSensitive() is never offered as a quote, redacted or not.
// - Fast: called once per typed message (tens of thousands a year for a heavy user), a few regex tests each.

/** Secrets and personal details, replaced before any text can be shown. Order matters: keys before generic tokens. */
const REDACTIONS = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[private key]"],
  [/\b(?:sk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}|rk_(?:live|test)_[A-Za-z0-9]{16,}|pk_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{16,})\b/g, "[key]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b|\bglpat-[A-Za-z0-9_-]{16,}\b/g, "[key]"],
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g, "[key]"],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[key]"],
  [/\bAIza[0-9A-Za-z_-]{30,}\b/g, "[key]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[token]"],
  [/\b(?:gc|npm|pypi|hf|r8|nvapi|fw|gsk|xai|sess|tok)_[A-Za-z0-9_-]{16,}\b/g, "[key]"],
  [/((?:password|passwd|pwd|secret|token|api[_ -]?key|apikey|auth|bearer|credential)s?\s*[:=]\s*)["']?[^\s"',;]{4,}/gi, "$1[redacted]"],
  [/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/g, "Bearer [token]"],
  [/[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`)\]]+/gi, "[link]"],
  [/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[email]"],
  [/(?:\/Users|\/home|C:\\Users)[\\/][^\\/\s]+/g, "~"],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "[ip]"],
  [/\b(?:\d[ -]?){13,19}\b/g, "[number]"],
  [/(?:\+?\d{1,3}[ .-]?)?\(?\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g, "[phone]"],
  [/\b[A-Fa-f0-9]{32,}\b/g, "[hash]"],
  [/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "[token]"],
];

/**
 * Text with secrets, links, addresses, emails, numbers that look like cards or phones, and home-folder names
 * replaced. Collapses whitespace. Used on every piece of text that could ever be displayed.
 */
export function redact(text) {
  let t = String(text ?? "");
  for (const [re, by] of REDACTIONS) t = t.replace(re, by);
  return t.replace(/\s+/g, " ").trim();
}

/**
 * Topics a person may not want surfaced at all, even privately on a screen someone could glance at: health, money
 * trouble, relationships, identity, legal trouble, self-harm. A message that mentions one is never a quote.
 */
const SENSITIVE = /\b(?:diagnos\w*|therap\w*|therapist|depress\w*|anxiety|suicid\w*|self[- ]harm|pregnan\w*|abortion|cancer|tumou?r|hiv|std|medication|prescription|psychiatr\w*|rehab|addict\w*|divorc\w*|breakup|broke up|girlfriend|boyfriend|wife|husband|my ex\b|dating|tinder|hinge|sex\w*|nude\w*|porn\w*|religio\w*|church|mosque|immigra\w*|visa status|deport\w*|arrest\w*|lawsuit|lawyer|court case|police|salary|debt|loan|bankrupt\w*|bank account|ssn|social security|passport|password|medical|hospital|doctor|disease|illness|grief|funeral|died|death|kill myself|abuse\w*|harass\w*|lgbt\w*|gay|lesbian|trans\b|transgender|politic\w*|election|vote for)\b/i;

/** Whether a message touches a topic that keeps it out of the quote pool. */
export function looksSensitive(text) {
  return SENSITIVE.test(text);
}

/** Text the person did not type themselves, even though a tool logged it as theirs: command output, pasted logs, system notes. */
const NOT_TYPED = /^(?:<(?:command-|local-command|system|bash-|user-prompt-submit-hook|task-notification|ide_)|\[Request interrupted|Caveat:|This session is being continued|Base directory for this skill|<\/?[a-z-]+>$)/i;

/** Whether a "user" message is something the person actually typed (not a tool's note dressed as one). */
export function isTyped(text) {
  if (typeof text !== "string") return false;
  const t = text.trimStart();
  return t.length > 0 && !NOT_TYPED.test(t);
}

/** Whether a "user" message is the tool's note that the person stopped the assistant mid-answer. */
export function isInterrupt(text) {
  return typeof text === "string" && /^\[Request interrupted by user/.test(text.trimStart());
}

const RX = {
  better: /\bmake (?:it|this|that) (?:better|nicer|prettier|cleaner|good|great|pop|amazing|perfect|insane|crazy|beautiful)\b|\bimprove (?:it|this|that)\b|\bmore (?:polished|premium|modern|sleek)\b/i,
  fix: /\bfix\b/i,
  stillBroken: /\b(?:still (?:broken|not working|doesn'?t work|failing|wrong|the same|happening|there)|doesn'?t work|not working|didn'?t work|same (?:error|issue|problem|bug)|it broke|you broke|broken again|still getting)\b/i,
  correction: /^(?:no\b|nope\b|wrong\b|that'?s (?:not|wrong)|this is (?:not|wrong)|not what i|i (?:said|told you|asked)|why (?:did|would) you|stop\b|don'?t\b|undo\b|revert\b|you (?:forgot|missed|ignored|didn'?t))/i,
  again: /\b(?:again|one more time|once more|try again|retry)\b/i,
  oneMore: /\b(?:one (?:more|last) (?:thing|change|tweak|fix)|last (?:thing|change|tweak)|just one more|small (?:change|tweak|thing))\b/i,
  rewrite: /\b(?:rewrite|re-?write|from scratch|start over|redo (?:it|everything|the whole)|refactor (?:everything|the whole|all)|rebuild|re-?architect|new architecture|throw (?:it|this) away)\b/i,
  ambition: /\b(?:billion|unicorn|million users|startup|saas|empire|disrupt\w*|next (?:google|apple|uber|airbnb|facebook|amazon)|like (?:uber|airbnb|stripe|notion|figma|linear|spotify) but|world'?s (?:best|first)|revolution\w*|monopoly|scale to)\b/i,
  urgent: /\b(?:asap|urgent\w*|right now|immediately|quickly|hurry|deadline|tonight|in (?:5|five|10|ten) minutes|by tomorrow|ship (?:it|this) (?:now|today))\b/i,
  please: /\b(?:please|pls|plz)\b/i,
  thanks: /\b(?:thanks|thank you|thx|ty|appreciate it|great job|good job|well done|perfect|you'?re the best|amazing work)\b/i,
  sorry: /\b(?:sorry|my bad|apologi[sz]e)\b/i,
  swear: /\b(?:fuck\w*|shit\w*|damn\w*|wtf|crap|bloody|hell|bullshit|ffs|omfg)\b/i,
  threat: /\b(?:or else|i swear|last chance|i will (?:fire|replace|switch|cancel)|you'?re fired|do it right|for the last time|i'?m (?:begging|warning) you|how many times|seriously\??$)\b/i,
  doubt: /\b(?:are you sure|really\?|is that (?:right|true|correct)|double[- ]check|verify (?:that|this)|you'?re wrong|that'?s not true|hallucinat\w*|made (?:that|it) up)\b/i,
  build: /^(?:build|make|create|write|generate|design|code|implement|ship|launch|clone) (?:me )?(?:a|an|the|my)?\s?\w+/i,
  bigNoun: /\b(?:app|website|site|platform|startup|company|saas|game|os|operating system|marketplace|social network|browser|compiler|database|crm|erp|ecosystem|empire|clone)\b/i,
  everything: /\b(?:everything|entire|whole (?:thing|app|codebase|project|site)|all of (?:it|them)|every (?:file|page|screen|component))\b/i,
  question: /\?\s*$/,
  yolo: /\b(?:yolo|just do it|do whatever|you decide|surprise me|go wild|don'?t ask|stop asking|no questions)\b/i,
  shipIt: /\b(?:ship it|push (?:it|to main|to prod)|deploy (?:it|to prod)|merge (?:it|now)|lgtm)\b/i,
};

/** Every flag analyzePrompt can raise: model.mjs keeps one counter per flag. */
export const PROMPT_FLAGS = Object.freeze([...Object.keys(RX), "shout", "tiny", "wall", "allCaps", "emoji", "exclaim", "tinyBig", "late"]);

const EMOJI = /\p{Extended_Pictographic}/u;

/**
 * The flags one typed message raises, and its size. `hour` is the local hour it was sent (for "late").
 * Returns { chars, words, upperShare, flags: string[] }.
 */
export function analyzePrompt(text, hour = 12) {
  const t = text.length > 4000 ? text.slice(0, 4000) : text;
  const chars = text.length;
  let letters = 0;
  let upper = 0;
  const n = Math.min(t.length, 1200);
  for (let i = 0; i < n; i++) {
    const c = t.charCodeAt(i);
    if (c >= 65 && c <= 90) {
      letters++;
      upper++;
    } else if (c >= 97 && c <= 122) letters++;
  }
  const words = countWords(t);
  const flags = [];
  for (const k in RX) if (RX[k].test(t)) flags.push(k);
  const upperShare = letters ? upper / letters : 0;
  if (letters >= 12 && upperShare > 0.6) flags.push("allCaps");
  else if (/\b[A-Z]{4,}\b.*\b[A-Z]{4,}\b/.test(t) && !/\b(?:HTTP|JSON|HTML|CSS|API|URL|README|TODO|CORS|SQL|NULL|UUID|JWT|AWS|GCP|SDK|CLI)\b/.test(t)) flags.push("shout");
  if (words > 0 && words <= 4) flags.push("tiny");
  if (chars >= 2000) flags.push("wall");
  if (EMOJI.test(t)) flags.push("emoji");
  if (/!{2,}|!\s*$/.test(t)) flags.push("exclaim");
  if (words > 0 && words <= 8 && RX.build.test(t) && RX.bigNoun.test(t)) flags.push("tinyBig");
  if (hour >= 0 && hour < 5) flags.push("late");
  return { chars, words, upperShare, flags };
}

/** Words in a string (runs of letters or digits). */
export function countWords(t) {
  const m = t.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu);
  return m ? m.length : 0;
}

/** A message reduced to what makes two sends "the same request": lowercase words, numbers and paths gone. */
export function normalizeForRepeat(text) {
  return redact(text)
    .toLowerCase()
    .replace(/\[[a-z ]+\]/g, " ")
    .replace(/[^\p{L}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

/** Words too common to make a phrase interesting. */
const STOP = new Set(
  "a an the and or but if then so to of in on at by for with from as is are was were be been being it its this that these those i me my we our you your he she they them their what which who whom how why when where can could would should will shall do does did done have has had not no yes just also very really please pls ok okay hey hi hello there here into about up down out over again more some any all each than too only own same other such both few most can't don't doesn't didn't isn't aren't won't i'm it's that's let's let me us get got make made use using used want need like now still even".split(" "),
);

/** Two- and three-word phrases worth counting in a message (lowercase, no stop-word-only runs), at most 24. */
export function phrases(text) {
  const words = normalizeForRepeat(text).split(" ").filter((w) => w.length > 1 && w.length < 24);
  const out = [];
  for (let i = 0; i < words.length - 1 && out.length < 24; i++) {
    const a = words[i];
    const b = words[i + 1];
    if (STOP.has(a) && STOP.has(b)) continue;
    if (!STOP.has(a) || !STOP.has(b)) out.push(`${a} ${b}`);
    const c = words[i + 2];
    if (c && !(STOP.has(a) && STOP.has(c)) && !STOP.has(b)) out.push(`${a} ${b} ${c}`);
  }
  return out;
}

/** Tech words a year of prompts keeps coming back to, by group; topics() counts which appear. */
export const TOPICS = {
  react: /\breact\b|\bjsx\b|\buse(?:State|Effect|Memo)\b/i,
  nextjs: /\bnext\.?js\b|\bapp router\b/i,
  vue: /\bvue\b|\bnuxt\b/i,
  svelte: /\bsvelte\w*\b/i,
  typescript: /\btypescript\b|\btsc\b|\.tsx?\b/i,
  python: /\bpython\b|\.py\b|\bpip\b|\bdjango\b|\bflask\b|\bfastapi\b/i,
  rust: /\brust\b|\bcargo\b|\.rs\b/i,
  go: /\bgolang\b|\bgo mod\b|\.go\b/i,
  swift: /\bswift\w*\b|\bxcode\b|\bios\b/i,
  css: /\bcss\b|\btailwind\b|\bflexbox\b|\bgrid layout\b/i,
  sql: /\bsql\b|\bpostgres\w*\b|\bsqlite\b|\bmysql\b|\bd1\b|\bmigration\w*\b/i,
  docker: /\bdocker\w*\b|\bkubernetes\b|\bk8s\b/i,
  cloud: /\baws\b|\bgcp\b|\bazure\b|\bcloudflare\b|\bvercel\b|\bnetlify\b|\bworker\w*\b|\blambda\b/i,
  ai: /\bllm\b|\bmodel\b|\bprompt\w*\b|\bembedding\w*\b|\bfine[- ]?tun\w*\b|\btraining\b|\bonnx\b|\bgpt\b|\bclaude\b|\bgemini\b/i,
  tests: /\btest\w*\b|\bvitest\b|\bjest\b|\bplaywright\b|\bpytest\b|\bspec\b/i,
  git: /\bgit\b|\bcommit\w*\b|\bmerge\w*\b|\brebase\w*\b|\bpull request\b|\bpr\b|\bbranch\w*\b/i,
  design: /\bdesign\w*\b|\blayout\b|\bui\b|\bux\b|\bfont\w*\b|\bcolou?r\w*\b|\banimation\w*\b|\blogo\b/i,
  bugs: /\bbug\w*\b|\berror\w*\b|\bcrash\w*\b|\bexception\b|\bstack ?trace\b|\bundefined\b|\bnull\b/i,
  perf: /\bperformance\b|\bslow\b|\bfaster\b|\blatency\b|\boptimi[sz]\w*\b|\bspeed\b/i,
  auth: /\bauth\w*\b|\blogin\b|\bsign ?in\b|\boauth\b|\bsession\w*\b/i,
  payments: /\bstripe\b|\bpayment\w*\b|\bcheckout\b|\bbilling\b|\bsubscription\w*\b|\bpricing\b/i,
  marketing: /\bseo\b|\blanding page\b|\bmarketing\b|\bcopy\b|\btagline\b|\blaunch\b|\bgrowth\b|\breddit\b|\btwitter\b|\blinkedin\b/i,
  mobile: /\bmobile\b|\bandroid\b|\breact native\b|\bexpo\b|\bflutter\b|\bphone\b/i,
  data: /\bcsv\b|\bpandas\b|\bdataframe\b|\bdataset\b|\bchart\w*\b|\bdashboard\w*\b|\banalytics\b/i,
  writing: /\bessay\b|\bemail\b|\bcover letter\b|\bresume\b|\bblog\b|\barticle\b|\bpoem\b|\bstory\b/i,
};

/** Which TOPICS a message mentions. */
export function topics(text) {
  const t = text.length > 3000 ? text.slice(0, 3000) : text;
  const out = [];
  for (const k in TOPICS) if (TOPICS[k].test(t)) out.push(k);
  return out;
}

/** A display form of a quote: redacted, at most `max` characters, cut at a word with an ellipsis. */
export function clip(text, max = 220) {
  const t = redact(text);
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[,.;:!?\s]+$/, "")}…`;
}

/** A fast 32-bit FNV-1a hash of a string, for de-duplication keys that should not keep the text itself. */
export function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A 52-bit hash (two FNV passes), for keys where 32 bits would collide over millions of records. */
export function hash52(s) {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x5bd1e995);
  }
  return (h1 >>> 0) * 0x100000 + ((h2 >>> 0) & 0xfffff);
}
