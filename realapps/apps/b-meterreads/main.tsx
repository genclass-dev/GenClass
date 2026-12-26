// Review of a round of water meter readings: correct a value, accept or query many at once (React, MobX, ky).
import { createRoot } from "react-dom/client";
import { useEffect } from "react";
import { makeAutoObservable, observable, reaction, runInAction, toJS } from "mobx";
import { observer } from "mobx-react-lite";
import ky, { HTTPError } from "ky";
import { rt, flag } from "../_shared/genclass";

type State = "new" | "accepted" | "query";
type Reading = { id: number; address: string; meter: string; value: number; previous: number; state: State };
type Outcome = { id: number; ok: boolean };

const MANY = flag("many", "bulk") as "bulk" | "one-by-one" | "side-by-side";
const PARTLY = flag("partly", "row-by-row") as "row-by-row" | "all-fine";
const REPEATS = flag("repeats", "safe-methods") as "safe-methods" | "patch-too" | "never";
const LOCKED = flag("locked", "rows") as "rows" | "none";
const TYPING = flag("typing", "on-leave") as "on-leave" | "every-key";

const api = ky.create({
  prefixUrl: "/api",
  timeout: 9000,
  retry: REPEATS === "never" ? 0 : { limit: 2, methods: REPEATS === "patch-too" ? ["get", "put", "patch"] : ["get", "put"], backoffLimit: 1500 },
});

async function words(e: unknown): Promise<string> {
  if (e instanceof HTTPError && e.response.status < 500) {
    const body = await e.response.json<{ error?: string; message?: string }>().catch(() => null);
    return body?.message ?? body?.error ?? "refused by the billing system";
  }
  return "billing system not reachable";
}

class Round {
  readings: Reading[] = [];
  picked: number[] = [];
  busy: number[] = [];
  failed: number[] = [];
  typed: Record<number, string> = {};
  alarm = "";
  summary = "";
  loaded = false;
  private last: State = "accepted";

  constructor() {
    makeAutoObservable(this, { readings: observable.ref }, { autoBind: true });
  }
  get open() {
    return this.readings.filter((r) => r.state === "new").length;
  }
  get odd() {
    return this.readings.filter((r) => r.value < r.previous || r.value > r.previous * 1.5).length;
  }
  locked(id: number) {
    return LOCKED === "rows" && this.busy.includes(id);
  }
  pick(id: number) {
    this.picked = this.picked.includes(id) ? this.picked.filter((x) => x !== id) : [...this.picked, id];
  }
  pickNew() {
    this.picked = this.readings.filter((r) => r.state === "new").map((r) => r.id);
  }
  put(id: number, part: Partial<Reading>) {
    this.readings = this.readings.map((r) => (r.id === id ? { ...r, ...part } : r));
  }

  async load() {
    try {
      const { data } = await api.get("readings", { searchParams: { limit: 60 } }).json<{ data: Reading[] }>();
      runInAction(() => {
        this.readings = data.map((r) => (this.busy.includes(r.id) ? this.readings.find((x) => x.id === r.id) ?? r : r));
        if (!this.loaded) this.alarm = "";
        this.loaded = true;
      });
    } catch (e) {
      const why = await words(e);
      if (this.loaded) return;
      runInAction(() => (this.alarm = `No readings yet: ${why}`));
      setTimeout(() => void this.load(), 3000);
    }
  }

  private async send(ids: number[], state: State): Promise<Outcome[]> {
    if (MANY === "bulk") return (await api.post("readings/bulk", { json: { ids, op: "patch", patch: { state } } }).json<{ results: Outcome[] }>()).results;
    const one = async (id: number): Promise<Outcome> => {
      try {
        await api.patch(`readings/${id}`, { json: { state } });
        return { id, ok: true };
      } catch {
        return { id, ok: false };
      }
    };
    if (MANY === "side-by-side") return Promise.all(ids.map(one));
    const out: Outcome[] = [];
    for (const id of ids) out.push(await one(id));
    return out;
  }

