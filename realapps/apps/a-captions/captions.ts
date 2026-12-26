// The caption stream of the lecture hall. Each frame is ["created", { item: { text } }, s, t]: a few words at a time.
import { flag } from "../_shared/genclass";

const ON_OPEN = flag("onOpen", "resume") as "resume" | "fromTheStart" | "liveOnly" | "allAgain";
const ORDER = flag("order", "waitForNext") as "waitForNext" | "slots" | "asHeard";
const CURSOR = flag("cursor", "inAddress") as "firstMessage" | "inAddress";
const HOLE = flag("hole", "askAgain") as "askAgain" | "skip";
const PATIENCE = 2500;

type Frame = [event: string, body: { item: { text: string } }, s: number, t: number];

export class Captions {
  /** What has been said, piece by piece. */
  private pieces: string[] = [];
  private last = 0;
  private lastAt = 0;
  private asked = -1;
  private ahead = new Map<number, string>();
  private giveUp: ReturnType<typeof setTimeout> | undefined;
  private socket: WebSocket | undefined;

  constructor(
    private readonly changed: (text: string) => void,
    private readonly status: (online: boolean) => void,
  ) {}

  open() {
    const since = ON_OPEN === "liveOnly" ? undefined : ON_OPEN === "resume" ? this.last : 0;
    const address = `${location.origin.replace(/^http/, "ws")}/ws/tokens`;
    const socket = (this.socket = new WebSocket(CURSOR === "inAddress" && since !== undefined ? `${address}?since=${since}` : address));
    socket.onopen = () => {
      this.status(true);
      if (ON_OPEN === "fromTheStart") this.reset();
      if (CURSOR === "firstMessage" && since !== undefined) socket.send(JSON.stringify({ type: "resume", since }));
    };
    socket.onmessage = (e) => {
      const [event, body, s, t] = JSON.parse(e.data) as Frame;
      if (event === "created") this.hear(s, t, body.item.text);
    };
    socket.onclose = () => {
      this.status(false);
      setTimeout(() => this.open(), 1000);
    };
  }

  private reset() {
    this.pieces = [];
    this.last = 0;
    this.ahead.clear();
  }

  private hear(s: number, t: number, text: string) {
    if (ORDER === "waitForNext") {
      if (s <= this.last) {
        if (t <= this.lastAt) return;
        // said later but numbered lower: the hall's server was restarted and counts from 1 again
        this.last = 0;
        this.ahead.clear();
      }
      this.ahead.set(s, text);
      this.release();
      this.watchHole();
    } else {
      if (ORDER === "slots") this.pieces[s] = text;
      else this.pieces.push(text);
      this.last = Math.max(this.last, s);
    }
    this.lastAt = Math.max(this.lastAt, t);
    this.changed(this.text());
  }

  private release() {
    for (let next = this.ahead.get(this.last + 1); next !== undefined; next = this.ahead.get(this.last + 1)) {
      this.ahead.delete(++this.last);
      this.pieces.push(next);
    }
  }

  /** The missing words are not coming by themselves. */
  private skipHole() {
    this.giveUp = undefined;
    if (HOLE === "askAgain" && ON_OPEN === "resume" && this.asked !== this.last) {
      // a new connection sends everything after the last piece we have
      this.asked = this.last;
      this.ahead.clear();
      this.socket?.close();
      return;
    }
    this.last = Math.min(...this.ahead.keys()) - 1;
    this.pieces.push("[…]");
    this.release();
    this.changed(this.text());
    this.watchHole();
  }

  private watchHole() {
    if (this.ahead.size) this.giveUp ??= setTimeout(() => this.skipHole(), PATIENCE);
    else {
      clearTimeout(this.giveUp);
      this.giveUp = undefined;
    }
  }

  text(): string {
    return this.pieces.filter((p) => p !== undefined).join(" ");
  }
}
