// Packing list for a camping trip, one table per bag (React 19: useOptimistic, form actions, transitions).
import { createRoot } from "react-dom/client";
import { useEffect, useOptimistic, useRef, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";
import { flag } from "../_shared/genclass";

type Thing = { id: number; label: string; bag: string; carrier: string; packed: boolean; onItsWay?: boolean };
type Step = { kind: "patch"; ids: number[]; part: Partial<Thing> } | { kind: "add"; thing: Thing } | { kind: "drop"; id: number };

const KEEP = flag("keep", "merge") as "merge" | "read-again";
const ORDER = flag("order", "line") as "line" | "together";
const ADD_BUTTON = flag("addButton", "form-status") as "form-status" | "open";
const WHOLE_BAG = flag("wholeBag", "per-thing") as "per-thing" | "assume-all";
const ON_REFUSED = flag("onRefused", "tell") as "tell" | "pretend" | "silent";
const BAGS = ["Trailer", "Kitchen crate", "Duffel"];

function step(things: Thing[], s: Step): Thing[] {
  switch (s.kind) {
    case "patch":
      return things.map((t) => (s.ids.includes(t.id) ? { ...t, ...s.part } : t));
    case "add":
      return [...things, s.thing];
    case "drop":
      return things.filter((t) => t.id !== s.id);
  }
}

async function send(method: string, path: string, body?: unknown) {
  const res = await fetch(`/api/things${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(res.status < 500 ? answer?.message ?? answer?.error ?? "That is not allowed" : "The list could not be saved");
  return answer;
}

function AddButton() {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={ADD_BUTTON === "form-status" && pending}>
      {pending ? "Adding…" : "Add"}
    </button>
  );
}

function PackingList() {
  const [things, setThings] = useState<Thing[] | null>(null);
  const [shown, showEarly] = useOptimistic(things ?? [], step);
  const [note, setNote] = useState("");
  const [busy, startTransition] = useTransition();
  const [bag, setBag] = useState(BAGS[0]!);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  const reads = useRef(0);
  const temp = useRef(0);

  async function readAgain() {
    const read = ++reads.current;
    const fresh = (await send("GET", "?limit=80")) as Thing[];
    if (read === reads.current) startTransition(() => setThings(fresh));
    return fresh.length;
  }
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const first = () =>
      void readAgain()
        .catch(() => 0)
        .then((n) => n || (timer = setTimeout(first, 3000)));
    first();
    const onFocus = () => void readAgain().catch(() => {});
    window.addEventListener("focus", onFocus);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  /** Show `s` at once, send it, then make it part of the list for good. */
  async function act(s: Step, request: () => Promise<Step | void>, sorry: string) {
    showEarly(s);
    setNote("");
    reads.current++;
    const turn = ORDER === "line" ? line.current.then(request, request) : request();
    line.current = turn;
    try {
      const final = (await turn) ?? s;
      if (KEEP === "read-again") await readAgain();
      else startTransition(() => setThings((t) => step(t ?? [], final)));
    } catch (e) {
      if (ON_REFUSED === "pretend") startTransition(() => setThings((t) => step(t ?? [], s)));
      if (ON_REFUSED !== "silent") startTransition(() => setNote(`${sorry}: ${(e as Error).message === "Failed to fetch" ? "no connection" : (e as Error).message}.`));
    }
  }

  const pack = (t: Thing) =>
    startTransition(() =>
      act(
        { kind: "patch", ids: [t.id], part: { packed: !t.packed } },
        async () => void (await send("PATCH", `/${t.id}`, { packed: !t.packed })),
        `${t.label} stays ${t.packed ? "packed" : "unpacked"}`,
      ),
    );
  const leave = (t: Thing) => startTransition(() => act({ kind: "drop", id: t.id }, async () => void (await send("DELETE", `/${t.id}`)), `${t.label} is still on the list`));
  const wholeBag = (name: string) => {
    const ids = shown.filter((t) => t.bag === name && !t.packed && !t.onItsWay).map((t) => t.id);
    if (!ids.length) return;
    startTransition(() =>
      act(
        { kind: "patch", ids, part: { packed: true } },
        async () => {
          const { results } = (await send("POST", "/bulk", { ids, op: "patch", patch: { packed: true } })) as { results: { id: number; ok: boolean }[] };
          const missed = results.filter((r) => !r.ok).length;
          if (WHOLE_BAG === "assume-all" || !missed) return;
          startTransition(() => setNote(`${missed} of ${ids.length} in the ${name.toLowerCase()} could not be ticked off.`));
          return { kind: "patch", ids: results.filter((r) => r.ok).map((r) => r.id), part: { packed: true } };
        },
        `The ${name.toLowerCase()} was not ticked off`,
      ),
    );
  };
  async function add(form: FormData) {
    const label = String(form.get("label") ?? "").trim();
    if (!label) return;
    const fresh = { label, bag, carrier: "Lotte", packed: false };
    const mine: Thing = { ...fresh, id: -++temp.current, onItsWay: true };
    await act({ kind: "add", thing: mine }, async () => ({ kind: "add", thing: (await send("POST", "", fresh)) as Thing }), `${label} was not added`);
  }

  const left = shown.filter((t) => !t.packed).length;
  return (
    <main>
      <h1>Three nights by the river</h1>
      <p>
        {things ? `${left} things left to pack` : "Reading the list…"} {busy && <i>saving</i>}
      </p>
      <div role="status" className={note ? "bad" : ""}>
        {note}
      </div>
      <form action={add}>
        <input name="label" placeholder="Something we forgot" />
        <select name="bag" value={bag} onChange={(e) => setBag(e.target.value)}>
          {BAGS.map((b) => (
            <option key={b}>{b}</option>
          ))}
        </select>
        <AddButton />
      </form>
      {BAGS.map((name) => (
        <section key={name} className="bag">
          <h2>{name}</h2> <button className="whole" onClick={() => wholeBag(name)}>{`All in: ${name}`}</button>
          <table>
            <tbody>
              {shown
                .filter((t) => t.bag === name)
                .map((t) => (
                  <tr key={t.id} className="thing">
                    <td>{t.label}</td>
                    <td>{t.onItsWay ? "being added" : t.carrier}</td>
                    <td>
                      <button className="pack" disabled={t.onItsWay} onClick={() => pack(t)}>
                        {t.packed ? "Packed" : "Pack"}
                      </button>{" "}
                      <button className="leave" disabled={t.onItsWay} onClick={() => leave(t)}>
                        Leave at home
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>
      ))}
    </main>
  );
}

createRoot(document.getElementById("app")!).render(<PackingList />);
