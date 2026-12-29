// The auction floor: every lot as the auctioneer's desk last told us, and the bids we have on their way.
import { rt, flag } from "../_shared/genclass";
import { atomStore } from "../_shared/svelte-atom";

export interface Lot {
  id: number;
  name: string;
  grower: string;
  stems: number;
  price: number;
  leader: string;
  status: "open" | "sold";
  version: number;
}
interface Auction {
  lots: Record<number, Lot>;
  line: "joining" | "live" | "down";
  asking: number[];
  watched: number[];
  problem: string;
}
type Message = { type: "snapshot"; items: Lot[] } | { type: "created" | "updated"; id: number; item: Lot; ver: number } | { type: "deleted"; id: number; ver: number };

const ACCEPT = flag<"newerOnly" | "everything">("accept", "newerOnly");
const SNAPSHOT = flag<"replace" | "newerPerLot" | "firstOnly">("snapshot", "replace");
const ANSWER = flag<"compare" | "leaveToSocket" | "write">("answer", "compare");
export const ONE_AT_A_TIME = flag<"oneAtATime" | "free">("bidding", "free") === "oneAtATime";

const atom = rt.atom<Auction>("auction", { lots: {}, line: "joining", asking: [], watched: [], problem: "" });
export const auction = atomStore(atom);

const newer = (lots: Auction["lots"], id: number, version: number) => version > (lots[id]?.version ?? 0);

function put(item: Lot, version: number, checked: boolean) {
  atom.update((a) => (checked && !newer(a.lots, item.id, version) ? a : { ...a, lots: { ...a.lots, [item.id]: { ...item, version } } }));
}

function take(m: Message) {
  switch (m.type) {
    case "snapshot":
      atom.update((a) => {
        if (SNAPSHOT === "firstOnly" && Object.keys(a.lots).length) return a;
        if (SNAPSHOT === "newerPerLot") return { ...a, lots: { ...a.lots, ...Object.fromEntries(m.items.filter((l) => newer(a.lots, l.id, l.version)).map((l) => [l.id, l])) } };
        return { ...a, lots: Object.fromEntries(m.items.map((l) => [l.id, l])) };
      });
      return;
    case "deleted":
      atom.update((a) => {
        const { [m.id]: _gone, ...lots } = a.lots;
        return { ...a, lots };
      });
      return;
    default:
      put(m.item, m.ver, ACCEPT === "newerOnly");
  }
}

export function join(): () => void {
  let socket: WebSocket;
  let left = false;
  let wait = 600;
  const open = () => {
    socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/lots`);
    socket.onopen = () => {
      wait = 600;
      atom.update((a) => ({ ...a, line: "live" }));
    };
    socket.onmessage = (e) => take(JSON.parse(e.data));
    socket.onclose = () => {
      if (left) return;
      atom.update((a) => ({ ...a, line: "down" }));
      setTimeout(open, wait);
      wait = Math.min(wait * 2, 6000);
    };
  };
  open();
  return () => {
    left = true;
    socket.close();
  };
}

export async function bid(lot: Lot): Promise<void> {
  if (ONE_AT_A_TIME && atom.get().asking.includes(lot.id)) return;
  atom.update((a) => ({ ...a, asking: [...a.asking, lot.id], problem: "" }));
  let problem = "";
  try {
    const res = await fetch(`/api/lots/${lot.id}/bid`, { method: "POST" });
    if (res.ok) {
      const saved = (await res.json()) as Lot;
      if (ANSWER !== "leaveToSocket") put(saved, saved.version, ANSWER === "compare");
    } else problem = res.status === 429 ? "Slow down, the desk is busy." : `Your bid on ${lot.name} did not go through.`;
  } catch {
    problem = "No connection to the desk.";
  }
  atom.update((a) => {
    const at = a.asking.indexOf(lot.id);
    return { ...a, asking: a.asking.filter((_, i) => i !== at), problem: problem || a.problem };
  });
}

export function watch(id: number) {
  atom.update((a) => ({ ...a, watched: a.watched.includes(id) ? a.watched.filter((x) => x !== id) : [...a.watched, id] }));
}
