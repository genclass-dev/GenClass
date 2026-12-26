// Parts of a page that live on messages: a log (chat, activity, trades), rows that change (orders, prices, presence),
// counts that go up (likes, votes), a text written word by word. Over a WebSocket the app looks after itself or an
// EventSource that connects again by itself, in the framings and with the faults of net/streams.ts.
//
// Knobs: how the list is filled first (GET, the stream), what the app sends to say where it was, what it does with
// what it is given again after a reconnect (checks ids, positions or versions; clears when the connection opens or, one
// app in ten, at the first message; collects and swaps; nothing), and whether it reads again. The healthy versions of
// what looks like trouble are most of it: the same words said twice, rows that go back to an earlier state, pings,
// positions with holes or that begin again, two connections for two parts of the page.

import { hubOf, NO_FAULTS, uuidOf, Codec, FRAMES, type Faults, type StreamSpec, type Unpacked } from "../../net/streams.js";
import type { Item, Json } from "../../net/server.js";
import { h, type V, type View } from "../../run/page.js";
import { sentRef } from "../../run/push.js";
import type { Rng } from "../../rng.js";
import { pushIds, pushIdsByData } from "../env.js";
import type { ExternalEvent, FeatureDef, UserStep } from "../feature.js";
import { apiOf, seedItems, weightsOf } from "./common.js";

type Model = "log" | "rows" | "count" | "text";
type Obj = Record<string, unknown>;

export interface LiveSpec {
  id: string;
  api: string;
  model: Model;
  store: string;
  f: { list: string; count: string; conn: string; text: string };
  /** The app's names in the message's body. */
  n: { who: string; text: string; type: string | null; ver: string | null; row: string | null; key: string };
  title: string;
  stream: StreamSpec;
  via: "ws" | "sse";
  /** Handlers set as `onmessage`, or listeners. */
  onProp: boolean;
  first: "http" | "stream";
  listPath: string;
  actPath: string | null;
  /** What the client sends when it connects again to say where it was. */
  cursor: "seq" | "mid" | null;
  check: "none" | "id" | "seq" | "ver";
  clear: "none" | "open" | "first" | "swap";
  refetch: boolean;
  /** The list a GET brings is put in the place of the one shown, or merged with it by id. */
  merge: boolean;
  backoffMs: number;
  /** Rows only: just the fields that changed. */
  patch: boolean;
  /** A count that is added to with every message, or counted from the list. */
  adds: boolean;
  newest: "top" | "bottom";
  max: number;
  /** Another part of the page (the badge) has a connection of its own. */
  two: boolean;
  /** The visitor's own message: shown when it comes back, or at once and again when it comes back unless the app knows it. */
  own: "echo" | "answer" | "twice";
  rows: Item[];
  events: number;
  gapMs: number;
  words: string[];
  people: string[];
  status: string[];
  labels: { read: string; refresh: string; act: string; input: string };
}

const SAID = "ok yes no thanks lol hi hello done nice sure great wait what cool brb same agreed shipped please later".split(" ");
const TOKENS = [" the", " a", ",", ".", " to", " and", " of", " is", " it", "\n", " that", " for", " with", " in"];

function streamOf(rng: Rng, model: Model, topic: string, via: "ws" | "sse", ids: boolean): StreamSpec {
  const name = (xs: string[]) => rng.pick(xs);
  const frame = rng.bool(0.4) ? "plain" : rng.pick(FRAMES);
  const seq = rng.bool(0.35) ? name(["seq", "offset", "cursor", "n", "pos", "index", "sequence_number", "eventSeq", "lsn"]) : undefined;
  const ack = via === "ws" && rng.bool(0.06); // (to say what it got, a client needs ids)
  const mid = ids || ack ? name(["id", "_id", "uuid", "messageId", "msg_id", "eventId", "nonce", "key"]) : undefined;
  const at = rng.bool(0.45) ? name(["ts", "at", "time", "createdAt", "created_at", "sentAt", "timestamp", "E"]) : undefined;
  return {
    topic,
    frame: via === "sse" ? (rng.bool(0.8) ? "plain" : "wrapped") : frame,
    scramble: rng.bool(0.25) ? rng.int(1, 1e9) : null,
    marks: { ...(seq ? { seq } : {}), ...(mid ? { mid } : {}), ...(at ? { at } : {}) },
    atUnit: rng.weighted([["ms", 4], ["s", 2], ["iso", 4]] as const),
    sseId: via === "sse" ? rng.weighted([["seq", 4], ["mid", 3], ["sticky", 1], [null, 3]] as const) : null,
    sseEvent: via === "sse" && rng.bool(0.3) ? rng.pick(["update", "message.new", model]) : null,
    batch: rng.bool(0.2) ? rng.int(2, 8) : 1,
    onConnect: "nothing",
    last: rng.pick([5, 10, 20, 30]),
    over: 0,
    ready: false,
    subscribe: false,
    ack,
    pingMs: rng.bool(0.25) ? rng.pick([5000, 10000, 15000]) : 0,
    seqs: rng.weighted([["one", 8], ["holes", 2], ["two", 0.4]] as const),
    faults: NO_FAULTS,
  };
}

