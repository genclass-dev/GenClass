// Key-shaped strings for the tests of `genclass suggest`, put together at run time: no key-shaped text is in a file.

const BASE62 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** `n` characters that look random and are the same on every run. */
export function scramble(n: number, seed: number, alphabet = BASE62): string {
  let x = (seed * 2654435761) >>> 0 || 1;
  let out = "";
  while (out.length < n) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out += alphabet[x % alphabet.length];
  }
  return out;
}

/** A signed token with these claims. */
export const jwt = (claims: object) => [Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"), Buffer.from(JSON.stringify(claims)).toString("base64url"), scramble(43, 99)].join(".");

/** One made-up key of each kind suggest/keys.mjs reports, by kind. */
export const fakeKeys = (): Record<string, string> => ({
  "stripe-secret-live": ["sk", "live", `51${scramble(97, 71)}`].join("_"),
  "stripe-secret-test": ["sk", "test", `51${scramble(97, 72)}`].join("_"),
  "anthropic-key": ["sk", "ant", "api03", scramble(93, 73) + "AA"].join("-"),
  "openai-key": ["sk", "proj", scramble(74, 74) + "T3Blbk" + "FJ" + scramble(74, 75)].join("-"),
  "aws-access-key": `${"AK"}IA${scramble(16, 76, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")} ${scramble(40, 77)}`,
  "github-token": ["ghp", scramble(36, 78)].join("_"),
  "slack-token": ["xoxb", scramble(12, 79, "0123456789"), scramble(13, 80, "0123456789"), scramble(24, 81)].join("-"),
  "private-key": ["-----BEGIN ", "PRIVATE KEY-----\n", scramble(64, 82), "\n", scramble(64, 83)].join(""),
  "supabase-secret-key": ["sb", "secret", `${scramble(22, 84)}_${scramble(8, 85)}`].join("_"),
  "openrouter-key": ["sk", "or", "v1", scramble(64, 86, "0123456789abcdef")].join("-"),
  "groq-key": ["gsk", scramble(52, 87)].join("_"),
  "sendgrid-key": ["SG", scramble(22, 88), scramble(43, 89)].join("."),
  "supabase-service-role": jwt({ iss: "supabase", ref: "qzkvhtwmcpdr", role: "service_role", iat: 1700000000, exp: 2015000000 }),
});

/** What every key of a kind starts with: it is in our own words too ("sb_secret_"), and gives nothing away. */
const PREFIX = /^(?:[sr]k_(?:live|test)_|sk-ant-api03-|sk-proj-|sk-or-v1-|sb_secret_|gsk_|ghp_|xoxb-|SG\.|AKIA|-{5}BEGIN [A-Z ]+-{5}\s*)/;

/** A piece of a key (8 characters of what follows its prefix) that is in `text`, or null. */
export function pieceOf(value: string, text: string): string | null {
  const key = value.replace(PREFIX, "");
  for (let i = 0; i + 8 <= key.length; i++) if (text.includes(key.slice(i, i + 8))) return key.slice(i, i + 8);
  return null;
}
