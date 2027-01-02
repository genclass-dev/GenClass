// What a made-up recording can cost. An app's key is public, so anyone can send one: a few KB that unpack to megabytes,
// a page built to make each click or each piece of CSS slow to read. None may hold up the job all apps share
// (storySweep), an answer of the dashboard, the tab that plays it (src/watch-ui.ts) or the preview of a clip
// (src/share-clip.ts). Before 2027-01-02 the inputs here took 1 to 30 s on a laptop, or never ended; they take
// milliseconds now (half a second the slowest), and SLOW leaves room for a busy CI machine.
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { handle, type Env } from "../src/collector.js";
import { createProject, resetTokenCache } from "../src/dashboard.js";
import { resetOwnerCache } from "../src/paid.js";
import { ClipBuilder, clipCss, type Clip, type ClipOptions } from "../src/share-clip.js";
import { MAX_LISTS, parseEvents, resetWatchCaches } from "../src/watch.js";
import { STORY_TRIES, storySweep } from "../src/watch-heat.js";
import { MAX_WORK, StoryBuilder } from "../src/watch-story.js";
import { advance, bucket, now, ORIGIN, resetClock } from "./account-helpers.js";
import { d1 } from "./d1.js";

const SLOW = 4000;
const M = 1024 * 1024;

beforeEach(() => {
  resetClock();
  resetTokenCache();
  resetOwnerCache();
  resetWatchCaches();
});

const timed = <T>(f: () => T): [T, number] => {
  const t = performance.now();
  const r = f();
  return [r, performance.now() - t];
};

function server() {
  const b = bucket();
  const order: string[] = [];
  let stop: string | null = null;
  const get = b.get.bind(b);
  const r2 = Object.assign(b, {
    async get(key: string) {
      order.push(key.split("/").find((x) => /^[0-9a-f]{16}$/.test(x))!);
      // a run Cloudflare stopped: it never comes back from this recording
      if (stop && key.includes(stop)) return new Promise<never>(() => undefined);
      return get(key);
    },
    async list(o: { prefix: string; startAfter?: string; limit?: number }) {
      const keys = [...b.objects.keys()].filter((k) => k.startsWith(o.prefix) && (!o.startAfter || k > o.startAfter)).sort();
      const lim = o.limit ?? 1000;
      return { objects: keys.slice(0, lim).map((key) => ({ key })), truncated: keys.length > lim };
    },
  });
  const sql = d1();
  const env = { BUCKET: r2, DB: sql.api } as unknown as Env;
  return {
    env,
    sql,
    sweep: () => storySweep(sql.api, r2 as never, now()),
    /** the recordings read since the last call, each once, in order */
    read: () => [...new Set(order.splice(0))],
    stopAt: (rec: string | null) => void (stop = rec),
    stories: () => sql.rows("SELECT rec FROM watch_stories ORDER BY rec").map((x) => (x as { rec: string }).rec),
    async send(token: string, rec: string, s: number, events: unknown[] | string, last = false): Promise<number> {
      const u = new URLSearchParams({ t: token, r: rec, s: String(s), z: "1", d: "1000", n: "1", c: "0", g: "1", dev: "desktop", w: "1280", h: "800", u: "/", ...(last ? { e: "1" } : {}) });
      const body = gzipSync(typeof events === "string" ? events : JSON.stringify(events));
      return (await handle(new Request(`${ORIGIN}/api/v1/watch?${u}`, { method: "POST", body, headers: { "content-type": "text/plain" } }), env, { now })).status;
    },
  };
}
const META = { w: 1280, h: 800, url: "https://shop.example/", route: "/" };
/** A page of `n` <b> in one <main>, ids from 10. */
const wide = (n: number): unknown[][] => [[1, 0, 1, "html", {}], [2, 1, 1, "body", {}], [3, 2, 1, "main", {}], ...Array.from({ length: n }, (_, i) => [10 + i, 3, 1, "b", {}])];
const start = (nodes: unknown[][]): unknown[] => ["S", 0, META, nodes, [0, 0]];
const visit = [start(wide(5)), ["C", 50, 1, 1, 12]];
const A = "00000000000000a0";
const A2 = "00000000000000a1";
const B = "00000000000000b0";

