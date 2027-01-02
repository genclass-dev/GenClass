// Moving a project to another account (the owner's request, 2026-11-30: "a way to move projects to another account
// with the account id and email confirmation"). Data and routes; the pages are in src/account-pages.ts (movePage) and
// src/pages.ts (Project Settings, "Move project").
//
//   GET    /api/account/projects/<id>/move   browser session; the owner's open request: { pending: { to, expires } | null }
//   POST   /api/account/projects/<id>/move   browser session + Origin; { to: "<account id>" }: ask that account
//   DELETE /api/account/projects/<id>/move   browser session + Origin; cancel the open request
//   GET    /account/move/<code>              the emailed link: sign in first, then Accept or Decline
//   POST   /api/account/moves/accept {code}  browser session + Origin; the account the request names takes the project
//   POST   /api/account/moves/decline {code} browser session + Origin; it says no
//
// Invariants:
// - Both sides agree. Only the project's owner (not a team member) asks, naming the other account by its ID (shown on
//   that account's Account settings); GenClass emails that account's address a single-use link, valid 7 days, and the
//   project moves only when that account, signed in, accepts. Only the SHA-256 hex of the link's code is stored. The
//   owner sees the other account's address masked (m***@daybot.ca), never whole: an ID tells nobody whose it is.
// - What moves: the project row's account, so its key, data, dashboards and settings come along and nothing changes
//   on the site. What does not: its private dashboard link is turned off (whoever held it keeps no way in), its alert
//   integrations are removed (they deliver to the old owner's Slack, webhook and the like), the Sentry DSN the old
//   owner saved for it is removed (src/platform/upstream.ts), and a GitHub repository linked through the old owner's
//   installation is unlinked. The new owner makes their own.
// - What is removed after the move goes in its own statements, apart from the move's and quietly: a database without
//   a table (a migration not applied yet) or a failure there never undoes or fails the move.
// - A project with its own subscription (bought per project) does not move: its billing is the old owner's.
// - The accept checks again that the project is still the asking owner's, in the same statement that moves it.
// - Both emails go only to an address Google vouched for or whose mailbox confirmed it (src/report-confirm.ts): the
//   project's name in them is the asker's own words, so an account made with a stranger's address must not make GenClass
//   write them to that stranger. An account that has not confirmed its address cannot be asked, and the asker is told so
//   in the words used for an ID nobody has.
// - The old owner gets a short email when it moves. Without the EMAIL binding a request is refused (503): the email
//   is the confirmation. A command line session is refused on every route, like billing and teams.
// - Never throws into the request: every failure is a JSON answer or a page.

import { accountContext, entryRedirect, fail, page, readJson, webSession, type C } from "./auth.js";
import { messagePage, moveOtherAccountPage, movePage } from "./account-pages.js";
import { browserRead, browserWrite, overBudget, tooMany } from "./billing.js";
import type { Env, HandleOptions } from "./collector.js";
import { PROJECT_ID_RE, randomBase62, sha256Hex, type D1Like } from "./dashboard.js";
import { esc } from "./escape.js";
import { unlinkProject } from "./github/store.js";
import { json } from "./http.js";
import { forgetOwner } from "./paid.js";
import { removeUpstream } from "./platform/upstream.js";
import { coverage, planGatesOpen, stripeMode } from "./plans.js";
import { mailOf, mayNotify } from "./report-confirm.js";

export const MOVE_MS = 7 * 86_400_000;
/** The code in a move link (/account/move/<code>). */
export const MOVE_CODE_RE = /^[A-Za-z0-9]{32}$/;
/** An account's ID, as Account settings shows it. */
export const ACCOUNT_ID_RE = /^[A-Za-z0-9]{22}$/;
const FROM = { email: "report@genclass.dev", name: "GenClass" };
const BILLED = ["active", "trialing", "past_due", "unpaid"];

interface Who {
  id: string;
  email: string | null;
  github_login: string | null;
}
/** How a person is named on a page or in an email: the address, else the GitHub login. */
const label = (x: { email: string | null; github_login: string | null }): string => x.email ?? (x.github_login ? `@${x.github_login}` : "a GenClass account");
/** An address shown to the other side: its first letter and its domain (m***@daybot.ca). */
export const maskEmail = (e: string | null): string => {
  if (!e) return "that account";
  const at = e.lastIndexOf("@");
  return at < 1 ? "that account" : `${e[0]}***${e.slice(at)}`;
};

