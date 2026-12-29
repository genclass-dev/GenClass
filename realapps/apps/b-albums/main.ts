// Shelf of family photo albums: click a title to rename it in place, share an album, throw one away
// (Vue 3 templates, TanStack Vue Query, ofetch).
import { computed, createApp, defineComponent, nextTick, reactive } from "vue";
import { QueryClient, VueQueryPlugin, useMutation, useQuery } from "@tanstack/vue-query";
import { FetchError, ofetch } from "ofetch";
import { rt, flag } from "../_shared/genclass";

type Album = { id: string; title: string; year: number; photos: number; shared: boolean };
type Shelf = { items: Album[]; total: number; page?: number };

const SHOW_EARLY = flag("showEarly", "cache") as "cache" | "overlay";
const COMMIT_ON = flag("commitOn", "once") as "once" | "enter-and-blur";
const REFRESH = flag("refresh", "when-quiet") as "when-quiet" | "always" | "none";
const DISCARD = flag("discard", "at-once") as "at-once" | "after-answer";
const ON_REFUSED = flag("onRefused", "old-name") as "old-name" | "leave" | "shrug";

const KEY = ["albums"];
const client = new QueryClient({ defaultOptions: { queries: { retry: 2, staleTime: 5000 }, mutations: { retry: false } } });
const api = ofetch.create({ baseURL: "/api", timeout: 12000 });

const shelf = rt.guard<Shelf>("albums", {
  get: () => client.getQueryData<Shelf>(KEY) ?? { items: [], total: 0 },
  set: (v) => void client.setQueryData<Shelf>(KEY, v),
  subscribe: (fn) => client.getQueryCache().subscribe((e) => e.type === "updated" && e.action.type === "success" && fn()),
});

const desk = reactive({ editing: "", typed: "", note: "", since: 2019, early: {} as Record<string, Partial<Album>> });

const inList = (id: string, part: Partial<Album>) => (s: Shelf): Shelf => ({ ...s, items: s.items.map((a) => (a.id === id ? { ...a, ...part } : a)) });
const complaint = (e: unknown, what: string) => {
  const err = e as FetchError<{ error?: string; message?: string }>;
  return err.status && err.status < 500 ? `${what}: ${err.data?.message ?? err.data?.error ?? "not possible"}` : `${what}. The album server did not answer properly.`;
};

function refresh() {
  if (REFRESH === "none" || (REFRESH === "when-quiet" && client.isMutating() > 1)) return;
  return client.invalidateQueries({ queryKey: KEY });
}

