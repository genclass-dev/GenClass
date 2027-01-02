// Console reporting (CONTRACT §0.5, §8): one plain-English line per detection and per intervention, built from
// the decision's facts with generic templates (reporting only, never decisions), followed by a collapsed group
// with the evidence. Identical repeats within a minute are summarised as "×N in the last minute". A "possible"
// detection (observe's lower tier, InitOptions.detect) is the same line ending in "(possible)", printed with
// console.debug only (hidden at Chrome's default console level); its evidence is in explain(id). Unless the app asked
// for possible detections (`detect: "possible"`), the runtime emits them `quiet`: the console only, no listener and
// no report function.

import type { ActionRecord, Clock, Decision, ErrorReport, Expectation, Explanation, Report, TriggerKind } from "../types.js";

const NOUN: Record<TriggerKind, string> = {
  mutation: "write",
  request: "request",
  delivery: "response",
  failure: "request failure",
  stall: "slow request",
  inconsistency: "state",
  transition: "state change",
  error: "error",
  ask: "question",
  press: "press",
};

const LEAD: Record<string, string> = {
  discard: "Prevented",
  defer: "Held back",
  coalesce: "Prevented",
  delay: "Slowed down",
  block: "Stopped",
  serve_cached: "Recovered from",
  retry: "Recovered from",
  hedge: "Worked around",
  rollback: "Repaired",
  resync: "Repaired",
  again: "Repaired",
  skip: "Ignored",
};

/** How the subject of a change the page showed before it was saved begins (situation/build.ts subjectOf): no relation broke. */
const UNSAVED = "a change shown before it was saved";

function an(word: string): string {
  return /^[aeiou]/i.test(word) ? `an ${word}` : `a ${word}`;
}

function p2(x: number | undefined): string {
  return x === undefined || !Number.isFinite(x) ? "?" : x.toFixed(2);
}

function noun(d: Decision): string {
  const n = d.trigger === "delivery" && !d.subject.startsWith("response") ? "message" : NOUN[d.trigger];
  if (d.trigger === "inconsistency" && d.subject.startsWith(UNSAVED)) return UNSAVED;
  if (d.diagnosis === "expected") return an(n);
  if (d.trigger === "inconsistency" && d.diagnosis === "inconsistent") return d.subject.startsWith("relation") ? "inconsistent state" : d.subject;
  // Don't repeat a word the noun already carries ("slow request", not "slow slow request").
  return an(n.split(" ").includes(d.diagnosis) ? n : `${d.diagnosis} ${n}`);
}

function topFact(d: Decision): string {
  const f = d.facts.find((x) => !/^This (write|request) (comes from|has no known cause)/.test(x)) ?? d.facts[0] ?? "";
  return f.endsWith(".") ? f : f + ".";
}

export function interventionLine(d: Decision, a: ActionRecord): string {
  const lead = a.late ? "Reverted" : LEAD[a.action] ?? "Handled";
  return `[GenClass] ${lead} ${noun(d)}: ${topFact(d)} ${a.changed}${a.ok ? "" : ` (failed: ${a.error ?? "error"})`} (${d.diagnosis}, ${p2(d.diagnosisConfidence)}; ${a.action} ${p2(d.confidence)})`;
}

export function detectionLine(d: Decision): string {
  let why = "";
  if (d.reason && !d.executed) {
    const would = d.candidate && d.candidate !== d.action && d.mass !== undefined ? `${d.candidate} ${p2(d.mass)} for permitted actions` : `${d.action} ${p2(d.confidence)}`;
    why = ` Not acted on (would have done ${would}): ${d.reason}.`;
  }
  if (d.loading && !/still loading/.test(why)) why += " It happened while the model was still loading.";
  if (d.wroteNothing) why += ` The page wrote nothing from this ${NOUN[d.trigger]}.`;
  return `[GenClass] Flagged ${noun(d)}: ${topFact(d)}${why} (${d.diagnosis}, ${p2(d.diagnosisConfidence)})${d.detection === "possible" ? " (possible)" : ""}`;
}

/** A possible detection's report (printed with console.debug). */
const possible = (r: Report): boolean => r.kind === "detect" && r.decision?.detection === "possible";

/** A decision that was neither a detection nor an intervention (for explain()). */
export function decisionLine(d: Decision): string {
  const ran = d.ran === d.action ? d.ran : `${d.ran} (the model chose ${d.action}${d.reason ? `; ${d.reason}` : ""})`;
  return `[GenClass] Checked ${d.subject}: ${d.diagnosis} (${p2(d.diagnosisConfidence)}); ran ${ran}.`;
}

type Sink = "console" | "silent" | ((r: Report) => void);

const WINDOW_MS = 60_000;

