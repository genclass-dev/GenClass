// The pattern library of a knitting club: members give hearts and keep a personal "to knit" queue
// (React 19, TanStack Query, fetch).
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { QueryClient, QueryClientProvider, keepPreviousData, useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { flag } from "../_shared/genclass";

type Pattern = { id: number; title: string; designer: string; weight: string; meters: number; hearts: number; hearted: boolean; queued: boolean };
type Page = { results: Pattern[]; count: number };
type Change = { pattern: Pattern; path: string; init: RequestInit; apply: (p: Pattern) => Pattern; revert: (p: Pattern) => Pattern };

const REFETCHES = flag("refetches", "cancel") as "cancel" | "leave";
const UNDO = flag("undo", "fields") as "fields" | "snapshot";
const AFTER = flag("after", "last-one-refetches") as "last-one-refetches" | "use-answer" | "refetch";
const PRESSES = flag("presses", "in-order") as "in-order" | "lock" | "free";
const RETRY = Number(flag("retry", 0));
const ON_REFUSED = flag("onRefused", "undo") as "undo" | "keep" | "quiet";

const WEIGHTS = ["any", "lace", "DK", "worsted", "bulky"];
const ALL = ["patterns"] as const;
const QUEUE = ["patterns", "queue"] as const;

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 8000, retry: 1 }, mutations: { retry: RETRY, retryDelay: 700 } } });

class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, init);
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
    throw new ApiError(res.status, body?.message ?? body?.error ?? `The library answered ${res.status}`);
  }
  return (await res.json()) as T;
}

/** Put a changed pattern into one cached list; the queue only holds queued ones. */
function withPattern(key: QueryKey, page: Page | undefined, id: number, change: (p: Pattern) => Pattern, known: Pattern): Page | undefined {
  if (!page) return page;
  const has = page.results.some((p) => p.id === id);
  let results = page.results.map((p) => (p.id === id ? change(p) : p));
  if (key[1] === "queue") {
    if (!has) results = [...results, change(known)];
    results = results.filter((p) => p.queued);
  }
  return { ...page, results, count: results.length };
}

function patchLists(qc: QueryClient, pattern: Pattern, change: (p: Pattern) => Pattern) {
  for (const [key, page] of qc.getQueriesData<Page>({ queryKey: ALL })) qc.setQueryData<Page>(key, withPattern(key, page, pattern.id, change, pattern));
}

function usePatternChange(id: number, onProblem: (text: string) => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ["pattern-change"],
    ...(PRESSES === "in-order" ? { scope: { id: `pattern-${id}` } } : {}),
    mutationFn: (c: Change) => request<Pattern>(c.path, c.init),
    onMutate: async (c) => {
      onProblem("");
      if (REFETCHES === "cancel") await qc.cancelQueries({ queryKey: ALL });
      const before = qc.getQueriesData<Page>({ queryKey: ALL });
      patchLists(qc, c.pattern, c.apply);
      return { before };
    },
    onError: (err, c, ctx) => {
      if (ON_REFUSED === "quiet") return;
      if (ON_REFUSED === "undo") {
        if (UNDO === "snapshot") ctx?.before.forEach(([key, page]) => qc.setQueryData(key, page));
        else patchLists(qc, c.pattern, c.revert);
      }
      onProblem(err instanceof ApiError && err.status < 500 ? `“${c.pattern.title}”: ${err.message}` : `“${c.pattern.title}” could not be updated just now.`);
    },
    onSuccess: (saved, c) => {
      if (AFTER === "use-answer" && qc.isMutating({ mutationKey: ["pattern-change"] }) <= 1) patchLists(qc, c.pattern, (p) => ({ ...p, hearts: saved.hearts ?? p.hearts, hearted: saved.hearted ?? p.hearted, queued: saved.queued ?? p.queued }));
      if (AFTER === "refetch") void qc.invalidateQueries({ queryKey: ALL });
      if (AFTER === "last-one-refetches" && qc.isMutating({ mutationKey: ["pattern-change"] }) === 1) void qc.invalidateQueries({ queryKey: ALL });
    },
  });
}

