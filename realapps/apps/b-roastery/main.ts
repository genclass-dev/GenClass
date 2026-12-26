// Order counter of a coffee roastery for the cafés it supplies (Vue 3 composition API, axios over XHR).
import { computed, createApp, defineComponent, onMounted, onUnmounted } from "vue";
import axios, { isAxiosError, type InternalAxiosRequestConfig } from "axios";
import { rt, flag } from "../_shared/genclass";
import { useAtom } from "../_shared/vue-atom";

type Bean = { id: number; roast: string; origin: string; perKilo: number; notes: string };
type Order = { id: number; client_id?: string; cafe: string; roast: string; kilos: number; grind: string; total: number; stage: string };
type Draft = { cafe: string; roast: string; kilos: string; grind: string };

const RESEND = flag("resend", "reads") as "reads" | "all";
const SAME_ORDER = flag("sameOrder", "client-id") as "client-id" | "header" | "none";
const LIST = flag("list", "read-after") as "read-after" | "put-on-top";
const PRESS = flag("press", "disable") as "disable" | "none";
const TIMEOUT = Number(flag("timeout", 15000));
const KEEP_FORM = Boolean(flag("keepForm", true));

const beans = rt.atom<Bean[]>("beans", []);
const orders = rt.atom<Order[]>("orders", []);
const counter = rt.atom("counter", { form: { cafe: "Canal Street", roast: "Night shift blend", kilos: "6", grind: "whole" } as Draft, sending: 0, retrying: false, message: "", error: "" });
const set = (part: Partial<ReturnType<typeof counter.get>>) => counter.update((c) => ({ ...c, ...part }));

// ------------------------------------------------------------------------------------------------- http
const http = axios.create({ baseURL: "/api", timeout: TIMEOUT });
type Tried = InternalAxiosRequestConfig & { tries?: number };

http.interceptors.response.use(undefined, async (err: unknown) => {
  if (!isAxiosError(err) || !err.config) throw err;
  const cfg = err.config as Tried;
  const passing = !err.response || err.response.status >= 500 || err.response.status === 429;
  const allowed = RESEND === "all" || cfg.method === "get";
  cfg.tries = (cfg.tries ?? 0) + 1;
  if (!passing || !allowed || cfg.tries > 2) throw err;
  if (cfg.method !== "get") set({ retrying: true });
  const wait = Number(err.response?.headers["retry-after"] ?? 0) * 1000 || 500 * 2 ** cfg.tries;
  await new Promise((r) => setTimeout(r, wait));
  return http.request(cfg);
});

function explain(err: unknown): string {
  if (!isAxiosError(err)) return "Something went wrong at the counter.";
  if (err.code === "ECONNABORTED") return "The roastery takes too long to answer.";
  if (!err.response) return "No connection to the roastery.";
  if (err.response.status >= 500) return "The roastery's computer is down.";
  return err.response.data?.message ?? err.response.data?.error ?? "The roastery said no.";
}

// ----------------------------------------------------------------------------------------------- orders
let reads = 0;
async function readOrders() {
  const read = ++reads;
  try {
    const { data } = await http.get<{ items: Order[] }>("/orders", { params: { sort: "-createdAt", limit: 12 } });
    if (read === reads && Array.isArray(data.items)) orders.set(data.items);
  } catch (err) {
    if (!orders.get().length) set({ error: explain(err) });
  }
}

/** The order that is going out and its name; the same order sent once more keeps the name. */
let attempt = { what: "", name: "" };

async function place(draft: Draft) {
  if (PRESS === "disable" && counter.get().sending > 0) return;
  const kilos = Number(draft.kilos);
  const bean = beans.get().find((b) => b.roast === draft.roast);
  if (!bean || !(kilos > 0)) return set({ error: "How many kilos should we roast?" });
  const order = { cafe: draft.cafe, roast: draft.roast, kilos, grind: draft.grind, total: Math.round(kilos * bean.perKilo * 100) / 100, stage: "received" };
  const what = JSON.stringify(order);
  if (attempt.what !== what) attempt = { what, name: crypto.randomUUID() };
  const { name } = attempt;
  set({ sending: counter.get().sending + 1, error: "", message: "" });
  let sent: Order | null = null;
  try {
    const { data } = await http.post<Order>("/orders", SAME_ORDER === "client-id" ? { ...order, client_id: name } : order, SAME_ORDER === "header" ? { headers: { "Idempotency-Key": name } } : undefined);
    sent = data;
  } catch (err) {
    const known = isAxiosError(err) && err.response?.status === 409 && SAME_ORDER === "client-id" && err.response.data?.errors?.client_id;
    if (!known) {
      counter.update((c) => ({ ...c, sending: c.sending - 1, retrying: false, error: explain(err) }));
      return;
    }
  }
  if (attempt.name === name) attempt = { what: "", name: "" };
  counter.update((c) => ({ ...c, sending: c.sending - 1, retrying: false, message: `${order.kilos} kg ${order.roast} for ${order.cafe} is on the list.`, form: KEEP_FORM ? c.form : { ...c.form, kilos: "" } }));
  if (LIST === "put-on-top" && sent) orders.update((os) => [sent!, ...os.filter((o) => o.id !== sent!.id)].slice(0, 12));
  else await readOrders();
}

