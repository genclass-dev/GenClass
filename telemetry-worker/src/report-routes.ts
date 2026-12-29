// Routes for GenClass reports by email (src/report.ts). Checked before the account routes; null for any other path.
//
//   GET  /account/report               browser session; how often, alerts (critical problems at once, and the short emails
//                                      about a first or a round number), Send me one now, the preview
//   GET  /account/report/preview       browser session; this account's report as the email shows it (nothing sent,
//                                      no model summary)
//   GET  /api/account/report           browser session; { every, alerts, next, email, can_send, state }
//   POST /api/account/report           browser session + Origin; { every, alerts }: saved, the next slot set again; 409
//                                      when the mailbox stopped the emails and this would turn them on
//   POST /api/account/report/test      browser session + Origin; sends this account's report now (TEST_DAILY_CAP a day)
//   GET  /account/report/email         no session: ?a=<account>&t=<token> from an email's links; the same choice, with
//                                      ?every= ticked, and a Save button (a GET never changes anything)
//   POST /api/report/settings          the token in the form: { a, t, every, alerts }; a form post goes back to the page
//   GET|POST /api/report/unsubscribe   the List-Unsubscribe link: a POST (RFC 8058 one-click) turns reports and
//                                      alerts off; a GET opens the page above with Never ticked
//   POST /api/account/report/confirm   browser session + Origin; sends "confirm your address" again (src/report-confirm.ts
//                                      has the limits); the answer never holds the link
//   GET  /account/report/confirm       no session: the signed link in that email (src/report-confirm.ts ConfirmLink); what
//                                      confirming does, Confirm this address, and This wasn't me (a GET never changes
//                                      anything)
//   POST /api/report/confirm           the link's fields in the form: the address is confirmed, for email only
//   POST /api/report/not-me            the same: no account ever emails this mailbox again. Also when the account that
//                                      asked is gone, or has another address by now
//   GET  /account/report/prompt        no session: ?q=<prompt>&s=<signature>; shows a prompt the report signed, with
//                                      Copy and links that open it in Claude Code or Codex
//
// A CLI session is refused on every route here (rule 12: a terminal does what its approval page lists). The token is
// an HMAC of the account id (src/report.ts accountToken): it changes nothing but this account's report settings. The
// report's preview shows it to a signed-in session too, so it is no proof of the mailbox: it can stop the emails and
// change how often they come, and it can never start them again after a stop. That, and confirming an address, takes
// the signature that is only ever in the confirmation email.
//
// A stop from an email (the settings page's Never, or the one-click link) is the mailbox's: src/report-confirm.ts
// stopEmails. "Never" chosen by a signed-in session is the account's own, and the session can take it back.

import { accountContext, entryRedirect, fail, page, readJson, RECOVERY_CONTACT, redirect, webSession, type C } from "./auth.js";
import { ACCOUNT_CSS, CLIENT_JS, orgRail } from "./account-pages.js";
import { browserRead, browserWrite } from "./billing.js";
import type { Env, HandleOptions } from "./collector.js";
import { esc } from "./escape.js";
import { json } from "./http.js";
import { agentLinks, DASH_CSS, LOGO, orgName, shell } from "./pages.js";
import { renderReport } from "./report-email.js";
import { ACCOUNT_REPORT_COLUMNS, buildReport, claimSend, everyOf, EVERY, EVERY_WORDS, nextSlot, REPORT_HOUR_UTC, sendReport, signatureOk, TEST_DAILY_CAP, tokenOk, type AccountRow, type Every } from "./report.js";
import { askConfirm, blockMailbox, confirmAddress, CONFIRM_MS, isBlocked, linkEnded, linkIsFor, linkQuery, mailOf, othersAt, readLink, stopEmails, type Asked, type ConfirmLink, type Mail } from "./report-confirm.js";
import { COPY_JS, studioPage } from "./studio.js";

const method = (): Response => fail(405, "method not allowed");
const MAX_PROMPT = 6000;

const WHEN: Record<Every, string> = {
  hourly: "At 7 minutes past every hour, only when something happened.",
  daily: `Every day at ${REPORT_HOUR_UTC}:00 UTC (9 am in Toronto).`,
  weekly: `Mondays at ${REPORT_HOUR_UTC}:00 UTC.`,
  monthly: `The 1st of the month at ${REPORT_HOUR_UTC}:00 UTC.`,
  off: "No reports, alerts or good news.",
};

async function accountRow(c: C, id: string): Promise<AccountRow | null> {
  try {
    return await c.db.prepare(`SELECT ${ACCOUNT_REPORT_COLUMNS} FROM accounts WHERE id = ?`).bind(id).first<AccountRow>();
  } catch {
    return null; // migration 0020 not applied: reports are unavailable
  }
}