interface MoveRow {
  hash: string;
  project_id: string;
  from_account: string;
  to_account: string;
  created: string;
  expires: string;
}
interface ProjectRow {
  id: string;
  token: string;
  name: string;
  account_id: string | null;
  subscription_status: string | null;
}

async function project(db: D1Like, id: string): Promise<ProjectRow | null> {
  if (!PROJECT_ID_RE.test(id)) return null;
  return db.prepare("SELECT id, token, name, account_id, subscription_status FROM projects WHERE id = ?").bind(id).first<ProjectRow>();
}
const account = (db: D1Like, id: string): Promise<Who | null> => db.prepare("SELECT id, email, github_login FROM accounts WHERE id = ?").bind(id).first<Who>();

/** The open request for a project, if any and not expired. */
async function pendingOf(db: D1Like, projectId: string, now: Date): Promise<MoveRow | null> {
  return db.prepare("SELECT * FROM project_moves WHERE project_id = ? AND expires > ?").bind(projectId, now.toISOString()).first<MoveRow>();
}
/** The request a link's code opens, if any and not expired. */
async function moveByCode(db: D1Like, code: string, now: Date): Promise<MoveRow | null> {
  if (!MOVE_CODE_RE.test(code)) return null;
  return db.prepare("SELECT * FROM project_moves WHERE hash = ? AND expires > ?").bind(await sha256Hex(code), now.toISOString()).first<MoveRow>();
}

/** Whether the project would be locked in the receiving account (past the projects its plan covers). */
async function wouldLock(db: D1Like, env: Env, accountId: string, now: Date): Promise<number | null> {
  if (planGatesOpen(env)) return null;
  const cov = await coverage(db, accountId, stripeMode(env), now);
  if (cov.cap === null) return null;
  const counted = cov.rows.filter((r) => !cov.ownPaid?.has(r.token)).length;
  return counted >= cov.cap ? cov.cap : null;
}

/** The email to the receiving account: what is asked, by whom, and the link (summary first, plain words). */
export function requestEmail(o: { project: string; from: string; to: string; url: string; expires: string }): { subject: string; text: string; html: string } {
  const until = o.expires.slice(0, 10);
  const text = [
    `${o.from} wants to move the project "${o.project}" to your GenClass account (${o.to}).`,
    "",
    `Accept or decline: ${o.url}`,
    "",
    `Its key, data and settings come with it. Nothing moves until you accept while signed in as ${o.to}. The link works once, until ${until}.`,
    "",
    "If you do not know who sent this, ignore it: nothing happens.",
  ].join("\n");
  const html =
    `<div style="font:15px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px">` +
    `<p style="margin:0 0 16px"><b>${esc(o.from)}</b> wants to move the project <b>${esc(o.project)}</b> to your GenClass account (${esc(o.to)}).</p>` +
    `<p style="margin:0 0 20px"><a href="${esc(o.url)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:10px 16px">Accept or decline</a></p>` +
    `<p style="margin:0 0 12px;color:#444">Its key, data and settings come with it. Nothing moves until you accept while signed in as ${esc(o.to)}. The link works once, until ${esc(until)}.</p>` +
    `<p style="margin:0;color:#666">If you do not know who sent this, ignore it: nothing happens.</p></div>`;
  return { subject: `Accept "${o.project}" into your GenClass account?`, text, html };
}

/** The short note to the old owner once the project has moved. */
export function movedEmail(o: { project: string; to: string; at: string }): { subject: string; text: string; html: string } {
  const text = `Your project "${o.project}" moved to another GenClass account (${o.to}) on ${o.at.slice(0, 16).replace("T", " ")} UTC, as you asked. It is no longer in your account.\n\nIf you did not ask for this, reply to this email.`;
  return { subject: `"${o.project}" moved to another account`, text, html: `<div style="font:15px/1.55 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px;white-space:pre-wrap">${esc(text)}</div>` };
}

const noContent = (): Response => new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
const method = (): Response => fail(405, "method not allowed");

/** The move routes, or null for any other path. */
export async function routeMove(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  const ask = /^\/api\/account\/projects\/([^/]+)\/move$/.exec(path);
  const link = /^\/account\/move\/([^/]+)$/.exec(path);
  const answer = /^\/api\/account\/moves\/(accept|decline)$/.exec(path);
  if (!ask && !link && !answer) return null;
  const c = accountContext(request, url, env, opts);
  if (!c) return null; // the account routes answer "unavailable"
  const m = request.method;
  try {
    if (link) return await linkPage(c, link[1]!);
    if (answer) return m === "POST" ? await answerMove(c, answer[1] as "accept" | "decline") : method();
    if (m === "GET" || m === "HEAD") return await showPending(c, ask![1]!);
    if (m === "POST") return await askMove(c, ask![1]!);
    if (m === "DELETE") return await cancelMove(c, ask![1]!);
    return method();
  } catch {
    return fail(500, "something went wrong on our side; nothing was moved");
  }
}

