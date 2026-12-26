// A moment of the past, as the situation code would have read it then. What goes wrong while GenClass still loads is let
// through at once (nothing waits for a file) and only noted (Moment, src/runtime.ts): the few numbers that are gone
// later. Everything else is in the trace, which is put back here to how it was: later operations and writes taken out,
// what ended since in flight again, the history of the endpoints counted up to that moment. Pure: the live trace is only
// read. Not in the first load (src/situation/index.ts).

import type { Baselines } from "../learn/baselines.js";
import type { Cadence } from "../learn/cadence.js";
import type { FieldState, StoreHub, StoreRec } from "../state/hub.js";
import type { Leaf } from "../state/fields.js";
import type { EventLog } from "../trace/events.js";
import type { OpRec, OpRegistry } from "../trace/ops.js";
import type { Moment, SitEnv, SubjectSpec } from "./env.js";

const WINDOW = 10_000;

/** `x` with some of its properties as they were; its methods work on those. */
const as = <T extends object>(x: T, own: object): T => Object.assign(Object.create(x) as T, own);

/** Empty ones, filled here from the operations of the trace. */
export interface Empty {
  base: Baselines;
  parts: Baselines;
  cadence: Cadence;
}

function opsAt(live: OpRegistry, m: Moment): OpRegistry {
  const byId = new Map<number, OpRec>();
  const inFlight = new Set<OpRec>();
  for (const [id, o] of live.byId) {
    const cause = o.cause === undefined ? undefined : byId.get(o.cause);
    if (id >= m.next) {
      if (cause) cause.children--;
      continue;
    }
    const v = as(o, { children: o.children });
    if (m.flying.has(id)) {
      Object.assign(v, { end: undefined, status: undefined, code: undefined, errorText: undefined });
      inFlight.add(v);
    }
    byId.set(id, v);
  }
  return as(live, { byId, inFlight, nextId: m.next });
}

/** The stores before the writes after `m.seq`, and those writes: who made each, and where. */
function hubAt(live: StoreHub, m: Moment): { hub: StoreHub; since: { store: string; writer: number | null }[] } {
  const stores = new Map<string, StoreRec>();
  const since: { store: string; writer: number | null }[] = [];
  for (const [name, s] of live.stores) {
    const fields = new Map<string, FieldState>();
    const leaves = new Map<string, Leaf>();
    const later = new Map<number, number | null>();
    for (const [path, f] of s.fields) {
      const k = f.log.findIndex((e) => e.seq > m.seq);
      if (k < 0) {
        if (!f.v && f.t > m.t) continue; // registered since
        fields.set(path, f.mark && f.mark.t > m.t ? { ...f, mark: undefined } : f);
        const l = s.leaves.get(path);
        if (l) leaves.set(path, l);
        continue;
      }
      for (const e of f.log.slice(k)) later.set(e.seq, e.writer);
      const hist = f.hist.filter((h) => h.seq <= m.seq);
      const next = f.hist.find((h) => h.seq === f.log[k].seq);
      const v = f.log[k].v - 1;
      const leaf = hist.length ? hist[hist.length - 1].afterLeaf : next?.beforeLeaf;
      if (!v && next && !leaf) continue; // it did not exist yet
      if (leaf) leaves.set(path, leaf);
      const log = f.log.slice(0, k);
      const last = log[k - 1];
      fields.set(path, { ...f, v, writer: last?.writer ?? null, t: last?.t ?? 0, seq: last?.seq ?? 0, hist, log, mark: next?.mark && next.mark.t <= m.t ? next.mark : undefined });
    }
    if (s.fields.size && !fields.size) continue;
    for (const writer of later.values()) since.push({ store: name, writer });
    // (an app's own description of a store reads its live value)
    stores.set(name, as(s, { fields, leaves, version: s.version - later.size, queue: [], ...(later.size ? { opts: { ...s.opts, describe: undefined } } : {}) }));
  }
  return { hub: as(live, { stores, seq: m.seq, recent: m.again ?? live.recent.filter((r) => r.seq <= m.seq) }), since };
}

const isRequest = (o: OpRec): boolean => (o.kind === "fetch" || o.kind === "xhr") && !o.genclass;

