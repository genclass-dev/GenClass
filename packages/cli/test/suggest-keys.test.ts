// The shapes of secret keys (src/suggest/keys.mjs): which strings in a site's JavaScript count as a secret, and which
// never do. Every key-shaped string is put together here, so that none is written in this file.
import { describe, expect, it } from "vitest";
import { redactSecrets, shippedKeys } from "../src/suggest/keys.mjs";
import { fakeKeys, jwt, scramble } from "./keys-fixture.js";

const K = fakeKeys();
/** The string as a bundler leaves it: in the middle of minified code. */
const minified = (value: string) => `(()=>{var e=Object.defineProperty,t=(n,r)=>e(n,"name",{value:r});const a=${JSON.stringify(value)},o=fetch("/x",{headers:{Authorization:"Bearer "+a}});t(o,"q")})();`;

describe("genclass suggest: what counts as a secret key in shipped JavaScript (src/suggest/keys.mjs shippedKeys)", () => {
  it("each kind is found once in minified code, by kind only", () => {
    for (const [kind, value] of Object.entries(K)) {
      expect(shippedKeys(minified(value)), kind).toEqual([kind]);
      expect(shippedKeys(`${minified(value)}\n${minified(value)}`), `${kind} twice`).toEqual([kind]);
      expect(shippedKeys(`{'k':'${value}'}`), `${kind} in single quotes`).toEqual([kind]);
    }
    expect(shippedKeys(Object.values(K).map(minified).join("\n")).sort()).toEqual(Object.keys(K).sort());
    expect(shippedKeys("")).toEqual([]);
    expect(shippedKeys(null as never)).toEqual([]);
  });

  it("other real forms: Stripe's restricted key, a hex sk_live_ key, OpenAI's older form, a private key in one line or inside JSON in a string", () => {
    expect(shippedKeys(`"${["rk", "live", scramble(99, 3)].join("_")}"`)).toEqual(["stripe-secret-live"]);
    expect(shippedKeys(`"${["sk", "live", scramble(40, 4, "0123456789abcdef")].join("_")}"`)).toEqual(["stripe-secret-live"]);
    expect(shippedKeys(`"${["sk", scramble(20, 5) + "T3Blbk" + "FJ" + scramble(20, 6)].join("-")}"`)).toEqual(["openai-key"]);
    const pem = (type: string, breakAs: string) => `"${["-----BEGIN ", type, "PRIVATE KEY-----"].join("")}${breakAs}${scramble(64, 7)}${breakAs}${scramble(64, 8)}"`;
    for (const type of ["", "RSA ", "EC ", "OPENSSH "]) for (const breakAs of ["\n", "\\n", "\\\\n", "\\r\\n", ""]) expect(shippedKeys(pem(type, breakAs)), JSON.stringify(type + breakAs)).toEqual(["private-key"]);
  });

  it("keys that are public by design are never reported", () => {
    const open: Record<string, string> = {
      "Stripe publishable, live": ["pk", "live", scramble(99, 11)].join("_"),
      "Stripe publishable, test": ["pk", "test", scramble(24, 12)].join("_"),
      "Clerk publishable": ["pk", "live", Buffer.from("clerk.shop.example$").toString("base64url")].join("_"),
      "Supabase anon": jwt({ iss: "supabase", ref: "qzkvhtwmcpdr", role: "anon", iat: 1700000000, exp: 2015000000 }),
      "a signed-in visitor's token": jwt({ iss: "https://qzkvhtwmcpdr.supabase.co/auth/v1", role: "authenticated", sub: "1" }),
      "Supabase publishable": ["sb", "publishable", `${scramble(22, 13)}_${scramble(8, 14)}`].join("_"),
      "Firebase and Google browser key": `AIza${scramble(35, 15)}`,
      "Sentry DSN": `https://${scramble(32, 16, "0123456789abcdef")}@o450${scramble(9, 17, "0123456789")}.ingest.us.sentry.io/450${scramble(9, 18, "0123456789")}`,
      "Mapbox public token": `pk.${Buffer.from(JSON.stringify({ u: "shop", a: "ckz3v9q2x0h1" })).toString("base64url")}.${scramble(22, 19)}`,
      "GenClass app key": `gc_${scramble(22, 20)}`,
      "PostHog project key": `phc_${scramble(43, 21)}`,
      "Google Analytics": "G-4T7QX92LMN",
      "reCAPTCHA site key": `6L${scramble(38, 22)}`,
      "Algolia search key": scramble(32, 23, "0123456789abcdef"),
      "a script's integrity": `sha384-${scramble(64, 24)}`,
    };
    for (const [name, value] of Object.entries(open)) expect(shippedKeys(minified(value)), name).toEqual([]);
    expect(shippedKeys(Object.values(open).map(minified).join("\n"))).toEqual([]);
  });

  it("samples from documentation, placeholders and made-up keys are never reported", () => {
    const samples = [
      ["sk", "test", "4eC39HqLyjWDarjtT1zdp7dc"].join("_"),
      ["sk", "test", "BQokikJOvBiI2HlWgH4olfQ2"].join("_"),
      ["sk", "live", "x".repeat(24)].join("_"),
      ["sk", "live", "51Nx".repeat(12)].join("_"),
      ["sk", "live", "yourSecretKeyGoesHere2026abcd"].join("_"),
      ["sk", "test", `123456${scramble(24, 31)}`].join("_"),
      ["sk", "proj", "abc123def456ghi789jkl012mno345pqr678stu901vwx234yz"].join("-"),
      ["sk", "proj", "x".repeat(48)].join("-"),
      ["sk", "your-openai-api-key-goes-here-2026"].join("-"),
      ["sk", "ant", "api03", "your-key-here".repeat(6)].join("-"),
      ["ghp", "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"].join("_"),
      ["ghp", "yourGithubTokenHere1yourGithubTokenHere2"].join("_"),
      ["xoxb", "123456789012", "1234567890123", scramble(24, 32)].join("-"),
      ["sb", "secret", "your_secret_key_from_the_dashboard"].join("_"),
      // the key every local copy of Supabase starts with, in both of its forms
      ["sb", "secret", "N7UND0UgjKTVK-Uodkm0Hg_xSvEMPvz"].join("_"),
      jwt({ iss: "supabase-demo", role: "service_role", exp: 1983812996 }),
      `accessKeyId:"${"AKIA"}IOSFODNN7EXAMPLE",secretAccessKey:"wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"`,
      ["-----BEGIN ", "PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----"].join(""),
    ];
    for (const s of samples) expect(shippedKeys(minified(s)), s.slice(0, 40)).toEqual([]);
    expect(shippedKeys(samples.join('","'))).toEqual([]);
  });

  it("code that only knows the shapes, and strings that start like a key, are never reported", () => {
    const pem = (word: string) => ["-----", word, " PRIVATE KEY", "-----"].join("");
    const code = [
      // client libraries that check a key's kind, and scrubbers that look for keys
      'if(k.startsWith("sk_live_")||k.startsWith("sk_test_")||k.startsWith("sb_secret_"))throw Error("Forbidden use of secret API key in browser");',
      "const r=[/(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g,/sk-ant-[A-Za-z0-9_-]{20,}/,/AKIA[0-9A-Z]{16}/,/gh[pousr]_[A-Za-z0-9]{36}/,/xox[baprs]-[0-9A-Za-z-]+/];",
      `e.replace("${pem("BEGIN")}","").replace("${pem("END")}","");\`${pem("BEGIN")}\\n\${btoa(k)}\\n${pem("END")}\``,
      'placeholder:"sk-...",hint:"sk-proj-..."',
      '"sb_secret_key_is_missing_in_environment_2026","SG.component-name-in-code.1"',
      // class names, locales, slugs, identifiers
      '"sk-folding-cube sk-cube1 sk-cube2","sk-SK","sk-loading-indicator-wrapper-2x-large","task-1a7f9c3e5b2d4860917263548a9b0c1d"',
      '"risk-T4mQ8vZ2nK6xR1cW9bL3pD7s-assessment","ghs_is_a_long_snake_case_name_of_a_function_2"',
      `"sk-${scramble(32, 41, "0123456789abcdef")}"`,
    ];
    for (const c of code) expect(shippedKeys(c), c.slice(0, 50)).toEqual([]);
  });

  it("an AWS access key ID counts only with its secret beside it", () => {
    const id = `AKIA${scramble(16, 51, "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")}`;
    const secret = scramble(40, 52);
    expect(shippedKeys(`new S3({credentials:{accessKeyId:"${id}",secretAccessKey:"${secret}"}})`)).toEqual(["aws-access-key"]);
    // a .env shipped as a string
    expect(shippedKeys(JSON.stringify(`AWS_ACCESS_KEY_ID=${id}\nAWS_SECRET_ACCESS_KEY=${secret}\n`))).toEqual(["aws-access-key"]);
    for (const [name, text] of Object.entries({
      "the ID alone": `const id="${id}"`,
      "a pre-signed link (v4)": `"https://b.s3.amazonaws.com/a.png?X-Amz-Credential=${id}%2F20261229%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Signature=${scramble(64, 53, "0123456789abcdef")}","${secret}"`,
      "a pre-signed link (v2)": `"https://b.s3.amazonaws.com/a.png?AWSAccessKeyId=${id}&Expires=1798000000","${secret}"`,
      "a commit hash beside it": `{id:"${id}",sha:"${scramble(40, 54, "0123456789abcdef")}"}`,
      "a secret far away": `"${id}"${";".repeat(600)}"${secret}"`,
      "a longer value beside it": `{id:"${id}",v:"${scramble(80, 55)}"}`,
    })) expect(shippedKeys(text), name).toEqual([]);
  });

  it("a large script takes no time that grows out of hand, whatever is in it", () => {
    const MB = 1024 * 1024;
    const started = Date.now();
    for (const piece of ["eyJhbGciOi", "sk-", "xoxb-", "AKIA", `"AKIA${scramble(16, 61, "ABCDEFGHIJKLMNOPQRSTUVWXYZ")}",`, "-----BEGIN PRIVATE KEY-----\\\\", "SG.", "<script", "a.b=c;"]) shippedKeys(piece.repeat(Math.ceil((3 * MB) / piece.length)));
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("redactSecrets takes every kind out of a text, and leaves an ordinary path alone", () => {
    for (const [kind, value] of Object.entries(K)) {
      // an AWS key is found by its two parts, and a private key by its lines: neither can be part of a path
      if (kind === "aws-access-key" || kind === "private-key") continue;
      const red = redactSecrets(`/assets/${value}/index.js`);
      expect(red, kind).toContain("[redacted]");
      expect(red.length, kind).toBeLessThan(40);
    }
    expect(redactSecrets("/_next/static/chunks/app/page-7f3a9c2e41b0d586.js")).toBe("/_next/static/chunks/app/page-7f3a9c2e41b0d586.js");
  });
});
