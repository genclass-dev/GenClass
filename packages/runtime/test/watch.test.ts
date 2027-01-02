// @vitest-environment happy-dom
// Live Watch and recordings (InitOptions.watch, docs/runtime/LIVE-WATCH.md, TELEMETRY.md "Live Watch"): off by default,
// only with telemetry and a token, asks the collector first; a copy of the page, then its changes, the pointer, clicks,
// typing as dots; never scripts, handlers, secrets, hidden inputs; nothing reaches the event log or the situation.

import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { fromPairs } from "../src/cdn/config.js";
import { watchRegistry } from "../src/watch/start.js";
import { COPY_AFTER, COPY_EVERY_MS, deviceOf, dots, elementName, isAutomation, MAX_SHEET, sheetKey, watchEndpoint, maskTextValue, maskTyped, MASK, STORE_KEY, WATCH_NOTICE, type WatchEvent } from "../src/watch/index.js";
import type { TelemetryTransport } from "../src/types.js";
import { FakeClock, ScriptedDecider } from "./helpers.js";

const TOKEN = "gc_abcdefghijklmnopqrstuv";
const OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false };

const w = window as unknown as { crypto?: { getRandomValues?: unknown }; requestIdleCallback?: unknown };
if (typeof w.crypto?.getRandomValues !== "function") Object.defineProperty(window, "crypto", { value: globalThis.crypto, configurable: true });
// idle slices run on the fake clock's timers in these tests
Object.defineProperty(window, "requestIdleCallback", { value: undefined, configurable: true, writable: true });

interface Sent {
  url: URL;
  events: WatchEvent[];
}
function collector(o: { ok?: unknown; reply?: unknown } = {}) {
  const sent: Sent[] = [];
  const asked: string[] = [];
  const fetch = vi.fn(async (u: string, init?: RequestInit) => {
    const url = new URL(u);
    if (url.pathname.endsWith("/ok")) {
      asked.push(u);
      return new Response(JSON.stringify(o.ok ?? { rec: true, live: false }), { status: 200 });
    }
    const b = init?.body;
    const text = typeof b === "string" ? b : gunzipSync(Buffer.from(b as Uint8Array)).toString("utf8");
    sent.push({ url, events: JSON.parse(text) as WatchEvent[] });
    return new Response(JSON.stringify(o.reply ?? { ok: true, live: false }), { status: 202 });
  });
  const beacon = vi.fn((u: string, body?: BodyInit | null) => {
    sent.push({ url: new URL(u), events: JSON.parse(String(body)) as WatchEvent[] });
    return true;
  });
  return { sent, asked, senders: { fetch: fetch as unknown as typeof globalThis.fetch, beacon }, fetch };
}
const quiet: TelemetryTransport = { send: () => Promise.resolve() };

