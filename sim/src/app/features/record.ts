// A short list of records that the visitor changes in place: a status, a mark, a number up or down, now and then one is
// removed. What differs from app to app is what a repeat of a failed save depends on: PATCH that sets a value, PATCH that
// adds (`{delta: 1}`), PUT of the whole record; an answer with the whole record, with what was changed, with next to
// nothing or empty; a server that writes values its own way; keys; the app's own second try; a login that changes. The
// visitor often presses again after an error was shown.

import type { Item } from "../../net/server.js";
import type { FeatureDef, UserStep } from "../feature.js";
import { round2 } from "../feature.js";
import { title } from "../naming.js";
import { apiOf, errMsg, seedItems, weightsOf } from "./common.js";
import { Login, loginServer, makeLogin, type LoginSpec } from "./login.js";
import { trouble } from "./trouble.js";

export interface RecordSpec {
  id: string;
  api: string;
  store: string;
  f: { list: string; saving: string; error: string };
  path: string;
  items: Item[];
  nameField: string;
  /** The changed fields. */
  num: string;
  step: number;
  pick: string;
  options: string[];
  mark: string;
  method: "PATCH" | "PUT";
  /** How a number goes up: the new value, or what to add. */
  add: "value" | "delta" | "op";
  addWord: string;
  echo: "item" | "changed" | "body" | "meta" | "none";
  /** The server writes the status in its own way ("Paid" becomes "PAID"). */
  ownWay: boolean;
  optimistic: boolean;
  onFail: "rollback" | "keep" | "reload";
  /** Answers for a record that was changed again since are not shown, nor lists read while a change is on its way. */
  guard: boolean;
  /** The changes of one record are sent one after another. */
  queue: boolean;
  retry: number;
  /** The app gives a request up after this long (ms; 0: never). */
  wait: number;
  keys: boolean;
  /** The list is read again after each save. */
  reread: boolean;
  /** The list is read again when the network is back. */
  online: boolean;
  login: LoginSpec | null;
  labels: string[];
}

type Obj = Record<string, unknown>;

