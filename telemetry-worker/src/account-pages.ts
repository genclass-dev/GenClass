// HTML for the account pages on genclass.dev: /signup, /login, /login/forgot, /login/passkey (the passkey step after a
// password, Google or GitHub for an account with a passkey), /login/device, /account, the email-collision page a first
// Google sign-in can land on, and short message pages. Sign-in leads with Continue with GitHub, then Continue with
// Google (each when its secrets are set), then an email and a password (always there), then a small Use a passkey; a
// passkey is extra security, added on /account. Same shell, fonts, rules and tokens as the dashboard (src/pages.ts, the black palette and buttons of
// genclass.dev, whatever the visitor's system theme); no boxed cards, no gradients. The sign-in column sits on the
// left of genclass.dev's self-healing sphere (site/public/signin-mesh.js, the /admin sign-in's backdrop). Server-rendered text
// goes through esc(); scripts insert text with textContent. Every page is served under a per-response CSP nonce with
// form-action 'self' (for the sign-out form).
// Copy buttons use gcCopy (pages.ts): the Clipboard API, else the text is selected for the person to copy.

import { DASH_CSS, embed, esc, LOGO, orgName, RUNTIME_PKG, setupCommand, shell, SIGNED_IN_NAV } from "./pages.js";
import { connectWays, WAYS_CSS, WAYS_JS } from "./connect-ways.js";
import { GLASS_BACK, GLASS_CSS, GLASS_JS } from "./glass.js";
import { DISCORD_URL } from "./help.js";
import { VIBE_FOOT } from "./vibe-ui.js";
import type { Install } from "./installs.js";
import { icon, studioPage, type ProductMenu, type RailItem } from "./studio.js";
import { entitled, FREE, planById } from "./plans.js";
import { sourceFields, sourceHref, type SignupSource } from "./source.js";

/** How many feature lines a pitch shows before "N more" (the owner, 2026-11-13: less written on the plan). */
export const PITCH_SHOWN = 5;

/**
 * A pitch's feature lines: the first PITCH_SHOWN in a list, the rest folded under "N more" (a details element, no
 * script). Each line goes through esc().
 */
export function pitchList(lines: string[], shown = PITCH_SHOWN): string {
  const li = (t: string) => `<li>${esc(t)}</li>`;
  const rest = lines.slice(shown);
  return `<ul>${lines.slice(0, shown).map(li).join("")}</ul>${rest.length ? `<details class="pmore"><summary>${rest.length} more</summary><ul>${rest.map(li).join("")}</ul></details>` : ""}`;
}

// --------------------------------------------------------------------------------------------- styles, icons

export const ACCOUNT_CSS = `
/* the sign-in look's palette (the shell's tokens, pages.ts CSS) in the light theme; dark stays the default */
:root[data-theme="light"]{--paper:#FAF8F4;--panel:#FFFFFF;--ink:#15171F;--ink2:#4A4E5C;--ink3:#5F6473;--rule:#E6E2D9;--rule2:#DCD7CC;--line:#8A8D99;--accent:#0A6A49;--accent-x:#0A6A49;--accent-f:#15171F;--accent-t:#E9F2EC;--warn:#B53A25;--warn-f:#E0533B;--warn-t:#FBEDE9;--bar:#5F6473;--bar2:#0A6A49;--bar3:#E0533B;--ink-h:#000000;--green-h:#2C2F3A;--on-green:#FAF8F4;--head:rgba(250,248,244,.85);--code:#F3F0EA;--codeink:#15171F}
code{font-family:var(--mono);font-size:.9em}
.eb{font:500 12.5px var(--mono);letter-spacing:.04em;text-transform:uppercase;color:var(--accent)}
.auth{max-width:440px;margin:0 auto;padding:44px 0 64px;overflow-wrap:anywhere}
.auth>.logo{display:inline-flex;margin-bottom:44px}
.auth h1{font:500 clamp(28px,5vw,34px)/1.15 var(--display);letter-spacing:-.04em;margin-top:10px;text-wrap:balance}
.auth h2{font:500 16px var(--sans);letter-spacing:-.015em;margin:0}
/* the sign-in pages (shell option mesh): the column on the left, genclass.dev's self-healing sphere on the right */
body.mesh{isolation:isolate}
body.mesh canvas[data-mesh]{position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none}
body.mesh main.wrap{max-width:none;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,40%) 1fr;min-height:100vh;min-height:100dvh}
body.mesh header.top~main.wrap{min-height:calc(100dvh - 65px)}
body.mesh .auth{grid-column:1;align-self:center;justify-self:center;width:min(440px,100%);max-width:none;margin:0;padding:48px 24px 56px}
body.mesh .auth>*{animation:gcin .7s cubic-bezier(.2,.7,.2,1) both}
body.mesh .auth>:nth-child(2){animation-delay:.05s}body.mesh .auth>:nth-child(3){animation-delay:.1s}body.mesh .auth>:nth-child(4){animation-delay:.15s}body.mesh .auth>:nth-child(n+5){animation-delay:.2s}
@keyframes gcin{from{opacity:0;transform:translateY(8px)}}
.mesh-cap{position:fixed;right:16px;bottom:12px;margin:0;font:11px/1.4 var(--mono);color:var(--ink3);pointer-events:none}
.mesh-cap span+span::before{content:" · "}
.mesh-cap span:empty{display:none}
@media (max-width:900px){body.mesh main.wrap{grid-template-columns:minmax(0,1fr)}body.mesh .auth{padding:40px 16px 56px}body.mesh canvas[data-mesh]{opacity:.25}.mesh-cap{display:none}}
@media (prefers-reduced-motion:reduce){body.mesh .auth>*{animation:none}}
.auth .lead{font-size:16px;line-height:1.55;color:var(--ink2);margin-top:12px}
.auth .ways{margin-top:30px;padding-top:24px;border-top:1px solid var(--rule2);display:grid;gap:10px}
.btn.prov{width:100%;min-height:46px;gap:10px}
.entry .seg{display:grid;grid-template-columns:1fr 1fr;border:1px solid var(--rule2);margin-top:28px}
.entry .seg a{display:flex;align-items:center;justify-content:center;min-height:42px;font-size:14.5px;color:var(--ink2);text-decoration:none}
.entry .seg a[aria-selected=true]{background:var(--ink);color:var(--paper)}
.entry .seg a:not([aria-selected=true]):hover{color:var(--ink)}
.entry[data-mode=in] .m-up,.entry[data-mode=up] .m-in{display:none}
.auth .entry .ways{margin-top:20px;padding-top:0;border-top:0}
.btn.busy{opacity:.6;cursor:progress}
.btn.prov svg{width:18px;height:18px;flex:none}
.btn.paper{background:transparent;color:var(--ink);border-color:var(--rule2)}
.btn.paper:hover{opacity:1;background:var(--panel);border-color:var(--ink3)}
.btn.danger{background:transparent;color:var(--warn);border-color:var(--warn)}
.btn.danger:hover{background:var(--warn-t);border-color:var(--warn)}
.or{display:flex;align-items:center;gap:12px;font:500 12px var(--mono);color:var(--ink3);margin:8px 0}
.alt{font-size:14.5px;color:var(--ink2);margin-top:4px;display:flex;flex-wrap:wrap;gap:4px 22px;align-items:center}
.alt a,.alt button.lnk,.lnk.ul{color:var(--ink);text-decoration:underline;text-underline-offset:3px;min-height:32px;display:inline-flex;align-items:center;gap:7px}
.alt svg{width:16px;height:16px;flex:none}
.pwf .row{display:flex;justify-content:space-between;align-items:baseline;gap:12px}
.pwf .row a{font-size:13px;color:var(--ink2);padding:4px 0;margin:-4px 0}
.or::before,.or::after{content:"";flex:1;border-top:1px solid var(--rule)}
.auth label,.acct-form label{display:block;font:500 12.5px var(--mono);color:var(--ink3);margin-bottom:7px}
.auth input,.acct-form input{min-height:46px;width:100%;padding:0 12px;border-radius:0;border:1px solid var(--line);background:var(--paper);color:var(--ink);font:16px var(--sans)}
.auth input:focus-visible,.acct-form input:focus-visible{outline:1px solid var(--accent);outline-offset:0;border-color:var(--accent)}
.auth form{display:grid;gap:10px}
.hint{font-size:13px;line-height:1.5;color:var(--ink3)}
.err{font-size:14px;color:var(--warn);min-height:21px;margin-top:6px}
.err:empty{min-height:0;margin:0}
.swap{margin-top:30px;padding-top:18px;border-top:1px solid var(--rule);font-size:14.5px;color:var(--ink2)}
.swap a,.opt a,.auth p a{color:var(--ink)}
.opt{margin-top:10px;font-size:13px;line-height:1.5;color:var(--ink3)}
.detail{margin-top:14px;font:12.5px var(--mono);color:var(--ink3);overflow-wrap:anywhere}
.notice{margin-top:22px;padding:12px 0;border-top:1px solid var(--rule2);border-bottom:1px solid var(--rule);font-size:14.5px;color:var(--ink2)}
.notice b{font-weight:500;color:var(--ink)}
.auth .notice{border:0;padding:0;margin-top:16px;color:var(--ink)}
.notice.n-ok b{color:var(--accent)}
.notice.n-bad b{color:var(--warn)}
.caution{margin-top:22px;padding:12px 0 12px 14px;border-left:3px solid var(--warn);font-size:14.5px;line-height:1.5;color:var(--ink2)}
.caution b{color:var(--warn);font-weight:500}
.ucode{font:500 clamp(36px,10vw,50px)/1 var(--mono);letter-spacing:.06em;margin-top:26px;font-variant-numeric:tabular-nums;white-space:nowrap}
dl.req{display:grid;grid-template-columns:minmax(110px,auto) minmax(0,1fr);border-top:1px solid var(--rule2);margin-top:24px}
dl.req dt,dl.req dd{padding:11px 0;border-bottom:1px solid var(--rule);font-size:14.5px;min-width:0;overflow-wrap:anywhere}
dl.req dt{font:500 12.5px var(--mono);color:var(--ink3);padding-top:13px;padding-right:16px}
ul.scope{margin:10px 0 0;padding-left:20px;font-size:14.5px;line-height:1.5;color:var(--ink2)}
details.scope-d{margin-top:16px;font-size:14.5px;color:var(--ink2)}
details.scope-d summary{cursor:pointer;color:var(--ink)}
@media (max-width:600px){details.scope-d summary{padding:11px 0}}
details.scope-d .lead{margin-top:10px}
ul.scope li{margin-top:5px}
.acts{display:flex;flex-wrap:wrap;gap:10px;margin-top:22px}
.acts .btn{flex:1}
.step{margin-top:26px;padding-top:18px;border-top:1px solid var(--rule);display:grid;gap:10px;justify-items:start}
.step p{font-size:14.5px;color:var(--ink2)}
.done{margin-top:22px;font-size:15px}
.done b{color:var(--accent);font-weight:500}
.acct-form{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-top:20px;max-width:680px}
.acct-form .f{flex:1 1 260px;min-width:0}
.blk p.intro{font-size:14.5px;color:var(--ink2);margin-top:14px;max-width:70ch}
table.dt td.name{white-space:normal;max-width:28ch;overflow-wrap:anywhere}
table.dt td.pkey{font:13px var(--mono)}
table.dt td.pkey .btn{margin-left:8px}
table.dt td.act{text-align:right}
table.dt td a{color:var(--ink)}
table.dt td .tag{font:500 12px var(--mono);color:var(--accent);margin-left:8px}
.mainc .dh .eb{margin-bottom:10px}
.who{font:12.5px var(--mono);color:var(--ink3);margin-top:12px;overflow-wrap:anywhere}
@media (max-width:920px){.side.acct{display:none}}
@media (max-width:600px){
  table.dt.rows thead{display:none}
  table.dt.rows tr{display:block;padding:12px 0;border-bottom:1px solid var(--rule)}
  table.dt.rows td{display:block;border:0;padding:3px 0;white-space:normal;overflow-wrap:anywhere;max-width:none}
  table.dt.rows td:first-child{font-weight:500}
  table.dt.rows td:empty{display:none}
  table.dt.rows td[data-l]::before{content:attr(data-l) " ";font:500 12px var(--mono);color:var(--ink3)}
  table.dt.rows td.act{text-align:left;padding-top:8px}
}
`;

const GOOGLE_G =
  '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>';
const GITHUB_MARK =
  '<svg viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
const KEY_ICON =
  '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4"/><path d="M10.5 12.5L20 3M16 7l3 3M13.5 9.5l2 2"/></svg>';

// --------------------------------------------------------------------------------------------- client scripts

/** Shared by the pages: JSON POST with the page's Origin, base64url helpers, the passkey ceremonies, error wording. */
export const CLIENT_JS = `
function gcPost(url, body, method){
  return fetch(url, { method: method || "POST", credentials: "same-origin", headers: { "content-type": "application/json", accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then(function(r){
      if (r.status === 204) return {};
      return r.json().catch(function(){ return {}; }).then(function(j){
        if (!r.ok) { var e = new Error((j && j.error) || ("HTTP " + r.status)); e.status = r.status; e.confirm = !!(j && j.confirm); throw e; }
        return j;
      });
    });
}
function b2u(buf){ var b = new Uint8Array(buf), s = ""; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, ""); }
function u2b(s){ s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; var bin = atob(s), out = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out.buffer; }
function gcPasskeys(){ return !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create); }
/** Add a passkey to the signed-in account, or, signed out, create an account with it (the sign-up page). */
function gcRegister(extra){
  return gcPost("/api/auth/passkey/register/options", extra || {}).then(function(o){
    var pk = o.publicKey; pk.challenge = u2b(pk.challenge); pk.user.id = u2b(pk.user.id);
    (pk.excludeCredentials || []).forEach(function(c){ c.id = u2b(c.id); });
    return navigator.credentials.create({ publicKey: pk }).then(function(cred){
      var r = cred.response;
      return gcPost("/api/auth/passkey/register/verify", { id: o.id, credential: { id: cred.id, rawId: b2u(cred.rawId), type: cred.type,
        response: { clientDataJSON: b2u(r.clientDataJSON), attestationObject: b2u(r.attestationObject), transports: r.getTransports ? r.getTransports() : [] } } });
    });
  });
}
/** A passkey assertion: options from one route, the answer to the other (sign-in, the passkey step, a confirmation). */
function gcAssert(opts, verify){
  return gcPost(opts, {}).then(function(o){
    var pk = o.publicKey; pk.challenge = u2b(pk.challenge);
    (pk.allowCredentials || []).forEach(function(c){ c.id = u2b(c.id); });
    return navigator.credentials.get({ publicKey: pk }).then(function(cred){
      var r = cred.response;
      return gcPost(verify, { id: o.id, credential: { id: cred.id, rawId: b2u(cred.rawId), type: cred.type,
        response: { clientDataJSON: b2u(r.clientDataJSON), authenticatorData: b2u(r.authenticatorData), signature: b2u(r.signature), userHandle: r.userHandle ? b2u(r.userHandle) : null } } });
    });
  });
}
function gcLogin(){ return gcAssert("/api/auth/passkey/login/options", "/api/auth/passkey/login/verify"); }
function gcStep(){ return gcAssert("/api/auth/passkey/mfa/options", "/api/auth/passkey/mfa/verify"); }
function gcConfirm(){ return gcAssert("/api/auth/passkey/confirm/options", "/api/auth/passkey/confirm/verify"); }
/** Run fn; when the server asks for a fresh passkey (adding or removing one), confirm with a passkey, then run it again. */
function gcFresh(fn){ return fn().catch(function(e){ if (e && e.confirm) return gcConfirm().then(fn); throw e; }); }
function gcWhy(e){
  if (e && e.name === "NotAllowedError") return "The passkey prompt was closed or timed out. Try again when you are ready.";
  if (e && e.name === "InvalidStateError") return "This device already holds a passkey for this account.";
  if (e && e.name === "SecurityError") return "Passkeys only work on " + location.hostname + " over HTTPS.";
  if (e && e.status === 429 && /^HTTP /.test(e.message || "")) return "Too many attempts from your network. Try again in a minute.";
  var m = (e && e.message) || "Something went wrong. Try again.";
  return m.charAt(0).toUpperCase() + m.slice(1) + (/[.]$/.test(m) ? "" : ".");
}
function gcBusy(b, on, label){ if (!b) return; if (on) { b.dataset.l = b.textContent; b.disabled = true; b.lastChild.textContent = label; } else { b.disabled = false; b.lastChild.textContent = b.dataset.l ? b.dataset.l.trim() : b.lastChild.textContent; } }
function gcTimes(){
  document.querySelectorAll("time[data-f]").forEach(function(t){
    var d = new Date(t.getAttribute("datetime")); if (isNaN(d)) return;
    var f = t.getAttribute("data-f");
    if (f === "ago") {
      var s = (Date.now() - d.getTime()) / 1000;
      t.textContent = s < 90 ? "just now" : s < 5400 ? Math.round(s / 60) + " min ago" : s < 129600 ? Math.round(s / 3600) + " h ago" : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
    } else if (f === "time") t.textContent = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    else t.textContent = d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
    t.title = d.toLocaleString();
  });
}
/** A notice from the query string (?signed_out=1, ?linked=...) is shown once: reloading does not bring it back. */
function gcDropQuery(keep){
  try {
    var q = new URLSearchParams(location.search), out = new URLSearchParams();
    (keep || []).forEach(function(k){ if (q.has(k)) out.set(k, q.get(k)); });
    var s = out.toString();
    if (s !== q.toString()) history.replaceState(null, "", location.pathname + (s ? "?" + s : "") + location.hash);
  } catch (e) {}
}
/**
 * The email and password form (sign-in, sign-up, the device page): JSON to url with next, then on to the next the
 * server answers (the passkey step for an account with a passkey). min: the shortest new password (sign-up).
 */
function gcPassword(f, url, next, min){
  if (!f) return;
  var b = f.querySelector("button[type=submit]"), err = document.getElementById(f.getAttribute("data-err"));
  f.addEventListener("submit", function(ev){
    ev.preventDefault(); err.textContent = "";
    var email = f.querySelector("[name=email]").value.trim(), pw = f.querySelector("[name=password]").value;
    if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s.]+$/.test(email)) { err.textContent = "Enter a valid email address."; return; }
    if (!pw) { err.textContent = "Enter your password."; return; }
    if (min && Array.from(pw.normalize ? pw.normalize("NFC") : pw).length < min) { err.textContent = "Use at least " + min + " characters."; return; }
    gcBusy(b, true, min ? "Creating..." : "Signing in...");
    gcPost(url, { email: email, password: pw, next: next || null }).then(function(j){ location.href = j.next || "/account"; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
}
/** Two clicks for a destructive button: the first asks, the second (within 6 s) does it. */
function gcArm(b, label){
  if (b.getAttribute("data-armed") === "1") return true;
  var was = b.textContent; b.setAttribute("data-armed", "1"); b.textContent = label;
  setTimeout(function(){ if (!b.disabled) { b.setAttribute("data-armed", "0"); b.textContent = was; } }, 6000);
  return false;
}
gcTimes();
`;