describe("the job all apps share (storySweep)", () => {
  it("clicks on one of 59,000 elements: the run takes milliseconds, and the next app's visit has its story", async () => {
    const s = server();
    const [shop, other] = [await createProject(s.sql.api, "Shop", now()), await createProject(s.sql.api, "Other", now())];
    await s.send(shop.token, B, 0, visit, true);
    advance(1000);
    await s.send(other.token, A, 0, [start(wide(59_000))]);
    await s.send(other.token, A, 1, Array.from({ length: 4999 }, (_, i) => ["C", i * 2000, 5, 5, 59_009 - (i % 50)]), true);
    const t = performance.now();
    expect(await s.sweep()).toBe(2);
    expect(performance.now() - t).toBeLessThan(SLOW);
    expect(s.stories()).toEqual([A, B]);
    // a story that is kept needs no count of its tries
    expect(s.sql.rows("SELECT account_id FROM suggest_usage")).toEqual([]);
  });
  it("a recording that got a run stopped comes last the next time, 6 times a day at most, and again the next day", async () => {
    const s = server();
    const p = await createProject(s.sql.api, "Shop", now());
    await s.send(p.token, B, 0, visit, true);
    advance(1000);
    await s.send(p.token, A, 0, visit, true);
    s.stopAt(A);
    const stopped = async () => {
      void s.sweep();
      await new Promise((r) => setTimeout(r, 30));
      return s.read();
    };
    // the newest first, which never ends; then the other one goes first
    expect(await stopped()).toEqual([A]);
    expect(await stopped()).toEqual([B, A]);
    expect(s.stories()).toEqual([B]);
    for (let i = 2; i < STORY_TRIES; i++) expect(await stopped()).toEqual([A]);
    expect(await stopped()).toEqual([]);
    advance(86_400_000);
    s.stopAt(null);
    expect(await s.sweep()).toBe(1);
    expect(s.stories()).toEqual([A, B]);
  });
  it("one app's heavy recordings wait until the other apps had their turn", async () => {
    const s = server();
    const [shop, other] = [await createProject(s.sql.api, "Shop", now()), await createProject(s.sql.api, "Other", now())];
    await s.send(shop.token, B, 0, visit, true);
    const heavy = `[["S",0,{},[],[0,0],[${"[],".repeat(MAX_LISTS - 20)}0]]]`;
    for (const rec of [A, A2]) {
      advance(1000);
      for (let i = 0; i < 9; i++) expect(await s.send(other.token, rec, i, heavy, i === 8)).toBe(202);
    }
    await s.sweep();
    expect(s.read()).toEqual([A2, B, A]);
  });
  it("a chunk of more lists than any page has is refused before it is read", async () => {
    const s = server();
    const p = await createProject(s.sql.api, "Shop", now());
    const lists = (n: number) => `[["S",0,{},[${"[],".repeat(n)}0]]]`;
    expect(await s.send(p.token, A, 0, lists(2_700_000), true)).toBe(400);
    expect(parseEvents(lists(MAX_LISTS))).toBeNull();
    expect(parseEvents(lists(MAX_LISTS - 10))).toHaveLength(1);
  });
});

