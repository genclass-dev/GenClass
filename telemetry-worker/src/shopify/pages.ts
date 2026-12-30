// GenClass for Shopify: the pages. Owner: the collector.
//
// Two kinds:
// - In the Shopify admin (appPage, bouncePage, errorPage): App Bridge first in <head> (Shopify's requirement), then
//   Polaris web components, so the app looks like the admin around it. Home is the setup (three steps, the second the
//   only click a merchant makes) and then the store's health at a glance; Dashboard frames GenClass's own dashboard;
//   Settings is what the storefront runs; Plan is the store's plan, charged through Shopify (src/shopify/billing.ts). Their scripts call /shopify/api/* with a fresh session token, and read the
//   store's own private-link endpoints (/api/projects/<secret>...) as the framed dashboard does.
// - On genclass.dev itself (landingPage, connectPage): the account pages' look (account-pages.ts ACCOUNT_CSS).
// Plain words, no gradients, no em dashes. Plans are sold only on the Plan page and only through Shopify Billing (an
// App Store app charges only through Shopify): nothing here links to GenClass's own plans.
import { ACCOUNT_CSS, CLIENT_JS } from "../account-pages.js";
import { embed, esc } from "../escape.js";
import { markSvg } from "../mark.js";
import { LOGO, shell } from "../pages.js";
import { STORE_CLUKS_CSS, STORE_CLUKS_JS, storeCluksHtml } from "./cluks-ui.js";
import { LIVE_CSS, LIVE_JS, liveHtml } from "./live-ui.js";
import { CUSTOM, dayWords, offerWords, planLines, priceWords, STORE_PLANS, type StoreBilling, type StoreDeal, type StorePlan } from "./billing.js";
import type { Settings } from "./store.js";

const APP_BRIDGE = "https://cdn.shopify.com/shopifycloud/app-bridge.js";
const POLARIS = "https://cdn.shopify.com/shopifycloud/polaris-2.js";

export interface AppView {
  kind: "home" | "dashboard" | "settings" | "live" | "plan";
  apiKey: string;
  shop: string;
  name: string;
  domain: string;
  token: string;
  /** The private dashboard secret, or null when the link no longer opens this app. */
  secret: string | null;
  firstEvent: string | null;
  lastEvent: string | null;
  settings: Settings;
  activateUrl: string;
  /** The app's page on genclass.dev when a GenClass account holds it. */
  accountUrl: string | null;
  origin: string;
  idToken: string;
  /** The admin's own query to keep on links inside the app (shop, host, embedded, locale), without the token. */
  query: string;
  /** Paid plans are on sale (SHOPIFY_PLANS = "on"): the Plan page, its link and Home's plan card. Off: the app is free, no price anywhere. */
  plans: boolean;
  /** Home: the store's plan as its app's row has it. */
  storePlan?: StorePlan;
  /** Home: the store's pilot, offer or Custom plan (billing.ts storeDeal), whether or not plans are on sale. */
  deal?: StoreDeal;
  /** Plan: what Shopify says the store has now (Free when it did not answer: billingKnown false). */
  billing?: StoreBilling;
  billingKnown?: boolean;
  /** Plan: the trial days a new plan would start with. */
  trialLeft?: number;
  /** Plan: back from Shopify's page for approving a charge (charge_id in the query). */
  returned?: boolean;
}

