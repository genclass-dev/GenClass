// The server-wide ceiling on model calls (src/model-budget.ts): what it counts, the shares, two claims at once, no
// count no call, the owner's one notice, and that no request to a model's API is made in src/ outside the counted path.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { backgroundShare, CALLS_KEY, claimModelCall, fits, fitting, isKnown, limitsOf, MAX_REQUEST_BYTES, MODEL_CALLS_PER_DAY, modelCeiling, personShare, type ModelCaller, type ModelShare } from "../src/model-budget.js";
import { claimRun, DEFAULT_MODEL, giveBackRun, MODEL_URL, modelResponse, modelText, MODELS_URL, resetStandIns, RESPONSES_URL, runKeys, suggestRetention, usedToday } from "../src/suggest.js";
import { d1 } from "./d1.js";

const NOW = new Date("2026-12-23T18:05:00Z");
const DAY = "2026-12-23";
const KEY = { OPENAI_API_KEY: "sk-test-not-a-real-key" };
const HOOK = "https://hooks.example/owner";
const none = async (): Promise<Response> => {
  throw new Error("no request expected");
};
const counts = (sql: ReturnType<typeof d1>): Record<string, number> => Object.fromEntries(sql.rows("SELECT account_id, runs FROM suggest_usage WHERE account_id NOT LIKE 'server:model-notice:%' ORDER BY account_id").map((r) => [String(r.account_id).replace(`${CALLS_KEY}:`, "").replace(CALLS_KEY, "all"), Number(r.runs)]));

/** Claims `n` calls at the same moment; how many were given. */
const claim = async (sql: ReturnType<typeof d1>, share: ModelShare, n: number, ceiling: string, now = NOW, f: typeof none = none, env: Record<string, string> = {}): Promise<number> =>
  (await Promise.all(Array.from({ length: n }, () => claimModelCall({ MODEL_CALLS_PER_DAY: ceiling, ...env }, f, { db: sql.api, now, share })))).filter(Boolean).length;

