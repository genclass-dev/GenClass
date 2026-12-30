// Export (a paid feature): every event GenClass received for an owned app, as JSON Lines or CSV, read back from the
// gzip batches in R2.
//
// - The batches in R2 are by day, runtime and model, not by app. So every batch from an app whose account's plan
//   includes export (src/paid.ts) also gets an object under export/<token>/t=<time received>/, and the app's batches of
//   a period are read by listing that prefix: a row in D1 for each would grow with the
//   number of batches (src/rows.ts).
//   The object is a copy of the batch when the app's owner's plan keeps more than 90 days (an R2 lifecycle rule on
//   export/ keeps it a year; events/ expires after 90 days), else an empty one whose name says which batch it is.
// - D1 has at most one row per app and day (event_batches, key export/<token>/t=<day>), by which the sweep finds that
//   day's objects. Batches received before that have a row each, with their key; an export reads both.
// - A page is at most PAGE_MAX batches, streamed one object at a time; the next page's cursor is in the
//   x-genclass-next-cursor header (and a Link rel="next" header).
// - Every line is checked against the app's token (or one of its extra keys, migration 0022: a batch sent with one is
//   stored for export under the app's own key, its lines keep the key the page sent) before it is written, so a wrong
//   index row can never put another app's events into an export.
// - The sweep deletes index rows and what is under export/ past the plan's history (src/plans.ts), names included.

import type { BucketLike } from "./collector.js";
import { RETENTION_DAYS, type D1Like } from "./dashboard.js";
import { b64url, fromB64url } from "./webauthn.js";

const DAY = 86_400_000;
export const EXPORT_PREFIX = "export/";
export const PAGE_MAX = 200;
/**
 * The daily sweep deletes up to SWEEP_KEYS keys per round (R2 lists and deletes at most 1000 keys per call) in D1
 * statements of SQL_CHUNK keys (D1 binds at most 100 parameters per statement), SWEEP_ROUNDS rounds per pass; and lists
 * the days' objects SWEEP_LISTS times in all (every sweep of the day shares one invocation's limit on calls: 10,000 on a paid
 * Workers plan since 2026-02-11), at most
 * SWEEP_ROUNDS of them for one app's day, so an app that was sent millions of batches does not keep the others' waiting.
 * What is left of a deleted app's comes last, with all that is left of the lists.
 */
const SWEEP_KEYS = 1000;
const SQL_CHUNK = 90;
const SWEEP_ROUNDS = 40;
const SWEEP_LISTS = 300;
/** Index rows older than this are deleted in one statement: R2's lifecycle rule (366 days) has removed their objects. */
const BACKSTOP_DAYS = 367;

export type BucketOps = BucketLike;

// --------------------------------------------------------------------------------------------- ingest

/** Where an app's batches are listed from; what follows is the time each was received, so names sort by it. */
const listed = (token: string): string => `${EXPORT_PREFIX}${token}/t=`;
/** In a listed name, after the time: the rest of the batch's own name under events/dt=<day>/. */
const REF = "/ref/";
/** The object a listed name (or an older row's key) stands for. */
function objectOf(key: string): string {
  const at = key.startsWith(EXPORT_PREFIX) ? key.indexOf(REF) : -1;
  if (at < 0) return key;
  const t = key.indexOf("/t=");
  return `events/dt=${key.slice(t + 3, t + 13)}/${key.slice(at + REF.length)}`;
}

/**
 * Put one stored batch in its app's export. `key`: its name under events/. `keepLong`: the owner's plan keeps more than
 * 90 days, so what is stored is a copy (the batch's name when that failed).
 */
export async function storeForExport(db: D1Like, bucket: BucketLike, o: { token: string; key: string; gz: Uint8Array; received: string; id: string; keepLong: boolean }): Promise<void> {
  const at = listed(o.token) + o.received;
  // the day's row first: the sweep finds the day's objects by it. Nothing is written when the day has one
  const day = o.received.slice(0, 10);
  await db.prepare("INSERT OR IGNORE INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 0)").bind(o.token, `${day}T00:00:00.000Z`, listed(o.token) + day).run();
  if (o.keepLong) {
    try {
      await bucket.put(`${at}/${o.id}.jsonl.gz`, o.gz, { httpMetadata: { contentType: "application/gzip" } });
      return;
    } catch {
      /* its name instead */
    }
  }
  await bucket.put(`${at}${REF}${o.key.slice(o.key.indexOf("/", "events/".length) + 1)}`, new Uint8Array(0));
}

