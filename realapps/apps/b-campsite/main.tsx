// Booking desk of a small campsite: pick a pitch, a day and the nights, and cancel again (Preact, signals, fetch).
import { render } from "preact";
import { computed } from "@preact/signals";
import { useEffect } from "preact/hooks";
import { rt, flag } from "../_shared/genclass";
import { atomSignal } from "../_shared/preact-atom";

type Pitch = { id: string; name: string; kind: string; price: number; place: string };
type Booking = { id: number; slot: string; pitch: string; arrival: string; nights: number; guest: string; total: number };

const KEY = flag("key", "per-form") as "per-form" | "per-send" | "none";
const REPEATS = flag("repeats", "by-hand") as "by-hand" | "twice";
const BUTTON = flag("button", "disabled") as "disabled" | "one-at-a-time" | "open";
const AFTERWARDS = flag("afterwards", "read-again") as "read-again" | "add-answer";
const GONE = flag("gone", "is-fine") as "is-fine" | "is-trouble";
const DAYS = ["Fri 5 June", "Sat 6 June", "Mon 8 June", "Wed 10 June"];

const pitchesAtom = rt.atom<Pitch[]>("pitches", []);
const bookingsAtom = rt.atom<Booking[]>("bookings", []);
const formAtom = rt.atom("form", { pitch: "Badger", arrival: DAYS[0]!, nights: 2, guest: "Maud Vries" });
const deskAtom = rt.atom("desk", { sending: false, leaving: [] as number[], thanks: "", trouble: "", ready: false });

const pitches = atomSignal(pitchesAtom);
const bookings = atomSignal(bookingsAtom);
const form = atomSignal(formAtom);
const desk = atomSignal(deskAtom);
const chosen = computed(() => pitches.value.find((p) => p.name === form.value.pitch));
const price = computed(() => (chosen.value ? chosen.value.price * form.value.nights : 0));

const say = (part: Partial<ReturnType<typeof deskAtom.get>>) => deskAtom.update((d) => ({ ...d, ...part }));

class Answer extends Error {
  constructor(readonly status: number, text: string) {
    super(text);
  }
}

async function ask<T>(url: string, init: RequestInit = {}): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, init);
  } catch {
    throw new Answer(0, "We could not reach the reception.");
  }
  if (r.status === 204) return undefined as T;
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Answer(r.status, r.status < 500 && r.status !== 429 ? body.message ?? body.error ?? "Not possible." : "The reception is very busy.");
  return body as T;
}

/** Changes whenever the visitor changes the form, so the same form sent again is recognised by the reception. */
let formKey = crypto.randomUUID();

function fill(part: Partial<ReturnType<typeof formAtom.get>>) {
  formKey = crypto.randomUUID();
  formAtom.update((f) => ({ ...f, ...part }));
  if (deskAtom.get().trouble || deskAtom.get().thanks) say({ trouble: "", thanks: "" });
}

async function postBooking(booking: Omit<Booking, "id">): Promise<Booking> {
  const tries = REPEATS === "twice" ? 3 : 1;
  const formsKey = formKey;
  for (let n = 1; ; n++) {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (KEY !== "none") headers["Idempotency-Key"] = KEY === "per-form" ? formsKey : crypto.randomUUID();
    try {
      return await ask<Booking>("/api/bookings", { method: "POST", headers, body: JSON.stringify(booking) });
    } catch (e) {
      const { status } = e as Answer;
      if (n >= tries || (status > 0 && status < 500 && status !== 429)) throw e;
      await new Promise((r) => setTimeout(r, 600 * n));
    }
  }
}

let sending = false;

async function book(e: Event) {
  e.preventDefault();
  if (BUTTON === "one-at-a-time" && sending) return;
  const f = formAtom.get();
  if (!f.guest.trim() || !chosen.value) return say({ trouble: "Please fill in who is coming and pick a pitch." });
  const booking = { slot: `${f.pitch}/${f.arrival}`, pitch: f.pitch, arrival: f.arrival, nights: f.nights, guest: f.guest.trim(), total: price.value };
  sending = true;
  say({ sending: true, trouble: "", thanks: "" });
  try {
    const saved = await postBooking(booking);
    formKey = crypto.randomUUID();
    const add = () => bookingsAtom.update((bs) => (bs.some((b) => b.id === saved.id) ? bs : [...bs, { ...booking, ...saved }]));
    if (AFTERWARDS === "add-answer") add();
    else await readBookings().catch(add);
    say({ sending: false, thanks: `See you on ${booking.arrival} at ${booking.pitch}, ${booking.guest}.` });
  } catch (err) {
    say({ sending: false, trouble: `${(err as Answer).message} Your booking was not confirmed.` });
  } finally {
    sending = false;
  }
}

