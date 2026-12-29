// Reflex features: one decision as numbers. The facts of a situation (src/situation/facts.ts) are English sentences
// about quantities the runtime already holds as numbers: ages, gaps, counts, version conflicts, outcome streaks. This
// file hands those quantities to the model directly, so the model never has to read them back out of text.
//
// Rules:
//   - no names: no store, field, route, element or value text is a feature, only relations between them. Renaming
//     every identifier of an app leaves the vector unchanged (a second press adds a few flags of its own about the words
//     on the button, src/reflex/second.ts);
//   - pure: reads SitEnv and the subject, writes nothing, takes its time from the injected clock;
//   - absent is absent: an unknown quantity is left out (NaN in the vector), never a made-up default;
//   - no feature selects an action. They are inputs; the model decides (AGENTS.md, rule 2).

import type { OpRec } from "../trace/ops.js";
import { changeKey, type FieldHist } from "../state/hub.js";
import { leafOf } from "../state/fields.js";
import { conflictsOn, matchFields, newerConflict, newerSameSignature, pendingConflict } from "../situation/conflicts.js";
import { REFLEX_ACTIONS, TRIGGER_ACTIONS } from "../situation/questions.js";
import { analyzeBody, compareField, vhash, type Cmp } from "../situation/content.js";
import { commitAmbiguity, failureOf, hostOfSig } from "../situation/evidence.js";
import { builtinUnavailable, relatedInFlight } from "../situation/build.js";
import type { ReqMeta, SitEnv, SubjectSpec } from "../situation/env.js";
import { mainOf } from "./second.js";
import { actionOf, type Put } from "./sense.js";

export type FeatureMap = Record<string, number>;

const WINDOW = 10_000;
const MAX_PATHS = 24;

const lg = (x: number | undefined | null): number | undefined => (x === undefined || x === null || !(x >= 0) ? undefined : Math.log1p(x));
const div = (a: number | undefined, b: number | undefined): number | undefined => (a === undefined || b === undefined || !(b > 0) ? undefined : Math.min(1e4, a / b));

/** How long before now, or before `y`, something was, as the visitor sees it (src/trace/acts.ts). How long a request takes is told as it is. */
const since = (env: SitEnv, x: OpRec | number, y?: OpRec | number): number => Math.max(0, env.when(y) - env.when(x));

/** Two ops belong to one chain (either is an ancestor of the other). */
function sameChain(env: SitEnv, a: OpRec, writer: number | null): boolean {
  const w = env.ops.get(writer);
  return !!w && (env.ops.isAncestorOrSelf(a, w) || env.ops.isAncestorOrSelf(w, a));
}

/** The nearest request or message op in a chain. */
function netOf(env: SitEnv, op: OpRec | null | undefined): OpRec | undefined {
  let x: OpRec | undefined = op ?? undefined;
  for (let i = 0; x && i < 16; i++) {
    if (x.kind === "fetch" || x.kind === "xhr" || x.kind === "ws") return x;
    x = env.ops.get(x.cause);
  }
  return undefined;
}

// ------------------------------------------------------------------------------------------------------ origin

/** Where an op comes from: what started it, how long ago, and the user action behind it. */
function origin(env: SitEnv, put: Put, op: OpRec | null | undefined): void {
  put("o.none", !op);
  if (!op) return;
  const cause = env.ops.get(op.cause);
  const root = env.ops.rootOf(op);
  const u = env.ops.userOf(op);
  put("o.causeUser", cause?.kind === "user");
  put("o.causeTimer", cause?.kind === "timer");
  put("o.causeNet", !!cause && (cause.kind === "fetch" || cause.kind === "xhr" || cause.kind === "ws"));
  put("o.causeNone", !cause);
  put("o.causeInterval", !!cause && cause.name.startsWith("interval"));
  put("o.rootUser", root.kind === "user");
  put("o.rootAge", lg(since(env, root)));
  put("o.rootKids", Math.min(root.children, 50));
  put("o.siblings", cause ? Math.min(cause.children, 50) : undefined);
  let depth = 0;
  for (let c = cause; c && depth < 12; c = env.ops.get(c.cause)) depth++;
  put("o.depth", depth);
  put("o.user", !!u);
  if (u) {
    const a = actionOf(u);
    put("o.uAge", lg(since(env, u)));
    put("o.uToOp", lg(since(env, u, op)));
    put("o.uClick", a?.kind === "click");
    put("o.uSubmit", a?.kind === "submit");
    put("o.uType", a?.kind === "type" || a?.kind === "change" || a?.kind === "key");
    put("o.uNav", a?.kind === "nav");
    put("o.uClicks", a?.clicks);
  }
}

