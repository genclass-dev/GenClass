// Parent portal: permission slips for two children and how the school may reach the family
// (React 19, Redux Toolkit Query with optimistic cache patches).
import { createRoot } from "react-dom/client";
import { useEffect, useRef } from "react";
import { configureStore, createSlice, type PayloadAction } from "@reduxjs/toolkit";
import { createApi, fetchBaseQuery, retry, setupListeners, type FetchBaseQueryError } from "@reduxjs/toolkit/query/react";
import { Provider, useDispatch, useSelector } from "react-redux";
import { genclassEnhancer } from "@genclass/runtime/redux";
import { devtools, flag, rt } from "../_shared/genclass";

type Slip = { id: number; child: string; title: string; topic: string; granted: boolean; askedBy: string };
type Contact = { email: boolean; sms: boolean; letters: boolean; quietAfter: string };

const REREAD = flag("reread", "after-error") as "after-error" | "always" | "on-focus";
const SWITCHES = flag("switches", "busy") as "busy" | "last-wins" | "free";
const RETRIES = Number(flag("retries", 0));
const CONTACT = flag("contact", "patch") as "patch" | "put";
const ON_REFUSED = flag("onRefused", "undo") as "undo" | "leave" | "ignore";

const ui = createSlice({
  name: "view",
  initialState: { child: "Both", note: "" },
  reducers: {
    childPicked: (s, a: PayloadAction<string>) => void (s.child = a.payload),
    noted: (s, a: PayloadAction<string>) => void (s.note = a.payload),
  },
});

function explain(err: unknown, what: string): string {
  const e = err as FetchBaseQueryError | undefined;
  const body = e && "data" in e ? (e.data as { error?: string; message?: string } | undefined) : undefined;
  if (e && typeof e.status === "number" && e.status < 500) return `${what}: ${body?.message ?? body?.error ?? "the school did not accept this"}`;
  return `${what} was not saved. Please try again.`;
}

const base = fetchBaseQuery({ baseUrl: "/api", timeout: 10000 });
// only server trouble is worth another try; an answer like "not allowed" is final
const withRetry = retry(
  async (args: Parameters<typeof base>[0], api, extra) => {
    const r = await base(args, api, extra ?? {});
    if (r.error && typeof r.error.status === "number" && r.error.status < 500) retry.fail(r.error);
    return r;
  },
  { maxRetries: RETRIES, backoff: async (n) => new Promise((done) => setTimeout(done, 500 * (n + 1))) },
);

const portalApi = createApi({
  reducerPath: "portalApi",
  baseQuery: withRetry,
  tagTypes: ["Slips", "Contact"],
  refetchOnFocus: REREAD === "on-focus",
  endpoints: (b) => ({
    slips: b.query<Slip[], void>({ query: () => "/consents?limit=50", transformResponse: (r: { data: Slip[] }) => r.data ?? [], providesTags: ["Slips"] }),
    contact: b.query<Contact, void>({ query: () => "/docs/contact", providesTags: ["Contact"] }),
    answerSlip: b.mutation<Slip, Slip & { was: boolean }>({
      query: ({ id, granted }) => ({ url: `/consents/${id}`, method: "PATCH", body: { granted } }),
      invalidatesTags: (_r, err) => (REREAD === "always" || (REREAD === "after-error" && err && ON_REFUSED === "undo") ? ["Slips"] : []),
      async onQueryStarted(slip, { dispatch, queryFulfilled }) {
        const patch = dispatch(
          portalApi.util.updateQueryData("slips", undefined, (draft) => {
            const mine = draft.find((s) => s.id === slip.id);
            if (mine) mine.granted = slip.granted;
          }),
        );
        try {
          await queryFulfilled;
        } catch (e) {
          if (ON_REFUSED === "undo") patch.undo();
          if (ON_REFUSED !== "ignore") dispatch(ui.actions.noted(explain((e as { error?: unknown }).error, `“${slip.title}” for ${slip.child}`)));
        }
      },
    }),
    saveContact: b.mutation<Contact, { change: Partial<Contact>; full: Contact }>({
      query: ({ change, full }) => (CONTACT === "patch" ? { url: "/docs/contact", method: "PATCH", body: change } : { url: "/docs/contact", method: "PUT", body: { ...full, ...change } }),
      async onQueryStarted({ change }, { dispatch, queryFulfilled }) {
        const patch = dispatch(portalApi.util.updateQueryData("contact", undefined, (draft) => void Object.assign(draft, change)));
        try {
          await queryFulfilled;
        } catch (e) {
          if (ON_REFUSED === "undo") patch.undo();
          if (ON_REFUSED !== "ignore") dispatch(ui.actions.noted(explain((e as { error?: unknown }).error, "Your contact choice")));
        }
      },
    }),
  }),
});
const { useSlipsQuery, useContactQuery, useAnswerSlipMutation, useSaveContactMutation } = portalApi;

