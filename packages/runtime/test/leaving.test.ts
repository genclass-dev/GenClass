// The visitor leaves a page that has requests open. The browser breaks them off, and the page hears a network error: that
// is no failure, so no event, console line, sink record or count says so. The orders of the events below are those that
// Chromium 153, Firefox 155 and WebKit 26.6 showed (test/browser/leaving.mjs looks at the real ones): the last two break
// the requests off as the navigation starts, long before the page is left (Firefox up to 163, bugzilla 2087124).
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { ReflexProvider } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { SinkRecord } from "../src/types.js";
import { FakeClock, ScriptedDecider, defaultScript } from "./helpers.js";

const OBSERVE = { fetch: true, xhr: false, user: false, errors: true, nav: false, storage: false, perf: false, websocket: false, timers: true };
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const MODES = ["observe", "guard", "heal"] as const;
let live: RuntimeImpl | undefined;
afterEach(() => live?.destroy());

/** A page that asks for updates, a request the server holds open. Decided by the real network, or `decider`. */
async function page(mode: string, { decider, poll = true }: { decider?: ScriptedDecider; poll?: boolean } = {}) {
  const clock = new FakeClock();
  const window = new EventTarget();
  const document = Object.assign(new EventTarget(), { visibilityState: "visible", title: "" });
  const navigation = new EventTarget();
  const open = new Set<{ url: string; fail(says?: string): void }>();
  const asked = new Set<string>();
  let sent = 0;
  const g = Object.assign(window, {
    Response, document, navigation,
    location: { href: "http://app.test/", pathname: "/", search: "" },
    fetch: (url: string) =>
      new Promise<Response>((answer, reject) => {
        sent++;
        if (url === "/list") return void answer(new Response('{"items":[]}', { headers: { "content-type": "application/json" } }));
        if (url === "/again" && !asked.has(url)) return void (asked.add(url), answer(new Response('{"news":1}', { headers: { "content-type": "application/json" } })));
        const x = { url, fail: (says = "Failed to fetch") => (open.delete(x), reject(new TypeError(says))) };
        open.add(x);
        if (url === "/broken") clock.setTimeout(() => x.fail(), 300);
        if (url === "/bad") clock.setTimeout(() => (open.delete(x), answer(new Response("{}", { status: 500 }))), 300);
      }),
  });
  const provider = new ReflexProvider(() => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }));
  const lines: string[] = [];
  const records: SinkRecord[] = [];
  const events: string[] = [];
  const rt = (live = createRuntime({
    clock, global: g, decider: decider ?? provider, mode, telemetry: false, observe: OBSERVE,
    report: (r: { kind: string; message: string }) => void (r.kind !== "status" && lines.push(r.message)),
    sinks: [{ possible: true, kinds: ["detection", "intervention", "error"], send: (r: SinkRecord) => void records.push(r) }],
  } as never) as unknown as RuntimeImpl);
  provider.rt = rt;
  await rt.ready;
  if (decider) rt.on("decide", (d) => void events.push(`decide ${d.ran}`));
  rt.on("detect", (d) => void events.push(`detect ${d.diagnosis}`));
  rt.on("act", (a) => void events.push(`act ${a.action}`));
  const heard: string[] = [];
  const ask = (url: string) => void (g.fetch as unknown as typeof fetch)(url).then((r) => heard.push(`${url} ${r.status}`), () => heard.push(url));
  /** Asked for, and nobody catches what comes of it: the browser says so in a task of its own. */
  const uncaught = (url: string) =>
    void (g.fetch as unknown as typeof fetch)(url).catch((e) => clock.setTimeout(() => say("unhandledrejection", window, { reason: e, promise: {} }), 0));
  const say = (type: string, on: EventTarget = window, more = {}) => void on.dispatchEvent(Object.assign(new Event(type), more));
  ask("/list");
  if (poll) ask("/hold");
  await clock.advance(3000);
  const see = (v: string) => ((document.visibilityState = v), say("visibilitychange", document));
  const cancel = (says?: string) => open.forEach((x) => x.fail(says));
  const navigate = (sameDocument = false) => say("navigate", navigation, { destination: { sameDocument } });
  const told = () => ({ lines: lines.length, records: records.length, events: events.length, counted: rt.summary().errors + Object.keys({ ...rt.summary().detections, ...rt.summary().possibleDetections, ...rt.summary().interventions }).length });
  return { rt, clock, fetch: g.fetch as unknown as typeof fetch, ask, uncaught, say, see, cancel, navigate, told, heard, events, open, sent: () => sent };
}
type Page = Awaited<ReturnType<typeof page>>;

