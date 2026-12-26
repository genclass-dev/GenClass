// Stock of the cellar and the changes made down there, where the signal comes and goes. A change is written to the
// outbox first and leaves it in the order it was made.
import { flag } from "../_shared/genclass";

export type Drink = { id: number; drink: string; unit: string; bay: string; onHand: number; low: number };
type Entry = { key: string; id: number; by: number; tries: number };

const ENTRY = flag("entry", "add-with-key") as "add-with-key" | "set" | "add";
const LEAVES = flag("leaves", "after-answer") as "after-answer" | "before-send";
const RUNNERS = flag("runners", "one") as "one" | "any";
const BUNDLE = flag("bundle", "same-drink") as "same-drink" | "none";
const PAUSE = flag("pause", "grows") as "grows" | "steady";
const ON_REFUSED = flag("onRefused", "take-back") as "take-back" | "count-anyway";
const SAVED = "cellar.outbox";

export class Cellar {
  drinks = $state<Drink[]>([]);
  outbox = $state<Entry[]>(JSON.parse(localStorage.getItem(SAVED) ?? "[]"));
  online = $state(navigator.onLine);
  running = $state(0);
  said = $state("");
  waiting = $derived(this.outbox.length);
  private timer: ReturnType<typeof setTimeout> | undefined;
  private onItsWay = new Set<string>();

  constructor() {
    window.addEventListener("online", () => {
      this.online = true;
      void this.run();
    });
    window.addEventListener("offline", () => (this.online = false));
  }

  count(d: Drink): number {
    return d.onHand + this.outbox.reduce((n, e) => (e.id === d.id ? n + e.by : n), 0);
  }

  async load() {
    try {
      const r = await fetch("/api/stock?limit=50");
      if (!r.ok) throw new Error(String(r.status));
      const { items } = (await r.json()) as { items: Drink[] };
      if (this.running === 0) this.drinks = items;
    } catch {
      if (!this.drinks.length) setTimeout(() => void this.load(), 2000);
    }
  }

  change(id: number, by: number) {
    const d = this.drinks.find((x) => x.id === id);
    if (!d || this.count(d) + by < 0) return;
    this.said = "";
    const last = this.outbox.at(-1);
    if (BUNDLE === "same-drink" && last && last.id === id && last.tries === 0 && !this.onItsWay.has(last.key)) last.by += by;
    else this.outbox.push({ key: crypto.randomUUID(), id, by, tries: 0 });
    this.keep();
    this.soon(450);
  }

  private keep() {
    localStorage.setItem(SAVED, JSON.stringify(this.outbox));
  }
  private soon(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), ms);
  }
  private drop(e: Entry) {
    this.outbox = this.outbox.filter((x) => x.key !== e.key);
    this.keep();
  }

  /** Empty the outbox, oldest first. */
  async run() {
    if (RUNNERS === "one" && this.running > 0) return;
    this.running++;
    try {
      while (this.outbox.length && navigator.onLine) {
        const e = this.outbox[0]!;
        const d = this.drinks.find((x) => x.id === e.id);
        if (!d) {
          this.drop(e);
          continue;
        }
        const by = e.by;
        const target = d.onHand + by;
        this.onItsWay.add(e.key);
        if (LEAVES === "before-send") {
          this.drop(e);
          d.onHand = target;
        }
        const answer = await this.send(e, by, target);
        this.onItsWay.delete(e.key);
        if (answer === "later") {
          if (LEAVES === "before-send") {
            this.said = `${d.drink}: the last change did not arrive`;
            continue;
          }
          const mine = this.outbox.find((x) => x.key === e.key);
          if (mine) mine.tries++;
          this.keep();
          this.soon(PAUSE === "grows" ? Math.min(15000, 1000 * 2 ** e.tries) : 2000);
          return;
        }
        if (typeof answer === "number") d.onHand = LEAVES === "before-send" ? d.onHand : answer;
        else if (ON_REFUSED === "count-anyway") d.onHand = LEAVES === "before-send" ? d.onHand : target;
        else {
          if (LEAVES === "before-send") d.onHand -= by;
          this.said = `${d.drink} (${by > 0 ? "+" : ""}${by}): ${answer.no}`;
        }
        if (LEAVES === "after-answer") this.drop(e);
      }
    } finally {
      this.running--;
    }
  }

  private async send(e: Entry, by: number, target: number): Promise<number | "later" | { no: string }> {
    try {
      const r = await fetch(`/api/stock/${e.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", ...(ENTRY === "add-with-key" ? { "Idempotency-Key": e.key } : {}) },
        body: JSON.stringify(ENTRY === "set" ? { onHand: target } : { delta: by }),
      });
      if (r.status >= 500 || r.status === 429) return "later";
      const body = (await r.json().catch(() => ({}))) as Partial<Drink> & { message?: string; error?: string };
      if (!r.ok) return { no: body.message ?? body.error ?? "not accepted" };
      return body.onHand ?? target;
    } catch {
      return "later";
    }
  }
}