/** Saves the choice and gives the account the next slot of its new schedule. False when the columns are not there. */
async function save(c: C, id: string, every: Every, alerts: boolean): Promise<boolean> {
  try {
    await c.db.prepare("UPDATE accounts SET report_every = ?, report_alerts = ?, report_next = ? WHERE id = ?").bind(every, alerts ? 1 : 0, nextSlot(c.now, every), id).run();
    return true;
  } catch {
    return false;
  }
}

/** A stop from one of the emails: the mailbox's own (stopEmails), or as it was saved before migration 0045. */
async function stop(c: C, id: string): Promise<boolean> {
  const r = await stopEmails(c.db, id, c.now);
  return r === "legacy" ? save(c, id, "off", false) : r === "ok";
}

const readEvery = (v: unknown): Every | null => (typeof v === "string" && (EVERY as readonly string[]).includes(v) ? (v as Every) : null);

// --------------------------------------------------------------------------------------------- pages

/** Why an address the mailbox stopped or blocked cannot be turned on from a page, in the words every page uses. */
const STOPPED = "These emails were stopped from a link in one of them. They start again only when somebody with this mailbox confirms the address again.";
const BLOCKED = `Somebody with this mailbox told us that an account with this address was not theirs, so GenClass never writes to it again, for any account. If that was a mistake, write to ${RECOVERY_CONTACT} from that address.`;
const PAUSED = "GenClass writes to an address only once somebody with that mailbox has said yes.";

/** What pressing "send the confirmation" did, for a person: the text, and the answer's status when it is an error. */
const ASKED: Record<Asked, { status: number; text: string }> = {
  sent: { status: 200, text: "Sent. Open the email, then press Confirm this address." },
  already: { status: 200, text: "This address was asked before. Look for that email in its inbox and its spam folder." },
  confirmed: { status: 200, text: "This address is confirmed already." },
  limit: { status: 429, text: `This address has had as many of these emails as we send for now. Look in its spam folder, try again tomorrow, or write to ${RECOVERY_CONTACT}.` },
  busy: { status: 429, text: `We have sent as many of these emails to addresses at this domain as we do in a day while nobody answers them. Try again tomorrow, or write to ${RECOVERY_CONTACT}.` },
  unsubscribed: { status: 409, text: `Somebody asked us at genclass.dev/unsubscribe not to write to this address, so we do not send it this email either. If it is yours, write to ${RECOVERY_CONTACT} from it and we take it off that list.` },
  blocked: { status: 409, text: BLOCKED },
  unavailable: { status: 503, text: "This GenClass server cannot send the confirmation email." },
  failed: { status: 502, text: "The email could not be sent. Try again in a few minutes." },
};
const dayOf = (iso: string): string => iso.slice(0, 10);

const PAGE_CSS = `
.rp{display:grid;gap:18px;max-width:620px}
.rp-ch{display:grid;gap:8px;border:0;padding:0;margin:0;min-width:0}
.rp-ch legend{font-size:14px;font-weight:500;margin-bottom:6px;padding:0}
.rp-ch label{display:grid;grid-template-columns:auto 1fr;gap:2px 10px;align-items:start;padding:12px 14px;border:1px solid var(--rule2,var(--rule));border-radius:8px;cursor:pointer}
.rp-ch label:has(input:checked){border-color:var(--accent);box-shadow:inset 0 0 0 1px var(--accent)}
.rp-ch input{margin:3px 0 0;accent-color:var(--accent)}
.rp-ch b{font-weight:500}
.rp-ch small{grid-column:2;color:var(--ink3);font-size:13px}
.rp-al{display:flex;gap:10px;align-items:flex-start;font-size:14px}
.rp-al input{margin-top:3px;accent-color:var(--accent)}
.rp-acts{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.rp-note{color:var(--ink3);font-size:13px;margin:0}
.rp-ok{color:var(--accent-f,var(--accent));font-size:14px;margin:0}
.rp-err{color:var(--warn-f,#e5484d);font-size:14px;margin:0}
.rp-err:empty,.rp-ok:empty{display:none}
.rp-pr{white-space:pre-wrap;word-break:break-word;font-family:var(--mono);font-size:13px;line-height:1.55;padding:14px 16px;border:1px solid var(--rule);border-radius:0;background:var(--panel,transparent);max-height:55vh;overflow:auto;margin-top:20px}
.rp-pr+.rp-acts,.rp-acts+.rp-note{margin-top:16px}
.who{overflow-wrap:anywhere}
.rp{margin-top:20px}
/* the bare pages load ACCOUNT_CSS first: its .auth label / .auth input (the sign-in fields) must not reach the choices */
.auth .rp-ch label,.auth .rp-al{margin:0;font:400 14px/1.5 var(--sans);color:var(--ink)}
.auth .rp-al{display:flex;color:var(--ink2)}
.auth .rp-ch input,.auth .rp-al input{min-height:0;width:auto;padding:0;border:0;flex:none;accent-color:var(--accent)}
.auth .rp-ch label{border-radius:0}
.rp+.rp-note,.lead+.rp-note,.intro+.rp-acts{margin-top:16px}
.rp-st{display:grid;gap:10px;max-width:620px;margin:16px 0 4px;padding:14px 16px;border:1px solid var(--rule2,var(--rule));border-left:3px solid var(--warn-f,#e5484d)}
.rp-st p{margin:0;font-size:14px;line-height:1.55;color:var(--ink2);overflow-wrap:anywhere}
.rp-st b{font-weight:500;color:var(--ink)}
.rp-st+.rp-note{margin-top:16px}
.rp-no{margin-top:28px;padding-top:20px;border-top:1px solid var(--rule)}
.rp-no h2{font-size:15px;font-weight:500;margin:0 0 8px}
.rp-no form{margin-top:12px}
`;