async function showPending(c: C, id: string): Promise<Response> {
  const a = await browserRead(c);
  if (a instanceof Response) return a;
  const p = await project(c.db, id);
  if (!p || p.account_id !== a.account.id) return fail(404, "not found");
  const row = await pendingOf(c.db, p.id, c.now);
  if (!row) return json(200, { pending: null });
  const to = await account(c.db, row.to_account);
  return json(200, { pending: { to: maskEmail(to?.email ?? null), expires: row.expires } });
}

async function askMove(c: C, id: string): Promise<Response> {
  const a = await browserWrite(c, "a project can be moved");
  if (a instanceof Response) return a;
  const body = await readJson(c, 1024);
  if (body instanceof Response) return body;
  const p = await project(c.db, id);
  if (!p || p.account_id !== a.account.id) return fail(404, "not found");
  const toId = typeof body.to === "string" ? body.to.trim() : "";
  if (!ACCOUNT_ID_RE.test(toId)) return fail(400, "enter the other account's ID: 22 letters and digits, on their Account settings");
  if (toId === a.account.id) return fail(400, "that is this account's own ID; enter the ID of the account the project should go to");
  if (p.subscription_status && BILLED.includes(p.subscription_status)) {
    return fail(409, `${p.name} has a paid plan of its own: cancel it on its plan page (${c.cfg.origin}/account/billing?project=${p.id}) first, then move the project`);
  }
  if (!c.env.EMAIL) return fail(503, "this GenClass server does not send email, so the other account cannot confirm");
  if (await overBudget(c.env.AUTH_LIMIT, "project-move", a.account.id)) return tooMany();
  const to = await account(c.db, toId);
  // an unknown ID, an account without an address and one whose address nobody confirmed read alike to the asker: an ID
  // tells nobody whose it is
  if (!to || !to.email || !mayNotify(await mailOf(c.db, to.id, to.email))) {
    return fail(404, "no GenClass account with that ID can confirm by email; check the ID on their Account settings, and that they confirmed their email address there");
  }
  const code = randomBase62(32);
  const expires = new Date(c.now.getTime() + MOVE_MS).toISOString();
  // one request per project: a new one replaces the old, whose link stops working
  await c.db.batch([
    c.db.prepare("DELETE FROM project_moves WHERE project_id = ?").bind(p.id),
    c.db.prepare("INSERT INTO project_moves (hash, project_id, from_account, to_account, created, expires) VALUES (?, ?, ?, ?, ?, ?)").bind(await sha256Hex(code), p.id, a.account.id, to.id, c.now.toISOString(), expires),
  ]);
  const mail = requestEmail({ project: p.name, from: label(a.account), to: to.email, url: `${c.cfg.origin}/account/move/${code}`, expires });
  try {
    await c.env.EMAIL.send({ to: to.email, from: FROM, subject: mail.subject, html: mail.html, text: mail.text, replyTo: a.account.email ?? undefined, headers: { "X-GenClass-Move": p.id } });
  } catch {
    await c.db.prepare("DELETE FROM project_moves WHERE project_id = ?").bind(p.id).run();
    return fail(502, "the email to that account could not be sent; nothing was asked, try again in a minute");
  }
  return json(201, { pending: { to: maskEmail(to.email), expires } });
}

async function cancelMove(c: C, id: string): Promise<Response> {
  const a = await browserWrite(c, "a move can be cancelled");
  if (a instanceof Response) return a;
  const p = await project(c.db, id);
  if (!p || p.account_id !== a.account.id) return fail(404, "not found");
  await c.db.prepare("DELETE FROM project_moves WHERE project_id = ?").bind(p.id).run();
  return noContent();
}

