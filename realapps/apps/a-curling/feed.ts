// The two live feeds of the bonspiel: the scoreboard and the commentary box.
import { batch, signal } from "@preact/signals";
import { flag } from "../_shared/genclass";

export interface Game {
  id: string;
  sheet: string;
  red: string;
  yellow: string;
  redScore: number;
  yellowScore: number;
  end: number;
  hammer: "red" | "yellow";
  state: "playing" | "final";
}
export interface Remark {
  n: number;
  ts: number;
  id: number;
  sheet: string;
  remark: string;
}
interface GameEvent {
  type: "created" | "updated" | "deleted" | "ready";
  id: string;
  item: Game | null;
  ts: number;
}

const BOARD = flag<"latestPerSheet" | "swapWhenReady" | "asItComes">("board", "latestPerSheet");
const REMARKS = flag<"inOrder" | "startOver" | "add">("remarks", "inOrder");
const KEEP = 10;

export const games = signal<Record<string, Game>>({});
export const changed = signal<string | null>(null);
export const remarks = signal<Remark[]>([]);
export const connected = signal({ games: false, commentary: false });

function follow(topic: "games" | "commentary", opened: () => void, message: (data: string) => void): () => void {
  const source = new EventSource(`/api/events/${topic}`);
  const mark = (up: boolean) => (connected.value = { ...connected.value, [topic]: up });
  source.onopen = () =>
    batch(() => {
      mark(true);
      opened();
    });
  source.onmessage = (e) => message(e.data);
  source.onerror = () => mark(false);
  return () => source.close();
}

function followBoard() {
  const times = new Map<string, number>();
  let incoming: Record<string, Game> | null = null;
  return follow(
    "games",
    () => {
      if (BOARD === "swapWhenReady") incoming = {};
    },
    (data) => {
      const e = JSON.parse(data) as GameEvent;
      if (e.type === "ready") {
        if (incoming) games.value = incoming;
        incoming = null;
        return;
      }
      if (BOARD === "latestPerSheet") {
        if (e.ts < (times.get(e.id) ?? 0)) return;
        times.set(e.id, e.ts);
      }
      const target = incoming ?? games.value;
      const { [e.id]: before, ...rest } = target;
      const next = e.item ? { ...rest, [e.id]: e.item } : rest;
      if (incoming) incoming = next;
      else
        batch(() => {
          games.value = next;
          if (before && e.item) changed.value = e.id;
        });
    },
  );
}

function followCommentary() {
  return follow(
    "commentary",
    () => {
      if (REMARKS === "startOver") remarks.value = [];
    },
    (data) => {
      const { n, ts, item } = JSON.parse(data) as { n: number; ts: number; item: Omit<Remark, "n" | "ts"> };
      const list = remarks.value;
      if (REMARKS === "inOrder") {
        if (list.some((r) => r.id === item.id)) return;
        remarks.value = [...list, { ...item, n, ts }].sort((a, b) => a.ts - b.ts || a.n - b.n).slice(-KEEP);
      } else remarks.value = [...list, { ...item, n, ts }].slice(-KEEP);
    },
  );
}

export function start(): () => void {
  const stops = [followBoard(), followCommentary()];
  return () => stops.forEach((stop) => stop());
}