function choices(every: Every, alerts: boolean): string {
  const radio = (e: Every) =>
    `<label><input type="radio" name="every" value="${e}"${e === every ? " checked" : ""}><b>${esc(EVERY_WORDS[e])}</b><small>${esc(WHEN[e])}</small></label>`;
  return `<fieldset class="rp-ch"><legend>How often</legend>${EVERY.map(radio).join("")}</fieldset>
<label class="rp-al"><input type="checkbox" name="alerts" value="1"${alerts ? " checked" : ""}><span>Also email me at once about something critical (an endpoint that keeps failing, a page that stopped working, an app that went silent) and about good news (a first purchase or sign-up, then 10, 100 and 1,000). The same critical problem at most once a day per app, good news at most once a day.</span></label>`;
}

/** A page outside the account frame (the email's links): the sign-in pages' column. */
export function barePage(nonce: string, title: string, inner: string, script: string): string {
  return shell(nonce, `${title} | GenClass`, `<style nonce="${nonce}">${ACCOUNT_CSS}${PAGE_CSS}</style><div class="auth">${LOGO}${inner}</div>`, COPY_JS + script, { bare: true, account: true });
}

/** The page an email's links open. Once the mailbox stopped the emails, a way to start again instead of the choices. */
function emailSettingsPage(nonce: string, o: { a: string; t: string; every: Every; alerts: boolean; email: string | null; saved: boolean; mail: Mail; asked: Asked | null }): string {
  const ids = `<input type="hidden" name="a" value="${esc(o.a)}"><input type="hidden" name="t" value="${esc(o.t)}">`;
  const told = o.asked ? `<p class="${ASKED[o.asked].status === 200 ? "rp-ok" : "rp-err"}" role="status">${esc(ASKED[o.asked].text)}</p>` : "";
  const again = (label: string): string => `<form class="rp" method="post" action="/api/report/settings">${ids}<input type="hidden" name="again" value="1">
<div class="rp-acts"><button class="btn green" type="submit">${label}</button></div>
</form>
${told}`;
  if (o.mail.state === "blocked") return barePage(nonce, "Your GenClass emails", `<h1>GenClass does not write to this address</h1><p class="lead">${esc(BLOCKED)}</p>`, "");
  if (o.mail.state === "stopped") {
    return barePage(nonce, "Your GenClass emails", `<h1>These emails are stopped</h1>
<p class="lead">${o.email ? `No reports and no alerts go to ${esc(o.email)}. ` : ""}Nothing else to do.</p>
<p class="rp-note">Changed your mind? We send that address a link, and the emails start again once it is confirmed.</p>
${again("Send me the link")}`, "");
  }
  const paused = o.mail.state === "unconfirmed" ? `<div class="rp-st"><p><b>This address is not confirmed, so no emails come.</b> ${esc(PAUSED)}</p></div>\n${again("Send me the confirmation link")}\n` : "";
  const inner = `<h1>Your GenClass emails</h1>
<p class="lead">${o.email ? `For ${esc(o.email)}. ` : ""}Choose how often the report comes, then save.</p>
${paused}<form class="rp" method="post" action="/api/report/settings">
${ids}
${choices(o.every, o.alerts)}
<div class="rp-acts"><button class="btn green" type="submit">Save</button></div>
<p class="rp-ok" role="status">${o.saved ? "Saved." : ""}</p>
</form>
<p class="rp-note">Signed in? The same settings are on <a href="/account/report">your account</a>.</p>`;
  return barePage(nonce, "Your GenClass emails", inner, "");
}

/** What the confirmation email's link shows: `ask` is a link that can confirm; the others say why this one does not. */
type ConfirmView = "ask" | "again" | "done" | "ended" | "stopped" | "gone" | "blocked";

/** Addresses in a sentence: "a", "a and b", "a, b and 3 more". */
function listed(emails: string[]): string {
  const shown = emails.slice(0, emails.length > 3 ? 2 : 3).map((e) => `<b>${esc(e)}</b>`);
  if (emails.length > shown.length) shown.push(`${emails.length - shown.length} more`);
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : (shown[0] ?? "");
}

/**
 * /account/report/confirm: what confirming does, the button, and "This wasn't me". `row` is the account that asked, null
 * when it is gone or has another address: the page then has "This wasn't me" only. `others`: addresses of other accounts
 * at this mailbox, whose emails "This wasn't me" stops too. The page names them before the button, and after it (blocked)
 * says how to get them back.
 */
