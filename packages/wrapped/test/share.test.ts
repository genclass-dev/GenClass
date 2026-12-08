// The public artifact's contract: only what the person ticked leaves their machine, the server keeps only what its own
// whitelist allows, and the share page, its metadata and its API answer are built from that and nothing else.
import { describe, expect, it } from "vitest";
import { buildWrapped } from "../src/core/index.mjs";
import { CHARACTER_PARTS, IMPACT, INSIGHTS, MAX_PUBLIC_BYTES, PRESETS, STATS, buildPublic, defaultSelection, describePublic, validatePublic } from "../src/core/share.mjs";
import { SIZES, esc } from "../src/core/cards.mjs";
import { ASSET_VERSION, handleWrapped, memoryStore, pngSize } from "../src/server/shares.mjs";
import { PERSONAS, persona } from "./personas.mjs";

const views = new Map<string, any>();
const view = (name: string) => {
  if (!views.has(name)) views.set(name, buildWrapped(persona(name), { intensity: "cook", seed: 7 }));
  return views.get(name);
};

/** A PNG header with the given size: enough for the server's checks (signature, IHDR, width, height). */
function fakePng(w: number, h: number) {
  const u8 = new Uint8Array(64);
  u8.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(u8.buffer);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  return u8;
}

function upload(pub: unknown, { card, og, method = "POST", id, token }: { card?: Uint8Array; og?: Uint8Array; method?: string; id?: string; token?: string } = {}) {
  const fmt = (pub as any)?.format ?? "story";
  const [w, h] = (SIZES as any)[fmt] ?? SIZES.story;
  const form = new FormData();
  form.set("pub", JSON.stringify(pub));
  form.set("card", new Blob([card ?? fakePng(w, h)], { type: "image/png" }), "card.png");
  form.set("og", new Blob([og ?? fakePng(1200, 630)], { type: "image/png" }), "og.png");
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  return new Request(`https://genclass.dev/wrapped/api/shares${id ? `/${id}` : ""}`, { method, body: form, headers });
}

const get = (path: string, init: RequestInit = {}) => new Request(`https://genclass.dev${path}`, init);

