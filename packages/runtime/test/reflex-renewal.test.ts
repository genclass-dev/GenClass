// The one write that Reflex merges: a login that ran out, so that each part of a page is refused and renews it, where the
// second renewal ends the first one's session. Only at an address where every renewal on this page used up its token.
// Network that ships, injected clock. Then what is no renewal, with a decider that takes every merge it is offered.
import { describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { renews, usedUp } from "../src/observe/renewal.js";
import { SENSES } from "../src/reflex/senses.js";
import { ReflexProvider } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { FakeClock, FakeServer, makeGlobal } from "./helpers.js";
import { Skips } from "./reflex-press-page.js";

const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: true };
const nobody = () => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }) as never;
const PARTS = ["/api/me", "/api/cart", "/api/news"];

const login = (n: number) => `rt_${n}f8c2e91b7d40a6e3`;
/**
 * once: a renewal uses up the token it is made with, and showing that one again ends the session.
 * stays: the token stays good, and the pass that comes back opens one door only, so each part needs its own.
 * cookie: as `stays`, with the login in a cookie, where the page shows no token at all.
 * late: as `stays`, with a new token each time while the old one is still taken.
 * grace: as `late`, and the pass opens every door until it runs out.
 */
type Login = "once" | "stays" | "cookie" | "late" | "grace";
type Body = Record<string, unknown>;
/** What is sent and what comes back: [body with the refresh token r, answer with the pass a and the next refresh token r]. */
const SHAPES: Record<string, [(r: string) => BodyInit, (a: string, r: string) => Body]> = {
  plain: [(r) => JSON.stringify({ refresh: r }), (access, refresh) => ({ access, refresh })],
  nested: [(r) => JSON.stringify({ refreshToken: r }), (a, r) => ({ access: { token: a, expires: "2026-12-26T09:00:00Z" }, refresh: { token: r, expires: "2027-01-26T09:00:00Z" } })],
  oauth: [(r) => new URLSearchParams({ grant_type: "refresh_token", refresh_token: r, client_id: "shop-web-0123456789" }), (access_token, refresh_token) => ({ access_token, refresh_token, token_type: "Bearer" })],
  graphql: [(r) => JSON.stringify({ query: "mutation Renew($refreshToken: String!) { renew(refreshToken: $refreshToken) { accessToken refreshToken } }", variables: { refreshToken: r } }), (accessToken, refreshToken) => ({ data: { renew: { accessToken, refreshToken } } })],
  long: [(r) => JSON.stringify({ refreshToken: r }), (accessToken, refreshToken) => ({ accessToken, refreshToken, rights: Array.from({ length: 2000 }, (_, i) => `right ${i}`) })],
};
/** The refresh token somewhere in a body. */
const tokenIn = (x: unknown): string => /rt_\d+f8c2e91b7d40a6e3/.exec(ArrayBuffer.isView(x) ? new TextDecoder().decode(x) : String(x))?.[0] ?? "";

