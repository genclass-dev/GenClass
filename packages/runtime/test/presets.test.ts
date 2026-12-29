// requests.protect presets (src/presets.ts; OPTIONS-SPEC §4.4): opt-in URL matchers for money and identity flows.
// They only narrow (protected subjects are observed, never acted on); "preset:<name>" strings work in JSON configs.
import { describe, expect, it, vi } from "vitest";
import { PROTECT_PRESETS, protectPreset } from "../src/index.js";
import { expandPresets } from "../src/presets.js";
import { compileMatchers } from "../src/util/match.js";
import { setup } from "./helpers.js";
import { Adversary, insist, ran } from "./invariants/adversary.js";

const matches = (list: (string | RegExp)[], url: string, method = "POST") => !!compileMatchers(list, "match").match({ url, method, channel: "fetch" });

describe("protect presets (OPTIONS-SPEC §4.4)", () => {
  const pay = protectPreset("payments");
  const auth = protectPreset("auth");

  it.each([
    "http://app.test/api/checkout",
    "http://app.test/api/checkout/session?id=1",
    "http://app.test/create-payment-intent",
    "http://app.test/v1/payment_intents",
    "https://api.stripe.com/v1/charges",
    "http://app.test/api/orders/12/refund",
    "http://app.test/billing/invoices.json",
    "http://app.test/api/subscriptions",
    "http://app.test/wallet",
    "https://pay.example.com/session",
  ])("payments matches %s", (url) => expect(matches(pay, url)).toBe(true));

  it.each(["http://app.test/api/search?q=pay", "http://app.test/api/products", "http://app.test/api/paypalish-theme", "http://app.test/api/display", "http://app.test/api/recorder"])(
    "payments does not match %s",
    (url) => expect(matches(pay, url)).toBe(false),
  );

  it.each(["http://app.test/api/login", "http://app.test/oauth/token", "http://app.test/auth/callback", "http://app.test/api/sign-up", "http://app.test/users/password/reset", "http://app.test/mfa/verify"])(
    "auth matches %s",
    (url) => expect(matches(auth, url)).toBe(true),
  );

  it.each(["http://app.test/api/authors", "http://app.test/api/tokenizer-demo", "http://app.test/api/feed"])("auth does not match %s", (url) => expect(matches(auth, url)).toBe(false));

  it("protectPreset() returns fresh copies (every preset without names)", () => {
    const all = protectPreset();
    expect(all).toHaveLength(Object.values(PROTECT_PRESETS).flat().length);
    expect(all[0]).not.toBe(PROTECT_PRESETS.payments[0]);
  });

  it('"preset:<name>" strings expand; an unknown name is dropped with a warning', () => {
    const warn = vi.fn();
    const out = expandPresets(["/api/cart", "preset:payments", "preset:nope"], warn)!;
    expect(out[0]).toBe("/api/cart");
    expect(out.slice(1).every((m) => m instanceof RegExp)).toBe(true);
    expect(out).toHaveLength(1 + PROTECT_PRESETS.payments.length);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('unknown preset "preset:nope"'));
  });

  it('requests.protect: ["preset:payments"] keeps a failing checkout POST observe-only in heal, while the same model acts elsewhere', async () => {
    const adv = new Adversary(insist("retry"));
    const s = setup({ mode: "heal", triage: "always", decider: adv, breaker: false, requests: { protect: ["preset:payments"] }, policy: { idempotencyHeaders: ["Idempotency-Key"] } });
    adv.clock = s.clock;
    s.server.on("POST", "/api/checkout", { status: 503, body: {}, latency: 10 });
    s.server.on("POST", "/api/notes", ({ n }) => (n === 1 ? { status: 503, body: {}, latency: 10 } : { status: 201, body: {}, latency: 10 }));
    const headers = { "Idempotency-Key": "k1" };
    const pa = s.fetch("/api/checkout", { method: "POST", body: "{}", headers });
    const pb = s.fetch("/api/notes", { method: "POST", body: "{}", headers });
    await s.clock.advance(5000);
    const [a, b] = await Promise.all([pa, pb]);
    expect(a.status).toBe(503);
    expect(s.server.hits.get("POST /api/checkout")).toBe(1);
    expect(b.status).toBe(201);
    expect(s.server.hits.get("POST /api/notes")).toBe(2);
    expect(ran(s.rt)).toEqual(["failure:retry"]);
    expect(s.rt.decisions().some((d) => d.reason === "protected")).toBe(true);
  });
});

