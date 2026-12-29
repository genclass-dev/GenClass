// Live commentary over EventSource: the server sends every line since the beginning, then new ones; the browser connects
// again by itself. A second one carries the score. Latent bugs by flag: lines appended without looking at their number,
// a score that adds one per message.
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { flag } from "../_shared/genclass";

type Line = { seq: number; ts: number; item: { id: string; minute: number; text: string } };
const APPEND = flag("append", "by-seq");
const GOALS = flag("goals", "value");

function App() {
  const [lines, setLines] = useState<Line[]>([]);
  const [goals, setGoals] = useState(0);
  const [short, setShort] = useState(false);
  const [lost, setLost] = useState(false);
  useEffect(() => {
    const es = new EventSource("/api/events/commentary");
    es.addEventListener("created", (e) => {
      const l = JSON.parse((e as MessageEvent).data) as Line;
      setLines((x) => (APPEND === "blind" ? [...x, l] : x.some((y) => y.seq === l.seq) ? x : [...x, l].sort((a, b) => a.seq - b.seq)));
    });
    es.onopen = () => setLost(false);
    es.onerror = () => setLost(true);
    const score = new EventSource("/api/events/counters/goals");
    score.onmessage = (e) => {
      const m = JSON.parse(JSON.parse(e.data).data) as { type: string; value?: number; items?: { value: number }[] };
      if (m.type === "snapshot") setGoals(m.items![0]!.value);
      else setGoals((g) => (GOALS === "value" ? m.value! : g + 1));
    };
    return () => {
      es.close();
      score.close();
    };
  }, []);
  return (
    <main>
      <h1>Goals: {goals}</h1>
      <nav>
        <button onClick={() => setShort(false)} aria-pressed={!short}>All</button>
        <button onClick={() => setShort(true)} aria-pressed={short}>Short</button>
      </nav>
      {lost && <p className="lost">Connecting again</p>}
      <ol>{(short ? lines.slice(-5) : lines).map((l, i) => <li key={i}>{l.item.minute}' {l.item.text}</li>)}</ol>
    </main>
  );
}
createRoot(document.getElementById("app")!).render(<App />);