// --------------------------------------------------------------------------------------------- helpers

/** <time> with a UTC fallback; the page script rewrites it in local time ("ago", "date" or "time"). */
export function time(iso: string | null, f: "ago" | "date" | "time" = "date", empty = "never"): string {
  if (!iso) return `<span class="muted">${empty}</span>`;
  const fallback = f === "time" ? `${iso.slice(11, 16)} UTC` : iso.slice(0, 10);
  return `<time datetime="${esc(iso)}" data-f="${f}">${esc(fallback)}</time>`;
}

/**
 * The query of a sign-in link, ready for an href: where to go afterwards and, on an entry page, where the visitor came
 * from (src/source.ts: the tag and the linking site's host, carried on to the account a sign-up makes; never shown).
 */
const q = (next: string | null, source?: SignupSource | null): string => {
  const parts = [next ? `next=${encodeURIComponent(next)}` : "", sourceHref(source)].filter(Boolean);
  return parts.length ? `?${parts.join("&amp;")}` : "";
};

const googleButton = (p: { google: boolean }, next: string | null, source?: SignupSource | null): string =>
  p.google ? `<a class="btn prov paper" href="/auth/google${q(next, source)}">${GOOGLE_G}<span>Continue with Google</span></a>` : "";

const githubButton = (p: { github: boolean }, next: string | null, source?: SignupSource | null): string =>
  p.github ? `<a class="btn prov paper" href="/auth/github${q(next, source)}">${GITHUB_MARK}<span>Continue with GitHub</span></a>` : "";

/** The provider buttons, in the owner's order (2026-10-18): GitHub above Google; empty when neither is set up. */
const providerButtons = (p: { google: boolean; github: boolean }, next: string | null, source?: SignupSource | null): string =>
  [githubButton(p, next, source), googleButton(p, next, source)].filter(Boolean).join("\n");

/** Every way in, in the owner's order: GitHub, Google, an email and a password, then a small Use a passkey. */
function signInWays(o: { google: boolean; github: boolean; next: string | null; signup?: boolean }): string {
  const providers = providerButtons(o, o.next);
  const form = o.signup
    ? `<form class="pwf" id="pwf" data-err="err" novalidate>
  <div><label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" maxlength="254" placeholder="you@example.com" required></div>
  <div><label for="password">Password</label>
  <input id="password" name="password" type="password" autocomplete="new-password" minlength="10" maxlength="256" required aria-describedby="pwhint"></div>
  <p class="hint" id="pwhint">At least 10 characters. A few unrelated words are easy to remember and hard to guess. Your email is your username; we do not check it, so use one you read: it is how we can tell the account is yours if you forget your password.</p>
  <button class="btn prov green" type="submit"><span>Create account</span></button>
</form>`
    : `<form class="pwf" id="pwf" data-err="err" novalidate>
  <div><label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" maxlength="254" placeholder="you@example.com" required></div>
  <div><div class="row"><label for="password">Password</label><a href="/login/forgot">Forgot your password?</a></div>
  <input id="password" name="password" type="password" autocomplete="current-password" maxlength="256" required></div>
  <button class="btn prov green" type="submit"><span>Sign in</span></button>
</form>`;
  return `${providers}${providers ? '\n<div class="or">or</div>' : ""}
${form}
<p class="err" id="err" role="alert"></p>
<p class="alt"><button class="lnk" id="pk" type="button"><span>Use a passkey</span></button></p>`;
}

/** A sign-in column on genclass.dev's self-healing sphere (the shell's mesh option, as on /admin's sign-in). */
function authPage(nonce: string, title: string, inner: string, script: string): string {
  return shell(nonce, title, `<style nonce="${nonce}">${ACCOUNT_CSS}</style><div class="auth">${LOGO}${inner}</div>`, CLIENT_JS + script, { bare: true, account: true, mesh: true });
}

export interface AuthPageOptions {
  google: boolean;
  github: boolean;
  /** Where to go after signing in (already checked by safeNext). */
  next: string | null;
  /** A fixed message to show above the options (never text from the request). */
  notice?: string | null;
  /** Where the visitor came from (?src=, ?from=; src/source.ts), already validated: carried by the buttons and the form, never shown. */
  source?: SignupSource | null;
}

/**
 * The way in without an account, under the sign-in page: a dashboard of its own, protected (/start, link-lock.ts).
 * Not on a sign-in the genclass command started (next is /login/device): that one needs the account.
 */
const optional = (source?: SignupSource | null): string => `<p class="opt">Just trying it? <a href="/start${q(null, source)}">Create a dashboard without an account</a>.</p>`;

/** The passkey sign-in button's script: sign in, then go to `next` (or reload, on the device page). */
const PASSKEY_LOGIN_JS = `
function gcPasskeyButton(b, err, then){
  if (!b) return;
  if (!gcPasskeys()) { b.disabled = true; b.title = "This browser does not support passkeys."; return; }
  b.addEventListener("click", function(){
    err.textContent = ""; gcBusy(b, true, "Waiting for your passkey...");
    gcLogin().then(then, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
}`;

// --------------------------------------------------------------------------------------------- /login, /signup

/**
 * The one way in (owner, 2026-11-05: "it feels weird to have two sign-in pages"): /login and /signup are one page, with
 * Sign in or Create account picked at the top, in place. GitHub, Google, a passkey (sign in with one, or create the
 * account with one), then an email and a password; under it, the way without an account (/start).
 */
function entryPage(nonce: string, o: AuthPageOptions, mode: "in" | "up"): string {
  const providers = providerButtons(o, o.next, o.source);
  const tab = (m: "in" | "up", href: string, label: string): string =>
    `<a role="tab" href="${href}${q(o.next, o.source)}" data-m="${m}" aria-selected="${mode === m}">${label}</a>`;
  // what the page's script sends on with a sign-up: where to go next, and where the visitor came from when the address said
  const cfg = { next: o.next, ...sourceFields(o.source) };
  const inner = `
<h1>Welcome to GenClass</h1>
${o.notice ? `<p class="notice" role="status">${esc(o.notice)}</p>` : ""}
<div class="entry" id="entry" data-mode="${mode}">
<div class="seg" role="tablist" aria-label="Sign in or create an account">${tab("in", "/login", "Sign in")}${tab("up", "/signup", "Create account")}</div>
<div class="ways">
${providers}
<button class="btn prov paper" id="pk" type="button">${KEY_ICON}<span class="m-in">Sign in with a passkey</span><span class="m-up">Create account with a passkey</span></button>
<div class="or">or</div>
<form class="pwf" id="pwf" novalidate>
  <div><label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="username" maxlength="254" placeholder="you@example.com" required></div>
  <div><div class="row"><label for="password">Password</label><a class="m-in" href="/login/forgot${q(null, o.source)}">Forgot?</a></div>
  <input id="password" name="password" type="password" autocomplete="${mode === "in" ? "current-password" : "new-password"}" maxlength="256"${mode === "up" ? ' placeholder="At least 10 characters"' : ""} required></div>
  <button class="btn prov green" type="submit"><span class="m-in">Sign in</span><span class="m-up">Create account</span></button>
</form>
<p class="err" id="err" role="alert"></p>
</div>
</div>
${o.next?.startsWith("/login/device") ? "" : optional(o.source)}
<script type="application/json" id="cfg">${embed(cfg)}</script>`;
  return authPage(nonce, mode === "in" ? "Sign in | GenClass" : "Create an account | GenClass", inner, ENTRY_JS);
}

/** The entry page's script: switch Sign in and Create account in place; the password form and the passkey for each. */
const ENTRY_JS = `
(function(){
  var cfg = JSON.parse(document.getElementById("cfg").textContent);
  gcDropQuery(["next", "src", "utm_source", "from"]);
  // a sign-up sends on where the visitor came from: what the server read for this page (its address's ?src= and
  // ?from=, or the linking site), else what this tab keeps from an earlier page (window.gcCame, src/source.ts SOURCE_JS)
  var tab = window.gcCame || {};
  var came = { src: cfg.src || tab.t || null, from: cfg.from || tab.h || null };
  var box = document.getElementById("entry"), err = document.getElementById("err"), f = document.getElementById("pwf"), pk = document.getElementById("pk"), pw = document.getElementById("password");
  if (!box || !f) return;
  function mode(){ return box.getAttribute("data-mode"); }
  function setMode(m, swap){
    box.setAttribute("data-mode", m); err.textContent = "";
    pw.setAttribute("autocomplete", m === "in" ? "current-password" : "new-password");
    pw.placeholder = m === "up" ? "At least 10 characters" : "";
    [].slice.call(box.querySelectorAll("[role=tab]")).forEach(function(t){ t.setAttribute("aria-selected", String(t.getAttribute("data-m") === m)); });
    document.title = (m === "in" ? "Sign in" : "Create an account") + " | GenClass";
    if (swap) try { history.replaceState(null, "", (m === "in" ? "/login" : "/signup") + location.search); } catch (e) {}
  }
  box.querySelector("[role=tablist]").addEventListener("click", function(e){
    var t = e.target && e.target.closest ? e.target.closest("[role=tab]") : null; if (!t) return;
    e.preventDefault(); setMode(t.getAttribute("data-m"), true);
  });
  function busy(b, on){ b.disabled = on; b.classList.toggle("busy", on); }
  f.addEventListener("submit", function(ev){
    ev.preventDefault(); err.textContent = "";
    var up = mode() === "up", email = f.querySelector("[name=email]").value.trim(), p = pw.value, b = f.querySelector("button[type=submit]");
    if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s.]+$/.test(email)) { err.textContent = "Enter a valid email address."; return; }
    if (!p) { err.textContent = "Enter a password."; return; }
    if (up && Array.from(p.normalize ? p.normalize("NFC") : p).length < 10) { err.textContent = "Use at least 10 characters."; return; }
    busy(b, true);
    var body = { email: email, password: p, next: cfg.next || null };
    if (up) { body.src = came.src; body.from = came.from; }
    gcPost(up ? "/api/auth/password/signup" : "/api/auth/password/login", body)
      .then(function(j){ location.href = j.next || "/account"; }, function(e){ err.textContent = gcWhy(e); busy(b, false); });
  });
  if (!gcPasskeys()) { pk.disabled = true; pk.title = "This browser does not support passkeys."; }
  pk.addEventListener("click", function(){
    err.textContent = ""; busy(pk, true);
    (mode() === "up" ? gcRegister({ next: cfg.next || null, src: came.src, from: came.from }) : gcLogin())
      .then(function(j){ location.href = cfg.next || (j && j.next) || "/account"; }, function(e){ err.textContent = gcWhy(e); busy(pk, false); });
  });
})();`;

export function loginPage(nonce: string, o: AuthPageOptions): string {
  return entryPage(nonce, o, "in");
}

export function signupPage(nonce: string, o: AuthPageOptions): string {
  return entryPage(nonce, o, "up");
}

/**
 * /login/forgot: no email reset exists yet (auth.ts resetSender), so the page says whom to write to. `source`: where
 * the visitor came from (the sign-in page's Forgot? link carries it here), which Back to sign in carries back.
 */
export function forgotPage(nonce: string, o: { contact: string; source?: SignupSource | null }): string {
  const mail = `mailto:${o.contact}?subject=${encodeURIComponent("GenClass password")}`;
  const inner = `
<h1>Forgot your password?</h1>
<p class="lead">GenClass cannot email you a reset link yet. Write to <a href="${esc(mail)}">${esc(o.contact)}</a> from the address you sign in with, and we will reset it once we have checked that the account is yours.</p>
<p class="lead">If your account also signs in with Google, GitHub or a passkey, use that now, then choose a new password on your account page under Security.</p>
<div class="acts"><a class="btn green" href="${esc(mail)}">Email ${esc(o.contact)}</a><a class="btn ghost" href="/login${q(null, o.source)}">Back to sign in</a></div>`;
  return authPage(nonce, "Forgot your password | GenClass", inner, "");
}

// --------------------------------------------------------------------------------------------- email collision

export function pendingPage(nonce: string, o: { email: string; provider: "google" | "github" }): string {
  const name = o.provider === "google" ? "Google" : "GitHub";
  const inner = `
<h1>This email already has a GenClass account</h1>
<p class="lead">${name} signed you in as <b>${esc(o.email)}</b>. A GenClass account with that address already exists. We never join accounts because their emails match: an email typed at sign-up is not verified, so anyone could have typed it.</p>
<div class="step">
  <h2>If that account is yours</h2>
  <p>Sign in to it the way you made it (its password or its passkey), then choose Link ${name} on your account page. After that, Continue with ${name} opens that account.</p>
  <a class="btn green" href="/login?next=%2Faccount">Sign in to that account</a>
</div>
<div class="step">
  <h2>If it is not yours</h2>
  <p>Create a separate account for this ${name} sign-in. The other account is not touched.</p>
  <button class="btn ghost" id="create" type="button"><span>Create a separate account</span></button>
  <p class="err" id="err" role="alert"></p>
</div>`;
  const script = `
(function(){
  var b = document.getElementById("create"), err = document.getElementById("err");
  b.addEventListener("click", function(){
    err.textContent = ""; gcBusy(b, true, "Creating...");
    gcPost("/api/auth/pending", {}).then(function(j){ location.href = j.next || "/account?welcome=1"; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
})();`;
  return authPage(nonce, "New account | GenClass", inner, script);
}