// ------------------------------------------------------------------------------------------------- repetition

/** Two user actions of the same kind: how far apart, on the same element, what happened in between. */
function pairOfActions(env: SitEnv, put: Put, a: OpRec, b: OpRec, firstReq?: OpRec): void {
  const [u1, u2] = a.start <= b.start ? [a, b] : [b, a];
  put("r.uGap", lg(since(env, u1, u2)));
  const a1 = actionOf(u1);
  const a2 = actionOf(u2);
  // (by element where it is known: a button that says "Sending…" after the first click is the same button, and two
  // "Delete" buttons are not)
  put("r.sameElement", a1?.el !== undefined && a2?.el !== undefined ? a1.el === a2.el && a1.kind === a2.kind : u1.name === u2.name);
  put("r.clicks", a2?.clicks);
  put("r.sameValue", a1?.value === a2?.value);
  if (firstReq) put("r.firstPending", firstReq.start <= u2.start && (firstReq.end === undefined || env.when(firstReq.end) > env.when(u2)));
  let between = 0;
  for (const x of env.hub.changedSince(u1.startSeq)) if (x.hist.some((h) => h.seq > u1.startSeq && h.seq <= u2.startSeq)) between++;
  put("r.between", Math.min(between, 30));
  // other user actions between the two (a new selection, an edit) speak for a new intent
  let acts = 0;
  for (let id = u1.id + 1; id < u2.id && id < u1.id + 400; id++) if (env.ops.get(id)?.kind === "user") acts++;
  put("r.actsBetween", Math.min(acts, 30));
}

// -------------------------------------------------------------------------------------------------- requests

/** Everything known about a request: its kind, twins, peers of its signature, history of the endpoint and origin. `age`:
 * how long ago the app asked for it. */
function request(env: SitEnv, put: Put, op: OpRec, req: ReqMeta, now: number, age = now - op.start): void {
  put("q.get", req.method === "GET");
  put("q.post", req.method === "POST");
  put("q.put", req.method === "PUT" || req.method === "PATCH");
  put("q.del", req.method === "DELETE");
  put("q.idem", req.idempotent);
  put("q.replay", req.replayable);
  put("q.fetch", req.transport === "fetch");
  // how much it says: a GraphQL request says its variables, the query is the app's own text
  put("q.body", lg(req.said ?? req.bodyBytes ?? 0));
  const keys = env.idempotencyHeaders();
  const fields = env.idempotencyBodyFields?.();
  put("q.key", !!req.headers?.some((h) => keys.has(h)) || !!(fields?.size && req.bodyKeys?.some((k) => fields.has(k))));
  put("q.cross", hostOfSig(req.signature) !== "same-origin");
  put("q.attempt", op.attempt);
  put("q.age", lg(age));
  endpoint(env, put, op, req.signature, now);

  // twins: the same request (method, URL, body) in the last 10 s; a write that its own code sends again after the
  // answer to the one before (one row after the other) has none, nor has one that asks for something new
  const loop = !req.idempotent && env.ops.ancestors(op).some((a) => a.identity === op.identity && a.status === "ok");
  const twins = loop || op.anew ? [] : env.identical(req.identity).filter((o) => o.id !== op.id && now - o.start <= WINDOW && o.attempt === 1);
  put("t.n", twins.length);
  if (twins.length) {
    const last = twins[twins.length - 1];
    put("t.repeat", env.isRepeat?.(req.identity, op.id));
    put("t.flying", twins.filter((o) => o.end === undefined).length);
    const gap = Math.abs(env.when(op) - env.when(last));
    put("t.gap", lg(gap));
    put("t.lastFlying", last.end === undefined);
    put("t.lastOk", last.end === undefined ? undefined : last.status === "ok");
    put("t.lastAborted", last.status === "aborted");
    put("t.sinceEnd", last.end === undefined ? undefined : lg(since(env, last.end)));
    const u1 = env.ops.userOf(op);
    const u2 = env.ops.userOf(last);
    put("t.sameUser", !!u1 && !!u2 && u1.id === u2.id);
    put("t.twoUsers", !!u1 && !!u2 && u1.id !== u2.id);
    put("t.noUser", !u1 && !u2);
    put("t.sameCause", op.cause !== undefined && op.cause === last.cause);
    put("t.sameRoot", op.root === last.root);
    const id = env.parts.identity(req.identity);
    put("t.usual", lg(id?.gapEwma));
    put("t.seen", id?.n);
    put("t.gapRatio", id && id.n > 2 ? div(gap, id.gapEwma) : undefined);
    if (u1 && u2 && u1.id !== u2.id) pairOfActions(env, put, u1, u2, last);
    // a write that finished between the two: a reload after a save is wanted, not a repeat
    let writes = 0;
    for (const o of env.ops.byId.values()) if (o.end !== undefined && o.end > last.start && o.end <= now && o.method && o.method !== "GET" && o.method !== "HEAD" && o.id !== op.id && !twins.includes(o)) writes++;
    put("t.writesBetween", Math.min(writes, 20));
  }
  const c = req.method === "GET" ? env.cached(req.identity) : undefined;
  put("c.has", !!c);
  if (c) put("c.age", lg(since(env, c.t)));
}

