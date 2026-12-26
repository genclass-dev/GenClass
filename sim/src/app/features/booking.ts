// A form that makes something new (a booking, an order, a ticket) and the list below it. Whether a failed POST can be
// repaired depends on that list: it shows the new entry at once, some hundred ms to seconds later (it is read from a copy
// that is behind), or never (only the first page, oldest first); the server may write a field its own way, add fields, or
// answer with the whole entry, its id or nothing; others add entries too; the visitor sometimes means the same twice, and
// often presses again after an error was shown.

import { canonical, type Item } from "../../net/server.js";
import { hashAll, Rng } from "../../rng.js";
import type { ExternalEvent, FeatureDef, UserStep } from "../feature.js";
import { title } from "../naming.js";
import { apiOf, errMsg, seedItems, weightsOf } from "./common.js";
import { Login, loginServer, makeLogin, type LoginSpec } from "./login.js";
import { trouble } from "./trouble.js";

export interface BookingSpec {
  id: string;
  api: string;
  store: string;
  f: { list: string; draft: string; busy: string; error: string };
  path: string;
  seed: Item[];
  /** What the visitor fills in: a text or a number, and what may be in it. */
  fields: { name: string; label: string; options: (string | number)[] }[];
  /** Fields that the server adds. */
  extra: Item;
  button: string;
  /** The body has one more level: {booking: {...}}. */
  nested: string | null;
  createEcho: "item" | "id" | "none";
  /** The page asks for this many entries (0: all); a new one comes first or last. */
  page: number;
  newest: "first" | "last";
  /** How far the list may be behind (ms). */
  behind: number;
  /** The server trims and lower-cases texts. */
  ownWay: boolean;
  /** An Idempotency-Key: a new one for each press, or one until the entry is made. */
  key: "none" | "press" | "entry";
  retry: number;
  /** The app gives a request up after this long (ms; 0: never). */
  wait: number;
  /** What the page does after a good answer. */
  after: "reload" | "append" | "both";
  /** No second press while one is on its way. */
  guard: boolean;
  /** An older read of the list never replaces a newer one. */
  inOrder: boolean;
  online: boolean;
  login: LoginSpec | null;
}

type Obj = Record<string, unknown>;