// --------------------------------------------------------------------------------------------- the passkey step

/** /login/passkey: a password, Google or GitHub vouched for an account that has a passkey; no session until it answers. */
export function passkeyStepPage(nonce: string, o: { via: string | null; who: string | null; recovery: string }): string {
  const who = o.who ? ` as <b>${esc(o.who)}</b>` : "";
  const lead =
    o.via === "password"
      ? `Your password signed you in${who}.`
      : `${o.via === "github" ? "GitHub" : o.via === "google" ? "Google" : "Google or GitHub"} signed you in${who}.`;
  const inner = `
<div class="eb">Extra security</div>
<h1>Use your passkey</h1>
<p class="lead">${lead} This account also asks for one of its passkeys.</p>
<div class="ways">
<button class="btn prov green" id="pk" type="button">${KEY_ICON}<span>Use your passkey</span></button>
<p class="err" id="err" role="alert"></p>
</div>
<p class="opt">Lost your passkeys? Email <a href="mailto:${esc(o.recovery)}?subject=GenClass%20passkeys">${esc(o.recovery)}</a>.</p>
<p class="swap"><a href="/login">Cancel</a></p>`;
  const script = `
(function(){
  var b = document.getElementById("pk"), err = document.getElementById("err");
  if (!gcPasskeys()) { b.disabled = true; err.textContent = "This browser does not support passkeys. Open this page where your passkey is."; return; }
  b.addEventListener("click", function(){
    err.textContent = ""; gcBusy(b, true, "Waiting for your passkey...");
    gcStep().then(function(j){ location.href = j.next || "/account"; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
})();`;
  return authPage(nonce, "Use your passkey | GenClass", inner, script);
}

// --------------------------------------------------------------------------------------------- messages

/** A short page: a title, one plain sentence, links. `detail` is a small mono line for whoever needs the exact reason. */
export function messagePage(nonce: string, o: { title: string; text: string; links: [string, string][]; detail?: string }): string {
  const links = o.links.map(([label, href], i) => `<a class="btn ${i ? "ghost" : "green"}" href="${esc(href)}">${esc(label)}</a>`).join(" ");
  const detail = o.detail ? `<p class="detail">${esc(o.detail)}</p>` : "";
  return authPage(nonce, `${o.title} | GenClass`, `<h1>${esc(o.title)}</h1><p class="lead">${esc(o.text)}</p>${links ? `<div class="acts">${links}</div>` : ""}${detail}`, "");
}

/**
 * /account/join/<code>, a team invite link (src/team-routes.ts). `ask`: the signed-in visitor is asked to join the
 * team of `owner` as `me`; `own`: the link is the visitor's own team's; `gone`: unknown, used, revoked or expired.
 */
export function joinPage(nonce: string, o: { state: "gone" } | { state: "own" } | { state: "ask"; code: string; owner: string; me: string; next?: string }): string {
  if (o.state === "gone") {
    return messagePage(nonce, { title: "This invite link does not work", text: "It was used, revoked, or is older than 7 days. Ask the person who sent it for a new one.", links: [["Your apps", "/account"]] });
  }
  if (o.state === "own") {
    return messagePage(nonce, { title: "This is your own team's invite link", text: "Send it to the person you want to add. It works once, for 7 days.", links: [["Plan and billing", "/account/billing#team"]] });
  }
  const inner = `
<h1>Join the team of ${esc(o.owner)}</h1>
<p class="lead">You are signed in as <b>${esc(o.me)}</b>. Joining lets you open the dashboards of that team's apps. Your own apps, plan and billing stay as they are, and you can leave from your account page.</p>
<div class="acts"><button class="btn green" id="join" type="button"><span>Join the team</span></button> <a class="btn ghost" href="/account">Not now</a></div>
<p class="err" id="err" role="alert"></p>
<script type="application/json" id="cfg">${JSON.stringify({ code: o.code, next: o.next }).replace(/</g, "\\u003c")}</script>`;
  const script = `
(function(){
  var b = document.getElementById("join"), err = document.getElementById("err"), cfg = JSON.parse(document.getElementById("cfg").textContent);
  b.addEventListener("click", function(){
    err.textContent = ""; gcBusy(b, true, "Joining...");
    gcPost("/api/team/join", { code: cfg.code }).then(function(j){ location.href = cfg.next || j.next || "/account"; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
})();`;
  return authPage(nonce, "Join a team | GenClass", inner, script);
}

/**
 * /account/move/<code> opened by another account than the one the request names: who is signed in, the address it went
 * to (masked), and one button that signs out and comes back to the link for the sign-in.
 */
export function moveOtherAccountPage(nonce: string, o: { code: string; me: string; to: string }): string {
  const back = `/account/move/${o.code}`;
  const inner = `
<h1>This request is for another GenClass account</h1>
<p class="lead">You are signed in as <b>${esc(o.me)}</b>, but the email went to <b>${esc(o.to)}</b>. Sign in as that account to accept or decline.</p>
<form method="post" action="/logout?next=${encodeURIComponent(back)}" class="acts"><button class="btn green" type="submit"><span>Sign out and switch accounts</span></button> <a class="btn ghost" href="/account">Your apps</a></form>`;
  return authPage(nonce, "This request is for another account | GenClass", inner, "");
}

/**
 * /account/move/<code>, the link a move request emails (src/move.ts): the signed-in account the request names is asked
 * to take `project` from `from`. `lockedAt`: the projects its plan covers when this one would be past them (locked
 * until an upgrade or a removal), else null.
 */
export function movePage(nonce: string, o: { code: string; project: string; from: string; me: string; lockedAt: number | null }): string {
  const lock =
    o.lockedAt === null
      ? ""
      : `<p class="notice n-bad">Your plan covers ${o.lockedAt} project${o.lockedAt === 1 ? "" : "s"}, and you have that many already. ${esc(o.project)} would be locked until you upgrade or remove a project.</p>`;
  const inner = `
<h1>Move ${esc(o.project)} into your account?</h1>
<p class="lead"><b>${esc(o.from)}</b> wants to give you the project <b>${esc(o.project)}</b>. You are signed in as <b>${esc(o.me)}</b>.</p>
<ul class="lead">
<li>Its key, dashboards, data and settings come with it, so nothing changes on the site.</li>
<li>Its old private dashboard link stops working, and its alert integrations and a linked GitHub repository are removed: set up your own after.</li>
<li>It leaves ${esc(o.from)}'s account.</li>
</ul>
${lock}
<div class="acts"><button class="btn green" id="accept" type="button"><span>Accept the project</span></button> <button class="btn ghost" id="decline" type="button"><span>Decline</span></button></div>
<p class="err" id="err" role="alert"></p>
<script type="application/json" id="cfg">${JSON.stringify({ code: o.code }).replace(/</g, "\\u003c")}</script>`;
  const script = `
(function(){
  var ok = document.getElementById("accept"), no = document.getElementById("decline"), err = document.getElementById("err"), cfg = JSON.parse(document.getElementById("cfg").textContent);
  function go(b, what, busy){
    err.textContent = ""; gcBusy(b, true, busy); (b === ok ? no : ok).disabled = true;
    gcPost("/api/account/moves/" + what, { code: cfg.code }).then(function(j){ location.href = j.next || "/account"; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); (b === ok ? no : ok).disabled = false; });
  }
  ok.addEventListener("click", function(){ go(ok, "accept", "Moving..."); });
  no.addEventListener("click", function(){ go(no, "decline", "Declining..."); });
})();`;
  return authPage(nonce, "Accept a project | GenClass", inner, script);
}

/**
 * /account/appsumo, where an AppSumo buyer redeems a code (src/appsumo.ts): signed in as `me`, the code from ?code=
 * filled in, and what the account holds already (`codes`, `plan`). `ready`: the codes secret is set on this server.
 */
export function appsumoPage(nonce: string, o: { me: string; code: string; codes: number; plan: string | null; ready: boolean; max: number }): string {
  if (!o.ready) {
    return messagePage(nonce, { title: "AppSumo codes are not set up yet", text: "Write to mehar@genclass.dev with your code and we will add your plan by hand.", links: [["Your apps", "/account"]] });
  }
  const full = o.codes >= o.max;
  const have = o.codes
    ? `<p class="lead">Your AppSumo code is on this account: you have <b>${esc(o.plan ?? "")}</b> for life. There is no subscription, so nothing is ever billed.</p>`
    : `<p class="lead">Signed in as <b>${esc(o.me)}</b>. Paste the code from your AppSumo purchase: it gives you ${esc(planById("team").name)} for life, with nothing ever billed.</p>`;
  const form = full
    ? `<div class="acts"><a class="btn green" href="/account/get-started">Set up your app</a> <a class="btn ghost" href="/account">Your apps</a></div>`
    : `<form id="f" novalidate><label for="code">Your AppSumo code</label><input id="code" name="code" autocomplete="off" spellcheck="false" placeholder="GC-XXXXXXXXXXXX-XXXXXXXX" value="${esc(o.code)}" required><div class="acts"><button class="btn green" id="go" type="submit"><span>Redeem</span></button> <a class="btn ghost" href="/account">Not now</a></div></form>`;
  const inner = `
<h1>Redeem your AppSumo code</h1>
${have}
${form}
<p class="err" id="err" role="alert"></p>
<p class="notice n-ok" id="ok" role="status" hidden></p>`;
  const script = full
    ? ""
    : `
(function(){
  var f = document.getElementById("f"), b = document.getElementById("go"), err = document.getElementById("err"), ok = document.getElementById("ok"), input = document.getElementById("code");
  f.addEventListener("submit", function(e){
    e.preventDefault(); err.textContent = ""; ok.hidden = true; gcBusy(b, true, "Redeeming...");
    gcPost("/api/account/appsumo", { code: input.value }).then(function(j){
      ok.textContent = (j.already ? "This code is on your account already. " : "Done. ") + "You have " + j.plan + " for life.";
      ok.hidden = false;
      setTimeout(function(){ location.href = j.next || "/account"; }, 1800);
    }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
})();`;
  return authPage(nonce, "Redeem your AppSumo code | GenClass", inner, script);
}

/** /account/event, where somebody at a hackathon redeems the event's code (src/event-codes.ts), filled in from ?code=. */
export function eventPage(nonce: string, o: { me: string; code: string }): string {
  const plan = planById("team");
  const inner = `
<h1>Redeem your event code</h1>
<p class="lead">Signed in as <b>${esc(o.me)}</b>. The code from your hackathon gives you ${esc(plan.name)}. No card, and nothing renews: when it ends you are on Free, and your apps stay.</p>
<form id="f" novalidate><label for="code">Your event code</label><input id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="YOURHACK-XXXXXX" value="${esc(o.code)}" required><div class="acts"><button class="btn green" id="go" type="submit"><span>Redeem</span></button> <a class="btn ghost" href="/account">Not now</a></div></form>
<p class="err" id="err" role="alert"></p>
<p class="notice n-ok" id="ok" role="status" hidden></p>`;
  const script = `
(function(){
  var f = document.getElementById("f"), b = document.getElementById("go"), err = document.getElementById("err"), ok = document.getElementById("ok"), input = document.getElementById("code");
  f.addEventListener("submit", function(e){
    e.preventDefault(); err.textContent = ""; ok.hidden = true; gcBusy(b, true, "Redeeming...");
    gcPost("/api/account/event", { code: input.value }).then(function(j){
      ok.textContent = (j.already ? "This code is on your account already. " : "Done. ") + "You have " + j.plan + " until " + new Date(j.ends).toLocaleDateString(undefined, { year: "numeric", month: "long", day: "numeric" }) + ".";
      ok.hidden = false;
      setTimeout(function(){ location.href = j.next || "/account"; }, 1800);
    }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
})();`;
  return authPage(nonce, "Redeem your event code | GenClass", inner, script);
}

export function appNotFoundPage(nonce: string): string {
  return messagePage(nonce, { title: "App not found", text: "This app does not exist, or it belongs to another account.", links: [["Your apps", "/account"]] });
}

// --------------------------------------------------------------------------------------------- /login/device

export interface DeviceView {
  signedIn: { email: string | null; githubLogin: string | null } | null;
  /** The normalised code from ?code=, or null when absent or malformed. */
  code: string | null;
  /** Whether ?code= was present at all (to tell "no code yet" from "bad code"). */
  typed: boolean;
  /**
   * The pending request for that code (looked up only for a signed-in visitor), or null when unknown, expired, used,
   * or when nobody is signed in. `client` is the CLI's own name, or null when the request did not give one we show.
   */
  request: { userCode: string; client: string | null; created: string; expires: string } | null;
  /** This page with its code, for sign-in links. */
  next: string;
  providers: { google: boolean; github: boolean };
}

/**
 * The command the person ran, for the page's sentences: `npx genclass` (the one way in, and what a page with no
 * request names), or the runtime CLI's own login when that is what asked for the code.
 */
const runOf = (client: string | null | undefined): string => (client?.startsWith("genclass-runtime ") ? `<code>npx ${RUNTIME_PKG} login</code>` : "<code>npx genclass</code>");