/** The history of an endpoint and what its peers and the rest of the origin are doing right now. */
function endpoint(env: SitEnv, put: Put, op: OpRec, name: string, now: number, took = (op.end ?? now) - op.start): void {
  // a GraphQL operation is an endpoint of its own
  const base = op.part ? env.parts : env.base;
  const sig = op.part ?? name;
  const st = base.stats(sig);
  put("e.count", lg(st?.count ?? 0));
  if (st) {
    put("e.streak", st.failStreak);
    put("e.sinceOk", st.lastSuccess === undefined ? undefined : lg(since(env, st.lastSuccess)));
    put("e.everOk", st.lastSuccess !== undefined);
    put("e.sinceFail", st.lastFailure === undefined ? undefined : lg(since(env, st.lastFailure)));
    const fc = base.failureCounts(sig);
    put("e.failRate", fc.of ? fc.failed / fc.of : undefined);
    put("e.outcomes", fc.of);
    // a streak of one repeated status is an outage or a real rejection; mixed ones are a flaky network
    const bad = st.outcomes.slice(-Math.max(1, st.failStreak)).filter((o) => o.startsWith("!"));
    put("e.sameFail", bad.length > 1 ? new Set(bad).size === 1 : undefined);
  }
  const lat = base.latency(sig);
  if (lat) {
    put("e.median", lg(lat.median));
    put("e.p95", lg(lat.p95));
    put("e.spread", div(lat.p95, lat.median));
    put("e.ratio", div(took, lat.median));
    put("e.ratioP95", div(took, lat.p95));
  }
  const r = base.rate(sig, now);
  put("e.recent", r.recent);
  put("e.usual", r.usual);
  put("e.hot", div(r.recent, r.usual));
  const cad = env.cadence(sig, now);
  put("e.periodic", cad?.kind === "periodic");
  put("e.debounced", cad?.kind === "debounced");
  if (cad?.kind === "periodic") {
    put("e.period", lg(cad.period));
    put("e.nextIn", (cad.next - now) / Math.max(1, cad.period));
  } else if (cad) put("e.delay", lg(cad.delay));

  // peers: other requests of the signature still in flight
  let peers = 0;
  let newer = 0;
  let older = 0;
  let sameRoot = 0;
  let nearest = Infinity;
  let flying = 0;
  let writesFlying = 0;
  for (const o of env.ops.inFlight) {
    if (o === op || o.kind === "user" || o.kind === "timer" || o.kind === "task") continue;
    flying++;
    if (o.method && o.method !== "GET" && o.method !== "HEAD") writesFlying++;
    if (o.name !== op.name || o.part !== op.part || o.kind !== op.kind) continue;
    peers++;
    if (o.start > op.start || (o.start === op.start && o.id > op.id)) newer++;
    else older++;
    if (o.root === op.root) sameRoot++;
    nearest = Math.min(nearest, Math.abs(env.when(o) - env.when(op)));
  }
  put("p.n", peers);
  put("p.newer", newer);
  put("p.older", older);
  put("p.sameRoot", sameRoot);
  put("p.near", peers ? lg(nearest) : undefined);
  put("p.flying", flying);
  put("p.writes", writesFlying);

  // the origin: is everything failing, or only this endpoint?
  const host = hostOfSig(name);
  let ok = 0;
  let bad = 0;
  const badSigs = new Set<string>();
  for (const o of env.outcomes()) {
    if (now - o.t > WINDOW || o.host !== host || (o.part ?? o.sig) === sig) continue;
    if (o.ok) ok++;
    else {
      bad++;
      badSigs.add(o.part ?? o.sig);
    }
  }
  put("n.ok", ok);
  put("n.bad", bad);
  put("n.badSigs", badSigs.size);
  put("n.offline", env.online() === false);
}

// ----------------------------------------------------------------------------------------------------- state