/** The admin page's head: App Bridge before any other script, then Polaris. */
function head(nonce: string, apiKey: string, title: string, css: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="shopify-api-key" content="${esc(apiKey)}">
<script nonce="${nonce}" src="${APP_BRIDGE}"></script>
<script nonce="${nonce}" src="${POLARIS}"></script>
<title>${esc(title)}</title>
<style>${BASE_CSS}${css}${STORE_CLUKS_CSS}</style>
</head>`;
}

/** Cluks's button and panel, the page's settings and its scripts: the end of every admin page. */
function tail(nonce: string, v: AppView, js: string, panel = storeCluksHtml(markSvg(18))): string {
  return `${panel}
${cfgScript(v)}
<script nonce="${nonce}">${API_JS}${STORE_CLUKS_JS}${js}${FRAME_JS}</script>
</body>
</html>`;
}

/** Links inside the app keep the store's query (shop, host, embedded) so the server can ask App Bridge for a token. */
function nav(q: string, plans: boolean): string {
  return `<s-app-nav><s-link href="/shopify${q}" rel="home">Home</s-link><s-link href="/shopify/live${q}">Live view</s-link><s-link href="/shopify/dashboard${q}">Dashboard</s-link><s-link href="/shopify/settings${q}">Settings</s-link>${plans ? `<s-link href="/shopify/plan${q}">Plan</s-link>` : ""}</s-app-nav>`;
}

const BASE_CSS = `
:root{--ink:#303030;--sub:#616161;--line:#e3e3e3;--ok:#29845a;--okbg:#cdfee1;--warn:#8a6116;--warnbg:#fff1e3;--bad:#8e1f0b;--badbg:#fee9e8}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"San Francisco","Segoe UI",Roboto,"Helvetica Neue",sans-serif;color:var(--ink);font-size:13px;line-height:20px;background:#f1f1f1}
.gc-mark{display:inline-flex;align-items:center;justify-content:center;width:40px;height:40px;border-radius:10px;background:#0c0e12;color:#fff;flex:none}
.gc-sub{color:var(--sub)}
.gc-ink{color:var(--ink);font-weight:600}
.gc-row{display:flex;align-items:center;gap:12px}
.gc-grow{flex:1;min-width:0}
.gc-h{font-size:16px;font-weight:650;line-height:24px;margin:0}
.gc-pill{display:inline-flex;align-items:center;gap:6px;border-radius:8px;padding:2px 8px;font-weight:550;font-size:12px;background:#ebebeb;color:var(--ink)}
.gc-pill i{width:7px;height:7px;border-radius:50%;background:#8a8a8a}
.gc-pill.live{background:var(--okbg);color:#0c5132}
.gc-pill.live i{background:var(--ok);animation:gcp 1.6s ease-in-out infinite}
.gc-pill.wait{background:var(--warnbg);color:var(--warn)}
.gc-pill.wait i{background:#d4a017}
@keyframes gcp{0%,100%{opacity:1}50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.gc-pill.live i{animation:none}}
.gc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;border:0;border-radius:8px;padding:6px 12px;font:inherit;font-weight:550;cursor:pointer;text-decoration:none;background:#303030;color:#fff;box-shadow:inset 0 -1px 0 #000,inset 0 1px 0 rgba(255,255,255,.2)}
.gc-btn:hover{background:#1a1a1a}
.gc-btn.sec{background:#fff;color:var(--ink);box-shadow:inset 0 -1px 0 #b5b5b5,0 0 0 1px #e3e3e3}
.gc-btn.sec:hover{background:#f7f7f7}
.gc-btn[disabled]{opacity:.55;cursor:default}
.hidden{display:none!important}
`;

const HOME_CSS = `
.gc-wrap{display:grid;gap:16px}
.gc-prog{height:6px;border-radius:3px;background:#e3e3e3;overflow:hidden;margin:10px 0 4px}
.gc-prog b{display:block;height:100%;background:var(--ok);border-radius:3px;transition:width .4s}
.gc-steps{list-style:none;margin:8px 0 0;padding:0}
.gc-step{display:flex;gap:12px;padding:12px 0;border-top:1px solid var(--line)}
.gc-step:first-child{border-top:0}
.gc-dot{width:22px;height:22px;border-radius:50%;border:1.5px dashed #8a8a8a;flex:none;display:flex;align-items:center;justify-content:center;margin-top:1px}
.gc-dot svg{visibility:hidden}
.gc-step.done .gc-dot{border:0;background:var(--ok);color:#fff}
.gc-step.done .gc-dot svg{visibility:visible}
.gc-step.now .gc-dot{border:2px solid #303030}
.gc-step .t{font-weight:650}
.gc-step .d{color:var(--sub);margin:2px 0 8px}
.gc-step.done .d,.gc-step.done .acts{display:none}
.gc-acts{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.gc-wait{display:inline-flex;align-items:center;gap:8px;color:var(--sub)}
.gc-spin{width:14px;height:14px;border:2px solid #d4d4d4;border-top-color:#303030;border-radius:50%;animation:gcs .8s linear infinite}
@keyframes gcs{to{transform:rotate(360deg)}}
.gc-tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
@media (max-width:760px){.gc-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
.gc-tile{background:#fff;border-radius:12px;padding:14px 16px;box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(26,26,26,.06)}
.gc-tile .l{color:var(--sub);font-weight:550}
.gc-tile .n{font-size:24px;line-height:32px;font-weight:700;margin-top:2px;font-variant-numeric:tabular-nums}
.gc-tile .n.ok{color:var(--ok)}
.gc-tile svg{display:block;width:100%;height:28px;margin-top:6px}
.gc-tile .n:empty::before,.gc-skel i{content:"";display:block;height:20px;width:56px;margin:6px 0;border-radius:6px;background:linear-gradient(90deg,#ececec 25%,#f6f6f6 50%,#ececec 75%);background-size:200% 100%;animation:gcsh 1.2s ease-in-out infinite}
.gc-skel{display:flex;justify-content:space-between;gap:12px;padding:8px 0}.gc-skel i{height:12px;margin:4px 0}
@keyframes gcsh{0%{background-position:100% 0}100%{background-position:-100% 0}}
@media (prefers-reduced-motion:reduce){.gc-tile .n:empty::before,.gc-skel i{animation:none}}
.gc-list{list-style:none;margin:0;padding:0}
.gc-list li{display:flex;gap:10px;align-items:center;padding:10px 0;border-top:1px solid var(--line)}
.gc-list li:first-child{border-top:0}
.gc-list .w{flex:1;min-width:0}
.gc-list .w b{display:block;font-weight:600}
.gc-list .w span{color:var(--sub);display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.gc-tag{border-radius:8px;padding:1px 8px;font-size:12px;font-weight:550;white-space:nowrap}
.gc-tag.fix{background:var(--okbg);color:#0c5132}
.gc-tag.find{background:var(--warnbg);color:var(--warn)}
.gc-tag.bad{background:var(--badbg);color:var(--bad)}
.gc-links{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
@media (max-width:760px){.gc-links{grid-template-columns:1fr}}
.gc-link{display:block;text-decoration:none;color:inherit;background:#fff;border-radius:12px;padding:14px 16px;box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(26,26,26,.06)}
.gc-link:hover{box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px #8a8a8a}
.gc-link b{display:block;font-weight:650}
.gc-link span{color:var(--sub)}
.gc-empty{color:var(--sub);padding:8px 0}
`;

const SETTINGS_CSS = `
.gc-modes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:4px}
@media (max-width:760px){.gc-modes{grid-template-columns:1fr}}
.gc-mode{position:relative;display:block;border-radius:10px;padding:12px 14px;box-shadow:0 0 0 1px var(--line);cursor:pointer;background:#fff}
.gc-mode input{position:absolute;opacity:0;pointer-events:none}
.gc-mode b{display:block;font-weight:650}
.gc-mode span{display:block;color:var(--sub);margin-top:2px}
.gc-mode em{font-style:normal;font-size:12px;font-weight:550;color:#0c5132;background:var(--okbg);border-radius:6px;padding:0 6px;margin-left:6px}
.gc-mode:has(input:checked){box-shadow:0 0 0 2px #303030}
.gc-mode:has(input:focus-visible){outline:2px solid #005bd3;outline-offset:2px}
.gc-opt{display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-top:1px solid var(--line)}
.gc-opt:first-child{border-top:0}
.gc-opt .w{flex:1}
.gc-opt .w b{display:block;font-weight:600}
.gc-opt .w span{color:var(--sub)}
.gc-sw{position:relative;width:36px;height:20px;flex:none;margin-top:2px}
.gc-sw input{position:absolute;inset:0;opacity:0;margin:0;cursor:pointer;z-index:1}
.gc-sw i{position:absolute;inset:0;border-radius:10px;background:#cccccc;transition:background .15s}
.gc-sw i:after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.3);transition:transform .15s}
.gc-sw input:checked+i{background:#303030}
.gc-sw input:checked+i:after{transform:translateX(16px)}
.gc-sw input:focus-visible+i{outline:2px solid #005bd3;outline-offset:2px}
.gc-bar{display:flex;gap:8px;justify-content:flex-end;align-items:center;margin-top:4px}
`;

const DASH_CSS = `
html,body{height:100%;overflow:hidden;background:#fff}
.gc-frame{position:fixed;inset:0;width:100%;height:100%;border:0;opacity:0;transition:opacity .2s ease}
.gc-frame.in{opacity:1}
.gc-load{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;gap:10px;color:var(--sub);font-weight:550}
.gc-spin{width:16px;height:16px;border-radius:50%;border:2px solid #d4d4d4;border-top-color:#303030;animation:gcs .8s linear infinite}
@keyframes gcs{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.gc-spin{animation:none}.gc-frame{transition:none}}
.gc-gone{max-width:560px;margin:48px auto;padding:0 16px}
`;

/**
 * The script every admin page shares: the session token on API calls, toasts, and links inside the app. A link to
 * another page of the app opens with a fresh session token from App Bridge, so the page loads in one step (without
 * one the server answers with tokenPage, a second step). The token is taken out of the address once the page has it.
 */
export const API_JS = `
var CFG = JSON.parse(document.getElementById("cfg").textContent);
(function(){
  try { var u = new URL(location.href); if (u.searchParams.has("id_token")) { u.searchParams.delete("id_token"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } } catch (e) {}
  var APP = /^\\/shopify(\\/(live|dashboard|settings|plan))?(\\?|#|$)/;
  function go(href){
    var t = (window.shopify && shopify.idToken) ? shopify.idToken() : Promise.reject(new Error("no App Bridge"));
    Promise.resolve(t).then(function(tok){ var u = new URL(href, location.href); u.searchParams.set("id_token", tok); location.assign(u.pathname + u.search + u.hash); }, function(){ location.assign(href); });
  }
  window.gcGo = go;
  document.addEventListener("click", function(e){
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var path = e.composedPath ? e.composedPath() : [e.target];
    for (var i = 0; i < path.length; i++) {
      var n = path[i], tag = n && n.tagName ? n.tagName.toLowerCase() : "";
      if (tag !== "a" && tag !== "s-link" && tag !== "s-button" && tag !== "s-clickable") continue;
      var href = n.getAttribute("href"), tg = n.getAttribute("target");
      if (!href || (tg && tg !== "_self") || !APP.test(href)) return;
      e.preventDefault(); e.stopImmediatePropagation(); go(href); return;
    }
  }, true);
})();
function gcApi(path, method, body){
  var tok = (window.shopify && shopify.idToken) ? shopify.idToken() : Promise.resolve(CFG.idToken);
  return Promise.resolve(tok).then(function(t){
    return fetch(path, { method: method || "GET", headers: { authorization: "Bearer " + t, "content-type": "application/json", accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  }).then(function(r){ return r.json().catch(function(){ return {}; }).then(function(j){ if (!r.ok) throw new Error((j && j.error) || ("HTTP " + r.status)); return j; }); });
}
function gcToast(msg, err){ try { shopify.toast.show(msg, err ? { isError: true } : undefined); } catch (e) {} }
function gcAgo(iso){
  var s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 90) return "just now"; if (s < 5400) return Math.round(s / 60) + " min ago";
  if (s < 129600) return Math.round(s / 3600) + " h ago"; return Math.round(s / 86400) + " days ago";
}
function gcEl(tag, cls, text){ var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
`;

/**
 * The framed dashboard (#dash, data-src) starts loading once this page has: the admin keeps an app's page hidden until
 * its load event, which would otherwise wait for the whole dashboard inside it. The frame fades in when it is ready.
 */
export const FRAME_JS = `
(function(){
  var f = document.getElementById("dash"); if (!f) return;
  f.addEventListener("load", function(){ if (f.getAttribute("src")) f.classList.add("in"); });
  function go(){ if (!f.getAttribute("src") && f.getAttribute("data-src")) f.setAttribute("src", f.getAttribute("data-src")); }
  if (document.readyState === "complete") setTimeout(go, 0); else window.addEventListener("load", function(){ setTimeout(go, 0); }, { once: true });
})();
`;

function cfgScript(v: AppView, extra: Record<string, unknown> = {}): string {
  return `<script type="application/json" id="cfg">${embed({
    shop: v.shop,
    name: v.name,
    domain: v.domain,
    secret: v.secret,
    firstEvent: v.firstEvent,
    lastEvent: v.lastEvent,
    activateUrl: v.activateUrl,
    accountUrl: v.accountUrl,
    idToken: v.idToken,
    settings: v.settings,
    kind: v.kind,
    query: v.query,
    ...extra,
  })}</script>`;
}

/** The query every link inside the app carries, escaped for an attribute. */
function appQuery(v: AppView): string {
  return esc(v.query);
}

const live = (last: string | null): boolean => !!last && Date.now() - Date.parse(last) < 15 * 60_000;

/** One of the three admin pages. */
export function appPage(nonce: string, v: AppView): string {
  if (v.kind === "live") return livePage(nonce, v);
  if (v.kind === "dashboard") return dashboardFrame(nonce, v);
  if (v.kind === "settings") return settingsPage(nonce, v);
  if (v.kind === "plan" && v.plans) return planPage(nonce, v);
  return homePage(nonce, v);
}

const CHECK = `<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8.2 13.6 4.6 10l-1.2 1.2 4.8 4.8 9-9-1.2-1.2z"/></svg>`;

function homePage(nonce: string, v: AppView): string {
  const q = appQuery(v);
  const started = !!v.firstEvent;
  const pill = started
    ? live(v.lastEvent)
      ? `<span class="gc-pill live" id="pill"><i></i>Live</span>`
      : `<span class="gc-pill" id="pill"><i></i>Quiet</span>`
    : `<span class="gc-pill wait" id="pill"><i></i>Setting up</span>`;
  const view = (id: string, title: string, desc: string) => `<a class="gc-link" href="/shopify/dashboard${q}&amp;view=${id}"><b>${title}</b><span>${desc}</span></a>`;
  return `${head(nonce, v.apiKey, "GenClass", HOME_CSS)}
<body>
${nav(q, v.plans)}
<s-page heading="GenClass">
<s-button slot="primary-action" variant="primary" href="/shopify/live${q}">Live view</s-button>
<s-button slot="secondary-actions" href="/shopify/dashboard${q}">Dashboard</s-button>
<s-button slot="secondary-actions" href="/shopify/settings${q}">Settings</s-button>
<div class="gc-wrap">

<s-section>
<div class="gc-row">
<span class="gc-mark">${markSvg(24)}</span>
<div class="gc-grow"><p class="gc-h">${esc(v.name)}</p><span class="gc-sub">GenClass finds what breaks for your shoppers, like an add to cart that fails, a price that goes stale or a page that breaks on a phone, and fixes it while they shop.</span></div>
${pill}
</div>
</s-section>

<s-section heading="Set up GenClass" id="setup"${started ? ' class="hidden"' : ""}>
<div class="gc-row"><span class="gc-sub gc-grow" id="progt">1 of 3 done</span></div>
<div class="gc-prog" aria-hidden="true"><b id="prog" style="width:33%"></b></div>
<ol class="gc-steps">
<li class="gc-step done" id="s1"><span class="gc-dot">${CHECK}</span><div class="gc-grow"><div class="t">GenClass app made for your store</div><div class="d">Done for you when you installed.</div></div></li>
<li class="gc-step now" id="s2"><span class="gc-dot">${CHECK}</span><div class="gc-grow"><div class="t">Turn on GenClass in your theme</div>
<div class="d">One click opens your theme editor with GenClass switched on. Press Save there, then come back.</div>
<div class="gc-acts acts"><button class="gc-btn" type="button" id="activate">Turn on GenClass</button><button class="gc-btn sec" type="button" id="recheck">I turned it on</button></div></div></li>
<li class="gc-step" id="s3"><span class="gc-dot">${CHECK}</span><div class="gc-grow"><div class="t">See your first visit</div>
<div class="d">Open your store once. GenClass shows up here the moment the page loads.</div>
<div class="gc-acts acts"><a class="gc-btn sec" id="visit" href="https://${esc(v.domain)}/" target="_blank" rel="noopener">Open your store</a><span class="gc-wait"><span class="gc-spin" aria-hidden="true"></span>Waiting for the first visit</span></div></div></li>
</ol>
</s-section>

<s-banner tone="warning" heading="GenClass is off in your theme" id="offbanner" class="hidden">Shoppers are not covered until it is on. <a href="#" id="activate2">Turn it on</a></s-banner>

<div id="health"${started ? "" : ' class="hidden"'}>
<div class="gc-row" style="margin:0 0 8px"><p class="gc-h gc-grow">Last 7 days</p><span class="gc-sub" id="updated"></span></div>
<div class="gc-tiles">
<div class="gc-tile"><div class="l">Page loads</div><div class="n" id="t-loads"></div><svg id="spark" viewBox="0 0 100 28" preserveAspectRatio="none" aria-hidden="true"></svg></div>
<div class="gc-tile"><div class="l">Problems found</div><div class="n" id="t-found"></div></div>
<div class="gc-tile"><div class="l">Fixed while shopping</div><div class="n ok" id="t-fixed"></div></div>
<div class="gc-tile"><div class="l">Layout issues</div><div class="n" id="t-checks"></div></div>
</div>
</div>

<s-section heading="What GenClass saw" id="recent-s"${started ? "" : ' class="hidden"'}>
<ul class="gc-list wait" id="recent"><li class="gc-skel"><i style="width:46%"></i><i style="width:22%"></i></li><li class="gc-skel"><i style="width:58%"></i><i style="width:18%"></i></li></ul>
<div class="gc-empty hidden" id="recent-empty">Nothing went wrong for your shoppers this week.</div>
</s-section>

<s-section heading="What Cluks found in your recordings" id="ins-s"${started ? "" : ' class="hidden"'}>
<div id="ins"><p class="gc-sub">Going through your store's recordings...</p></div>
<div class="gc-acts" style="margin-top:12px"><a class="gc-btn" href="/shopify/live${q}">Go through them in the Live view</a><button class="gc-btn sec" type="button" id="ask-first">Ask Cluks what to fix first</button></div>
</s-section>

<div class="gc-links">
<a class="gc-link" href="/shopify/live${q}"><b>Live view</b><span>Your shoppers' screens right now, with Cluks beside them.</span></a>
${view("recordings", "Recordings", "Replay a shopper's visit, step by step.")}
${view("heat", "Heatmap", "Where shoppers click, and where they stop.")}
${view("found", "Problems", "Every problem, worst first.")}
${view("visits", "Visitors", "Where shoppers come from, and where they leave.")}
${view("health-s", "Speed and errors", "How fast your pages load, and what fails.")}
</div>

<s-section heading="Store security">
<div class="gc-row"><span class="gc-sub gc-grow" id="sec-t">Checks what your store's pages show about the software they run against known, exploited security holes.</span><button class="gc-btn sec" type="button" id="sec">Check now</button></div>
<ul class="gc-list hidden" id="sec-list" style="margin-top:8px"></ul>
</s-section>

${dealCard(v)}${
    v.plans && !hasDeal(v.deal)
      ? `<s-section heading="Your plan">
<div class="gc-row"><span class="gc-sub gc-grow"><b class="gc-ink">${esc(v.storePlan?.name ?? "Free")}</b>: ${esc(planLines(v.storePlan ?? STORE_PLANS[0]!).join(", "))}.</span><a class="gc-btn sec" href="/shopify/plan${q}">${v.storePlan && v.storePlan.id !== "free" ? "Change plan" : "See plans"}</a></div>
</s-section>
`
      : ""
  }
<s-section heading="Your GenClass account">
<div class="gc-row"><span class="gc-sub gc-grow" id="acct-t">${
    v.accountUrl
      ? "This store is in your GenClass account: email reports, your team and the tools for coding agents work there too."
      : "Optional. Add this store to a GenClass account for email reports, your team and the tools for coding agents. Everything here keeps working either way."
  }</span><button class="gc-btn sec" type="button" id="acct">${v.accountUrl ? "Open in GenClass" : "Add to my GenClass account"}</button></div>
</s-section>

</div>
</s-page>
${tail(nonce, v, HOME_JS + DEAL_JS)}`;
}

const hasDeal = (d: StoreDeal | undefined): d is StoreDeal => !!d && (!!d.pilotUntil || !!d.offer || !!d.custom);

/**
 * Home's "Your plan" for a store GenClass made a deal with (billing.ts storeDeal): its pilot, its own offer with
 * Accept (Shopify's approval page), or its Custom plan with Cancel. Shown only to that store; no other price.
 */
function dealCard(v: AppView): string {
  const d = v.deal;
  if (!hasDeal(d)) return "";
  const gives = esc(planLines(CUSTOM).map((l, i) => (i ? l.charAt(0).toLowerCase() + l.slice(1) : l)).join(", "));
  const rows: string[] = [];
  if (d.custom) {
    const price = d.offer ? `${esc(offerWords({ cents: d.offer.cents, days: 0 }))}, billed` : "Billed";
    const when = d.custom.renews ? ` Next bill ${esc(dayWords(d.custom.renews))}.` : "";
    rows.push(`<div class="gc-row"><span class="gc-sub gc-grow"><b class="gc-ink">Custom</b>: ${gives}. ${price} by Shopify on your Shopify invoice${d.custom.trialing ? ", after your free days" : ""}.${when}</span><button class="gc-btn sec" type="button" id="offer-cancel">Cancel plan</button></div>`);
  } else {
    if (d.pilotUntil) rows.push(`<div class="gc-row"><span class="gc-sub gc-grow"><b class="gc-ink">Pilot</b>: ${gives}, free until ${esc(dayWords(d.pilotUntil))}.</span></div>`);
    if (d.offer)
      rows.push(
        `<div class="gc-row"><span class="gc-sub gc-grow"><b class="gc-ink">${d.pilotUntil ? "After the pilot" : "Your offer"}</b>: ${gives}, for ${esc(offerWords(d.offer))}. Shopify bills it on your Shopify invoice. Cancel any time here.</span><button class="gc-btn" type="button" id="offer-accept">Accept</button></div>`,
      );
  }
  return `<s-section heading="Your plan">
<div id="deal" data-on="${d.custom ? "1" : ""}" data-returned="${v.returned ? "1" : ""}">
${rows.join("\n")}
</div>
</s-section>
`;
}

const HOME_JS = `
(function(){
  var started = !!CFG.firstEvent, secret = CFG.secret;
  function $(id){ return document.getElementById(id); }
  function setStep(n){
    // n: how many steps are done (1, 2 or 3)
    ["s1","s2","s3"].forEach(function(id, i){ var el = $(id); el.classList.toggle("done", i < n); el.classList.toggle("now", i === n); });
    $("progt").textContent = Math.min(n, 3) + " of 3 done"; $("prog").style.width = Math.round(Math.min(n, 3) / 3 * 100) + "%";
  }
  var embedOn = null;
  function activate(e){ if (e) e.preventDefault(); window.open(CFG.activateUrl, "_top"); }
  $("activate").addEventListener("click", activate);
  $("activate2").addEventListener("click", activate);
  // whether the embed is on in the live theme: App Bridge reads it, no scope needed
  function checkEmbed(){
    if (!(window.shopify && shopify.app && shopify.app.extensions)) return Promise.resolve(null);
    return shopify.app.extensions().then(function(list){
      var on = false, seen = false;
      (list || []).forEach(function(x){
        if (x.type !== "theme_app_extension") return;
        seen = true;
        (x.activations || []).forEach(function(a){ if (a.handle === "genclass" && a.status === "active") on = true; });
      });
      return seen ? on : null;
    }).catch(function(){ return null; });
  }
  function refreshSetup(){
    return checkEmbed().then(function(on){
      embedOn = on;
      if (!started) setStep(on ? 2 : 1);
      $("offbanner").classList.toggle("hidden", !(started && on === false));
    });
  }
  $("recheck").addEventListener("click", function(){
    refreshSetup().then(function(){ if (embedOn === false) gcToast("GenClass is still off in your live theme. Press Save in the theme editor.", true); else if (embedOn) gcToast("GenClass is on"); else gcToast("Open your store once. The first visit shows GenClass is on."); });
  });
  refreshSetup();
  document.addEventListener("visibilitychange", function(){ if (!document.hidden) refreshSetup(); });

  // the first visit: the private link's status, every 4 s until it arrives
  function poll(){
    if (started || !secret) return;
    fetch("/api/projects/" + encodeURIComponent(secret) + "/status", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(j){
        if (j && j.firstEvent) { started = true; CFG.lastEvent = j.lastEvent; setStep(3); gcToast("First visit received. GenClass is live."); setTimeout(showHealth, 900); }
        else setTimeout(poll, 4000);
      }, function(){ setTimeout(poll, 8000); });
  }
  if (!started) poll();

  function nice(s){ s = String(s || "").replace(/[-_]+/g, " ").trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : "Problem"; }
  function spark(series){
    var svg = $("spark"), vals = series.map(function(p){ return p.sessions || 0; }), max = Math.max.apply(null, vals.concat([1]));
    if (vals.length < 2) return;
    var pts = vals.map(function(x, i){ return (i / (vals.length - 1) * 100).toFixed(1) + "," + (26 - x / max * 24).toFixed(1); }).join(" ");
    svg.innerHTML = '<polyline fill="none" stroke="#29845a" stroke-width="1.6" vector-effect="non-scaling-stroke" points="' + pts + '"/>';
  }
  // Cluks's suggestions from the recordings (src/shopify/cluks-ui.ts ckInsights)
  function showInsights(refresh){
    $("ins-s").classList.remove("hidden");
    if (!window.ckInsights) return;
    var box = $("ins");
    if (refresh) { box.textContent = ""; box.appendChild(gcEl("p", "gc-sub", "Cluks is going through your recordings again. This takes about a minute.")); }
    window.ckInsights.load(!!refresh).then(function(j){ box.textContent = ""; box.appendChild(window.ckInsights.cards(j, function(){ showInsights(true); })); });
  }
  $("ask-first").addEventListener("click", function(){ if (window.gcCluks) gcCluks.ask("What should I fix first on my store?"); });
  function showHealth(){
    $("setup").classList.add("hidden");
    $("health").classList.remove("hidden");
    $("recent-s").classList.remove("hidden");
    CFG.firstEvent = CFG.firstEvent || new Date().toISOString();
    showInsights(false);
    var p = $("pill"); p.className = "gc-pill live"; p.lastChild.textContent = "Live";
    if (!secret) return;
    fetch("/api/projects/" + encodeURIComponent(secret) + "?range=7d", { headers: { accept: "application/json" }, cache: "no-store" })
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(s){
        if (!s) return;
        var sum = function(k){ return (s.series || []).reduce(function(a, p){ return a + (p[k] || 0); }, 0); };
        var fmt = function(n){ return Number(n).toLocaleString(); };
        $("t-loads").textContent = fmt(sum("sessions"));
        $("t-found").textContent = fmt(sum("detections"));
        $("t-fixed").textContent = fmt(sum("acted"));
        $("t-checks").textContent = fmt(sum("checks"));
        spark(s.series || []);
        $("updated").textContent = s.lastEvent ? "Last visit " + gcAgo(s.lastEvent) : "";
        if (!live(s.lastEvent)) { var pp = $("pill"); pp.className = "gc-pill"; pp.lastChild.textContent = "Quiet"; }
        var list = $("recent"); list.textContent = ""; list.classList.remove("wait"); list.classList.toggle("hidden", !(s.recent || []).length);
        (s.recent || []).slice(0, 6).forEach(function(r){
          var li = gcEl("li"), w = gcEl("div", "w");
          w.appendChild(gcEl("b", null, nice(r.diagnosis || r.trigger)));
          w.appendChild(gcEl("span", null, (r.route || "a page") + (r.t ? " \\u00b7 " + gcAgo(r.t) : "")));
          li.appendChild(w);
          var fixed = r.acted === true || r.acted === 1;
          li.appendChild(gcEl("span", "gc-tag " + (fixed ? "fix" : "find"), fixed ? "Fixed" : "Found"));
          list.appendChild(li);
        });
        $("recent-empty").classList.toggle("hidden", !!(s.recent || []).length);
      }).catch(function(){ var l = $("recent"); l.textContent = ""; l.classList.add("hidden"); ["t-loads", "t-found", "t-fixed", "t-checks"].forEach(function(id){ if (!$(id).textContent) $(id).textContent = "-"; }); });
  }
  function live(last){ return !!last && Date.now() - Date.parse(last) < 15 * 60000; }
  if (started) showHealth();

  // the store's security, on the button only (it reads the store's pages)
  $("sec").addEventListener("click", function(){
    var b = $("sec"); b.disabled = true; b.textContent = "Checking...";
    gcApi("/shopify/api/security", "POST").then(function(j){
      var f = j.findings || [], now = f.filter(function(x){ return x.band === "Act now"; });
      $("sec-t").textContent = !f.length ? "No known security holes in what " + CFG.domain + " shows." : now.length ? now.length + " to fix now, " + (f.length - now.length) + " to watch." : f.length + " to watch, none urgent.";
      var list = $("sec-list"); list.textContent = "";
      f.slice(0, 5).forEach(function(x){
        var li = gcEl("li"), w = gcEl("div", "w");
        w.appendChild(gcEl("b", null, x.title || x.name || x.id));
        w.appendChild(gcEl("span", null, x.component || x.product || x.id || ""));
        li.appendChild(w); li.appendChild(gcEl("span", "gc-tag " + (x.band === "Act now" ? "bad" : "find"), x.band || "Watch"));
        list.appendChild(li);
      });
      list.classList.toggle("hidden", !f.length);
      b.textContent = "Check again"; b.disabled = false;
    }, function(e){ gcToast(e.message, true); b.textContent = "Check now"; b.disabled = false; });
  });

  // the store in a GenClass account: opens genclass.dev in a new tab, where the account is
  $("acct").addEventListener("click", function(){
    if (CFG.accountUrl) { window.open(CFG.accountUrl, "_blank", "noopener"); return; }
    var b = $("acct"), w = window.open("about:blank", "_blank");
    b.disabled = true;
    gcApi("/shopify/api/connect", "POST").then(function(j){
      b.disabled = false;
      if (w) w.location.href = j.url; else window.open(j.url, "_blank");
    }, function(e){ b.disabled = false; if (w) w.close(); gcToast(e.message, true); });
  });
})();`;

function settingsPage(nonce: string, v: AppView): string {
  const q = appQuery(v);
  const s = v.settings;
  const mode = (id: string, title: string, desc: string, rec = false) =>
    `<label class="gc-mode"><input type="radio" name="mode" value="${id}"${s.mode === id ? " checked" : ""}><b>${title}${rec ? "<em>Recommended</em>" : ""}</b><span>${desc}</span></label>`;
  const opt = (id: keyof Settings, title: string, desc: string) =>
    `<div class="gc-opt"><div class="w"><b id="l-${id}">${title}</b><span>${desc}</span></div><span class="gc-sw"><input type="checkbox" id="${id}" aria-labelledby="l-${id}"${s[id] ? " checked" : ""}><i></i></span></div>`;
  return `${head(nonce, v.apiKey, "Settings | GenClass", SETTINGS_CSS)}
<body>
${nav(q, v.plans)}
<s-page heading="Settings">
<s-section heading="What GenClass does">
<div class="gc-modes" role="radiogroup" aria-label="What GenClass does">
${mode("heal", "Fix live", "Stops double add to carts and stale prices, retries a failed request and rolls back a bad change.", true)}
${mode("guard", "Prevent", "Stops the problems it is sure of, like a double submit. Never retries.")}
${mode("observe", "Watch only", "Reports problems and changes nothing on your store.")}
</div>
</s-section>
<s-section heading="On your store">
${opt("visual", "Layout checks", "Finds text that is cut off and pages that scroll sideways on a phone. Outside Watch only, it fixes them on the page.")}
${opt("watch", "Recordings and Live Watch", "Replays of visits and the shoppers on your store right now. Typed text, emails and card numbers are never recorded.")}
${opt("analytics", "Visitor analytics", "Where shoppers come from, what they click and where they leave, for the heatmap and funnels.")}
${opt("mask", "Hide all text in recordings", "Recordings show every text as dots. Turn on if your pages show personal details.")}
</s-section>
<s-section heading="Privacy">
<s-paragraph>Recordings and visitor analytics start only once a shopper allows analytics in your store's cookie banner, where one asks. GenClass never records visits from the EU, the EEA, the UK, Switzerland or Quebec, and never runs on Shopify's checkout.</s-paragraph>
</s-section>
<s-section heading="Theme">
<div class="gc-row"><span class="gc-sub gc-grow">GenClass runs from an app embed in your theme. You can turn it off there at any time.</span><button class="gc-btn sec" type="button" id="theme">Open theme editor</button></div>
</s-section>
<div class="gc-bar"><span class="gc-sub hidden" id="saved">Saved. Your store has it on its next page load.</span><button class="gc-btn" type="button" id="save">Save</button></div>
</s-page>
${tail(nonce, v, SETTINGS_JS)}`;
}

const SETTINGS_JS = `
(function(){
  function $(id){ return document.getElementById(id); }
  $("theme").addEventListener("click", function(){ window.open(CFG.activateUrl, "_top"); });
  $("save").addEventListener("click", function(){
    var b = $("save"), m = document.querySelector("input[name=mode]:checked");
    var body = { mode: m ? m.value : "heal", visual: $("visual").checked, watch: $("watch").checked, analytics: $("analytics").checked, mask: $("mask").checked };
    b.disabled = true; b.textContent = "Saving...";
    gcApi("/shopify/api/settings", "PUT", body).then(function(j){
      b.disabled = false; b.textContent = "Save";
      if (j.pushed) { gcToast("Settings saved"); $("saved").classList.remove("hidden"); }
      else gcToast("Saved here, but Shopify did not take it yet. Reload and try again.", true);
    }, function(e){ b.disabled = false; b.textContent = "Save"; gcToast(e.message, true); });
  });
})();`;

const PLAN_CSS = `
.gc-now{display:flex;align-items:flex-start;gap:12px}
.gc-now .gc-grow b{font-size:14px}
.gc-chip{display:inline-block;border-radius:8px;padding:1px 8px;font-size:12px;font-weight:550;background:var(--warnbg);color:var(--warn);margin-left:6px;vertical-align:1px}
.gc-int{display:inline-flex;background:#e3e3e3;border-radius:10px;padding:3px;gap:2px;margin:4px 0 12px}
.gc-int label{position:relative;padding:5px 12px;border-radius:8px;font-weight:550;cursor:pointer;color:var(--sub)}
.gc-int input{position:absolute;opacity:0;pointer-events:none}
.gc-int label:has(input:checked){background:#fff;color:var(--ink);box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(26,26,26,.06)}
.gc-int label:has(input:focus-visible){outline:2px solid #005bd3;outline-offset:1px}
.gc-int em{font-style:normal;font-size:12px;color:#0c5132;margin-left:4px}
.gc-plans{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;margin-bottom:16px}
@media (max-width:760px){.gc-plans{grid-template-columns:1fr}}
.gc-plan{display:flex;flex-direction:column;background:#fff;border-radius:12px;padding:16px;box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(26,26,26,.06)}
.gc-plan.cur{box-shadow:0 0 0 2px #303030}
.gc-plan-h{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:22px}
.gc-plan-h b{font-size:16px;font-weight:650}
.gc-plan-h span{font-size:12px;font-weight:550;color:#0c5132;background:var(--okbg);border-radius:8px;padding:1px 8px}
.gc-plan:not(.cur) .gc-plan-h span{display:none}
.gc-price{margin:10px 0 0;color:var(--sub)}
.gc-price .amt{font-size:28px;line-height:36px;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums;margin-right:4px}
.gc-trial{color:var(--sub);min-height:20px}
.gc-feat{list-style:none;margin:12px 0 16px;padding:12px 0 0;border-top:1px solid var(--line);flex:1}
.gc-feat li{display:flex;gap:8px;padding:3px 0}
.gc-feat svg{flex:none;color:var(--ok);margin-top:3px}
.gc-plan .gc-btn{width:100%;padding:8px 12px}
.gc-plan.cur .gc-btn[disabled]{background:#fff;color:var(--sub);box-shadow:inset 0 0 0 1px var(--line);opacity:1}
.gc-foot{margin-top:4px}
`;

/** "December 26", for dates on the Plan page (UTC). */
const day = (iso: string | null | undefined): string | null => {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" }) : null;
};

/** The Plan page: the store's plan, and the plans it can change to, charged through Shopify (src/shopify/billing.ts). */
function planPage(nonce: string, v: AppView): string {
  const q = appQuery(v);
  const b = v.billing;
  const cur = b?.plan ?? STORE_PLANS[0]!;
  // yearly first for a store that pays nothing yet (the owner, 2026-12-29); a paying store sees how it is billed
  const interval = b?.interval ?? "yearly";
  const trial = Math.max(0, v.trialLeft ?? 0);
  const paid = cur.id !== "free";
  const lines: string[] = [];
  if (paid && b?.trialEnds) lines.push(`Free trial until ${day(b.trialEnds)}. Nothing is billed before then, and nothing at all if you switch to Free first.`);
  else if (paid && b?.renews) lines.push(`Shopify bills it next on ${day(b.renews)}, on your Shopify invoice.`);
  else if (!paid) lines.push(trial > 0 ? `Paid plans start with a ${trial}-day free trial.` : "Choose a paid plan for more recordings, a longer history and more answers from Cluks.");
  const now = `<s-section>
<div class="gc-now"><span class="gc-mark">${markSvg(24)}</span><div class="gc-grow"><b>Your store is on ${esc(cur.name)}${paid ? `, ${esc(priceWords(cur, interval))}` : ""}</b>${
    b?.test ? `<span class="gc-chip">Test charge: nothing is billed</span>` : ""
  }<br><span class="gc-sub">${esc(planLines(cur).join(", "))}.${lines.length ? ` ${esc(lines.join(" "))}` : ""}</span></div></div>
</s-section>`;
  const tick = `<svg viewBox="0 0 20 20" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8.2 13.6 4.6 10l-1.2 1.2 4.8 4.8 9-9-1.2-1.2z"/></svg>`;
  const split = (w: string): [string, string] => {
    const i = w.indexOf(" ");
    return w === "Free" ? ["$0", "a month"] : [w.slice(0, i), w.slice(i + 1)];
  };
  const card = (p: StorePlan): string => {
    const [ma, mp] = split(priceWords(p, "monthly"));
    const [ya, yp] = p.yearly ? split(priceWords(p, "yearly")) : [ma, mp];
    const show = interval === "yearly" && p.yearly ? [ya, yp] : [ma, mp];
    return `<div class="gc-plan${p.id === cur.id ? " cur" : ""}" data-plan="${p.id}" data-name="${esc(p.name)}">
<div class="gc-plan-h"><b>${esc(p.name)}</b><span>Your plan</span></div>
<div class="gc-price"><span class="amt" data-m="${esc(ma)}" data-y="${esc(ya)}">${esc(show[0]!)}</span><span data-m="${esc(mp)}" data-y="${esc(yp)}">${esc(show[1]!)}</span></div>
<div class="gc-trial">${p.trialDays && trial > 0 && !paid ? `${trial}-day free trial` : p.id === "free" ? "Free for good" : ""}</div>
<ul class="gc-feat">${planLines(p).map((l) => `<li>${tick}<span>${esc(l)}</span></li>`).join("")}</ul>
<button class="gc-btn${p.id === "free" ? " sec" : ""}" type="button">${p.id === cur.id ? "Your plan" : "Choose"}</button>
</div>`;
  };
  const cfg = { plan: cur.id, name: cur.name, interval: b?.interval ?? null, trial, returned: !!v.returned };
  return `${head(nonce, v.apiKey, "Plan | GenClass", PLAN_CSS)}
<body>
${nav(q, v.plans)}
<s-page heading="Plan">
${v.billingKnown === false ? `<s-banner tone="warning" heading="Shopify did not answer just now">A plan you just chose may not show yet. Reload the page in a moment.</s-banner>` : ""}
${now}
<div class="gc-int" role="radiogroup" aria-label="How often Shopify bills">
<label><input type="radio" name="interval" value="monthly"${interval === "monthly" ? " checked" : ""}>Monthly</label>
<label><input type="radio" name="interval" value="yearly"${interval === "yearly" ? " checked" : ""}>Yearly<em>2 months free</em></label>
</div>
<div class="gc-plans">
${STORE_PLANS.map(card).join("\n")}
</div>
<s-section>
<s-paragraph>Every plan has the Live view, Cluks, recordings, heatmaps, layout checks, live fixes and the security check. Shopify bills paid plans on your Shopify invoice, in your store's currency. Change or cancel here at any time; removing GenClass from your store ends the plan.</s-paragraph>
</s-section>
</s-page>
<script type="application/json" id="plancfg">${embed(cfg)}</script>
${tail(nonce, v, PLAN_JS)}`;
}

/** Home's deal: Accept opens Shopify's approval page, Cancel plan ends the Custom plan at once. */
const DEAL_JS = `
(function(){
  var box = document.getElementById("deal"); if (!box) return;
  try { var u = new URL(location.href); if (u.searchParams.has("charge_id")) { u.searchParams.delete("charge_id"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } } catch (e) {}
  function act(b, action, busy, done){
    b.addEventListener("click", function(){
      var label = b.textContent; b.disabled = true; b.textContent = busy;
      gcApi("/shopify/api/offer", "POST", { action: action }).then(function(j){
        if (j.url) { window.open(j.url, "_top"); return; }
        gcToast(done); gcGo("/shopify" + CFG.query);
      }, function(err){ b.disabled = false; b.textContent = label; gcToast(err.message, true); });
    });
  }
  var a = document.getElementById("offer-accept"), c = document.getElementById("offer-cancel");
  if (a) act(a, "accept", "Opening Shopify...", "Your plan is on");
  if (c) act(c, "cancel", "Cancelling...", "Your plan is cancelled. GenClass stays on Free.");
  if (box.getAttribute("data-returned") === "1") gcToast(box.getAttribute("data-on") === "1" ? "Your plan is on. Thank you." : "No charge was approved.", box.getAttribute("data-on") !== "1");
})();`;

const PLAN_JS = `
(function(){
  var P = JSON.parse(document.getElementById("plancfg").textContent);
  var iv = P.interval || "yearly", busy = false, wrap = document.querySelector(".gc-plans");
  try { var u = new URL(location.href); if (u.searchParams.has("charge_id")) { u.searchParams.delete("charge_id"); history.replaceState(history.state, "", u.pathname + u.search + u.hash); } } catch (e) {}
  function draw(){
    var nodes = document.querySelectorAll(".gc-price [data-m]");
    for (var i = 0; i < nodes.length; i++) nodes[i].textContent = nodes[i].getAttribute(iv === "yearly" ? "data-y" : "data-m");
    var cards = document.querySelectorAll(".gc-plan");
    for (var j = 0; j < cards.length; j++) {
      var c = cards[j], id = c.getAttribute("data-plan"), name = c.getAttribute("data-name"), b = c.querySelector("button"), cur = id === P.plan, label, off = false;
      if (cur && (id === "free" || iv === P.interval)) { label = "Your plan"; off = true; }
      else if (cur) label = iv === "yearly" ? "Switch to yearly" : "Switch to monthly";
      else if (id === "free") label = "Switch to Free";
      else if (P.plan === "free") label = P.trial > 0 ? "Start " + P.trial + "-day free trial" : "Choose " + name;
      else label = "Switch to " + name;
      b.textContent = label; b.disabled = off || busy;
    }
  }
  var radios = document.querySelectorAll("input[name=interval]");
  for (var k = 0; k < radios.length; k++) radios[k].addEventListener("change", function(e){ iv = e.target.value; draw(); });
  wrap.addEventListener("click", function(e){
    var b = e.target && e.target.closest ? e.target.closest("button") : null; if (!b || b.disabled || busy) return;
    var id = b.closest(".gc-plan").getAttribute("data-plan");
    busy = true; draw(); b.textContent = id === "free" ? "Switching..." : "Opening Shopify...";
    gcApi("/shopify/api/plan", "POST", { plan: id, interval: iv }).then(function(j){
      if (j.url) { window.open(j.url, "_top"); return; }
      gcToast(j.plan === "free" ? "Your store is on Free now" : "Your store is on " + j.name);
      gcGo("/shopify/plan" + CFG.query);
    }, function(err){ busy = false; draw(); gcToast(err.message, true); });
  });
  if (P.returned) gcToast(P.plan !== "free" ? P.name + " is on. Thank you." : "No charge was approved, so your store is on Free.", P.plan === "free");
  draw();
})();`;

/** The DASH page: GenClass's own dashboard, framed full size; `view` picks its section. */
function dashboardFrame(nonce: string, v: AppView): string {
  const q = appQuery(v);
  const body = v.secret
    ? `<div class="gc-load" aria-hidden="true"><span class="gc-spin"></span>Opening your dashboard</div><iframe class="gc-frame" id="dash" title="GenClass dashboard for ${esc(v.name)}" data-src="/dashboard/${esc(v.secret)}?embed=shopify" allow="clipboard-write"></iframe>`
    : `<div class="gc-gone"><s-section heading="This dashboard moved"><s-paragraph>This store's GenClass app now opens from your GenClass account, because its private link was replaced there.</s-paragraph>${
        v.accountUrl ? `<s-button variant="primary" href="${esc(v.accountUrl)}" target="_blank">Open in GenClass</s-button>` : ""
      }</s-section></div>`;
  return `${head(nonce, v.apiKey, "Dashboard | GenClass", DASH_CSS)}
<body>
${nav(q, v.plans)}
${body}
${tail(
    nonce,
    v,
    `(function(){
  var f = document.getElementById("dash"); if (!f) return;
  var p = new URLSearchParams(location.search), view = p.get("view"), rec = p.get("rec"), src = f.getAttribute("data-src");
  if (rec && /^[A-Za-z0-9_-]{1,64}$/.test(rec)) { src += "&rec=" + encodeURIComponent(rec); view = "recordings"; }
  if (view && /^[a-z-]{1,20}$/.test(view)) src += "#" + view;
  f.setAttribute("data-src", src);
})();`,
  )}`;
}

/**
 * The Live view: the store's Live Watch screens with Cluks beside them as a layer (src/shopify/live-ui.ts). The frame is
 * the store's own dashboard, focused on its watch views (focus=watch, src/shopify/routes.ts shopifyFrame).
 */
function livePage(nonce: string, v: AppView): string {
  const q = appQuery(v);
  const src = v.secret ? `/dashboard/${esc(v.secret)}?embed=shopify&amp;focus=watch#live` : null;
  return `${head(nonce, v.apiKey, "Live view | GenClass", LIVE_CSS)}
<body class="lv">
${nav(q, v.plans)}
${tail(nonce, v, LIVE_JS, liveHtml(markSvg(18), src, esc(v.name)))}`;
}

const WAIT_CSS = `
body{margin:0;background:#f1f1f1;font-family:-apple-system,BlinkMacSystemFont,"San Francisco","Segoe UI",Roboto,"Helvetica Neue",sans-serif;color:#616161;font-size:13px}
.w-page{max-width:998px;margin:0 auto;padding:20px 16px}
.w-card{background:#fff;border-radius:12px;box-shadow:0 1px 0 rgba(26,26,26,.07),0 0 0 1px rgba(26,26,26,.04);padding:16px;margin-bottom:16px}
.w-bar{height:12px;border-radius:6px;background:linear-gradient(90deg,#ececec 25%,#f6f6f6 50%,#ececec 75%);background-size:200% 100%;animation:wsh 1.2s ease-in-out infinite;margin:6px 0}
.w-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}.w-grid .w-card{margin:0;height:64px}
.w-live{position:fixed;inset:0;display:flex}.w-stage{flex:1;display:flex;align-items:center;justify-content:center;gap:10px;font-weight:550}
.w-dock{width:400px;margin:12px;background:#fff;border-radius:12px;box-shadow:0 0 0 1px rgba(26,26,26,.06),0 8px 24px rgba(26,26,26,.08);padding:16px}
.w-spin{width:16px;height:16px;border-radius:50%;border:2px solid #d4d4d4;border-top-color:#303030;animation:ws .8s linear infinite}
@keyframes wsh{0%{background-position:100% 0}100%{background-position:-100% 0}}@keyframes ws{to{transform:rotate(360deg)}}
@media (max-width:900px){.w-dock{display:none}.w-grid{grid-template-columns:repeat(2,1fr)}}
@media (prefers-reduced-motion:reduce){.w-bar,.w-spin{animation:none}}
`;

/**
 * A page of the app opened inside the admin without a session token (a title bar button, a reload of the frame): App
 * Bridge gives this frame a token and the page opens again with it. It looks like the page it becomes, so the admin
 * never shows an empty frame; if App Bridge cannot give a token it says to reload.
 */
export function tokenPage(nonce: string, apiKey: string, kind: AppView["kind"]): string {
  const bars = (n: number, w: number[]) => Array.from({ length: n }, (_, i) => `<div class="w-bar" style="width:${w[i % w.length]}%"></div>`).join("");
  const body =
    kind === "live"
      ? `<div class="w-live"><div class="w-stage"><span class="w-spin"></span><span id="w-msg">Opening your live screens</span></div><div class="w-dock">${bars(6, [40, 90, 75, 60, 85, 50])}</div></div>`
      : `<div class="w-page"><div class="w-card">${bars(2, [30, 70])}</div><div class="w-grid"><div class="w-card"></div><div class="w-card"></div><div class="w-card"></div><div class="w-card"></div></div><div class="w-card">${bars(4, [55, 90, 80, 40])}</div><p id="w-msg" hidden></p></div>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="shopify-api-key" content="${esc(apiKey)}">
<script nonce="${nonce}" src="${APP_BRIDGE}"></script><title>GenClass</title><style>${WAIT_CSS}</style></head><body>${body}
<script nonce="${nonce}">(function(){
  var tries = 0;
  function fail(){ var m = document.getElementById("w-msg"); if (m) { m.hidden = false; m.textContent = "GenClass could not open here. Reload the page."; } }
  function go(t){ if (!t) return fail(); var u = new URL(location.href); u.searchParams.delete("shopify-reload"); u.searchParams.set("id_token", t); location.replace(u.pathname + u.search + u.hash); }
  (function ask(){
    if (window.shopify && shopify.idToken) { Promise.resolve(shopify.idToken()).then(go, fail); return; }
    if (++tries > 40) return fail();
    setTimeout(ask, 50);
  })();
})();</script></body></html>`;
}

/** The page App Bridge reloads from with a fresh session token (the `shopify-reload` query names where to). */
export function bouncePage(nonce: string, apiKey: string): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="shopify-api-key" content="${esc(apiKey)}">
<script nonce="${nonce}" data-api-key="${esc(apiKey)}" src="${APP_BRIDGE}"></script><title>GenClass</title></head><body></body></html>`;
}

/** What went wrong, inside the admin. */
export function errorPage(nonce: string, apiKey: string, message: string): string {
  return `${head(nonce, apiKey, "GenClass", "")}
<body>
<s-page heading="GenClass">
<s-banner tone="critical" heading="GenClass could not open">${esc(message)}</s-banner>
</s-page>
</body>
</html>`;
}

// --------------------------------------------------------------------------------------------- on genclass.dev

/** Where a store owner lands after signing up from genclass.dev/shopify: a new app, on its card's Shopify way. */
const SHOP_START = encodeURIComponent("/account/new?via=shopify");

/**
 * genclass.dev/shopify opened on its own (not from a Shopify admin). Until the app is listed (no SHOPIFY_LISTING_URL),
 * it starts the theme way: an account, a new app, the two lines.
 */
export function landingPage(nonce: string, v: { installUrl: string | null; ready: boolean }): string {
  const inner = `
<div class="eb">GenClass for Shopify</div>
<h1>Find what breaks for your shoppers. Fix it while they shop.</h1>
<p class="lead">Failed add to carts, stale prices and pages that break on a phone. GenClass finds them and fixes the ones it is sure of, live. You also get recordings, a heatmap and Live Watch. Shopify's checkout pages are not covered. ${v.installUrl ? "Two clicks to set up, nothing to code." : "Set up in about two minutes."}</p>
${
  !v.ready
    ? `<p class="opt">GenClass for Shopify is not set up on this server.</p>`
    : v.installUrl
      ? `<div class="ways"><a class="btn prov green" href="${esc(v.installUrl)}"><span>Add to Shopify</span></a></div>
<p class="opt">Already installed? Open GenClass from Apps in your Shopify admin.</p>`
      : // not listed yet: an account and the theme's two lines (src/connect-ways.ts, the card's Shopify way)
        `<div class="ways"><a class="btn prov green" href="/signup?next=${SHOP_START}"><span>Set it up on your store</span></a><a class="btn prov ghost" href="/login?next=${SHOP_START}"><span>Sign in</span></a></div>
<p class="opt">Make an account, then paste two lines into your theme.</p>`
}`;
  return shell(nonce, "GenClass for Shopify", `<style nonce="${nonce}">${ACCOUNT_CSS}</style><div class="auth">${LOGO}${inner}</div>`, "", { bare: true, mode: false, mesh: true, account: true });
}

export interface ConnectView {
  state: "expired" | "signed-out" | "other" | "ready";
  /** This page's own path, for the way back from signing in. */
  here: string;
  store: string;
  email?: string | null;
}

/** /account/shopify/<code>: add the store's GenClass app to the signed-in account. */
export function connectPage(nonce: string, v: ConnectView): string {
  const q = `?next=${encodeURIComponent(v.here)}`;
  let inner: string;
  if (v.state === "expired") {
    inner = `<div class="eb">GenClass for Shopify</div><h1>This link has expired.</h1>
<p class="lead">Open GenClass in your Shopify admin and press Add to my GenClass account again.</p>`;
  } else if (v.state === "signed-out") {
    inner = `<div class="eb">${esc(v.store)}</div><h1>Add your store to GenClass.</h1>
<p class="lead">Sign in or create a free account. Your store keeps its dashboard in Shopify either way.</p>
<div class="ways"><a class="btn prov green" href="/signup${q}"><span>Create an account</span></a><a class="btn prov ghost" href="/login${q}"><span>Sign in</span></a></div>`;
  } else if (v.state === "other") {
    inner = `<div class="eb">${esc(v.store)}</div><h1>This store is in another GenClass account.</h1>
<p class="lead">Sign in with that account to see it here.</p><div class="acts"><a class="btn ghost" href="/account">Your apps</a></div>`;
  } else {
    inner = `<div class="eb">${esc(v.store)}</div><h1>Add ${esc(v.store)} to your account?</h1>
<p class="lead">${v.email ? `Signed in as ${esc(v.email)}. ` : ""}The store keeps its key, its data and its dashboard in Shopify. You get email reports, your team and the tools for coding agents.</p>
<div class="ways"><button class="btn prov green" id="add" type="button"><span>Add to my account</span></button>
<p class="err" id="err" role="alert"></p></div>`;
  }
  const script =
    v.state === "ready"
      ? `
(function(){
  var b = document.getElementById("add"), err = document.getElementById("err");
  b.addEventListener("click", function(){
    err.textContent = ""; gcBusy(b, true, "Adding...");
    gcPost(${embed(`/api${v.here}`)}, {}).then(function(j){ location.href = j.url; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
})();`
      : "";
  return shell(nonce, "GenClass for Shopify", `<style nonce="${nonce}">${ACCOUNT_CSS}</style><div class="auth">${LOGO}${inner}</div>`, CLIENT_JS + script, { bare: true, mode: false, mesh: true, account: true });
}
