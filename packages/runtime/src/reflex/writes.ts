// Failed writes: whether sending one again can hurt a correct app.
//
//   retry   at most two more sends in 8 s, 400 ms after the failure and 800 ms after the next (or when Retry-After says).
//           Offered only for a write that does the same when it is done twice, and only as long as nothing else happened:
//           the visitor did nothing since, no newer write went out, nobody else changed the thing.
//
// `unsafe` says which writes must not be done twice. What a PUT, PATCH or DELETE does is up to the server ("PUT
// /mail/7/send", {"qtyReceived": 5}, a mail to the customer with every {"status": "shipped"}), so the method is no proof.
// Without a key the app must have read the thing, and what is sent must be a new value for fields it has. And the server must
// have said when to come back (429 or 503 with Retry-After: it took nothing on), or GenClass looks first. After a lost line,
// a 502 or a plain 503 the work may be done; so before every send, and not before such a write is usually over, the address
// the app read the thing from is read again. Only where the thing still is as it was, all of it, is it sent. Where it is done, or the look says nothing, the app gets its failure: that it was done
// after all is not GenClass's to say. After a 500, a 504 or a time limit nothing is sent.
// `barred` says when a write must not go out now. Both are asked again before every send. The app gets its first
// failure whenever a repeat does not end well (what the server says about the second copy can be the work of the first),
// and at once when the visitor goes on, so that what the app does about the failure (it rolls back, it signs out) never
// lands on top of what they do next. A newer write waits for a repeat that is on its way.
//
// Not offered any more, because a correct app was hurt: holding a write until the browser is online; looking a lost POST
// up in a list (an entry can be there and say that the payment failed). This file gathers numbers for the model and
// carries out what it chooses. It decides nothing (AGENTS.md rule 2).

import type { ActionEffect } from "../decide/exec.js";
import { parseJsonBody } from "../situation/content.js";
import { opLabel } from "../situation/describe.js";
import type { Can, FailureInfo, ReqMeta, SubjectSpec } from "../situation/env.js";
import { isRead, resource, type OpRec } from "../trace/ops.js";
import { guard, lg, type Put, type Sense, type SenseHost } from "./sense.js";

const PAUSE_MS = 400;
/**
 * After these the app's server may never have seen the write, and whether it did is looked up: a line that broke, a gateway
 * without a server behind it. Not after a time limit (504, 408): the server may still be at it. Not after a 500: the
 * app's own code ran, and may have sent its mail before it broke. (Behind some gateways that is a 502 as well, which nothing
 * here can tell: so never twice, see LOOK_AGAIN.)
 */
const LOOK = /^(0|50[23]|52[0-3])$/;
/** Nor after a second gateway's error: the write itself may be what breaks the server, each time after its mail. */
const LOOK_AGAIN = /^(0|52[1-3])$/;
/** A line that breaks later than this was cut by a time limit on the way. */
const CUT_MS = 10_000;
/** Such a write is given this long on the server, or twice the time that it usually takes there. */
const WORK_MS = 1000;
/** (More brought nothing in the visits, and the app waits.) */
const SENDS = 2;
/**
 * The app has its answer at most this long after the failure. (Not shorter: a repeat that is broken off may still be done
 * on a slow server, and then a newer write that waited for it must not be there first.)
 */
const LONGEST_MS = 8000;
/** An identical write that went through this long before is the same intent. */
const TWIN_MS = 3000;
/** What one press or key sets off happens within this time. */
const GESTURE_MS = 50;
/** From a press to the click it makes. */
const PRESS_MS = 1000;
/** After repeats in vain none is offered for this host this long, or until something there goes well. */
const VAIN_MS = 30_000;
const KEEP_MS = 60_000;
const MAX_WRITES = 30;
/** A larger body is neither kept nor sent again. */
const BIG = 64 * 1024;
/** Of so many addresses the last answer is kept, to see what a thing looks like. */
const MAX_SEEN = 12;
const MAX_KNOWN = 200;
const EARLY = "sent before GenClass was ready";
const WENT = "the visitor went on";

/** Fields that say by how much, not to what. */
const RELATIVE = /^(delta|diff|by|(in|de)c(r(ement(by)?)?)?|add|sub(tract)?|adjust(ment)?|toggle)$/i;
/** These hold words as well ("by": who wrote it), and say by how much only with a number. */
const NOUN = /^(delta|diff|by)$/i;
/** Fields that say how a new thing reads; those that name one that is there, or how many of it ("productId", not "paid"); and of these, what the new one stands in. */
const TEXT = /^(text|title|name|label|body|content|message|comment|note|description|subject|email|url)$/i;
const THING = /(^|[_-]|[a-z](?=[A-Z])|product|item|variant)([iI][dD]|[sS]ku|SKU|[sS]lug|[qQ]ty|[qQ]uantity|[aA]mount|[cC]ount)$/;
const IN = /^(list|project|post|user|parent|board|column|group|category|folder|thread|channel|room|chat|team|page|topic|author|owner|task|issue|ticket|event|section|account|org|workspace|customer)/i;
const WORD = /^[a-z][a-z_-]*$/i;
/** The address of a sign-in or sign-out, and of what else changes a session. */
const LOGIN = /\b(log|sign)[-_]?(in|out|off|on)\b/i;
const SESSION = /\bsessions?\b/i;

