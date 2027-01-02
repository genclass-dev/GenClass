// HTML for the paid plans: /account/billing (the plan, its renewal or end, what the account has used of it with its
// limits, the plans side by side in one table with Start N days free (while the account still has its trial), Upgrade,
// Switch and Manage billing buttons, the seats of a plan sold per seat, and the team: members, invite links and the teams the
// account is a member of; src/team.ts) and the plan-dependent sections of an owned app's dashboard (forwarding and export, and the
// note on the time ranges). A switch between two paid plans is a new Checkout (src/billing.ts checkout); back from it
// the page waits for the new plan. Same shell, tokens and rules as the account pages; server-rendered text goes through esc(),
// scripts insert text with textContent. Buttons that need Stripe are shown only to an account that can buy (a live
// STRIPE_SECRET_KEY, or a test key and the account in STRIPE_TEST_ACCOUNTS). A plan agreed by email (Enterprise) has
// Contact sales, a link to genclass.dev's sales form, whatever the key. Which plans include something is said from billing/plans.json
// (plansWith), never by name.

import { CLIENT_JS, ORG_CSS, orgRail, pitchList, time } from "./account-pages.js";
import type { Env } from "./collector.js";
import type { D1Like, Project, Range } from "./dashboard.js";
import { integrationRows, integrationsKey, KIND_NAMES, KINDS, maskConfig, openConfig, DATADOG_SITES, POSTHOG_HOSTS, type Kind } from "./forward.js";
import { helpLine } from "./help.js";
import { DASH_CSS, embed, esc, orgName, UPSTOP_JS } from "./pages.js";
import { studioPage } from "./studio.js";
import { suggestionLimits } from "./suggest.js";
import { dayText } from "./trial-email.js";
import {
  accountPlan,
  billedText,
  billingLive,
  byAgreement,
  entitled,
  givenPlan,
  GRACE_DAYS,
  hasCli,
  keepDays,
  LIVE_STATUSES,
  MAX_SEATS,
  minSeats,
  offerText,
  PAID_PLANS,
  PAST_DUE_GRACE_DAYS,
  RETIRED_PLAN_IDS,
  PLANS,
  PLANS_FILE,
  pitchLines,
  planById,
  dollars,
  priceFor,
  priceText,
  shownInterval,
  viewRanges,
  yearlyCents,
  yearlyText,
  type Access,
  type Billing,
  type Interval,
  type Entitlement,
  type Plan,
} from "./plans.js";
import type { Team } from "./team.js";

const CONTACT = PLANS_FILE.contact;
const day = (iso: string | null): string => (iso ? time(iso, "date") : "");

/** "A and B", "A, B or C": the names of the plans that include `e`, from billing/plans.json. */
function plansWith(e: Entitlement, last: "and" | "or" = "and"): string {
  const n = PLANS.filter((p) => p.id !== "free" && entitled(p, e)).map((p) => p.name);
  return n.length > 1 ? `${n.slice(0, -1).join(", ")} ${last} ${n[n.length - 1]}` : (n[0] ?? "");
}
/** Every plan includes `e` (today: only the dashboard). */
const everyPlan = (e: Entitlement): boolean => PLANS.every((p) => entitled(p, e));
/** "A and B": the paid plans a switch moves between, said only when there are two or more. */
const switchable = (): string | null => (PAID_PLANS.length > 1 ? PAID_PLANS.map((p) => p.name).join(" and ") : null);

// --------------------------------------------------------------------------------------------- /account/billing

export interface BillingView {
  account: { id: string; email: string | null; githubLogin: string | null };
  /** Every app with its plan (plans are per project since billing/plans.json version 4). */
  projects?: { id: string; name: string; access: Access }[];
  apps: { id: string; name: string }[];
  billing: Billing;
  /** What the account may use now: its paid plan or GenClass's grant (src/plans.ts accessOf). */
  access: Access;
  /** This account can buy (src/plans.ts canBuy). */
  live: boolean;
  /** The key is a Stripe test key: no real money moves. */
  testMode: boolean;
  /** The visitor's country (src/plans.ts countryOf): the prices shown are its (priceFor); null or left out: the plan's own. */
  country?: string | null;
  /** Back from Stripe Checkout (?done=1). */
  done: boolean;
  /** The plan chosen on the pricing page (?plan=<id>). */
  picked: string | null;
  /** With a picked plan: open its checkout at once (?start=1 with an &interval=). */
  go?: boolean;
  /** An offer link's code for the picked plan (?offer=, src/plans.ts offerFor): sent with its checkout, kept in the address. */
  offer?: string | null;
  /** The seats asked for on the pricing page (?seats=), for a per_seat plan's picker; left out: its minimum or the team's size. */
  seats?: number | null;
  /** The billing asked for in the address (?interval=), for a plan with a yearly price; left out: yearly (shownInterval). */
  interval?: Interval;
  /** Back from a switch's Checkout (?to=<plan>): the plan it bought. */
  switchTo?: string | null;
  /** Started from a page check (?next=/scan?url=..., billing.ts scanNext): the checkout and this page go back there after. */
  next?: string | null;
  /** The names of the plans sold through Stripe Managed Payments (src/stripe.ts managedPayments). */
  managedPlans?: string[];
  /** Ids of the plans whose checkout is on genclass.dev (/account/billing/start); any other opens Stripe's own page. */
  embedded?: string[];
  /** The account's team as its owner sees it (src/team.ts teamOf); left out, the page has no Team section. */
  team?: Team;
  /** The teams this account is a member of (src/team.ts membershipsOf). */
  memberships?: { ownerId: string; email: string | null; githubLogin: string | null; joined: string; active: boolean }[];
  /** What the account has used of its plan (src/billing.ts): the strip at the top of the page; left out, no strip. */
  usage?: BillingUsage;
  /** The days free each paid plan starts with for this account (src/billing.ts trialFor), by plan id; 0 or missing: none. */
  trialDays?: Record<string, number>;
  /** The AppSumo codes redeemed on this account (src/appsumo.ts), shown with a lifetime grant (access.lifetime). */
  appsumo?: string[];
  now: Date;
}

/** What an account has used of its plan, against the plan's limits (billing/plans.json limits and suggestions). */
export interface BillingUsage {
  /** The account's own apps; `limit` null: no limit. */
  apps: { used: number; limit: number | null };
  /** Live fixes this month in the account's busiest app (the limit is per app), its name ("" with no app yet: 0), and when the month ends; null when unknown. */
  liveFixes: { used: number; limit: number | null; resets: string; app: string } | null;
  /** Suggestions (model runs) used today against the plan's per day; null when unknown. */
  suggestions: { used: number; perDay: number } | null;
}

const BILLING_CSS = `
.plans{display:grid;grid-template-columns:repeat(${PLANS.length},minmax(0,1fr));gap:16px}
.plan{background:var(--s75);border:1px solid var(--rule);border-radius:6px;padding:20px;display:flex;flex-direction:column;gap:10px;min-width:0}
.plan.cur,.plan.pick{border-color:var(--accent-b);background:var(--accent-t)}
.plan h3{font-size:18px;margin:0}
.plan .price{font:400 14px var(--mono);color:var(--ink)}
.plan .sum{font-size:13px;color:var(--ink2);line-height:1.5}
.plan ul{list-style:none;padding:0;margin:4px 0 0;display:grid;gap:7px;font-size:13px;line-height:1.45;color:var(--ink2)}
.plan li{padding-left:18px;position:relative}
.plan li::before{content:"";position:absolute;left:2px;top:.45em;width:8px;height:5px;border-left:1.5px solid var(--accent);border-bottom:1.5px solid var(--accent);transform:rotate(-45deg)}
.plan li.soon{color:var(--ink3)}
.plan li.soon::before{border-color:var(--ink3)}
.plan .act{margin-top:auto;padding-top:10px}
.plans.life{grid-template-columns:minmax(0,440px)}
.plan .tag{display:inline-flex;align-items:center;height:20px;padding:0 8px;border-radius:999px;font:500 10.5px/1 var(--mono);text-transform:uppercase;letter-spacing:.06em;color:var(--accent);background:var(--accent-t);border:1px solid var(--accent-b)}
.status{margin-top:6px;font-size:14px;line-height:1.55;max-width:80ch;color:var(--ink2)}
.status b{color:var(--ink);font-weight:500}
.status a{color:var(--ink)}
.plan .seats{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink2);margin-bottom:8px}
.plan .seats input{width:72px;min-height:32px;padding:0 8px;border:1px solid var(--line);border-radius:6px;background:var(--paper);color:var(--ink);font:13px var(--mono)}
.team .intro{font-size:14.5px;color:var(--ink2);margin-top:10px;max-width:72ch;line-height:1.55}
.team .intro a{color:var(--ink)}
.team .ok{font-size:14px;color:var(--ink2);margin-top:8px}
.team .ok:empty{display:none}
.team .ok code{font:13px var(--mono);overflow-wrap:anywhere}
.team td.act{text-align:right;white-space:nowrap}
.team .acct-form{margin-top:14px}
@media (max-width:860px){.plans{grid-template-columns:1fr}}
/* stacked on a phone, a plan shows PITCH_SHOWN lines and folds the rest behind "N more" (the desktop columns show all) */
.pfold{display:none}
@supports selector(:has(a)){@media (max-width:860px){.plan .pfold{display:block;font-size:13px}.plan:has(>.pfold:not([open])) li.folded{display:none}}}
/* the Apps table: rows stack on a phone, as the Team tables do (ORG_CSS table.dt.rows); its tag gets the warn colour from here, not a style attribute the CSP blocks */
#projects td .tag{color:var(--warn);border-color:var(--warn)}
@media (max-width:600px){
  #projects table thead{display:none}
  #projects table tr{display:block;padding:12px 0;border-bottom:1px solid var(--rule)}
  #projects table td{display:block;border:0;padding:3px 20px;white-space:normal;overflow-wrap:anywhere}
  #projects table td:first-child{font-weight:500}
  #projects table td.act{text-align:left;padding-top:8px}
  #projects table td.act a:not(.btn){display:inline-flex;align-items:center;min-height:32px}
}
@media (max-width:767px){.plan .tag{font-size:12px}}
/* what the account has used: four quiet tiles, each a number against its limit and a thin bar (a progress element: the
   CSP allows no style attribute), one calm colour whatever the share: a full Free plan is normal, and the line under
   the bar says what lifts it */
.usage{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;margin:22px 0 26px}
.ut{background:var(--panel);border:1px solid var(--rule);padding:16px 18px 15px;display:flex;flex-direction:column;gap:9px;min-width:0}
.ut-h{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:13px;color:var(--ink2);margin:0}
.ut-h a{font-size:12.5px;color:var(--ink2);text-decoration:underline;text-decoration-color:var(--rule2);text-underline-offset:3px}
.ut-h a:hover{color:var(--ink)}
.ut-v{margin:0;font:400 25px/1.15 var(--mono);color:var(--ink);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ut-v .of{color:var(--ink3);font-size:17px}
.ut-v.name{font:500 22px/1.2 var(--sans);letter-spacing:-.01em}
.ut-bar{-webkit-appearance:none;appearance:none;display:block;width:100%;height:5px;border:0;border-radius:0;background:var(--rule);color:var(--accent);overflow:hidden}
.ut-bar::-webkit-progress-bar{background:var(--rule)}
.ut-bar::-webkit-progress-value{background:var(--accent)}
.ut-bar::-moz-progress-bar{background:var(--accent)}
.ut-track{display:block;height:5px;background:var(--rule)}
.ut-s{margin:0;font-size:12.5px;color:var(--ink3);line-height:1.45;overflow-wrap:anywhere}
@media (max-width:1080px){.usage{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media (max-width:600px){.usage{gap:10px;margin:18px 0 22px}.ut{padding:12px 14px;gap:7px}.ut-v{font-size:21px}.ut-v .of{font-size:14px}.ut-v.name{font-size:19px}.ut-s{font-size:12px}}
@media (max-width:340px){.usage{grid-template-columns:1fr}}
/* the plans: one table, the plans across the top (name, price, what it is for, the button) and what each includes down
   the side, so two plans compare along one line; it scrolls sideways inside its frame on a phone, the names column fixed */
.cmpwrap{overflow-x:auto;margin:0 -20px -20px}
table.cmp{width:100%;min-width:760px;border-collapse:collapse;table-layout:fixed;font-size:13.5px}
table.cmp col.k{width:25%}
table.cmp th,table.cmp td{padding:11px 18px;text-align:left;vertical-align:top;border-bottom:1px solid var(--rule);font:400 13.5px/1.4 var(--sans);text-transform:none;letter-spacing:0;white-space:normal;background:none;color:var(--ink)}
table.cmp tbody tr:last-child>*{border-bottom:0}
table.cmp thead th{padding:20px 18px 18px;vertical-align:top}
table.cmp tbody th,table.cmp thead th:first-child{position:sticky;left:0;z-index:1;background:var(--panel)}
table.cmp tbody th{color:var(--ink2)}
table.cmp .cur{background:var(--accent-t)}
table.cmp thead th.cur{box-shadow:inset 0 2px 0 var(--accent)}
.cmp-n{display:flex;align-items:center;gap:8px;font:500 16px/1.2 var(--sans);color:var(--ink)}
.cmp .tag{border-radius:0;height:18px;padding:0 6px;font-size:10px}
/* the words sit under the number, on one line or two (billed yearly), and the row keeps its height when the switch turns */
.cmp-pr{margin-top:10px;min-height:66px;font:400 26px/1 var(--mono);color:var(--ink);white-space:nowrap}
.cmp-pr small{display:block;margin-top:6px;font:13px/17px var(--sans);color:var(--ink3)}
.cmp-pr.words{font-size:17px;line-height:26px}
.cmp-sum{margin-top:10px;color:var(--ink2);font-size:13px;line-height:1.45;min-height:3.9em}
.cmp-act{margin-top:14px;min-height:34px;display:flex;align-items:center}
.cmp-act .btn{width:100%}
.cmp-act .muted{font-size:12.5px;line-height:1.45}
.cmp-note{margin-top:8px;font-size:12px;color:var(--ink3);line-height:1.4}
table.cmp tr.cmp-g th{padding:16px 18px 8px;font:500 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.07em;color:var(--ink3)}
/* "yes", not "ck": Cluks's panel is .ck on every page (a shared name turned each tick into a 400 px panel, 2026-11-30) */
.yes{display:inline-block;width:10px;height:6px;border-left:1.5px solid var(--accent);border-bottom:1.5px solid var(--accent);transform:rotate(-45deg) translate(1px,-2px)}
.nope{display:inline-block;width:10px;height:1px;background:var(--ink3);opacity:.5;vertical-align:middle}
.soon{color:var(--ink3);font-size:12.5px}
#plans .seats{margin:0 0 8px}
/* the Monthly / Yearly switch over the plans: both prices are in the page, and data-bill on the box around them picks one */
[data-bill="monthly"] .py,[data-bill="yearly"] .pm{display:none}
.billrow{display:flex;justify-content:flex-end;padding:0 0 12px}
.billrow .seg{width:min(100%,264px)}
.planpage .billrow{justify-content:center;width:100%}
/* a plan sold per seat (Startup): the seats, the total, then the button, one under the other */
.seatbuy{display:flex;flex-direction:column;gap:10px;width:100%}
.seg{display:grid;grid-template-columns:1fr 1fr;border:1px solid var(--line)}
.seg button{all:unset;box-sizing:border-box;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;min-height:36px;padding:4px 6px;white-space:nowrap;font:500 12.5px/1.1 var(--sans);color:var(--ink2);text-align:center}
.seg button+button{border-left:1px solid var(--line)}
.seg button:hover{color:var(--ink)}
.seg button[aria-pressed="true"]{background:var(--ink);color:var(--paper)}
.seg button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.seg em{font:500 10.5px/1 var(--mono);font-style:normal;color:var(--accent)}
.seg button[aria-pressed="true"] em{color:inherit;opacity:.75}
.seatrow{display:flex;flex-direction:column;align-items:stretch;gap:6px}
.seatrow label{font:500 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.07em;color:var(--ink3)}
.stepper{display:grid;grid-template-columns:34px minmax(0,1fr) 34px;border:1px solid var(--line);background:var(--paper)}
.stepper button{all:unset;box-sizing:border-box;cursor:pointer;min-height:34px;display:grid;place-items:center;font:500 15px/1 var(--mono);color:var(--ink)}
.stepper button:hover{background:var(--accent-t)}
.stepper input{width:100%;min-width:0;min-height:34px;padding:0;border:0;border-left:1px solid var(--line);border-right:1px solid var(--line);border-radius:0;background:transparent;color:var(--ink);text-align:center;font:500 14px var(--mono);-moz-appearance:textfield;appearance:textfield}
.stepper input::-webkit-inner-spin-button,.stepper input::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
.stepper button:focus-visible,.stepper input:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.seattotal{margin:0;font:500 15px/1.2 var(--mono);color:var(--ink)}
@media (max-width:600px){table.cmp{min-width:728px}table.cmp col.k{width:108px}table.cmp th,table.cmp td{padding:10px 12px;font-size:13px}table.cmp thead th{padding:16px 12px 14px}.cmp-pr{font-size:22px}.cmp-sum{min-height:0}table.cmp tr.cmp-g th{padding:14px 12px 8px}}
`;

