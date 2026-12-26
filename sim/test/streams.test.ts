// Message streams with an order (src/net/streams.ts, src/app/features/live.ts): the frames real protocols use, what
// goes wrong with them, what a server sends after a reconnect, and what different apps make of it.

import { describe, expect, it } from "vitest";
import { VirtualLoop } from "../src/loop.js";
import { VirtualServer, Db } from "../src/net/server.js";
import { Codec, FRAMES, hubOf, NO_FAULTS, type Faults, type Sent, type StreamSpec } from "../src/net/streams.js";
import { eventSourceClass } from "../src/run/push.js";
import { runScenario } from "../src/run/runner.js";
import { buildScenario, PAGE_SEEDS } from "../src/world/scenario.js";
import { mini, runBoth, step, testFactory } from "./helpers.js";

const spec = (p: Partial<StreamSpec> = {}): StreamSpec => ({ topic: "t", frame: "plain", scramble: null, marks: { seq: "seq", mid: "id", at: "ts" }, atUnit: "ms", sseId: null, sseEvent: null, batch: 1, onConnect: "nothing", last: 3, over: 0, ready: false, subscribe: false, ack: false, pingMs: 0, seqs: "one", faults: NO_FAULTS, ...p });
const faults = (p: Partial<Faults>): Faults => ({ ...NO_FAULTS, ...p });

/** A server that says "0", "1", ... every 100 ms, and what one client gets: "how i,i". */
async function feed(s: StreamSpec, n: number, more: { ideal?: boolean; leave?: number; back?: number; cursor?: string } = {}): Promise<string[]> {
  const loop = new VirtualLoop();
  const hub = hubOf(new VirtualServer(new Db("num", "t"))).wired({ loop, ideal: !!more.ideal, delay: () => 5 });
  hub.topic(s);
  const got: string[] = [];
  const connect = (cursor: string | null) => hub.get("t")!.open(cursor, (_d: string, x: Sent) => got.push(`${x.how} ${x.at.join()}`), () => got.push("cut"));
  let c = connect(null);
  for (let i = 0; i < n; i++) loop.at(100 * (i + 1), () => hub.publish("t", { text: `${i}` }, `${i}`), "sim");
  if (more.leave !== undefined) loop.at(more.leave, () => c.close(), "sim");
  if (more.back !== undefined) loop.at(more.back, () => void (got.push("back"), (c = connect(more.cursor ?? null))), "sim");
  await loop.runUntil(100 * n + 5000);
  return got;
}

describe("frames", () => {
  it.each(FRAMES)("%s: what goes in comes out, with real names and made-up ones", (frame) => {
    for (const scramble of [null, 77]) {
      const s = spec({ frame, scramble });
      // (the server and the client are two objects, as they are in a visit)
      const [server, client] = [new Codec(s), new Codec(s)];
      const e = { i: 0, seq: 12, mid: "m-12", t: 1500, body: { text: "ok", row: { id: "7", n: 3 } } };
      const data = server.pack([e], 1, "c1");
      const { msgs } = client.open(data);
      expect(msgs).toEqual([{ body: e.body, seq: 12, mid: "m-12" }]);
      if (scramble) expect(data).not.toMatch(/"(text|row|seq|ts)"/);
      expect(client.open(server.own({ type: "ping" }))).toEqual({ type: "ping", msgs: [] });
      expect(client.open(server.own({ type: "snapshot", items: [{ id: "a", v: 1 }] })).items).toEqual([{ id: "a", v: 1 }]);
    }
  });
});