describe("the ceiling (src/model-budget.ts)", () => {
  it("gives a day exactly its number of calls, however many ask at once, and starts again the next day", async () => {
    const sql = d1();
    expect(await claim(sql, "paid", 50, "10")).toBe(10);
    expect(counts(sql)).toEqual({ all: 10 });
    expect(await claim(sql, "paid", 5, "10")).toBe(0);
    expect(await claim(sql, "paid", 5, "10", new Date("2026-12-24T00:00:00Z"))).toBe(5);
    // a higher ceiling set the same day gives the difference
    expect(await claim(sql, "paid", 50, "25")).toBe(15);
  });

  it("Free accounts, free stores and background jobs each stop at their share; a paying account has the rest, a fifth at least", async () => {
    const sql = d1();
    expect(await claim(sql, "unverified", 300, "100")).toBe(15);
    expect(await claim(sql, "verified", 300, "100")).toBe(35);
    expect(await claim(sql, "store", 300, "100")).toBe(10);
    // the background for Free is inside the background's share, that for accounts nobody checked inside both
    expect(await claim(sql, "background-unverified", 300, "100")).toBe(10);
    expect(await claim(sql, "background-free", 300, "100")).toBe(5);
    expect(await claim(sql, "background", 300, "100")).toBe(5);
    expect(await claim(sql, "background-unverified", 1, "100")).toBe(0);
    expect(counts(sql)).toEqual({ all: 80, unverified: 15, verified: 35, store: 10, background: 20, "background-free": 15, "background-unverified": 10 });
    expect(await claim(sql, "paid", 300, "100")).toBe(20);
    // and nothing is left for anyone, though a new share row would have room
    expect(await claim(sql, "paid", 1, "100")).toBe(0);
    expect(counts(sql).all).toBe(100);
  });

  it("with nobody else asking, a paying account may use all of it, and then the shares get none", async () => {
    const sql = d1();
    expect(await claim(sql, "paid", 100, "50")).toBe(50);
    for (const s of ["verified", "unverified", "store", "background", "background-free", "background-unverified"] as const) expect(await claim(sql, s, 3, "50"), s).toBe(0);
    // a call that was turned away is counted nowhere
    expect(counts(sql)).toEqual({ all: 50 });
  });

  it("the last call of the day counts for its share too", async () => {
    const sql = d1();
    await claim(sql, "paid", 9, "10");
    expect(await claim(sql, "unverified", 2, "10")).toBe(1);
    expect(counts(sql)).toEqual({ all: 10, unverified: 1 });
  });

  it("MODEL_CALLS_PER_DAY: a whole number, 0 for none; anything else is the default, never no limit", async () => {
    for (const [v, n] of [["250", 250], [" 7 ", 7], ["0", 0], [undefined, MODEL_CALLS_PER_DAY], ["", MODEL_CALLS_PER_DAY], ["1,000", MODEL_CALLS_PER_DAY], ["-5", MODEL_CALLS_PER_DAY], ["1e9", MODEL_CALLS_PER_DAY], ["unlimited", MODEL_CALLS_PER_DAY]] as const) {
      expect(modelCeiling({ MODEL_CALLS_PER_DAY: v }), String(v)).toBe(n);
    }
    // wrangler hands over a number when the file has one
    expect(modelCeiling({ MODEL_CALLS_PER_DAY: 300 as never })).toBe(300);
    const sql = d1();
    const who: ModelCaller = { db: sql.api, now: NOW, share: "paid" };
    expect(await claimModelCall({ MODEL_CALLS_PER_DAY: "0" }, none, who)).toBe(false);
    expect(who.busy).toBe(true);
    expect(counts(sql)).toEqual({});
    // the parts leave a paying account a fifth, and a share of a tiny ceiling is one call
    const part = (s: ModelShare, c: number) => limitsOf(s, c)[1]!.cap;
    expect(part("verified", 1000) + part("unverified", 1000) + part("store", 1000) + part("background", 1000)).toBe(800);
    expect(limitsOf("paid", 1000)).toHaveLength(1);
    expect(part("unverified", 2)).toBe(1);
  });

  it("no count, no call: without the table, the database or a caller nothing is asked, and nothing throws", async () => {
    const sql = d1();
    sql.db.exec("DROP TABLE suggest_usage");
    const who: ModelCaller = { db: sql.api, now: NOW, share: "paid" };
    for (const w of [who, { ...who, db: undefined }, undefined as never, "cluks" as never]) expect(await claimModelCall({}, none, w)).toBe(false);
    expect(who.busy).toBeUndefined(); // not a full day: a count that failed
    let sent = 0;
    const f = async () => (sent++, Response.json({}));
    expect(await modelText(KEY, f, who, "t", (model) => ({ model }))).toBeNull();
    expect(await modelResponse(KEY, f, who, "t", (model) => ({ model }))).toBeNull();
    // the argument order from before the ceiling: refused, not sent uncounted
    expect(await (modelText as any)(KEY, f, "t", (model: string) => ({ model }))).toBeNull();
    expect(sent).toBe(0);
  });

  it("counts requests that were made: a failed one, and the second one to a stand-in model; listing the models is free", async () => {
    resetStandIns();
    const sql = d1();
    const who: ModelCaller = { db: sql.api, now: NOW, share: "unverified" };
    const sent: string[] = [];
    const f = async (url: string, init?: RequestInit) => {
      if (url === MODELS_URL) return Response.json({ data: [{ id: "gpt-6.1-sol", created: 1 }] });
      const model = JSON.parse(String(init!.body)).model as string;
      sent.push(model);
      return model === DEFAULT_MODEL ? new Response(JSON.stringify({ error: { code: "model_not_found" } }), { status: 404 }) : Response.json({ choices: [{ message: { content: "ok" } }] });
    };
    expect(await modelText(KEY, f, who, "t", (model) => ({ model }))).toBe("ok");
    expect(sent).toEqual([DEFAULT_MODEL, "gpt-6.1-sol"]);
    expect(counts(sql)).toEqual({ all: 2, unverified: 2 });
    await modelText(KEY, async () => new Response("", { status: 500 }), who, "t", (model) => ({ model }));
    expect(counts(sql).all).toBe(3);
    // with one call left, the second request is not made
    resetStandIns();
    sent.length = 0;
    expect(await modelText({ ...KEY, MODEL_CALLS_PER_DAY: "4" }, f, { ...who, share: "paid" }, "t", (model) => ({ model }))).toBeNull();
    expect(sent).toEqual([DEFAULT_MODEL]);
    resetStandIns();
  });
});

