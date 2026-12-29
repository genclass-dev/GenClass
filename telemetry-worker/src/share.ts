// Shared clips (docs/runtime/LIVE-WATCH.md section 15): the owner of an app makes a public link to a few seconds of a
// recording, with what they chose not to show already taken out, beside a second visit where the same problem was not
// fixed when there is one.
//
//   POST   /api/account/projects/<id>/shares/preview      browser session + Origin; the clip as the link would show it,
//                                                         kept nowhere
//   POST   /api/account/projects/<id>/shares              the same body and a title (and `id` to change a link): makes it
//   GET    /api/account/projects/<id>/shares              browser session; the app's links
//   DELETE /api/account/projects/<id>/shares/<share>      ends a link at once
//   POST   /api/account/projects/<id>/shares/<share>/send {kind: slack | discord}: the link, to the owner's own channel
//   GET    /s/<share>                                     anyone; the page
//   GET    /s/<share>/clip.json, /s/<share>/before.json   anyone; its clips
//
// Invariants:
// - Making, changing, sending and ending a link are the app's owner's, never a team member's or a private link's.
// - The preview and the link are cut by the same code with the same options (src/share-clip.ts), so the owner sees what
//   viewers will. Nothing is public before the owner makes the link.
// - The page says nothing the owner did not switch on: the app's name and how often it happened are off by default, the
//   page's address is never said. It is not indexed, sets no cookie, loads no script of ours but its own and counts
//   opens without keeping who, where from or when.
// - "Before" is another real visit in which the same problem happened on the same page and GenClass fixed none of that
//   kind, known because its runtime marks its fixes and the whole visit was read. With none there is no "before".
// - What the owner posts elsewhere (X, GitHub) goes through that site's own form: they read it and press its button.

import { accountContext, fail, lockedJson, ownedProject, readJson, type C } from "./auth.js";
import { browserRead, browserWrite, overBudget, tooMany } from "./billing.js";
import type { Env, HandleOptions } from "./collector.js";
import { randomBase62, type D1Like, type Project } from "./dashboard.js";
import { errorMessage, evidenceOf, type EvidenceRow } from "./evidence.js";
import { integrationRows, isKind, KIND_NAMES, sendLink } from "./forward.js";
import { json } from "./http.js";
import { plainText, shortPage } from "./names.mjs";
import { hasDashboard, projectAccess } from "./plans.js";
import { securityHeaders } from "./pages.js";
import { clipWindow, MAX_CLIP_MS, type Clip, type ClipMoment, type ClipOptions, type Words } from "./share-clip.js";
import { sharePage } from "./share-ui.js";
import { forgetShares, keepShare, liveRecordings, MAX_SHARES, openShare, readClip, SHARE_ID_RE, sharePart, type Part, type ShareClip, type SharePage, type ShareRow } from "./share-store.js";
import { HEAT_RECORDINGS } from "./watch-heat.js";
import { FOUND, tidyStory, type Story, type StoryProblem } from "./watch-story.js";
import { RECORDING_DAYS, REC_RE } from "./watch.js";

const TITLE = 90;
/** Other visits with the same problem the owner can choose the "before" from. */
const MAX_BEFORES = 5;

/** A problem as its page says it: what happened, never why. */
const HAPPENED: Record<string, string> = {
  duplicate: "The same request went out twice.",
  stale: "An old answer arrived after a newer one.",
  failing: "A request kept failing.",
  slow: "It took far too long.",
  conflict: "Two changes were saved over each other.",
  transient: "A request failed once.",
  inconsistent: "The page showed things that cannot both be true.",
  overload: "The page sent far too many requests.",
  unusual: "Something did not go as it normally does.",
  error: "A JavaScript error happened.",
  rage: "The visitor clicked the same spot again and again.",
};
/** What GenClass did, by the runtime's action. */
const DID: Record<string, string> = {
  discard: "GenClass dropped it before it reached the page.",
  defer: "GenClass made it wait for the others.",
  coalesce: "GenClass used the first request's answer for both.",
  delay: "GenClass spaced the requests out.",
  block: "GenClass stopped the request.",
  serve_cached: "GenClass showed the last good answer.",
  retry: "GenClass tried again.",
  hedge: "GenClass sent a second request and used the faster answer.",
  rollback: "GenClass put the page back to how it was.",
  resync: "GenClass loaded it again.",
  again: "GenClass showed the newest answer again.",
  skip: "GenClass kept the second press from the page.",
};
const own = (o: Record<string, string>, k: string | undefined): string | undefined => (k && Object.hasOwn(o, k) ? o[k] : undefined);

