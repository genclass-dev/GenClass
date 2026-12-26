<script lang="ts">
  import { onMount } from "svelte";
  import { ONE_AT_A_TIME, auction, bid, join, watch, type Lot } from "./auction";

  let only = $state(false);
  const lots = $derived((Object.values($auction.lots) as Lot[]).sort((a, b) => a.id - b.id).filter((l) => !only || $auction.watched.includes(l.id)));
  const leading = $derived((Object.values($auction.lots) as Lot[]).filter((l) => l.leader === "You"));
  const owed = $derived(leading.filter((l) => l.status === "sold").reduce((sum, l) => sum + l.price, 0));
  const euro = (n: number) => `€ ${n.toLocaleString("en-GB")}`;

  onMount(join);
</script>

<header>
  <h1>Tulip auction</h1>
  {#if $auction.line === "live"}<p>Live from the floor</p>{:else}<p class="off">Waiting for the floor…</p>{/if}
  <p class="score">You lead {leading.length} of {Object.keys($auction.lots).length} lots{#if owed}, {euro(owed)} to pay{/if}</p>
  <label><input type="checkbox" name="only" bind:checked={only} /> Watched lots only</label>
</header>
{#if $auction.problem}<p role="alert">{$auction.problem}</p>{/if}
<ul>
  {#each lots as lot (lot.id)}
    <li class="lot" class:mine={lot.leader === "You"}>
      <strong>{lot.name}</strong> {lot.stems} stems, {lot.grower}
      <span class="price">{euro(lot.price)} {lot.leader}</span>
      {#if lot.status === "sold"}
        <em>Sold</em>
      {:else}
        <button class="bid" disabled={ONE_AT_A_TIME && $auction.asking.includes(lot.id)} onclick={() => bid(lot)}>Bid +5</button>
      {/if}
      <button class="watch" aria-pressed={$auction.watched.includes(lot.id)} onclick={() => watch(lot.id)}>{$auction.watched.includes(lot.id) ? "Watching" : "Watch"}</button>
    </li>
  {:else}
    <li>No lots to show.</li>
  {/each}
</ul>