describe("what goes wrong", () => {
  it("copies, words said twice, late ones, lost ones", async () => {
    expect(await feed(spec(), 4)).toEqual(["new 0", "new 1", "new 2", "new 3"]);
    expect(await feed(spec({ faults: faults({ copies: [{ i: 1, ms: 30 }] }) }), 3)).toEqual(["new 0", "new 1", "copy 1", "new 2"]);
    expect(await feed(spec({ faults: faults({ again: [{ i: 1, ms: 30 }] }) }), 3)).toEqual(["new 0", "new 1", "again 1", "new 2"]);
    expect(await feed(spec({ faults: faults({ late: [{ i: 1, by: 2 }] }) }), 5)).toEqual(["new 0", "new 2", "new 3", "late 1", "new 4"]);
    expect(await feed(spec({ faults: faults({ lost: [1] }) }), 3)).toEqual(["new 0", "new 2"]);
    expect(await feed(spec({ faults: faults({ restart: 2 }) }), 3)).toEqual(["new 0", "new 1", "cut"]);
  });
  it("nothing of it in the ideal run", async () => {
    const all = faults({ copies: [{ i: 1, ms: 30 }], again: [{ i: 1, ms: 30 }], late: [{ i: 2, by: 1 }], lost: [0], restart: 3 });
    expect(await feed(spec({ faults: all }), 4, { ideal: true })).toEqual(["new 0", "new 1", "new 2", "new 3"]);
  });
  it.each([
    ["nothing", {}, ["new 4"]],
    ["all", {}, ["replay 0", "replay 1", "replay 2", "replay 3", "new 4"]],
    ["last", {}, ["replay 1", "replay 2", "replay 3", "new 4"]],
    ["since", { cursor: "2" }, ["replay 2", "replay 3", "new 4"]],
    ["since", { cursor: "2", over: 1 }, ["replay 1", "replay 2", "replay 3", "new 4"]],
    ["all", { batch: 3 }, ["replay 0,1,2", "replay 3", "new 4"]],
  ] as const)("after a reconnect the server sends: %s %j", async (onConnect, { cursor, ...more }: { cursor?: string; over?: number; batch?: number }, want) => {
    // away from 250 ms (two were said) to 450 ms (four)
    const got = await feed(spec({ onConnect, ...more }), 5, { leave: 250, back: 450, ...(cursor ? { cursor } : {}) });
    expect(got.slice(got.indexOf("back") + 1)).toEqual(want);
  });
  it("EventSource connects again by itself and says where it was", async () => {
    const loop = new VirtualLoop();
    const hub = hubOf(new VirtualServer(new Db("num", "t"))).wired({ loop, ideal: false, delay: () => 5 });
    hub.topic(spec({ onConnect: "since", sseId: "seq" }));
    const ES = eventSourceClass(loop, hub, false, () => [{ start: 250, end: 420 }], () => 200) as new (u: string) => EventTarget & { readyState: number; onmessage: ((e: MessageEvent) => void) | null };
    const es = new ES("/api/events/t");
    const got: string[] = [];
    es.onmessage = (e) => got.push(`${(JSON.parse(String(e.data)) as { text: string }).text}/${e.lastEventId}`);
    for (const k of ["open", "error"]) es.addEventListener(k, () => got.push(k));
    for (let i = 0; i < 6; i++) loop.at(100 * (i + 1), () => hub.publish("t", { text: `${i}` }, `${i}`), "sim");
    await loop.runUntil(2000);
    expect(got.join(" ")).toBe("open 0/1 1/2 error open 2/3 3/4 4/5 5/6");
  });
});

describe("apps", () => {
  /** A chat that was away from 2 to 3 s; a message every 400 ms. */
  const chat = async (stream: Partial<StreamSpec>, app: Record<string, unknown>) => {
    const { factory } = await testFactory();
    const scn = mini("livelog", { stream: spec({ topic: "t/room", ...stream, faults: { ...NO_FAULTS, drops: [{ start: 2000, end: 3000 }] } }), via: "ws", first: "stream", check: "none", clear: "none", refetch: false, cursor: null, two: false, newest: "bottom", max: 50, backoffMs: 300, own: "echo", onProp: false, ...app }, { steps: [], duration: 6000 });
    const s = scn.features[0]!.spec as { n: { who: string; text: string }; id: string; store: string; f: { list: string } };
    scn.external = Array.from({ length: 12 }, (_, i) => ({ t: 400 * (i + 1), feature: "f0", desc: "", apply: (w: { server: VirtualServer }) => void hubOf(w.server).publish("t/room", { [s.n.who]: "ann", [s.n.text]: `m${i}` }, `${i}`) }));
    const { base, ideal } = await runBoth(scn, factory);
    expect([base.internalErrors, ideal.internalErrors]).toEqual([[], []]);
    const shown = (r: typeof base) => (r.final[s.store] as Record<string, Record<string, string>[]>)[s.f.list]!.map((x) => x[s.n.text]!.slice(1)).join(" ");
    expect(shown(ideal)).toBe("0 1 2 3 4 5 6 7 8 9 10 11");
    return { text: shown(base), names: base.know.writes.filter((w) => w.role === "push").map((w) => w.diag) };
  };
  it("that put what comes again on top show it twice", async () => {
    const r = await chat({ onConnect: "all" }, {});
    expect(r.text).toBe("0 1 2 3 0 1 2 3 4 5 6 7 8 9 10 11");
    expect(r.names.filter((x) => x === "duplicate").length).toBe(4);
  });
  it.each([
    ["clear when the connection opens", { onConnect: "all" }, { clear: "open" }],
    ["clear at the first message", { onConnect: "all" }, { clear: "first" }],
    ["collect and swap", { onConnect: "all", ready: true }, { clear: "swap" }],
    ["know the ids", { onConnect: "all" }, { check: "id" }],
    ["know the positions", { onConnect: "all" }, { check: "seq" }],
    ["say where they were", { onConnect: "since" }, { cursor: "seq" }],
  ] as const)("that %s end as they should, and nothing is called trouble", async (_n, stream, app) => {
    const r = await chat(stream, app);
    expect(r.text).toBe("0 1 2 3 4 5 6 7 8 9 10 11");
    expect(new Set(r.names)).toEqual(new Set(["expected"]));
  });
  it("that write an answer word by word: a word of the last answer that comes in the next one is named stale", async () => {
    const { factory } = await testFactory();
    const run = async (late: Faults["late"]) => {
      const scn = mini("livetext", { stream: spec({ topic: "t/answer", faults: faults({ late }) }), via: "ws", first: "stream", check: "none", clear: "none", refetch: false, cursor: null, two: false, newest: "bottom", max: 50, backoffMs: 300, own: "echo", onProp: false }, { steps: [], duration: 4000 });
      const s = scn.features[0]!.spec as { n: { text: string }; store: string; f: { text: string } };
      scn.external = ["a", "b", "c", "d"].map((w, i) => ({ t: 800 + 300 * i, feature: "f0", desc: "", apply: (x: { server: VirtualServer }) => void hubOf(x.server).publish("t/answer", { [s.n.text]: w, start: i % 2 === 0 }, `${i}`) }));
      const { base } = await runBoth(scn, factory);
      return [String((base.final[s.store] as Record<string, unknown>)[s.f.text]), base.know.writes.filter((w) => w.role === "push").map((w) => w.diag).join(" ")];
    };
    expect(await run([])).toEqual(["cd", "expected expected expected expected"]);
    expect(await run([{ i: 1, by: 1 }])).toEqual(["cbd", "expected expected stale expected"]);
  });
  it("whose rows are told an older state last are named stale, unless they look at the version", async () => {
    const { factory } = await testFactory();
    for (const check of ["none", "ver"]) {
      const scn = mini("livetable", { stream: spec({ topic: "t/table", marks: { mid: "eventId" }, faults: faults({ late: [{ i: 1, by: 1 }] }) }), via: "ws", check, clear: "none", refetch: false, cursor: null, two: false, patch: false, adds: false, backoffMs: 300, onProp: false }, { steps: [], duration: 4000 });
      const s = scn.features[0]!.spec as { n: { ver: string | null; row: string | null }; rows: Record<string, unknown>[]; store: string; f: { list: string } };
      s.n.ver = "rev";
      s.n.row = null;
      const say = (status: string, version: number) => (w: { server: VirtualServer }) => void hubOf(w.server).publish("t/table", { id: "r1", status, rev: version }, `${version}`);
      scn.external = [say("new", 1), say("paid", 2), say("sent", 3)].map((apply, i) => ({ t: 800 + 400 * i, feature: "f0", desc: "", apply }));
      const { base } = await runBoth(scn, factory);
      const row = (base.final[s.store] as Record<string, Record<string, unknown>[]>)[s.f.list]!.find((x) => x.id === "r1");
      expect(row?.status).toBe(check === "ver" ? "sent" : "paid");
      expect(base.know.writes.some((w) => w.diag === "stale")).toBe(check === "none");
    }
  });
});

