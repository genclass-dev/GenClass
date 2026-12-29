// The family's chores of this week: rows and points, kept in plain Svelte stores.
import { derived, get, writable } from "svelte/store";
import { rt, flag } from "../_shared/genclass";

export type Chore = { id: number | string; title: string; room: string; who: string; points: number; done: boolean };
type Board = { rows: Chore[]; busy: number; message: string; loaded: boolean };

const NEW_ROW = flag("newRow", "take-id") as "take-id" | "read-again" | "add-answer";
export const EARLY_TICK = flag("earlyTick", "hold") as "hold" | "locked" | "send";
const READS = flag("reads", "not-while-saving") as "not-while-saving" | "newest-read" | "any";
const ON_REFUSED = flag("onRefused", "take-back") as "take-back" | "stay" | "stay-quiet";

export const PEOPLE = ["Noa", "Finn", "Mira", "Papa"];

const board = writable<Board>({ rows: [], busy: 0, message: "", loaded: false });
export const chores = { subscribe: board.subscribe };
export const form = writable({ title: "", who: PEOPLE[0]!, only: "" });
export const points = derived(board, ($b) => PEOPLE.map((who) => ({ who, points: $b.rows.filter((c) => c.who === who && c.done).reduce((n, c) => n + c.points, 0) })));
export const visible = derived([board, form], ([$b, $f]) => ($f.only ? $b.rows.filter((c) => c.who === $f.only) : $b.rows));

// answers from the server go through this handle, what the family clicks goes straight to the store
const fromServer = rt.guard<Board>("chores", { get: () => get(board), set: (v) => board.set(v), subscribe: (fn) => board.subscribe(() => fn()) });
rt.guard("form", { get: () => get(form), set: (v) => form.set(v), subscribe: (fn) => form.subscribe(() => fn()) });

const isNew = (c: Chore) => typeof c.id === "string";
const rows = (fn: (r: Chore[]) => Chore[]) => (b: Board) => ({ ...b, rows: fn(b.rows) });
const done = (b: Board): Board => ({ ...b, busy: Math.max(0, b.busy - 1) });

class Refused extends Error {}

async function call<T>(method: string, path: string, body?: unknown): Promise<T | null> {
  const r = await fetch(`/api/chores${path}`, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  if (r.ok) return r.status === 204 ? null : ((await r.json()) as T);
  const said = (await r.json().catch(() => null)) as { error?: string; message?: string } | null;
  throw r.status < 500 && r.status !== 429 ? new Refused(said?.message ?? said?.error ?? "not allowed") : new Error(String(r.status));
}

let writes = 0;
let lastRead = 0;

export async function readBoard() {
  const read = ++lastRead;
  const seen = writes;
  try {
    const page = await call<{ items: Chore[] }>("GET", "?limit=60");
    if (READS === "newest-read" && read !== lastRead) return;
    if (READS === "not-while-saving" && (seen !== writes || get(board).busy > 0)) return;
    const items = page?.items ?? [];
    fromServer.update((b) => ({ ...b, rows: [...items, ...b.rows.filter(isNew)], loaded: true }));
  } catch {
    if (!get(board).loaded) fromServer.update((b) => ({ ...b, message: "The board is not loading. We keep trying." }));
  }
}

/** Send a change that is already on the board; `undo` takes it off again. */
async function save<T>(send: () => Promise<T | null>, undo: (r: Chore[]) => Chore[], sorry: string, then?: (answer: T | null) => void) {
  writes++;
  board.update((b) => ({ ...b, busy: b.busy + 1, message: "" }));
  try {
    const answer = await send();
    fromServer.update(done);
    then?.(answer);
  } catch (e) {
    const why = e instanceof Refused ? `${sorry}: ${e.message}.` : `${sorry}. Is the wifi on?`;
    fromServer.update((b) => {
      const next = done(b);
      if (ON_REFUSED === "stay-quiet") return next;
      return { ...(ON_REFUSED === "take-back" ? rows(undo)(next) : next), message: why };
    });
  }
}

/** Ticks made on a row that has no id from the server yet. */
const held = new Map<string, boolean>();

export function tick(chore: Chore, value: boolean) {
  board.update(rows((r) => r.map((c) => (c.id === chore.id ? { ...c, done: value } : c))));
  if (isNew(chore) && EARLY_TICK === "hold") return void held.set(String(chore.id), value);
  void save(
    () => call("PATCH", `/${chore.id}`, { done: value }),
    (r) => r.map((c) => (c.id === chore.id && c.done === value ? { ...c, done: !value } : c)),
    `“${chore.title}” was not changed`,
  );
}

export function remove(chore: Chore) {
  const at = get(board).rows.findIndex((c) => c.id === chore.id);
  board.update(rows((r) => r.filter((c) => c.id !== chore.id)));
  if (isNew(chore)) return;
  void save(
    () => call("DELETE", `/${chore.id}`),
    (r) => (r.some((c) => c.id === chore.id) ? r : [...r.slice(0, at), chore, ...r.slice(at)]),
    `“${chore.title}” is still on the list`,
  );
}

let drafts = 0;

export function add() {
  const { title, who } = get(form);
  if (!title.trim()) return;
  const fresh = { title, room: "Anywhere", who, points: 2, done: false };
  const id = `new-${++drafts}`;
  form.update((f) => ({ ...f, title: "" }));
  board.update(rows((r) => [...r, { ...fresh, id }]));
  void save<{ id: number }>(
    () => call("POST", "", fresh),
    (r) => r.filter((c) => c.id !== id),
    `“${title.trim()}” was not added`,
    (answer) => {
      const later = held.get(id);
      held.delete(id);
      const thrownAway = !get(board).rows.some((c) => c.id === id);
      if (thrownAway && answer) return void call("DELETE", `/${answer.id}`).catch(() => readBoard());
      if (!answer || NEW_ROW === "read-again") {
        fromServer.update(rows((r) => r.filter((c) => c.id !== id)));
        void readBoard();
      } else if (NEW_ROW === "add-answer") {
        fromServer.update(rows((r) => [...r.filter((c) => c.id !== answer.id), { ...fresh, title: title.trim(), id: answer.id }]));
      } else {
        fromServer.update(rows((r) => r.filter((c) => c.id !== answer.id).map((c) => (c.id === id ? { ...c, title: title.trim(), id: answer.id } : c))));
      }
      if (later && answer) tick({ ...fresh, id: answer.id }, true);
    },
  );
}