// --------------------------------------------------------------------------------------------- reading

export interface Cursor {
  received: string;
  key: string;
}

export const encodeCursor = (c: Cursor): string => b64url(new TextEncoder().encode(`${c.received}\n${c.key}`));

export function decodeCursor(v: string | null): Cursor | null | "bad" {
  if (v === null || v === "") return null;
  try {
    const [received, key, extra] = new TextDecoder().decode(fromB64url(v, "cursor")).split("\n");
    if (extra !== undefined || !received || !key || Number.isNaN(Date.parse(received)) || key.length > 512) return "bad";
    return { received, key };
  } catch {
    return "bad";
  }
}

/** A date (YYYY-MM-DD, as UTC midnight) or an ISO time, or null. */
export function parseTime(v: string | null): Date | null {
  if (!v) return null;
  const s = /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T00:00:00.000Z` : v;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(s)) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t);
}

const CSV_COLUMNS = ["received_at", "session", "runtime", "model", "country", "type", "seq", "route", "trigger", "diagnosis", "event"];

/** One CSV cell: quoted when needed, and a leading = + - @ (a spreadsheet formula) defused with an apostrophe. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvRow(line: Record<string, unknown>): string {
  const e = (line.event && typeof line.event === "object" ? line.event : {}) as Record<string, unknown>;
  return [line.receivedAt, line.sid, line.runtime, line.model, line.country, e.t, e.seq, e.route, e.trigger, e.diagnosis, e].map(csvCell).join(",") + "\r\n";
}

async function gunzipText(buf: ArrayBuffer): Promise<string> {
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

export interface ExportQuery {
  /** The app's own key: its batches are indexed under it. */
  token: string;
  /**
   * The app's extra keys (migration 0022, appExtraKeys): a batch sent with one is indexed under the app's own key, but
   * its stored lines carry the key the page sent, so those lines are the app's too.
   */
  keys?: readonly string[];
  from: Date;
  to: Date;
  cursor: Cursor | null;
  limit: number;
  format: "jsonl" | "csv";
  /** The download's file name (no path). */
  filename: string;
  /** This request's URL without the cursor, for the Link header. */
  url: URL;
}

/**
 * An app's extra keys (migration 0022) that count as its own, as canonicalToken (src/dashboard.ts) decides at ingest:
 * those that are not another app's own key. A database from before 0022 has none.
 */
export async function appExtraKeys(db: D1Like, token: string): Promise<string[]> {
  const r = await db
    .prepare("SELECT k.token AS token FROM app_keys k WHERE k.project_token = ? AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.token = k.token)")
    .bind(token)
    .all<{ token: string }>()
    .catch((e: unknown) => {
      if (/no such table/i.test(String((e as { message?: unknown } | null)?.message ?? e))) return { results: [] as { token: string }[] };
      throw e;
    });
  return (r.results ?? []).map((x) => x.token);
}

/** The next `most` listed batches of an app in the period, after the cursor. */
async function listBatches(bucket: BucketLike, q: ExportQuery, most: number): Promise<Cursor[]> {
  if (!bucket.list) return [];
  const prefix = listed(q.token);
  const to = q.to.toISOString();
  // a name begins with its time, so the time alone sorts just before the names of that millisecond
  let after = prefix + q.from.toISOString();
  if (q.cursor) {
    const c = q.cursor.key.startsWith(prefix) ? q.cursor.key : prefix + q.cursor.received;
    if (c > after) after = c;
  }
  const out: Cursor[] = [];
  while (out.length < most) {
    const l = await bucket.list({ prefix, startAfter: after, limit: most - out.length });
    for (const { key } of l.objects) {
      const received = key.slice(prefix.length, key.indexOf("/", prefix.length));
      if (received >= to) return out;
      out.push({ received, key });
    }
    if (!l.truncated || !l.objects.length) break;
    after = l.objects[l.objects.length - 1]!.key;
  }
  return out;
}

/** One page of an app's export as a streamed response. */
export async function exportResponse(db: D1Like, bucket: BucketLike, q: ExportQuery): Promise<Response> {
  const params: unknown[] = [q.token, q.from.toISOString(), q.to.toISOString()];
  let after = "";
  if (q.cursor) {
    after = " AND (received > ? OR (received = ? AND key > ?))";
    params.push(q.cursor.received, q.cursor.received, q.cursor.key);
  }
  const own = new Set([q.token, ...(q.keys ?? [])]);
  // the rows of batches from before they were listed (a day's own row, whose key is no object, is not one)
  const r = await db
    .prepare(`SELECT received, key FROM event_batches WHERE token = ? AND received >= ? AND received < ?${after} AND key LIKE '%.gz' ORDER BY received, key LIMIT ?`)
    .bind(...params, q.limit + 1)
    .all<Cursor>();
  const older = r.results ?? [];
  const rows = [...older, ...(await listBatches(bucket, q, q.limit + 1))].sort((a, b) => (a.received === b.received ? (a.key < b.key ? -1 : 1) : a.received < b.received ? -1 : 1));
  const page = rows.slice(0, q.limit);
  const next = rows.length > q.limit ? encodeCursor(page[page.length - 1]!) : null;
  const enc = new TextEncoder();
  let i = 0;
  let header = q.format === "csv" && !q.cursor;
  const stream = new ReadableStream<Uint8Array>({
    async pull(ctl) {
      if (header) {
        header = false;
        ctl.enqueue(enc.encode(CSV_COLUMNS.join(",") + "\r\n"));
        return;
      }
      while (i < page.length) {
        const row = page[i++]!;
        let text = "";
        try {
          const obj = bucket.get ? await bucket.get(objectOf(row.key)) : null;
          if (obj) text = await gunzipText(await obj.arrayBuffer());
        } catch {
          text = "";
        }
        let out = "";
        for (const l of text.split("\n")) {
          if (!l) continue;
          let line: Record<string, unknown>;
          try {
            line = JSON.parse(l) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (typeof line.token !== "string" || !own.has(line.token)) continue; // never another app's events
          out += q.format === "csv" ? csvRow(line) : `${JSON.stringify(line)}\n`;
        }
        if (out) {
          ctl.enqueue(enc.encode(out));
          return;
        }
      }
      ctl.close();
    },
  });
  const headers: Record<string, string> = {
    "content-type": q.format === "csv" ? "text/csv; charset=utf-8" : "application/x-ndjson; charset=utf-8",
    "content-disposition": `attachment; filename="${q.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-genclass-batches": String(page.length),
    "access-control-expose-headers": "x-genclass-next-cursor, x-genclass-batches",
  };
  if (next) {
    const u = new URL(q.url.toString());
    u.searchParams.set("cursor", next);
    headers["x-genclass-next-cursor"] = next;
    headers.link = `<${u.pathname}${u.search}>; rel="next"`;
  }
  return new Response(stream, { status: 200, headers });
}

