// An app's platform settings (migration 0058, platform_settings): the app's own Sentry DSN, to which each Sentry
// envelope GenClass accepts from the app is passed on unchanged (sentry-tee.ts teeEnvelope, called by collector.ts
// sentryIngest through teeUpstream; an envelope refused before that, too large, not an envelope or over the limit per
// address, is not passed on), and the flag that the app's old `errors` rows were copied into issues once.
// src/platform/api.ts serves the setting to the account (GET, PUT, DELETE) and reads the flag.
//
// Invariants:
// - The DSN is stored sealed with INTEGRATIONS_KEY (forward.ts sealConfig, its own additional data per app and owner:
//   "upstream:<token>:<account>", so a sealed forwarding setting can never be opened as this one or the other way
//   round). Without the key nothing is saved: saveUpstream answers that the server is not set up. The view (viewOf)
//   shows the DSN's host and project id only, never its key.
// - A DSN belongs to the account that saved it (upstream_account). It is shown and used only while the app is still
//   that account's (projects.account_id, read in the same statement): an app moved to another account (src/move.ts)
//   stops passing envelopes on to the old owner's Sentry at once, and its new owner sees no DSN until they save one.
// - A DSN is checked by parseUpstreamDsn with this collector's own host names, so a copy never goes to GenClass itself,
//   an IP literal, localhost or an internal name.
// - teeUpstream never throws and never changes the answer the SDK gets: it runs in waitUntil when there is one,
//   alongside GenClass's own work on the envelope, so it never delays the answer (without waitUntil, as in the tests,
//   it is awaited); it skips a request that is itself a copy (TEE_HEADER), and records the result at most once a
//   minute per app and outcome (the time of the last copy that reached Sentry; the last error, with its time).
// - The DSN of an app is cached in the isolate for UPSTREAM_CACHE_MS, so an envelope costs no read most of the time;
//   a change in this isolate clears it at once, other isolates see it within UPSTREAM_CACHE_MS.
// - forgetPlatformSettings deletes the app's row: it goes with the app.

import type { Env, HandleOptions } from "../collector.js";
import type { D1Like } from "../dashboard.js";
import { integrationsKey, openConfig, sealConfig } from "../forward.js";
import { backfillFromErrors } from "./issues.js";
import { parseUpstreamDsn, TEE_HEADER, teeEnvelope } from "./sentry-tee.js";

/** How long an isolate keeps an app's DSN (or that it has none) before reading it again. */
export const UPSTREAM_CACHE_MS = 60_000;
/** The least time between two writes of the same outcome of the copies (the time sent, or the same error). */
export const RECORD_MS = 60_000;
/** The most apps an isolate keeps in its cache. */
const CACHE_MAX = 5000;

/** The setting as the account reads it: never the DSN's key. */
export interface UpstreamView {
  /** A DSN is saved. */
  set: boolean;
  /** Its host and project id (null when none is saved). */
  host: string | null;
  project: string | null;
  /** ISO time it was saved. */
  savedAt: string | null;
  /** ISO time a copy last reached Sentry; null when none has yet. */
  lastSent: string | null;
  /** Why the last copy that failed did, and when; null when none has failed since the DSN was saved. */
  lastError: string | null;
  lastErrorAt: string | null;
  /** This server can save one (INTEGRATIONS_KEY is set). */
  available: boolean;
}

interface Cached {
  dsn: string | null;
  exp: number;
  /** Epoch ms of the last upstream_sent written (or read), and the last error written (or read) with its time. */
  sentAt: number;
  error: string | null;
  errorAt: number;
}

const cache = new Map<string, Cached>();

/** For the tests, and after a change: forget one app's cached DSN, or every app's. */
export function clearUpstreamCache(token?: string): void {
  if (token === undefined) {
    cache.clear();
    carried.clear();
  } else {
    cache.delete(token);
    carried.delete(token);
  }
}

/** The additional data a sealed DSN is bound to: the app, the account that saved it, and that it is this setting. */
const sealedFor = (token: string, account: string): string => `upstream:${token}:${account}`;

const hostOf = (origin: string | undefined): string | null => {
  if (!origin) return null;
  try {
    return new URL(origin).hostname.toLowerCase();
  } catch {
    return null;
  }
};