const DOM = ["pointerdown", "keydown", "blur", "visibilitychange", "pagehide", "pageshow"];

/** Numbers about a failed write (`w.` in features.ts). */
export interface WriteInfo {
  /** Every field that is sent is a new value of a field the app had read (1). */
  absolute?: number | undefined;
  /** The server took nothing on (429). */
  certain?: boolean;
  /** What Retry-After asks for (log of ms). */
  after?: number | undefined;
  /** Whether the server has it is not known: it is looked up before each send. */
  look?: boolean;
  /** How often the app sent a failed write of this kind again by itself. */
  mine?: number | undefined;
}

/** A request as the app made it. The parts are copies, read only when they are needed. */
export interface Sent {
  op: OpRec;
  req: ReqMeta;
  body: () => unknown;
  headers: () => Map<string, string>;
  /** Of a read that ended before this code was here: what its good answer said. */
  text?: () => string | undefined;
  /** It cannot wait (a keepalive request, or it is gone already), or it must not (protected, another origin, a route in observe). */
  now?: boolean;
}

/** What the observer of a failed write can do for it. */
export interface Again {
  /** The app has its answer, or gave the request up. */
  gone(): boolean;
  /** Send it once more. A good answer goes to the app; any other (0: none) stays here, with its Retry-After. */
  send(): Promise<Outcome>;
  /** Break the repeat off that is on its way. */
  stop(): void;
  /** Give the app the first failure. */
  give(): void;
}
export interface Outcome {
  status: number;
  /** Retry-After, or all headers of the answer. */
  after?: string | null | undefined;
}

export interface Look {
  spec: { write: WriteInfo; can: Can };
  run(action: string, a: Again): Promise<ActionEffect>;
}

/** A good answer to a GET. */
export interface Read {
  op: OpRec;
  req: ReqMeta;
  status: number;
  text?: () => string | undefined;
}

type Obj = Record<string, unknown>;

interface Rec extends Sent {
  /** Failed, and counted. */
  asked?: boolean;
  /** The last answer said when to come back: the server took nothing on. */
  refused?: boolean;
  /** The last answer does not say whether it was done, but a look can. */
  unsure?: boolean;
  /** Where a look can be taken, the thing as the app had read it there, and all that is compared. */
  look?: { url: string; list: boolean; x: Obj; all: string };
  /** The app sent it again by itself. */
  redone?: boolean;
  /** A repeat went through then. */
  done?: number;
  /** Why it is not sent again any more. */
  stop?: string;
  same?: string;
  asks?: boolean;
  /** What the app had read of the thing it is about before it sent it; null: nothing. */
  thing?: Obj | null;
}

interface Loop {
  r: Rec;
  a: Again;
  t: number;
  /** Its repeat is on the way. */
  flying?: boolean;
  /** A newer write waits for that. */
  before?: boolean;
  wake?: () => void;
  done: Promise<unknown>;
}