const App = defineComponent({
  setup() {
    const { data, isPending, isError, isFetching } = useQuery({ queryKey: KEY, queryFn: ({ signal }) => api<Shelf>("/albums", { query: { limit: 40 }, signal }), refetchInterval: 18000 });

    const change = useMutation({
      mutationFn: (v: { album: Album; part: Partial<Album>; what: string }) => api<Album>(`/albums/${v.album.id}`, { method: "PATCH", body: v.part }),
      onMutate: async ({ album, part }) => {
        desk.note = "";
        await client.cancelQueries({ queryKey: KEY });
        const was = Object.fromEntries(Object.keys(part).map((k) => [k, album[k as keyof Album]])) as Partial<Album>;
        if (SHOW_EARLY === "overlay") desk.early[album.id] = { ...desk.early[album.id], ...part };
        else shelf.update(inList(album.id, part));
        return { was };
      },
      onSuccess: (saved, { album, part }) => {
        const kept = Object.fromEntries(Object.keys(part).map((k) => [k, saved?.[k as keyof Album] ?? part[k as keyof Album]])) as Partial<Album>;
        if (client.isMutating() <= 1) shelf.update(inList(album.id, kept));
        delete desk.early[album.id];
      },
      onError: (e, { album, part, what }, ctx) => {
        if (ON_REFUSED === "old-name") {
          delete desk.early[album.id];
          if (SHOW_EARLY === "cache" && ctx) {
            const now = shelf.get().items.find((a) => a.id === album.id);
            const mine = Object.entries(part).every(([k, v]) => now?.[k as keyof Album] === v);
            if (mine) shelf.update(inList(album.id, ctx.was));
          }
        }
        if (ON_REFUSED !== "shrug") desk.note = complaint(e, what);
      },
      onSettled: (_d, e) => (e && ON_REFUSED !== "old-name" ? undefined : refresh()),
    });

    const toss = useMutation({
      mutationFn: (a: Album) => api(`/albums/${a.id}`, { method: "DELETE" }),
      onMutate: (a) => {
        desk.note = "";
        const at = shelf.get().items.findIndex((x) => x.id === a.id);
        if (DISCARD === "at-once") shelf.update((s) => ({ ...s, items: s.items.filter((x) => x.id !== a.id) }));
        return { at };
      },
      onSuccess: (_d, a) => shelf.update((s) => ({ ...s, items: s.items.filter((x) => x.id !== a.id) })),
      onError: (e, a, ctx) => {
        if ((e as FetchError).status === 404) return shelf.update((s) => ({ ...s, items: s.items.filter((x) => x.id !== a.id) }));
        if (DISCARD === "at-once" && ON_REFUSED === "old-name") shelf.update((s) => (s.items.some((x) => x.id === a.id) ? s : { ...s, items: s.items.toSpliced(ctx?.at ?? 0, 0, a) }));
        if (ON_REFUSED !== "shrug") desk.note = complaint(e, `“${a.title}” was not thrown away`);
      },
      onSettled: (_d, e) => (e && ON_REFUSED !== "old-name" ? undefined : refresh()),
    });

    const albums = computed(() => (data.value?.items ?? []).map((a) => ({ ...a, ...desk.early[a.id] })).filter((a) => a.year >= Number(desk.since)));

    async function edit(a: Album) {
      desk.editing = a.id;
      desk.typed = a.title;
      await nextTick();
      document.querySelector<HTMLInputElement>("input.rename")?.focus({ preventScroll: true });
    }
    function commit(a: Album) {
      if (COMMIT_ON === "once" && desk.editing !== a.id) return;
      const title = desk.typed.trim();
      desk.editing = "";
      if (title && title !== a.title) change.mutate({ album: a, part: { title }, what: `“${a.title}” keeps its name` });
    }
    const share = (a: Album) => change.mutate({ album: a, part: { shared: !a.shared }, what: `Sharing “${a.title}” did not change` });
    return { desk, albums, isPending, isError, isFetching, edit, commit, share, toss, photos: computed(() => albums.value.reduce((n, a) => n + a.photos, 0)) };
  },
  template: `
    <h1>Our albums <small v-if="isFetching && !isPending">looking for new photos</small></h1>
    <p v-if="desk.note" role="alert">{{ desk.note }}</p>
    <label>From <select name="since" v-model="desk.since"><option v-for="y in [2019, 2021, 2023]" :key="y" :value="y">{{ y }}</option></select> on</label>
    <p v-if="isPending">Opening the cupboard…</p>
    <p v-else-if="isError && !albums.length" role="alert">The albums are out of reach.</p>
    <template v-else>
      <p>{{ albums.length }} albums, {{ photos }} photos</p>
      <div class="shelf">
        <article v-for="a in albums" :key="a.id" class="album">
          <input v-if="desk.editing === a.id" class="rename" v-model="desk.typed" @keydown.enter="commit(a)" @keydown.esc="desk.editing = ''" @blur="commit(a)" />
          <button v-else class="name" @click="edit(a)">{{ a.title }}</button>
          <span>{{ a.year }}, {{ a.photos }} photos</span>
          <button class="share" :aria-pressed="a.shared" @click="share(a)">{{ a.shared ? "Shared with the family" : "Only me" }}</button>
          <button class="discard" :disabled="toss.isPending.value && toss.variables.value?.id === a.id" @click="toss.mutate(a)">Throw away</button>
        </article>
      </div>
    </template>`,
});

createApp(App).use(VueQueryPlugin, { queryClient: client }).mount("#app");
