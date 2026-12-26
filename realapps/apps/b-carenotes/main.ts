// The family thread of a care home resident: read what the nurses write, answer, say thanks, announce a visit
// (RxJS streams folded into one state, rxjs/ajax, EventSource, plain DOM).
import { EMPTY, Observable, Subject, defer, fromEvent, groupBy, map, merge, mergeMap, concatMap, exhaustMap, catchError, of, retry, scan, shareReplay, startWith, switchMap, tap, throwError, timer } from "rxjs";
import { ajax, type AjaxError } from "rxjs/ajax";
import { flag } from "../_shared/genclass";

type Update = { id: string; from: string; text: string; thanks: number; client_id?: string; createdAt?: string };
type Bubble = Update & { state: "sending" | "undelivered" | "here"; why?: string };
type Outgoing = { client_id: string; text: string };
type Thread = { bubbles: Bubble[]; visit: string; visitBusy: boolean; notice: string; opened: boolean };
type Fold = (t: Thread) => Thread;

const OUTGOING = flag("outgoing", "one-at-a-time") as "one-at-a-time" | "all-at-once";
const REPEATS = flag("repeats", "by-hand") as "by-hand" | "by-itself";
const STAMP = flag("stamp", "key") as "key" | "none";
const MINE = flag("mine", "client_id") as "client_id" | "text" | "id";
const BOX = flag("box", "empty-on-send") as "empty-on-send" | "empty-on-answer";
const THANKS = flag("thanks", "ignore-while-busy") as "ignore-while-busy" | "each";
const VISIT = flag("visit", "put") as "put" | "post";
const ME = "Bram";
const DAYS = ["Friday", "Saturday", "Sunday", "Not this week"];

const root = document.getElementById("app")!;
root.innerHTML = `<h1>Updates about Rosa</h1><p class="notice" role="alert" hidden></p><ul class="thread"></ul>
  <form class="say"><input placeholder="Write to the nurses" /><button>Send</button></form>
  <div class="days"></div><p class="visit"></p>`;
const $ = <T extends Element>(s: string) => root.querySelector<T>(s)!;
const input = $<HTMLInputElement>("form.say input");

const folds = new Subject<Fold>();
const resend = new Subject<Outgoing>();

const why = (e: AjaxError) => (e.status >= 400 && e.status < 500 && e.status !== 429 ? (e.response as { message?: string; error?: string } | null)?.message ?? (e.response as { error?: string } | null)?.error ?? "not accepted" : "not delivered");
const isMine = (b: Bubble, u: Update) => b.id === u.id || (b.state !== "here" && b.from === u.from && ((MINE === "client_id" && !!u.client_id && b.client_id === u.client_id) || (MINE === "text" && b.text === u.text)));

/** A message from the server takes the place of the one we already show for it. */
const arrived =
  (u: Update): Fold =>
  (t) => {
    const at = t.bubbles.findIndex((b) => isMine(b, u));
    const next: Bubble = { ...(at >= 0 ? t.bubbles[at] : {}), ...u, state: "here" };
    return { ...t, bubbles: at >= 0 ? t.bubbles.map((b, i) => (i === at ? next : b)) : [...t.bubbles, next] };
  };
const mark =
  (client_id: string, part: Partial<Bubble>): Fold =>
  (t) => ({ ...t, bubbles: t.bubbles.map((b) => (b.client_id === client_id && b.state !== "here" ? { ...b, ...part } : b)) });

const passing = (e: AjaxError) => e.status === 0 || e.status >= 500 || e.status === 429;
const again = <T>() => retry<T>({ count: REPEATS === "by-hand" ? 0 : 3, delay: (e: AjaxError, n) => (passing(e) ? timer(500 * 2 ** n) : throwError(() => e)) });

// ------------------------------------------------------------------------------------------ what we send
const typed = fromEvent(root.querySelector("form.say")!, "submit").pipe(
  tap((e) => e.preventDefault()),
  map((): Outgoing => ({ client_id: crypto.randomUUID(), text: input.value.trim() })),
  mergeMap((o) => (o.text ? of(o) : EMPTY)),
  tap((o) => {
    if (BOX === "empty-on-send") input.value = "";
    folds.next((t) => ({ ...t, notice: "", bubbles: [...t.bubbles, { id: o.client_id, client_id: o.client_id, from: ME, text: o.text, thanks: 0, state: "sending" }] }));
  }),
);

const post = (o: Outgoing): Observable<Fold> =>
  defer(() =>
    ajax<Update>({
      url: "/api/updates",
      method: "POST",
      headers: { "Content-Type": "application/json", ...(STAMP === "key" ? { "Idempotency-Key": o.client_id } : {}) },
      body: { from: ME, text: o.text, thanks: 0, client_id: o.client_id },
      timeout: 10000,
    }),
  ).pipe(
    again(),
    tap(() => {
      if (BOX === "empty-on-answer" && input.value.trim() === o.text) input.value = "";
    }),
    map(({ response }): Fold => (t) => {
      const shown = t.bubbles.some((b) => b.id === response.id);
      if (shown) return { ...t, bubbles: t.bubbles.filter((b) => b.id === response.id || b.client_id !== o.client_id || b.state === "here") };
      return { ...t, bubbles: t.bubbles.map((b) => (b.client_id === o.client_id ? { ...b, ...response, state: "here" } : b)) };
    }),
    catchError((e: AjaxError) => of(mark(o.client_id, { state: "undelivered", why: why(e) }))),
  );