describe("visits", () => {
  it("run without errors, the same each time, and far more of what is sent is healthy than not", async () => {
    const { factory } = await testFactory();
    let [visits, sent, bad] = [0, 0, 0];
    for (let seed = PAGE_SEEDS; visits < 40; seed++) {
      const scn = buildScenario(seed);
      const live = scn.features.filter((f) => f.kind.startsWith("live"));
      if (!live.length) continue;
      visits++;
      const r = await runScenario(scn, { ideal: false, factory, record: true });
      expect(r.internalErrors).toEqual([]);
      if (visits <= 5) {
        const again = await runScenario(scn, { ideal: false, factory, record: true });
        expect(JSON.stringify(again.final)).toBe(JSON.stringify(r.final));
        expect(again.decisions.map((d) => d.fp)).toEqual(r.decisions.map((d) => d.fp));
      }
      // (a history sent again to an app that begins its text anew with it does no harm)
      const w = r.know.writes.filter((x) => x.role === "push" && live.some((f) => f.id === x.feature && f.kind !== "livetext"));
      sent += w.length;
      bad += w.filter((x) => x.diag !== "expected").length;
    }
    expect(sent).toBeGreaterThan(500);
    expect(bad / sent).toBeLessThan(0.1);
  });
  it("a press on Send reaches the server and comes back once", async () => {
    const { factory } = await testFactory();
    for (const own of ["echo", "answer", "twice"]) {
      const scn = mini("livelog", { stream: spec({ topic: "t/room" }), via: "ws", first: "http", check: "none", clear: "none", refetch: false, cursor: null, two: false, newest: "bottom", actPath: "/api/say", own, onProp: false }, { steps: [step(1500, "act", { kind: "click", target: 'button "Send"' }, { key: "f0.act.0" }, { item: 0, text: "hello" })], duration: 4000 });
      const s = scn.features[0]!.spec as { n: { text: string }; store: string; f: { list: string } };
      const { base } = await runBoth(scn, factory);
      const list = (base.final[s.store] as Record<string, Record<string, unknown>[]>)[s.f.list]!;
      expect(list.filter((x) => x[s.n.text] === "hello").length).toBe(own === "twice" ? 2 : 1);
    }
  });
});
