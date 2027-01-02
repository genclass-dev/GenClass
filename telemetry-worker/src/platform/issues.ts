// The issues engine (owner request, 2026-12-05; docs/platform/STATUS.md): the errors an app reports, from every
// source, become issues. An issue is one kind of error of one app. It is counted, it has a lifecycle (open, resolved,
// ignored, open again when it comes back) and it keeps its latest events as samples. Tables: migration 0052.
//
// Invariants:
// - Only what src/platform/model.ts kept of a record is stored: a PBatch's errors and its header fields. Nothing is
//   scrubbed here. The lengths checked here only keep a caller's mistake from writing a row without a bound.
// - Times are the collector's (`now`, a parameter): first_seen, last_seen, the hour and day of a count, and whether an
//   event came after a resolve. A sample keeps the event's own time (`ts`) next to it. No Date.now(), no Math.random():
//   ids are SHA-256 hashes.
// - Counters only add (INSERT ... ON CONFLICT DO UPDATE), so requests at the same time add up. Nothing is read and
//   written back.
//
// Grouping (fingerprintOf, pure). The id of an issue is the first 16 hex characters of the SHA-256 of its key.
// - A fingerprint the app set wins: the key is "\nfingerprint\n" and its parts, one per line. A part `{{ default }}`
//   stands for the default key, and a fingerprint of only such parts is no fingerprint.
// - Else the key is the type, a line break and the culprit, each cut as the `errors` table (migration 0026,
//   src/sentry.ts errorRow) cuts its type and place: 50 and 68 characters. The culprit is the innermost frame that is
//   the app's own, else the innermost frame, written "function (file)" as src/sentry.ts placeOf writes it, with two
//   changes so that a new release does not split an issue. A function name of 1 or 2 characters (a minified one) is
//   left out. A content hash in a file's name becomes `*` and the separator before it `-` (index-4f3a2b1c.js and
//   index.4f3a2b1c.js are index-*.js). A hash is: anywhere in the path, between `-`, `.`, `_`, `~` or the ends, 8 to 64
//   characters that are all hex digits, or all capitals and digits with one of each (esbuild), and a UUID; in the name
//   of a .js, .mjs, .cjs or .css file, the 8 characters before the endings, after a `-` or `.` or as the whole name,
//   made of letters, digits, `_` and `-` (Rollup, Vite), unless they read as a word (small letters; a camel-case name;
//   a name with a number of at most three digits after it). In a bundler's output folder (assets, chunks, immutable,
//   _nuxt, _astro, _next) only small letters read as a word. A frame that has neither a function nor a file left is
//   passed over for the next one outward. Line and column never enter the key.
// - In a built file (a .js, .mjs or .cjs file with a hash taken out of its path) the names are a minifier's: a bare one
//   of up to 3 characters is left out, and so is one of up to 3 before a method's ("n.addItem" is addItem), because
//   the next build has others. When no name is left, the place is the whole file, so the message is a third line of
//   the key, evened out as below but with the property it names, which is code ("reading 'total'"), and without the
//   variable, which is another one in each build (codeMessage). The culprit shown stays the place.
// - With no usable frame the culprit is the message with quoted values, UUIDs, hex runs and digits evened out, cut to
//   68 characters; "(unknown)" without a message. A log message sent with its template ("User %s not found") has the
//   template there, its digits evened out, as the `errors` table has it.
// - So an error with no fingerprint, a function name of 3 characters or more and no hash in its file has the key
//   type + "\n" + place of the `errors` table, and backfillFromErrors carries those rows over. One difference stays:
//   that table looked for the app's frame among the 30 innermost frames, this engine among the 50 model.ts keeps, so
//   a stack whose only app frames lie deeper than 30 gets another place here.
// - The culprit shown (IssueChange, the issue's row) is the whole place; only the key is cut.
//
// Lifecycle. status is open, resolved or ignored (setIssueStatus). Each issue keeps the 20 releases it was seen in
// most recently. A resolve remembers them, without the release the person named as holding the fix. An event the
// collector receives at or after the resolve sets the issue open again (regressed_at, regressions + 1) unless the
// event's release is one of the remembered ones: a client that still runs an old release is no regression. An event
// with no release always does. An ignored issue keeps counting and never regresses. The daily sweep resolves, as
// "auto", an open issue with no event for 14 days; it remembers no release then, so any later event sets it open.
//
// Impact (impactOf, pure), 0 to 100, from the last 7 days:
//   0 when the issue had no event in the last 7 days; else
//   round( sev * (35 * V + 15 * W + 25 * R) + 10 * unhandled + 7 * fatal + 4 * new + 4 * regressed ), at most 100
//   V = min(1, log10(1 + events in 24 h) / 4)       10,000 events in a day is the most
//   W = min(1, log10(1 + events in 7 d) / 5)        100,000 events in a week is the most
//   R = min(1, log10(1 + sessions in 7 d) / 4)      10,000 affected sessions in a week is the most
//   sev = 1 for fatal and error, 0.6 warning, 0.3 info, 0.15 debug and trace
//   unhandled: the app did not catch it. new: first seen in the last 24 hours. regressed: open again after a
//   resolve in the last 7 days.
//
// Bounds. An app has at most ISSUES_MAX issues. At that number a new kind takes the place of a resolved issue, else of
// an open one with no event for QUIET_MS (those with one event first), the one seen longest ago first; an ignored
// issue and one that still happens never leave. With none to give its place, an event of a new kind adds to one
// counter per app (issue_overflow) and is not stored. So many new kinds never push out an issue that still happens,
// and the app's owner frees places by resolving. An issue keeps SAMPLES_KEPT samples of at most SAMPLE_MAX_BYTES each,
// 48 hourly counts and 30 daily counts. Statements per call, whatever the input (at most 100 bound parameters each):
//   recordErrors        one db.batch of at most 31 (it reads 20 errors of a batch: 1 + 3 + 20 upserts + 7)
//   setIssueStatus      1
//   listIssues          one db.batch of 2;  getIssue: one db.batch of 3;  countsFor: 1
//   backfillFromErrors  one db.batch of 2 to read, then one db.batch of at most 29: 2, and 3 per part. A part holds
//                       at most 50 rows and 768 KB in each of its two JSON lists; one sample is at most 16 KB, 34 KB
//                       as JSON text in a list, so a full part holds 23 rows or more and 200 rows make 9 parts at most
//   sweepIssues         one db.batch of 8;  forgetIssues: one db.batch of 4

import type { D1Like, D1Stmt } from "../dashboard.js";
import { cut, ERROR_MESSAGE_MAX, ERROR_PLACE_MAX, ERROR_TYPE_MAX } from "../sentry.js";
import { cleanName, cleanText, FRAMES_MAX, LEVELS, LIMITS, MESSAGE_MAX, SOURCES, type Level, type PBatch, type PCrumb, type PError, type PFrame, type Source } from "./model.js";

// --------------------------------------------------------------------------------------------- limits

/** Issues one app may have. Past that a new kind needs the place of a resolved or quiet one, else it is only counted. */
export const ISSUES_MAX = 400;
/** Sample events kept per issue: the latest ones. */
export const SAMPLES_KEPT = 5;
/** The most one sample's JSON may weigh, in bytes. A larger one loses breadcrumbs, then its outer frames. */
export const SAMPLE_MAX_BYTES = 16 * 1024;
/** Releases remembered per issue: the ones it was seen in most recently. */
export const RELEASES_KEPT = 20;
/** An open issue with no event for this many days is resolved by the sweep. */
export const AUTO_RESOLVE_DAYS = 14;
/** Days in an issue's trend. */
export const TREND_DAYS = 14;
/** Issues one listIssues call returns at most. */
export const LIST_MAX = 100;
/** Issues one listIssues call returns when no limit is given. */
export const LIST_DEFAULT = 50;
/** An issue's statuses (setIssueStatus): open, resolved (by hand or by the sweep) and ignored. */
export const ISSUE_STATUSES = ["open", "resolved", "ignored"] as const;