/**
 * This collector's own host names (the account's origin, the dashboards' origin, and the host the request came to):
 * a DSN on one of them is refused, so a copy never comes back to GenClass. genclass.dev and *.workers.dev are refused
 * by forward.ts publicHttpsUrl whatever this says.
 */
export function collectorHosts(env: Env, url?: URL): string[] {
  const hosts = [hostOf(env.AUTH_ORIGIN || "https://genclass.dev"), hostOf(env.DASHBOARD_ORIGIN), url ? url.hostname.toLowerCase() : null];
  return [...new Set(hosts.filter((h): h is string => !!h))];
}

interface SettingsRow {
  upstream: string | null;
  upstream_account: string | null;
  upstream_host: string | null;
  upstream_project: string | null;
  upstream_set: string | null;
  upstream_sent: string | null;
  upstream_error: string | null;
  upstream_error_at: string | null;
  /** The app's owner now (projects.account_id). */
  owner: string | null;
}

const SETTINGS_COLS = ["upstream", "upstream_account", "upstream_host", "upstream_project", "upstream_set", "upstream_sent", "upstream_error", "upstream_error_at"].map((c) => `s.${c}`).join(", ");

/**
 * The statement that reads an app's setting with the app's owner now, for a caller that batches it with other reads
 * (viewOf reads its row).
 */
export const upstreamStmt = (db: D1Like, token: string) =>
  db.prepare(`SELECT ${SETTINGS_COLS}, p.account_id AS owner FROM platform_settings s LEFT JOIN projects p ON p.token = s.token WHERE s.token = ?`).bind(token);

/** The DSN of a row is the app's owner's: saved by the account that owns the app now. */
const ownersDsn = (row: Partial<SettingsRow> | null | undefined): row is Partial<SettingsRow> & { upstream: string; upstream_account: string } =>
  typeof row?.upstream === "string" && row.upstream.length > 0 && typeof row.upstream_account === "string" && row.upstream_account.length > 0 && row.upstream_account === row.owner;

/** An app's setting row as the account reads it: a DSN another account saved (before the app moved) is none. */
export function viewOf(row: Partial<SettingsRow> | null | undefined, available: boolean): UpstreamView {
  const set = ownersDsn(row);
  return {
    set,
    host: set ? (row?.upstream_host ?? null) : null,
    project: set ? (row?.upstream_project ?? null) : null,
    savedAt: set ? (row?.upstream_set ?? null) : null,
    lastSent: set ? (row?.upstream_sent ?? null) : null,
    lastError: set ? (row?.upstream_error ?? null) : null,
    lastErrorAt: set ? (row?.upstream_error_at ?? null) : null,
    available,
  };
}

/** An app's setting as the account reads it (masked). One read. */
export async function readUpstream(env: Env, db: D1Like, token: string): Promise<UpstreamView> {
  const [row, key] = await Promise.all([upstreamStmt(db, token).first<SettingsRow>(), integrationsKey(env)]);
  return viewOf(row, key !== null);
}

/** saveUpstream's answer: the new view, or why it was not saved (the HTTP status to answer with, and a sentence). */
export type SaveResult = { ok: true; view: UpstreamView } | { ok: false; status: number; error: string };

/**
 * Save (or replace) an app's Sentry DSN for `account`, the app's owner (the caller checked it): checked with
 * parseUpstreamDsn and `ownHosts` (collectorHosts), sealed, and the record of past copies cleared (they were for the
 * DSN before). 503 without INTEGRATIONS_KEY, 400 for a DSN that is not one. One write. Throws when the storage fails.
 */
