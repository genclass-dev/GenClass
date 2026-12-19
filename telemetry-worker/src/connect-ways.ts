// "Add GenClass to <app>": the three ways to connect an app (a prompt for the coding agent, the setup command, the
// script tag), each with its Copy, and under them the wait for the first visit. Get started's step 2 and the app's own
// dashboard (while it has no data) show this same card, so a person who leaves Get started finds the same prompt on
// the dashboard (a Dec 10 recording: the dashboard led with the bare command, and the visitor gave up there).
//
// Invariants:
// - Every key, command and prompt sits under data-genclass-block (test/self.test.ts): genclass.dev records itself.
// - The wait line says what init reported (src/installs.ts): "Installed. Now publish it" once the install command ran,
//   because a page on localhost sends nothing and the card would otherwise wait with no word of why.
// - The scripts only switch tabs and rewrite the wait line; the pages' own polls decide when the app is live.

import { installedText, INSTALLED_TITLE, waitLine, type Install } from "./installs.js";
import { esc } from "./escape.js";
import { agentPrompt, CDN_SCRIPT, RUNTIME_PKG, setupCommand } from "./pages.js";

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
}

/** The card and the wait card under it. */
export function connectWays(v: WaysView): string {
  const prompt = agentPrompt(v.token);
  const command = v.command ?? setupCommand(v.token);
  const tag = `<script src="${CDN_SCRIPT}" data-token="${v.token}"></script>`;
  const tab = (id: string, title: string, sub: string, on: boolean) =>
    `<button type="button" role="tab" class="wz-way" id="wz-t-${id}" aria-controls="wz-p-${id}" aria-selected="${on}"${on ? "" : ' tabindex="-1"'}><b>${title}</b><span>${sub}</span></button>`;
  const line = (id: string, code: string, what: string) =>
    `<div class="wz-line"><code id="${id}">${esc(code)}</code><button class="wz-copy" type="button" data-copy="${esc(code)}" data-target="${id}" aria-label="Copy ${esc(what)}">Copy</button></div>`;
  const w = waitLine(v.install);
  return `<section class="wz" aria-labelledby="wz-h">
<h2 id="wz-h">Add GenClass to ${esc(v.name)}</h2>
<p class="wz-sub">Pick the way that suits you. It takes about a minute.</p>
<div class="wz-ways" role="tablist" aria-label="How to add GenClass">${tab("agent", "My coding agent", "Claude Code, Cursor, Codex", true)}${tab("cli", "A terminal", "One command in your app's folder", false)}${tab("tag", "A script tag", "Plain HTML, WordPress, Webflow", false)}</div>
<div data-genclass-block>
<div class="wz-panel" role="tabpanel" id="wz-p-agent" aria-labelledby="wz-t-agent">
<p>Open your coding agent in your app's folder and paste this. It adds GenClass, checks that your app still works and helps you publish it.</p>
<pre class="wz-code" id="wz-prompt" tabindex="0">${esc(prompt)}</pre>
<button class="wz-go" type="button" data-copy="${esc(prompt)}" data-target="wz-prompt" aria-label="Copy the prompt for your coding agent">Copy prompt</button>
</div>
<div class="wz-panel" role="tabpanel" id="wz-p-cli" aria-labelledby="wz-t-cli" hidden>
<p>In your app's folder, run:</p>
${line("wz-cmd", command, `the command that connects ${v.name}`)}
<p class="wz-fine">It finds your framework and adds GenClass. Then publish the change: visits from localhost are not sent. <code>npx ${esc(RUNTIME_PKG)} remove</code> undoes it.</p>
</div>
<div class="wz-panel" role="tabpanel" id="wz-p-tag" aria-labelledby="wz-t-tag" hidden>
<p>Paste this into your site's <code>&lt;head&gt;</code>, on every page, then publish it.</p>
${line("wz-tag", tag, `the script tag for ${v.name}`)}
</div>
</div>
</section>
<section class="wz wz-wait${v.install ? " inst" : ""}" id="wz-wait"${v.appId ? ` data-app="${esc(v.appId)}"` : ""} aria-labelledby="wz-wh"><span class="wz-spin" aria-hidden="true"></span><div><h2 id="wz-wh">${esc(w.title)}</h2><p id="wz-wt" role="status">${esc(w.text)}</p></div></section>${v.after ?? ""}`;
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
.wz-ways{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:22px}
.wz-way{display:flex;flex-direction:column;gap:4px;align-items:flex-start;text-align:left;padding:14px 16px;border:1px solid var(--rule2);background:var(--s75);color:var(--ink2);font:14px/1.4 var(--sans);cursor:pointer}
.wz-way b{color:var(--ink);font-size:15.5px;font-weight:600}
.wz-way span{font-size:13px;color:var(--ink3)}
.wz-way:hover{border-color:var(--rule3)}
.wz-way[aria-selected="true"]{border-color:var(--accent);background:var(--accent-t);box-shadow:inset 0 0 0 1px var(--accent)}
.wz-panel{margin-top:18px}
.wz-panel>p{color:var(--ink2);font-size:15px;line-height:1.55;max-width:66ch}
.wz-panel>*+*{margin-top:12px}
.wz-code{padding:14px 16px;border:1px solid var(--rule2);background:var(--code);color:var(--codeink);font:13.5px/1.6 var(--mono);white-space:pre-wrap;word-break:break-word;max-height:180px;overflow:auto}
.wz-line{display:flex;align-items:stretch;border:1px solid var(--rule2);background:var(--code);min-width:0}
.wz-line code{flex:1;min-width:0;padding:12px 14px;color:var(--codeink);font:14px/1.55 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.wz-copy{flex:none;min-width:84px;padding:0 16px;border:0;border-left:1px solid var(--rule2);background:var(--accent);color:var(--on-green);font:700 14px var(--sans);cursor:pointer}
.wz-copy:hover{filter:brightness(1.1)}
.wz-fine{color:var(--ink3);font-size:13.5px}
.wz-fine code,.wz-panel>p code{font:13px var(--mono);color:var(--ink)}
.wz-wait{display:flex;gap:16px;align-items:flex-start;padding:22px 28px}
.wz-wait h2{font-size:17px}
.wz-wait p{color:var(--ink2);font-size:14.5px;margin-top:4px;max-width:66ch}
.wz-wait.inst{border-color:var(--accent)}
.wz-spin{flex:none;width:18px;height:18px;margin-top:3px;border:2px solid var(--accent);border-right-color:transparent;border-radius:50%;animation:wz-spin .8s linear infinite}
.wz-wait.idle .wz-spin{animation:none;border-color:var(--rule3)}
@keyframes wz-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.wz-spin{animation:none}}
@media (max-width:640px){.wz{padding:20px 16px 22px}.wz-ways{grid-template-columns:minmax(0,1fr)}.wz-wait{padding:18px 16px}}
`;

/**
 * The card in the browser: the tabs switch the way shown (arrow keys too); gcWaitInstalled(install) rewrites the wait
 * line once the page's poll sees what init reported (the same words as waitLine).
 */
export const WAYS_JS = `
(function(){
  var tabs = [].slice.call(document.querySelectorAll(".wz-way"));
  function pick(t, focus){
    tabs.forEach(function(x){ var on = x === t; x.setAttribute("aria-selected", String(on)); x.tabIndex = on ? 0 : -1; var p = document.getElementById(x.getAttribute("aria-controls")); if (p) p.hidden = !on; });
    if (focus) t.focus();
  }
  tabs.forEach(function(t, i){
    t.addEventListener("click", function(){ pick(t, false); });
    t.addEventListener("keydown", function(e){
      var k = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0; if (!k) return;
      e.preventDefault(); pick(tabs[(i + k + tabs.length) % tabs.length], true);
    });
  });
  var T = ${JSON.stringify(INSTALLED_TITLE)}, PRE = ${JSON.stringify(installedText.pre)}, POST = ${JSON.stringify(installedText.post)};
  window.gcWaitInstalled = function(i){
    var w = document.getElementById("wz-wait"); if (!w || !i || !i.at) return;
    w.classList.add("inst");
    document.getElementById("wz-wh").textContent = T;
    document.getElementById("wz-wt").textContent = PRE + (i.framework ? " (" + i.framework + ")" : "") + POST;
  };
})();`;
