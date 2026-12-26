// Changes a page shows before they are saved: a like, a follow, a tick, a row added, renamed or removed, a number
// stepped up, a choice made. When the save fails, apps differ: this item goes back, the whole list goes back to what it
// was at the press, the list is read again, the change waits in an outbox or is tried again; or the change stays, with
// a message or without a word, or the app never looked at the answer at all.
//
// A server also says no (403, 409, 402, 422, 404). It says it in the ideal run too, and there the app is truthful: the
// change goes away with a word about it. An app that leaves it standing is compared with that one.
//
// Beside them what only looks like it: a menu or a panel that a press opens, with a visit counted by a request nobody
// needs; a form that keeps what was typed when it could not be saved; spinners, ripples, buttons that wait.

import type { Item, ServerResponse } from "../../net/server.js";
import { UNSAVED, unsaved } from "../../oracle/shown.js";
import { h, type V, type View } from "../../run/page.js";
import type { FeatureDef, UserStep } from "../feature.js";
import { title } from "../naming.js";
import { apiOf, errMsg, seedItems, weightsOf } from "./common.js";
import { onShow, onShowOf, type OnShow } from "./onshow.js";

type What = "flag" | "list" | "count" | "field" | "panel" | "form";
type Obj = Record<string, unknown>;

/** What the app does when a save failed. The first is what the ideal run does. */
export const FAILS = ["item", "late", "snapshot", "reread", "outbox", "retry", "message", "nothing", "unchecked"] as const;
export type Fail = (typeof FAILS)[number];
/** The change stays though it was not saved, and nothing will put it right. */
export const LEAVES: ReadonlySet<Fail> = new Set<Fail>(["message", "nothing", "unchecked"]);

export interface OptSpec {
  id: string;
  api: string;
  what: What;
  store: string;
  f: { list: string; note: string };
  name: string;
  /** The field that changes. */
  field: string;
  /** How a yes shows: in words, a symbol, aria-pressed, a class, data-state. */
  look: "words" | "icon" | "pressed" | "class" | "state";
  words: [string, string];
  /** A number beside it that goes up and down with it. */
  total: boolean;
  choices: string[];
  rows: Item[];
  listPath: string;
  itemPath: string;
  way: "patch" | "put" | "pair" | "toggle";
  fail: Fail;
  /** The answer's own value is shown too. */
  echo: boolean;
  /** The list is read again after every save. */
  after: boolean;
  /** An answer that was read before the visitor's last change is left out, and the list read again when all is saved. */
  latest: boolean;
  /** One save per row at a time: further presses do nothing until then. */
  guard: boolean;
  say: "alert" | "toast" | "status" | "row" | "silent";
  sayMs: number;
  busy: "none" | "disabled" | "spinner" | "word";
  ripple: boolean;
  /** Rows the server says no to, and what it says; `limit`: at most so many. */
  refuse: { status: number; every: number; limit: number };
  show: OnShow;
  /** The store can be read again by whoever knows it. */
  resync: boolean;
}