/** The statuses of a subscription that exists and can still bill (src/stripe.ts HOLDING_STATUSES): one that can be cancelled. */
const CANCELLABLE = new Set(["active", "trialing", "past_due", "unpaid", "paused"]);

const CANCEL_CSS = `
dialog.cx{margin:auto;max-height:calc(100vh - 32px);overflow:auto;max-width:440px;width:calc(100% - 32px);border:1px solid var(--rule);border-radius:14px;background:var(--paper);color:var(--ink);padding:24px 24px 20px}
dialog.cx::backdrop{background:rgba(0,0,0,.62)}
dialog.cx h2{font-size:21px;line-height:1.25;margin:0 0 8px}
dialog.cx p{font-size:14.5px;line-height:1.55;color:var(--ink2);margin:0 0 8px}
dialog.cx .err:empty{display:none}
.cx-warn{width:44px;height:44px;border-radius:50%;display:flex;align-items:center;justify-content:center;background:var(--warn-t);color:var(--warn);margin-bottom:14px}
.cx-warn svg{width:24px;height:24px}
.cx-act{display:flex;gap:10px;flex-wrap:wrap;margin-top:16px}
.cx-act .btn{flex:1 1 auto;justify-content:center}
.cx-act[hidden]{display:none}
#manage .acct-form{display:flex;gap:10px;flex-wrap:wrap}
`;

const WARN_ICON =
  '<div class="cx-warn" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2.5 20h19L12 3z"/><path d="M12 10v4.5"/><path d="M12 17.5v.01"/></svg></div>';

/**
 * The popups a cancellation goes through (the owner, 2026-11-18): a warning that the subscription will end, one offer
 * to stay for less (only when /api/billing/cancel says this subscription can have it), then a last confirmation. The
 * plan ends the day it is cancelled, trial or paid, or a paid yearly one with its year, and the popups say which before
 * the last button.
 * Their words are filled in by gcCancel from what the server says about the plan; nothing changes before the last
 * button, or the offer's.
 */
function cancelDialogs(): string {
  return `<dialog id="cx1" class="cx" aria-labelledby="cx1h">
  ${WARN_ICON}
  <h2 id="cx1h">If you continue, your subscription will end today</h2>
  <p id="cx1p"></p>
  <p>Then your account goes back to ${esc(PLANS[0]?.name ?? "Free")}: ${esc((PLANS[0]?.summary ?? "").replace(/\.$/, "").replace(/^./, (ch) => ch.toLowerCase()))}.</p>
  <div class="cx-act"><button class="btn" type="button" data-cx-keep><span>Keep my plan</span></button><button class="btn ghost" type="button" id="cx1go"><span>Continue</span></button></div>
</dialog>
<dialog id="cx2" class="cx" aria-labelledby="cx2h">
  <h2 id="cx2h"></h2>
  <p id="cx2p"></p>
  <p class="err" id="cx2err" role="alert"></p>
  <div class="cx-act" id="cx2act"><button class="btn" type="button" id="cx2take"><span>Take the discount</span></button><button class="btn ghost" type="button" id="cx2no"><span>No thanks, continue</span></button></div>
  <div class="cx-act" id="cx2done" hidden><button class="btn" type="button" id="cx2close"><span>Done</span></button></div>
</dialog>
<dialog id="cx3" class="cx" aria-labelledby="cx3h">
  ${WARN_ICON}
  <h2 id="cx3h"></h2>
  <p id="cx3p"></p>
  <p class="err" id="cx3err" role="alert"></p>
  <div class="cx-act"><button class="btn" type="button" data-cx-keep><span>Keep my plan</span></button><button class="btn danger" type="button" id="cx3go"><span>Cancel my plan</span></button></div>
</dialog>`;
}

/** gcCancel(projectId or null): wires #cancelplan to the popups and #resumeplan to its route; errors go to #cancelerr. */
const CANCEL_JS = `
function gcCancel(project){
  var open = document.getElementById("cancelplan"), resume = document.getElementById("resumeplan"), err = document.getElementById("cancelerr");
  var body = project ? { project_id: project } : {};
  function show(d){ if (d.showModal) d.showModal(); else d.setAttribute("open", ""); }
  function hide(d){ if (!d.open) return; if (d.close) d.close(); else d.removeAttribute("open"); }
  function text(id, t){ document.getElementById(id).textContent = t; }
  if (resume) resume.addEventListener("click", function(e){
    e.preventDefault(); err.textContent = ""; gcBusy(resume, true, "Resuming...");
    gcPost("/api/billing/resume", body).then(function(){ location.reload(); }, function(x){ err.textContent = gcWhy(x); gcBusy(resume, false); });
  });
  var d1 = document.getElementById("cx1"), d2 = document.getElementById("cx2"), d3 = document.getElementById("cx3");
  if (!open || !d1 || !d2 || !d3) return;
  var info = null, kept = false;
  open.addEventListener("click", function(e){
    e.preventDefault(); err.textContent = ""; gcBusy(open, true, "One moment...");
    gcPost("/api/billing/cancel" + (project ? "?project=" + encodeURIComponent(project) : ""), undefined, "GET").then(function(j){
      gcBusy(open, false); info = j;
      var plan = j.plan || "paid";
      var lost = j.discount ? " Your discount or free months end too and do not come back." : "";
      var back = j.refund ? " Your last payment (" + j.refund + ") is refunded." : "";
      // a yearly plan already paid for: it goes on to the end of its year
      var till = j.until ? new Date(j.until).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : "";
      if (till) text("cx1h", "If you continue, your plan will not renew");
      text("cx1p", till ? "You keep " + plan + " until " + till + "." : (j.trial ? "Your " + plan + " trial ends as soon as you cancel. Nothing is charged." : plan + " ends as soon as you cancel.") + back + lost);
      if (j.offer) {
        text("cx2h", "Stay and pay " + j.offer.percent_off + "% less");
        text("cx2p", "Keep " + plan + " and get " + j.offer.percent_off + "% off your next " + j.offer.months + " months. Nothing else changes.");
        document.getElementById("cx2take").lastChild.textContent = "Take " + j.offer.percent_off + "% off";
      }
      text("cx3h", "Cancel " + plan + (till ? "?" : " today?"));
      text("cx3p", till ? "This is the last step. You keep " + plan + " until " + till + "." : j.trial ? "This is the last step. Your trial ends now." : "This is the last step. " + plan + " ends now.");
      show(d1);
    }, function(x){ err.textContent = gcWhy(x); gcBusy(open, false); });
  });
  document.querySelectorAll("[data-cx-keep]").forEach(function(b){ b.addEventListener("click", function(){ hide(d1); hide(d2); hide(d3); }); });
  document.getElementById("cx1go").addEventListener("click", function(){ hide(d1); show(info && info.offer ? d2 : d3); });
  document.getElementById("cx2no").addEventListener("click", function(){ hide(d2); show(d3); });
  var take = document.getElementById("cx2take");
  take.addEventListener("click", function(){
    text("cx2err", ""); gcBusy(take, true, "One moment...");
    gcPost("/api/billing/cancel/offer", body).then(function(j){
      kept = true;
      text("cx2h", "You're staying, for " + j.percent_off + "% less");
      text("cx2p", "The discount comes off your next " + j.months + " months, starting with your next payment.");
      document.getElementById("cx2act").hidden = true; document.getElementById("cx2done").hidden = false;
    }, function(x){ text("cx2err", gcWhy(x)); gcBusy(take, false); });
  });
  document.getElementById("cx2close").addEventListener("click", function(){ hide(d2); });
  d2.addEventListener("close", function(){ if (kept) location.reload(); });
  var go = document.getElementById("cx3go");
  go.addEventListener("click", function(){
    text("cx3err", ""); gcBusy(go, true, "Cancelling...");
    gcPost("/api/billing/cancel", body).then(function(){ location.reload(); }, function(x){ text("cx3err", gcWhy(x)); gcBusy(go, false); });
  });
}`;

/** An AppSumo lifetime grant (src/plans.ts isLifetime): the plan for life, with its own limits, never billed. */
const lifetime = (a: Access): boolean => a.source === "comp" && a.lifetime === true;

/** What a lifetime plan holds, in words: "up to 10 apps, 20,000 recordings a month across them and one developer". */
function lifetimeLimits(p: Plan): string {
  const apps = p.limits.apps ? `up to ${p.limits.apps} app${p.limits.apps === 1 ? "" : "s"}` : "every app";
  const seats = p.limits.seats === null || p.limits.seats === undefined ? "your whole team" : p.limits.seats === 1 ? "one developer" : `${p.limits.seats} people`;
  // one total for all its apps (src/watch.ts COUNTED_TOGETHER)
  const rec = p.limits.recordings_per_month ? `, ${p.limits.recordings_per_month.toLocaleString("en-US")} recordings a month across them` : "";
  return `${apps}${rec} and ${seats}`;
}

/** The status line of an AppSumo lifetime grant: the plan, its code, its limits, and that nothing is billed. */
function lifetimeLine(v: BillingView): string {
  const p = v.access.plan;
  const codes = v.appsumo ?? [];
  const ref = codes.length ? ` (AppSumo code <code>${esc(codes[0]!)}</code>)` : "";
  return `You have <b>${esc(p.name)} for life</b> from AppSumo${ref}, for ${lifetimeLimits(p)}. It is not a subscription: there is no trial, nothing renews and nothing is ever billed. Questions: <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.`;
}

/** The one plan card of an AppSumo lifetime grant, in place of the plans on sale (no prices, no trial). */
function lifetimeCard(v: BillingView): string {
  const p = v.access.plan;
  const lines = p.features.filter((f) => f.available && !/days free/i.test(f.text)).map((f) => `<li>${esc(f.text)}</li>`).join("");
  return `<div class="plans life"><div class="plan cur"><h3>${esc(p.name)}</h3><p class="price">Lifetime, from AppSumo</p><p class="sum">${esc(p.summary)}</p><ul>${lines}</ul><div class="act"><span class="tag">Your plan, for life</span></div></div></div>`;
}

function statusLine(v: BillingView, plan: Plan): string {
  const b = v.billing;
  const name = `<b>${esc(plan.name)}</b>`;
  // a server with PLAN_GATES open (a self-hosted collector): nothing is sold and nothing is locked
  if (v.access.source === "open") return `This server gives every account everything in <b>${esc(v.access.plan.name)}</b>: it sells no plans (PLAN_GATES is open).`;
  if (lifetime(v.access)) return lifetimeLine(v);
  if (plan.id === "free") {
    if (v.access.source === "comp" && v.access.capped && v.access.until) return `You have <b>${esc(v.access.plan.name)}</b> until ${esc(v.access.until.slice(0, 10))} from your event code, for ${lifetimeLimits(v.access.plan)}. There is no subscription: nothing renews, nothing is billed, and after that day you are on Free.`;
    if (v.access.source === "comp") return `You have <b>${esc(v.access.plan.name)}</b>, set up by GenClass. Questions: <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.`;
    const overdue = !!b.subscription_id && (b.subscription_status === "past_due" || b.subscription_status === "unpaid");
    // a subscription not ended while the account reads as Free, with nothing sold on the site (or a stored plan GenClass
    // no longer sells): one to a retired plan (plans.json retired_plans; the webhook stores its plan as free). Paying it
    // gives no plan, so the page says to cancel it, never to pay it
    // With a plan on sale an overdue subscription on a Free account may also be that plan's, lapsed (the branch
    // below), so there only one still live counts as retired: a live subscription that gives no plan can be nothing else
    const known = !PAID_PLANS.length || RETIRED_PLAN_IDS.includes(b.plan);
    const retired = !!b.subscription_id && (known ? ["active", "trialing", "past_due", "unpaid"] : ["active", "trialing"]).includes(b.subscription_status ?? "");
    const ended = retired
      ? b.cancel_at_period_end
        ? ` Your subscription to a plan GenClass no longer sells is cancelled and ends on ${day(b.current_period_end)}, without another charge.`
        : ` Your subscription to a plan GenClass no longer sells is still open in Stripe and can bill again: cancel it below, or email <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.`
      : overdue
      ? ` The last payment for your paid plan did not go through, so it has ended. Update your card in Manage billing to pay it and get the plan back, or email <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.`
      : b.subscription_id && b.current_period_end && b.subscription_status === "canceled" && Date.parse(b.current_period_end) > v.now.getTime() - GRACE_DAYS * 86_400_000
        ? ` Your paid plan ended on ${day(b.current_period_end)}. Data older than 90 days stays for ${GRACE_DAYS} days after that, in case you come back.`
        : "";
    return `You are on the ${name} plan.${ended}${v.live || !PAID_PLANS.length ? "" : " Paid plans are not on sale yet."}`;
  }
  if (!b.subscription_id) return `You are on the ${name} plan, set up by GenClass. Questions: <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.`;
  if (b.subscription_status === "past_due") {
    return `You are on the ${name} plan. The last payment did not go through; Stripe tries the card again over the next days. Update it in Manage billing to keep ${esc(plan.name)}: if it is still unpaid ${PAST_DUE_GRACE_DAYS} days after the failed payment, the account moves to the Free plan.`;
  }
  if (b.cancel_at_period_end) {
    return `You are on the ${name} plan until ${day(b.current_period_end)}. It is cancelled and will not renew; you can resume it below before then.`;
  }
  if (b.subscription_status === "trialing") {
    return `You are on the ${name} plan, in a trial until ${day(b.current_period_end)}. When it ends your card is charged for the first ${b.billing_interval === "yearly" ? "year" : "month"} (${esc(billedText(plan, b.billing_interval, v.country ?? null))}). Cancel before then and nothing is charged; ${esc(plan.name)} then ends at once.`;
  }
  if (plan.per_seat === true && v.access.seats !== null) {
    const n = v.access.seats;
    return `You are on the ${name} plan with <b>${n} seat${n === 1 ? "" : "s"}</b>${b.billing_interval ? `, billed ${b.billing_interval === "yearly" ? "yearly" : "monthly"}` : ""}. It renews on ${day(b.current_period_end)}. Add or remove seats in Manage billing.`;
  }
  return `You are on the ${name} plan, ${esc(billedText(plan, b.billing_interval, v.country ?? null))}. It renews on ${day(b.current_period_end)}. ${b.billing_interval === "yearly" ? "If you cancel, you keep it until then." : "If you cancel, it ends that day."}`;
}

/** A seat total in US cents as the page's script writes it: "$395", "$10,270", "$1,027.50". */
const total = (c: number): string => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** The same words for each way a plan is billed; the page shows the one its switch is on (.pm, .py; BILLING_CSS). */
const both = (monthly: string, yearly: string | null): string => (yearly === null || yearly === monthly ? monthly : `<span class="pm">${monthly}</span><span class="py">${yearly}</span>`);

/** "$25 a month", "$79 a seat a month": a price as a sentence says it. */
const spoken = (text: string): string => text.replace(/ \/ (seat|project|month|year)/g, " a $1");