/** Which messages of the visit go wrong: most visits have none, and then few messages do. */
function faultsOf(rng: Rng, n: number, win: { t0: number; t1: number }): Faults {
  const at = () => rng.int(Math.min(3, n), Math.max(3, n - 1));
  const some = <T>(p: number, make: () => T): T[] => (rng.bool(p) ? Array.from({ length: rng.int(1, 3) }, make) : []);
  const drops: Faults["drops"] = [];
  if (rng.bool(0.5)) {
    for (let i = rng.int(1, 3); i > 0; i--) {
      const start = rng.float(win.t0 + 2000, win.t1);
      drops.push({ start, end: start + rng.lognormal(900, 0.8) });
    }
  }
  return {
    copies: some(0.16, () => ({ i: at(), ms: rng.lognormal(250, 1) })),
    again: some(0.04, () => ({ i: at(), ms: rng.lognormal(400, 1) })),
    late: some(0.12, () => ({ i: at(), by: rng.int(1, 5) })),
    lost: some(0.08, at),
    restart: rng.bool(0.06) ? at() : null,
    drops: drops.sort((a, b) => a.start - b.start),
  };
}

function live(kind: string, model: Model): FeatureDef<LiveSpec> {
  return {
    kind,
    make({ rng, domain, entity, naming, id, api, clean }) {
      const via = rng.bool(model === "text" ? 0.6 : 0.35) ? "sse" : "ws";
      const ids = model === "log" ? rng.bool(0.7) : model === "text" ? rng.bool(0.3) : rng.bool(0.25);
      const topic = `${(domain.topics.length ? rng.pick(domain.topics) : "live").replace(/[^a-z0-9]+/gi, "-").toLowerCase()}/${rng.pick({ log: ["messages", "room-1", "log"], rows: ["table", "board", "changes"], count: ["totals", "reactions"], text: ["answer", "run-1"] }[model])}`; // (no two parts of a page have one topic)
      const stream = streamOf(rng, model, topic, via, ids);
      const word = (xs: string[]) => naming.word(rng.pick(xs));
      const s: LiveSpec = {
        id,
        api: api.name,
        model,
        store: naming.store(rng.pick({ log: ["chat", "activity", "events", "trades"], rows: [entity.p, "board", "prices"], count: ["reactions", "votes", "likes"], text: ["answer", "assistant", "transcript"] }[model]), rng.pick(["feed", "state", ""]) || "store"),
        f: { list: naming.field("messages", id), count: naming.field(model === "log" ? "unread" : "total", id), conn: word(["connection", "socketState", "liveStatus"]), text: word(["draft", "output", "content", "answer"]) },
        n: { who: word(["user", "author", "from", "sender"]), text: word(["text", "body", "message", "content"]), type: rng.bool(0.5) ? word(["type", "event", "kind"]) : null, ver: rng.bool(0.6) ? word(["version", "rev", "v", "revision"]) : null, row: rng.bool(0.5) ? word(["row", "record", "item", "data"]) : null, key: word(["post", "target", "option", "itemId"]) },
        title: rng.pick(["Live", "Activity", "Chat", entity.p, "Updates"]),
        stream,
        via,
        onProp: rng.bool(0.4),
        first: "http",
        listPath: naming.route(rng.pick(["messages", "events", entity.p, "updates"])),
        actPath: model === "rows" || rng.bool(0.5) ? naming.route(rng.pick(["messages", "events", entity.p, "updates"]), model === "log" ? "send" : ":id") : null,
        cursor: null,
        check: "none",
        clear: "none",
        refetch: false,
        merge: rng.bool(0.6),
        backoffMs: rng.pick([250, 500, 1000, 2000]),
        patch: rng.bool(0.4),
        adds: model !== "rows" || rng.bool(0.3),
        newest: rng.bool(0.5) ? "top" : "bottom",
        max: rng.pick([15, 25, 50]),
        two: rng.bool(0.12),
        own: rng.weighted([["echo", 6], ["answer", 3], ["twice", clean ? 0 : 0.2]] as const),
        rows: model === "rows" || model === "count" ? seedItems(rng, entity, rng.int(3, 14)) : [],
        events: rng.bool(0.5) ? rng.int(5, 30) : rng.int(30, 110),
        gapMs: rng.lognormal(400, 1),
        words: [...SAID, ...entity.words],
        people: domain.people.concat(["sam", "lee", "ana", "kai"]).slice(0, 6),
        status: entity.status.length > 1 ? entity.status : ["new", "open", "done"],
        labels: { read: `button "${rng.pick(["Mark all read", "Clear", "Got it"])}"`, refresh: `button "${rng.pick(["Refresh", "Reload", "↻"])}"`, act: `button "${rng.pick(model === "log" ? ["Send", "Post"] : model === "count" ? ["Like", "Vote"] : model === "text" ? ["Ask", "Generate"] : ["Next", "Advance", "Ship"])}"`, input: `textarea "${rng.pick(["Message", "Reply", "Prompt"])}"` },
      };
      const st = s.stream;
      // (a mark must not have the name of something the message says)
      const said = new Set(["start", ...Object.values(s.n), ...(model === "rows" && !s.n.row ? ["id", "gone", ...s.rows.flatMap((x) => Object.keys(x))] : [])]);
      const spare = { seq: "position", mid: "eventId", at: "sentTime" } as const;
      for (const k of ["seq", "mid", "at"] as const) if (st.marks[k] && said.has(st.marks[k])) st.marks[k] = spare[k];
      // what the server gives a new connection, and an app that was written for it
      const kindOf = rng.weighted([["nothing", 4], ["since", 3], ["last", 2], ["all", 1.5], ["snapshot", 1.5]] as const);
      const good = clean || rng.bool(0.85);
      const known = st.marks.mid ? "id" : "seq";
      const hasSeq = !!st.marks.seq || st.frame === "wrapped" || st.frame === "centrifugo";
      if (kindOf === "since" && (st.sseId === "seq" || st.sseId === "mid" || (via === "ws" && (hasSeq || st.marks.mid)))) {
        st.onConnect = "since";
        st.over = rng.bool(0.35) ? rng.int(1, 4) : 0;
        s.cursor = via === "sse" ? null : hasSeq && (rng.bool(0.6) || !st.marks.mid) ? "seq" : "mid";
        st.subscribe = via === "ws" && rng.bool(0.5);
        s.check = good && (hasSeq || st.marks.mid) ? known : "none";
      } else if (kindOf === "last" || kindOf === "all") {
        // (counts and a text are only whole with all of it; rows are read first, and changes come on top)
        st.onConnect = model === "count" || model === "text" ? "all" : kindOf;
        s.first = model === "log" || model === "text" ? "stream" : "http";
        st.ready = rng.bool(0.5);
        const way = rng.weighted([["open", 4], ["first", 3], ["swap", 2], ["check", st.marks.mid || hasSeq ? 3 : 0], ["none", clean ? 0 : 0.8]] as const);
        if (way === "check") s.check = known;
        else if (model === "rows") s.refetch = good;
        else if (way === "swap") (s.clear = "swap"), (st.ready = true);
        else s.clear = way;
      } else if (kindOf === "snapshot" && model !== "text") {
        st.onConnect = "snapshot";
        s.first = "stream";
      } else {
        s.refetch = good;
        s.check = rng.bool(0.65) && (st.marks.mid || hasSeq) ? known : "none";
      }
      if (st.seqs === "two" && s.check === "seq") s.check = "none";
      if (model === "rows") s.check = s.n.ver && (clean || rng.bool(0.6)) ? "ver" : "none";
      if (model === "text") s.first = st.onConnect === "nothing" || st.onConnect === "since" ? "http" : s.first;
      return s;
    },
    pattern(s) {
      return [`connect:${s.stream.onConnect}`, `check:${s.check}`, `clear:${s.clear}`, s.via, s.refetch ? "refetch" : "norefetch", s.two ? "two" : "one"];
    },
    server(s, srv, db) {
      const api = apiOf(s.api);
      const hub = hubOf(srv);
      const { n, stream: st } = s;
      const coll = `${s.id}:${model === "rows" || model === "count" ? "rows" : "said"}`;
      for (const it of s.rows) db.insert(coll, { ...it, ...(model === "count" ? { likes: st.onConnect === "all" ? 0 : Number(it.version ?? 3) } : {}) }, JSON.stringify(it));
      const items = () => db.list(coll);
      hub.topic(st, () => items().slice(-s.max));
      const read = { feature: s.id, kind: "read", idempotent: true, resource: `c:${coll}` } as const;
      srv.route("GET", s.listPath, () => ({ status: 200, body: api.list(items().slice(-s.max)) }), read);
      if (!s.actPath) return;
      srv.route(
        "POST",
        s.actPath,
        (req) => {
          const b = (req.body ?? {}) as Item;
          if (model === "log") return { status: 201, body: api.one(say(s, srv, { [n.who]: "me", [n.text]: b[n.text] ?? "" })) };
          if (model === "text") {
            write(s, srv, String(b[n.text] ?? "?"));
            return { status: 202, body: api.one({ ok: true }) };
          }
          const it = change(s, srv, req.params.id!, null);
          return it ? { status: 200, body: api.one(it) } : { status: 404, body: api.error("not_found", "gone") };
        },
        { feature: s.id, kind: "write", idempotent: false, resource: `c:${coll}` },
      );
    },
    client(s, env, kit) {
      const F = s.f;
      const { n, stream: st } = s;
      const key = `${s.id}.live`;
      const codec = new Codec(st);
      const S = env.store<Obj>(s.store, s.id, { [F.list]: [], [F.count]: 0, [F.conn]: "connecting", ...(model === "text" ? { [F.text]: "" } : {}) }, {
        weights: weightsOf([[F.list, 1], [F.count, 0.6], [F.conn, 0.05], [F.text, 1]]),
        resync: () => (model === "text" ? undefined : load("resync")),
      });
      const listOf = (p: Obj) => (p[F.list] as Item[]) ?? [];
      const idOf = (x: Item) => String(x.id ?? "");
      const rowOf = (m: Unpacked): Item => (n.row ? (m.body[n.row] as Item) : m.body);
      // The sim's bookkeeping: which messages' words the page holds, and which one a row was last set by.
      let have = new Set<number>();
      let setBy = new Map<string, number>();
      // The app's.
      let seq = 0;
      let mid: string | null = null;
      let ids = new Set<string>();
      let conns = 0;
      let here = 0;
      let bin: { m: Unpacked; at: number }[] | null = null;
      let clearNext = false;

      const put = (list: Item[], add: Item[]): Item[] => (s.newest === "top" ? [...add.slice().reverse(), ...list].slice(0, s.max) : [...list, ...add].slice(-s.max));
      const bump = (p: Obj, list: Item[], by: number): Obj => ({ ...p, [F.list]: list, ...(s.two ? {} : { [F.count]: s.adds ? Number(p[F.count] ?? 0) + by : list.length }) });

      async function load(why: "load" | "resync" | "refetch" | "refresh", intent?: number): Promise<void> {
        const op = kit.op({ role: why, method: "GET", url: s.listPath, key, intent, background: intent === undefined, handled: true });
        const r = await kit.call(op, { timeoutMs: 9000 });
        if (!r.ok) return;
        // (where the stream brings every like there ever was, they are counted from it)
        const had = listOf(S.get());
        const got = kit.api.unlist(r.body).items.map((x) => (model === "count" && st.onConnect === "all" ? { ...x, likes: had.find((y) => y.id === x.id)?.likes ?? 0 } : x));
        const items = s.newest === "top" && model === "log" ? got.slice().reverse() : got;
        kit.write(S, (p) => {
          const extra = s.merge && model === "log" ? listOf(p).filter((x) => x.id !== undefined && !items.some((y) => y.id === x.id)) : [];
          const list = s.newest === "top" ? [...extra, ...items].slice(0, s.max) : [...items, ...extra].slice(-s.max);
          return bump(p, list, 0);
        }, { role: why === "load" ? "load" : "refetch", op, key, intent });
        if (model === "rows") setBy = new Map();
      }

      /** The app lets go of all it had, to be given it again. */
      function empty(): void {
        have = new Set();
        ids = new Set();
        seq = 0;
        kit.write(S, (p) => (model === "text" ? { ...p, [F.text]: "" } : model === "count" ? bump(p, listOf(p).map((x) => ({ ...x, likes: 0 })), 0) : bump(p, [], 0)), { role: "clear", key, classify: () => "expected" });
      }

      /** What messages do to the page, in one write. */
      function apply(ms: { m: Unpacked; at: number }[]): void {
        if (clearNext) {
          clearNext = false;
          empty();
        }
        const use = ms.filter(({ m }) => {
          here++;
          if (s.check === "id" && m.mid !== undefined) {
            if (ids.has(m.mid) || (model === "log" && listOf(S.get()).some((x) => idOf(x) === m.mid))) return false;
            ids.add(m.mid);
          }
          if (s.check === "seq" && m.seq !== undefined) {
            // (the server counts from the beginning again: only a new connection can bring that)
            const anew = here === 1 && conns > 1 && (st.onConnect === "nothing" || (st.onConnect === "since" && m.seq === 1));
            if (m.seq <= seq && !anew) return false;
            seq = m.seq;
          }
          if (s.check === "ver") {
            const old = listOf(S.get()).find((x) => idOf(x) === idOf(rowOf(m)));
            if (old && Number(old.version ?? 0) >= Number(rowOf(m)[n.ver!] ?? 0)) return false;
          }
          return true;
        });
        if (!use.length) return;
        const older = model === "rows" && use.some(({ m, at }) => at >= 0 && (setBy.get(String(rowOf(m).id)) ?? -1) > at);
        const had = use.every(({ at }) => at >= 0 && have.has(at));
        // (a word behind a later one stands in the wrong place, even in the next answer; without it only one word lacks)
        const behind = model === "text" && !had && use.some(({ at }) => at >= 0 && [...have].some((x) => x > at));
        const verdict = older || behind ? "stale" : had ? "duplicate" : "expected";
        for (const { m, at } of use) {
          have.add(at);
          if (model === "rows") setBy.set(String(rowOf(m).id), at);
        }
        const meta = { role: "push", key, classify: () => verdict };
        if (model === "text") return kit.write(S, (p) => ({ ...p, [F.text]: use.reduce((t, { m }) => (m.body.start === true ? "" : t) + String(m.body[n.text] ?? ""), String(p[F.text] ?? "")) }), meta);
        if (model === "log") {
          const add = use.map(({ m }) => ({ ...(m.mid !== undefined ? { id: m.mid } : {}), [n.who]: m.body[n.who]!, [n.text]: m.body[n.text]! }));
          return kit.write(S, (p) => bump(p, put(listOf(p), add), add.length), meta);
        }
        kit.write(S, (p) => {
          let list = listOf(p);
          for (const { m } of use) {
            if (model === "count") {
              list = list.map((x) => (idOf(x) === String(m.body[n.key]) ? { ...x, likes: Number(x.likes ?? 0) + 1 } : x));
              continue;
            }
            const { [n.ver ?? ""]: ver, ...row } = rowOf(m);
            const old = list.find((x) => idOf(x) === idOf(row));
            if (s.check === "ver" && old && Number(old.version ?? 0) >= Number(ver ?? 0)) continue;
            const next = { ...(old ?? {}), ...row, ...(ver === undefined ? {} : { version: ver }) } as Item;
            list = row.gone ? list.filter((x) => x !== old) : old ? list.map((x) => (x === old ? next : x)) : put(list, [next]);
          }
          return bump(p, list, use.length);
        }, meta);
      }
      function onFrame(e: MessageEvent, sock: Sock): void {
        const know = env.know;
        const push = pushIds.get(e) ?? pushIdsByData.get(String(e.data)) ?? null;
        const at = (push === null ? undefined : sentRef.current.get(push))?.at ?? [];
        const before = know.currentPush;
        know.currentPush = push;
        try {
          const x = codec.open(String(e.data));
          if (x.type === "ping") return void (s.via === "ws" && st.pingMs < 12000 && sock.send?.(JSON.stringify({ type: "pong" })));
          if (x.type === "snapshot") {
            have = new Set();
            setBy = new Map();
            const items = x.items ?? [];
            return kit.write(S, (p) => bump(p, s.newest === "top" ? items.slice().reverse() : items, 0), { role: "snapshot", key, classify: () => "expected" });
          }
          if (x.type === "ready") {
            const all = bin;
            bin = null;
            if (!all) return;
            empty();
            return all.length ? apply(all) : undefined;
          }
          const ms = x.msgs.map((m, i) => ({ m, at: at[i] ?? -1 }));
          for (const { m } of ms) {
            mid = m.mid ?? mid;
            if (st.ack) sock.send?.(JSON.stringify({ type: "ack", id: m.mid ?? m.seq }));
            if (s.cursor === "seq" && s.check !== "seq" && m.seq !== undefined) seq = m.seq;
          }
          if (bin) bin.push(...ms);
          else apply(ms);
        } finally {
          know.currentPush = before;
        }
      }

      type Sock = EventTarget & { close(): void; send?(x: string): void; onmessage: ((e: MessageEvent) => void) | null };
      let sock: Sock | null = null;
      const status = (v: string) => kit.write(S, (p) => ({ ...p, [F.conn]: v }), { role: "status", key: `${s.id}.conn` });
      function connect(): void {
        const again = conns++ > 0;
        const since = again && s.cursor ? (s.cursor === "seq" ? (seq ? String(seq) : null) : mid) : null;
        const path = st.topic.split("/").map(encodeURIComponent).join("/");
        const host = env.G.location.host;
        const q = since !== null && !st.subscribe ? `?since=${encodeURIComponent(since)}` : "";
        const C = env.G[s.via === "ws" ? "WebSocket" : "EventSource"] as new (url: string) => Sock;
        const me = (sock = new C(s.via === "ws" ? `wss://${host}/ws/${path}${q}` : `/api/events/${path}${q}`));
        let opened = 0;
        me.addEventListener("open", () => {
          if (me !== sock) return;
          status("live");
          const back = again || opened++ > 0;
          if (st.subscribe) me.send?.(JSON.stringify({ type: since === null ? "subscribe" : "resume", topic: st.topic, ...(since === null ? {} : { since }) }));
          if (s.clear === "open" && back) empty();
          here = 0;
          if (s.clear === "first") clearNext = back;
          if (s.clear === "swap") bin = [];
          if (back && s.refetch) kit.spawn(() => load("refetch"), "swallow");
        });
        const hear = (e: Event) => me === sock && onFrame(e as MessageEvent, me);
        if (s.onProp && s.via === "sse" && !st.sseEvent) me.onmessage = hear;
        else me.addEventListener(s.via === "sse" && st.sseEvent ? st.sseEvent : "message", hear);
        if (s.via === "sse") return me.addEventListener("error", () => me === sock && status("reconnecting"));
        me.addEventListener("close", () => {
          if (me !== sock) return;
          status("reconnecting");
          env.setTimeout(connect, s.backoffMs * (0.8 + 0.4 * env.rng.fork("live", s.id, conns).next()));
        });
      }
      /** The badge of another part of the page, with its own connection to the same topic. */
      function badge(): void {
        const path = st.topic.split("/").map(encodeURIComponent).join("/");
        const C = env.G[s.via === "ws" ? "WebSocket" : "EventSource"] as new (url: string) => Sock;
        const me = new C(s.via === "ws" ? `wss://${env.G.location.host}/ws/${path}` : `/api/events/${path}`);
        if (st.subscribe) me.addEventListener("open", () => me.send?.(JSON.stringify({ type: "subscribe" })));
        me.addEventListener(s.via === "sse" && st.sseEvent ? st.sseEvent : "message", (e) => {
          const k = codec.open(String((e as MessageEvent).data)).msgs.length;
          if (k) kit.write(S, (p) => ({ ...p, [F.count]: Number(p[F.count] ?? 0) + k }), { role: "push", key: `${s.id}.badge`, classify: () => "expected" });
        });
        me.addEventListener("close", () => env.setTimeout(badge, s.backoffMs));
      }

      const rowsSeen = new WeakMap<object, V>();
      const view: View = (p: Obj) => {
        const row = (x: Item): V => {
          let v = rowsSeen.get(x);
          if (v) return v;
          const at = { ...(x.id === undefined ? {} : { key: String(x.id) }) };
          v = model === "log"
            ? h("li", at, h("b", null, String((x[n.who] as { name?: string })?.name ?? x[n.who] ?? "")), h("p", null, String(x[n.text] ?? "")))
            : h("li", at, ...Object.entries(x).filter(([k]) => !["id", "version"].includes(k)).map(([k, y]) => (typeof y === "boolean" ? null : h("span", { key: k, class: k === "status" ? `badge ${String(y)}` : null }, String(y)))));
          rowsSeen.set(x, v);
          return v;
        };
        return h("section", null,
          h("header", { key: "head" }, h("h2", null, s.title), h("small", { role: "status" }, p[F.conn] === "live" ? "Live" : "Reconnecting…")),
          Number(p[F.count]) ? h("span", { key: "count", class: "count" }, Number(p[F.count]).toLocaleString("en-US")) : null,
          model === "text" ? h("article", { key: "text" }, String(p[F.text] ?? "")) : h("ul", { key: "list", list: true }, ...listOf(p).map(row)));
      };

      return {
        views: { [s.store]: view },
        init() {
          const first = s.first === "http" && model !== "text" ? load("load") : null;
          const go = () => {
            connect();
            if (s.two) badge();
          };
          if (!first) return go();
          kit.spawn(() => (model === "log" ? first : first.finally(go)), "swallow");
          if (model === "log") go();
        },
        handle(step: UserStep, intent: number) {
          if (step.action === "read") return kit.write(S, (p) => ({ ...p, [F.count]: 0 }), { role: "read", intent, key: `${s.id}.count` });
          if (step.action === "refresh") return kit.spawn(() => load("refresh", intent), "swallow");
          if (step.action === "type" || !s.actPath) return;
          const said = String(step.args?.text ?? "");
          const row = model === "log" || model === "text" ? undefined : listOf(S.get())[Number(step.args?.item ?? 0)];
          if (model !== "log" && model !== "text" && !row) return;
          const op = kit.op({ role: "act", method: "POST", url: s.actPath.replace(":id", encodeURIComponent(String(row?.id ?? "new"))), body: { [n.text]: said }, intent, key, idempotent: false });
          const it = env.know.getIntent(intent);
          if (it?.accidental) op.dupOf = it.repeatOf;
          kit.spawn(async () => {
            const r = await kit.call(op, { timeoutMs: 9000 });
            if (!r.ok) return kit.shownError();
            if (model !== "log" || s.own === "echo") return;
            const got = kit.api.unone(r.body);
            if (s.own === "answer" && listOf(S.get()).some((x) => (got.id !== undefined ? x.id === got.id : false))) return;
            kit.write(S, (p) => bump(p, put(listOf(p), [{ id: got.id!, [n.who]: got[n.who]!, [n.text]: got[n.text]! }]), 1), { role: "created", op, intent, key });
          }, "swallow");
        },
      };
    },
    session(s, user, win) {
      const steps: UserStep[] = [];
      let t = win.t0 + user.think(2);
      while (t < win.t1 - 800) {
        const x = user.rng.next();
        if (s.actPath && x < 0.45) {
          const item = user.rng.int(0, Math.max(0, s.rows.length - 1));
          let text = "";
          if (model === "log" || model === "text") {
            text = `${user.rng.pick(s.words)} ${user.rng.pick(s.words)}`;
            const typed = user.type(t, "", text, s.labels.input, "type", `${s.id}.input`);
            steps.push(...typed.steps);
            t = typed.t + 150;
          }
          const label = s.rows.length ? `${s.labels.act.slice(0, -1)} ${item + 1}"` : s.labels.act;
          steps.push(...user.click(t, label, "act", { kind: "act", key: `${s.id}.act.${item}` }, { args: { item, text } }).steps);
        } else if (x < 0.75) steps.push(...user.click(t, s.labels.read, "read", { kind: "read", key: `${s.id}.count`, mode: "replace" }).steps);
        else if (model !== "text") steps.push(...user.click(t, s.labels.refresh, "refresh", { kind: "refresh", key: `${s.id}.refresh`, mode: "replace" }).steps);
        t += user.think(4);
      }
      return steps;
    },
    external(s, rng, win) {
      const out: ExternalEvent[] = [];
      let t = win.t0 + rng.float(200, 2500);
      if (model === "text") {
        for (let i = 0; t < win.t1 - 3000; i++) {
          const about = rng.pick(s.words);
          out.push({ t, feature: s.id, desc: "a text begins", apply: (w) => write(s, w.server, `${about} ${i}`) });
          t += rng.float(9000, 30000);
        }
        return out;
      }
      const step = Math.min(s.gapMs, (win.t1 - t) / s.events);
      for (let i = 0; i < s.events && t < win.t1; i++) {
        const pick = rng.int(0, 1e6);
        const who = rng.pick(s.people);
        // busy moments, and quiet ones
        t += rng.bool(0.15) ? rng.float(1, 25) : rng.bool(0.08) ? rng.float(2000, 6000) : -step * Math.log(1 - rng.next());
        const text = rng.bool(0.6) ? rng.pick(s.words) : `${rng.pick(s.words)} ${rng.int(1, 999)}`;
        out.push({
          t,
          feature: s.id,
          desc: `${who}: ${text}`,
          apply(w) {
            if (model === "log") return void say(s, w.server, { [s.n.who]: who, [s.n.text]: text });
            const rows = w.db.list(`${s.id}:rows`);
            if (rows.length) change(s, w.server, String(rows[pick % rows.length]!.id), pick);
          },
        });
      }
      return out;
    },
    env(s, rng, win) {
      s.stream.faults = faultsOf(rng, model === "text" ? 60 : s.events, win);
      return {};
    },
  };
}

