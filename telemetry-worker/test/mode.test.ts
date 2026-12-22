// Dev and Vibe Coder on every page this worker serves (src/mode.ts, src/plain.ts, src/vibe-ui.ts, src/glass.ts): Dev and
// dark are the defaults, ?mode= sets the mode and keeps it, every page has the switch once and something to show in
// both modes, the simple dashboard says the same facts, and every kind of problem has plain words.
import { Window } from "happy-dom";
import { beforeEach, describe, expect, it } from "vitest";
import { resetTokenCache } from "../src/dashboard.js";
import { MODE_CSS, MODE_HEAD_JS, MODE_JS } from "../src/mode.js";
import { resetOwnerCache } from "../src/paid.js";
import { OTHER, PLAIN, plainOf } from "../src/plain.js";
import { CHECK_KINDS, KINDS } from "../src/report.js";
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

describe("Dev and Vibe Coder: every page", () => {
  it("has the switch, a heading in both modes, and the way back to everything where Vibe Coder shows less", async () => {
    const { env } = setup();
    const { cookie } = await signedIn(env);
    const shop = await createApp(env, cookie, "Shop");
    await sendBatch(env, shop.token, [{ t: "session", host: "shop.example", route: "/" }]);
    const pages: [string, boolean][] = [["/account", true], ["/account/new", true], ["/account/get-started", true], ["/account/billing", true], ["/account/report", true], [`/account/apps/${shop.id}`, true],
      ["/login", false], ["/signup", false], ["/login/forgot", false], ["/start", false], ["/start/open-source", false], ["/cyber-safe", false], ["/dashboard/sample", false]];
    for (const [path, signed] of pages) {
      const r = await call(env, "GET", path, signed ? { cookie } : { origin: null });
      expect(r.status, path).toBe(200);
      const html = await r.text();
      const win = new Window({ url: "https://genclass.dev" + path }), doc = win.document;
      doc.body.innerHTML = html.slice(html.indexOf(">", html.indexOf("<body")) + 1, html.lastIndexOf("</body>")).replace(/<script[\s\S]*?<\/script>/g, "");
      expect(html, path).toContain(MODE_HEAD_JS);
      expect(html.indexOf(MODE_HEAD_JS), path).toBeLessThan(html.indexOf("<style"));
      expect(doc.querySelectorAll(".mode-t").length, path).toBeGreaterThanOrEqual(1);
      for (const mode of ["dev", "vibe"] as const) expect([...doc.querySelectorAll("h1,.vb-wait")].some((h) => shows(h, mode)), `${path} in ${mode}`).toBe(true);
      void win.happyDOM.close();
    }
  });

  it("a view of a page that hides whole views in Vibe Coder is either simple itself or marked to stay", async () => {
    const { env } = setup();
    const { cookie } = await signedIn(env);
    const shop = await createApp(env, cookie, "Shop");
    for (const path of ["/account", `/account/apps/${shop.id}`]) {
      const html = await (await call(env, "GET", path, { cookie })).text();
      const views = new Map<string, boolean>();
      for (const m of html.matchAll(/<[a-z]+ [^>]*data-v="([^"]+)"[^>]*>/g)) for (const v of m[1]!.split(" ")) views.set(v, (views.get(v) ?? false) || /data-vibe|data-both/.test(m[0]));
      expect(views.size, path).toBeGreaterThan(1);
      expect([...views].filter(([, ok]) => !ok).map(([v]) => v), path).toEqual([]);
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

describe("plain words for every kind of problem", () => {
  it("each kind has a title of eight words or fewer, one sentence and no jargon; an unknown kind has the general one", () => {
    for (const k of [...Object.keys(KINDS), ...Object.keys(CHECK_KINDS)]) expect(PLAIN[k], k).toBeDefined();
    for (const [k, [title, line]] of [...Object.entries(PLAIN), ["other", OTHER] as const]) {
      expect(title.split(" ").length, `${k}: ${title}`).toBeLessThanOrEqual(8);
      expect(title.endsWith("."), k).toBe(true);
      expect(line.endsWith("."), k).toBe(true);
      expect(`${title} ${line}`, k).not.toMatch(/\u2014|race condition|payload|endpoint|request|response|runtime|viewport|render|DOM|CSS|HTTP|API|stale|latency/i);
    }
    expect(plainOf("some-new-kind")).toBe(OTHER);
    expect(plainOf("constructor")).toBe(OTHER);
  });
});