/** A plan's price as a sentence says it, for each way it is billed here: "$25 a month" and "$250 a year". */
const spokenBoth = (p: Plan, country: string | null): string => both(esc(spoken(priceText(p, country))), yearlyCents(p, country) === null ? null : esc(spoken(yearlyText(p)!)));

/**
 * The Monthly / Yearly switch, when a plan on the page is sold for a year here ("" otherwise). It sets data-bill on the
 * nearest box that has it (BILL_JS); the plans' buttons then buy what that box shows.
 */
function billSwitch(plans: readonly Plan[], country: string | null, on: Interval): string {
  if (!plans.some((p) => yearlyCents(p, country) !== null)) return "";
  const save = (PLANS_FILE as { yearly_saving_percent?: number }).yearly_saving_percent;
  return `<div class="billrow"><div class="seg" role="group" aria-label="Billed"><button type="button" data-bill-set="monthly" aria-pressed="${on === "monthly"}">Monthly</button><button type="button" data-bill-set="yearly" aria-pressed="${on === "yearly"}">Yearly${save ? ` <em>Save ${save}%</em>` : ""}</button></div></div>`;
}

/**
 * gcBill: wires the switch. gcInterval(button): how a plan's button is billed, as the page shows it now, always named in
 * the Checkout request (a request that names none is monthly, src/plans.ts intervalOf).
 */
const BILL_JS = `
function gcInterval(b){ var x = b.closest("[data-bill]"); return x && b.hasAttribute("data-yearly") && x.getAttribute("data-bill") === "yearly" ? "yearly" : "monthly"; }
document.querySelectorAll("[data-bill-set]").forEach(function(b){
  b.addEventListener("click", function(){
    var x = b.closest("[data-bill]"), to = b.getAttribute("data-bill-set");
    x.setAttribute("data-bill", to);
    x.querySelectorAll("[data-bill-set]").forEach(function(o){ o.setAttribute("aria-pressed", String(o.getAttribute("data-bill-set") === to)); });
  });
});`;

/** What the billing page's switch opens on: what the address asked for, else yearly wherever a plan has it. */
const billOn = (v: BillingView): Interval => (PAID_PLANS.some((p) => shownInterval(p, v.interval, v.country ?? null) === "yearly") ? "yearly" : "monthly");

/** The button (or tag) under a plan's name, and the line under it: what this account can do with that plan now. */
function planAction(v: BillingView, p: Plan, current: Plan): { cur: boolean; pick: boolean; act: string; note: string } {
  // the column marked as the account's: its paid plan, or the grant's
  const cur = p.id === (v.access.source === "comp" || v.access.source === "open" ? v.access.plan.id : current.id);
  const subscribed = !!v.billing.subscription_id && LIVE_STATUSES.has(v.billing.subscription_status ?? "") && current.id !== "free";
  // back from Checkout (a purchase or a switch) and still waiting for Stripe's word: no buttons, so a second purchase
  // or switch cannot start
  const waiting = !!awaited(v, current);
  // GenClass gave the account a plan that includes this one: no button, and nothing opens its checkout
  const given = !cur && givenPlan(v.access, p);
  const pick = !cur && !given && v.picked === p.id && v.live && !waiting;
  // the days free this plan starts with for this account: said on the button while the account has them (never on a switch)
  const days = !subscribed ? (v.trialDays?.[p.id] ?? 0) : 0;
  // a plan sold per seat asks how many people first (the owner is one; at least the plan's minimum); Stripe's page shows
  // the seats and lets them change it
  const min = minSeats(p);
  const asked = v.picked === p.id && typeof v.seats === "number" ? v.seats : null;
  const start = Math.min(MAX_SEATS, Math.max(min, asked ?? v.team?.used ?? min));
  const id = esc(p.id);
  // the total for the seats shown, a month (the visitor's country's price) or a year; the page's script keeps it in step
  const m = priceFor(p, v.country ?? null).price_usd_cents.monthly ?? 0;
  const y = yearlyCents(p, v.country ?? null);
  const seats =
    p.per_seat === true
      ? `<div class="seatbox" data-seatbox="${id}" data-m="${m}" data-y="${y ?? 0}"><div class="seatrow"><label for="seats-${id}">Seats</label><span class="stepper"><button type="button" data-step="-1" aria-label="One seat fewer">-</button><input id="seats-${id}" type="number" inputmode="numeric" min="${min}" max="${MAX_SEATS}" step="1" value="${start}" data-seats="${id}" data-min="${min}"><button type="button" data-step="1" aria-label="One seat more">+</button></span></div><p class="seattotal" aria-live="polite">${both(`${total(m * start)} a month`, y === null ? null : `${total(y * start)} a year`)}</p></div>`
      : "";
  // the first paid plan's button is the strong one, unless another was picked on the pricing page
  const label = subscribed ? `Switch to ${esc(p.name)}` : days ? `Start ${days} days free` : `Upgrade to ${esc(p.name)}`;
  // a plan sold per project is bought on that project's own page, from the list below
  const buy = p.per_project === true
    ? v.projects?.length
      ? `<a class="btn" href="#projects"><span>Choose a project</span></a>`
      : '<span class="muted">Add a project first: run npx genclass in your app.</span>'
    : `${seats ? '<div class="seatbuy">' + seats : ""}<button class="btn${p !== PAID_PLANS[0] && !pick ? " ghost" : ""}" type="button"${y === null ? "" : " data-yearly"} data-plan="${esc(p.id)}"${pick ? " data-pick" : ""}${days ? ` aria-label="Start ${esc(p.name)} with ${days} days free"` : ""}><span>${label}</span></button>${seats ? "</div>" : ""}`;
  // genclass.dev's Contact sales form (the site's /enterprise#contact, posting to /api/sales here)
  const talk = `<a class="btn ghost" href="https://genclass.dev/enterprise#contact"><span>Contact sales</span></a>`;
  let act = "";
  let note = "";
  if (cur) act = `<span class="muted">${v.access.source === "comp" ? "Set up by GenClass" : v.access.source === "open" ? "On this server" : "Your current plan"}</span>`;
  else if (p.id === "free") act = subscribed && v.live ? '<span class="muted">To go back to Free, <a href="#manage">cancel your plan</a>.</span>' : "";
  else if (given) act = `<span class="muted">Included in ${esc(v.access.plan.name)}</span>`;
  else if (byAgreement(p)) {
    act = talk;
    note = "Terms, invoices and a contract to fit.";
  } else if (v.live && !waiting) {
    act = buy;
    note = days ? `Then ${spokenBoth(p, v.country ?? null)}. Cancel any time before and you pay nothing.` : subscribed && v.billing.subscription_status === "active" ? "Unused days of your plan are refunded." : "";
  }
  return { cur, pick, act, note };
}

/** "7 days", "90 days", "1 year", "2 years": a plan's history. */
const historyWords = (d: number): string => (d % 365 === 0 ? `${d / 365} year${d === 365 ? "" : "s"}` : `${d} days`);
const count = (n: number): string => n.toLocaleString("en-US");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "Dec 1": a day in UTC, for the month's end (the counters' month is UTC's, so a local date could say Nov 30). */
const utcDay = (iso: string): string => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
};

/** The limit rows of the plans table, from each plan's limits (billing/plans.json): [what, the plan's value]. */
const LIMIT_ROWS: readonly (readonly [string, (p: Plan) => string])[] = [
  ["Apps", (p) => (p.limits.apps === null ? "Any number" : count(p.limits.apps))],
  ["History", (p) => historyWords(p.limits.history_days)],
  ["People", (p) => (p.per_seat === true ? `${count(minSeats(p))} to ${count(MAX_SEATS)} seats` : p.limits.seats === 1 ? "Just you" : p.limits.seats === null || p.limits.seats === undefined ? "Your whole team" : `Up to ${count(p.limits.seats)}`)],
  ["Problems listed a month", (p) => (p.limits.problems_per_month === null || p.limits.problems_per_month === undefined ? "Unlimited" : `${count(p.limits.problems_per_month)} per app`)],
  ["Live fixes a month", (p) => (p.limits.live_fixes_per_month === null || p.limits.live_fixes_per_month === undefined ? "Unlimited" : `${count(p.limits.live_fixes_per_month)} per app`)],
  ["Suggestions a day", (p) => count(suggestionLimits(p).per_day)],
];

/**
 * A plan's feature line that the limit rows above already say (its apps, history, people, problems listed, live fixes, suggestions), or
 * that is no feature: "Everything in ..." and the trial's own line (the button says that). Exported for the test that
 * every line of billing/plans.json is either a row of the table or one of these.
 */
export const LIMIT_LINE = /^Everything in |days free|^(?:one|up to \d+|any number of) apps?$|history$|last \d+ days|seat limit|^\d+ to \d+ seats$|suggestions a day|live fixes|problems a month|no monthly limit/i;

/** Whether `p` includes the feature `text`: its own line, or a plan it has "Everything in" (followed, never in a loop). */
function includes(p: Plan, text: string, seen: Set<string> = new Set()): { available: boolean } | null {
  if (seen.has(p.id)) return null;
  seen.add(p.id);
  for (const f of p.features) {
    if (f.text === text) return { available: f.available };
    const m = /^Everything in (.+)$/i.exec(f.text);
    const from = m ? PLANS.find((x) => x.name.toLowerCase() === m[1]!.trim().toLowerCase()) : undefined;
    const got = from ? includes(from, text, seen) : null;
    if (got) return got;
  }
  return null;
}

/** The feature rows of the plans table: every line of every plan that the limit rows do not say, in the order of the plan that first has it. */
export function featureRows(): string[] {
  const rows: string[] = [];
  for (const p of PLANS) for (const f of p.features) if (!LIMIT_LINE.test(f.text) && !rows.includes(f.text)) rows.push(f.text);
  return rows;
}

/** The plans side by side: the plans across the top (name, price, what it is for, the button), the limits and features down the side. */
function plansTable(v: BillingView, current: Plan): string {
  const acts = PLANS.map((p) => ({ p, ...planAction(v, p, current) }));
  const head = acts
    .map(({ p, cur, pick, act, note }) => {
      const c = priceFor(p, v.country ?? null).price_usd_cents.monthly;
      const per = p.per_project === true ? " a project" : p.per_seat === true ? " a seat" : "";
      // a year's price as a month of it, so the two compare; the year's own amount is next to the button
      const y = yearlyCents(p, v.country ?? null);
      const price =
        c === null
          ? '<div class="cmp-pr words">By agreement</div>'
          : `<div class="cmp-pr">${both(`${esc(dollars(c))}<small>${c ? `${per} a month` : "forever"}</small>`, y === null ? null : `${esc(dollars(Math.round(y / 12)))}<small>${per} a month<br>billed yearly</small>`)}</div>`;
      const tag = cur ? ` <span class="tag">${v.access.source === "comp" ? "Set up by GenClass" : v.access.source === "open" ? "This server" : "Your plan"}</span>` : "";
      return `<th scope="col" class="${[cur ? "cur" : "", pick ? "pick" : ""].filter(Boolean).join(" ")}" data-col="${esc(p.id)}"><div class="cmp-n">${esc(p.name)}${tag}</div>${price}<div class="cmp-sum">${esc(p.summary)}</div><div class="cmp-act">${act}</div>${note ? `<div class="cmp-note">${note}</div>` : ""}</th>`;
    })
    .join("");
  const cell = (p: Plan, inner: string) => `<td${acts.find((x) => x.p === p)?.cur ? ' class="cur"' : ""}>${inner}</td>`;
  const limits = LIMIT_ROWS.map(([what, of]) => `<tr><th scope="row">${esc(what)}</th>${PLANS.map((p) => cell(p, esc(of(p)))).join("")}</tr>`).join("");
  const features = featureRows()
    .map((text) => {
      const cells = PLANS.map((p) => {
        const got = includes(p, text);
        return cell(p, !got ? '<span class="nope" role="img" aria-label="Not included"></span>' : got.available ? '<span class="yes" role="img" aria-label="Included"></span>' : '<span class="soon">Coming next</span>');
      });
      // a line that says "(coming next)" itself: the cell says it, the row names the feature
      return `<tr><th scope="row">${esc(text.replace(/\s*\(coming next\)\s*$/i, ""))}</th>${cells.join("")}</tr>`;
    })
    .join("");
  const groups = (label: string) => `<tr class="cmp-g"><th scope="rowgroup" colspan="${PLANS.length + 1}">${esc(label)}</th></tr>`;
  return `<div class="cmpwrap"><table class="cmp"><colgroup><col class="k">${PLANS.map(() => "<col>").join("")}</colgroup><thead><tr><th scope="col" aria-label="Plan"></th>${head}</tr></thead><tbody>${groups("Limits")}${limits}${groups("What you get")}${features}</tbody></table></div>`;
}

/** The plan's state in a few words, for its tile: no subscription, a trial and its end, a renewal, an end. */
function planState(v: BillingView, plan: Plan): string {
  const b = v.billing;
  if (v.access.source === "open") return "Everything, on this server";
  if (lifetime(v.access)) return "For life, from AppSumo";
  if (v.access.source === "comp") return v.access.capped && v.access.until ? `From your event code, until ${esc(v.access.until.slice(0, 10))}` : "Set up by GenClass";
  if (plan.id === "free" || !b.subscription_id) return plan.id === "free" ? "No subscription" : "Set up by GenClass";
  if (b.subscription_status === "past_due" || b.subscription_status === "unpaid") return "Payment due: see Manage billing";
  if (b.cancel_at_period_end) return `Ends ${day(b.current_period_end)}`;
  if (b.subscription_status === "trialing") return `Free trial until ${day(b.current_period_end)}`;
  return `Renews ${day(b.current_period_end)}`;
}

/** A used-against-limit bar; an empty track with no limit. */
function bar(used: number, limit: number | null, what: string): string {
  if (limit === null || limit <= 0) return '<span class="ut-track" aria-hidden="true"></span>';
  return `<progress class="ut-bar" max="${limit}" value="${Math.min(used, limit)}" aria-label="${esc(what)}: ${count(used)} of ${count(limit)}"></progress>`;
}

/** One tile: a label (and a link), the number against its limit, the bar, a line under it. */
function tile(label: string, value: string, b: string, sub: string, link = ""): string {
  return `<div class="ut"><p class="ut-h"><span>${esc(label)}</span>${link}</p>${value}${b}<p class="ut-s">${sub}</p></div>`;
}
const numberOf = (used: number, limit: number | null): string => `<p class="ut-v">${count(used)}${limit === null ? "" : `<span class="of"> / ${count(limit)}</span>`}</p>`;

/**
 * What the account has used of its plan, at the top of the page: the plan, its apps, the busiest app's live fixes this
 * month and today's suggestions, each against its limit. Nothing here is a new number: the apps are the account's,
 * the fixes the dashboard's own counters (src/usage.ts), the suggestions the model's daily count (src/suggest.ts).
 */
function usageStrip(v: BillingView, plan: Plan): string {
  const u = v.usage;
  if (!u) return "";
  const has = v.access.plan;
  // the next plan that would lift a limit the account has reached, named in that tile's line
  const after = (ok: (p: Plan) => boolean): Plan | undefined => PAID_PLANS.slice(PAID_PLANS.indexOf(has) + 1).find(ok) ?? PAID_PLANS.find((p) => p !== has && ok(p));
  const tiles: string[] = [];
  tiles.push(tile("Plan", `<p class="ut-v name">${esc(has.name)}</p>`, "", `${planState(v, plan)}<br>${historyWords(has.limits.history_days)} of history`));
  const life = lifetime(v.access);
  const moreApps = !life && u.apps.limit !== null && u.apps.used >= u.apps.limit ? after((p) => p.limits.apps === null || p.limits.apps > u.apps.limit!) : undefined;
  tiles.push(
    tile(
      "Apps",
      numberOf(u.apps.used, u.apps.limit),
      bar(u.apps.used, u.apps.limit, "Apps"),
      u.apps.limit === null ? "No limit" : life && u.apps.used >= u.apps.limit ? `For more, write to <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>` : moreApps ? `${esc(moreApps.name)}: ${moreApps.limits.apps === null ? "any number" : `up to ${count(moreApps.limits.apps)}`}` : `${count(Math.max(0, u.apps.limit - u.apps.used))} more on ${esc(has.name)}`,
      v.projects?.length ? '<a href="#projects">Manage</a>' : "",
    ),
  );
  if (u.liveFixes) {
    const f = u.liveFixes;
    const full = f.limit !== null && f.used >= f.limit;
    tiles.push(
      tile(
        "Live fixes this month",
        numberOf(f.used, f.limit),
        bar(f.used, f.limit, "Live fixes this month"),
        f.limit === null ? `No limit on ${esc(has.name)}` : full ? `Observe only until ${utcDay(f.resets)}: problems are still reported` : `${u.apps.used > 1 ? `${esc(f.app)}, ` : ""}Resets ${utcDay(f.resets)}`,
      ),
    );
  }
  if (u.suggestions) {
    const s = u.suggestions;
    tiles.push(tile("Suggestions today", numberOf(s.used, s.perDay), bar(s.used, s.perDay, "Suggestions today"), s.used >= s.perDay ? "Used up: more tomorrow" : "Resets at midnight UTC"));
  }
  return `<section class="usage" id="usage" aria-label="What you have used">${tiles.join("")}</section>`;
}