describe("a story (StoryBuilder)", () => {
  const story = (chunks: unknown[][][]) => {
    const b = new StoryBuilder();
    chunks.forEach((c, i) => b.chunk(i, c));
    return { work: b.work, story: b.done(chunks.length) };
  };
  it("a click after every change, 200,000 inserts before the last of 59,000, clicks at one moment", () => {
    const ins = Array.from({ length: 200_000 }, (_, i) => ["+", 3, 59_009, [[100_000 + (i % 900), 3, 3, ""]]]);
    const both = Array.from({ length: 4998 }, (_, i) => (i % 2 ? ["C", i, 5, 5, 59_009] : ["M", i, [["+", 3, 10, [[200_000 + i, 3, 1, "b", {}]]]]]));
    const same = Array.from({ length: 20 }, (_, c) => Array.from({ length: 4999 }, (_, i) => ["C", 5000, c, 5, 10 + i]));
    for (const chunks of [[[start(wide(59_000)), ["M", 1, ins]]], [[start(wide(59_000)), ...both]], [[start(wide(59_000))], ...same]]) expect(timed(() => story(chunks as unknown[][][]))[1]).toBeLessThan(SLOW);
  });
  it("59,000 elements of as many tags, a click after every change: each step is charged what it costs", () => {
    const tags = wide(59_000).map((r) => (r[0]! as number) < 10 ? r : [r[0], 3, 1, `t${(r[0] as number).toString(36)}`, {}]);
    const both = Array.from({ length: 4990 }, (_, i) => (i % 2 ? ["C", i + 2, 5, 5, 10 + (i % 50)] : ["M", i + 2, [["+", 3, 10, [[200_000 + (i % 4), 3, 1, "b", {}]]]]]));
    const [r, ms] = timed(() => story([[start(tags), ...both]]));
    expect(r.work).toBeLessThan(MAX_WORK * 1.1);
    expect(r.story.cut).toBe(1);
    expect(ms).toBeLessThan(SLOW);
  });
  it("a text of lists in lists is none: reading it would copy what is inside once a list", () => {
    const nest = (v: unknown, n = 3000): unknown => (n ? [nest(v, n - 1), 1] : v);
    const long = "x".repeat(M);
    const nodes = [[1, 0, 1, "html", {}], [2, 1, 1, nest(long), {}], [3, 1, 3, nest(long)], [4, 1, 1, "button", {}], [5, 4, 3, "Pay"]];
    const ev = [start(nodes as unknown[][]), ["M", 1, [["t", 3, nest(long)], ["a", 4, "title", nest(long)], ["a", 4, nest(long), "x"]]], ["C", 50, 1, 1, 5]];
    const [r, ms] = timed(() => story([ev]));
    expect(ms).toBeLessThan(SLOW);
    expect(r.story.clicks[0]).toMatchObject({ g: "button", l: "Pay" });
    const b = new ClipBuilder(0, 5000, { words: "all", images: true });
    expect(timed(() => b.add(ev))[1]).toBeLessThan(SLOW);
    expect(JSON.stringify(b.clip())).not.toContain("xxx");
  });
  it("stops at MAX_WORK and says it was cut", () => {
    const deep = Array.from({ length: 50_000 }, (_, i) => [i + 1, i, i === 49_999 ? 3 : 1, i === 49_999 ? "x" : "b", {}]);
    const clicks = Array.from({ length: 300 }, (_, c) => Array.from({ length: 4999 }, (_, i) => ["C", c * 10_000_000 + i * 2000, 5, 5, 49_999]));
    const [r, ms] = timed(() => story([[start(deep)], ...clicks]));
    expect(ms).toBeLessThan(SLOW);
    expect(r.work).toBeLessThan(MAX_WORK * 1.5);
    expect(r.story.cut).toBe(1);
  });
});

/** CSS no site has: each text made one of the earlier patterns go back over it again and again, or an engine give up. */
const CSS = ["url(" + " ".repeat(M), "url(".repeat(M / 4), 'url("'.repeat(M / 8), "url('a\"".repeat(M / 8), "@import" + " ".repeat(M), "@import ".repeat(M / 8), "@import(".repeat(M / 8), '@import "'.repeat(M / 8), "/* ".repeat(M / 3), "/" + "*".repeat(8 * M), "\\".repeat(M), '"' + "\\a".repeat(4 * M), "url(" + "\\a".repeat(4 * M), 'content:"'.repeat(M / 8), 'content:"' + "\\a".repeat(4 * M), "content" + " ".repeat(M), 'url("\n'.repeat(M / 8), "image-set(".repeat(M / 10), "@import " + "a''".repeat(2 * M)];