function confirmPage(nonce: string, o: { link: ConfirmLink; row: { email: string; created: string; every: Every; next: string | null } | null; view: ConfirmView; others: string[] }): string {
  const ids = (["a", "i", "d", "m", "t"] as const).map((k) => `<input type="hidden" name="${k}" value="${esc(o.link[k])}">`).join("");
  const who = o.row ? `<b>${esc(o.row.email)}</b>` : "this address";
  const contact = `<a href="mailto:${esc(RECOVERY_CONTACT)}">${esc(RECOVERY_CONTACT)}</a>`;
  if (o.view === "blocked") {
    const own = o.others.length
      ? `<div class="rp-st" id="own"><p><b>This stopped your own GenClass emails too:</b> ${o.others.length > 1 ? "accounts" : "the account"} with ${listed(o.others)} ${o.others.length > 1 ? "get" : "gets"} no reports or alerts now. To start them again, write to ${contact} from that address.</p></div>\n`
      : "";
    return barePage(nonce, "GenClass will not write to you", `<h1>GenClass will not write to you again</h1>
<p class="lead">No account can make GenClass email ${who} now, with a +tag or without. To remember that, we keep a one-way code of the address, not the address.</p>
${own}${o.row || !own ? `<p class="rp-note">${o.row ? "The account that used your address is not deleted. To have it removed, or if this was a mistake, write" : "If this was a mistake, write"} to ${contact} from this address.</p>` : ""}`, "");
  }
  const confirm = `<form class="rp" method="post" action="/api/report/confirm">${ids}
<div class="rp-acts"><button class="btn green" type="submit">Confirm this address</button></div>
</form>
<p class="rp-note">It does one thing: this account's reports and alerts, and emails about moving its apps, can come here. It gives nobody a way to sign in, and it does not join this address to any other account.</p>`;
  const top: Record<Exclude<ConfirmView, "blocked">, string> = {
    ask: `<h1>Get this account's emails here?</h1>
<p class="lead">${who} was entered for an account on genclass.dev, made on ${esc(dayOf(o.row?.created ?? ""))}. Confirm it only if that account is yours.</p>
${confirm}`,
    again: `<h1>Start these emails again?</h1>
<p class="lead">The GenClass emails to ${who} were stopped. Confirm the address and the report comes every day again; you can change how often.</p>
${confirm}`,
    done: `<h1>Your address is confirmed</h1>
<p class="lead">${o.row?.every === "off" ? `Reports are turned off on the account, so none come to ${who}. Turn them on under <a href="/account/report">Email reports</a>.` : `Reports and alerts now come to ${who}.${o.row?.next ? ` The next report is due ${esc(o.row.next.slice(0, 16).replace("T", " "))} UTC.` : ""}`}</p>
<p class="rp-note">Every report has a link to change how often it comes, or to stop it. The same settings are on <a href="/account/report">your account</a>.</p>`,
    ended: `<h1>This link has ended</h1>
<p class="lead">It worked for ${CONFIRM_MS / 86_400_000} days. If the account with ${who} is yours, sign in and send a new one from <a href="/account/report">Email reports</a>.</p>`,
    stopped: `<h1>These emails are stopped</h1>
<p class="lead">You stopped the emails to ${who} after this link was sent, so it does not start them again. If the account is yours, sign in and send a new link from <a href="/account/report">Email reports</a>.</p>`,
    gone: `<h1>Nothing to confirm</h1>
<p class="lead">The account this email was about was deleted, or it has another address now. It sends nothing here.</p>`,
  };
  const only =
    o.view === "done"
      ? "To stop only this one, use the link at the foot of its reports."
      : o.view === "gone"
        ? "To keep those, close this page."
        : "To stop only this one, close this page: nothing comes unless you confirm.";
  const no = `<div class="rp-no"><h2>Not your account?</h2>
<p class="rp-note">Press this and GenClass never writes to this address again, whichever account asks.${o.others.length ? ` <b>You also get emails for another GenClass account here:</b> ${listed(o.others)}. <b>Those stop too.</b> ${only}` : ""}</p>
<form method="post" action="/api/report/not-me">${ids}<div class="rp-acts"><button class="btn ghost" type="submit">This wasn't me</button></div></form></div>`;
  return barePage(nonce, o.view === "done" ? "Your address is confirmed" : "Confirm your address", `${top[o.view]}\n${no}`, "");
}

