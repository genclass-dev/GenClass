// "Add GenClass to <app>": the four ways to connect an app (a prompt for the coding agent, the setup command, the
// script tag, a Shopify store's two theme lines), each with its Copy, and under them the wait for the first visit. Get started's step 2 and the app's own
// dashboard (while it has no data) show this same card, so a person who leaves Get started finds the same prompt on
// the dashboard (a Dec 10 recording: the dashboard led with the bare command, and the visitor gave up there).
//
// Invariants:
// - Every key, command and prompt sits under data-genclass-block (test/self.test.ts): genclass.dev records itself.
// - The wait line says what init reported (src/installs.ts): "Installed. Now publish it" once the install command ran,
//   because a page on localhost sends nothing and the card would otherwise wait with no word of why. Under it, where to
//   ask when it does not connect (src/help.ts): Discord, then the support address.
// - Every way turns Live Watch on (the owner, 2026-12-23), and the card says so, with the privacy page and the way off.
// - Every way but Shopify's starts in observe (it reports and changes nothing), and the card says so; before 2026-12-23
//   the prompt and the command started in heal without a word of it, and the script tag did not. "is connected" says a
//   new setup only reports (Shopify's fixes from the start), leads to live fixing in the app's Connect window, and says
//   to keep payment requests on report only. Short on purpose (the owner, 2026-12-23: too much text), and never a
//   promise that a fix can be undone: a request that was held back or merged cannot be.
// - The scripts only switch tabs and rewrite the wait line; the pages' own polls decide when the app is live.
// - The Shopify way is for a store kept in a GenClass account; genclass.dev/shopify sends a store owner to the app on
//   the Shopify App Store instead (src/shopify/pages.ts landingPage), which has its own dashboard. It is two lines for the
//   theme: requests.ignore for Shopify's own background calls (metrics, logs, analytics beacons, which are slow by
//   design and are not the store's), then the script tag with what the Shopify app turns on (shopify-app's
//   DEFAULT_SETTINGS: heal, visual fixes, recordings, analytics). ?via=shopify opens the card on it.

import { helpLine } from "./help.js";
import { installedText, INSTALLED_TITLE, waitLine, type Install } from "./installs.js";
import { esc } from "./escape.js";
import { agentPrompt, CDN_SCRIPT, RUNTIME_PKG, setupCommand } from "./pages.js";
import { SHOPIFY_RUNTIME } from "./shopify/store.js";

/** Shopify's own background calls, which GenClass leaves alone on a store (they are slow by design, not the store's). */
export const SHOPIFY_IGNORE = ["https://*.shopifysvc.com/*", "/.well-known/shopify/", "/api/collect"];

/** The two lines a Shopify store pastes into layout/theme.liquid, above </head>: the runtime every store runs, not the newest one. */
export function shopifyLines(token: string): string {
  return `<script>window.GENCLASS_CONFIG=Object.assign(window.GENCLASS_CONFIG||{},{requests:{ignore:${JSON.stringify(SHOPIFY_IGNORE)}}});</script>
<script src="https://cdn.jsdelivr.net/npm/@genclass/runtime@${SHOPIFY_RUNTIME}" data-token="${token}" data-mode="heal" data-visual="fix" data-watch="on" data-analytics="on" defer></script>`;
}

/**
 * Shopify's code editor on layout/theme.liquid of the live theme, in the store the person last used (checked
 * 2026-12-21: admin.shopify.com/themes/current goes on to /store/<handle>/themes/<live theme id>).
 */
export const SHOPIFY_EDITOR = "https://admin.shopify.com/themes/current?key=layout/theme.liquid";

/** The way there by hand, for a person the link does not take to the right store. */
export const SHOPIFY_BY_HAND = "Online Store &rsaquo; Themes &rsaquo; &hellip; &rsaquo; Edit code, then layout/theme.liquid";

/**
 * One of the two lines as it shows in the card: escaped, the tags and attribute names quieter, the app's key in the
 * accent colour, each attribute kept on one line. Only the look changes; the Copy button copies shopifyLines() itself.
 */
