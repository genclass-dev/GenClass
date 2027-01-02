// XMLHttpRequest observer: ops with causes and identities, the request gate (send/coalesce/delay/block/serve_cached;
// an answer of GenClass's own is replayed onto the XHR as a completed response, honouring responseType), the delivery
// gate for successful responses (with what src/reflex/late.ts compares and waits for), the failure gate for a GET or
// HEAD that can be sent once more, context set when the request completes. Listeners are added once per XHR object;
// values put onto an XHR are removed when it is opened again.
//
// Request gate: only a request whose body is text (or that has none) is held, with a copy of what send() was given:
// the app may use its bytes or form again at once. Never a synchronous XHR, nor one that was aborted or opened again
// while an answer was arriving. The app hears loadstart in its send(), as always; the browser's own, once the request goes out, is dropped.
// An abort() during the hold means it is never sent.
//
// Delivery gate: the app's completion listeners (loadstart, readystatechange, progress, load, error, timeout, abort,
// loadend; added with addEventListener or set as on* handlers, before or after open()) run through a thin wrapper. When
// a response completes, the first completion event asks the delivery gate (synchronously); while it holds, the events and the
// app's calls for them are queued in order and run, with the request op ambient, once the response is delivered. A
// listener added meanwhile joins the events the app has not been told yet. Holding is only latency. An abort() during
// the hold drops the queued events and tells the app it was aborted. on* getters return the wrapper (the app's own
// function is called through it).
//
// Failure gate: the same queue holds a failure (network error, timeout, 502, 503, 504; of a write any, where
// src/reflex/writes.ts is there) while the model decides. It is
// asked only where a second send cannot surprise the app: see `again`. Every other failure reaches the app directly and
// is only detected, at loadend; so does every failure where the mode does not permit a retry. The second send goes out
// on an XHR of GenClass's own; until it ends the app's XHR looks under way, then it reads through to that one.
//
// Coalesce: only among XHRs that read their answers the same way (`reads`): a fetch or another responseType would get
// other bytes, or another user's answer.

import type { ActionEffect, Controller, NetHost } from "../decide/exec.js";
import type { FailureInfo, ReqMeta } from "../situation/env.js";
import type { Again, Look, Outcome, Writes } from "../reflex/writes.js";
import type { OpScope } from "../types.js";
import type { OpRec } from "../trace/ops.js";
import { XHR_RETRIED_STATUS } from "../situation/build.js";
import { opLabel } from "../situation/describe.js";
import { secs } from "../util.js";
import { apart, bodyInfo, copyBody, pairsKey, parseRequest, semantic, STRING_BODY_MAX, within } from "./fetch.js";
import { parseJsonBody } from "../situation/content.js";
import { MAX_BODY, type Buffered } from "./cache.js";

/** (A function made in `send` would hold everything there is in it, the app's body too.) */
const always = <T>(v: T) => (): T => v;

/** Tracing headers beyond those a fetch lists. */
const VOLATILE = /^x-(b3|datadog)-/;

/** An app completion listener's call, held. */
interface Call {
  /** The listener: it runs once per event. */
  key: unknown;
  run: (ev: Event) => unknown;
  /** The call is dropped: a `once` listener the browser already removed is added again. */
  back?: () => void;
}

interface XhrState {
  method: string;
  url: string;
  async: boolean;
  headers: Map<string, string>;
  /** For a second send: open()'s user and password, the document's base URL then, the headers when it was sent. */
  rest: unknown[];
  base?: string;
  sent: [string, string][];
  /** A copy of a write's body. */
  body?: unknown;
  /** When the app's xhr.timeout started to run. */
  at: number;
  op?: OpRec;
  failed?: "error" | "timeout" | "abort";
  /** Waiting for a decision or another answer: native send not called yet, though the app heard loadstart. */
  held: boolean;
  /** The app heard loadstart in its send(): the browser's own, later, is not for it. */
  mute: boolean;
  /** Given up while an answer was arriving: never held again, as the browser may go on with that answer. */
  busy?: boolean;
  abortedWhileHeld: boolean;
  /** The app's abort() is running: what fails now is no failure. */
  aborting: boolean;
  /** Own properties GenClass put on the XHR, and what a script had there; taken off on the next open(). */
  faked: Map<string, { get: () => unknown; was: PropertyDescriptor | undefined }>;
  /** The app's xhr.timeout, while the browser's is what a wait left of it. */
  limit?: number;
  onEnd?: () => void;
  req?: ReqMeta;
  /** Delivery gate for the current request: not reached yet, holding the app's completion events, or open. */
  dlv: "none" | "held" | "open";
  /** The completion events the app was not told yet, and its calls for each. */
  queue: { ev: Event; calls: Call[] }[];
  /** Headers of a good answer arrived, or the app read a failing one before it was complete: never sent again. */
  seen: boolean;
  /** Bytes received so far (progress events). */
  loaded?: number;
  /** Ends the hold or wait there is now: the app gave the request up, or GenClass is off. */
  stop?: () => void;
  /** Settle what identical requests may share of this one (once): its answer, or nothing. */
  share?: (ok: boolean) => void;
  /** The same for the answer an XHR gets for this request. */
  lend?: (op: OpRec, x: XMLHttpRequest) => (ok: boolean, loaded?: number) => void;
}

type Body = Extract<Buffered, { kind: "body" }>;

/** The wait before the second send, as fetch before its first retry. */
const BACKOFF_MS = 200;
/** Events an app sees when a request completes: held together while a gate decides. And loadstart: see `mute`. */
const COMPLETION = new Set(["loadstart", "readystatechange", "progress", "load", "error", "timeout", "abort", "loadend"]);
const FAILURE_STATUS = (s: number) => s >= 500 || s === 429 || s === 408;
/** What an app reads of an answer. */
const ANSWER = ["status", "statusText", "response", "responseText", "responseXML", "responseURL", "getResponseHeader", "getAllResponseHeaders"];
const SHOWN = ["readyState", ...ANSWER];

function invoke(listener: unknown, target: unknown, ev: Event): unknown {
  if (typeof listener === "function") return (listener as (this: unknown, e: Event) => unknown).call(target, ev);
  const h = (listener as { handleEvent?: (e: Event) => unknown } | null)?.handleEvent;
  return typeof h === "function" ? h.call(listener, ev) : undefined;
}

/** The JSON of a completed XHR's response (text or json response types), never throwing. */
function xhrJson(xhr: XMLHttpRequest): unknown {
  try {
    const t = xhr.responseType;
    if (t === "json") return xhr.response as unknown;
    if (t === "" || t === "text") return parseJsonBody(xhr.responseText);
  } catch {
    /* not readable */
  }
  return undefined;
}

const captureOf = (o: unknown): boolean => (typeof o === "boolean" ? o : !!(o as { capture?: boolean } | null)?.capture);

