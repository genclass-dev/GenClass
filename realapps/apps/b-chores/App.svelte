<script lang="ts">
  import { onMount } from "svelte";
  import { chores, form, points, visible, add, remove, tick, readBoard, PEOPLE, EARLY_TICK } from "./board";

  onMount(() => {
    void readBoard();
    const every = setInterval(readBoard, 9000);
    return () => clearInterval(every);
  });
  $: open = $visible.filter((c) => !c.done).length;
</script>

<h1>This week at home</h1>
{#if $chores.message}<div class="banner">{$chores.message}</div>{/if}

<div class="points">
  {#each $points as p (p.who)}
    <button class:on={$form.only === p.who} on:click={() => form.update((f) => ({ ...f, only: f.only === p.who ? "" : p.who }))}>{p.who}: {p.points} points</button>
  {/each}
</div>

{#if !$chores.loaded}
  <p>Looking for the list on the fridge…</p>
{:else}
  <p>{open} to do{$form.only ? ` for ${$form.only}` : ""}</p>
  <ul>
    {#each $visible as c (c.id)}
      <li class="chore" class:done={c.done}>
        <label>
          <input type="checkbox" checked={c.done} disabled={EARLY_TICK === "locked" && typeof c.id === "string"} on:change={(e) => tick(c, e.currentTarget.checked)} />
          {c.title}
        </label>
        <small>{c.room}, {c.who}, {c.points} p{c.done ? " · done" : ""}</small>
        <button class="remove" aria-label="Remove {c.title}" on:click={() => remove(c)}>✕</button>
      </li>
    {/each}
  </ul>
{/if}

<form on:submit|preventDefault={add}>
  <input name="chore" placeholder="Something else to do" bind:value={$form.title} />
  <select name="who" bind:value={$form.who}>
    {#each PEOPLE as p}<option>{p}</option>{/each}
  </select>
  <button class="add">Put it on the board</button>
</form>