/** Hourly and daily counts kept per issue. */
const COUNT_HOURS = 48;
const COUNT_DAYS = 30;
/** Rows of the `errors` table one backfill reads, and the most rows and bytes of JSON one of its statements binds. */
const BACKFILL_ROWS = 200;
const BACKFILL_PART_ROWS = 50;
const BACKFILL_PART_BYTES = 768 * 1024;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
/** At ISSUES_MAX an open issue with no event for this long gives its place to a new kind. */
const QUIET_MS = DAY_MS;

// --------------------------------------------------------------------------------------------- types

/** One of ISSUE_STATUSES. */
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

/** What one recordErrors call did to one issue. */
export interface IssueChange {
  id: string;
  /** The call created the issue. */
  isNew: boolean;
  /** The call set a resolved issue open again. */
  regressed: boolean;
  title: string;
  culprit: string;
  /** The issue's level and handled after the call. */
  level: Level;
  handled: boolean | null;
  /** Events of the issue in this call's batch. */
  events: number;
}

/** One issue as listIssues returns it. */
export interface IssueSummary {
  id: string;
  /** The error's type. */
  title: string;
  /** Where it is raised: "function (file)", or its message with values evened out. */
  culprit: string;
  /** The latest event's message. */
  message: string | null;
  level: Level;
  /** false once an event was not caught by the app; true when every one that said was; null when no SDK said. */
  handled: boolean | null;
  status: IssueStatus;
  source: Source;
  platform: string | null;
  release: string | null;
  /** ISO times the collector received the first and the latest event. */
  firstSeen: string;
  lastSeen: string;
  /** Events and affected sessions since firstSeen. */
  events: number;
  sessions: number;
  /** Events in the current UTC hour and the 23 before it. */
  events24h: number;
  /** Events and affected sessions today (UTC) and in the 6 days before. */
  events7d: number;
  sessions7d: number;
  /** Events per UTC day, TREND_DAYS of them, the oldest first and today last. */
  trend: number[];
  /** First seen in the last 24 hours. */
  isNew: boolean;
  /** ISO time an event last set it open again after a resolve. */
  regressedAt: string | null;
  /** 0 to 100 (impactOf). */
  impact: number;
}

/** One sample event of an issue, as model.ts kept it. */
export interface IssueSample {
  id: string;
  /** ISO time the collector received it. */
  at: string;
  /** The event's own time, epoch milliseconds. */
  ts: number;
  type: string;
  message: string | null;
  level: Level;
  handled: boolean | null;
  release: string | null;
  environment: string | null;
  route?: string;
  traceId?: string;
  spanId?: string;
  rec?: string;
  recAt?: number;
  frames: PFrame[];
  crumbs?: PCrumb[];
  debugIds?: Record<string, string>;
}

/** One issue as getIssue returns it: its summary, its other fields, its resolve and its samples. */
export interface IssueDetail extends IssueSummary {
  environment: string | null;
  sdk: string | null;
  service: string | null;
  /** The release of the first event that named one. */
  firstRelease: string | null;
  /** The last resolve; null once the issue was set open or ignored by hand. A regression keeps them. */
  resolvedAt: string | null;
  resolvedRelease: string | null;
  resolvedBy: "user" | "auto" | null;
  regressions: number;
  /** The latest first, at most SAMPLES_KEPT. */
  samples: IssueSample[];
}

/** What impactOf reads. */
export interface ImpactInput {
  events24h: number;
  events7d: number;
  sessions7d: number;
  handled: boolean | null;
  level: string;
  isNew: boolean;
  regressed: boolean;
}

type Row = Record<string, unknown>;

// --------------------------------------------------------------------------------------------- small helpers

const ENC = new TextEncoder();
const ID_RE = /^[0-9a-f]{16}$/;
const rowsOf = (r: unknown): Row[] => ((r as { results?: Row[] } | null | undefined)?.results ?? []) as Row[];
const iso = (ms: number): string => new Date(ms).toISOString();
const dayKey = (ms: number): string => iso(ms).slice(0, 10);
const hourKey = (ms: number): string => iso(ms).slice(0, 13);
/** `?from, ?from+1, ...`, n of them. */
const marks = (from: number, n: number): string => Array.from({ length: n }, (_, i) => `?${from + i}`).join(", ");
/**
 * A text of a batch as it is bound: null unless a string with something in it, and never longer than twice `max`
 * (model.ts counts whole characters, which can be two units each).
 */
const text = (v: unknown, max: number): string | null => (typeof v === "string" && v.length > 0 ? (v.length > 2 * max ? v.slice(0, 2 * max) : v) : null);
const levelOf = (v: unknown): Level => (typeof v === "string" && (LEVELS as readonly string[]).includes(v) ? (v as Level) : "error");
const sourceOf = (v: unknown): Source => (typeof v === "string" && (SOURCES as readonly string[]).includes(v) ? (v as Source) : "other");
const flag = (v: unknown): boolean | null => (v == null ? null : !!v);
const count = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const str = (v: unknown): string | null => (v == null ? null : String(v));

async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", ENC.encode(s));
  let out = "";
  for (const b of new Uint8Array(d)) out += b.toString(16).padStart(2, "0");
  return out;
}

// --------------------------------------------------------------------------------------------- grouping

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/** Folders a bundler writes hashed files to. */
const BUNDLE_DIR = /^(?:assets|chunks|immutable|_nuxt|_astro|_next)$/;

/** A part of a name that is a content hash by its alphabet alone: hex digits, or capitals and digits with one of each. */
const hashToken = (t: string): boolean => t.length >= 8 && t.length <= 64 && (/^[0-9a-f]+$/.test(t) || /^[0-9A-F]+$/.test(t) || (/^[0-9A-Z]+$/.test(t) && /\d/.test(t) && /[A-Z]/.test(t)));

/**
 * Eight characters of letters, digits, `_` and `-` are a hash (as Rollup and Vite write one) unless they read as a
 * word: small letters only; or, outside a bundler's folder, a camel-case name, also with a number of at most three
 * digits after it. A whole file name of letters only is a word outside a bundler's folder.
 */
function looksHashed(h: string, alone: boolean, bundled: boolean): boolean {
  const s = h.replace(/[-_]/g, "");
  if (/^[a-z]*$/.test(s)) return false;
  if (bundled) return true;
  const m = /^([A-Za-z]+)\d{0,3}$/.exec(s);
  if (!m) return true; // digits among the letters
  return !alone && /[A-Z]{2}|[A-Z]$/.test(m[1]!);
}

/** A built file's own name with the hash before its endings as `*`: index-DiwrgTda.js and index.DiwrgTda.js are index-*.js. */
function stemHash(base: string, bundled: boolean): string {
  if (!/\.(?:m?js|cjs|css)$/.test(base)) return base;
  let end = base.length;
  for (let k = 0; k < 3; k++) {
    const dot = base.lastIndexOf(".", end - 1);
    if (dot <= 0 || !/^[A-Za-z0-9]{1,6}$/.test(base.slice(dot + 1, end))) break;
    end = dot;
  }
  if (end < 8) return base;
  const h = base.slice(end - 8, end);
  const sep = end > 8 ? base[end - 9] : "";
  if (!/^[A-Za-z0-9_-]{8}$/.test(h) || (end > 8 && sep !== "-" && sep !== ".")) return base;
  if (!looksHashed(h, end === 8, bundled)) return base;
  return `${end > 8 ? `${base.slice(0, end - 9)}-` : ""}*${base.slice(end)}`;
}