/** A moment's name: "Stale response". */
export const momentName = (m: Pick<ClipMoment, "k" | "d">): string => (m.k === "error" ? "JavaScript error" : m.k === "rage" ? "Rage clicks" : (own(FOUND, m.d) ?? "Bug"));
/** What the page says at a moment. */
export function momentText(m: ClipMoment): string {
  if (m.k === "fix") return own(DID, m.a) ?? "GenClass fixed it.";
  return own(HAPPENED, m.k === "finding" ? m.d : m.k) ?? `${momentName(m)}.`;
}

/** What a clip's page says and when. A fix right after its own problem is said once: what happened, then what GenClass did. */
export function saysOf(moments: readonly ClipMoment[]): ShareClip["says"] {
  const out: ShareClip["says"] = [];
  for (const m of moments) {
    if (out.length >= 20) break;
    const what = own(HAPPENED, m.d);
    const s = m.k === "fix" ? [what, momentText(m)].filter(Boolean).join(" ") : momentText(m);
    const last = out[out.length - 1];
    if (last && last.s === s && last.k === (m.k === "fix" ? "fix" : "problem")) continue;
    // the finding and the fix of it come at the same moment: one line
    if (m.k === "fix" && last && last.k === "problem" && what === last.s && m.t - last.t < 1500) out.pop();
    out.push({ t: m.t, k: m.k === "fix" ? "fix" : "problem", s });
  }
  return out;
}

interface Ask extends ClipOptions {
  rec: string;
  at: number;
  from: number | null;
  to: number | null;
  name: boolean;
  counts: boolean;
  /** show a visit where it was not fixed beside this one; `before_rec`: which */
  before: boolean;
  before_rec: string | null;
}
const ms = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 && v < 86_400_000 ? Math.round(v) : null);

function askOf(b: Record<string, unknown>): Ask | string {
  const words: Words | null = b.words === undefined ? "buttons" : b.words === "none" || b.words === "buttons" || b.words === "all" ? b.words : null;
  const at = ms(b.at);
  if (typeof b.rec !== "string" || !REC_RE.test(b.rec) || at === null) return "say which recording and which moment of it";
  if (!words) return "words is none, buttons or all";
  return {
    rec: b.rec,
    at,
    from: ms(b.from),
    to: ms(b.to),
    words,
    images: b.images === true,
    name: b.name === true,
    counts: b.counts === true,
    before: b.before === true,
    before_rec: typeof b.before_rec === "string" && REC_RE.test(b.before_rec) ? b.before_rec : null,
  };
}

type Told = EvidenceRow & { s: Story };
/** The stories of an app's latest recordings, newest first. */
async function stories(db: D1Like, token: string, since: string): Promise<Told[]> {
  const r = await db
    .prepare(`SELECT s.rec AS rec, s.last_at AS last_at, s.story AS story FROM watch_stories s JOIN watch_recordings r ON r.token = s.token AND r.rec = s.rec WHERE r.token = ? AND r.last_at >= ? ORDER BY r.last_at DESC LIMIT ${HEAT_RECORDINGS}`)
    .bind(token, since)
    .all<EvidenceRow>()
    .catch(() => ({ results: [] as EvidenceRow[] }));
  return (r.results ?? []).flatMap((x) => {
    try {
      const s = JSON.parse(x.story) as Story;
      return s && Array.isArray(s.pages) && s.pages.length ? [{ ...x, s: tidyStory(s) }] : [];
    } catch {
      return [];
    }
  });
}

/** The page the visitor was on at `t`. */
const routeAt = (s: Story, t: number): string => {
  let r = s.pages[0]?.route ?? "/";
  for (const p of s.pages) if (p.t <= t) r = p.route;
  return r;
};

/**
 * Visits where the same finding happened on the same page and GenClass fixed none of its kind, the latest first. A visit
 * of a runtime that does not mark its fixes, or one read in part, is left out: whether it was fixed is not known.
 */
export function beforesOf(list: readonly { rec: string; s: Story }[], rec: string, d: string, route: string): { rec: string; at: number }[] {
  const out: { rec: string; at: number }[] = [];
  for (const { rec: r, s } of list) {
    if (r === rec || out.length >= MAX_BEFORES || !s.marks || s.cut || s.fixes?.some((f) => f.d === d)) continue;
    const p = s.problems.find((x) => x.k === "finding" && x.d === d && x.r === route);
    if (p) out.push({ rec: r, at: p.t });
  }
  return out;
}