const store = configureStore({
  reducer: { [portalApi.reducerPath]: portalApi.reducer, view: ui.reducer },
  middleware: (getDefault) => getDefault().concat(portalApi.middleware),
  devTools: devtools,
  enhancers: (getDefault) => getDefault().concat(genclassEnhancer(rt, { name: "portal" })),
});
setupListeners(store.dispatch);
type RootState = ReturnType<typeof store.getState>;

function SlipRow({ slip }: { slip: Slip }) {
  const dispatch = useDispatch();
  const [answer, { isLoading }] = useAnswerSlipMutation();
  const running = useRef<{ abort(): void } | null>(null);
  const change = (granted: boolean) => {
    dispatch(ui.actions.noted(""));
    if (SWITCHES === "last-wins") running.current?.abort();
    running.current = answer({ ...slip, granted, was: slip.granted });
  };
  return (
    <li className="slip">
      <label>
        <input type="checkbox" checked={slip.granted} disabled={SWITCHES === "busy" && isLoading} onChange={(e) => change(e.target.checked)} />
        {slip.title}
      </label>
      <small>
        {slip.child} · {slip.topic} · asked by {slip.askedBy}
      </small>{" "}
      <b>{slip.granted ? "Allowed" : "Not allowed"}</b>
    </li>
  );
}

function ContactForm() {
  const { data, isError } = useContactQuery();
  const [save, { isLoading }] = useSaveContactMutation();
  if (isError && !data) return <p>Contact choices are not available.</p>;
  if (!data) return <p>…</p>;
  const set = (change: Partial<Contact>) => void save({ change, full: data });
  const off = SWITCHES === "busy" && isLoading;
  return (
    <fieldset className="contact" disabled={off}>
      <legend>How we reach you</legend>
      {(["email", "sms", "letters"] as const).map((k) => (
        <label key={k}>
          <input type="checkbox" name={k} checked={!!data[k]} onChange={(e) => set({ [k]: e.target.checked })} /> {k === "sms" ? "Text message" : k === "email" ? "E-mail" : "Paper letters"} {data[k] ? "on" : "off"}
        </label>
      ))}
      <label>
        No messages after{" "}
        <select name="quietAfter" value={data.quietAfter} onChange={(e) => set({ quietAfter: e.target.value })}>
          {["18:00", "19:00", "20:00", "21:00"].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <p>Quiet from {data.quietAfter}</p>
    </fieldset>
  );
}

function Portal() {
  const dispatch = useDispatch();
  const { child, note } = useSelector((s: RootState) => s.view);
  const { data: slips = [], isLoading, isError, refetch } = useSlipsQuery(undefined, { pollingInterval: 25000 });
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => dispatch(ui.actions.noted("")), 6000);
    return () => clearTimeout(t);
  }, [note, dispatch]);
  const shown = slips.filter((s) => child === "Both" || s.child === child);
  const open = shown.filter((s) => !s.granted).length;
  return (
    <main>
      <h1>Permissions</h1>
      <nav>
        {["Both", "Mila", "Theo"].map((c) => (
          <button key={c} className="child" aria-current={c === child} onClick={() => dispatch(ui.actions.childPicked(c))}>
            {c}
          </button>
        ))}
      </nav>
      {note && <div className="toast toast--bad">{note}</div>}
      {isLoading && <p className="skeleton">Fetching slips from the school office</p>}
      {isError && slips.length === 0 && (
        <p role="alert">
          The office does not answer. <button onClick={() => void refetch()}>Ask again</button>
        </p>
      )}
      <p className="tally">
        {shown.length - open} allowed, {open} not allowed
      </p>
      <ul>
        {shown.map((s) => (
          <SlipRow key={s.id} slip={s} />
        ))}
      </ul>
      <ContactForm />
    </main>
  );
}

createRoot(document.getElementById("app")!).render(
  <Provider store={store}>
    <Portal />
  </Provider>,
);
