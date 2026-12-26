// Planner for a guided harbour walk: put the stops in order, leave some out, set how long each one takes
// (Vue 3 templates, a Pinia setup store, axios).
import { computed, createApp, defineComponent, ref } from "vue";
import { createPinia, defineStore, setActivePinia } from "pinia";
import axios, { type AxiosError } from "axios";
import { rt, flag } from "../_shared/genclass";

type Stop = { id: number; title: string; minutes: number; hint: string };
type Walk = { order: number[]; guide: string };

const SEND = flag("send", "newest") as "newest" | "chain" | "each";
const ANSWER = flag("answer", "skip-older") as "skip-older" | "apply";
const MINUTES = flag("minutes", "debounce") as "debounce" | "each";
const ON_REFUSED = flag("onRefused", "reload") as "reload" | "leave" | "call-it-saved";

const http = axios.create({ baseURL: "/api", timeout: 9000 });
const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

function reason(e: unknown, fallback: string): string {
  const res = (e as AxiosError<{ error?: string; message?: string }>).response;
  return res && res.status < 500 ? res.data?.message ?? res.data?.error ?? fallback : fallback;
}

setActivePinia(createPinia());

const useItinerary = defineStore("itinerary", () => {
  const stops = ref<Stop[]>([]);
  const order = ref<number[]>([]);
  const guide = ref("");
  const grabbed = ref(0);
  const saving = ref(0);
  const saved = ref(true);
  const problem = ref("");
  const walk = computed(() => order.value.map((id) => stops.value.find((s) => s.id === id)).filter((s): s is Stop => !!s));
  const leftOut = computed(() => stops.value.filter((s) => !order.value.includes(s.id)));
  const ready = computed(() => guide.value !== "" && stops.value.length > 0);
  const total = computed(() => walk.value.reduce((n, s) => n + s.minutes, 0));
  return { stops, order, guide, grabbed, saving, saved, problem, walk, leftOut, ready, total };
});
const store = useItinerary();

// what comes back from the server is written through this handle
type State = Pick<typeof store, "stops" | "order" | "guide" | "grabbed" | "saving" | "saved" | "problem">;
const FIELDS = ["stops", "order", "guide", "grabbed", "saving", "saved", "problem"] as const;
const read = () => JSON.parse(JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, store[f]])))) as State;
let snap = read();
store.$subscribe(() => (snap = read()), { flush: "sync" });
const itinerary = rt.guard<State>("itinerary", {
  get: () => snap,
  set: (v) => store.$patch(JSON.parse(JSON.stringify(v))),
  subscribe: (fn) => store.$subscribe(() => fn(), { flush: "sync" }),
});

// ------------------------------------------------------------------------------------------------ order
let edits = 0;
let running = false;
let tail: Promise<unknown> = Promise.resolve();

async function putOrder() {
  const order = [...store.order];
  const edit = edits;
  store.saving++;
  try {
    const { data } = await http.put<Walk>("/docs/harbour-walk", { order, guide: store.guide });
    itinerary.update((s) => {
      const newest = edit === edits;
      const next = { ...s, saving: s.saving - 1, saved: newest || s.saved };
      return Array.isArray(data?.order) && (ANSWER === "apply" || newest) ? { ...next, order: data.order } : next;
    });
  } catch (e) {
    if (ON_REFUSED === "call-it-saved") {
      itinerary.update((s) => ({ ...s, saving: s.saving - 1, saved: true }));
      return;
    }
    const text = reason(e, "The new order was not saved.");
    itinerary.update((s) => ({ ...s, saving: s.saving - 1, saved: false, problem: text }));
    if (ON_REFUSED === "reload" && edit === edits) await loadWalk();
  }
}

async function saveOrder() {
  edits++;
  store.saved = false;
  store.problem = "";
  if (SEND === "each") return putOrder();
  if (SEND === "chain") return (tail = tail.then(putOrder));
  if (running) return;
  running = true;
  let sent: number;
  do {
    sent = edits;
    await putOrder();
  } while (sent !== edits);
  running = false;
}

async function loadWalk() {
  const at = edits;
  try {
    const { data } = await http.get<Walk>("/docs/harbour-walk");
    if (at !== edits || !Array.isArray(data.order)) return;
    itinerary.update((s) => ({ ...s, order: data.order, guide: data.guide, saved: true }));
  } catch {
    if (!store.guide) itinerary.update((s) => ({ ...s, problem: "The walk could not be loaded." }));
    if (at === edits) setTimeout(() => void loadWalk(), 3000);
  }
}