/** One part of a path with its hash tokens as `*` and the separator before each as `-`. */
function evenTokens(part: string): string {
  const t = part.replace(UUID, "00000000").split(/([-._~])/);
  let changed = false;
  for (let i = 0; i < t.length; i += 2) {
    if (!hashToken(t[i]!)) continue;
    t[i] = "*";
    if (i > 0) t[i - 1] = "-";
    changed = true;
  }
  return changed ? t.join("") : part;
}

/** A frame's file with the content hashes in its name taken out, so that a new build names the same file. */
export function stableFile(file: string): string {
  const parts = file.split("/");
  const last = parts.length - 1;
  const bundled = parts.some((p, i) => i < last && BUNDLE_DIR.test(p));
  return parts.map((p, i) => evenTokens(i === last ? stemHash(p, bundled) : p)).join("/");
}

/**
 * A function's name in a built file, without what a minifier wrote: "n.addItem" is addItem. null when nothing else is
 * there: "D0n", "new n", "Object.a". A method's own name is written by the app, so one of 3 characters is kept.
 */
function builtName(name: string): string | null {
  const dot = name.lastIndexOf(".");
  const own = name.slice(dot + 1);
  if (own === "<anonymous>" || [...own.replace(/^new /, "")].length <= (dot < 0 ? 3 : 2)) return null;
  return dot >= 0 && /^[\w$]{1,3}$/.test(name.slice(0, dot)) ? own : name;
}

/** Where a frame is, and whether that is a whole built file: no function's name is left to tell its bugs apart. */
interface Place {
  at: string;
  whole: boolean;
}

/** A frame as a place, "function (file)" as src/sentry.ts placeOf writes it; null when nothing of it is left. */
function framePlace(f: PFrame | null | undefined): Place | null {
  const name = text(f?.fn, 100);
  const path = text(f?.file, 120);
  const file = path ? stableFile(path) : null;
  const built = file !== null && file !== path && /\.[mc]?js$/.test(file);
  // a name of 1 or 2 characters is a minifier's: it is another one in the next build
  const fn = !name ? null : built ? builtName(name) : [...name].length > 2 ? name : null;
  if (!fn && !file) return null;
  return { at: fn && file ? `${fn} (${file})` : (fn ?? `(${file})`), whole: built && !fn };
}

/** Where an error was raised: the app's own innermost frame that has a place, else the innermost frame that has one. */
function placeOf(frames: (PFrame | null | undefined)[]): Place | null {
  for (let i = frames.length - 1; i >= 0; i--) {
    const place = frames[i]?.app === true ? framePlace(frames[i]) : null;
    if (place) return place;
  }
  for (let i = frames.length - 1; i >= 0; i--) {
    const place = framePlace(frames[i]);
    if (place) return place;
  }
  return null;
}

