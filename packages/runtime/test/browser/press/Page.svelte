<script>
  import { acts, START } from "./app.js";
  let s = $state({ ...START });
  const a = acts(() => s, (p) => Object.assign(s, p));
</script>

<main>
  <p><button id="save" onclick={a.save}>Save</button><i id="saved">{s.saved}</i></p>
  <form id="form" onsubmit={a.order}><input id="text" /><button id="send">Send</button><i id="orders">{s.orders}</i></form>
  <ul id="rows">
    {#each s.rows as r (r)}<li><span>{r}</span><button class="drop" onclick={() => a.drop(r)}>Delete</button></li>{/each}
  </ul>
  <label id="label"><input type="checkbox" id="tick" checked={s.done} onchange={a.tick} /><span id="name">Water the plants</span></label>
  <p><button id="minus" onclick={() => a.step(-1)}>−</button><i id="qty">{s.qty}</i><button id="plus" onclick={() => a.step(1)}>+</button></p>
  <p><button id="erase" onclick={a.erase}>{s.sure ? "Sure?" : "Erase"}</button><i id="erased">{s.erased}</i></p>
</main>