/** "In 12 of the last 200 recorded visits." for the problem at a moment; null when no story counts it. */
export function countsOf(list: readonly Told[], rec: string, m: ClipMoment, at: number, now: Date): string | null {
  const visits = (n: number, of: number): string => `In ${n} of the last ${of} recorded visits.`;
  if (m.k === "fix") {
    const n = list.filter((x) => (x.s.fixes ?? []).some((f) => f.d === (m.d ?? ""))).length;
    return n ? visits(n, list.length).replace("In ", "Fixed live in ") : null;
  }
  const mine = list.find((x) => x.rec === rec)?.s;
  if (!mine) return null;
  const route = routeAt(mine, at);
  let near: StoryProblem | null = null;
  for (const p of mine.problems) if (p.k === m.k && p.r === route && (m.k !== "finding" || p.d === m.d) && (!near || Math.abs(p.t - at) < Math.abs(near.t - at))) near = p;
  if (!near) return null;
  const kind = m.k === "error" ? "js-error" : m.k === "rage" ? "rage-click" : m.d;
  const what = m.k === "error" ? errorMessage(near.s) : m.k === "rage" ? near.s : "";
  const e = evidenceOf(list, now).find((x) => x.kind === kind && x.page === route && x.what === what);
  return e ? visits(e.visits, e.of) + (e.left ? ` ${e.left === 1 ? "One visitor" : `${e.left} visitors`} left right after.` : "") : null;
}

interface Made {
  clip: Clip;
  before: { clip: Clip; rec: string; at: number } | null;
  befores: { rec: string; at: number; started: string }[];
  from: number;
  to: number;
  /** the recording's length */
  ms: number;
  page: SharePage;
  /** the title the owner starts from */
  title: string;
  expires: string;
  route: string | null;
}

/** Everything a link shows, for an ask: the clip, its "before", and the page's words. A sentence when it cannot be made. */
async function make(c: C, p: Project, a: Ask): Promise<Made | string> {
  const since = new Date(c.now.getTime() - RECORDING_DAYS * 86_400_000).toISOString();
  const mine = (await liveRecordings(c.db, p.token, [a.rec], since)).get(a.rec);
  if (!mine) return "this recording is not kept any more, or its visitor was somewhere GenClass does not record";
  const w = clipWindow(a.at, Math.max(mine.dur_ms, a.at), a.from, a.to);
  const o: ClipOptions = { words: a.words, images: a.images };
  const clip = await readClip(c.env.BUCKET, p.token, a.rec, w.from, w.to, o);
  if (typeof clip === "string") return clip;
  const at = a.at - w.from;
  // the moment it is about: a fix in the clip before anything else, then what is nearest to the moment asked for
  const near = (list: ClipMoment[]): ClipMoment | undefined => list.slice().sort((x, y) => Math.abs(x.t - at) - Math.abs(y.t - at))[0];
  const m = near(clip.moments.filter((x) => x.k === "fix")) ?? near(clip.moments.filter((x) => !x.p)) ?? near(clip.moments);
  const list = m && (m.k === "fix" || a.counts) ? await stories(c.db, p.token, since) : [];
  const story = list.find((x) => x.rec === a.rec)?.s ?? null;
  const route = story ? routeAt(story, a.at) : null;
  let befores: Made["befores"] = [];
  if (m?.k === "fix" && m.d && route) {
    const found = beforesOf(list, a.rec, m.d, route);
    const rows = await liveRecordings(c.db, p.token, found.map((x) => x.rec), since);
    befores = found.flatMap((x) => (rows.has(x.rec) ? [{ ...x, started: rows.get(x.rec)!.started }] : []));
  }
  let before: Made["before"] = null;
  let expires = Date.parse(mine.last_at);
  if (a.before && befores.length && m) {
    const b = befores.find((x) => x.rec === a.before_rec) ?? befores[0]!;
    // the same stretch around the same moment, so the two play side by side
    const from = Math.max(0, b.at - m.t);
    const cut = await readClip(c.env.BUCKET, p.token, b.rec, from, Math.min(from + (w.to - w.from), from + MAX_CLIP_MS), o);
    if (typeof cut !== "string") {
      before = { clip: cut, rec: b.rec, at: b.at };
      expires = Math.min(expires, Date.parse((await liveRecordings(c.db, p.token, [b.rec], since)).get(b.rec)?.last_at ?? mine.last_at));
    }
  }
  const fix = m?.k === "fix";
  const counts = a.counts && m ? countsOf(list, a.rec, m, a.at, c.now) : null;
  return {
    clip,
    before,
    befores,
    ...w,
    ms: mine.dur_ms,
    page: {
      v: 1,
      fix,
      ...(a.name ? { app: plainText(p.name, 80) } : {}),
      ...(counts ? { counts } : {}),
      clip: { label: before ? "After: fixed by GenClass" : "", says: saysOf(clip.moments) },
      ...(before ? { before: { label: "Before: another visit, not fixed", says: saysOf(before.clip.moments) } } : {}),
    },
    title: m ? (fix ? `${momentName(m)}, fixed while the visitor was there` : momentName(m)) : "A visit, replayed",
    expires: new Date(expires + RECORDING_DAYS * 86_400_000).toISOString(),
    route,
  };
}

