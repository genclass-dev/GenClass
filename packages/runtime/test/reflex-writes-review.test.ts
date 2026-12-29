// What a review of the failed writes (src/reflex/writes.ts) found: repeats without an answer, GenClass switched off, large and binary bodies.
import { describe, expect, it, vi } from "vitest";
import { SENSES } from "../src/reflex/senses.js";
import { defaultScript, setup } from "./helpers.js";
import type { CreateOptions } from "../src/types.js";

const BAD = { status: 503, body: { error: "busy" }, headers: { "retry-after": "0.1" }, latency: 20 };

function app(o: Partial<CreateOptions> = {}) {
  const win = new EventTarget();
  const s = setup({
    mode: "heal",
    triage: "always",
    script: defaultScript({ failure: { diagnosis: "transient", action: "retry" } }),
    extraGlobal: { navigator: { onLine: true }, addEventListener: win.addEventListener.bind(win), removeEventListener: win.removeEventListener.bind(win) },
    ...o,
  });
  Object.assign(s.decider, { senses: true });
  s.rt.useSenses(SENSES);
  // the app has read what it writes
  const read = async () => {
    s.server.on("GET", "/api/items/1", { status: 200, body: { id: 1, name: "a" }, latency: 0 });
    void s.fetch("/api/items/1");
    await s.clock.advance(0);
  };
  const go = (method: string, path: string, body?: BodyInit, key?: string) => {
    const out: { status?: number; at?: number; error?: string } = {};
    s.fetch(path, { method, ...(body === undefined ? {} : { body }), ...(key && { headers: { "idempotency-key": key } }) }).then(
      (r) => ((out.at = s.clock.now()), (out.status = r.status)),
      (e: Error) => ((out.at = s.clock.now()), (out.error = e.name)),
    );
    return out;
  };
  return { ...s, go, read };
}

describe("a repeat the server never answers", () => {
  it("does not keep the failure from the app: it hears the 503 within the 8 s the repeats may take, and a little", async () => {
    const a = app();
    await a.read();
    // a proxy says 503, then its upstream takes connections and says nothing (a deploy, an overload)
    a.server.on("PUT", "/api/items/1", ({ n }) => (n === 1 ? BAD : { status: 200, body: {}, latency: 1e9 }));
    const r = a.go("PUT", "/api/items/1", '{"name":"b"}');
    await a.clock.advance(5 * 60_000);
    expect(r).toMatchObject({ status: 503 });
    expect(r.at!).toBeLessThan(15_000);
  });

  it("nor after GenClass is taken off the page", async () => {
    const a = app();
    await a.read();
    a.server.on("PUT", "/api/items/1", ({ n }) => (n === 1 ? BAD : { status: 200, body: {}, latency: 1e9 }));
    const r = a.go("PUT", "/api/items/1", '{"name":"b"}');
    await a.clock.advance(1000);
    a.rt.destroy();
    await a.clock.advance(60_000);
    expect(r).toMatchObject({ status: 503 });
  });
});

describe("GenClass is switched off while a write is being sent again", () => {
  // INTERCEPTION.md: "`enabled` … turning false: pass-through: held subjects released, nothing decided";
  // "`rt.pause()`: nothing is held or acted on until `rt.resume()`"
  const switches: [string, (a: ReturnType<typeof app>, flag: { set(v: boolean): void }) => void][] = [
    ["rt.pause()", (a) => a.rt.pause()],
    ["the app's `enabled` flag turning false", (_a, f) => f.set(false)],
    ['rt.setMode("observe")', (a) => a.rt.setMode("observe")],
  ];
  for (const [name, off] of switches)
    it(`${name}: the app gets its failure and nothing more is sent`, async () => {
      let on = true;
      const subs = new Set<(v: boolean) => void>();
      const flag = { get: () => on, subscribe: (f: (v: boolean) => void) => (subs.add(f), () => void subs.delete(f)), set: (v: boolean) => ((on = v), subs.forEach((f) => f(v))) };
      const a = app({ enabled: flag as never });
      await a.read();
      a.server.on("PUT", "/api/items/1", () => BAD);
      const r = a.go("PUT", "/api/items/1", '{"name":"b"}');
      await a.clock.advance(100); // failed; the first repeat is due in 340 ms
      expect(a.server.log).toHaveLength(2); // (the read, and the write)
      const sent = a.server.log.length;
      off(a, flag);
      await a.clock.advance(20_000);
      expect({ status: r.status, sends: a.server.log.length }).toEqual({ status: 503, sends: sent });
    });
});

describe("large binary bodies", () => {
  for (const mode of ["observe", "heal"] as const) {
    it(`${mode}: an upload that went well is not decoded as text on the main thread`, async () => {
      const a = app({ mode });
      a.server.on("PUT", "/files/1", { status: 200, body: {}, latency: 20 });
      const bytes = new Uint8Array(5 * 1024 * 1024).fill(200);
      const decode = vi.spyOn(TextDecoder.prototype, "decode");
      try {
        const r = a.go("PUT", "/files/1", bytes);
        await a.clock.advance(1000);
        expect(r.status).toBe(200);
        const most = Math.max(0, ...decode.mock.calls.map(([b]) => (b as Uint8Array | undefined)?.byteLength ?? 0));
        expect(most).toBeLessThanOrEqual(1024 * 1024);
      } finally {
        decode.mockRestore();
      }
    });

    it(`${mode}: the parts of an upload in pieces are not kept in memory once they were sent`, async () => {
      const a = app({ mode });
      for (let i = 0; i < 20; i++) a.server.on("PUT", `/files/1/${i}`, { status: 200, body: {}, latency: 20 });
      for (let i = 0; i < 20; i++) {
        a.go("PUT", `/files/1/${i}`, new Uint8Array(5 * 1024 * 1024).fill(200));
        await a.clock.advance(100);
      }
      await a.clock.advance(10 * 60_000); // an idle page, ten minutes later
      const { writes } = a.rt as unknown as { writes: { recs: { body(): unknown }[] } };
      const kept = writes.recs.reduce((n, r) => n + ((r.body() as Uint8Array | undefined)?.byteLength ?? 0), 0);
      expect(kept / 1024 / 1024).toBeLessThan(5);
    });
  }
});

describe("two writes with different binary bodies to one address", () => {
  const bytes = (b: number, last: number) => Uint8Array.from({ length: 64 }, (_, i) => (i === 63 ? last : b)); // (a mask, samples, an encrypted note)
  const bodies: [string, () => [BodyInit, BodyInit]][] = [
    ["Blobs of one size and type", () => [new Blob([bytes(1, 2)]), new Blob([bytes(3, 4)])]],
    ["typed arrays that differ in bytes over 127", () => [bytes(200, 201), bytes(210, 211)]],
  ];
  for (const [name, make] of bodies)
    it(`${name}: the second is sent too while the first is being sent again`, async () => {
      const a = app();
      a.server.on("POST", "/api/mask/1", ({ n }) => (n === 1 ? BAD : { status: 200, body: {}, latency: 400 }));
      const [one, two] = make();
      const first = a.go("POST", "/api/mask/1", one, "k1");
      await a.clock.advance(600); // failed at 20 ms, the repeat left at 420 ms and is on its way
      expect(a.server.log).toHaveLength(2);
      const second = a.go("POST", "/api/mask/1", two, "k2");
      await a.clock.advance(20_000);
      expect({ first: first.status, second: second.status, sends: a.server.log.length }).toEqual({ first: 200, second: 200, sends: 3 });
    });
});