/** The account's projects, each with its plan and the way to change it (its own page). */
function projectsSection(v: BillingView): string {
  if (!v.projects?.length) return "";
  // the same words as the plans table: the days free the first paid plan starts with, while the account has them
  const trial = PAID_PLANS[0] ? (v.trialDays?.[PAID_PLANS[0].id] ?? 0) : 0;
  const rows = v.projects
    .map((p) => {
      const a = p.access;
      const life = a.lifetime === true;
      const what = a.locked
        ? `<span class="tag" style="color:var(--warn);border-color:var(--warn)">${life ? "Not covered" : "Needs a plan"}</span>`
        : a.plan.id === "free"
          ? "Free"
          : `<b>${esc(a.plan.name)}</b>${a.source === "comp" ? (life ? " (for life, from AppSumo)" : " (set up by GenClass)") : ""}`;
      const act = a.source !== null || life ? `<a href="/account/billing?project=${encodeURIComponent(p.id)}">See plan</a>` : `<a class="btn${a.locked ? "" : " ghost"}" href="/account/billing?project=${encodeURIComponent(p.id)}"><span>${a.locked ? "Choose a plan" : trial ? `Start ${trial} days free` : "Upgrade"}</span></a>`;
      return `<tr><td>${esc(p.name)}</td><td>${what}</td><td class="act">${act}</td></tr>`;
    })
    .join("");
  return `<section class="blk team" id="projects">
  <div class="blk-h"><h2>Apps</h2><span class="aside">What your plan covers</span></div>
  <p class="intro">${
    lifetime(v.access)
      ? `Your ${esc(v.access.plan.name)} for life covers ${lifetimeLimits(v.access.plan)}, your oldest apps first. For more, write to <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.`
      : `Free covers ${FREE_APPS === 1 ? "one app" : `${FREE_APPS} apps`}${PAID_PLANS.map((p) => `; ${esc(p.name)} ${p.limits.apps ? `up to ${p.limits.apps} apps` : "every app"}, ${esc(offerText(p, v.country ?? null))}`).join("")}.${PAID_PLANS.every((p) => p.limits.apps !== null) ? " More apps come with Enterprise." : ""}`
  }</p>
  <div class="tablewrap"><table><thead><tr><th>Project</th><th>Plan</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
</section>`;
}

const FREE_APPS = PLANS[0]?.limits.apps ?? 3;

/** The popup's reasons (src/billing.ts FREE_REASONS, kept in step by a test): [value, the words shown]. */
const FREE_REASON_WORDS: readonly (readonly [string, string])[] = [
  ["price", "It costs too much"],
  ["trying", "I'm only trying GenClass out"],
  ["approval", "I need to ask my team or my boss"],
  ["feature", "It's missing something I need"],
  ["unsure", "I'm not sure it works for my app yet"],
  ["other", "Something else"],
];
export const FREE_REASONS_SHOWN = FREE_REASON_WORDS;

export interface ProjectPlanView {
  account: { id: string; email: string | null; githubLogin: string | null };
  apps: { id: string; name: string }[];
  project: { id: string; name: string };
  access: Access;
  /** The project's own subscription, as the webhook wrote it. */
  sub: { status: string | null; periodEnd: string | null; cancels: boolean };
  usage: { used: number; limit: number | null; observe_only: boolean; resets: string } | null;
  /** Days free this account's first plan starts with (billing.ts trialFor); 0: none. */
  trialDays?: number;
  live: boolean;
  testMode: boolean;
  /** The visitor's country (src/plans.ts countryOf): the prices shown are its (priceFor); null or left out: the plan's own. */
  country?: string | null;
  /** Back from Stripe Checkout (?done=1). */
  done: boolean;
  /** Ids of the plans whose checkout is on genclass.dev, as BillingView's. */
  embedded?: string[];
  /** Open the checkout at once (?start=1 with an &interval=). */
  go: boolean;
  /** What the page's Monthly / Yearly switch opens on (src/plans.ts shownInterval); left out: monthly. */
  interval?: Interval;
  /** How the account's own subscription is billed (accounts.billing_interval), for the price of a plan it already has. */
  billed?: string | null;
  /** The project was just added from the genclass command (?from=cli). */
  fromCli: boolean;
  /** Just added on the website (?new=1): after the choice, the app's setup. */
  isNew?: boolean;
  /** Free was chosen for it on this page before (projects.plan_chosen). */
  chosen?: boolean;
  now: Date;
}

/**
 * One project's plan: what it is on, what it has used, and the paid plan large with a tiny "Skip" (Free, after the reason)
 * small under it (the owner's layout, 2026-11-12). The genclass command opens this page when it adds a project.
 */
