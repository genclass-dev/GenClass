// The one write that Reflex merges: a login that ran out, so that each part of a page is refused and renews it, where the
// second renewal ends the first one's session. Network that ships, injected clock. Then what is no renewal, with a decider
// that takes every merge it is offered.
import { describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { SENSES } from "../src/reflex/senses.js";
import { ReflexProvider } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { FakeClock, FakeServer, makeGlobal } from "./helpers.js";
import { Skips } from "./reflex-press-page.js";

const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: true };
const nobody = () => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }) as never;
const PARTS = ["/api/me", "/api/cart", "/api/news"];

/** How often the login is renewed when `latencies.length` parts of a page are refused, and how many of them load after it. */
async function renewed(mode: "observe" | "guard" | "heal", latencies: number[], slow: number, presses = 1, requests?: object): Promise<[renewals: number, loaded: number]> {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const g = makeGlobal(server);
  const provider = new ReflexProvider(nobody);
  const rt = createRuntime({ clock, global: g, decider: provider, mode, report: "silent", telemetry: false, observe: OBSERVE, requests } as never) as RuntimeImpl;
  provider.rt = rt;
  await rt.ready;
  const fetch = g.fetch as typeof globalThis.fetch;
  let [ok, n, loaded] = [false, 0, 0];
  latencies.forEach((latency, i) => server.on("GET", PARTS[i], () => ({ status: ok ? 200 : 401, body: {}, latency })));
  server.on("POST", "/api/session", () => ((ok = true), n++, { body: { token: "t" }, latency: slow }));
  const load = async (path: string) => {
    if ((await fetch(path)).status !== 401) return;
    await fetch("/api/session", { method: "POST", body: '{"renew":"r_81"}' }).then((r) => r.json());
    const again = await fetch(path);
    if (again.ok) loaded++;
  };
  await clock.advance(1500);
  const each = latencies.length / presses;
  for (let i = 0; i < presses; i++) rt.user({ kind: "click", target: 'button "Open"', clicks: 1 }, () => latencies.slice(i * each, (i + 1) * each).forEach((_, k) => void load(PARTS[i * each + k])));
  await clock.advance(5000);
  rt.destroy();
  return [n, loaded];
}

const CASES: [number[], number][] = [[[80, 80], 300], [[80, 95], 300], [[80, 140], 300], [[60, 100], 600], [[80, 80, 90], 300], [[80, 110, 120], 300]];
for (const mode of ["guard", "heal"] as const)
  it(`${mode}: a login that several parts of a page renew at once is renewed once, and all of them load`, async () => {
    for (const [latencies, slow] of CASES) {
      expect([latencies, await renewed("observe", latencies, slow)]).toEqual([latencies, [latencies.length, latencies.length]]);
      expect([latencies, await renewed(mode, latencies, slow)]).toEqual([latencies, [1, latencies.length]]);
    }
  });

it("also when two presses found it out", async () => {
  expect(await renewed("observe", [80, 95], 300, 2)).toEqual([2, 2]);
  expect(await renewed("heal", [80, 95], 300, 2)).toEqual([1, 2]);
});

it("an address under requests.protect: every renewal is sent (an access token that is good for one call)", async () => {
  for (const mode of ["guard", "heal"] as const) expect(await renewed(mode, [80, 95], 300, 1, { protect: [/\/session$/] })).toEqual([2, 2]);
});

describe("what is no renewal is sent, however alike", () => {
  type Send = (path: string, token?: string) => Promise<Response>;
  /** What the server did after a click: requests it took, those it refused, logins it renewed. A login is good after `good` renewals, or 50 ms after the click when another tab renews it (0). */
  async function served(good: number, app: (send: Send, later: (f: () => void) => void) => void) {
    const clock = new FakeClock();
    const server = new FakeServer(clock);
    const g = makeGlobal(server);
    const rt = createRuntime({ clock, global: g, decider: Object.assign(new Skips(), { merge: true }), mode: "heal", report: "silent", telemetry: false, observe: OBSERVE } as never) as RuntimeImpl;
    rt.useSenses(SENSES);
    await rt.ready;
    const did = { took: 0, refused: 0, renewed: 0 };
    const answer = () => {
      const ok = good ? did.renewed >= good : clock.t > 1550;
      did[ok ? "took" : "refused"]++;
      return { status: ok ? 200 : 401, body: {}, latency: 80 };
    };
    for (const path of ["/api/me", "/api/cart"]) server.on("GET", path, answer);
    server.on("POST", "/api/rows", answer);
    server.on("POST", "/api/session", () => (did.renewed++, { body: {}, latency: 300 }));
    const send: Send = (path, token) => (g.fetch as typeof globalThis.fetch)(path, { headers: { Authorization: `Bearer ${token}` }, ...(/row|session/.test(path) && { method: "POST", body: "Coffee" }) });
    await clock.advance(1500 - clock.t);
    rt.user({ kind: "click", target: 'button "Import"', clicks: 1 }, () => app(send, (f) => clock.setTimeout(f, 700)));
    await clock.advance(5000);
    rt.destroy();
    return did;
  }
  const again = async (send: Send, path: string, renew = true) => {
    if ((await send(path, "old")).status !== 401) return;
    if (renew) await send("/api/session").then((r) => r.json());
    await send(path, "new");
  };

  it("two equal rows that were refused, sent again once the login is renewed", async () => {
    expect(await served(1, (send) => void [again(send, "/api/rows"), again(send, "/api/rows")])).toEqual({ refused: 2, renewed: 1, took: 2 });
  });
  it("two equal rows that were refused, sent again at once with the login another tab has renewed", async () => {
    expect(await served(0, (send) => void [again(send, "/api/rows", false), again(send, "/api/rows", false)])).toEqual({ refused: 2, renewed: 0, took: 2 });
  });
  it("a renewal because the new login was refused: it does not get that login once more", async () => {
    const app = (send: Send, later: (f: () => void) => void) => (void again(send, "/api/me"), later(() => void again(send, "/api/cart")));
    expect(await served(2, app)).toEqual({ refused: 3, renewed: 2, took: 1 });
  });
});
