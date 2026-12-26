// Visitor berths: choose the arrival day and the length of the boat, see which berths fit, book one.
import { flag } from "../_shared/genclass";

interface Berth {
  id: number;
  code: string;
  pier: string;
  maxLength: number;
  power: boolean;
  night: number;
}
interface Tide {
  id: string;
  high: string;
  metres: number;
  wind: string;
}
interface Selection {
  arrival: string;
  length: number;
  pier: string;
}

const LATEST = flag("latest", "selection") as "selection" | "abort" | "queue" | "overwrite";
const PAIR = flag("pair", "together") as "together" | "separate";
const SETTLE = Number(flag("settle", 0));
const BOOK = flag("book", "key") as "key" | "disable" | "bare";
const DAYS = Array.from({ length: 10 }, (_, i) => `08-${10 + i}`);

const esc = (s: unknown) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const euro = (n: number) => `€${n.toFixed(2)}`;
const $ = <T extends Element>(sel: string) => document.querySelector<T>(sel)!;

$("#app").innerHTML = `
  <h1>Visitor berths</h1>
  <div class="days">${DAYS.map((d) => `<button type="button" data-day="${d}">${Number(d.slice(3))} Aug</button>`).join("")}</div>
  <p class="length">Boat length <button type="button" data-by="-1">−</button> <output></output> <button type="button" data-by="1">+</button></p>
  <label>Pier <select name="pier"><option value="">Any</option><option>East pier</option><option>West pier</option><option>Inner basin</option></select></label>
  <label>Nights <select name="nights"><option>1</option><option>2</option><option>3</option><option>7</option></select></label>
  <p class="tide"></p>
  <p class="state" aria-live="polite"></p>
  <table class="berths"><thead><tr><th>Berth</th><th>Pier</th><th>Up to</th><th>Stay</th><th></th></tr></thead><tbody></tbody></table>`;

const selection: Selection = { arrival: DAYS[0]!, length: 11, pier: "" };
let nights = 1;
let berths: Berth[] = [];
const booked = new Map<number, "asking" | "yours" | "failed">();
const keys = new Map<number, string>();

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal, headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

function drawSelection() {
  $(".length output").textContent = `${selection.length} m`;
  for (const b of document.querySelectorAll<HTMLButtonElement>(".days button")) b.setAttribute("aria-pressed", String(b.dataset.day === selection.arrival));
}
function drawTide(t: Tide) {
  $(".tide").textContent = `${Number(t.id.slice(3))} Aug: high water ${t.high}, ${t.metres.toFixed(1)} m, wind ${t.wind}`;
}
function drawBerths() {
  const word = { asking: "Asking…", yours: "Yours", failed: "Try again" };
  $("table.berths tbody").innerHTML = berths
    .map((b) => {
      const s = booked.get(b.id);
      const action = s === "yours" ? "<em>Yours</em>" : `<button type="button" class="book" data-id="${b.id}" ${s === "asking" && BOOK !== "bare" ? "disabled" : ""}>${s ? word[s] : "Book"}</button>`;
      return `<tr><td>${esc(b.code)}</td><td>${esc(b.pier)}</td><td>${b.maxLength} m${b.power ? ", power" : ""}</td><td>${euro(b.night * nights)}</td><td>${action}</td></tr>`;
    })
    .join("");
}
function say(text: string, problem = false) {
  const el = $(".state");
  el.textContent = text;
  if (problem) el.setAttribute("role", "alert");
  else el.removeAttribute("role");
}

let controller: AbortController | null = null;
let queue: Promise<unknown> = Promise.resolve();

async function lookUp(want: Selection) {
  const signal = LATEST === "abort" ? controller?.signal : undefined;
  const outdated = () => LATEST !== "overwrite" && (want.arrival !== selection.arrival || want.length !== selection.length || want.pier !== selection.pier);
  if (outdated()) return;
  const query = new URLSearchParams({ maxLength__gte: String(want.length), sort: "night", limit: "8" });
  if (want.pier) query.set("pier", want.pier);
  const berthsAnswer = getJson<{ items: Berth[]; total: number }>(`/api/berths?${query}`, signal);
  const tideAnswer = getJson<Tide>(`/api/tides/${want.arrival}`, signal);
  if (PAIR === "separate") tideAnswer.then((t) => outdated() || drawTide(t), () => outdated() || ($(".tide").textContent = ""));
  try {
    const [found, tide] = PAIR === "together" ? await Promise.all([berthsAnswer, tideAnswer]) : [await berthsAnswer, null];
    if (outdated()) return;
    berths = found.items;
    drawBerths();
    if (tide) drawTide(tide);
    say(found.total ? `${found.total} berths for ${want.length} m` : `Nothing for ${want.length} m on that pier`);
  } catch (e) {
    if ((e as Error).name === "AbortError" || outdated()) return;
    say("The harbour office cannot be reached. Pick again to retry.", true);
  }
}

let settling: ReturnType<typeof setTimeout> | undefined;
function changed(part: Partial<Selection>) {
  Object.assign(selection, part);
  drawSelection();
  say("Looking for berths…");
  clearTimeout(settling);
  const start = () => {
    controller?.abort();
    controller = new AbortController();
    const want = { ...selection };
    if (LATEST === "queue") queue = queue.then(() => lookUp(want));
    else void lookUp(want);
  };
  if (SETTLE > 0) settling = setTimeout(start, SETTLE);
  else start();
}

async function book(id: number) {
  booked.set(id, "asking");
  drawBerths();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (BOOK === "key") {
    if (!keys.has(id)) keys.set(id, crypto.randomUUID());
    headers["idempotency-key"] = keys.get(id)!;
  }
  try {
    const res = await fetch("/api/bookings", { method: "POST", headers, body: JSON.stringify({ berth: id, nights, arrival: selection.arrival }) });
    booked.set(id, res.ok ? "yours" : "failed");
  } catch {
    booked.set(id, "failed");
  }
  drawBerths();
}

document.addEventListener("click", (e) => {
  const button = (e.target as Element).closest("button");
  if (!button) return;
  if (button.dataset.day) changed({ arrival: button.dataset.day });
  else if (button.dataset.by) changed({ length: Math.max(6, Math.min(18, selection.length + Number(button.dataset.by))) });
  else if (button.dataset.id) void book(Number(button.dataset.id));
});
$<HTMLSelectElement>("select[name=pier]").addEventListener("change", (e) => changed({ pier: (e.target as HTMLSelectElement).value }));
$<HTMLSelectElement>("select[name=nights]").addEventListener("change", (e) => {
  nights = Number((e.target as HTMLSelectElement).value);
  drawBerths();
});

changed({});