const heartChange = (p: Pattern): Change => {
  const next = !p.hearted;
  const by = next ? 1 : -1;
  return {
    pattern: p,
    path: `/patterns/${p.id}/${next ? "love" : "unlove"}`,
    init: { method: "POST" },
    apply: (x) => ({ ...x, hearted: next, hearts: x.hearts + by }),
    revert: (x) => ({ ...x, hearted: !next, hearts: x.hearts - by }),
  };
};
const queueChange = (p: Pattern): Change => ({
  pattern: p,
  path: `/patterns/${p.id}`,
  init: { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ queued: !p.queued }) },
  apply: (x) => ({ ...x, queued: !p.queued }),
  revert: (x) => ({ ...x, queued: p.queued }),
});

function PatternCard({ p, onProblem }: { p: Pattern; onProblem: (t: string) => void }) {
  const change = usePatternChange(p.id, onProblem);
  const locked = PRESSES === "lock" && change.isPending;
  return (
    <article className="card">
      <h3>{p.title}</h3>
      <p>
        {p.designer} · {p.weight} · {p.meters} m
      </p>
      <button className="heart" aria-pressed={p.hearted} disabled={locked} onClick={() => change.mutate(heartChange(p))}>
        {p.hearted ? "♥" : "♡"} {p.hearts}
      </button>
      <button className="queue" disabled={locked} onClick={() => change.mutate(queueChange(p))}>
        {p.queued ? "In my queue" : "Add to queue"}
      </button>
    </article>
  );
}

function QueueRow({ p, onProblem }: { p: Pattern; onProblem: (t: string) => void }) {
  const change = usePatternChange(p.id, onProblem);
  return (
    <li>
      {p.title}{" "}
      <button className="unqueue" aria-label={`Take ${p.title} out of the queue`} disabled={PRESSES === "lock" && change.isPending} onClick={() => change.mutate(queueChange(p))}>
        ×
      </button>
    </li>
  );
}

function Library() {
  const [weight, setWeight] = useState("any");
  const [problem, setProblem] = useState("");
  const list = useQuery({
    queryKey: [...ALL, "list", weight],
    queryFn: ({ signal }) => request<Page>(`/patterns?limit=40${weight === "any" ? "" : `&weight=${weight}`}`, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: (q) => (q.state.data?.results.length ? 20000 : 4000),
  });
  const queue = useQuery({ queryKey: QUEUE, queryFn: ({ signal }) => request<Page>("/patterns?queued=true&limit=40", { signal }) });
  const queued = queue.data?.results ?? [];
  return (
    <main>
      <h1>Stitch &amp; Co pattern library</h1>
      <label>
        Yarn weight{" "}
        <select name="weight" value={weight} onChange={(e) => setWeight(e.target.value)}>
          {WEIGHTS.map((w) => (
            <option key={w}>{w}</option>
          ))}
        </select>
      </label>
      {problem && <p role="alert">{problem}</p>}
      {list.isError && !list.data && <p role="alert">The library is closed for a moment. We will try again.</p>}
      <section className={list.isPlaceholderData ? "grid dimmed" : "grid"} aria-busy={list.isPending}>
        {list.isPending ? <p>Unrolling the shelves…</p> : (list.data?.results ?? []).map((p) => <PatternCard key={p.id} p={p} onProblem={setProblem} />)}
      </section>
      <aside className="my-queue">
        <h2>To knit ({queued.length})</h2>
        <ul>
          {queued.map((p) => (
            <QueueRow key={p.id} p={p} onProblem={setProblem} />
          ))}
        </ul>
        <p>{queued.reduce((m, p) => m + p.meters, 0)} m of yarn needed</p>
      </aside>
    </main>
  );
}

createRoot(document.getElementById("app")!).render(
  <QueryClientProvider client={queryClient}>
    <Library />
  </QueryClientProvider>,
);
