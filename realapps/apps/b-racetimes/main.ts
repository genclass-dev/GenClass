// Finish line desk of a running club: check the sheet of a heat and upload it in parts (Mithril, m.request over XHR).
import m from "mithril";
import { rt, flag } from "../_shared/genclass";

type Row = { bib: number; time: string; runner: string };
type Heat = { id: number; heat: string; state: string; finishers: number };
type Published = { heat: string; finishers: number };

const LANES = Number(flag("lanes", 1));
const REPEATS = flag("repeats", "go-on") as "go-on" | "each-part" | "from-start";
const KEY = flag("key", "per-part") as "per-part" | "none";
const PRESS = flag("press", "disable") as "disable" | "none";
const PUBLISH = flag("publish", "when-complete") as "when-complete" | "always";
const PART = 3;

const parse = (text: string): Row[] =>
  text
    .trim()
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+:\d\d)\s+(.+?)\s*$/.exec(l))
    .filter((x): x is RegExpExecArray => !!x)
    .map(([, bib, time, runner]) => ({ bib: Number(bib), time: time!, runner: runner! }));

const SHEETS: Record<string, Row[]> = {
  "5 km juniors": parse(`11 19:42 Tiago Melo\n14 20:05 Femke Bos\n19 20:31 Arjun Nair\n12 21:10 Lucie Blanc\n17 22:48 Oskar Wiik\n15 23:02 Nadia Haddad\n18 24:19 Colm Byrne`),
  "10 km women": parse(`41 38:12 Marit Solberg\n44 38:50 Yuki Tanabe\n47 40:03 Carla Ferri\n42 41:27 Anouk Peeters\n49 43:15 Zuri Okello\n45 44:44 Hanne Dahl\n43 47:30 Beatriz Luz\n46 52:08 Sinead Kelly`),
  "10 km men": parse(`71 33:58 Kip Rotich\n75 34:40 Mats Lindqvist\n73 36:21 Diego Rueda\n78 37:07 Pavel Hora\n72 39:59 Tom Whelan`),
};

const desk = rt.atom("desk", {
  heat: "5 km juniors",
  sheets: SHEETS,
  sending: "",
  progress: "",
  late: "",
  alert: "",
  published: [] as Published[],
});
desk.subscribe(() => m.redraw());
const set = (part: Partial<ReturnType<typeof desk.get>>) => desk.update((d) => ({ ...d, ...part }));

let heats: Heat[] = [];
/** Parts of a sheet the server has confirmed, so an interrupted upload can go on where it stopped. */
const confirmed = new Map<string, Set<number>>();

type Failure = Error & { code?: number; response?: { message?: string; error?: string } | null };
const text = (e: Failure) => (e.code && e.code >= 400 && e.code < 500 && e.code !== 429 ? e.response?.message ?? e.response?.error ?? "not accepted" : "the race office did not answer");
const passing = (e: Failure) => !e.code || e.code >= 500 || e.code === 429;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendPart(sheet: string, n: number, rows: Row[]) {
  const tries = REPEATS === "each-part" ? 3 : 1;
  for (let i = 1; ; i++) {
    try {
      return await m.request({
        method: "POST",
        url: "/api/parts",
        body: { heat: sheet, part: n, rows },
        headers: KEY === "per-part" ? { "Idempotency-Key": `${sheet}/${n}/${rows.map((r) => r.bib).join("-")}` } : {},
        timeout: 9000,
        background: true,
      });
    } catch (e) {
      if (i >= tries || !passing(e as Failure)) throw e;
      await wait(700 * i);
    }
  }
}

async function upload() {
  const { heat: sheet, sheets, sending } = desk.get();
  if (PRESS === "disable" && sending) return;
  const rows = sheets[sheet]!;
  const parts = Array.from({ length: Math.ceil(rows.length / PART) }, (_, i) => rows.slice(i * PART, (i + 1) * PART));
  if (REPEATS === "from-start" || !confirmed.has(sheet)) confirmed.set(sheet, new Set());
  const done = confirmed.get(sheet)!;
  const todo = parts.map((_, i) => i).filter((i) => !done.has(i));
  const report = () => set({ progress: `${done.size} of ${parts.length} parts are in` });
  set({ sending: sheet, alert: "" });
  report();
  let failure: Failure | null = null;
  const lane = async () => {
    while (todo.length && !failure) {
      const n = todo.shift()!;
      try {
        await sendPart(sheet, n, parts[n]!);
        done.add(n);
        report();
      } catch (e) {
        failure = e as Failure;
      }
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));
  if (failure && PUBLISH === "when-complete") {
    set({ sending: "", alert: `${sheet}: ${text(failure)}. ${parts.length - done.size} parts are missing, upload again.` });
    return;
  }
  await publish(sheet, rows.length);
}