/** An XHR before send(). */
const blank = (): XhrState => ({ method: "GET", url: "", async: true, headers: new Map(), rest: [], sent: [], at: 0, op: undefined, failed: undefined, onEnd: undefined, req: undefined, body: undefined, share: undefined, lend: undefined, loaded: undefined, held: false, mute: false, abortedWhileHeld: false, aborting: false, faked: new Map(), dlv: "none", queue: [], seen: false });
/** XHRs with overrideMimeType(): their text is not what another request would read. */
const mimed = new WeakSet<object>();
/** XHRs with a readystatechange listener: they may act on every step of an answer. */
const stepped = new WeakSet<object>();
const NOTHING: Body = { kind: "body", status: 0, statusText: "", headers: [], body: new ArrayBuffer(0), url: "", t: 0 };
const decode = (b: Body): string => new TextDecoder().decode(b.body);

/** A completed XHR's answer for another one that reads it the same way; null when it cannot be kept. Never throws. */
function keep(x: XMLHttpRequest, loaded: number | undefined, t: number): Buffered | null {
  try {
    const type = x.responseType;
    // parsed JSON has no size of its own: written out again only when few bytes were received
    if (x.readyState !== 4 || !x.status || (type === "json" && (x.response == null || !(loaded! <= MAX_BODY)))) return null;
    const body = type === "arraybuffer" ? (x.response as ArrayBuffer).slice(0) : (new TextEncoder().encode(type === "json" ? JSON.stringify(x.response) : x.responseText).buffer as ArrayBuffer);
    if (body.byteLength > MAX_BODY) return null;
    const headers: [string, string][] = [];
    for (const line of (x.getAllResponseHeaders() || "").split(/\r?\n/)) {
      const i = line.indexOf(":");
      if (i > 0) headers.push([line.slice(0, i).trim().toLowerCase(), line.slice(i + 1).trim()]);
    }
    return { kind: "body", status: x.status, statusText: x.statusText, headers, body, url: x.responseURL || "", t };
  } catch {
    return null;
  }
}