async function withdraw(o: Order) {
  set({ error: "", message: "" });
  try {
    await http.delete(`/orders/${o.id}`);
  } catch (err) {
    if (!(isAxiosError(err) && err.response?.status === 404)) return set({ error: `${o.kilos} kg ${o.roast}: ${explain(err)}` });
  }
  orders.update((os) => os.filter((x) => x.id !== o.id));
}

const OrderForm = defineComponent({
  props: { beans: { type: Array as () => Bean[], required: true } },
  setup(props) {
    const state = useAtom(counter);
    const form = computed(() => state.value.form);
    const fill = (part: Partial<Draft>) => set({ form: { ...counter.get().form, ...part }, message: "", error: "" });
    const total = computed(() => (Number(form.value.kilos) || 0) * (props.beans.find((b) => b.roast === form.value.roast)?.perKilo ?? 0));
    const locked = computed(() => PRESS === "disable" && state.value.sending > 0);
    return { state, form, fill, total, locked, submit: () => void place(counter.get().form) };
  },
  template: `
    <form @submit.prevent="submit">
      <select name="cafe" :value="form.cafe" @change="fill({ cafe: $event.target.value })">
        <option>Canal Street</option><option>Tram Depot</option><option>Library Yard</option>
      </select>
      <div v-for="b in beans" :key="b.id" class="roast item">
        <strong>{{ b.roast }}</strong> {{ b.origin }}, {{ b.notes }}, €{{ b.perKilo.toFixed(2) }}/kg
        <button type="button" @click="fill({ roast: b.roast })">{{ form.roast === b.roast ? "Selected" : "Select" }}</button>
      </div>
      <label>Kilos <input name="kilos" inputmode="numeric" :value="form.kilos" @input="fill({ kilos: $event.target.value })" /></label>
      <label>Grind <select name="grind" :value="form.grind" @change="fill({ grind: $event.target.value })"><option>whole</option><option>filter</option><option>espresso</option></select></label>
      <p>{{ form.kilos || 0 }} kg {{ form.roast }}, {{ form.grind }}, for {{ form.cafe }}: €{{ total.toFixed(2) }}</p>
      <button class="order" :disabled="locked">{{ state.sending ? (state.retrying ? "Trying again…" : "Sending…") : "Order" }}</button>
    </form>`,
});

const App = defineComponent({
  components: { OrderForm },
  setup() {
    const state = useAtom(counter);
    let timer: ReturnType<typeof setInterval>;
    let later: ReturnType<typeof setTimeout>;
    const readBeans = async () => {
      try {
        beans.set((await http.get<Bean[]>("/beans")).data);
        if (state.value.error && !state.value.sending) set({ error: "" });
      } catch (err) {
        set({ error: explain(err) });
      }
      if (!beans.get().length) later = setTimeout(readBeans, 4000);
    };
    onMounted(() => {
      void readOrders();
      void readBeans();
      timer = setInterval(readOrders, 8000);
    });
    onUnmounted(() => {
      clearInterval(timer);
      clearTimeout(later);
    });
    const again = (o: Order) => void place({ cafe: o.cafe, roast: o.roast, kilos: String(o.kilos), grind: o.grind });
    return { state, beans: useAtom(beans), orders: useAtom(orders), again, withdraw };
  },
  template: `
    <div class="counter">
      <h1>Roastery counter</h1>
      <div v-if="state.error" class="notice error">{{ state.error }}</div>
      <div v-else-if="state.message" class="notice">{{ state.message }}</div>
      <OrderForm v-if="beans.length" :beans="beans" />
      <div v-else class="spinner">Heating the drum</div>
      <h2>Latest orders</h2>
      <table><tbody>
        <tr v-for="o in orders" :key="o.id" class="sent">
          <td>{{ o.cafe }}</td><td>{{ o.kilos }} kg {{ o.roast }} ({{ o.grind }})</td><td>€{{ Number(o.total).toFixed(2) }}</td><td>{{ o.stage }}</td>
          <td><button class="again" :disabled="!beans.length" @click="again(o)">Order again</button> <button v-if="o.stage === 'received'" class="withdraw" @click="withdraw(o)">Withdraw</button></td>
        </tr>
      </tbody></table>
    </div>`,
});

createApp(App).mount("#app");