/** The fields a subject would write: who wrote them since it started, and whether anything local is unconfirmed. */
function fieldsOf(env: SitEnv, put: Put, X: OpRec | null, paths: string[], now: number): void {
  const ps = paths.slice(0, MAX_PATHS);
  put("s.fields", Math.min(paths.length, 64));
  let newer = 0;
  let pending = 0;
  let newestGap = -Infinity;
  let newestAge = Infinity;
  let writerLater = 0;
  let writerSame = 0;
  let sibling = 0;
  let writerAct = 0;
  let writerPush = 0;
  let others = 0;
  let own = 0;
  let userWrites = 0;
  let marks = 0;
  let markAge = Infinity;
  let pendAge = Infinity;
  let untouched = 0;
  let lastWrite = Infinity;
  const ux = X ? env.ops.userOf(X) : undefined;
  for (const p of ps) {
    const f = env.hub.field(p);
    if (f?.mark) {
      marks++;
      markAge = Math.min(markAge, since(env, f.mark.t));
    }
    if (f && f.v > 0) lastWrite = Math.min(lastWrite, since(env, f.t));
    const pc = pendingConflict(env, X, p, now);
    if (pc) {
      pending++;
      pendAge = Math.min(pendAge, since(env, pc.t));
    }
    if (!X) continue;
    const log = env.hub.logSince(p, X.startSeq);
    if (!log.length) untouched++;
    for (const e of log) {
      if (sameChain(env, X, e.writer)) own++;
      else {
        others++;
        if (e.user) userWrites++;
      }
    }
    const nc = newerConflict(env, X, p);
    if (nc) {
      newer++;
      newestAge = Math.min(newestAge, since(env, nc.t));
      const w = nc.writer;
      if (w) {
        newestGap = Math.max(newestGap, env.when(w) - env.when(X));
        if (w.name === X.name && w.kind === X.kind) writerSame++;
        if (w.kind === "ws") writerPush++;
        if (w.cause !== undefined && w.cause === X.cause && w.start === X.start) sibling++;
        const uw = env.ops.userOf(w);
        if (uw && (uw.start > X.start || (ux && uw.start > ux.start))) writerLater++;
        if (uw) writerAct++;
      }
    }
  }
  put("s.newer", newer);
  if (newer) {
    put("s.newerGap", lg(newestGap));
    put("s.newerAge", lg(newestAge));
    put("s.newerSameSig", writerSame / newer);
    put("s.newerSibling", sibling / newer);
    put("s.newerLaterAct", writerLater / newer);
    put("s.newerUser", writerAct / newer);
    put("s.newerPush", writerPush / newer);
  }
  put("s.newerFlying", X ? newerSameSignature(env, X) : undefined);
  put("s.pending", pending);
  put("s.pendAge", pending ? lg(pendAge) : undefined);
  put("s.others", Math.min(others, 100));
  put("s.own", Math.min(own, 100));
  put("s.userWrites", Math.min(userWrites, 100));
  put("s.untouched", ps.length && X ? untouched / ps.length : undefined);
  put("s.marks", marks);
  put("s.markAge", marks ? lg(markAge) : undefined);
  put("s.lastWrite", lastWrite === Infinity ? undefined : lg(lastWrite));
  if (X) {
    // inputs that moved since it started: other fields of the same stores, by whom
    const set = new Set(paths);
    const stores = new Set(paths.map((p) => p.split(".")[0]));
    let moved = 0;
    let movedSame = 0;
    let movedUser = 0;
    for (const x of env.hub.changedSince(X.startSeq)) {
      if (set.has(x.path)) continue;
      const log = env.hub.logSince(x.path, X.startSeq).filter((e) => !sameChain(env, X, e.writer));
      if (!log.length) continue;
      moved++;
      if (stores.has(x.path.split(".")[0])) movedSame++;
      if (log.some((e) => e.user)) movedUser++;
    }
    put("s.moved", Math.min(moved, 50));
    put("s.movedSame", Math.min(movedSame, 50));
    put("s.movedUser", Math.min(movedUser, 50));
    put("s.related", relatedInFlight(env, X, paths).length);
  }
}

