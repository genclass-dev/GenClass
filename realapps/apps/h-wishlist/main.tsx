// A wish list whose changes show before they are saved (React + TanStack Query). The server says little: 204 to a
// change, only an id to a new wish; "more" sends how much to add. Latent bugs by flag: a refused or failed change stays
// on the page, or is called saved.
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { QueryClient, QueryClientProvider, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { flag } from "../_shared/genclass";

type Wish = { id: number; name: string; qty: number; liked: boolean; note: string };
const ON_REFUSED = flag("onRefused", "roll-back");
const ON_ERROR = flag("onError", "roll-back");
const STALE = Number(flag("stale", 0));
type Say = (t: string) => void;

class Answer extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}
async function send(method: string, url: string, body?: unknown): Promise<unknown> {
  const r = await fetch(url, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  if (!r.ok) throw new Answer(r.status, (JSON.parse(text || "{}") as { message?: string }).message ?? "Something went wrong");
  return text ? JSON.parse(text) : null;
}

function useChange(say: Say) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (c: { method: string; path: string; body?: unknown; show: (w: Wish[]) => Wish[] }) => send(c.method, `/api/wishes${c.path}`, c.body),
    onMutate: (c) => {
      const before = qc.getQueryData<Wish[]>(["wishes"]);
      qc.setQueryData<Wish[]>(["wishes"], (w) => c.show(w ?? []));
      return { before };
    },
    onError: (e, _c, ctx) => {
      const how = e instanceof Answer && e.status < 500 ? ON_REFUSED : ON_ERROR;
      if (how === "roll-back") {
        qc.setQueryData(["wishes"], ctx?.before);
        say(e.message);
      } else if (how === "say-saved") say("Saved");
    },
    onSuccess: (_d, c) => {
      say("Saved");
      if (c.method === "POST") void qc.invalidateQueries({ queryKey: ["wishes"] });
    },
  });
}

function App() {
  const [note, say] = useState("");
  const [name, setName] = useState("");
  const q = useQuery({ queryKey: ["wishes"], staleTime: STALE, queryFn: async () => ((await send("GET", "/api/wishes")) as { items: Wish[] }).items });
  const change = useChange(say);
  const put = (id: number, body: object, show: (w: Wish) => Wish) => change.mutate({ method: "PATCH", path: `/${id}`, body, show: (l) => l.map((w) => (w.id === id ? show(w) : w)) });
  return (
    <main>
      <p role="status">{note}</p>
      <input name="wish" value={name} onChange={(e) => setName(e.target.value)} />
      <button className="add" disabled={!name.trim()} onClick={() => (change.mutate({ method: "POST", path: "", body: { name, qty: 1, liked: false, note: "" }, show: (l) => [...l, { id: -l.length, name: name.trim(), qty: 1, liked: false, note: "" }] }), setName(""))}>Add</button>
      {q.isError && <p role="alert">Could not load the list</p>}
      <ul>
        {(q.data ?? []).map((w) => (
          <li key={w.id}>
            <span>{w.name} x{w.qty}</span>
            <button className="like" aria-pressed={w.liked} onClick={() => put(w.id, { liked: !w.liked }, (x) => ({ ...x, liked: !x.liked }))}>Like</button>
            <button className="more" onClick={() => put(w.id, { delta: 1 }, (x) => ({ ...x, qty: x.qty + 1 }))}>One more</button>
            <button className="remove" onClick={() => change.mutate({ method: "DELETE", path: `/${w.id}`, show: (l) => l.filter((x) => x.id !== w.id) })}>Remove</button>
          </li>
        ))}
      </ul>
    </main>
  );
}
createRoot(document.getElementById("app")!).render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: 1 }, mutations: { networkMode: "always" } } })}><App /></QueryClientProvider>);
