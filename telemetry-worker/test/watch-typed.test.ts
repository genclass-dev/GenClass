// What the dashboard makes of a recording whose recorder keeps typed text and secrets out (packages/runtime
// src/watch/index.ts): the player still plays the page from the cleaned addresses, and a story never names an editor
// by what was written in it, also not from a recorder up to 0.3.2, which sent that text readable.
import { describe, expect, it } from "vitest";
import { cleanCss, cleanLink, cleanPath, cleanSource, HIDDEN } from "../../packages/runtime/src/watch/index.js";
import { evidenceOf } from "../src/evidence.js";
import { insightDigest } from "../src/cluks-insights.js";
import { StoryBuilder, STORY_VERSION, storyText, tidyStory, type Story } from "../src/watch-story.js";

const TYPED = "my test came back positive, do not send";
const JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";

const storyOf = (events: unknown[][]): Story => {
  const b = new StoryBuilder();
  b.chunk(0, events);
  return b.done(1);
};
const page = (nodes: unknown[][]): unknown[] => ["S", 0, { w: 1280, h: 800, url: "https://chat.example/", route: "/", dev: "desktop", load: 1 }, [[1, 0, 1, "html", {}], [2, 1, 1, "body", {}], ...nodes], [0, 0]];

describe("a story and what was typed in an editor (LIVE-WATCH.md section 11)", () => {
  it("an editor is named by its own label, never by its text; nor is the box around it", () => {
    const s = storyOf([
      page([
        [3, 2, 1, "section", { class: "composer" }],
        [4, 3, 1, "div", { contenteditable: "true", "aria-label": "Message" }],
        [5, 4, 1, "p", {}],
        [6, 5, 3, TYPED],
        [7, 3, 1, "button", { type: "button" }],
        [8, 7, 3, "Send"],
        [9, 2, 1, "div", { role: "textbox" }],
        [10, 9, 3, TYPED],
        // a mention chip in the editor: contenteditable=false inside it
        [11, 5, 1, "span", { contenteditable: "false" }],
        [12, 11, 3, "@karan"],
        // turned on later
        [13, 2, 1, "h2", {}],
        [14, 13, 3, "Untitled"],
      ]),
      ["C", 1000, 5, 5, 6],
      ["C", 4000, 5, 5, 3],
      ["C", 7000, 5, 5, 10],
      ["C", 10_000, 5, 5, 12],
      ["C", 13_000, 5, 5, 7],
      ["M", 13_100, [["a", 13, "contenteditable", ""], ["t", 14, TYPED]]],
      ["C", 16_000, 5, 5, 14],
      ["X", 20_000],
    ]);
    expect(s.clicks.map((c) => c.l ?? "")).toEqual(["Message", "Send", "", "Message", "Send", ""]);
    expect(JSON.stringify(s)).not.toMatch(/positive|karan/);
  });

  it("a story kept before that rule (version 2) is read without words that may be an editor's, until it is made again", () => {
    // as version 2 kept a click in an editor with no label, one on the box around it, and one on a button
    const q = `\u201c${TYPED}\u201d`;
    const at = { p: 0, x: 1, y: 1, w: 1280 };
    const old = {
      v: 2, chunks: 1, ms: 20_000,
      pages: [{ i: 0, t: 0, ms: 20_000, c: 0, sc: 0, route: "/", load: 1, dev: "desktop", w: 1280, h: 800, clicks: 4, rage: 1, dead: 2, errors: 0, findings: 0, depth: 800 }],
      steps: [
        { t: 0, k: "open", s: "Opened /" },
        { t: 1000, k: "click", s: `Clicked ${q} (div), and nothing on the page changed, 2 times` },
        { t: 2000, k: "click", s: `Clicked ${q} (section)` },
        { t: 3000, k: "rage", s: `Rage click on ${q}: three or more quick clicks in one place` },
        { t: 4000, k: "type", s: `Typed in ${q}` },
        { t: 5000, k: "click", s: "Clicked \u201cSend\u201d (button), and nothing on the page changed" },
        { t: 6000, k: "pick", s: "Ticked \u201cRemember me\u201d" },
      ],
      clicks: [{ ...at, t: 1000, k: "div", g: "div", l: TYPED, d: 1 }, { ...at, t: 2000, k: "section", g: "section", l: TYPED }, { ...at, t: 3000, k: "div", g: "div", l: TYPED, r: 1 }, { ...at, t: 5000, k: "button", g: "button", l: "Send", d: 1 }],
      problems: [{ t: 3000, p: 0, r: "/", k: "rage", s: TYPED, n: 1 }],
    };
    const s = tidyStory(old as unknown as Story);
    expect(s.steps.map((x) => x.s)).toEqual([
      "Opened /",
      "Clicked a div element, and nothing on the page changed, 2 times",
      "Clicked a section element",
      "Rage click: three or more quick clicks in one place",
      "Typed in a field",
      "Clicked \u201cSend\u201d (button), and nothing on the page changed",
      "Ticked \u201cRemember me\u201d",
    ]);
    // every reader of kept stories: a visit's text, the evidence, what Cluks is given
    const rows = Array.from({ length: 6 }, (_, i) => ({ rec: `a${i}`, started: "2026-12-10T10:00:00.000Z", device: "desktop", country: "CA", dur_ms: 20_000, pages: 1, clicks: 4, story: JSON.stringify(old) }));
    const said = JSON.stringify([s, storyText(s), evidenceOf(rows), insightDigest(rows)]);
    expect(said).not.toContain("positive");
    expect(said).toContain("Send");
    // one of this version keeps its words: its builder left an editor's out
    expect(STORY_VERSION).toBeGreaterThan(2);
    expect(tidyStory({ ...old, v: STORY_VERSION } as unknown as Story).clicks[1]!.l).toBe(TYPED);
  });

  it("text that is only dots names nothing", () => {
    const s = storyOf([page([[3, 2, 1, "p", {}], [4, 3, 3, "\u2022\u2022\u2022\u2022 \u2022\u2022"], [5, 2, 1, "p", {}], [6, 5, 3, "Order \u2022\u2022\u2022"]]), ["C", 1000, 5, 5, 4], ["C", 4000, 5, 5, 6], ["X", 9000]]);
    expect(s.clicks.map((c) => c.l ?? "")).toEqual(["", "Order \u2022\u2022\u2022"]);
  });

  it("a link whose address is only a scheme or # still is a link: a click on it is not a click with no response", () => {
    const s = storyOf([page([[3, 2, 1, "a", { href: cleanLink("mailto:ada@example.com") }], [4, 3, 3, "Write"], [5, 2, 1, "a", { href: cleanLink("?token=abc") }], [6, 5, 3, "Next"]]), ["C", 1000, 5, 5, 4], ["C", 4000, 5, 5, 6], ["X", 9000]]);
    expect(s.clicks.map((c) => [c.l, c.d ?? 0])).toEqual([["Write", 0], ["Next", 0]]);
  });
});