const linkOf = (c: C, id: string): string => `${c.cfg.origin}/s/${id}`;
const shown = (c: C, r: ShareRow) => ({ id: r.id, url: linkOf(c, r.id), title: r.title, rec: r.rec, created: r.created, expires: r.expires, views: r.views });

/** The new-issue form of the repository linked to the app, filled in; null without one. */
async function issueLink(c: C, p: Project, r: Pick<ShareRow, "id" | "title" | "rec" | "expires">, made: Made, at: number): Promise<string | null> {
  const repo = await c.db
    .prepare("SELECT full_name FROM github_repos WHERE project_id = ? ORDER BY linked DESC LIMIT 1")
    .bind(p.id ?? "")
    .first<{ full_name: string }>()
    .catch(() => null);
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo.full_name)) return null;
  const says = [...new Set(made.page.clip.says.map((x) => x.s))].slice(0, 4);
  const body = [
    ...says,
    "",
    `**Replay:** ${linkOf(c, r.id)} (until ${r.expires.slice(0, 10)})`,
    ...(made.route ? [`**Page:** \`${shortPage(made.route).replace(/`/g, "")}\``] : []),
    ...(made.page.counts ? [`**How often:** ${made.page.counts}`] : []),
    `**The whole visit, for the team:** ${c.cfg.origin}/account/apps/${p.id}?rec=${r.rec}&at=${at}#recordings`,
    "",
    "Found by [GenClass](https://genclass.dev/?src=github-issue)",
  ].join("\n");
  return `https://github.com/${repo.full_name}/issues/new?${new URLSearchParams({ title: r.title, body })}`;
}

/** X's own compose window, with the words and the link. */
const postLink = (url: string, fix: boolean): string =>
  `https://x.com/intent/post?${new URLSearchParams({ text: fix ? "My app just fixed itself while a visitor was using it." : "I watched this bug happen to a real visitor.", url })}`;