export function devicePage(nonce: string, v: DeviceView): string {
  const entry = `
<form id="cf" novalidate>
  <div><label for="code">Code from your terminal</label>
  <input id="code" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="BCDF-GHJK"></div>
  <button class="btn green" type="submit"><span>Continue</span></button>
</form>
<p class="err" id="err" role="alert"></p>`;
  let inner: string;
  if (!v.signedIn && v.code) {
    // Signed out: the same page for every well-formed code, live or not. Whether it is live shows after sign-in.
    inner = `
<div class="eb">Command line sign-in</div>
<h1>Sign in to continue</h1>
<div class="ucode" aria-label="Code">${esc(v.code)}</div>
<p class="lead">Check that your terminal shows this code, then sign in.${v.providers.github || v.providers.google ? ` New here? ${[v.providers.github ? "GitHub" : "", v.providers.google ? "Google" : ""].filter(Boolean).join(" or ")} makes your free account in one click.` : ""} This page then shows the request and asks you to approve or deny it.</p>
<div class="ways">
${signInWays({ ...v.providers, next: v.next })}
</div>
<p class="swap">New here? <a href="/signup${q(v.next)}">Create a free account</a> with an email. You come back to this page.</p>
<script type="application/json" id="dcfg">${embed({ next: v.next })}</script>`;
  } else if (!v.request) {
    const bad = v.typed && (!v.code || !!v.signedIn);
    inner = `
<div class="eb">Command line sign-in</div>
<h1>${bad ? (v.code ? "This code is not valid" : "This is not a sign-in code") : "Connect your terminal"}</h1>
<p class="lead">${
      bad
        ? `${v.code ? "It has expired, was already used, or was mistyped." : "Codes have 8 letters, like BCDF-GHJK."} Codes last 10 minutes. Run ${runOf(null)} again for a new one, or type the code below.`
        : `Run ${runOf(null)} in your project folder. It opens this page with its code; you can also type the code here.`
    }</p>
<div class="ways">${entry}</div>`;
  } else {
    const r = v.request;
    const s = v.signedIn!;
    const who = esc(s.email ?? (s.githubLogin ? `@${s.githubLogin} on GitHub` : "your account"));
    inner = `
<div class="eb">Command line sign-in</div>
<h1 id="dh">Approve this sign-in</h1>
<div class="ucode" aria-label="Code">${esc(r.userCode)}</div>
<dl class="req">
  <dt>Requested by</dt><dd>${r.client ? `${esc(r.client)} <span class="muted">(as the command line reported itself)</span>` : 'Unknown client <span class="muted">(it did not name itself as the GenClass command line)</span>'}</dd>
  <dt>Account</dt><dd>${who}</dd>
</dl>
<details class="scope-d" id="scope"><summary>What this terminal can do for 90 days</summary>
<ul class="scope" id="scopelist">
  <li>list and create apps, add an app from its private dashboard link, and write a project key into your project</li>
  <li>show your apps' dashboards, visitor analytics and stored events</li>
  <li>show your apps' recordings as text: what a visitor did on each page, where visitors click, how fast pages paint, and who is on the site now</li>
  <li>ask GenClass's model about an app (your question and the app's numbers go to the model)</li>
  <li>show and change where an app's alerts are sent, its funnels, and its private dashboard link</li>
  <li>show your plan and your team, and make a team invite link</li>
</ul>
<p class="lead" id="never">It cannot change how you sign in, pay for anything, remove people, or delete an app or your account. You can revoke it any time on your account page.</p>
</details>
<p class="caution" id="caution"><b>Approve only a sign-in you started.</b> If you did not run ${runOf(r.client)} yourself just now, or someone sent you this link or code, choose Deny.</p>
<div class="acts" id="acts"><button class="btn green" id="yes" type="button"><span>Approve</span></button><button class="btn ghost" id="no" type="button"><span>Deny</span></button></div>
<p class="err" id="err" role="alert"></p>
<p class="done hidden" id="done" role="status"></p>
<script type="application/json" id="cfg">${embed({ code: r.userCode, expires: r.expires })}</script>`;
  }
  const script = `${PASSKEY_LOGIN_JS}
(function(){
  var cf = document.getElementById("cf");
  if (cf) cf.addEventListener("submit", function(ev){
    ev.preventDefault();
    var s = document.getElementById("code").value.toUpperCase().replace(/[^A-Z]/g, "");
    if (s.length !== 8) { document.getElementById("err").textContent = "The code has 8 letters, like BCDF-GHJK."; return; }
    location.href = "/login/device?code=" + s.slice(0, 4) + "-" + s.slice(4);
  });
  // signed out: sign in here (a password goes on to this page, or to the passkey step and then here) and come back to
  // this page, which then shows the request
  var dcfg = document.getElementById("dcfg");
  if (dcfg) gcPassword(document.getElementById("pwf"), "/api/auth/password/login", JSON.parse(dcfg.textContent).next, 0);
  gcPasskeyButton(document.getElementById("pk"), document.getElementById("err"), function(){ location.reload(); });
  var yes = document.getElementById("yes"), no = document.getElementById("no");
  if (!yes) return;
  var cfg = JSON.parse(document.getElementById("cfg").textContent), err = document.getElementById("err"), done = document.getElementById("done");
  var h = document.getElementById("dh"), acts = document.getElementById("acts"), timer = null;
  function finish(title, text){
    if (timer) clearTimeout(timer);
    h.textContent = title; acts.classList.add("hidden"); err.textContent = "";
    ["caution", "scope", "scopelist", "never"].forEach(function(id){ var e = document.getElementById(id); if (e) e.classList.add("hidden"); });
    done.classList.remove("hidden"); done.textContent = text;
  }
  function gone(){ finish("This code is no longer valid", "It expired or was already used. Run the command again for a new code."); }
  var left = Date.parse(cfg.expires) - Date.now();
  if (left > 0 && left < 3600000) timer = setTimeout(gone, left);
  function answer(ok){
    err.textContent = ""; yes.disabled = true; no.disabled = true;
    gcPost("/api/device/approve", { user_code: cfg.code, approve: ok }).then(function(){
      if (ok) finish("Approved", "Your terminal is signed in. You can close this tab.");
      else finish("Denied", "The terminal stops waiting and signs nothing in.");
    }, function(e){
      if (e.status === 404) { gone(); return; }
      err.textContent = gcWhy(e); yes.disabled = false; no.disabled = false;
    });
  }
  yes.addEventListener("click", function(){ answer(true); });
  no.addEventListener("click", function(){ answer(false); });
})();`;
  if (v.signedIn) {
    return shell(nonce, "Command line sign-in | GenClass", `<style nonce="${nonce}">${ACCOUNT_CSS}</style><div class="auth">${inner}</div>`, CLIENT_JS + script, { nav: SIGNED_IN_NAV, account: true, mesh: true });
  }
  return authPage(nonce, "Command line sign-in | GenClass", inner, script);
}

// --------------------------------------------------------------------------------------------- /account

export interface SessionRow {
  id: string;
  label: string;
  created: string;
  expires: string;
  lastUsed: string | null;
  /** the session this page was requested with */
  current: boolean;
}

/** What the pages say about the account's address: see AccountView.mail. */
export interface MailView {
  state: "ok" | "unconfirmed" | "stopped" | "blocked";
  asked: string | null;
  off: boolean;
}

export interface AccountView {
  account: { id: string; email: string | null; emailVerified: boolean; google: boolean; githubLogin: string | null; created: string };
  /** `team`: for an app of a team this account is a member of, that team's owner (its email or @login); the app is read-only here. */
  projects: { id: string; name: string; token: string; dashboard_url: string; created: string; last_event: string | null; first_event: string | null; privateLink: boolean; team?: string | null }[];
  passkeys: { id: string; created: string; lastUsed: string | null; transports: string[] }[];
  /** Browser sessions, then terminal (CLI) sessions, newest first. */
  web: SessionRow[];
  cli: SessionRow[];
  /** The account's password: the email it signs in with and when it was set, changed and last used; null when none. */
  password?: { email: string; created: string; updated: string; lastUsed: string | null } | null;
  providers: { google: boolean; github: boolean };
  notice?: { kind: "ok" | "bad"; text: string };
  /** Dashboards: open (every plan today), or locked, with the plans to see (a plan file without the dashboard). */
  dashboards?: "open" | "plans";
  /** From the query: the locked dashboard's sign-in (?claim=1), and Save it to a free account on /start/<secret> (?save=1). */
  pick?: { claim: boolean; save?: boolean };
  /** Where to write when every passkey is lost. */
  recovery?: string;
  /** The plan's name (the organization's badge in the header); default Free. */
  plan?: string;
  /** This server runs the GitHub App (src/github/config.ts): the projects view links to /account/github. */
  githubApp?: boolean;
  /**
   * Whether GenClass may email the account's address (src/report-confirm.ts), when it was last asked to confirm it, and
   * whether the account turned its reports off; null or left out: nothing to say.
   */
  mail?: MailView | null;
  /** No app yet: the page goes on to /account/get-started unless the address names a part of it (#settings). */
  getStarted?: boolean;
  /**
   * A new account on Free that can buy (no app yet): its first screen is the paid plan's trial, with a tiny Skip on to
   * its first app (the owner's call, 2026-11-13: "our entire goal is for them to put their credit cards in").
   */
  trial?: { plan: string; price: string; days: number | null; features: string[]; start: string } | null;
}

const TRANSPORT_WORDS: Record<string, string> = {
  internal: "this device",
  hybrid: "a phone",
  usb: "a USB key",
  nfc: "an NFC key",
  ble: "a Bluetooth key",
  "smart-card": "a smart card",
};

/**
 * The organization pages' CSS in the Studio frame (/account, /account/new, /account/billing): the project cards and
 * their toolbar, the new-project form, and the account forms and tables (the sign-in pages keep ACCOUNT_CSS).
 */
export const ORG_CSS = `
.ptool{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin-bottom:16px}
.psearch{position:relative;flex:0 1 300px;min-width:180px}
.psearch .ic{position:absolute;left:10px;top:50%;transform:translateY(-50%);color:var(--ink3);pointer-events:none}
.psearch input{min-height:32px;padding-left:32px;font-size:13px}
.pgrid{list-style:none;display:grid;grid-template-columns:repeat(auto-fill,minmax(min(320px,100%),1fr));gap:16px}
.pcard{position:relative;display:flex;flex-direction:column;gap:14px;min-height:176px;padding:20px 20px 16px;background:var(--panel);border:1px solid var(--rule);border-radius:10px;transition:border-color .15s,background .15s;min-width:0}
.pcard:hover{border-color:var(--rule3);background:var(--card-h)}
.pcard h2{font-size:14px;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-right:16px}
.pcard h2 a{text-decoration:none;color:inherit}
.pcard h2 a::after{content:"";position:absolute;inset:0;border-radius:10px}
.pcard .pk{font:12px var(--mono);color:var(--ink3);margin-top:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pcard .meta{display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:12.5px;color:var(--ink3);margin-top:auto}
.pcard .acts{position:relative;z-index:1;display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;color:var(--ink3)}
.pcard .acts>span{min-width:0;overflow-wrap:anywhere}
.pnew{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:176px;border:1px dashed var(--rule2);border-radius:10px;color:var(--ink3);text-decoration:none;font-size:13px}
.pnew:hover{border-color:var(--rule3);color:var(--ink);background:var(--s75)}
.empty-p{grid-column:1/-1;display:flex;flex-direction:column;align-items:center;gap:12px;padding:56px 16px;border:1px dashed var(--rule2);border-radius:10px;text-align:center}
.empty-p h2{font-size:16px}
.empty-p p{font-size:13px;color:var(--ink3);max-width:52ch}
.empty-p.trial{border-style:solid;border-color:var(--accent);gap:10px;padding:32px 20px 24px}
.empty-p.trial h2{font-size:22px;letter-spacing:-.01em}
.empty-p.trial .tp{font-size:14px;color:var(--ink);font-weight:600}
.empty-p.trial ul{list-style:none;padding:0;margin:2px 0 0;display:grid;gap:5px;text-align:left;font-size:13px}
.empty-p.trial li{display:flex;gap:8px}
.empty-p.trial li::before{content:"\\2713";color:var(--accent);margin-right:0}
.empty-p.trial .pmore{font-size:12.5px;color:var(--ink3);margin-bottom:4px}
.empty-p.trial .pmore ul{margin-top:5px}
.pmore summary{cursor:pointer;list-style:none;color:var(--ink3);text-decoration:underline;text-underline-offset:2px;padding:4px 0;margin:-4px 0}
.pmore summary::-webkit-details-marker{display:none}
.pmore[open] summary{display:none}
.empty-p.trial .btn{padding:11px 22px;font-size:14.5px}
.empty-p.trial .skipit{font-size:11px;margin-top:6px}
.empty-p.trial .skipit a{color:var(--ink3);display:inline-block;padding:6px 12px;margin:-6px -12px}
.acct-form{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-top:16px;max-width:720px}
.acct-form .f{flex:1 1 260px;min-width:0}
.acct-form label{display:block;font-size:13px;color:var(--ink2);margin-bottom:6px}
.err{font-size:13px;color:var(--warn);margin-top:8px}
.err:empty{display:none}
.notice{margin:0 0 20px;padding:10px 14px;border:1px solid var(--rule);border-radius:10px;background:var(--s75);font-size:13.5px;color:var(--ink2)}
.notice b{font-weight:500;color:var(--ink)}
.notice.n-ok{border-color:var(--accent-b);background:var(--accent-t)}.notice.n-ok b{color:var(--accent)}
.notice.n-bad{border-color:var(--warn-b);background:var(--warn-t)}.notice.n-bad b{color:var(--warn)}
.blk p.intro,p.intro{font-size:13px;color:var(--ink3);margin-top:12px;max-width:80ch;line-height:1.55}
p.intro a{color:var(--ink2)}
.blk-h .sub{display:block;margin-top:2px}
table.dt td.name{white-space:normal;max-width:28ch;overflow-wrap:anywhere}
table.dt td.pkey{font:12.5px var(--mono)}
table.dt td.act{text-align:right}
table.dt td a{color:var(--ink)}
table.dt td .tag{display:inline-flex;align-items:center;height:18px;padding:0 7px;border-radius:999px;font:500 10px/1 var(--mono);text-transform:uppercase;letter-spacing:.05em;margin-left:8px;color:var(--accent);background:var(--accent-t);border:1px solid var(--accent-b)}
table.dt td form{display:inline}
.who{font-size:13px;color:var(--ink3);margin-top:4px;overflow-wrap:anywhere}
.sect{margin-top:28px}
.sect>h2{font-size:14px;margin-bottom:4px}
/* the new-project form: Studio's horizontal form rows, a label on the left, the field on the right */
.newp{max-width:760px;margin:0 auto}
.newp .pnl-h{display:block;padding:20px 24px}
.newp .pnl-h h1{font-size:18px}
.frow{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:8px 24px;padding:20px 24px;border-bottom:1px solid var(--rule)}
.frow>label,.frow>.l{font-size:14px;color:var(--ink2);padding-top:7px}
.newp .pnl-f{justify-content:space-between}
.newp .pnl-f .row{margin-left:auto}
.newp .pnl-f .err{margin:0}
.frow .hint{margin-top:8px}
@media (max-width:640px){.frow{grid-template-columns:1fr}.frow>label,.frow>.l{padding-top:0}}
@media (max-width:600px){
  table.dt.rows thead{display:none}
  table.dt.rows tr{display:block;padding:12px 0;border-bottom:1px solid var(--rule)}
  table.dt.rows td{display:block;border:0;padding:3px 20px;white-space:normal;overflow-wrap:anywhere;max-width:none}
  table.dt.rows td:first-child{font-weight:500}
  table.dt.rows td:empty{display:none}
  table.dt.rows td[data-l]::before{content:attr(data-l) " ";font-size:12px;color:var(--ink3)}
  table.dt.rows td.act{text-align:left;padding-top:8px}
  table.dt.rows td.act a:not(.btn){display:inline-flex;align-items:center;min-height:32px}
}
@media (max-width:560px){.ptool .psearch{flex:1 1 100%}.pcard{min-height:0}.pcard h2{white-space:normal;overflow-wrap:anywhere;padding-right:0}.pnew{min-height:56px;flex-direction:row}}
@media (max-width:767px){.pcard .bdg,table.dt td .tag{font-size:12px}}
`;

/** The organization's rail (Studio's: Projects, Billing, and its settings at the foot). */
export function orgRail(current: "projects" | "billing" | "settings"): { rail: RailItem[][]; railEnd: RailItem[] } {
  return {
    rail: [[{ href: "/account/billing", label: "Plans and billing", icon: "receipt", current: current === "billing" }]],
    railEnd: [{ href: "/account#settings", label: "Account settings", icon: "settings", current: current === "settings" }],
  };
}

/** The Account settings product menu (security, sessions, the account's deletion), each a part of /account#settings. */
const SETTINGS_MENU: ProductMenu = {
  title: "Account settings",
  view: "settings",
  groups: [
    { label: "Account", items: [{ href: "#account-id", label: "Account ID", icon: "user" }] },
    { label: "Security", items: [{ href: "#security", label: "Ways in", icon: "shield" }, { href: "#password", label: "Password", icon: "key" }, { href: "#passkeys", label: "Passkeys", icon: "key" }] },
    { label: "Access", items: [{ href: "#sessions", label: "Sessions", icon: "monitor" }, { href: "#cli", label: "Terminals", icon: "terminal" }] },
    { label: "Notifications", items: [{ href: "/account/report", label: "Email reports", icon: "message" }] },
    { label: "Danger zone", items: [{ href: "#delete", label: "Delete account", icon: "x" }] },
  ],
};

/** Who the signed-in person is, in one line: their email (and whether Google verified it), else their GitHub login. */
function whoOf(a: AccountView["account"]): string {
  return a.email ? `${esc(a.email)}${a.emailVerified ? " (verified by Google)" : ""}` : a.githubLogin ? `@${esc(a.githubLogin)} on GitHub` : "No email";
}
/** Why nothing goes to an address whose mailbox stopped the emails, and what to do: the notice and the settings' row. */
function mailStopped(a: AccountView["account"], state: "stopped" | "blocked", contact: string): string {
  const email = `<b>${esc(a.email!)}</b>`;
  return state === "stopped"
    ? `The emails to ${email} were stopped from a link in one of them. They start again only when that address is confirmed again.`
    : `Somebody with the mailbox of ${email} told us that an account with this address was not theirs, so GenClass never writes to it. If that was a mistake, write to ${contact} from that address.`;
}
/**
 * The account page's line on where its emails go: this is the notice over everything, while no report or alert can reach
 * the account for a reason its own settings do not show; the other is Account settings' own row, for every state. Both
 * say what to do.
 */