const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const idOf = (x: Obj): unknown => x.id ?? x._id ?? x.uuid ?? x.slug ?? x.key;
const at = (o: { url?: string }): string => resource(o.url);
const hostOf = (o: { url?: string }): string | undefined => o.url?.split("/")[2];
const query = (url: string): string => /\?[^#]*/.exec(url)?.[0] ?? "";

/** (Two bodies that read the same may still differ: that keeps a write back, it never answers one.) */
function textOf(b: unknown): string {
  if (typeof FormData !== "undefined" && b instanceof FormData) {
    const parts: unknown[] = [];
    b.forEach((v, k) => parts.push(k, typeof v === "string" ? v : [v.name, v.size, v.type, v.lastModified]));
    return JSON.stringify(parts);
  }
  if (typeof Blob !== "undefined" && b instanceof Blob) return `${b.size} ${b.type}`;
  return b instanceof ArrayBuffer || ArrayBuffer.isView(b) ? new TextDecoder().decode(b) : String(b ?? "");
}

/** What is sent, with its names: fields of an object or a form, and parameters of the address. */
function fieldsOf(r: Rec): [string, unknown][] {
  const b = r.body();
  const o = parseJsonBody(textOf(b));
  const l = Object.entries(isObj(o) ? o : {});
  if (b && !l.length && typeof (b as FormData).forEach === "function" && !ArrayBuffer.isView(b)) (b as FormData).forEach((v, k) => l.push([k, v]));
  new URLSearchParams(query(r.req.url)).forEach((v, k) => l.push([k, v]));
  return l;
}
const letters = (v: unknown): boolean => typeof v === "string" && /\p{L}/u.test(v);
/** It says by how much; an address that ends in /add does, unless what is added is new: {"text": "Milk", "listId": 3}, not {"id": 7}. */
function relative(r: Rec): boolean {
  const l = fieldsOf(r);
  if (l.some(([k, v]) => RELATIVE.test(k) && !(NOUN.test(k) && letters(v)))) return true;
  return RELATIVE.test(at(r.req).split("/").pop()!) && (l.some(([k]) => THING.test(k) && !IN.test(k)) || !l.some(([k, v]) => TEXT.test(k) && letters(v)));
}

/** What Retry-After asks for, in ms; 0 without one, NaN for a date. */
function asked({ after }: Outcome): number {
  const v = after?.includes("\n") ? /^retry-after: *(.+)/im.exec(after)?.[1] : after;
  return v ? +v * 1000 : 0;
}

/** 429 or 503 with Retry-After. (A 503 without one also comes from a proxy that was tired of waiting for work that is done.) */
const refused = (o: Outcome): boolean => (o.status === 429 || o.status === 503) && asked(o) > 0;

/** How long to wait before a failure that may pass is repeated; undefined when it will not, or only after too long. */
function soon(o: Outcome): number | undefined {
  const ms = asked(o);
  return (/^(0|408|50[0234]|52\d)$/.test(`${o.status || 0}`) || (o.status === 429 && ms)) && ms <= LONGEST_MS ? ms : undefined;
}

/** The entries of a list. */
function rowsOf(b: unknown): Obj[] | undefined {
  const rows = Array.isArray(b) ? (b as unknown[]) : (Object.values(isObj(b) ? b : {}).find(Array.isArray) as unknown[] | undefined);
  return rows?.every((x): x is Obj => isObj(x) && idOf(x) != null) ? rows : undefined;
}

const text = (x: unknown): string => JSON.stringify(x) ?? "";

/**
 * `now` can only be what `was` becomes. A number could still be how many more: it has to be nearer to what was there than
 * either is to nothing (3 and 4, not 3 and 1). A list could be what is added: it holds all of the old one, or is part of it.
 */
function sets(was: unknown, now: unknown): boolean {
  if (typeof was === "number" && typeof now === "string" && now) now = +now;
  if (typeof now === "number") return (typeof was === "number" || (typeof was === "string" && !!was)) && Math.abs(now - +was) <= Math.min(Math.abs(now), Math.abs(+was));
  if (was === null || now === null) return true;
  if (Array.isArray(was) && Array.isArray(now)) {
    const [a, b] = [was, now].map((l) => l.map((x) => (isObj(x) ? text(idOf(x) ?? x) : text(x))));
    return a!.length > 0 && (a!.every((x) => b!.includes(x)) || b!.every((x) => a!.includes(x)));
  }
  if (isObj(was) && isObj(now)) return Object.keys(now).every((k) => k in was && sets(was[k], now[k]));
  return typeof was === typeof now && typeof now !== "object";
}

export class Writes implements Sense {
  private dead = false;
  private leaving = false;
  /** When the visitor last did something, and when they last pressed a button or a key. */
  private acted = -Infinity;
  private pressed = -Infinity;
  private recs: Rec[] = [];
  private loops = new Set<Loop>();
  /** The last answers to GETs, by address without the query. */
  private seen = new Map<string, Read>();
  /** Endpoint: failed writes, and those the app sent again by itself. */
  private known = new Map<string, [number, number]>();
  /** Host: when repeats there last ended in vain. */
  private vain = new Map<string | undefined, number>();
  private unhear: () => void;

  /**
   * `rt`: what GenClass itself sends goes out in its `runAsGenClass`: recorded as its own, and never asked about. (With the
   * fetch as it was at the start: what the app put around it since then, such as a sign-out at a 401, is not for a look.)
   */
  constructor(readonly host: SenseHost, private readonly rt?: { runAsGenClass<T>(name: string, f: () => T): T; isCrossOrigin(url: string): boolean; readonly pageFetch?: typeof fetch | undefined }) {
    const g = host.global as unknown as EventTarget;
    for (const t of DOM) g.addEventListener?.(t, this.heard, /down/.test(t));
    this.unhear = host.env.events.onEvent((e) => {
      // (a press and the click it makes are one: what a field sends when it loses the focus lies between them)
      if (e.kind === "nav" || (e.kind === "user" && host.clock.now() - this.pressed > PRESS_MS)) this.went();
    });
  }

  private heard = (e: { type: string }): void => {
    this.leaving = e.type === "pagehide";
    if (/down/.test(e.type)) this.pressed = this.host.clock.now();
    if (e.type !== "pageshow") this.went();
  };

  /** The visitor does something, here or in another window: before the app hears of it, it hears what failed. */
  private went(): void {
    this.acted = this.host.clock.now();
    const away = this.away();
    for (const l of this.loops) {
      if (this.left(l.r)) this.end(l, WENT);
      if (away && l.before) this.stop(l);
    }
  }

  /** The page is left or hidden: what waits now may never go out. */
  private away = (): boolean => this.leaving || (this.host.global.document as Document | undefined)?.visibilityState === "hidden";

  private left = (r: Rec): boolean => this.acted > r.op.start + GESTURE_MS;

  /** GenClass is turned off, or may do nothing now: every app gets its failure at once, and nothing more is sent. */
  release(): void {
    for (const l of this.loops) {
      l.r.stop ??= "GenClass was turned off";
      this.stop(l);
    }
  }

  /** The app has its failure now, and a repeat that is on its way is broken off. */
  private stop(l: Loop): void {
    l.a.give();
    l.wake?.();
  }

  off(): void {
    this.dead = true;
    for (const t of DOM) (this.host.global as unknown as EventTarget).removeEventListener?.(t, this.heard, /down/.test(t));
    this.unhear();
    this.release();
    this.recs = [];
    this.clear();
  }

  /** (rt.learn.clear) */
  clear(): void {
    this.known.clear();
    this.vain.clear();
    this.seen.clear();
  }

  /** An error of this file's own turns it off, and the app goes on without it. */
  private safe<T>(f: () => T): T | undefined {
    return this.dead ? undefined : guard(this, f);
  }

  features(s: SubjectSpec, _now: number, put: Put): void {
    if (s.trigger === "failure" && s.write) for (const [k, v] of Object.entries(s.write)) put(`w.${k}`, v);
  }

  // ---------------------------------------------------------------------------------------------- what the app sends

  /**
   * The app makes a request. A repeat that it makes out of date is given up; one that is on its way goes first: the promise
   * says when it is over. (No write gets the answer of another one, not even of the very same: "ok" is sent twice in a chat.)
   * What cannot or must not wait, or may never go out if it does (the page is left), goes at once, and the repeat is broken off.
   */
  start(s: Sent): Promise<unknown> | undefined {
    this.host.sent?.(s);
    return this.safe(() => {
      const { env, clock } = this.host;
      for (const l of this.loops) {
        const login = s.headers().get("authorization");
        if (hostOf(s.req) === hostOf(l.r.req) && (signs(s.req) || (login && login !== l.r.headers().get("authorization")))) this.end(l, "the login changed");
      }
      if (isRead(s.req.method)) return undefined;
      const now = clock.now();
      const r: Rec = { ...s };
      // (the app's `init` holds a file as well. Not made here: such a function would hold the request it was made for)
      if (s.req.bodyBytes! > BIG) shed(r);
      this.recs = [...this.recs.filter((x) => x.op.end === undefined || now - x.op.end < KEEP_MS), r].slice(-MAX_WRITES);
      const by = env.ops.userOf(s.op);
      const old = !asks(r) && this.recs.find((x) => x !== r && !x.redone && x.asked && x.done === undefined && env.ops.userOf(x.op) === by && this.same(x) === this.same(r));
      if (old) {
        old.redone = true;
        this.count(r, 0, 1);
      }
      const turn: Promise<unknown>[] = [];
      const atOnce = s.now || this.away();
      for (const l of this.loops) {
        if (l.a.gone() || asks(l.r) || (this.same(l.r) !== this.same(r) && (beside(l.r, s.op) || !crosses(l.r, s.op)))) continue;
        this.end(l, "the app sent a newer write");
        if (l.flying && atOnce) this.stop(l);
        else if (l.flying) turn.push((l.before = true) && l.done);
      }
      return turn.length ? Promise.all(turn).then(() => void (s.op.end === undefined && this.host.held?.(clock.now() - now))) : undefined;
    });
  }

  /** The app is about to get this failed answer. */
  failed(op: OpRec, answer: Response): void {
    this.host.failed?.(op, answer);
  }

  private count(r: Rec, failed: number, again: number): void {
    const [n, m] = this.known.get(r.req.signature) ?? [0, 0];
    this.known.set(r.req.signature, [n + failed, m + again]);
    if (this.known.size > MAX_KNOWN) this.known.delete(this.known.keys().next().value!);
  }

  /** Method, address and body (its idempotency key left out): what two presses of one button have in common. */
  private same(r: Rec): string {
    if (r.same === undefined) {
      const body = textOf(r.body());
      const o = parseJsonBody(body);
      const fields = this.host.env.idempotencyBodyFields?.();
      r.same = `${r.req.method} ${r.req.url} ${isObj(o) ? text(Object.entries(o).filter(([k]) => !fields?.has(k.toLowerCase()))) : body}`;
    }
    return r.same;
  }

  private keyOf(r: Rec): string | undefined {
    const { env } = this.host;
    const h = r.headers();
    for (const k of env.idempotencyHeaders()) if (h.get(k)) return h.get(k);
    const o = parseJsonBody(textOf(r.body()));
    const fields = env.idempotencyBodyFields?.();
    if (isObj(o)) for (const [k, v] of Object.entries(o)) if (v && fields?.has(k.toLowerCase())) return String(v);
    return undefined;
  }

  // ---------------------------------------------------------------------------------------------- what can be done

  /** A write failed: its numbers, and what can be done (nothing once this file turned itself off). */
  look(op: OpRec, req: ReqMeta, f: FailureInfo): Look {
    const no = (why: string): Look => ({ spec: { write: {}, can: { retry: why } }, run: () => Promise.reject(new Error(why)) });
    const look = this.safe(() => {
      const r = this.recs.find((x) => x.op === op);
      if (!r) return no(EARLY);
      if (!r.asked) {
        r.asked = true;
        this.count(r, 1, 0);
      }
      const how = { status: f.kind === "http" ? f.status! : 0, after: f.after };
      this.told(r, how, (op.end ?? this.host.clock.now()) - op.start);
      const wait = f.kind === "timeout" ? undefined : soon(how);
      const why = !req.replayable ? "the request body cannot be replayed" : wait === undefined ? "not after such an answer" : (this.barred(r) ?? this.unsafe(r));
      const [n, m] = this.known.get(req.signature) ?? [0, 0];
      const write: WriteInfo = { absolute: this.absolute(r), certain: f.status === 429, after: asked(how) ? lg(asked(how)) : undefined, ...(!why && this.looks(r) && { look: true }), mine: n > 1 ? m / (n - 1) : undefined };
      return { spec: { write, can: { retry: why } }, run: (_action: string, a: Again) => this.again(r, a, wait ?? 0) };
    });
    return look ?? no("not possible here");
  }

  /** What an answer that took `ms` says about whether the write was done; `again`: that of a repeat (the model was asked with or without a look). */
  private told(r: Rec, o: Outcome, ms: number, again = false): void {
    r.refused = refused(o);
    r.unsure = !r.refused && (!again || !!r.unsure) && (again ? LOOK_AGAIN : LOOK).test(`${o.status || 0}`) && (!!o.status || ms < CUT_MS);
  }

  /** It is sent again only after a look. */
  private looks = (r: Rec): boolean => !!r.unsure && !asks(r) && this.keyOf(r) === undefined;

  /** Why this write must not be sent again now. */
  private barred(r: Rec): string | null {
    const { env, clock } = this.host;
    const { op } = r;
    if (r.stop) return r.stop;
    if (this.leaving) return "the page is leaving";
    if (this.left(r)) return WENT;
    if (env.online() === false) return "the browser is offline";
    if (r.redone || this.known.get(r.req.signature)?.[1]) return "the app tries again by itself";
    const free = asks(r);
    for (const x of this.recs) {
      if (free || x === r || this.same(x) !== this.same(r)) continue;
      if (x.op.end === undefined || [...this.loops].some((l) => l.r === x && l.flying)) return "the same write is in flight";
      if ((x.done ?? (x.op.status === "ok" && (x.op.code as number) < 400 ? x.op.end : -Infinity)) >= op.start - TWIN_MS) return "the same write went through";
    }
    const vain = this.vain.get(hostOf(op)) ?? -Infinity;
    let down = clock.now() - vain < VAIN_MS;
    for (const o of env.ops.byId.values()) {
      if (o.status === "ok" && o.end! > vain && hostOf(o) === hostOf(op)) down = false;
      if (o.code === 401 && o.end! >= op.start && hostOf(o) === hostOf(op)) return "signed out";
      // (GenClass's own repeat is as old as what it repeats)
      if ((o.attempt > 1 ? o.cause! : o.id) <= op.id || !o.method) continue;
      if (hostOf(o) === hostOf(op) && signs(o)) return "the login changed";
      if (!free && !isRead(o.method) && o.identity !== op.identity && crosses(r, o) && !this.recs.some((x) => x.op === o && asks(x))) return "the app sent a newer write";
    }
    if (down) return "the server is down";
    return !free && this.changed(r) ? "it changed meanwhile" : null;
  }

  /** Why this write must not be done twice. */
  private unsafe(r: Rec): string | null {
    const { req } = r;
    if (req.bodyBytes! > BIG) return "its body is large";
    if (req.headers?.some((h) => h.startsWith("if-"))) return "it holds only for the version it was made for";
    if (this.keyOf(r) !== undefined || asks(r)) return null;
    if (fieldsOf(r).some(([k]) => RELATIVE.test(k))) return "it says by how much, not to what";
    const x = r.refused ? this.was(r) : r.unsure ? this.where(r) : null;
    return x && (req.method === "DELETE" ? this.gives(r, x) : this.absolute(r, x)) ? null : `a ${req.method} may have been done already`;
  }

  /**
   * The thing as the place shows it that a look would read, null where none can be trusted: on another origin (cookies go there
   * only when the app says so), with a service worker that may answer from its own store, or in a list that shows only the
   * beginning of a text that is changed.
   */
  private where(r: Rec): Obj | null {
    this.was(r);
    const l = r.look;
    const nav = this.host.global.navigator as Navigator | undefined;
    if (!l || !this.rt?.pageFetch || this.rt.isCrossOrigin(r.req.url) || nav?.serviceWorker?.controller) return null;
    return l.list && Object.entries(sentIn(r, l.x) ?? {}).some(([k, v]) => excerpt(l.x[k], v)) ? null : l.x;
  }

  /** Whether a write says by how much (`by`), and whether it says what it is to be (`sets`, as far as its endpoint showed). */
  says(op: OpRec): { by: boolean; sets: boolean | undefined } | undefined {
    return this.safe(() => {
      const r = this.recs.find((x) => x.op === op);
      if (!r) return undefined;
      const a = this.absolute(r);
      const sets = r.req.method === "DELETE" || (a === undefined ? undefined : !!a);
      return { by: relative(r), sets };
    });
  }

  /** A DELETE of one thing the app had read, by its name (not by its place in the list, not so many of it). */
  private gives(r: Rec, x: Obj | null): boolean {
    return !!x && !query(r.req.url) && !r.body() && String(idOf(x)) === cut(at(r.req))[1];
  }

  /** All that is sent is a new value of a field the app had read, and something is new. */
  private absolute(r: Rec, x = this.was(r)): number | undefined {
    if (!/^(PUT|PATCH)$/.test(r.req.method) || query(r.req.url)) return undefined;
    const o = sentIn(r, x);
    return x && o && sets(x, o) && Object.keys(o).some((k) => text(x[k]) !== text(o[k])) ? 1 : undefined;
  }

  private was(r: Rec): Obj | null {
    return (r.thing ??= this.thing(r, false) ?? null);
  }

  /** An answer since it was sent shows that somebody else changed what it sets, or took the thing away. */
  private changed(r: Rec): boolean {
    const was = this.was(r);
    if (!was) return false;
    const x = this.thing(r, true);
    const o = sentIn(r, was) ?? {};
    return x === null || (!!x && Object.keys(o).some((k) => ![was[k], o[k]].some((v) => text(v) === text(x[k]))));
  }

  /**
   * What the app had read of the thing a write is about before it sent it, or `since` then: at its address, or in the list
   * that holds it. Null: the list does not hold it.
   */
  private thing(r: Rec, since: boolean): Obj | null | undefined {
    const a = at(r.req);
    const [up] = cut(a);
    let last: Obj | null | undefined;
    let best = 1;
    for (const [url, s] of this.seen) {
      if ((since ? s.op.start < r.op.start : s.op.end! > r.op.start) || !(url === a || url === up || (!since && cut(url)[1] === cut(up)[1]))) continue;
      const x = inAnswer(a, url, s.text!());
      if (x === undefined || (x === null && !since)) continue;
      last = x;
      // (a look goes to its own address first, or to the list right above it: /teams/a/members says nothing about /teams/b/members/7)
      const near = url === a ? 2 : +(url === up);
      const all = !since && x && near >= best && !s.op.scope?.protected && shown(a, url, s.text!());
      if (!all) continue;
      best = near;
      r.look = { url: s.req.url, list: near < 2, x: x!, all };
    }
    return last;
  }

  /** Read again what the app had read: why the write must not be sent, or undefined where nothing of it was done. */
  private async done(l: Loop, ms: number): Promise<string | undefined> {
    const { r } = l;
    const { url, all } = r.look!;
    // (with the login the write had; what says something about a body or a version is the write's own)
    const headers = [...r.headers()].filter(([k]) => !/^(content-|if-)/i.test(k));
    const stop = new AbortController();
    const ask = async (): Promise<string | undefined> => {
      const x = await this.rt!.runAsGenClass("look", () => this.rt!.pageFetch!.call(this.host.global, url, { headers, cache: "reload", signal: stop.signal }));
      // (`Age`: a store on the way kept this answer, maybe from before)
      return x.status === 200 && !(+(x.headers.get("age") ?? 0) > 0) ? x.text() : undefined;
    };
    const b = await Promise.race([ask().catch(() => undefined), this.nap(l, ms)]);
    l.wake?.();
    if (b === undefined) stop.abort();
    const a = at(r.req);
    const x = inAnswer(a, resource(url), b || undefined);
    if (x === undefined) return "the server does not say whether it was done";
    if (!x) return "it is gone already";
    // (all of it, not only what is sent: a server can mark an entry as cancelled, or note when it was asked, and do the rest later)
    return shown(a, resource(url), b!) === all ? undefined : "it was done, or somebody else changed it";
  }

  // ---------------------------------------------------------------------------------------------- sending again

  /** It ends here; a repeat that is on its way is over first. */
  private end(l: Loop, why: string): void {
    l.r.stop ??= why;
    if (l.flying) return;
    l.a.give();
    l.wake?.();
  }

  private nap(l: Loop, ms: number): Promise<void> {
    return new Promise((f) => {
      const t = this.host.clock.setTimeout(f, ms);
      l.wake = () => {
        this.host.clock.clearTimeout(t);
        f();
      };
    });
  }

  private over = (l: Loop): boolean => l.a.gone() || !!(l.r.stop ??= this.safe(() => this.barred(l.r) ?? this.unsafe(l.r)) ?? (this.dead ? "GenClass was turned off" : undefined));

  private again(r: Rec, a: Again, first: number): Promise<ActionEffect> {
    const l: Loop = { r, a, t: this.host.clock.now(), done: Promise.resolve() };
    this.loops.add(l);
    const run = this.run(l, first).finally(() => this.loops.delete(l));
    l.done = run.catch(() => undefined);
    return run;
  }

  private async run(l: Loop, first: number): Promise<ActionEffect> {
    const { r, a } = l;
    const { clock } = this.host;
    const label = opLabel(r.op);
    const left = () => l.t + LONGEST_MS - clock.now();
    let from = r.op.start;
    /** (A line that broke says nothing about the server: it may be at work on it as long as such a write usually takes.) */
    const still = () => (this.looks(r) ? from + Math.max(WORK_MS, 2 * (this.host.env.base.latency(r.req.signature)?.p95 ?? 0)) - clock.now() : 0);
    let sends = 0;
    for (let pause = Math.max(PAUSE_MS, first, still()); sends < SENDS && pause < left(); ) {
      await this.nap(l, pause);
      if (this.over(l)) break;
      if (this.looks(r)) {
        const why = await this.done(l, left());
        if (why) r.stop ??= why;
        if (this.over(l)) break;
      }
      sends++;
      from = clock.now();
      l.flying = true;
      const o = await Promise.race([a.send().catch((): Outcome => ({ status: 0 })), this.nap(l, left())]);
      l.flying = false;
      l.wake?.();
      if (!o) {
        // no answer in time (or turned off): the app has its failure before the repeat is broken off
        a.give();
        a.stop();
        break;
      }
      if (o.status > 0 && o.status < 400) {
        r.done = clock.now();
        this.count(r, -1, 0);
        return { changed: `Sent ${label} again (${sends} of ${SENDS}); the app got the ${o.status} of that.` };
      }
      const wait = soon(o);
      this.told(r, o, clock.now() - from, true);
      if (wait === undefined || this.over(l)) break;
      pause = Math.max(PAUSE_MS * 2 ** sends, wait, still());
    }
    if (sends) this.vain.set(hostOf(r.op), clock.now());
    a.give();
    return { changed: `${sends ? `Sent ${label} again, ${sends} times, in vain` : `Did not send ${label} again`}${r.stop ? `: ${r.stop}` : ""}; the app got the first failure.` };
  }

  /** How long a read waits before it is sent again: twice as long each time, or what Retry-After says. */
  pause({ status, after }: FailureInfo, n: number): number {
    return Math.max(200 * 2 ** (n - 1), Math.min(asked({ status: status ?? 0, after }) || 0, LONGEST_MS));
  }

  /**
   * A read takes long, and a second one could be sent beside it (hedge). A GET can hand out the next caller, renew a
   * sign-in or end the other one: only where the server lets its answers be kept, asking twice is nothing to it.
   */
  second(req: ReqMeta): { can: Can } | undefined {
    return this.host.env.cached(req.identity)?.keeps ? undefined : { can: { hedge: "a second request may do something of its own" } };
  }

  // ---------------------------------------------------------------------------------------------- what answers show

  /** A good answer to a GET: what things look like. */
  read(o: Read): void {
    this.host.sent?.(o);
    if (this.dead || o.status !== 200 || !o.text) return;
    this.safe(() => {
      const url = at(o.req);
      // (what the app had read of a thing whose write is still open is looked up before a newer answer takes its place)
      if (this.seen.has(url)) for (const r of this.recs) if (r.op.end === undefined) this.was(r);
      this.seen.delete(url);
      this.seen.set(url, o);
      if (this.seen.size > MAX_SEEN) this.seen.delete(this.seen.keys().next().value!);
    });
  }
}

/** The thing at the address `a` as the answer of `url` shows it (its own, or a list's): null where a list does not hold it, undefined where it says nothing. */
function inAnswer(a: string, url: string, answer: string | undefined): Obj | null | undefined {
  const b = parseJsonBody(answer);
  if (url === a) return [b, ...Object.values(isObj(b) ? b : {})].find((y): y is Obj => isObj(y) && idOf(y) != null) ?? (isObj(b) ? b : undefined);
  const rows = rowsOf(b);
  // (an id that is the place in the list is another thing's once one is gone)
  if (!rows || (rows.length && rows.every((y, i) => +(idOf(y) as string) === i))) return undefined;
  return rows.find((y) => String(idOf(y)) === cut(a)[1]) ?? null;
}

/** What a look compares: the whole answer of the thing's own address, its entry in a list. Empty where there are two lists. */
function shown(a: string, url: string, answer: string | undefined): string {
  const b = parseJsonBody(answer);
  return url === a ? text(b) : isObj(b) && Object.values(b).filter(Array.isArray).length > 1 ? "" : text(inAnswer(a, url, answer));
}

/** `was` may be only the beginning of a text, and what is changed in `now` lies behind it. */
const excerpt = (was: unknown, now: unknown): boolean =>
  typeof was === "string" && typeof now === "string" && was !== now && (/(…|\.\.\.)$/.test(was) || (was.length >= 20 && now.startsWith(was)));

/** Nothing of a large body is kept. */
function shed(r: Rec): void {
  const h = r.headers();
  Object.assign(r, { body: () => "a file", same: `file ${r.op.id}`, headers: () => h });
}

/** The fields that are sent, as JSON; without the name of the thing around them ({"todo": {"title": …}}). */
function sentIn(r: Rec, x: Obj | null): Obj | undefined {
  const o = parseJsonBody(textOf(r.body()));
  if (!isObj(o)) return undefined;
  const [k, ...more] = Object.keys(o);
  return x && k !== undefined && !more.length && !(k in x) && isObj(o[k]) ? (o[k] as Obj) : o;
}

/** A sign-in or sign-out (a session may also only be asked for). */
const signs = (o: { url?: string; method?: string }): boolean => LOGIN.test(at(o)) || (!isRead(o.method!) && SESSION.test(at(o)));

/** A GraphQL query: a POST that only asks. */
function asks(r: Rec): boolean {
  if (r.asks === undefined) {
    const o = r.req.method === "POST" ? parseJsonBody(textOf(r.body())) : undefined;
    r.asks = isObj(o) && typeof o.query === "string" && /^\s*(#.*\s+)*(query\b|fragment\b|\{)/.test(o.query) && !/\b(mutation|subscription)\b/.test(o.query);
  }
  return r.asks;
}
/** `a` is the address `b`, or one it is in. */
const above = (a: string, b: string): boolean => a === b || b.startsWith(`${a}/`);
/** An address, and its last part. */
const cut = (x: string): [string, string] => [x.slice(0, x.lastIndexOf("/")), x.slice(x.lastIndexOf("/") + 1)];
/** Two POSTs to one address make two things. */
const beside = (r: Rec, o: OpRec): boolean => r.req.method === "POST" && o.method === "POST" && at(r.req) === at(o);

/** Whether what the later write `o` did stands in the way of `r`: it is about the same thing, or about one that holds it. */
function crosses(r: Rec, o: OpRec): boolean {
  const a = at(r.req);
  const b = at(o);
  // sent after it by itself, and not in vain: messages have an order
  if (beside(r, o)) return (o.end === undefined || o.status === "ok") && !(o.cause === r.op.cause && o.start - r.op.start <= GESTURE_MS);
  // (a new entry in the list that holds /todos/1 leaves that one alone, but /stars/7 may be the one that is given again)
  if (above(b, a)) return o.method !== "POST" || r.req.method === "DELETE" || a === b || WORD.test(a.slice(b.length + 1).split("/")[0]!);
  if (r.req.method !== "POST" && above(a, b)) return true;
  // /door/1/unlock and /door/1/lock, but not /api/profile and /api/settings
  const [up, last] = cut(a);
  const [up2, last2] = cut(b);
  return up === up2 && WORD.test(last) && WORD.test(last2) && !/^\w+:\/\/[^/]+(\/api)?(\/v\d+)?$/.test(up);
}