export function projectPlanPage(nonce: string, v: ProjectPlanView): string {
  const offer = PAID_PLANS[0] ?? null;
  const a = v.access;
  const paid = a.source === "paid";
  // the app has a subscription of its own (bought per app, billing/plans.json version 4): cancelled and resumed here;
  // an app the account's plan covers is cancelled with that plan, on the billing page
  const ownSub = paid && v.live && CANCELLABLE.has(v.sub.status ?? "");
  const name = esc(v.project.name);
  // version 5 (2026-11-13): Pro is the account's, per developer, for up to 3 apps; every new app sees this page, a
  // paying account included (Continue with Pro), and an app past what the plan covers waits here: more apps are
  // Enterprise's, by email
  const proFull = a.locked === "pro_apps";
  // an AppSumo lifetime grant: no plan on sale is offered to it, and no price is shown (src/plans.ts isLifetime)
  const life = a.lifetime === true;
  // the account's plan by the apps it covers (a locked app's access carries Free's), and the next plan with more
  const mine = proFull ? (PAID_PLANS.find((p) => p.limits.apps === a.apps) ?? offer) : offer;
  const bigger = proFull && !life ? (PAID_PLANS.find((p) => p !== mine && (p.limits.apps ?? Infinity) > (a.apps ?? 0)) ?? null) : null;
  // covered: a paid plan or grant, or Free when its file gives what Pro gave (entitlement `cli`, plans.json version 10)
  const freeCovers = !a.locked && a.source === null && hasCli(a);
  const covered = !a.locked && (a.source !== null || freeCovers);
  const status = a.source === "open"
    ? `This server gives every app everything in <b>${esc(a.plan.name)}</b>.`
    : proFull
      ? `Your <b>${esc(mine?.name ?? "paid")}</b> plan${life ? ", for life from AppSumo," : ""} covers up to ${a.apps ?? 0} apps, and <b>${name}</b> is one more. ${
          bigger ? `<b>${esc(bigger.name)}</b> covers ${bigger.limits.apps ? `up to ${bigger.limits.apps} apps` : "every app"}.` : "More apps come with <b>Enterprise</b>, agreed by email."
        }`
      : paid
        ? v.sub.cancels
          ? `<b>${name}</b> is on <b>${esc(a.plan.name)}</b> until ${day(v.sub.periodEnd)}. It is cancelled and will not renew${ownSub ? "; you can resume it below" : ""}.`
          : v.sub.status === "past_due"
            ? `<b>${name}</b> is on <b>${esc(a.plan.name)}</b>. The last payment did not go through: update your card in Manage billing.`
            : `Your <b>${esc(a.plan.name)}</b> plan covers <b>${name}</b>${a.apps ? ` (up to ${a.apps} apps on your account)` : ""}.`
        : a.source === "comp"
          ? `Your <b>${esc(a.plan.name)}</b> plan, ${life ? "for life from AppSumo" : "set up by GenClass"}, covers <b>${name}</b>.`
          : a.locked
            ? `Free covers ${FREE_APPS === 1 ? "one app" : `${FREE_APPS} apps`}, your oldest, and <b>${name}</b> is past it: it needs ${esc(offer?.name ?? "a paid plan")}.`
            : (v.fromCli || v.isNew) && !v.chosen
              ? `<b>${name}</b> is in your account.`
              : `<b>${name}</b> is on <b>Free</b>.`;
  // the month's live fixes, once there are some (a new app's "0 of 100" is one more line to read)
  const usage = v.usage && v.usage.limit !== null && (v.usage.used > 0 || v.usage.observe_only)
    ? `<p class="status">${v.usage.observe_only ? `<b>Observing only.</b> ` : ""}Problems fixed live this month: <b>${v.usage.used} of ${v.usage.limit}</b>.${v.usage.observe_only ? ` GenClass keeps finding and reporting every problem, and stops fixing them on visitors' screens until ${day(v.usage.resets)}, or until this project has ${esc(offer?.name ?? "a paid plan")}.` : ""}</p>`
    : "";
  const notice = v.done && !paid
    ? '<p class="notice n-ok" role="status" id="donemsg"><b>Thanks.</b> This page changes as soon as Stripe confirms your payment, usually within a minute.</p>'
    : v.done
      ? `<p class="notice n-ok" role="status"><b>Thanks.</b> ${name} is on ${esc(a.plan.name)} now. <a href="/account/apps/${encodeURIComponent(v.project.id)}">Open its dashboard</a>.</p>`
      : "";
  const test = v.testMode && v.live ? '<p class="notice" role="note"><b>Stripe test mode.</b> No real money moves. Pay with card 4242 4242 4242 4242, any future date and any CVC.</p>' : "";
  // the card's lines: the first few, the rest folded (the owner, 2026-11-13: "too much written in the plan details")
  // the card is the app's own plan when it covers the app (Free since version 10), else the plan on offer
  const shown = freeCovers ? a.plan : offer;
  const features = shown ? pitchList(pitchLines(shown)) : "";
  // the plan's price both ways it is sold here, the switch that picks one, and the mark on a button that can buy a year
  const country = v.country ?? null;
  const bill: Interval = v.interval ?? "monthly";
  const priceOf = (p: Plan): string => both(esc(priceText(p, country)), yearlyCents(p, country) === null ? null : esc(yearlyText(p)!));
  const flip = (plans: readonly Plan[]): string => billSwitch(plans, country, bill);
  const sells = (p: Plan): string => (yearlyCents(p, country) === null ? "" : " data-yearly");
  const action = covered
    ? `<button class="btn" type="button" data-continue><span>Continue with ${esc(a.plan.name)}</span></button><p class="trialnote">Your current plan.${paid ? ` <a href="#" id="portal">Manage billing</a>` : ""}${ownSub ? (v.sub.cancels ? ` <a href="#" id="resumeplan">Resume plan</a>` : ` <a href="#" id="cancelplan">Cancel plan</a>`) : paid ? ` <a href="/account/billing#manage">Cancel plan</a>` : ""}</p>`
    : proFull
        ? bigger && v.live
          ? `<button class="btn" type="button"${sells(bigger)} data-plan="${esc(bigger.id)}" data-pick><span>Switch to ${esc(bigger.name)}</span></button><p class="trialnote">${priceOf(bigger)}. Or remove an app you no longer use, and this one takes its place.</p>`
          : `<a class="btn" href="mailto:${esc(CONTACT)}?subject=${encodeURIComponent(`GenClass Enterprise: more than ${a.apps ?? 3} apps`)}"><span>Email us about Enterprise</span></a><p class="trialnote">Or remove an app you no longer use, and this one takes its place.</p>`
      : v.live
        ? `<button class="btn" type="button"${sells(offer!)} data-plan="${esc(offer!.id)}" data-pick><span>${v.trialDays ? `Start your ${v.trialDays}-day free trial` : `Start ${esc(offer!.name)}`}</span></button>${v.trialDays ? `<p class="trialnote">${v.trialDays} days free, then ${priceOf(offer!)}. Cancel before the trial ends and you pay nothing.</p>` : ""}`
        : '<span class="muted">Paid plans are not on sale yet.</span>';
  // on Free (covered), the plan with more apps and history under it, with its trial: upgrading stays one click
  const more = freeCovers && v.live && offer
    ? `<div class="plan pick"><h3>${esc(offer.name)}</h3>${flip([offer])}<p class="price">${priceOf(offer)}</p>${pitchList(pitchLines(offer))}
  <div class="act"><button class="btn ghost" type="button"${sells(offer)} data-plan="${esc(offer.id)}" data-pick><span>${v.trialDays ? `Start your ${v.trialDays}-day free trial` : `Start ${esc(offer.name)}`}</span></button>${v.trialDays ? `<p class="trialnote">${v.trialDays} days free, then ${priceOf(offer)}. Cancel before the trial ends and you pay nothing.</p>` : ""}</div></div>`
    : "";
  const card = shown && a.source !== "open"
    ? `${!covered && v.live ? flip(proFull ? (bigger ? [bigger] : []) : [shown]) : ""}<div class="plan pick big"><h3>${esc(shown.name)}${covered ? ' <span class="tag">Your plan</span>' : ""}</h3><p class="price">${life ? "Lifetime, from AppSumo" : freeCovers ? "US$0, no card" : covered ? esc(billedText(shown, v.billed, v.country ?? null)) : priceOf(shown)}</p>${features}
  <div class="act">${action}</div></div>${more}
  ${a.locked || covered ? "" : `<p class="free"><a href="#why" class="linkish" id="free">Skip</a></p>
  <dialog id="why" class="why" aria-labelledby="whyh">
    <form id="whyform">
      <h2 id="whyh">What's stopping you from paying?</h2>
      <p class="muted">Pick one. It tells us what to fix.</p>
      <fieldset>${FREE_REASON_WORDS.map(([val, words]) => `<label><input type="radio" name="why" value="${esc(val)}"> ${esc(words)}</label>`).join("")}</fieldset>
      <textarea id="whynote" maxlength="500" placeholder="Anything else? (optional)"></textarea>
      <p class="err" id="whyerr" role="alert"></p>
      <div class="why-act"><button class="btn" type="button" id="whyteam"><span>Start ${esc(offer.name)} instead</span></button><button class="btn ghost" type="submit" id="whygo" disabled><span>Continue with Free (limited)</span></button></div>
    </form>
  </dialog>`}`
    : a.source === "open"
      ? `<div class="act"><button class="btn" type="button" data-continue><span>Continue</span></button></div>`
      : "";
  // a locked app's dashboard is this page, so what its Project Settings would offer is here too: move it to an account
  // with room for it (src/move.ts), or delete it to make room (the owner, 2026-11-30: stuck on a paywalled app)
  const elsewhere = a.locked
    ? `<section class="blk lk-else" id="else">
  <div class="blk-h"><h2>Or move it, or delete it</h2></div>
  <p class="intro">Give ${name} to another GenClass account with room for it: its key, data and settings go with it, so nothing changes on your site. Ask for their account ID (on their Account settings); they get an email and accept.</p>
  <form class="acct-form mv-form" id="mvform" novalidate><input type="text" name="to" id="mvto" placeholder="Their account ID" autocomplete="off" spellcheck="false" maxlength="40" aria-label="The other account's ID"><button class="btn ghost" type="submit" id="mvsend"><span>Send request</span></button></form>
  <p class="intro hidden" id="mvwait" role="status">Waiting for <b id="mvwho"></b> to accept, until <span id="mvuntil"></span>. <a href="#" id="mvcancel">Cancel request</a></p>
  <p class="err" id="mverr" role="alert"></p>
  <p class="intro">Or delete ${name} and all its data.</p>
  <div class="acct-form"><button class="btn danger" type="button" id="delproj"><span>Delete ${name}</span></button></div>
  <p class="err" id="delerr" role="alert"></p>
  <p class="intro">If you set ${name}'s Sentry envelopes to be copied to your own Sentry project, the copies go on whatever the plan. You can stop them here.</p>
  <div class="acct-form"><button class="btn ghost" type="button" data-upstop="${esc(v.project.id)}">Stop the copies</button></div>
  <p class="intro hidden" id="upstop-st" role="status"></p>
</section>`
    : "";
  const body = `
<div class="sb-page planpage" id="mc" tabindex="-1">
<header class="sb-ph" id="top"><div>
  <h1>Choose a plan for ${name}</h1>
  <p class="status" id="status">${status}</p>
  ${usage}
</div></header>
${notice}${test}
<section class="blk" id="plan" data-bill="${bill}">
  ${card}
  <p class="err" id="planerr" role="alert"></p><p class="err" id="portalerr" role="alert"></p><p class="err" id="cancelerr" role="alert"></p>
  <p class="intro"><a href="/account/billing#projects">All your projects and their plans</a></p>
  ${ownSub && !v.sub.cancels ? cancelDialogs() : ""}
</section>
${elsewhere}
</div>
<script type="application/json" id="cfg">${embed({ project: v.project.id, go: v.go && !covered && !proFull && v.live, wait: v.done && !paid, cli: v.fromCli, isNew: !!v.isNew, ...(v.embedded?.length ? { embedded: v.embedded } : {}) })}</script>`;
  const script = `
(function(){
  gcDropQuery(["project"]);
  var cfg = JSON.parse(document.getElementById("cfg").textContent);
  // a locked app: move it to another account (src/move.ts), or delete it
  (function(){
    var f = document.getElementById("mvform"); if (!f) return;
    var wait = document.getElementById("mvwait"), err = document.getElementById("mverr"), send = document.getElementById("mvsend");
    var url = "/api/account/projects/" + encodeURIComponent(cfg.project) + "/move";
    function call(m, body){
      return fetch(url, { method: m, credentials: "same-origin", headers: { accept: "application/json", "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined })
        .then(function(r){ if (r.status === 204) return {}; return r.json().catch(function(){ return {}; }).then(function(j){ if (!r.ok) throw new Error((j && j.error) || "HTTP " + r.status); return j; }); });
    }
    function show(p){
      f.classList.toggle("hidden", !!p); wait.classList.toggle("hidden", !p);
      if (p) { document.getElementById("mvwho").textContent = p.to; document.getElementById("mvuntil").textContent = new Date(p.expires).toLocaleDateString(undefined, { month: "short", day: "numeric" }); }
    }
    call("GET").then(function(j){ show(j.pending); }, function(){});
    f.addEventListener("submit", function(e){
      e.preventDefault(); err.textContent = "";
      var to = (f.elements.to.value || "").trim(); if (!to) { err.textContent = "Enter the other account's ID."; f.elements.to.focus(); return; }
      gcBusy(send, true, "Sending...");
      call("POST", { to: to }).then(function(j){ f.elements.to.value = ""; show(j.pending); }, function(x){ err.textContent = x.message.charAt(0).toUpperCase() + x.message.slice(1) + "."; }).then(function(){ gcBusy(send, false); });
    });
    document.getElementById("mvcancel").addEventListener("click", function(e){
      e.preventDefault(); err.textContent = "";
      call("DELETE").then(function(){ show(null); }, function(x){ err.textContent = x.message + "."; });
    });
    var d = document.getElementById("delproj"), derr = document.getElementById("delerr"), label = d.textContent;
    d.addEventListener("click", function(){
      derr.textContent = "";
      // the first click asks, the second (within 6 s) deletes the project and its data
      if (d.getAttribute("data-armed") !== "1") {
        d.setAttribute("data-armed", "1"); d.querySelector("span").textContent = "Confirm: delete it and its data";
        setTimeout(function(){ if (d.getAttribute("data-armed") === "1" && !d.disabled) { d.removeAttribute("data-armed"); d.querySelector("span").textContent = label; } }, 6000);
        return;
      }
      gcBusy(d, true, "Deleting...");
      fetch("/api/account/projects/" + encodeURIComponent(cfg.project), { method: "DELETE", credentials: "same-origin", headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ confirm: "delete" }) })
        .then(function(r){ if (r.ok) { location.href = "/account?deleted=project"; return; } return r.json().catch(function(){ return {}; }).then(function(j){ throw new Error((j && j.error) || "HTTP " + r.status); }); })
        .catch(function(x){ derr.textContent = "Not deleted: " + x.message + "."; gcBusy(d, false); d.removeAttribute("data-armed"); d.querySelector("span").textContent = label; });
    });
  })();
  var b = document.querySelector("[data-plan]");
  if (b) b.addEventListener("click", function(){
    var err = document.getElementById("planerr"); err.textContent = "";
    // the checkout on genclass.dev, back to this app's page when done; Stripe's own page when it is not embedded
    var every = gcInterval(b), q = new URLSearchParams({ plan: b.getAttribute("data-plan"), project: cfg.project });
    if (every === "yearly") q.set("interval", "yearly");
    var start = "/account/billing/start?" + q.toString();
    if ((cfg.embedded || []).indexOf(b.getAttribute("data-plan")) >= 0) { gcBusy(b, true, "One moment..."); location.href = start; return; }
    gcBusy(b, true, "Opening Stripe...");
    // (no url: Checkout became embedded after this page was drawn)
    gcPost("/api/billing/checkout", { plan: b.getAttribute("data-plan"), project_id: cfg.project, interval: every }).then(function(j){ location.href = j.url || start; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
  });
  if (b) b.focus();
  // back from the checkout page (the browser's Back keeps this page as it was): the button works again
  window.addEventListener("pageshow", function(e){ if (e.persisted && b) gcBusy(b, false); });
  // sent here by the genclass command to start the plan: the same click a person would make
  if (b && cfg.go) b.click();
  // the small way on: Free for this app, for now, once the person has said what stops them from paying (the
  // genclass command waits for this choice or a payment)
  var fr = document.getElementById("free");
  var why = document.getElementById("why");
  var go = document.getElementById("whygo");
  if (fr && why) {
    fr.addEventListener("click", function(e){ e.preventDefault(); if (why.showModal) why.showModal(); else why.setAttribute("open", ""); });
    why.querySelectorAll("input[name=why]").forEach(function(r){ r.addEventListener("change", function(){ go.disabled = false; }); });
    document.getElementById("whyteam").addEventListener("click", function(){ if (why.close) why.close(); else why.removeAttribute("open"); if (b) b.click(); });
    document.getElementById("whyform").addEventListener("submit", function(e){
      e.preventDefault();
      var picked = why.querySelector("input[name=why]:checked");
      var err = document.getElementById("whyerr"); err.textContent = "";
      if (!picked) { err.textContent = "Pick what is stopping you."; return; }
      gcBusy(go, true, "Saving...");
      gcPost("/api/billing/projects/" + encodeURIComponent(cfg.project) + "/free", { reason: picked.value, note: document.getElementById("whynote").value }).then(function(){
        location.href = "/account/apps/" + encodeURIComponent(cfg.project) + (cfg.isNew && !cfg.cli ? "#connect" : "");
      }, function(e2){ err.textContent = gcWhy(e2); gcBusy(go, false); });
    });
  }
  gcCancel(cfg.project);
  var portal = document.getElementById("portal");
  if (portal) portal.addEventListener("click", function(e){
    e.preventDefault();
    var err = document.getElementById("portalerr"); err.textContent = "";
    gcPost("/api/billing/portal", {}).then(function(j){ location.href = j.url; }, function(e2){ err.textContent = gcWhy(e2); });
  });
  // a paying account goes on with its plan: the app's dashboard (its setup for one new on the website; the genclass
  // command has set it up already, so it never lands on the website's setup with other modes ticked)
  var cont = document.querySelector("[data-continue]");
  if (cont) cont.addEventListener("click", function(){
    var err = document.getElementById("planerr"); err.textContent = "";
    gcBusy(cont, true, "One moment...");
    gcPost("/api/billing/projects/" + encodeURIComponent(cfg.project) + "/continue", {}).then(function(){
      location.href = "/account/apps/" + encodeURIComponent(cfg.project) + (cfg.isNew && !cfg.cli ? "#connect" : "");
    }, function(e){ err.textContent = gcWhy(e); gcBusy(cont, false); });
  });
  if (cfg.wait) {
    var tries = 0;
    var timer = setInterval(function(){
      if (++tries > 40) { clearInterval(timer); return; }
      fetch("/api/billing?project=" + encodeURIComponent(cfg.project), { headers: { accept: "application/json" }, cache: "no-store", credentials: "same-origin" })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(j){ if (j && j.project && j.project.source === "paid" && !j.project.locked) { clearInterval(timer); location.reload(); } })
        .catch(function(){});
    }, 3000);
  }
})();`;
  const label = v.account.email ?? (v.account.githubLogin ? `@${v.account.githubLogin}` : "Your account");
  return studioPage(nonce, {
    title: `${paid || a.source === "comp" || a.source === "open" ? "The plan for" : "Choose a plan for"} ${v.project.name} | GenClass`,
    account: true,
    // the organization's plan in the header: an app past Pro's apps is locked, but its account is on Pro
    org: { name: orgName(label), plan: a.locked === "pro_apps" && offer ? offer.name : a.plan.name, href: "/account" },
    projects: v.apps,
    project: null,
    user: { label, sub: orgName(label) },
    ...orgRail("billing"),
    railLabel: "Organization",
    css: DASH_CSS + ORG_CSS + BILLING_CSS + ".planpage .sb-ph{text-align:center}.planpage .sb-ph>div{margin:0 auto}.planpage #plan{background:none;border:0;box-shadow:none;padding:0;display:flex;flex-direction:column;align-items:center;gap:0}.planpage #plan .intro{margin:20px auto 0;text-align:center}.planpage #plan .err:empty{display:none}.planpage .notice{max-width:440px;margin-left:auto;margin-right:auto}.planpage .acct-form{justify-content:center}.plan.big{width:100%;max-width:440px;padding:24px 24px 22px;gap:8px}.plan.big h3{font-size:24px;letter-spacing:-.01em}.plan.big .price{font-size:15px;font-weight:600;margin-top:2px}.plan.big ul{margin-top:6px;gap:6px}.plan.big li{font-size:13.5px}.plan.big .pmore{font-size:12.5px}.plan.big .pmore ul{margin-top:6px}.plan.big .act{padding-top:12px}.plan.big .act .btn{width:100%;justify-content:center;padding:11px 16px;font-size:14.5px}.free{margin-top:12px;font-size:11px;width:100%;max-width:440px;text-align:center}.linkish{background:none;border:0;padding:0;font:inherit;font-size:11px;color:var(--ink3);text-decoration:underline;cursor:pointer}.linkish:disabled{opacity:.6;cursor:default}.planpage .linkish{display:inline-block;padding:6px 12px;margin:-6px -12px}.trialnote{margin:10px 0 0;font-size:13px;color:var(--ink3);text-align:center;width:100%}dialog.why{margin:auto;max-height:calc(100vh - 32px);overflow:auto;max-width:460px;width:calc(100% - 32px);border:1px solid var(--rule);border-radius:14px;background:var(--paper);color:var(--ink);padding:24px 24px 20px}dialog.why::backdrop{background:rgba(0,0,0,.62)}dialog.why h2{font-size:21px;margin:0 0 4px}dialog.why fieldset{border:0;padding:0;margin:14px 0 6px}dialog.why label{display:flex;gap:10px;align-items:center;padding:7px 0;font-size:15px;cursor:pointer}dialog.why textarea{margin-top:6px}.why-act{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}.planpage #plan .cx .err:empty{display:none}.planpage .lk-else{max-width:520px;margin:32px auto 0}.planpage .lk-else .acct-form{justify-content:flex-start}.planpage .lk-else .mv-form input{flex:1 1 200px;max-width:300px;font-family:var(--mono)}.planpage .lk-else .err:empty{display:none}" + CANCEL_CSS,
    body,
    // a locked app's page: the owner can stop the copies to their own Sentry here too (pages.ts UPSTOP_JS)
    script: CLIENT_JS + CANCEL_JS + BILL_JS + script + (a.locked ? UPSTOP_JS : ""),
  });
}

/** Back from Checkout and the plan bought is not on the account yet: that plan ("paid": any paid plan), else null. */
function awaited(v: BillingView, current: Plan): string | null {
  if (!v.done) return null;
  if (v.switchTo && v.switchTo !== current.id) return v.switchTo;
  return current.id === "free" ? "paid" : null;
}

const who = (x: { email: string | null; githubLogin: string | null }): string => x.email ?? (x.githubLogin ? `@${x.githubLogin}` : "A GenClass account");

/** The Team section: seats, members, invite links (the owner's side) and the teams this account is a member of. */
function teamSection(v: BillingView): string {
  const t = v.team;
  if (!t) return "";
  const holds = t.seats === null || t.seats > 1;
  const sold = PAID_PLANS.filter((p) => p.per_seat === true || p.limits.seats === null || (p.limits.seats ?? 1) > 1).map((p) => p.name);
  const aside = t.seats === null ? `${t.used} ${t.used === 1 ? "person" : "people"}` : `${t.used} of ${t.seats} seat${t.seats === 1 ? "" : "s"} used`;
  let own: string;
  if (!holds) {
    own = `<p class="intro">${
      t.access.plan.per_seat === true
        ? "Your plan has one seat, yours. Add seats in Manage billing to invite your team."
        : `The ${esc(t.access.plan.name)} plan is for one person.${sold.length ? ` Your team comes with ${esc(sold.join(" and "))}: members open the dashboards of your apps with their own sign-in.` : ""}`
    }</p>`;
  } else {
    const over = t.members.some((m) => !m.active);
    const members = t.members.length
      ? `<div class="tablewrap"><table class="dt rows"><thead><tr><th>Member</th><th>Joined</th><th>Access</th><th></th></tr></thead><tbody>${t.members
          .map(
            (m) =>
              `<tr><td>${esc(who(m))}</td><td data-l="Joined">${time(m.joined)}</td><td data-l="Access">${m.active ? "Dashboards" : '<span class="muted">No seat</span>'}</td><td class="act"><button class="btn sm ghost" type="button" data-rmmember="${esc(m.id)}" aria-label="Remove ${esc(who(m))} from your team">Remove</button></td></tr>`,
          )
          .join("")}</tbody></table></div>`
      : '<p class="intro">No members yet. Make an invite link and send it to a teammate: it works once, for 7 days.</p>';
    const invites = t.invites.length
      ? `<div class="tablewrap"><table class="dt rows"><thead><tr><th>Invite link</th><th>Made</th><th>Expires</th><th></th></tr></thead><tbody>${t.invites
          .map((i) => `<tr><td>Not used yet</td><td data-l="Made">${time(i.created)}</td><td data-l="Expires">${time(i.expires)}</td><td class="act"><button class="btn sm ghost" type="button" data-rminvite="${esc(i.id)}">Revoke</button></td></tr>`)
          .join("")}</tbody></table></div>`
      : "";
    own = `<p class="intro">Members open the dashboards of your apps with their own sign-in. They cannot change an app, its forwarding or export, or see billing. You are the first seat.</p>
  ${over ? '<p class="intro"><b>More members than seats.</b> The members marked No seat cannot open your dashboards until you add seats in Manage billing or remove someone.</p>' : ""}
  ${members}${invites}
  <div class="acct-form"><button class="btn ghost" type="button" id="invite"><span>Make an invite link</span></button></div>
  <p class="err" id="teamerr" role="alert"></p><p class="ok" id="teamok" role="status"></p>`;
  }
  const mine = v.memberships?.length
    ? `<div class="blk-h"><h2>Teams you are in</h2></div>
  <div class="tablewrap"><table class="dt rows"><thead><tr><th>Team of</th><th>Joined</th><th>Access</th><th></th></tr></thead><tbody>${v.memberships
    .map(
      (m) =>
        `<tr><td>${esc(who(m))}</td><td data-l="Joined">${time(m.joined)}</td><td data-l="Access">${m.active ? "Dashboards" : '<span class="muted">No seat now</span>'}</td><td class="act"><button class="btn sm ghost" type="button" data-leave="${esc(m.ownerId)}" aria-label="Leave the team of ${esc(who(m))}">Leave</button></td></tr>`,
    )
    .join("")}</tbody></table></div>
  <p class="err" id="leaveerr" role="alert"></p>`
    : "";
  return `<section class="blk team" id="team">
  <div class="blk-h"><h2>Team</h2><span class="aside">${esc(aside)}</span></div>
  ${own}
  ${mine}
</section>`;
}