/** Whether the XHR reads this answer of a fetch as if the server had sent it here. */
function fits(xhr: XMLHttpRequest, b: Buffered | undefined): b is Body {
  const type = xhr.responseType;
  if (b?.kind !== "body" || mimed.has(xhr) || type === "document") return false;
  // responseXML is the browser's to parse, other charsets are its to decode
  return (!!type && type !== "text") || !b.headers.some(([k, v]) => k.toLowerCase() === "content-type" && /[/+]xml|charset=(?!"?utf-?8)/i.test(v));
}

/** An app listener's wrapper: whether it was removed since, and the options it was added with. */
interface Wrapped {
  w: (e: Event) => unknown;
  gone: boolean;
  opts?: unknown;
  /** Its call while events are held. */
  call: Call;
}

export function installXHR(host: NetHost): (() => void) | null {
  const X = host.global.XMLHttpRequest as (new () => XMLHttpRequest) | undefined;
  if (!X || !X.prototype) return null;
  const P = X.prototype;
  const open = P.open;
  const send = P.send;
  const abort = P.abort;
  const setHeader = P.setRequestHeader;
  const setMime = P.overrideMimeType;
  type Listen = (this: EventTarget, t: string, l: unknown, o?: unknown) => void;
  type Listening = "addEventListener" | "removeEventListener";
  const ownOf = (k: Listening) => Object.getOwnPropertyDescriptor(P, k);
  const ownAdd = ownOf("addEventListener");
  const ownRemove = ownOf("removeEventListener");
  /** The method below GenClass's, looked up at each call: zone.js may replace the inherited one after GenClass loaded. */
  const below = (k: Listening, was: unknown): Listen =>
    function (...a) {
      return ((was as Listen) || (Object.getPrototypeOf(P) as Record<Listening, Listen>)[k]).apply(this, a);
    };
  const nativeAdd = below("addEventListener", ownAdd && P.addEventListener);
  const nativeRemove = below("removeEventListener", ownRemove && P.removeEventListener);
  /** GenClass's own listeners are no tasks of the app's zone: zone.js keeps the browser's method under this name. */
  const hear = (x: XMLHttpRequest, t: string, l: unknown): void => ((x as unknown as { __zone_symbol__addEventListener?: Listen }).__zone_symbol__addEventListener ?? nativeAdd).call(x, t, l);
  const states = new WeakMap<object, XhrState>();
  /** Per XHR object: app listener → wrapper, by "type|capture". */
  const wrappers = new WeakMap<object, Map<unknown, Record<string, Wrapped>>>();
  /** Requests GenClass holds or waits for, ended when it is turned off (see XhrState.stop). */
  const waits = new Set<XhrState>();
  let wrappedAny = false;
  /** Something was put on an XHR: open() stays installed to take it off again. */
  let put = false;
  let disabled = false;

  const report = (e: unknown) => {
    const r = host.global.reportError as ((e: unknown) => void) | undefined;
    if (typeof r === "function") r.call(host.global, e);
    else ((host.global.console as Console | undefined) ?? globalThis.console)?.error?.(e);
  };

  const Progress = host.global.ProgressEvent as typeof ProgressEvent | undefined;
  const fire = (to: EventTarget, type: string, loaded = 0, total = loaded): void => {
    try {
      to.dispatchEvent(Progress && type !== "readystatechange" ? new Progress(type, { lengthComputable: total > 0, loaded, total }) : new Event(type));
    } catch {
      /* ignore */
    }
  };

  /** The property a script put on the XHR over this one of the browser's. */
  const script = (xhr: XMLHttpRequest, st: XhrState, k: string): PropertyDescriptor | undefined => {
    const d = Object.getOwnPropertyDescriptor(xhr, k);
    const f = st.faked.get(k);
    return d?.get && d.get === f?.get ? f?.was : d;
  };
  /** The app reads this XHR through a script's own properties or class: what they make of another answer is unknown. */
  const theirs = (xhr: XMLHttpRequest, st: XhrState): boolean => Object.getPrototypeOf(xhr) !== P || SHOWN.some((k) => script(xhr, st, k));

  /** Its real state, whatever GenClass put over it (a page's own XHR class may keep it on the object). */
  const stateNow = (xhr: XMLHttpRequest): unknown => Reflect.get(P, "readyState", xhr) ?? xhr.readyState;

  /** The browser's InvalidStateError, for an XHR that only looks as if it was sent. */
  const refuse = (): void => send.call(new X());

  /** Read these properties of the XHR another way. */
  const own = (xhr: XMLHttpRequest, st: XhrState, read: (k: string) => unknown, keys: string[]): void => {
    for (const k of keys) {
      try {
        const was = script(xhr, st, k);
        const get = () => read(k);
        Object.defineProperty(xhr, k, { configurable: true, get, set: k === "responseType" ? refuse : undefined });
        st.faked.set(k, { get, was });
      } catch {
        /* ignore */
      }
    }
  };

  /** Take off what GenClass put on the XHR; what a script put there stays. */
  const unfake = (xhr: XMLHttpRequest, st: XhrState): void => {
    for (const k of st.faked.keys()) {
      try {
        const was = script(xhr, st, k);
        delete (xhr as unknown as Record<string, unknown>)[k];
        if (was) Object.defineProperty(xhr, k, was);
      } catch {
        /* ignore */
      }
    }
    st.faked.clear();
  };

  /** The XHR shows this answer, read as its responseType says (status 0: none, as after an error or abort()). */
  const fake = (xhr: XMLHttpRequest, st: XhrState, b: Body, mark: string, readyState = 4): void => {
    put = true;
    unfake(xhr, st);
    const type = xhr.responseType || "";
    const plain = type === "" || type === "text";
    const map = new Map(b.headers.map(([k, v]) => [k.toLowerCase(), v]));
    if (mark) map.set("x-genclass", mark);
    // text can be read while it arrives (readyState 3), everything else once it is complete
    const done = readyState === 4 && !!b.status;
    let response: unknown = plain ? (readyState > 2 ? decode(b) : "") : null;
    if (done && type === "json") {
      try {
        response = JSON.parse(decode(b));
      } catch {
        /* null, as the browser */
      }
    } else if (done && type === "arraybuffer") response = b.body.slice(0);
    else if (done && type === "blob" && typeof Blob !== "undefined") response = new Blob([b.body], { type: map.get("content-type") ?? "" });
    const now: Record<string, unknown> = {
      readyState,
      status: b.status,
      statusText: b.statusText,
      response,
      ...(plain ? { responseText: response } : {}),
      ...(readyState > 2 ? { responseType: type } : {}), // too late to set it
      responseURL: b.url,
      getResponseHeader: (k: string) => map.get(String(k).toLowerCase()) ?? null,
      getAllResponseHeaders: () => [...map].map(([k, v]) => `${k}: ${v}\r\n`).join(""),
    };
    own(xhr, st, (k) => now[k], Object.keys(now));
  };

  /** The app's XHR reads through to the one GenClass sent in its place. */
  const through = (xhr: XMLHttpRequest, st: XhrState, to: XMLHttpRequest): void => {
    put = true;
    const read = (k: string): unknown => {
      const v = (to as unknown as Record<string, unknown>)[k];
      return typeof v === "function" ? v.bind(to) : v;
    };
    own(xhr, st, read, SHOWN);
  };

  /** An answer is only kept where a decision could hand it on (never in observe). */
  const lends = (op: OpRec): boolean => host.mayHold?.(op) !== false;

  const endFailed = (op: OpRec, f: Omit<FailureInfo, "durMs">): FailureInfo => {
    const code = f.kind === "http" ? f.status! : f.kind;
    host.endOp(op, "error", { code, errorText: f.kind === "http" ? `HTTP ${code}` : f.kind === "timeout" ? "timeout" : "network error", failure: true });
    return { ...f, durMs: (op.end ?? host.clock.now()) - op.start };
  };

  /** A hold or wait begins (with what ends it early), or is over. */
  const wait = (st: XhrState, stop?: () => void): void => {
    st.stop = stop;
    if (stop) waits.add(st);
    else waits.delete(st);
  };

  /** The app is never told the events held for it. */
  const forget = (st: XhrState): void => {
    for (const g of st.queue) for (const c of g.calls) c.back?.();
    st.queue = [];
  };

  /** The app gave the request up (abort(), or open() again): nothing of it reaches the app, and nobody waits for it. */
  const drop = (st: XhrState): void => {
    st.dlv = "open";
    st.held = false;
    forget(st);
    const { stop } = st;
    wait(st);
    stop?.();
    st.share?.(false);
    if (st.op && st.op.end === undefined) host.endOp(st.op, "aborted", { code: "aborted" });
  };

  /** The app's own timeout again, where the browser had what was left of it. */
  const unlimit = (xhr: XMLHttpRequest, st: XhrState): void => {
    if (st.limit) xhr.timeout = st.limit;
    st.limit = 0;
  };

  /** The request ended without an answer (abort(), the app's own timeout): the events the browser sends then. */
  const lose = (xhr: XMLHttpRequest, st: XhrState, type: "abort" | "timeout"): void => {
    const op = st.op;
    drop(st);
    st.abortedWhileHeld = true;
    fake(xhr, st, NOTHING, "");
    // all three, whatever a listener does meanwhile
    for (const t of ["readystatechange", type, "loadend"]) fire(xhr, t);
    if (type === "abort" && st.op === op) fake(xhr, st, NOTHING, "", 0);
  };

  /** Answer a request that was never sent, with the events of one that was. */
  const answer = (xhr: XMLHttpRequest, st: XhrState, b: Body, mark: string): void => {
    const op = st.op;
    const size = b.body.byteLength;
    const sent = st.req!.bodyBytes ?? 0;
    const tell = (type: string, to: EventTarget = xhr, n = size, total = n) => {
      if (st.op === op && !st.abortedWhileHeld) fire(to, type, n, total);
    };
    st.onEnd = undefined;
    host.ctx.stick(op!);
    if (sent && xhr.upload && !isRead(st) && st.held) {
      tell("loadstart", xhr.upload, 0, sent);
      for (const t of ["progress", "load", "loadend"]) tell(t, xhr.upload, sent);
    }
    // from the headers on, step by step: an app may choose its responseType, or give up, at readyState 2
    for (const rs of size ? [2, 3, 4] : [2, 4]) {
      if (st.op !== op || st.abortedWhileHeld) return;
      if (rs === 4) {
        st.held = false;
        st.dlv = "open";
      }
      fake(xhr, st, b, mark, rs);
      fire(xhr, "readystatechange");
      if (rs === 3) tell("progress");
    }
    if (st.op !== op || st.abortedWhileHeld) return;
    tell("load");
    fire(xhr, "loadend", xhr.readyState === 4 ? size : 0);
  };

  /** Queue a call; it runs in the zone (zone.js) it would have run in. */
  const queue = (calls: Call[], call: Call): void => {
    const zone = (host.global.Zone as { current: { wrap: (f: Call["run"], source: string) => Call["run"] } } | undefined)?.current;
    calls.push(zone ? { ...call, run: zone.wrap(call.run, "genclass") } : call);
  };

  /** The queued calls for an event. */
  const callsOf = (st: XhrState, ev: Event): Call[] => {
    let g = st.queue.find((x) => x.ev === ev);
    if (!g) st.queue.push((g = { ev, calls: [] }));
    return g.calls;
  };

  /** A listener added while events are held: it also hears those the app has not been told yet. */
  const join = (xhr: XMLHttpRequest, type: string, call: Call): void => {
    const calls = states.get(xhr)?.queue?.find((g) => g.ev.type === type)?.calls;
    if (calls && !calls.some((c) => c.key === call.key)) queue(calls, call);
  };

  /** Run the app's held completion calls, in order. */
  const flush = (xhr: XMLHttpRequest, st: XhrState): void => {
    const { queue } = st;
    host.heard?.(st.op!, st.op!.code);
    if (!queue.length) return; // decided at once: the browser is still telling them
    host.ctx.stick(st.op!);
    // the app gave the XHR up (abort(), open()) in its readystatechange listener: an answer's load and loadend do not
    // follow then, as in the browser; an error's events do
    const answered = !queue.some((g) => /^(error|timeout)$/.test(g.ev.type));
    let over = false;
    for (let g; (g = queue.shift()); ) {
      const { ev, calls } = g;
      let stopped = false;
      // the browser may still be telling this event: its own method stops the listeners that are not queued
      const stop = ev.stopImmediatePropagation;
      try {
        // given up in the load listener, an XHR ends with no bytes
        const now: Record<string, unknown> = { currentTarget: xhr, stopImmediatePropagation: () => ((stopped = true), stop.call(ev)), ...(xhr.readyState === 4 ? {} : { loaded: 0, total: 0, lengthComputable: false }) };
        for (const k of Object.keys(now)) Object.defineProperty(ev, k, { configurable: true, value: now[k] });
      } catch {
        /* the event as it was */
      }
      for (const { run, back } of calls) {
        if (over || stopped) {
          back?.();
          continue;
        }
        try {
          run(ev);
        } catch (e) {
          report(e);
        }
      }
      // an event's own listeners all hear it
      if (ev.type === "readystatechange" && xhr.readyState !== 4) over = answered;
    }
  };

  const isRead = (st: XhrState): boolean => st.req?.method === "GET" || st.req?.method === "HEAD";

  /**
   * Whether a second send cannot surprise the app: asynchronous, a GET or HEAD (a write, or a failure that is not a
   * proxy's: only where the senses are there, src/reflex/writes.ts), no overrideMimeType(), no headers of a good answer
   * received (a stream that broke off), nothing of the failing one read by a listener before it was complete; and after
   * a failure without a status no readystatechange listener, which would miss the second answer's headers, nor an
   * upload.onerror, which was told already.
   */
  const again = (xhr: XMLHttpRequest, st: XhrState, status: number): boolean =>
    st.async && !st.seen && !mimed.has(xhr) && !theirs(xhr, st) && (status ? cured(st, status) : !stepped.has(xhr) && !xhr.onreadystatechange && (isRead(st) || (!!host.writes?.() && !xhr.upload?.onerror)));
  /** An answer that another one may take the place of. */
  const cured = (st: XhrState, status: number): boolean => (host.writes?.() ? FAILURE_STATUS(status) : isRead(st) && XHR_RETRIED_STATUS.has(status));
  const retryable = (xhr: XMLHttpRequest, st: XhrState, status: number): boolean => again(xhr, st, status) && !st.aborting && host.gated(st.op!) && lends(st.op!);

  /**
   * A request the app may see sent again failed, and the app does not know yet: the failure gate (deliver, retry). Where
   * the mode does not permit a retry, the gate delivers at once and only detects.
   */
  const fail = (xhr: XMLHttpRequest, st: XhrState, f: Omit<FailureInfo, "durMs">, look?: Look): void => {
    const op = st.op!;
    const req = st.req!;
    st.share?.(false);
    const failure = endFailed(op, f);
    if (!host.gated(op)) return;
    st.dlv = "held";
    let handled = false;
    const live = () => st.op === op && st.dlv === "held";
    const deliver = () => {
      handled = true;
      if (!live()) return;
      wait(st);
      if (under) unfake(xhr, st);
      st.dlv = "open";
      flush(xhr, st);
    };
    /** Under way again, also for the app's own watchdog. */
    let under = false;
    const begin = (stop: () => void) => {
      under = true;
      fake(xhr, st, NOTHING, "", 1);
      wait(st, () => {
        if (to) abort.call(to);
        stop();
      });
    };
    let to: XMLHttpRequest | undefined;
    let n = op.attempt;
    /** Send it once more. `over` hears how that ended, or null: nobody waits for it now. The app gets it, unless told so. */
    const second = (over: (o: Outcome | null) => unknown): OpRec => {
      to = copy(xhr, st);
      st.at = host.clock.now();
      const next = host.startOp("xhr", req.signature, { detail: op.detail ?? "", attempt: ++n, identity: req.identity, method: req.method, url: req.url, part: req.part, pass: req.pass, asks: req.asks, cause: op });
      const x = to;
      const share = isRead(st) ? undefined : st.lend!(next, x);
      let calm: () => void = () => undefined;
      let end = "load";
      for (const t of ["error", "timeout", "abort"]) hear(x, t, () => (end = t));
      hear(x, "loadend", (e: ProgressEvent) => {
        calm();
        const status = end === "load" ? x.status : 0;
        share?.(status > 0 && status < 400, e.loaded);
        if (end === "abort" || !live()) {
          host.endOp(next, "aborted", { code: "aborted" });
          return over(null);
        }
        if (over({ status, after: x.getAllResponseHeaders() })) {
          if (!status || FAILURE_STATUS(status)) endFailed(next, status ? { kind: "http", status } : { kind: "network" });
          else host.endOp(next, "ok", { code: status });
          return;
        }
        // the first failure never happened: the second attempt's end goes through the gates in its place
        wait(st);
        forget(st);
        st.op = next;
        st.failed = undefined;
        st.loaded = e.loaded;
        st.dlv = "none";
        through(xhr, st, x);
        fire(xhr, "readystatechange");
        if (st.op !== next || st.abortedWhileHeld) return;
        fire(xhr, end, e.loaded);
        fire(xhr, "loadend", xhr.readyState === 4 ? e.loaded : 0);
      });
      try {
        send.call(x, (st.body ?? null) as XMLHttpRequestBodyInit | null);
      } catch (e) {
        host.endOp(next, "error", { code: "network", errorText: String(e), failure: true });
        throw e;
      }
      if (host.gated(next)) calm = host.watchStall(next, req, passiveOnly);
      return next;
    };
    const ctl: Controller = {
      passive: () => {
        if (!handled) deliver();
      },
      proceeded: () => handled || !live(),
      run: (action) => {
        if (handled || !live()) throw new Error("already delivered");
        if (look) {
          begin(deliver);
          // no longer than the app's own timeout
          const limit = xhr.timeout > 0 ? host.clock.setTimeout(() => live() && st.stop?.(), Math.max(0, op.start + xhr.timeout - host.clock.now())) : null;
          const a: Again = {
            gone: () => !live(),
            send: () => new Promise((r) => second((o) => (r((o ??= { status: 0 })), !o.status || o.status >= 400))),
            stop: () => void (to && abort.call(to)),
            give: deliver,
          };
          return look.run(action, a).finally(() => host.clock.clearTimeout(limit));
        }
        if (action !== "retry") throw new Error(`unsupported action ${action}`);
        handled = true;
        const pause = host.writes?.()?.pause(failure, n) ?? BACKOFF_MS;
        return new Promise<ActionEffect>((resolve, reject) => {
          /** The first failure after all. */
          const give = (e: unknown) => {
            deliver();
            reject(e);
          };
          begin(() => {
            cancel();
            give(new Error("aborted"));
          });
          const cancel = host.later(pause, (off) => {
            try {
              if (off) throw new Error("GenClass was turned off");
              if (st.failed === "abort") throw new Error("aborted"); // by the browser, not by the app: window.stop()
              const next = second((o) => void (o || give(new Error("aborted"))));
              resolve({ changed: `Retried ${opLabel(op)} after ${secs(pause)} as attempt ${next.attempt} (#${next.id}); the app will receive that attempt's result.` });
            } catch (e) {
              give(e);
            }
          });
        });
      },
    };
    host.trigger({ trigger: "failure", op, req, failure, ...(look?.spec ?? (host.writes?.() && { can: { retry: n < 4 ? null : "the request was already attempted 4 times" } })) }, ctl, { hold: true, priority: 2 });
  };

  /** An XHR of GenClass's own for the same request: URL, headers and settings. */
  const copy = (xhr: XMLHttpRequest, st: XhrState): XMLHttpRequest => {
    const to = new X();
    // headers that code under GenClass's wrappers (another library's open()) sets by itself are not set twice
    const set = { headers: new Map<string, string>() };
    states.set(to, set as XhrState);
    let url = st.url;
    try {
      url = new URL(url, st.base).href;
    } catch {
      /* as the app wrote it */
    }
    (open as (...a: unknown[]) => void).call(to, st.method, url, true, ...st.rest);
    for (const [k, v] of st.sent) if (!set.headers.has(k)) setHeader.call(to, k, v);
    to.withCredentials = xhr.withCredentials;
    to.timeout = xhr.timeout;
    to.responseType = xhr.responseType;
    return to;
  };

  /**
   * The response completed: ask the delivery gate once (synchronously). Failures go to the failure gate when a second
   * send is possible (or was made), else they are only detected, at loadend.
   */
  const arrive = (xhr: XMLHttpRequest, st: XhrState): void => {
    if (st.dlv !== "none") return;
    st.dlv = "open";
    unlimit(xhr, st);
    const op = st.op;
    if (!op || !st.req || op.end !== undefined || st.failed) return;
    const { status } = xhr;
    if (!status || FAILURE_STATUS(status)) {
      // the event that says why there is no status comes next; what it will be can be told from the time (5 ms: timers)
      const f: Omit<FailureInfo, "durMs"> = status ? { kind: "http", status, statusText: xhr.statusText, after: xhr.getAllResponseHeaders() } : { kind: xhr.timeout > 0 && host.clock.now() - st.at >= xhr.timeout - 5 ? "timeout" : "network" };
      if (op.attempt > 1 || retryable(xhr, st, status)) fail(xhr, st, f, isRead(st) ? undefined : host.writes?.()?.look(op, st.req, f as FailureInfo));
      else host.heard?.(op, status || "network");
      return;
    }
    st.share?.(lends(op));
    host.endOp(op, "ok", { code: status });
    host.ctx.stick(op);
    if (!host.gated(op)) return;
    // the response is in memory: `body.now` reads it synchronously (when the delivery cannot be held, the gate
    // releases it at once and analyzes it before the app's listeners run, for detection only)
    const json = () => xhrJson(xhr);
    const body = Object.assign(() => Promise.resolve(json()), { now: json });
    if (!isRead(st) && status < 300) host.noteResponse?.({ op, req: st.req, status, body });
    st.dlv = "held";
    // for src/reflex/late.ts: what it compares, and how the answer is sent ahead; never given to another request
    const type = (xhr.getResponseHeader("content-type") ?? "").split(";")[0].trim().toLowerCase();
    // as in fetch.ts: binary bodies and parts of a file say nothing about the page (nor is a long text compared)
    const says = status !== 206 && /^$|^text\/|json|xml/.test(type) && st.loaded! <= 65536;
    let words: string | undefined;
    const text = () => {
      const v = says && !gone() ? (xhr.response as unknown) : null;
      return v ? (words = typeof v === "string" ? v : xhr.responseType === "json" ? JSON.stringify(v) : undefined) : words;
    };
    const gone = () => !st || st.op !== op || st.dlv !== "held"; // delivered, or aborted (and maybe used for another request)
    let asked = false;
    // late.ts keeps the handle for a while: from the delivery on it has the text, not the XHR with its whole answer
    const free = () => {
      if (asked && gone()) xhr = st = null!;
    };
    const release = () => {
      if (!gone()) {
        text();
        wait(st);
        st.dlv = "open";
        flush(xhr, st);
      }
      free();
    };
    wait(st, release);
    host.deliver({ op, req: st.req, status, body, type, text, buffered: () => null, gone, abortable: true }, release);
    asked = true;
    free();
  };

  /** An app completion listener is about to run: hold it while the response's delivery is undecided. */
  const gateCall = (xhr: XMLHttpRequest, ev: Event | undefined, run: () => unknown, held: Call): unknown => {
    const st = states.get(xhr);
    // (without an event it is the app itself that calls its handler: `xhr.onerror()`)
    if (!disabled && st?.async && ev) {
      if (st.mute && ev.type === "loadstart") return;
      const rs = xhr.readyState;
      if (rs === 4) arrive(xhr, st);
      if (st.dlv === "held") return queue(callsOf(st, ev), held);
      if (rs > 1 && rs < 4 && !st.faked.has("readyState") && cured(st, xhr.status) && retryable(xhr, st, xhr.status)) {
        // a failing answer is still arriving: once the app read something of it, it is never sent again
        own(xhr, st, (k) => ((st.seen = true), Reflect.get(P, k, xhr) as unknown), ANSWER);
        try {
          return run();
        } finally {
          // unless the listener gave it up and what the XHR shows is another request's
          if (!st.faked.has("readyState")) unfake(xhr, st);
        }
      }
    }
    return run();
  };

  const wrapperOf = (xhr: XMLHttpRequest, listener: unknown, key: string): Wrapped | undefined => wrappers.get(xhr)?.get(listener)?.[key];

  /** A listener that is no longer registered (removed, ran once) is not kept: a held call has its own. */
  const unwrap = (xhr: XMLHttpRequest, listener: unknown, key: string, r: Wrapped): void => {
    const byL = wrappers.get(xhr);
    const byKey = byL?.get(listener);
    if (byKey?.[key] !== r) return;
    delete byKey[key];
    if (!Object.keys(byKey).length) byL!.delete(listener);
  };

  /** The browser does not have it any more. */
  const off = (r: Wrapped): boolean => r.gone || !!(r.opts as AddEventListenerOptions | null | undefined)?.signal?.aborted;

  const wAdd = function (this: XMLHttpRequest, type: string, listener: unknown, opts?: unknown) {
    const key = `${type}|${captureOf(opts)}`;
    // turned off, a listener keeps the wrapper it has: the browser then sees that it is there already
    let r = wrapperOf(this, listener, key);
    if (!r || off(r)) {
      if (disabled || !listener || !COMPLETION.has(type)) return nativeAdd.call(this, type, listener, opts);
      let byL = wrappers.get(this);
      if (!byL) wrappers.set(this, (byL = new Map()));
      // those whose signal aborted go now: a listener on the signal would keep the XHR, with its answer, as long as it lives
      for (const [l, of] of byL) for (const k in of) if (off(of[k])) unwrap(this, l, k, of[k]);
      const once = (opts as AddEventListenerOptions | null | undefined)?.once;
      const n: Wrapped = { gone: false, opts, w: (ev) => gateCall(this, ev, () => (once && unwrap(this, listener, key, n), invoke(listener, this, ev)), n.call) } as Wrapped;
      n.call = {
        key: n,
        // the app may have removed the listener meanwhile
        run: (ev) => {
          if (off(n)) return;
          if (once) wRemove.call(this, type, listener, opts);
          return invoke(listener, this, ev);
        },
        back: () => {
          if (once && !off(n)) nativeAdd.call(this, type, n.w, opts);
        },
      };
      byL.set(listener, { ...byL.get(listener), [key]: (r = n) });
    }
    // (one that is registered already stays as it is, whatever the options say now: the browser ignores a second call)
    wrappedAny = true;
    if (type === "readystatechange") stepped.add(this);
    // added before GenClass, or under a runtime that is off since, the XHR has it already: it is to run once
    nativeRemove.call(this, type, listener, opts);
    nativeAdd.call(this, type, r.w, opts);
    join(this, type, r.call);
  };

  const wRemove = function (this: XMLHttpRequest, type: string, listener: unknown, opts?: unknown) {
    const key = `${type}|${captureOf(opts)}`;
    const r = wrapperOf(this, listener, key);
    if (r) {
      r.gone = true;
      unwrap(this, listener, key, r);
    }
    return nativeRemove.call(this, type, r?.w ?? listener, opts);
  };

  /** on* completion handlers go through the gate too (set before or after open; plain fields or the browser's). */
  const wrapHandlers = (xhr: XMLHttpRequest): void => {
    for (const type of COMPLETION) {
      const prop = `on${type}`;
      let desc: PropertyDescriptor | undefined;
      let o: object | null = xhr;
      while (o && !(desc = Object.getOwnPropertyDescriptor(o, prop))) o = Object.getPrototypeOf(o) as object | null;
      if (desc && !desc.configurable && o === xhr) continue;
      const nativeSet = desc?.set;
      let current: unknown = null;
      try {
        current = desc ? (desc.get ? desc.get.call(xhr) : desc.value) : null;
      } catch {
        current = null;
      }
      let wrapper: ((e: Event) => unknown) | null = null;
      const set = (fn: unknown) => {
        // a held call runs whatever handler is set by then: the app may have replaced or cleared it meanwhile
        const call: Call = { key: set, run: (ev) => wrapper?.(ev) };
        wrapper = typeof fn === "function" ? (ev) => gateCall(xhr, ev, () => invoke(fn, xhr, ev), call) : null;
        if (nativeSet) nativeSet.call(xhr, wrapper);
        if (wrapper) join(xhr, type, call);
      };
      try {
        Object.defineProperty(xhr, prop, { configurable: true, enumerable: true, get: () => wrapper, set });
        set(current);
      } catch {
        /* leave this handler as it is */
      }
    }
  };

  const stateOf = (xhr: XMLHttpRequest): XhrState => {
    let st = states.get(xhr);
    if (!st) {
      const s: XhrState = (st = blank());
      states.set(xhr, s);
      // added once per XHR object (reused objects do not accumulate listeners), never wrapped
      const heard = (e: Event) => {
        const { type } = e;
        const rs = xhr.readyState;
        if (type === "progress") {
          s.loaded = (e as ProgressEvent).loaded;
          if (Math.max(s.loaded, (e as ProgressEvent).total) > MAX_BODY) s.share?.(false); // nobody waits for it
        } else if (type === "readystatechange" && s.op) {
          if (rs === 4) {
            if (s.async) arrive(xhr, s);
            host.ctx.stick(s.op);
          } else if (rs > 1) {
            if (!cured(s, xhr.status)) s.seen = true;
            // responseXML is the browser's to parse: such an answer is not shared
            if (rs === 2 && s.share && /[/+]xml/i.test(xhr.getResponseHeader("content-type") ?? "")) s.share(false);
          }
          // (opened again by a listener of the app's own that heard it first, the XHR is another request's by now)
        } else if ((type === "error" || type === "timeout" || type === "abort") && stateNow(xhr) !== 1) s.failed = type;
        if (s.dlv === "held") {
          callsOf(s, e);
          hear(xhr, "load", heard); // only a held one is needed: a listener may still be added for it
        }
        if (type === "loadend" && stateNow(xhr) !== 1) {
          const f = s.onEnd;
          s.onEnd = undefined;
          f?.();
        }
      };
      for (const t of COMPLETION) if (t !== "load") hear(xhr, t, heard);
      wrapHandlers(xhr);
    }
    return st;
  };

  const wOpen = function (this: XMLHttpRequest, ...args: unknown[]) {
    const st = disabled ? states.get(this) : stateOf(this);
    const was = this.readyState;
    if (st?.op && !disabled) {
      open.apply(new X(), args as never); // a wrong URL or method: the browser's error, and the request goes on
      // opened again: a completed request ends with its result, one still under way is over (the browser drops it)
      if (was === 4 && st.dlv !== "held") {
        const f = st.onEnd;
        st.onEnd = undefined;
        f?.();
      }
      drop(st);
    }
    let quiet = false;
    if (st) {
      if (was & 2) st.busy = true; // readyState 2 or 3
      unfake(this, st);
      unlimit(this, st);
      quiet = was !== 1 && this.readyState === 1;
      Object.assign(st, blank());
      st.method = String(args[0] ?? "GET");
      st.url = String(args[1] ?? "");
      st.async = args.length < 3 || !!args[2]; // undefined is false here
      st.rest = args.slice(3);
      st.base = (host.global.document as { baseURI?: string } | undefined)?.baseURI ?? host.baseHref();
    }
    (open as (...a: unknown[]) => void).apply(this, args);
    // the last request was never sent: for the browser the XHR was open all along, and it says nothing
    if (quiet && this.readyState === 1) fire(this, "readystatechange");
  };

  const wSetHeader = function (this: XMLHttpRequest, name: string, value: string) {
    const st = disabled ? undefined : states.get(this);
    const k = String(name).toLowerCase();
    // set twice, a header is sent with both values
    st?.headers.set(k, st.headers.has(k) ? `${st.headers.get(k)}, ${value}` : String(value));
    return setHeader.call(st?.op ? new X() : this, name, value); // after send(): the browser's error, also while it is held
  };

  const wMime = function (this: XMLHttpRequest, mime: string) {
    mimed.add(this);
    return setMime.call(this, mime);
  };

  const wAbort = function (this: XMLHttpRequest) {
    const st = disabled ? undefined : states.get(this);
    if (!st) return abort.call(this);
    if (this.readyState & 2) st.busy = true; // 2 or 3
    const held = st.dlv === "held";
    if (held || st.held) {
      // the app has not seen the answer, or the request was never sent: drop it and tell the app like a real abort
      if (held) {
        host.emit("xhr.aborted-while-held", {}, st.op);
        drop(st);
        abort.call(this);
      }
      return lose(this, st, "abort");
    }
    if (st.faked.has("readyState")) {
      // an answer of GenClass's own, already delivered: abort() clears it without an event
      st.abortedWhileHeld = true;
      fake(this, st, NOTHING, "", 0);
    }
    st.aborting = true;
    try {
      return abort.call(this);
    } finally {
      st.aborting = false;
    }
  };

  const wSend = function (this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const st = disabled ? undefined : states.get(this);
    // a second send(), or one without open(): the browser's error, also while the first one is held
    if (st?.op || this.readyState !== 1) return refuse();
    if (!st) return send.call(this, body as XMLHttpRequestBodyInit | null | undefined);
    let scope: OpScope | undefined;
    if (host.scopeOf) {
      let abs = st.url;
      try {
        abs = new URL(st.url, host.baseHref() ?? "http://localhost/").href;
      } catch {
        /* keep raw */
      }
      const sc = host.scopeOf({ url: abs, method: st.method.toUpperCase(), channel: "xhr", headers: Object.fromEntries(st.headers) });
      if (sc === "ignore") {
        // requests.ignore: pass-through, no op
        st.dlv = "open";
        return send.call(this, body as XMLHttpRequestBodyInit | null | undefined);
      }
      scope = sc;
    }
    const b = bodyInfo(body, host, false);
    // a Blob is not read for XHR identities; of an XML Document and other objects bodyInfo knows only that they are one
    if (b.key === undefined || b.key.startsWith("j:")) b.key = host.uniqueId();
    const parsed = parseRequest(host, st.method, st.url, b, pairsKey(semantic(st.headers, VOLATILE)));
    parsed.meta.transport = "xhr";
    if (st.headers.size) parsed.meta.headers = [...st.headers.keys()];
    const req = parsed.meta;
    const op = host.startOp("xhr", req.signature, { detail: parsed.detail, identity: req.identity, method: req.method, url: req.url, part: req.part, pass: req.pass, asks: req.asks, ...(scope ? { scope } : {}) });
    st.op = op;
    st.req = req;
    const headers = st.headers;
    st.sent = [...headers];
    const xhr = this;
    /**
     * How this XHR reads its answer: only one that does so in the same way shares it (see src/observe/cache.ts). By its
     * own id, so with nobody, where that cannot be told or the answer could not be kept: bodies that are not text, user
     * and password in open(), overrideMimeType(), a script's own properties, XML (responseXML is the browser's).
     */
    const plain = /^([sqf]:|$)/i.test(b.key);
    const alone =
      !plain || st.rest.some((v) => v != null) || (!xhr.responseType && /xml(?!http)/i.test([st.url, ...st.headers.values()].join()));
    const reads = (): string =>
      alone || mimed.has(xhr) || theirs(xhr, st) || !["", "text", "json", "arraybuffer"].includes(xhr.responseType)
        ? `${op.id}`
        : `${xhr.responseType}|${xhr.withCredentials}`;
    const how = reads();
    // let identical requests share this one's answer (coalesce), as fetch does
    st.lend = (o, x) => {
      let settle!: (b: Buffered | null) => void;
      const e = host.cache.track(req.identity, o, new Promise<Buffered | null>((r) => (settle = r)), how, always(plain ? body : null));
      return (ok, loaded) => {
        e.settledAt = host.clock.now();
        settle(ok && reads() === how ? keep(x, loaded, e.settledAt) : null);
      };
    };
    /** Still held: not sent, answered or aborted, nor the XHR opened for another request. */
    const mine = () => st.op === op && st.held;
    let failed: { e: unknown } | undefined;
    let cancelStall: () => void = () => undefined;
    let waited = false;
    /** A failed write that is just being sent again goes first (src/reflex/writes.ts). */
    let turn: ReturnType<Writes["start"]>;
    const writes = st.async && host.gated(op) ? host.writes?.() : undefined;
    if (writes) {
      let copy: unknown;
      try {
        if (!isRead(st)) copy = st.body = copyBody(body, lends(op) ? STRING_BODY_MAX : 0);
      } catch {
        req.replayable = false;
      }
      turn = writes.start({ op, req, body: always(copy), headers: always(headers), now: !lends(op) || !req.replayable || st.busy });
    }
    st.onEnd = () => {
      cancelStall();
      const status = xhr.status;
      const failed = !!st.failed || !status || FAILURE_STATUS(status);
      st.share?.(!failed && lends(op));
      if (op.end !== undefined) return;
      if (st.failed === "abort") return host.endOp(op, "aborted", { code: "aborted" });
      if (!failed) return host.endOp(op, "ok", { code: status });
      if (isRead(st) && !again(xhr, st, st.failed ? 0 : status)) req.replayable = false; // why it was not held
      const failure = endFailed(op, status && !st.failed ? { kind: "http", status, statusText: xhr.statusText } : { kind: st.failed === "timeout" ? "timeout" : "network" });
      const write = isRead(st) ? undefined : host.writes?.()?.look(op, req, failure)?.spec.write;
      if (host.gated(op)) host.trigger({ trigger: "failure", op, req, failure, ...(write && { write }) }, passiveOnly(), { hold: false, priority: 1 });
    };
    const doSend = () => {
      if (!mine()) return;
      wait(st);
      st.held = false;
      if (host.gated(op) && st.async) cancelStall = host.watchStall(op, req, passiveOnly);
      // the app's own timeout runs from its send(), also when the identical request it waited for brought nothing
      const now = host.clock.now();
      st.at = waited ? op.start : now;
      if (waited && xhr.timeout > 0) {
        put = true;
        st.limit = xhr.timeout;
        xhr.timeout = Math.max(1, st.at + st.limit - now);
      }
      if (how !== `${op.id}`) {
        const share = st.lend!(op, xhr);
        st.share = (ok) => {
          st.share = undefined;
          share(ok, st.loaded);
        };
      }
      try {
        send.call(xhr, body as XMLHttpRequestBodyInit | null | undefined);
      } catch (e) {
        st.onEnd = st.op = undefined; // not sent: the app may call send() again
        st.share?.(false);
        host.endOp(op, "error", { code: "network", errorText: String(e), failure: true });
        failed = { e };
      }
    };
    st.held = true;
    wait(st, doSend);
    const reply = (b: Body, mark: string, status: "ok" | "blocked" = "ok") => {
      wait(st);
      host.endOp(op, status, { code: b.status, synthetic: true });
      answer(xhr, st, b, mark);
    };
    const ctl: Controller = {
      proceeded: () => !mine(),
      stale: () => !mine(),
      passive: doSend,
      run: (action): ActionEffect | Promise<ActionEffect> => {
        if (!mine()) throw new Error("already delivered");
        if (action === "block") {
          reply({ ...NOTHING, status: 503, statusText: "Blocked by GenClass" }, "blocked", "blocked");
          return { changed: `Did not send ${opLabel(op)}; answered 503 (x-genclass: blocked).` };
        }
        if (action === "serve_cached") {
          const b = host.cache.get(req.identity);
          if (!fits(xhr, b)) throw new Error("no cached response");
          reply(b, "cached");
          return { changed: `Did not send ${opLabel(op)}; answered with the cached ${b.status} response from ${secs(host.clock.now() - b.t)} ago (x-genclass: cached).` };
        }
        if (action === "delay") {
          const ms = Math.min(250 * 2 ** host.failureStreak(req.signature), 8000);
          return new Promise<ActionEffect>((resolve) => {
            host.later(ms, () => {
              doSend();
              resolve({ changed: `Delayed ${opLabel(op)} by ${secs(ms)} before sending it.` });
            });
          });
        }
        if (action === "coalesce") {
          const now = host.clock.now();
          const shared = host.cache.shareable(req.identity, op.id, now, how);
          if (!shared) throw new Error("no identical request to share");
          waited = true;
          const other = shared.op;
          // the app's own timeout runs from its send(), whoever answers
          const left = xhr.timeout > 0 ? Math.max(0, op.start + xhr.timeout - now) : Infinity;
          return apart(host, within(host, shared.body, Math.min(host.patience(req, other), left), null)).then((b) => {
            if (!mine()) throw new Error(`the app gave up ${opLabel(op)}`); // (no repair)
            if (!b && xhr.timeout > 0 && host.clock.now() - op.start >= xhr.timeout) {
              lose(xhr, st, "timeout");
              return { changed: `Coalesced ${opLabel(op)} with #${other.id}; the app got its timeout.` };
            }
            if (b?.kind !== "body" || reads() !== how || !host.cache.does(shared, b)) {
              doSend();
              throw new Error(`could not share the response of #${other.id}`);
            }
            host.cache.join(op, shared);
            reply(b, "coalesced");
            return { changed: `Did not send ${opLabel(op)}; reused the ${b.status} response of the identical request #${other.id} (x-genclass: coalesced).` };
          });
        }
        throw new Error(`unsupported action ${action}`);
      },
    };
    // synchronous XHRs complete inside send(): never held
    if (!host.gated(op) || !st.async) doSend();
    else if (turn) {
      body = st.body as XMLHttpRequestBodyInit | null;
      void turn.then(doSend);
    } else {
      // what may be shared with this one is looked up while its situation is built, in this call
      host.cache.reads.set(op.id, how);
      // only text waits: what the app does to its bytes or file after send() is not to be sent
      host.trigger({ trigger: "request", op, req }, ctl, { hold: plain && !st.busy, priority: 2 });
      host.cache.reads.delete(op.id);
    }
    if (failed) throw (failed as { e: unknown }).e;
    if (!mine()) return;
    // nor what it does to its form: the browser reads the body in send()
    if (b.key[0] === "q") body = new URLSearchParams(b.key.slice(2));
    else if (b.key[0] === "f") {
      const form = new FormData();
      (body as FormData).forEach((v, k) => form.append(k, v));
      body = form;
    }
    fire(xhr, "loadstart");
    if (mine()) st.mute = true;
  };

  function passiveOnly(): Controller {
    return {
      passive: () => undefined,
      proceeded: () => true, // the app already has the failure, or keeps waiting for the answer
      run: (a) => {
        throw new Error(`${a} is not available for XMLHttpRequest`);
      },
    };
  }

  try {
    P.open = wOpen as XMLHttpRequest["open"];
    P.send = wSend as XMLHttpRequest["send"];
    P.abort = wAbort as XMLHttpRequest["abort"];
    P.setRequestHeader = wSetHeader as XMLHttpRequest["setRequestHeader"];
    if (typeof setMime === "function") P.overrideMimeType = wMime;
    P.addEventListener = wAdd as XMLHttpRequest["addEventListener"];
    P.removeEventListener = wRemove as XMLHttpRequest["removeEventListener"];
  } catch {
    return null;
  }
  return () => {
    // nothing of GenClass's own is left running: held requests go out, held failures and answers reach the app (also
    // what a listener told of one of them sends now)
    waits.forEach((st) => st.stop?.());
    disabled = true;
    if (P.open === (wOpen as unknown) && !put) P.open = open;
    if (P.send === (wSend as unknown) && !put) P.send = send;
    if (P.abort === (wAbort as unknown)) P.abort = abort;
    if (P.setRequestHeader === (wSetHeader as unknown)) P.setRequestHeader = setHeader;
    if (P.overrideMimeType === wMime) P.overrideMimeType = setMime;
    // listeners added while installed keep their (pass-through) wrappers: once any exists, add/remove stay
    // installed as pass-throughs so removeEventListener still finds them
    const restore = (name: "addEventListener" | "removeEventListener", own: PropertyDescriptor | undefined, w: unknown) => {
      if ((P as unknown as Record<string, unknown>)[name] !== w) return;
      if (own) Object.defineProperty(P, name, own);
      else delete (P as unknown as Record<string, unknown>)[name];
    };
    if (!wrappedAny) {
      restore("addEventListener", ownAdd, wAdd);
      restore("removeEventListener", ownRemove, wRemove);
    }
  };
}