export async function saveUpstream(env: Env, db: D1Like, token: string, account: string, dsn: unknown, ownHosts: string[], now: Date): Promise<SaveResult> {
  if (!(await integrationsKey(env))) return { ok: false, status: 503, error: "passing envelopes on to Sentry is not set up on this server (it has no INTEGRATIONS_KEY)" };
  if (typeof account !== "string" || !account) return { ok: false, status: 400, error: "only an app in an account can pass envelopes on to Sentry" };
  const parsed = parseUpstreamDsn(dsn, ownHosts);
  if ("error" in parsed) return { ok: false, status: 400, error: parsed.error };
  const sealed = await sealConfig(env, sealedFor(token, account), "sentry", { dsn: String(dsn).trim() });
  const at = now.toISOString();
  await db
    .prepare(
      "INSERT INTO platform_settings (token, upstream, upstream_account, upstream_host, upstream_project, upstream_set) VALUES (?1, ?2, ?3, ?4, ?5, ?6) " +
        "ON CONFLICT (token) DO UPDATE SET upstream = excluded.upstream, upstream_account = excluded.upstream_account, upstream_host = excluded.upstream_host, " +
        "upstream_project = excluded.upstream_project, upstream_set = excluded.upstream_set, upstream_sent = NULL, upstream_error = NULL, upstream_error_at = NULL",
    )
    .bind(token, sealed, account, parsed.host, parsed.project, at)
    .run();
  clearUpstreamCache(token);
  return {
    ok: true,
    view: { set: true, host: parsed.host, project: parsed.project, savedAt: at, lastSent: null, lastError: null, lastErrorAt: null, available: true },
  };
}

/** Remove an app's Sentry DSN (copies stop). false when none was saved. One write. Throws when the storage fails. */
export async function removeUpstream(db: D1Like, token: string): Promise<boolean> {
  const row = await db
    .prepare(
      "UPDATE platform_settings SET upstream = NULL, upstream_account = NULL, upstream_host = NULL, upstream_project = NULL, upstream_set = NULL, upstream_sent = NULL, " +
        "upstream_error = NULL, upstream_error_at = NULL WHERE token = ? AND upstream IS NOT NULL RETURNING token",
    )
    .bind(token)
    .first();
  clearUpstreamCache(token);
  return row !== null;
}

/** Delete an app's settings row: the app was deleted. */
export async function forgetPlatformSettings(db: D1Like, token: string): Promise<void> {
  await db.prepare("DELETE FROM platform_settings WHERE token = ?").bind(token).run();
  clearUpstreamCache(token);
}

// --------------------------------------------------------------------------------------------- the backfill flag

/** Where an app stands with its old `errors` rows. Throws when that cannot be read (no such table yet, a D1 error). */
async function backfillState(db: D1Like, token: string): Promise<"done" | "due" | "none"> {
  const out = await db.batch([
    db.prepare("SELECT backfilled FROM platform_settings WHERE token = ?").bind(token),
    db.prepare("SELECT 1 AS x FROM errors WHERE token = ? LIMIT 1").bind(token),
  ]);
  const rows = (i: number): Record<string, unknown>[] => ((out[i] as { results?: Record<string, unknown>[] } | undefined)?.results ?? []) as Record<string, unknown>[];
  const done = rows(0)[0]?.backfilled;
  if (typeof done === "string" && done) return "done";
  return rows(1).length > 0 ? "due" : "none";
}

/**
 * Whether the app's old `errors` rows still need copying into issues: they exist and the copy has not run. One
 * db.batch of 2 reads; a database without the `errors` table answers false.
 */
export async function backfillDue(db: D1Like, token: string): Promise<boolean> {
  try {
    return (await backfillState(db, token)) === "due";
  } catch {
    return false;
  }
}

/** Note that the app's `errors` rows were copied into issues. One write. */
export async function markBackfilled(db: D1Like, token: string, now: Date): Promise<void> {
  await db
    .prepare("INSERT INTO platform_settings (token, backfilled) VALUES (?1, ?2) ON CONFLICT (token) DO UPDATE SET backfilled = excluded.backfilled")
    .bind(token, now.toISOString())
    .run();
}

/** Apps whose old errors this isolate knows are carried over (or that had none): no read for their next envelopes. */
const carried = new Set<string>();
const CARRIED_MAX = 5_000;
/** `backfilled` of an app that had no old errors: long before any hour an alert compares. */
const NOTHING_TO_CARRY = new Date(0);

/**
 * Before the platform keeps an app's first error from its Sentry SDK: carry over the errors the app had already (the
 * `errors` table, kept since before this engine). Without it every known error would be a new issue on the platform's
 * first day: announced as new, with that day as the day it was first seen. Called before the envelope's own errors are
 * counted, so an app's very first error is still new. An app that had none is marked too, with NOTHING_TO_CARRY, so that
 * its first errors are never taken for old ones later and hold back no spike (alerts.ts spikeCounts). At most one
 * db.batch of 2 reads per app and isolate, and the copy once per app. Never throws: an app whose state could not be
 * read, or whose copy failed, is tried again with its next error.
 */
