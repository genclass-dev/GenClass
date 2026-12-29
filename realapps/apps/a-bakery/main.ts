// Pickup orders of a bakery: the shop, the oven and the counter look at the same list, changes arrive as patches.
import { computed, createApp, defineComponent, onMounted, onUnmounted, reactive, ref } from "vue";
import { flag } from "../_shared/genclass";

type Stage = "new" | "oven" | "packed";
interface Order {
  id: number;
  name: string;
  goods: string;
  due: string;
  stage: Stage;
  paid: boolean;
}
type Change = { type: "created" | "updated"; id: number; item: Partial<Order> } | { type: "deleted"; id: number; item: null };
interface Envelope {
  seq: number;
  payload: Change;
}

const GAP = flag("gap", "refetch") as "refetch" | "ignore";
const REJOIN = flag("rejoin", "refetch") as "refetch" | "carryOn";
const WHILE_FETCHING = flag("whileFetching", "replay") as "replay" | "drop";
const REFUSED = flag("refused", "putBack") as "putBack" | "leave";
const REPEATED = flag("repeated", "keepOurs") as "keepOurs" | "overwrite";
const ARRIVALS = flag("arrivals", "distinct") as "distinct" | "perMessage";
const NEXT: Record<Stage, Stage | null> = { new: "oven", oven: "packed", packed: null };
const DOES: Record<Stage, string> = { new: "Into the oven", oven: "Pack it", packed: "" };

function useOrders() {
  const orders = reactive(new Map<number, Order>());
  const arrivals = ref(0);
  const online = ref(false);
  const problem = ref("");
  const met = new Set<number>();
  let loaded = false;
  let lastSeq = 0;
  let run = 0;
  let fetching = false;
  let missed: Envelope[] = [];
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opened = 0;

  /** An order we see; one that is new to us came in after the page was opened. */
  function meet(id: number, cameIn: boolean) {
    if (cameIn && ARRIVALS === "distinct" && !met.has(id)) arrivals.value++;
    met.add(id);
  }

  function apply({ payload: c }: Envelope) {
    if (c.type === "deleted") return void orders.delete(c.id);
    if (c.type === "created") {
      if (ARRIVALS === "perMessage") arrivals.value++;
      meet(c.id, true);
      if (REPEATED === "overwrite" || !orders.has(c.id)) orders.set(c.id, c.item as Order);
      return;
    }
    const known = orders.get(c.id);
    if (known) Object.assign(known, c.item);
    else void refetch();
  }

  async function refetch(): Promise<void> {
    const mine = ++run;
    fetching = true;
    missed = [];
    try {
      const res = await fetch("/api/pickups?sort=due");
      if (!res.ok) throw new Error(String(res.status));
      const list = (await res.json()) as Order[];
      if (mine !== run) return;
      fetching = false;
      orders.clear();
      for (const o of list) {
        meet(o.id, loaded);
        orders.set(o.id, o);
      }
      loaded = true;
      problem.value = "";
      if (WHILE_FETCHING === "replay") missed.forEach((e) => (e.payload.type !== "updated" || orders.has(e.payload.id)) && apply(e));
    } catch {
      if (mine !== run) return;
      problem.value = "The list could not be loaded, trying again.";
      setTimeout(() => mine === run && refetch(), 2500);
    }
  }

  function receive(e: Envelope) {
    if (GAP === "refetch") {
      if (e.seq <= lastSeq) return;
      const hole = lastSeq > 0 && e.seq > lastSeq + 1;
      lastSeq = e.seq;
      if (hole) return void refetch();
    }
    if (fetching) missed.push(e);
    else apply(e);
  }

  function connect() {
    socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/orders`);
    socket.onopen = () => {
      online.value = true;
      if (opened++ > 0 && REJOIN === "refetch") {
        lastSeq = 0;
        void refetch();
      }
    };
    socket.onmessage = (m) => receive(JSON.parse(m.data) as Envelope);
    socket.onclose = () => {
      online.value = false;
      timer = setTimeout(connect, 1200);
    };
  }

  async function change(order: Order, patch: Partial<Order>) {
    problem.value = "";
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, order[k as keyof Order]]));
    Object.assign(order, patch);
    try {
      const res = await fetch(`/api/pickups/${order.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      if (res.status === 404) orders.delete(order.id);
      else if (!res.ok) throw new Error(String(res.status));
    } catch {
      if (REFUSED === "putBack") Object.assign(order, before);
      problem.value = `${order.name}'s order was not changed.`;
    }
  }

  onMounted(() => {
    connect();
    void refetch();
  });
  onUnmounted(() => {
    clearTimeout(timer);
    if (socket) socket.onclose = null;
    socket?.close();
  });
  return { orders, arrivals, online, problem, change };
}

const App = defineComponent({
  setup() {
    const { orders, arrivals, online, problem, change } = useOrders();
    const stage = ref<Stage | "">("");
    const sorted = computed(() => [...orders.values()].sort((a, b) => a.due.padStart(5, "0").localeCompare(b.due.padStart(5, "0")) || a.id - b.id));
    const shown = computed(() => sorted.value.filter((o) => !stage.value || o.stage === stage.value));
    const counts = computed(() => {
      const n = { new: 0, oven: 0, packed: 0 };
      for (const o of orders.values()) n[o.stage]++;
      return n;
    });
    const advance = (o: Order) => NEXT[o.stage] && change(o, { stage: NEXT[o.stage]! });
    return { arrivals, online, problem, stage, shown, counts, advance, change, DOES };
  },
  template: `
    <header>
      <h1>Pickup orders</h1>
      <p class="live">{{ online ? "Up to date" : "Reconnecting…" }}<template v-if="arrivals"> · {{ arrivals }} came in since you opened this</template></p>
      <nav class="stages">
        <button @click="stage = ''" :aria-pressed="stage === ''">All</button>
        <button v-for="(n, s) in counts" :key="s" @click="stage = s" :aria-pressed="stage === s">{{ s }} ({{ n }})</button>
      </nav>
    </header>
    <p v-if="problem" role="alert">{{ problem }}</p>
    <ul>
      <li v-for="o in shown" :key="o.id" class="order">
        <time>{{ o.due }}</time> <b>{{ o.name }}</b> {{ o.goods }} <i>{{ o.stage }}</i>
        <button v-if="DOES[o.stage]" class="advance" @click="advance(o)">{{ DOES[o.stage] }}</button>
        <button v-if="!o.paid" class="paid" @click="change(o, { paid: true })">Mark paid</button>
        <span v-else>Paid</span>
      </li>
    </ul>`,
});

createApp(App).mount("#app");