export async function routeShare(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  const open = /^\/s\/([A-Za-z0-9]{22})(?:\/(clip|before)\.json)?$/.exec(path);
  if (open) return publicShare(request, url, env, opts, open[1]!, (open[2] as Part | undefined) ?? null);
  const m = /^\/api\/account\/projects\/([^/]+)\/shares(?:\/([A-Za-z0-9]+)(\/send)?)?$/.exec(path);
  if (!m) return null;
  const c = accountContext(request, url, env, opts);
  if (!c) return null;
  const method = request.method;
  const read = method === "GET" || method === "HEAD";
  const a = read ? await browserRead(c) : await browserWrite(c, "a clip can be shared");
  if (a instanceof Response) return a;
  const p = await ownedProject(c, a.account.id, m[1]!);
  if (!p || !p.id) return fail(404, "not found");
  const access = await projectAccess(c.db, p, env, c.now);
  if (!hasDashboard(access)) return lockedJson(c, access, p.id);
  const sub = m[2] ?? "";

  if (!sub && read) {
    const r = await c.db
      .prepare(`SELECT id, token, project_id, rec, before_rec, title, page, created, expires, views FROM shares WHERE token = ? AND expires > ? ORDER BY created DESC LIMIT ${MAX_SHARES}`)
      .bind(p.token, c.now.toISOString())
      .all<ShareRow>()
      .catch(() => ({ results: [] as ShareRow[] }));
    return json(200, { shares: (r.results ?? []).map((x) => shown(c, x)) });
  }

  if (method === "POST" && (!sub || sub === "preview") && !m[3]) {
    const preview = sub === "preview";
    if (await overBudget(preview ? env.SESSION_LIMIT : env.AUTH_LIMIT, preview ? "share-preview" : "share", a.account.id)) return tooMany();
    const body = await readJson(c, 4096);
    if (body instanceof Response) return body;
    const ask = askOf(body);
    if (typeof ask === "string") return fail(400, ask);
    const made = await make(c, p, ask);
    if (typeof made === "string") return fail(409, made);
    if (preview) {
      return json(200, { clip: made.clip, before: made.before?.clip ?? null, before_rec: made.before?.rec ?? null, befores: made.befores, from: made.from, to: made.to, ms: made.ms, page: made.page, title: made.title, expires: made.expires });
    }
    const old = typeof body.id === "string" ? await openShare(c.db, body.id, c.now) : null;
    if (body.id !== undefined && (!old || old.token !== p.token)) return fail(404, "this link does not exist any more; make a new one");
    if (!old) {
      const n = await c.db.prepare("SELECT COUNT(*) AS n FROM shares WHERE token = ? AND expires > ?").bind(p.token, c.now.toISOString()).first<{ n: number }>().catch(() => null);
      if (!n) return fail(503, "sharing is not set up on this server yet");
      if (Number(n.n) >= MAX_SHARES) return fail(409, `an app can have ${MAX_SHARES} links at once; delete one first`);
    }
    const title = plainText(typeof body.title === "string" ? body.title : "", TITLE).trim() || made.title;
    const row: Omit<ShareRow, "views"> = {
      id: old?.id ?? randomBase62(22),
      token: p.token,
      project_id: p.id,
      rec: ask.rec,
      before_rec: made.before?.rec ?? null,
      title,
      page: JSON.stringify(made.page),
      created: old?.created ?? c.now.toISOString(),
      expires: made.expires,
    };
    if (!(await keepShare(c.db, env.BUCKET, row, { clip: made.clip, before: made.before?.clip ?? null }))) return fail(409, "this recording is not kept any more");
    const link = linkOf(c, row.id);
    return json(old ? 200 : 201, {
      ...shown(c, { ...row, views: old?.views ?? 0 }),
      post_url: postLink(link, made.page.fix),
      issue_url: await issueLink(c, p, row, made, ask.at),
      send: (await integrationRows(c.db, p.id)).filter((x) => x.kind === "slack" || x.kind === "discord").map((x) => x.kind),
    });
  }

  if (!SHARE_ID_RE.test(sub)) return fail(404, "not found");
  if (m[3]) {
    if (method !== "POST") return fail(405, "method not allowed");
    const body = await readJson(c, 1024);
    if (body instanceof Response) return body;
    if (await overBudget(env.AUTH_LIMIT, "share-send", a.account.id)) return tooMany();
    const s = await openShare(c.db, sub, c.now);
    if (!s || s.token !== p.token) return fail(404, "this link does not exist any more");
    const kind = isKind(body.kind) && (body.kind === "slack" || body.kind === "discord") ? body.kind : null;
    if (!kind) return fail(400, "kind is slack or discord");
    const to = (await integrationRows(c.db, p.id)).find((x) => x.kind === kind);
    if (!to) return fail(404, `${KIND_NAMES[kind]} is not set up for this app`);
    const err = await sendLink(env, p.id, to, { title: s.title, app: plainText(p.name, 80), url: linkOf(c, s.id) }, opts.fetch ?? ((u, i) => fetch(u, i)));
    return err ? fail(502, err) : json(200, { ok: true });
  }
  if (method !== "DELETE") return fail(405, "method not allowed");
  await forgetShares(c.db, env.BUCKET, { token: p.token, id: sub });
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

async function publicShare(request: Request, url: URL, env: Env, opts: HandleOptions, id: string, part: Part | null): Promise<Response | null> {
  if (request.method !== "GET" && request.method !== "HEAD") return fail(405, "method not allowed");
  if (!env.DB) return null;
  const s = await openShare(env.DB, id, (opts.now ?? (() => new Date()))());
  if (part) {
    const o = s && (part === "clip" || s.before_rec) ? await env.BUCKET.get?.(sharePart(id, part)) : null;
    if (!o) return fail(404, "this link has ended");
    if (part === "clip" && request.method === "GET") {
      const count = env.DB.prepare("UPDATE shares SET views = views + 1 WHERE id = ?").bind(id).run().catch(() => undefined);
      if (opts.waitUntil) opts.waitUntil(count);
      else await count;
    }
    // stored compressed, sent as it is (`encodeBody`: Workers would compress it a second time)
    return new Response(await o.arrayBuffer(), {
      status: 200,
      headers: { "content-type": "application/json", "content-encoding": "gzip", "cache-control": "no-store", "x-content-type-options": "nosniff", "x-robots-tag": "noindex, nofollow", "cross-origin-resource-policy": "same-origin" },
      encodeBody: "manual",
    } as ResponseInit);
  }
  let data: SharePage | null = null;
  try {
    data = s ? (JSON.parse(s.page) as SharePage) : null;
  } catch {
    data = null;
  }
  const nonce = randomBase62(22);
  const html = sharePage(nonce, s && data ? { id, url: `${url.origin}/s/${id}`, title: s.title, expires: s.expires, page: data } : null);
  return new Response(html, { status: s && data ? 200 : 404, headers: securityHeaders(nonce) });
}
