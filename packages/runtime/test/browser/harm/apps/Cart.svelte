<script>
  import { onMount } from "svelte";
  let qty = $state(0), says = $state("");
  let v = 0, t, busy = false, dirty = false, was = 0;
  const api = async (method, body) => { const r = await fetch("/api/cart/items/3", { method, headers: { "content-type": "application/json" }, body: body && JSON.stringify(body) }); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
  onMount(() => { const poll = async () => { const r = await api("GET"); if (r.v >= v && !busy && !dirty) { v = r.v; qty = was = r.qty; } window.__up = true; }; poll(); const p = setInterval(poll, 600); return () => clearInterval(p); });
  const save = async () => { if (busy) return; busy = true; const mine = qty; says = "Saving"; try { const r = await api("PUT", { qty: mine }); v = r.v; was = mine; says = "Saved"; dirty = qty !== mine; } catch { qty = was; dirty = false; says = "Not saved"; } busy = false; if (dirty) save(); };
  const by = (n) => { qty += n; dirty = true; clearTimeout(t); t = setTimeout(save, 300); };
</script>
<button id="less" onclick={() => by(-1)}>-</button><b id="q">{qty}</b><button id="more" onclick={() => by(1)}>+</button><p id="m">{says}</p>
