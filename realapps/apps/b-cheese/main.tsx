// A taster's sheet for a cheese evening: stars and aromas per cheese, with the group's average coming in live
// (React 19, Zustand with immer updates, fetch, WebSocket).
import { createRoot } from "react-dom/client";
import { useEffect } from "react";
import { create } from "zustand";
import { produce } from "immer";
import { genclass } from "@genclass/runtime/zustand";
import { rt, flag } from "../_shared/genclass";

type Cheese = { id: string; name: string; milk: string; region: string; average: number; votes: number };
type Score = { stars: number; aromas: string[] };
type ScoreRow = Score & { id: string; name: string };

const SENDING = flag("sending", "one-by-one") as "one-by-one" | "newest-only" | "free";
const ECHO = flag("echo", "ignore") as "ignore" | "if-current" | "always";
const MY_AVERAGE = flag("myAverage", "derived") as "derived" | "running";
const ON_REFUSED = flag("onRefused", "last-saved") as "last-saved" | "leave" | "leave-and-tick";
const AROMAS = ["nutty", "grassy", "smoky", "barnyard"];

interface Tasting {
  cheeses: Cheese[];
  sheet: Record<string, Score>;
  mean: number;
  saving: Record<string, number>;
  ticked: Record<string, boolean>;
  trouble: Record<string, string>;
  sort: "flight" | "mine" | "group";
  phase: "loading" | "waiting" | "ready" | "failed";
  live: boolean;
}

const useTasting = create<Tasting>()(
  genclass(rt, "tasting")((): Tasting => ({ cheeses: [], sheet: {}, mean: 0, saving: {}, ticked: {}, trouble: {}, sort: "flight", phase: "loading", live: false })),
);
const edit = (recipe: (s: Tasting) => void) => useTasting.setState(produce(recipe));

function meanOf(sheet: Record<string, Score>): number {
  const given = Object.values(sheet).filter((s) => s.stars > 0);
  return given.length ? given.reduce((n, s) => n + s.stars, 0) / given.length : 0;
}

/** The last version of each score the server is known to hold. */
const stored = new Map<string, Score>();
const presses = new Map<string, number>();
const lines = new Map<string, Promise<void>>();
const controllers = new Map<string, AbortController>();

async function put(id: string, press: number, score: Score) {
  const name = useTasting.getState().cheeses.find((c) => c.id === id)?.name ?? id;
  let signal: AbortSignal | undefined;
  if (SENDING === "newest-only") {
    controllers.get(id)?.abort();
    const ctl = new AbortController();
    controllers.set(id, ctl);
    signal = ctl.signal;
  }
  edit((s) => void (s.saving[id] = (s.saving[id] ?? 0) + 1));
  try {
    const res = await fetch(`/api/scores/${id}`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, ...score }), ...(signal ? { signal } : {}) });
    const body = (await res.json().catch(() => ({}))) as Partial<ScoreRow> & { error?: string; message?: string };
    if (!res.ok) throw new Error(res.status < 500 ? body.message ?? body.error ?? "Not accepted" : "Not saved");
    stored.set(id, score);
    const current = presses.get(id) === press;
    edit((s) => {
      s.saving[id] = Math.max(0, (s.saving[id] ?? 1) - 1);
      if (current) s.ticked[id] = true;
      if (body.stars !== undefined && (ECHO === "always" || (ECHO === "if-current" && current))) {
        s.sheet[id] = { stars: body.stars, aromas: body.aromas ?? [] };
        if (MY_AVERAGE === "derived") s.mean = meanOf(s.sheet);
      }
    });
  } catch (e) {
    const replaced = (e as Error).name === "AbortError";
    edit((s) => {
      s.saving[id] = Math.max(0, (s.saving[id] ?? 1) - 1);
      if (replaced || presses.get(id) !== press) return;
      if (ON_REFUSED === "leave-and-tick") return void (s.ticked[id] = true);
      s.trouble[id] = (e as Error).message === "Failed to fetch" ? "No connection" : (e as Error).message;
      if (ON_REFUSED === "last-saved") {
        s.sheet[id] = stored.get(id) ?? { stars: 0, aromas: [] };
        s.mean = meanOf(s.sheet);
      }
    });
  }
}

function change(id: string, next: Score) {
  const press = (presses.get(id) ?? 0) + 1;
  presses.set(id, press);
  edit((s) => {
    const before = s.sheet[id]?.stars ?? 0;
    const rated = Object.values(s.sheet).filter((x) => x.stars > 0).length;
    s.sheet[id] = next;
    s.ticked[id] = false;
    delete s.trouble[id];
    if (MY_AVERAGE === "derived") s.mean = meanOf(s.sheet);
    else {
      const count = rated + (before === 0 && next.stars > 0 ? 1 : before > 0 && next.stars === 0 ? -1 : 0);
      s.mean = count ? (s.mean * rated - before + next.stars) / count : 0;
    }
  });
  if (SENDING === "one-by-one") lines.set(id, (lines.get(id) ?? Promise.resolve()).then(() => put(id, press, next)));
  else void put(id, press, next);
}

