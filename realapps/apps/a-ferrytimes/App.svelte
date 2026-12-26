<script lang="ts">
  import { onMount } from "svelte";
  import { flag } from "../_shared/genclass";
  import { FIRST_DAY, addDays, get, holdSpace, inSeason, label, weekOf, type Route, type Sailing } from "./timetable";

  const ANSWERS = flag("answers", "compare");
  const SPINNER = flag("spinner", "pending");
  const LOCK_HOLD = flag("hold", "locked") === "locked";

  let routes = $state<Route[]>([]);
  let route = $state("sound");
  let date = $state(FIRST_DAY);
  let sailings = $state<Sailing[]>([]);
  let pending = $state(0);
  let loading = $state(false);
  let problem = $state("");
  let holding = $state<number[]>([]);
  let held = $state<number[]>([]);

  const week = $derived(weekOf(date));
  const sorted = $derived([...sailings].sort((a, b) => a.departs.localeCompare(b.departs)));
  const crossing = $derived(routes.find((r) => r.id === route));
  const waiting = $derived(SPINNER === "pending" ? pending > 0 : loading);

  const query = (r: string, d: string) => `sailings?route=${r}&date=${d}`;
  const ahead = new Map<string, Promise<Sailing[]>>();
  let controller: AbortController | undefined;

  /** The answer for a day, asked for once and kept. */
  function fetchDay(r: string, d: string): Promise<Sailing[]> {
    const key = query(r, d);
    let p = ahead.get(key);
    if (!p) {
      p = get<Sailing[]>(key);
      ahead.set(key, p);
      p.catch(() => ahead.delete(key));
    }
    return p;
  }

  async function load() {
    const [r, d] = [route, date];
    controller?.abort();
    controller = ANSWERS === "abort" ? new AbortController() : undefined;
    problem = "";
    pending++;
    loading = true;
    try {
      const list = ANSWERS === "prefetch" ? await fetchDay(r, d) : await get<Sailing[]>(query(r, d), controller?.signal);
      if ((ANSWERS === "compare" || ANSWERS === "prefetch") && (r !== route || d !== date)) return;
      sailings = list;
      if (ANSWERS === "prefetch" && inSeason(addDays(d, 1))) fetchDay(r, addDays(d, 1)).catch(() => {});
    } catch (e) {
      const err = e as Error;
      if (err.name === "AbortError" || (ANSWERS !== "take" && (r !== route || d !== date))) return;
      sailings = [];
      problem = err.message;
    } finally {
      pending--;
      loading = false;
    }
  }

  function go(to: string) {
    if (!inSeason(to) || to === date) return;
    date = to;
    load();
  }

  async function hold(s: Sailing) {
    if (LOCK_HOLD && holding.includes(s.id)) return;
    holding.push(s.id);
    try {
      await holdSpace(s.id, "Walk-up");
      held.push(s.id);
    } catch (e) {
      problem = (e as Error).message;
    } finally {
      holding = holding.filter((x) => x !== s.id);
    }
  }

  onMount(() => {
    load();
    get<Route[]>("routes").then((r) => (routes = r), () => (routes = [{ id: "sound", name: "Kestrel Sound", minutes: 35 }]));
  });
</script>

<h1>Sailings</h1>
<div class="picker">
  <select name="route" aria-label="Route" value={route} onchange={(e) => { route = e.currentTarget.value; load(); }}>
    {#each routes as r (r.id)}<option value={r.id}>{r.name}</option>{/each}
  </select>
  <button class="earlier" disabled={!inSeason(addDays(date, -1))} onclick={() => go(addDays(date, -1))}>Earlier</button>
  <ol class="week">
    {#each week as d (d)}
      <li><button aria-current={d === date ? "date" : undefined} onclick={() => go(d)}>{label(d)}</button></li>
    {/each}
  </ol>
  <button class="later" disabled={!inSeason(addDays(date, 1))} onclick={() => go(addDays(date, 1))}>Later</button>
</div>

<h2>{label(date)} July{#if crossing}, {crossing.name} ({crossing.minutes} min){/if}</h2>
{#if waiting}<p class="wait">Looking up sailings…</p>{/if}
{#if problem}<p role="alert">{problem}</p>{/if}
<ul>
  {#each sorted as s (s.id)}
    <li class="sailing">
      <b>{s.departs}</b> {s.boat}
      <span>{s.cars === 0 ? "Full" : `${s.cars} car spaces`}</span>
      {#if held.includes(s.id)}
        <em>Space held ×{held.filter((h) => h === s.id).length}</em>
      {:else}
        <button class="hold" disabled={s.cars === 0 || (LOCK_HOLD && holding.includes(s.id))} onclick={() => hold(s)}>Hold a space</button>
      {/if}
    </li>
  {:else}
    {#if !waiting && !problem}<li>No sailings this day.</li>{/if}
  {/each}
</ul>