function mailTop(a: AccountView["account"], m: MailView | null | undefined, contact: string): string {
  if (!m || !a.email || m.state === "ok") return "";
  if (m.state !== "unconfirmed") {
    return `<p class="notice" id="mailtop"><b>You get no reports or alerts.</b> ${mailStopped(a, m.state, contact)}${m.state === "stopped" ? ` <button class="btn sm ghost" type="button" data-askmail><span>Send the link</span></button> <span class="askmail" role="status"></span>` : ""}</p>
`;
  }
  if (m.off) return "";
  return `<p class="notice" id="mailtop"><b>Confirm your email address.</b> ${m.asked ? `We sent a link to ${esc(a.email)}. Until you open it and press Confirm, GenClass sends you no reports or alerts.` : `Until ${esc(a.email)} is confirmed, GenClass sends you no reports or alerts.`} <button class="btn sm ghost" type="button" data-askmail><span>${m.asked ? "Send it again" : "Send the link"}</span></button> <span class="askmail" role="status"></span></p>
`;
}
/** After "you get an email" about a project somebody sends here: why this account gets none (src/report-confirm.ts mayNotify). */
function mailMove(a: AccountView["account"], m: MailView | null | undefined): string {
  if (!m || m.state === "ok" || (m.state === "stopped" && a.emailVerified)) return "";
  return m.state === "blocked" ? " GenClass does not write to your address now (see Email below), so nobody can send you one." : " Confirm your email address first: until then nobody can send you one.";
}
function mailRow(a: AccountView["account"], m: MailView | null | undefined, contact: string): string {
  if (!m || !a.email) return "";
  const email = `<b>${esc(a.email)}</b>`;
  const words: Record<MailView["state"], string> = {
    ok: m.off ? `Reports and alerts to ${email} are turned off.` : `Reports and alerts go to ${email}.`,
    unconfirmed: `${email} is not confirmed, so GenClass sends no reports or alerts to it. ${m.asked ? "Open the email we sent there and press Confirm this address." : "Send it the link, then open that email and press Confirm this address."}`,
    stopped: mailStopped(a, "stopped", contact),
    blocked: mailStopped(a, "blocked", contact),
  };
  const ask = m.state === "unconfirmed" || m.state === "stopped" ? `<button class="btn ghost" type="button" data-askmail><span>${m.state === "unconfirmed" && m.asked ? "Send it again" : "Send the link"}</span></button> ` : "";
  return `<section class="blk" id="email">
  <div class="blk-h"><h2>Email</h2></div>
  <p class="intro">${words[m.state]}</p>
  <div class="acct-form">${ask}<a class="btn ghost" href="/account/report">Email reports</a></div>
  <p class="intro askmail" role="status"></p>
</section>
`;
}
const labelOf = (a: AccountView["account"]): string => a.email ?? (a.githubLogin ? `@${a.githubLogin}` : "Your account");

export function accountPage(nonce: string, v: AccountView): string {
  const a = v.account;
  const who = whoOf(a);
  // Studio's organization home: a search box, New project, a grid of project cards (each opens its project; the key
  // can be copied and a private link turned off from the card)
  const cards = v.projects
    .map((p) => {
      const live = !!p.last_event;
      return `<li class="pcard" data-name="${esc(p.name.toLowerCase())}">
  <div><h2><a href="/account/apps/${esc(p.id)}">${esc(p.name)}</a></h2><p class="pk" data-genclass-mask data-dev>${esc(p.token)}</p></div>
  <div class="meta"><span class="bdg ${live ? "brand" : "warning"}"><i></i>${live ? "Live" : "Waiting"}</span>${live ? `<span>Last event ${time(p.last_event, "ago")}</span>` : ""}</div>
  <div class="acts"><span data-genclass-block data-dev><button class="btn sm ghost" type="button" data-copy="${esc(p.token)}" aria-label="Copy the project API key of ${esc(p.name)}">Copy key</button></span>${
    p.team
      ? `<span>Team of ${esc(p.team)}</span>`
      : p.privateLink
        ? `<span>Private link on</span><button class="btn sm ghost" type="button" data-linkoff="${esc(p.id)}" aria-label="Turn off the private dashboard link of ${esc(p.name)}">Turn off</button>`
        : ""
  }</div>
</li>`;
    })
    .join("\n");
  const grid = v.projects.length
    ? `<ul class="pgrid" id="pgrid">${cards}
<li><a class="pnew" href="/account/new">${icon("plus", 18)}New app</a></li></ul>
<p class="quiet hidden" id="pnone">No app matches your search.</p>`
    : v.trial
      ? `<div class="pgrid"><div class="empty-p trial" id="trial"><h2>${v.trial.days ? `Start your ${v.trial.days}-day free trial` : `Start ${esc(v.trial.plan)}`}</h2>
  <p class="tp">${esc(v.trial.plan)}, ${esc(v.trial.price)}</p>
  ${pitchList(v.trial.features)}
  <a class="btn" href="${esc(v.trial.start)}" id="starttrial"><span>${v.trial.days ? `Start your ${v.trial.days}-day free trial` : `Start ${esc(v.trial.plan)}`}</span></a>
  ${v.trial.days ? `<p>${v.trial.days} days free, then ${esc(v.trial.price)}. Cancel before the trial ends and you pay nothing.</p>` : ""}
  <p class="skipit"><a href="/account/new" id="skiptrial">Skip</a></p></div></div>`
      : `<div class="pgrid"><div class="empty-p"><h2>Create your first app</h2><p>Set it up and watch GenClass work. Free has every feature.</p><div class="row"><a class="btn" href="/account/new">${icon("plus", 14)}<span>Create your app</span></a><a class="btn ghost" href="/account/get-started">Get started</a></div></div></div>`;
  // with the GitHub App set up on this server, its page sits next to New project (src/github/pages.ts)
  const newBtn = `<a class="btn sm" href="/account/new" id="newproj">${icon("plus", 14)}<span>New app</span></a>`;
  const newProject = v.githubApp ? `<div class="row"><a class="btn sm ghost" href="/account/github" id="ghapp">${icon("bot", 14)}<span>GitHub</span></a>${newBtn}</div>` : newBtn;

  const keyRows = v.passkeys
    .map((k, i) => {
      const where = k.transports.map((t) => TRANSPORT_WORDS[t]).filter(Boolean);
      return `<tr><td>Passkey ${i + 1}</td><td>${where.length ? `on ${esc(where.join(", "))}` : '<span class="muted">-</span>'}</td><td data-l="Added">${time(k.created)}</td><td data-l="Last used">${time(k.lastUsed, "ago")}</td><td class="act"><button class="btn sm ghost" type="button" data-rmkey="${esc(k.id)}" aria-label="Remove passkey ${i + 1}">Remove</button></td></tr>`;
    })
    .join("\n");
  const google = v.providers.google || a.google
    ? `<tr><td>Google</td><td>${a.google ? "Linked" : '<span class="muted">Not linked</span>'}</td><td></td><td></td><td class="act">${a.google ? "" : '<a class="btn sm ghost" href="/auth/google?link=1">Link Google</a>'}</td></tr>`
    : "";
  const recovery = esc(v.recovery ?? "mehar@genclass.dev");
  const required = v.passkeys.length > 0;
  const passkeyRule = required ? "<b>Passkey at sign-in: on.</b>" : "<b>Passkey at sign-in: off.</b> Adding one turns it on.";
  const planBlock =
    (v.dashboards ?? "open") === "open"
      ? ""
      : `<section class="blk" id="plan">
  <div class="blk-h"><h2>Your plan has no dashboard</h2></div>
  <div class="acct-form"><a class="btn green" href="/account/billing">See plans</a></div>
</section>`;
  // the password: the email it signs in with; below the table, Change password (or Add a password)
  const pw = v.password ?? null;
  const pwRow = `<tr><td>Password</td><td>${pw ? `Signs in as ${esc(pw.email)}` : '<span class="muted">Not set</span>'}</td><td data-l="Set">${pw ? time(pw.updated) : ""}</td><td data-l="Last used">${pw ? time(pw.lastUsed, "ago") : ""}</td><td class="act"></td></tr>`;
  const pwForm = pw
    ? `<form class="acct-form" id="pwform" novalidate>
    <input type="email" name="username" autocomplete="username" value="${esc(pw.email)}" hidden>
    <div class="f"><label for="pwcur">Current password</label><input id="pwcur" type="password" autocomplete="current-password" maxlength="256"></div>
    <div class="f"><label for="pwnew">New password</label><input id="pwnew" type="password" autocomplete="new-password" minlength="10" maxlength="256"></div>
    <button class="btn ghost" type="submit" id="pwgo"><span>Change password</span></button>
  </form>
  <p class="err" id="pwerr" role="alert"></p>
  <p class="intro">At least 10 characters.${required ? " Forgot it? Leave Current empty to use a passkey." : ' <a href="/login/forgot">Forgot it?</a>'}</p>`
    : `<form class="acct-form" id="pwform" novalidate>
    <div class="f"><label for="pwemail">Email to sign in with</label><input id="pwemail" type="email" autocomplete="username" maxlength="254" value="${esc(a.email ?? "")}" placeholder="you@example.com"></div>
    <div class="f"><label for="pwnew">Password</label><input id="pwnew" type="password" autocomplete="new-password" minlength="10" maxlength="256"></div>
    <button class="btn ghost" type="submit" id="pwgo"><span>Add a password</span></button>
  </form>
  <p class="err" id="pwerr" role="alert"></p>
  <p class="intro">At least 10 characters.</p>`;
  const github = v.providers.github || a.githubLogin
    ? `<tr><td>GitHub</td><td>${a.githubLogin ? `Linked as @${esc(a.githubLogin)}` : '<span class="muted">Not linked</span>'}</td><td></td><td></td><td class="act">${a.githubLogin ? "" : '<a class="btn sm ghost" href="/auth/github?link=1">Link GitHub</a>'}</td></tr>`
    : "";

  const sessionRow = (s: SessionRow, kind: "web" | "cli", i: number): string => {
    const name = kind === "web" ? (s.current ? "This browser" : `Browser ${i + 1}`) : s.label;
    const act = s.current
      ? '<form method="post" action="/logout"><button class="btn sm ghost" type="submit">Sign out</button></form>'
      : `<button class="btn sm ghost" type="button" data-revoke="${esc(s.id)}" aria-label="Revoke ${esc(name)}, signed in ${esc(s.created.slice(0, 10))}">Revoke</button>`;
    return `<tr><td>${esc(name)}${s.current ? '<span class="tag">current</span>' : ""}</td><td data-l="Signed in">${time(s.created)}</td><td data-l="Last used">${time(s.lastUsed, "ago")}</td><td data-l="Expires">${time(s.expires)}</td><td class="act">${act}</td></tr>`;
  };
  const sessions = (rows: SessionRow[], kind: "web" | "cli") =>
    `<div class="tablewrap"><table class="dt rows"><thead><tr><th>${kind === "web" ? "Browser" : "Terminal"}</th><th>Signed in</th><th>Last used</th><th>Expires</th><th></th></tr></thead><tbody>
${rows.map((s, i) => sessionRow(s, kind, i)).join("\n")}
</tbody></table></div>`;
  const cli = v.cli.length
    ? sessions(v.cli, "cli")
    : `<p class="quiet">No terminals signed in.</p>`;
  const others = v.web.filter((s) => !s.current).length + v.cli.length;

  const body = `
<div class="sb-page" id="mc" tabindex="-1">
${v.notice ? `<p class="notice n-${v.notice.kind}" role="status"><b>${v.notice.kind === "ok" ? "Done." : "Not changed."}</b> ${esc(v.notice.text)}</p>` : ""}
${mailTop(a, v.mail, recovery)}<div id="projects" data-v="projects" data-both>
<header class="sb-ph"><div><h1 data-dev>Apps</h1><h1 data-vibe>Your apps</h1></div></header>
${planBlock}
<section id="apps">
  <div class="ptool"><div class="psearch">${icon("search", 14)}<input type="search" id="psearch" placeholder="Search your apps" aria-label="Search your apps" autocomplete="off"></div>${newProject}</div>
  ${grid}
  <p class="err" id="linkerr" role="alert"></p>
</section>
<section class="blk mt-xl" id="claim" data-dev>
  <div class="blk-h"><h2>Import a dashboard</h2><span class="aside">From a private link</span></div>
  <form class="acct-form" id="claimf" novalidate>
    <div class="f"><label for="link">Dashboard link</label><input id="link" type="text" autocomplete="off" spellcheck="false" placeholder="https://genclass.dev/dashboard/..."></div>
    <button class="btn ghost" type="submit" id="claimgo"><span>Add to account</span></button>
  </form>
  <p class="err" id="claimerr" role="alert"></p>
</section>
</div>
<div id="settings" data-v="settings" data-both>
<header class="sb-ph"><div><h1 data-dev>Account settings</h1><h1 data-vibe>Settings</h1><p class="who">${who} · since ${time(a.created)}</p></div></header>
<section class="blk" id="account-id" data-dev>
  <div class="blk-h"><h2>Account ID</h2></div>
  <div class="acct-form"><code id="acid">${esc(a.id)}</code><button class="btn sm ghost" type="button" data-copy="${esc(a.id)}" aria-label="Copy your account ID">Copy</button></div>
  <p class="intro">To receive a project from another GenClass account, give its owner this ID. You get an email and accept it before anything moves.${mailMove(a, v.mail)}</p>
</section>
${mailRow(a, v.mail, recovery)}<section class="blk" id="security">
  <div class="blk-h"><h2>Security</h2></div>
  <div class="tablewrap"><table class="dt rows"><thead><tr><th>Method</th><th>Details</th><th>Added</th><th>Last used</th><th></th></tr></thead><tbody>
  ${pwRow}
  ${google}
  ${github}
  ${keyRows}
  </tbody></table></div>
  <div class="sect" id="password"><h2>${pw ? "Change password" : "Add a password"}</h2>
  ${pwForm}
  </div>
  <div class="sect" id="passkeys"><h2>Passkeys</h2>
  <p class="intro" id="pkrule">${passkeyRule}</p>
  <div class="acct-form"><button class="btn ghost" type="button" id="addpk"><span>Add a passkey</span></button></div>
  <p class="err" id="pkerr" role="alert"></p>
  <p class="intro">Lost all your passkeys? Email <a href="mailto:${recovery}?subject=GenClass%20passkeys">${recovery}</a>.</p>
  </div>
</section>
<section class="blk" id="sessions">
  <div class="blk-h"><h2>Sessions</h2></div>
  ${sessions(v.web, "web")}
  <div class="sect" id="cli"><h2>Terminals</h2>
  ${cli}
  </div>
  ${others ? '<div class="acct-form"><button class="btn ghost" type="button" id="others"><span>Sign out everywhere else</span></button></div>' : ""}
  <p class="err" id="clierr" role="alert"></p>
</section>
<section class="blk" id="delete">
  <div class="blk-h"><h2>Delete account</h2><span class="aside">Cannot be undone</span></div>
  <p class="intro">Deletes this account. A paid plan is cancelled at once.</p>
  <div class="acct-form"><button class="btn danger" type="button" id="del"><span>Delete account</span></button></div>
  <p class="err" id="delerr" role="alert"></p>
</section>
</div>
${VIBE_FOOT}
</div>
<script type="application/json" id="acfg">${embed({ claim: !!v.pick?.claim, save: !!v.pick?.save, start: !!v.getStarted })}</script>`;

  const script = `
(function(){
  gcDropQuery([]);
  // views: Projects (the default) and Account settings; the hash names the part, so links and the back button work
  var VIEW = { projects: "projects", apps: "projects", claim: "projects", "new-app": "projects", settings: "settings", security: "settings", password: "settings", passkeys: "settings", sessions: "settings", cli: "settings", email: "settings", "account-id": "settings", "delete": "settings" };
  var parts = [].slice.call(document.querySelectorAll("[data-v]"));
  function show(id, jump){
    if (id === "new-app") { location.replace("/account/new"); return true; }
    var v = VIEW[id]; if (!v) return false;
    parts.forEach(function(p){ p.classList.toggle("vh", (" " + p.getAttribute("data-v") + " ").indexOf(" " + v + " ") < 0); });
    [].slice.call(document.querySelectorAll(".snav a")).forEach(function(a){ var h = a.getAttribute("href") || ""; a.setAttribute("aria-current", String(h === "/account#" + v)); });
    [].slice.call(document.querySelectorAll(".sb-pm a")).forEach(function(a){ a.setAttribute("aria-current", String(a.getAttribute("href") === "#" + id)); });
    document.title = (v === "settings" ? "Account settings" : "Projects") + " | GenClass";
    if (jump) { var t = document.getElementById(id); if (t && id !== v && t.scrollIntoView) t.scrollIntoView(); else if (window.scrollTo) window.scrollTo(0, 0); }
    if (document.body) document.body.classList.remove("sb-open");
    return true;
  }
  document.addEventListener("click", function(e){
    var a = e.target && e.target.closest ? e.target.closest(".snav a, .sb-pm a") : null; if (!a) return;
    var h = a.getAttribute("href") || "", i = h.indexOf("#"), id = i >= 0 && (i === 0 || h.slice(0, i) === "/account") ? h.slice(i + 1) : "";
    if (id && show(id, true)) { e.preventDefault(); try { history.replaceState(null, "", "#" + id); } catch (x) {} }
  });
  window.addEventListener("hashchange", function(){ show(location.hash.slice(1), true); });
  if (!show(location.hash.slice(1), true)) show("projects", false);
  // the search box filters the project cards by name
  var q = document.getElementById("psearch"), none = document.getElementById("pnone");
  if (q) q.addEventListener("input", function(){
    var s = q.value.trim().toLowerCase(), shown = 0;
    [].slice.call(document.querySelectorAll(".pcard")).forEach(function(c){ var on = !s || (c.getAttribute("data-name") || "").indexOf(s) >= 0; c.classList.toggle("hidden", !on); if (on) shown++; });
    if (none) none.classList.toggle("hidden", !s || shown > 0);
  });
  var cf = document.getElementById("claimf"), cb = document.getElementById("claimgo"), ce = document.getElementById("claimerr");
  if (cf) cf.addEventListener("submit", function(ev){
    ev.preventDefault(); ce.textContent = "";
    gcBusy(cb, true, "Working...");
    gcPost("/api/account/projects/claim", { dashboard_url: document.getElementById("link").value }).then(function(j){ location.href = "/account/apps/" + encodeURIComponent(j.project.id); }, function(e){ ce.textContent = gcWhy(e); gcBusy(cb, false); });
  });
  function del(sel, attr, url, errId, confirmLabel, after){
    document.querySelectorAll(sel).forEach(function(b){
      b.addEventListener("click", function(){
        if (confirmLabel && !gcArm(b, confirmLabel)) return;
        b.disabled = true;
        gcPost(url(b.getAttribute(attr)), undefined, "DELETE").then(after || function(){ location.reload(); }, function(e){ document.getElementById(errId).textContent = gcWhy(e); b.disabled = false; });
      });
    });
  }
  // the "confirm your address" email again (POST /api/account/report/confirm); what happened, beside the button
  document.querySelectorAll("[data-askmail]").forEach(function(b){
    b.addEventListener("click", function(){
      var box = b.closest("p, section"), out = box && box.querySelector(".askmail");
      b.disabled = true;
      gcPost("/api/account/report/confirm", {}).then(function(j){ if (out) out.textContent = j.message; b.disabled = false; }, function(e){ if (out) out.textContent = gcWhy(e); b.disabled = false; });
    });
  });
  del("[data-revoke]", "data-revoke", function(id){ return "/api/account/sessions/" + encodeURIComponent(id); }, "clierr", null);
  // removing a passkey asks for a passkey first when this session has not used one in the last few minutes
  document.querySelectorAll("[data-rmkey]").forEach(function(b){
    b.addEventListener("click", function(){
      if (!gcArm(b, "Confirm: remove and sign out elsewhere")) return;
      b.disabled = true;
      var url = "/api/account/credentials/" + encodeURIComponent(b.getAttribute("data-rmkey"));
      gcFresh(function(){ return gcPost(url, undefined, "DELETE"); }).then(function(){ location.reload(); }, function(e){ document.getElementById("pkerr").textContent = gcWhy(e); b.disabled = false; });
    });
  });
  del("[data-linkoff]", "data-linkoff", function(id){ return "/api/account/projects/" + encodeURIComponent(id) + "/link"; }, "linkerr", "Confirm: the link stops working");
  var others = document.getElementById("others");
  if (others) others.addEventListener("click", function(){
    if (!gcArm(others, "Confirm: sign out the others")) return;
    others.disabled = true;
    gcPost("/api/account/sessions/others", undefined, "DELETE").then(function(){ location.reload(); }, function(e){ document.getElementById("clierr").textContent = gcWhy(e); others.disabled = false; });
  });
  var delb = document.getElementById("del");
  delb.addEventListener("click", function(){
    if (!gcArm(delb, "Confirm: delete this account for good")) return;
    delb.disabled = true;
    gcPost("/api/account", { confirm: "delete" }, "DELETE").then(function(){ location.href = "/login?deleted=1"; }, function(e){ document.getElementById("delerr").textContent = gcWhy(e); delb.disabled = false; });
  });
  // change the password (the current one, or a passkey when it is left empty) or add one
  var pwf = document.getElementById("pwform");
  if (pwf) pwf.addEventListener("submit", function(ev){
    ev.preventDefault();
    var err = document.getElementById("pwerr"), b = document.getElementById("pwgo"), cur = document.getElementById("pwcur"), em = document.getElementById("pwemail");
    var nw = document.getElementById("pwnew").value; err.textContent = "";
    if (Array.from(nw.normalize ? nw.normalize("NFC") : nw).length < 10) { err.textContent = "Use at least 10 characters."; return; }
    var body = { password: nw };
    if (cur && cur.value) body.current = cur.value;
    if (em) body.email = em.value.trim();
    gcBusy(b, true, "Saving...");
    gcFresh(function(){ return gcPost("/api/auth/password", body); }).then(function(){ location.href = "/account?password=" + (cur ? "changed" : "added") + "#security"; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
  var add = document.getElementById("addpk"), pkerr = document.getElementById("pkerr");
  add.addEventListener("click", function(){
    pkerr.textContent = "";
    if (!gcPasskeys()) { pkerr.textContent = "This browser does not support passkeys."; return; }
    gcBusy(add, true, "Waiting for your passkey...");
    gcFresh(function(){ return gcRegister(); }).then(function(){ location.reload(); }, function(e){ pkerr.textContent = gcWhy(e); gcBusy(add, false); });
  });
  var cfg = JSON.parse(document.getElementById("acfg").textContent);
  // no app yet: Get started, unless the address names a part of this page (#settings, #security...)
  if (cfg.start && !location.hash) { location.replace("/account/get-started"); return; }
  // back from signing in on a locked dashboard link: return to it (its link was kept in this tab only), where the app
  // can be added to this account; otherwise the link field below is ready for it
  // back from "Save it to a free account" on /start/<secret>: add that app (its link was kept in this tab only) and open it
  if (cfg.save) {
    var sv = null;
    try { sv = sessionStorage.getItem("gc.save"); sessionStorage.removeItem("gc.save"); } catch (e) {}
    if (sv && /^[A-Za-z0-9]{32}$/.test(sv)) {
      gcPost("/api/account/projects/claim", { dashboard_url: sv }).then(function(j){ location.replace("/account/apps/" + j.project.id + "#connect"); }).catch(function(){ var l = document.getElementById("link"); if (l) { l.value = location.origin + "/dashboard/" + sv; l.focus(); } });
      return;
    }
  }
  if (cfg.claim) {
    var s = null;
    try { s = sessionStorage.getItem("gc.claim"); sessionStorage.removeItem("gc.claim"); } catch (e) {}
    if (s && /^[A-Za-z0-9]{32}$/.test(s)) { location.replace("/dashboard/" + s); return; }
    var link = document.getElementById("link"); if (link) link.focus();
  }
})();`;
  return studioPage(nonce, {
    title: "Apps | GenClass",
    account: true,
    here: "home",
    org: { name: orgName(labelOf(a)), plan: v.plan ?? "Free", href: "/account" },
    projects: v.projects.map((p) => ({ id: p.id, name: p.name })),
    project: null,
    user: { label: labelOf(a), sub: orgName(labelOf(a)) },
    ...orgRail("projects"),
    railLabel: "Organization",
    menus: [SETTINGS_MENU],
    commands: [
      { group: "Actions", label: "New app", href: "/account/new", icon: "plus" },
      { group: "Actions", label: "Import a dashboard", href: "/account#claim", icon: "link" },
    ],
    css: DASH_CSS + ORG_CSS,
    body,
    script: CLIENT_JS + script,
  });
}