async function loadStops() {
  try {
    const { data } = await http.get<Stop[]>("/stops", { params: { limit: 50 } });
    itinerary.update((s) => ({ ...s, stops: data.map((d) => (timers.has(d.id) ? s.stops.find((x) => x.id === d.id) ?? d : d)) }));
  } catch {
    if (!store.stops.length) itinerary.update((s) => ({ ...s, problem: "The stops could not be loaded." }));
  }
  if (!store.stops.length) setTimeout(() => void loadStops(), 3000);
}

function place(before: number) {
  const id = store.grabbed;
  store.grabbed = 0;
  if (!id || id === before) return;
  const rest = store.order.filter((x) => x !== id);
  const at = before ? rest.indexOf(before) : rest.length;
  const next = [...rest.slice(0, at), id, ...rest.slice(at)];
  if (same(next, store.order)) return;
  store.order = next;
  void saveOrder();
}

function leaveOut(id: number) {
  store.grabbed = 0;
  store.order = store.order.filter((x) => x !== id);
  void saveOrder();
}

function putBack(id: number) {
  store.order = [...store.order, id];
  void saveOrder();
}

// ---------------------------------------------------------------------------------------------- minutes
const timers = new Map<number, { timer?: ReturnType<typeof setTimeout>; was: number }>();

async function sendMinutes(id: number) {
  const entry = timers.get(id);
  const stop = store.stops.find((s) => s.id === id);
  if (!entry || !stop) return;
  const minutes = stop.minutes;
  try {
    await http.patch(`/stops/${id}`, { minutes });
  } catch (e) {
    if (ON_REFUSED !== "call-it-saved") {
      itinerary.update((s) => ({
        ...s,
        problem: reason(e, `“${stop.title}” kept its old time.`),
        stops: ON_REFUSED === "reload" ? s.stops.map((x) => (x.id === id && x.minutes === minutes ? { ...x, minutes: entry.was } : x)) : s.stops,
      }));
    }
  } finally {
    if (timers.get(id) === entry) timers.delete(id);
  }
}

function adjust(stop: Stop, by: number) {
  const entry = { was: timers.get(stop.id)?.was ?? stop.minutes, timer: undefined as ReturnType<typeof setTimeout> | undefined };
  clearTimeout(timers.get(stop.id)?.timer);
  timers.set(stop.id, entry);
  store.problem = "";
  stop.minutes = Math.max(1, stop.minutes + by);
  if (MINUTES === "debounce") entry.timer = setTimeout(() => void sendMinutes(stop.id), 600);
  else void sendMinutes(stop.id);
}

const App = defineComponent({
  setup: () => ({ s: store, place, leaveOut, putBack, adjust }),
  template: `
    <main class="planner">
      <h1>Harbour walk with {{ s.guide || "…" }}</h1>
      <p v-if="!s.ready">Unfolding the map…</p>
      <p v-else class="sum">{{ s.walk.length }} stops · {{ s.total }} min
        <em v-if="s.saving">saving the order…</em><em v-else-if="s.saved">order saved</em><em v-else>order not saved</em></p>
      <p v-if="s.problem" role="alert">{{ s.problem }}</p>
      <ol v-if="s.ready">
        <li v-for="stop in s.walk" :key="stop.id" class="stop" :class="{ grabbed: s.grabbed === stop.id }">
          <button v-if="s.grabbed && s.grabbed !== stop.id" class="place" @click="place(stop.id)">Place before {{ stop.title }}</button>
          <button class="handle" :aria-pressed="s.grabbed === stop.id" @click="s.grabbed = s.grabbed === stop.id ? 0 : stop.id">Move</button>
          <strong>{{ stop.title }}</strong> <small>{{ stop.hint }}</small>
          <button class="shorter" aria-label="Shorter" @click="adjust(stop, -1)">−</button> {{ stop.minutes }} min
          <button class="longer" aria-label="Longer" @click="adjust(stop, 1)">+</button>
          <button class="leave-out" @click="leaveOut(stop.id)">Leave out</button>
        </li>
      </ol>
      <button v-if="s.grabbed" class="place" @click="place(0)">Place at the end</button>
      <section v-if="s.ready && s.leftOut.length" class="left-out">
        <h2>Not on this walk</h2>
        <ul><li v-for="stop in s.leftOut" :key="stop.id">{{ stop.title }} <button class="put-back" @click="putBack(stop.id)">Put back</button></li></ul>
      </section>
    </main>`,
});

createApp(App).mount("#app");
void loadStops();
void loadWalk();
setInterval(() => void loadStops(), 15000);