const LEAVE: Record<string, (p: Page) => Promise<unknown>> = {
  "Chromium: broken off after pagehide": async (p) => (p.navigate(), await p.clock.advance(60), p.say("pagehide"), p.cancel(), p.see("hidden")),
  "Chromium: broken off, then pagehide in the same task": async (p) => (p.navigate(), await p.clock.advance(60), p.cancel(), await flush(), p.say("pagehide"), p.see("hidden")),
  "Chromium: the address bar, which no page is told of": async (p) => (p.cancel(), await flush(), p.say("pagehide"), p.see("hidden")),
  "Firefox, a link: broken off as the navigation starts": async (p) => (p.navigate(), await p.clock.advance(18), p.cancel(), await p.clock.advance(1400), p.say("pagehide"), p.see("hidden")),
  "Firefox on a slow machine": async (p) => (p.say("beforeunload"), await p.clock.advance(330), p.cancel(), await p.clock.advance(50), p.say("pagehide"), p.see("hidden")),
  "Firefox and WebKit, a reload: the same, with no word of it but beforeunload": async (p) => (p.say("beforeunload"), await p.clock.advance(18), p.cancel(), await p.clock.advance(1400), p.say("pagehide"), p.see("hidden")),
  "WebKit, the way back: broken off before anything says so": async (p) => (p.cancel("Load failed"), await p.clock.advance(14), p.say("beforeunload"), p.navigate(), await p.clock.advance(5), p.say("pagehide"), p.see("hidden")),
  "WebKit, an address is typed: nothing says so": async (p) => (p.cancel("Load failed"), await p.clock.advance(170), p.say("pagehide"), p.see("hidden")),
};
const NOTHING = { lines: 0, records: 0, events: 0, counted: 0 };

describe.each(MODES)("%s: the page is left while a request is open", (mode) => {
  it.each(Object.entries(LEAVE))("%s: nothing is told, and the app is not left waiting", async (_name, leave) => {
    const p = await page(mode);
    await leave(p);
    await p.clock.advance(20_000);
    expect(p.told()).toEqual(NOTHING);
    // (heal may have asked again before the page was gone: the server holds that one)
    expect(p.heard.includes("/hold") || (mode === "heal" && p.open.size === 1)).toBe(true);
  });

  it.each(Object.entries(LEAVE))("%s, and nobody catches the error: no line for it either", async (_name, leave) => {
    const p = await page(mode, { poll: false });
    p.uncaught("/held");
    await p.clock.advance(500);
    await leave(p);
    await p.clock.advance(500);
    p.say("pageshow", undefined, { persisted: true });
    await p.clock.advance(20_000);
    expect(p.told()).toEqual(NOTHING);
  });

  it("nothing either when the tab was hidden once before", async () => {
    const p = await page(mode);
    p.see("hidden");
    await p.clock.advance(2000);
    p.see("visible");
    await p.clock.advance(2000);
    await LEAVE["Chromium: broken off after pagehide"](p);
    await p.clock.advance(20_000);
    expect(p.told()).toEqual(NOTHING);
  });

  it("what is not broken off by leaving is told: a failure before it", async () => {
    const p = await page(mode);
    p.ask("/broken");
    await p.clock.advance(4000);
    const before = p.told();
    expect(Math.min(...Object.values(before))).toBeGreaterThan(0);
    await LEAVE["Chromium: broken off after pagehide"](p);
    await p.clock.advance(20_000);
    expect(p.events.slice(0, before.events)).toHaveLength(p.events.length);
  });

  it("back from the back/forward cache: a failure is told again", async () => {
    const p = await page(mode);
    await LEAVE["Chromium: broken off after pagehide"](p);
    await p.clock.advance(300);
    p.say("pageshow", undefined, { persisted: true });
    p.see("visible");
    await p.clock.advance(10);
    expect(p.told()).toEqual(NOTHING);
    p.ask("/broken"); // (within a second of the navigation that is over)
    await p.clock.advance(5000);
    expect(Math.min(...Object.values(p.told()))).toBeGreaterThan(0);
  });

  it("the page stays (a download, a navigation broken off): the failure is told all the same", async () => {
    for (const ms of [0, 40, 299]) {
      const p = await page(mode);
      p.ask("/broken");
      await p.clock.advance(300 - ms);
      p.navigate();
      await p.clock.advance(ms + 11_000);
      expect(Math.min(...Object.values(p.told())), `${ms} ms after it`).toBeGreaterThan(0);
      p.rt.destroy();
    }
  });
});

