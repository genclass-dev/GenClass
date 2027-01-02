// The website-first onboarding (src/site-check.ts): genclass.dev's Get Started sends the address typed there to
// /account/new?site=, the new app is named after it, and its first page runs the page check on it.

import { beforeEach, describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { siteCheckCard, SITE_CHECK_JS } from "../src/site-check.js";
import { call, resetClock, setup, signedIn } from "./account-helpers.js";

describe("Get Started with a website: /account/new?site= and the app's site check", () => {
  beforeEach(() => resetClock());

  it("signed out, the address goes through sign-up; a local or odd address is dropped", async () => {
    const { env } = setup();
    const out = await call(env, "GET", "/account/new?site=" + encodeURIComponent("https://Acme-Shop.com/checkout?x=1"), {});
    expect(out.headers.get("location")).toBe("/signup?next=" + encodeURIComponent("/account/new?site=acme-shop.com"));
    const local = await call(env, "GET", "/account/new?site=localhost%3A3000", {});
    expect(local.headers.get("location")).toBe("/login?next=%2Faccount%2Fnew");
  });

  it("signed in, the app is named after the site and opens on its check", async () => {
    const { env } = setup();
    const { cookie } = await signedIn(env, "ada@example.com");
    const html = await (await call(env, "GET", "/account/new?site=acme-shop.com", { cookie })).text();
    expect(html).toContain('value="acme-shop.com"');
    expect(html).toContain("From the website you typed. You can change it.");
    expect(html).toContain('+ "?check=acme-shop.com"; }');
    const plain = await (await call(env, "GET", "/account/new", { cookie })).text();
    expect(plain).toContain('+ "#connect"; }');
    expect(plain).not.toContain("?check=");
  });

  it("the dashboard shows the check for an app named after a website, or one just made from an address", async () => {
    const { env } = setup();
    const { cookie } = await signedIn(env, "ada@example.com");
    const mk = async (name: string) => ((await (await call(env, "POST", "/api/account/projects", { body: { name }, cookie })).json()) as any).project;
    const site = await mk("acme-shop.com");
    const html = await (await call(env, "GET", `/account/apps/${site.id}`, { cookie })).text();
    expect(html).toContain('<section class="sck gl" id="sitecheck" data-site="acme-shop.com"');
    expect(html).toContain('href="/scan?url=acme-shop.com"');
    // under the setup: over it, it pushed the prompt's Copy button off the first screen
    expect(html.indexOf('id="wz-wait"')).toBeGreaterThan(0);
    expect(html.indexOf('id="sitecheck"')).toBeGreaterThan(html.indexOf('id="wz-wait"'));
    const named = await mk("Acme Gear");
    const none = await (await call(env, "GET", `/account/apps/${named.id}`, { cookie })).text();
    expect(none).not.toContain('id="sitecheck"');
    const fresh = await (await call(env, "GET", `/account/apps/${named.id}?check=acme-shop.com`, { cookie })).text();
    expect(fresh).toContain('data-site="acme-shop.com"');
  });
});

describe("the site check's script", () => {
  function page(search: string, answers: { report?: unknown; stream?: string; start?: { status: number; body: unknown } }) {
    const w = new Window({ url: "https://genclass.dev/account/apps/abc" + search });
    w.document.body.innerHTML = siteCheckCard("acme-shop.com");
    const calls: string[] = [];
    (w as any).fetch = async (url: string, init?: { method?: string }) => {
      calls.push(`${init?.method ?? "GET"} ${url}`);
      if (url.startsWith("/api/scan/report")) return answers.report ? new Response(JSON.stringify({ ok: true, report: answers.report })) : new Response("{}", { status: 404 });
      if (answers.start) return new Response(JSON.stringify(answers.start.body), { status: answers.start.status, headers: { "content-type": "application/json" } });
      return new Response(answers.stream ?? "", { headers: { "content-type": "application/x-ndjson" } });
    };
    w.eval(SITE_CHECK_JS);
    return { w, calls, text: () => w.document.getElementById("sck-b")!.textContent ?? "" };
  }
  const settle = async (w: Window) => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
    await w.happyDOM.whenAsyncComplete();
  };
  const REPORT = {
    score: { value: 72 },
    scannedAt: "2026-12-21T10:00:00Z",
    top: [
      { rule: "button-name", severity: "serious", what: "Buttons with no name <img src=x onerror=alert(1)>", count: 4 },
      { rule: "lcp", severity: "moderate", what: "The page shows late on a phone", count: 1 },
    ],
  };

  it("just made from an address: runs the check once, shows the score and the worst findings as text", async () => {
    const p = page("?check=acme-shop.com", { stream: JSON.stringify({ type: "progress", step: 1 }) + "\n" + JSON.stringify({ type: "done", report: REPORT }) + "\n" });
    await settle(p.w);
    expect(p.calls).toEqual(["GET /api/scan/report?url=acme-shop.com", "POST /api/scan"]);
    expect(p.text()).toContain("72/100");
    expect(p.text()).toContain("Buttons with no name <img src=x onerror=alert(1)> (4)");
    expect(p.w.document.querySelector("#sck-b img")).toBeNull();
    expect(p.w.location.search).toBe("");
  });

  it("a later visit shows the last report and starts nothing", async () => {
    const p = page("", { report: REPORT });
    await settle(p.w);
    expect(p.calls).toEqual(["GET /api/scan/report?url=acme-shop.com"]);
    expect(p.text()).toContain("72/100");
  });

  it("no report and no ?check=: a button; a refused check says why", async () => {
    const p = page("", { start: { status: 429, body: { ok: false, message: "Too many checks. Try again in a minute." } } });
    await settle(p.w);
    expect(p.calls).toEqual(["GET /api/scan/report?url=acme-shop.com"]);
    (p.w.document.getElementById("sck-go") as any).click();
    await settle(p.w);
    expect(p.text()).toContain("Too many checks. Try again in a minute.");
    expect(p.text()).toContain("Try again");
  });
});