/** What the incoming values would do to the current ones. */
function content(env: SitEnv, put: Put, cmps: Cmp[], total: number): void {
  let same = 0;
  let revert = 0;
  let revertNewer = 0;
  let atStart = 0;
  let typed = 0;
  let shorter = 0;
  let cells = 0;
  let items = 0;
  let added = 0;
  let removed = 0;
  let itemReverts = 0;
  let touchedNewer = 0;
  let newerKept = 0;
  let toEmpty = 0;
  let sizeUp = 0;
  let sizeDown = 0;
  for (const c of cmps) {
    if (c.same) {
      same++;
      continue;
    }
    if (c.revertOf) {
      revert++;
      if (c.revertOf.user || env.ops.get(c.revertOf.root)?.kind === "user") revertNewer++;
    }
    if (c.start && vhash(c.start.value) === vhash(c.incoming)) atStart++;
    if (c.user) {
      typed++;
      if (typeof c.current === "string" && typeof c.incoming === "string" && c.incoming.length < c.current.length) shorter++;
    }
    if (c.incoming === null || c.incoming === undefined || c.incoming === "" || (Array.isArray(c.incoming) && !c.incoming.length)) toEmpty++;
    if (Array.isArray(c.incoming) && Array.isArray(c.current)) {
      if (c.incoming.length > c.current.length) sizeUp++;
      if (c.incoming.length < c.current.length) sizeDown++;
    }
    if (c.items) {
      cells += c.items.changedCells;
      items += c.items.changedItems;
      added += c.items.added;
      removed += c.items.removed;
      itemReverts += c.items.reverts.length;
      touchedNewer += c.items.newer.length;
      if (c.items.newer.length && c.items.newerSame) newerKept++;
    }
  }
  put("v.seen", cmps.length);
  put("v.located", total ? cmps.length / total : undefined);
  if (!cmps.length) return;
  put("v.same", same / cmps.length);
  put("v.changed", cmps.length - same);
  put("v.revert", revert);
  put("v.revertUser", revertNewer);
  put("v.atStart", atStart);
  put("v.typed", typed);
  put("v.shorter", shorter);
  put("v.toEmpty", toEmpty);
  put("v.up", sizeUp);
  put("v.down", sizeDown);
  put("v.cells", Math.min(cells, 200));
  put("v.items", Math.min(items, 200));
  put("v.added", Math.min(added, 200));
  put("v.removed", Math.min(removed, 200));
  put("v.itemReverts", Math.min(itemReverts, 200));
  put("v.itemsNewer", Math.min(touchedNewer, 200));
  put("v.newerKept", newerKept);
}

/** Lists that were loaded after a create but lack the created item, or hold it twice. */
function created(env: SitEnv, put: Put, lists: { value: unknown; loadedAt?: number }[], now: number): void {
  let missing = 0;
  let twice = 0;
  const creates = env.creates().filter((c) => now - c.t <= WINDOW);
  put("w.creates", creates.length);
  if (!creates.length) return;
  for (const l of lists) {
    if (!Array.isArray(l.value)) continue;
    const o = l.value.find((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x));
    if (!o) continue;
    const key = ["id", "_id", "uuid", "slug", "key"].find((k) => typeof o[k] === "string" || typeof o[k] === "number");
    if (!key) continue;
    const have = new Set(Object.keys(o));
    for (const c of creates) {
      const shared = c.keys.filter((k) => have.has(k)).length;
      if (!shared || shared / new Set([...have, ...c.keys]).size < 0.4) continue;
      for (const id of c.ids.slice(0, 5)) {
        let n = 0;
        for (const x of l.value) if (x && typeof x === "object" && String((x as Record<string, unknown>)[key]) === id) n++;
        if (n >= 2) twice++;
        else if (n === 0 && l.loadedAt !== undefined && l.loadedAt >= c.t) missing++;
      }
    }
  }
  put("w.missing", missing);
  put("w.twice", twice);
}

/** Fields a chain wrote; unknown on a page that shows GenClass none of its state: there "wrote nothing" says nothing. */
const wrote = (env: SitEnv, n: number): number | undefined => (env.hub.stores.size ? n : undefined);

/** How the app stands right now: settled or busy, how old its last consistent state is, recent errors. */
function app(env: SitEnv, put: Put): void {
  const { stores } = env.hub;
  put("a.stores", lg(stores.size));
  if (stores.size) put("a.writable", [...stores.values()].filter((s) => s.writable).length / stores.size);
  let flying = 0;
  for (const o of env.ops.inFlight) if (o.kind !== "user") flying++;
  put("a.flying", flying);
  const lc = env.lastConsistent();
  put("a.consistent", !!lc);
  if (lc) {
    put("a.consistentAge", lg(since(env, lc.t)));
    put("a.writesSince", Math.min(200, env.hub.changedSince(lc.seq).reduce((n, x) => n + x.count, 0)));
  }
  put("a.errors", env.recentErrors().length);
}

// ---------------------------------------------------------------------------------------------------- entry