/** /account/get-started: the steps from the account's glance (src/auth.ts glance), its first app's connect command. */
export interface GetStartedView {
  account: AccountView["account"];
  projects: { id: string; name: string }[];
  glance: import("./auth.js").Glance;
  /** The command that connects the first app (pages.ts setupCommand), or null before there is one. */
  command: string | null;
  /** What init reported of the first app's install (src/installs.ts), if it ran. */
  install?: Install | null;
  /** Whether GenClass may email the account's address: one line asks for the confirmation while it waits. */
  mail?: MailView | null;
}

/**
 * Get started's own look, in Liquid Glass (src/glass.ts; the owner, 2026-12-22: "so inconsistent with the whole
 * GenClass theme ... make it easier to see"): the home page's painting, and on it three panes: the steps, the one thing
 * to do now, and the rest of the setup. Before that it was a terminal drawn inside two boxes. Vibe Coder leaves the
 * third pane out. The same day he found it too big and the check ugly: the sizes are the dashboard's own, a connected
 * app is one row, and the check is drawn (--tick), its character in the markup hidden.
 */
export const GS_CSS = `
.gs{max-width:800px;padding-top:44px;color:var(--gl-ink);--tick:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.4 8.5l3 3 6.2-7'/%3E%3C/svg%3E");--cross:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.7' stroke-linecap='round'%3E%3Cpath d='M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2'/%3E%3C/svg%3E")}
/* the check: a thin drawn line, never the font's own (a heavy one on most machines) */
.gs :is(.wz-rail li.done .wz-n,.wz-ok,.ob-row.done .ob-g,.ob-row.blocked .ob-g){font-size:0;place-content:center}
.gs :is(.wz-rail li.done .wz-n,.wz-ok,.ob-row.done .ob-g,.ob-row.blocked .ob-g)::before{content:"";width:16px;height:16px;background:currentColor;-webkit-mask:var(--tick) center/contain no-repeat;mask:var(--tick) center/contain no-repeat}
.gs .ob-row.blocked .ob-g::before{-webkit-mask-image:var(--cross);mask-image:var(--cross)}
.gs h1{font-size:clamp(28px,3.2vw,38px);line-height:1.08;color:var(--gl-ink);text-shadow:0 2px 30px var(--gl-lo-s,transparent)}
.gs-top p{color:var(--gl-ink);font-size:16px;line-height:1.45;margin-top:8px;max-width:44ch}
/* the three steps: one long pane, the step you are on lifted out of it */
.wz-rail{display:flex;list-style:none;margin:22px 0 12px;padding:5px;gap:4px}
.wz-rail li{flex:1;display:flex;align-items:center;gap:9px;min-width:0;min-height:36px;padding:0 14px 0 8px;border-radius:999px;font-size:14px;font-weight:500;color:var(--gl-ink2)}
.wz-rail li>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wz-rail li.now{color:var(--gl-ink);font-weight:600;background:var(--gl-t2);box-shadow:inset 0 1px 0 var(--gl-hi),inset 0 0 0 1px var(--gl-line),0 8px 20px -12px rgba(0,0,0,.5)}
.wz-rail li.done{color:var(--gl-ink)}
.wz-n{flex:none;display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line);font:600 12px/1 var(--sans)}
.wz-rail li.now .wz-n{background:var(--gl-btn);color:var(--gl-btn-t);box-shadow:none}
.wz-rail li.done .wz-n{color:var(--gl-ok);background:none;box-shadow:none}
/* the card for the step you are on (src/connect-ways.ts has the same card on a dashboard, without glass) */
.gs .wz{border:0;padding:26px 28px 28px;background:linear-gradient(140deg,var(--gl-t2),transparent 44%),var(--gl-t);text-align:left}
.gs .wz+.wz{margin-top:14px}
.gs .wz h2{font-size:clamp(20px,2.2vw,24px);line-height:1.2;letter-spacing:-.022em;font-weight:600;color:var(--gl-ink)}
.gs .wz-sub,.gs .wz-panel>p{color:var(--gl-ink2);font-size:15px;line-height:1.5;margin-inline:0;max-width:58ch}
.gs .wz-sub{margin-top:6px}
.gs .wz-ways{gap:10px;margin-top:20px}
.gs .wz-way{padding:13px 16px;border:0;border-radius:14px;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line);font-size:14px;transition:background-color .15s}
.gs .wz-way b{color:var(--gl-ink);font-size:15px}
.gs .wz-way span{color:var(--gl-ink2);font-size:13.5px}
.gs .wz-way:hover{background:var(--gl-t2)}
.gs .wz-way[aria-selected="true"]{background:var(--gl-t2);box-shadow:inset 0 0 0 1.5px var(--gl-ink)}
.gs .wz-panel{margin-top:18px}
.gs .wz-code,.gs .wz-line{border:0;border-radius:12px;background:var(--gl-in);color:var(--gl-ink);box-shadow:inset 0 1px 2px rgba(0,0,0,.16),inset 0 0 0 1px var(--gl-line)}
.gs .wz-code{padding:14px 16px}
.gs .wz-line{align-items:center;padding:5px 5px 5px 2px}
.gs .wz-line code{color:var(--gl-ink);font-size:14px}
.gs .wz-copy{min-height:36px;padding:0 16px;border:0;border-radius:9px;background:var(--gl-btn);color:var(--gl-btn-t);font-weight:600;font-size:14px}
.gs :is(.wz-fine,.hint,.shp-fine,.shp,.shp-h>span){color:var(--gl-ink2)}
.gs :is(.shp-code,.shp-mock){border:0;border-radius:12px;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line);overflow:hidden}
.gs .shp-n{border-radius:50%}.gs .shp-btn{border-radius:999px}
.wz-field{display:flex;gap:8px;margin-top:20px;max-width:540px}
.gs .wz-field input{flex:1;min-width:0;min-height:46px;padding:0 18px;border:0;border-radius:999px;background:var(--gl-in);color:var(--gl-ink);box-shadow:inset 0 1px 2px rgba(0,0,0,.16),inset 0 0 0 1px var(--gl-line);font:500 16px var(--sans)}
.wz-field input::placeholder{color:var(--gl-ink2);opacity:.85}
.gs .wz-field input:focus{outline:2px solid var(--gl-ink);outline-offset:0}
.wz-field .wz-go{min-height:46px}
.gs .hint{margin-top:10px;font-size:14px}
.wz-err{margin-top:10px;color:var(--warn);font-size:14px;font-weight:500}
.wz-err:empty{display:none}
.wz-skip{margin-top:14px;font-size:14px}
.wz-skip a,.gs-help a,.gs-mail a{color:var(--gl-ink);text-underline-offset:4px}
/* connected: one short row, the check, the words, the button */
.wz-done{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 16px;align-items:center}
.gs .wz-done h2{display:contents}
.gs .wz-done h2>span:last-child{align-self:end}
.wz-ok{grid-row:1/3;display:inline-grid;place-items:center;width:38px;height:38px;border-radius:50%;background:var(--gl-t2);box-shadow:inset 0 1px 0 var(--gl-hi),inset 0 0 0 1px var(--gl-line);color:var(--gl-ok)}
.gs .wz-ok::before{width:18px;height:18px}
.gs .wz-done .wz-sub{grid-column:2;margin:0;align-self:start}
.gs .wz-done .gl-btn{grid-column:3;grid-row:1/3}
.gs .wz-done{padding-block:22px}
.gs .wz-wait{display:flex;gap:14px;align-items:flex-start;padding:16px 22px}
.gs .wz-wait h2{font-size:16px;letter-spacing:-.012em}
.gs .wz-wait :is(p,li){color:var(--gl-ink2);font-size:14px}
.gs .wz-spin{margin:0;width:20px;height:20px;border-width:2px;border-color:var(--gl-ok);border-right-color:transparent}
/* the rest of the setup: one pane, a row a thing, with the command that does them all on top */
.gs-more{margin-top:12px;padding:0}
.gs-more>summary{cursor:pointer;list-style:none;display:flex;flex-wrap:wrap;gap:2px 12px;align-items:baseline;padding:18px 60px 18px 28px;font-size:17px;font-weight:600;letter-spacing:-.025em;color:var(--gl-ink);border-radius:inherit}
.gs-more>summary::-webkit-details-marker{display:none}
.gs-more>summary span{font-size:14px;font-weight:400;letter-spacing:0;color:var(--gl-ink2)}
.gs-more>summary::after{content:"";position:absolute;right:30px;top:23px;width:8px;height:8px;border:solid var(--gl-ink);border-width:0 1.7px 1.7px 0;transform:rotate(45deg);transition:transform .2s}
.gs-more[open]>summary::after{transform:translateY(4px) rotate(225deg)}
.gs-more>summary:focus-visible{outline:3px solid var(--gl-ink);outline-offset:-6px}
.gs-prog-row{display:none}
.ob{padding:0 28px 16px}
.ob [hidden]{display:none!important}
.ob-cmd{padding:14px 14px 14px 18px;border-radius:14px;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line)}
.ob-ask{display:flex;flex-wrap:wrap;gap:12px 20px;align-items:center;justify-content:space-between}
.ob-ask p{flex:1 1 320px;color:var(--gl-ink2);font-size:14px;line-height:1.5}
.ob-ask p b{display:block;color:var(--gl-ink);font-weight:600;font-size:15px;letter-spacing:-.01em}
.ob-go{min-height:38px;padding:0 18px;font-size:14px}
.ob-line{display:flex;align-items:center;gap:12px;font:14px/1.4 var(--mono);min-width:0}
.ob-line .p{color:var(--gl-ok);flex:none}
.ob-line code{flex:1;min-width:0;overflow-x:auto;white-space:nowrap;color:var(--gl-ink);font:inherit}
.ob-copy{flex:none;min-height:36px;padding:0 18px;border:0;border-radius:999px;background:var(--gl-btn);color:var(--gl-btn-t);font:600 14px var(--sans);cursor:pointer}
.ob-fine{margin-top:10px;font-size:13.5px;line-height:1.5;color:var(--gl-ink2)}
.ob-fine a{color:var(--gl-ink)}
.ob-err{margin-top:10px;color:var(--warn);font-size:14px}
.ob-live{display:flex;align-items:center;gap:9px;margin-top:12px;font-size:14px;font-weight:500;color:var(--gl-ink)}
.ob-live:has(#ob-live-t:empty){display:none}
.ob-live i{display:none}
.ob-live.on i{display:block;flex:none;width:14px;height:14px;border:1.8px solid var(--gl-ok);border-right-color:transparent;border-radius:50%;animation:ob-spin .8s linear infinite}
.ob-rows{list-style:none;margin:6px 0 0;padding:0}
.ob-row{display:grid;grid-template-columns:20px 124px minmax(0,1fr) auto;gap:12px;align-items:center;min-height:46px;padding:7px 0;border-bottom:1px solid var(--gl-line)}
.ob-row:last-child{border-bottom:0}
.ob-g{display:inline-grid;place-items:center;position:relative;width:20px;height:20px;border-radius:50%;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line);color:transparent;font-size:12px;font-weight:600}
.ob-row.done .ob-g{color:var(--gl-ok);background:none;box-shadow:none}
.ob-row.blocked .ob-g{color:var(--warn)}
.ob-row.next .ob-g{color:var(--gl-btn-t);background:var(--gl-btn);font-size:0}
.ob-row.next .ob-g::before{content:"";width:5px;height:5px;margin-left:-2px;border:solid var(--gl-btn-t);border-width:1.6px 1.6px 0 0;transform:rotate(45deg)}
.ob-row.running .ob-g::after{content:"";position:absolute;inset:4px;border:1.8px solid var(--gl-ok);border-right-color:transparent;border-radius:50%;animation:ob-spin .7s linear infinite}
@keyframes ob-spin{to{transform:rotate(360deg)}}
.ob-t{color:var(--gl-ink);font-size:15px;font-weight:600;letter-spacing:-.01em}
.ob-d{color:var(--gl-ink2);font-size:14px;line-height:1.4}
.ob-row:not([data-key="suggestions"]) .ob-d::first-letter{text-transform:uppercase}
/* what the steps above already say, unless the command is running and ticking them off one by one */
.ob:not(.run) .ob-row.done:is([data-key="account"],[data-key="runtime"],[data-key="dashboard"],[data-key="plan"]){display:none}
.ob-a{display:inline-flex;align-items:center;min-height:30px;padding:0 14px;border-radius:999px;background:var(--gl-t2);box-shadow:inset 0 1px 0 var(--gl-hi),inset 0 0 0 1px var(--gl-line);color:var(--gl-ink);font:600 13.5px var(--sans);white-space:nowrap;text-decoration:none}
.ob-a:hover{background:var(--gl-btn);color:var(--gl-btn-t)}
.gs :is(.ob-copy,.ob-a,.wz-copy,.wz-way):focus-visible{outline:3px solid var(--gl-ink);outline-offset:2px}
.ob-log{list-style:none;margin:12px 0 0;padding:12px 16px;border-radius:12px;background:var(--gl-in);font:13px/1.8 var(--mono);color:var(--gl-ink2)}
.ob-log:empty{display:none}
.ob-log li.done{color:var(--gl-ok)}.ob-log li.failed{color:var(--warn)}
/* Vibe Coder: the same panes, everything in the middle */
:root[data-mode="vibe"] .sb-page.gs{max-width:800px;padding-top:clamp(28px,4vw,52px)}
:root[data-mode="vibe"] .gs .wz-go{min-height:46px;padding:0 24px;font-size:16px}
:root[data-mode="vibe"] .gs-top{text-align:center}
:root[data-mode="vibe"] .gs-top p{margin-inline:auto;font-size:18px}
:root[data-mode="vibe"] .gs h1{font-size:clamp(36px,4.6vw,54px)}
:root[data-mode="vibe"] .gs .wz:not(.wz-wait){padding:clamp(28px,3.4vw,42px) clamp(20px,4vw,44px)}
:root[data-mode="vibe"] .gs .wz h2{font-size:clamp(26px,2.8vw,34px)}
:root[data-mode="vibe"] .gs .wz-wait h2{font-size:17px}
:root[data-mode="vibe"] .gs :is(.wz-sub,.wz-panel>p){margin-inline:auto;font-size:16px}
:root[data-mode="vibe"] .gs .wz-code{background:var(--gl-in);margin-top:20px}
:root[data-mode="vibe"] .gs .wz-field{margin-inline:auto}
:root[data-mode="vibe"] .gs :is(.vb-ways){color:var(--gl-ink)}
:root[data-mode="vibe"] .wz-done{grid-template-columns:minmax(0,1fr);justify-items:center}
:root[data-mode="vibe"] .wz-ok{grid-row:auto;margin-bottom:10px;width:46px;height:46px}
:root[data-mode="vibe"] .gs .wz-ok::before{width:22px;height:22px}
:root[data-mode="vibe"] .gs .wz-done .wz-sub{grid-column:1}
:root[data-mode="vibe"] .gs .wz-done .gl-btn{grid-area:auto;margin-top:18px}
:root[data-mode="vibe"] :is(.wz-skip,.gs-help,.gs-mail){justify-content:center;text-align:center}
.gs-help{display:flex;flex-wrap:wrap;gap:6px 20px;margin-top:20px;font-size:14px}
.gs-mail{margin-top:20px;font-size:14px;overflow-wrap:anywhere}
@media (prefers-reduced-motion:reduce){.ob-live.on i,.ob-row.running .ob-g::after{animation:none}}
@media (max-width:767px){
  .gs{padding-top:26px}.wz-rail{margin:18px 0 10px}.gs .wz-rail{border-radius:18px}
  .wz-rail li{flex-direction:column;justify-content:flex-start;gap:5px;padding:8px 4px;border-radius:13px;font-size:13px;line-height:1.2;text-align:center}.wz-rail li>span:last-child{white-space:normal}
  .gs .wz{padding:20px 18px 22px}.wz-field{flex-direction:column}.gs .wz-go,.ob-go{width:100%}
  .wz-done{grid-template-columns:auto minmax(0,1fr);gap:2px 12px}.gs .wz-done .gl-btn{grid-column:1/-1;grid-row:auto;margin-top:16px}
  .gs-more>summary{padding:16px 50px 16px 18px}.gs-more>summary::after{right:22px;top:22px}
  .ob{padding:0 18px 12px}.ob-cmd{padding:14px}.ob-line{flex-wrap:wrap}.ob-line code{flex:1 0 80%}.ob-copy{width:100%}
  .ob-row{grid-template-columns:20px minmax(0,1fr) auto;gap:2px 10px;padding:10px 0}.ob-d{grid-column:2/-1;grid-row:2}.ob-a{grid-column:3;grid-row:1}
}
`;

