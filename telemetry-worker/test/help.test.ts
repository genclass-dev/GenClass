// Where a person gets help (src/help.ts; the owner, 2026-12-23: the product felt like it had no support): Help next to
// Docs in the dashboard's menus and in the account header, and one line in the few places where a person can get stuck
// (an app waiting for its first visit, billing): Discord first, then support@genclass.dev. Never a line on every view.
import { beforeEach, describe, expect, it } from "vitest";
import { Window } from "happy-dom";
import { devicePage } from "../src/account-pages.js";
import { resetTokenCache } from "../src/dashboard.js";
import { DISCORD_URL, HELP_URL, helpLine, SUPPORT_EMAIL } from "../src/help.js";
import { dashboardPage, setupPage } from "../src/pages.js";
import { resetOwnerCache } from "../src/paid.js";
import { call, createApp, detection, resetClock, sendBatch, setPlan, setup, signedIn } from "./account-helpers.js";

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
});

const DOCS = "https://genclass.dev/docs";
const MAIL = `mailto:${SUPPORT_EMAIL}`;
const LINE = "Ask on Discord, or email support@genclass.dev.";

/** A page's body in happy-dom (no script run), with its links as [text, href] and how often the help line is on it. */
function parse(html: string) {
  const win = new Window({ url: "https://genclass.dev/account" });
  win.document.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(html)![1]!.replace(/<script[\s\S]*?<\/script>/g, "");
  const doc = win.document;
  const words = (sel: string) => (doc.querySelector(sel)?.textContent ?? "").replace(/\s+/g, " ").trim();
  const links = (sel: string) => [...doc.querySelectorAll(sel)].map((a) => [(a.textContent ?? "").trim(), a.getAttribute("href")]);
  const lines = (doc.body.textContent ?? "").replace(/\s+/g, " ").split(LINE).length - 1;
  return { doc, words, links, lines };
}

/** A signed-in account with an app, through the worker's own routes. */
async function account(over: Parameters<typeof setup>[0] = {}) {
  const t = setup(over);
  const a = await signedIn(t.env);
  const get = async (path: string) => {
    const r = await call(t.env, "GET", path, { cookie: a.cookie });
    expect(r.status, path).toBe(200);
    return parse(await r.text());
  };
  return { ...t, ...a, get };
}

describe("help: the addresses and the line", () => {
  it("Discord comes first, then the support address; plain words, no em dash", () => {
    expect([HELP_URL, DISCORD_URL, SUPPORT_EMAIL]).toEqual(["https://genclass.dev/help", "https://discord.gg/KyKbg6HR76", "support@genclass.dev"]);
    const { links, words } = parse(`<body><p>${helpLine("Stuck?")}</p></body>`);
    expect(words("p")).toBe(`Stuck? ${LINE}`);
    expect(links("p a")).toEqual([["Ask on Discord", DISCORD_URL], [SUPPORT_EMAIL, MAIL]]);
    expect(helpLine("Stuck?")).not.toMatch(/[\u2013\u2014]/);
  });
});

describe("help: the menus and the account header", () => {
  it("the dashboard's help menu and its sidebar have Help right after the docs, and the menu keeps Discord (the sample too)", async () => {
    const t = await account();
    const app = await createApp(t.env, t.cookie);
    for (const path of ["/dashboard/sample", `/account/apps/${app.id}`, "/account", "/account/billing", "/account/get-started", "/account/new"]) {
      const p = await t.get(path);
      expect(p.links(".sb-help .dd-m a").slice(0, 3), path).toEqual([["Docs", DOCS], ["Help", HELP_URL], ["Discord", DISCORD_URL]]);
      expect(p.links(".sb-foot nav a"), path).toEqual([["Documentation", DOCS], ["Help", HELP_URL]]);
    }
  });

  it("Vibe Coder, which hides that menu and the sidebar, has Help in the account menu, shown in that mode only", async () => {
    const t = await account();
    const p = await t.get("/account");
    const help = [...p.doc.querySelectorAll(".sb-right .dd:not(.sb-help) .dd-m a")].filter((a) => a.getAttribute("href") === HELP_URL);
    expect(help).toHaveLength(1);
    expect(help[0]!.hasAttribute("data-vibe")).toBe(true);
  });

  it("the plain account header: Apps, Docs, Help, then Sign out", () => {
    const view = { signedIn: { email: "ada@example.com", githubLogin: null }, code: null, typed: false, request: null, next: null, providers: { google: false, github: false } };
    const p = parse(devicePage("n", view as unknown as Parameters<typeof devicePage>[1]));
    expect(p.links("header.top nav a")).toEqual([["Apps", "/account"], ["Docs", DOCS], ["Help", HELP_URL]]);
    expect(p.words("header.top nav form")).toBe("Sign out");
  });
});