function mutation(env: SitEnv, put: Put, s: Extract<SubjectSpec, { trigger: "mutation" }>, now: number): void {
  const m = s.m;
  const C = m.cause;
  const paths = m.changes.map((c) => c.path);
  origin(env, put, C);
  put("m.changes", Math.min(m.changes.length, 50));
  put("m.defers", m.defers);
  put("m.user", m.userSync);
  fieldsOf(env, put, C, paths, now);
  if (C) content(env, put, m.changes.filter((c) => c.afterLeaf !== undefined).slice(0, MAX_PATHS).map((c) => compareField(env, C, c.path, c.after, c.before)), m.changes.length);
  const net = netOf(env, C);
  put("m.net", !!net);
  if (net) {
    endpoint(env, put, net, net.name, now);
    put("m.netGet", net.method === "GET");
    put("m.netPush", net.kind === "ws");
    put("m.netFailed", net.status === "error");
    put("m.netDone", net.end !== undefined);
    put("m.netAge", lg(now - net.start));
  }
  created(env, put, m.changes.filter((c) => Array.isArray(c.after)).map((c) => ({ value: c.after, ...(net ? { loadedAt: net.start } : {}) })), now);
  // the same change (same fields, same delta) applied before
  const key = changeKey(m.changes);
  const reps = env.hub.recent.filter((r) => r.key === key && now - r.t <= WINDOW);
  const adds = m.changes.filter((c) => c.delta.startsWith("n:") || c.delta.startsWith("a:")).length;
  put("m.additive", m.changes.length ? adds / m.changes.length : undefined);
  put("m.reps", reps.length);
  if (reps.length) {
    const last = reps[reps.length - 1];
    put("m.repGap", lg(since(env, last.t)));
    const w = env.ops.get(last.writer);
    const u1 = env.ops.userOf(C);
    const u2 = env.ops.userOf(w);
    put("m.repSameUser", !!u1 && !!u2 && u1.id === u2.id);
    put("m.repTwoUsers", !!u1 && !!u2 && u1.id !== u2.id);
    put("m.repSameCause", !!C && !!w && C.name === w.name);
    if (reps.length > 1) put("m.repSteady", div(since(env, last.t), since(env, reps[reps.length - 2].t, last.t)));
    if (u1 && u2 && u1.id !== u2.id) pairOfActions(env, put, u2, u1);
  }
  const st = env.hub.get(m.store);
  put("m.ahead", st ? st.queue.filter((x) => x.id < m.id).length : 0);
  const broken = env.previewInvariants?.(m) ?? [];
  put("i.breaks", broken.length);
  put("i.held", broken.length ? lg(Math.max(...broken.map((v) => v.held))) : undefined);
  app(env, put);
}

function delivery(env: SitEnv, put: Put, s: Extract<SubjectSpec, { trigger: "delivery" }>, now: number): void {
  const X = s.op;
  origin(env, put, X);
  if (s.req) request(env, put, X, s.req, now);
  else endpoint(env, put, X, X.name, now);
  put("d.push", s.channel !== "response");
  put("d.defers", s.defers);
  put("d.queued", s.queuedAhead);
  put("d.known", s.predicted.source !== "unknown");
  put("d.profiled", s.predicted.source === "profile");
  put("d.wrote", s.predicted.of ? s.predicted.seen / s.predicted.of : undefined);
  put("d.wroteOf", lg(s.predicted.of));
  put("d.conflicts", s.conflicts.length);
  fieldsOf(env, put, X, [...new Set([...s.conflicts.map((c) => c.path), ...s.matched])], now);
  const c = s.content ?? (s.body !== undefined ? analyzeBody(env, X, s.body, s.matched) : undefined);
  put("d.body", !!c);
  if (s.late) env.lateFeatures?.(s, put);
  if (c) {
    content(env, put, c.cmps, s.matched.length);
    created(env, put, c.located.map((l) => ({ value: l.value, loadedAt: X.start })), now);
  }
  app(env, put);
}

function failure(env: SitEnv, put: Put, s: Extract<SubjectSpec, { trigger: "failure" }>, now: number): void {
  origin(env, put, s.op);
  request(env, put, s.op, s.req, now);
  const f = s.failure;
  put("f.network", f.kind === "network");
  put("f.timeout", f.kind === "timeout");
  put("f.http", f.kind === "http");
  if (f.kind === "http") {
    const c = f.status ?? 0;
    put("f.status", c);
    put("f.gateway", c === 502 || c === 503 || c === 504);
    put("f.busy", c === 429 || c === 408);
    put("f.auth", c === 401 || c === 403);
  }
  put("f.took", lg(f.durMs));
  put("f.ambiguous", !!commitAmbiguity(s.req.method, f, env.base.latency(s.req.signature))?.ambiguous);
  put("f.wrote", wrote(env, env.chainWrites(s.op).length));
  app(env, put);
}