/** A message with what differs from one event to the next evened out: quoted values, UUIDs, hex runs, digits. */
function evenOut(message: string): string {
  return message
    .replace(/(?<![A-Za-z0-9])'[^']{0,200}'(?![A-Za-z0-9])/g, "'*'")
    .replace(/(?<![A-Za-z0-9])"[^"]{0,200}"(?![A-Za-z0-9])/g, '"*"')
    .replace(/(?<![A-Za-z0-9])`[^`]{0,200}`(?![A-Za-z0-9])/g, "`*`")
    .replace(UUID, "0")
    .replace(/\b0x[0-9a-f]{1,64}\b/gi, "0")
    .replace(/\b[0-9a-f]{8,600}\b/gi, (m) => (/\d/.test(m) ? "0" : m))
    .replace(/\d{1,600}/g, "0");
}

/**
 * The message of an error in a built file as one text for every build: evened out, but with the property it names
 * (code, not a value) and without the minified variable, which browsers write first ("e.total is undefined"), after
 * the property (Firefox) or after "evaluating" (Safari). Cut first as the `errors` table cuts it, so that its rows give the same text.
 */
function codeMessage(message: string): string {
  return evenOut(
    cut(message, ERROR_MESSAGE_MAX)
      .replace(/^[\w$]{1,3}(?=\.[A-Za-z_$]| is (?:not|undefined|null)\b)/, "*")
      .replace(/^can't access property "([\w$]{1,60})", [\w$]{1,3}(?=[ .])/, "can't access property $1, *")
      .replace(/\(evaluating '[\w$]{1,3}((?:\.[\w$]{1,60}){1,6})'\)/, "(evaluating *$1)")
      .replace(/(\((?:reading|setting)|\bproperty) '([\w$]{1,60})'/, "$1 $2"),
  );
}

const isDefault = (p: string): boolean => /^\{\{\s{0,8}default\s{0,8}\}\}$/.test(p);

/**
 * How an error is grouped: the key its issue's id is made of, the issue's title (the error's type) and its culprit
 * (where it is raised). Pure: the same error gives the same answer. Never throws, whatever it is given. The rules
 * are in this file's header.
 */
export function fingerprintOf(e: PError): { key: string; title: string; culprit: string } {
  const title = cut(text(e?.type, 60) ?? "", 60) || "Error";
  const frames: (PFrame | null | undefined)[] = Array.isArray(e?.frames) ? e.frames.slice(-FRAMES_MAX) : [];
  const message = text(e?.message, MESSAGE_MAX);
  const template = text(e?.template, MESSAGE_MAX);
  const place = placeOf(frames);
  // a template is one text for every event of its kind: only its digits are evened out, as src/sentry.ts does
  const said = template ? template.replace(/\d{1,600}/g, "0") : message ? evenOut(message) : "";
  const culprit = place?.at || cut(said, ERROR_PLACE_MAX) || "(unknown)";
  // cut as the `errors` table cuts its type and place, so that its rows have the key a new event of theirs gets
  const which = place?.whole && message ? `\n${cut(codeMessage(message), ERROR_PLACE_MAX)}` : "";
  const base = `${cut(title, ERROR_TYPE_MAX)}\n${cut(culprit, ERROR_PLACE_MAX)}${which}`;
  const parts: string[] = [];
  for (const p of Array.isArray(e?.fingerprint) ? e.fingerprint.slice(0, 4) : []) {
    const part = text(p, 80);
    if (part) parts.push(part);
  }
  if (!parts.length || parts.every(isDefault)) return { key: base, title, culprit };
  return { key: `\nfingerprint\n${parts.map((p) => (isDefault(p) ? base : p)).join("\n")}`, title, culprit };
}

/** An issue's id: the first 16 hex characters of the SHA-256 of its grouping key. */
export async function issueId(key: string): Promise<string> {
  return (await sha256Hex(key)).slice(0, 16);
}

// --------------------------------------------------------------------------------------------- impact

const SEVERITY: Record<string, number> = { fatal: 1, error: 1, warning: 0.6, info: 0.3, debug: 0.15, trace: 0.15 };
/** A level's weight; 1 for anything that is not a level (an own key only: "toString" is no level). */
const severityOf = (level: unknown): number => (typeof level === "string" && Object.hasOwn(SEVERITY, level) ? SEVERITY[level]! : 1);

/**
 * How much an issue matters now, 0 to 100, from its last 7 days: how many events (log scale), how many sessions it
 * hit, whether the app caught it, its level, and whether it is new or came back. The formula is in this file's
 * header. More events or sessions never lower it.
 */
export function impactOf(i: ImpactInput): number {
  const e7 = count(i?.events7d);
  if (e7 <= 0) return 0;
  const part = (n: number, top: number): number => Math.min(1, Math.log10(1 + n) / top);
  const base = 35 * part(count(i.events24h), 4) + 15 * part(e7, 5) + 25 * part(count(i.sessions7d), 4);
  const score = severityOf(i.level) * base + (i.handled === false ? 10 : 0) + (i.level === "fatal" ? 7 : 0) + (i.isNew === true ? 4 : 0) + (i.regressed === true ? 4 : 0);
  return Math.max(0, Math.min(100, Math.round(score)));
}

// --------------------------------------------------------------------------------------------- writing

/** What is stored of one event as a sample (issue_events.data). */
type SampleData = Omit<IssueSample, "id" | "at">;

/**
 * One event as a sample's JSON of at most SAMPLE_MAX_BYTES. One that is larger loses its breadcrumbs (the oldest
 * half at a time), then its outer frames (half at a time, with the debug ids of files no kept frame names), then its
 * debug ids. null when even that is too large, which what model.ts keeps cannot be.
 */
function sampleJson(e: PError, head: { release: string | null; environment: string | null }): string | null {
  const frames = Array.isArray(e.frames) ? e.frames.slice(-FRAMES_MAX) : [];
  const crumbs = Array.isArray(e.crumbs) && e.crumbs.length ? e.crumbs.slice(-30) : undefined;
  const debugIds = e.debugIds && typeof e.debugIds === "object" && Object.keys(e.debugIds).length ? e.debugIds : undefined;
  const route = text(e.route, 800);
  const traceId = text(e.traceId, 32);
  const spanId = text(e.spanId, 16);
  const rec = text(e.rec, 16);
  const s: SampleData = {
    ts: typeof e.ts === "number" && Number.isFinite(e.ts) ? e.ts : 0,
    type: text(e.type, 60) ?? "Error",
    message: text(e.message, MESSAGE_MAX),
    level: levelOf(e.level),
    handled: typeof e.handled === "boolean" ? e.handled : null,
    release: head.release,
    environment: head.environment,
    ...(route ? { route } : {}),
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    ...(rec ? { rec } : {}),
    ...(typeof e.recAt === "number" && Number.isFinite(e.recAt) ? { recAt: e.recAt } : {}),
    frames,
    ...(crumbs ? { crumbs } : {}),
    ...(debugIds ? { debugIds } : {}),
  };
  let json = JSON.stringify(s);
  for (let pass = 0; pass < 16 && ENC.encode(json).length > SAMPLE_MAX_BYTES; pass++) {
    if (s.crumbs) {
      s.crumbs = s.crumbs.slice(Math.ceil(s.crumbs.length / 2));
      if (!s.crumbs.length) delete s.crumbs;
    } else if (s.frames.length > 1) {
      s.frames = s.frames.slice(Math.floor(s.frames.length / 2));
      if (s.debugIds) {
        const files = new Set(s.frames.map((f) => f?.file));
        s.debugIds = Object.fromEntries(Object.entries(s.debugIds).filter(([file]) => files.has(file)));
      }
    } else if (s.debugIds) {
      delete s.debugIds;
    } else {
      return null;
    }
    json = JSON.stringify(s);
  }
  return ENC.encode(json).length <= SAMPLE_MAX_BYTES ? json : null;
}

/** The errors of a batch that belong to one issue. */
interface Group {
  id: string;
  title: string;
  culprit: string;
  events: number;
  sessions: number;
  /** false when one of them was not caught; else true when one said it was caught; else null. */
  handled: boolean | null;
  /** The last one in the batch. */
  latest: PError;
  /** The last SAMPLES_KEPT of them, with their place in the batch. */
  samples: { e: PError; seq: number }[];
}

// ?1 token ?2 id ?3 title ?4 culprit ?5 message ?6 level ?7 handled ?8 source ?9 platform ?10 sdk ?11 service
// ?12 release ?13 environment ?14 now ?15 events ?16 sessions ?17 ISSUES_MAX ?18 RELEASES_KEPT
// A new kind is inserted only while the app has fewer than ISSUES_MAX issues; a kind that exists always adds up.
// `releases` keeps the RELEASES_KEPT releases seen most recently, the latest last: a release seen again moves last.
const UPSERT =
  "INSERT INTO issues (token, id, title, culprit, message, level, handled, status, source, platform, sdk, service, release, environment, first_release, releases, first_seen, last_seen, events, sessions) " +
  "SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'open', ?8, ?9, ?10, ?11, ?12, ?13, ?12, CASE WHEN ?12 IS NULL THEN '[]' ELSE json_array(?12) END, ?14, ?14, ?15, ?16 " +
  "WHERE EXISTS (SELECT 1 FROM issues WHERE token = ?1 AND id = ?2) OR (SELECT COUNT(*) FROM issues WHERE token = ?1) < ?17 " +
  "ON CONFLICT (token, id) DO UPDATE SET message = excluded.message, level = excluded.level, " +
  "handled = CASE WHEN excluded.handled = 0 OR issues.handled = 0 THEN 0 ELSE COALESCE(excluded.handled, issues.handled) END, " +
  "source = excluded.source, platform = excluded.platform, sdk = excluded.sdk, service = excluded.service, release = excluded.release, environment = excluded.environment, " +
  "first_release = COALESCE(issues.first_release, excluded.first_release), " +
  "releases = CASE WHEN ?12 IS NULL OR json_extract(issues.releases, '$[#-1]') = ?12 THEN issues.releases " +
  "ELSE json_insert(CASE WHEN EXISTS (SELECT 1 FROM json_each(issues.releases) WHERE value = ?12) " +
  "THEN json_remove(issues.releases, (SELECT fullkey FROM json_each(issues.releases) WHERE value = ?12 LIMIT 1)) " +
  "WHEN json_array_length(issues.releases) >= ?18 THEN json_remove(issues.releases, '$[0]') ELSE issues.releases END, '$[#]', ?12) END, " +
  "first_seen = MIN(issues.first_seen, excluded.first_seen), last_seen = MAX(issues.last_seen, excluded.last_seen), " +
  "events = issues.events + excluded.events, sessions = issues.sessions + excluded.sessions";

// The issues that give their place to a batch's new kinds: as many as the app would be over ISSUES_MAX with them.
// ?1 token ?2 the batch's ids as a JSON list ?3 the time before which an open issue is quiet ?4 ISSUES_MAX
const LEAVING =
  "SELECT id FROM issues WHERE token = ?1 AND (status = 'resolved' OR (status = 'open' AND last_seen < ?3)) AND id NOT IN (SELECT value FROM json_each(?2)) " +
  "ORDER BY status = 'resolved' DESC, MIN(events, 2), last_seen, id LIMIT MAX(0, (SELECT COUNT(*) FROM issues WHERE token = ?1) - ?4 + " +
  "(SELECT COUNT(*) FROM json_each(?2) WHERE value NOT IN (SELECT id FROM issues WHERE token = ?1)))";
/** Deletes them, their samples and counts first: each statement reads the same list while the issues are there. */
const LEAVE = [
  `DELETE FROM issue_events WHERE token = ?1 AND issue_id IN (${LEAVING})`,
  `DELETE FROM issue_counts WHERE token = ?1 AND id IN (${LEAVING})`,
  `DELETE FROM issues WHERE token = ?1 AND id IN (${LEAVING})`,
];

/**
 * Store a batch's errors as issues, in one db.batch (one transaction). Each error adds to its issue's row (created
 * when the kind is new and the app has room), to the issue's counts of the hour and the day (events, and one session
 * per error with `first`), and the last SAMPLES_KEPT errors of a kind become its samples; older samples and counts
 * go in the same batch. A resolved issue is set open again by the rule in this file's header. Returns one change per
 * issue the batch touched, in the order they first appear; a kind that was not stored (the app is at ISSUES_MAX and
 * none of its issues gives its place) is left out and counted in issue_overflow. Reads at most LIMITS.errors errors of
 * the batch.
 */
export async function recordErrors(db: D1Like, token: string, batch: PBatch, now: Date): Promise<IssueChange[]> {
  const errors = Array.isArray(batch?.errors) ? batch.errors.slice(0, LIMITS.errors).filter((e) => e !== null && typeof e === "object" && !Array.isArray(e)) : [];
  if (!errors.length) return [];
  const nowMs = now.getTime();
  const at = iso(nowMs);
  const prints = errors.map((e) => fingerprintOf(e));
  const keys = await Promise.all(prints.map((p) => issueId(p.key)));

  const groups = new Map<string, Group>();
  errors.forEach((e, seq) => {
    const id = keys[seq]!;
    let g = groups.get(id);
    if (!g) {
      g = { id, title: prints[seq]!.title, culprit: prints[seq]!.culprit, events: 0, sessions: 0, handled: null, latest: e, samples: [] };
      groups.set(id, g);
    }
    g.events++;
    if (e.first === true) g.sessions++;
    if (e.handled === false) g.handled = false;
    else if (e.handled === true && g.handled === null) g.handled = true;
    g.latest = e;
    g.samples.push({ e, seq });
    if (g.samples.length > SAMPLES_KEPT) g.samples.shift();
  });
  const list = [...groups.values()];
  const ids = list.map((g) => g.id);
  const idMarks = marks(4, ids.length);

  const release = text(batch.release, 64);
  const environment = text(batch.environment, 40);
  const head = [sourceOf(batch.source), text(batch.platform, 24), text(batch.sdk, 48), text(batch.service, 60), release, environment];
  const stmts: D1Stmt[] = [db.prepare(`SELECT id, status FROM issues WHERE token = ?1 AND id IN (${marks(2, ids.length)})`).bind(token, ...ids)];
  for (const sql of LEAVE) stmts.push(db.prepare(sql).bind(token, JSON.stringify(ids), iso(nowMs - QUIET_MS), ISSUES_MAX));
  for (const g of list) {
    const handled = g.handled === null ? null : g.handled ? 1 : 0;
    stmts.push(db.prepare(UPSERT).bind(token, g.id, g.title, g.culprit, text(g.latest.message, MESSAGE_MAX), levelOf(g.latest.level), handled, ...head, at, g.events, g.sessions, ISSUES_MAX, RELEASES_KEPT));
  }
  stmts.push(
    // a resolved issue comes back, unless the event's release is one the resolve remembered
    db
      .prepare(
        `UPDATE issues SET status = 'open', regressed_at = ?2, regressions = regressions + 1 WHERE token = ?1 AND id IN (${idMarks}) AND status = 'resolved' AND resolved_at <= ?2 ` +
          "AND (?3 IS NULL OR NOT EXISTS (SELECT 1 FROM json_each(issues.resolved_releases) WHERE value = ?3))",
      )
      .bind(token, at, release, ...ids),
    // the hour's and the day's counts of every issue that has a row
    db
      .prepare(
        `WITH b(id, ev, se) AS (VALUES ${list.map((_, i) => `(?${4 + 3 * i}, ?${5 + 3 * i}, ?${6 + 3 * i})`).join(", ")}), k(bucket) AS (VALUES (?2), (?3)) ` +
          "INSERT INTO issue_counts (token, id, bucket, events, sessions) SELECT ?1, b.id, k.bucket, b.ev, b.se FROM b, k WHERE EXISTS (SELECT 1 FROM issues i WHERE i.token = ?1 AND i.id = b.id) " +
          "ON CONFLICT (token, id, bucket) DO UPDATE SET events = issue_counts.events + excluded.events, sessions = issue_counts.sessions + excluded.sessions",
      )
      .bind(token, dayKey(nowMs), hourKey(nowMs), ...list.flatMap((g) => [g.id, g.events, g.sessions])),
    db
      .prepare(`DELETE FROM issue_counts WHERE token = ?1 AND id IN (${idMarks}) AND ((length(bucket) = 13 AND bucket < ?2) OR (length(bucket) = 10 AND bucket < ?3))`)
      .bind(token, hourKey(nowMs - (COUNT_HOURS - 1) * HOUR_MS), dayKey(nowMs - (COUNT_DAYS - 1) * DAY_MS), ...ids),
    // the events of kinds that got no row: the app is at ISSUES_MAX
    db
      .prepare(
        `WITH b(id, n) AS (VALUES ${list.map((_, i) => `(?${3 + 2 * i}, ?${4 + 2 * i})`).join(", ")}) ` +
          "INSERT INTO issue_overflow (token, events, first_at, last_at) SELECT ?1, n, ?2, ?2 FROM (SELECT SUM(b.n) AS n FROM b WHERE NOT EXISTS (SELECT 1 FROM issues i WHERE i.token = ?1 AND i.id = b.id)) WHERE n > 0 " +
          "ON CONFLICT (token) DO UPDATE SET events = issue_overflow.events + excluded.events, last_at = excluded.last_at",
      )
      .bind(token, at, ...list.flatMap((g) => [g.id, g.events])),
  );

  // the samples, all in one statement: {i: issue, h: sample id, s: place in the batch, d: the sample's JSON}
  const samples: { i: string; s: number; d: string }[] = [];
  for (const g of list) {
    for (const { e, seq } of g.samples) {
      const json = sampleJson(e, { release, environment });
      if (json) samples.push({ i: g.id, s: seq, d: json });
    }
  }
  if (samples.length) {
    const hashes = await Promise.all(samples.map((s) => sha256Hex(s.d)));
    const rows = JSON.stringify(samples.map((s, n) => ({ ...s, h: hashes[n]!.slice(0, 16) })));
    stmts.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO issue_events (token, issue_id, id, at, seq, data) " +
            "SELECT ?1, json_extract(j.value, '$.i'), json_extract(j.value, '$.h'), ?2, json_extract(j.value, '$.s'), json_extract(j.value, '$.d') FROM json_each(?3) j " +
            "WHERE EXISTS (SELECT 1 FROM issues WHERE token = ?1 AND id = json_extract(j.value, '$.i'))",
        )
        .bind(token, at, rows),
      db
        .prepare(
          `DELETE FROM issue_events WHERE token = ?1 AND issue_id IN (${marks(3, ids.length)}) AND rowid IN (SELECT rowid FROM (SELECT rowid, ROW_NUMBER() OVER (PARTITION BY issue_id ORDER BY at DESC, seq DESC, rowid DESC) AS rn ` +
            `FROM issue_events WHERE token = ?1 AND issue_id IN (${marks(3, ids.length)})) WHERE rn > ?2)`,
        )
        .bind(token, SAMPLES_KEPT, ...ids),
    );
  }
  stmts.push(db.prepare(`SELECT id, status, title, culprit, level, handled FROM issues WHERE token = ?1 AND id IN (${marks(2, ids.length)})`).bind(token, ...ids));

  const out = await db.batch(stmts);
  const before = new Map(rowsOf(out[0]).map((r) => [String(r.id), String(r.status)]));
  const after = new Map(rowsOf(out[out.length - 1]).map((r) => [String(r.id), r]));
  const changes: IssueChange[] = [];
  for (const g of list) {
    const r = after.get(g.id);
    if (!r) continue;
    changes.push({
      id: g.id,
      isNew: !before.has(g.id),
      regressed: before.get(g.id) === "resolved" && r.status === "open",
      title: String(r.title),
      culprit: String(r.culprit),
      level: levelOf(r.level),
      handled: flag(r.handled),
      events: g.events,
    });
  }
  return changes;
}

// --------------------------------------------------------------------------------------------- lifecycle

/**
 * Set an issue's status by hand; false when the app has no such issue or the status is not one. "resolved" remembers
 * the releases the issue was seen in most recently (RELEASES_KEPT), without `release` (the release that holds the
 * fix, kept as resolved_release): a later event of a remembered release does not set it open again, any other does.
 * "open" and "ignored" forget the resolve. One statement.
 */
export async function setIssueStatus(db: D1Like, token: string, id: string, status: IssueStatus, opts: { release?: string | null }, now: Date): Promise<boolean> {
  if (typeof id !== "string" || !ID_RE.test(id) || !(ISSUE_STATUSES as readonly string[]).includes(status)) return false;
  let stmt: D1Stmt;
  if (status === "resolved") {
    // read as a batch's release is (model.ts emptyBatch), so that the two compare
    const release = cleanName(opts?.release, 64) ?? null;
    stmt = db
      .prepare(
        "UPDATE issues SET status = 'resolved', resolved_at = ?3, resolved_by = 'user', resolved_release = ?4, " +
          "resolved_releases = (SELECT json_group_array(value) FROM json_each(issues.releases) WHERE ?4 IS NULL OR value <> ?4) WHERE token = ?1 AND id = ?2 RETURNING id",
      )
      .bind(token, id, now.toISOString(), release);
  } else {
    stmt = db
      .prepare("UPDATE issues SET status = ?3, resolved_at = NULL, resolved_by = NULL, resolved_release = NULL, resolved_releases = '[]' WHERE token = ?1 AND id = ?2 RETURNING id")
      .bind(token, id, status);
  }
  return (await stmt.first()) !== null;
}

/**
 * The daily sweep, across apps. Deletes every issue not seen for `keepDays` days, with its counts and samples, and
 * the overflow counters as old; deletes every issue's hourly counts older than COUNT_HOURS hours and daily counts
 * older than COUNT_DAYS days (recordErrors deletes them too, but only for an issue that gets an event); and resolves,
 * as "auto", every open issue not seen for AUTO_RESOLVE_DAYS days (any later event sets it open again). A `keepDays`
 * that is not a number of at least 1 deletes no issue by age. One db.batch of 8; returns how many issues it deleted
 * and resolved.
 */
export async function sweepIssues(db: D1Like, now: Date, keepDays: number): Promise<{ resolved: number; deleted: number }> {
  const nowMs = now.getTime();
  const byAge = typeof keepDays === "number" && Number.isFinite(keepDays) && keepDays >= 1;
  // with no age to delete by, the cutoff is before any time: nothing is older
  const cutoff = byAge ? iso(nowMs - keepDays * DAY_MS) : "";
  const quiet = iso(nowMs - AUTO_RESOLVE_DAYS * DAY_MS);
  const out = await db.batch([
    db.prepare("SELECT COUNT(*) AS n FROM issues WHERE last_seen < ?1").bind(cutoff),
    db.prepare("SELECT COUNT(*) AS n FROM issues WHERE status = 'open' AND last_seen < ?1 AND last_seen >= ?2").bind(quiet, cutoff),
    db.prepare("DELETE FROM issue_events WHERE (token, issue_id) IN (SELECT token, id FROM issues WHERE last_seen < ?1)").bind(cutoff),
    db.prepare("DELETE FROM issue_counts WHERE (token, id) IN (SELECT token, id FROM issues WHERE last_seen < ?1)").bind(cutoff),
    db.prepare("DELETE FROM issues WHERE last_seen < ?1").bind(cutoff),
    db.prepare("DELETE FROM issue_overflow WHERE last_at < ?1").bind(cutoff),
    // counts past the hours and days kept, of an issue that got no event since (an issue that did deleted its own)
    db
      .prepare("DELETE FROM issue_counts WHERE (length(bucket) = 13 AND bucket < ?1) OR (length(bucket) = 10 AND bucket < ?2)")
      .bind(hourKey(nowMs - (COUNT_HOURS - 1) * HOUR_MS), dayKey(nowMs - (COUNT_DAYS - 1) * DAY_MS)),
    db
      .prepare("UPDATE issues SET status = 'resolved', resolved_at = ?1, resolved_by = 'auto', resolved_release = NULL, resolved_releases = '[]' WHERE status = 'open' AND last_seen < ?2")
      .bind(iso(nowMs), quiet),
  ]);
  return { deleted: count(rowsOf(out[0])[0]?.n), resolved: count(rowsOf(out[1])[0]?.n) };
}

/** Delete everything of one app: its issues, their counts and samples, its overflow counter. One db.batch. */
export async function forgetIssues(db: D1Like, token: string): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM issue_events WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM issue_counts WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM issues WHERE token = ?1").bind(token),
    db.prepare("DELETE FROM issue_overflow WHERE token = ?1").bind(token),
  ]);
}

// --------------------------------------------------------------------------------------------- reading

/** The UTC days of a trend that ends on `nowMs`'s day, the oldest first. */
const trendDays = (nowMs: number): string[] => Array.from({ length: TREND_DAYS }, (_, i) => dayKey(nowMs - (TREND_DAYS - 1 - i) * DAY_MS));

/**
 * Per issue of an app (or for one issue): events in the last 24 hours (`e24`), sessions in the last 7 days (`s7`)
 * and the events of each day of the trend (`d0` the oldest). One row per issue that has a count in that time.
 */
function countsStmt(db: D1Like, token: string, nowMs: number, id?: string): D1Stmt {
  const days = trendDays(nowMs);
  const sql =
    "SELECT id, SUM(CASE WHEN length(bucket) = 13 AND bucket <= ?3 THEN events ELSE 0 END) AS e24, " +
    "SUM(CASE WHEN length(bucket) = 10 AND bucket >= ?5 AND bucket <= ?6 THEN sessions ELSE 0 END) AS s7, " +
    days.map((_, i) => `SUM(CASE WHEN bucket = ?${7 + i} THEN events ELSE 0 END) AS d${i}`).join(", ") +
    " FROM issue_counts WHERE token = ?1 AND ((length(bucket) = 13 AND bucket >= ?2) OR (length(bucket) = 10 AND bucket >= ?4))" +
    (id ? ` AND id = ?${7 + days.length}` : "") +
    " GROUP BY id";
  return db.prepare(sql).bind(token, hourKey(nowMs - 23 * HOUR_MS), hourKey(nowMs), days[0], days[TREND_DAYS - 7], days[TREND_DAYS - 1], ...days, ...(id ? [id] : []));
}

const SUMMARY_COLS = "id, title, culprit, message, level, handled, status, source, platform, release, first_seen, last_seen, events, sessions, regressed_at";

/** An issue's row and its counts as a summary. */
function summaryOf(r: Row, c: Row | undefined, nowMs: number): IssueSummary {
  const trend = Array.from({ length: TREND_DAYS }, (_, i) => count(c?.[`d${i}`]));
  const firstSeen = String(r.first_seen);
  const regressedAt = str(r.regressed_at);
  const status = (ISSUE_STATUSES as readonly string[]).includes(String(r.status)) ? (String(r.status) as IssueStatus) : "open";
  const s = {
    id: String(r.id),
    title: String(r.title),
    culprit: String(r.culprit),
    message: str(r.message),
    level: levelOf(r.level),
    handled: flag(r.handled),
    status,
    source: sourceOf(r.source),
    platform: str(r.platform),
    release: str(r.release),
    firstSeen,
    lastSeen: String(r.last_seen),
    events: count(r.events),
    sessions: count(r.sessions),
    events24h: count(c?.e24),
    events7d: trend.slice(TREND_DAYS - 7).reduce((a, b) => a + b, 0),
    sessions7d: count(c?.s7),
    trend,
    isNew: firstSeen >= iso(nowMs - DAY_MS),
    regressedAt,
  };
  const regressed = status === "open" && regressedAt !== null && regressedAt >= iso(nowMs - 7 * DAY_MS);
  return { ...s, impact: impactOf({ ...s, regressed }) };
}

/**
 * An app's issues. `status` picks one status ("open" when not given) or "all". `sort`: "impact" (the default: the
 * highest impactOf first), "recent" (last seen), "new" (first seen) or "events" (the most events since first seen);
 * ties go to the one seen last, then to the id. `limit` is 1 to LIST_MAX, LIST_DEFAULT when not given. One db.batch
 * of 2 statements.
 */
export async function listIssues(
  db: D1Like,
  token: string,
  opts: { status?: IssueStatus | "all"; sort?: "impact" | "recent" | "new" | "events"; limit?: number; now: Date },
): Promise<IssueSummary[]> {
  const nowMs = opts.now.getTime();
  const status = opts.status === "all" || (ISSUE_STATUSES as readonly string[]).includes(opts.status ?? "") ? opts.status! : "open";
  const limit = typeof opts.limit === "number" && Number.isFinite(opts.limit) ? Math.max(1, Math.min(LIST_MAX, Math.floor(opts.limit))) : LIST_DEFAULT;
  const out = await db.batch([
    status === "all"
      ? db.prepare(`SELECT ${SUMMARY_COLS} FROM issues WHERE token = ?1 LIMIT ?2`).bind(token, ISSUES_MAX)
      : db.prepare(`SELECT ${SUMMARY_COLS} FROM issues WHERE token = ?1 AND status = ?2 LIMIT ?3`).bind(token, status, ISSUES_MAX),
    countsStmt(db, token, nowMs),
  ]);
  const counts = new Map(rowsOf(out[1]).map((c) => [String(c.id), c]));
  const list = rowsOf(out[0]).map((r) => summaryOf(r, counts.get(String(r.id)), nowMs));
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const recent = (a: IssueSummary, b: IssueSummary): number => order(b.lastSeen, a.lastSeen) || order(a.id, b.id);
  const by: Record<string, (a: IssueSummary, b: IssueSummary) => number> = {
    impact: (a, b) => b.impact - a.impact || recent(a, b),
    recent,
    new: (a, b) => order(b.firstSeen, a.firstSeen) || order(a.id, b.id),
    events: (a, b) => b.events - a.events || recent(a, b),
  };
  // an own key only: a sort named "__proto__" or "constructor" is no sort, and is the default
  const sort = typeof opts.sort === "string" && Object.hasOwn(by, opts.sort) ? opts.sort : "impact";
  return list.sort(by[sort]!).slice(0, limit);
}

/** One sample row as it is returned; null when its data is not what this file wrote. */
function sampleOf(r: Row): IssueSample | null {
  try {
    const d: unknown = JSON.parse(String(r.data));
    if (d === null || typeof d !== "object" || Array.isArray(d)) return null;
    const s = d as SampleData;
    return { ...s, id: String(r.id), at: String(r.at), frames: Array.isArray(s.frames) ? s.frames : [] };
  } catch {
    return null;
  }
}

/** One issue with its samples, the latest first; null when the app has no such issue. One db.batch of 3 statements. */
export async function getIssue(db: D1Like, token: string, id: string, now: Date): Promise<IssueDetail | null> {
  if (typeof id !== "string" || !ID_RE.test(id)) return null;
  const nowMs = now.getTime();
  const out = await db.batch([
    db
      .prepare(`SELECT ${SUMMARY_COLS}, environment, sdk, service, first_release, resolved_at, resolved_release, resolved_by, regressions FROM issues WHERE token = ?1 AND id = ?2`)
      .bind(token, id),
    countsStmt(db, token, nowMs, id),
    db.prepare("SELECT id, at, data FROM issue_events WHERE token = ?1 AND issue_id = ?2 ORDER BY at DESC, seq DESC, rowid DESC LIMIT ?3").bind(token, id, SAMPLES_KEPT),
  ]);
  const r = rowsOf(out[0])[0];
  if (!r) return null;
  const by = str(r.resolved_by);
  return {
    ...summaryOf(r, rowsOf(out[1])[0], nowMs),
    environment: str(r.environment),
    sdk: str(r.sdk),
    service: str(r.service),
    firstRelease: str(r.first_release),
    resolvedAt: str(r.resolved_at),
    resolvedRelease: str(r.resolved_release),
    resolvedBy: by === "user" || by === "auto" ? by : null,
    regressions: count(r.regressions),
    samples: rowsOf(out[2])
      .map(sampleOf)
      .filter((s): s is IssueSample => s !== null),
  };
}

/**
 * The numbers of an app's summary, in one statement: its open issues; of them, the ones first seen in the last 24
 * hours, the ones that came back after a resolve in the last 7 days, and the ones the app did not catch; and the
 * events of new kinds that were not stored because the app had ISSUES_MAX issues.
 */
export async function countsFor(db: D1Like, token: string, now: Date): Promise<{ open: number; new24h: number; regressed7d: number; unhandledOpen: number; overflow: number }> {
  const nowMs = now.getTime();
  const r = await db
    .prepare(
      "SELECT COALESCE(SUM(status = 'open'), 0) AS open, COALESCE(SUM(status = 'open' AND first_seen >= ?2), 0) AS new24h, " +
        "COALESCE(SUM(status = 'open' AND regressed_at >= ?3), 0) AS regressed7d, COALESCE(SUM(status = 'open' AND handled = 0), 0) AS unhandled, " +
        "COALESCE((SELECT events FROM issue_overflow WHERE token = ?1), 0) AS overflow FROM issues WHERE token = ?1",
    )
    .bind(token, iso(nowMs - DAY_MS), iso(nowMs - 7 * DAY_MS))
    .first<Row>();
  return { open: count(r?.open), new24h: count(r?.new24h), regressed7d: count(r?.regressed7d), unhandledOpen: count(r?.unhandled), overflow: count(r?.overflow) };
}

// --------------------------------------------------------------------------------------------- the `errors` table

/** A stack of the `errors` table (src/sentry.ts Frame: fn, file, line, app) as frames; [] when it is not one. */
function legacyFrames(v: unknown): PFrame[] {
  try {
    const a: unknown = JSON.parse(String(v ?? "[]"));
    if (!Array.isArray(a)) return [];
    const out: PFrame[] = [];
    for (const f0 of a.slice(-FRAMES_MAX)) {
      if (f0 === null || typeof f0 !== "object") continue;
      const f = f0 as Row;
      const fn = text(f.fn, 100);
      const file = text(f.file, 120);
      if (!fn && !file) continue;
      const ln = typeof f.line === "number" && Number.isInteger(f.line) && f.line > 0 ? f.line : 0;
      out.push({ ...(fn ? { fn } : {}), ...(file ? { file } : {}), ...(ln ? { line: ln } : {}), ...(f.app === true ? { app: true as const } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

/** One kind of error of the `errors` table as the issue it becomes. */
interface Carried {
  id: string;
  title: string;
  culprit: string;
  /** The row seen last. */
  row: Row;
  frames: PFrame[];
  first: string;
  last: string;
}

/** One issue a backfill writes, as one element of the JSON its first two statements read (json_each). */
interface CarriedIssue {
  id: string;
  title: string;
  culprit: string;
  message: string | null;
  level: Level;
  handled: 0 | 1 | null;
  platform: string | null;
  sdk: string | null;
  release: string | null;
  environment: string | null;
  first: string;
  last: string;
}

/** Its sample, as one element of the JSON the third statement reads (with the fields that tell its row). */
interface CarriedSample {
  id: string;
  first: string;
  last: string;
  /** The sample's id and JSON; null when there is none. */
  sid: string | null;
  sample: string | null;
}

/** A field of an element of json_each's input, as the SQL reads it from `j.value`. */
const J = (k: keyof CarriedIssue | keyof CarriedSample): string => `json_extract(j.value, '$.${k}')`;

/**
 * Copy an app's rows of the `errors` table (migration 0026: errors a Sentry SDK sent before this engine) into
 * issues; returns how many issues it created. Nothing of `errors` is changed or deleted, an issue that exists is
 * left as it is (INSERT OR IGNORE), and a second call creates nothing. A row our own kits wrote (stores.ts
 * problemsStore) is left out: its issue was made with it, with an id that can name the build. A row's issue has the id a new event of the
 * same error gets: for a row with a stack, and for an exception with none ("(unknown)"), fingerprintOf on its type,
 * stack and message, which for a place with no hash and no minified name is the id of type + "\n" + place; for a
 * message (a place with no stack) the id of type + "\n" + place itself. Rows that fall into one issue (one place in
 * two builds) become one, with the earliest first_seen and the fields of the row seen last. Each issue starts with
 * 1 event, no session, the row's first_seen and last_seen (never later than `now`), a count of 1 on its last day
 * (and its last hour when that is one of the COUNT_HOURS kept), and the row's stack as its one sample. Reads the BACKFILL_ROWS rows seen last; stops at ISSUES_MAX. Two db.batch:
 * one to read, one to write.
 */
export async function backfillFromErrors(db: D1Like, token: string, now: Date): Promise<number> {
  const read = await db.batch([
    db
      .prepare("SELECT type, place, message, level, handled, stack, platform, sdk, release, environment, first_seen, last_seen FROM errors WHERE token = ?1 AND (sdk IS NULL OR sdk NOT LIKE 'genclass%') ORDER BY last_seen DESC, rowid DESC LIMIT ?2")
      .bind(token, BACKFILL_ROWS),
    db.prepare("SELECT id FROM issues WHERE token = ?1 LIMIT ?2").bind(token, ISSUES_MAX),
  ]);
  const have = new Set(rowsOf(read[1]).map((r) => String(r.id)));
  const carried = new Map<string, Carried>();
  for (const row of rowsOf(read[0])) {
    const type = text(row.type, 60);
    // the text as a new event's is cleaned (model.ts): it can be the key, and it is kept
    const place = cleanText(row.place, 120) ?? null;
    row.message = cleanText(row.message, MESSAGE_MAX) ?? null;
    const first = text(row.first_seen, 30);
    const last = text(row.last_seen, 30);
    if (!type || !place || !first || !last) continue;
    const frames = legacyFrames(row.stack);
    // a message's place is its own text: it is the key as it stands
    const print =
      frames.length || place === "(unknown)"
        ? fingerprintOf({ type, message: text(row.message, MESSAGE_MAX), level: "error", handled: null, frames, ts: 0 })
        : { key: `${cut(type, ERROR_TYPE_MAX)}\n${cut(place, ERROR_PLACE_MAX)}`, title: type, culprit: place };
    const id = await issueId(print.key);
    const c = carried.get(id);
    if (c) {
      if (first < c.first) c.first = first;
    } else {
      carried.set(id, { id, title: print.title, culprit: print.culprit, row, frames, first, last });
    }
  }
  const todo = [...carried.values()].filter((c) => !have.has(c.id)).slice(0, Math.max(0, ISSUES_MAX - have.size));
  if (!todo.length) return 0;

  // `now` bounds the times carried over (a row from the future is not kept ahead of the collector's clock) and says
  // which hours are kept
  const nowMs = now.getTime();
  const ahead = iso(nowMs);
  const issues: string[] = [];
  const samples: string[] = [];
  for (const c of todo) {
    const r = c.row;
    const last = c.last > ahead ? ahead : c.last;
    const first = c.first > last ? last : c.first;
    const release = text(r.release, 64);
    const environment = text(r.environment, 40);
    const e: PError = { type: c.title, message: text(r.message, MESSAGE_MAX), level: levelOf(r.level), handled: flag(r.handled), frames: c.frames, ts: Date.parse(last) || 0 };
    const sample = sampleJson(e, { release, environment });
    const issue: CarriedIssue = {
      id: c.id,
      title: c.title,
      culprit: c.culprit,
      message: e.message,
      level: e.level,
      handled: e.handled === null ? null : e.handled ? 1 : 0,
      platform: text(r.platform, 24),
      sdk: text(r.sdk, 48),
      release,
      environment,
      first,
      last,
    };
    const kept: CarriedSample = { id: c.id, first, last, sid: sample ? (await sha256Hex(sample)).slice(0, 16) : null, sample };
    issues.push(JSON.stringify(issue));
    samples.push(JSON.stringify(kept));
  }

  // parts of at most BACKFILL_PART_ROWS rows, and at most BACKFILL_PART_BYTES bytes in each of their two JSON lists
  const parts: { issues: string; samples: string }[] = [];
  let from = 0;
  let sizes = [2, 2];
  for (let i = 0; i <= issues.length; i++) {
    const add = i < issues.length ? [ENC.encode(issues[i]!).length + 1, ENC.encode(samples[i]!).length + 1] : [0, 0];
    const full = i === issues.length || (i > from && (i - from >= BACKFILL_PART_ROWS || sizes[0]! + add[0]! > BACKFILL_PART_BYTES || sizes[1]! + add[1]! > BACKFILL_PART_BYTES));
    if (full && i > from) {
      parts.push({ issues: `[${issues.slice(from, i).join(",")}]`, samples: `[${samples.slice(from, i).join(",")}]` });
      from = i;
      sizes = [2, 2];
    }
    sizes = [sizes[0]! + add[0]!, sizes[1]! + add[1]!];
  }

  // only a row this call wrote gets the count and the sample: an issue a request created meanwhile keeps its own
  // CROSS JOIN: the list first, then each issue by its key (SQLite may turn a plain JOIN round and walk every issue)
  const mine = `CROSS JOIN issues i ON i.token = ?1 AND i.id = ${J("id")} WHERE i.events = 1 AND i.first_seen = ${J("first")} AND i.last_seen = ${J("last")}`;
  // the count of its last day, and of its last hour when that is still one of the hours kept (else the last 24
  // hours of an issue seen an hour ago would show no event)
  const hours = hourKey(nowMs - (COUNT_HOURS - 1) * HOUR_MS);
  const total = db.prepare("SELECT COUNT(*) AS n FROM issues WHERE token = ?1").bind(token);
  const stmts: D1Stmt[] = [total];
  for (const p of parts) {
    stmts.push(
      db
        .prepare(
          "INSERT OR IGNORE INTO issues (token, id, title, culprit, message, level, handled, status, source, platform, sdk, service, release, environment, first_release, releases, first_seen, last_seen, events, sessions) " +
            `SELECT ?1, ${J("id")}, ${J("title")}, ${J("culprit")}, ${J("message")}, ${J("level")}, ${J("handled")}, 'open', 'sentry', ${J("platform")}, ${J("sdk")}, NULL, ${J("release")}, ${J("environment")}, ` +
            `${J("release")}, CASE WHEN ${J("release")} IS NULL THEN '[]' ELSE json_array(${J("release")}) END, ${J("first")}, ${J("last")}, 1, 0 ` +
            // the room left under ISSUES_MAX, read once before the statement writes
            "FROM json_each(?2) j WHERE true LIMIT max(0, ?3 - (SELECT COUNT(*) FROM issues WHERE token = ?1))",
        )
        .bind(token, p.issues, ISSUES_MAX),
      db
        .prepare(
          `INSERT OR IGNORE INTO issue_counts (token, id, bucket, events, sessions) SELECT ?1, i.id, substr(${J("last")}, 1, k.n), 1, 0 ` +
            `FROM json_each(?2) j, (SELECT 10 AS n UNION ALL SELECT 13 AS n) k ${mine} AND (k.n = 10 OR ${J("last")} >= ?3)`,
        )
        .bind(token, p.issues, hours),
      db
        .prepare(`INSERT OR IGNORE INTO issue_events (token, issue_id, id, at, seq, data) SELECT ?1, i.id, ${J("sid")}, ${J("last")}, 0, ${J("sample")} FROM json_each(?2) j ${mine} AND ${J("sample")} IS NOT NULL`)
        .bind(token, p.samples),
    );
  }
  stmts.push(total);
  const out = await db.batch(stmts);
  return Math.max(0, count(rowsOf(out[out.length - 1])[0]?.n) - count(rowsOf(out[0])[0]?.n));
}