describe("a clip (ClipBuilder, clipCss)", () => {
  const opts = (o: Partial<ClipOptions> = {}): ClipOptions => ({ words: "none", images: false, ...o });
  const clip = (ev: unknown[][]): { clip: Clip | null; big: boolean; ms: number } => {
    const b = new ClipBuilder(10, 5000, opts());
    const [c, ms] = timed(() => (b.add(ev), b.clip()));
    return { clip: c, big: b.tooBig, ms };
  };
  it("a page whose elements are in each other ends; its words are dots", () => {
    const r = clip([start([[1, 0, 1, "div", {}], [2, 1, 1, "div", {}]]), ["M", 1, [["+", 2, null, [[1, 2, 1, "div", {}]]], ["+", 1, null, [[9, 1, 3, "secret"]]]]], ["P", 20, 1, 1]]);
    expect(r.ms).toBeLessThan(SLOW);
    expect(JSON.stringify(r.clip)).not.toContain("secret");
  });
  it("a page put in itself ends", () => {
    for (const [id, recs] of [[1, [[1, 1, 1, "html", {}]]], [2, [[2, 2, 1, "div", {}], [3, 2, 1, "p", {}]]], [1, [[9, 1, 1, "p", {}], [1, 9, 1, "html", {}], [9, 1, 1, "p", {}]]]] as [number, unknown[][]][]) {
      const r = clip([start([[1, 0, 1, "html", {}], [2, 1, 1, "div", {}]]), ["M", 1, [["+", id, null, recs]]], ["P", 20, 1, 1], ["M", 30, [["+", id, null, recs]]], ["P", 40, 1, 1]]);
      expect(r.ms).toBeLessThan(SLOW);
      expect(JSON.stringify(r.clip).length).toBeLessThan(2000);
    }
  });
  it("200,000 changes before the last of 59,000 elements, or words 40,000 elements deep: too big, and said at once", () => {
    const changes = Array.from({ length: 200_000 }, (_, i) => ["+", 3, 59_009, [[200_000 + (i % 900), 3, 3, ""]]]);
    const deep = Array.from({ length: 40_000 }, (_, i) => [[i + 1, i, 1, "b", {}], [100_000 + i, i + 1, 3, "x"]]).flat();
    for (const ev of [[start(wide(59_000)), ["M", 1, changes], ["P", 20, 1, 1]], [start(deep), ["P", 20, 1, 1]]]) {
      const r = clip(ev as unknown[][]);
      expect(r).toMatchObject({ clip: null, big: true });
      expect(r.ms).toBeLessThan(SLOW);
    }
  });
  it("a page as big as real ones are is not too big", () => {
    const rows = Array.from({ length: 8000 }, (_, i) => [[10 + 2 * i, 3, 1, "p", {}], [11 + 2 * i, 10 + 2 * i, 3, "row"]]).flat();
    const r = clip([start([...wide(0), ...rows]), ["M", 1, Array.from({ length: 5000 }, (_, i) => ["+", 3, 10 + 2 * i, [[90_000 + i, 3, 3, "x"]]])], ["P", 20, 1, 1]]);
    expect(r.big).toBe(false);
    expect((r.clip!.ev[0]![3] as unknown[]).length).toBe(3 + 16_000 + 5000);
  });
  it("its CSS: no text is slow", () => {
    for (const t of CSS) for (const o of [opts(), opts({ images: true })]) expect(timed(() => clipCss(t, "https://shop.example/a.css", o))[1], t.slice(0, 12)).toBeLessThan(SLOW);
  });
  it("its CSS: an address in any form is out, or absolute; the rest stays as it was", () => {
    const css = `/* url(/note.png) */a{background:url(/u.png) , url( '/v.png' )}b{background:url("/w\\.png")}c::after{content:"url(/x.png)"}[accept="image/*"]{color:red}d{background:URL(/y.png)}e{background:url(data:image/gif;base64,R0)}`;
    expect(clipCss(css, "https://shop.example/a.css", opts())).toBe(` a{background:url("data:,") , url("data:," )}b{background:url("data:,")}c::after{content:"${"\u2022".repeat(5)}"}[accept="image/*"]{color:red}d{background:url("data:,")}e{background:url("data:image/gif;base64,R0")}`);
    const shown = clipCss(css, "https://shop.example/a.css", opts({ images: true, words: "all" }));
    for (const x of ["u.png", "v.png", "w.png", "y.png"]) expect(shown).toContain(`url("https://shop.example/${x}"`);
    // an @import goes up to its own `;`, and its rule's place stays
    expect(clipCss(`@import url("a;b.css") screen;@import '/c.css'; a{}@import "d.css"`, "https://shop.example/a.css", opts())).toBe("@media not all{}@media not all{} a{}@media not all{}");
    // a string CSS ends at a line's end hides nothing after it
    for (const end of ["\n", "\r", "\f"]) expect(clipCss(`a{x:"b${end}c:url(/u.png)}`, "https://shop.example/a.css", opts())).not.toContain("u.png");
  });
});

