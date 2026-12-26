// Members of a farm share fill next week's box within their credits (SolidJS store, tagged templates, fetch).
import html from "solid-js/html";
import { render } from "solid-js/web";
import { For, Show, onCleanup, onMount } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { rt, flag } from "../_shared/genclass";

type Crop = { id: number; crop: string; unit: string; credits: number; boxed: number; left: number };
type Delivery = { day: string; swap: boolean; note: string };
type Box = { crops: Crop[]; used: number; delivery: Delivery | null; said: string; hint: string; sending: number; opened: boolean };

const AMOUNT = flag("amount", "set") as "set" | "add";
const TRIES = Number(flag("tries", 1));
const ANSWER = flag("answer", "when-quiet") as "when-quiet" | "take" | "skip";
const LIMIT = flag("limit", "credits") as "credits" | "after";
const ON_REFUSED = flag("onRefused", "give-back") as "give-back" | "keep" | "quiet";
const CREDITS = 28;

const [box, setBox] = createStore<Box>({ crops: [], used: 0, delivery: null, said: "", hint: "", sending: 0, opened: false });
const watchers = new Set<() => void>();
const plain = (): Box => structuredClone(unwrap(box));
let copy = plain();
function changed() {
  copy = plain();
  watchers.forEach((w) => w());
}
/** A change made on this page. */
function change(recipe: (b: Box) => void) {
  setBox(
    produce((b: Box) => {
      recipe(b);
      b.used = b.crops.reduce((n, c) => n + c.boxed * c.credits, 0);
    }),
  );
  changed();
}
const server = rt.guard<Box>("box", {
  get: () => copy,
  set: (v) => {
    setBox(reconcile(structuredClone(v), { key: "id" }));
    changed();
  },
  subscribe: (fn) => {
    watchers.add(fn);
    return () => watchers.delete(fn);
  },
});
/** A change that comes from the farm's server. */
const receive = (recipe: (b: Box) => void) =>
  server.update((b) => {
    const next = structuredClone(b);
    recipe(next);
    next.used = next.crops.reduce((n, c) => n + c.boxed * c.credits, 0);
    return next;
  });

const pause = (ms: number) => new Promise((go) => setTimeout(go, ms));

