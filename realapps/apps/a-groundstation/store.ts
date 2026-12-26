import { makeAutoObservable, observable, runInAction } from "mobx";
import { flag } from "../_shared/genclass";

export type Level = "info" | "warn" | "error";
export interface Entry {
  eid: string;
  at: string;
  id: number;
  level: Level;
  system: string;
  text: string;
  orbit: number;
}
interface Wire {
  /** JSON text of { type, id, item }. */
  entry: string;
  eid?: string;
  at?: string;
}
export interface Command {
  id: number;
  system: string;
  name: string;
  runs: number;
}

const REPLAY = flag<"swapWhenReady" | "knownIds" | "clearAtFirst" | "append">("replay", "swapWhenReady");
const TOGETHER = flag<"eachOne" | "together">("acknowledge", "eachOne") === "together";
const BY_TIME = flag<"byTime" | "asReceived">("sorting", "byTime") === "byTime";
const LIMIT = 20;

export class StationLog {
  entries: Entry[] = [];
  contact: "acquiring" | "locked" | "lost" = "acquiring";
  levels = observable.set<Level>(["info", "warn", "error"]);
  system = "";
  /** What was on screen when the operator pressed Hold. */
  held: Entry[] | null = null;

  private socket: WebSocket | null = null;
  private arriving: Entry[] | null = null;
  private clearNext = false;
  private toAck: string[] = [];

  constructor() {
    makeAutoObservable<this, "socket" | "arriving" | "clearNext" | "toAck">(this, { entries: observable.ref, held: observable.ref, socket: false, arriving: false, clearNext: false, toAck: false });
  }

  get shown(): Entry[] {
    return (this.held ?? this.entries).filter((e) => this.levels.has(e.level) && (!this.system || e.system === this.system));
  }
  get alarms(): number {
    return this.entries.filter((e) => e.level === "error").length;
  }

  toggleLevel(level: Level) {
    if (!this.levels.delete(level)) this.levels.add(level);
  }
  toggleHold() {
    this.held = this.held ? null : this.entries;
  }
  choose(system: string) {
    this.system = system;
  }

  connect() {
    const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/log`);
    this.socket = socket;
    socket.onopen = () => this.opened();
    socket.onmessage = (e) => this.receive(JSON.parse(e.data) as Wire);
    socket.onclose = () => this.lost();
    if (TOGETHER) setInterval(() => this.flushAcks(), 1500);
  }
  private opened() {
    this.contact = "locked";
    if (REPLAY === "swapWhenReady") this.arriving = [];
    this.clearNext = REPLAY === "clearAtFirst";
  }
  private lost() {
    this.contact = "lost";
    this.arriving = null;
    this.toAck = [];
    setTimeout(() => this.reconnect(), 1500);
  }
  private reconnect() {
    const socket = new WebSocket(this.socket!.url);
    this.socket = socket;
    socket.onopen = () => this.opened();
    socket.onmessage = (e) => this.receive(JSON.parse(e.data) as Wire);
    socket.onclose = () => this.lost();
  }

  private acknowledge(eid: string) {
    if (TOGETHER) this.toAck.push(eid);
    else this.socket?.send(JSON.stringify({ type: "ack", eid }));
  }
  private flushAcks() {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    for (const eid of this.toAck.splice(0)) this.socket.send(JSON.stringify({ type: "ack", eid }));
  }

  private receive(wire: Wire) {
    const body = JSON.parse(wire.entry) as { type: string; item?: Omit<Entry, "eid" | "at"> };
    if (body.type === "ready") {
      if (this.arriving) this.entries = this.order(this.arriving);
      this.arriving = null;
      return;
    }
    if (!body.item || !wire.eid || !wire.at) return;
    this.acknowledge(wire.eid);
    const entry: Entry = { ...body.item, eid: wire.eid, at: wire.at };
    if (this.arriving) {
      this.arriving.push(entry);
      return;
    }
    const before = this.clearNext ? [] : this.entries;
    this.clearNext = false;
    if (REPLAY !== "append" && before.some((e) => e.eid === entry.eid)) return;
    this.entries = this.order([...before, entry]);
  }
  private order(list: Entry[]): Entry[] {
    return (BY_TIME ? list.slice().sort((a, b) => a.at.localeCompare(b.at)) : list).slice(-LIMIT);
  }
}

export class CommandDesk {
  list: Command[] = [];
  running = observable.set<number>();
  problem = "";

  constructor() {
    makeAutoObservable(this, { list: observable.shallow });
  }
  async load(attempt = 1): Promise<void> {
    try {
      const res = await fetch("/api/commands");
      if (!res.ok) throw new Error();
      const { items } = (await res.json()) as { items: Command[] };
      runInAction(() => (this.list = items));
    } catch {
      if (attempt < 5) setTimeout(() => void this.load(attempt + 1), 1000 * attempt);
      else runInAction(() => (this.problem = "The command list is not available."));
    }
  }
  async run(command: Command) {
    if (this.running.has(command.id)) return;
    this.running.add(command.id);
    this.problem = "";
    try {
      const res = await fetch(`/api/commands/${command.id}/run`, { method: "POST" });
      if (!res.ok) throw new Error();
      const saved = (await res.json()) as Command;
      runInAction(() => (this.list = this.list.map((c) => (c.id === saved.id ? saved : c))));
    } catch {
      runInAction(() => (this.problem = `${command.name} was not sent.`));
    } finally {
      runInAction(() => this.running.delete(command.id));
    }
  }
}