export class Reporter {
  /** Open dedupe windows: the first report printed, repeats counted, a summary printed when the window ends. */
  private seen = new Map<string, { n: number; first: Report; timer: unknown }>();

  constructor(
    private readonly sink: Sink,
    private readonly clock: Clock,
    private readonly explain: (id: string) => Explanation | null,
    private readonly listener?: (r: Report) => void,
  ) {}

  private key({ kind, decision: d, action: a, expectation: e, error }: Report): string {
    if (error) return `${kind}|${error.name}|${error.message}|${error.source}|${error.handled}`;
    if (e) return `${kind}|${e.kind}|${e.route}|${e.action.replace(/\d+(\.\d+)?/g, "n")}|${e.signature ?? ""}|${e.field ?? ""}|${e.after ?? ""}|${e.to ?? ""}`;
    const subj = (d?.subject ?? "").replace(/#\d+/g, "#").replace(/\d+(\.\d+)?/g, "n");
    return `${kind}|${a?.action ?? d?.action ?? ""}|${d?.diagnosis ?? ""}|${d?.trigger ?? ""}|${subj}|${d?.detection}|${d?.wroteNothing}`;
  }

  /**
   * Prints an expectation report's collapsed evidence (what was learned, what happened, how to see the flows): set by
   * the runtime from the flow expectations chunk (learn/flows.ts printExpectation), the only source of those reports,
   * so its text is not part of the first load.
   */
  expect?: (con: Console, message: string, e: Expectation) => void;

  /** True when the report should be printed now (first of its window); repeats are counted for the summary. */
  private dedupe(k: string, r: Report): boolean {
    const s = this.seen.get(k);
    if (s) {
      s.n++;
      return false;
    }
    const timer = this.clock.setTimeout(() => this.flush(k), WINDOW_MS);
    this.seen.set(k, { n: 0, first: r, timer });
    return true;
  }

  /** An error already printed came again: counted for its window's summary. */
  again(error: ErrorReport): void {
    const s = this.seen.get(this.key({ kind: "error", message: "", error }));
    if (s) s.n++;
  }

  /** End of a dedupe window: print how many identical reports were folded. */
  private flush(k: string): void {
    const s = this.seen.get(k);
    this.seen.delete(k);
    if (!s || s.n === 0 || typeof this.sink !== "string" || this.sink !== "console") return;
    const con = (globalThis as { console?: Console }).console;
    const line = `${s.first.message} (×${s.n} more in the last minute)`;
    (s.first.kind === "intervene" ? con?.warn ?? con?.log : possible(s.first) ? con?.debug ?? con?.log : con?.info ?? con?.log)?.call(con, line);
  }

  dispose(): void {
    for (const s of this.seen.values()) this.clock.clearTimeout(s.timer);
    this.seen.clear();
  }

  /**
   * `quiet`: the console only (a possible detection nobody asked for: no listener, no report function). Returns what the
   * report function did (a promise, when it is an async one).
   */
  emit(r: Report, quiet = false): unknown {
    const sink = this.sink;
    try {
      if (!quiet) this.listener?.(r);
      if (typeof sink === "function") return quiet || sink(r);
    } catch {
      /* listeners and report functions never break reporting or the app */
    }
    if (sink === "silent" || typeof sink === "function") return;
    if (r.kind !== "status" && !this.dedupe(this.key(r), r)) return;
    const con = (globalThis as { console?: Console }).console;
    if (!con) return;
    const line = r.message;
    if (r.kind === "status") {
      con.info?.(line);
      return;
    }
    if (r.kind === "expectation" && r.expectation) return this.expect ? this.expect(con, line, r.expectation) : void con.info?.(line);
    if (possible(r)) return void (con.debug ?? con.log)?.call(con, line);
    const ev = r.action ? this.explain(r.action.id) : r.decision ? this.explain(r.decision.id) : null;
    if (ev && typeof con.groupCollapsed === "function") {
      con.groupCollapsed(line);
      con.log("Facts:\n  " + ev.facts.join("\n  "));
      if (ev.timeline.length) con.log("Timeline:\n  " + ev.timeline.join("\n  "));
      con.log("The situation in words:\n" + ev.situationText);
      con.log("Answers:", ev.answers);
      if (r.action) {
        con.log(`Changed: ${r.action.changed}`);
        con.log(r.action.undo ? `Undo: GenClass.runtime.interventions().find(a => a.id === "${r.action.id}").undo()` : "Undo: not reversible");
        con.log(`Deny this action: GenClass.init({ policy: { deny: ["${r.action.action}"] } })`);
      }
      con.log(`explain: GenClass.runtime.explain("${r.action?.id ?? r.decision?.id}")`);
      con.groupEnd();
    } else {
      (r.kind === "intervene" ? con.warn ?? con.log : con.info ?? con.log).call(con, line);
    }
  }
}
