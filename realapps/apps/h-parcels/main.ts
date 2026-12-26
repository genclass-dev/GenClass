// A board of parcels, kept up to date by a WebSocket whose messages carry a number, an id, a version and the time.
// Latent bugs by flag: an old message put over a newer one, a total that adds up every message (a copy counts twice),
// nothing asked for after the connection was gone.
import { flag } from "../_shared/genclass";

type Parcel = { id: number; to: string; state: string; stops: number };
type Msg = { n: number; msgId: string; ver: number; sentAt: string; body: { type: string; id: number; item: Parcel | null } };
const ORDER = flag("order", "newest-wins");
const TOTALS = flag("totals", "count-again");
const RESUME = flag("resume", "cursor");

const app = document.getElementById("app")!;
app.innerHTML = `<h1>Parcels</h1><p class="total"></p><p class="link"></p><select aria-label="State"><option>all</option><option>sorting</option><option>on its way</option><option>delivered</option></select><ul></ul><div role="alert" hidden></div>`;
const $ = <T extends Element>(s: string) => app.querySelector(s) as T;
let parcels: Parcel[] = [];
let moves = 0;
let last = 0;
const seen = new Map<number, number>();

function draw() {
  const f = $<HTMLSelectElement>("select").value;
  $("ul").replaceChildren(
    ...parcels.filter((p) => f === "all" || p.state === f).map((p) => {
      const li = document.createElement("li");
      li.innerHTML = `<span>${p.to}: ${p.state}, ${p.stops} stops</span> <button class="scan">Scan</button>`;
      li.querySelector("button")!.onclick = () => scan(p.id);
      return li;
    }),
  );
  $(".total").textContent = `${moves} moves today`;
}
function fail(t: string) {
  const e = $<HTMLElement>("[role=alert]");
  e.textContent = t;
  e.hidden = !t;
}
async function load() {
  const r = await fetch("/api/parcels");
  if (!r.ok) return fail("Could not load the parcels");
  parcels = (await r.json()) as Parcel[];
  if (TOTALS === "count-again") moves = parcels.reduce((a, p) => a + p.stops, 0);
  draw();
}
async function scan(id: number) {
  fail("");
  const r = await fetch(`/api/parcels/${id}/scan`, { method: "POST" }).catch(() => null);
  if (!r?.ok) fail("The scan was not saved");
}
function take(m: Msg) {
  const { item, id } = m.body;
  if (!item) return;
  if (ORDER === "newest-wins" && (seen.get(id) ?? 0) >= m.ver) return;
  seen.set(id, m.ver);
  const old = parcels.find((p) => p.id === id);
  parcels = parcels.map((p) => (p.id === id ? item : p));
  moves = TOTALS === "count-again" ? parcels.reduce((a, p) => a + p.stops, 0) : moves + (old ? 1 : 0);
  draw();
}
function connect() {
  const ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/ws/parcels`);
  ws.onopen = () => {
    if (last && RESUME === "cursor") ws.send(JSON.stringify({ type: "resume", since: last }));
  };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data) as Msg;
    if (m.body.type === "ready") return void ($(".link").textContent = "live");
    ws.send(JSON.stringify({ type: "ack", n: m.n }));
    last = m.n;
    take(m);
  };
  ws.onclose = () => {
    $(".link").textContent = "connecting";
    setTimeout(() => {
      connect();
      if (RESUME === "reload") void load().catch(() => fail("Could not load the parcels"));
    }, 800);
  };
}
$<HTMLSelectElement>("select").onchange = draw;
load().catch(() => fail("Could not load the parcels")).finally(connect);