/** Somebody says something: it is kept, and goes to everybody. */
function say(s: LiveSpec, srv: Parameters<typeof hubOf>[0], body: Item): Item {
  const db = srv.db;
  const coll = `${s.id}:said`;
  const words = JSON.stringify(body);
  const n = db.collection(coll).createCount.get(words) ?? 0;
  const key = `${words}#${n}`;
  const it = db.insert(coll, { ...(s.stream.marks.mid ? { id: uuidOf(s.stream.topic, key) } : {}), ...body }, words, srv.now());
  hubOf(srv).publish(s.stream.topic, { ...(s.n.type ? { [s.n.type]: "message" } : {}), ...body }, key);
  return it;
}

/** A row changes (another person, or the visitor's press), or gets one more like. */
function change(s: LiveSpec, srv: Parameters<typeof hubOf>[0], id: string, pick: number | null): Item | undefined {
  const db = srv.db;
  const coll = `${s.id}:rows`;
  const old = db.get(coll, id);
  if (!old) return undefined;
  const { n } = s;
  const type = (x: string): Item => (n.type ? { [n.type]: x } : {});
  const by = pick ?? 1;
  if (s.model === "count") {
    const it = db.update(coll, id, { likes: Number(old.likes ?? 0) + 1 }, srv.now())!;
    hubOf(srv).publish(s.stream.topic, { ...type("like"), [n.key]: id }, `${id}:${String(it.version)}`);
    return it;
  }
  const at = s.status.indexOf(String(old.status));
  const num = Object.keys(old).find((k) => typeof old[k] === "number" && k !== "version");
  const gone = pick !== null && pick % 23 === 0 && db.list(coll).length > 3;
  // a status moves on, and sometimes back to where it was; a number goes up and down
  const set: Item = gone ? { gone: true } : num && by % 3 === 0 ? { [num]: Number(old[num]) + ((by % 5) - 2 || 1) } : { status: s.status[(at + (by % 4 === 0 ? s.status.length - 1 : 1)) % s.status.length]! };
  const it = db.update(coll, id, gone ? {} : set, srv.now())!;
  if (gone) db.remove(coll, id, srv.now());
  const { version, ...rest } = it;
  const row: Item = { ...(s.patch || gone ? { id, ...set } : rest), ...(n.ver ? { [n.ver]: version! } : {}) };
  hubOf(srv).publish(s.stream.topic, { ...type(gone ? "deleted" : "updated"), ...(n.row ? { [n.row]: row as Json } : row) }, `${id}:${String(version)}`);
  return it;
}

