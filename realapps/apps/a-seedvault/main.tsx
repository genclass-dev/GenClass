// Seed vault register: open an accession to see its latest germination test, recheck it, or record a new test.
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { flag } from "../_shared/genclass";
import { request } from "./request";

interface Accession {
  id: string;
  crop: string;
  species: string;
  origin: string;
  shelf: string;
  grams: number;
}
interface Viability {
  id: string;
  percent: number;
  sown: number;
  tested: string;
  by: string;
}
type Entry = { ticket: number; state: "loading" | "ready" | "failed"; test?: Viability; why?: string };

const DETAILS = flag<"perRow" | "onePane" | "onePaneUnchecked">("details", "perRow");
const AGAIN = flag<"newest" | "abort" | "arrival">("again", "newest");
const REOPEN = flag<"remembered" | "revalidate">("reopen", "remembered");
const RECORD = flag<"fromAnswer" | "assumed">("record", "fromAnswer");

interface State {
  list: Accession[] | null;
  listError: string | null;
  open: string[];
  /** Tests by accession; with one pane, everything lives under "pane". */
  tests: Record<string, Entry>;
  paneOf: string | null;
}
type Action =
  | { type: "listed"; list: Accession[] }
  | { type: "listFailed"; why: string }
  | { type: "toggled"; id: string }
  | { type: "asked"; id: string; ticket: number }
  | { type: "answered"; id: string; ticket: number; test: Viability }
  | { type: "failed"; id: string; ticket: number; why: string }
  | { type: "recorded"; id: string; test: Viability };

const slot = (id: string) => (DETAILS === "perRow" ? id : "pane");

function reducer(s: State, a: Action): State {
  switch (a.type) {
    case "listed":
      return { ...s, list: a.list, listError: null };
    case "listFailed":
      return { ...s, listError: a.why };
    case "toggled": {
      const closing = s.open.includes(a.id);
      if (DETAILS === "perRow") return { ...s, open: closing ? s.open.filter((x) => x !== a.id) : [...s.open, a.id] };
      return { ...s, open: closing ? [] : [a.id], paneOf: closing ? null : a.id };
    }
    case "asked": {
      const prev = s.tests[slot(a.id)];
      const keep = DETAILS === "perRow" ? prev?.test : undefined;
      return { ...s, tests: { ...s.tests, [slot(a.id)]: { ticket: a.ticket, state: "loading", test: keep } } };
    }
    case "answered":
    case "failed": {
      const entry = s.tests[slot(a.id)];
      if (DETAILS === "onePane" && s.paneOf !== a.id) return s;
      if (AGAIN === "newest" && DETAILS !== "onePaneUnchecked" && entry && entry.ticket !== a.ticket) return s;
      const next: Entry = a.type === "answered" ? { ticket: a.ticket, state: "ready", test: a.test } : { ticket: a.ticket, state: "failed", why: a.why, test: entry?.test };
      return { ...s, tests: { ...s.tests, [slot(a.id)]: next } };
    }
    case "recorded": {
      if (DETAILS !== "perRow" && s.paneOf !== a.id) return s;
      const entry = s.tests[slot(a.id)];
      return { ...s, tests: { ...s.tests, [slot(a.id)]: { ticket: entry?.ticket ?? 0, state: "ready", test: a.test } } };
    }
  }
}

function RecordForm({ test, onRecorded }: { test: Viability; onRecorded: (t: Viability) => void }) {
  const [sprouted, setSprouted] = useState("");
  const [status, setStatus] = useState<"idle" | "saving" | string>("idle");
  const save = () => {
    const n = Number(sprouted);
    if (!sprouted || Number.isNaN(n) || status === "saving") return;
    const percent = Math.min(100, Math.round((n / test.sown) * 100));
    setStatus("saving");
    request<Viability>("PATCH", `/api/viability/${test.id}`, { percent, by: "You" }, (why, saved) => {
      if (why) return setStatus(why);
      setStatus("idle");
      setSprouted("");
      onRecorded(RECORD === "fromAnswer" ? saved! : { ...test, percent, by: "You" });
    });
  };
  return (
    <span className="record">
      <input name="sprouted" inputMode="numeric" value={sprouted} onChange={(e) => setSprouted(e.target.value)} aria-label={`Sprouted of ${test.sown}`} />
      <button type="button" className="save" disabled={status === "saving"} onClick={save}>
        Record
      </button>
      {status !== "idle" && status !== "saving" && <span role="alert">Not recorded: {status}</span>}
    </span>
  );
}

function Vault() {
  const [s, dispatch] = useReducer(reducer, { list: null, listError: null, open: [], tests: {}, paneOf: null });
  const tickets = useRef(0);
  const running = useRef(new Map<string, { cancel(): void }>());

  const loadList = useCallback((attempt: number) => {
    request<Accession[]>("GET", "/api/accessions?sort=crop", undefined, (why, list) => {
      if (list) return dispatch({ type: "listed", list });
      dispatch({ type: "listFailed", why: why! });
      if (attempt < 5) setTimeout(() => loadList(attempt + 1), 1000 * attempt);
    });
  }, []);
  useEffect(() => loadList(1), [loadList]);

  const check = (id: string) => {
    const ticket = ++tickets.current;
    if (AGAIN === "abort") running.current.get(slot(id))?.cancel();
    dispatch({ type: "asked", id, ticket });
    const handle = request<Viability>("GET", `/api/viability/${id}`, undefined, (why, test) => dispatch(test ? { type: "answered", id, ticket, test } : { type: "failed", id, ticket, why: why! }));
    running.current.set(slot(id), handle);
  };
  const toggle = (id: string) => {
    const opening = !s.open.includes(id);
    dispatch({ type: "toggled", id });
    if (opening && (DETAILS !== "perRow" || REOPEN === "revalidate" || s.tests[id]?.state !== "ready")) check(id);
  };

  if (!s.list) return s.listError ? <p role="alert">Cannot list the accessions: {s.listError}</p> : <p>Opening the vault…</p>;
  return (
    <main>
      <h1>Seed vault</h1>
      <button type="button" className="recheck-all" disabled={s.open.length === 0} onClick={() => s.open.forEach(check)}>
        Recheck open ({s.open.length})
      </button>
      <ul>
        {s.list.map((a) => {
          const open = s.open.includes(a.id);
          const entry = s.tests[slot(a.id)];
          return (
            <li key={a.id} className="accession">
              <button type="button" className="toggle" aria-expanded={open} onClick={() => toggle(a.id)}>
                {a.crop}
              </button>{" "}
              <i>{a.species}</i>, {a.origin}, shelf {a.shelf}, {a.grams} g
              {open && entry && (
                <div className="test">
                  {entry.test ? (
                    <p>
                      {entry.test.percent}% germinated ({entry.test.by}, {entry.test.tested}){entry.state === "loading" && " · checking"}
                    </p>
                  ) : (
                    entry.state === "loading" && <p>Reading the last test…</p>
                  )}
                  {entry.state === "failed" && <p role="alert">Could not read the test: {entry.why}</p>}
                  <button type="button" className="recheck" onClick={() => check(a.id)}>
                    Recheck
                  </button>
                  {entry.test && <RecordForm key={entry.test.id} test={entry.test} onRecorded={(test) => dispatch({ type: "recorded", id: a.id, test })} />}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </main>
  );
}

createRoot(document.getElementById("app")!).render(<Vault />);