const sent = merge(typed, resend.pipe(tap((o) => folds.next(mark(o.client_id, { state: "sending" }))))).pipe(OUTGOING === "one-at-a-time" ? concatMap(post) : mergeMap(post));

const clicks = fromEvent<MouseEvent>(root, "click").pipe(
  map((e) => (e.target as Element).closest<HTMLButtonElement>("button[data-do]")),
  mergeMap((b) => (b ? of({ what: b.dataset.do!, id: b.dataset.id ?? "" }) : EMPTY)),
  shareReplay({ bufferSize: 0, refCount: true }),
);

const thank = (id: string): Observable<Fold> =>
  ajax<Update>({ url: `/api/updates/${id}/thank`, method: "POST" }).pipe(
    map(({ response }) => arrived(response)),
    catchError((e: AjaxError) => of<Fold>((t) => ({ ...t, notice: `Your thanks: ${why(e)}.` }))),
  );
const thanked = clicks.pipe(
  mergeMap((c) => (c.what === "thank" ? of(c.id) : EMPTY)),
  groupBy((id) => id),
  mergeMap((ids) => ids.pipe(THANKS === "each" ? mergeMap(thank) : exhaustMap(thank))),
);

const visits = clicks.pipe(
  mergeMap((c) => (c.what === "visit" ? of(c.id) : EMPTY)),
  tap(() => folds.next((t) => ({ ...t, visitBusy: true, notice: "" }))),
  switchMap((day) =>
    ajax<{ day: string }>({ url: VISIT === "put" ? "/api/visits/1" : "/api/visits", method: VISIT === "put" ? "PUT" : "POST", headers: { "Content-Type": "application/json" }, body: { who: ME, day } }).pipe(
      map((): Fold => (t) => ({ ...t, visit: day, visitBusy: false })),
      catchError((e: AjaxError) => of<Fold>((t) => ({ ...t, visitBusy: false, notice: `Your visit on ${day}: ${why(e)}.` }))),
    ),
  ),
);

// ----------------------------------------------------------------------------------------- what we receive
const history = defer(() => ajax.getJSON<{ items: Update[] }>("/api/updates?sort=createdAt&limit=80")).pipe(
  retry({ delay: () => timer(2500) }),
  map(({ items }): Fold => (t) => ({ ...t, opened: true, bubbles: [...items.map((u): Bubble => ({ ...u, state: "here" })), ...t.bubbles.filter((b) => !items.some((u) => isMine(b, u)))] })),
);
const live = new Observable<Fold>((to) => {
  const source = new EventSource("/api/events/updates");
  const take = (e: MessageEvent<string>) => {
    const { update } = JSON.parse(e.data) as { ref: string; update: { item: Update } };
    if (update?.item) to.next(arrived(update.item));
  };
  source.addEventListener("created", take);
  source.addEventListener("updated", take);
  return () => source.close();
});

const thread = merge(folds, sent, thanked, visits, history, live).pipe(
  scan((t, fold) => fold(t), { bubbles: [], visit: "", visitBusy: false, notice: "", opened: false } as Thread),
  startWith(null),
);

// ------------------------------------------------------------------------------------------------- drawing
const el = (tag: string, cls: string, ...kids: (Node | string)[]) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...kids);
  return e;
};
const button = (label: string, what: string, id: string, cls: string) => {
  const b = el("button", cls, label);
  Object.assign(b.dataset, { do: what, id });
  return b;
};

function draw(t: Thread | null) {
  $(".days").replaceChildren("I am coming on ", ...DAYS.map((d) => button(d, "visit", d, "")));
  if (!t?.opened) return void ($(".visit").textContent = "Opening the thread…");
  $<HTMLElement>(".notice").hidden = !t.notice;
  $(".notice").textContent = t.notice;
  $(".visit").textContent = t.visitBusy ? "Telling the nurses…" : t.visit ? `The nurses know: ${t.visit}` : "No visit announced";
  $(".thread").replaceChildren(
    ...t.bubbles.map((b) => {
      const li = el("li", `update ${b.state}`, el("b", "", b.from), " ", el("span", "", b.text), " ");
      if (b.state === "here") li.append(button(`Thanks ${b.thanks || ""}`.trim(), "thank", b.id, "thank"));
      if (b.state === "sending") li.append(el("i", "", "on its way"));
      if (b.state === "undelivered") li.append(el("i", "why", b.why ?? "not delivered"), " ", button("Send again", "resend", b.client_id!, "resend"));
      return li;
    }),
  );
}

let last: Thread | null = null;
clicks.subscribe((c) => {
  const b = c.what === "resend" ? last?.bubbles.find((x) => x.client_id === c.id) : undefined;
  if (b && b.state === "undelivered") resend.next({ client_id: b.client_id!, text: b.text });
});
thread.subscribe((t) => draw((last = t)));
