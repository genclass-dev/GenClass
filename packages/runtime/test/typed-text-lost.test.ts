// Text the visitor typed is known as theirs when the app keeps it in another form (src/situation/content.ts, `holdsTyped`).
import { describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { ReflexProvider } from "../src/reflex/start.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { FakeClock, FakeServer, makeGlobal } from "./helpers.js";

const nobody = () => ({ status: { state: "off" }, ready: () => Promise.reject(new Error("none")), evaluate: () => Promise.reject(new Error("none")) }) as never;
const OBSERVE = { fetch: true, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: true };

/** An editor that saves as one types and shows the answer; the visitor goes on typing while the last save is under way. */
async function lost([first, second, third]: string[], keep: (s: string) => string): Promise<{ text: string; found: string[] }> {
  const clock = new FakeClock();
  const server = new FakeServer(clock);
  const g = makeGlobal(server, { setTimeout: (f: () => void, ms: number) => clock.setTimeout(f, ms), clearTimeout: (h: unknown) => clock.clearTimeout(h) });
  const provider = new ReflexProvider(nobody);
  const rt = createRuntime({ clock, global: g, decider: provider, mode: "observe", detect: "possible", report: "silent", telemetry: false, observe: OBSERVE } as never) as RuntimeImpl;
  provider.rt = rt;
  await rt.ready;
  const found: string[] = [];
  rt.on("detect", (d) => found.push(`${d.diagnosis} ${d.detection}`));
  const note = rt.atom("note", { text: "", saved: 0 });
  server.on("PUT", "/api/note", ({ body }) => ({ body: { text: JSON.parse(body!).text }, latency: 500 }));
  const type = (v: string, save = true) =>
    rt.user({ kind: "type", target: 'textbox "Note"', value: v }, () => {
      note.set((x) => ({ ...x, text: keep(v) }));
      if (save)
        void (g.fetch as typeof fetch)("/api/note", { method: "PUT", body: JSON.stringify({ text: keep(v) }) })
          .then((r) => r.json())
          .then((n: { text: string }) => note.set((x) => ({ text: n.text, saved: x.saved + 1 })));
    });
  for (let i = 0; i < 3; i++) {
    type(first);
    await clock.advance(1500);
  }
  type(second);
  await clock.advance(200);
  type(third, false);
  await clock.advance(3000);
  const text = note.get().text;
  rt.destroy();
  return { text, found };
}

const same = (s: string) => s;
const html = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

describe("an answer that puts older text over what the visitor typed is told of", () => {
  it.each([
    ["a plain text", ["Tom", "Tom and Jerry", "Tom and Jerry meet"], same],
    ["a rich text, kept as HTML", ["Tom", "Tom and Jerry", "Tom and Jerry meet"], html],
    ["a rich text with an & in it, kept as HTML", ["Tom", "Tom & Jerry", "Tom & Jerry meet"], html],
    ["a date field, kept as an ISO time", ["2026-12-20", "2026-12-21", "2026-12-22"], (s: string) => `${s}T00:00:00.000Z`],
    ["a phone number, kept in the international form", ["0612345678", "0612345679", "0612345670"], (s: string) => `+33${s.slice(1)}`],
  ])("%s", async (_, words, keep) => {
    const r = await lost(words, keep);
    expect(r.text).toBe(keep(words[1])); // (the last thing typed is gone: observe changes nothing)
    expect(r.found).toEqual([expect.stringMatching(/^stale (likely|possible)$/)]);
  });
});