/** "Pro and Business start with 7 days free. ": the plans this account can still try, when they all start with the same days. */
function trialAside(v: BillingView): string {
  const t = PAID_PLANS.filter((p) => (v.trialDays?.[p.id] ?? 0) > 0);
  const days = new Set(t.map((p) => v.trialDays![p.id]));
  return t.length && days.size === 1 ? `${esc(t.map((p) => p.name).join(" and "))} ${t.length > 1 ? "start" : "starts"} with ${[...days][0]} days free. ` : "";
}

export function billingPage(nonce: string, v: BillingView): string {
  const plan = planById(v.billing.plan);
  const want = awaited(v, plan);
  const a = v.account;
  const manage = v.live && v.billing.stripe_customer_id;
  // cancelling and resuming are GenClass's own (the popups below), for a subscription that still exists
  const holds = !!manage && !!v.billing.subscription_id && CANCELLABLE.has(v.billing.subscription_status ?? "");
  const cancelBtn = !holds
    ? ""
    : v.billing.cancel_at_period_end
      ? '<button class="btn" type="button" id="resumeplan"><span>Resume plan</span></button>'
      : '<button class="btn ghost" type="button" id="cancelplan"><span>Cancel plan</span></button>';
  let notice = "";
  if (v.done) {
    const to = want && want !== "paid" ? planById(want) : null;
    notice = to
      ? `<p class="notice n-ok" role="status" id="donemsg"><b>Thanks.</b> This page changes to ${esc(to.name)} as soon as Stripe confirms your payment, usually within a minute (a bank debit can take a few days). Your ${esc(plan.name)} plan stays until then, then ends, and its unused days are refunded to the card or account that paid for it.</p>`
      : want
        ? '<p class="notice n-ok" role="status" id="donemsg"><b>Thanks.</b> This page changes to your new plan as soon as Stripe confirms your payment, usually within a minute (a bank debit can take a few days).</p>'
        : `<p class="notice n-ok" role="status"><b>Thanks.</b> You are on the ${esc(plan.name)} plan now.</p>`;
  }
  const subscribed = !!v.billing.subscription_id && LIVE_STATUSES.has(v.billing.subscription_status ?? "") && plan.id !== "free";
  const between = switchable();
  const switchNote =
    subscribed && v.live && !want && between
      ? `<p class="intro">Switching between ${esc(between)} opens Stripe's checkout for the new plan. Your current plan stays until that payment goes through, then ends at once, and its unused days are refunded to the card or account that paid for it.</p>`
      : "";
  // Stripe Managed Payments: Link is the merchant of record, so the page names it next to the plans
  const managed = v.live && v.managedPlans?.length
    ? `<p class="intro">${esc(v.managedPlans.join(" and "))} ${v.managedPlans.length > 1 ? "are" : "is"} sold through Link, Stripe's merchant of record service.</p>`
    : "";
  const custom =
    PAID_PLANS.includes(plan) && entitled(plan, "custom_model") && !!v.billing.subscription_id
      ? `<p class="status">A person from GenClass emails ${a.email ? esc(a.email) : "you"} within 1 business day of your purchase to start training your custom model. You can also write to <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.</p>`
      : "";
  const test =
    v.testMode && v.live
      ? '<p class="notice" role="note"><b>Stripe test mode.</b> Only accounts listed in STRIPE_TEST_ACCOUNTS can buy, and no real money moves. Pay with card 4242 4242 4242 4242, any future date and any CVC.</p>'
      : "";
  // one line on where to ask (src/help.ts): beside Manage billing and Cancel plan for who has them, else under the plans
  const help = `<p class="intro" id="billhelp">${helpLine("Billing problem?")}</p>`;
  // an AppSumo lifetime grant sees its own plan, for life, and no plan on sale (no prices, no trial)
  const life = lifetime(v.access);
  const plansBlock = life
    ? `<section class="blk" id="plans">
  <div class="blk-h"><h2>Your plan</h2></div>
  ${lifetimeCard(v)}
  <p class="intro">Need more apps or a team? Write to <a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>.</p>
  ${manage ? "" : help}
</section>`
    : `<section class="blk" id="plans" data-bill="${billOn(v)}">
  <div class="blk-h"><h2>Plans</h2>${PAID_PLANS.length ? `<span class="aside">${trialAside(v)}US dollars${PAID_PLANS.some((p) => yearlyCents(p, v.country ?? null) !== null) ? "" : ", billed monthly"}</span>` : ""}</div>
  ${billSwitch(PAID_PLANS, v.country ?? null, billOn(v))}
  ${plansTable(v, plan)}
  <p class="vb-foot vb-cmp" data-vibe><button type="button" data-mode-set="dev">Compare every feature</button></p>
  <p class="err" id="planerr" role="alert"></p>
  ${switchNote}${managed}
  <p class="intro">${esc(PLANS_FILE.footer).replace(esc(CONTACT), `<a href="mailto:${esc(CONTACT)}">${esc(CONTACT)}</a>`).replace("Contact sales", '<a href="https://genclass.dev/enterprise#contact">Contact sales</a>')}</p>
  ${manage ? "" : help}
</section>`;
  const body = `
<div class="sb-page" id="mc" tabindex="-1">
<header class="sb-ph" id="top"><div>
  <h1>Plan and billing</h1>
  <p class="status" id="status">${statusLine(v, plan)}</p>
  ${custom}
</div></header>
${notice}${test}
${usageStrip(v, plan)}
${plansBlock}
${
  manage
    ? `<section class="blk" id="manage">
  <div class="blk-h"><h2>Manage billing</h2><span class="aside">On Stripe</span></div>
  <p class="intro">Card${PAID_PLANS.some((p) => p.per_seat === true) ? ", invoices and seats" : " and invoices"}.${holds ? (v.billing.cancel_at_period_end ? " Your plan is set to end: resume it here." : " Cancel your plan here.") : ""}</p>
  <div class="acct-form"><button class="btn ghost" type="button" id="portal"><span>Manage billing</span></button>${cancelBtn}</div>
  <p class="err" id="portalerr" role="alert"></p><p class="err" id="cancelerr" role="alert"></p>
  ${help}
  ${holds && !v.billing.cancel_at_period_end ? cancelDialogs() : ""}
</section>`
    : ""
}
${projectsSection(v)}
${teamSection(v)}
</div>
<script type="application/json" id="cfg">${embed({ want, ...(v.go === true ? { go: true } : {}), ...(v.next ? { next: v.next, done: v.done } : {}), ...(v.offer && v.picked ? { offer: v.offer, offerPlan: v.picked } : {}), ...(v.embedded?.length ? { embedded: v.embedded } : {}) })}</script>`;

  const script = `
(function(){
  var cfg = JSON.parse(document.getElementById("cfg").textContent);
  // an offer link keeps its plan and code in the address, so a reload still shows the offer's days
  gcDropQuery(cfg.offer ? ["plan", "offer"] : []);
  document.querySelectorAll("[data-plan]").forEach(function(b){
    b.addEventListener("click", function(){
      var err = document.getElementById("planerr"); err.textContent = "";
      var body = { plan: b.getAttribute("data-plan") }, seats = document.querySelector('[data-seats="' + body.plan + '"]');
      if (cfg.next) body.next = cfg.next;
      if (cfg.offer && cfg.offerPlan === body.plan) body.offer = cfg.offer;
      if (seats) {
        var n = Number(seats.value), min = Number(seats.getAttribute("data-min")) || 1;
        if (!(n >= min && n <= ${MAX_SEATS} && Math.floor(n) === n)) { err.textContent = "Seats is a whole number from " + min + " to ${MAX_SEATS}. For a larger team, email ${esc(CONTACT)}."; return; }
        body.seats = n;
      }
      body.interval = gcInterval(b);
      // the checkout on genclass.dev, which asks for the session itself; Stripe's own page when it is not embedded
      var q = new URLSearchParams({ plan: body.plan });
      if (body.seats) q.set("seats", String(body.seats));
      if (body.interval === "yearly") q.set("interval", "yearly");
      if (body.offer) q.set("offer", body.offer);
      if (body.next) q.set("next", body.next);
      var start = "/account/billing/start?" + q.toString();
      if ((cfg.embedded || []).indexOf(body.plan) >= 0) { gcBusy(b, true, "One moment..."); location.href = start; return; }
      gcBusy(b, true, "Opening Stripe...");
      // (no url: Checkout became embedded after this page was drawn)
      gcPost("/api/billing/checkout", body).then(function(j){ location.href = j.url || start; }, function(e){ err.textContent = gcWhy(e); gcBusy(b, false); });
    });
  });
  // a plan sold per seat: the - and + buttons, and the total for the seats, a month and a year, kept in step
  document.querySelectorAll("[data-seatbox]").forEach(function(box){
    var input = box.querySelector("input"), out = box.querySelector(".seattotal"), pm = out.querySelector(".pm"), py = out.querySelector(".py");
    var min = Number(input.getAttribute("data-min")) || 1, max = Number(input.getAttribute("max")) || ${MAX_SEATS};
    var m = Number(box.getAttribute("data-m")), y = Number(box.getAttribute("data-y"));
    function money(c){ return "$" + (c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 }); }
    function seatsNow(){ return Math.min(max, Math.max(min, Math.round(Number(input.value)) || min)); }
    function show(){ var n = seatsNow(); (pm || out).textContent = money(m * n) + " a month"; if (py) py.textContent = money(y * n) + " a year"; }
    box.querySelectorAll("[data-step]").forEach(function(b){
      b.addEventListener("click", function(){ input.value = String(Math.min(max, Math.max(min, seatsNow() + Number(b.getAttribute("data-step"))))); show(); });
    });
    input.addEventListener("input", show);
    input.addEventListener("change", function(){ input.value = String(seatsNow()); show(); });
  });
  // the team: an invite link is shown once; removing, revoking and leaving take two clicks (gcArm)
  var teamerr = document.getElementById("teamerr"), teamok = document.getElementById("teamok"), invite = document.getElementById("invite");
  if (invite) invite.addEventListener("click", function(){
    teamerr.textContent = ""; teamok.textContent = ""; gcBusy(invite, true, "Making the link...");
    gcPost("/api/team/invites", {}).then(function(j){
      gcBusy(invite, false);
      teamok.textContent = "Send this link to one person. It works once, for 7 days, and is not shown again: ";
      var c = document.createElement("code"); c.textContent = j.url; teamok.appendChild(c);
    }, function(e){ teamerr.textContent = gcWhy(e); gcBusy(invite, false); });
  });
  function gone(sel, attr, url, label, errId){
    document.querySelectorAll(sel).forEach(function(b){
      b.addEventListener("click", function(){
        if (!gcArm(b, label)) return;
        b.disabled = true;
        gcPost(url + encodeURIComponent(b.getAttribute(attr)), undefined, "DELETE").then(function(){ location.reload(); }, function(e){ var x = document.getElementById(errId); if (x) x.textContent = gcWhy(e); b.disabled = false; });
      });
    });
  }
  gone("[data-rmmember]", "data-rmmember", "/api/team/members/", "Confirm remove", "teamerr");
  gone("[data-rminvite]", "data-rminvite", "/api/team/invites/", "Confirm revoke", "teamerr");
  gone("[data-leave]", "data-leave", "/api/team/memberships/", "Confirm leave", "leaveerr");
  var pick = document.querySelector("[data-pick]");
  if (pick) pick.focus();
  // back from the checkout page (the browser's Back keeps this page as it was): the buttons work again
  window.addEventListener("pageshow", function(e){ if (e.persisted) document.querySelectorAll("[data-plan]").forEach(function(x){ if (x.disabled) gcBusy(x, false); }); });
  // sent here to start that plan (the address said so, and it is gone from the address bar by now, so a reload
  // does not start it again): the same click a person would make, with the seats the page shows
  if (pick && cfg.go) pick.click();
  var portal = document.getElementById("portal");
  if (portal) portal.addEventListener("click", function(){
    var err = document.getElementById("portalerr"); err.textContent = "";
    gcBusy(portal, true, "Opening Stripe...");
    gcPost("/api/billing/portal", {}).then(function(j){ location.href = j.url; }, function(e){ err.textContent = gcWhy(e); gcBusy(portal, false); });
  });
  gcCancel(null);
  // back from a checkout started on a page check, the plan already showing: the report, which now opens with Pro
  if (cfg.next && cfg.done && !cfg.want) { location.replace(cfg.next); return; }
  if (cfg.want) {
    var tries = 0;
    var timer = setInterval(function(){
      if (++tries > 40) { clearInterval(timer); var m = document.getElementById("donemsg"); if (m) m.lastChild.textContent = " Stripe has not told us yet. Reload this page in a few minutes; if your plan still shows Free, email ${esc(CONTACT)}."; return; }
      fetch("/api/billing", { headers: { accept: "application/json" }, cache: "no-store", credentials: "same-origin" })
        .then(function(r){ return r.ok ? r.json() : null; })
        .then(function(j){
          if (j && j.plan && (cfg.want === "paid" ? j.plan !== "free" : j.plan === cfg.want)) { clearInterval(timer); if (cfg.next) location.replace(cfg.next); else location.reload(); }
        })
        .catch(function(){});
    }, 3000);
  }
})();`;
  const label = a.email ?? (a.githubLogin ? `@${a.githubLogin}` : "Your account");
  return studioPage(nonce, {
    title: "Plan and billing | GenClass",
    account: true,
    org: { name: orgName(label), plan: v.access.plan.name, href: "/account" },
    projects: v.apps,
    project: null,
    user: { label, sub: orgName(label) },
    ...orgRail("billing"),
    railLabel: "Organization",
    css: DASH_CSS + ORG_CSS + BILLING_CSS + CANCEL_CSS,
    body,
    script: CLIENT_JS + CANCEL_JS + BILL_JS + script,
  });
}

// --------------------------------------------------------------------------------------------- the checkout on genclass.dev

/**
 * What a checkout charges, as the checkout pages say it: "$25 a month", "$790 a year for 5 seats". The buyer's
 * country's price for monthly billing (src/plans.ts priceFor), the plan's own for yearly.
 */
export function chargeText(plan: Plan, o: { seats: number; yearly: boolean; country: string | null }): string {
  const cents = o.yearly ? plan.price_usd_cents.yearly : priceFor(plan, o.country).price_usd_cents.monthly;
  if (!cents) return priceText(plan, o.country);
  const per = plan.per_seat === true;
  return `${dollars(cents * (per ? o.seats : 1))} a ${o.yearly ? "year" : "month"}${per ? ` for ${o.seats} seat${o.seats === 1 ? "" : "s"}` : ""}`;
}

/** Stripe.js, versioned on the release of the API version the worker pins (src/stripe.ts STRIPE_VERSION, basil). */
export const STRIPE_JS = "https://js.stripe.com/basil/stripe.js";

/**
 * The checkout page's Content-Security-Policy: the account pages' own (src/pages.ts securityHeaders) plus what Stripe's
 * security guide lists for Stripe.js, Checkout and Link ("Content Security Policy"), and nothing else. Only this page
 * has it.
 */