// --------------------------------------------------------------------------------------------- sweep

/** Delete these export copies from R2 and their index rows from D1 (one D1 batch). */
async function dropKeys(db: D1Like, bucket: BucketLike | undefined, keys: string[]): Promise<void> {
  const objects = keys.filter((k) => k.endsWith(".gz")); // the others stand for a prefix, already deleted
  if (bucket?.delete && objects.length) await bucket.delete(objects);
  const stmts = [];
  for (let i = 0; i < keys.length; i += SQL_CHUNK) {
    const part = keys.slice(i, i + SQL_CHUNK);
    stmts.push(db.prepare(`DELETE FROM event_batches WHERE key IN (${part.map(() => "?").join(", ")})`).bind(...part));
  }
  if (stmts.length) await db.batch(stmts);
}

/** Delete every object whose name starts with `prefix`, listing at most `most` times: the lists it took, or more than `most` when some are left. */
async function dropPrefix(bucket: BucketLike | undefined, prefix: string, most: number): Promise<number> {
  if (!bucket?.list || !bucket.delete) return 0;
  for (let n = 1; n <= most; n++) {
    const l = await bucket.list({ prefix, limit: SWEEP_KEYS });
    if (l.objects.length) await bucket.delete(l.objects.map((o) => o.key));
    if (!l.truncated) return n;
  }
  return most + 1;
}