export const record: FeatureDef<RecordSpec> = {
  kind: "record",
  make({ rng, domain, entity, naming, id, api, clean }) {
    const e = entity;
    const num = naming.word(e.nums[0]?.[0] ?? "count");
    const pick = naming.word(e.status.length > 1 ? "status" : "priority");
    const options = e.status.length > 1 ? e.status : ["low", "normal", "high"];
    const mark = naming.word(e.flags[0] ?? "done");
    const items = seedItems(rng, e, rng.int(2, 5)).map((it) => ({ [e.name]: it[e.name]!, [num]: rng.int(1, 40), [pick]: options[0]!, [mark]: rng.bool(0.3) }));
    const method = rng.weighted([["PATCH", 4], ["PUT", 1]] as const);
    const path = naming.route(e.p);
    return {
      id,
      api: api.name,
      store: naming.store(rng.pick([e.p, domain.docs[0]?.[0] ?? e.p]), rng.pick(["", "table", "board", "state"])),
      f: { list: naming.field("list", id), saving: naming.field("saving", id), error: naming.field("error", id) },
      path,
      items,
      nameField: e.name,
      num,
      step: rng.pick([1, 1, 1, 5]),
      pick,
      options,
      mark,
      method,
      add: method === "PUT" ? "value" : rng.weighted([["value", 4], ["delta", 3], ["op", 1]] as const),
      addWord: rng.pick(["delta", "increment", "by", "change", "adjust"]),
      echo: rng.weighted([["item", 5], ["changed", 2], ["body", 1], ["meta", 1], ["none", 2]] as const),
      ownWay: rng.bool(0.15),
      optimistic: rng.bool(0.6),
      onFail: clean ? "rollback" : rng.weighted([["rollback", 4], ["keep", 2], ["reload", 2]] as const),
      guard: clean || rng.bool(0.5),
      queue: clean || rng.bool(0.3),
      retry: rng.weighted([[0, 6], [1, 1], [2, 1]] as const),
      wait: rng.weighted([[0, 5], [8000, 1], [10000, 2], [30000, 1]] as const),
      keys: rng.bool(0.15),
      reread: rng.bool(0.25),
      online: rng.bool(0.25),
      login: rng.fork("login").bool(0.25) ? makeLogin(rng.fork("login-spec"), naming, clean) : null,
      labels: items.map((it) => String(it[e.name])),
    };
  },
  pattern(s) {
    return [`${s.method.toLowerCase()}:${s.add}`, `echo:${s.echo}`, s.optimistic ? `fail:${s.onFail}` : "after", s.guard ? "guard" : "noguard", s.queue ? "queue" : "parallel", s.retry ? "retry" : "noretry", ...(s.keys ? ["keys"] : []), ...(s.ownWay ? ["own-way"] : []), ...(s.login ? ["login"] : [])];
  },
  server(s, srv, db) {
    const api = apiOf(s.api);
    const coll = `${s.id}:records`;
    for (const it of s.items) db.insert(coll, it, `seed:${JSON.stringify(it)}`);
    const known = loginServer(s.id, s.login, srv);
    const resource = `c:${coll}`;
    srv.route("GET", s.path, known(() => ({ status: 200, body: api.list(db.list(coll)) })), { feature: s.id, kind: "read", idempotent: true, resource });
    const clean = (k: string, v: unknown) => (s.ownWay && k === s.pick ? String(v).toUpperCase() : v) as Item[string];
    srv.route(s.method, `${s.path}/:id`, known((q) => {
      const it = db.get(coll, q.params.id!);
      if (!it) return { status: 404, body: { error: "not_found" } };
      const b = (q.body ?? {}) as Obj;
      const by = s.add === "delta" ? b[s.addWord] : s.add === "op" && b.op === "add" ? b.value : undefined;
      const patch: Item = {};
      if (typeof by === "number") patch[s.num] = round2(Number(it[s.num]) + by);
      else for (const k of [s.num, s.pick, s.mark]) if (k in b) patch[k] = clean(k, b[k]);
      const now = db.update(coll, String(it.id), patch, q.t)!;
      if (s.echo === "none") return { status: 204 };
      return { status: 200, body: api.one(s.echo === "item" ? now : s.echo === "changed" ? { id: now.id!, ...patch } : s.echo === "body" ? { id: now.id!, ...b } : { id: now.id!, version: now.version! }) };
    }), { feature: s.id, kind: "write", idempotent: s.add === "value", resource });
    srv.route("DELETE", `${s.path}/:id`, known((q) => (db.remove(coll, q.params.id!, q.t) ? { status: 204 } : { status: 404, body: { error: "not_found" } })), { feature: s.id, kind: "write", idempotent: true, resource });
  },
  client(s, env, kit) {
    const F = s.f;
    const S = env.store(s.store, s.id, { [F.list]: [] as Item[], [F.saving]: false, [F.error]: null } as Obj, {
      weights: weightsOf([[F.list, 1], [F.saving, 0.1], [F.error, 0]]),
      resync: () => load("resync"),
    });
    const login = new Login(s.login, s.id, env, kit);
    const listOf = () => S.get()[F.list] as Item[];
    let reads = 0;
    async function load(role: "load" | "refetch" | "resync", intent?: number): Promise<void> {
      const my = ++reads;
      const { op, r } = await login.call((again) => kit.op({ role, method: "GET", url: s.path, key: `${s.id}.list`, background: intent === undefined, ...(intent !== undefined ? { intent } : {}), ...(again ? { retryOf: again } : {}) }), { timeoutMs: s.wait });
      if (!r.ok || my !== reads) return;
      // a list read while a change was on its way does not have it yet
      const older = saving > 0 || [...changed.values()].some((t) => t > op.t0);
      if (s.guard && older) return;
      kit.write(S, (p) => ({ ...p, [F.list]: kit.api.unlist(r.body).items }), { role, op, key: `${s.id}.list`, classify: () => (older ? "stale" : undefined) });
    }
    const put = (rid: string, patch: Obj) => (p: Obj) => ({ ...p, [F.list]: (p[F.list] as Item[]).map((it) => (it.id === rid ? ({ ...it, ...patch } as Item) : it)) });
    /** When each field of each record was last changed by the visitor, and whose turn that was. */
    const changed = new Map<string, number>();
    const turn = new Map<string, number>();
    /** Changes that failed, for the visitor who presses again: the change's number -> its request. */
    const failed = new Map<number, number>();
    let saving = 0;
    const line = new Map<number, Promise<void>>();
    function inLine(step: UserStep, intent: number): Promise<void> {
      if (!s.queue) return change(step, intent);
      const rec = Number(step.args!.rec);
      const before = line.get(rec);
      const mine = (async () => {
        if (!s.optimistic) await before;
        await change(step, intent, before);
      })();
      line.set(rec, mine.catch(() => undefined));
      return mine;
    }
    async function change(step: UserStep, intent: number, before?: Promise<void>): Promise<void> {
      const { rec, what, value, n } = step.args as { rec: number; what: "num" | "pick" | "mark" | "remove"; value: unknown; n: number };
      const it = listOf().find((x) => x[s.nameField] === s.labels[rec]);
      if (!it) return;
      const rid = String(it.id);
      const field = what === "num" ? s.num : what === "pick" ? s.pick : s.mark;
      const key = `${s.id}.${rec}.${what}`;
      const was = it[field];
      const last0 = failed.get(n);
      failed.delete(n);
      // where the page kept the change that was not saved, pressing again saves what the page shows
      const next = last0 !== undefined && s.optimistic && s.onFail === "keep" ? was : what === "num" ? round2(Number(was) + Number(value)) : value;
      const my = (turn.get(rid) ?? 0) + 1;
      turn.set(rid, my);
      changed.set(`${rid}.${field}`, env.now());
      saving++;
      const gone = what === "remove";
      kit.write(S, (p) => ({ ...(s.optimistic ? (gone ? { ...p, [F.list]: listOf().filter((x) => x.id !== rid) } : put(rid, { [field]: next })(p)) : p), [F.saving]: true, [F.error]: null }), { role: s.optimistic ? "optimistic" : "saving", intent, key });
      const relative = what === "num" && s.add !== "value";
      const body = gone ? undefined : s.method === "PUT" ? { ...it, [field]: next } : relative ? (s.add === "delta" ? { [s.addWord]: value } : { op: "add", field: s.num, value }) : { [field]: next };
      const headers: Record<string, string> = s.keys ? { "idempotency-key": env.rng.fork("record", key, intent).token(16) } : {};
      const make = (attempt: number, last?: number) => (again?: number) => {
        const of = again ?? last ?? last0;
        return kit.op({ role: gone ? "remove" : "save", method: gone ? "DELETE" : s.method, url: `${s.path}/${encodeURIComponent(rid)}`, ...(body ? { body } : {}), intent, key, idempotent: !relative, attempt, handled: attempt <= s.retry, ...(of !== undefined ? { retryOf: of } : {}) });
      };
      if (s.optimistic) await before;
      let { op, r } = await login.call(make(1), { headers, timeoutMs: s.wait });
      for (let n = 1; n <= s.retry && !r.ok && (r.status === 0 || r.status >= 500); n++) {
        await env.sleep(400 * n);
        ({ op, r } = await login.call(make(n + 1, op.id), { headers, timeoutMs: s.wait }));
      }
      saving--;
      if (!r.ok && !(gone && r.status === 404)) {
        failed.set(n, op.id);
        const back = (p: Obj): Obj => {
          if (!s.optimistic || s.onFail !== "rollback") return p;
          if (gone) return (p[F.list] as Item[]).some((x) => x.id === rid) ? p : { ...p, [F.list]: [...(p[F.list] as Item[]), it] };
          return put(rid, { [field]: what === "num" ? round2(Number((p[F.list] as Item[]).find((x) => x.id === rid)?.[field] ?? next) - Number(value)) : was })(p);
        };
        kit.write(S, (p) => ({ ...back(p), [F.saving]: saving > 0, [F.error]: errMsg(r.status, r.outcome) }), { role: s.optimistic && s.onFail === "rollback" ? "rollback" : "error", op, intent, key });
        kit.shownError();
        if (s.onFail === "reload") await load("refetch", intent);
        return;
      }
      // a field that the visitor changed after this was sent
      const later = (k: string) => (changed.get(`${rid}.${k}`) ?? -1) > op.t0;
      const answer = r.status === 204 || gone ? {} : (kit.api.unone(r.body) as Obj);
      const says = Object.fromEntries([s.num, s.pick, s.mark].filter((k) => k in answer).map((k) => [k, answer[k]]));
      const show = s.guard && my !== turn.get(rid) ? {} : Object.keys(says).length ? says : s.optimistic ? {} : { [field]: next };
      const stale = Object.keys(show).some((k) => later(k) && show[k] !== listOf().find((x) => x.id === rid)?.[k]);
      kit.write(S, (p) => ({ ...(gone ? { ...p, [F.list]: (p[F.list] as Item[]).filter((x) => x.id !== rid) } : Object.keys(show).length ? put(rid, show)(p) : p), [F.saving]: saving > 0 }), { role: "echo", op, key, classify: () => (stale ? "stale" : "expected") });
      if (s.reread) await load("refetch", intent);
    }
    return {
      init() {
        kit.spawn(() => load("load"), "swallow");
        if (s.online) env.on("online", () => kit.spawn(() => load("refetch"), "swallow"));
      },
      handle(step, intent) {
        kit.spawn(() => inLine(step, intent), "uncaught", { cause: "save-failed", diagnosis: "failing" });
      },
      cond: (name) => failed.has(Number(name.slice("failed:".length))),
    };
  },
  session(s, user, win) {
    const steps: UserStep[] = [];
    const cur = s.items.map((it) => ({ ...it }));
    const gone = new Set<number>();
    let n = 0;
    // there is nothing to press before the list is there
    let t = Math.max(win.t0, 2000) + user.think(1);
    while (t < win.t1 - 1000) {
      const rec = user.rng.int(0, s.items.length - 1);
      const what = user.rng.weighted([["num", 4], ["pick", 3], ["mark", 2], ["remove", 0.4]] as const);
      t += user.think(0.8);
      if (gone.has(rec) || (what === "remove" && gone.size >= s.items.length - 2)) continue;
      const name = s.labels[rec]!;
      const at = cur[rec]!;
      const press = (ui: UserStep["ui"], value: unknown, mode: "replace" | "accumulate") => {
        const st: UserStep = { t, feature: s.id, action: what, ui, args: { rec, what, value, n: ++n }, intent: { kind: what, key: `${s.id}.${rec}.${what}`, mode, accidental: false } };
        steps.push(st);
        // again, as long as an error is shown (it may come late)
        if (user.rng.bool(0.5)) for (let i = 0, tt = t; i < 4; i++) steps.push({ ...st, t: (tt += user.rng.float(1800, 5000)), when: `failed:${n}` });
      };
      if (what === "num") {
        const by = user.rng.bool(0.75) ? s.step : -s.step;
        for (let i = user.rng.weighted([[1, 5], [2, 2], [3, 1]] as const); i > 0; i--) {
          press({ kind: "click", target: `button "${by > 0 ? "+" : "-"}${s.step} ${name}"` }, by, "accumulate");
          t += user.rng.float(200, 900);
        }
      } else if (what === "pick") {
        const v = user.rng.pick(s.options.filter((x) => x !== at[s.pick]));
        at[s.pick] = v;
        press({ kind: "change", target: `select "${title(s.pick)} of ${name}"`, value: v }, v, "replace");
      } else if (what === "mark") {
        at[s.mark] = !at[s.mark];
        press({ kind: "change", target: `checkbox "${title(s.mark)} ${name}"`, value: at[s.mark] ? "on" : "off" }, at[s.mark], "replace");
      } else {
        gone.add(rec);
        press({ kind: "click", target: `button "Remove ${name}"` }, null, "replace");
      }
      t += user.think(1.2);
    }
    return steps;
  },
  env(s, rng, win) {
    return trouble(rng, win, [`${s.method} ${s.path}/:id`, `DELETE ${s.path}/:id`]);
  },
};