describe("the player (Mirror, in the dashboard's tab)", () => {
  /** The document the player fills from one page of `nodes`, and how long the tab was held at most. */
  async function play(nodes: unknown[][], done: (d: Document) => boolean, before: unknown[] = []): Promise<{ doc: Document; held: number; end: () => Promise<void> }> {
    const { Window } = await import("happy-dom");
    const ui = await import("../src/watch-ui.js");
    const win = new Window({ url: "https://genclass.dev/account/apps/0123456789abcdef#recordings", settings: { disableIframePageLoading: true, disableCSSFileLoading: true, disableJavaScriptFileLoading: true } } as never);
    const doc = win.document;
    doc.body.innerHTML = `<script type="application/json" id="project">{"name":"Shop","token":"gc_abcdefghijklmnopqrstuv","id":"0123456789abcdef","account":true}</script>` + ui.watchSections();
    const at = new Date().toISOString();
    const answer = { plan: { id: "team", name: "Solo Dev", live_watch: true, limit: 5000, used: 1, resets: "2027-02-01T00:00:00.000Z" }, upgrade: null, recordings: [{ rec: A, started: at, last_at: at, device: "desktop", w: 1280, h: 800, dur_ms: 1000, chunks: 1, bytes: 1, events: 1, clicks: 0, entry: "/", last_route: "/", routes: 1, ended: 1, flags: {} }], next: null };
    const chunks = { chunks: [{ s: 0, ev: [...before, ["S", 0, { ...META, url: "https://shop.example/p/page", dev: "desktop", load: 1 }, nodes, [0, 0]], ["P", 900, 1, 1]] }], next: null };
    const fetchStub = async (u: string) => new win.Response(JSON.stringify(String(u).includes(`/watch/${A}`) ? chunks : answer), { status: 200 });
    new Function("window", "document", "location", "fetch", "requestAnimationFrame", "WebSocket", ui.WATCH_JS)(win, doc, win.location, fetchStub, (f: (t: number) => void) => setTimeout(() => f(performance.now()), 16), undefined);
    await new Promise((r) => setTimeout(r, 60));
    (doc.querySelector("#rc-body tr.rc-r") as unknown as HTMLElement).click();
    await new Promise((r) => setTimeout(r, 30));
    const frame = doc.querySelector("#rc-stage iframe")!;
    const blank = doc.implementation.createHTMLDocument("") as unknown as Document;
    Object.defineProperty(frame, "contentDocument", { value: blank, configurable: true });
    let held = 0;
    let last = performance.now();
    const tick = setInterval(() => {
      held = Math.max(held, performance.now() - last);
      last = performance.now();
    }, 10);
    frame.dispatchEvent(new win.Event("load"));
    for (let i = 0; i < 100 && !done(blank); i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 30));
    clearInterval(tick);
    return { doc: blank, held, end: async () => (await win.happyDOM.abort(), win.close()) };
  }
  const head = (rest: unknown[][]): unknown[][] => [[1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}], ...rest, [99_999, 3, 1, "i", { id: "end" }]];
  const ended = (d: Document): boolean => !!d.querySelector("#end");

  it("its CSS: every address is resolved, whatever its form; what is none is left as it was", async () => {
    const cases: [string, string][] = [
      ["a{b:url( /x.png )}", "a{b:url( https://shop.example/x.png)}"],
      ["a{b:url('x.png'),url(\"../y.png\")}", "a{b:url('https://shop.example/p/x.png'),url(\"https://shop.example/y.png\")}"],
      ["@import '/a.css';@IMPORT \"b.css\" print;", "@import 'https://shop.example/a.css';@IMPORT \"https://shop.example/p/b.css\" print;"],
      ["a{b:url(data:image/svg+xml,%3Csvg%3E)}", "a{b:url(data:image/svg+xml,%3Csvg%3E)}"],
      ["a{b:url(\"data:image/svg+xml,<path fill='url(%23a)'/>\")}", "a{b:url(\"data:image/svg+xml,<path fill='url(%23a)'/>\")}"],
      ["/* url(/x.png) */a{c:'url(/y.png)'}", "/* url(/x.png) */a{c:'url(/y.png)'}"],
      ["a{b:url(/x\\(1\\).png)}", "a{b:url(https://shop.example/x\\28 1\\29 .png)}"],
      ["a{b:url(#f) url() url('')}", "a{b:url(#f) url() url('')}"],
      ["a{b:url(/x.png", "a{b:url(https://shop.example/x.png"],
    ];
    const p = await play(head(cases.flatMap(([css], i) => [[10 + 2 * i, 2, 1, "style", {}], [11 + 2 * i, 10 + 2 * i, 3, css]])), ended);
    const shown = [...p.doc.querySelectorAll("head style")].map((x) => x.textContent);
    // the player's own sheet comes before or after the page's
    const from = shown.indexOf(cases[0]![1]);
    expect(shown.slice(Math.max(0, from), Math.max(0, from) + cases.length)).toEqual(cases.map(([, want]) => want));
    await p.end();
  });
  it("its CSS: no text holds the tab, and one sheet linked 2,000 times is in the page 400 times at most", async () => {
    const p = await play(head(CSS.map((t, i) => [10 + i, 3, 1, "p", { style: t }])), ended);
    expect(ended(p.doc)).toBe(true);
    expect(p.held).toBeLessThan(2 * SLOW);
    await p.end();
    const sheet = "a{b:url(/x.png)}".padEnd(250_000, " ");
    const links = Array.from({ length: 2000 }, (_, i) => [10 + i, 2, 1, "link", { rel: "stylesheet", href: "/a.css", ...(i ? { ":cssref": "k" } : { ":css": sheet, ":csskey": "k" }) }]);
    const q = await play(head(links), ended);
    const texts = [...q.doc.querySelectorAll("style[data-gc-sheet]")].map((x) => x.textContent!);
    expect(texts).toHaveLength(2000);
    expect(texts[0]).toContain("url(https://shop.example/x.png)");
    expect(texts.filter(Boolean).length).toBeGreaterThan(300);
    expect(texts.filter(Boolean).length).toBeLessThanOrEqual(400);
    await q.end();
  });
  it("its CSS: a page built again and again, as seeking does, keeps its sheets", async () => {
    const sheet = "a{b:url(/x.png)}".padEnd(250_000, " ");
    const link = (i: number): unknown[] => [10, 2, 1, "link", { rel: "stylesheet", href: "/a.css", ...(i ? { ":cssref": "k" } : { ":css": sheet, ":csskey": "k" }) }];
    const before = Array.from({ length: 450 }, (_, i) => ["S", 0, { ...META, load: 1 }, [[1, 0, 1, "html", {}], [2, 1, 1, "head", {}], [3, 1, 1, "body", {}], link(i)], [0, 0]]);
    const p = await play(head([link(1)]), ended, before);
    expect(p.doc.querySelectorAll("style[data-gc-sheet]")).toHaveLength(1);
    expect(p.doc.querySelector("style[data-gc-sheet]")!.textContent).toContain("url(https://shop.example/x.png)");
    await p.end();
  });
});
