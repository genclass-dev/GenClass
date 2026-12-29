// Herbarium catalogue: search the digitised specimens by taxon, collector or locality and open a sheet beside the list.
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import { flag } from "../_shared/genclass";

interface Specimen {
  id: number;
  barcode: string;
  taxon: string;
  family: string;
  collector: string;
  locality: string;
  year: number;
  sheets: number;
  remark: string;
}
interface Hits {
  results: Specimen[];
  count: number;
}

const LOOKUP = flag<"cleanup" | "abort" | "answerFor" | "plain">("lookup", "cleanup");
const PAUSE = flag("pauseMs", 250);
const SHEET = flag<"cleanup" | "plain">("sheet", "cleanup");
const WHILE_LOADING = flag<"keep" | "blank">("whileLoading", "keep");
const FAMILIES = ["Fagaceae", "Rosaceae", "Lamiaceae", "Cyperaceae"];
const NOTHING: Hits = { results: [], count: 0 };

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(res.status === 429 ? "Too many searches, wait a moment." : `The catalogue answered ${res.status}.`);
  return (await res.json()) as T;
}

/** The value once it has been still for `ms`. */
function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    if (ms === 0) return;
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return ms === 0 ? value : settled;
}

function useSpecimens(term: string, family: string) {
  const [hits, setHits] = useState<Hits>(NOTHING);
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<string | null>(null);
  const query = new URLSearchParams({ q: term.trim(), family, sort: "taxon", limit: "10" }).toString();

  const wanted = useRef(query);
  wanted.current = query;

  useEffect(() => {
    let current = true;
    const ctl = LOOKUP === "abort" ? new AbortController() : null;
    setLoading(true);
    setProblem(null);
    if (WHILE_LOADING === "blank") setHits(NOTHING);
    getJson<Hits>(`/api/specimens?${query}`, ctl?.signal)
      .then((found) => {
        if ((LOOKUP === "cleanup" && !current) || (LOOKUP === "answerFor" && wanted.current !== query)) return;
        setHits({ results: found.results ?? [], count: found.count ?? 0 });
        setLoading(false);
      })
      .catch((e: Error) => {
        if (e.name === "AbortError" || (LOOKUP === "cleanup" && !current) || (LOOKUP === "answerFor" && wanted.current !== query)) return;
        setProblem(e.message);
        setLoading(false);
      });
    return () => {
      current = false;
      ctl?.abort();
    };
  }, [query]);

  return { hits, loading, problem };
}

function SheetPane({ id, onClose }: { id: number; onClose: () => void }) {
  const [specimen, setSpecimen] = useState<Specimen | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    setFailed(false);
    setSpecimen(null);
    getJson<Specimen>(`/api/specimens/${id}`).then(
      (s) => (current || SHEET === "plain") && setSpecimen(s),
      () => (current || SHEET === "plain") && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [id]);
  return (
    <aside className="sheet">
      <button type="button" className="close" onClick={onClose}>
        Close
      </button>
      {failed && <p role="alert">The sheet could not be opened.</p>}
      {!specimen && !failed && <p className="muted">Fetching the sheet…</p>}
      {specimen && (
        <>
          <h2>{specimen.taxon}</h2>
          <dl>
            <dt>Barcode</dt>
            <dd>{specimen.barcode}</dd>
            <dt>Collected</dt>
            <dd>
              {specimen.locality}, {specimen.year}, by {specimen.collector}
            </dd>
            <dt>Sheets</dt>
            <dd>{specimen.sheets}</dd>
          </dl>
          {specimen.remark && <p className="remark">{specimen.remark}</p>}
        </>
      )}
    </aside>
  );
}

function Catalogue() {
  const [term, setTerm] = useState("");
  const [family, setFamily] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const settledTerm = useSettled(term, PAUSE);
  const { hits, loading, problem } = useSpecimens(settledTerm, family);
  return (
    <main>
      <h1>Herbarium</h1>
      <form role="search" onSubmit={(e) => e.preventDefault()}>
        <input name="term" value={term} placeholder="Taxon, collector or place" aria-label="Search" onChange={(e) => setTerm(e.target.value)} />
        <select name="family" value={family} aria-label="Family" onChange={(e) => setFamily(e.target.value)}>
          <option value="">Every family</option>
          {FAMILIES.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </form>
      {problem ? <p role="alert">{problem}</p> : <p className="tally">{loading ? "Searching…" : `${hits.count} specimens`}</p>}
      <table className="hits">
        <tbody>
          {hits.results.map((s) => (
            <tr key={s.id}>
              <td>
                <i>{s.taxon}</i>
              </td>
              <td>{s.locality}</td>
              <td>{s.year}</td>
              <td>{s.collector}</td>
              <td>
                <button type="button" className="sheet" onClick={() => setOpenId(s.id)}>
                  Sheet
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {openId !== null && <SheetPane id={openId} onClose={() => setOpenId(null)} />}
    </main>
  );
}

createRoot(document.getElementById("app")!).render(<Catalogue />);