async function publish(sheet: string, finishers: number) {
  const heat = heats.find((h) => h.heat === sheet);
  try {
    if (heat) await m.request({ method: "PATCH", url: `/api/heats/${heat.id}`, body: { state: "published", finishers }, background: true });
    confirmed.delete(sheet);
    desk.update((d) => ({ ...d, sending: "", progress: "", published: [...d.published.filter((p) => p.heat !== sheet), { heat: sheet, finishers }] }));
  } catch (e) {
    set({ sending: "", alert: `${sheet} is uploaded but not published: ${text(e as Failure)}` });
  }
}

function edit(change: (rows: Row[]) => Row[]) {
  confirmed.delete(desk.get().heat);
  desk.update((d) => ({ ...d, sheets: { ...d.sheets, [d.heat]: change(d.sheets[d.heat]!) } }));
}

function addLate(e: SubmitEvent) {
  e.preventDefault();
  const [row] = parse(desk.get().late);
  if (!row) return set({ alert: "Write it like this: 88 58:40 Runa Eide" });
  set({ late: "", alert: "" });
  edit((rows) => [...rows.filter((r) => r.bib !== row.bib), row]);
}

/** What the race office has on its board now. */
async function check() {
  try {
    heats = await m.request<Heat[]>({ url: "/api/heats", background: true });
    set({ published: heats.filter((h) => h.state === "published").map((h) => ({ heat: h.heat, finishers: h.finishers })) });
  } catch (e) {
    set({ alert: `The board is not available: ${text(e as Failure)}` });
    if (!heats.length) setTimeout(check, 3000);
  }
}

const Sheet: m.Component<{ rows: Row[] }> = {
  view: ({ attrs: { rows } }) =>
    m(
      "table",
      rows.map((r, i) =>
        m("tr.finisher", { key: r.bib }, [
          m("td", `${i + 1}.`),
          m("td", r.runner),
          m("td", `bib ${r.bib}`),
          m("td", r.time),
          m("td", m("button.strike", { title: `Strike ${r.runner}`, onclick: () => edit((rs) => rs.filter((x) => x.bib !== r.bib)) }, "Strike out")),
        ]),
      ),
    ),
};

const Desk: m.Component = {
  oninit: () => void check(),
  view: () => {
    const d = desk.get();
    const rows = d.sheets[d.heat]!;
    const locked = PRESS === "disable" && !!d.sending;
    return m("main", [
      m("h1", "Finish line desk"),
      m("select[name=sheet]", { value: d.heat, onchange: (e: Event) => set({ heat: (e.target as HTMLSelectElement).value, alert: "" }) }, Object.keys(d.sheets).map((h) => m("option", { value: h }, h))),
      m("p", `${rows.length} finishers on the sheet${d.sending === d.heat ? `, ${d.progress}` : ""}`),
      d.alert && m("div.alert", d.alert),
      m(Sheet, { rows }),
      m("form", { onsubmit: addLate }, [m("input[name=late][placeholder=Late finisher]", { value: d.late, oninput: (e: InputEvent) => set({ late: (e.target as HTMLInputElement).value }) }), m("button", "Add")]),
      m("button.upload", { disabled: locked || !rows.length, onclick: () => void upload() }, d.sending ? "Uploading…" : `Upload ${d.heat}`),
      m("section", [
        m("h2", "On the board"),
        m("button.check", { onclick: () => void check() }, "Look again"),
        d.published.length ? m("ul", d.published.map((p) => m("li", `${p.heat}: ${p.finishers} finishers`))) : m("p", "Nothing published yet"),
      ]),
    ]);
  },
};

m.mount(document.getElementById("app")!, Desk);