describe("what one call may hold (MAX_REQUEST_BYTES)", () => {
  it("a request over the limit in bytes is not sent and not counted, whatever it is written in", async () => {
    const sql = d1();
    const who: ModelCaller = { db: sql.api, now: NOW, share: "paid" };
    let sent = 0;
    const f = async () => (sent++, Response.json({ choices: [{ message: { content: "ok" } }] }));
    const body = (text: string) => (model: string) => ({ model, text });
    const room = MAX_REQUEST_BYTES - JSON.stringify(body("")(DEFAULT_MODEL)).length;
    expect(await modelText(KEY, f, who, "t", body("1".repeat(room + 1)))).toBeNull();
    expect(await modelText(KEY, f, who, "t", body("\u4e16".repeat(Math.ceil(room / 3) + 1)))).toBeNull(); // three bytes each
    expect([sent, counts(sql), who.busy]).toEqual([0, {}, undefined]);
    expect(await modelText(KEY, f, who, "t", body("1".repeat(room)))).toBe("ok");
    expect([sent, counts(sql)]).toEqual([1, { all: 1 }]);
  });

  it("a part that can be left out is cut from its end until the request fits", () => {
    const body = (some: string[]) => ({ always: "x", some });
    expect(fitting(["a", "b"], body)).toEqual(["a", "b"]);
    const long = Array.from({ length: 5 }, (_, i) => String(i).repeat(30_000));
    const got = fitting(long, body);
    expect(got).toEqual(long.slice(0, 3));
    expect([fits(body(got)), fits(body(long.slice(0, 4)))]).toEqual([true, false]);
    expect(fitting(["1".repeat(MAX_REQUEST_BYTES)], body)).toEqual([]);
  });

  it("the dollars README, wrangler.toml and the code name are the arithmetic of the two numbers", () => {
    // $10 a million out, $2 a million in (2026-12-23), 24,000 out at most
    const most = Math.round(MODEL_CALLS_PER_DAY * (24_000 * 10e-6 + MAX_REQUEST_BYTES * 2e-6));
    expect(most).toBe(432);
    for (const file of ["../README.md", "../wrangler.toml", "../src/model-budget.ts"]) {
      const text = readFileSync(new URL(file, import.meta.url), "utf8");
      expect(text, file).toContain(`$${most}`);
      expect(text, file).not.toMatch(/\$263(?:(?!ordinary English)[^.])*at the very most/);
    }
  });
});

describe("the owner's notice when a limit is reached (NOTIFY_WEBHOOK)", () => {
  const owner = () => {
    const got: any[] = [];
    const f = async (url: string, init?: RequestInit) => {
      expect(url).toBe(HOOK);
      got.push(JSON.parse(String(init!.body)));
      return new Response("ok");
    };
    return { got, f: f as typeof none };
  };
  const env = { NOTIFY_WEBHOOK: HOOK };

  it("one the first time a day crosses the ceiling, none at it or below it, one more the next day", async () => {
    const sql = d1();
    const { got, f } = owner();
    expect(await claim(sql, "paid", 10, "10", NOW, f, env)).toBe(10);
    expect(got).toEqual([]);
    await claim(sql, "paid", 20, "10", NOW, f, env);
    await claim(sql, "background", 5, "10", NOW, f, env);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ event: "model_ceiling", limit: "all", calls: 10, ceiling: 10, day: DAY, at: NOW.toISOString() });
    expect(got[0].text).toContain(`GenClass reached its ceiling of 10 model calls for ${DAY}`);
    expect(got[0].text).toContain("MODEL_CALLS_PER_DAY");
    expect(got[0].content).toBe(got[0].text);
    await claim(sql, "paid", 12, "10", new Date("2026-12-24T09:00:00Z"), f, env);
    expect(got.map((g) => g.day)).toEqual([DAY, "2026-12-24"]);
  });

  it("a share that is used up says which one, once, while everyone else goes on", async () => {
    const sql = d1();
    const { got, f } = owner();
    expect(await claim(sql, "unverified", 900, "2000", NOW, f, env)).toBe(300);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ event: "model_ceiling", limit: "unverified", calls: 300, ceiling: 2000 });
    expect(got[0].text).toContain("Accounts on Free without a verified email used their share of today's model calls: 300 of the 2,000");
    expect(await claim(sql, "verified", 900, "2000", NOW, f, env)).toBe(700);
    expect(got).toHaveLength(2);
    expect(got[1]).toMatchObject({ limit: "verified", calls: 700 });
    expect(await claim(sql, "paid", 3, "2000", NOW, f, env)).toBe(3);
  });

  it("a hook that fails, or none, changes nothing for the person asking", async () => {
    const sql = d1();
    await claim(sql, "paid", 1, "1");
    const who: ModelCaller = { db: sql.api, now: NOW, share: "paid" };
    expect(await claimModelCall({ MODEL_CALLS_PER_DAY: "1", ...env }, none, who)).toBe(false);
    expect(who.busy).toBe(true);
    const bare = d1();
    expect(await claim(bare, "paid", 3, "1")).toBe(1); // `none` would throw had anything been sent
  });
});

