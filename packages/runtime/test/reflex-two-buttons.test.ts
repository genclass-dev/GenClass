// @vitest-environment happy-dom
// Two controls that send the same request ("New link" beside Anna, and beside Ben) are two wishes, however close
// together they are pressed. Merged, Ben got Anna's link (2026-12-25). Real network, real (happy-dom) page.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { SENSES } from "../src/reflex/senses.js";
import { ReflexProvider } from "../src/reflex/start.js";
import { WEIGHTS } from "../src/reflex/weights.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { FakeClock, FakeServer, makeGlobal } from "./helpers.js";
import { Skips } from "./reflex-press-page.js";

const OBSERVE = { fetch: true, xhr: false, user: true, untrustedEvents: true, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false };
const nobody = () => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }) as never;

/** The network that ships, once it was trained on second presses (1.0.0 was not), and a decider that skips each one that may be skipped. */
const WHO = [...(WEIGHTS.pairs.includes("press/skip") ? ["the network"] : []), "whatever may be skipped"];
let who = "the network";

let rt: RuntimeImpl | undefined;
let later = 0;
afterEach(() => {
  rt?.destroy();
  document.body.innerHTML = "";
});

/** How many links the server makes when `first` and then `second` is pressed; `between` is what the page does after the first; `slow`: ms that each of GenClass's own listeners takes. */
async function made(mode: "guard" | "heal", html: string, first: string, second: string, gap: number, between?: () => void, slow = 0): Promise<number> {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const slower = new Map<unknown, (e: Event) => void>();
  const late = (f: (e: Event) => void) => {
    if (!slower.has(f)) slower.set(f, (e) => (f(e), void (clock.t += slow)));
    return slower.get(f)!;
  };
  const g = Object.assign(makeGlobal(server), {
    document,
    MutationObserver,
    addEventListener: (type: string, f: (e: Event) => void, o?: boolean | AddEventListenerOptions) => window.addEventListener(type, late(f), o),
    removeEventListener: (type: string, f: (e: Event) => void, o?: boolean | EventListenerOptions) => window.removeEventListener(type, late(f), o),
  });
  document.body.innerHTML = html;
  clock.t = later += 1_000_000; // (one document for all of them: what looking at it may cost is counted there)
  const provider = new ReflexProvider(nobody);
  const forced = who !== "the network";
  rt = createRuntime({ clock, global: g, decider: forced ? new Skips() : provider, mode, report: "silent", telemetry: false, observe: OBSERVE } as never) as RuntimeImpl;
  provider.rt = rt;
  if (forced) rt.useSenses(SENSES);
  await rt.ready;
  server.on("POST", "/api/links", { body: { id: "l1" }, latency: 400 });
  await clock.advance(1500);
  const send = () => void (g.fetch as typeof globalThis.fetch)("/api/links", { method: "POST", body: '{"role":"viewer"}' });
  const onClick = (e: Event) => void ((e.target as Element).closest("button") && send());
  document.body.addEventListener("click", onClick);
  document.body.addEventListener("submit", send);
  try {
    press(first);
    between?.();
    await clock.advance(gap);
    press(second);
    await clock.advance(3000);
  } finally {
    document.body.removeEventListener("click", onClick);
    document.body.removeEventListener("submit", send);
  }
  return server.hits.get("POST /api/links") ?? 0;
}

const press = (what: string) => {
  const el = document.querySelector(what)!;
  const enter = el.matches("input"); // (Enter in a field sends its form)
  if (enter) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }));
  el.dispatchEvent(enter ? new Event("submit", { bubbles: true }) : new MouseEvent("click", { bubbles: true, composed: true }));
};
const TWO = '<section><h2>Anna</h2><button id="a">New link</button></section><section><h2>Ben</h2><button id="b">New link</button></section>';

for (const w of WHO) for (const mode of ["guard", "heal"] as const) {
  describe(`${mode}, ${w}: the same request from two controls`, () => {
    beforeEach(() => void (who = w));

    it("two buttons: both are sent", async () => {
      for (const gap of [40, 90, 140, 200]) expect([gap, await made(mode, TWO, "#a", "#b", gap)]).toEqual([gap, 2]);
    });

    it("on a slow device, where the press itself takes a while: both are sent", async () => {
      expect(await made(mode, TWO, "#a", "#b", 90, undefined, 12)).toBe(2);
    });

    it("one button twice: one", async () => {
      for (const gap of [60, 90, 120]) expect([gap, await made(mode, TWO, "#b", "#b", gap)]).toEqual([gap, 1]);
    });

    it("one button, pressed on its icon and beside it: one", async () => {
      expect(await made(mode, '<button id="a"><svg role="img"></svg><span>New link</span></button>', "svg", "span", 90)).toBe(1);
    });

    // (the press is asked about where it falls on the same control again; anything else the app hears, as without GenClass)
    it("a card that is a link, and the button on it: both are heard", async () => {
      const html = '<a id="a" href="#x"><span id="t">Anna</span><button id="b">New link</button></a>';
      const card = (e: Event) => void ((e.target as Element).id === "t" && e.target!.dispatchEvent(new Event("submit", { bubbles: true })));
      document.body.addEventListener("click", card);
      try {
        expect([await made(mode, html, "#t", "#b", 90), await made(mode, html, "#b", "#t", 90)]).toEqual([2, 2]);
      } finally {
        document.body.removeEventListener("click", card);
      }
    });

    it("Enter in the field and then the button beside it: both are heard", async () => {
      expect(await made(mode, '<form><input id="a"><button type="button" id="b">New link</button></form>', "#a", "#b", 90)).toBe(2);
    });

    it("a button that the page has drawn anew after the first press: one", async () => {
      const again = () => void (document.body.innerHTML = '<button id="b">Making a link</button>');
      expect(await made(mode, '<button id="a">New link</button>', "#a", "#b", 90, again)).toBe(1);
      const check = HTMLElement.prototype.checkVisibility; // (older browsers do not have it)
      HTMLElement.prototype.checkVisibility = undefined as never;
      try {
        expect(await made(mode, '<button id="a">New link</button>', "#a", "#b", 90, again)).toBe(1);
      } finally {
        HTMLElement.prototype.checkVisibility = check;
      }
    });

    it("another button that takes the place of the one pressed: both are heard", async () => {
      const html = '<button id="a">New link</button><button id="b" style="display:none">New link</button>';
      const swap = () => {
        document.querySelector<HTMLElement>("#a")!.style.display = "none";
        document.querySelector<HTMLElement>("#b")!.style.display = "";
      };
      expect(await made(mode, html, "#a", "#b", 90, swap)).toBe(2);
    });
  });
}
