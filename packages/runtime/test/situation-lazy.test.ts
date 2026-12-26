// The situation code (src/situation/index.ts) is not in an app's first load: GenClass.init() gets it with the Reflex
// chunk, or as a file of its own for the text model and an app's own decider. What must hold: nothing is decided and
// nothing is changed until it is there, everything works once it is, and a file that never comes leaves the app as it is.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as chunk from "../src/reflex/index.js";
import { ReflexProvider, reflexRegistry, type ReflexChunk } from "../src/reflex/start.js";
import { RuntimeImpl, situationRegistry } from "../src/runtime.js";
import * as situation from "../src/situation/index.js";
import type { DecisionProvider, ModelStatus } from "../src/types.js";
import { defaultScript, drain, FakeClock, FakeServer, makeGlobal, ScriptedDecider } from "./helpers.js";

afterEach(() => {
  delete situationRegistry.loader;
  delete reflexRegistry.loader;
  vi.restoreAllMocks();
});

const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };

/** A runtime as GenClass.init() makes it: no situation code handed over. `arrive` / `fail` settle its file. */
function app(o: Record<string, unknown> = {}, decider: DecisionProvider = new ScriptedDecider(defaultScript({ request: { diagnosis: "duplicate", action: "coalesce" } }))) {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const g = makeGlobal(server);
  let arrive!: () => void;
  let fail!: (e: Error) => void;
  const loads = vi.fn(() => new Promise<typeof situation>((res, rej) => ((arrive = () => res(situation)), (fail = rej))));
  situationRegistry.loader = loads;
  const rt = new RuntimeImpl({ clock, global: g, decider, mode: "guard", report: "silent", telemetry: false, observe: OBSERVE, ...o } as never);
  const fetch = g.fetch as typeof globalThis.fetch;
  let made = 0;
  let old = 0; // (another one each time)
  let spent = "";
  server.on("POST", "/api/session", ({ body }) => {
    made++;
    if (body === spent) return { status: 401, body: {}, latency: 300 }; // (it takes a token once)
    spent = body!;
    return { body: { id: made, refreshToken: `new_4e0b7d2f6a9${made}` }, latency: 300 };
  });
  for (const [path, latency] of [["/api/me", 80], ["/api/cart", 95]] as const) server.on("GET", path, { status: 401, body: {}, latency });
  for (const path of ["/api/shop", "/api/news"]) server.on("GET", path, { body: {}, latency: 20 });
  const get = (path: string) => fetch(path, { headers: { Authorization: "Bearer p1" } });
  /** Two parts of the page find the login gone, 15 ms apart, and each renews it: the answers they got, and how many renewals were made. */
  const renew = async (): Promise<{ made: number; answers: unknown[] }> => {
    const renewal = () => ({ method: "POST", body: JSON.stringify({ refreshToken: `old_4e0b7d2f6a9${++old}` }) });
    // (first a login that does for two requests, and a renewal that uses up its token: only then does a second one wait)
    for (const path of ["/api/shop", "/api/news"]) void get(path);
    void fetch("/api/session", renewal());
    await clock.advance(1000);
    const before = made;
    const both = renewal();
    const answers: Promise<unknown>[] = [];
    rt.user({ kind: "click", target: 'button "Open"', clicks: 1 }, () => {
      for (const path of ["/api/me", "/api/cart"]) answers.push(get(path).then(() => fetch("/api/session", both)).then((r) => r.json()).then(({ id }) => ({ id })));
    });
    await clock.advance(5000);
    return { made: made - before, answers: await Promise.all(answers) };
  };
  return { clock, rt, g, loads, arrive: () => arrive(), fail: (e: Error) => fail(e), renew };
}