export function checkoutCsp(nonce: string): string {
  return (
    `default-src 'none'; script-src 'nonce-${nonce}' https://js.stripe.com https://*.js.stripe.com https://checkout.stripe.com; ` +
    `style-src 'nonce-${nonce}' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; ` +
    `connect-src 'self' https://api.stripe.com https://checkout.stripe.com https://link.com https://*.link.com; ` +
    `img-src 'self' data: https://genclass.dev https://*.stripe.com https://*.link.com; ` +
    `frame-src 'self' https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://checkout.stripe.com https://link.com https://*.link.com; ` +
    `base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
  );
}

export interface CheckoutView {
  account: { id: string; email: string | null; githubLogin: string | null };
  apps: { id: string; name: string }[];
  access: Access;
  plan: Plan;
  /** Days free the checkout should start with (billing.ts trialFor); the form's answer has the last word. */
  trialDays: number;
  /** The account pays for another plan now: this checkout replaces it. */
  switching: boolean;
  /** That plan is paid, so its unused days go back to the buyer (a trial has none). */
  refund: boolean;
  /** chargeText: "$25 a month". */
  charge: string;
  /** The same checkout billed the other way (a plan with a yearly price): "Or $25 a month", and this page with it. */
  other?: { charge: string; href: string } | null;
  /** When the trial ends and the first charge is made (now plus trialDays), or null with no trial. */
  chargeOn: Date | null;
  /** The publishable key the form mounts with, or null: the page opens Stripe's own page instead. */
  key: string | null;
  /** What the page sends POST /api/billing/checkout. */
  body: Record<string, unknown>;
  /** Where "Back" goes: the plan page, the app's plan page, or the page check's report. */
  back: string;
  testMode: boolean;
}

const CHECKOUT_CSS =
  ".co{box-sizing:border-box;max-width:592px;margin:0 auto;padding:12px 16px 48px}.co h1{font-size:28px;line-height:1.2;margin:0 0 8px;letter-spacing:-.01em}.co .lead{margin:0;color:var(--ink2);font-size:15px}" +
  ".co .lead.other{margin-top:6px;font-size:13px}.co .lead.other a{color:var(--ink2)}.co .lead.test{margin-top:6px;font-size:13px;color:var(--ink3)}#checkout{margin-top:24px}#cowait{margin-top:24px;color:var(--ink3);font-size:14px}.co .err{margin-top:20px}.co .err:empty{display:none}" +
  ".co .back{margin-top:20px;font-size:13px}.co .back a{color:var(--ink3)}.co .back a+a{margin-left:16px}.co .acts{margin-top:24px}.co .acts[hidden]{display:none}";

/** The organization frame the checkout pages share with the plan page. */
function checkoutFrame(nonce: string, o: { title: string; account: CheckoutView["account"]; apps: CheckoutView["apps"]; planName: string; body: string; script: string }): string {
  const label = o.account.email ?? (o.account.githubLogin ? `@${o.account.githubLogin}` : "Your account");
  return studioPage(nonce, {
    title: o.title,
    account: true,
    org: { name: orgName(label), plan: o.planName, href: "/account" },
    projects: o.apps,
    project: null,
    user: { label, sub: orgName(label) },
    ...orgRail("billing"),
    railLabel: "Organization",
    css: DASH_CSS + ORG_CSS + CHECKOUT_CSS,
    body: o.body,
    script: CLIENT_JS + o.script,
  });
}

/**
 * GET /account/billing/start: a heading ("Start your 7-day free trial"), the price after it in one line, and Stripe's
 * Embedded Checkout under it. The script asks POST /api/billing/checkout for the session (its errors show here, with
 * the way back); an answer with Stripe's own page (no publishable key) goes there. A browser that cannot show the form
 * (Stripe.js blocked or not here after 10 s, a key Stripe refuses) asks for the same checkout on Stripe's own page and
 * goes there; the route closes the embedded one first, so one checkout is open at a time. A link under the form does the
 * same by hand: what fails inside Stripe's own frame, or never answers, is not told to this page. When the answer has no
 * days free after all (the Stripe customer had a subscription before), the heading says so.
 */
export function checkoutPage(nonce: string, v: CheckoutView): string {
  const charge = `${v.charge[0]!.toUpperCase()}${v.charge.slice(1)}`;
  const plain = { h: `Start ${v.plan.name}`, p: `${charge}. Cancel anytime in your dashboard.` };
  const trial = v.trialDays > 0 && !v.switching;
  // the trial's terms next to the form: how long, the price after it, the day of the first charge (in the visitor's own
  // time zone once the script runs; UTC before) and where to cancel
  const until = v.chargeOn ? `<time datetime="${v.chargeOn.toISOString()}" data-day>${esc(dayText(v.chargeOn))}</time>` : "";
  const shown = v.switching
    ? { h: `Switch to ${v.plan.name}`, p: `${charge}. ${v.refund ? "The unused days of your current plan are refunded." : "It replaces your current plan."}` }
    : trial
      ? { h: `Start your ${v.trialDays}-day free trial`, p: `${v.plan.name} is free until ${v.chargeOn ? dayText(v.chargeOn) : "the trial ends"}. Then ${v.charge}, first charged that day. Cancel anytime in your dashboard.` }
      : plain;
  const lead = trial && v.chargeOn
    ? `${esc(v.plan.name)} is free until ${until}. Then ${esc(v.charge)}, first charged that day. Cancel anytime in your dashboard.`
    : esc(shown.p);
  const body = `
<div class="sb-page co" id="mc" tabindex="-1">
  <h1 id="coh">${esc(shown.h)}</h1>
  <p class="lead" id="cop">${lead}</p>
  ${v.other ? `<p class="lead other"><a href="${esc(v.other.href)}">Or ${esc(v.other.charge)}</a></p>` : ""}
  ${v.testMode ? '<p class="lead test">Stripe test mode: card 4242 4242 4242 4242, any future date, any CVC.</p>' : ""}
  <p id="cowait" role="status">${v.key ? "Loading the secure form..." : "Opening Stripe..."}</p>
  <div id="checkout"></div>
  <p class="err" id="coerr" role="alert"></p>
  <p class="back"><a href="${esc(v.back)}">Back</a>${v.key ? '<a href="#" id="cohost" hidden>Form not loading? Continue on Stripe\'s page</a>' : ""}</p>
</div>
<script type="application/json" id="cfg">${embed({ key: v.key, body: v.body, ...(shown !== plain && !v.switching ? { alt: plain } : {}) })}</script>`;
  const script = `
(function(){
  var cfg = JSON.parse(document.getElementById("cfg").textContent);
  var wait = document.getElementById("cowait"), err = document.getElementById("coerr"), alt = document.getElementById("cohost"), going = null;
  try { document.querySelectorAll("time[data-day]").forEach(function(t){ t.textContent = new Date(t.dateTime).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" }); }); } catch (e) {}
  function fail(e){ wait.hidden = true; err.textContent = gcWhy(e); }
  // Stripe.js, asked for while the checkout is made: here, or not (blocked, or no answer in 10 s)
  var stripe = new Promise(function(done){
    if (!cfg.key) { done(null); return; }
    var s = document.createElement("script");
    s.onload = s.onerror = function(){ done(window.Stripe || null); };
    s.src = ${embed(STRIPE_JS)};
    document.head.appendChild(s);
    setTimeout(function(){ done(window.Stripe || null); }, 10000);
  });
  function show(secret){
    if (alt) alt.hidden = false;
    return stripe.then(function(S){
      if (!S) throw new Error("no Stripe.js");
      return S(cfg.key).initEmbeddedCheckout({ fetchClientSecret: function(){ return Promise.resolve(secret); } });
    }).then(function(ck){ if (going) return; ck.mount("#checkout"); wait.hidden = true; });
  }
  // asked for once at a time, by the page or by the link; after a failure the link asks again
  function hosted(){
    if (going) return going;
    wait.hidden = false; wait.textContent = "Opening Stripe..."; err.textContent = "";
    var body = { hosted: true };
    for (var k in cfg.body) body[k] = cfg.body[k];
    going = gcPost("/api/billing/checkout", body).then(function(j){
      if (!j.url) throw new Error("the payment form did not load. Check your connection, or allow js.stripe.com, then reload this page");
      location.replace(j.url);
    });
    going.catch(function(){ going = null; });
    return going;
  }
  if (alt) alt.addEventListener("click", function(e){ e.preventDefault(); hosted().catch(fail); });
  gcPost("/api/billing/checkout", cfg.body).then(function(j){
    // Stripe's own page (no publishable key here, or a plan sold there): go there, in this page's place, so Back from
    // Stripe does not come here and get sent to Stripe again
    if (j.url) { location.replace(j.url); return; }
    if (!j.trial_days && cfg.alt) { document.getElementById("coh").textContent = cfg.alt.h; document.getElementById("cop").textContent = cfg.alt.p; }
    return show(j.client_secret).catch(hosted);
  }).catch(fail);
})();`;
  return checkoutFrame(nonce, { title: `${shown.h} | GenClass`, account: v.account, apps: v.apps, planName: v.access.plan.name, body, script });
}

export interface CheckoutDoneView {
  account: CheckoutView["account"];
  apps: CheckoutView["apps"];
  plan: Plan;
  trialDays: number;
  /** chargeText: "$25 a month". */
  charge: string;
  /** The way on: the app's dashboard, the dashboard, or Get started. */
  go: { href: string; label: string };
  /**
   * The plan is not written yet: the /api/billing address that says when it is, and the button waits for it. An app past
   * the ones the plan covers (`pro_apps`) has nothing more to wait for: the plan is there.
   */
  wait?: string;
}

/**
 * GET /account/billing/return after a trial started: it says so, and the one button on. While the webhook is on its way
 * (`wait`) a line stands in the button's place, for 2 minutes at most.
 */
export function checkoutDonePage(nonce: string, v: CheckoutDoneView): string {
  const body = `
<div class="sb-page co" id="mc" tabindex="-1">
  <h1>Your ${v.trialDays}-day free trial has started</h1>
  <p class="lead">${esc(v.plan.name)}, then ${esc(v.charge)}. Cancel anytime in <a href="/account/billing">Plans and billing</a>.</p>
  ${v.wait ? '<p id="cowait" role="status">Adding it to your account...</p>\n  ' : ""}<div class="acts"${v.wait ? " hidden" : ""} id="coacts"><a class="btn" href="${esc(v.go.href)}" id="cogo"><span>${esc(v.go.label)}</span></a></div>
</div>`;
  const script = v.wait
    ? `
(function(){
  var tries = 0, timer = setInterval(look, 3000);
  function show(){ clearInterval(timer); document.getElementById("cowait").hidden = true; document.getElementById("coacts").hidden = false; document.getElementById("cogo").focus(); }
  function look(){
    if (++tries > 40) { show(); return; }
    fetch(${embed(v.wait)}, { headers: { accept: "application/json" }, cache: "no-store", credentials: "same-origin" })
      .then(function(r){ return r.ok ? r.json() : null; })
      .then(function(j){ if (j && (j.project ? j.project.source === "paid" || j.project.locked === "pro_apps" : j.access === "paid")) show(); })
      .catch(function(){});
  }
  look();
})();`
    : 'document.getElementById("cogo").focus();';
  return checkoutFrame(nonce, { title: `Trial started | GenClass`, account: v.account, apps: v.apps, planName: v.plan.name, body, script });
}

// --------------------------------------------------------------------------------------------- app page sections

export interface AppExtras {
  projectId: string;
  projectName: string;
  plan: Plan;
  live: boolean;
  /** INTEGRATIONS_KEY is set and valid, so forwarding settings can be saved. */
  canSave: boolean;
  destinations: { kind: Kind; enabled: boolean; summary: string; lastSent: string | null; lastError: string | null }[];
  exportKeys: { id: string; label: string | null; created: string; lastUsed: string | null }[];
  ranges: Range[];
  keep: number;
}

/** Everything the app page's plan-dependent sections show, read for one owned app (a grant gives its plan's). */
export async function appExtrasData(db: D1Like, env: Env, accountId: string, p: Project, now: Date): Promise<AppExtras> {
  const plan = await accountPlan(db, accountId, env, now);
  const projectId = p.id ?? "";
  const destinations: AppExtras["destinations"] = [];
  if (entitled(plan, "forwarding") && projectId) {
    for (const r of await integrationRows(db, projectId)) {
      const c = await openConfig(env, projectId, r.kind, r.config);
      destinations.push({ kind: r.kind, enabled: !!r.enabled, summary: maskConfig(r.kind, c), lastSent: r.last_sent, lastError: r.last_error });
    }
  }
  let exportKeys: AppExtras["exportKeys"] = [];
  if (entitled(plan, "export")) {
    const r = await db.prepare("SELECT id, label, created, last_used FROM export_keys WHERE account_id = ? ORDER BY created").bind(accountId).all<{ id: string; label: string | null; created: string; last_used: string | null }>();
    exportKeys = (r.results ?? []).map((k) => ({ id: k.id, label: k.label, created: k.created, lastUsed: k.last_used }));
  }
  return {
    projectId,
    projectName: p.name,
    plan,
    live: billingLive(env),
    canSave: !!(await integrationsKey(env)),
    destinations,
    exportKeys,
    ranges: viewRanges(plan),
    keep: keepDays(plan),
  };
}

const EXTRA_CSS = `
.paid .intro{font-size:14.5px;color:var(--ink2);margin-top:14px;max-width:72ch;line-height:1.55}
.paid .intro a,.paid td a{color:var(--ink)}
.paid .xf{display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin-top:14px;max-width:760px}
.paid .xf .f{flex:1 1 220px;min-width:0}
.paid .xf .f.sm{flex:0 1 150px}
.paid .xf label{display:block;font:500 12.5px var(--mono);color:var(--ink3);margin-bottom:6px}
.paid .xf input,.paid .xf select{min-height:40px;width:100%;padding:0 10px;border-radius:0;border:1px solid var(--line);background:var(--paper);color:var(--ink);font:14px var(--sans)}
.paid .xf input:focus-visible,.paid .xf select:focus-visible{outline:1px solid var(--accent);outline-offset:1px}
.paid .xf .btn{min-height:40px}
.paid .err{font-size:14px;color:var(--warn);margin-top:8px}
.paid .err:empty{display:none}
.paid .ok{font-size:14px;color:var(--ink2);margin-top:8px}
.paid .ok:empty{display:none}
.paid .ok code{font:13px var(--mono);overflow-wrap:anywhere}
.paid .caution{margin-top:14px;padding:10px 0 10px 14px;border-left:3px solid var(--warn);font-size:14.5px;color:var(--ink2)}
.paid td .btn.sm{margin-left:6px}
.paid td.act{text-align:right;white-space:nowrap}
.paid td.e{white-space:normal;color:var(--warn);max-width:34ch}
.paid details.more{margin-top:14px}
.paid pre.code{white-space:pre-wrap;overflow-wrap:anywhere;margin-top:10px}
.rnote{font-size:12.5px;color:var(--ink3);margin-top:8px;line-height:1.45}
.rnote a{color:var(--ink2)}
`;

const SEE_PLANS = '<a href="/account/billing">See plans</a>';

function destinationForm(kind: Kind, set: boolean, disabled: boolean): string {
  const dis = disabled ? " disabled" : "";
  const f = (id: string, label: string, input: string, cls = "f") => `<div class="${cls}"><label for="${id}">${label}</label>${input}</div>`;
  let fields = "";
  switch (kind) {
    case "sentry":
      fields = f("fw-sentry-dsn", "DSN", `<input id="fw-sentry-dsn" name="dsn" type="text" autocomplete="off" spellcheck="false" placeholder="https://abc123@o1.ingest.sentry.io/456"${dis}>`);
      break;
    case "posthog":
      fields =
        f("fw-posthog-key", "Project API key", `<input id="fw-posthog-key" name="key" type="text" autocomplete="off" spellcheck="false" placeholder="phc_..."${dis}>`) +
        f("fw-posthog-host", "Host", `<select id="fw-posthog-host" name="host"${dis}>${POSTHOG_HOSTS.map((h) => `<option value="${esc(h)}">${esc(new URL(h).host)}</option>`).join("")}</select>`, "f sm");
      break;
    case "datadog":
      fields =
        f("fw-datadog-key", "API key", `<input id="fw-datadog-key" name="api_key" type="password" autocomplete="off" spellcheck="false" placeholder="32 hex characters"${dis}>`) +
        f("fw-datadog-site", "Site", `<select id="fw-datadog-site" name="site"${dis}>${DATADOG_SITES.map((s) => `<option value="${esc(s)}">${esc(s)}</option>`).join("")}</select>`, "f sm");
      break;
    case "slack":
      fields = f("fw-slack-url", "Incoming webhook URL", `<input id="fw-slack-url" name="url" type="password" autocomplete="off" spellcheck="false" placeholder="https://hooks.slack.com/services/..."${dis}>`);
      break;
    case "discord":
      fields = f("fw-discord-url", "Webhook URL", `<input id="fw-discord-url" name="url" type="password" autocomplete="off" spellcheck="false" placeholder="https://discord.com/api/webhooks/..."${dis}>`);
      break;
    case "webhook":
      fields = f("fw-webhook-url", "URL", `<input id="fw-webhook-url" name="url" type="url" autocomplete="off" spellcheck="false" placeholder="https://example.com/hooks/genclass"${dis}>`);
      break;
  }
  // only the webhook needs a word: what each record's type is (forward.ts: detections, alerts and tests) and how to
  // check its signature
  const help =
    kind === "webhook"
      ? '<p class="intro">Each record is JSON whose <code>type</code> is <code>genclass.detection</code>, <code>genclass.alert</code> or <code>genclass.test</code>, also in the header <code>x-genclass-event</code> (<code>detection</code>, <code>alert</code> or <code>test</code>).</p>' +
        '<p class="intro">Signed: <code>x-genclass-signature</code> is <code>t=&lt;unix time&gt;,v1=&lt;hex&gt;</code>, the HMAC-SHA256 of <code>t</code>, a dot and the body, with the secret shown once after you save.</p>'
      : "";
  return `<details class="more" id="fw-${kind}"><summary>${set ? "Change" : "Set up"} ${KIND_NAMES[kind]}</summary>
  ${help}
  <form class="xf" data-kind="${kind}" novalidate>${fields}<button class="btn" type="submit"${dis}><span>Save</span></button></form>
  <p class="err" data-err="${kind}" role="alert"></p><p class="ok" data-ok="${kind}" role="status"></p>
</details>`;
}

/** The forwarding and export sections and their script (rendered into the dashboard page with its nonce). */
export function appExtrasHtml(nonce: string, d: AppExtras): { html: string; script: string } {
  const fw = entitled(d.plan, "forwarding");
  const ex = entitled(d.plan, "export");
  let forwarding: string;
  if (!fw) {
    forwarding = `<p class="intro">Included in ${esc(plansWith("forwarding"))}. ${SEE_PLANS}</p>`;
  } else {
    const byKind = new Map(d.destinations.map((x) => [x.kind, x]));
    const rows = KINDS.map((k) => {
      const x = byKind.get(k);
      const status = !x ? '<span class="muted">Not set up</span>' : x.enabled ? "On" : '<span class="muted">Off</span>';
      const acts = x
        ? `<button class="btn sm ghost" type="button" data-test="${k}" aria-label="Send a test record to ${KIND_NAMES[k]}">Send test</button>` +
          `<button class="btn sm ghost" type="button" data-toggle="${k}" data-on="${x.enabled ? "1" : "0"}">${x.enabled ? "Turn off" : "Turn on"}</button>` +
          `<button class="btn sm ghost" type="button" data-remove="${k}" aria-label="Remove ${KIND_NAMES[k]}">Remove</button>`
        : `<a href="#fw-${k}" data-open="${k}">Set up</a>`;
      return `<tr><td>${KIND_NAMES[k]}${x ? `<div class="muted">${esc(x.summary)}</div>` : ""}</td><td data-l="Status">${status}</td><td data-l="Last sent">${x ? time(x.lastSent, "ago", "never") : ""}</td><td class="e" data-l="Last error">${x?.lastError ? esc(x.lastError) : ""}</td><td class="act">${acts}</td></tr>`;
    }).join("\n");
    // what src/platform/alerts.ts sends to Slack and webhooks (forward.ts ALERT_KINDS), in its header's words
    forwarding = `${d.canSave ? "" : '<p class="caution"><b>Not available on this server yet.</b> No encryption key is set.</p>'}
  <div class="tablewrap"><table class="dt rows"><thead><tr><th>Destination</th><th>Status</th><th>Last sent</th><th>Last error</th><th></th></tr></thead><tbody>
${rows}
  </tbody></table></div>
  <p class="err" id="fwerr" role="alert"></p><p class="ok" id="fwok" role="status"></p>
  <p class="intro" id="fw-alerts">Slack and webhooks also get alerts: an error that is new, came back after it was resolved, or happens far more often than usual; a job that failed, missed its run or ran past its time, and its recovery; an uptime check that went down, and up again; a page or a request that got slower with a release. A webhook gets each as JSON of type <code>genclass.alert</code> with the header <code>x-genclass-event: alert</code>. An alert never carries a key, an e-mail address, a stack or an error's message.</p>
  ${KINDS.map((k) => destinationForm(k, byKind.has(k), !d.canSave)).join("\n")}`;
  }

  let exportHtml: string;
  if (!ex) {
    exportHtml = `<p class="intro">Included in ${esc(plansWith("export"))}. ${SEE_PLANS}</p>`;
  } else {
    const keys = d.exportKeys.length
      ? `<div class="tablewrap"><table class="dt rows"><thead><tr><th>Export key</th><th>Created</th><th>Last used</th><th></th></tr></thead><tbody>${d.exportKeys
          .map((k) => `<tr><td>${esc(k.label ?? "Export key")}</td><td data-l="Created">${time(k.created)}</td><td data-l="Last used">${time(k.lastUsed, "ago")}</td><td class="act"><button class="btn sm ghost" type="button" data-revokekey="${esc(k.id)}">Revoke</button></td></tr>`)
          .join("")}</tbody></table></div>`
      : '<p class="intro">No export keys yet.</p>';
    const curl = `curl -H "Authorization: Bearer gce_..." \\\n  "https://genclass.dev/api/account/projects/${d.projectId}/events?from=2026-10-01&to=2026-10-14&format=jsonl"`;
    exportHtml = `${everyPlan("export") ? "" : `<p class="intro">Covers the time this account was on ${esc(plansWith("export", "or"))}.</p>`}
  <form class="xf" id="exf" novalidate>
    <div class="f sm"><label for="exfrom">From</label><input id="exfrom" type="date"></div>
    <div class="f sm"><label for="exto">To (inclusive)</label><input id="exto" type="date"></div>
    <div class="f sm"><label for="exfmt">Format</label><select id="exfmt"><option value="jsonl">JSON Lines</option><option value="csv">CSV</option></select></div>
    <button class="btn" type="submit" id="exgo"><span>Download</span></button>
  </form>
  <p class="ok" id="exstat" role="status"></p><p class="err" id="exerr" role="alert"></p>
  <details class="more" id="exapi"><summary>Read it with the API</summary>
  <p class="intro"><code>to</code> is exclusive. More pages: send <code>x-genclass-next-cursor</code> back as <code>cursor</code>. A key reads every app in this account.</p>
  <pre class="code">${esc(curl)}</pre>
  ${keys}
  <form class="xf" id="keyf" novalidate><div class="f"><label for="keylabel">New export key</label><input id="keylabel" type="text" maxlength="60" autocomplete="off" placeholder="Name, e.g. warehouse sync"></div><button class="btn ghost" type="submit"><span>Create export key</span></button></form>
  <p class="err" id="keyerr" role="alert"></p><p class="ok" id="keyok" role="status" data-genclass-block></p>
  </details>`;
  }

  const html = `<style nonce="${nonce}">${EXTRA_CSS}</style>
<section class="blk paid" id="forwarding" data-v="forwarding">
  <div class="blk-h"><h2>Forwarding</h2><span class="aside">${fw ? "New detections and alerts" : esc(plansWith("forwarding"))}</span></div>
  ${forwarding}
</section>
<section class="blk paid" id="export" data-v="export">
  <div class="blk-h"><h2>Export</h2><span class="aside">${ex ? "File or API" : esc(plansWith("export"))}</span></div>
  ${exportHtml}
</section>
<script type="application/json" id="paidcfg">${embed({
    id: d.projectId,
    name: d.projectName,
    keep: d.keep,
    note: d.plan.id === "free" && d.live && d.plan.limits.history_days < 30 ? `The ${d.plan.name} plan shows ${d.plan.limits.history_days} days.` : null,
    // the first plan that reaches a year, named in the note's link
    year: `${PLANS.find((p) => p.limits.history_days >= 365)?.name ?? "A paid plan"} shows a year.`,
  })}</script>`;

  const script = `
(function(){
  var C = JSON.parse(document.getElementById("paidcfg").textContent);
  var base = "/api/account/projects/" + encodeURIComponent(C.id);
  function el(tag, cls, text){ var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function req(method, url, body){
    return fetch(url, { method: method, credentials: "same-origin", headers: body === undefined ? { accept: "application/json" } : { "content-type": "application/json", accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function(r){
        if (r.status === 204) return {};
        return r.json().catch(function(){ return {}; }).then(function(j){ if (!r.ok) throw new Error((j && j.error) || ("HTTP " + r.status)); return j; });
      });
  }
  function say(node, text){ if (node) node.textContent = text ? text.charAt(0).toUpperCase() + text.slice(1) + (/[.]$/.test(text) ? "" : ".") : ""; }
  // times in the viewer's zone ("12 min ago", "13 Oct 2026"); the server wrote UTC dates
  document.querySelectorAll(".paid time[data-f]").forEach(function(t){
    var d = new Date(t.getAttribute("datetime")); if (isNaN(d)) return;
    var s = (Date.now() - d.getTime()) / 1000;
    t.textContent = t.getAttribute("data-f") === "ago" && s >= 0 && s < 129600 ? (s < 90 ? "just now" : s < 5400 ? Math.round(s / 60) + " min ago" : Math.round(s / 3600) + " h ago") : d.toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
    t.title = d.toLocaleString();
  });
  // the plan's ranges: a short note under the range buttons
  if (C.note) document.querySelectorAll(".seg").forEach(function(s){ var p = el("p", "rnote", C.note + " "); var a = el("a", null, C.year); a.href = "/account/billing"; p.appendChild(a); s.parentNode.insertBefore(p, s.nextSibling); });
  // forwarding
  var fwerr = document.getElementById("fwerr"), fwok = document.getElementById("fwok");
  document.querySelectorAll("form[data-kind]").forEach(function(f){
    f.addEventListener("submit", function(ev){
      ev.preventDefault();
      var kind = f.getAttribute("data-kind"), err = document.querySelector('[data-err="' + kind + '"]'), ok = document.querySelector('[data-ok="' + kind + '"]'), body = {};
      say(err, ""); say(ok, "");
      f.querySelectorAll("input,select").forEach(function(i){ body[i.name] = i.value; });
      var b = f.querySelector("button"); b.disabled = true;
      req("PUT", base + "/integrations/" + kind, body).then(function(j){
        if (j.secret) { ok.textContent = "Saved. Your signing secret, shown once: "; ok.appendChild(el("code", null, j.secret)); b.disabled = false; return; }
        location.reload();
      }, function(e){ say(err, e.message); b.disabled = false; });
    });
  });
  document.querySelectorAll("[data-open]").forEach(function(a){ a.addEventListener("click", function(){ var d = document.getElementById("fw-" + a.getAttribute("data-open")); if (d) d.open = true; }); });
  document.querySelectorAll("[data-test]").forEach(function(b){
    b.addEventListener("click", function(){
      say(fwerr, ""); say(fwok, ""); b.disabled = true;
      req("POST", base + "/integrations/" + b.getAttribute("data-test") + "/test", {}).then(function(){ say(fwok, "Sent a test record. Check that it arrived"); b.disabled = false; }, function(e){ say(fwerr, e.message); b.disabled = false; });
    });
  });
  document.querySelectorAll("[data-toggle]").forEach(function(b){
    b.addEventListener("click", function(){
      b.disabled = true;
      req("PATCH", base + "/integrations/" + b.getAttribute("data-toggle"), { enabled: b.getAttribute("data-on") !== "1" }).then(function(){ location.reload(); }, function(e){ say(fwerr, e.message); b.disabled = false; });
    });
  });
  document.querySelectorAll("[data-remove]").forEach(function(b){
    b.addEventListener("click", function(){
      if (b.getAttribute("data-armed") !== "1") { b.setAttribute("data-armed", "1"); b.textContent = "Confirm remove"; return; }
      b.disabled = true;
      req("DELETE", base + "/integrations/" + b.getAttribute("data-remove")).then(function(){ location.reload(); }, function(e){ say(fwerr, e.message); b.disabled = false; });
    });
  });
  // export
  var exf = document.getElementById("exf");
  if (exf) {
    var from = document.getElementById("exfrom"), to = document.getElementById("exto"), fmt = document.getElementById("exfmt"), stat = document.getElementById("exstat"), exerr = document.getElementById("exerr");
    var today = new Date(), d0 = new Date(today.getTime() - 6 * 86400000), min = new Date(today.getTime() - (C.keep - 1) * 86400000);
    function ymd(d){ return d.toISOString().slice(0, 10); }
    from.value = ymd(d0); to.value = ymd(today); from.min = ymd(min); to.min = ymd(min); from.max = ymd(today); to.max = ymd(today);
    exf.addEventListener("submit", function(ev){
      ev.preventDefault(); say(exerr, ""); say(stat, "");
      if (!from.value || !to.value || from.value > to.value) { say(exerr, "Pick a start date on or before the end date"); return; }
      var end = new Date(Date.parse(to.value + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
      var q = base + "/events?from=" + from.value + "&to=" + end + "&format=" + fmt.value, parts = [], pages = 0, btn = document.getElementById("exgo");
      btn.disabled = true;
      function page(url){
        return fetch(url, { credentials: "same-origin", cache: "no-store" }).then(function(r){
          if (!r.ok) return r.json().catch(function(){ return {}; }).then(function(j){ throw new Error(j.error || ("HTTP " + r.status)); });
          var next = r.headers.get("x-genclass-next-cursor");
          return r.blob().then(function(b){ parts.push(b); pages++; stat.textContent = "Downloaded " + pages + (pages === 1 ? " page" : " pages") + (next ? ", reading more..." : "."); if (next) return page(q + "&cursor=" + encodeURIComponent(next)); });
        });
      }
      page(q).then(function(){
        var blob = new Blob(parts, { type: fmt.value === "csv" ? "text/csv" : "application/x-ndjson" });
        var a = el("a"); a.href = URL.createObjectURL(blob); a.download = "genclass-" + C.id + "-" + from.value + "-" + to.value + "." + fmt.value;
        document.body.appendChild(a); a.click(); setTimeout(function(){ URL.revokeObjectURL(a.href); a.remove(); }, 2000);
        stat.textContent = blob.size ? "Saved " + Math.max(1, Math.round(blob.size / 1024)) + " KB." : "No events in those dates.";
      }, function(e){ say(exerr, e.message); }).then(function(){ btn.disabled = false; });
    });
  }
  var keyf = document.getElementById("keyf");
  if (keyf) keyf.addEventListener("submit", function(ev){
    ev.preventDefault();
    var err = document.getElementById("keyerr"), ok = document.getElementById("keyok"); say(err, ""); say(ok, "");
    req("POST", "/api/account/export-keys", { label: document.getElementById("keylabel").value }).then(function(j){
      ok.textContent = "Your export key, shown once. Keep it like a password: "; ok.appendChild(el("code", null, j.key));
    }, function(e){ say(err, e.message); });
  });
  document.querySelectorAll("[data-revokekey]").forEach(function(b){
    b.addEventListener("click", function(){
      if (b.getAttribute("data-armed") !== "1") { b.setAttribute("data-armed", "1"); b.textContent = "Confirm revoke"; return; }
      b.disabled = true;
      req("DELETE", "/api/account/export-keys/" + encodeURIComponent(b.getAttribute("data-revokekey"))).then(function(){ location.reload(); }, function(e){ say(document.getElementById("keyerr"), e.message); b.disabled = false; });
    });
  });
})();`;
  return { html, script };
}