function promptPage(nonce: string, prompt: string): string {
  const links = agentLinks(prompt)
    .map((l) => `<a class="btn ghost" href="${esc(l.href)}"${l.fallback ? ` data-fallback="${esc(l.fallback)}"` : ""}>Open in ${esc(l.label)}</a>`)
    .join(" ");
  const inner = `<h1>A prompt from your GenClass report</h1>
<p class="lead">Paste it into your coding agent in the app's repository. Nothing runs until you press Enter there.</p>
<div class="rp-pr" id="pr">${esc(prompt)}</div>
<div class="rp-acts"><button class="btn green" type="button" data-copy="${esc(prompt)}">Copy prompt</button> ${links}</div>
<p class="rp-note">Claude Code opens with the prompt filled in when its desktop app is installed; otherwise copy it into the terminal.</p>`;
  // a deep link that the browser cannot open falls back to the terminal's (src/pages.ts agentLinks)
  const script = `document.querySelectorAll("a[data-fallback]").forEach(function(a){ a.addEventListener("click", function(){ var f = a.getAttribute("data-fallback"); setTimeout(function(){ if (document.visibilityState === "visible") location.href = f; }, 1200); }); });`;
  return barePage(nonce, "A prompt from your report", inner, script);
}

/** The box that says why no email comes, with the button to press; "" when emails come, or this server sends none. */
function stateBox(email: string | null, m: Mail, sends: boolean): string {
  if (!email || !sends || (m.state !== "unconfirmed" && m.state !== "stopped" && m.state !== "blocked")) return "";
  const text =
    m.state === "blocked"
      ? `<b>GenClass does not write to this address.</b> ${esc(BLOCKED)}`
      : m.state === "stopped"
        ? `<b>Reports and alerts stopped${m.stopped ? ` on ${esc(dayOf(m.stopped))}` : ""}.</b> ${esc(STOPPED)}`
        : `<b>Reports are paused: ${esc(email)} is not confirmed.</b> ${esc(PAUSED)} ${m.asked ? `We sent it a link on ${esc(dayOf(m.asked))}. Open that email and press Confirm this address.` : "Send it the link, open the email and press Confirm this address."}`;
  const label = m.state === "stopped" ? "Send a link to start them again" : m.asked ? "Send it again" : "Send the link";
  return `<div class="rp-st" id="rpstate"><p>${text}</p>${m.state === "blocked" ? "" : `<div class="rp-acts"><button class="btn" type="button" id="rpask"><span>${label}</span></button></div><p class="rp-ok" id="rpaok" role="status"></p><p class="rp-err" id="rpaerr" role="alert"></p>`}</div>`;
}

function settingsPage(nonce: string, o: { label: string; projects: { id: string; name: string }[]; every: Every; alerts: boolean; email: string | null; next: string | null; sent: string | null; canSend: boolean; sends: boolean; mail: Mail }): string {
  const on = !o.email || !o.sends || o.mail.state === "ok" || o.mail.state === "unknown";
  // the choices stay while an address waits to be confirmed; once its mailbox stopped the emails there is nothing to choose
  const closed = o.sends && (o.mail.state === "stopped" || o.mail.state === "blocked");
  const body = `<div class="sb-page" id="mc" tabindex="-1">
<header class="sb-ph"><div><h1>Email reports</h1><p class="who">${o.email ? `${on ? "Sent to" : "For"} ${esc(o.email)}` : "Your account has no email: add a password with an email, or sign in with Google, to get reports."}</p></div></header>
${stateBox(o.email, o.mail, o.sends)}
<section class="blk"><div class="blk-h"><h2>Your GenClass report</h2></div>
<p class="intro">What to fix on your apps and what goes well, what changed in your code, who visited, anything unusual, what to fix in your setup and ideas for your website's design, each with a prompt you can paste into Claude Code.</p>
${closed ? `<p class="rp-acts"><a class="btn ghost" href="/account/report/preview" target="_blank" rel="noopener">Preview</a></p>` : `<form class="rp" id="rpf" novalidate>
${choices(o.every, o.alerts)}
<div class="rp-acts"><button class="btn" type="submit" id="rpsave"><span>Save</span></button><button class="btn ghost" type="button" id="rptest"${o.canSend ? "" : " disabled"}><span>Send me one now</span></button><a class="btn ghost" href="/account/report/preview" target="_blank" rel="noopener">Preview</a></div>
<p class="rp-ok" id="rpok" role="status"></p><p class="rp-err" id="rperr" role="alert"></p>
<p class="rp-note">${o.next && on ? `Next report: ${esc(o.next.slice(0, 16).replace("T", " "))} UTC. ` : ""}${o.sent ? `Last email: ${esc(o.sent.slice(0, 16).replace("T", " "))} UTC.` : ""}</p>
</form>`}</section></div>`;
  const script = `
(function(){
  var ask = document.getElementById("rpask"), aok = document.getElementById("rpaok"), aerr = document.getElementById("rpaerr");
  if (ask) ask.addEventListener("click", function(){ aok.textContent = ""; aerr.textContent = ""; ask.disabled = true;
    gcPost("/api/account/report/confirm", {}).then(function(j){ aok.textContent = j.message; ask.disabled = false; }, function(e){ aerr.textContent = e.message; ask.disabled = false; });
  });
  var f = document.getElementById("rpf"), ok = document.getElementById("rpok"), err = document.getElementById("rperr"), test = document.getElementById("rptest");
  if (!f) return;
  function val(){ var e = f.querySelector("input[name=every]:checked"); return { every: e ? e.value : "daily", alerts: !!f.querySelector("input[name=alerts]").checked }; }
  f.addEventListener("submit", function(ev){ ev.preventDefault(); ok.textContent = ""; err.textContent = "";
    gcPost("/api/account/report", val()).then(function(j){ ok.textContent = "Saved." + (j.state === "unconfirmed" && j.every !== "off" ? " Reports start once the address is confirmed." : j.next ? " Next report: " + j.next.slice(0, 16).replace("T", " ") + " UTC." : ""); }, function(e){ err.textContent = e.message; });
  });
  test.addEventListener("click", function(){ ok.textContent = ""; err.textContent = ""; test.disabled = true;
    gcPost("/api/account/report/test", {}).then(function(){ ok.textContent = "Sent. It can take a minute to arrive."; test.disabled = false; }, function(e){ err.textContent = e.message; test.disabled = false; });
  });
})();`;
  return studioPage(nonce, {
    title: "Email reports | GenClass",
    account: true,
    org: { name: orgName(o.label), plan: null, href: "/account" },
    projects: o.projects,
    project: null,
    user: { label: o.label, sub: orgName(o.label) },
    ...orgRail("settings"),
    railLabel: "Organization",
    css: DASH_CSS + PAGE_CSS,
    body,
    script: CLIENT_JS + script,
  });
}

