// The crew channel: one socket for the whole page, opened again when it closes.
import { flag } from "../_shared/genclass";

export interface Call {
  id: number;
  from: string;
  text: string;
  nonce?: string;
}
export interface Heard {
  no: number;
  sent: number;
  call: Call;
}
export type LineState = "connecting" | "open" | "lost";

const BACKOFF = flag("retry", "backoff") === "backoff";

export function openLine(on: { state: (s: LineState) => void; call: (h: Heard) => void }): () => void {
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tries = 0;
  let over = false;

  const connect = () => {
    on.state("connecting");
    socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/calls`);
    socket.addEventListener("open", () => {
      tries = 0;
      on.state("open");
    });
    socket.addEventListener("message", (e: MessageEvent<string>) => {
      const m = JSON.parse(e.data) as { type: string; no: number; sent: number; item: Call };
      if (m.type === "created") on.call({ no: m.no, sent: m.sent, call: m.item });
    });
    socket.addEventListener("close", () => {
      if (over) return;
      on.state("lost");
      timer = setTimeout(connect, BACKOFF ? Math.min(8000, 500 * 2 ** tries++) : 1500);
    });
  };
  connect();
  return () => {
    over = true;
    clearTimeout(timer);
    socket?.close();
  };
}

export async function say(call: Omit<Call, "id">): Promise<void> {
  const res = await fetch("/api/calls", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...call, channel: "A" }) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}
