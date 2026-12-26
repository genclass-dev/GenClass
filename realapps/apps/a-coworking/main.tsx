import { createRoot } from "react-dom/client";
import { useEffect, useMemo, useState } from "react";
import { join, usePresence, type Person, type Whereabouts } from "./presence";

type View = "all" | "here" | "seat";
const VIEWS: [View, string][] = [["all", "Everybody"], ["here", "Here now"], ["seat", "By seat"]];
const STATES: [Whereabouts, string][] = [["here", "Here"], ["call", "On a call"], ["away", "Away"]];
const wording = Object.fromEntries(STATES) as Record<Whereabouts, string>;

function Row({ person }: { person: Person }) {
  return (
    <li className={`person ${person.state}`}>
      <b>{person.name}</b> {wording[person.state]}, {person.seat}
      {person.note && <q> {person.note}</q>}
    </li>
  );
}

function Me() {
  const me = usePresence((s) => s.people.you);
  const setMine = usePresence((s) => s.setMine);
  const [note, setNote] = useState("");
  if (!me) return null;
  return (
    <section className="me">
      <p>
        You are: {wording[me.state].toLowerCase()} {me.note && `(${me.note})`}
      </p>
      {STATES.map(([state, label]) => (
        <button key={state} type="button" className="state" aria-pressed={me.state === state} onClick={() => void setMine({ state })}>
          {label}
        </button>
      ))}
      <input name="note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="A word for the others" aria-label="Note" />
      <button
        type="button"
        className="set-note"
        onClick={() => {
          void setMine({ note: note.trim() });
          setNote("");
        }}
      >
        Set note
      </button>
    </section>
  );
}

function App() {
  const people = usePresence((s) => s.people);
  const headcount = usePresence((s) => s.headcount);
  const link = usePresence((s) => s.link);
  const problem = usePresence((s) => s.problem);
  const [view, setView] = useState<View>("all");
  useEffect(join, []);

  const others = useMemo(() => {
    const list = Object.values(people).filter((p) => p.id !== "you" && (view !== "here" || p.state !== "away"));
    return list.sort((a, b) => (view === "seat" ? a.seat.localeCompare(b.seat) : 0) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }, [people, view]);

  return (
    <main>
      <h1>Who is in</h1>
      <p className="count">
        {headcount} in the house{!link && " (not connected)"}
      </p>
      {problem && <p role="alert">{problem}</p>}
      <Me />
      <nav>
        {VIEWS.map(([v, label]) => (
          <button key={v} type="button" aria-pressed={v === view} onClick={() => setView(v)}>
            {label}
          </button>
        ))}
      </nav>
      <ul className="people">
        {others.map((p) => (
          <Row key={p.id} person={p} />
        ))}
      </ul>
    </main>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
