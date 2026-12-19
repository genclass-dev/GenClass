// What `npx @genclass/runtime init` reports once it has put GenClass in an app: POST /api/v1/installed (genclass.dev
// sends only /api/* and a few pages to this worker; /v1/installed answers too, on the worker's own address)
// with { token, framework?, runtime?, mode? }. The pages that wait for an app's first visit (Get started, the app's
// dashboard) read it, so a developer who added GenClass and opened the app on localhost (which sends nothing) is told
// "installed, now publish it" instead of a spinner that never moves (a Dec 10 recording: 20 minutes on that spinner).
//
// Invariants:
// - Nothing about the app's pages, code or visitors: the token (public, it is in the page), the framework init found,
//   the runtime version and the mode. No request header, IP or user agent is stored.
// - One row per app (migration 0043), under the app's own key; the row goes with its app.
// - A database without the table writes nothing and reads no install: the route still answers 204, the pages wait as
//   before. Nothing here ever fails a page.

import type { Env, HandleOptions } from "./collector.js";
import { canonicalToken, type D1Like } from "./dashboard.js";

/** What the pages show of an app's install. */
export interface Install {
  /** ISO time of the newest report. */
  at: string;
  /** The framework init found, as it named it ("Vite + React"), or null. */
  framework: string | null;
}

const MAX_BODY = 1024;
const MODES = new Set(["observe", "guard", "heal"]);

/** Printable text, at most `max` characters, or null. */
function label(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[^\x20-\x7e]/g, "").trim().slice(0, max);
  return s || null;
}

function answer(status: number, body: unknown): Response {
  return new Response(body === null ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
}

/** /v1/installed and /api/v1/installed, or null for any other path. */
export async function routeInstalled(request: Request, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  if (path !== "/v1/installed" && path !== "/api/v1/installed") return null;
  if (request.method !== "POST") return answer(405, { ok: false, error: "method not allowed" });
  const ct = (request.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  if (ct !== "application/json") return answer(415, { ok: false, error: "content-type must be application/json" });
  // the ingest's per-IP limiter: one report per init run, far under it
  if (env.LIMIT) {
    const ok = await env.LIMIT.limit({ key: `installed:${request.headers.get("cf-connecting-ip") ?? "unknown"}` }).then((r) => r.success, () => true);
    if (!ok) return answer(429, { ok: false, error: "too many reports; slow down" });
  }
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY) return answer(413, { ok: false, error: "body too large" });
  let b: Record<string, unknown>;
  try {
    const j = JSON.parse(text) as unknown;
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error("not an object");
    b = j as Record<string, unknown>;
  } catch {
    return answer(400, { ok: false, error: "send a JSON object" });
  }
  const db = env.DB as D1Like | undefined;
  if (!db) return answer(503, { ok: false, error: "no database" });
  const now = (opts.now?.() ?? new Date()).toISOString();
  const token = typeof b.token === "string" ? await canonicalToken(db, b.token, Date.parse(now)) : null;
  if (!token) return answer(404, { ok: false, error: "no app has this token" });
  const mode = typeof b.mode === "string" && MODES.has(b.mode) ? b.mode : null;
  await db
    .prepare(
      `INSERT INTO installs (token, at, first_at, framework, runtime, mode, n) VALUES (?1, ?2, ?2, ?3, ?4, ?5, 1)
       ON CONFLICT(token) DO UPDATE SET at = excluded.at, framework = excluded.framework, runtime = excluded.runtime, mode = excluded.mode, n = n + 1`,
    )
    .bind(token, now, label(b.framework, 40), label(b.runtime, 40), mode)
    .run()
    .catch(() => undefined);
  return answer(204, null);
}

/** The installs of these apps, by token (none for a database without migration 0043). */
export async function installsOf(db: D1Like, tokens: string[]): Promise<Map<string, Install>> {
  const out = new Map<string, Install>();
  if (!tokens.length) return out;
  try {
    for (let i = 0; i < tokens.length; i += 50) {
      const part = tokens.slice(i, i + 50);
      const r = await db
        .prepare(`SELECT token, at, framework FROM installs WHERE token IN (${part.map(() => "?").join(", ")})`)
        .bind(...part)
        .all<{ token: string; at: string; framework: string | null }>();
      for (const x of r.results ?? []) out.set(x.token, { at: x.at, framework: x.framework });
    }
  } catch {
    /* no table yet: no installs */
  }
  return out;
}

/** The installs of an account's own apps, by token: one read, which needs nothing read before it (Get started). */
export async function installsOfAccount(db: D1Like, accountId: string): Promise<Map<string, Install>> {
  const out = new Map<string, Install>();
  try {
    const r = await db
      .prepare("SELECT i.token, i.at, i.framework FROM installs i JOIN projects p ON p.token = i.token WHERE p.account_id = ?")
      .bind(accountId)
      .all<{ token: string; at: string; framework: string | null }>();
    for (const x of r.results ?? []) out.set(x.token, { at: x.at, framework: x.framework });
  } catch {
    /* no table yet: no installs */
  }
  return out;
}

/** One app's install, or null. */
export async function installOf(db: D1Like, token: string): Promise<Install | null> {
  return (await installsOf(db, [token])).get(token) ?? null;
}

/** An app's row, when the app is deleted (no error without the table). */
export async function forgetInstall(db: D1Like, token: string): Promise<void> {
  await db.prepare("DELETE FROM installs WHERE token = ?").bind(token).run().catch(() => undefined);
}

/** Rows of apps that are gone (the daily sweep: an account deleted with its apps). */
export async function installRetention(db: D1Like): Promise<void> {
  await db.prepare("DELETE FROM installs WHERE token NOT IN (SELECT token FROM projects)").run().catch(() => undefined);
}

/** The wait card's words once init reported (WAYS_JS rewrites the card with the same words). */
export const INSTALLED_TITLE = "Installed. Now publish it";
export const installedText = {
  pre: "GenClass is in your code",
  post: ". Visits from localhost are not sent, so publish the change and open your live site: this page moves on by itself.",
};

/** The wait card's title and line: what init reported, else the plain wait. */
export function waitLine(i: Install | null): { title: string; text: string } {
  if (!i) return { title: "Waiting for the first visit", text: "Publish the change, then open your live site. This page moves on by itself. Visits on localhost are not sent." };
  return { title: INSTALLED_TITLE, text: `${installedText.pre}${i.framework ? ` (${i.framework})` : ""}${installedText.post}` };
}
