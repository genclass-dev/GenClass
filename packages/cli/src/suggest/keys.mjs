// The shapes of secret keys `genclass suggest` knows, in one place, for its two readers: the project's files
// (repo.mjs findSecrets) and the JavaScript a live site sends to its visitors (site.mjs, shippedKeys).
//
// Invariants:
// - Pure: no I/O, never throws, and nothing here returns or keeps a key's value. A finding is the kind of key.
// - Each shape is tight on purpose: a prefix a provider documents, then a long run of key characters. The first
//   capture group is the part after the prefix, which is what the placeholder tests look at.
// - shippedKeys is the stricter reader, because a page's scripts are full of short random strings and a false alarm
//   costs trust: a key counts only in its provider's own form, never as a sample or a placeholder, and an AWS key ID
//   only with its secret beside it.
// - Keys made to be public are no shape here: Stripe's and Clerk's pk_, Supabase's anon and sb_publishable_ keys,
//   Google's and Firebase's AIza (a Gemini key looks the same, so it cannot be told apart and is never reported),
//   Mapbox's pk., Sentry DSNs, GenClass's gc_.

/** The kinds looked for everywhere: [kind, shape]. sk_live_ and sk_test_ are Stripe's, Clerk's and Paystack's prefix. */
export const SECRET_PATTERNS = [
  ["stripe-secret-live", /(?<![A-Za-z0-9_])[sr]k_live_([A-Za-z0-9]{16,})/g],
  ["stripe-secret-test", /(?<![A-Za-z0-9_])[sr]k_test_([A-Za-z0-9]{16,})/g],
  ["anthropic-key", /(?<![A-Za-z0-9_-])sk-ant-([A-Za-z0-9_-]{20,})/g],
  ["openai-key", /(?<![A-Za-z0-9_-])sk-(?!ant-)([A-Za-z0-9_-]{20,})/g],
  ["aws-access-key", /(?<![A-Za-z0-9])AKIA([0-9A-Z]{16})(?![0-9A-Z])/g],
  ["github-token", /(?<![A-Za-z0-9_])(?:gh[pousr]_|github_pat_)([A-Za-z0-9_]{36,})/g],
  ["slack-token", /(?<![A-Za-z0-9])xox[baprs]-([A-Za-z0-9-]{10,})/g],
];
/** A private key block. Its line breaks can be real, or written as \n once (a string) or twice (JSON in a string). */
export const PRIVATE_KEY = /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----(?:\\+[rn]|\s)*([A-Za-z0-9+/]{20,})/g;