function opt(kind: string, what: What): FeatureDef<OptSpec> {
  return {
    kind,
    make({ rng, entity, naming, id, api, clean }) {
      const flagWord = entity.flags.length && rng.bool(0.4) ? rng.pick(entity.flags) : null;
      const [off, on] = flagWord ? [title(flagWord.replace(/ed$/, "")), title(flagWord)] : rng.pick([["Like", "Liked"], ["Follow", "Following"], ["Star", "Starred"], ["Save", "Saved"], ["Done", "Undo"], ["Mute", "Muted"], ["Join", "Joined"], ["Watch", "Unwatch"]] as [string, string][]);
      const good = rng.weighted([["item", 3], ["late", 2], ["snapshot", 1.2], ["reread", 2.5], ["outbox", 1.6], ["retry", 2.2]] as const);
      const bad = rng.weighted([["message", 1.2], ["nothing", 1.6], ["unchecked", 1.4]] as const);
      const no = rng.bool(0.4);
      return {
        id,
        api: api.name,
        what,
        store: naming.store(entity.p, rng.pick(["list", "", "view", "page"]) || "list"),
        f: { list: naming.field("list", id), note: naming.field("error", id) },
        name: entity.name,
        field: what === "count" ? naming.word(rng.pick(["qty", "votes", "seats", "guests"])) : what === "field" ? naming.word(rng.pick(["status", "assignee", "priority", "role"])) : naming.word(rng.pick(["liked", "following", "starred", "saved", "done", "muted"])),
        look: rng.weighted([["words", 4], ["icon", 2], ["pressed", 3], ["class", 2], ["state", 1.5]] as const),
        words: [off, on],
        total: rng.bool(0.45),
        choices: entity.status.length > 1 ? entity.status : ["low", "normal", "high"],
        rows: seedItems(rng, entity, rng.int(3, 12)),
        listPath: naming.route(entity.p),
        itemPath: naming.route(entity.p, ":id"),
        way: rng.weighted([["patch", 4], ["put", 1.5], ["pair", what === "flag" ? 2.5 : 0], ["toggle", what === "flag" ? 1 : 0]] as const),
        fail: clean ? "item" : rng.bool(0.09) ? bad : good,
        echo: rng.bool(0.4),
        after: rng.bool(0.25),
        guard: rng.bool(0.3),
        say: rng.weighted([["alert", 3], ["toast", 3], ["status", 1.5], ["row", 1.5], ["silent", 2]] as const),
        sayMs: rng.pick([2500, 4000, 6000, 1e6]),
        busy: rng.weighted([["none", 5], ["disabled", 2], ["spinner", 1.5], ["word", 1]] as const),
        ripple: rng.bool(0.25),
        refuse: no && !clean ? { status: rng.weighted([[403, 3], [409, 2], [422, 2], [402, 1]] as const), every: rng.int(3, 7), limit: rng.bool(0.3) ? rng.int(4, 14) : 1e9 } : { status: 403, every: 0, limit: 1e9 },
        show: onShowOf(rng),
        resync: rng.bool(0.3),
        latest: rng.bool(0.8) || clean === true,
      };
    },
    pattern(s) {
      return [`fail:${s.fail}`, `way:${s.way}`, `show:${s.show.how}`, s.after ? "reads-after" : "no-read-after", s.refuse.every ? "refuses" : "never-refuses"];
    },
    server(s, srv, db) {
      const api = apiOf(s.api);
      const coll = `${s.id}:rows`;
      const F = s.field;
      const first = (i: number): Item => (what === "flag" ? { [F]: i % 3 === 0, ...(s.total ? { total: 3 + ((i * 7) % 40) } : {}) } : what === "count" ? { [F]: 1 + (i % 4) } : what === "field" ? { [F]: s.choices[i % s.choices.length]! } : {});
      const no = new Set<string>();
      s.rows.forEach((it, i) => {
        const row = db.insert(coll, { ...it, ...first(i) }, JSON.stringify(it));
        if (s.refuse.every && i % s.refuse.every === 1) no.add(String(row.id));
      });
      const at = { feature: s.id, resource: `c:${coll}` };
      const refused = (): ServerResponse => ({ status: s.refuse.status, body: api.error("refused", { 403: "You can't change this", 409: "Someone else was faster", 422: "This is not allowed here", 402: "Your plan is full" }[s.refuse.status] ?? "No") });
      srv.route("GET", s.listPath, () => ({ status: 200, body: api.list(db.list(coll)) }), { ...at, kind: "read", idempotent: true });
      if (what === "panel") return void srv.route("POST", s.itemPath, () => ({ status: 204 }), { ...at, kind: "write", idempotent: false });
      const change = (id: string, set: (old: Item) => Item): ServerResponse => {
        const old = db.get(coll, id);
        if (!old) return { status: 404, body: api.error("not_found", "gone") };
        if (no.has(id)) return refused();
        const it = db.update(coll, id, set(old), srv.now())!;
        return { status: 200, body: api.one(it) };
      };
      const flip = (v: boolean) => (old: Item): Item => ({ [F]: v, ...(s.total && old[F] !== v ? { total: Number(old.total) + (v ? 1 : -1) } : {}) });
      const set = (b: Item) => (what === "flag" ? flip(b[F] === true) : () => ({ ...b }));
      const w = { ...at, kind: "write" } as const;
      if (s.way === "toggle") srv.route("POST", s.itemPath, (r) => change(r.params.id!, (old) => flip(old[F] !== true)(old)), { ...w, idempotent: false });
      else if (s.way === "pair") {
        srv.route("PUT", s.itemPath, (r) => change(r.params.id!, flip(true)), { ...w, idempotent: true });
        srv.route("DELETE", s.itemPath, (r) => change(r.params.id!, flip(false)), { ...w, idempotent: true });
      } else srv.route(s.way === "put" ? "PUT" : "PATCH", s.itemPath, (r) => change(r.params.id!, set((r.body ?? {}) as Item)), { ...w, idempotent: true });
      if (what !== "list") return;
      srv.route("DELETE", s.itemPath, (r) => {
        const id = r.params.id!;
        if (no.has(id)) return refused();
        return db.remove(coll, id, srv.now()) ? { status: 204 } : { status: 404, body: api.error("not_found", "gone") };
      }, { ...w, idempotent: true });
      srv.route("POST", s.listPath, (r) => {
        const b = (r.body ?? {}) as Item;
        if (db.list(coll).length >= s.refuse.limit) return refused();
        return { status: 201, body: api.one(db.insert(coll, b, undefined, srv.now())) };
      }, { ...w, idempotent: false });
    },
    client(s, env, kit) {
      const { list: L, note: N } = s.f;
      const F = s.field;
      const key = `${s.id}.rows`;
      const S = env.store<Obj>(s.store, s.id, { [L]: [], [N]: null, open: null, form: { text: "", state: "idle" }, busy: [], ripple: null }, {
        weights: weightsOf([[L, 1], [N, 0], ["open", 1], ["form", 0.5], ["busy", 0], ["ripple", 0]]),
        ...(s.resync ? { resync: () => load("resync") } : {}),
      });
      const mode: Fail = env.ideal ? "item" : s.fail;
      const listOf = (p: Obj = S.get()) => (p[L] as Item[]) ?? [];
      const flying = new Map<string, number>();
      const waiting: (() => void)[] = [];
      let readAt = 0;
      let temp = 0;
      // The simulator's own list (the app knows nothing of it): what the page shows and the server does not have.
      const later = new Set<string>();
      const heard = new Set<string>();
      const gone = new Set<string>();
      /** When the visitor changed a row, or the save of it came through, last. */
      const changed = new Map<string, number>();
      let reads = 0;
      let again = false;
      const quiet = () => [...flying.values()].every((n) => n <= 0);
      if (what !== "panel")
        env.truths.push({
          name: `~${s.id}`,
          weights: UNSAVED,
          read() {
            const saved = env.db?.list(`${s.id}:rows`) ?? [];
            const waits = new Set(listOf().filter((x) => x.pending).map((x) => String(x.id)));
            const on = (id: string) => (flying.get(id) ?? 0) > 0 || later.has(id);
            const f = S.get().form as { text: string; state: string };
            const off = !readAt ? [] : what === "form" ? (f.state === "saved" && !on("form") && saved[0]?.[s.name] !== f.text ? ["form"] : []) : unsaved(listOf(), saved.filter((x) => gone.has(String(x.id)) || listOf().some((y) => y.id === x.id)), [what === "list" ? s.name : F], (id) => on(id) || waits.has(id));
            const told = (id: string) => heard.has(id) && S.get()[N] !== null;
            return { unsaved: off.filter((id) => !told(id)), told: off.filter(told) };
          },
        });

      async function load(why: "load" | "refetch" | "resync" | "refresh", intent?: number): Promise<boolean> {
        const n = ++reads;
        const op = kit.op({ role: why, method: "GET", url: s.listPath, key, intent, background: intent === undefined, handled: true });
        const r = await kit.call(op, { timeoutMs: 9000 });
        if (!r.ok) return false;
        if (s.latest && why === "refetch") {
          if (n !== reads) return true;
          if (!quiet()) return (again = true);
          if ([...changed.values()].some((t) => t > op.t0)) return load(why, intent);
        }
        readAt = env.now();
        const items = kit.api.unlist(r.body).items;
        // (what still waits to be sent stays on the page)
        const mine = listOf().filter((x) => x.pending === true);
        const next = [...items.map((x) => mine.find((m) => m.id === x.id) ?? x), ...mine.filter((m) => String(m.id).startsWith("tmp"))];
        // (it was read before something the visitor did, and takes that off the page)
        const is = (p: Item[], id: string) => JSON.stringify(p.find((x) => String(x.id) === id)?.[what === "list" ? s.name : F]);
        const older = [...changed].some(([id, t]) => (t > op.t0 || (flying.get(id) ?? 0) > 0) && is(listOf(), id) !== is(next, id));
        kit.write(S, (p) => ({ ...p, [L]: next }), { role: why === "load" ? "load" : "refetch", op, key, intent, classify: () => (older ? "stale" : undefined) });
        return true;
      }
      const busy = (id: string, on: boolean) => {
        flying.set(id, (flying.get(id) ?? 0) + (on ? 1 : -1));
        env.dirty = true;
        if (s.busy !== "none") kit.write(S, (p) => ({ ...p, busy: [...flying].filter(([, n]) => n > 0).map(([k]) => k) }), { role: "loading", key: `${s.id}.busy` });
      };
      let said = 0;
      function say(text: string, id: string): void {
        if (s.say === "silent") return;
        const n = ++said;
        kit.shownError();
        heard.add(id);
        kit.write(S, (p) => ({ ...p, [N]: { text, id } }), { role: "error", key: `${s.id}.note` });
        if (s.sayMs < 1e6) env.setTimeout(() => n === said && kit.write(S, (p) => ({ ...p, [N]: null }), { role: "error", key: `${s.id}.note` }), s.sayMs);
      }

      interface Act {
        id: string;
        method: string;
        url: string;
        body?: unknown;
        /** The change, and the way back for this item alone. */
        apply(p: Item[]): Item[];
        undo(p: Item[]): Item[];
        done?(r: Item): void;
      }
      const set = (f: (p: Item[]) => Item[], role: string, intent?: number, more: { op?: ReturnType<typeof kit.op>; classify?: () => string | undefined } = {}) => kit.write(S, (p) => ({ ...p, [L]: f(listOf(p)) }), { role, key, intent, ...more });
      const mark = (id: string, on: boolean) => set((p) => p.map((x) => (x.id !== id ? x : on ? { ...x, pending: true } : (({ pending: _p, ...y }) => y)(x))), "status");

      function press(a: Act, intent: number): void {
        if (s.guard && (flying.get(a.id) ?? 0) > 0) return;
        const all = listOf();
        const k = `${s.id}.row.${a.id}`;
        set(a.apply, "optimistic", intent);
        changed.set(a.id, env.now());
        if (s.ripple) {
          kit.write(S, (p) => ({ ...p, ripple: a.id }), { role: "status", key: `${s.id}.ripple` });
          env.setTimeout(() => kit.write(S, (p) => ({ ...p, ripple: null }), { role: "status", key: `${s.id}.ripple` }), 350);
        }
        const it = env.know.getIntent(intent);
        const dup = it?.accidental ? it.repeatOf : undefined;
        let tries = 0;
        const send = async (): Promise<void> => {
          later.delete(a.id);
          if (tries === 0) heard.delete(a.id);
          const op = kit.op({ role: "save", method: a.method, url: a.url, body: a.body, intent, key: k, attempt: ++tries, idempotent: a.method !== "POST", ...(dup === undefined ? {} : { dupOf: dup }), handled: mode !== "nothing" });
          busy(a.id, true);
          const r = await kit.call(op, { timeoutMs: 8000 });
          busy(a.id, false);
          const wanted = again && quiet(); // (the list is still to be read)
          if (wanted) again = false;
          const undo = (f = a.undo) => set(f, "rollback", intent, { op });
          if (r.ok) {
            if (mode === "outbox") mark(a.id, false);
            const got = r.status === 204 ? undefined : kit.api.unone(r.body);
            for (const id of [a.id, got?.id]) if (id !== undefined) changed.set(String(id), env.now());
            if (got && a.done) a.done(got);
            else if (got && s.echo) set((p) => p.map((x) => (x.id === a.id ? { ...x, ...got } : x)), "echo", intent, { op, classify: () => (env.know.superseded(intent) ? "stale" : undefined) });
            if (s.after || wanted) void load("refetch");
            return;
          }
          changed.delete(a.id);
          if (wanted && mode !== "reread") void load("refetch");
          const text = r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 ? refusal(r.body, r.status) : errMsg(r.status, r.outcome);
          const no = r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429;
          switch (mode) {
            case "unchecked":
              // (a lost connection throws, whether the app looks or not: that much is caught)
              return;
            case "nothing":
              return;
            case "message":
              return say(text, a.id);
            case "outbox":
              if (no) break;
              mark(a.id, true);
              waiting.push(() => void send());
              if (waiting.length === 1) env.setTimeout(flush, 5000);
              return;
            case "retry":
              if (no || tries > 3) break;
              later.add(a.id);
              return void env.setTimeout(() => void send(), 400 * 2 ** tries);
            case "reread":
              say(text, a.id);
              await load("refetch");
              return;
            case "snapshot":
              undo(() => all);
              return say(text, a.id);
            case "late":
              return void env.setTimeout(() => {
                undo();
                say(text, a.id);
              }, 280);
            default:
          }
          undo();
          say(text, a.id);
        };
        kit.spawn(send, "swallow");
      }
      const flush = () => waiting.splice(0).forEach((f) => f());
      if (mode === "outbox") env.on("online", flush);
      onShow(env, s.show, () => readAt, () => [...flying.values()].some((n) => n > 0), () => load("refetch"));

      const put = (x: Item) => (p: Item[]) => (p.some((y) => y.id === x.id) ? p.map((y) => (y.id === x.id ? x : y)) : p);
      function change(row: Item, to: Item): Pick<Act, "apply" | "undo"> {
        const back = Object.fromEntries(Object.keys(to).map((k) => [k, row[k]!])) as Item;
        return { apply: (p) => put({ ...row, ...to })(p), undo: (p) => p.map((y) => (y.id === row.id ? { ...y, ...back } : y)) };
      }
      const url = (id: string) => s.itemPath.replace(":id", encodeURIComponent(id));
      const save = (id: string, body: Item) => ({ id, method: s.way === "put" ? "PUT" : "PATCH", url: url(id), body });

      function act(step: UserStep, intent: number): void {
        const args = step.args ?? {};
        const row = listOf()[Number(args.item ?? 0) % Math.max(1, listOf().length)];
        if (step.action === "refresh") return kit.spawn(() => load("refresh", intent).then(() => undefined), "swallow");
        if (what === "form") return form(step, intent);
        if (step.action === "add") {
          const id = `tmp-${++temp}`;
          const text = String(args.text);
          const body = { [s.name]: text };
          return press({ id, method: "POST", url: s.listPath, body, apply: (p) => [...p, { id, ...body }], undo: (p) => p.filter((x) => x.id !== id), done: (r) => set((p) => p.map((x) => (x.id === id ? r : x)), "created", intent) }, intent);
        }
        if (!row || step.action === "type") return;
        const id = String(row.id);
        if (id.startsWith("tmp")) return;
        if (what === "panel") {
          kit.write(S, (p) => ({ ...p, open: p.open === id ? null : id }), { role: "open", intent, key: `${s.id}.open` });
          const op = kit.op({ role: "track", method: "POST", url: url(id), body: { seen: true }, intent, key: `${s.id}.track`, background: true, handled: true });
          return kit.spawn(() => kit.call(op).then(() => undefined), "swallow");
        }
        if (what === "flag") {
          const v = row[F] !== true;
          const c = change(row, { [F]: v, ...(s.total ? { total: Number(row.total) + (v ? 1 : -1) } : {}) });
          return press({ ...(s.way === "toggle" ? { id, method: "POST", url: url(id), body: {} } : s.way === "pair" ? { id, method: v ? "PUT" : "DELETE", url: url(id) } : save(id, { [F]: v })), ...c }, intent);
        }
        if (what === "count") {
          const to = { [F]: Math.max(0, Number(row[F] ?? 0) + Number(args.by ?? 1)) };
          return press({ ...save(id, to), ...change(row, to) }, intent);
        }
        if (what === "field") {
          const to = { [F]: String(step.ui.value ?? "") };
          return press({ ...save(id, to), ...change(row, to) }, intent);
        }
        if (step.action === "rename") {
          const to = { [s.name]: String(args.text) };
          return press({ ...save(id, to), ...change(row, to) }, intent);
        }
        const i = listOf().indexOf(row);
        gone.add(id);
        press({ id, method: "DELETE", url: url(id), apply: (p) => p.filter((x) => x.id !== id), undo: (p) => (p.some((x) => x.id === id) ? p : [...p.slice(0, i), row, ...p.slice(i)]) }, intent);
      }

      /** What was typed stays whatever happens; the word about it must be true. */
      function form(step: UserStep, intent: number): void {
        const at = (state: string, more: Obj = {}) => kit.write(S, (p) => ({ ...p, form: { ...(p.form as Obj), state, ...more } }), { role: "status", intent, key: `${s.id}.form` });
        if (step.action === "type") return kit.write(S, (p) => ({ ...p, form: { text: step.ui.value ?? "", state: "idle" } }), { role: "input", intent, key: `${s.id}.form.text` });
        const row = listOf()[0];
        if (!row) return;
        const early = !env.ideal && (mode === "unchecked" || mode === "nothing");
        at(early ? "saved" : "saving");
        const op = kit.op({ role: "save", method: s.way === "put" ? "PUT" : "PATCH", url: url(String(row.id)), body: { [s.name]: String((S.get().form as Obj).text) }, intent, key: `${s.id}.form`, idempotent: true, handled: !early });
        busy("form", true);
        kit.spawn(async () => {
          const r = await kit.call(op, { timeoutMs: 8000 });
          busy("form", false);
          if (early) return;
          at(r.ok ? "saved" : "failed");
          if (!r.ok) say(refusal(r.body, r.status), "form");
        }, "swallow");
      }

      const seen = new WeakMap<object, [string, V]>();
      const view: View = (p: Obj) => {
        const wait = p.busy as string[];
        const note = p[N] as { text: string; id: string } | null;
        const f = p.form as { text: string; state: string };
        const row = (x: Item, i: number): V => {
          const id = String(x.id);
          const b = wait.includes(id);
          const k = `${i}${b}${p.ripple === id}${p.open === id}${s.say === "row" && note?.id === id ? note.text : ""}`;
          const had = seen.get(x);
          if (had?.[0] === k) return had[1];
          const on = x[F] === true;
          const word = (w: string) => (b && s.busy === "word" ? "Saving…" : w);
          const cls = [p.ripple === id ? "ripple" : "", s.look === "class" && on ? "active" : ""].filter(Boolean).join(" ") || null;
          const off = b && s.busy === "disabled";
          const v = h("li", { key: id, class: x.pending ? "waiting" : null },
            h("h3", null, String(x[s.name] ?? "")),
            what === "flag" ? h("button", { ui: target(s, "flip", i), class: cls, disabled: off, ...(s.look === "pressed" ? { "aria-pressed": String(on) } : s.look === "state" ? { "data-state": on ? "on" : "off" } : {}) }, word(s.look === "words" ? s.words[on ? 1 : 0] : s.look === "icon" ? (on ? "★" : "☆") : s.words[0])) : null,
            what === "flag" && s.total ? h("span", { key: "total" }, Number(x.total ?? 0)) : null,
            what === "count" ? h("div", { key: "count" }, h("button", { ui: target(s, "dec", i), disabled: off, class: cls }, "−"), h("output", null, Number(x[F] ?? 0)), h("button", { ui: target(s, "inc", i), disabled: off }, "+")) : null,
            what === "field" ? h("select", { ui: target(s, "choose", i), disabled: off, "data-value": String(x[F]) }, h("option", null, String(x[F]))) : null,
            what === "list" ? h("button", { ui: target(s, "remove", i), disabled: off, class: cls }, "Remove") : null,
            what === "panel" ? h("button", { ui: target(s, "open", i), "aria-expanded": String(p.open === id), class: cls }, "Details") : null,
            p.open === id ? h("div", { key: "panel", role: "dialog" }, ...Object.entries(x).filter(([, y]) => typeof y === "number" || typeof y === "string").slice(1, 5).map(([kk, y]) => h("p", { key: kk }, `${title(kk)}: ${String(y)}`))) : null,
            b && s.busy === "spinner" ? h("i", { key: "spin", class: "spinner" }) : null,
            x.pending ? h("small", { key: "wait" }, "Waiting to be sent") : null,
            s.say === "row" && note?.id === id ? h("em", { key: "note" }, note.text) : null);
          seen.set(x, [k, v]);
          return v;
        };
        return h("section", null,
          what === "form" ? h("div", { key: "form" }, h("button", { ui: target(s, "save", 0), disabled: f.state === "saving" }, f.state === "saving" ? "Saving…" : "Save"), h("small", { role: "status" }, { idle: "", saving: "", saved: "Saved", failed: "Not saved" }[f.state] ?? "")) : null,
          h("ul", { key: "list", list: true }, ...listOf(p).map(row)),
          note && s.say !== "row" ? h("div", { key: "note", ...(s.say === "alert" ? { role: "alert" } : s.say === "status" ? { "aria-live": "polite" } : { class: "toast" }) }, note.text) : null);
      };

      return {
        views: { [s.store]: view },
        init() {
          kit.spawn(async () => void (await load("load")), "swallow");
        },
        handle: act,
        cond: () => [...flying.values()].some((n) => n > 0),
      };
    },
    session(s, user, win) {
      const steps: UserStep[] = [];
      const { rng } = user;
      let t = win.t0 + user.think(1.2);
      let n = 0;
      while (t < win.t1 - 800) {
        const item = rng.int(0, s.rows.length - 1);
        const click = (action: string, args: Obj, more: { kind?: "change" | "submit"; value?: string } = {}) => {
          const mode = what === "count" ? "accumulate" : "replace";
          steps.push(...user.click(t, target(s, action, item), action, { kind: action, key: `${s.id}.${action}.${item}`, mode: what === "flag" || what === "panel" ? "accumulate" : mode }, { args: { item, ...args }, ...more, ...(more.kind === "change" ? { doubleP: 0 } : {}) }).steps);
        };
        if (rng.bool(0.06)) steps.push(...user.click(t, `button "Refresh"`, "refresh", { kind: "refresh", key: `${s.id}.refresh`, mode: "replace" }).steps);
        else if (what === "flag") click("flip", {});
        else if (what === "panel") click("open", {});
        else if (what === "count") {
          const by = rng.bool(0.75) ? 1 : -1;
          for (let k = rng.int(1, 3); k > 0; k--) {
            click(by > 0 ? "inc" : "dec", { by });
            t += rng.float(150, 700);
          }
        } else if (what === "field") click("choose", {}, { kind: "change", value: rng.pick(s.choices) });
        else if (what === "form") {
          const typed = user.type(t, "", `${rng.pick(s.rows)[s.name]} ${++n}`, `input "${title(s.name)}"`, "type", `${s.id}.text`);
          steps.push(...typed.steps);
          t = typed.t + 200;
          click("save", {});
        } else {
          const x = rng.next();
          const text = `${rng.pick(s.rows)[s.name]} ${++n}`;
          if (x < 0.45) {
            const typed = user.type(t, "", text, `input "New"`, "type", `${s.id}.new`);
            steps.push(...typed.steps);
            t = typed.t + 150;
            steps.push(...user.click(t, `button "Add"`, "add", { kind: "add", key: `${s.id}.add` }, { args: { text }, kind: "submit" }).steps);
          } else if (x < 0.7) click("remove", {});
          else click("rename", { text }, { kind: "change", value: text });
        }
        t += user.think(1.4);
      }
      return steps;
    },
  };
}

function target(s: OptSpec, action: string, i: number): string {
  const what = String(s.rows[i]?.[s.name] ?? i + 1);
  return action === "choose" ? `select "${title(s.field)} of ${what}"` : action === "rename" ? `input "Name of ${what}"` : `button "${action === "flip" ? s.words[0] : title(action)} ${what}"`;
}
function refusal(body: unknown, status: number): string {
  const m = /"(?:message|detail)":"([^"]*)"/.exec(JSON.stringify(body ?? null));
  return m?.[1] ?? `Could not save (${status || "no connection"})`;
}
export const optflag = opt("optflag", "flag");
export const optlist = opt("optlist", "list");
export const optnumber = opt("optnumber", "count");
export const optfield = opt("optfield", "field");
export const panel = opt("panel", "panel");
export const saveform = opt("saveform", "form");
