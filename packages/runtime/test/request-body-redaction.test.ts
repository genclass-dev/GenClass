// @vitest-environment happy-dom
// The short summary of a small JSON request body (src/observe/fetch.ts bodyInfo) is part of the text the model reads.
// It is redacted by key name, and by value: what a password, card or one-time-code input holds or held is redacted
// under any key (the values are known to React discovery, src/discover/react.ts).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./discover-register.js"; // registers autoState (the zero-code entries do this)
import { createRuntime } from "../src/index.js";
import { bodyInfo } from "../src/observe/fetch.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { defaultRedact, describe as summary } from "../src/util.js";
import { defaultScript, drain, FakeClock, FakeServer, ScriptedDecider } from "./helpers.js";
import { loadReact, type ReactMods } from "./discover-react-load.js";

const G = globalThis as unknown as Record<string, unknown>;
const OFF = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };
let nativeFetch: unknown;
let clock: FakeClock;
let decider: ScriptedDecider;
let rt: RuntimeImpl;
let R: ReactMods;
let unmount = () => {};

beforeEach(() => {
  delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  nativeFetch = G.fetch;
  clock = new FakeClock();
  const server = new FakeServer(clock);
  server.on("POST", "/api/account", { status: 502, body: {}, latency: 20 });
  G.fetch = server.fetch;
  decider = new ScriptedDecider(defaultScript());
  rt = createRuntime({ clock, global: G, decider, mode: "guard", triage: "always", report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
  R = loadReact(true);
});

afterEach(async () => {
  unmount();
  rt.destroy();
  G.fetch = nativeFetch;
  document.body.innerHTML = "";
  await drain();
});

/**
 * A form with one input of these attributes: `value` is typed into it, then `body` is posted and the server fails.
 * Returns what the model was asked and what the history keeps.
 */
async function send(input: Record<string, string>, value: string, body: unknown): Promise<{ model: string; history: string }> {
  const h = R.React.createElement;
  function Account() {
    const [v, setV] = R.React.useState("");
    return h("form", null, h("input", { ...input, value: v, onChange: (e: { target: { value: string } }) => setV(e.target.value) }));
  }
  const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => root.unmount();
  root.render(h(Account));
  await drain(8);
  const el = document.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await drain(8);
  void (G.fetch as typeof fetch)("http://app.test/api/account", { method: "POST", body: JSON.stringify(body) }).catch(() => {});
  await clock.advance(1000);
  const asked = decider.calls.find((c) => c.trigger === "failure");
  expect(asked, "the model is asked about the failed request").toBeDefined();
  return { model: JSON.stringify(asked!.state), history: JSON.stringify(rt.history()) };
}

const PASSWORD = "hunter2-battery";

describe("request body summary (CONTRACT §5: values are redacted)", () => {
  it("a key that names a secret is redacted, an ordinary value is shown", async () => {
    const t = await send({ type: "password" }, PASSWORD, { password: PASSWORD, plan: "basic" });
    for (const text of Object.values(t)) {
      expect(text).not.toContain(PASSWORD);
      expect(text).toContain("password: [redacted]");
      expect(text).toContain("basic");
    }
  });

  const cases: [string, Record<string, string>, string, unknown][] = [
    ["a password", { type: "password" }, PASSWORD, { current: PASSWORD, plan: "basic" }],
    ["a card number", { autoComplete: "cc-number" }, "4242424242424242", { pan: "4242424242424242", plan: "basic" }],
    ["a one-time code", { autoComplete: "one-time-code" }, "493817", { value: "493817", plan: "basic" }],
    ["a password one object down", { type: "password" }, PASSWORD, { data: { current: PASSWORD }, plan: "basic" }],
  ];
  it.each(cases)("%s under an ordinary key is redacted", async (_, input, value, body) => {
    const t = await send(input, value, body);
    for (const text of Object.values(t)) {
      expect(text).not.toContain(value);
      expect(text).toContain(": [redacted]");
      expect(text).toContain("basic");
    }
  });

  it("a request without such a value keeps its text, letter for letter, also after a field held one", async () => {
    await send({ type: "password" }, PASSWORD, { current: PASSWORD });
    const host = { redact: () => defaultRedact, uniqueId: () => "u1" };
    const of = (body: unknown) => bodyInfo(JSON.stringify(body), host).summary;
    expect(of({ current: PASSWORD })).toBe("{current: [redacted]}");
    for (const body of [{ qty: 2, sku: "A-1", price: 4999.5, gift: false, note: null }, [5000], [{ id: 7 }, { id: 8 }], ["a", "b"], { q: "hunter", tags: ["x", "y"], at: { x: 1200 } }, { password: "x", token: "t" }, { id: 1, toString: "x" }, {}, []])
      expect(of(body), JSON.stringify(body)).toBe(summary(body, "body", defaultRedact, 60));
    expect(bodyInfo("not json", host).summary).toBe("8 bytes");
  });
});