describe("whose share a call takes", () => {
  it("a plan someone pays for; on Free a verified email, Google or GitHub; or an address nobody checked", async () => {
    const no = async () => false;
    expect(await personShare({ email_verified: 0, google_sub: null, github_id: null }, no)).toBe("unverified");
    expect(await personShare({ email_verified: 1 }, no)).toBe("verified");
    expect(await personShare({ email_verified: 0, google_sub: "1" }, no)).toBe("verified");
    expect(await personShare({ email_verified: 0, github_id: "1" }, no)).toBe("verified");
    expect(await personShare({ email_verified: 0 }, async () => true)).toBe("paid");
    expect(await personShare({ email_verified: 1, google_sub: "1" }, async () => true)).toBe("paid");
    // a plan that cannot be read is no plan
    expect(await personShare({ email_verified: 0 }, async () => Promise.reject(new Error("db")))).toBe("unverified");
    expect(isKnown(null)).toBe(false);
  });

  it("work nobody waits for: the background, a part of it for Free, and a smaller one for an account nobody checked", async () => {
    const sql = d1();
    const add = (id: string, verified: number, google: string | null) => sql.db.prepare("INSERT INTO accounts (id, email, email_verified, google_sub, created) VALUES (?, ?, ?, ?, ?)").run(id, `${id}@example.com`, verified, google, NOW.toISOString());
    add("anyone", 0, null);
    add("checked", 1, null);
    add("google", 0, "g-1");
    expect(await backgroundShare(sql.api, "anyone", false)).toBe("background-unverified");
    expect(await backgroundShare(sql.api, "anyone", true)).toBe("background");
    expect(await backgroundShare(sql.api, "checked", false)).toBe("background-free");
    expect(await backgroundShare(sql.api, "google", false)).toBe("background-free");
    expect(await backgroundShare(sql.api, "gone", false)).toBe("background-unverified");
    expect(await backgroundShare(sql.api, null, false)).toBe("background-free"); // a store's app is in no account
    expect(await backgroundShare(sql.api, null, true)).toBe("background");
  });
});

describe("the counts beside the accounts' own (suggest_usage)", () => {
  it("no account can have the reserved names, a run given back can be taken again, and old days go", async () => {
    const sql = d1();
    await claim(sql, "unverified", 2, "100");
    // an account id is 22 letters and digits (src/move.ts ACCOUNT_ID_RE): never one with a colon
    for (const k of sql.rows("SELECT account_id FROM suggest_usage")) expect(String(k.account_id)).toContain(":");
    expect(await claimRun(sql.api, "acct", NOW, 1)).toBe(1);
    expect(await claimRun(sql.api, "acct", NOW, 1)).toBeNull();
    await giveBackRun(sql.api, "acct", NOW);
    expect(await usedToday(sql.api, "acct", NOW)).toBe(0);
    await giveBackRun(sql.api, "acct", NOW); // never below none
    expect(await claimRun(sql.api, "acct", NOW, 1)).toBe(1);
    await suggestRetention(sql.api, new Date(NOW.getTime() + 5 * 86_400_000));
    expect(sql.rows("SELECT * FROM suggest_usage")).toEqual([]);
  });

  it("an account's run counts under its id and a hash of what shows who it is; the most used of them decides", async () => {
    const sql = d1();
    const ada = { id: "ada", email: "Ada@Example.com", email_verified: 1, google_sub: "g-1", github_id: "42" };
    const keys = await runKeys(ada, NOW, "cluks:");
    expect(keys).toEqual(["cluks:ada", ...Array(3).fill(expect.stringMatching(/^cluks:person:[0-9a-f]{32}$/))]);
    expect(new Set(keys).size).toBe(4);
    expect(keys.join()).not.toMatch(/example|g-1/i);
    expect(await Promise.all(Array.from({ length: 9 }, () => claimRun(sql.api, keys, NOW, 5)))).toEqual([1, 2, 3, 4, 5, null, null, null, null]);
    // another account of the same person, by any one of them: the day is used up, and a claim refused counts nowhere
    for (const same of [{ google_sub: "g-1" }, { github_id: "42" }, { email: "ada@example.com", email_verified: 1 }]) {
      const again = await runKeys({ id: "new", email: "other@example.com", ...same }, NOW, "cluks:");
      expect(await usedToday(sql.api, again, NOW)).toBe(5);
      expect(await claimRun(sql.api, again, NOW, 5)).toBeNull();
    }
    expect(sql.rows("SELECT 1 FROM suggest_usage")).toHaveLength(4);
    await giveBackRun(sql.api, keys, NOW);
    expect(await usedToday(sql.api, keys, NOW)).toBe(4);
    // an address nobody checked is not counted: anyone can type another person's
    expect(await runKeys({ id: "x", email: "ada@example.com", email_verified: 0 }, NOW, "cluks:")).toEqual(["cluks:x"]);
    // features are counted apart, and one day's hash says nothing about the next one's
    expect((await runKeys(ada, NOW)).filter((k) => keys.includes(k))).toEqual([]);
    expect((await runKeys(ada, new Date("2026-12-24T01:00:00Z"), "cluks:")).filter((k) => keys.includes(k))).toEqual(["cluks:ada"]);
  });
});

