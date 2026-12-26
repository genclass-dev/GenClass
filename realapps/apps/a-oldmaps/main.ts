// Map room: browse the digitised maps by kind and order, page after page, and ask for one at the reading desk.
import { For, Show, batch, createEffect, createMemo, createSignal, on } from "solid-js";
import html from "solid-js/html";
import { render } from "solid-js/web";
import { flag } from "../_shared/genclass";

type MapSheet = { id: number; title: string; kind: string; maker: string; year: number; width: number; height: number };
type Page = { items: MapSheet[]; total: number; nextCursor: string | null };

const PAGE = flag("page", "generation") as "generation" | "abort" | "sameKind" | "append";
const MORE = flag("more", "busy") as "busy" | "byId" | "eager";
const ORDER = flag("order", "refetch") as "refetch" | "local";
const KINDS: [string, string][] = [["", "Everything"], ["coast", "Coasts"], ["town", "Towns"], ["county", "Counties"]];

const [kind, setKind] = createSignal("");
const [order, setOrder] = createSignal("year");
const [sheets, setSheets] = createSignal<MapSheet[]>([]);
const [total, setTotal] = createSignal<number | null>(null);
const [cursor, setCursor] = createSignal<string | null>(null);
const [busy, setBusy] = createSignal(false);
const [failure, setFailure] = createSignal("");
const [asked, setAsked] = createSignal<Record<number, "sending" | "ready" | "failed">>({});

let generation = 0;
let controller = new AbortController();

async function fetchPage(from: string | null, signal: AbortSignal): Promise<Page> {
  const params = new URLSearchParams({ cursor: from ?? "", sort: ORDER === "refetch" ? order() : "year", limit: "7" });
  if (kind()) params.set("kind", kind());
  const res = await fetch(`/api/maps?${params}`, PAGE === "abort" ? { signal } : {});
  if (!res.ok) throw new Error(`The map room is not answering (${res.status}).`);
  const page = (await res.json()) as Page;
  if (!Array.isArray(page.items)) throw new Error("The map room sent something unreadable.");
  return page;
}

async function loadPage(first: boolean) {
  if (!first && MORE === "busy" && busy()) return;
  const mine = generation;
  const asKind = kind();
  setBusy(true);
  setFailure("");
  const outdated = () => (PAGE === "generation" && mine !== generation) || (PAGE === "sameKind" && asKind !== kind());
  try {
    const page = await fetchPage(first ? null : cursor(), controller.signal);
    if (outdated()) return;
    batch(() => {
      setSheets((have) => {
        if (MORE !== "byId") return [...have, ...page.items];
        const known = new Set(have.map((m) => m.id));
        return [...have, ...page.items.filter((m) => !known.has(m.id))];
      });
      setTotal(page.total);
      setCursor(page.nextCursor ?? null);
      setBusy(false);
    });
  } catch (e) {
    if ((e as Error).name === "AbortError" || outdated()) return;
    batch(() => {
      setFailure((e as Error).message);
      setBusy(false);
    });
  }
}

function restart() {
  generation++;
  controller.abort();
  controller = new AbortController();
  batch(() => {
    setSheets([]);
    setCursor(null);
    setTotal(null);
  });
  void loadPage(true);
}

createEffect(on(kind, restart));
if (ORDER === "refetch") createEffect(on(order, restart, { defer: true }));

const shown = createMemo(() => {
  if (ORDER === "refetch") return sheets();
  const by = order();
  return [...sheets()].sort((a, b) => (by === "title" ? a.title.localeCompare(b.title) : by === "-year" ? b.year - a.year : a.year - b.year));
});

async function ask(sheet: MapSheet) {
  if (asked()[sheet.id] === "sending") return;
  setAsked((a) => ({ ...a, [sheet.id]: "sending" }));
  try {
    const res = await fetch("/api/requests", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mapId: sheet.id, desk: "Reading room 2" }) });
    setAsked((a) => ({ ...a, [sheet.id]: res.ok ? "ready" : "failed" }));
  } catch {
    setAsked((a) => ({ ...a, [sheet.id]: "failed" }));
  }
}

const Sheet = (props: { sheet: MapSheet }) => {
  const m = props.sheet;
  const state = () => asked()[m.id];
  return html`<li class="map">
    <strong>${m.title}</strong> <span>${m.maker}, ${m.year}</span> <small>${m.width} × ${m.height} cm</small>
    ${() =>
      state() === "ready"
        ? html`<em>At the desk</em>`
        : html`<button type="button" class="ask" disabled=${() => state() === "sending"} onClick=${() => ask(m)}>${() => (state() === "failed" ? "Ask again" : "Ask for it")}</button>`}
  </li>`;
};

const App = () => html`
  <main>
    <h1>Map room</h1>
    <nav class="kinds">
      <${For} each=${KINDS}>${([value, name]: [string, string]) => html`<button type="button" aria-pressed=${() => String(kind() === value)} onClick=${() => setKind(value)}>${name}</button>`}<//>
    </nav>
    <label>Order <select name="order" onChange=${(e: Event) => setOrder((e.currentTarget as HTMLSelectElement).value)}>
      <option value="year">Oldest first</option>
      <option value="-year">Newest first</option>
      <option value="title">By title</option>
    </select></label>
    <p class="tally">${() => (total() === null ? "…" : `${shown().length} of ${total()} maps`)}</p>
    <${Show} when=${failure}><p role="alert">${failure}</p><//>
    <ul><${For} each=${shown}>${(sheet: MapSheet) => html`<${Sheet} sheet=${sheet} />`}<//></ul>
    <${Show} when=${() => cursor() !== null || (failure() && !busy())}>
      <button type="button" class="more" disabled=${() => MORE === "busy" && busy()} onClick=${() => loadPage(sheets().length === 0)}>${() => (busy() ? "Fetching…" : "More maps")}</button>
    <//>
  </main>`;

render(App, document.getElementById("app")!);