/**
 * Delete index rows and what is under export/ past retention: rows of events/ batches after RETENTION_DAYS (R2's
 * lifecycle rule removes those objects), the copies and names of apps not kept long after RETENTION_DAYS, and everyone's
 * after the longest plan's history. Up to SWEEP_ROUNDS x SWEEP_KEYS keys per pass per day, and SWEEP_LISTS lists of the
 * days' objects in both; what they did not reach goes the day after. Index rows past BACKSTOP_DAYS go in one statement whatever
 * the passes reached, so the index cannot outgrow the sweep.
 */
export async function exportSweep(db: D1Like, bucket: BucketLike | undefined, now: Date, long?: { tokens: string; params: unknown[]; days: number }): Promise<void> {
  const cutoff = new Date(now.getTime() - RETENTION_DAYS * DAY).toISOString();
  const far = new Date(now.getTime() - Math.max(long?.days ?? RETENTION_DAYS, RETENTION_DAYS) * DAY).toISOString();
  const keep = long ? ` AND token NOT IN (${long.tokens})` : "";
  // a day's row stands for all of that day's objects: it goes once the whole day is past, not when its first minute is
  const past = " AND (key LIKE '%.gz' OR key LIKE '%/' OR received < ?)";
  const passes: [string, unknown[]][] = [
    [`SELECT key FROM event_batches WHERE received < ? AND key LIKE 'export/%'${past}${keep} LIMIT ${SWEEP_KEYS}`, [cutoff, cutoff.slice(0, 10), ...(long?.params ?? [])]],
    [`SELECT key FROM event_batches WHERE received < ? AND key LIKE 'export/%'${past} LIMIT ${SWEEP_KEYS}`, [far, far.slice(0, 10)]],
  ];
  let lists = SWEEP_LISTS;
  for (const [sql, params] of passes) {
    for (let round = 0; round < SWEEP_ROUNDS; round++) {
      const keys = ((await db.prepare(sql).bind(...params).all<{ key: string }>()).results ?? []).map((x) => x.key);
      if (!keys.length) break;
      // a batch's own row, or one that stands for every object whose name starts with its key
      const gone = keys.filter((k) => k.endsWith(".gz"));
      const apps = keys.filter((k) => k.endsWith("/"));
      for (const k of [...keys.filter((k) => !k.endsWith(".gz") && !k.endsWith("/")), ...apps]) {
        if (lists <= 0) break;
        const most = k.endsWith("/") ? lists : Math.min(SWEEP_ROUNDS, lists);
        const used = await dropPrefix(bucket, k, most);
        if (used <= most) gone.push(k);
        lists -= Math.min(used, most);
      }
      if (gone.length) await dropKeys(db, bucket, gone);
      if (gone.length < keys.length || keys.length < SWEEP_KEYS) break;
    }
  }
  await db.batch([
    db.prepare("DELETE FROM event_batches WHERE received < ? AND key NOT LIKE 'export/%'").bind(cutoff),
    db.prepare("DELETE FROM event_batches WHERE received < ? AND key NOT LIKE 'export/%/'").bind(new Date(now.getTime() - BACKSTOP_DAYS * DAY).toISOString()),
  ]);
}

/**
 * Delete an app's export copies and index rows at once (the app or its account was deleted). When there are more than
 * SWEEP_ROUNDS lists of them, a row for the app's whole prefix stays and the daily sweep goes on with it.
 */
export async function forgetExports(db: D1Like, bucket: BucketLike | undefined, tokens: string[]): Promise<void> {
  for (const token of tokens) {
    const prefix = `${EXPORT_PREFIX}${token}/`;
    const done = (await dropPrefix(bucket, prefix, SWEEP_ROUNDS)) <= SWEEP_ROUNDS;
    await db.batch([
      db.prepare("DELETE FROM event_batches WHERE token = ?").bind(token),
      ...(done ? [] : [db.prepare("INSERT INTO event_batches (token, received, key, events) VALUES (?, ?, ?, 0)").bind(token, new Date(0).toISOString(), prefix)]),
    ]);
  }
}
