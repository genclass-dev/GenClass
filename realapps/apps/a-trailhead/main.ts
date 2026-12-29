// Trailhead: pick a trail on the left, read about it, its conditions or other people's trips on the right.
import { computed, createApp, defineComponent, onMounted, ref } from "vue";
import axios, { type AxiosError } from "axios";
import { rt, flag } from "../_shared/genclass";
import { useAtom } from "../_shared/vue-atom";

type Tab = "about" | "conditions" | "trips";
interface Trail {
  id: string;
  name: string;
  km: number;
  climb: number;
  grade: string;
  about: string;
}
interface Condition {
  id: number;
  section: string;
  state: string;
  water: string;
}
interface Trip {
  id: number;
  hiker: string;
  note: string;
}
type Rows = (Condition | Trip)[];

const PANEL = flag<"ticket" | "cancel" | "keyed" | "assign">("panel", "ticket");
const REUSE = flag<"session" | "never">("reuse", "session");
const BUSY = flag<"count" | "flag">("busy", "count");
const AFTER_POST = flag<"reload" | "append">("afterPost", "reload");
const TABS: [Tab, string][] = [["about", "About"], ["conditions", "Conditions"], ["trips", "Trips"]];

const http = axios.create({ baseURL: "/api", timeout: 12000 });
const panelAtom = rt.atom("panel", { trail: "", tab: "about" as Tab, rows: [] as Rows, byKey: {} as Record<string, Rows>, busy: 0, problem: "" });
const patch = (p: Partial<ReturnType<typeof panelAtom.get>>) => panelAtom.update((s) => ({ ...s, ...p }));

const keyOf = (trail: string, tab: Tab) => `${trail}/${tab}`;
const seen = new Map<string, Rows>();
let ticket = 0;
let running: AbortController | null = null;

function describe(e: unknown): string {
  const err = e as AxiosError;
  if (err.code === "ECONNABORTED") return "That took too long.";
  return err.response ? `The server said ${err.response.status}.` : "No connection.";
}

async function show(trail: string, tab: Tab, fresh = false) {
  const key = keyOf(trail, tab);
  const mine = ++ticket;
  patch({ trail, tab, problem: "" });
  if (PANEL === "cancel") running?.abort();
  if (tab === "about") return;
  if (REUSE === "session" && !fresh && seen.has(key)) return patch({ rows: seen.get(key)! });
  if (PANEL !== "keyed" && !fresh) patch({ rows: [] });
  running = new AbortController();
  panelAtom.update((s) => ({ ...s, busy: BUSY === "count" ? s.busy + 1 : 1 }));
  try {
    const { data } = await http.get<{ data: Rows }>(`/${tab}`, { params: { trail, limit: 30 }, signal: PANEL === "cancel" ? running.signal : undefined });
    const rows = data.data ?? [];
    seen.set(key, rows);
    if (PANEL === "keyed") panelAtom.update((s) => ({ ...s, byKey: { ...s.byKey, [key]: rows } }));
    else if (PANEL !== "ticket" || mine === ticket) patch({ rows });
  } catch (e) {
    if (!axios.isCancel(e) && (PANEL !== "ticket" || mine === ticket)) patch({ problem: describe(e) });
  } finally {
    panelAtom.update((s) => ({ ...s, busy: BUSY === "count" ? s.busy - 1 : 0 }));
  }
}

const App = defineComponent({
  setup() {
    const panel = useAtom(panelAtom);
    const trails = ref<Trail[]>([]);
    const note = ref("");
    const posting = ref(false);
    const trail = computed(() => trails.value.find((t) => t.id === panel.value.trail));
    const rows = computed(() => (PANEL === "keyed" ? panel.value.byKey[keyOf(panel.value.trail, panel.value.tab)] ?? [] : panel.value.rows));

    async function start(attempt = 1): Promise<void> {
      try {
        const { data } = await http.get<{ data: Trail[] }>("/trails");
        trails.value = data.data;
        if (trails.value[0] && !panel.value.trail) await show(trails.value[0].id, "about");
      } catch (e) {
        if (attempt < 4) setTimeout(() => start(attempt + 1), 800 * attempt);
        else patch({ problem: describe(e) });
      }
    }
    async function post() {
      const text = note.value.trim();
      const { trail: id } = panel.value;
      if (!text || posting.value) return;
      posting.value = true;
      try {
        const { data } = await http.post<Trip>("/trips", { trail: id, hiker: "You", note: text });
        note.value = "";
        seen.delete(keyOf(id, "trips"));
        const here = panel.value.trail === id && panel.value.tab === "trips";
        if (here && AFTER_POST === "reload") await show(id, "trips", true);
        else if (here) panelAtom.update((s) => (PANEL === "keyed" ? { ...s, byKey: { ...s.byKey, [keyOf(id, "trips")]: [...rows.value, data] } } : { ...s, rows: [...s.rows, data] }));
      } catch (e) {
        patch({ problem: `Your trip was not posted. ${describe(e)}` });
      } finally {
        posting.value = false;
      }
    }
    onMounted(() => start());
    return { TABS, panel, trails, trail, rows, note, posting, show, post };
  },
  template: `
    <div class="layout">
      <nav class="trails">
        <button v-for="t in trails" :key="t.id" type="button" :class="{ on: t.id === panel.trail }" @click="show(t.id, panel.tab)">{{ t.name }}</button>
      </nav>
      <section v-if="trail">
        <h1>{{ trail.name }}</h1>
        <p class="facts">{{ trail.km }} km, {{ trail.climb }} m up, {{ trail.grade }}</p>
        <div role="tablist">
          <button v-for="[id, label] in TABS" :key="id" type="button" role="tab" :aria-selected="id === panel.tab" @click="show(trail.id, id)">{{ label }}</button>
          <span v-if="panel.busy > 0" class="busy">Loading…</span>
        </div>
        <p v-if="panel.problem" role="alert">{{ panel.problem }}</p>
        <p v-if="panel.tab === 'about'">{{ trail.about }}</p>
        <ul v-else-if="panel.tab === 'conditions'" class="conditions">
          <li v-for="c in rows" :key="c.id"><b>{{ c.section }}</b> {{ c.state }}<small v-if="c.water === 'yes'"> · water</small></li>
        </ul>
        <template v-else>
          <ul class="trips">
            <li v-for="t in rows" :key="t.id"><b>{{ t.hiker }}</b> {{ t.note }}</li>
          </ul>
          <form class="trip" @submit.prevent="post">
            <input name="note" v-model="note" aria-label="Your trip" placeholder="How was it?" />
            <button class="post" :disabled="posting">Post</button>
          </form>
        </template>
      </section>
      <p v-else-if="panel.problem" role="alert">{{ panel.problem }}</p>
      <p v-else>Loading trails…</p>
    </div>`,
});

createApp(App).mount("#app");