/** The kinds looked for in shipped JavaScript only. */
const SHIPPED_PATTERNS = [
  ["supabase-secret-key", /(?<![A-Za-z0-9_])sb_secret_([A-Za-z0-9_-]{20,})/g],
  ["openrouter-key", /(?<![A-Za-z0-9_-])sk-or-v1-([0-9a-f]{64})(?![0-9a-f])/g],
  ["groq-key", /(?<![A-Za-z0-9_])gsk_([A-Za-z0-9]{52})(?![A-Za-z0-9])/g],
  ["sendgrid-key", /(?<![A-Za-z0-9])SG\.([A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/g],
];
/** A signed token (JWT): its second part says whose it is, its third is the signature. */
const JWT = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.(eyJ[A-Za-z0-9_-]{10,})\.([A-Za-z0-9_-]{20,})/g;

/**
 * Keys that providers print in public and that open nothing: Stripe's sample secret keys (the current one and the one
 * its documentation showed for years), and the secret key every local copy of Supabase starts with.
 */
export const DOCUMENTED_KEYS = new Set(["4eC39HqLyjWDarjtT1zdp7dc", "BQokikJOvBiI2HlWgH4olfQ2", "N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz"]);

const PLACEHOLDER = /your|example|placeholder|change[_-]?me|replace|dummy|fake|sample|redacted|secret[_-]?here|key[_-]?here|xxxx|\*\*\*|1234567|abcdefg|\.\.\.|[<>]|\$\{|\{\{/i;
/** Runs people type when they make a key up for a page of documentation. */
const MADE_UP = /123456|987654|abcdef|abc123|a1b2c3|1a2b3c|xyz789|qwerty|deadbeef|0{6}/i;

/**
 * A value nobody could use as a key: empty, a word such as "your_key_here", or a few characters repeated.
 * @param {string | null | undefined} body  the part of a match after its prefix
 */
export function isPlaceholder(body) {
  if (!body) return true;
  if (PLACEHOLDER.test(body)) return true;
  return new Set(body.toLowerCase()).size <= 4;
}

/**
 * Replace anything that looks like a secret in a string with "[redacted]": provider keys, signed tokens, private key
 * blocks, the sign-in part of an address (https://user:token@host), NAME=value pairs and command flags whose name says
 * secret, token, password or API key, and bearer tokens. Never throws.
 * @param {unknown} value
 * @returns {string}
 */
export function redactSecrets(value) {
  try {
    let s = String(value);
    for (const [, re] of SHIPPED_PATTERNS) s = s.replace(re, "[redacted]");
    for (const [, re] of SECRET_PATTERNS) s = s.replace(re, "[redacted]");
    s = s.replace(JWT, "[redacted]");
    s = s.replace(PRIVATE_KEY, "[redacted]");
    s = s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1");
    s = s.replace(/\b([A-Za-z_][A-Za-z0-9_]*(?:SECRET|TOKEN|PASSWORD|API_?KEY))=("[^"]*"|'[^']*'|[^\s"']+)/gi, "$1=[redacted]");
    s = s.replace(/(--[\w-]*(?:token|password|secret|api[-_]?key)[= ])(\S+)/gi, "$1[redacted]");
    s = s.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/g, "$1[redacted]");
    return s;
  } catch {
    return "";
  }
}

// ---- shipped JavaScript --------------------------------------------------------------------------------------------

/** A body that can be a real key: no placeholder, no documented or made-up one, digits and letters, well mixed. */
const looksReal = (body) => !isPlaceholder(body) && !DOCUMENTED_KEYS.has(body) && !MADE_UP.test(body) && /\d/.test(body) && /[A-Za-z]/.test(body) && new Set(body).size >= 10;

/** What a shape's body must also be, in shipped JavaScript: the provider's own form and length. */
const FORM = {
  "stripe-secret-live": /^[A-Za-z0-9]{20,}$/,
  "stripe-secret-test": /^[A-Za-z0-9]{20,}$/,
  "anthropic-key": /^(?:api|admin|oat)\d\d-[A-Za-z0-9_-]{60,}$/,
  // every OpenAI key holds T3BlbkFJ ("OpenAI" in base64); one with the newer prefixes counts by its length too
  "openai-key": /^[A-Za-z0-9_-]{20,}T3BlbkFJ[A-Za-z0-9_-]{20,}$|^(?:proj|svcacct|admin)-[A-Za-z0-9_-]{40,}$/,
  "github-token": /^[A-Za-z0-9]{36,}$|^[A-Za-z0-9]{22}_[A-Za-z0-9]{50,}$/,
  // capitals and small letters: a name in code (sb_secret_key_is_missing_1) has only small ones
  "supabase-secret-key": /^(?=.*[A-Z])(?=.*[a-z])[A-Za-z0-9_-]{24,}$/,
  "slack-token": /^\d{6,}-[A-Za-z0-9-]{20,}$/,
  "private-key": /^[A-Za-z0-9+/]{40,}$/,
};

/**
 * An AWS access key ID. The ID alone opens nothing, and pages share it on purpose inside pre-signed links
 * (X-Amz-Credential=AKIA.../20270101/..., AWSAccessKeyId=AKIA...): one there is left alone, and one elsewhere counts
 * only with a secret access key within AWS_NEAR characters.
 */
const AWS_ID = /(?<![A-Za-z0-9])(?<!(?:[Xx]-[Aa]mz-[Cc]redential|AWSAccessKeyId)(?:=|%3[Dd]))AKIA([0-9A-Z]{16})(?![0-9A-Z])(?!(?:\/|%2[Ff]|\\u002[Ff]|\\\/)\d{8})/g;
/** A secret access key: exactly 40 characters of base64, standing alone. */
const AWS_SECRET = /(?<![A-Za-z0-9/+])[A-Za-z0-9/+]{40}(?![A-Za-z0-9/+=])/g;
const AWS_NEAR = 400;
const AWS_IDS_READ = 200;

function awsPair(text) {
  if (!text.includes("AKIA")) return false;
  let read = 0;
  for (const id of text.matchAll(AWS_ID)) {
    if (++read > AWS_IDS_READ) return false;
    if (isPlaceholder(id[1])) continue;
    const near = text.slice(Math.max(0, id.index - AWS_NEAR), id.index + id[0].length + AWS_NEAR);
    // a hash in hex has no capitals next to small letters, and a secret has
    for (const [secret] of near.matchAll(AWS_SECRET)) if (/[A-Z]/.test(secret) && /[a-z]/.test(secret) && looksReal(secret)) return true;
  }
  return false;
}

/**
 * Whether the text holds a Supabase key whose role is service_role: it passes every row level security rule. The anon
 * key is the same kind of token and is meant to be public; the one of a local copy (issuer supabase-demo) opens
 * nothing online.
 */
function serviceRole(text) {
  for (const m of text.matchAll(JWT)) {
    try {
      const claims = JSON.parse(Buffer.from(m[1], "base64url").toString("utf8"));
      if (claims && claims.role === "service_role" && claims.iss !== "supabase-demo" && !isPlaceholder(m[2])) return true;
    } catch {
      /* not a token */
    }
  }
  return false;
}

/**
 * The kinds of secret key in JavaScript a site sends to its visitors, each once. Never a value.
 * @param {string} text
 * @returns {string[]}
 */
export function shippedKeys(text) {
  const t = String(text ?? "");
  const kinds = [];
  for (const [kind, re] of [...SECRET_PATTERNS, ["private-key", PRIVATE_KEY], ...SHIPPED_PATTERNS]) {
    if (kind === "aws-access-key") {
      if (awsPair(t)) kinds.push(kind);
      continue;
    }
    for (const m of t.matchAll(re)) {
      // a private key can be one line of thousands of characters: its first 64 say enough
      const body = kind === "private-key" ? m[1].slice(0, 64) : m[1];
      if ((FORM[kind] && !FORM[kind].test(body)) || !looksReal(body)) continue;
      kinds.push(kind);
      break;
    }
  }
  if (serviceRole(t)) kinds.push("supabase-service-role");
  return kinds;
}