function tint(line: string): string {
  let h = esc(line);
  if (h.startsWith("&lt;script&gt;")) h = h.replace(/&#34;(.*?)&#34;/g, '<span class="s">&#34;$1&#34;</span>');
  else
    h = h
      .replace(/([a-z-]+)=&#34;(.*?)&#34;/g, (_m, n: string, v: string) => `<span class="a"><span class="k">${n}</span>=<span class="${n === "data-token" ? "tok" : "s"}">&#34;${v}&#34;</span></span>`)
      .replace(/ defer&gt;/, ' <span class="k">defer</span><span class="t">&gt;</span>');
  return h.replace(/&lt;\/?script(&gt;)?/g, (m) => `<span class="t">${m}</span>`);
}

const ICON = {
  copy: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5.5" y="5.5" width="8" height="8" rx="1"/><path d="M10.5 3.5v-1h-8v8h1"/></svg>',
  out: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v4h-9v-9h4"/></svg>',
  done: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7"/></svg>',
};

/**
 * The Shopify way's three steps (copy the lines, open theme.liquid, paste above </head> and save), the same in the
 * app's card and in its Connect window: a numbered rail whose steps tick as their button is pressed (WAYS_JS), the
 * two lines in full with line numbers, and a small picture of where they go. `id` names the code block the Copy
 * button selects when the clipboard is refused (one per page).
 */
export function shopifySteps(token: string, id: string): string {
  const shop = shopifyLines(token);
  const num = (n: number) => `<span class="shp-n"><b>${n}</b>${ICON.done}</span>`;
  return `<div class="shp"><ol class="shp-steps">
<li class="shp-step">${num(1)}<div class="shp-b">
<div class="shp-h"><h3>Copy your two lines</h3><span>Your key is already in them.</span></div>
<div class="shp-code"><div class="shp-bar"><span>theme.liquid</span><button class="shp-btn" type="button" data-copy="${esc(shop)}" data-target="${id}" data-shp-done aria-label="Copy the lines for your Shopify theme">${ICON.copy}<span data-say>Copy lines</span></button></div>
<pre id="${id}" tabindex="0">${shop.split("\n").map((l) => `<span>${tint(l)}</span>`).join("")}</pre></div>
</div></li>
<li class="shp-step">${num(2)}<div class="shp-b shp-row">
<div class="shp-h"><h3>Open your theme file</h3><span>Your live theme's code, in the store you last used.</span></div>
<a class="shp-btn go" href="${SHOPIFY_EDITOR}" target="_blank" rel="noopener" data-shp-done>Open theme.liquid in Shopify${ICON.out}</a>
</div></li>
<li class="shp-step">${num(3)}<div class="shp-b">
<div class="shp-h"><h3>Paste above <code>&lt;/head&gt;</code> and save</h3></div>
<p>Press <kbd>&#8984;</kbd><kbd>F</kbd> (<kbd>Ctrl</kbd><kbd>F</kbd> on Windows), find <code>&lt;/head&gt;</code>, paste the lines just above it and press <b>Save</b>. Then open your store once.</p>
<div class="shp-mock" aria-hidden="true"><div><i></i><span>&hellip;</span></div><div class="add"><i>+</i><span>your two GenClass lines</span><em>paste here</em></div><div class="end"><i></i><span>&lt;/head&gt;</span></div><div><i></i><span>&lt;body&gt;</span></div></div>
</div></li>
</ol>
<p class="shp-fine">Wrong store? In your Shopify admin: ${SHOPIFY_BY_HAND}. Shopify's checkout pages are not covered. To turn GenClass off, delete the lines and save.</p></div>`;
}

/** What the card needs to know of the app. */
export interface WaysView {
  token: string;
  name: string;
  /** The terminal tab's command (Get started may hand out another); default setupCommand(token). */
  command?: string;
  /** The app's id: the wait card names it (data-app) for the page's poll. */
  appId: string | null;
  /** What init reported, if it ran. */
  install: Install | null;
  /** After the wait card (Get started: its Skip link). */
  after?: string;
  /** On Get started: the cards are Liquid Glass panes (src/glass.ts). */
  glass?: boolean;
}

/**
 * The three steps of the setup, the one the person is on lifted out: on Get started, and over the card on the app's own
 * dashboard while it waits (step 2 there: the app has a name and no visit yet).
 */
export function setupRail(step: 1 | 2 | 3, installed = false): string {
  const at = step === 2 && installed ? 3 : step;
  return `<ol class="wz-rail gl pill" aria-label="Setup">${["Name your app", "Add GenClass", "See your first visit"].map((t, i) => {
    const k = i + 1 < at || step === 3 ? "done" : i + 1 === at ? "now" : "todo";
    return `<li class="${k}"${k === "now" ? ' aria-current="step"' : ""}><span class="wz-n" aria-hidden="true">${k === "done" ? "✔" : i + 1}</span><span>${t}</span></li>`;
  }).join("")}</ol>`;
}

/** How long a person waits before the card says what may be in the way (Sentry's own waiting page takes as long). */
export const WAIT_WHY_MS = 120_000;

/**
 * What may be in the way when no visit arrives, hidden until WAYS_JS shows it two minutes into the wait. The Global
 * Privacy Control line shows only in a browser that sends it: GenClass sends nothing from there, so its owner could
 * open the live site all day and see no visit.
 */
function waitWhy(appId: string | null): string {
  return `<div class="wz-why" id="wz-why"${appId ? ` data-wait="${esc(appId)}"` : ""} hidden><b>Nothing yet? Check these:</b><ul>
<li id="wz-gpc" hidden>This browser tells sites not to share your data (Global Privacy Control), so GenClass sends nothing from it. Open your site in another browser.</li>
<li>Your change is published. Visits on localhost are not sent. Want to try it on your own computer first? Add <code>telemetry: true</code> next to the token in <code>genclass.config</code>, or put <code>&lt;script&gt;window.GENCLASS_CONFIG = { telemetry: true }&lt;/script&gt;</code> before the script tag. Your own visit then counts as the first one. Take it out before you publish.</li>
<li>No ad blocker is on when you open your live site. Your phone is a quick way to check.</li>
</ul></div>`;
}

/** The card and the wait card under it. */
export function connectWays(v: WaysView): string {
  const prompt = agentPrompt(v.token);
  const command = v.command ?? setupCommand(v.token);
  const tag = `<script src="${CDN_SCRIPT}" data-token="${v.token}" data-watch="on"></script>`;
  const tab = (id: string, title: string, sub: string, on: boolean) =>
    `<button type="button" role="tab" class="wz-way" id="wz-t-${id}" aria-controls="wz-p-${id}" aria-selected="${on}"${on ? "" : ' tabindex="-1"'}><b>${title}</b><span>${sub}</span></button>`;
  const line = (id: string, code: string, what: string) =>
    `<div class="wz-line"><code id="${id}">${esc(code)}</code><button class="wz-copy" type="button" data-copy="${esc(code)}" data-target="${id}" aria-label="Copy ${esc(what)}">Copy</button></div>`;
  const w = waitLine(v.install);
  const gl = v.glass ? " gl" : "", go = v.glass ? " gl-btn" : "";
  return `<section class="wz${gl}" aria-labelledby="wz-h">
<h2 id="wz-h" data-dev>Add GenClass to ${esc(v.name)}</h2><h2 data-vibe>Paste this into your AI.</h2>
<div class="wz-ways" role="tablist" aria-label="How to add GenClass">${tab("agent", "My coding agent", "Claude Code, Cursor, Codex", true)}${tab("cli", "A terminal", "One command", false)}${tab("tag", "A script tag", "HTML, WordPress", false)}${tab("shop", "A Shopify store", "Two lines in your theme", false)}</div>
<div data-genclass-block>
<div class="wz-panel" role="tabpanel" id="wz-p-agent" aria-labelledby="wz-t-agent">
<p data-dev>Paste this into your coding agent, in your app's folder. It adds GenClass and helps you publish it.</p><p data-vibe>Claude Code, Cursor or Codex. It adds GenClass to ${esc(v.name)} and helps you publish it.</p>
<pre class="wz-code" id="wz-prompt" tabindex="0">${esc(prompt)}</pre>
<button class="wz-go${go}" type="button" data-copy="${esc(prompt)}" data-target="wz-prompt" aria-label="Copy the prompt for your coding agent">Copy prompt</button>
</div>
<div class="wz-panel" role="tabpanel" id="wz-p-cli" aria-labelledby="wz-t-cli" hidden>
<p>In your app's folder, run:</p>
${line("wz-cmd", command, `the command that connects ${v.name}`)}
<p class="wz-fine">It finds your framework and adds GenClass. Then publish the change. <code>npx ${esc(RUNTIME_PKG)} remove</code> undoes it.</p>
<p class="wz-fine">Want to try it on your own computer first? Add <code>telemetry: true</code> next to the token in <code>genclass.config</code>. Your own visit then counts as the first one. Take it out before you publish.</p>
</div>
<div class="wz-panel" role="tabpanel" id="wz-p-tag" aria-labelledby="wz-t-tag" hidden>
<p>Paste this into your site's <code>&lt;head&gt;</code>, on every page, then publish it.</p>
${line("wz-tag", tag, `the script tag for ${v.name}`)}
</div>
<div class="wz-panel" role="tabpanel" id="wz-p-shop" aria-labelledby="wz-t-shop" hidden>
${shopifySteps(v.token, "wz-shop")}
</div>
</div>
<div class="wz-fine wz-mode"><p><span class="wz-first">At first GenClass only watches.</span> Live Watch comes on and records visits, with what people type hidden. Say so in your privacy page.</p>
<details><summary>About recordings</summary><p>Visits from the EU, the EEA, the UK, Switzerland and Quebec are never recorded. To turn Live Watch off, run <code>npx genclass live off</code>, or delete <code>data-watch=&#34;on&#34;</code> from a script tag.</p></details></div>
<button class="vb-ways" type="button" data-vibe data-allways>No AI? Three other ways</button>
</section>
<section class="wz wz-wait${v.install ? " inst" : ""}${gl}" id="wz-wait"${v.appId ? ` data-app="${esc(v.appId)}"` : ""} aria-labelledby="wz-wh"><span class="wz-spin" aria-hidden="true"></span><div><h2 id="wz-wh">${esc(w.title)}</h2><p id="wz-wt" role="status">${esc(w.text)}</p>${waitWhy(v.appId)}<p>${helpLine("Not connecting?")}</p></div></section>${v.after ?? ""}`;
}

/** The card's look (Get started and the dashboard both have the studio frame's colours). */
export const WAYS_CSS = `
.wz{border:1px solid var(--rule);background:var(--panel);padding:28px 28px 30px}
.wz+.wz{margin-top:12px}
.wz h2{font-size:24px;line-height:1.25;letter-spacing:-.01em}
.wz-sub{color:var(--ink2);font-size:15px;line-height:1.55;margin-top:6px;max-width:62ch}
.wz-go{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:52px;padding:0 26px;border:0;background:var(--accent);color:var(--on-green);font:700 16px/1 var(--sans);cursor:pointer;white-space:nowrap;text-decoration:none}
.wz-go:hover{filter:brightness(1.1);color:var(--on-green)}
.wz-go:disabled{opacity:.6;cursor:progress}
.wz-go:focus-visible,.wz-way:focus-visible,.wz-copy:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.wz-ways{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-top:22px}
.wz-way{display:flex;flex-direction:column;gap:4px;align-items:flex-start;text-align:left;padding:14px 16px;border:1px solid var(--rule2);background:var(--s75);color:var(--ink2);font:14px/1.4 var(--sans);cursor:pointer}
.wz-way b{color:var(--ink);font-size:15.5px;font-weight:600}
.wz-way span{font-size:13px;color:var(--ink3)}
.wz-way:hover{border-color:var(--rule3)}
.wz-way[aria-selected="true"]{border-color:var(--accent);background:var(--accent-t);box-shadow:inset 0 0 0 1px var(--accent)}
.wz-panel{margin-top:18px}
.wz-panel>p{color:var(--ink2);font-size:15px;line-height:1.55;max-width:66ch}
.wz-panel>*+*{margin-top:12px}
.wz-code{padding:14px 16px;border:1px solid var(--rule2);background:var(--code);color:var(--codeink);font:13.5px/1.6 var(--mono);white-space:pre-wrap;word-break:break-word;max-height:236px;overflow:auto}
.wz-line{display:flex;align-items:stretch;border:1px solid var(--rule2);background:var(--code);min-width:0}
.wz-line code{flex:1;min-width:0;padding:12px 14px;color:var(--codeink);font:14px/1.55 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.wz-copy{flex:none;min-width:84px;padding:0 16px;border:0;border-left:1px solid var(--rule2);background:var(--accent);color:var(--on-green);font:700 14px var(--sans);cursor:pointer}
.wz-copy:hover{filter:brightness(1.1)}
.wz-fine{color:var(--ink3);font-size:13.5px}
.wz-mode{margin-top:16px;line-height:1.5}
.wz-mode summary{display:inline-block;cursor:pointer;list-style:none;text-decoration:underline;text-underline-offset:3px}
.wz-mode summary::-webkit-details-marker{display:none}
.wz-mode summary:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
/* a Shopify store fixes from the start, so the card does not say it only watches */
.wz:has(#wz-t-shop[aria-selected="true"]) .wz-first{display:none}
.shp{--n:26px;color:var(--ink2);font-size:14.5px;line-height:1.55}
.tabp .shp{margin-top:6px}
.shp-steps{list-style:none;margin:0;padding:0}
.shp-step{position:relative;display:grid;grid-template-columns:var(--n) minmax(0,1fr);column-gap:16px;padding-bottom:26px}
.shp-step:last-child{padding-bottom:0}
.shp-step::before{content:"";position:absolute;left:calc(var(--n) / 2);top:calc(var(--n) + 6px);bottom:6px;width:1px;background:var(--rule2)}
.shp-step:last-child::before{display:none}
.shp-n{width:var(--n);height:var(--n);display:grid;place-items:center;border:1px solid var(--rule3);background:var(--panel);color:var(--ink);font:600 12px/1 var(--mono);transition:background-color .2s ease,border-color .2s ease}
.shp-n svg{display:none;width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}
.shp-step.done .shp-n{background:var(--accent);border-color:var(--accent);color:var(--on-green)}
.shp-step.done .shp-n b{display:none}
.shp-step.done .shp-n svg{display:block}
.shp-b{min-width:0}
.shp-h{display:flex;flex-wrap:wrap;align-items:baseline;column-gap:10px;row-gap:2px;min-height:var(--n);padding-top:2px}
.shp-h h3{font-size:15px;line-height:1.4;font-weight:600;color:var(--ink)}
.shp-h>span{font-size:13px;color:var(--ink3)}
.shp-row{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px 16px}
.shp-b>p{margin-top:4px;max-width:64ch}
.shp b{color:var(--ink);font-weight:600}
.shp code{font:12.5px var(--mono);color:var(--ink)}
.shp h3 code{font-size:13.5px}
.shp kbd{display:inline-block;min-width:20px;margin:0 2px;padding:2px 5px;border:1px solid var(--rule3);border-bottom-width:2px;background:var(--ctl);color:var(--ink);font:500 11.5px/1.25 var(--mono);text-align:center;vertical-align:1px}
.shp kbd+kbd{margin-left:0}
.shp-btn{display:inline-flex;align-items:center;gap:7px;flex:none;height:30px;padding:0 11px;border:1px solid var(--rule3);background:var(--ctl);color:var(--ink);font:500 12.5px/1 var(--sans);cursor:pointer;white-space:nowrap;text-decoration:none;transition:background-color .15s ease,border-color .15s ease,color .15s ease}
.shp-btn:hover{background:var(--s200);color:var(--ink)}
.shp-btn:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.shp-btn svg{width:14px;height:14px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.shp-btn.go{height:34px;padding:0 14px;border-color:var(--accent-f);background:var(--accent-f);color:var(--on-green);font-weight:600;font-size:13px}
.shp-btn.go:hover{filter:brightness(1.12);background:var(--accent-f);color:var(--on-green)}
.shp-btn.copied{border-color:var(--accent);color:var(--accent)}
.shp-code{margin-top:10px;border:1px solid var(--rule2);background:var(--code)}
.shp-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:5px 5px 5px 12px;border-bottom:1px solid var(--rule2);font:12px/1 var(--mono);color:var(--ink3)}
.shp-code pre{margin:0;padding:12px 16px 13px 0;font:12.5px/1.7 var(--mono);color:var(--codeink);white-space:normal;counter-reset:ln}
.shp-code pre>span{display:block;position:relative;padding-left:40px;white-space:pre-wrap;overflow-wrap:break-word;counter-increment:ln}
.shp-code .a{display:inline-block;max-width:100%;overflow-wrap:anywhere}
.shp-code pre>span+span{margin-top:8px}
.shp-code pre>span::before{content:counter(ln);position:absolute;left:0;width:26px;text-align:right;color:var(--ink3);opacity:.65}
.shp-code .t{color:var(--ink3)}
.shp-code .k{color:var(--ink2)}
.shp-code .s{color:var(--codeink)}
.shp-code .tok{color:var(--accent);font-weight:600}
.shp-mock{margin-top:12px;max-width:440px;border:1px solid var(--rule2);background:var(--code);font:12.5px/1 var(--mono);color:var(--ink3);padding:4px 0}
.shp-mock>div{display:flex;align-items:center;height:26px;padding-right:12px}
.shp-mock i{flex:none;width:40px;padding-right:14px;text-align:right;font-style:normal}
.shp-mock span{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.shp-mock .add{background:var(--accent-t);color:var(--accent);box-shadow:inset 2px 0 0 var(--accent);font-weight:600}
.shp-mock em{flex:none;font:500 11px/1 var(--sans);font-style:normal;letter-spacing:.02em;color:var(--accent)}
.shp-mock .end{color:var(--codeink)}
.shp-fine{margin-top:22px;padding-top:14px;border-top:1px solid var(--rule);font-size:12.5px;line-height:1.6;color:var(--ink3)}
@media (prefers-reduced-motion:reduce){.shp-n,.shp-btn{transition:none}}
@media (max-width:640px){.shp{--n:24px}.shp-step{column-gap:12px}.shp-code pre{font-size:11.5px}.shp-code pre>span{padding-left:32px}.shp-code pre>span::before{width:20px}}
.wz-fine code,.wz-panel>p code{font:13px var(--mono);color:var(--ink)}
.wz-wait{display:flex;gap:16px;align-items:flex-start;padding:22px 28px}
.wz-wait h2{font-size:17px}
.wz-wait p{color:var(--ink2);font-size:14.5px;margin-top:4px;max-width:66ch}
.wz-wait.inst{border-color:var(--accent)}
.wz-why{margin:6px 0 14px;color:var(--ink2);font-size:14.5px;line-height:1.55}
.wz-why[hidden]{display:none}
.wz-why b{color:var(--ink);font-weight:600}
.wz-why ul{margin:6px 0 0;padding-left:18px;list-style:disc}
.wz-why li{margin-top:4px}
.wz-why p{margin-top:10px}
.wz-spin{flex:none;width:18px;height:18px;margin-top:3px;border:2px solid var(--accent);border-right-color:transparent;border-radius:50%;animation:wz-spin .8s linear infinite}
@keyframes wz-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.wz-spin{animation:none}}
@media (max-width:640px){.wz{padding:20px 16px 22px}.wz-ways{grid-template-columns:minmax(0,1fr)}.wz-wait{padding:18px 16px}}
`;

/**
 * The same card as Liquid Glass (src/glass.ts), inside a .gs column: Get started, and the app's own dashboard while it
 * waits (the owner, 2026-12-29: "Project Overview on unfinished onboarded apps is the core problem why people can't get
 * to setting it up. It looks ugly, unlike the get started"). Sized so the steps, the prompt, its Copy button and the
 * wait's first line fit a laptop's window (1440 by 741) without scrolling: the four ways are one row, and the prompt is
 * cut at a few lines where the window is short (it is there to be copied, and it scrolls).
 */
export const WAYS_GLASS_CSS = `
.gs{max-width:800px;padding-top:26px;color:var(--gl-ink);--tick:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.7' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3.4 8.5l3 3 6.2-7'/%3E%3C/svg%3E");--cross:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16' fill='none' stroke='%23000' stroke-width='1.7' stroke-linecap='round'%3E%3Cpath d='M4.4 4.4l7.2 7.2M11.6 4.4l-7.2 7.2'/%3E%3C/svg%3E")}
/* the check: a thin drawn line, never the font's own (a heavy one on most machines) */
.gs :is(.wz-rail li.done .wz-n,.wz-ok,.ob-row.done .ob-g,.ob-row.blocked .ob-g){font-size:0;place-content:center}
.gs :is(.wz-rail li.done .wz-n,.wz-ok,.ob-row.done .ob-g,.ob-row.blocked .ob-g)::before{content:"";width:16px;height:16px;background:currentColor;-webkit-mask:var(--tick) center/contain no-repeat;mask:var(--tick) center/contain no-repeat}
.gs .ob-row.blocked .ob-g::before{-webkit-mask-image:var(--cross);mask-image:var(--cross)}
/* the three steps: one long pane, the step you are on lifted out of it */
.wz-rail{display:flex;list-style:none;margin:16px 0 10px;padding:4px;gap:4px}
.wz-rail li{flex:1;display:flex;align-items:center;gap:9px;min-width:0;min-height:36px;padding:0 14px 0 8px;border-radius:999px;font-size:14px;font-weight:500;color:var(--gl-ink2)}
.wz-rail li>span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wz-rail li.now{color:var(--gl-ink);font-weight:600;background:var(--gl-t2);box-shadow:inset 0 1px 0 var(--gl-hi),inset 0 0 0 1px var(--gl-line),0 8px 20px -12px rgba(0,0,0,.5)}
.wz-rail li.done{color:var(--gl-ink)}
.wz-n{flex:none;display:inline-grid;place-items:center;width:22px;height:22px;border-radius:50%;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line);font:600 12px/1 var(--sans)}
.wz-rail li.now .wz-n{background:var(--gl-btn);color:var(--gl-btn-t);box-shadow:none}
.wz-rail li.done .wz-n{color:var(--gl-ok);background:none;box-shadow:none}
/* the card for the step you are on */
.gs .wz{border:0;padding:20px 26px 18px;background:linear-gradient(140deg,var(--gl-t2),transparent 44%),var(--gl-t);text-align:left}
.gs .wz+.wz{margin-top:10px}
.gs .wz h2{font-size:clamp(20px,2.2vw,24px);line-height:1.2;letter-spacing:-.022em;font-weight:600;color:var(--gl-ink)}
.gs .wz-sub,.gs .wz-panel>p{color:var(--gl-ink2);font-size:15px;line-height:1.5;margin-inline:0;max-width:none}
.gs .wz-sub{margin-top:6px}
.gs .wz-ways{display:flex;gap:8px;margin-top:14px}
.gs .wz-way{flex:1 1 auto;gap:2px;padding:9px 13px;border:0;border-radius:12px;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line);font-size:14px;transition:background-color .15s}
.gs .wz-way b{color:var(--gl-ink);font-size:15px}
.gs .wz-way span{color:var(--gl-ink2);font-size:13px;white-space:nowrap}
.gs .wz-way:hover{background:var(--gl-t2)}
.gs .wz-way[aria-selected="true"]{background:var(--gl-t2);box-shadow:inset 0 0 0 1.5px var(--gl-ink)}
.gs .wz-panel{margin-top:14px}
.gs .wz-panel>*+*{margin-top:10px}
.gs .wz-code,.gs .wz-line{border:0;border-radius:12px;background:var(--gl-in);color:var(--gl-ink);box-shadow:inset 0 1px 2px rgba(0,0,0,.16),inset 0 0 0 1px var(--gl-line)}
.gs .wz-code{padding:12px 16px;font-size:13px}
/* a short window: a few lines, the last of them fading out, and the rest by scrolling */
@media (max-height:899px){:is(.gs,:root[data-mode="vibe"] .gs) .wz-code{max-height:104px;padding:12px 16px}.gs .wz-code::after{content:"";display:block;position:sticky;bottom:-12px;height:34px;margin:-22px -16px -12px;pointer-events:none;background:linear-gradient(transparent,var(--gl-solid));opacity:.9}}
.gs .wz-line{align-items:center;padding:5px 5px 5px 2px}
.gs .wz-line code{color:var(--gl-ink);font-size:14px}
.gs .wz-copy{min-height:36px;padding:0 16px;border:0;border-radius:9px;background:var(--gl-btn);color:var(--gl-btn-t);font-weight:600;font-size:14px}
.gs :is(.wz-fine,.hint,.shp-fine,.shp,.shp-h>span){color:var(--gl-ink2)}
.gs .wz-panel .wz-go{min-height:42px}
.gs .wz-mode{display:flex;flex-wrap:wrap;gap:4px 24px;margin-top:12px;font-size:13px}
.gs .wz-mode>p{flex:1 1 300px}
.gs .wz-mode details[open]{flex-basis:100%}
.gs .wz-mode details p{margin-top:4px}
.gs :is(.shp-code,.shp-mock){border:0;border-radius:12px;background:var(--gl-in);box-shadow:inset 0 0 0 1px var(--gl-line);overflow:hidden}
.gs .shp-n{border-radius:50%}.gs .shp-btn{border-radius:999px}
.gs .wz-wait{display:flex;gap:14px;align-items:flex-start;padding:14px 26px}
.gs .wz-wait h2{font-size:16px;letter-spacing:-.012em}
.gs .wz-wait :is(p,li){color:var(--gl-ink2);font-size:14px}
.gs .wz-why{color:var(--gl-ink2);margin:4px 0 10px}
.gs .wz-why b,.gs .wz-wait a{color:var(--gl-ink)}
/* the line of links under the panes, on the painting itself */
.gs-help{display:flex;flex-wrap:wrap;gap:6px 20px;margin-top:16px;font-size:14px}
.gs-help :is(a,button){all:unset;cursor:pointer;color:var(--gl-ink);text-decoration:underline;text-underline-offset:4px;text-shadow:0 1px 10px var(--gl-solid)}
.gs-help :is(a,button):focus-visible{outline:2px solid var(--gl-ink);outline-offset:3px}
.gs .wz-spin{margin:0;width:20px;height:20px;border-width:2px;border-color:var(--gl-ok);border-right-color:transparent}
@media (max-width:767px){
  .gs{padding-top:26px}.wz-rail{margin:18px 0 10px}.gs .wz-rail{border-radius:18px}
  .wz-rail li{flex-direction:column;justify-content:flex-start;gap:5px;padding:8px 4px;border-radius:13px;font-size:13px;line-height:1.2;text-align:center}.wz-rail li>span:last-child{white-space:normal}
  .gs .wz{padding:18px 16px 18px}.gs .wz-ways{display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}.gs .wz-way span{white-space:normal}.gs .wz-way{padding:9px 12px}.gs .wz-panel .wz-go{width:100%}
}
`;

/**
 * The card in the browser: the tabs switch the way shown (arrow keys too), ?via=shopify opens it on the Shopify way;
 * gcWaitInstalled(install) rewrites the wait line once the page's poll sees what init reported (the same words as
 * waitLine); two minutes into the wait it shows what may be in the way (waitWhy).
 */
export const WAYS_JS = `
(function(){
  var tabs = [].slice.call(document.querySelectorAll(".wz-way"));
  function pick(t, focus){
    tabs.forEach(function(x){ var on = x === t; x.setAttribute("aria-selected", String(on)); x.tabIndex = on ? 0 : -1; var p = document.getElementById(x.getAttribute("aria-controls")); if (p) p.hidden = !on; });
    if (focus) t.focus();
  }
  // Vibe Coder shows the prompt alone until this is pressed (src/vibe-ui.ts)
  document.addEventListener("click", function(e){
    var b = e.target && e.target.closest ? e.target.closest("[data-allways]") : null; if (!b) return;
    var w = b.closest(".wz"); if (w) w.classList.add("all");
    if (tabs[1]) pick(tabs[1], true);
  });
  tabs.forEach(function(t, i){
    t.addEventListener("click", function(){ pick(t, false); });
    t.addEventListener("keydown", function(e){
      var k = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (!k) return;
      e.preventDefault(); pick(tabs[(i + k + tabs.length) % tabs.length], true);
    });
  });
  // the Shopify way's steps tick as their button is pressed (Copy lines, Open theme.liquid)
  document.addEventListener("click", function(e){
    var b = e.target && e.target.closest ? e.target.closest("[data-shp-done]") : null; if (!b) return;
    var li = b.closest(".shp-step"); if (li) li.classList.add("done");
  });
  var shop = document.getElementById("wz-t-shop");
  if (shop && /[?&]via=shopify(&|$)/.test(window.location.search)) pick(shop, false);
  var T = ${JSON.stringify(INSTALLED_TITLE)}, PRE = ${JSON.stringify(installedText.pre)}, POST = ${JSON.stringify(installedText.post)};
  window.gcWaitInstalled = function(i){
    var w = document.getElementById("wz-wait"); if (!w || !i || !i.at) return;
    w.classList.add("inst");
    document.getElementById("wz-wh").textContent = T;
    document.getElementById("wz-wt").textContent = PRE + (i.framework ? " (" + i.framework + ")" : "") + POST;
  };
  // two minutes in, what may be in the way. This browser keeps when the wait for this app began, so a reload or a
  // visit the next day does not start the two minutes again.
  var why = document.getElementById("wz-why");
  if (why) {
    var app = why.getAttribute("data-wait"), key = "gc-wait-" + app, now = Date.now(), from = now;
    try { from = app && Number(window.localStorage.getItem(key)) || now; if (app && from === now) window.localStorage.setItem(key, String(now)); } catch (e) {}
    if (window.navigator.globalPrivacyControl === true) document.getElementById("wz-gpc").hidden = false;
    // its first line says what the wait line says, so that one steps aside
    window.setTimeout(function(){ why.hidden = false; document.getElementById("wz-wt").hidden = true; }, Math.max(0, ${WAIT_WHY_MS} - (now - from)));
  }
})();`;