describe("the situation code arrives after the first load", () => {
  it("an app's own decider: untouched until it is here, the same decisions after", async () => {
    const s = app();
    expect(s.loads).toHaveBeenCalledTimes(1); // a decider that is ready asks for it at once
    const before = await s.renew();
    expect(before).toEqual({ made: 2, answers: [{ id: 2 }, { id: undefined }] }); // as without GenClass
    expect(s.rt.decisions()).toEqual([]);
    let ready = false;
    void s.rt.ready.then(() => (ready = true));
    await drain();
    expect(ready).toBe(false); // `await rt.ready` means: it decides from here on
    s.arrive();
    await drain();
    expect(ready).toBe(true);
    expect((await s.renew()).made).toBe(1);
    expect(s.rt.decisions().map((d) => d.ran)).toContain("coalesce");
    expect(s.loads).toHaveBeenCalledTimes(1);
    s.rt.destroy();
  });

  it("a file that cannot load: the app as without GenClass, one warning, ask() says why", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const s = app({ report: undefined });
    s.fail(new Error("blocked by CSP"));
    await drain();
    for (let i = 1; i <= 2; i++) expect((await s.renew()).made).toBe(2);
    expect(s.rt.decisions()).toEqual([]);
    const said = warn.mock.calls.filter((c) => /could not load \(blocked by CSP\)/.test(String(c[0])));
    expect(said).toHaveLength(1);
    expect(s.loads).toHaveBeenCalledTimes(1); // not asked for again and again
    await expect(s.rt.ready).rejects.toThrow("blocked by CSP");
    await expect(s.rt.ask({ type: "noul", instructions: "busy?" })).rejects.toMatchObject({ name: "GenClassUnavailableError" });
    expect(s.rt.situation().facts).toEqual([]); // the devtools' view: no error either
    s.rt.destroy();
  });

  it("situation() and ask() before it is here: a note, and an answer once it came", async () => {
    const s = app();
    const early = s.rt.situation("request");
    expect(early).toMatchObject({ trigger: "request", facts: [], actions: [], salient: false });
    expect(String(early.state.trigger)).toMatch(/still loading/);
    const asked = s.rt.ask({ type: "noul", instructions: "busy?" });
    await drain();
    s.arrive();
    expect(await asked).toMatchObject({ type: "noul" });
    expect(s.rt.situation().state).toHaveProperty("app");
    s.rt.destroy();
  });

  it("Reflex brings its own copy: no second file; where its chunk fails, the file comes with the text model", async () => {
    for (const blocked of [false, true]) {
      if (blocked) reflexRegistry.loader = () => Promise.reject(new Error("blocked"));
      else reflexRegistry.loader = () => Promise.resolve(chunk as ReflexChunk);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const text = new ScriptedDecider(defaultScript({ request: { diagnosis: "duplicate", action: "coalesce" } }));
      const provider = new ReflexProvider(() => text);
      const s = app({ mode: "heal" }, provider);
      provider.rt = s.rt;
      if (blocked) await vi.waitFor(() => expect(s.loads).toHaveBeenCalled());
      if (blocked) s.arrive();
      await s.rt.ready;
      expect(s.loads).toHaveBeenCalledTimes(blocked ? 1 : 0);
      expect((await s.renew()).made).toBe(1);
      s.rt.destroy();
    }
  });

  it("a decider that says it has senses and is ready at once: they bring the code, else its file loads", async () => {
    const make = (): DecisionProvider => Object.assign(new ScriptedDecider(defaultScript({ request: { diagnosis: "duplicate", action: "coalesce" } })), { senses: true });
    // the real-app recorder (realapps/src/world/probe.ts) installs the senses while GenClass starts: nothing is missed
    const s = app({ plugins: [{ name: "recorder", setup: (api: { runtime: RuntimeImpl }) => api.runtime.useSenses(chunk.SENSES) }] }, make());
    expect((await s.renew()).made).toBe(1);
    s.rt.destroy();
    const t = app({}, make());
    expect(t.loads).toHaveBeenCalledTimes(1);
    t.arrive();
    await drain();
    expect((await t.renew()).made).toBe(1);
    t.rt.destroy();
  });

  it("nothing loads for a lazy model until something happens, nor while GenClass is off", async () => {
    const status: ModelStatus = { state: "off" };
    const lazy = (): DecisionProvider => ({ status: { ...status }, ready: vi.fn(() => Promise.resolve()), evaluate: () => Promise.reject(new Error("no")) });
    const d = lazy();
    const s = app({}, d);
    expect(s.loads).not.toHaveBeenCalled();
    await s.renew(); // the first thing to judge asks for the code, the model still waits for a salient one
    expect(s.loads).toHaveBeenCalledTimes(1);
    expect(d.ready).not.toHaveBeenCalled();
    s.arrive();
    await drain();
    await s.renew();
    expect(d.ready).toHaveBeenCalled();
    s.rt.destroy();
    for (const enabled of [false, () => false, () => new Promise<boolean>(() => undefined)]) {
      const off = app({ enabled });
      await off.renew();
      expect(off.loads).not.toHaveBeenCalled();
      off.rt.destroy();
    }
  });
});