describe("the page is left while a request is open", () => {
  it("a route of the page's own is no leaving: the failure is told on the next task", async () => {
    const p = await page("observe");
    p.ask("/broken");
    await p.clock.advance(290);
    p.navigate(true);
    await p.clock.advance(12);
    expect(p.told().lines).toBe(1);
  });

  it("a server that answered with an error is a failure, also when the page is left in that task", async () => {
    const p = await page("observe");
    p.ask("/bad");
    await p.clock.advance(300);
    expect(p.heard).toContain("/bad 500");
    p.say("pagehide");
    expect(p.told()).toMatchObject({ lines: 1, records: 1, events: 1 });
  });

  it("another error in that moment is told, and an uncaught network error once the page has stayed", async () => {
    const p = await page("observe", { poll: false });
    p.uncaught("/held");
    p.navigate();
    p.say("unhandledrejection", undefined, { reason: new TypeError("x is not a function"), promise: {} });
    await p.clock.advance(40);
    p.cancel();
    await p.clock.advance(2000);
    expect(p.rt.summary().errors).toBe(1);
    await p.clock.advance(10_000);
    expect(p.rt.summary().errors).toBe(2);
  });

  it("WebKit: a failure is told a second later", async () => {
    const p = await page("observe");
    p.cancel("Load failed");
    await p.clock.advance(990);
    expect(p.told()).toEqual(NOTHING);
    await p.clock.advance(20);
    expect(p.told()).toMatchObject({ lines: 1, records: 1, events: 1 });
  });

  it.each(MODES)("%s: a page that asks again at once, while it is being left: nothing, and all of it when it stays", async (mode) => {
    for (const stays of [false, true]) {
      const p = await page(mode, { poll: false });
      const again = (n: number): void => void p.fetch(`/held?${n}`).catch(() => n < 5 && again(n + 1));
      again(0);
      await p.clock.advance(500);
      p.say("beforeunload");
      for (let i = 0; i < 4; i++) {
        if (i === 2 && !stays) p.say("pagehide"); // (it goes on for a moment)
        p.cancel("Load failed");
        await p.clock.advance(13);
        expect(p.told()).toEqual(NOTHING);
      }
      await p.clock.advance(stays ? 20_000 : 9000); // (what heal sent again is held, and "slow" after 10 s: this page lives on)
      if (stays) expect(p.told().lines).toBeGreaterThan(0);
      else expect(p.told()).toEqual(NOTHING);
      p.rt.destroy();
    }
  });

  it("open as the page was left, and heard of when it came back: not told", async () => {
    const p = await page("observe");
    p.say("pagehide");
    await p.clock.advance(1000);
    p.say("pageshow", undefined, { persisted: true });
    p.cancel();
    await p.clock.advance(20_000);
    expect(p.told()).toEqual(NOTHING);
  });

  it("heal: nothing is sent again from a page that is gone, and it is as before once the page is back", async () => {
    const p = await page("heal");
    p.say("pagehide");
    p.cancel();
    await p.clock.advance(5000);
    expect(p.sent()).toBe(2);
    p.say("pageshow", undefined, { persisted: true });
    await p.clock.advance(10);
    p.ask("/broken");
    await p.clock.advance(20_000);
    expect(p.sent()).toBeGreaterThan(3);
  });

  describe("heal, with an earlier answer to give", () => {
    const cached = async () => {
      const p = await page("heal", { decider: new ScriptedDecider(defaultScript({ failure: { diagnosis: "transient", action: "serve_cached" } })), poll: false });
      p.ask("/again");
      await p.clock.advance(100);
      p.ask("/again");
      await p.clock.advance(1000);
      p.events.length = 0; // (the requests themselves were decided too)
      return p;
    };

    it.each(Object.entries(LEAVE))("%s: the app may get it, and nothing is told", async (_name, leave) => {
      const p = await cached();
      await leave(p);
      await p.clock.advance(20_000);
      expect(p.told()).toEqual(NOTHING);
      expect(p.heard).toHaveLength(3); // (the list, the first answer, and that one again or the error)
    });

    it("the page stays: told on the next task, the decision before what was done", async () => {
      const p = await cached();
      p.cancel();
      await p.clock.advance(1);
      expect(p.events).toEqual(["decide serve_cached", "detect transient", "act serve_cached"]);
      expect(p.told()).toMatchObject({ lines: 1, records: 1 });
    });
  });

  it("destroy() tells what still waits, once", async () => {
    const p = await page("observe");
    p.navigate();
    await p.clock.advance(100);
    p.cancel();
    await flush();
    expect(p.told()).toEqual(NOTHING);
    p.rt.destroy();
    await flush();
    expect(p.told()).toMatchObject({ lines: 1, records: 1, events: 1 });
    await p.clock.advance(20_000);
    expect(p.told().events).toBe(1);
  });
});