function chain(env: SitEnv, put: Put, op: OpRec | null): void {
  const w = op ? env.chainWrites(op) : [];
  put("h.n", wrote(env, w.length));
  if (!w.length) return;
  put("h.over", w.filter((x) => !x.lastIsChain).length / w.length);
  put("h.known", w.filter((x) => x.before !== undefined).length / w.length);
  put("h.writes", Math.min(100, w.reduce((n, x) => n + x.count, 0)));
  let marks = 0;
  let empty = 0;
  let back = 0;
  let error = false;
  for (const x of w) {
    if (env.hub.field(x.path)?.mark) marks++;
    const v = env.hub.valueAt(x.path);
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length)) empty++;
    if (x.before && !x.before.removed && leafOf(x.before.value).hash === leafOf(v).hash) back++;
    if (v && /err(or)?s?$/i.test(x.path) && (!Array.isArray(v) || v.length)) error = true;
  }
  put("h.error", error); // the app says itself that something failed
  put("h.marks", marks);
  put("h.empty", empty / w.length);
  put("h.unchanged", back / w.length);
}

function inconsistency(env: SitEnv, put: Put, s: Extract<SubjectSpec, { trigger: "inconsistency" }>, now: number): void {
  if (s.press) {
    // the write behind a change that was shown too early, as its endpoint and its failure are described elsewhere
    const { op } = s.press;
    origin(env, put, op);
    endpoint(env, put, op, op.name, now);
    put("q.del", op.method === "DELETE");
    put("q.cross", hostOfSig(op.name) !== "same-origin");
    put("f.network", op.code === "network");
    put("f.timeout", op.code === "timeout");
    put("f.status", typeof op.code === "number" ? op.code : undefined);
    put("f.auth", op.code === 401 || op.code === 403);
    chain(env, put, op);
    return app(env, put);
  }
  const vs = s.violations;
  put("i.n", vs.length);
  put("i.dev", vs.some((v) => v.developer));
  put("i.held", vs.length ? lg(Math.max(...vs.map((v) => v.held))) : undefined);
  put("i.fields", new Set(vs.flatMap((v) => v.fields)).size);
  // the kind of relation that broke, and how far off it is (as a share of what it should be)
  const kind = vs[0]?.id.split(":")[0];
  put("i.len", kind === "len");
  put("i.sum", kind === "sum" || kind === "sumprod" || kind === "count");
  put("i.nonneg", kind === "nonneg");
  put("i.unique", kind === "unique");
  const [, is, should] = /= (-?[\d,.]+), .* = (-?[\d,.]+)$/.exec(vs[0]?.values ?? "") ?? [];
  const n = (t: string) => Number(t.replace(/,/g, ""));
  if (is && should) put("i.off", Math.min(5, Math.abs(n(is) - n(should)) / Math.max(1, Math.abs(n(should)))));
  const lc = env.lastConsistent();
  const hs: FieldHist[] = [];
  let quiet = 0;
  const fields = [...new Set(vs.flatMap((v) => v.fields))].slice(0, MAX_PATHS);
  let marks = 0;
  for (const p of fields) {
    const w = env.hub.writesSince(p, lc ? lc.seq : 0);
    if (!w.length) quiet++;
    hs.push(...w);
    if (env.hub.field(p)?.mark) marks++;
  }
  hs.sort((a, b) => b.seq - a.seq);
  put("i.quiet", fields.length ? quiet / fields.length : undefined);
  put("i.writes", Math.min(hs.length, 100));
  put("s.marks", marks);
  if (hs.length) {
    const h = hs[0];
    put("i.age", lg(since(env, h.t)));
    put("i.user", h.user);
    const w = env.ops.get(h.writer);
    origin(env, put, w);
    const net = netOf(env, w);
    put("m.net", !!net);
    if (net) endpoint(env, put, net, net.name, now);
    put("i.writers", new Set(hs.map((x) => x.writer)).size);
  }
  created(
    env,
    put,
    fields.map((p) => {
      const net = netOf(env, env.ops.get(env.hub.field(p)?.writer));
      return { value: env.hub.valueAt(p), ...(net ? { loadedAt: net.start } : {}) };
    }),
    now,
  );
  app(env, put);
}

