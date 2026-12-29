// GenClass on GenClass (src/self.ts): which of the collector's own pages go out with the runtime's script tag and a
// policy that lets it load, which never do, and that what those pages show once or that works like a password sits
// where Live Watch records an empty box. The last block renders the real pages in happy-dom (already in the repo's
// dev dependencies, through packages/runtime) and reads them as the recorder does.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import type { Env } from "../src/collector.js";
import { keyOf } from "../../packages/runtime/src/analytics/index.js";
import { DATA_LIKE } from "../../packages/runtime/src/telemetry/client.js";
import { normalizePath } from "../../packages/runtime/src/util.js";
import { SELF_ORT, SELF_RUNTIME, SELF_RUNTIME_SRI, selfCounts, selfPage, selfPair, selfPolicy, selfTag, selfWatched, WATCH_STORE } from "../src/self.js";
import { call, createApp, ORIGIN, resetClock, setPlan, setup, signedIn } from "./account-helpers.js";

const TOKEN = `gc_${"Selfapp0123".repeat(2)}`;
const RUNTIME = `https://cdn.jsdelivr.net/npm/@genclass/runtime@${SELF_RUNTIME}/`;
const ORT = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${SELF_ORT}/dist/`;
const TAG_RE = /<script nonce="([A-Za-z0-9_-]+)" src="https:\/\/cdn\.jsdelivr\.net\/npm\/@genclass\/runtime@[^"]+\/dist\/genclass\.global\.min\.js" integrity="[^"]+" crossorigin="anonymous" defer data-mode="heal" data-visual="fix" data-watch="on" data-token="(gc_[A-Za-z0-9]{22})"><\/script>\n/;

const on = (over: Partial<Env> = {}) => setup({ SELF_TOKEN: TOKEN, ...over });
const nonceOf = (r: Response): string => /script-src 'nonce-([A-Za-z0-9_-]+)'/.exec(r.headers.get("content-security-policy") ?? "")?.[1] ?? "";
/** A page with its per-response nonce written the same way every time, to compare two responses. */
const steady = (html: string, nonce: string): string => html.split(nonce).join("NONCE");

beforeEach(() => {
  resetClock();
});

describe("GenClass on its own pages: which pages (src/self.ts WATCHED)", () => {
  it("the dashboard and account pages, by exact shape; never sign-in, paying, a page whose address is a secret, or the replay frame", () => {
    for (const p of ["/account", "/account/get-started", "/account/new", "/account/apps/0123456789abcdef", "/account/github", "/account/report", "/dashboard/sample"]) {
      expect(selfWatched(p), p).toBe(true);
    }
    for (const p of [
      "/", "/login", "/login/passkey", "/signup", "/logout", "/forgot", "/auth/device", "/start", `/start/${"a".repeat(32)}`, "/start/open-source",
      `/dashboard/${"S".repeat(32)}`, "/dashboard", "/dashboard-frame", "/dashboard/sample/x",
      "/account/billing", "/account/billing/plans", "/account/trial", `/account/move/${"m".repeat(24)}`, `/account/join/${"j".repeat(24)}`,
      "/account/report/preview", "/account/report/email", "/account/report/prompt", "/account/apps", "/account/apps/0123456789abcdef/x", "/account/apps/NOTANID",
      "/unsubscribe", "/github", "/github/review", "/v1/events", "/api/account/glance",
    ]) {
      expect(selfWatched(p), p).toBe(false);
    }
  });

  it("each watched page is the page as it was, plus the tag first in <head> and the wider policy", async () => {
    const a = on(), b = setup();
    const sa = await signedIn(a.env), sb = await signedIn(b.env);
    const appA = await createApp(a.env, sa.cookie), appB = await createApp(b.env, sb.cookie);
    const pages: [string, string][] = [
      ["/account", "/account"],
      ["/account/get-started", "/account/get-started"],
      ["/account/new", "/account/new"],
      ["/account/report", "/account/report"],
      ["/dashboard/sample", "/dashboard/sample"],
      [`/account/apps/${appA.id}`, `/account/apps/${appB.id}`],
    ];
    for (const [pa, pb] of pages) {
      const ra = await call(a.env, "GET", pa, { cookie: sa.cookie, origin: null });
      const rb = await call(b.env, "GET", pb, { cookie: sb.cookie, origin: null });
      expect(ra.status, pa).toBe(200);
      expect(rb.status, pb).toBe(200);
      const na = nonceOf(ra), nb = nonceOf(rb);
      const ha = await ra.text(), hb = await rb.text();
      // without SELF_TOKEN: nothing of it anywhere
      expect(TAG_RE.test(hb), pb).toBe(false);
      expect(rb.headers.get("content-security-policy"), pb).not.toContain("jsdelivr");
      // with it: the tag right after the charset line, with this response's nonce and GenClass's own key
      const m = TAG_RE.exec(ha)!;
      expect(m, pa).not.toBeNull();
      expect(ha.startsWith(`<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n${m[0]}`) || ha.indexOf(`<head>\n<meta charset="utf-8">\n${m[0]}`) > 0, pa).toBe(true);
      expect(m[1], pa).toBe(na);
      expect(m[2], pa).toBe(TOKEN);
      expect(ha.match(/<script nonce="[^"]+" src=/g), pa).toHaveLength(1);
      // whose visit: a signed-in page says which recording is its account's, right after the tag; the sample never does
      const pair = pa.startsWith("/account") ? selfPair(na, TOKEN) : "";
      expect(ha.includes(m[0] + pair), pa).toBe(true);
      expect(ha.split("/api/account/self-watch").length - 1, pa).toBe(pair ? 1 : 0);
      // the rest of the page is unchanged (two accounts differ only in their own ids and keys)
      const rest = steady(ha.replace(m[0] + pair, ""), na).split(appA.id).join("APP").split(appA.token).join("KEY").split(sa.account.id).join("ACCOUNT");
      const plain = steady(hb, nb).split(appB.id).join("APP").split(appB.token).join("KEY").split(sb.account.id).join("ACCOUNT");
      expect(rest.length, pa).toBe(plain.length);
      // the policy: the page's own, wider by the runtime's needs only
      const csp = ra.headers.get("content-security-policy")!;
      expect(csp, pa).toBe(selfPolicy(steady(rb.headers.get("content-security-policy")!, nb).split("NONCE").join(na), ORIGIN));
      expect(csp, pa).toContain(`script-src 'nonce-${na}' 'wasm-unsafe-eval' ${RUNTIME} ${ORT};`);
      expect(csp, pa).toContain(`connect-src 'self' https://cdn.jsdelivr.net/npm/@genclass/ ${ORT};`);
      expect(csp.endsWith(`; worker-src blob: ${RUNTIME}`), pa).toBe(true);
      // every other header as it was
      for (const h of ["content-type", "cache-control", "x-frame-options", "referrer-policy", "x-content-type-options"]) expect(ra.headers.get(h), `${pa} ${h}`).toBe(rb.headers.get(h));
    }
  });

  it("no other page changes: sign-in, paying, private links, the replay frame, unsubscribe, errors, redirects, posts", async () => {
    const a = on(), b = setup();
    const sa = await signedIn(a.env), sb = await signedIn(b.env);
    const appA = await createApp(a.env, sa.cookie), appB = await createApp(b.env, sb.cookie);
    const linkOf = async (env: Env, cookie: string, id: string) => new URL(((await (await call(env, "POST", `/api/account/projects/${id}/link`, { body: {}, cookie })).json()) as { dashboardUrl: string }).dashboardUrl).pathname;
    const la = await linkOf(a.env, sa.cookie, appA.id), lb = await linkOf(b.env, sb.cookie, appB.id);
    expect(la).toMatch(/^\/dashboard\/[A-Za-z0-9]{32}$/);
    const signedOut = ["/login", "/signup", "/start", "/forgot", "/unsubscribe", "/dashboard-frame", "/nope", "/account", "/dashboard/sample/"];
    for (const p of signedOut) {
      const ra = await call(a.env, "GET", p, { origin: null }), rb = await call(b.env, "GET", p, { origin: null });
      expect(ra.status, p).toBe(rb.status);
      const ha = await ra.text();
      if (p === "/dashboard/sample/") {
        // a trailing slash is the same page
        if (ra.status === 200) expect(ha, p).toMatch(TAG_RE);
        continue;
      }
      expect(TAG_RE.test(ha), p).toBe(false);
      expect(ra.headers.get("content-security-policy") ?? "", p).not.toContain("jsdelivr");
      expect(steady(ha, nonceOf(ra) || "-"), p).toBe(steady(await rb.text(), nonceOf(rb) || "-"));
    }
    for (const [pa, pb] of [["/account/billing", "/account/billing"], [la, lb], ["/account/report/preview", "/account/report/preview"], [`/account/apps/${"0".repeat(16)}`, `/account/apps/${"0".repeat(16)}`]] as const) {
      const ra = await call(a.env, "GET", pa, { cookie: sa.cookie, origin: null }), rb = await call(b.env, "GET", pb, { cookie: sb.cookie, origin: null });
      expect(ra.status, pa).toBe(rb.status);
      expect(TAG_RE.test(await ra.text()), pa).toBe(false);
      expect(ra.headers.get("content-security-policy") ?? "", pa).not.toContain("jsdelivr");
    }
    // not a GET: a HEAD for a watched page and a post to one are left alone
    const head = await call(a.env, "HEAD", "/dashboard/sample", { origin: null });
    expect(head.headers.get("content-security-policy") ?? "").not.toContain("jsdelivr");
    const posted = await call(a.env, "POST", "/account", { body: {}, cookie: sa.cookie });
    expect(TAG_RE.test(await posted.text())).toBe(false);
    // JSON from the same worker is never touched
    const stats = await call(a.env, "GET", "/api/projects/sample?range=7d", { origin: null });
    expect(stats.headers.get("content-type")).toContain("application/json");
    expect(await stats.text()).not.toContain("genclass.global.min.js");
  });

  it("a key that is not an app key adds nothing", async () => {
    for (const bad of ["", "gc_short", `gc_${"A".repeat(22)}"><script>`, `xx_${"A".repeat(22)}`]) {
      const { env } = setup({ SELF_TOKEN: bad });
      const r = await call(env, "GET", "/dashboard/sample", { origin: null });
      expect(TAG_RE.test(await r.text()), bad).toBe(false);
      expect(r.headers.get("content-security-policy"), bad).not.toContain("jsdelivr");
    }
  });
});

