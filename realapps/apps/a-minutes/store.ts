// The minutes as the whole council sees them, and the part this clerk is writing.
import { rt, flag } from "../_shared/genclass";

export type Part = "item1" | "item2" | "item3";
export interface Minutes {
  present: string;
  item1: string;
  item2: string;
  item3: string;
  motion: string;
  ayes: number;
  noes: number;
  version: number;
}
interface State {
  doc: Minutes | null;
  editing: Part | null;
  draft: string;
  /** The text the clerk started from. */
  base: string;
  saving: boolean;
  link: "up" | "down";
  problem: string;
  note: string;
}

const ACCEPT = flag<"laterRevision" | "any">("accept", "laterRevision");
const TYPING = flag<"keepMine" | "noteOnly" | "replace">("typing", "keepMine");
const CONFLICT = flag<"mergeAndRetry" | "showTheirs">("conflict", "mergeAndRetry");
const SAVED = flag<"fromAnswer" | "fromSocket">("saved", "fromAnswer");

export const minutes = rt.atom<State>("minutes", { doc: null, editing: null, draft: "", base: "", saving: false, link: "down", problem: "", note: "" });
const patch = (p: Partial<State>) => minutes.update((s) => ({ ...s, ...p }));

function receive(doc: Minutes) {
  minutes.update((s) => {
    if (ACCEPT === "laterRevision" && s.doc && doc.version <= s.doc.version) return s;
    const part = s.editing;
    if (!part || !s.doc || doc[part] === s.base) return { ...s, doc };
    if (TYPING === "replace") return { ...s, doc, draft: doc[part], base: doc[part] };
    const note = TYPING === "noteOnly" || s.draft !== s.base ? "Somebody else changed this item while you were writing." : "";
    const untouched = TYPING === "keepMine" && s.draft === s.base;
    return { ...s, doc, note, ...(untouched ? { draft: doc[part], base: doc[part] } : {}) };
  });
}

export function connect(): () => void {
  let socket: WebSocket;
  let timer: ReturnType<typeof setTimeout>;
  let closed = false;
  const open = () => {
    socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/docs/minutes`);
    socket.onopen = () => patch({ link: "up" });
    socket.onmessage = ({ data }) => {
      const m = JSON.parse(data) as { type: "snapshot"; items: Minutes[] } | { type: "updated"; item: Minutes; revision: number };
      if (m.type === "snapshot") receive(m.items[0]!);
      else receive({ ...m.item, version: m.revision });
    };
    socket.onclose = () => {
      if (closed) return;
      patch({ link: "down" });
      timer = setTimeout(open, 1800);
    };
  };
  open();
  return () => {
    closed = true;
    clearTimeout(timer);
    socket.close();
  };
}

export function edit(part: Part) {
  const { doc } = minutes.get();
  if (doc) patch({ editing: part, draft: doc[part], base: doc[part], note: "", problem: "" });
}
export const write = (draft: string) => patch({ draft });
export const cancel = () => patch({ editing: null, draft: "", base: "", note: "" });

async function send(change: Partial<Minutes>, version: number): Promise<{ status: number; doc: Minutes | null; message?: string }> {
  const res = await fetch("/api/docs/minutes", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...change, version }) });
  const body = await res.json().catch(() => null);
  return { status: res.status, doc: res.ok ? body : (body?.current ?? null), message: body?.message };
}

/** Writes a change on top of the version we have, again on top of the current one when somebody was faster. */
async function commit(change: (doc: Minutes) => Partial<Minutes>): Promise<string> {
  for (let i = 0; i < 4; i++) {
    const { doc } = minutes.get();
    if (!doc) return "The minutes are not open yet.";
    let answer: Awaited<ReturnType<typeof send>>;
    try {
      answer = await send(change(doc), doc.version);
    } catch {
      return "No connection, nothing was saved.";
    }
    if (answer.status === 409 && answer.doc) {
      receive(answer.doc);
      if (CONFLICT === "showTheirs") return "The minutes changed meanwhile. Check them and save again.";
      continue;
    }
    if (!answer.doc) return `Not saved. ${answer.message ?? `The server answered ${answer.status}`}.`;
    if (SAVED === "fromAnswer") receive(answer.doc);
    return "";
  }
  return "The minutes keep changing, try again in a moment.";
}

export async function save() {
  const { editing, draft, saving } = minutes.get();
  if (!editing || saving) return;
  patch({ saving: true, problem: "" });
  const problem = await commit(() => ({ [editing]: draft.trim() }));
  minutes.update((s) => ({ ...s, saving: false, problem, ...(problem ? {} : { editing: null, draft: "", base: "", note: "" }) }));
}

export async function vote(side: "ayes" | "noes") {
  const problem = await commit((doc) => ({ [side]: doc[side] + 1 }));
  if (problem) patch({ problem });
}