async function cancel(b: Booking) {
  if (deskAtom.get().leaving.includes(b.id)) return;
  deskAtom.update((d) => ({ ...d, leaving: [...d.leaving, b.id], trouble: "", thanks: "" }));
  let trouble = "";
  try {
    await ask(`/api/bookings/${b.id}`, { method: "DELETE" });
  } catch (e) {
    if (!(GONE === "is-fine" && (e as Answer).status === 404)) trouble = `${b.pitch} on ${b.arrival} is still booked. ${(e as Answer).message}`;
  }
  if (!trouble) bookingsAtom.update((bs) => bs.filter((x) => x.id !== b.id));
  deskAtom.update((d) => ({ ...d, leaving: d.leaving.filter((x) => x !== b.id), trouble: trouble || d.trouble }));
}

let latestRead = 0;
async function readBookings() {
  const mine = ++latestRead;
  const page = await ask<{ items: Booking[] }>("/api/bookings?limit=60");
  if (mine === latestRead) bookingsAtom.set(page.items ?? []);
}

async function start() {
  try {
    const [ps] = await Promise.all([ask<Pitch[]>("/api/pitches"), readBookings()]);
    pitchesAtom.set(ps);
    say({ ready: true, trouble: "" });
  } catch (e) {
    say({ trouble: (e as Answer).message });
    setTimeout(start, 2500);
  }
}

function Pitches() {
  return (
    <div class="ground">
      {pitches.value.map((p) => (
        <div key={p.id} class={`pitch card ${p.name === form.value.pitch ? "chosen" : ""}`}>
          <b>{p.name}</b> {p.kind}, {p.place}, €{p.price} a night{" "}
          <button type="button" class="pick" onClick={() => fill({ pitch: p.name })}>
            {p.name === form.value.pitch ? "Chosen" : "Choose"}
          </button>
        </div>
      ))}
    </div>
  );
}

function BookingForm() {
  const f = form.value;
  const busy = desk.value.sending;
  return (
    <form onSubmit={book}>
      <label>
        Arriving{" "}
        <select name="arrival" value={f.arrival} onChange={(e) => fill({ arrival: e.currentTarget.value })}>
          {DAYS.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
      </label>
      <span>
        <button type="button" class="night" disabled={f.nights <= 1} onClick={() => fill({ nights: f.nights - 1 })}>
          fewer
        </button>{" "}
        {f.nights} nights{" "}
        <button type="button" class="night" disabled={f.nights >= 14} onClick={() => fill({ nights: f.nights + 1 })}>
          more
        </button>
      </span>
      <input name="guest" placeholder="Name of the guest" value={f.guest} onInput={(e) => fill({ guest: e.currentTarget.value })} />
      <p class="price">
        {f.pitch} from {f.arrival}: €{price.value}
      </p>
      <button class="book" disabled={BUTTON === "disabled" && busy}>
        {busy ? "One moment…" : "Book this pitch"}
      </button>
    </form>
  );
}

function Desk() {
  useEffect(() => void start(), []);
  const d = desk.value;
  return (
    <main>
      <h1>Riverbend campsite</h1>
      {d.trouble && <p role="alert">{d.trouble}</p>}
      {d.thanks && <p class="thanks">{d.thanks}</p>}
      {d.ready ? <Pitches /> : <p>Raking the paths…</p>}
      {d.ready && <BookingForm />}
      <h2>Your bookings ({bookings.value.length})</h2>
      <ul>
        {bookings.value.map((b) => (
          <li key={b.id} class="booking">
            {b.pitch}, {b.arrival}, {b.nights} nights, {b.guest}, €{b.total}{" "}
            <button class="cancel" disabled={d.leaving.includes(b.id)} onClick={() => void cancel(b)}>
              {d.leaving.includes(b.id) ? "Cancelling…" : "Cancel"}
            </button>
          </li>
        ))}
      </ul>
    </main>
  );
}

render(<Desk />, document.getElementById("app")!);