/** What the runtime learned about each endpoint until then (RuntimeImpl.startOp, endOp and registerIdentity, once more). */
function learn(ops: OpRegistry, to: Empty, when: (o: OpRec) => number): void {
  const ended: OpRec[] = [];
  for (const o of ops.byId.values()) {
    if (!isRequest(o)) continue;
    to.base.start(o.name, o.start);
    if (o.part) to.parts.start(o.part, o.start);
    if (o.identity && !o.identity.startsWith("uniq:")) {
      to.base.noteIdentity(o.identity, o.start);
      to.parts.noteIdentity(o.identity, when(o));
    }
    const u = ops.userOf(o);
    const how = { user: !!u, ...(u && ops.get(o.cause)?.kind === "timer" ? { userDelay: o.start - u.start } : {}) };
    for (const sig of o.part ? [o.name, o.part] : [o.name]) to.cadence.note(sig, o.start, how);
    if (o.end !== undefined) ended.push(o);
  }
  for (const o of ended.sort((a, b) => a.end! - b.end! || a.id - b.id)) {
    const outcome = o.status === "aborted" ? "aborted" : String(o.code ?? o.status);
    const ok = o.status === "ok" && (typeof o.code !== "number" || o.code < 400);
    to.base.end(o.name, o.end!, o.end! - o.start, ok, outcome, o.status === "error");
    if (o.part) to.parts.end(o.part, o.end!, o.end! - o.start, ok, outcome, o.status === "error");
  }
}

function subjectAt(ops: OpRegistry, s: SubjectSpec): SubjectSpec {
  const at = <T extends OpRec | null | undefined>(o: T): T => ((o && ops.byId.get(o.id)) || o) as T;
  switch (s.trigger) {
    case "mutation":
      return { ...s, m: { ...s.m, cause: at(s.m.cause) } };
    case "delivery":
      return {
        ...s,
        op: at(s.op),
        conflicts: s.conflicts.map((c) => ({ ...c, ...(c.writer ? { writer: at(c.writer) } : {}), ...(c.pendingOp ? { pendingOp: at(c.pendingOp) } : {}) })),
      };
    case "inconsistency":
    case "ask":
      return s;
    default:
      return { ...s, op: at(s.op) } as SubjectSpec;
  }
}

export function past(live: SitEnv, m: Moment, to: Empty): { env: SitEnv; spec: SubjectSpec } {
  const ops = opsAt(live.ops, m);
  const { hub, since } = hubAt(live.hub, m);
  learn(ops, to, (o) => live.when(o, m));
  const writers = new Map([...live.storeWriters].map(([k, v]) => [k, new Map(v)]));
  for (const { store, writer } of since) {
    const w = live.ops.get(writer);
    if (!w) continue;
    for (const sig of new Set([w, ...live.ops.ancestors(w, 8)].filter((o) => !o.genclass).map((o) => o.name))) {
      const n = (writers.get(sig)?.get(store) ?? 0) - 1;
      if (n > 0) writers.get(sig)!.set(store, n);
      else writers.get(sig)?.delete(store);
    }
  }
  const env: SitEnv = {
    ...live,
    now: () => m.t,
    when: (x) => live.when(x, m),
    ops,
    hub,
    base: to.base,
    parts: to.parts,
    events: as(live.events, { last: (n: number) => live.events.last().filter((e) => e.seq <= m.event).slice(-n).map((e) => (e.seq === m.typed?.seq ? m.typed : e)) }) as EventLog,
    app: () => m.app,
    cached: () => m.cached,
    identical: (id) => (id.startsWith("uniq:") ? [] : [...ops.byId.values()].filter((o) => o.identity === id && !o.genclass && (m.t - o.start <= WINDOW || o.end === undefined)).slice(-12)),
    lastConsistent: () => m.steady,
    consistentBefore: (seq) => {
      const c = live.consistentBefore(seq);
      return c && c.t <= m.t ? c : m.steady && m.steady.seq <= seq ? m.steady : null;
    },
    storeWriters: writers,
    recentErrors: () => m.errors,
    previewInvariants: () => m.broken ?? [],
    canCoalesce: () => !!m.share,
    isRepeat: () => !!m.repeat,
    chainWrites: (op) => hub.chainOf(ops.rootOf(op)),
    creates: () => m.creates,
    outcomes: () => m.outcomes,
    cadence: (sig, now) => to.cadence.get(sig, now),
    online: () => m.online,
  };
  // (the senses came with this file: they saw nothing of it)
  delete env.senses;
  delete env.lateFeatures;
  return { env, spec: subjectAt(ops, m.spec) };
}
