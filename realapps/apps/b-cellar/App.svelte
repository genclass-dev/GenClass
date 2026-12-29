<script lang="ts">
  import { Cellar, type Drink } from "./outbox.svelte";

  const cellar = new Cellar();
  const BAYS = ["Bay A", "Bay B", "Bay C"];
  let bay = $state("All bays");
  const shown = $derived(cellar.drinks.filter((d) => bay === "All bays" || d.bay === bay));
  const short = $derived(cellar.drinks.filter((d) => cellar.count(d) < d.low));

  $effect(() => {
    void cellar.load().then(() => cellar.run());
    const t = setInterval(() => cellar.waiting === 0 && void cellar.load(), 12000);
    return () => clearInterval(t);
  });

  function delivery(where: string) {
    for (const d of cellar.drinks as Drink[]) if (d.bay === where && cellar.count(d) < d.low) cellar.change(d.id, d.low - cellar.count(d) + 2);
  }
</script>

{#snippet line(d: Drink)}
  {@const n = cellar.count(d)}
  <div class="drink row" class:low={n < d.low}>
    <span>{d.drink}</span> <small>{d.bay}</small>
    <button class="minus" disabled={n === 0} onclick={() => cellar.change(d.id, -1)}>−1</button>
    <b>{n}</b> {n === 1 ? d.unit : `${d.unit}s`}
    <button class="plus" onclick={() => cellar.change(d.id, 1)}>+1</button>
    {#if n < d.low}<em>order more</em>{/if}
  </div>
{/snippet}

<main>
  <h1>The Tollgate, cellar</h1>
  <p class="signal">
    {cellar.online ? "Connected" : "No signal down here"}{cellar.waiting ? `, ${cellar.waiting} ${cellar.waiting === 1 ? "change" : "changes"} not sent` : ""}
    {#if cellar.waiting}<button class="sync" onclick={() => cellar.run()}>Send now</button>{/if}
  </p>
  {#if cellar.said}<p class="said">{cellar.said}</p>{/if}
  <select name="bay" bind:value={bay}>
    <option>All bays</option>
    {#each BAYS as b}<option>{b}</option>{/each}
  </select>
  {#if !cellar.drinks.length}
    <p>Finding the light switch…</p>
  {:else}
    {#each shown as d (d.id)}{@render line(d)}{/each}
    <p>{short.length ? `Running short: ${short.map((d) => d.drink).join(", ")}` : "Nothing is running short"}</p>
    {#each BAYS as b}<button class="delivery" onclick={() => delivery(b)}>Delivery filled {b}</button>{/each}
  {/if}
</main>