async function patch<T>(path: string, body: unknown): Promise<T> {
  let trouble = "";
  for (let i = 0; i < TRIES; i++) {
    if (i) await pause(400 * i);
    try {
      const r = await fetch(`/api/${path}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      if (r.ok) return (await r.json()) as T;
      const b = (await r.json().catch(() => ({}))) as { error?: string; message?: string };
      if (r.status < 500) throw Object.assign(new Error(b.message ?? b.error ?? "not possible"), { final: true });
      trouble = "The farm's server is having a rest.";
    } catch (e) {
      if ((e as { final?: boolean }).final) throw e;
      trouble = "We could not reach the farm.";
    }
  }
  throw new Error(trouble);
}

/** Per crop: how many changes went out, and the last amount the farm told us. */
const lines = new Map<number, number>();
const agreed = new Map<number, number>();

async function put(crop: Crop, by: number) {
  const next = crop.boxed + by;
  if (next < 0 || by === 0) return;
  if (LIMIT === "credits" && by > 0 && box.used + by * crop.credits > CREDITS) return change((b) => void (b.hint = `Not enough credits left this week (${CREDITS - b.used}).`));
  const id = crop.id;
  change((b) => {
    b.crops.find((c) => c.id === id)!.boxed = next;
    b.said = b.hint = "";
    b.sending++;
  });
  const line = (lines.get(id) ?? 0) + 1;
  lines.set(id, line);
  if (!agreed.has(id)) agreed.set(id, next - by);
  try {
    const saved = await patch<Crop>(`crops/${id}`, AMOUNT === "add" ? { more: by } : { boxed: next });
    if (typeof saved.boxed === "number") agreed.set(id, saved.boxed);
    receive((b) => {
      b.sending--;
      const mine = b.crops.find((c) => c.id === id);
      if (!mine || ANSWER === "skip" || (ANSWER === "when-quiet" && lines.get(id) !== line)) return;
      if (typeof saved.boxed === "number") mine.boxed = saved.boxed;
      if (typeof saved.left === "number") mine.left = saved.left;
    });
  } catch (e) {
    receive((b) => {
      b.sending--;
      if (ON_REFUSED === "quiet") return;
      b.said = `${crop.crop}: ${(e as Error).message}`;
      const mine = b.crops.find((c) => c.id === id);
      if (ON_REFUSED === "keep" || !mine) return;
      if (AMOUNT === "add") mine.boxed = Math.max(0, mine.boxed - by);
      else if (lines.get(id) === line) mine.boxed = agreed.get(id) ?? mine.boxed;
    });
  }
}

async function arrange(part: Partial<Delivery>) {
  const was = { ...unwrap(box).delivery! };
  change((b) => {
    Object.assign(b.delivery!, part);
    b.said = "";
  });
  try {
    await patch<Delivery>("docs/delivery", part);
  } catch (e) {
    if (ON_REFUSED === "quiet") return;
    receive((b) => {
      b.said = `Delivery: ${(e as Error).message}`;
      if (ON_REFUSED === "keep") return;
      for (const k of Object.keys(part) as (keyof Delivery)[]) if (b.delivery![k] === part[k]) Object.assign(b.delivery!, { [k]: was[k] });
    });
  }
}

async function open() {
  const seen = [...lines.values()].reduce((a, b) => a + b, 0);
  try {
    const [crops, delivery] = await Promise.all([fetch("/api/crops?limit=40"), box.delivery ? null : fetch("/api/docs/delivery")]);
    if (!crops.ok || (delivery && !delivery.ok)) throw new Error("closed");
    const { data } = (await crops.json()) as { data: Crop[] };
    const how = delivery ? ((await delivery.json()) as Delivery) : null;
    for (const c of data) if (box.sending === 0) agreed.set(c.id, c.boxed);
    receive((b) => {
      const quiet = b.sending === 0 && seen === [...lines.values()].reduce((a, x) => a + x, 0);
      b.crops = quiet || !b.opened ? data : b.crops.map((c) => ({ ...c, left: data.find((d) => d.id === c.id)?.left ?? c.left }));
      if (how) b.delivery = how;
      b.opened = true;
    });
  } catch {
    if (!box.opened) change((b) => void (b.said = "The harvest list is not here yet."));
  }
}

function VegBox() {
  onMount(() => {
    void open();
    const t = setInterval(open, 12000);
    onCleanup(() => clearInterval(t));
  });
  return html`<main>
    <h1>Next week's box</h1>
    <p class="credits">${() => `${box.used} of ${CREDITS} credits used`}${() => (box.used > CREDITS ? " (over your share)" : "")}</p>
    <${Show} when=${() => box.hint}><p class="hint">${() => box.hint}</p><//>
    <output class="said">${() => box.said}</output>
    <${Show} when=${() => box.opened} fallback=${html`<p>Walking the rows…</p>`}>
      <ul>
        <${For} each=${() => box.crops}>${(c: Crop) => html`<li class="crop">
          <span>${() => c.crop}</span> <small>${() => `${c.credits} credits per ${c.unit}, ${c.left} left`}</small>
          <button class="less" aria-label="One less" disabled=${() => c.boxed === 0} onClick=${() => void put(c, -1)}>−</button>
          <strong>${() => c.boxed}</strong>
          <button class="more" aria-label="One more" disabled=${() => c.left === 0} onClick=${() => void put(c, 1)}>+</button>
          <${Show} when=${() => c.boxed > 1}><button class="none" onClick=${() => void put(c, -c.boxed)}>Take all out</button><//>
        </li>`}<//>
      </ul>
    <//>
    <${Show} when=${() => box.delivery}>
      <section>
        <label>Delivery day <select name="day" onChange=${(e: Event) => void arrange({ day: (e.currentTarget as HTMLSelectElement).value })}>
          <${For} each=${["Wednesday", "Thursday", "Friday"]}>${(d: string) => html`<option value=${d} selected=${() => box.delivery?.day === d}>${d}</option>`}<//>
        </select></label>
        <label><input type="checkbox" name="swap" checked=${() => !!box.delivery?.swap} onChange=${(e: Event) => void arrange({ swap: (e.currentTarget as HTMLInputElement).checked })} /> Swap what runs out</label>
        <p>${() => `Comes on ${box.delivery?.day}, ${box.delivery?.swap ? "with" : "without"} swaps`}</p>
      </section>
    <//>
  </main>`;
}

render(() => html`<${VegBox} />`, document.getElementById("app")!);