export async function carryBefore(db: D1Like, token: string, now: Date): Promise<void> {
  if (carried.has(token)) return;
  try {
    const state = await backfillState(db, token);
    if (state === "due") await backfillFromErrors(db, token, now);
    if (state !== "done") await markBackfilled(db, token, state === "due" ? now : NOTHING_TO_CARRY);
    if (carried.size >= CARRIED_MAX) carried.clear();
    carried.add(token);
  } catch {
    /* the next envelope tries again */
  }
}

// --------------------------------------------------------------------------------------------- the copy

/**
 * The app's DSN (and what was last recorded of its copies), from the cache or one read; no DSN when it has none or
 * when the account that saved it no longer owns the app.
 */
async function upstreamOf(env: Env, db: D1Like, token: string, nowMs: number): Promise<Cached | null> {
  const hit = cache.get(token);
  if (hit && hit.exp > nowMs) return hit;
  const row = await upstreamStmt(db, token).first<SettingsRow>();
  let dsn: string | null = null;
  if (ownersDsn(row)) {
    const opened = await openConfig(env, sealedFor(token, row.upstream_account), "sentry", row.upstream);
    dsn = typeof opened?.dsn === "string" ? opened.dsn : null;
  }
  const at = (v: string | null | undefined): number => {
    const t = v ? Date.parse(v) : NaN;
    return Number.isFinite(t) ? t : 0;
  };
  const entry: Cached = { dsn, exp: nowMs + UPSTREAM_CACHE_MS, sentAt: at(row?.upstream_sent), error: row?.upstream_error ?? null, errorAt: at(row?.upstream_error_at) };
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(token, entry);
  return entry;
}

/** The SDK's own name from X-Sentry-Auth (sentry_client=...), for the copy's; undefined when it named none. */
function clientOf(request: Request): string | undefined {
  const m = /(?:^|[\s,])sentry_client=([^,\s]{1,64})/.exec(request.headers.get("x-sentry-auth") ?? "");
  return m ? m[1] : undefined;
}

/**
 * Pass one envelope (or an older SDK's /store/ body) on to the app's own Sentry project, unchanged, when the app has
 * a DSN saved and the request is not itself a copy, and record how it went. With `opts.waitUntil` the work is handed
 * to it and this resolves at once; without (tests, a local run) it resolves when the copy is done. Never throws.
 */
export async function teeUpstream(request: Request, raw: Uint8Array, store: boolean, env: Env, db: D1Like, token: string, now: Date, opts: Pick<HandleOptions, "fetch" | "waitUntil">): Promise<void> {
  if (request.headers.has(TEE_HEADER)) return;
  const task = (async () => {
    const nowMs = now.getTime();
    const up = await upstreamOf(env, db, token, nowMs);
    if (!up?.dsn) return;
    const f = opts.fetch;
    const r = await teeEnvelope(raw, {
      contentEncoding: request.headers.get("content-encoding"),
      contentType: request.headers.get("content-type"),
      upstreamDsn: up.dsn,
      endpoint: store ? "store" : "envelope",
      ownHosts: collectorHosts(env, new URL(request.url)),
      ...(clientOf(request) ? { clientName: clientOf(request) } : {}),
      ...(f ? { fetchFn: ((input: RequestInfo | URL, init?: RequestInit) => f(String(input), init)) as typeof fetch } : {}),
    });
    const at = now.toISOString();
    if (r.ok) {
      if (nowMs - up.sentAt < RECORD_MS) return;
      up.sentAt = nowMs;
      await db.prepare("UPDATE platform_settings SET upstream_sent = ?2 WHERE token = ?1 AND upstream IS NOT NULL").bind(token, at).run();
      return;
    }
    const error = (r.error ?? "the copy to Sentry failed").slice(0, 200);
    if (error === up.error && nowMs - up.errorAt < RECORD_MS) return;
    up.error = error;
    up.errorAt = nowMs;
    await db.prepare("UPDATE platform_settings SET upstream_error = ?2, upstream_error_at = ?3 WHERE token = ?1 AND upstream IS NOT NULL").bind(token, error, at).run();
  })().catch(() => undefined);
  if (opts.waitUntil) opts.waitUntil(task);
  else await task;
}