  async mark(state: State, ids = this.picked.slice()) {
    const mine = LOCKED === "rows" ? ids.filter((id) => !this.busy.includes(id)) : ids;
    if (!mine.length) return;
    this.busy = [...this.busy, ...mine];
    this.alarm = "";
    this.summary = "";
    this.last = state;
    const verb = state === "accepted" ? "accepted" : "sent back to the reader";
    try {
      const results = await this.send(mine, state);
      const good = PARTLY === "all-fine" ? mine : results.filter((r) => r.ok).map((r) => r.id);
      const bad = mine.filter((id) => !good.includes(id));
      runInAction(() => {
        for (const id of good) this.put(id, { state });
        this.picked = this.picked.filter((id) => !good.includes(id));
        this.failed = bad;
        this.summary = `${good.length} ${verb}`;
        if (bad.length) this.alarm = `${bad.length} of ${mine.length} did not go through`;
      });
    } catch (e) {
      const why = await words(e);
      runInAction(() => {
        this.failed = mine;
        this.alarm = `Nothing ${verb}: ${why}`;
      });
    } finally {
      runInAction(() => (this.busy = this.busy.filter((id) => !mine.includes(id))));
    }
  }
  again() {
    return this.mark(this.last, this.failed.slice());
  }

  type(id: number, text: string) {
    this.typed = { ...this.typed, [id]: text };
    if (TYPING === "every-key") void this.correct(id);
  }
  async correct(id: number) {
    const text = this.typed[id];
    const value = Number(text);
    const row = this.readings.find((r) => r.id === id);
    if (text === undefined || !row) return;
    if (!text.trim() || !Number.isInteger(value)) return;
    if (value === row.value) return void (TYPING === "on-leave" && this.forget(id, text));
    try {
      const saved = await api.patch(`readings/${id}`, { json: { value } }).json<Reading>();
      runInAction(() => {
        this.put(id, { value: saved.value ?? value });
        this.forget(id, text);
      });
    } catch (e) {
      const why = await words(e);
      runInAction(() => (this.alarm = `${row.address} still reads ${row.value}: ${why}`));
    }
  }
  private forget(id: number, text: string) {
    if (this.typed[id] !== text) return;
    const { [id]: _gone, ...rest } = this.typed;
    this.typed = rest;
  }
}

const round = new Round();
type Snapshot = Pick<Round, "readings" | "picked" | "busy" | "failed" | "typed" | "alarm" | "summary" | "loaded">;
const snapshot = (): Snapshot => toJS({ readings: round.readings, picked: round.picked, busy: round.busy, failed: round.failed, typed: round.typed, alarm: round.alarm, summary: round.summary, loaded: round.loaded });
rt.guard<Snapshot>("round", {
  get: snapshot,
  set: (v) => runInAction(() => void Object.assign(round, structuredClone(v))),
  subscribe: (fn) => reaction(() => JSON.stringify(snapshot()), () => fn()),
});

const Row = observer(({ r }: { r: Reading }) => {
  const used = r.value - r.previous;
  const text = round.typed[r.id] ?? String(r.value);
  return (
    <tr className={`reading ${r.state}`}>
      <td>
        <input type="checkbox" aria-label={`Pick ${r.address}`} checked={round.picked.includes(r.id)} disabled={round.locked(r.id)} onChange={() => round.pick(r.id)} />
      </td>
      <td>{r.address}</td>
      <td>{r.meter}</td>
      <td>
        <input className="value" inputMode="numeric" value={text} onChange={(e) => round.type(r.id, e.target.value)} onBlur={() => void round.correct(r.id)} onKeyDown={(e) => e.key === "Enter" && void round.correct(r.id)} />
      </td>
      <td>
        {r.value} m³, used {used}
      </td>
      <td>{round.busy.includes(r.id) ? "…" : r.state === "query" ? "queried" : r.state}</td>
    </tr>
  );
});

const Review = observer(() => {
  useEffect(() => {
    void round.load();
    const t = setInterval(() => void round.load(), 14000);
    return () => clearInterval(t);
  }, []);
  const n = round.picked.length;
  return (
    <main>
      <h1>Round 17, east side</h1>
      <p>
        {round.loaded ? `${round.open} to review, ${round.odd} look odd` : "Collecting the readings…"} {round.summary && <b>{round.summary}</b>}
      </p>
      {round.alarm && (
        <div className="alarm">
          {round.alarm} {round.failed.length > 0 && <button className="failed-only" onClick={() => void round.again()}>{`Try these ${round.failed.length} again`}</button>}
        </div>
      )}
      <div className="bar">
        <button className="all-new" onClick={round.pickNew}>
          Pick all new
        </button>{" "}
        <button className="accept" disabled={!n} onClick={() => void round.mark("accepted")}>
          Accept {n || ""}
        </button>{" "}
        <button className="query" disabled={!n} onClick={() => void round.mark("query")}>
          Send back {n || ""}
        </button>
      </div>
      <table>
        <tbody>
          {round.readings.map((r) => (
            <Row key={r.id} r={r} />
          ))}
        </tbody>
      </table>
    </main>
  );
});

createRoot(document.getElementById("app")!).render(<Review />);