describe("public artifact: only what was selected", () => {
  it.each(PERSONAS)("%s: the default selection has no personal insights and every key is known", (name) => {
    const v = view(name);
    const sel = defaultSelection(v);
    expect(sel.insights).toEqual({ quotes: [], topics: false, phrases: false, projects: false, awards: [], shame: [] });
    const pub = buildPublic(v, sel);
    expect(pub.insights).toBeUndefined();
    expect(pub.verdict).toBeUndefined();
    for (const k of Object.keys(pub.stats ?? {})) expect(STATS.find((s) => s.key === k)?.def, k).toBe(true);
    for (const k of Object.keys(pub.impact ?? {})) expect(IMPACT.find((s) => s.key === k)?.def, k).toBe(true);
    // the default roast is never one about the person's own messages
    for (const r of pub.roasts ?? []) expect(v.roasts.find((x: any) => x.id === r.id)?.personal).toBeFalsy();
    expect(validatePublic(pub)).toEqual({ ok: true, value: pub });
  });

  it("an unticked stat, impact or character part never appears, under any preset", () => {
    for (const name of ["heavy", "multi", "nightOwl", "sensitive"]) {
      const v = view(name);
      for (const [key, preset] of Object.entries(PRESETS)) {
        const sel = preset.make(v);
        const pub = buildPublic(v, sel);
        for (const k of Object.keys(pub.stats ?? {})) expect(sel.stats, `${name}/${key}: ${k}`).toContain(k);
        for (const k of Object.keys(pub.impact ?? {})) expect(sel.impact, `${name}/${key}: ${k}`).toContain(k);
        const parts = new Set(sel.character);
        for (const k of ["name", "title", "rarity", "origin", "catchphrase", "stats"]) if (!parts.has(k)) expect(pub.character?.[k], `${name}/${key}: ${k}`).toBeUndefined();
        if (key !== "menace") expect(pub.insights, `${name}/${key}`).toBeUndefined();
      }
    }
  });

  it("each single stat chosen alone is the only stat in the artifact", () => {
    const v = view("multi");
    for (const s of STATS) {
      const pub = buildPublic(v, { ...defaultSelection(v), stats: [s.key], impact: [], character: [], achievements: [], roasts: [] });
      expect(Object.keys(pub.stats ?? {}).every((k) => k === s.key)).toBe(true);
      expect(pub.character).toBeUndefined();
      expect(pub.achievements).toBeUndefined();
      expect(pub.roasts).toBeUndefined();
    }
  });

  it("insights stay out until each is turned on; a quote also needs its exact text approved", () => {
    const v = view("heavy");
    const quote = v.quotes?.[0];
    expect(quote, "the heavy persona has a quote").toBeTruthy();
    const base = defaultSelection(v);
    const chosen = { ...base, insights: { ...base.insights, quotes: [quote.id] } };
    expect(buildPublic(v, chosen).insights).toBeUndefined();
    const approved = buildPublic(v, chosen, { approvedQuotes: [quote.id] });
    expect(approved.insights?.quotes?.length).toBe(1);
    // nothing else came with it
    expect(Object.keys(approved.insights ?? {})).toEqual(["quotes"]);
    const json = JSON.stringify(buildPublic(v, base));
    for (const q of v.quotes ?? []) expect(json.includes(q.text), q.id).toBe(false);
    for (const p of v.s.projects ?? []) expect(json.includes(p.name), p.name).toBe(false);
    for (const t of v.s.topics ?? []) expect(json.includes(`"${t.k}"`), t.k).toBe(false);
  });

  it("the sensitive persona's project name never leaves without the Project names box", () => {
    const v = view("sensitive");
    for (const preset of Object.values(PRESETS)) expect(JSON.stringify(buildPublic(v, preset.make(v)))).not.toContain("confidential-client-xq7");
  });

  it("validatePublic drops unknown keys, caps strings and refuses bad input", () => {
    const v = view("multi");
    const pub = buildPublic(v, defaultSelection(v));
    const tampered = {
      ...pub,
      secret: "sk-ant-api03-abcdefghijklmnopqrstuvwxyz",
      stats: { ...pub.stats, cwd: "/Users/someone/private", tokens: pub.stats?.tokens },
      character: { ...pub.character, id: "Bad<ID>", evil: "<script>" },
      insights: { quotes: [{ text: "my key is sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", extra: "x" }], raw: "conversation" },
      name: "x".repeat(400),
    };
    const out = validatePublic(tampered);
    expect(out.ok).toBe(true);
    const json = JSON.stringify(out.ok && out.value);
    expect(json).not.toContain("secret");
    expect(json).not.toContain("cwd");
    expect(json).not.toContain("/Users/someone");
    expect(json).not.toContain("evil");
    expect(json).not.toContain("<script>");
    expect(json).not.toContain("sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789");
    expect(json).not.toContain('"raw"');
    expect(out.ok && out.value.name?.length).toBeLessThanOrEqual(40);
    expect(out.ok && out.value.character?.id).toBe("ad");
    expect(validatePublic(null).ok).toBe(false);
    expect(validatePublic([]).ok).toBe(false);
    expect(validatePublic({ ...pub, v: 99 }).ok).toBe(false);
    expect(validatePublic({ ...pub, year: 1999 }).ok).toBe(false);
    expect(validatePublic({ ...pub, roasts: Array.from({ length: 400 }, (_, i) => ({ id: `r${i}`, text: "y".repeat(200) })) })).toEqual({ ok: false, error: "too large" });
    expect(MAX_PUBLIC_BYTES).toBe(24_000);
  });

  it("every insight and character part is listed for the studio", () => {
    expect(INSIGHTS.map((i) => i.key)).toEqual(["quotes", "topics", "phrases", "projects", "awards", "shame"]);
    expect(CHARACTER_PARTS.filter((p) => p.def).map((p) => p.key)).toEqual(["art", "name", "title", "rarity"]);
  });

  it("describePublic reads only the artifact's own fields", () => {
    expect(describePublic({ v: 1, year: 2026, name: null })).toEqual({ title: "An anonymous AI Wrapped 2026", text: "An AI year, documented." });
    expect(describePublic({ v: 1, year: 2026, name: "Sam", stats: { tokens: 2_500_000 }, character: { id: "x", name: "The Prompt Goblin" } })).toEqual({ title: "Sam's AI Wrapped 2026", text: "The Prompt Goblin · 2.5M tokens" });
  });
});

