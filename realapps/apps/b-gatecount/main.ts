// Clicker for the people at the gates of a festival: one tap per visitor, in or out (TypeScript and the DOM, fetch).
import { flag } from "../_shared/genclass";

const CLICKS = flag("clicks", "bundle") as "bundle" | "queue" | "each";
const SHOWN = flag("shown", "server-plus-mine") as "server-plus-mine" | "mine" | "server";
const UNSENT = flag("unsent", "ask") as "ask" | "by-itself";
const ON_REFUSED = flag("onRefused", "take-off") as "take-off" | "keep" | "keep-quiet";

const GATES: [string, string, number][] = [
  ["river", "River gate", 900],
  ["orchard", "Orchard gate", 600],
  ["camping", "Camping field", 1200],
  ["crew", "Crew entrance", 80],
];

class Gate {
  /** What the server last told us, and our taps it has not confirmed. */
  known: number | null = null;
  waiting = 0;
  bundle = 0;
  unsent = 0;
  warn = "";
  private reads = 0;
  private posts = 0;
  private timer = 0;
  private line: Promise<void> = Promise.resolve();
  readonly el: HTMLElement;

  constructor(readonly key: string, title: string, readonly room: number, private changed: () => void) {
    this.el = document.createElement("section");
    this.el.className = "gate";
    this.el.dataset.key = key;
    this.el.innerHTML = `<h2>${title}</h2><p class="number"></p><p class="room"></p>
      <button class="in">In</button> <button class="out">Out</button> <button class="coach">Coach (+20)</button>
      <p class="warn" hidden></p><button class="resend" hidden></button>`;
    this.el.addEventListener("click", (e) => {
      const b = (e.target as HTMLElement).closest("button");
      if (!b) return;
      if (b.className === "resend") this.resend();
      else this.tap(b.className === "in" ? 1 : b.className === "out" ? -1 : 20);
    });
    this.draw();
  }

  get count(): number {
    return (this.known ?? 0) + this.waiting + this.bundle;
  }

  draw() {
    const q = <T extends HTMLElement>(s: string) => this.el.querySelector<T>(s)!;
    q(".number").textContent = this.known === null ? "—" : String(this.count);
    const free = this.room - this.count;
    q(".room").textContent = this.known === null ? "waiting for the first count" : free < 0 ? `${-free} over the limit` : `room for ${free} more`;
    this.el.classList.toggle("full", this.known !== null && free <= 0);
    q(".warn").hidden = !this.warn;
    q(".warn").textContent = this.warn;
    q(".resend").hidden = this.unsent === 0;
    q(".resend").textContent = `Send ${this.unsent > 0 ? "+" : ""}${this.unsent} again`;
    this.changed();
  }

  tap(by: number) {
    if (this.known === null) return;
    this.warn = "";
    if (CLICKS === "bundle") {
      this.bundle += by;
      clearTimeout(this.timer);
      this.timer = window.setTimeout(() => {
        const n = this.bundle;
        this.bundle = 0;
        if (n) void this.post(n);
        else this.draw();
      }, 700);
    } else if (CLICKS === "queue") {
      this.waiting += by;
      this.line = this.line.then(() => this.post(by, true));
    } else void this.post(by);
    this.draw();
  }

  async post(by: number, counted = false) {
    if (!counted) this.waiting += by;
    this.posts++;
    let answer: { value?: number } | null = null;
    try {
      const res = await fetch(`/api/counters/${this.key}/incr`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ by }) });
      const body = (await res.json().catch(() => null)) as { value?: number; error?: string; message?: string } | null;
      if (!res.ok) throw Object.assign(new Error(body?.message ?? body?.error ?? ""), { refused: res.status < 500 && res.status !== 429 });
      answer = body;
    } catch (e) {
      this.failed(by, e as Error & { refused?: boolean });
    }
    this.posts--;
    if (answer) {
      this.waiting -= by;
      if (SHOWN === "server" && typeof answer.value === "number") this.known = answer.value;
      else this.known = (this.known ?? 0) + by;
    }
    this.draw();
  }

  private failed(by: number, e: Error & { refused?: boolean }) {
    if (ON_REFUSED === "keep-quiet") {
      this.waiting -= by;
      this.known = (this.known ?? 0) + by;
      return;
    }
    if (ON_REFUSED === "keep") {
      this.waiting -= by;
      this.known = (this.known ?? 0) + by;
      this.warn = e.refused ? e.message : "The last taps may be missing.";
      return;
    }
    this.waiting -= by;
    if (e.refused) {
      this.warn = `${e.message || "Not counted"} (${by > 0 ? "+" : ""}${by} taken off)`;
      return;
    }
    if (UNSENT === "by-itself") {
      this.waiting += by;
      this.warn = "Bad signal, sending again.";
      setTimeout(() => {
        this.warn = "";
        void this.post(by, true);
      }, 2500);
      return;
    }
    this.unsent += by;
    this.warn = "Bad signal. These taps are not counted yet.";
  }

  resend() {
    const by = this.unsent;
    this.unsent = 0;
    this.warn = "";
    if (by) void this.post(by);
    this.draw();
  }

  async read() {
    const read = ++this.reads;
    const posts = this.posts;
    try {
      const res = await fetch(`/api/counters/${this.key}`);
      if (!res.ok) return;
      const { value } = (await res.json()) as { value: number };
      if (typeof value !== "number") return;
      const quiet = posts === 0 && this.posts === 0 && read === this.reads;
      if (this.known === null || SHOWN === "server" || (SHOWN === "server-plus-mine" && quiet)) this.known = value;
      this.draw();
    } catch {
      if (this.known === null) setTimeout(() => void this.read(), 1500);
    }
  }
}

const app = document.getElementById("app")!;
app.innerHTML = `<header><h1>Midsummer meadow, gates</h1><p class="total"></p></header><div class="gates"></div>
  <form><input name="remark" placeholder="Tell the control room"> <button class="tell">Tell</button></form><ul class="remarks"></ul>`;
const gates: Gate[] = [];
const total = app.querySelector(".total")!;
const drawTotal = () => void (total.textContent = `${gates.reduce((n, g) => n + g.count, 0)} people on the site`);
for (const [key, title, room] of GATES) gates.push(new Gate(key, title, room, drawTotal));
app.querySelector(".gates")!.append(...gates.map((g) => g.el));

const form = app.querySelector("form")!;
const remarks = app.querySelector(".remarks")!;
const line = (text: string) => Object.assign(document.createElement("li"), { textContent: text });
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = form.elements.namedItem("remark") as HTMLInputElement;
  const text = input.value.trim();
  if (!text) return;
  const li = line(`${text} (sending)`);
  remarks.prepend(li);
  input.value = "";
  const ok = await fetch("/api/remarks", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, gate: "all" }) }).then((r) => r.ok, () => false);
  li.textContent = ok ? text : `${text} (not sent, use the radio)`;
});

void fetch("/api/remarks").then(async (r) => r.ok && remarks.append(...((await r.json()) as { text: string }[]).map((x) => line(x.text))), () => {});
for (const g of gates) void g.read();
setInterval(() => gates.forEach((g) => void g.read()), 5000);