/** The command's marks (packages/cli/src/tui.mjs): done, next, waiting on a person, the command's own, later. */
const OB_MARK: Record<string, string> = { done: "✔", next: "●", waiting: "◌", auto: "→", later: "○", optional: "–", todo: "○", blocked: "✖" };

/** The three steps a new account sees on Get started, and the step it is on (1: name the app, 2: add GenClass, 3: done). */
export function wizardStep(g: import("./auth.js").Glance): 1 | 2 | 3 {
  return !g.first ? 1 : g.first.live ? 3 : 2;
}

/**
 * Get started, step by step (the owner, 2026-12-05, after a new user's recording showed him clicking the page's
 * words and leaving: "you click get started and you have to type your app name, and then you can do the whole
 * setup"). One thing at a time:
 *   1. no app yet: one field, the app's name (filled in with the site this browser checked, SITE_CHECKED_JS), and
 *      Continue, which makes the app (POST /api/account/projects) and reloads this page on step 2;
 *   2. the first app has no visit yet: three ways to add GenClass to it (a prompt for the coding agent, the setup
 *      command, the script tag), each with its Copy, and under them the wait for the first visit, which this page
 *      follows (GET /api/account/projects every 4 s while the tab is shown) and reloads on step 3 when it arrives; the
 *      wait says where to ask (src/help.ts), so the links under the page leave Discord out on this step;
 *   3. a visit arrived: the dashboard's button, and a line on what GenClass does now. This page does not know the
 *      app's mode (a script tag and the Shopify lines report none), so the line says what a new setup does, names
 *      Shopify, which starts fixing at once, and claims nothing of this app.
 * The genclass command's whole setup (`npx genclass onboard`, ONBOARD_JS: tests, the GitHub App, the coding agent's
 * tools) stays under it from step 2 on, folded until step 3. Every key, command and prompt sits under
 * data-genclass-block (test/self.test.ts).
 */
export function getStartedPage(nonce: string, v: GetStartedView): string {
  const g = v.glance;
  const n = g.steps.filter((x) => x.done).length;
  const f = g.first;
  const step = wizardStep(g);
  const row = (s: import("./auth.js").SetupStep): string =>
    `<li class="ob-row ${s.state}" data-key="${s.key}"><span class="ob-g" aria-hidden="true">${OB_MARK[s.state] ?? "○"}</span><span class="ob-t">${esc(s.title)}</span><span class="ob-d">${esc(s.detail)}</span>${
      s.link ? `<a class="ob-a" href="${esc(s.link.href)}">${esc(s.link.label)}</a>` : "<span></span>"
    }</li>`;
  const STEPS = ["Name your app", "Add GenClass", "See your first visit"];
  const rail = `<ol class="wz-rail gl pill" aria-label="Setup">${STEPS.map((t, i) => {
    const k = i + 1 < step || step === 3 ? "done" : i + 1 === step ? "now" : "todo";
    return `<li class="${k}"${k === "now" ? ' aria-current="step"' : ""}><span class="wz-n" aria-hidden="true">${k === "done" ? "✔" : i + 1}</span><span>${t}</span></li>`;
  }).join("")}</ol>`;
  let card: string;
  if (!f) {
    card = `<section class="wz gl" aria-labelledby="wz-h"><form id="wz-name" novalidate>
<h2 id="wz-h">What's your app called?</h2>
<p class="wz-sub">The website or web app you want GenClass to watch. You can rename it later.</p>
<div class="wz-field"><input id="appname" type="text" maxlength="80" autocomplete="off" placeholder="e.g. My Shop or myshop.com" required autofocus aria-labelledby="wz-h"><button class="wz-go gl-btn" type="submit" id="wz-go"><span>Continue</span></button></div>
<p class="hint" id="namehint" hidden>From the site you checked. You can change it.</p>
<p class="wz-err" id="wz-err" role="alert"></p>
</form></section>`;
  } else if (step === 2) {
    // the same card as the app's dashboard while it waits (src/connect-ways.ts)
    card = connectWays({
      token: f.token,
      name: f.name,
      command: v.command ?? setupCommand(f.token),
      appId: f.id,
      install: v.install ?? null,
      glass: true,
      after: `\n<p class="wz-skip"><a href="/account/apps/${esc(f.id)}">Skip for now and open the dashboard</a></p>`,
    });
  } else {
    card = `<section class="wz wz-done gl" aria-labelledby="wz-h">
<h2 id="wz-h"><span class="wz-ok" aria-hidden="true">✔</span> <span>${esc(f.name)} is connected</span></h2>
<p class="wz-sub">Your dashboard fills in as people use your app.</p>
<a class="wz-go gl-btn" href="/account/apps/${esc(f.id)}">Open your dashboard</a>
</section>
<p class="wz-skip">A new setup only reports, and changes nothing for your visitors. On Shopify, it fixes problems live from the start. Want live fixing on your app? <a href="/account/apps/${esc(f.id)}#connect">See how</a>. Keep payment pages on report only with <a href="https://genclass.dev/docs/api#options"><code>requests.protect</code></a>.</p>`;
  }
  // the genclass command's whole setup: from step 2 on, folded until the app is connected
  const more = !f
    ? ""
    : `<details class="gs-other gs-more gl"${step === 3 ? " open" : ""} data-dev><summary>Set up more <span>Tests, GitHub reviews and your coding agent</span></summary>
<div class="gs-prog-row"><span class="gs-prog" id="gs-prog"><b>${n}</b> of ${g.steps.length} done</span></div>
<section class="ob" id="ob" aria-label="Set up with one command">
<div class="ob-cmd">
<div class="ob-ask" id="ob-ask"><p><b>One command does all of it.</b> Run it in your app's folder. Each step shows up here as it happens.</p><button class="ob-go gl-btn" type="button" id="ob-make"><span>Get my command</span></button></div>
<div id="ob-got" data-genclass-block hidden><div class="ob-line"><span class="p" aria-hidden="true">$</span><code id="ob-code"></code><button class="ob-copy" type="button" id="ob-copy">Copy</button></div><p class="ob-fine"><span id="ob-fine">Works once, for 10 minutes. Paste it to Claude Code, Cursor or Codex and they run it too.</span> <a href="#" id="ob-new">New command</a></p></div>
<p class="ob-live" id="ob-live" role="status"><i></i><span id="ob-live-t"></span></p>
<p class="ob-err" id="ob-err" role="alert" hidden></p>
</div>
<ol class="ob-rows" id="ob-rows" aria-label="The setup">${g.setup.map(row).join("")}</ol>
<ol class="ob-log" id="ob-log" aria-label="What it did"></ol>
</section>
</details>`;
  const body = `${GLASS_BACK}
<div class="sb-page gs" id="mc" tabindex="-1">
<div class="gs-top"><h1>${step === 3 ? "You're set up" : "Get started"}</h1><p>${step === 3 ? `GenClass is watching ${esc(f?.name ?? "your app")}.` : "Three steps, and GenClass is watching your app."}</p></div>
${rail}
${card}
${more}
${v.mail && v.account.email && v.mail.state === "unconfirmed" && !v.mail.off ? `<p class="gs-mail" id="gs-mail">${v.mail.asked ? `We sent a link to ${esc(v.account.email)}. Open it and press Confirm to get reports and alerts there.` : `Confirm ${esc(v.account.email)} to get reports and alerts there.`} <a href="/account/report">${v.mail.asked ? "Send it again" : "Send the link"}</a></p>\n` : ""}<p class="gs-help"><a href="https://genclass.dev/docs/cli" target="_blank" rel="noopener">Setup guide</a>${step === 2 ? "" : `<a href="${DISCORD_URL}" target="_blank" rel="noopener">Ask on Discord</a>`}<a href="/account">All apps</a></p>
</div>`;
  return studioPage(nonce, {
    title: "Get started | GenClass",
    account: true,
    org: { name: orgName(labelOf(v.account)), plan: g.plan, href: "/account" },
    projects: v.projects,
    project: null,
    user: { label: labelOf(v.account), sub: orgName(labelOf(v.account)) },
    ...orgRail("projects"),
    here: "start",
    railLabel: "Organization",
    css: DASH_CSS + ORG_CSS + WAYS_CSS + GLASS_CSS + GS_CSS,
    glass: true,
    body: body + appNamesJson(v.projects),
    script: CLIENT_JS + (f ? ONBOARD_JS : SITE_CHECKED_JS) + WAYS_JS + WIZARD_JS + GLASS_JS,
  });
}