let rt: RuntimeImpl | null = null;
async function wrun(o: { watch?: unknown; token?: string | null; telemetry?: false; ok?: unknown; reply?: unknown } = {}) {
  const clock = new FakeClock();
  const c = collector({ ok: o.ok, reply: o.reply });
  watchRegistry.senders = c.senders;
  rt = createRuntime({
    clock,
    global: window,
    decider: new ScriptedDecider(),
    report: "silent",
    observe: { ...OFF },
    telemetry: o.telemetry === false ? false : { transport: quiet },
    ...(o.token === null ? {} : { token: o.token ?? TOKEN }),
    ...("watch" in o ? { watch: o.watch as boolean } : { watch: true }),
  }) as RuntimeImpl;
  return { clock, rt, ...c };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
/** Let the chunk load, the /ok answer arrive, the copy run in slices and the first chunk go. */
async function started(a: { clock: FakeClock; sent: Sent[] }) {
  for (let i = 0; i < 40 && !a.sent.length; i++) {
    await settle();
    await a.clock.advance(20);
  }
  expect(a.sent.length).toBeGreaterThan(0);
}
const all = (sent: Sent[]) => sent.flatMap((s) => s.events);
/** Advance until a sent chunk holds an event of `kind` (the chunk is gzipped asynchronously; a loaded machine is late). */
async function sentKind(a: { clock: FakeClock; sent: Sent[] }, kind: string) {
  for (let i = 0; i < 40 && !all(a.sent).some((e) => e[0] === kind); i++) {
    await settle();
    await a.clock.advance(10_000);
  }
}
const snap = (sent: Sent[]) => all(sent).find((e) => e[0] === "S") as [string, number, Record<string, unknown>, unknown[][], number[]];
const byTag = (nodes: unknown[][], tag: string) => nodes.filter((n) => n[2] !== 3 && n[3] === tag);

// happy-dom says it is automated (navigator.webdriver true); a visitor's browser does not, and the recorder skips
// automated browsers (isAutomation), so every test but the one about that runs as a visitor's browser
beforeEach(() => {
  Object.defineProperty(window.navigator, "webdriver", { value: false, configurable: true });
});
afterEach(() => {
  rt?.destroy();
  rt = null;
  watchRegistry.senders = undefined;
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  window.sessionStorage.clear();
});

describe("Live Watch: when it records (LIVE-WATCH.md section 2)", () => {
  it("records no crawler or automated browser, so they use none of the plan's recordings; automation: true records them", async () => {
    Object.defineProperty(window.navigator, "webdriver", { value: true, configurable: true });
    {
      const a = await wrun();
      for (let i = 0; i < 10; i++) {
        await settle();
        await a.clock.advance(20);
      }
      expect(a.asked).toEqual([]);
      expect(a.sent).toEqual([]);
      expect(a.rt.watch?.reason).toBe("automation");
      a.rt.destroy();
      rt = null;
      const b = await wrun({ watch: { automation: true } });
      await started(b);
    }
  });

  it("knows a crawler's user agent, and a phone named CUBOT is not one", () => {
    const ua = (userAgent: string, webdriver?: boolean) => isAutomation({ userAgent, webdriver });
    expect(ua("Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)")).toBe(true);
    expect(ua("Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm) Chrome/116.0.0.0 Safari/537.36")).toBe(true);
    expect(ua("Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)")).toBe(true);
    expect(ua("DuckDuckBot-Https/1.1; (+https://duckduckgo.com/duckduckbot)")).toBe(true);
    expect(ua("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36")).toBe(true);
    expect(ua("Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Chrome-Lighthouse")).toBe(true);
    expect(ua("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36", true)).toBe(true);
    expect(ua("Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")).toBe(false);
    expect(ua("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe(false);
    expect(isAutomation(undefined)).toBe(false);
  });

  it("is off by default: no chunk loads, nothing is asked or sent", async () => {
    const a = await wrun({ watch: undefined });
    await settle();
    expect(a.rt.watch?.enabled).toBe(false);
    expect(a.rt.watch?.reason).toBe("option");
    expect(a.fetch).not.toHaveBeenCalled();
  });

  it("needs telemetry and the app's token", async () => {
    const off = await wrun({ telemetry: false });
    expect(off.rt.watch).toMatchObject({ enabled: false, reason: "telemetry-off" });
    off.rt.destroy();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const none = await wrun({ token: null });
    expect(none.rt.watch).toMatchObject({ enabled: false, reason: "no-token" });
    expect(warn.mock.calls.join(" ")).toContain("watch: true needs the app's token");
    warn.mockRestore();
    await settle();
    expect(none.fetch).not.toHaveBeenCalled();
  });

  it("asks the collector first; a plan that records no more starts nothing", async () => {
    document.body.innerHTML = `<p>hello</p>`;
    const a = await wrun({ ok: { rec: false } });
    for (let i = 0; i < 10; i++) await settle();
    expect(a.asked[0]).toBe(`https://genclass.dev/api/v1/watch/ok?t=${TOKEN}`);
    expect(a.sent).toEqual([]);
    expect(a.rt.watch).toMatchObject({ enabled: false, reason: "plan" });
  });

  it("says on the console, once per page, that the page is recorded (AGENTS.md rule 8)", async () => {
    document.body.innerHTML = `<p>x</p>`;
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const a = await wrun();
    await started(a);
    expect(info.mock.calls.filter((c) => c[0] === WATCH_NOTICE)).toHaveLength(1);
    expect(WATCH_NOTICE).toContain("?genclass=no-telemetry");
    info.mockRestore();
  });

  it("the recording endpoint sits next to the telemetry endpoint", () => {
    expect(watchEndpoint("https://genclass.dev/api/v1/events")).toBe("https://genclass.dev/api/v1/watch");
    expect(watchEndpoint("https://c.example/v1/events/")).toBe("https://c.example/v1/watch");
    expect(watchEndpoint("https://c.example/collect")).toBe("https://c.example/collect/watch");
  });

  it("data-watch and the meta tag turn it on", () => {
    expect(fromPairs({ watch: "on" }).watch).toBe(true);
    expect(fromPairs({ watch: "off" }).watch).toBe(false);
  });
});

describe("Live Watch: nothing after the runtime is turned off (LIVE-WATCH.md section 2, OPTIONS-SPEC §4.1)", () => {
  it("start() after disable() or destroy() records nothing: refused, nothing asked or sent", async () => {
    document.body.innerHTML = `<p>x</p>`;
    for (const off of ["disable", "destroy"] as const) {
      const a = await wrun({ watch: undefined });
      a.rt[off]();
      expect(a.rt.watch!.start()).toBe(false);
      expect(a.rt.watch).toMatchObject({ enabled: false, reason: "telemetry-off", recording: null });
      for (let i = 0; i < 10; i++) {
        await settle();
        await a.clock.advance(20);
      }
      expect(a.fetch).not.toHaveBeenCalled();
      expect(a.sent).toEqual([]);
    }
  });
});

describe("Live Watch: stop() forgets the tab's recording (LIVE-WATCH.md section 2)", () => {
  it("also when nothing recorded in this page load, or before the code loaded, or with telemetry off", async () => {
    const key = STORE_KEY + TOKEN;
    const entry = JSON.stringify({ r: "0123456789abcdef", t0: 1, s: 3, l: 1, n: 0 });
    window.sessionStorage.setItem("app.cart", "1");
    for (const o of [{ watch: undefined }, { watch: undefined, start: true }, { watch: undefined, telemetry: false as const }]) {
      window.sessionStorage.setItem(key, entry);
      const a = await wrun(o);
      if ("start" in o) expect(a.rt.watch!.start()).toBe(true);
      a.rt.watch!.stop();
      expect(window.sessionStorage.getItem(key)).toBeNull();
      await settle();
      expect(window.sessionStorage.getItem(key)).toBeNull();
      expect(a.fetch).not.toHaveBeenCalled();
      a.rt.destroy();
    }
    expect(window.sessionStorage.getItem("app.cart")).toBe("1");
  });
});

describe("Live Watch: the copy of the page (LIVE-WATCH.md section 3)", () => {
  it("records the page as node records, with the window, the route and the base URL; never scripts or handlers", async () => {
    document.head.innerHTML = `<style>.a{color:red}</style><link rel="stylesheet" href="/s.css"><link rel="preload" href="/x.js"><script>secret()</script><meta http-equiv="refresh" content="0;url=/x">`;
    document.body.innerHTML = `<h1 class="t" onclick="steal()">Winter tires</h1><a href="javascript:alert(1)">x</a><img src="/tire.png" alt="Tire">`;
    const a = await wrun();
    await started(a);
    const [, , meta, nodes] = snap(a.sent);
    expect(meta).toMatchObject({ url: "http://localhost:3000/", route: "/", dev: "desktop", load: 1, g: 1 });
    expect(byTag(nodes, "html")[0]![1]).toBe(0);
    expect(byTag(nodes, "script")).toEqual([]);
    expect(byTag(nodes, "link").map((n) => (n[4] as Record<string, string>).href)).toEqual(["/s.css"]);
    expect(byTag(nodes, "meta")).toEqual([]);
    const h1 = byTag(nodes, "h1")[0]!;
    expect(h1[4]).toEqual({ class: "t" });
    expect(byTag(nodes, "a")[0]![4]).toEqual({});
    expect(byTag(nodes, "img")[0]![4]).toEqual({ src: "/tire.png", alt: "Tire" });
    const text = nodes.filter((n) => n[2] === 3).map((n) => n[3]);
    expect(text).toContain("Winter tires");
    expect(text).toContain(".a{color:red}");
    expect(JSON.stringify(nodes)).not.toContain("secret()");
    expect(JSON.stringify(nodes)).not.toContain("steal");
    // parents come before their children, children in document order
    const seen = new Set<number>([0]);
    for (const n of nodes) {
      expect(seen.has(n[1] as number)).toBe(true);
      seen.add(n[0] as number);
    }
  });

  it("typed values are dots of their length; secret fields and hidden inputs are never recorded", async () => {
    document.body.innerHTML = `<input id="q" value="winter tires"><input id="pw" type="password" value="hunter22"><input type="hidden" name="csrf" value="tok_123"><textarea id="note">call me</textarea><input id="cc" autocomplete="cc-number" value="4242424242424242"><input id="ok" type="checkbox" checked><select id="s"><option>A</option><option selected>B</option></select>`;
    const a = await wrun();
    await started(a);
    const nodes = snap(a.sent)[3];
    const inputs = byTag(nodes, "input").map((n) => n[4] as Record<string, unknown>);
    expect(inputs[0]).toMatchObject({ id: "q", value: MASK.repeat(12), ":value": MASK.repeat(12) });
    expect(inputs[1]).toMatchObject({ type: "password", value: "", ":value": "" });
    expect(inputs[2]).toEqual({ type: "hidden", name: "csrf" });
    expect(inputs[3]).toMatchObject({ autocomplete: "cc-number", value: "", ":value": "" });
    expect(inputs[4]).toMatchObject({ ":checked": true });
    expect(byTag(nodes, "select")[0]![4]).toMatchObject({ ":sel": 1 });
    const ta = byTag(nodes, "textarea")[0]!;
    expect((ta[4] as Record<string, unknown>)[":value"]).toBe(MASK.repeat(7));
    expect(nodes.filter((n) => n[1] === ta[0]).map((n) => n[3])).toEqual([MASK.repeat(7)]);
    const json = JSON.stringify(nodes);
    for (const s of ["winter tires", "hunter22", "tok_123", "call me", "4242"]) expect(json).not.toContain(s);
  });

  it("e-mail addresses and long digit runs are dots; data-genclass-mask, data-genclass-block and maskText", async () => {
    document.body.innerHTML = `<p>Hi bob@example.com, call 416 555 0199 or order 12</p><div data-genclass-mask><b>Secret plan</b></div><div data-genclass-block><span>Inside</span></div>`;
    const a = await wrun();
    await started(a);
    const nodes = snap(a.sent)[3];
    const text = nodes.filter((n) => n[2] === 3).map((n) => n[3] as string);
    expect(text[0]).toBe(`Hi ${dots("bob@example.com")}, call ${dots("416 555 0199")} or order 12`);
    expect(text).toContain(dots("Secret plan"));
    expect(text).not.toContain("Inside");
    expect(byTag(nodes, "div")[1]![4]).toMatchObject({ "data-genclass-block": "", ":block": [0, 0] });
    expect(maskTextValue("Hello there", true)).toBe(dots("Hello there"));
    expect(maskTyped("abc", true)).toBe("");
  });

  it("a <meta>'s content is never recorded (a CSRF token, a key), but a viewport's or color-scheme's", async () => {
    document.head.innerHTML = `<meta name="csrf-token" content="tok_abc"><meta name="_csrf" content="tok_def"><meta name="api-key" content="key_123"><meta property="og:title" content="Ada's chart"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="color-scheme" content="dark light">`;
    const a = await wrun();
    await started(a);
    const metas = byTag(snap(a.sent)[3], "meta").map((n) => n[4]);
    expect(metas).toEqual([
      { name: "csrf-token" },
      { name: "_csrf" },
      { name: "api-key" },
      { property: "og:title" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "dark light" },
    ]);
    document.head.querySelector("meta")!.setAttribute("content", "tok_new");
    document.body.innerHTML = "<p>x</p>";
    await sentKind(a, "M");
    const out = JSON.stringify(all(a.sent));
    for (const s of ["tok_", "key_123", "Ada"]) expect(out).not.toContain(s);
  });

  it("a phone number with its area code in brackets is dots, as is one in pairs", async () => {
    const hidden = [
      "(416) 555-1234", "(416) 555 1234", "(416)555-1234", "(416) 555.1234", "(416) 5551234", "(416)\u00a0555-1234", "(416) - 555-1234",
      "+1 (416) 555-1234", "1 (416) 555-1234", "+1(416)555-1234", "1-(416)-555-1234", "+44 (0)20 7946 0958", "(01234) 567 890",
      "(02) 9876 5432", "+64 (9) 123 4567", "8 (495) 123-45-67", "(11) 91234-5678", "+33 (0)1 23 45 67 89", "01 23 45 67 89",
      // masked before too
      "416-555-1234", "416 555 1234", "416.555.1234", "4165551234", "4242 4242 4242 4242",
    ];
    for (const s of hidden) expect(maskTextValue(s, false), s).toBe(dots(s));
    expect(maskTextValue("Call (416) 555-1234 or (905) 555-0199 now", false)).toBe(`Call ${dots("(416) 555-1234")} or ${dots("(905) 555-0199")} now`);

    document.body.innerHTML = `<p title="(416) 555-1234">Call +1 (416) 555-1234</p>`;
    const a = await wrun();
    await started(a);
    expect(JSON.stringify(a.sent.map((s) => s.events))).not.toMatch(/416|555|1234/); // the random id may hold them
  });

  it("prices, dates, times, counts and short numbers stay readable next to brackets", () => {
    for (const s of [
      "$1,299.99", "$1299.99 (2024)", "Shirts (120) 1299.99", "iPhone 15 (128) 1299.99", "(120) 250 000 kr", "(120) 1.250.000 \u20ac",
      "2026-12-22", "(12) 2026-12-22", "Inbox (120) 22.12.2026", "(12) 12-22-2026", "14:30", "(24) 14:30", "22-12-26 14:30",
      "4.8 (1,234)", "4.8 (1234) 120 sold", "Nature 521 (2015) 436-444", "(416)", "(416) 555", "555-1234", "order 12", "1 2 3 4 5 6 7 8 9",
      "(1) 2 (3) 4 (5) 6 (7) 8 (9) 10",
    ]) expect(maskTextValue(s, false), s).toBe(s);
  });

  it("masking stays linear in the text, whatever it holds", () => {
    const n = 200_000;
    const worst: Record<string, string> = {
      digits: "1".repeat(n), letters: "a1b2c3".repeat(n / 6) + "123", address: "a1.".repeat(n / 3) + "@", domain: "a@" + "a.".repeat(n / 2) + "123",
      plus: "+123".repeat(n / 4), brackets: "(12345".repeat(n / 5), near: "(416) 555-".repeat(n / 10), counts: "(120) 1299.99 ".repeat(n / 14),
      run: "(120) " + "123 ".repeat(n / 4) + ".999x", at: "a@".repeat(n / 2),
    };
    // reading each text again from every character took 20 s and more; a pass takes a few ms (generous for a busy machine)
    for (const [name, text] of Object.entries(worst)) {
      const t = performance.now();
      maskTextValue(text, false);
      expect(performance.now() - t, name).toBeLessThan(1_500);
    }
  });

  it("a blocked element stays a box when content is added to it later (a page rendered after it mounted, as an admin page)", async () => {
    document.body.innerHTML = `<main data-genclass-block id="admin"></main><p id="shop">Shop</p>`;
    const a = await wrun();
    await started(a);
    const admin = document.getElementById("admin")!;
    const row = document.createElement("section");
    row.innerHTML = "<h2>Order 1042</h2><p>Ada Lovelace, 12 Main St, Toronto</p>";
    admin.appendChild(row);
    admin.appendChild(document.createTextNode("Ship to Ada"));
    const deeper = document.createElement("p");
    deeper.textContent = "Grace Hopper";
    row.appendChild(deeper);
    // a change outside it is still recorded
    document.getElementById("shop")!.textContent = "Shop now";
    await sentKind(a, "M");
    const out = JSON.stringify(all(a.sent));
    for (const s of ["Order 1042", "Ada Lovelace", "Ship to Ada", "Grace Hopper"]) expect(out).not.toContain(s);
    expect(out).toContain("Shop now");
  });

  it("text typed into a contenteditable editor is dots, in the copy and in its changes; data-genclass-unmask keeps it", async () => {
    document.body.innerHTML = `<div contenteditable="true"><p id="e">my diagnosis</p></div><div contenteditable data-genclass-unmask><p id="u">Draft title</p></div><div contenteditable="false"><p>Static text</p></div>`;
    const a = await wrun();
    await started(a);
    const text = snap(a.sent)[3].filter((n) => n[2] === 3).map((n) => n[3]);
    expect(text).toContain(maskTyped("my diagnosis", false));
    expect(text).toContain("Draft title");
    expect(text).toContain("Static text");
    // typing changes the text node; Enter adds a paragraph
    document.getElementById("e")!.firstChild!.nodeValue = "my diagnosis is HIV positive";
    const p = document.createElement("p");
    p.textContent = "call me on Friday";
    document.getElementById("e")!.parentElement!.appendChild(p);
    await sentKind(a, "M");
    const out = JSON.stringify(all(a.sent));
    for (const s of ["my diagnosis", "HIV positive", "call me on Friday"]) expect(out).not.toContain(s);
    expect(out).toContain(maskTyped("my diagnosis is HIV positive", false));
    expect(out).toContain(maskTyped("call me on Friday", false));
  });

  it("never records the devtools overlay ([data-genclass-ignore])", async () => {
    document.body.innerHTML = `<p>app</p><div data-genclass-ignore><p>overlay</p></div>`;
    const a = await wrun();
    await started(a);
    expect(JSON.stringify(snap(a.sent)[3])).not.toContain("overlay");
  });
});

describe("Live Watch: a fresh copy of the page now and then (LIVE-WATCH.md section 3, 2026-12-01)", () => {
  /** n chunks, one every FLUSH_MS, each with a text change (a page that keeps changing, like a rotating placeholder). */
  async function chunks(a: { clock: FakeClock; sent: Sent[] }, n: number) {
    const el = document.getElementById("tick")!;
    for (let i = 0; i < n; i++) {
      const before = a.sent.length;
      el.firstChild!.nodeValue = "t" + i + "-" + a.sent.length;
      for (let k = 0; k < 40 && a.sent.length === before; k++) {
        await settle();
        await a.clock.advance(1_000);
      }
    }
  }
  const copies = (sent: Sent[]) => all(sent).filter((e) => e[0] === "S") as [string, number, Record<string, unknown>, unknown[][], number[]][];

  it("not before COPY_AFTER chunks: then an S marked again, of the same page, with the same node ids", async () => {
    document.body.innerHTML = `<h1 id="t">Radar</h1><span id="tick">t</span>`;
    const a = await wrun();
    await started(a);
    expect(copies(a.sent)).toHaveLength(1);
    expect(copies(a.sent)[0]![2].again).toBeUndefined();
    // long enough, too few chunks
    await a.clock.advance(COPY_EVERY_MS);
    await chunks(a, COPY_AFTER - 4);
    expect(copies(a.sent)).toHaveLength(1);
    // enough chunks
    await chunks(a, 6);
    for (let i = 0; i < 40 && copies(a.sent).length < 2; i++) {
      await settle();
      await a.clock.advance(1_000);
    }
    const [first, again] = copies(a.sent);
    expect(again![2].again).toBe(1);
    expect(again![2].load).toBe(first![2].load);
    expect(byTag(again![3], "h1")[0]![0]).toBe(byTag(first![3], "h1")[0]![0]);
  });

  it("not before COPY_EVERY_MS: someone watching (a chunk a second) gets one after the time, not every COPY_AFTER chunks", async () => {
    document.body.innerHTML = `<span id="tick">t</span>`;
    const a = await wrun({ reply: { ok: true, rec: true, live: true } });
    await started(a);
    await chunks(a, COPY_AFTER * 2);
    expect(copies(a.sent)).toHaveLength(1);
    await a.clock.advance(COPY_EVERY_MS);
    await chunks(a, 2);
    for (let i = 0; i < 40 && copies(a.sent).length < 2; i++) {
      await settle();
      await a.clock.advance(1_000);
    }
    expect(copies(a.sent)).toHaveLength(2);
    expect(copies(a.sent)[1]![2].again).toBe(1);
  });

  it("not while the page is hidden", async () => {
    document.body.innerHTML = `<span id="tick">t</span>`;
    const a = await wrun();
    await started(a);
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    try {
      await a.clock.advance(COPY_EVERY_MS);
      await chunks(a, COPY_AFTER + 4);
      expect(copies(a.sent).filter((e) => e[2].again)).toHaveLength(0);
    } finally {
      Object.defineProperty(document, "hidden", { value: false, configurable: true });
    }
  });
});

describe("Live Watch: changes, input and chunks (LIVE-WATCH.md section 3)", () => {
  it("inserts, removes, attribute and text changes become one M event in order", async () => {
    document.body.innerHTML = `<ul id="cart"><li id="a">Tire</li></ul><span id="n">1</span>`;
    const a = await wrun();
    await started(a);
    const nodes = snap(a.sent)[3];
    const ul = byTag(nodes, "ul")[0]![0];
    const li = byTag(nodes, "li")[0]![0];
    const li2 = document.createElement("li");
    li2.textContent = "Rim";
    document.getElementById("cart")!.insertBefore(li2, document.getElementById("a"));
    document.getElementById("a")!.remove();
    document.getElementById("cart")!.setAttribute("data-count", "2");
    document.getElementById("n")!.firstChild!.nodeValue = "2";
    // until the observer's records are in a sent chunk (a loaded machine runs the observer late)
    for (let i = 0; i < 40 && !all(a.sent).some((e) => e[0] === "M"); i++) {
      await settle();
      await a.clock.advance(10_000);
    }
    const m = all(a.sent).filter((e) => e[0] === "M").flatMap((e) => e[2] as unknown[][]);
    expect(m).toContainEqual(["-", li]);
    const ins = m.find((op) => op[0] === "+")!;
    expect(ins[1]).toBe(ul);
    const recs = ins[3] as unknown[][];
    expect(recs[0]).toMatchObject([expect.any(Number), ul, 1, "li", {}]);
    expect(recs[1]![3]).toBe("Rim");
    expect(m).toContainEqual(["a", ul, "data-count", "2"]);
    expect(m.some((op) => op[0] === "t" && op[2] === "2")).toBe(true);
  });

  it("a live fix that ran is one event with the problem's name and the action's name, no flag and no page text", async () => {
    document.body.innerHTML = `<p>Shop</p>`;
    const a = await wrun();
    await started(a);
    const real = a.rt.explain.bind(a.rt);
    a.rt.explain = ((id: string) => (id === "a1" ? { decision: { diagnosis: "stale" } } : real(id))) as never;
    const fire = (v: unknown) => (a.rt as unknown as { fire(t: string, v: unknown): void }).fire("act", v);
    fire({ id: "a1", decisionId: "d1", action: "discard", ok: true, changed: "GET /api/search?q=winter was dropped" });
    fire({ id: "a2", decisionId: "d2", action: "retry", ok: false });
    await sentKind(a, "G");
    const fixes = all(a.sent).filter((e) => e[0] === "G");
    expect(fixes).toHaveLength(1);
    expect(fixes[0]![2]).toEqual({ a: "discard", d: "stale" });
    expect(all(a.sent).filter((e) => e[0] === "F")).toHaveLength(0);
  });

  it("an error and a finding say what they were: the error's name, message and place, the finding's diagnosis and subject, masked like page text", async () => {
    document.body.innerHTML = `<p>Shop</p>`;
    const a = await wrun();
    await started(a);
    a.rt.reportError(new TypeError("no user john@example.com with card 4242424242424242"), { source: "app-4f2a.js:120" });
    (a.rt as unknown as { fire(t: string, v: unknown): void }).fire("detect", { diagnosis: "stale", detection: "possible", subject: "GET /api/search?q=winter+tyres&token=abc was answered." });
    await sentKind(a, "F");
    const flags = all(a.sent).filter((e) => e[0] === "F");
    expect(flags.map((e) => e[2])).toEqual(["error", "finding"]);
    const err = flags[0]![3] as Record<string, string>;
    expect(err.s).toBe("app-4f2a.js:120");
    expect(err.m.startsWith("TypeError: no user ")).toBe(true);
    expect(err.m).not.toMatch(/john|example\.com|4242/);
    expect(flags[1]![3]).toEqual({ d: "stale", w: "GET /api/search?q=…&token=… was answered.", p: "1" });
    const last = a.sent[a.sent.length - 1]!.url;
    expect(last.searchParams.get("g")).toBe("2");
  });

  it("with maskText an error is its name only and a finding its diagnosis only", async () => {
    document.body.innerHTML = `<p>Shop</p>`;
    const a = await wrun({ watch: { maskText: true } });
    await started(a);
    a.rt.reportError(new RangeError("the cart of Ada Lovelace is too deep"), { source: "cart.js:9" });
    (a.rt as unknown as { fire(t: string, v: unknown): void }).fire("detect", { diagnosis: "duplicate", detection: "likely", subject: "POST /api/orders is about to be sent." });
    await sentKind(a, "F");
    const flags = all(a.sent).filter((e) => e[0] === "F");
    expect(flags.map((e) => e[3])).toEqual([{ m: "RangeError", s: "cart.js:9" }, { d: "duplicate" }]);
  });

  it("clicks name the recorded element; three quick clicks in one place flag a rage click", async () => {
    document.body.innerHTML = `<button id="b">Add to cart</button>`;
    const a = await wrun();
    await started(a);
    const btn = byTag(snap(a.sent)[3], "button")[0]![0];
    for (let i = 0; i < 3; i++) {
      document.getElementById("b")!.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 10, clientY: 20 }));
      await a.clock.advance(100);
    }
    await sentKind(a, "C");
    const evs = all(a.sent);
    expect(evs.filter((e) => e[0] === "C").map((e) => e.slice(2))).toEqual([
      [10, 20, btn],
      [10, 20, btn],
      [10, 20, btn],
    ]);
    expect(evs.filter((e) => e[0] === "F").map((e) => e[2])).toEqual(["rage"]);
    const last = a.sent[a.sent.length - 1]!.url;
    expect(last.searchParams.get("c")).toBe("3");
    expect(last.searchParams.get("g")).toBe("1");
  });

  it("typing sends dots; pointer moves are sampled", async () => {
    document.body.innerHTML = `<input id="q">`;
    const a = await wrun();
    await started(a);
    const q = document.getElementById("q") as HTMLInputElement;
    q.value = "snow";
    q.dispatchEvent(new Event("input", { bubbles: true }));
    for (let i = 0; i < 10; i++) {
      window.dispatchEvent(new PointerEvent("pointermove", { clientX: i * 10, clientY: 5 }));
      await a.clock.advance(10);
    }
    await sentKind(a, "I");
    const evs = all(a.sent);
    expect(evs.filter((e) => e[0] === "I").map((e) => e[3])).toEqual([MASK.repeat(4)]);
    const moves = evs.filter((e) => e[0] === "P");
    expect(moves.length).toBeGreaterThanOrEqual(2);
    expect(moves.length).toBeLessThan(10);
    expect(moves[moves.length - 1]!.slice(2)).toEqual([90, 5]);
  });

  it("a chunk that fails is sent again with its number, together with what came after it", async () => {
    document.body.innerHTML = `<span id="n">0</span>`;
    const a = await wrun();
    await started(a);
    const n = document.getElementById("n")!;
    a.fetch.mockImplementationOnce(() => Promise.reject(new TypeError("offline")));
    n.firstChild!.nodeValue = "1";
    const calls = a.fetch.mock.calls.length;
    for (let i = 0; i < 40 && a.fetch.mock.calls.length === calls; i++) {
      await settle();
      await a.clock.advance(1_000);
    }
    n.firstChild!.nodeValue = "2";
    for (let i = 0; i < 40 && a.sent.length < 2; i++) {
      await settle();
      await a.clock.advance(1_000);
    }
    expect(a.sent.map((c) => c.url.searchParams.get("s"))).toEqual(["0", "1"]);
    const texts = a.sent[1]!.events.filter((e) => e[0] === "M").flatMap((e) => (e[2] as unknown[][]).map((op) => op[2]));
    expect(texts).toEqual(["1", "2"]);
  });

  it("chunks carry the recording id, the chunk number and the visit's summary; the tab keeps the recording", async () => {
    document.body.innerHTML = `<p>x</p>`;
    const a = await wrun();
    await started(a);
    const u = a.sent[0]!.url;
    expect(u.pathname).toBe("/api/v1/watch");
    expect(u.searchParams.get("t")).toBe(TOKEN);
    expect(u.searchParams.get("r")).toMatch(/^[0-9a-f]{16}$/);
    expect(u.searchParams.get("s")).toBe("0");
    expect(u.searchParams.get("dev")).toBe("desktop");
    expect(a.rt.watch?.recording).toBe(u.searchParams.get("r"));
    const stored = JSON.parse(window.sessionStorage.getItem(STORE_KEY + TOKEN)!) as { r: string; s: number; n: number };
    expect(stored).toMatchObject({ r: u.searchParams.get("r"), s: 1, n: 1 });
    // the next page load in this tab continues the recording without asking again
    a.rt.destroy();
    rt = null;
    const b = await wrun();
    await started(b);
    expect(b.asked).toEqual([]);
    expect(b.sent[0]!.url.searchParams.get("r")).toBe(u.searchParams.get("r"));
    expect(Number(b.sent[0]!.url.searchParams.get("s"))).toBeGreaterThanOrEqual(1);
    expect(snap(b.sent)[2]).toMatchObject({ load: 2 });
  });

  it("a linked stylesheet the page can read goes as its text and its address; the same sheet later goes as its key", async () => {
    // the test DOM would download a connected <link rel=stylesheet>: these links are <link> elements it does not load
    // (another namespace, same tag and attributes), each with the sheet a browser would have parsed
    const sheetFor = (link: HTMLLinkElement, rules: string[] | "cors", href: string) =>
      Object.defineProperty(link, "sheet", {
        configurable: true,
        value: {
          href,
          get cssRules() {
            if (rules === "cors") throw new DOMException("Cannot access rules", "SecurityError");
            return rules.map((cssText) => ({ cssText }));
          },
        },
      });
    const page = () => {
      document.head.innerHTML = "";
      for (const [rel, href] of [["stylesheet", "/_next/a.css"], ["stylesheet", "https://fonts.example/f.css"], ["preload", "/x.js"]]) {
        const l = document.createElementNS("urn:genclass:test", "link");
        l.setAttribute("rel", rel!);
        l.setAttribute("href", href!);
        document.head.appendChild(l);
      }
      const [mine, other] = [...document.head.children] as unknown as HTMLLinkElement[];
      sheetFor(mine!, ["body { color: red; }", ".hero { background: url(\"img/hero.png\"); }"], "https://shop.example/_next/a.css");
      sheetFor(other!, "cors", "https://fonts.example/f.css");
    };
    page();
    const a = await wrun();
    await started(a);
    const links = byTag(snap(a.sent)[3], "link").map((n) => n[4] as Record<string, unknown>);
    const css = 'body { color: red; }\n.hero { background: url("img/hero.png"); }';
    expect(links[0]).toMatchObject({ href: "/_next/a.css", ":css": css, ":cssbase": "https://shop.example/_next/a.css", ":csskey": sheetKey("https://shop.example/_next/a.css", css) });
    // another site's sheet the page cannot read goes as its address only (a preload link is not recorded at all)
    expect(links[1]).toEqual({ rel: "stylesheet", href: "https://fonts.example/f.css" });
    expect(links).toHaveLength(2);
    // the next page of the visit sends the same sheet as its key
    a.rt.destroy();
    rt = null;
    page();
    const b = await wrun();
    await started(b);
    const again = byTag(snap(b.sent)[3], "link")[0]![4] as Record<string, unknown>;
    expect(again[":cssref"]).toBe(sheetKey("https://shop.example/_next/a.css", css));
    expect(again[":css"]).toBeUndefined();
    // a sheet over MAX_SHEET is played from its address
    expect(MAX_SHEET).toBe(400 * 1024);
  });

  it("a reply saying the plan records no more stops it; stop() forgets the tab's recording", async () => {
    document.body.innerHTML = `<p>x</p>`;
    const a = await wrun({ reply: { ok: true, rec: false } });
    await started(a);
    await settle();
    expect(a.rt.watch).toMatchObject({ enabled: false, reason: "plan" });
    a.rt.destroy();
    rt = null;
    const b = await wrun();
    await started(b);
    b.rt.watch!.stop();
    expect(window.sessionStorage.getItem(STORE_KEY + TOKEN)).toBeNull();
    expect(b.rt.watch).toMatchObject({ enabled: false, reason: "stopped" });
  });

  it("insertRule keeps its result and its errors; rules on a recorded <style> are recorded", async () => {
    const st = document.createElement("style");
    document.head.appendChild(st);
    const a = await wrun();
    await started(a);
    const sheet = st.sheet as CSSStyleSheet;
    expect(sheet.insertRule(".x{color:blue}", 0)).toBe(0);
    await sentKind(a, "Ri");
    const ri = all(a.sent).filter((e) => e[0] === "Ri");
    expect(ri.length).toBe(1);
    expect(String(ri[0]![4])).toContain(".x");
    a.rt.destroy();
    rt = null;
    expect(CSSStyleSheet.prototype.insertRule.toString()).not.toContain("ownerNode");
  });

  it("an error from the page's own insertRule reaches the page unchanged", async () => {
    const real = CSSStyleSheet.prototype.insertRule;
    const boom = new Error("SyntaxError from the browser");
    CSSStyleSheet.prototype.insertRule = function () {
      throw boom;
    };
    try {
      const st = document.createElement("style");
      document.head.appendChild(st);
      const a = await wrun();
      await started(a);
      expect(() => (st.sheet as CSSStyleSheet).insertRule("x", 0)).toThrow(boom);
      a.rt.destroy();
      rt = null;
    } finally {
      CSSStyleSheet.prototype.insertRule = real;
    }
  });

  it("the event log and the situation are identical with Live Watch on and off", async () => {
    document.body.innerHTML = `<button id="go">Go</button>`;
    const run = async (watch: boolean) => {
      const a = await wrun({ watch });
      if (watch) await started(a);
      document.getElementById("go")!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await a.clock.advance(2000);
      const out = JSON.stringify({ history: a.rt.history(), situation: a.rt.situation() });
      a.rt.destroy();
      rt = null;
      window.sessionStorage.clear();
      return out;
    };
    expect(await run(true)).toBe(await run(false));
  });

  it("device classes", () => {
    expect(deviceOf({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" } as Navigator)).toBe("mobile");
    expect(deviceOf({ userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)" } as Navigator)).toBe("tablet");
    expect(deviceOf({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", maxTouchPoints: 5 } as Navigator)).toBe("tablet");
    expect(deviceOf({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } as Navigator)).toBe("desktop");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Paint timings: the browser's own entries, handed over by a stand-in PerformanceObserver.

interface PerfList {
  getEntries(): unknown[];
}
function fakePerf(o: { types?: string[]; nav?: Record<string, unknown> | null; resources?: Record<string, Record<string, unknown>>; visibility?: unknown[] } = {}) {
  const watchers = new Map<string, ((list: PerfList) => void)[]>();
  let live = 0;
  class PO {
    static supportedEntryTypes = o.types ?? ["paint", "largest-contentful-paint"];
    constructor(private fn: (list: PerfList) => void) {}
    observe(x: { type: string; buffered?: boolean }) {
      live++;
      watchers.set(x.type, [...(watchers.get(x.type) ?? []), this.fn]);
    }
    disconnect() {
      live--;
    }
  }
  const win = window as unknown as Record<string, unknown>;
  const perf = window.performance as unknown as Record<string, unknown>;
  const real = { PO: win.PerformanceObserver, byType: perf.getEntriesByType, byName: perf.getEntriesByName };
  Object.defineProperty(window, "PerformanceObserver", { value: PO, configurable: true, writable: true });
  const nav = o.nav === null ? [] : [o.nav ?? { name: "https://shop.example/pricing?ref=mail", responseStart: 200, activationStart: 0, type: "navigate" }];
  perf.getEntriesByType = (t: string) => (t === "navigation" ? nav : t === "visibility-state" ? (o.visibility ?? []) : []);
  perf.getEntriesByName = (n: string) => (o.resources?.[n] ? [o.resources[n]] : []);
  return {
    observed: () => [...watchers.keys()],
    give(type: string, ...entries: unknown[]) {
      for (const fn of watchers.get(type) ?? []) fn({ getEntries: () => entries });
    },
    get live() {
      return live;
    },
    restore() {
      Object.defineProperty(window, "PerformanceObserver", { value: real.PO, configurable: true, writable: true });
      perf.getEntriesByType = real.byType;
      perf.getEntriesByName = real.byName;
    },
  };
}
const paints = (sent: Sent[]) => all(sent).filter((e) => e[0] === "T").map((e) => e[2] as Record<string, unknown>);
/** Let a second of the fake clock pass and the chunk go. */
async function later(a: { clock: FakeClock }, ms = 12_000) {
  for (let i = 0; i < 4; i++) {
    await a.clock.advance(ms / 4);
    await settle();
  }
}

describe("Live Watch: paint timings on every page (LIVE-WATCH.md section 10)", () => {
  let perf: ReturnType<typeof fakePerf> | null = null;
  afterEach(() => {
    perf?.restore();
    perf = null;
    delete (document as unknown as Record<string, unknown>).visibilityState;
  });

  it("a page load sends its first and largest contentful paint, the largest paint's element and its time in parts", async () => {
    document.body.innerHTML = `<main><img class="hero" src="/hero.jpg"><p>Parts for every winter</p></main>`;
    perf = fakePerf({ resources: { "https://cdn.example/hero.jpg?w=1200&sig=abc": { requestStart: 350, responseEnd: 900 } } });
    const a = await wrun();
    await started(a);
    expect(perf.observed().sort()).toEqual(["largest-contentful-paint", "paint"]);
    const img = byTag(snap(a.sent)[3], "img")[0]![0];
    perf.give("paint", { name: "first-paint", startTime: 610 }, { name: "first-contentful-paint", startTime: 640.4 });
    perf.give("largest-contentful-paint", { startTime: 1200.2, element: document.querySelector("img"), url: "https://cdn.example/hero.jpg?w=1200&sig=abc", size: 90_000 });
    await sentKind(a, "T");
    expect(paints(a.sent)).toEqual([
      { n: 1, v: 0, r: "/pricing", fcp: 640, lcp: 1200, el: img, tag: "img", key: "img.hero", url: "https://cdn.example/hero.jpg", size: 90_000, ttfb: 200, nt: "navigate", rd: 150, rl: 550, ed: 300 },
    ]);
    // the same numbers are not sent again; a later, larger paint is
    perf.give("largest-contentful-paint", { startTime: 1200.2, element: document.querySelector("img"), url: "https://cdn.example/hero.jpg?w=1200&sig=abc", size: 90_000 });
    await later(a);
    expect(paints(a.sent)).toHaveLength(1);
    perf.give("largest-contentful-paint", { startTime: 2600, element: document.querySelector("p"), url: "", size: 120_000 });
    await later(a);
    expect(paints(a.sent)).toHaveLength(2);
    expect(paints(a.sent)[1]).toMatchObject({ n: 1, v: 0, fcp: 640, lcp: 2600, tag: "p", key: "p", ttfb: 200, rd: 0, rl: 0, ed: 2400 });
    expect(paints(a.sent)[1]!.url).toBeUndefined();
    a.rt.destroy();
    rt = null;
    expect(perf.live).toBe(0);
  });

  it("an element the app keeps out of recordings gives its tag only; a prerendered page counts from when it was shown", async () => {
    document.body.innerHTML = `<div data-genclass-ignore><img id="avatar" class="me" src="/u/7.png"></div>`;
    perf = fakePerf({ nav: { name: "https://shop.example/account", responseStart: 900, activationStart: 1000, type: "prerender" } });
    const a = await wrun();
    await started(a);
    perf.give("paint", { name: "first-contentful-paint", startTime: 1300 });
    perf.give("largest-contentful-paint", { startTime: 1500, element: document.getElementById("avatar"), url: "https://shop.example/u/7.png", size: 400 });
    await sentKind(a, "T");
    expect(paints(a.sent)).toEqual([{ n: 1, v: 0, r: "/account", fcp: 300, lcp: 500, tag: "img", size: 400, ttfb: 0, nt: "prerender", rd: 0, rl: 0, ed: 500 }]);
  });

  it("a page that was in a background tab before it painted reports nothing", async () => {
    perf = fakePerf({ visibility: [{ name: "hidden", startTime: 300 }, { name: "visible", startTime: 500 }] });
    const a = await wrun();
    await started(a);
    perf.give("paint", { name: "first-contentful-paint", startTime: 640 });
    perf.give("largest-contentful-paint", { startTime: 900, element: document.body, size: 10 });
    await later(a);
    expect(paints(a.sent)).toEqual([]);
    a.rt.destroy();
    rt = null;
    window.sessionStorage.clear();
    perf.restore();

    // hidden now, and the browser keeps no history of it
    perf = fakePerf();
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    const b = await wrun();
    await started(b);
    perf.give("paint", { name: "first-contentful-paint", startTime: 640 });
    await later(b);
    expect(paints(b.sent)).toEqual([]);
  });

  it("hiding the tab sends what is known at once, and a paint after that is not counted", async () => {
    document.body.innerHTML = `<h1 id="title">Winter tyres</h1>`;
    perf = fakePerf();
    const a = await wrun();
    await started(a);
    perf.give("paint", { name: "first-contentful-paint", startTime: 420 });
    perf.give("largest-contentful-paint", { startTime: 480, element: document.getElementById("title"), size: 3000 });
    const before = a.sent.length;
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await settle();
    const chunk = a.sent.slice(before).flatMap((x) => x.events);
    expect(chunk.map((e) => e[0])).toEqual(["T", "H"]);
    expect(chunk[0]![2]).toMatchObject({ n: 1, v: 0, fcp: 420, lcp: 480, key: "h1#title" });
    perf.give("largest-contentful-paint", { startTime: 900_000, element: document.body, size: 9000 });
    await later(a);
    expect(paints(a.sent)).toHaveLength(1);
  });

  it("leaving the page sends the paints before the page goes", async () => {
    perf = fakePerf();
    const a = await wrun();
    await started(a);
    perf.give("paint", { name: "first-contentful-paint", startTime: 800 });
    const before = a.sent.length;
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(a.sent.slice(before).flatMap((x) => x.events).map((e) => e[0])).toEqual(["T", "X"]);
  });

  it("a page change inside the app is its own view where the browser measures it", async () => {
    document.body.innerHTML = `<h1>Cart</h1><section class="summary">Total</section>`;
    perf = fakePerf({ types: ["paint", "largest-contentful-paint", "soft-navigation", "interaction-contentful-paint"] });
    const a = await wrun();
    await started(a);
    expect(perf.observed().sort()).toEqual(["interaction-contentful-paint", "largest-contentful-paint", "paint", "soft-navigation"]);
    const h1 = byTag(snap(a.sent)[3], "h1")[0]![0];
    // its paint can come before the page change's own entry
    perf.give("interaction-contentful-paint", { interactionId: 7, startTime: 5000, presentationTime: 5420, element: document.querySelector("h1"), size: 4000 });
    perf.give("soft-navigation", { name: "https://shop.example/cart?step=1", startTime: 5000, duration: 180, interactionId: 7 });
    // an older shape of the same entries: matched by the navigation's id, the entry's start is the paint
    perf.give("soft-navigation", { name: "https://shop.example/checkout", startTime: 7000, navigationId: "n2" });
    perf.give("interaction-contentful-paint", { navigationId: "n2", startTime: 7300, element: document.querySelector("section"), size: 800 });
    // the same page change reported again changes nothing
    perf.give("soft-navigation", { name: "https://shop.example/cart?step=1", startTime: 5000, duration: 180, interactionId: 7 });
    await sentKind(a, "T");
    const got = paints(a.sent);
    expect(got).toEqual([
      { n: 1, v: 1, r: "/cart", fcp: 180, lcp: 420, el: h1, tag: "h1", key: "h1", size: 4000, ts: expect.any(Number) },
      { n: 1, v: 2, r: "/checkout", fcp: 300, lcp: 300, el: expect.any(Number), tag: "section", key: "section.summary", size: 800, ts: expect.any(Number) },
    ]);
    expect((got[1]!.ts as number) - (got[0]!.ts as number)).toBe(2000);
  });

  it("a browser without these entries records as before", async () => {
    perf = fakePerf({ types: ["mark", "measure"] });
    const a = await wrun();
    await started(a);
    expect(perf.observed()).toEqual([]);
    await later(a);
    expect(paints(a.sent)).toEqual([]);
  });

  it("a click says where in its element it landed", async () => {
    document.body.innerHTML = `<button id="b">Add to cart</button>`;
    const a = await wrun();
    await started(a);
    const btn = byTag(snap(a.sent)[3], "button")[0]![0];
    const el = document.getElementById("b")!;
    el.getBoundingClientRect = () => ({ left: 0, top: 10, width: 100, height: 40, right: 100, bottom: 50, x: 0, y: 10, toJSON: () => ({}) }) as DOMRect;
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 25, clientY: 30 }));
    await sentKind(a, "C");
    expect(all(a.sent).filter((e) => e[0] === "C").map((e) => e.slice(2))).toEqual([[25, 30, btn, 250, 500]]);
  });

  it("names an element from its markup, without generated ids and classes", () => {
    const el = (html: string) => {
      const d = document.createElement("div");
      d.innerHTML = html;
      return d.firstElementChild!;
    };
    expect(elementName(el(`<img data-genclass-name="hero image" id="x">`))).toBe(`[data-genclass-name="hero image"]`);
    expect(elementName(el(`<button data-testid="add-to-cart" class="btn">Add</button>`))).toBe(`[data-testid="add-to-cart"]`);
    expect(elementName(el(`<h1 id="title" class="big">T</h1>`))).toBe("h1#title");
    expect(elementName(el(`<div id="radix-:r1:" class="css-1q2w3e4r card md:flex product-card sc-abc more"></div>`))).toBe("div.card.product-card");
    expect(elementName(el(`<p id="item-88213">x</p>`))).toBe("p");
  });
});
