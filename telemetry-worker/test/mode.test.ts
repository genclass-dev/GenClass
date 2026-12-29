// Dev and Vibe Coder on the pages this worker serves (src/mode.ts, src/vibe-ui.ts, src/glass.ts): Dev and dark are the
// defaults, ?mode= sets the mode and keeps it, every page but an app's dashboard has the switch and something to show in
// both modes, and an app's dashboard has one look, whatever was picked elsewhere.
import { readdirSync, readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { MODE_CSS, MODE_HEAD_JS, MODE_JS } from "../src/mode.js";
import { resetOwnerCache } from "../src/paid.js";
import { THEME_HEAD_JS } from "../src/studio.js";
import { VIBE_CSS } from "../src/vibe-ui.js";
import { call, createApp, resetClock, sendBatch, setup, signedIn } from "./account-helpers.js";

beforeEach(() => { resetClock(); resetTokenCache(); resetOwnerCache(); });

/** What the head's two scripts leave on <html>, for an address and what this browser saved. */
function head(search: string, saved: Record<string, string> = {}) {
  const win = new Window({ url: `https://genclass.dev/account${search}` });
  for (const [k, v] of Object.entries(saved)) win.localStorage.setItem(k, v);
  new Function("window", "document", "location", "localStorage", "URLSearchParams", "matchMedia", THEME_HEAD_JS + MODE_HEAD_JS)(win, win.document, win.location, win.localStorage, URLSearchParams, () => ({ matches: false, addEventListener() {} }));
  const d = win.document.documentElement;
  const out = { mode: d.getAttribute("data-mode"), theme: d.getAttribute("data-theme"), kept: win.localStorage.getItem("gc-mode") };
  void win.happyDOM.close();
  return out;
}

describe("Dev and Vibe Coder: the mode", () => {
  it("Dev and dark when nothing was picked, whatever the system asks for; a saved light stays; Vibe Coder is light", () => {
    expect(head("")).toEqual({ mode: "dev", theme: "dark", kept: null });
    expect(head("", { "gc-theme": "light" })).toMatchObject({ mode: "dev", theme: "light" });
    expect(head("", { "gc-mode": "vibe", "gc-theme": "dark" })).toMatchObject({ mode: "vibe", theme: "light" });
  });

  it("?mode=vibe and ?mode=dev set it and keep it; another value changes nothing", () => {
    expect(head("?mode=vibe")).toMatchObject({ mode: "vibe", kept: "vibe" });
    expect(head("?mode=dev", { "gc-mode": "vibe" })).toMatchObject({ mode: "dev", kept: "dev" });
    expect(head("?mode=other")).toMatchObject({ mode: "dev", kept: null });
  });

  it("the switch sets the mode, keeps it, gives Dev its own light or dark back and says so to the page", () => {
    const win = new Window({ url: "https://genclass.dev/account" }), doc = win.document;
    doc.documentElement.setAttribute("data-mode", "dev"); doc.documentElement.setAttribute("data-theme", "dark");
    doc.body.innerHTML = '<button data-mode-set="dev" aria-pressed="true"></button><button data-mode-set="vibe" aria-pressed="false"></button>';
    const said: string[] = []; doc.addEventListener("gc-mode", (e) => said.push(String((e as unknown as CustomEvent).detail)));
    new Function("window", "document", "localStorage", "CustomEvent", MODE_JS)(win, doc, win.localStorage, win.CustomEvent);
    const [dev, vibe] = [...doc.querySelectorAll("button")];
    vibe!.click();
    expect([doc.documentElement.getAttribute("data-mode"), doc.documentElement.getAttribute("data-theme"), win.localStorage.getItem("gc-mode"), vibe!.getAttribute("aria-pressed")]).toEqual(["vibe", "light", "vibe", "true"]);
    dev!.click();
    expect([doc.documentElement.getAttribute("data-mode"), doc.documentElement.getAttribute("data-theme"), win.localStorage.getItem("gc-mode")]).toEqual(["dev", "dark", "dev"]);
    expect(said).toEqual(["vibe", "dev"]);
    void win.happyDOM.close();
  });
});

/** Whether an element shows in a mode, by the markers alone; `view` is the page's own view where it hides the others. */
const shows = (e: any, mode: "dev" | "vibe"): boolean => {
  for (let x = e; x && x.getAttribute; x = x.parentElement) {
    if (x.hasAttribute(mode === "vibe" ? "data-dev" : "data-vibe")) return false;
    if (/(^|\s)hidden(\s|$)/.test(x.getAttribute("class") ?? "")) return false;
  }
  return true;
};

describe("Dev and Vibe Coder: what the mode may hide", () => {
  it("nothing carries data-dev or data-vibe as a value of its own: Live Watch's screens had data-dev=desktop, and Vibe Coder hid every one (2026-12-22 to 23)", () => {
    const dir = new URL("../src/", import.meta.url);
    const bad: string[] = [];
    for (const f of readdirSync(dir, { recursive: true }) as string[]) {
      if (!f.endsWith(".ts")) continue;
      for (const [i, l] of readFileSync(new URL(f, dir), "utf8").split("\n").entries())
        if (/setAttribute\(["']data-(?:dev|vibe)["'],\s*(?!["']{2})|dataset\.(?:dev|vibe)\s*=|\[data-(?:dev|vibe)=|\bdata-(?:dev|vibe)=/.test(l)) bad.push(`${f}:${i + 1}`);
    }
    expect(bad).toEqual([]);
  });
});

describe("Dev and Vibe Coder: every page", () => {
  it("has the switch, a heading in both modes, and the way back to everything where Vibe Coder shows less", async () => {
    const { env } = setup();
    const { cookie } = await signedIn(env);
    const shop = await createApp(env, cookie, "Shop");
    await sendBatch(env, shop.token, [{ t: "session", host: "shop.example", route: "/" }]);
    const pages: [string, boolean][] = [["/account", true], ["/account/new", true], ["/account/get-started", true], ["/account/billing", true], ["/account/report", true],
      ["/login", false], ["/signup", false], ["/login/forgot", false], ["/start", false], ["/start/open-source", false], ["/cyber-safe", false]];
    for (const [path, signed] of pages) {
      const r = await call(env, "GET", path, signed ? { cookie } : { origin: null });
      expect(r.status, path).toBe(200);
      const html = await r.text();
      const win = new Window({ url: "https://genclass.dev" + path }), doc = win.document;
      doc.body.innerHTML = html.slice(html.indexOf(">", html.indexOf("<body")) + 1, html.lastIndexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "");
      expect(html, path).toContain(MODE_HEAD_JS);
      expect(html.indexOf(MODE_HEAD_JS), path).toBeLessThan(html.indexOf("<style"));
      expect(doc.querySelectorAll(".mode-t").length, path).toBeGreaterThanOrEqual(1);
      for (const mode of ["dev", "vibe"] as const) expect([...doc.querySelectorAll("h1")].some((h) => shows(h, mode)), `${path} in ${mode}`).toBe(true);
      void win.happyDOM.close();
    }
  });

  it("a view of a page that hides whole views in Vibe Coder is either simple itself or marked to stay", async () => {
    const { env } = setup();
    const { cookie } = await signedIn(env);
    await createApp(env, cookie, "Shop");
    for (const path of ["/account"]) {
      const html = await (await call(env, "GET", path, { cookie })).text();
      const views = new Map<string, boolean>();
      for (const m of html.matchAll(/<[a-z]+ [^>]*data-v="([^"]+)"[^>]*>/g)) for (const v of m[1]!.split(" ")) views.set(v, (views.get(v) ?? false) || /data-vibe|data-both/.test(m[0]));
      expect(views.size, path).toBeGreaterThan(1);
      expect([...views].filter(([, ok]) => !ok).map(([v]) => v), path).toEqual([]);
    }
  });

  it("an app's dashboard has one look: no switch, no simple view, and no notice of a Vibe Coder picked elsewhere", async () => {
    const { env } = setup();
    const { cookie } = await signedIn(env);
    const shop = await createApp(env, cookie, "Shop");
    await sendBatch(env, shop.token, [{ t: "session", host: "shop.example", route: "/" }]);
    for (const path of [`/account/apps/${shop.id}`, `/account/apps/${shop.id}?mode=vibe`, "/dashboard/sample", "/dashboard/sample?mode=vibe"]) {
      const r = await call(env, "GET", path, path.startsWith("/account") ? { cookie } : { origin: null });
      expect(r.status, path).toBe(200);
      const html = await r.text();
      const win = new Window({ url: "https://genclass.dev" + path }), doc = win.document;
      doc.body.innerHTML = html.slice(html.indexOf(">", html.indexOf("<body")) + 1, html.lastIndexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "");
      expect(doc.querySelectorAll('.mode-t, .vb-nav, .vb-foot, [id^="vb-"], [data-mode-set]').length, path).toBe(0);
      expect(doc.body.textContent, path).not.toContain("Vibe Coder");
      expect(html, path).not.toContain(MODE_HEAD_JS);
      expect(html, path).not.toContain(MODE_JS);
      // what the head leaves on the page when Vibe Coder was picked on the site: no mode, and the reader's own light or dark
      const headJs = /<head>[\s\S]*?<script nonce="[^"]*">([\s\S]*?)<\/script>/.exec(html)![1]!;
      win.localStorage.setItem("gc-mode", "vibe");
      win.localStorage.setItem("gc-theme", "dark");
      new Function("window", "document", "location", "localStorage", "URLSearchParams", "matchMedia", headJs)(win, doc, win.location, win.localStorage, URLSearchParams, () => ({ matches: false, addEventListener() {} }));
      expect([doc.documentElement.getAttribute("data-mode"), doc.documentElement.getAttribute("data-theme")], path).toEqual([null, "dark"]);
      void win.happyDOM.close();
    }
  });

  it("the Shopify app's pages, which Shopify reviews as they are, have no switch", async () => {
    const src = (await import("node:fs")).readFileSync(new URL("../src/shopify/pages.ts", import.meta.url), "utf8");
    expect(src.match(/bare: true/g)!.length).toBe(src.match(/bare: true, mode: false/g)!.length);
  });

  it("every rule of the simple look is behind the mode or a class only the simple markup has: Dev keeps its look", () => {
    for (const css of [MODE_CSS, VIBE_CSS]) {
      const rules = css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/@media[^{]*\{/g, "").split("}").map((r) => r.split("{")[0]!.trim()).filter(Boolean);
      const loose = rules.filter((r) => !/data-mode|data-vibe|\.vb-|\.mode-t|html:not\(\.js\)/.test(r));
      expect(loose).toEqual([]);
    }
  });
});