async function load() {
  try {
    const [cheeses, rows] = await Promise.all(["/api/cheeses?limit=30", "/api/scores?limit=30"].map((u) => fetch(u).then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status))))))) as [Cheese[], ScoreRow[]];
    for (const r of rows) stored.set(r.id, { stars: r.stars, aromas: r.aromas ?? [] });
    edit((s) => {
      s.cheeses = cheeses;
      for (const r of rows) if (!presses.has(r.id)) s.sheet[r.id] = { stars: r.stars ?? 0, aromas: r.aromas ?? [] };
      s.mean = meanOf(s.sheet);
      s.phase = cheeses.length ? "ready" : "waiting";
    });
    if (!cheeses.length) setTimeout(() => void load(), 4000);
  } catch {
    edit((s) => void (s.phase = s.cheeses.length ? "ready" : "failed"));
    setTimeout(() => void load(), 4000);
  }
}

function listen(attempt = 0) {
  const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/cheeses`);
  const editions = new Map<string, number>();
  ws.onopen = () => {
    attempt = 0;
    edit((s) => void (s.live = true));
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(String(ev.data)) as { edition?: number; cheese?: { type: string; id: string; item?: Partial<Cheese> } };
    const body = msg.cheese ?? (msg as unknown as NonNullable<typeof msg.cheese>);
    if (body.type !== "updated" || !body.item) return;
    if (msg.edition !== undefined) {
      if (msg.edition <= (editions.get(body.id) ?? 0)) return;
      editions.set(body.id, msg.edition);
    }
    const { average, votes } = body.item;
    edit((s) => {
      const c = s.cheeses.find((x) => x.id === body.id);
      if (c) Object.assign(c, average !== undefined ? { average } : {}, votes !== undefined ? { votes } : {});
    });
  };
  ws.onclose = () => {
    edit((s) => void (s.live = false));
    setTimeout(() => listen(attempt + 1), Math.min(8000, 1000 * 2 ** attempt));
  };
}

function Row({ cheese }: { cheese: Cheese }) {
  const score = useTasting((s) => s.sheet[cheese.id]) ?? { stars: 0, aromas: [] };
  const saving = useTasting((s) => (s.saving[cheese.id] ?? 0) > 0);
  const ticked = useTasting((s) => s.ticked[cheese.id]);
  const trouble = useTasting((s) => s.trouble[cheese.id]);
  const toggle = (a: string) => change(cheese.id, { ...score, aromas: score.aromas.includes(a) ? score.aromas.filter((x) => x !== a) : [...score.aromas, a] });
  return (
    <article className="cheese">
      <h3>
        {cheese.name} <small>{cheese.milk}, {cheese.region}</small>
      </h3>
      <span className="group">
        Group {Number(cheese.average ?? 0).toFixed(1)} ({cheese.votes})
      </span>
      <div className="stars" role="group" aria-label={`Stars for ${cheese.name}`}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} className="star" aria-label={`${n} stars`} aria-pressed={score.stars === n} onClick={() => change(cheese.id, { ...score, stars: n })}>
            {n <= score.stars ? "★" : "☆"}
          </button>
        ))}
        {score.stars > 0 && (
          <button className="clear" onClick={() => change(cheese.id, { ...score, stars: 0 })}>
            clear
          </button>
        )}
      </div>
      <div>
        {AROMAS.map((a) => (
          <button key={a} className="aroma" aria-pressed={score.aromas.includes(a)} onClick={() => toggle(a)}>
            {score.aromas.includes(a) ? `${a} ✓` : a}
          </button>
        ))}
      </div>
      <p className="state">{trouble ? <span className="trouble">{trouble}</span> : saving ? "…" : ticked ? "Saved" : ""}</p>
    </article>
  );
}

function Sheet() {
  const { cheeses, sheet, mean, sort, phase } = useTasting();
  useEffect(() => {
    void load();
    listen();
  }, []);
  const rows = cheeses.slice();
  if (sort === "mine") rows.sort((a, b) => (sheet[b.id]?.stars ?? 0) - (sheet[a.id]?.stars ?? 0));
  if (sort === "group") rows.sort((a, b) => b.average - a.average);
  return (
    <main>
      <h1>Tasting sheet, table four</h1>
      <p>
        My average {mean.toFixed(2)} over {Object.values(sheet).filter((s) => s.stars > 0).length} cheeses{" "}
        <select name="sort" value={sort} onChange={(e) => edit((s) => void (s.sort = e.target.value as Tasting["sort"]))}>
          <option value="flight">in serving order</option>
          <option value="mine">my favourites first</option>
          <option value="group">group favourites first</option>
        </select>
      </p>
      {phase === "loading" && <progress />}
      {phase === "waiting" && <p>The first plate is on its way to the table.</p>}
      {phase === "failed" && <p role="alert">The tasting could not be opened. Trying again…</p>}
      {rows.map((c) => (
        <Row key={c.id} cheese={c} />
      ))}
    </main>
  );
}

createRoot(document.getElementById("app")!).render(<Sheet />);