interface Visit {
  presses?: number;
  kind?: Login;
  get?: boolean;
  rounds?: number;
  shape?: string;
  /** No renewal was seen on this page before. */
  first?: boolean;
  /** The app can break a renewal off. */
  signal?: boolean;
}
/** How often the login is renewed when `latencies.length` parts of a page are refused, and how many of them load after it. */
async function renewed(mode: "observe" | "guard" | "heal", latencies: number[], slow: number, o: Visit = {}): Promise<[renewals: number, loaded: number]> {
  const { presses = 1, kind = "once", get: byGet, rounds = 1, shape = "plain", first, signal } = o;
  const [body, answer] = SHAPES[shape];
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const shown: string[] = [];
  const asked: string[] = [];
  const g = makeGlobal(server, {
    fetch: (url: string, init?: RequestInit) => {
      if (/session/.test(url)) shown.push(tokenIn(init?.body));
      else asked.push(new Headers(init?.headers).get("authorization") ?? "");
      return server.fetch(url, init as never);
    },
  });
  const provider = new ReflexProvider(nobody);
  const rt = createRuntime({ clock, global: g, decider: provider, mode, report: "silent", telemetry: false, observe: OBSERVE } as never) as RuntimeImpl;
  provider.rt = rt;
  await rt.ready;
  const fetch = g.fetch as typeof globalThis.fetch;
  let [n, all, loaded, good, over, held] = [0, 0, 0, login(0), false, login(0)];
  const passes = new Set<string>();
  latencies.forEach((latency, i) =>
    server.on("GET", PARTS[i], () => {
      const pass = asked.at(-1)!;
      const ok = !over && passes.has(pass);
      if (ok && kind !== "once" && kind !== "grace") passes.delete(pass);
      return { status: ok ? 200 : 401, body: {}, latency };
    }),
  );
  server.on(byGet ? "GET" : "POST", "/api/session", () => {
    n++;
    all++;
    if (kind === "once") {
      if (shown.at(-1) !== good) return (over = true), { status: 401, body: {}, latency: slow };
      good = login(all);
    }
    if (kind === "late" || kind === "grace") good = login(all);
    passes.add(`p${all}`);
    return { body: kind === "cookie" ? { access: `p${all}` } : answer(`p${all}`, good), latency: slow };
  });
  let access = "p0";
  const get = (path: string) => fetch(path, { headers: { Authorization: access } });
  const load = async (path: string) => {
    if ((await get(path)).status !== 401) return void loaded++;
    const r = await fetch("/api/session", byGet ? {} : { method: "POST", body: kind === "cookie" ? "{}" : body(held), ...(signal && { signal: new AbortController().signal }) });
    if (!r.ok) return;
    const got = await r.text();
    held = tokenIn(got) || held;
    access = /"(p\d+)"/.exec(got)![1];
    if ((await get(path)).ok) loaded++;
  };
  await clock.advance(1500);
  // one part alone, so that the page has seen a renewal
  if (!first) {
    rt.user({ kind: "click", target: 'button "Me"', clicks: 1 }, () => void load(PARTS[0]));
    await clock.advance(3000);
    void load(PARTS[1]);
    await clock.advance(1000);
    expect([n, loaded]).toEqual([kind === "once" || kind === "grace" ? 1 : 2, 2]);
    [n, loaded] = [0, 0];
  }
  const each = latencies.length / presses;
  for (let round = 0; round < rounds; round++) {
    passes.clear();
    for (let i = 0; i < presses; i++) rt.user({ kind: "click", target: 'button "Open"', clicks: 1 }, () => latencies.slice(i * each, (i + 1) * each).forEach((_, k) => void load(PARTS[i * each + k])));
    await clock.advance(5000);
  }
  rt.destroy();
  return [n, loaded];
}

const CASES: [number[], number][] = [[[80, 80], 300], [[80, 95], 300], [[80, 140], 300], [[60, 100], 600], [[80, 80, 90], 300], [[80, 110, 120], 300]];
for (const mode of ["guard", "heal"] as const) {
  it(`${mode}: a login that several parts of a page renew at once is renewed once, and all of them load`, async () => {
    for (const [latencies, slow] of CASES) {
      expect((await renewed("observe", latencies, slow))[1]).toBeLessThan(latencies.length);
      expect([latencies, await renewed(mode, latencies, slow)]).toEqual([latencies, [1, latencies.length]]);
    }
  });
  it(`${mode}: however the token is sent and comes back`, async () => {
    for (const shape in SHAPES) expect([shape, await renewed(mode, [80, 95], 300, { shape })]).toEqual([shape, [1, 2]]);
  });
  it(`${mode}: where the token or the old one stays good and a pass opens one call, or no token is seen, each part gets the renewal it asked for`, async () => {
    for (const o of [{ kind: "stays" }, { kind: "late" }, { kind: "cookie" }, { kind: "cookie", get: true }, { kind: "stays", rounds: 3 }, { kind: "stays", first: true }] as Visit[])
      for (const [latencies, slow] of CASES) {
        const each = latencies.length * (o.rounds ?? 1);
        expect([o, latencies, await renewed(mode, latencies, slow, o)]).toEqual([o, latencies, [each, each]]);
      }
  });
  it(`${mode}: before a renewal was seen on this page, or where the app can break the first one off, nothing waits: as without GenClass`, async () => {
    for (const o of [{ first: true }, { signal: true }]) for (const [latencies, slow] of CASES) expect(await renewed(mode, latencies, slow, o)).toEqual(await renewed("observe", latencies, slow, o));
  });
}

it("a server that was seen to take one token twice: nothing waits there any more", async () => {
  expect(await renewed("heal", [80, 95], 300, { kind: "grace", first: true, rounds: 3 })).toEqual([6, 6]);
  expect((await renewed("heal", [80, 95], 300, { kind: "grace" }))[1]).toBe(2);
});