async function linkPage(c: C, code: string): Promise<Response> {
  if (c.req.method !== "GET" && c.req.method !== "HEAD") return method();
  const gone = (): Response =>
    page(404, (n) => messagePage(n, { title: "This move link does not work", text: "The project was accepted or declined already, the request was cancelled or replaced, or it is older than 7 days. Ask the project's owner to send a new one.", links: [["Your apps", "/account"]] }));
  if (!MOVE_CODE_RE.test(code)) return gone();
  const a = await webSession(c);
  if (!a) return entryRedirect(c, `/login?next=${encodeURIComponent(`/account/move/${code}`)}`);
  const row = await moveByCode(c.db, code, c.now);
  if (!row) return gone();
  const [p, from, to] = await Promise.all([project(c.db, row.project_id), account(c.db, row.from_account), account(c.db, row.to_account)]);
  if (!p || p.account_id !== row.from_account) return gone();
  if (a.account.id !== row.to_account) {
    return page(403, (n) => moveOtherAccountPage(n, { code, me: label(a.account), to: maskEmail(to?.email ?? null) }));
  }
  const cap = await wouldLock(c.db, c.env, a.account.id, c.now);
  return page(200, (n) => movePage(n, { code, project: p.name, from: from ? label(from) : "a GenClass account", me: label(a.account), lockedAt: cap }));
}

async function answerMove(c: C, what: "accept" | "decline"): Promise<Response> {
  const a = await browserWrite(c, what === "accept" ? "a project can be accepted" : "a project can be declined");
  if (a instanceof Response) return a;
  const body = await readJson(c, 1024);
  if (body instanceof Response) return body;
  if (await overBudget(c.env.AUTH_LIMIT, "project-move-answer", a.account.id)) return tooMany();
  const row = await moveByCode(c.db, typeof body.code === "string" ? body.code : "", c.now);
  if (!row || row.to_account !== a.account.id) return fail(404, "this move link does not work any more; ask the project's owner for a new one");
  if (what === "decline") {
    await c.db.prepare("DELETE FROM project_moves WHERE hash = ?").bind(row.hash).run();
    return json(200, { ok: true, next: "/account" });
  }
  const p = await project(c.db, row.project_id);
  if (!p || p.account_id !== row.from_account) {
    await c.db.prepare("DELETE FROM project_moves WHERE hash = ?").bind(row.hash).run();
    return fail(409, "the project is no longer the asking account's; nothing was moved");
  }
  if (p.subscription_status && BILLED.includes(p.subscription_status)) return fail(409, `${p.name} has a paid plan of its own now; its owner has to cancel it before it can move`);
  // the move, only while the project is still the asker's: its private link turned off (the hash of a secret nobody
  // has), its unlocks and passkeys gone, its alert integrations removed, the request used up
  const off = await sha256Hex(`off:${randomBase62(32)}`);
  const moved = await c.db
    .prepare(
      "UPDATE projects SET account_id = ?, secret_hash = ?, private_link = 0, lock_kind = NULL, lock_hash = NULL, lock_failures = 0, lock_failed_at = NULL WHERE id = ? AND account_id = ? RETURNING id",
    )
    .bind(row.to_account, off, p.id, row.from_account)
    .first<{ id: string }>();
  await c.db.prepare("DELETE FROM project_moves WHERE hash = ?").bind(row.hash).run();
  if (!moved) return fail(409, "the project is no longer the asking account's; nothing was moved");
  await c.db.batch([
    c.db.prepare("DELETE FROM link_sessions WHERE token = ?").bind(p.token),
    c.db.prepare("DELETE FROM link_credentials WHERE token = ?").bind(p.token),
    c.db.prepare("DELETE FROM integrations WHERE project_id = ?").bind(p.id),
  ]).catch(() => undefined);
  await unlinkProject(c.db, p.id).catch(() => undefined);
  // the old owner's sealed Sentry DSN (platform_settings, migration 0059) is not kept for the new owner; on its own,
  // so that a database without the table still moves the project
  await removeUpstream(c.db, p.token).catch(() => undefined);
  forgetOwner(p.token);
  const from = await account(c.db, row.from_account);
  if (from?.email && c.env.EMAIL && mayNotify(await mailOf(c.db, from.id, from.email))) {
    const mail = movedEmail({ project: p.name, to: maskEmail(a.account.email), at: c.now.toISOString() });
    const send = c.env.EMAIL.send({ to: from.email, from: FROM, subject: mail.subject, html: mail.html, text: mail.text, headers: { "X-GenClass-Move": p.id } }).then(() => undefined, () => undefined);
    if (c.opts.waitUntil) c.opts.waitUntil(send);
    else await send;
  }
  return json(200, { ok: true, next: `/account/apps/${p.id}` });
}
