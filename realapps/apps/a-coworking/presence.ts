import { create } from "zustand";
import { genclass } from "@genclass/runtime/zustand";
import { rt, flag } from "../_shared/genclass";

export type Whereabouts = "here" | "call" | "away";
export interface Person {
  id: string;
  name: string;
  seat: string;
  state: Whereabouts;
  note: string;
  updatedAt?: string;
}
interface Presence {
  people: Record<string, Person>;
  headcount: number;
  link: boolean;
  problem: string;
  load(): Promise<void>;
  heard(m: Heard): void;
  linked(up: boolean): void;
  setMine(change: Partial<Pick<Person, "state" | "note">>): Promise<void>;
}
type Heard = { type: "created" | "updated"; id: string; item: Person } | { type: "deleted"; id: string; item: null };

const APPLY = flag<"byUpdatedAt" | "inOrderOfArrival">("apply", "byUpdatedAt");
const REFRESH = flag<"onReconnect" | "everyTenSeconds" | "never">("refresh", "onReconnect");
const HEADCOUNT = flag<"derived" | "kept">("headcount", "derived");
const MINE = flag<"serialized" | "eachClick">("mine", "serialized");

const present = (p?: Person) => (p && p.state !== "away" ? 1 : 0);
const countOf = (people: Record<string, Person>) => Object.values(people).reduce((n, p) => n + present(p), 0);
const newerThan = (a: Person, b?: Person) => !b || (a.updatedAt ?? "") >= (b.updatedAt ?? "");

let line: Promise<unknown> = Promise.resolve();

export const usePresence = create<Presence>()(
  genclass(rt, "presence")<Presence>((set, get) => ({
    people: {},
    headcount: 0,
    link: false,
    problem: "",

    async load() {
      try {
        const res = await fetch("/api/people?limit=50");
        if (!res.ok) throw new Error(String(res.status));
        const { data } = (await res.json()) as { data: Person[] };
        const { people: before } = get();
        const people = Object.fromEntries(data.map((p) => [p.id, APPLY === "byUpdatedAt" && before[p.id] && !newerThan(p, before[p.id]) ? before[p.id]! : p]));
        set({ people, headcount: countOf(people), problem: "" });
      } catch {
        set({ problem: "Could not see who is in. Trying again shortly." });
        setTimeout(() => void get().load(), 3000);
      }
    },

    heard(m) {
      const { people, headcount } = get();
      const before = people[m.id];
      if (m.type === "deleted") {
        const { [m.id]: _left, ...rest } = people;
        set({ people: rest, headcount: HEADCOUNT === "derived" ? countOf(rest) : headcount - 1 });
        return;
      }
      if (APPLY === "byUpdatedAt" && !newerThan(m.item, before)) return;
      const next = { ...people, [m.id]: m.item };
      set({ people: next, headcount: HEADCOUNT === "derived" ? countOf(next) : headcount + (m.type === "created" ? 1 : present(m.item) - present(before)) });
    },

    linked(up) {
      set({ link: up });
    },

    async setMine(change) {
      const send = async () => {
        const res = await fetch("/api/people/you", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change) });
        if (!res.ok) throw new Error(String(res.status));
        return (await res.json()) as Person;
      };
      const mine = MINE === "serialized" ? line.then(send, send) : send();
      line = mine.catch(() => undefined);
      try {
        const saved = await mine;
        get().heard({ type: "updated", id: saved.id, item: saved });
        set({ problem: "" });
      } catch {
        set({ problem: "The others cannot see your change. Try again." });
      }
    },
  })),
);

export function join(): () => void {
  const { heard, linked, load } = usePresence.getState();
  let socket: WebSocket | null = null;
  let stopped = false;
  let joinedBefore = false;
  const open = () => {
    socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/people`);
    socket.onopen = () => {
      linked(true);
      if (joinedBefore && REFRESH === "onReconnect") void load();
      joinedBefore = true;
    };
    socket.onmessage = (e) => heard(JSON.parse(e.data) as Heard);
    socket.onclose = () => {
      linked(false);
      if (!stopped) setTimeout(open, 2000);
    };
  };
  void load();
  open();
  const timer = REFRESH === "everyTenSeconds" ? setInterval(() => void load(), 10_000) : undefined;
  return () => {
    stopped = true;
    clearInterval(timer);
    socket?.close();
  };
}