// A server routes on the decoded path: "/api/check%6Fut", "/api/checkout;jsessionid=1" and "//api/./checkout" reach the
// same handler as "/api/checkout". requests.protect (and requests.ignore) match the URL as sent or that second form
// (util/match.ts normalizeRequestUrl), as routes[] already do for the page's path. Reported privately, 2026-11-18.
describe("requests.protect matches the path a server routes on (OPTIONS-SPEC §4.4; INTERCEPTION.md, What it never does)", () => {
  /** The fake server keys its routes by the parsed pathname (the URL parser already resolves dot segments). */
  const at = (path: string) => new URL(path, "http://app.test/").pathname;
  const LOOKALIKES = ["/api/check%6Fut", "/api/checkout;jsessionid=1", "/api/check%6Fut%2Fconfirm", "//api/./checkout", "/api/x/%2E%2E/checkout", "/api/checkout%3Bv=1/"];

  it.each(LOOKALIKES)('"preset:payments" protects %s: one send, no retry, reason "protected"', async (path) => {
    const adv = new Adversary(insist("retry"));
    const s = setup({ mode: "heal", triage: "always", decider: adv, breaker: false, requests: { protect: ["preset:payments"] }, policy: { idempotencyHeaders: ["Idempotency-Key"] } });
    adv.clock = s.clock;
    s.server.on("POST", at(path), { status: 503, body: {}, latency: 10 });
    const p = s.fetch(path, { method: "POST", body: "{}", headers: { "Idempotency-Key": "k1" } });
    await s.clock.advance(5000);
    expect((await p).status).toBe(503);
    expect([...s.server.hits.values()].reduce((a, b) => a + b, 0)).toBe(1);
    expect(ran(s.rt)).toEqual([]);
    expect(s.rt.decisions().some((d) => d.reason === "protected")).toBe(true);
  });

  it.each(["/api/check%6Fut", "/api/checkout;jsessionid=1", "//api/checkout", "/api/./checkout"])('a literal "/api/checkout" protects %s from a model that insists on block', async (path) => {
    const adv = new Adversary(insist("block"));
    const s = setup({ mode: "heal", triage: "always", decider: adv, breaker: false, requests: { protect: ["/api/checkout"] } });
    adv.clock = s.clock;
    s.server.on("POST", at(path), { status: 200, body: { ok: true }, latency: 10 });
    const p = s.fetch(path, { method: "POST", body: "{}" });
    await s.clock.advance(5000);
    expect((await p).status).toBe(200);
    expect([...s.server.hits.values()].reduce((a, b) => a + b, 0)).toBe(1);
    expect(ran(s.rt)).toEqual([]);
  });

  it("globs, a trailing-slash prefix, RegExps and predicates see the second form too; the query is kept as sent", () => {
    const m = (list: (string | RegExp | ((r: { url: string }) => boolean))[], url: string) => !!compileMatchers(list as never, "match", true).match({ url, method: "POST", channel: "fetch" });
    expect(m(["/api/*/pay"], "http://app.test/api/v1;x=2/p%61y")).toBe(true);
    expect(m(["/api/cart/"], "http://app.test/api/c%61rt/")).toBe(true);
    expect(m(["/api/cart/"], "http://app.test/api/c%61rt/items?id=%31")).toBe(true);
    expect(m(["http://app.test/api/cart"], "http://app.test//api/cart")).toBe(true);
    expect(m([/\/pay$/], "http://app.test/pa%79")).toBe(true);
    expect(m([(r) => r.url.endsWith("/api/pay?a=%31")], "http://app.test/api/p%61y?a=%31")).toBe(true);
    expect(m(["/api/checkout"], "http://app.test/api/products?next=%2Fapi%2Fcheckout")).toBe(false);
    expect(m(["/api/checkout"], "http://app.test/api/check%ZZout")).toBe(false);
    expect(m(["/api/checkout"], "http://app.test/api/CHECKOUT")).toBe(false);
  });

  it("without the flag (labels) a matcher still sees only the URL as sent", () => {
    expect(matches(["/api/checkout"], "http://app.test/api/check%6Fut")).toBe(false);
  });

  it('requests.ignore passes "/api/tr%61ck" through like "/api/track": the model is never asked', async () => {
    const adv = new Adversary(insist("retry"));
    const s = setup({ mode: "heal", triage: "always", decider: adv, breaker: false, requests: { ignore: ["/api/track"] }, policy: { idempotencyHeaders: ["Idempotency-Key"] } });
    adv.clock = s.clock;
    s.server.on("POST", "/api/tr%61ck", { status: 503, body: {}, latency: 10 });
    const p = s.fetch("/api/tr%61ck", { method: "POST", body: "{}", headers: { "Idempotency-Key": "k1" } });
    await s.clock.advance(5000);
    expect((await p).status).toBe(503);
    expect(s.server.log).toHaveLength(1);
    expect(adv.calls).toHaveLength(0);
  });
});