describe("the player plays a page from its cleaned addresses (LIVE-WATCH.md section 5)", () => {
  it("images, their sets, backgrounds, icons and sheets load from where they did; a link says only where it leads", async () => {
    const { Window } = await import("happy-dom");
    const mod = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + mod.watchSections();
    const rec = "0123456789abcdef";
    const meta = { url: "https://shop.example" + cleanPath(`/reset/${JWT}/step`), w: 1280, h: 800, route: "/reset/:id/step", dev: "desktop", load: 1 };
    const next = "/_next/image?url=%2Fimg%2Fhero.jpg&w=640&q=75";
    const nodes = [
      [1, 0, 1, "html", {}],
      [2, 1, 1, "head", {}],
      [3, 2, 1, "style", {}],
      [4, 3, 3, cleanCss(`.a{background:url("/bg.png?w=100&token=abc")}`)],
      [5, 1, 1, "body", {}],
      [6, 5, 1, "img", { id: "next", src: cleanSource(next), srcset: `${cleanSource(next)} 1x, ${cleanSource(next.replace("640", "1200"))} 2x` }],
      [7, 5, 1, "img", { id: "signed", src: cleanSource(`https://bucket.s3.amazonaws.com/a.png?X-Amz-Signature=abc&X-Amz-Credential=AKIA&w=10`) }],
      [8, 5, 2, "svg", {}],
      [9, 8, 2, "use", { href: cleanSource("/icons.svg?v=3#cart") }],
      [10, 5, 1, "a", { id: "in", href: cleanLink("/account?token=abc#x") }],
      [11, 5, 1, "a", { id: "mail", href: cleanLink("mailto:ada@example.com?subject=Hi") }],
      [12, 5, 1, "a", { id: "none", href: cleanLink("?token=abc") }],
      [13, 5, 1, "img", { id: "rel", src: cleanSource("../logo.png") }],
    ];
    const at = new Date().toISOString();
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2026-12-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec, started: at, last_at: at, device: "desktop", country: "CA", city: "Toronto", entry: "/", dur_ms: 3000, pages: 1, clicks: 0, flags: 0, chunks: 1, ended: 1 }], live: [], runtime: "0.3.0" };
    const chunks = { chunks: [{ s: 0, ev: [["S", 0, meta, nodes, [0, 0]]] }], next: null };
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${rec}`) ? chunks : answer), { status: 200 });
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", mod.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    (doc.querySelector("#rc-body tr.rc-r") as any).click();
    await new Promise((r) => setTimeout(r, 30));
    const frame = doc.querySelector("#rc-stage iframe") as any;
    const blank = win.document.implementation.createHTMLDocument("");
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 50 && !blank.getElementById("rel"); i++) await new Promise((r) => setTimeout(r, 20));
    const attr = (id: string, a: string) => blank.getElementById(id)!.getAttribute(a);
    expect(attr("next", "src")).toBe(`https://shop.example${next}`);
    expect(attr("next", "srcset")).toBe(`https://shop.example${next} 1x, https://shop.example${next.replace("640", "1200")} 2x`);
    expect(attr("signed", "src")).toBe("https://bucket.s3.amazonaws.com/a.png?w=10");
    expect(blank.querySelector("use")!.getAttribute("href")).toBe("https://shop.example/icons.svg?v=3#cart");
    expect(blank.querySelector("head style")!.textContent).toBe(`.a{background:url("https://shop.example/bg.png?w=100")}`);
    expect(attr("in", "href")).toBe("https://shop.example/account");
    expect(attr("mail", "href")).toBe("mailto:");
    expect(attr("none", "href")).toBe("#");
    // the token's place in the path is kept, so an address relative to the page still resolves
    expect(meta.url).toBe(`https://shop.example/reset/${HIDDEN}/step`);
    expect(attr("rel", "src")).toBe("https://shop.example/reset/logo.png");
    await win.happyDOM.abort();
    win.close();
  });
});