describe("GenClass on its own pages: the tag and the policy (selfTag, selfPolicy, selfPage)", () => {
  const CSP = "default-src 'none'; script-src 'nonce-abc_DEF-123'; style-src 'nonce-abc_DEF-123' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; connect-src 'self'; img-src 'self' data: https://genclass.dev; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

  it("the tag is the site's: this runtime's file with its SRI hash, deferred, heal mode, visual fixes, Live Watch", () => {
    expect(selfTag("N0nce", TOKEN)).toBe(
      `<script nonce="N0nce" src="${RUNTIME}dist/genclass.global.min.js" integrity="${SELF_RUNTIME_SRI}" crossorigin="anonymous" defer data-mode="heal" data-visual="fix" data-watch="on" data-token="${TOKEN}"></script>\n`,
    );
    expect(SELF_RUNTIME_SRI).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
    expect(SELF_RUNTIME).toMatch(/^\d+\.\d+\.\d+(-[a-z]+\.\d+)?$/);
  });

  it("whose visit (selfPair): reads the recorder's own id and posts it once per recording, same origin, nothing else", async () => {
    const tag = selfTag("N0nce", TOKEN, null, true);
    expect(tag).toBe(selfTag("N0nce", TOKEN) + selfPair("N0nce", TOKEN));
    const html = selfPair("N0nce", TOKEN);
    expect(html.startsWith('<script nonce="N0nce">') && html.endsWith("</script>\n")).toBe(true);
    // the key is the runtime's: where its recorder keeps the recording's id (STORE_KEY + the app's key)
    const runtime = readFileSync(new URL("../../packages/runtime/src/watch/index.ts", import.meta.url), "utf8");
    expect(runtime).toContain(`export const STORE_KEY = "${WATCH_STORE}";`);
    expect(runtime).toContain("STORE_KEY + (ctx.token ??");
    expect(html).toContain(`"${WATCH_STORE}${TOKEN}"`);
    // one address, on this origin; no other one, no cookie or storage written
    expect(html.match(/https?:|\/\/[a-z]/g)).toBeNull();
    expect(html).not.toMatch(/setItem|document\.cookie|localStorage/);

    // the script itself, run against stand-ins: a tab's storage, fetch, timers, the page's visibility
    const code = html.slice('<script nonce="N0nce">'.length, -"</script>\n".length);
    const store = new Map<string, string>();
    const sent: { url: string; init: any }[] = [];
    const timers: { fn: () => void; ms: number }[] = [];
    const shown: (() => void)[] = [];
    const doc = { hidden: false, addEventListener: (type: string, fn: () => void) => type === "visibilitychange" && shown.push(fn) };
    let fail = false;
    const fetch = (url: string, init: any) => (sent.push({ url, init }), fail ? Promise.reject(new Error("offline")) : Promise.resolve({ ok: true }));
    new Function("sessionStorage", "fetch", "setTimeout", "document", code)({ getItem: (k: string) => store.get(k) ?? null }, fetch, (fn: () => void, ms: number) => timers.push({ fn, ms }), doc);
    expect(timers.map((t) => t.ms)).toEqual([3000, 10000, 30000]);
    expect(shown).toHaveLength(1);
    // no recording (an opt-out, a consent region, a blocked CDN): nothing is sent
    timers[0]!.fn();
    expect(sent).toEqual([]);
    // something that is not the recorder's record: nothing either
    for (const junk of ["{", "null", '{"r":7}', '{"r":"not-an-id"}', '{"r":"A000000000000001"}']) {
      store.set(`${WATCH_STORE}${TOKEN}`, junk);
      timers[0]!.fn();
    }
    expect(sent).toEqual([]);
    // the recorder's record: one POST with the id and the session cookie, and not again for the same recording
    store.set(`${WATCH_STORE}${TOKEN}`, JSON.stringify({ r: "a000000000000001", s: 3, t0: 1 }));
    timers[1]!.fn();
    timers[2]!.fn();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("/api/account/self-watch");
    expect(sent[0]!.init).toEqual({ method: "POST", credentials: "same-origin", keepalive: true, headers: { "content-type": "application/json" }, body: '{"rec":"a000000000000001"}' });
    // the tab looked at again after a new recording began: the new id, once
    store.set(`${WATCH_STORE}${TOKEN}`, JSON.stringify({ r: "b000000000000002", s: 0, t0: 2 }));
    doc.hidden = true;
    shown[0]!();
    expect(timers).toHaveLength(3);
    doc.hidden = false;
    shown[0]!();
    expect(timers[3]!.ms).toBe(3000);
    timers[3]!.fn();
    timers[3]!.fn();
    expect(sent.map((x) => x.init.body)).toEqual(['{"rec":"a000000000000001"}', '{"rec":"b000000000000002"}']);
    // a POST that fails is sent again at the next look
    fail = true;
    store.set(`${WATCH_STORE}${TOKEN}`, JSON.stringify({ r: "c000000000000003", s: 0, t0: 3 }));
    timers[3]!.fn();
    await new Promise((r) => setTimeout(r, 0));
    fail = false;
    timers[3]!.fn();
    expect(sent.map((x) => x.init.body).slice(2)).toEqual(['{"rec":"c000000000000003"}', '{"rec":"c000000000000003"}']);
  });

  it("visitor analytics (selfCounts): on only for a visitor who may be counted without asking first", async () => {
    const from = (cf?: unknown, path = "/account") => {
      const q = new Request(`${ORIGIN}${path}`);
      if (cf !== undefined) Object.defineProperty(q, "cf", { value: cf });
      return q;
    };
    for (const cf of [{ country: "US" }, { country: "IN" }, { country: "CA", regionCode: "ON" }]) expect(selfCounts(from(cf)), JSON.stringify(cf)).toBe(true);
    for (const cf of [undefined, {}, { country: "" }, { country: "DE" }, { country: "GB" }, { country: "CH" }, { country: "XX" }, { country: "T1" }, { country: "CA" }, { country: "CA", regionCode: "QC" }]) {
      expect(selfCounts(from(cf)), JSON.stringify(cf)).toBe(false);
    }
    // one attribute on the tag; everything else, the policy included, is the same page
    expect(selfTag("N", TOKEN, null, false, true)).toBe(selfTag("N", TOKEN).replace('data-watch="on" ', 'data-watch="on" data-analytics="on" '));
    const html = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>x</title>\n</head>\n<body>hi</body>\n</html>';
    const headers = { "content-type": "text/html; charset=utf-8", "content-security-policy": CSP, "cache-control": "no-store" };
    for (const path of ["/account", "/dashboard/sample"]) {
      const us = await selfPage(from({ country: "US" }, path), { SELF_TOKEN: TOKEN }, new Response(html, { headers }));
      const de = await selfPage(from({ country: "DE" }, path), { SELF_TOKEN: TOKEN }, new Response(html, { headers }));
      expect(us.headers.get("content-security-policy")).toBe(de.headers.get("content-security-policy"));
      const a = await us.text(), b = await de.text();
      expect(a.split('data-analytics="on"')).toHaveLength(2);
      expect(b).not.toContain("data-analytics");
      expect(a.replace(' data-analytics="on"', "")).toBe(b);
    }
    // the worker's own answer to a visitor from each place
    const w = on();
    expect(await (await call(w.env, "GET", "/dashboard/sample", { origin: null, country: "US" })).text()).toMatch(/data-watch="on" data-analytics="on" data-token="gc_/);
    expect(await (await call(w.env, "GET", "/dashboard/sample", { origin: null, country: "FR" })).text()).toMatch(TAG_RE);
  });

  it("the policy keeps the nonce and adds two folders on jsDelivr (never the host), wasm and the model's worker", () => {
    const p = selfPolicy(CSP, ORIGIN)!;
    expect(p).toBe(
      `default-src 'none'; script-src 'nonce-abc_DEF-123' 'wasm-unsafe-eval' ${RUNTIME} ${ORT}; style-src 'nonce-abc_DEF-123' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; ` +
        `connect-src 'self' https://cdn.jsdelivr.net/npm/@genclass/ ${ORT}; img-src 'self' data: https://genclass.dev; frame-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; worker-src blob: ${RUNTIME}`,
    );
    // every jsDelivr source names a folder: the bare host would let any npm package run
    for (const src of p.match(/https:\/\/cdn\.jsdelivr\.net\S*/g)!) expect(src.replace(/;$/, "")).toMatch(/^https:\/\/cdn\.jsdelivr\.net\/npm\/(@genclass\/|onnxruntime-web@[\d.]+\/dist\/)/);
    expect(p).not.toMatch(/'unsafe-inline'|'unsafe-eval'|'strict-dynamic'|\*/);
    // a policy that is not one of this worker's page policies is left alone
    expect(selfPolicy("default-src 'self'", ORIGIN)).toBeNull();
    expect(selfPolicy(CSP.replace("connect-src 'self'; ", ""), ORIGIN)).toBeNull();
    expect(selfPolicy(`${CSP}; worker-src 'none'`, ORIGIN)).toBeNull();
  });

  it("a collector that is not genclass.dev names its own endpoint (SELF_ENDPOINT): a config line before the tag, its origin in connect-src", async () => {
    const endpoint = new URL("http://127.0.0.1:8799/v1/events");
    const tag = selfTag("N", TOKEN, endpoint);
    expect(tag.startsWith('<script nonce="N">window.GENCLASS_CONFIG={"telemetry":{"endpoint":"http://127.0.0.1:8799/v1/events"}}</script>\n<script nonce="N" src=')).toBe(true);
    expect(selfTag("N", TOKEN, new URL("https://x.example/a</script><b>"))).not.toMatch(/<\/script><b>/);
    expect(selfPolicy(CSP, ORIGIN, endpoint)).toContain(`connect-src 'self' https://cdn.jsdelivr.net/npm/@genclass/ ${ORT} http://127.0.0.1:8799;`);
    // the page's own origin is already 'self'
    expect(selfPolicy(CSP, "http://127.0.0.1:8799", endpoint)).toContain(`connect-src 'self' https://cdn.jsdelivr.net/npm/@genclass/ ${ORT};`);
    const w = on({ SELF_ENDPOINT: endpoint.href });
    const r = await call(w.env, "GET", "/dashboard/sample", { origin: null });
    expect(await r.text()).toContain(`window.GENCLASS_CONFIG={"telemetry":{"endpoint":"${endpoint.href}"}}</script>\n<script nonce="${nonceOf(r)}" src="${RUNTIME}`);
    expect(r.headers.get("content-security-policy")).toContain(" http://127.0.0.1:8799;");
    // not an address: the runtime's own default, nothing added
    const odd = on({ SELF_ENDPOINT: "javascript:alert(1)" });
    const ro = await call(odd.env, "GET", "/dashboard/sample", { origin: null });
    // (the Connect window's Shopify lines show a GENCLASS_CONFIG line as text, never as a script of the page)
    expect(await ro.text()).not.toMatch(/<script[^>]*>window\.GENCLASS_CONFIG=/);
  });

  it("selfPage keeps the status, every header and each cookie, and hands back anything it does not know untouched", async () => {
    const req = new Request(`${ORIGIN}/account`);
    const headers = new Headers({ "content-type": "text/html; charset=utf-8", "content-security-policy": CSP, "cache-control": "no-store", "x-frame-options": "DENY" });
    headers.append("set-cookie", "a=1; Path=/; Secure; HttpOnly");
    headers.append("set-cookie", "b=2; Path=/; Secure; HttpOnly");
    const html = '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>x</title>\n</head>\n<body>hi</body>\n</html>';
    const out = await selfPage(req, { SELF_TOKEN: TOKEN }, new Response(html, { status: 200, headers }));
    expect(out.status).toBe(200);
    expect(out.headers.getSetCookie()).toEqual(["a=1; Path=/; Secure; HttpOnly", "b=2; Path=/; Secure; HttpOnly"]);
    expect(out.headers.get("cache-control")).toBe("no-store");
    expect(out.headers.get("x-frame-options")).toBe("DENY");
    expect(await out.text()).toBe(html.replace('<meta charset="utf-8">\n', `<meta charset="utf-8">\n${selfTag("abc_DEF-123", TOKEN, null, true)}`));
    // the sample dashboard has no account: the tag alone
    const sample = await selfPage(new Request(`${ORIGIN}/dashboard/sample`), { SELF_TOKEN: TOKEN }, new Response(html, { status: 200, headers }));
    expect(await sample.text()).toBe(html.replace('<meta charset="utf-8">\n', `<meta charset="utf-8">\n${selfTag("abc_DEF-123", TOKEN)}`));
    // a page without the usual first lines keeps its text and its policy
    const odd = "<html><head><title>x</title></head><body>hi</body></html>";
    const same = await selfPage(req, { SELF_TOKEN: TOKEN }, new Response(odd, { status: 200, headers }));
    expect(await same.text()).toBe(odd);
    expect(same.headers.get("content-security-policy")).toBe(CSP);
    expect(same.headers.getSetCookie()).toHaveLength(2);
    // not HTML, not 200, no nonce, no key: the very same response object
    const cases: [Request, Response, string | undefined][] = [
      [req, new Response("{}", { status: 200, headers: { "content-type": "application/json", "content-security-policy": CSP } }), TOKEN],
      [req, new Response(html, { status: 404, headers }), TOKEN],
      [req, new Response(html, { status: 200, headers: { "content-type": "text/html; charset=utf-8" } }), TOKEN],
      [req, new Response(html, { status: 200, headers }), undefined],
      [new Request(`${ORIGIN}/login`), new Response(html, { status: 200, headers }), TOKEN],
      [new Request(`${ORIGIN}/account`, { method: "POST" }), new Response(html, { status: 200, headers }), TOKEN],
    ];
    for (const [rq, rs, tok] of cases) expect(await selfPage(rq, { SELF_TOKEN: tok }, rs)).toBe(rs);
  });
});

// What Live Watch (packages/runtime/src/watch/index.ts) records of a page, as one string: every attribute it keeps and
// every text it keeps. Its rules, mirrored: script, noscript and template are never read; nonce, integrity and on*
// attributes are dropped; a field's value is dots; under data-genclass-mask text is dots; of a data-genclass-block
// element only its own attributes and its box are kept, nothing inside; an iframe is a grey box.
function recording(doc: Document): { where: string; value: string }[] {
  const SKIP = new Set(["script", "noscript", "template", "object", "embed", "applet", "portal"]);
  const DROP = new Set(["nonce", "integrity", "crossorigin", "srcdoc", "ping", "autofocus"]);
  const WORDS = new Set(["title", "alt", "aria-label", "placeholder"]);
  const out: { where: string; value: string }[] = [];
  const name = (el: Element): string => `${el.localName}${el.id ? `#${el.id}` : ""}${el.getAttribute("class") ? `.${el.getAttribute("class")!.trim().split(/\s+/).join(".")}` : ""}`;
  const walk = (el: Element, masked: boolean, path: string): void => {
    const tag = el.localName;
    if (SKIP.has(tag)) return;
    const here = `${path} > ${name(el)}`;
    const m = masked || el.hasAttribute("data-genclass-mask");
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase();
      if (n.startsWith("on") || DROP.has(n)) continue;
      if ((tag === "input" || tag === "textarea") && n === "value") continue;
      if (m && WORDS.has(n)) continue;
      out.push({ where: `${here} @${n}`, value: a.value });
    }
    if (el.hasAttribute("data-genclass-block") || tag === "iframe") return;
    for (const c of Array.from(el.childNodes)) {
      if (c.nodeType === 3) {
        if (!m && tag !== "textarea") out.push({ where: `${here} text`, value: c.nodeValue ?? "" });
      } else if (c.nodeType === 1) walk(c as Element, m, here.split(" > ").slice(-2).join(" > "));
    }
  };
  walk(doc.documentElement, false, "");
  return out;
}
const recorded = (doc: Document): string => recording(doc).map((r) => r.value).join("\n");
/** Where a recording of the page would hold `needle`: empty when it holds it nowhere. */
const leaks = (doc: Document, needle: string): string[] => [...new Set(recording(doc).filter((r) => r.value.includes(needle)).map((r) => r.where))];