it("also when two presses found it out", async () => {
  expect((await renewed("observe", [80, 95], 300, { presses: 2 }))[0]).toBe(2);
  expect(await renewed("heal", [80, 95], 300, { presses: 2 })).toEqual([1, 2]);
});

describe("what the answer to a renewal says of the token it was made with", () => {
  const [a, b, c] = [login(1), login(2), login(3)];
  const j = JSON.stringify;
  const form = new FormData();
  form.append("refresh_token", a);
  it.each([
    ["another one under the same name", j({ refresh: a }), j({ access: c, refresh: b }), true],
    ["in another spelling, deeper, in bytes", j({ refresh_token: a }), new TextEncoder().encode(j({ data: { tokens: { refreshToken: b } } })).buffer, true],
    ["a pair of objects", j({ refreshToken: a }), j({ access: { token: c }, refresh: { token: b } }), true],
    ["a form", `grant_type=refresh_token&refresh_token=${a}&client_id=${a}`, j({ refresh_token: b, client_id: a }), true],
    ["URLSearchParams", new URLSearchParams({ refresh_token: a }), j({ refresh_token: b }), true],
    ["FormData", form, j({ refresh_token: b }), true],
    ["beside the old pass", j({ accessToken: c, refreshToken: a }), j({ accessToken: c + 1, refreshToken: b }), true],
    ["short, but called a refresh token", j({ refresh_token: "xkqzvbnmplok" }), j({ refresh_token: "aswedfrtghyu" }), true],
    ["the same one", j({ refresh: a }), j({ access: c, refresh: a }), false],
    ["the same one under another name, beside another service's", j({ refreshToken: a }), j({ token: a, drive: { refreshToken: b } }), false],
    ["only a new pass", j({ accessToken: b, refreshToken: a }), j({ accessToken: c }), false],
    ["a new pass from a mutation that is called refreshToken", j({ variables: { refreshToken: a } }), j({ data: { refreshToken: { token: b } } }), false],
    ["no text", j({ refresh: a }), "", false],
    ["no JSON", j({ refresh: a }), '{refresh: "', false],
    ["too long to read", j({ refresh: a }), j({ refresh: b, more: "x".repeat(300_000) }), false],
    ["refused, which GraphQL says in a 200", j({ refresh: a }), j({ errors: [{ message: "Please sign in" }], data: null }), undefined],
    ["refused, in bytes", j({ refresh: a }), new TextEncoder().encode(j({ error: "invalid_grant" })).buffer, undefined],
  ])("%s", (_, sent, answer, spent) => expect(usedUp(sent, answer)).toBe(spent));
  it.each([
    ["nothing sent", undefined],
    ["a bare token", j({ token: a })],
    ["an order that has nothing to do with it", j({ sku: "lamp-brass-2024-eu", quantity: 1, _csrf: a })],
    ["a page to refresh", j({ refresh: true, refreshAt: "2026-12-26T09:00:00Z", refreshId: a })],
    ["a word that is no token", j({ refresh: "every five minutes" })],
    ["a Blob, which is not read", new Blob([j({ refresh: a })])],
  ])("no renewal at all: %s", (_, sent) => {
    expect(renews(sent)).toBe(false);
    expect(usedUp(sent, j({ token: b, refresh: b }))).toBeUndefined();
  });
});

describe("what is no renewal is sent, however alike", () => {
  type Send = (path: string, token?: string) => Promise<Response>;
  /** What the server did after a click, on a page that saw a renewal use up its token: requests it took, those it refused, logins it renewed. A login is good after `good` renewals, or 50 ms after the click when another tab renews it (0). */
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
    server.on("POST", "/api/session", () => (did.renewed++, { body: { refresh: login(did.renewed) }, latency: 300 }));
    const send: Send = (path, token) => (g.fetch as typeof globalThis.fetch)(path, { headers: { Authorization: `Bearer ${token}` }, ...(/row|session/.test(path) && { method: "POST", body: /row/.test(path) ? "Coffee" : JSON.stringify({ refresh: login(0) }) }) });
    void send("/api/session");
    server.on("GET", "/api/shop", { body: {}, latency: 20 });
    server.on("GET", "/api/news", { body: {}, latency: 20 });
    for (const path of ["/api/shop", "/api/news"]) void send(path, "old");
    await clock.advance(1500 - clock.t);
    did.renewed = 0;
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