describe("every request to a model's API is counted", () => {
  const SRC = new URL("../src/", import.meta.url).pathname;
  const files = (readdirSync(SRC, { recursive: true }) as string[]).filter((f) => f.endsWith(".ts")).sort();
  const read = (f: string): string => readFileSync(join(SRC, f), "utf8");
  /** The code without its comment lines. */
  const code = (f: string): string => read(f).split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join("\n");

  beforeEach(() => expect(files.length).toBeGreaterThan(50));

  it("only src/suggest.ts names a model provider's API or sends the key: a new call goes through modelText, modelMessage or modelResponse", () => {
    const API = /api\.openai\.com|openai\.azure\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.mistral\.ai|openrouter\.ai|gateway\.ai\.cloudflare\.com/;
    expect(files.filter((f) => API.test(code(f)))).toEqual(["suggest.ts"]);
    // the key is read in suggest.ts only (collector.ts declares it, the others name it in a type or a comment)
    expect(files.filter((f) => /\.OPENAI_API_KEY/.test(code(f)))).toEqual(["suggest.ts"]);
    // and the addresses do not leave it
    expect(files.filter((f) => f !== "suggest.ts" && /\b(MODEL_URL|RESPONSES_URL|MODELS_URL)\b/.test(code(f)))).toEqual([]);
  });

  it("in src/suggest.ts every address of the API goes to postModel, which claims the call before it sends it", () => {
    const s = code("suggest.ts");
    expect(s.match(/https:\/\/api\.openai\.com[^"]*/g)).toEqual([MODEL_URL, MODELS_URL, RESPONSES_URL]);
    // everything this file requests: the free list of models, postModel's one request, and a design's own site
    expect([...s.matchAll(/\b(?:f|fetch)\(([\w.]+)/g)].map((m) => m[1])).toEqual(["MODELS_URL", "url", "d.inspired_by"]);
    for (const url of ["MODEL_URL", "RESPONSES_URL"]) {
      expect([...s.matchAll(new RegExp(`.*\\b${url}\\b.*`, "g"))].map((m) => m[0]!.trim()), url).toEqual([expect.stringMatching(/^export const/), `const res = await postModel(env, f, who, tag, ${url}, body, timeoutMs);`]);
    }
    const post = s.slice(s.indexOf("async function postModel("));
    expect(post.indexOf("claimModelCall(env, f, who)")).toBeGreaterThan(0);
    expect(post.indexOf("claimModelCall(env, f, who)")).toBeLessThan(post.indexOf("f(url"));
  });

  it("every caller there is, by name: a new one belongs in this list, in README \"What the model can cost\" and in a share", () => {
    const calls = files.flatMap((f) => [...code(f).matchAll(/\b(?:modelText|modelMessage|modelResponse)\(\s*[\w.]+,\s*f,\s*who,\s*"([\w-]+)"/g)].map((m) => `${f}: ${m[1]}`));
    expect(calls).toEqual(["ask.ts: ask", "cluks-insights.ts: cluks-insights", "cluks.ts: cluks", "report.ts: report", "shopify/cluks.ts: cluks-shopify", "suggest.ts: suggest"]);
    const all = files.flatMap((f) => [...code(f).matchAll(/(?<!function )\b(?:modelText|modelMessage|modelResponse)\(/g)].map(() => f));
    // the six above, and modelText's own call of modelMessage
    expect(all).toHaveLength(calls.length + 1);
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const section = readme.slice(readme.indexOf("### What the model can cost"));
    for (const c of calls) expect(section, c).toContain(`\`${c.split(": ")[1]}\``);
  });
});