describe("share server", () => {
  const env = () => ({ store: memoryStore(), assets: "v1" });

  it("publishes, serves the page and both images, updates with the token and deletes everything on revoke", async () => {
    const e = env();
    const v = view("multi");
    const sel = { ...defaultSelection(v), stats: ["tokens"], impact: [], achievements: [], roasts: [] };
    const pub = validatePublic(buildPublic(v, sel)).value!;
    const res = await handleWrapped(upload(pub), e);
    expect(res!.status).toBe(201);
    const { id, token, url } = await res!.json();
    expect(id).toMatch(/^[A-Za-z0-9]{10}$/);
    expect(url).toBe(`https://genclass.dev/wrapped/s/${id}`);
    expect(token.length).toBeGreaterThanOrEqual(20);
    // the server keeps a hash of the token, never the token
    const stored = new TextDecoder().decode((e.store.map.get(`s/${id}.json`) as any).body instanceof Uint8Array ? (e.store.map.get(`s/${id}.json`) as any).body : new TextEncoder().encode((e.store.map.get(`s/${id}.json`) as any).body));
    expect(stored).not.toContain(token);
    expect(JSON.parse(stored).tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect([...e.store.map.keys()].sort()).toEqual([`s/${id}.json`, `s/${id}/card.png`, `s/${id}/og.png`].sort());

    const page = await handleWrapped(get(`/wrapped/s/${id}`), e);
    expect(page!.status).toBe(200);
    const html = await page!.text();
    expect(page!.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(page!.headers.get("referrer-policy")).toBe("no-referrer");
    expect(page!.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(html).toContain(`og:image" content="https://genclass.dev/wrapped/s/${id}/og.png`);
    expect(html).toContain("/wrapped/web/share.js?v=v1");
    // only the one stat: no conversations, no favourite model, no cost, no project names
    const embedded = JSON.parse(/<script type="application\/json" id="gw-pub">([^<]*)<\/script>/.exec(html)![1]);
    expect(Object.keys(embedded.stats)).toEqual(["tokens"]);
    expect(embedded.impact).toBeUndefined();
    expect(embedded.insights).toBeUndefined();
    expect(html).not.toContain(v.s.topModelName);
    for (const p of v.s.projects ?? []) expect(html).not.toContain(p.name);

    for (const kind of ["card", "og"]) {
      const img = await handleWrapped(get(`/wrapped/s/${id}/${kind}.png`), e);
      expect(img!.status).toBe(200);
      expect(img!.headers.get("content-type")).toBe("image/png");
      expect(pngSize(new Uint8Array(await img!.arrayBuffer()))).toBeTruthy();
    }

    const api = await handleWrapped(get(`/wrapped/api/shares/${id}`), e);
    expect((await api!.json()).pub).toEqual(embedded);

    // no token, a wrong token: refused
    expect((await handleWrapped(get(`/wrapped/api/shares/${id}`, { method: "DELETE" }), e))!.status).toBe(403);
    expect((await handleWrapped(get(`/wrapped/api/shares/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${"x".repeat(32)}` } }), e))!.status).toBe(403);

    const upd = await handleWrapped(upload({ ...pub, theme: "tabloid" }, { method: "PUT", id, token }), e);
    expect(upd!.status).toBe(200);
    expect((await (await handleWrapped(get(`/wrapped/api/shares/${id}`), e))!.json()).pub.theme).toBe("tabloid");

    const del = await handleWrapped(get(`/wrapped/api/shares/${id}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }), e);
    expect(del!.status).toBe(204);
    expect(e.store.map.size).toBe(0);
    expect((await handleWrapped(get(`/wrapped/s/${id}`), e))!.status).toBe(404);
    expect((await handleWrapped(get(`/wrapped/s/${id}/card.png`), e))!.status).toBe(404);
    expect((await handleWrapped(get(`/wrapped/api/shares/${id}`), e))!.status).toBe(404);
  });

  it("shows the messages and other personal picks the owner chose next to the card, escaped", async () => {
    const e = env();
    const v = view("heavy");
    const quote = v.quotes?.[0];
    const sel = { ...defaultSelection(v), insights: { ...defaultSelection(v).insights, quotes: [quote.id] } };
    // a message picked and approved in the studio reaches the page as its own text
    const picked = validatePublic(buildPublic(v, sel, { approvedQuotes: [quote.id] })).value!;
    const { id: one } = await (await handleWrapped(upload(picked), e))!.json();
    const said1 = /<section class="said">([\s\S]*?)<\/section>/.exec(await (await handleWrapped(get(`/wrapped/s/${one}`), e))!.text());
    expect(said1, "the page has a section for the picks").toBeTruthy();
    expect(said1![1]).toContain("In their own words");
    expect(said1![1]).toContain(`<blockquote>${esc(picked.insights!.quotes![0].text)}</blockquote>`);

    const base = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    const pub = validatePublic({ ...base, insights: { quotes: [{ text: "why is <b>this</b> & that broken" }, { text: "line one\nline two" }], topics: ["css"], awards: [{ title: "Night owl", text: "3 am again" }], shame: [{ title: "", text: "asked twice" }] } }).value!;
    const { id } = await (await handleWrapped(upload(pub), e))!.json();
    const html = await (await handleWrapped(get(`/wrapped/s/${id}`), e))!.text();
    const said = /<section class="said">([\s\S]*?)<\/section>/.exec(html)![1];
    expect(said).toContain("<blockquote>why is &lt;b&gt;this&lt;/b&gt; &amp; that broken</blockquote>");
    expect(said).not.toContain("<b>this</b>");
    // the whitelist folds whitespace: a message is one line
    expect(said).toContain("<blockquote>line one line two</blockquote>");
    expect(said).toContain("<h2>What they talked about</h2><ul class=\"tags\"><li>css</li></ul>");
    expect(said).toContain("<li><b>Night owl</b> 3 am again</li>");
    expect(said).toContain("<li>asked twice</li>");
    // no picks, no section
    const { id: none } = await (await handleWrapped(upload(base), e))!.json();
    expect(await (await handleWrapped(get(`/wrapped/s/${none}`), e))!.text()).not.toContain('class="said"');
  });

  it("stores the whitelisted artifact, not what was sent", async () => {
    const e = env();
    const v = view("heavy");
    const pub = { ...validatePublic(buildPublic(v, defaultSelection(v))).value!, conversations: ["raw text"], apiKey: "sk-live-123" };
    const res = await handleWrapped(upload(pub), e);
    const { id } = await res!.json();
    const html = await (await handleWrapped(get(`/wrapped/s/${id}`), e))!.text();
    expect(html).not.toContain("raw text");
    expect(html).not.toContain("sk-live-123");
    for (const [, val] of e.store.map) {
      const s = typeof val.body === "string" ? val.body : new TextDecoder().decode(val.body);
      expect(s).not.toContain("sk-live-123");
    }
  });

  it("refuses bad uploads", async () => {
    const e = env();
    const v = view("multi");
    const pub = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    const status = async (r: Request) => (await handleWrapped(r, e))!.status;
    expect(await status(new Request("https://genclass.dev/wrapped/api/shares", { method: "POST", body: "{}", headers: { "content-type": "application/json" } }))).toBe(400);
    expect(await status(upload({ ...pub, v: 2 }))).toBe(400);
    expect(await status(upload(pub, { card: new Uint8Array(64) }))).toBe(400);
    expect(await status(upload(pub, { card: fakePng(500, 500) }))).toBe(400);
    expect(await status(upload(pub, { og: fakePng(1080, 1920) }))).toBe(400);
    // a device pixel ratio of 2 is fine
    expect(await status(upload(pub, { card: fakePng(2160, 3840), og: fakePng(2400, 1260) }))).toBe(201);
    expect(e.store.map.size).toBe(3);
  });

  it("rate limit, unknown paths and ids, no storage", async () => {
    const limited = { store: memoryStore(), limit: async () => false };
    const v = view("multi");
    const pub = validatePublic(buildPublic(v, defaultSelection(v))).value!;
    expect((await handleWrapped(upload(pub), limited))!.status).toBe(429);
    const e = env();
    expect((await handleWrapped(get("/wrapped/s/short"), e))!.status).toBe(404);
    expect((await handleWrapped(get("/wrapped/s/abc%2F..%2Fx"), e))!.status).toBe(404);
    // dot segments are resolved by the URL parser before routing: the path is no longer Wrapped's
    expect(await handleWrapped(get("/wrapped/s/../../etc"), e)).toBeNull();
    expect((await handleWrapped(get("/wrapped/api/whatever"), e))!.status).toBe(404);
    expect((await handleWrapped(get("/wrapped/api/shares/abc"), e))!.status).toBe(404);
    expect(await handleWrapped(get("/wrapped"), e)).toBeNull();
    expect(await handleWrapped(get("/wrapped/web/app.js"), e)).toBeNull();
    const none = { store: null as any };
    const api = await handleWrapped(upload(pub), none);
    expect(api!.status).toBe(503);
    expect((await api!.json()).error).toMatch(/download/);
    expect((await handleWrapped(get("/wrapped/s/ABCDEFGHJK"), none))!.status).toBe(404);
    expect((await handleWrapped(get("/wrapped/me"), none))!.status).toBe(200);
  });

  it("/wrapped/me is an empty shell: the year never reaches the server", async () => {
    const res = await handleWrapped(get("/wrapped/me#1.abcdef"), { store: memoryStore(), assets: "abc" });
    const html = await res!.text();
    expect(res!.headers.get("referrer-policy")).toBe("no-referrer");
    expect(html).toContain('<script type="module" src="/wrapped/web/app.js?v=abc"></script>');
    expect(html).toContain('<div id="wrapped-app">');
    expect(typeof ASSET_VERSION).toBe("string");
  });
});