function transition(env: SitEnv, put: Put, s: Extract<SubjectSpec, { trigger: "transition" }>, now: number): void {
  const op = s.op;
  origin(env, put, op);
  const net = netOf(env, op);
  put("m.net", !!net);
  if (net) {
    endpoint(env, put, net, net.name, now);
    put("m.netGet", net.method === "GET");
    put("m.netFailed", net.status === "error");
  }
  for (const k of ["set", "kind", "status", "writes"] as const) {
    const u = s.unusual.find((x) => x.component === k);
    put(`x.${k}`, !!u);
    if (!u) continue;
    put(`x.${k}Of`, lg(u.of));
    put(`x.${k}Usual`, u.of ? u.usualCount / u.of : undefined);
    put(`x.${k}Seen`, u.seen);
    if (k === "set") {
      const usual = new Set(u.usual ? u.usual.split(",") : []);
      const seen = u.observed ? u.observed.split(",") : [];
      put("x.setNone", !seen.length);
      put("x.setLess", seen.length > 0 && seen.every((f) => usual.has(f)) && seen.length < usual.size);
      put("x.setMore", seen.some((f) => !usual.has(f)));
    }
  }
  put("x.ok", op.status === "ok");
  put("x.aborted", op.status === "aborted");
  put("x.took", lg((op.end ?? now) - op.start));
  chain(env, put, op);
  if (op.chain) fieldsOf(env, put, op, matchFields(env, [...op.chain.keys()]), now);
  const lc = env.consistentBefore(env.ops.rootOf(op).startSeq);
  put("x.before", !!lc);
  if (lc) put("x.beforeAge", lg(since(env, lc.t)));
  app(env, put);
}

function error(env: SitEnv, put: Put, s: Extract<SubjectSpec, { trigger: "error" }>, now: number): void {
  const op = s.op;
  origin(env, put, op);
  put("k.same", env.recentErrors().filter((x) => x.key === s.error.key).length);
  put("k.type", s.error.name === "TypeError" || s.error.name === "ReferenceError" || s.error.name === "RangeError");
  if (op) {
    put("k.age", lg(now - op.start));
    const net = netOf(env, op);
    put("m.net", !!net);
    if (net) {
      endpoint(env, put, net, net.name, now);
      put("m.netGet", net.method === "GET");
      put("m.netFailed", net.status === "error");
      const f = failureOf(net);
      put("f.network", f?.kind === "network");
      put("f.timeout", f?.kind === "timeout");
      put("f.status", f?.status);
      if (f) put("f.ambiguous", !!commitAmbiguity(net.method ?? "GET", f, env.base.latency(net.name))?.ambiguous);
    }
    const ps = env.chainWrites(op).map((w) => w.path);
    fieldsOf(env, put, op, ps, now);
    put("d.conflicts", conflictsOn(env, op, ps.slice(0, MAX_PATHS), now).length);
  }
  chain(env, put, op);
  app(env, put);
}

/** A second press: what is known of the request that the first one made; the rest are its sense's own numbers (`k.`, src/reflex/second.ts). */
function press(env: SitEnv, put: Put, s: Extract<SubjectSpec, { trigger: "press" }>, now: number): void {
  const op = mainOf(s.press2.sent);
  if (op) {
    put("q.get", op.method === "GET");
    put("q.post", op.method === "POST");
    put("q.put", op.method === "PUT" || op.method === "PATCH");
    put("q.del", op.method === "DELETE");
    const age = since(env, op);
    put("q.age", lg(age));
    endpoint(env, put, op, op.name, now, op.end === undefined ? age : undefined);
  }
  app(env, put);
}

/** The features of a subject, by name. Unknown quantities are absent. */
export function reflexFeatures(env: SitEnv, s: SubjectSpec): FeatureMap {
  const out: FeatureMap = {};
  const put: Put = (name, v) => {
    if (v === undefined || v === null) return;
    const x = typeof v === "number" ? v : v ? 1 : 0;
    if (Number.isFinite(x)) out[name] = x;
  };
  const now = env.now();
  // what can be done here at all (the same rules that decide which actions the situation offers)
  for (const a of [...TRIGGER_ACTIONS[s.trigger], ...(REFLEX_ACTIONS[s.trigger] ?? [])]) put(`can.${a}`, builtinUnavailable(env, s, a) === null);
  switch (s.trigger) {
    case "mutation":
      mutation(env, put, s, now);
      break;
    case "request":
      origin(env, put, s.op);
      // (not sent yet: what the page is still busy with says how fast the device is)
      request(env, put, s.op, s.req, now, since(env, s.op));
      app(env, put);
      break;
    case "delivery":
      delivery(env, put, s, now);
      break;
    case "failure":
      failure(env, put, s, now);
      break;
    case "stall":
      origin(env, put, s.op);
      request(env, put, s.op, s.req, now);
      app(env, put);
      break;
    case "inconsistency":
      inconsistency(env, put, s, now);
      break;
    case "transition":
      transition(env, put, s, now);
      break;
    case "error":
      error(env, put, s, now);
      break;
    case "press":
      press(env, put, s, now);
      break;
    case "ask":
      break;
  }
  env.senses?.(s, put);
  return out;
}
