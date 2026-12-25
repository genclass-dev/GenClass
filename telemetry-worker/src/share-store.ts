// Shared clips in storage (src/share.ts has the routes, src/share-clip.ts makes a clip): the row in D1 `shares`
// (migration 0048) and the clips in R2 under share/<id>/.
//
// Invariants:
// - What is stored is the clip as the public page shows it. The recording it came from is never copied, linked or read
//   for a viewer.
// - A link never outlives what it was made from: it ends when the first of its recordings reaches its RECORDING_DAYS,
//   and goes with a deleted recording, app or account (src/watch.ts calls forgetShares).
// - Every failure to delete leaves the row expired, and the daily sweep takes what is left.
// - Without migration 0048 nothing here throws into a caller that deletes something else.

import type { BucketLike } from "./collector.js";
import type { D1Like } from "./dashboard.js";
import { ClipBuilder, type Clip, type ClipOptions } from "./share-clip.js";
import { CONSENT_COUNTRIES, gunzip, gzip, MAX_JSON, parseEvents, recPrefix } from "./watch.js";

/** A link's id: 22 base62 characters, 131 bits, so it cannot be guessed. */
export const SHARE_ID_RE = /^[A-Za-z0-9]{22}$/;
/** Links one app can have at once. */
export const MAX_SHARES = 200;
/** What making one clip may read: chunks, and their JSON together. */
const CLIP_CHUNKS = 1200;
const CLIP_BYTES = 96 * 1024 * 1024;
const PARALLEL = 6;

export type Part = "clip" | "before";
export const sharePart = (id: string, part: Part): string => `share/${id}/${part}.json.gz`;

/** What a page shows with one of its clips. */
export interface ShareClip {
  /** the words above it when there are two ("Before", "After") */
  label: string;
  /** what happens in it, in words, each from its moment (ms) on */
  says: { t: number; k: "problem" | "fix"; s: string }[];
}
/** The public page besides its clips (the `page` column). */
export interface SharePage {
  v: 1;
  /** GenClass fixed it live, or found it */
  fix: boolean;
  /** the app's name, when its owner chose to say it */
  app?: string;
  /** how often it happened, in a sentence, when the owner chose to say it */
  counts?: string;
  clip: ShareClip;
  before?: ShareClip;
}
export interface ShareRow {
  id: string;
  token: string;
  project_id: string;
  rec: string;
  before_rec: string | null;
  title: string;
  page: string;
  created: string;
  expires: string;
  views: number;
}

/**
 * A clip of one recording, or why there is none. Reads the recording's chunks in order from its start (its stylesheets
 * are in the first ones) until the clip's end, and keeps nothing of them but the clip.
 */
export async function readClip(bucket: BucketLike, token: string, rec: string, from: number, to: number, o: ClipOptions): Promise<Clip | string> {
  if (!bucket.list || !bucket.get) return "recordings cannot be read on this server";
  const get = bucket.get.bind(bucket);
  const b = new ClipBuilder(from, to, o);
  let after: string | undefined;
  let bytes = 0;
  let read = 0;
  for (;;) {
    const l = await bucket.list({ prefix: recPrefix(token, rec), startAfter: after, limit: 200 });
    const keys = l.objects.map((x) => x.key).sort();
    if (!keys.length) break;
    after = keys[keys.length - 1];
    for (let i = 0; i < keys.length; i += PARALLEL) {
      const got = await Promise.all(
        keys.slice(i, i + PARALLEL).map(async (key) => {
          const obj = await get(key);
          return obj ? gunzip(new Uint8Array(await obj.arrayBuffer()), MAX_JSON) : null;
        }),
      );
      for (const text of got) {
        const ev = text === null ? null : parseEvents(text);
        bytes += text?.length ?? 0;
        if (ev && b.add(ev)) return done(b);
      }
      if ((read += PARALLEL) > CLIP_CHUNKS || bytes > CLIP_BYTES) return "this visit is too long to cut a clip from here; pick an earlier moment";
    }
    if (!l.truncated) break;
  }
  return done(b);
}
const done = (b: ClipBuilder): Clip | string => b.clip() ?? (b.tooBig ? "this page is too big for a clip; pick a shorter one" : "nothing was recorded at that moment");

/**
 * The recordings of an app that a clip can be made from, by name: those that still have their days, and none from a
 * place where GenClass records no visit (one made before that rule, 2026-11-30, can still be there).
 */