describe("help: one line where a person can get stuck", () => {
  const project = { name: "Shop", token: "gc_TestToken0123456789abc", created: "", lastEvent: null };

  it("an empty dashboard: once, in the wait card, and nowhere in the part shown when the app has data", () => {
    const p = parse(dashboardPage("n", project));
    expect(p.words("#wz-wait")).toContain(`Not connecting? ${LINE}`);
    // apart from the status line, which the page's scripts rewrite and a screen reader announces
    expect(p.words("#wz-wt")).not.toContain("Discord");
    expect(p.lines).toBe(1);
    expect(p.links("#content a").filter(([, href]) => href === DISCORD_URL || href === MAIL)).toEqual([]);
  });

  it("the same on a self-hosted collector's empty dashboard", () => {
    const p = parse(dashboardPage("n", project, { endpoint: "https://collector.example/v1/events" }));
    expect(p.words("#nodata")).toContain(`Not connecting? ${LINE}`);
    expect(p.lines).toBe(1);
  });

  it("Get started: with the wait for the first visit; before and after it, only the link to Discord it had", async () => {
    const t = await account();
    const foot = (p: ReturnType<typeof parse>) => p.links(".gs-help a").map(([text]) => text);
    const first = await t.get("/account/get-started");
    expect([first.lines, foot(first)]).toEqual([0, ["Setup guide", "Ask on Discord", "All apps"]]);
    const app = await createApp(t.env, t.cookie);
    const waiting = await t.get("/account/get-started");
    expect(waiting.words("#wz-wait")).toContain(`Not connecting? ${LINE}`);
    expect([waiting.lines, foot(waiting)]).toEqual([1, ["Setup guide", "All apps"]]);
    await sendBatch(t.env, app.token, detection());
    const done = await t.get("/account/get-started");
    expect(done.doc.querySelector("#wz-wait")).toBeNull();
    expect([done.lines, foot(done)]).toEqual([0, ["Setup guide", "Ask on Discord", "All apps"]]);
  });

  it("a private link's setup page", () => {
    const p = parse(setupPage("n", { token: project.token, secret: "a".repeat(32), lastEvent: null }));
    expect(p.words(".setup")).toContain(`Not connecting? ${LINE}`);
    expect(p.lines).toBe(1);
  });

  it("billing: under the plans, or beside Manage billing and Cancel plan for who pays, never twice", async () => {
    const free = await account();
    const f = await free.get("/account/billing");
    expect(f.words("#plans #billhelp")).toBe(`Billing problem? ${LINE}`);
    expect(f.lines).toBe(1);

    const paying = await account({ STRIPE_SECRET_KEY: "sk_live_fake", STRIPE_WEBHOOK_SECRET: "whsec_fake" });
    setPlan(paying.sql, paying.account.id, "team", { stripe_customer_id: "cus_ada0000001", subscription_id: "sub_ada0000001", subscription_status: "active", stripe_mode: "live" });
    const p = await paying.get("/account/billing");
    expect(p.doc.querySelector("#manage #cancelplan")).not.toBeNull();
    expect(p.words("#manage #billhelp")).toBe(`Billing problem? ${LINE}`);
    expect(p.lines).toBe(1);
  });

  it("no line on the other account pages", async () => {
    const t = await account();
    await createApp(t.env, t.cookie);
    for (const path of ["/account", "/account/new", "/account/report"]) expect((await t.get(path)).lines, path).toBe(0);
  });
});