/**
 * Get started's steps in the browser: step 1's form makes the app and reloads on step 2; on step 2 (its tabs are
 * WAYS_JS's) the page asks GET /api/account/projects every 4 s while the tab is shown (at once when it comes back), every
 * 30 s after half an hour, says so once init reported the install, and reloads on step 3 once the app has its first visit.
 */
export const WIZARD_JS = `
(function(){
  var $ = function(id){ return document.getElementById(id); };
  var f = $("wz-name");
  if (f) {
    var name = $("appname"), b = $("wz-go"), err = $("wz-err");
    f.addEventListener("submit", function(ev){
      ev.preventDefault(); err.textContent = "";
      if (!name.value.trim()) { err.textContent = "Type your app's name first."; name.focus(); return; }
      gcBusy(b, true, "Creating...");
      gcPost("/api/account/projects", { name: name.value }).then(function(){ location.replace("/account/get-started"); }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
    });
  }
  // the three ways' tabs are WAYS_JS's (src/connect-ways.ts)
  var wait = $("wz-wait");
  if (!wait) return;
  var id = wait.getAttribute("data-app"), began = Date.now(), timer = null;
  function check(){
    clearTimeout(timer);
    if (document.hidden) return;
    fetch("/api/account/projects", { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
      var p = j && (j.projects || []).filter(function(x){ return x.id === id; })[0];
      if (p && (p.first_event || p.last_event)) { location.replace("/account/get-started"); return; }
      // init reported the install (src/installs.ts): the wait card says so and asks for the live site
      if (p && p.installed && window.gcWaitInstalled) window.gcWaitInstalled(p.installed);
      timer = setTimeout(check, Date.now() - began > 1800000 ? 30000 : 4000);
    }, function(){ timer = setTimeout(check, 8000); });
  }
  document.addEventListener("visibilitychange", function(){ if (!document.hidden) check(); });
  timer = setTimeout(check, 4000);
})();`;

/**
 * Get started's script: "Get my command" asks POST /api/account/onboard and shows the command; the page then asks GET
 * /api/account/onboard (every 1.5 s while a run goes on or a command was just made, every 6 s otherwise, for half an
 * hour, never while the tab is hidden) and draws the run: each step's mark and words, the step running, the log. A run
 * from before this page's own command is drawn too (one started from another tab), not one older than two hours.
 */
export const ONBOARD_JS = `
(function(){
  var $ = function(id){ return document.getElementById(id); };
  var MARK = ${JSON.stringify(OB_MARK)};
  var KEY = { "github-app": "github" };
  var made = 0, seen = "", timer = null, began = Date.now();
  function live(t, on){ $("ob-live-t").textContent = t; $("ob-live").className = "ob-live" + (on ? " on" : ""); $("ob").classList.toggle("run", on); }
  function row(key, state, detail, running){
    var li = document.querySelector('.ob-row[data-key="' + key + '"]'); if (!li) return;
    li.className = "ob-row " + (running ? "running" : state);
    li.querySelector(".ob-g").textContent = running ? "" : (MARK[state] || "\\u25CB");
    if (detail) li.querySelector(".ob-d").textContent = detail;
  }
  function draw(run){
    var now = run.now ? (KEY[run.now.id] || run.now.id) : null;
    (run.steps || []).forEach(function(s){ var k = KEY[s.id] || s.id; if (k === "app-plan") return; row(k, s.state === "todo" ? "later" : s.state, s.detail, now === k); });
    if (now) row(now, "next", run.now.doing, true);
    var log = $("ob-log"); log.textContent = "";
    (run.log || []).slice(-10).forEach(function(l){
      var li = document.createElement("li"); li.className = l.result;
      li.textContent = (l.result === "done" ? "\\u2713 " : l.result === "failed" ? "\\u00D7 " : "\\u2192 ") + l.doing + (l.result === "skipped" || l.result === "quit" ? ": left for later" : l.result === "failed" ? ": did not finish" : "");
      log.appendChild(li);
    });
    if (run.finished) live(run.exit ? "finished, a step needs you" : "done in your terminal", false);
    else live(run.now ? "running: " + run.now.doing : "running in your terminal", true);
    counts();
  }
  // the count over the steps and the sidebar's, from the server's own words, as the run moves them
  function counts(rows){
    fetch("/api/account/glance", { credentials: "same-origin", headers: { accept: "application/json" } }).then(function(r){ return r.ok ? r.json() : null; }).then(function(g){
      if (!g || !g.steps) return;
      // no run reported (a genclass without onboard, or none yet): the steps as this server sees them
      if (rows && g.setup) g.setup.forEach(function(s){ row(s.key, s.state, s.detail, false); });
      var n = 0; g.steps.forEach(function(x){ if (x.done) n++; });
      var p = $("gs-prog"); if (p && p.firstChild) p.firstChild.textContent = String(n);
      var bar = document.querySelector(".gs-bar"); if (bar) bar.setAttribute("data-n", String(n));
      var side = $("gs-n"); if (side) { side.textContent = n + "/" + g.steps.length; side.classList.toggle("done", n === g.steps.length); }
    }).catch(function(){});
  }
  function later(ms){ clearTimeout(timer); if (Date.now() - began < 1800000) timer = setTimeout(ask, ms); }
  function ask(){
    if (document.hidden) return later(4000);
    fetch("/api/account/onboard", { credentials: "same-origin", headers: { accept: "application/json" } }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
      var run = j && j.run;
      if (run && run.at !== seen) { seen = run.at; draw(run); }
      else if (!run && made) counts(true);
      later(run && !run.finished ? 1500 : made && Date.now() - made < 900000 ? 2000 : 6000);
    }, function(){ later(6000); });
  }
  function make(e){
    if (e) e.preventDefault();
    var b = $("ob-make"); $("ob-err").hidden = true; gcBusy(b, true, "Making your command...");
    gcPost("/api/account/onboard", {}).then(function(j){
      made = Date.now(); $("ob-code").textContent = j.command; $("ob-ask").hidden = true; $("ob-got").hidden = false; gcBusy(b, false);
      // the plain setup (npm's genclass has no onboard yet): it signs in in the browser, and this page follows the account
      if (!j.code) { $("ob-fine").textContent = "Run it in your app's folder. It opens genclass.dev once to sign you in, then sets everything up; this page follows along."; $("ob-new").hidden = true; }
      live("waiting for your terminal", true); later(1500);
    }, function(err){ $("ob-err").textContent = gcWhy(err); $("ob-err").hidden = false; gcBusy(b, false); });
  }
  $("ob-make").addEventListener("click", make);
  $("ob-new").addEventListener("click", make);
  $("ob-copy").addEventListener("click", function(){
    var b = this, t = $("ob-code").textContent;
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(function(){ b.textContent = "Copied"; setTimeout(function(){ b.textContent = "Copy"; }, 1600); }, function(){});
  });
  later(300);
})();`;

/**
 * The site the visitor checked on genclass.dev (the home page's live crawl or the page check keep it in this browser,
 * localStorage "gc-site": { host, name, at }, for 14 days): with no app yet, Get started's first step creates the app
 * under that name (the owner, 2026-11-24: "it should write down polarparts.ca, whatever website you were actually
 * working on ... and let them change it"). Read on the page only; never sent anywhere but the new-app form's own field.
 */
/** The account's app names for SITE_CHECKED_JS (it suggests no name an app already has), in a hidden element. */
const appNamesJson = (projects: { name: string }[] | undefined): string =>
  `<div id="appnames" hidden data-names="${esc(JSON.stringify((projects ?? []).map((p) => p.name)))}"></div>`;

export const SITE_CHECKED_JS = `
(function(){
  var s = null; try { s = JSON.parse(localStorage.getItem("gc-site") || "null"); } catch (e) {}
  if (!s || typeof s.name !== "string" || !s.name.trim() || !(Date.now() - (s.at || 0) < 14 * 864e5)) return;
  var n = s.name.trim().slice(0, 80);
  // an app of the account already has that name (the page lists them in #appnames): nothing to suggest
  var an = document.getElementById("appnames"), have = []; try { have = JSON.parse((an && an.getAttribute("data-names")) || "[]"); } catch (e) {}
  if (have.some(function(x){ return String(x).trim().toLowerCase() === n.toLowerCase(); })) return;
  var b = document.getElementById("gs-new"), t = document.getElementById("gs-app-t"), name = document.getElementById("appname"), hint = document.getElementById("namehint");
  if (b) { b.href = "/account/new?name=" + encodeURIComponent(n); if (t) t.textContent = "Start with " + n + ", the site you checked. You can rename it."; }
  if (name && !name.value) { name.value = n; if (hint) hint.hidden = false; }
})();`;

export interface NewProjectView {
  account: AccountView["account"];
  /** The account's projects (the header's switcher) and its plan's name (the organization's badge). */
  projects: { id: string; name: string }[];
  plan?: string;
  /** The name filled in (?name=: the site checked, from the page check's "Fix it with GenClass" or genclass.dev's
   *  "Get started free" after a check); empty for none, and then the page fills in the site this browser checked last. */
  suggested?: string;
  /** ?via=shopify (genclass.dev/shopify's "Set it up on your store"): the new app opens its Connect window on Shopify. */
  shopify?: boolean;
  /** ?site= (genclass.dev's "Get Started"): the website typed there; the new app opens on its site check. */
  site?: string | null;
}

/**
 * /account/new: Studio's "Create a new project", one panel of form rows (the organization, the project's name), Cancel
 * and Create new project, and no paragraphs. Creating goes to the new project with its Connect dialog open.
 */
export function newProjectPage(nonce: string, v: NewProjectView): string {
  const org = orgName(labelOf(v.account));
  const body = `
<div class="sb-page" id="mc" tabindex="-1">
<form class="pnl newp" id="new-app" novalidate>
  <div class="pnl-h"><h1 data-dev>${v.shopify ? "Add your Shopify store" : "Create a new app"}</h1><h1 data-vibe>${v.shopify ? "What's your store called?" : "What's your app called?"}</h1></div>
  <div class="frow" data-dev><label for="org">Organization</label><div><select id="org" disabled><option>${esc(org)}</option></select></div></div>
  <div class="frow"><label for="appname">${v.shopify ? "Store name" : "App name"}</label><div><input id="appname" type="text" maxlength="80" autocomplete="off" placeholder="${v.shopify ? "e.g. My Store" : "e.g. Acme checkout"}" required autofocus${v.suggested ? ` value="${esc(v.suggested)}"` : ""}><p class="hint" id="namehint"${v.suggested ? "" : " hidden"}>${v.site ? "From the website you typed. You can change it." : "From the site you checked. You can change it."}</p></div></div>
  <div class="pnl-f"><p class="err" id="newerr" role="alert"></p><div class="row"><a class="btn ghost" href="/account">Cancel</a><button class="btn" type="submit" id="newgo"><span>Create app</span></button></div></div>
</form>
<p class="intro newp"><a href="/account#claim">Import an existing dashboard</a></p>
</div>`;
  const script = `
(function(){
  var f = document.getElementById("new-app"), b = document.getElementById("newgo"), err = document.getElementById("newerr"), name = document.getElementById("appname");
  f.addEventListener("submit", function(ev){
    ev.preventDefault(); err.textContent = "";
    if (!name.value.trim()) { err.textContent = "Give the app a name."; name.focus(); return; }
    gcBusy(b, true, "Creating...");
    gcPost("/api/account/projects", { name: name.value }).then(function(j){ location.href = "/account/apps/" + encodeURIComponent(j.project.id) + ${v.shopify ? '"#shopify"' : v.site ? `"?check=${encodeURIComponent(v.site)}"` : '"#connect"'}; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
})();`;
  return studioPage(nonce, {
    title: "New app | GenClass",
    account: true,
    org: { name: org, plan: v.plan ?? "Free", href: "/account" },
    projects: v.projects,
    project: null,
    user: { label: labelOf(v.account), sub: org },
    ...orgRail("projects"),
    railLabel: "Organization",
    css: DASH_CSS + ORG_CSS,
    body: body + appNamesJson(v.projects),
    script: CLIENT_JS + SITE_CHECKED_JS + script,
  });
}

// --------------------------------------------------------------------------------------------- a locked private link

export interface LockedLinkView {
  /** The app's name. */
  name: string;
  /** The visitor's account, when signed in: whether its plan opens dashboards now (src/plans.ts hasDashboard). */
  signedIn: { open: boolean } | null;
  /** Where the app is: in no account yet, in the visitor's account, or in another one. */
  owner: "none" | "mine" | "other";
  providers: { google: boolean; github: boolean };
}

/**
 * /dashboard/<secret> while the app's plan leaves the dashboard out (no plan in billing/plans.json does today; the
 * tests run it on a fixture). Signed out: Continue with Google (when configured), then Sign in and Create an account
 * (every other way in is there); the link is kept in this tab's sessionStorage only, and /account?claim=1 brings the
 * visitor back here once signed in. Signed in: add the app to the account (POST /api/account/projects/claim, as on
 * /account) and go to its page, or see the plans. Served with the private link's own headers (no referrer); the
 * page's fetch() calls still carry our Origin.
 */
export function lockedLinkPage(nonce: string, v: LockedLinkView): string {
  const back = "/account?claim=1";
  const s = v.signedIn;
  let acts: string;
  if (!s) {
    acts = `<div class="ways">
${providerButtons(v.providers, back)}
<a class="btn prov green" href="/login${q(back)}"><span>Sign in</span></a><a class="btn prov ghost" href="/signup${q(back)}"><span>Create an account</span></a>
</div>
<p class="opt">Then add this app to your account. It keeps its key and its data.</p>`;
  } else if (v.owner === "other") {
    acts = `<p class="lead">This app is in another GenClass account.</p><div class="acts"><a class="btn ghost" href="/account">Your apps</a></div>`;
  } else if (v.owner === "none") {
    acts = `<div class="ways"><button class="btn prov green" id="claim" type="button"><span>Add to my account</span></button>
<p class="err" id="err" role="alert"></p></div>
${s.open ? '<p class="opt">The app keeps its key and its data.</p>' : '<p class="opt"><a href="/account/billing">See plans</a></p>'}`;
  } else {
    acts = `<div class="acts"><a class="btn green" href="/account/billing">See plans</a></div>`;
  }
  const inner = `
<div class="eb">${esc(v.name)}</div>
<h1>This app's plan has no dashboard.</h1>
<p class="lead">See the plans to open it.</p>
${acts}
<p class="swap">Keep this link private.</p>
<script type="application/json" id="cfg">${embed({ signedIn: !!s })}</script>`;
  const script = `
(function(){
  var secret = location.pathname.split("/").filter(Boolean)[1] || "";
  var cfg = JSON.parse(document.getElementById("cfg").textContent);
  // signed out: keep the link in this tab for the way back from signing in (/account?claim=1), never on a server
  if (!cfg.signedIn) { try { sessionStorage.setItem("gc.claim", secret); } catch (e) {} return; }
  var err = document.getElementById("err");
  var claim = document.getElementById("claim");
  if (claim) claim.addEventListener("click", function(){
    err.textContent = ""; gcBusy(claim, true, "Adding...");
    gcPost("/api/account/projects/claim", { secret: secret }).then(function(j){
      location.href = "/account/apps/" + encodeURIComponent(j.project.id);
    }, function(e){ err.textContent = gcWhy(e); gcBusy(claim, false); });
  });
})();`;
  return shell(nonce, `${v.name} | GenClass`, `<style nonce="${nonce}">${ACCOUNT_CSS}</style><div class="auth">${LOGO}${inner}</div>`, CLIENT_JS + script, { bare: true, mesh: true });
}