/** The server writes an answer, word by word. A new question ends the answer before it. */
const writing = new WeakMap<object, string>();
function write(s: LiveSpec, srv: Parameters<typeof hubOf>[0], question: string): void {
  const hub = hubOf(srv);
  const about = `${question} ${Math.round(srv.now())}`;
  writing.set(hub, about);
  const r = new RngOf(`${s.id}${question}`);
  const n = 15 + r.next(60);
  let t = 0;
  for (let i = 0; i < n; i++) {
    const body: Item = { ...(s.n.type ? { [s.n.type]: "delta" } : {}), ...(i ? {} : { start: true }), [s.n.text]: i ? (r.next(10) < 6 ? TOKENS[r.next(TOKENS.length)]! : ` ${s.words[r.next(s.words.length)]!}`) : "" };
    hub.later((t += 10 + r.next(90)), () => writing.get(hub) === about && hub.publish(s.stream.topic, body, `${about}:${i}`));
  }
}
/** A few whole numbers that depend on nothing but the words. */
class RngOf {
  private n = 0;
  constructor(private readonly k: string) {}
  next(below: number): number {
    return parseInt(uuidOf(this.k, this.n++).slice(0, 7), 16) % below;
  }
}

export const livelog = live("livelog", "log");
export const livetable = live("livetable", "rows");
export const livelikes = live("livelikes", "count");
export const livetext = live("livetext", "text");