export const booking: FeatureDef<BookingSpec> = {
  kind: "booking",
  make({ rng, domain, entity, naming, id, api, clean }) {
    const e = entity;
    const words = e.words.length > 2 ? e.words : [...e.words, "north", "south", "east"];
    const fields: BookingSpec["fields"] = [{ name: naming.word(e.name), label: title(e.name), options: rng.sample(words, Math.min(words.length, rng.int(3, 6))).map((w) => (rng.bool(0.5) ? title(w) : w)) }];
    if (rng.bool(0.85)) fields.push({ name: naming.word(e.nums[0]?.[0] ?? "quantity"), label: title(e.nums[0]?.[0] ?? "quantity"), options: [1, 2, 3, 4, 5].slice(0, rng.int(2, 5)) });
    if (rng.bool(0.4)) fields.push({ name: naming.word("day"), label: "Day", options: rng.sample(["mon", "tue", "wed", "thu", "fri", "sat"], 3) });
    const page = rng.weighted([[0, 6], [5, 2], [10, 2]] as const);
    return {
      id,
      api: api.name,
      store: naming.store(rng.pick([e.p, `my ${e.p}`, `${e.s} form`])),
      f: { list: naming.field("list", id), draft: naming.field("draft", `${id}draft`), busy: naming.field("submitting", id), error: naming.field("error", id) },
      path: naming.route(e.p),
      seed: seedItems(rng, e, rng.int(0, page ? page + 1 : 4)).map((it, i) => Object.fromEntries(fields.map((f, j) => [f.name, j ? f.options[i % f.options.length]! : it[e.name]!]))),
      fields,
      extra: (rng.bool(0.6) ? { status: e.status[0] ?? "new", source: rng.pick(["web", "app", "desk"]) } : {}) as Item,
      button: `button "${title(e.create)} ${e.s}"`,
      nested: rng.bool(0.12) ? naming.word(e.s) : null,
      createEcho: rng.weighted([["item", 6], ["id", 2], ["none", 1]] as const),
      page,
      newest: rng.bool(0.6) ? "first" : "last",
      behind: !clean && rng.bool(0.35) ? rng.int(300, 2500) : 0,
      ownWay: rng.bool(0.2),
      key: rng.weighted([["none", 8], ["press", 1], ["entry", 1]] as const),
      retry: rng.weighted([[0, 7], [1, 1], [2, 0.5]] as const),
      wait: rng.weighted([[0, 5], [8000, 1], [10000, 2], [30000, 1]] as const),
      after: rng.weighted([["reload", 5], ["both", 2], ["append", 2]] as const),
      guard: clean || rng.bool(0.6),
      inOrder: clean || rng.bool(0.6),
      online: rng.bool(0.25),
      login: rng.fork("login").bool(0.2) ? makeLogin(rng.fork("login-spec"), naming, clean) : null,
    };
  },
  pattern(s) {
    return [`list:${s.page ? `page-${s.newest}` : "all"}`, s.behind ? "behind" : "current", `echo:${s.createEcho}`, `key:${s.key}`, s.nested ? "nested" : "flat", s.guard ? "guard" : "noguard", s.retry ? "retry" : "noretry", `then:${s.after}`, ...(s.ownWay ? ["own-way"] : []), ...(s.login ? ["login"] : [])];
  },
  server(s, srv, db) {
    const api = apiOf(s.api);
    const coll = `${s.id}:entries`;
    for (const it of s.seed) db.insert(coll, it, `seed:${JSON.stringify(it)}`);
    const known = loginServer(s.id, s.login, srv);
    srv.route("GET", s.path, known((q) => {
      const late = s.behind && !srv.exact ? new Rng(hashAll("behind", s.path, q.t)).float(0, s.behind) : 0;
      const old = late ? db.laggedKey(`c:${coll}`, q.t, late) : undefined;
      let rows = old === undefined ? db.list(coll) : (JSON.parse(old) as Item[]);
      const total = rows.length;
      if (s.newest === "first") rows = rows.slice().reverse();
      if (s.page) rows = rows.slice(0, s.page);
      return { status: 200, body: api.list(rows, s.page ? { total } : {}) };
    }), { feature: s.id, kind: "read", idempotent: true, resource: `c:${coll}` });
    srv.route("POST", s.path, known((q) => {
      const b = ((s.nested ? (q.body as Obj)?.[s.nested] : q.body) ?? {}) as Obj;
      const it: Item = {};
      for (const f of s.fields) it[f.name] = (s.ownWay && typeof b[f.name] === "string" ? String(b[f.name]).trim().toLowerCase() : (b[f.name] ?? null)) as Item[string];
      const made = db.insert(coll, { ...it, ...s.extra }, canonical(it), q.t);
      return { status: 201, ...(s.createEcho === "none" ? {} : { body: api.one(s.createEcho === "id" ? { id: made.id! } : made) }) };
    }), { feature: s.id, kind: "write", idempotent: false, resource: `c:${coll}` });
  },
  client(s, env, kit) {
    const F = s.f;
    const empty = Object.fromEntries(s.fields.map((f) => [f.name, f.options[0]!]));
    const S = env.store(s.store, s.id, { [F.list]: [] as Item[], [F.draft]: empty as Obj, [F.busy]: false, [F.error]: null } as Obj, {
      weights: weightsOf([[F.list, 1], [F.draft, 0.3], [F.busy, 0.1], [F.error, 0]]),
      resync: () => load("resync"),
    });
    const login = new Login(s.login, s.id, env, kit);
    let reads = 0;
    let shown = 0;
    async function load(role: "load" | "refetch" | "resync", intent?: number): Promise<void> {
      const my = ++reads;
      const url = s.page ? `${s.path}?limit=${s.page}` : s.path;
      const { op, r } = await login.call((again) => kit.op({ role, method: "GET", url, key: `${s.id}.list`, background: intent === undefined, ...(intent !== undefined ? { intent } : {}), ...(again ? { retryOf: again } : {}) }), { timeoutMs: s.wait });
      if (!r.ok || (s.inOrder && my < shown)) return;
      const older = my < shown;
      shown = Math.max(shown, my);
      kit.write(S, (p) => ({ ...p, [F.list]: kit.api.unlist(r.body).items }), { role, op, key: `${s.id}.list`, classify: () => (older ? "stale" : undefined) });
    }
    let busy = 0;
    /** Entries that failed, for the visitor who presses again: the entry's number -> its request and what was filled in. */
    const failed = new Map<number, { op: number; draft: Obj }>();
    async function make(intent: number, entry: number): Promise<void> {
      if (s.guard && busy) return;
      const before = failed.get(entry);
      const draft = before?.draft ?? (S.get()[F.draft] as Obj);
      const twin = env.know.ops.find((o) => o.feature === s.id && o.role === "create" && o.tEnd === undefined);
      failed.delete(entry);
      busy++;
      kit.write(S, (p) => ({ ...p, [F.busy]: true, [F.error]: null }), { role: "submitting", intent, key: `${s.id}.create` });
      const n = s.key === "entry" ? entry : intent;
      const headers: Record<string, string> = s.key === "none" ? {} : { "idempotency-key": env.rng.fork("booking", s.id, s.key, n).token(20) };
      const send = (attempt: number, last?: number) => (again?: number) => {
        const of = again ?? last ?? before?.op;
        const accidental = env.know.getIntent(intent)?.accidental;
        return kit.op({ role: "create", method: "POST", url: s.path, body: s.nested ? { [s.nested]: draft } : draft, intent, key: `${s.id}.create`, idempotent: false, attempt, handled: attempt <= s.retry, ...(of !== undefined ? { retryOf: of } : {}), ...(accidental && twin && attempt === 1 ? { dupOf: twin.id } : {}) });
      };
      let { op, r } = await login.call(send(1), { headers, timeoutMs: s.wait });
      for (let i = 1; i <= s.retry && !r.ok && (r.status === 0 || r.status >= 500); i++) {
        await env.sleep(500 * i);
        ({ op, r } = await login.call(send(i + 1, op.id), { headers, timeoutMs: s.wait }));
      }
      busy--;
      if (!r.ok) {
        failed.set(entry, { op: op.id, draft });
        kit.write(S, (p) => ({ ...p, [F.busy]: busy > 0, [F.error]: errMsg(r.status, r.outcome) }), { role: "error", op, intent, key: `${s.id}.create` });
        kit.shownError();
        return;
      }
      const told = s.createEcho === "none" ? {} : kit.api.unone(r.body);
      const row = { ...draft, ...told, id: String(told.id ?? `new-${op.id}`) } as Item;
      const add = (p: Obj) => (s.newest === "first" ? [row, ...(p[F.list] as Item[])] : [...(p[F.list] as Item[]), row]);
      kit.write(S, (p) => ({ ...p, ...(s.after === "reload" ? {} : { [F.list]: add(p) }), [F.busy]: busy > 0 }), { role: "created", op, intent, key: `${s.id}.create` });
      if (s.after !== "append") await load("refetch", intent);
    }
    return {
      init() {
        kit.spawn(() => load("load"), "swallow");
        if (s.online) env.on("online", () => kit.spawn(() => load("refetch"), "swallow"));
      },
      handle(step: UserStep, intent: number) {
        if (step.action === "fill") {
          kit.write(S, (p) => ({ ...p, [F.draft]: { ...(p[F.draft] as Obj), [String(step.args!.name)]: step.args!.value } }), { role: "input", intent, key: `${s.id}.${String(step.args!.name)}` });
          return;
        }
        kit.spawn(() => make(intent, Number(step.args!.entry)), "uncaught", { cause: "create-failed", diagnosis: "failing" });
      },
      cond: (name) => (name === "busy" ? busy > 0 : failed.has(Number(name.slice("failed:".length)))),
    };
  },
  session(s, user, win) {
    const steps: UserStep[] = [];
    const cur = s.fields.map((f) => f.options[0]!);
    let t = win.t0 + user.think(1);
    for (let entry = 1; t < win.t1 - 1500; entry++) {
      // now and then the same entry once more, on purpose
      if (!user.rng.bool(0.12)) {
        s.fields.forEach((f, i) => {
          const v = user.rng.pick(f.options);
          if (v === cur[i] && user.rng.bool(0.7)) return;
          cur[i] = v;
          steps.push({ t, feature: s.id, action: "fill", ui: { kind: "change", target: `field "${f.label}"`, value: String(v) }, args: { name: f.name, value: v }, intent: { kind: "fill", key: `${s.id}.${f.name}`, mode: "replace", accidental: false } });
          t += user.think(0.5);
        });
      }
      const c = user.click(t, s.button, "create", { kind: "create", key: `${s.id}.create` }, { args: { entry }, pendingCond: "busy", kind: "submit" });
      steps.push(...c.steps);
      // again, as long as an error is shown (it may come late)
      if (user.rng.bool(0.6)) for (let i = 0, tt = t; i < 4; i++) steps.push({ ...c.steps[0]!, t: (tt += user.rng.float(2000, 6000)), when: `failed:${entry}` });
      t += user.think(3) + user.rng.float(1500, 6000);
    }
    return steps;
  },
  external(s, rng, win) {
    const out: ExternalEvent[] = [];
    if (!rng.bool(0.3)) return out;
    for (let t = win.t0 + rng.float(2000, 15000); t < win.t1; t += rng.float(4000, 25000)) {
      const it = Object.fromEntries(s.fields.map((f) => [f.name, rng.pick(f.options)])) as Item;
      out.push({ t, feature: s.id, desc: "somebody else adds an entry", apply: (w) => void w.db.insert(`${s.id}:entries`, { ...it, ...s.extra }, canonical(it), w.now()) });
    }
    return out;
  },
  env(s, rng, win) {
    return trouble(rng, win, [`POST ${s.path}`]);
  },
};
