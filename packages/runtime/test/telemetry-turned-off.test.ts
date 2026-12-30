// @vitest-environment happy-dom
// Diagnostics turned off while GenClass runs (TELEMETRY.md "Opting out"): GenClass.init({ telemetry: false }) after the
// one-line import, the script tag or an earlier init. Nothing more is sent, what was waiting is dropped, what needs
// telemetry stops with it, and nothing else about a second init changes.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VISIT_KEY } from "../src/analytics/index.js";
import { GenClass } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { TelemetryClient } from "../src/telemetry/client.js";
import type { InitOptions } from "../src/types.js";
import * as monitorChunk from "../src/monitor/index.js";
import { monitorRegistry } from "../src/monitor/start.js";
import { STORE_KEY } from "../src/watch/index.js";
import { watchRegistry } from "../src/watch/start.js";
import { FakeClock, ScriptedDecider } from "./helpers.js";

const TOKEN = "gc_abcdefghijklmnopqrstuv";
const OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false };
const w = window as unknown as Record<string, unknown> & { crypto?: { getRandomValues?: unknown } };
if (typeof w.crypto?.getRandomValues !== "function") Object.defineProperty(window, "crypto", { value: globalThis.crypto, configurable: true });
Object.defineProperty(window, "requestIdleCallback", { value: undefined, configurable: true, writable: true });

type Ev = Record<string, unknown>;
let refuse = false;
function start(o: InitOptions = {}) {
  const clock = new FakeClock();
  const sent: Ev[][] = [];
  const transport = {
    send(_url: string, body: string) {
      sent.push((JSON.parse(body) as { events: Ev[] }).events);
      return refuse ? Promise.reject(Object.assign(new Error("HTTP 429"), { status: 429 })) : Promise.resolve();
    },
  };
  const more = { clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF } };
  const rt = GenClass.init({ ...more, telemetry: { transport }, token: TOKEN, ...o } as InitOptions) as RuntimeImpl;
  return { clock, sent, rt };
}
const settle = () => new Promise((r) => setTimeout(r, 5));
const info = () => vi.mocked(console.info).mock.calls.map((c) => String(c[0]));
const off = "[GenClass] Diagnostics are off.";