/** Every name visitor analytics could send for a click on the page: each element, named as the runtime's keyOf names it. */
function clickKeys(doc: Document, path: string): string[] {
  const route = (p: string): string => normalizePath(p).replace(/[^/]*(?:@|%40)[^/]*/gi, ":id");
  const k = { route, loc: { href: `${ORIGIN}${path}`, origin: ORIGIN }, url: URL, data: DATA_LIKE };
  return [...new Set(Array.from(doc.querySelectorAll("*")).map((el) => keyOf(el, k)))];
}

/** A page of this worker in happy-dom with its own scripts run; its requests go to the same worker with the same cookie. */
async function open(env: Env, cookie: string, path: string) {
  const res = await call(env, "GET", path, { cookie, origin: null });
  expect(res.status, path).toBe(200);
  const html = await res.text();
  const nonce = nonceOf(res);
  const scriptRe = new RegExp(`<script nonce="${nonce}"[^>]*>([\\s\\S]*?)</script>`, "g");
  const head = /<head>([\s\S]*?)<\/head>/.exec(html)![1]!;
  const inBody = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!;
  const scripts = [...inBody.matchAll(scriptRe)].map((m) => m[1]!).filter((s) => s.trim());
  const win = new Window({ url: `${ORIGIN}${path}` });
  const doc = win.document as unknown as Document;
  doc.head.innerHTML = head.replace(scriptRe, "");
  doc.body.innerHTML = inBody.replace(scriptRe, "");
  const asked: string[] = [];
  const fetch = (u: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => {
    const method = init.method ?? "GET";
    asked.push(`${method} ${u}`);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = v;
    return call(env, method, u.replace(ORIGIN, ""), { cookie, body: init.body, headers });
  };
  const copied: string[] = [];
  const nav = { clipboard: { writeText: async (t: string) => void copied.push(t) }, userAgent: "test", language: "en" };
  for (const s of scripts) {
    const run = new Function("window", "document", "location", "localStorage", "fetch", "setInterval", "navigator", "IntersectionObserver", s);
    run(win, doc, win.location, win.localStorage, fetch, () => 0, nav, class { observe() {} });
  }
  win.dispatchEvent(new win.Event("pageshow"));
  const settle = () => new Promise((r) => setTimeout(r, 40));
  await settle();
  const click = async (sel: string) => {
    const b = doc.querySelector(sel) as HTMLElement | null;
    expect(b, `${path} ${sel}`).not.toBeNull();
    b!.click();
    await settle();
  };
  return { doc, html, asked, copied, click, settle, close: () => win.happyDOM.close() };
}

describe("GenClass on its own pages: what a recording of them never holds (data-genclass-block, data-genclass-mask)", () => {
  it("the static markers: each place a key, a link or a one-time code is written out", async () => {
    const w = on({ STRIPE_SECRET_KEY: "sk_test_fake" });
    const s = await signedIn(w.env);
    setPlan(w.sql, s.account.id, "team");
    const app = await createApp(w.env, s.cookie);
    const dash = await (await call(w.env, "GET", `/account/apps/${app.id}`, { cookie: s.cookie, origin: null })).text();
    for (const mark of [
      '<div class="cprompt" data-genclass-block>', // the install prompt and the analytics prompt: the app's key in data-copy
      'class="alink-out hidden" data-genclass-block', // the agent link, shown once
      '<div class="mcpc" data-mcp data-genclass-block></div>', // the MCP configurations built from the agent link
      'id="jsonurl" data-genclass-block', // the stats address, with the agent link's secret
      'id="keyok" role="status" data-genclass-block', // a new export key, shown once
    ]) expect(dash, mark).toContain(mark);
    expect(dash.match(/<div class="mcpc" data-mcp data-genclass-block><\/div>/g)).toHaveLength(2);
    // a conversation with Cluks is what the person typed and its answer: dots in a recording, as typed text is
    expect(dash).toContain('<div class="ck-log" id="ck-log" aria-live="polite" data-genclass-mask></div>');
    expect(dash).toContain("<span>Project key <code data-genclass-mask>");
    const home = await (await call(w.env, "GET", "/account", { cookie: s.cookie, origin: null })).text();
    expect(home).toContain(`<p class="pk" data-genclass-mask data-dev>${app.token}</p>`);
    const started = await (await call(w.env, "GET", "/account/get-started", { cookie: s.cookie, origin: null })).text();
    expect(started).toContain('<div id="ob-got" data-genclass-block hidden>'); // npx genclass onboard <code>: signs a terminal in
  });

  it("an app's dashboard: the app's key, a new agent link and a new export key are in no recorded text or attribute", async () => {
    const w = on({ STRIPE_SECRET_KEY: "sk_test_fake" });
    const s = await signedIn(w.env);
    setPlan(w.sql, s.account.id, "team");
    const app = await createApp(w.env, s.cookie);
    const p = await open(w.env, s.cookie, `/account/apps/${app.id}`);
    // the page as the server sent it holds the key (its script and its prompts), so the check below means something
    expect(p.html).toContain(app.token);
    expect(leaks(p.doc, app.token)).toEqual([]);
    // make an agent link: the page shows it once, with the MCP configuration and the stats address built from it
    await p.click("#mcp [data-mklink]");
    expect(p.asked).toContain(`POST /api/account/projects/${app.id}/link`);
    const link = p.doc.querySelector("#settings .alink-out code")!.textContent!;
    expect(link).toMatch(/^https:\/\/genclass\.dev\/dashboard\/[A-Za-z0-9]{32}$/);
    const secret = link.split("/").pop()!;
    expect(p.doc.body.innerHTML).toContain(secret);
    // make an export key: shown once
    const form = p.doc.getElementById("keyf") as HTMLFormElement | null;
    expect(form).not.toBeNull();
    form!.dispatchEvent(new (p.doc.defaultView as unknown as { Event: typeof Event }).Event("submit", { cancelable: true }));
    await p.settle();
    const key = p.doc.querySelector("#keyok code")?.textContent ?? "";
    expect(key).toMatch(/^gce_[A-Za-z0-9_-]{43}$/);
    expect(leaks(p.doc, secret)).toEqual([]);
    expect(leaks(p.doc, key)).toEqual([]);
    expect(leaks(p.doc, app.token)).toEqual([]);
    // and the recording is not empty of the page: its words are there
    expect(recorded(p.doc)).toContain("Shop");
    // visitor analytics name an element from its markup: none of the three, nor the app's id or name, is in any name
    const keys = clickKeys(p.doc, `/account/apps/${app.id}`);
    expect(keys.length).toBeGreaterThan(100);
    for (const secretText of [app.token, secret, key, app.id, "Shop", s.account.email, s.account.id]) expect(keys.filter((x) => x.includes(secretText)), secretText).toEqual([]);
    await p.close();
  });

  it("Home and Get started: no app key in the clear, and the command that signs a terminal in is under a block", async () => {
    const w = on({ ONBOARD_CLI: "on" });
    const s = await signedIn(w.env);
    const app = await createApp(w.env, s.cookie);
    const home = await open(w.env, s.cookie, "/account");
    expect(home.html).toContain(app.token);
    expect(leaks(home.doc, app.token)).toEqual([]);
    const homeKeys = clickKeys(home.doc, "/account");
    expect(homeKeys).toContain('a[href="/account/apps/:id"]');
    for (const t of [app.token, app.id, "Shop", s.account.email, s.account.id]) expect(homeKeys.filter((x) => x.includes(t)), t).toEqual([]);
    expect(recorded(home.doc)).toContain("Shop");
    await home.close();
    const gs = await open(w.env, s.cookie, "/account/get-started");
    await gs.click("#ob-make");
    expect(gs.asked).toContain("POST /api/account/onboard");
    const command = gs.doc.getElementById("ob-code")!.textContent!;
    expect(command).toMatch(/^npx (-y )?genclass(@\S+)? onboard \S+$/);
    const code = command.split(" ").pop()!;
    expect(leaks(gs.doc, code)).toEqual([]);
    expect(leaks(gs.doc, app.token)).toEqual([]);
    for (const t of [code, app.token, app.id]) expect(clickKeys(gs.doc, "/account/get-started").filter((x) => x.includes(t)), t).toEqual([]);
    await gs.close();
  });
});
