// Live captions for a lecture, with a search in what was said and bookmarks to come back to.
import { flag } from "../_shared/genclass";
import { Captions } from "./captions";

const SKIP_WHILE_PAUSED = flag<"keepReading" | "skip">("pause", "keepReading") === "skip";

const root = document.getElementById("app")!;
root.innerHTML = `
  <h1>Live captions</h1>
  <p class="status">Joining the hall…</p>
  <p class="tools">
    <button type="button" class="pause">Pause</button>
    <span class="size"><button type="button" data-step="1">A+</button> <button type="button" data-step="-1">A−</button></span>
    <input name="find" placeholder="Find in captions" aria-label="Find"> <output class="found"></output>
  </p>
  <div class="captions" aria-live="off"></div>
  <h2>Bookmarks</h2>
  <div class="trouble"></div>
  <ol class="marks"></ol>
  <form class="mark"><input name="label" placeholder="What is this about?" aria-label="Bookmark"> <button>Bookmark</button></form>`;

const q = <T extends HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const box = q(".captions");
const find = q<HTMLInputElement>("input[name=find]");
let text = "";
let paused = false;
let size = 18;

function draw() {
  // one line per sentence
  const lines = text.split(/(?<=[.!?])\s+/).filter(Boolean).slice(-8);
  box.replaceChildren(
    ...lines.map((line) => {
      const p = document.createElement("p");
      p.textContent = line;
      return p;
    }),
  );
  search();
}
function search() {
  const word = find.value.trim().toLowerCase();
  const hits = word ? text.toLowerCase().split(word).length - 1 : 0;
  q(".found").textContent = word ? `${hits} times` : "";
}

const captions = new Captions(
  (now) => {
    if (paused && SKIP_WHILE_PAUSED) return;
    text = now;
    if (!paused) draw();
  },
  (online) => (q(".status").textContent = online ? "Live from hall B" : "The hall is out of reach, trying again…"),
);

q(".pause").addEventListener("click", (e) => {
  paused = !paused;
  (e.currentTarget as HTMLButtonElement).textContent = paused ? "Continue" : "Pause";
  if (!paused) draw();
});
q(".size").addEventListener("click", (e) => {
  const step = Number((e.target as HTMLElement).dataset.step ?? 0);
  size = Math.min(30, Math.max(12, size + step * 2));
  box.style.fontSize = `${size}px`;
});
find.addEventListener("input", search);

interface Mark {
  id: number;
  at: string;
  label: string;
}
function addMark(m: Mark) {
  const li = document.createElement("li");
  li.textContent = `${m.at} ${m.label}`;
  q(".marks").append(li);
}
function trouble(message: string) {
  q(".trouble").innerHTML = message ? `<p role="alert">${message}</p>` : "";
}

const form = q<HTMLFormElement>("form.mark");
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const input = form.querySelector("input")!;
  const button = form.querySelector("button")!;
  const label = input.value.trim();
  if (!label || button.disabled) return;
  button.disabled = true;
  trouble("");
  try {
    const words = text ? text.split(/\s+/).length : 0;
    const res = await fetch("/api/marks", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ label, at: words ? "live" : "start" }) });
    if (!res.ok) throw new Error();
    addMark(await res.json());
    input.value = "";
  } catch {
    trouble("The bookmark was not kept.");
  } finally {
    button.disabled = false;
  }
});

async function loadMarks(again = 3): Promise<void> {
  try {
    const res = await fetch("/api/marks");
    if (!res.ok) throw new Error();
    const { items } = (await res.json()) as { items: Mark[] };
    items.forEach(addMark);
  } catch {
    if (again) setTimeout(() => loadMarks(again - 1), 1500);
  }
}

captions.open();
loadMarks();