beforeEach(() => {
  refuse = false;
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  Object.defineProperty(window.navigator, "webdriver", { value: false, configurable: true });
});
afterEach(() => {
  GenClass.destroy();
  watchRegistry.senders = undefined;
  monitorRegistry.loader = undefined;
  document.body.innerHTML = "";
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe("GenClass.init({ telemetry: false }) while GenClass runs (TELEMETRY.md, Opting out)", () => {
  it("drops what was waiting and sends nothing more: no flush, no page exit, no destroy", async () => {
    const { clock, sent, rt } = start();
    expect(rt.telemetry).toMatchObject({ enabled: true, token: TOKEN });
    expect(GenClass.init({ telemetry: false })).toBe(rt);
    expect(rt.telemetry).toMatchObject({ enabled: false, reason: "option" });
    expect(rt.telemetry?.token).toBeUndefined();
    rt.setMode("guard");
    await clock.advance(120_000);
    await rt.telemetry!.flush();
    window.dispatchEvent(new Event("pagehide"));
    GenClass.destroy();
    await settle();
    expect(sent).toEqual([]);
  });

  it("after batches were sent, and for one the collector asked to send again", async () => {
    const { clock, sent, rt } = start();
    await clock.advance(10_000);
    expect(sent).toHaveLength(1);
    refuse = true;
    rt.setMode("guard");
    await clock.advance(10_000);
    expect(sent).toHaveLength(2);
    rt.setMode("observe");
    GenClass.init({ telemetry: false });
    await clock.advance(600_000);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent).toHaveLength(2);
  });

  it("a batch on its way when it is turned off does not come back into the queue", async () => {
    const { clock, sent, rt } = start();
    refuse = true;
    const client = rt.telemetry as TelemetryClient;
    const going = client.flush();
    GenClass.init({ telemetry: false });
    await going;
    await clock.advance(600_000);
    await client.flush(true);
    expect(sent).toHaveLength(1);
  });

  it("interaction analytics stop with it, their visit entry goes, and start() stays off", async () => {
    const { clock, sent, rt } = start({ analytics: true });
    await vi.waitFor(() => expect((rt.telemetry as TelemetryClient).pre).toBeTypeOf("function"));
    const kept = () => Object.keys(window.localStorage).filter((k) => k.startsWith(VISIT_KEY));
    expect(kept()).toHaveLength(1);
    GenClass.init({ telemetry: false });
    expect(rt.analytics?.enabled).toBe(false);
    expect(kept()).toEqual([]);
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await clock.advance(120_000);
    expect(rt.analytics?.start()).toBe(false);
    expect(rt.analytics?.reason).toBe("telemetry-off");
    expect(sent).toEqual([]);
  });

  it("the monitor stops with it: what it held is dropped, no error, page speed or session is sent after", async () => {
    let load = () => {};
    // turned off before its code has loaded, and after
    for (const loaded of [false, true]) {
      const ready = new Promise<monitorChunk.MonitorChunk>((r) => (load = () => r(monitorChunk as never)));
      monitorRegistry.loader = () => ready;
      const urls: string[] = [];
      const { clock, rt } = start({ monitor: true, telemetry: { transport: { send: (url: string) => (urls.push(url), Promise.resolve()) } } });
      if (loaded) load();
      await settle();
      expect(rt.monitor).toEqual({ enabled: true });
      const own = rt.reportError;
      rt.reportError(new Error("held"));
      GenClass.init({ telemetry: false });
      expect(rt.monitor).toEqual({ enabled: false, reason: "telemetry-off" });
      expect(rt.reportError).not.toBe(own);
      load();
      await settle();
      rt.reportError(new Error("later"));
      window.dispatchEvent(new ErrorEvent("error", { error: new Error("thrown"), message: "thrown" }));
      await clock.advance(120_000);
      window.dispatchEvent(new Event("pagehide"));
      GenClass.destroy();
      await settle();
      expect(urls).toEqual([]);
    }
  });

  it("a monitor that is off for another reason keeps its reason", () => {
    const { rt } = start();
    GenClass.init({ telemetry: false });
    expect(rt.monitor).toEqual({ enabled: false, reason: "option" });
  });

  describe("Live Watch", () => {
    const real = w.Response;
    let posted: string[] = [];
    let packing = 0;
    // packing waits until the test lets it end; `answer` is the collector's to the question whether to record
    let packed = () => {};
    let answer: ((v: unknown) => void) | null = null;
    class Held {
      arrayBuffer = () => new Promise<ArrayBuffer>((r) => (packing++, (packed = () => r(new ArrayBuffer(8)))));
    }
    const yes = { ok: true, json: async () => ({ rec: true, live: false }) };
    beforeEach(() => {
      posted = [];
      packing = 0;
      answer = null;
      const fetch = async (u: string) => {
        if (u.includes("/ok?")) return yes;
        posted.push("fetch");
        return { ok: true, status: 202, json: async () => ({ ok: true, live: false }) };
      };
      watchRegistry.senders = { fetch: fetch as unknown as typeof globalThis.fetch, beacon: () => (posted.push("beacon"), true) };
      Object.defineProperty(window, "Response", { value: Held, configurable: true, writable: true });
      document.body.innerHTML = "<p>hello</p>";
    });
    afterEach(() => {
      Object.defineProperty(window, "Response", { value: real, configurable: true, writable: true });
    });
    async function recording() {
      const a = start({ watch: true });
      for (let i = 0; i < 40 && !packing; i++) {
        await settle();
        await a.clock.advance(20);
      }
      expect(packing).toBe(1);
      return a;
    }

    it("stops with it: also a part that was being packed is not sent, and start() stays off", async () => {
      const { clock, rt } = await recording();
      expect(window.sessionStorage.getItem(STORE_KEY + TOKEN)).not.toBeNull();
      GenClass.init({ telemetry: false });
      packed();
      await settle();
      await clock.advance(120_000);
      window.dispatchEvent(new Event("pagehide"));
      await settle();
      expect(posted).toEqual([]);
      expect(rt.watch).toMatchObject({ enabled: false, recording: null });
      expect(window.sessionStorage.getItem(STORE_KEY + TOKEN)).toBeNull();
      expect(rt.watch?.start()).toBe(false);
      expect(rt.watch?.reason).toBe("telemetry-off");
    });

    it("a call while the collector is asked whether to record: nothing is recorded or sent", async () => {
      const ask = new Promise((r) => (answer = r));
      let asked = 0;
      watchRegistry.senders!.fetch = (async (u: string) => (u.includes("/ok?") ? (asked++, ask) : (posted.push("fetch"), yes))) as unknown as typeof globalThis.fetch;
      const { clock } = start({ watch: true });
      await vi.waitFor(() => expect(asked).toBe(1));
      GenClass.init({ telemetry: false });
      answer!(yes);
      await settle();
      await clock.advance(120_000);
      expect(packing).toBe(0);
      expect(posted).toEqual([]);
    });

    it("the page's own end is another thing: the part being packed still goes out", async () => {
      await recording();
      GenClass.destroy();
      packed();
      await settle();
      expect(posted).toContain("fetch");
    });

    it("runtime.watch.stop() drops the part being packed, and start() records again", async () => {
      const { clock, rt } = await recording();
      rt.watch!.stop();
      packed();
      await settle();
      expect(posted).toEqual([]);
      expect(rt.watch!.start()).toBe(true);
      for (let i = 0; i < 40 && packing < 2; i++) {
        await settle();
        await clock.advance(20);
      }
      packed();
      await settle();
      expect(posted).toEqual(["fetch"]);
    });
  });

  it("says so once; without it a second init leaves diagnostics alone, and the rest of its options is still ignored", async () => {
    const { rt } = start();
    for (const o of [{}, { telemetry: true }, { telemetry: { sample: 0 } }, { telemetry: undefined }] as InitOptions[]) GenClass.init(o);
    expect(rt.telemetry?.enabled).toBe(true);
    expect(info()).not.toContain(off);
    GenClass.init({ telemetry: false, mode: "guard" });
    GenClass.init({ telemetry: false });
    expect(info().filter((l) => l === off)).toHaveLength(1);
    expect(rt.mode).toBe("observe");
    expect(vi.mocked(console.warn).mock.calls.map((c) => String(c[0]))).toEqual([expect.stringMatching(/Already running in observe mode.*so this call's other options are ignored\. To change the mode/)]);
    // it does not come back on
    GenClass.init({ telemetry: true });
    expect(rt.telemetry).toMatchObject({ enabled: false, reason: "option" });
  });

  it("never throws, whatever a second call is given", () => {
    const { rt } = start();
    for (const o of [null, 5, "x", { telemetry: null }]) expect(GenClass.init(o as unknown as InitOptions)).toBe(rt);
    expect(rt.telemetry?.enabled).toBe(true);
  });

  it("off for another reason stays off for that reason, without a line", () => {
    window.localStorage.setItem("genclass.telemetry", "off");
    const { rt } = start();
    GenClass.init({ telemetry: false });
    expect(rt.telemetry).toMatchObject({ enabled: false, reason: "localStorage" });
    expect(info()).not.toContain(off);
  });
});