export async function liveRecordings(db: D1Like, token: string, recs: string[], since: string): Promise<Map<string, { last_at: string; dur_ms: number; device: string | null; started: string }>> {
  const r = await db
    .prepare("SELECT rec, last_at, dur_ms, device, started FROM watch_recordings WHERE token = ?1 AND last_at >= ?2 AND rec IN (SELECT value FROM json_each(?3)) AND (country IS NULL OR country NOT IN (SELECT value FROM json_each(?4)))")
    .bind(token, since, JSON.stringify(recs), JSON.stringify([...CONSENT_COUNTRIES]))
    .all<{ rec: string; last_at: string; dur_ms: number; device: string | null; started: string }>();
  return new Map((r.results ?? []).map((x) => [x.rec, x]));
}

/** Keep a link: its clips, then its row. False when its recording was deleted meanwhile (nothing is kept then). */
export async function keepShare(db: D1Like, bucket: BucketLike, row: Omit<ShareRow, "views">, clips: { clip: Clip; before: Clip | null }): Promise<boolean> {
  const meta = { httpMetadata: { contentType: "application/json", contentEncoding: "gzip" } };
  await bucket.put(sharePart(row.id, "clip"), await gzip(JSON.stringify(clips.clip)), meta);
  if (clips.before) await bucket.put(sharePart(row.id, "before"), await gzip(JSON.stringify(clips.before)), meta);
  else await bucket.delete?.(sharePart(row.id, "before"));
  const had = (rec: string): string => `EXISTS (SELECT 1 FROM watch_recordings WHERE token = ?2 AND rec = ${rec} AND last_at > '1971')`;
  const kept = await db
    .prepare(
      `INSERT INTO shares (id, token, project_id, rec, before_rec, title, page, created, expires) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9 WHERE ${had("?4")} AND (?5 IS NULL OR ${had("?5")}) ` +
        "ON CONFLICT (id) DO UPDATE SET rec = excluded.rec, before_rec = excluded.before_rec, title = excluded.title, page = excluded.page, expires = excluded.expires WHERE token = excluded.token RETURNING id",
    )
    .bind(row.id, row.token, row.project_id, row.rec, row.before_rec, row.title, row.page, row.created, row.expires)
    .first();
  if (kept) return true;
  await dropClips(bucket, [row.id]);
  return false;
}

/** A link that still works, or null (unknown, ended, or a server without the table). */
export async function openShare(db: D1Like, id: string, now: Date): Promise<ShareRow | null> {
  if (!SHARE_ID_RE.test(id)) return null;
  return db.prepare("SELECT id, token, project_id, rec, before_rec, title, page, created, expires, views FROM shares WHERE id = ? AND expires > ?").bind(id, now.toISOString()).first<ShareRow>().catch(() => null);
}

const dropClips = async (bucket: BucketLike, ids: string[]): Promise<void> => {
  const keys = ids.flatMap((id) => [sharePart(id, "clip"), sharePart(id, "before")]);
  for (let i = 0; i < keys.length; i += 1000) await bucket.delete?.(keys.slice(i, i + 1000));
};

/**
 * The links of an app (`token`), of one of its recordings (`rec`) or one link (`id`), deleted: ended first, so none
 * opens again whatever happens next, then their clips, then their rows. The number of links.
 */
export async function forgetShares(db: D1Like, bucket: BucketLike, o: { token: string; rec?: string; id?: string }): Promise<number> {
  const where = o.id ? "token = ?1 AND id = ?2" : o.rec ? "token = ?1 AND (rec = ?2 OR before_rec = ?2)" : "token = ?1";
  const args = o.id || o.rec ? [o.token, o.id ?? o.rec!] : [o.token];
  try {
    await db.prepare(`UPDATE shares SET expires = '1970-01-01T00:00:00.000Z' WHERE ${where}`).bind(...args).run();
    const ids = ((await db.prepare(`SELECT id FROM shares WHERE ${where}`).bind(...args).all<{ id: string }>()).results ?? []).map((r) => r.id);
    if (!ids.length) return 0;
    await dropClips(bucket, ids);
    await db.prepare(`DELETE FROM shares WHERE ${where}`).bind(...args).run();
    return ids.length;
  } catch {
    // no table yet, or the storage did not answer: ended links open for nobody, and shareSweep takes them
    return 0;
  }
}

/** Daily: the links that ended, their clips first. At most `most` a run, the oldest first. */
export async function shareSweep(db: D1Like, bucket: BucketLike, now: Date, most = 2000): Promise<number> {
  const at = now.toISOString();
  const ids = ((await db.prepare("SELECT id FROM shares WHERE expires <= ? ORDER BY expires LIMIT ?").bind(at, most).all<{ id: string }>()).results ?? []).map((r) => r.id);
  if (!ids.length) return 0;
  await dropClips(bucket, ids);
  // a link made again meanwhile has a new end and stays
  await db.prepare("DELETE FROM shares WHERE expires <= ? AND id IN (SELECT value FROM json_each(?))").bind(at, JSON.stringify(ids)).run();
  return ids.length;
}