/** The email's HTML as a page: its own inline styles, no script. */
function previewResponse(html: string): Response {
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-robots-tag": "noindex, nofollow",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src https://genclass.dev data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

// --------------------------------------------------------------------------------------------- the routes

const PATHS = new Set(["/account/report", "/account/report/preview", "/account/report/email", "/account/report/prompt", "/account/report/confirm", "/api/account/report", "/api/account/report/test", "/api/account/report/confirm", "/api/report/settings", "/api/report/unsubscribe", "/api/report/confirm", "/api/report/not-me"]);
const ID_RE = /^[A-Za-z0-9]{1,40}$/;

/** Form fields or JSON, whichever the request sent (the email's page works without script). */
async function readFields(c: C): Promise<Record<string, unknown> | Response> {
  const type = c.req.headers.get("content-type") ?? "";
  if (type.startsWith("application/x-www-form-urlencoded")) {
    const text = await c.req.text().catch(() => "");
    if (text.length > 4096) return fail(413, "too large");
    return Object.fromEntries(new URLSearchParams(text));
  }
  return readJson(c, 4096);
}

/**
 * A confirmation link this server made, and the account it was made for: null when that is gone or no longer has the
 * address the link was sent to. Null in all for a link that is not ours.
 */
async function linkOf(c: C, f: Record<string, unknown>): Promise<{ link: ConfirmLink; row: (AccountRow & { email: string }) | null } | null> {
  const link = await readLink(c.env, f);
  if (!link) return null;
  const row = await accountRow(c, link.a);
  return { link, row: row?.email && (await linkIsFor(link, row.email)) ? { ...row, email: row.email } : null };
}
const deadLink = (): Response =>
  page(404, (n) => barePage(n, "This link does not work", `<h1>This link does not work</h1><p class="lead">It was cut short, or it is not from us. If you have an account, <a href="/account/report">sign in</a> and send a new one.</p>`, ""));

export async function routeReport(request: Request, url: URL, path: string, env: Env, opts: HandleOptions): Promise<Response | null> {
  if (!PATHS.has(path)) return null;
  const c = accountContext(request, url, env, opts);
  if (!c) return null; // the account routes answer "unavailable"
  const m = request.method;
  const get = m === "GET" || m === "HEAD";
  const post = m === "POST";

  switch (path) {
    case "/account/report": {
      if (!get) return method();
      const a = await webSession(c);
      if (!a) return entryRedirect(c, "/login?next=%2Faccount%2Freport");
      const row = await accountRow(c, a.account.id);
      const projects = ((await c.db.prepare("SELECT id, name FROM projects WHERE account_id = ? AND id IS NOT NULL ORDER BY created").bind(a.account.id).all<{ id: string; name: string }>()).results ?? []);
      const label = a.account.email ?? (a.account.github_login ? `@${a.account.github_login}` : "Your account");
      const mail = await mailOf(c.db, a.account.id, a.account.email);
      return page(200, (n) => settingsPage(n, { label, projects, every: everyOf(row?.report_every), alerts: (row?.report_alerts ?? 1) === 1, email: a.account.email, next: row?.report_next ?? null, sent: row?.report_sent ?? null, canSend: !!env.EMAIL && !!row && mail.state === "ok", sends: !!env.EMAIL, mail }));
    }
    case "/account/report/preview": {
      if (!get) return method();
      const a = await webSession(c);
      if (!a) return entryRedirect(c, "/login?next=%2Faccount%2Freport%2Fpreview");
      const row = await accountRow(c, a.account.id);
      if (!row || !row.email) return fail(404, "this account has no email to send reports to");
      const built = await buildReport(env, row, { kind: "test", now: c.now, model: false, fetch: (u, i) => fetch(u, i) });
      if (!built) return fail(404, "this account has no apps yet");
      return previewResponse(renderReport(built.report).html);
    }
    case "/api/account/report": {
      if (get) {
        const a = await browserRead(c);
        if (a instanceof Response) return a;
        const row = await accountRow(c, a.account.id);
        if (!row) return fail(503, "reports are unavailable");
        const mail = await mailOf(c.db, row.id, row.email);
        const ok = mail.state === "ok";
        // state: ok, unconfirmed, stopped, blocked or none (src/report-confirm.ts MailState); nothing is due unless ok
        return json(200, { every: everyOf(row.report_every), alerts: row.report_alerts === 1, next: ok ? row.report_next : null, email: row.email, can_send: ok && !!env.EMAIL, state: mail.state });
      }
      if (!post) return method();
      const a = await browserWrite(c, "email reports are changed");
      if (a instanceof Response) return a;
      const body = await readJson(c, 1024);
      if (body instanceof Response) return body;
      const every = readEvery(body.every);
      if (!every) return fail(400, `every must be one of ${EVERY.join(", ")}`);
      // what the mailbox stopped, a session cannot start (src/report-confirm.ts)
      const mail = await mailOf(c.db, a.account.id, a.account.email);
      if (every !== "off" && mail.state === "stopped") return fail(409, STOPPED);
      if (every !== "off" && mail.state === "blocked") return fail(409, BLOCKED);
      if (!(await save(c, a.account.id, every, body.alerts !== false))) return fail(503, "reports are unavailable");
      return json(200, { ok: true, every, alerts: body.alerts !== false, next: mail.state === "ok" ? nextSlot(c.now, every) : null, state: mail.state });
    }
    case "/api/account/report/test": {
      if (!post) return method();
      const a = await browserWrite(c, "a report is sent");
      if (a instanceof Response) return a;
      if (!env.EMAIL) return fail(503, "this GenClass server does not send email");
      const row = await accountRow(c, a.account.id);
      if (!row) return fail(503, "reports are unavailable");
      if (!row.email) return fail(400, "your account has no email address");
      const mail = await mailOf(c.db, row.id, row.email);
      if (mail.state === "unconfirmed") return fail(409, "confirm your email address first: open the email we sent to it, or send it again from Email reports");
      if (mail.state === "stopped") return fail(409, STOPPED);
      if (mail.state === "blocked") return fail(409, BLOCKED);
      if (mail.state !== "ok") return fail(503, "reports are unavailable");
      if (!(await claimSend(c.db, `test:${row.id}`, c.now, TEST_DAILY_CAP))) return fail(429, `at most ${TEST_DAILY_CAP} test reports a day`);
      const built = await buildReport(env, row, { kind: "test", now: c.now, model: true, fetch: (u, i) => fetch(u, i) });
      if (!built) return fail(400, "your account has no apps yet: create one first");
      const ok = await sendReport(env, built.report, renderReport(built.report), c.now);
      return ok ? json(200, { ok: true }) : fail(502, "the email could not be sent; try again later");
    }
    case "/api/account/report/confirm": {
      if (!post) return method();
      const a = await browserWrite(c, "the confirmation email is sent");
      if (a instanceof Response) return a;
      if (!a.account.email) return fail(400, "your account has no email address");
      const asked = await askConfirm(env, a.account, c.now, "again");
      const said = ASKED[asked];
      return said.status === 200 ? json(200, { ok: true, sent: asked === "sent", message: said.text }) : fail(said.status, said.text);
    }
    case "/account/report/confirm": {
      if (!get) return method();
      const l = await linkOf(c, Object.fromEntries(url.searchParams));
      if (!l) return deadLink();
      const { link, row } = l;
      let view: ConfirmView = "gone";
      if (row) {
        const mail = await mailOf(c.db, row.id, row.email);
        if (mail.legacy || mail.state === "unknown") return deadLink();
        const newer = !!mail.stopped && Date.parse(mail.stopped) > Number(link.i);
        view = mail.state === "blocked" ? "blocked" : mail.state === "ok" ? "done" : linkEnded(link, c.now) ? "ended" : newer ? "stopped" : mail.state === "stopped" ? "again" : "ask";
      } else if (await isBlocked(c.db, link.m)) view = "blocked";
      const others = await othersAt(c.db, link, view === "blocked" ? "proven" : "emailed");
      const shown = row && { email: row.email, created: row.created ?? c.now.toISOString(), every: everyOf(row.report_every), next: row.report_next };
      return page(200, (n) => confirmPage(n, { link, row: shown, view, others }));
    }
    case "/api/report/confirm":
    case "/api/report/not-me": {
      if (!post) return method();
      const body = await readFields(c);
      if (body instanceof Response) return body;
      const l = await linkOf(c, body);
      if (!l) return fail(403, "this link does not work");
      const { link, row } = l;
      const form = (request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded");
      const no = path === "/api/report/not-me";
      // an old link, and one whose account is gone, still say no: that only stops email
      const done = no ? await blockMailbox(c.db, link, c.now) : !!row && !linkEnded(link, c.now) && (await confirmAddress(c.db, row, Number(link.i), (every) => nextSlot(c.now, everyOf(every)), c.now));
      if (no && !done) return fail(503, `that did not save; write to ${RECOVERY_CONTACT} and we will do it by hand`);
      // the page says what it is now, and for a link that no longer confirms, why
      if (form) return redirect(`/account/report/confirm?${linkQuery(link)}`, [], 303);
      return done ? json(200, { ok: true }) : fail(409, "this link does not confirm the address any more; send a new one from your account");
    }
    case "/account/report/email": {
      if (!get) return method();
      const id = url.searchParams.get("a") ?? "";
      const t = url.searchParams.get("t") ?? "";
      if (!ID_RE.test(id) || !(await tokenOk(env, id, t))) return page(404, (n) => barePage(n, "This link does not work", `<h1>This link does not work</h1><p class="lead">Open the settings from a newer report, or <a href="/account/report">sign in</a>.</p>`, ""));
      const row = await accountRow(c, id);
      if (!row) return page(404, (n) => barePage(n, "This link does not work", `<h1>This link does not work</h1><p class="lead">The account is gone.</p>`, ""));
      const every = readEvery(url.searchParams.get("every")) ?? everyOf(row.report_every);
      const mail = await mailOf(c.db, row.id, row.email);
      const said = url.searchParams.get("asked") ?? "";
      const asked = Object.prototype.hasOwnProperty.call(ASKED, said) ? (said as Asked) : null;
      return page(200, (n) => emailSettingsPage(n, { a: id, t, every, alerts: every === "off" ? false : row.report_alerts === 1, email: row.email, saved: url.searchParams.get("saved") === "1", mail, asked }));
    }
    case "/api/report/settings": {
      if (!post) return method();
      const body = await readFields(c);
      if (body instanceof Response) return body;
      const id = typeof body.a === "string" ? body.a : "";
      const t = typeof body.t === "string" ? body.t : "";
      if (!ID_RE.test(id) || !(await tokenOk(env, id, t))) return fail(403, "this link does not work");
      const form = (request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded");
      const back = (what: string): Response => redirect(`/account/report/email?a=${encodeURIComponent(id)}&t=${encodeURIComponent(t)}${what}`, [], 303);
      const row = await accountRow(c, id);
      if (!row) return fail(503, "reports are unavailable");
      // "Send me the link": the confirmation goes to the mailbox, the answer says only that it went
      if (body.again === true || body.again === "1") {
        const asked = await askConfirm(env, row, c.now, "again");
        const said = ASKED[asked];
        return form ? back(`&asked=${asked}`) : said.status === 200 ? json(200, { ok: true, sent: asked === "sent" }) : fail(said.status, said.text);
      }
      const every = readEvery(body.every);
      if (!every) return fail(400, `every must be one of ${EVERY.join(", ")}`);
      const alerts = every !== "off" && (body.alerts === true || body.alerts === "1");
      if (every !== "off") {
        const mail = await mailOf(c.db, row.id, row.email);
        if (mail.state === "stopped" || mail.state === "blocked") return form ? back("") : fail(409, mail.state === "stopped" ? STOPPED : BLOCKED);
      }
      if (!(every === "off" ? await stop(c, id) : await save(c, id, every, alerts))) return fail(503, "reports are unavailable");
      return form ? back("&saved=1") : json(200, { ok: true, every, alerts });
    }
    case "/api/report/unsubscribe": {
      const id = url.searchParams.get("a") ?? "";
      const t = url.searchParams.get("t") ?? "";
      if (get) return redirect(`/account/report/email?a=${encodeURIComponent(id)}&t=${encodeURIComponent(t)}&every=off`);
      if (!post) return method();
      if (!ID_RE.test(id) || !(await tokenOk(env, id, t))) return fail(403, "this link does not work");
      if (!(await stop(c, id))) return fail(503, "reports are unavailable");
      return new Response("You will get no more GenClass reports or alerts.", { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
    }
    case "/account/report/prompt": {
      if (!get) return method();
      const q = url.searchParams.get("q") ?? "";
      if (!q || q.length > MAX_PROMPT || !(await signatureOk(env, q, url.searchParams.get("s")))) {
        return page(404, (n) => barePage(n, "This link does not work", `<h1>This link does not work</h1><p class="lead">It did not come from a GenClass report, or it was cut short. Copy the prompt from the email itself.</p>`, ""));
      }
      return page(200, (n) => promptPage(n, q));
    }
  }
  return null;
}
