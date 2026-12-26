<script>
  let fills = $state([]);
  let volume = $derived(fills.reduce((a, f) => a + f.v, 0));
  const ws = new WebSocket("ws://" + location.host + "/live");
  ws.onmessage = (e) => { fills = [JSON.parse(e.data), ...fills]; };
  ws.onopen = () => (window.__up = true);
</script>
<p id="v">Volume {volume}</p>
<table><tbody>{#each fills as f}<tr><td>{f.s}</td><td>{f.v}</td><td>{f.p}</td></tr>{/each}</tbody></table>
