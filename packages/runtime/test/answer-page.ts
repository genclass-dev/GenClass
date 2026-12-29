// The page of test/two-callers.test.ts, for answer-for-two.test.ts: the fake clock, the fake server, the network that ships.
import { createRuntime } from "../src/index.js";
import { SENSES } from "../src/reflex/senses.js";
import { ReflexProvider } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import type { SubjectSpec } from "../src/situation/env.js";
import type { OpRec } from "../src/trace/ops.js";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { choice, drain, FakeClock, FakeServer, ScriptedDecider } from "./helpers.js";

const G = globalThis as unknown as Record<string, unknown>;
const real = { fetch: G.fetch };
const nobody = () => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }) as never;
let rt: RuntimeImpl | undefined;
let later = 0;

export type Mode = "observe" | "guard" | "heal";
export interface Got {
  path: string;
  body: string;
  headers: Headers;
  t: number;
}
export interface Page {
  clock: FakeClock;
  server: FakeServer;
  rt: RuntimeImpl;
  seen: Got[];
  got(path: string): Got[];
}

export async function page(html: string, mode: Mode, who: "reflex" | "scripted" = "reflex", more: Record<string, unknown> = {}): Promise<Page> {
  const clock = new FakeClock();
  clock.t = later += 1_000_000;
  const server = new FakeServer(clock);
  const seen: Got[] = [];
  server.on("GET", "/api/me", { body: { ok: true }, latency: 90 });
  G.fetch = (u: string, i: RequestInit = {}) => {
    seen.push({ path: `${i.method ?? "GET"} ${u}`, body: String(i.body ?? ""), headers: new Headers(i.headers), t: clock.now() });
    return server.fetch(u, i as never);
  };
  document.body.innerHTML = html;
  const script = (r: EvaluateRequest, op?: OpRec): Record<string, Answer> => {
    const all = (k: string) => Object.keys((r.questions[k] as { criteria: Record<string, string> } | undefined)?.criteria ?? {});
    const [kinds, offered] = [all("diagnosis"), all("action")];
    const merge = offered.includes("coalesce") && /token|checkouts/.test(op?.name ?? "");
    return { diagnosis: choice(merge ? "duplicate" : "expected", kinds), ...(offered.length ? { action: choice(merge ? "coalesce" : offered[0], offered) } : {}) };
  };
  const provider = new ReflexProvider(nobody);
  const decider = who === "reflex" ? provider : Object.assign(new ScriptedDecider(script), { senses: true, now: (r: EvaluateRequest, x: { spec: SubjectSpec }) => script(r, (x.spec as { op?: OpRec }).op) });
  rt = createRuntime({
    clock,
    global: globalThis,
    decider,
    mode,
    report: "silent",
    telemetry: false,
    observe: { fetch: true, xhr: false, user: true, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: true, untrustedEvents: true },
    // (whether a second press is heard at all is another question, asked first: test/reflex-double-click.test.ts)
    policy: { deny: ["skip"] },
    ...more,
  } as never) as RuntimeImpl;
  if (who === "reflex") provider.rt = rt;
  else rt.useSenses(SENSES);
  await rt.ready;
  void (G.fetch as typeof fetch)("/api/me");
  await clock.advance(1500);
  return { clock, server, rt, seen, got: (p) => seen.filter((x) => x.path === p) };
}

export const close = async (): Promise<void> => {
  rt?.destroy();
  rt = undefined;
  Object.assign(G, real);
  document.body.innerHTML = "";
  await drain();
};

export const $ = (id: string): HTMLElement => document.getElementById(id)!;
export const click = (el: string | Element, at: MouseEventInit = {}): boolean => (typeof el === "string" ? $(el) : el).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, composed: true, detail: 1, ...at }));
export const post = (path: string, body?: unknown, more: RequestInit = {}): Promise<Response> => (G.fetch as typeof fetch)(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...more });
export const get = (path: string): Promise<Response> => (G.fetch as typeof fetch)(path);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const ok = async (r: Response | Promise<Response>): Promise<any> => {
  const x = await r;
  if (!x.ok) throw new Error(`HTTP ${x.status}`);
  return x.json();
};
/** Something whose cause nothing tells (IndexedDB, WebCrypto, a frame, a lazy chunk): the clock's own timer stands for it. */
export const lost = (p: Page, ms = 8): Promise<void> => new Promise<void>((r) => p.clock.setTimeout(r, ms));
