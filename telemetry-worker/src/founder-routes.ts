// The page that stops the emails from Karan (src/founder.ts), and nothing else: reports and alerts have their own
// (src/report-routes.ts).
//
//   GET  /account/from-karan   no session: ?a=<account>&t=<signature> from the email's last line; one button (a GET never
//                              changes anything: mail scanners open links)
//   POST /api/founder/stop     the same two values, in the address (RFC 8058 one-click) or the page's form
//
// Invariants:
// - The signature is made over the account under its own word (src/founder.ts stopToken), so it opens and changes
//   nothing else. It cannot start the emails again.
// - The page says neither the account's address nor its name.

import { accountContext, fail, page, redirect } from "./auth.js";
import type { Env, HandleOptions } from "./collector.js";
import { esc } from "./escape.js";
import { json } from "./http.js";
import { stopFounder, stopToken } from "./founder.js";
import { sameSignature } from "./report-links.js";
import { barePage } from "./report-routes.js";

const PAGE = "/account/from-karan", STOP = "/api/founder/stop";

export async function routeFounder(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  if (path !== PAGE && path !== STOP) return null;
  const c = accountContext(request, url, env, opts);
  if (!c) return null;
  const get = request.method === "GET" || request.method === "HEAD";
  if (path === PAGE ? !get : request.method !== "POST") return fail(405, "method not allowed");
  const form = path === STOP && !url.searchParams.has("a") && (request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded");
  const text = form ? await request.text().catch(() => "") : "";
  if (text.length > 1024) return fail(413, "too large");
  const q = form ? new URLSearchParams(text) : url.searchParams;
  const a = q.get("a") ?? "", t = q.get("t") ?? "";
  const ok = /^[A-Za-z0-9]{1,40}$/.test(a) && sameSignature(await stopToken(env, a), t);
  if (path === PAGE) {
    if (!ok) return page(404, (n) => barePage(n, "This link does not work", `<h1>This link does not work</h1><p class="lead">It was cut short, or it is not from us. Reply to the email instead, and Karan stops them by hand.</p>`, ""));
    const reports = `<p class="rp-note">Reports about your apps are separate: change them under <a href="/account/report">Email reports</a>.</p>`;
    if (url.searchParams.get("done") === "1") return page(200, (n) => barePage(n, "These emails are stopped", `<h1>These emails are stopped</h1><p class="lead">You won't get any more of them.</p>${reports}`, ""));
    return page(200, (n) =>
      barePage(n, "Emails from Karan", `<h1>Stop the emails from Karan?</h1>
<form class="rp" method="post" action="${STOP}"><input type="hidden" name="a" value="${esc(a)}"><input type="hidden" name="t" value="${esc(t)}">
<div class="rp-acts"><button class="btn green" type="submit">Stop them</button></div></form>
${reports}`, ""));
  }
  if (!ok) return fail(403, "this link does not work");
  if (!(await stopFounder(c.db, a, c.now))) return fail(503, "that did not save; reply to the email and we stop them by hand");
  return form ? redirect(`${PAGE}?a=${encodeURIComponent(a)}&t=${encodeURIComponent(t)}&done=1`, [], 303) : json(200, { ok: true });
}
