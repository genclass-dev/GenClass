// Live Watch and recordings: the dashboard's two views (docs/runtime/LIVE-WATCH.md section 7), added to the app's
// dashboard by src/pages.ts dashboardPage.
//
//   Live Watch   every screen on the site now, in rows that always fit the area (no canvas to steer); click one
//                to follow it. A paid plan's (Solo Dev and up); Free sees sample screens behind the trial.
//   Recordings   the app's recordings (Free keeps 5 a month) and a player: play, pause, speed, skip idle, a timeline
//                with clicks, page loads and flags.
//
// Invariants:
// - A recorded page is rebuilt in an iframe of /dashboard-frame (src/watch.ts framePage), sandboxed without
//   allow-scripts and with its own policy (no script source, no connect, form or frame source): nothing a visitor's
//   page or a forged chunk holds can run. The mirror also never creates a script, an inline handler, a javascript: URL,
//   an iframe source, a <base> or a refresh. Images, styles and fonts load from the app's own addresses.
// - The client is one self-contained function (watchClient) serialised into the page with its nonce: no module-level
//   value is read from inside it (Wrangler's __name helper is shimmed around it, WATCH_JS). Everything it shows comes from the dashboard's watch API or, for the sample
//   dashboard and Free's locked Live Watch, from screens it makes up and labels "Sample".
// - Plain words, no gradients, square buttons as the rest of the dashboard; the void is near black in both themes.

import { icon } from "./studio.js";

/** A function's own source for a page script, safe inside its <script> element. */
const source = (fn: () => void): string => fn.toString().replace(/<\/(script)/gi, "<\\/$1");

export const WATCH_CSS = `
:root{--lw-bg:#0B0D11;--lw-dot:#1B2029;--lw-frame:#14171D;--lw-frame-b:#262B35;--lw-bar:#0E1116;--lw-shadow:0 18px 44px rgba(0,0,0,.5);--lw-cap:#8B92A2;--lw-cap-b:#E9EBF1;--lw-scrim:rgba(11,13,17,.62);--lw-map:#3A414E}
:root[data-theme="light"]{--lw-bg:#F0EDE6;--lw-dot:#D6D1C6;--lw-frame:#FFFFFF;--lw-frame-b:#DCD7CC;--lw-bar:#F5F2EC;--lw-shadow:0 16px 40px rgba(21,23,31,.13);--lw-cap:#5F6473;--lw-cap-b:#15171F;--lw-scrim:rgba(240,237,230,.6);--lw-map:#B9B3A6}
.lw-view:fullscreen{background:var(--paper);padding:16px}
.lw-view:fullscreen .lw-void{height:calc(100vh - 76px)}
.lw-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:4px 0 12px}
.lw-now{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--ink2)}
.lw-now b{font:600 15px/1 var(--num);color:var(--ink)}
.lw-now .dot{width:7px;height:7px;border-radius:50%;background:var(--accent);flex:none}
.lw-now .dot.off{background:var(--ink3)}
.lw-split{color:var(--ink3)}
.lw-tools{display:flex;align-items:center;gap:8px}
.lw-tools .seg button{min-width:30px}
.lw-void{position:relative;height:calc(100vh - 272px);min-height:460px;border:1px solid var(--rule);border-radius:8px;overflow:hidden;background-color:var(--lw-bg);background-image:radial-gradient(var(--lw-dot) 1px,transparent 1.4px);background-size:24px 24px;user-select:none;-webkit-user-select:none;outline:none}
.lw-world{position:absolute;inset:0;overflow-x:hidden;overflow-y:auto;scrollbar-width:thin}
.lw-end{position:absolute;left:0;width:1px;height:1px;pointer-events:none}
.lw-tile{position:absolute;cursor:pointer;outline:none;transition:opacity .45s ease,transform .45s cubic-bezier(.2,.8,.2,1),left .5s cubic-bezier(.2,.8,.2,1),top .5s cubic-bezier(.2,.8,.2,1)}
.lw-tile.new{opacity:0;transform:scale(.96);transition:none}
.lw-tile.gone{opacity:0;transform:scale(.96)}
.lw-void.snap .lw-tile{transition:opacity .3s ease}
.lw-tile.hide,.lw-void.following .lw-tile:not(.focus){display:none}
.lw-void.following .lw-tile.focus{cursor:default}
.lw-dev{background:var(--lw-frame);border:1px solid var(--lw-frame-b);border-radius:12px;padding:6px;box-shadow:var(--lw-shadow);transition:box-shadow .3s ease,border-color .3s ease}
.lw-tile:hover .lw-dev{border-color:var(--lw-cap)}
.lw-tile:focus-visible .lw-dev{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent),var(--lw-shadow)}
.lw-tile.small .lw-bar{display:none}
.lw-tile[data-device="mobile"] .lw-dev{border-radius:30px;padding:9px 7px}
.lw-tile.hot .lw-dev{border-color:var(--warn-f);box-shadow:0 0 0 2px var(--warn-f),var(--lw-shadow)}
.lw-tile.focus .lw-dev{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent),var(--lw-shadow)}
.lw-tile.idle .lw-scr,.lw-tile.away .lw-scr{opacity:.5}
.lw-bar{display:flex;justify-content:center;margin:0 0 6px}
.lw-url{max-width:86%;height:20px;display:flex;align-items:center;padding:0 10px;border-radius:5px;background:var(--lw-bar);color:var(--lw-cap);font:11px/1 var(--sans);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lw-tile[data-device="mobile"] .lw-url{border-radius:10px;max-width:80%}
.lw-scr{position:relative;overflow:hidden;border-radius:7px;background:#fff;transition:opacity .3s ease}
.lw-tile[data-device="mobile"] .lw-scr{border-radius:22px}
.lw-scr iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;pointer-events:none;background:#fff}
.lw-tile.off .lw-scr iframe,.lw-tile.nosnap .lw-scr iframe{visibility:hidden}
.lw-tile.nosnap .lw-scr{background:var(--lw-bar)}
.lw-far{position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:8px;text-align:center;font:500 13px/1.2 var(--sans);color:var(--lw-cap);word-break:break-all;overflow:hidden}
.lw-tile.nosnap .lw-far{display:flex}
.lw-cur{position:absolute;left:0;top:0;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:var(--accent);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);transition:transform 90ms linear;z-index:2;pointer-events:none}
.lw-ring{position:absolute;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid var(--accent);pointer-events:none;z-index:2;animation:lw-ring .5s ease-out forwards}
.lw-ring.rage{border-color:var(--warn-f)}
@keyframes lw-ring{from{transform:scale(.4);opacity:.9}to{transform:scale(1.3);opacity:0}}
.lw-cap{display:flex;align-items:center;gap:6px;height:16px;margin-top:10px;padding:0 4px;font:12px/16px var(--sans);color:var(--lw-cap);white-space:nowrap;overflow:hidden}
.lw-cap .st{width:6px;height:6px;border-radius:50%;background:var(--accent);flex:none}
.lw-tile.idle .lw-cap .st,.lw-tile.away .lw-cap .st{background:var(--lw-cap)}
.lw-cap .who{color:var(--lw-cap-b);font-weight:500;min-width:0;overflow:hidden;text-overflow:ellipsis}
.lw-tile.narrow .lw-cap .dur,.lw-tile.narrow .lw-cap .flag,.lw-tile.narrow .lw-cap .pl,.lw-tile.narrow .lw-cap .st,.lw-tile.narrow .lw-cap .sp{display:none!important}
.lw-tile.narrow .lw-cap{justify-content:center;padding:0}
.lw-cap .flag{display:none;color:var(--warn-f);font-weight:500}
.lw-tile.hot .lw-cap .flag{display:inline}
.lw-cap .sp{flex:1}
.lw-cap .dur{font-family:var(--num)}
.lw-all{position:absolute;left:12px;top:12px;z-index:5;display:none;align-items:center;gap:8px;height:32px;padding:0 10px 0 6px;border:1px solid var(--rule2);background:var(--panel);color:var(--ink);font:500 13px/1 var(--sans);cursor:pointer;box-shadow:var(--lw-shadow)}
.lw-all:hover{border-color:var(--line)}
.lw-all kbd{font:11px/1 var(--num);color:var(--ink3);border:1px solid var(--rule2);padding:3px 5px}
.lw-void.following .lw-all{display:inline-flex}
.lw-calm{position:absolute;inset:0;display:none;align-items:center;justify-content:center;text-align:center;padding:16px;color:var(--ink3);font-size:13px;z-index:3;pointer-events:none}
.lw-void.calm .lw-calm{display:flex}
.lw-side{position:absolute;top:0;right:0;bottom:0;width:300px;max-width:88%;background:var(--panel);border-left:1px solid var(--rule);transform:translateX(102%);transition:transform .3s cubic-bezier(.2,.8,.2,1);z-index:6;overflow:auto;cursor:default;user-select:text;-webkit-user-select:text;color:var(--ink)}
.lw-side.on{transform:none}
.lw-side-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 8px 8px 16px;border-bottom:1px solid var(--rule);font-size:12px;color:var(--ink3)}
.lw-side-h .nav{display:flex;align-items:center;gap:2px}
.lw-pos{margin-left:6px;font-family:var(--num);color:var(--ink2)}
.lw-side-b{padding:16px}
.lw-side h3{font:600 15px/1.35 var(--mono);color:var(--ink);word-break:break-all}
.lw-side .k{margin-top:20px;font-size:12px;color:var(--ink3)}
.lw-side dl{margin-top:12px;border-top:1px solid var(--rule)}
.lw-side dl div{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-bottom:1px solid var(--rule);font-size:13px}
.lw-side dt{color:var(--ink3)}.lw-side dd{color:var(--ink);font-family:var(--num)}
.lw-feed{list-style:none;margin-top:8px;font-size:13px;color:var(--ink2)}
.lw-feed li{display:flex;gap:12px;padding:7px 0;border-bottom:1px solid var(--rule)}
.lw-feed li span{flex:none;width:38px;color:var(--ink3);font:12px/1.4 var(--num)}
.lw-feed li.bad{color:var(--warn)}
.lw-empty{position:absolute;inset:0;display:none;align-items:center;justify-content:center;flex-direction:column;gap:6px;text-align:center;color:var(--ink3);font-size:13px;z-index:3}
.lw-empty .ic-wrap{width:44px;height:44px;border-radius:50%;border:1px solid var(--rule2);display:flex;align-items:center;justify-content:center;color:var(--ink3);margin-bottom:8px}
.lw-empty b{font:600 15px/1.3 var(--sans);color:var(--ink)}
.lw-empty .btn{margin-top:12px}
.lw-void.empty .lw-empty{display:flex}
.lw-lock{position:absolute;inset:0;z-index:7;display:flex;align-items:center;justify-content:center;background:var(--lw-scrim);cursor:default;padding:16px}
.lw-card{width:min(420px,100%);padding:24px;background:var(--panel);border:1px solid var(--rule);box-shadow:var(--shadow-l);color:var(--ink)}
.lw-card .k{font-size:12px;color:var(--ink3)}
.lw-card h2{font:600 20px/1.25 var(--sans);margin:6px 0 8px}
.lw-card p{color:var(--ink2);font-size:14px;line-height:1.5}
.lw-card .acts{display:flex;gap:8px;margin-top:18px;flex-wrap:wrap}
/* Clips: the Share panel's preview and the public page */
.cs-part{margin:0;min-width:0}
.cs-part .lw-tile{width:max-content;margin:0 auto}
.cs-part .lw-tile :is(.lw-dev,.lw-url,.lw-scr){border-radius:0}
.cs-label{font:500 13px/1.3 var(--sans);color:#AEB4C2;text-align:center;margin:0 0 10px}
.cs-cap{margin:12px auto 0;min-height:42px;max-width:52ch;font:500 15px/1.4 var(--sans);color:#E9EBF1;text-align:center;text-wrap:balance}
.cs-part+.cs-part{margin-top:24px}
.cs-side{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:start;align-content:start}
.cs-side .cs-part+.cs-part{margin-top:0}
.cs-part .lw-dev.cs-problem{border-color:#FF6A4D;box-shadow:0 0 0 2px #FF6A4D,var(--lw-shadow)}
.cs-part .lw-dev.cs-fix{border-color:#3DDC97;box-shadow:0 0 0 2px #3DDC97,var(--lw-shadow)}
/* Recordings */
.rc-meter{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--ink2)}
.rc-meter .bar{width:120px;height:4px;background:var(--s300);position:relative;overflow:hidden;border-radius:2px}
.rc-meter .bar i{position:absolute;left:0;top:0;bottom:0;background:var(--accent)}
.rc-meter .bar i.full{background:var(--warn-f)}
.rc-note{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;padding:12px 14px;margin:0 0 16px;border:1px solid var(--rule2);background:var(--s75);font-size:13px;color:var(--ink2)}
.rc-note.warn{border-color:var(--amber-b);background:var(--amber-t);color:var(--ink)}
table.dt tr.rc-r{cursor:pointer}
table.dt tr.rc-r:hover td{background:var(--s75)}
table.dt td.rc-route{font-family:var(--mono);color:var(--ink);max-width:340px;overflow:hidden;text-overflow:ellipsis}
table.dt td.rc-go{text-align:right}
.rc-what{list-style:none;margin:4px 0 0;padding:0;font:12px/1.45 var(--sans);color:var(--ink2);max-width:340px;white-space:normal}
.rc-what li{overflow:hidden;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;white-space:normal;overflow-wrap:anywhere;padding-left:10px;position:relative}
.rc-what li::before{content:"";position:absolute;left:0;top:.6em;width:5px;height:5px;background:var(--warn-f)}
.rc-what li.more{padding-left:10px}.rc-what li.more::before{display:none}
.rc-play-l{display:inline-flex;align-items:center;gap:6px;color:var(--ink2);font-size:12.5px}
tr.rc-r:hover .rc-play-l{color:var(--ink)}
.rc-setup h2{font-size:16px}
.rc-setup p{color:var(--ink2);font-size:14px;margin-top:6px;max-width:70ch}
.rc-setup .acts{display:flex;gap:8px;flex-wrap:wrap;margin-top:14px}
.rc-setup pre{margin-top:14px;padding:12px 14px;background:var(--code);color:var(--codeink);font:13px/1.55 var(--mono);overflow:auto}
.rc-player{position:fixed;inset:0;z-index:80;background:#0B0D11;display:none;flex-direction:column;color:#E9EBF1}
.rc-player.on{display:flex}
.rc-top{display:flex;align-items:center;gap:12px;padding:12px 16px;border-bottom:1px solid #1C2028;font-size:13px;color:#8B92A2}
.rc-top b{color:#E9EBF1;font:600 14px/1.2 var(--mono)}
.rc-top .sp{flex:1}
.rc-x{width:32px;height:32px;display:inline-flex;align-items:center;justify-content:center;border:1px solid #2C323D;background:transparent;color:#E9EBF1;cursor:pointer}
.rc-x:hover{border-color:#5E6576}
.rc-stage{flex:1;min-height:0;display:flex;align-items:center;justify-content:center;padding:24px;position:relative}
.rc-stage .lw-tile{--lw-frame:#14171D;--lw-frame-b:#262B35;--lw-bar:#0E1116;--lw-shadow:0 18px 44px rgba(0,0,0,.5)}
.rc-ctl{display:flex;align-items:center;gap:14px;padding:12px 16px 16px;border-top:1px solid #1C2028}
.rc-pp{width:34px;height:34px;display:inline-flex;align-items:center;justify-content:center;border:0;background:#E9EBF1;color:#0B0D11;cursor:pointer;flex:none}
.rc-pp svg{width:14px;height:14px}
.rc-time{font:12px/1 var(--num);color:#8B92A2;min-width:84px}
.rc-tl{flex:1 1 auto;min-width:160px;height:28px;position:relative;cursor:pointer}
.rc-tl .track{position:absolute;left:0;right:0;top:12px;height:4px;border-radius:2px;background:#232832}
.rc-tl .done{position:absolute;left:0;top:12px;height:4px;border-radius:2px;background:#3DDC97}
.rc-tl .knob{position:absolute;top:7px;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:#fff}
.rc-tl .mk{position:absolute;top:18px;width:2px;height:6px;margin-left:-1px;background:#5E6576}
.rc-tl .mk.s{top:5px;height:6px;background:#AEB4C2}
.rc-tl .mk.f{top:3px;height:22px;width:2px;background:#FF6A4D}
.rc-tl .mk.g{top:3px;height:22px;width:2px;background:#3DDC97;z-index:1}
.rc-speed{display:inline-flex;border:1px solid #2C323D}
.rc-speed button{height:28px;min-width:34px;border:0;background:transparent;color:#8B92A2;font:12px var(--num);cursor:pointer}
.rc-speed button+button{border-left:1px solid #2C323D}
.rc-speed button[aria-pressed="true"]{background:#232832;color:#E9EBF1}
.rc-idle{display:inline-flex;align-items:center;gap:8px;font-size:12.5px;color:#AEB4C2;cursor:pointer;white-space:nowrap;border:0;background:transparent}
.rc-idle i{width:28px;height:16px;border-radius:8px;background:#2C323D;position:relative;flex:none;transition:background .2s}
.rc-idle i::after{content:"";position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:#E9EBF1;transition:transform .2s}
.rc-idle[aria-pressed="true"] i{background:#3DDC97}
.rc-idle[aria-pressed="true"] i::after{transform:translateX(12px)}
.rc-skip{position:absolute;top:16px;left:50%;transform:translateX(-50%);padding:5px 10px;background:#14171D;border:1px solid #2C323D;font-size:12px;color:#AEB4C2;display:none}
.rc-skip.on{display:block}
.rc-miss{display:none;max-width:52ch;text-align:center;font-size:14px;color:#E9EBF1}
.rc-player.miss .rc-miss{display:block}
.rc-player.miss .rc-ctl{display:none}
@media (max-width:640px){.rc-time{min-width:0}.rc-idle span{display:none}}
`;

const chev = (d: string): string => `<svg class="ic" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`;
const CHEV_L = chev("m15 18-6-6 6-6");
const CHEV_R = chev("m9 18 6-6-6-6");

/** The two views' markup (the client fills them). */
export function watchSections(): string {
  const play = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>';
  return `<section class="lw-view" id="live" data-v="live" aria-label="Live Watch">
  <div class="lw-top">
    <div class="lw-now" aria-live="polite"><span class="dot" id="lw-dot"></span><b id="lw-count">0</b><span id="lw-subt">on your site now</span><span class="lw-split" id="lw-split"></span><span class="bdg warning hidden" id="lw-sample">Sample data</span><span class="bdg">Beta</span></div>
    <div class="lw-tools">
      <div class="seg" role="group" aria-label="Show"><button type="button" data-lwf="all" aria-pressed="true">Everyone</button><button type="button" data-lwf="problems" aria-pressed="false">Problems</button></div>
      <button class="btn sm ghost ico" type="button" id="lw-full" aria-label="Full screen" title="Full screen">${icon("monitor", 14)}</button>
    </div>
  </div>
  <div class="lw-void" id="lw-void" aria-label="Every screen on your site. Click a screen to follow that visitor; Esc goes back to everyone.">
    <div class="lw-world" id="lw-world" role="list"><div class="lw-end" id="lw-end"></div></div>
    <button class="lw-all" type="button" id="lw-all" title="Back to everyone (Esc)">${CHEV_L}<span>Everyone</span><kbd>Esc</kbd></button>
    <div class="lw-calm" id="lw-calm">No visitor has hit a problem just now.</div>
    <div class="lw-empty" id="lw-empty"><span class="ic-wrap">${icon("eye", 18)}</span><b id="lw-emptyt">No one is on your site right now</b><span id="lw-emptys">Visitors appear here as soon as they arrive.</span><a class="btn sm ghost hidden" id="lw-setup" href="#recordings" data-goto="recordings">Turn on recording</a></div>
    <aside class="lw-side" id="lw-side" aria-label="The visitor you follow">
      <div class="lw-side-h"><span>Following<span class="lw-pos" id="lw-pos"></span></span><span class="nav"><button class="btn sm text ico" type="button" id="lw-prev" aria-label="Previous visitor" title="Previous visitor (\u2190)">${CHEV_L}</button><button class="btn sm text ico" type="button" id="lw-next" aria-label="Next visitor" title="Next visitor (\u2192)">${CHEV_R}</button><button class="btn sm text ico" type="button" id="lw-back" aria-label="Back to everyone" title="Back to everyone (Esc)">${icon("x", 14)}</button></span></div>
      <div class="lw-side-b">
        <h3 id="lw-sroute"></h3>
        <dl id="lw-sdl"></dl>
        <div class="k">Activity</div>
        <ul class="lw-feed" id="lw-feed"></ul>
      </div>
    </aside>
  </div>
</section>
<section class="lw-view" id="recordings" data-v="recordings" aria-label="Recordings">
  <div id="rc-body"><p class="quiet">Loading recordings…</p></div>
</section>
<div class="rc-player" id="rc-player" role="dialog" aria-modal="true" aria-label="Recording">
  <div class="rc-top"><b id="rc-title">Recording</b><span id="rc-meta"></span><span class="sp"></span><button class="btn sm ghost hidden" type="button" id="rc-share">Share</button><button class="btn sm ghost hidden" type="button" id="rc-del">Delete</button><button class="rc-x" type="button" id="rc-close" aria-label="Close (Esc)">${icon("x", 14)}</button></div>
  <div class="rc-stage" id="rc-stage"><div class="rc-skip" id="rc-skip">Skipping idle time</div><p class="rc-miss" id="rc-miss" role="status"></p></div>
  <div class="rc-ctl">
    <button class="rc-pp" type="button" id="rc-play" aria-label="Pause">${play}</button>
    <span class="rc-time" id="rc-time">0:00 / 0:00</span>
    <div class="rc-tl" id="rc-tl" role="slider" aria-label="Time" tabindex="0"><div class="track"></div><div class="done" id="rc-done"></div><div id="rc-mks"></div><div class="knob" id="rc-knob"></div></div>
    <div class="rc-speed" role="group" aria-label="Speed" id="rc-speed"><button type="button" data-sp="1" aria-pressed="false">1x</button><button type="button" data-sp="2" aria-pressed="true">2x</button><button type="button" data-sp="4" aria-pressed="false">4x</button><button type="button" data-sp="8" aria-pressed="false">8x</button></div>
    <button class="rc-idle" type="button" id="rc-idle" aria-pressed="true"><i></i><span>Skip idle</span></button>
  </div>
</div>`;
}

/* eslint-disable */
// The client. Runs in the dashboard page; nothing outside this function is in scope there.
function watchClient(): void {
  const P = JSON.parse((document.getElementById("project") as HTMLElement).textContent || "{}");
  const secret = location.pathname.split("/").filter(Boolean)[1] || "";
  const API = P.account ? "/api/account/projects/" + encodeURIComponent(P.id) + "/watch" : "/api/projects/" + encodeURIComponent(secret) + "/watch";
  const FRAME = "/dashboard-frame";
  const SVG = "http://www.w3.org/2000/svg";
  const $ = (id: string): any => document.getElementById(id);
  const mk = (tag: string, cls?: string, text?: string): any => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };
  const fmt = (ms: number): string => {
    const s = Math.max(0, Math.floor(ms / 1000));
    return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  };
  const ago = (iso: string): string => {
    const d = (Date.now() - Date.parse(iso)) / 1000;
    if (d < 60) return "just now";
    if (d < 3600) return Math.floor(d / 60) + " min ago";
    if (d < 86400) return Math.floor(d / 3600) + " h ago";
    return Math.floor(d / 86400) + " d ago";
  };
  // where a visit came from: Cloudflare's city and country for the request ("Toronto, CA"), never more
  const placeOf = (o: any): string => (!o ? "" : o.city && o.country ? o.city + ", " + o.country : o.city || o.country || "");
  const FLAG: Record<string, string> = { rage: "Rage click", error: "JS error", finding: "GenClass finding", dead: "Dead click" };
  // a finding's diagnosis in words (src/watch-story.ts FOUND; test/watch-heat.test.ts keeps the two equal)
  const FOUND: Record<string, string> = { duplicate: "Double submit", stale: "Stale response", failing: "Failing endpoint", slow: "Slow operation", conflict: "Write race", transient: "One-off failure", inconsistent: "Broken state", overload: "Request storm", unusual: "Unusual behaviour" };
  const one = (v: any, n: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, n) : "");
  // a flag event in words: what it was when the recorder said (0.3.0-beta.11 and later), else the kind of problem
  const flagText = (e: any): string => {
    const base = FLAG[e[2]] || "Problem";
    const w = e[3] && typeof e[3] === "object" ? e[3] : null;
    if (!w) return base;
    if (e[2] === "error") {
      const m = one(w.m, 160), at = one(w.s, 80);
      return m ? base + ": " + m + (at ? " (" + at + ")" : "") : base;
    }
    const d = one(w.d, 40), about = one(w.w, 120);
    const name = d ? FOUND[d] || d : "";
    return name ? base + ": " + (w.p === "1" ? "possible " + name.toLowerCase() : name) + (about ? ": " + about : "") : base;
  };
  // a live fix in words: "Fixed live: Stale response"
  const fixText = (e: any): string => {
    const w = e[2] && typeof e[2] === "object" ? e[2] : {};
    const d = one(w.d, 40);
    return "Fixed live" + (d ? ": " + (FOUND[d] || d) : "");
  };
  // a recording's problems as its list row says them: "8\u00d7 TypeError: x is not a function (app.js:12)"
  const KIND_MANY: Record<string, [string, string]> = { error: ["JavaScript error", "JavaScript errors"], finding: ["GenClass finding", "GenClass findings"], rage: ["rage click", "rage clicks"] };
  const problemText = (p: any): string => {
    if (p.named) return (p.count > 1 ? p.count + "\u00d7 " : "") + p.what;
    const k = KIND_MANY[p.kind] || ["problem", "problems"];
    return p.count + " " + (p.count === 1 ? k[0] : k[1]);
  };

  // ------------------------------------------------------------------ the mirror: a recorded page in a script-free frame
  const BAD_ATTR = /^(on|srcdoc$|nonce$|integrity$)/i;
  const BAD_URL = /^\s*(javascript|vbscript|data:text\/html)/i;
  const KEEP_LINK = /(^|\s)(stylesheet|icon|shortcut|apple-touch-icon)(\s|$)/i;
  // attributes that hold one address, and the ones that hold a list (srcset)
  const URL_ATTR = /^(href|src|action|formaction|xlink:href|poster|data|background)$/i;
  const SET_ATTR = /^(srcset|imagesrcset)$/i;
  class Mirror {
    frame: HTMLIFrameElement;
    nodes = new Map<number, Node>();
    /** The recorded page's address: every relative address in it is resolved against this before the node is in the
     *  frame (a stylesheet starts loading when it is connected, against the frame's own address, whatever <base> comes
     *  later; Live Watch on a Next.js store showed no CSS until this, 2026-11-30). */
    url: string = "";
    /** Stylesheets the recording sent as text, by key (a later page sends only the key). */
    sheets = new Map<string, { css: string; base: string; at?: string; out?: string }>();
    /** Characters of these sheets put in this copy of the page: a made-up recording can link one sheet 60,000 times. */
    styled = 0;
    /** Keep the stylesheet text the records carry (a recording's events, read before playing from anywhere in it). */
    learn(events: any[][]): void {
      const take = (recs: any) => {
        if (!Array.isArray(recs)) return;
        for (const r of recs) {
          const a = r && r[4];
          if (a && typeof a[":css"] === "string" && typeof a[":csskey"] === "string") this.sheets.set(a[":csskey"], { css: a[":css"], base: this.txt(a[":cssbase"]) });
        }
      };
      for (const e of events) {
        if (!e) continue;
        if (e[0] === "S") take(e[3]);
        else if (e[0] === "M" && Array.isArray(e[2])) for (const op of e[2]) if (op && op[0] === "+") take(op[3]);
      }
    }
    /** A name, a value or a text of the recording. Lists are none: String() of 3,000 in each other copies what is inside
     *  3,000 times. */
    txt(v: any): string {
      return typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "";
    }
    abs(v: string, base?: string): string {
      const t = v.trim();
      const b = base || this.url;
      if (!b || !t || /^(data:|blob:|#|mailto:|tel:|about:|javascript:)/i.test(t)) return v;
      try {
        return new URL(t, b).href;
      } catch (e) {
        return v;
      }
    }
    absSet(v: string): string {
      if (/data:/i.test(v)) return v;
      return v
        .split(",")
        .map((part) => {
          const bits = part.trim().split(/\s+/);
          if (!bits[0]) return part;
          bits[0] = this.abs(bits[0]);
          return bits.join(" ");
        })
        .join(", ");
    }
    /** CSS text with every url(...) and @import "..." resolved, against `base` (a sheet's own address) or the page.
     *  Anyone can send a recording, so the pattern reads the text once, whatever is in it (src/share-clip.ts CSS_PARTS:
     *  a comment, an escaped quote, a string or an unquoted url() at a time). An earlier one went back over runs of spaces:
     *  one style attribute of 4,000 of them held this tab for 20 s. */
    css(t: string, base?: string): string {
      if (!(base || this.url) || !/url\(|@import/i.test(t)) return t;
      return t.replace(/\/\*[^]*?(?:\*\/|$)|\\["'\\/]|(@import\s+|url\(\s*)?(?:"([^"\\\n\r\f]*(?:\\[^][^"\\\n\r\f]*){0,50000})"?|'([^'\\\n\r\f]*(?:\\[^][^'\\\n\r\f]*){0,50000})'?)|(url\(\s*)([^"')\s][^)\\]*(?:\\[^][^)\\]*){0,50000})/gi, (m: string, lead?: string, dq?: string, sq?: string, open?: string, bare?: string) => {
        const raw = bare ?? dq ?? sq;
        // quotes, brackets or spaces inside an unquoted address make it none, for the browser too, unless escaped
        if (!raw || !(lead || open) || (open && /["'(\s]/.test(raw.trim().replace(/\\[^]/g, "")))) return m;
        const u = raw.indexOf("\\") < 0 ? raw : raw.replace(/\\(?:([0-9a-f]{1,6})\s?|\n|([^]))/gi, (_: string, hex?: string, c?: string) => (hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff)) : c || ""));
        const at = this.abs(u, base);
        if (at === u) return m;
        const head = open || lead + (dq === undefined ? "'" : '"');
        return head + at.replace(open ? /[\\"'()\s]/g : /[\\"'\n]/g, (x) => "\\" + x.charCodeAt(0).toString(16) + " ") + m.slice(head.length + raw.length);
      });
    }
    /** An attribute's value as the frame gets it: addresses resolved, and the CSS of a style attribute. */
    value(k: string, v: string): string {
      if (URL_ATTR.test(k)) return this.abs(v);
      if (SET_ATTR.test(k)) return this.absSet(v);
      if (/^style$/i.test(k)) return this.css(v);
      return v;
    }
    ready: boolean = false;
    queue: (() => void)[] = [];
    constructor(frame: HTMLIFrameElement) {
      this.frame = frame;
      frame.addEventListener("load", () => {
        this.ready = true;
        const q = this.queue;
        this.queue = [];
        for (const f of q) {
          try {
            f();
          } catch (e) {
            /* one bad op never stops the screen */
          }
        }
      });
    }
    run(f: () => void): void {
      if (this.ready) {
        try {
          f();
        } catch (e) {
          /* one bad op never stops the screen */
        }
      } else this.queue.push(f);
    }
    get doc(): Document | null {
      try {
        return this.frame.contentDocument;
      } catch (e) {
        return null;
      }
    }
    make(d: Document, r: any[]): Node | null {
      if (r[2] === 3) return d.createTextNode(this.txt(r[3]));
      let tag = this.txt(r[3]).toLowerCase();
      if (!/^[a-z][a-z0-9-]*$/.test(tag)) return null;
      // a stylesheet the recording carries as text: played from that text, not loaded again from the app (a private
      // app, a deploy that removed it, a header that keeps it from other sites); its url()s against its own address
      const la = r[4] || {};
      if (tag === "link" && (typeof la[":css"] === "string" || typeof la[":cssref"] === "string")) {
        if (typeof la[":css"] === "string" && typeof la[":csskey"] === "string") this.sheets.set(la[":csskey"], { css: la[":css"], base: this.txt(la[":cssbase"]) });
        const sheet: { css: string; base: string; at?: string; out?: string } | undefined = typeof la[":css"] === "string" ? { css: la[":css"], base: this.txt(la[":cssbase"]) } : this.sheets.get(la[":cssref"]);
        if (sheet) {
          const st = d.createElement("style");
          st.setAttribute("data-gc-sheet", this.abs(this.txt(la.href)));
          if (typeof la.media === "string") st.setAttribute("media", la.media);
          const at = sheet.base || this.abs(this.txt(la.href));
          if (sheet.out === undefined || sheet.at !== at) {
            sheet.at = at;
            sheet.out = this.css(sheet.css, at);
          }
          // 100 million characters: some hundred times what a big site has
          if ((this.styled += sheet.out.length) <= 1e8) st.textContent = sheet.out;
          return st;
        }
      }
      if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed" || tag === "base" || tag === "frame" || tag === "frameset" || tag === "portal") tag = tag === "iframe" ? "div" : "gc-x";
      const el = r[2] === 2 ? d.createElementNS(SVG, tag) : d.createElement(tag);
      const a = r[4] || {};
      for (const k in a) {
        if (k.charAt(0) === ":") continue;
        if (BAD_ATTR.test(k)) continue;
        const v = this.txt(a[k]);
        if (/^(href|src|action|formaction|xlink:href|poster|data)$/i.test(k) && BAD_URL.test(v)) continue;
        if (tag === "meta" && /^http-equiv$/i.test(k)) continue;
        if (tag === "link" && k === "rel" && !KEEP_LINK.test(v)) continue;
        if ((tag === "video" || tag === "audio" || tag === "source") && /^(src|autoplay)$/i.test(k)) continue;
        try {
          el.setAttribute(k, this.value(k, v));
        } catch (e) {
          /* an attribute name the DOM refuses */
        }
      }
      if (a[":frame"] || r[3] === "iframe") el.setAttribute("data-gc-frame", "");
      if (a[":canvas"]) el.setAttribute("data-gc-canvas", "");
      if (a[":block"]) {
        el.setAttribute("data-gc-block", "");
        (el as HTMLElement).style.width = a[":block"][0] + "px";
        (el as HTMLElement).style.height = a[":block"][1] + "px";
      }
      return el;
    }
    special(n: any, a: any): void {
      if (!a) return;
      try {
        if (":value" in a) n.value = a[":value"];
        if (":checked" in a) n.checked = !!a[":checked"];
        if (":sel" in a) n.selectedIndex = a[":sel"];
        if (a[":rules"] && n.sheet) for (const rule of a[":rules"]) {
          try {
            n.sheet.insertRule(this.css(this.txt(rule)), n.sheet.cssRules.length);
          } catch (e) {
            /* a rule this browser does not take */
          }
        }
      } catch (e) {
        /* ignore */
      }
    }
    /** Build records (a snapshot, or an insert's subtree) and return the root. */
    build(d: Document, recs: any[][], attach: boolean): Node | null {
      let root: Node | null = null;
      const late: [Node, any][] = [];
      for (const r of recs) {
        const n = this.make(d, r);
        if (!n) continue;
        const old = this.nodes.get(r[0]);
        if (old && old !== n && old.parentNode) old.parentNode.removeChild(old);
        this.nodes.set(r[0], n);
        if (!root) root = n;
        else {
          const p = this.nodes.get(r[1]);
          if (p) {
            // a <style>'s text: its url(...) resolved before the sheet is parsed
            if (r[2] === 3 && (p as Element).localName === "style") n.nodeValue = this.css(n.nodeValue || "");
            p.appendChild(n);
          }
        }
        if (r[2] !== 3 && r[4]) late.push([n, r[4]]);
      }
      if (attach) for (const [n, a] of late) this.special(n, a);
      return root;
    }
    snapshot(meta: any, recs: any[][], scroll: number[]): void {
      this.run(() => {
        const d = this.doc;
        if (!d) return;
        this.nodes.clear();
        this.styled = 0;
        this.url = meta && typeof meta.url === "string" && /^https?:\/\//.test(meta.url) ? meta.url : "";
        const root = this.build(d, recs, false) as Element | null;
        if (!root || root.nodeType !== 1) return;
        // the base and our own style go into the recorded head while it is still detached, so nothing in the page
        // loads before them
        let head = root.querySelector ? (root.querySelector("head") as HTMLHeadElement | null) : null;
        if (!head) {
          head = d.createElement("head");
          root.insertBefore(head, root.firstChild);
        }
        const base = d.createElement("base");
        if (this.url) base.setAttribute("href", this.url);
        head.insertBefore(base, head.firstChild);
        const st = d.createElement("style");
        st.textContent = "[data-gc-frame],[data-gc-canvas],[data-gc-block]{background:#E6E8EC!important;outline:1px dashed #9AA1AE;outline-offset:-1px}html{scroll-behavior:auto!important}";
        head.appendChild(st);
        if (d.documentElement) d.removeChild(d.documentElement);
        d.appendChild(root);
        // values, selections and CSS-in-JS rules need the element in the document
        for (const r of recs) if (r[2] !== 3 && r[4]) {
          const n = this.nodes.get(r[0]);
          if (n) this.special(n, r[4]);
        }
        this.scroll(0, scroll && scroll[0], scroll && scroll[1]);
      });
    }
    mutate(ops: any[][]): void {
      this.run(() => {
        const d = this.doc;
        if (!d) return;
        for (const op of ops) {
          try {
            if (op[0] === "-") {
              const n = this.nodes.get(op[1]);
              if (n && n.parentNode) n.parentNode.removeChild(n);
            } else if (op[0] === "+") {
              const p = this.nodes.get(op[1]);
              if (!p) continue;
              const root = this.build(d, op[3], true);
              if (!root) continue;
              const ref = op[2] ? this.nodes.get(op[2]) : null;
              if (ref && ref.parentNode === p) p.insertBefore(root, ref);
              else p.appendChild(root);
            } else if (op[0] === "a") {
              const n = this.nodes.get(op[1]) as Element | undefined;
              if (!n || n.nodeType !== 1) continue;
              const k = this.txt(op[2]);
              if (op[3] === null) n.removeAttribute(k);
              else if (!BAD_ATTR.test(k) && !(/^(href|src|action|formaction|xlink:href)$/i.test(k) && BAD_URL.test(this.txt(op[3])))) n.setAttribute(k, this.value(k, this.txt(op[3])));
            } else if (op[0] === "t") {
              const n = this.nodes.get(op[1]);
              if (n) n.nodeValue = n.parentNode && (n.parentNode as Element).localName === "style" ? this.css(this.txt(op[2])) : this.txt(op[2]);
            }
          } catch (e) {
            /* keep going */
          }
        }
      });
    }
    input(id: number, v: any): void {
      this.run(() => {
        const n: any = this.nodes.get(id);
        if (!n) return;
        if (typeof v === "boolean") n.checked = v;
        else if (typeof v === "number") n.selectedIndex = v;
        else n.value = this.txt(v);
      });
    }
    scroll(id: number, x: number, y: number): void {
      this.run(() => {
        if (!id) {
          try {
            this.frame.contentWindow && this.frame.contentWindow.scrollTo(x || 0, y || 0);
          } catch (e) {
            /* ignore */
          }
          return;
        }
        const n: any = this.nodes.get(id);
        if (n) {
          n.scrollLeft = x;
          n.scrollTop = y;
        }
      });
    }
    rule(id: number, index: number, text: string | null): void {
      this.run(() => {
        const n: any = this.nodes.get(id);
        if (!n || !n.sheet) return;
        try {
          if (text === null) n.sheet.deleteRule(index);
          else n.sheet.insertRule(this.css(text), Math.min(index, n.sheet.cssRules.length));
        } catch (e) {
          /* ignore */
        }
      });
    }
    label(id: number): string {
      const n: any = this.nodes.get(id);
      if (!n) return "";
      let el = n.nodeType === 1 ? n : n.parentNode;
      for (let i = 0; el && i < 4; i++, el = el.parentNode) {
        const tag = (el.tagName || "").toLowerCase();
        if (tag === "button" || tag === "a" || tag === "input" || tag === "select" || tag === "label" || (el.getAttribute && el.getAttribute("role") === "button")) break;
      }
      el = el || (n.nodeType === 1 ? n : n.parentNode);
      const t = el && (el.getAttribute && (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("alt"))) || (el && this.text(el)) || "";
      return t.replace(/\s+/g, " ").trim().slice(0, 40);
    }

    /** An element's words as a reader sees them: a space between children laid out as blocks, flex items or
     *  inline blocks, so `<button><span>With line</span><span>$22.68</span></button>` with block spans reads
     *  "With line $22.68" (textContent glues them). Scripts and styles are skipped; at most 200 nodes. */
    text(el: any): string {
      const view = el.ownerDocument && el.ownerDocument.defaultView;
      let out = "", seen = 0;
      const walk = (node: any) => {
        for (let c = node.firstChild; c && seen < 200; c = c.nextSibling) {
          seen++;
          if (c.nodeType === 3) { out += c.nodeValue || ""; continue; }
          if (c.nodeType !== 1) continue;
          const tag = (c.tagName || "").toLowerCase();
          if (tag === "script" || tag === "style" || tag === "template") continue;
          let gap = /^(br|div|p|li|h[1-6]|tr|td|th|dt|dd)$/.test(tag);
          // the frame's computed style; without a window (a detached copy), the element's own style
          try { const d = view ? view.getComputedStyle(c).display : c.style && c.style.display; if (d) gap = d !== "inline" && d !== "contents"; } catch { /* keep the tag's guess */ }
          if (gap) out += " ";
          walk(c);
          if (gap) out += " ";
        }
      };
      walk(el);
      return out;
    }
  }

  // ------------------------------------------------------------------ a screen: the mirror at a size, with the pointer
  class Screen {
    wrap: any;
    frame: HTMLIFrameElement;
    cur: any;
    mirror: Mirror;
    w = 1280;
    h = 800;
    scale = 1;
    px = -100;
    py = -100;
    onSize: (() => void) | null = null;
    constructor(cls: string, src: string = FRAME) {
      this.wrap = mk("div", cls);
      this.frame = document.createElement("iframe");
      this.frame.setAttribute("sandbox", "allow-same-origin");
      this.frame.setAttribute("tabindex", "-1");
      this.frame.setAttribute("aria-hidden", "true");
      this.frame.setAttribute("referrerpolicy", "no-referrer");
      this.frame.src = src;
      this.cur = mk("div", "lw-cur");
      this.wrap.appendChild(this.frame);
      this.wrap.appendChild(this.cur);
      this.mirror = new Mirror(this.frame);
    }
    size(w: number, h: number): void {
      if (w > 0 && h > 0 && (w !== this.w || h !== this.h)) {
        this.w = w;
        this.h = h;
        this.frame.style.width = w + "px";
        this.frame.style.height = h + "px";
        if (this.onSize) this.onSize();
      }
    }
    fit(width: number): void {
      this.scale = width / this.w;
      this.frame.style.width = this.w + "px";
      this.frame.style.height = this.h + "px";
      this.frame.style.transform = "scale(" + this.scale + ")";
      this.wrap.style.width = width + "px";
      this.wrap.style.height = Math.round(this.h * this.scale) + "px";
      this.pointer(this.px, this.py);
    }
    pointer(x: number, y: number): void {
      this.px = x;
      this.py = y;
      this.cur.style.transform = "translate(" + Math.round(x * this.scale) + "px," + Math.round(y * this.scale) + "px)";
    }
    ring(x: number, y: number, rage: boolean): void {
      const r = mk("div", "lw-ring" + (rage ? " rage" : ""));
      r.style.left = Math.round(x * this.scale) + "px";
      r.style.top = Math.round(y * this.scale) + "px";
      this.wrap.appendChild(r);
      setTimeout(() => r.remove(), 700);
    }
    /** One event; `quick` while catching up (no rings). Returns what the feed can say about it, or null. */
    apply(e: any[], quick: boolean): string | null {
      switch (e[0]) {
        case "S": {
          // a fresh copy of the same page (the recorder's COPY_AFTER, node ids unchanged): playing forward, the screen
          // already is that page, so it is not rebuilt (no flash); seeking and joining start from it. Never "Opened".
          const again = !!(e[2] && e[2].again);
          if (again && !quick && this.mirror.nodes.size) return null;
          this.size(e[2] && e[2].w, e[2] && e[2].h);
          this.mirror.snapshot(e[2], e[3] || [], e[4] || [0, 0]);
          return again ? null : "Opened " + ((e[2] && e[2].route) || "a page");
        }
        case "M":
          this.mirror.mutate(e[2] || []);
          return null;
        case "P":
          this.pointer(e[2], e[3]);
          return null;
        case "C": {
          this.pointer(e[2], e[3]);
          if (!quick) this.ring(e[2], e[3], false);
          const l = e[4] ? this.mirror.label(e[4]) : "";
          return l ? "Clicked “" + l + "”" : "Clicked";
        }
        case "W":
          this.mirror.scroll(e[2], e[3], e[4]);
          return null;
        case "V":
          this.size(e[2], e[3]);
          return "Resized the window";
        case "I":
          this.mirror.input(e[2], e[3]);
          return typeof e[3] === "string" ? "Typed" : null;
        case "Ri":
          this.mirror.rule(e[2], e[3], this.mirror.txt(e[4]));
          return null;
        case "Rd":
          this.mirror.rule(e[2], e[3], null);
          return null;
        case "U":
          return "Went to " + e[2];
        case "F":
          if (!quick && e[2] === "rage") this.ring(this.px, this.py, true);
          return flagText(e);
        case "G":
          return fixText(e);
        case "H":
          return e[2] ? "Switched to another tab" : "Came back";
        case "X":
          return "Left the page";
      }
      return null;
    }
  }

  // ------------------------------------------------------------------ clips (src/share-clip.ts): one or two, side by side
  /** Plays clips together, over and over, each with what happens in it underneath. The Share panel's preview and the
   *  public page (/s/<id>) are this same code, so one shows what the other will. */
  class ClipShow {
    box: any;
    parts: { clip: any; says: any[]; screen: Screen; fig: any; dev: any; cap: any; i: number; said: number }[] = [];
    t = 0;
    ms = 0;
    playing = true;
    gone = false;
    last = 0;
    room: () => number;
    tick: ((t: number, ms: number) => void) | null = null;
    /** Called each time it has played to its end. */
    ended: (() => void) | null = null;
    fitted: () => void;
    constructor(box: any, list: { label: string; clip: any; says: any[] }[], room: () => number) {
      this.box = box;
      this.room = room;
      box.textContent = "";
      for (const x of list) {
        const fig = mk("figure", "cs-part");
        if (x.label) fig.appendChild(mk("figcaption", "cs-label", x.label));
        const holder = mk("div", "lw-tile");
        holder.setAttribute("data-device", x.clip.dev || "desktop");
        holder.style.position = "relative";
        holder.style.cursor = "default";
        const dev = mk("div", "lw-dev");
        const scr = mk("div", "lw-scr");
        const screen = new Screen("lw-screen", x.clip.images ? FRAME : FRAME + "?images=0");
        screen.size(x.clip.w, x.clip.h);
        scr.appendChild(screen.wrap);
        dev.appendChild(scr);
        holder.appendChild(dev);
        fig.appendChild(holder);
        const cap = mk("p", "cs-cap");
        fig.appendChild(cap);
        box.appendChild(fig);
        screen.mirror.learn(x.clip.ev);
        this.parts.push({ clip: x.clip, says: x.says || [], screen, fig, dev, cap, i: 0, said: -1 });
        this.ms = Math.max(this.ms, x.clip.ms || 0);
        screen.onSize = () => this.fit();
      }
      this.fitted = () => this.fit();
      window.addEventListener("resize", this.fitted);
      this.fit();
      this.restart();
      requestAnimationFrame((n) => {
        this.last = n;
        this.frame(n);
      });
    }
    fit(): void {
      const n = this.parts.length;
      const W = this.box.clientWidth;
      const H = this.room();
      // what a clip takes besides its screen: its label, frame and caption
      const over = Math.max(...this.parts.map((x) => x.fig.offsetHeight - x.screen.wrap.offsetHeight));
      const most = (w: number, h: number): number => Math.min(...this.parts.map((x) => Math.min((w - 16) / x.screen.w, (h - over) / x.screen.h, 1)));
      // next to each other or one above the other: whichever shows them larger
      const beside = n > 1 ? most((W - 24) / 2, H) : 0;
      const above = most(W, (H - 24 * (n - 1)) / n);
      this.box.classList.toggle("cs-side", beside >= above);
      const k = Math.max(beside, above);
      for (const x of this.parts) x.screen.fit(Math.max(80, x.screen.w * k));
    }
    restart(): void {
      this.t = 0;
      for (const x of this.parts) {
        x.i = 0;
        x.said = -1;
        x.cap.textContent = "";
        x.dev.classList.remove("cs-problem", "cs-fix");
      }
      this.run(true);
    }
    run(first: boolean): void {
      for (const x of this.parts) {
        const ev = x.clip.ev;
        while (x.i < ev.length && ev[x.i][1] <= this.t) {
          const e = ev[x.i++];
          x.screen.apply(e, first);
        }
        let k = -1;
        for (let i = 0; i < x.says.length; i++) if (x.says[i].t <= this.t) k = i;
        if (k !== x.said) {
          x.said = k;
          const y = x.says[k];
          x.cap.textContent = y ? y.s : "";
          x.dev.classList.remove("cs-problem", "cs-fix");
          if (y) x.dev.classList.add(y.k === "fix" ? "cs-fix" : "cs-problem");
        }
      }
      if (this.tick) this.tick(this.t, this.ms);
    }
    frame(n: number): void {
      if (this.gone) return;
      const dt = Math.min(250, n - this.last);
      this.last = n;
      if (this.playing) {
        this.t += dt;
        // its last picture stays a moment before it starts again
        if (this.t > this.ms + 1600) {
          if (this.ended) this.ended();
          this.restart();
        } else this.run(false);
      }
      requestAnimationFrame((x) => this.frame(x));
    }
    close(): void {
      this.gone = true;
      window.removeEventListener("resize", this.fitted);
      this.box.textContent = "";
    }
  }
  // the public page of a clip needs no more of this
  if (P.share) {
    (window as any).__gcWatch = { P, mk, ClipShow };
    return;
  }

  // ------------------------------------------------------------------ data
  const getJSON = (u: string): Promise<any> => fetch(u, { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  /** Every chunk of one recording from `from`, in order. */
  /**
   * Chunks asked for in one read, and reads at once. A Worker opens at most six storage connections at a time, so
   * small reads side by side (each its own Worker) beat one large read: 10 chunks a read, six reads at once.
   */
  const PAGE = 10;
  const AT_ONCE = 6;
  /** Live Watch joining a long visit reads its last this many chunks first, then looks back BACK at a time (catchUp). */
  const TAIL = 30;
  const BACK = 60;
  /** Chunks from a to b (b excluded; Infinity: to the end), following the collector's `next`. */
  async function loadRange(rec: string, a: number, b: number): Promise<{ s: number; ev: any[][] }[]> {
    const out: { s: number; ev: any[][] }[] = [];
    let next: number | null = a;
    for (let i = 0; next !== null && next < b && i < 60; i++) {
      // the last range is open (the recording's row counts chunks a few behind): its first read takes two pages, so
      // the chunks past the count come in the same request instead of one more round after it (genclass.dev, 2026-12-03)
      const n = b === Infinity && i === 0 ? PAGE * 2 : PAGE;
      const j: any = await getJSON(API + "/" + rec + "?from=" + next + "&n=" + n);
      if (!j) break;
      for (const c of j.chunks || []) if (c.s < b) out.push(c);
      next = j.next;
    }
    return out;
  }
  /**
   * A recording's chunks from `from`. With its count known (the recording's row, or a live chunk's number), the pages
   * are asked for AT_ONCE at a time instead of one after another; `onPage` gets them in order as they come, so the
   * player starts on the first page and Live Watch shows a screen without waiting for the rest.
   */
  async function loadChunks(rec: string, from: number, total = 0, onPage?: (c: { s: number; ev: any[][] }[]) => void, end = Infinity): Promise<{ s: number; ev: any[][] }[]> {
    const ranges: [number, number][] = [];
    for (let a = from; a < total; a += PAGE) ranges.push([a, a + PAGE]);
    // the last one open (chunks may have come since the count), or up to `end`
    if (ranges.length) ranges[ranges.length - 1]![1] = end;
    else ranges.push([from, end]);
    const done: ({ s: number; ev: any[][] }[] | undefined)[] = new Array(ranges.length);
    let given = 0;
    let k = 0;
    const flush = (): void => {
      while (given < ranges.length && done[given]) {
        const c = done[given++]!;
        if (onPage && c.length) {
          try {
            onPage(c);
          } catch (e) {
            /* the caller's */
          }
        }
      }
    };
    const worker = async (): Promise<void> => {
      while (k < ranges.length) {
        const i = k++;
        done[i] = await loadRange(rec, ranges[i]![0], ranges[i]![1]);
        flush();
      }
    };
    await Promise.all(Array.from({ length: Math.min(AT_ONCE, ranges.length) }, worker));
    const out: { s: number; ev: any[][] }[] = [];
    for (const c of done) if (c) for (const x of c) out.push(x);
    return out.sort((a, b) => a.s - b.s);
  }

  // ------------------------------------------------------------------ sample screens (the sample dashboard, Free's lock)
  // A made-up store, built as node records, and visitors that wander, scroll and click. Always labelled "Sample".
  function sampleSession(seed: number, mobile: boolean): { meta: any; recs: any[][]; script: (t: number) => any[][]; route: string; place: string } {
    let id = 1;
    const recs: any[][] = [];
    const el = (pid: number, tag: string, attrs: any = {}): number => {
      const v = id++;
      recs.push([v, pid, 1, tag, attrs]);
      return v;
    };
    const tx = (pid: number, text: string): number => {
      const v = id++;
      recs.push([v, pid, 3, text]);
      return v;
    };
    const w = mobile ? 390 : 1280;
    const h = mobile ? 844 : 800;
    const css = "*{box-sizing:border-box;margin:0}body{font:15px/1.45 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#15171F;background:#F6F4EF}header{display:flex;align-items:center;justify-content:space-between;padding:18px 28px;background:#fff;border-bottom:1px solid #E6E2D9}header b{font-size:18px;letter-spacing:-.01em}nav{display:flex;gap:22px;color:#4A4E5C}.cart{padding:8px 14px;background:#15171F;color:#fff;border-radius:999px;font-weight:600}.hero{margin:22px 28px;padding:34px;background:#0F3D2E;color:#fff;border-radius:14px}.hero h1{font-size:34px;line-height:1.1;margin-bottom:10px}.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;margin:0 28px 28px}.card{background:#fff;border:1px solid #E6E2D9;border-radius:12px;padding:14px}.img{height:120px;border-radius:8px;margin-bottom:12px}.price{font-weight:700;margin:6px 0 10px}.add{display:block;width:100%;padding:10px;border:0;border-radius:8px;background:#0A6A49;color:#fff;font-weight:600}.toast{position:fixed;right:24px;bottom:24px;padding:12px 16px;background:#15171F;color:#fff;border-radius:10px}@media (max-width:600px){nav{display:none}.grid{grid-template-columns:1fr 1fr;gap:12px;margin:0 14px 14px}.hero{margin:14px;padding:22px}.hero h1{font-size:26px}header{padding:14px}}";
    const html = el(0, "html", { lang: "en" });
    const head = el(html, "head");
    const style = el(head, "style");
    tx(style, css);
    const body = el(html, "body");
    const header = el(body, "header");
    const logo = el(header, "b");
    tx(logo, "Sample Store");
    const nav = el(header, "nav");
    for (const n of ["Tires", "Wheels", "Winter", "Sale"]) tx(el(nav, "span"), n);
    const cart = el(header, "span", { class: "cart" });
    const cartText = tx(cart, "Cart 0");
    const hero = el(body, "section", { class: "hero" });
    tx(el(hero, "h1"), ["Ready for the first snow", "Winter tires, fitted", "Free shipping this week"][seed % 3]!);
    tx(el(hero, "p"), "Sample screens. Your visitors appear here once recording is on.");
    const grid = el(body, "div", { class: "grid" });
    const items = [["Winter tire 205/55R16", "$129", "#2F4858"], ["All-season tire", "$99", "#86BBD8"], ["Steel wheel 16 in", "$74", "#33658A"], ["Ice scraper", "$12", "#F6AE2D"], ["Snow brush", "$18", "#F26419"], ["Wiper blades", "$24", "#55DDE0"]];
    const buttons: number[] = [];
    for (let i = 0; i < 6; i++) {
      const it = items[(i + seed) % 6]!;
      const c = el(grid, "div", { class: "card" });
      el(c, "div", { class: "img", style: "background:" + it[2] });
      tx(el(c, "div"), it[0]!);
      tx(el(c, "div", { class: "price" }), it[1]!);
      const b = el(c, "button", { class: "add" });
      tx(b, "Add to cart");
      buttons.push(b);
    }
    const route = ["/", "/winter", "/products/:id", "/sale"][seed % 4]!;
    const meta = { w, h, url: "https://store.example/", route, dev: mobile ? "mobile" : "desktop", load: 1 };
    // a visitor: drift toward a button, sometimes click it, scroll now and then; one in five rage-clicks
    let x = w / 2;
    let y = h / 3;
    let tx0 = x;
    let ty0 = y;
    let n = 0;
    let scroll = 0;
    const rnd = (k: number): number => {
      const s = Math.sin(seed * 999 + k * 77.7) * 10000;
      return s - Math.floor(s);
    };
    let step = 0;
    let toastId = 0;
    const script = (t: number): any[][] => {
      const out: any[][] = [];
      step++;
      if (step % 40 === 1) {
        tx0 = 40 + rnd(step) * (w - 80);
        ty0 = 120 + rnd(step + 1) * (h - 200);
      }
      x += (tx0 - x) * 0.12;
      y += (ty0 - y) * 0.12;
      out.push(["P", t, Math.round(x), Math.round(y)]);
      if (step % 40 === 30 && rnd(step + 5) > 0.35) {
        out.push(["C", t, Math.round(x), Math.round(y), buttons[Math.floor(rnd(step + 3) * 6)]]);
        n++;
        out.push(["M", t, [["t", cartText, "Cart " + n]]]);
        if (toastId) out.push(["M", t, [["-", toastId]]]);
        toastId = 10000 + step;
        out.push(["M", t, [["+", body, 0, [[toastId, body, 1, "div", { class: "toast" }], [toastId + 1, toastId, 3, "Added to cart"]]]]]);
        if (seed % 5 === 2 && n === 2) {
          out.push(["C", t + 120, Math.round(x), Math.round(y), buttons[0]], ["C", t + 240, Math.round(x), Math.round(y), buttons[0]], ["F", t + 250, "rage"]);
        }
      }
      if (step % 90 === 60) {
        scroll = scroll ? 0 : Math.round(120 + rnd(step) * 260);
        out.push(["W", t, 0, 0, scroll]);
      }
      return out;
    };
    return { meta, recs, script, route, place: ["Toronto, CA", "Seattle, US", "Vancouver, CA", "Austin, US", "Chicago, US", "Calgary, CA"][seed % 6]! };
  }

  // ------------------------------------------------------------------ Live Watch
  // Every screen in rows of one height that always fit the area, like a gallery (the owner, 2026-11-30: the canvas
  // to drag and zoom was confusing). The height is the largest at which every row fits; it is worked out again when a
  // visitor comes or goes, a page changes a screen's size, the window, full screen or the filter changes. Below MIN_H
  // the rows scroll instead. Following one visitor shows that screen alone, as large as fits beside the panel: Esc
  // goes back to everyone and the arrow keys go to the previous or next visitor, wherever the focus is on the page.
  const GAP = 18;
  const PAD = 20;
  const MIN_H = 64;
  const MAX_H = 760;
  const SIDE_W = 300;
  /** Below this screen height the address bar is left out. */
  const SMALL_H = 150;
  interface Tile {
    rec: string;
    el: any;
    screen: Screen;
    /** arrival order: the place in the rows */
    order: number;
    dev: string;
    place: string;
    route: string;
    seq: number;
    last: number;
    hotUntil: number;
    flag: string;
    since: number;
    clicks: number;
    pages: number;
    feed: { t: number; s: string; bad?: boolean }[];
    state: string;
    width: number;
    sample?: (t: number) => any[][];
    /** reading the earlier chunks from the store; live chunks wait in `pending` until it is done */
    catching?: Promise<void>;
    pending?: any[];
    /** a live chunk's events still waiting for their moment, in order (see play) */
    queue?: { e: any[]; h: any }[];
  }
  const void_ = $("lw-void");
  const world = $("lw-world");
  const end = $("lw-end");
  const side = $("lw-side");
  const tiles = new Map<string, Tile>();
  let arrivals = 0;
  let follow: Tile | null = null;
  let troubleOnly = false;
  let liveOn = false;
  let sock: WebSocket | null = null;
  let started = false;
  let sampleMode = false;
  let locked = false;
  /** The rows need working out again (on the next frame). */
  let dirty = true;
  /** A screen is pressed: the rows stay where they are until the pointer comes up. */
  let pressed = false;

  const W = (): number => world.clientWidth || void_.clientWidth || 0;
  const H = (): number => void_.clientHeight || 0;
  /** The dashboard's scale for lengths (it draws every CSS length 1.1 times on a large screen): the panel's width. */
  const zoom = (): number => (side.offsetWidth ? side.offsetWidth / SIDE_W : 1);
  /** A frame's real size once one is drawn, by kind (phone or not) and with or without the address bar. */
  const framesSeen: Record<string, { w: number; h: number }> = {};
  /** The frame around a screen: padding and border, the address bar (not on small screens), the caption. */
  function chrome(t: Tile, h: number): { w: number; h: number } {
    const phone = t.dev === "mobile";
    const seen = framesSeen[(phone ? "m" : "d") + (h < SMALL_H ? "s" : "")];
    if (seen) return seen;
    const z = zoom();
    return { w: Math.ceil(((phone ? 14 : 12) + 2) * z), h: Math.ceil(((phone ? 18 : 12) + 2 + (h < SMALL_H ? 0 : 26) + 26) * z) };
  }
  /** Measures a drawn frame (fonts and the dashboard's scale differ from the estimate); the rows are worked out again. */
  function learnFrame(t: Tile, h: number): void {
    const key = (t.dev === "mobile" ? "m" : "d") + (h < SMALL_H ? "s" : "");
    if (framesSeen[key] || !t.el.offsetHeight) return;
    try {
      const cs = getComputedStyle(t.el.querySelector(".lw-dev"));
      const w = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
      const fh = t.el.offsetHeight - (parseFloat(t.screen.wrap.style.height) || 0);
      if (w > 0 && fh > 0) {
        framesSeen[key] = { w: Math.ceil(w) + 1, h: Math.ceil(fh) };
        dirty = true;
      }
    } catch (e) {
      /* the estimate stays */
    }
  }
  const aspect = (t: Tile): number => Math.max(0.3, Math.min(3, t.screen.w / (t.screen.h || 1)));
  /** The screens the rows show, in the order they arrived (Problems: the ones with a problem now, and the one followed). */
  function shown(): Tile[] {
    const now = Date.now();
    return [...tiles.values()].filter((t) => !troubleOnly || t.hotUntil > now || t === follow).sort((a, b) => a.order - b.order);
  }
  /** The visitors the arrows go through: the ones shown, not one who has left (unless followed). */
  const visitors = (): Tile[] => shown().filter((t) => t.state !== "left" || t === follow);
  /**
   * The same number of rows as the greedy fill, as even as the order allows (not 5, 4 and 1): the split in order whose
   * widest row is the narrowest (a small table: n rows, at most a few hundred screens).
   */
  function balance(list: Tile[], h: number, avail: number, n: number): Tile[][] | null {
    const N = list.length;
    if (n < 2 || N <= n) return null;
    const pre = [0];
    for (const t of list) pre.push(pre[pre.length - 1]! + Math.round(h * aspect(t)) + chrome(t, h).w);
    const width = (a: number, b: number): number => pre[b]! - pre[a]! + GAP * (b - a - 1);
    const best: number[][] = [];
    const cut: number[][] = [];
    for (let k = 0; k <= n; k++) {
      best.push(new Array(N + 1).fill(Infinity));
      cut.push(new Array(N + 1).fill(0));
    }
    best[0]![0] = 0;
    for (let k = 1; k <= n; k++)
      for (let b = k; b <= N; b++)
        for (let a = k - 1; a < b; a++) {
          const v = Math.max(best[k - 1]![a]!, width(a, b));
          if (v < best[k]![b]!) {
            best[k]![b] = v;
            cut[k]![b] = a;
          }
        }
    if (!(best[n]![N]! <= avail)) return null;
    const rows: Tile[][] = [];
    for (let k = n, b = N; k > 0; k--) {
      const a = cut[k]![b]!;
      rows.unshift(list.slice(a, b));
      b = a;
    }
    return rows;
  }
  /** Rows at screen height h within a width: greedy, left to right. */
  function rowsAt(list: Tile[], h: number, avail: number): { rows: Tile[][]; height: number; fits: boolean } {
    const rows: Tile[][] = [];
    let row: Tile[] = [];
    let x = 0;
    let fits = true;
    for (const t of list) {
      const tw = Math.round(h * aspect(t)) + chrome(t, h).w;
      if (tw > avail) fits = false;
      if (row.length && x + GAP + tw > avail) {
        rows.push(row);
        row = [];
        x = 0;
      }
      x += (row.length ? GAP : 0) + tw;
      row.push(t);
    }
    if (row.length) rows.push(row);
    let height = Math.max(0, rows.length - 1) * GAP;
    for (const r of rows) height += h + Math.max(...r.map((t) => chrome(t, h).h));
    return { rows, height, fits };
  }
  /** A screen at height h: its page scaled to it, the frame around it; its whole width. */
  function size(t: Tile, h: number): number {
    const c = chrome(t, h);
    const w = Math.max(24, Math.round(h * aspect(t)));
    t.width = w;
    t.screen.fit(w);
    t.el.classList.toggle("small", h < SMALL_H);
    t.el.classList.toggle("narrow", w + c.w < 170);
    t.el.style.width = w + c.w + "px";
    return w + c.w;
  }
  function layout(): void {
    dirty = false;
    const w = W(), hh = H();
    // hidden (another view): laid out when it shows again
    if (w < 40 || hh < 40) {
      dirty = true;
      return;
    }
    const list = shown();
    for (const t of tiles.values()) t.el.classList.toggle("hide", list.indexOf(t) < 0);
    void_.classList.toggle("calm", troubleOnly && !list.length && tiles.size > 0);
    if (follow) {
      layoutSolo(follow, w, hh);
      return;
    }
    const availW = w - PAD * 2, availH = hh - PAD * 2;
    let lo = MIN_H, hi = MAX_H, best = MIN_H;
    const top = rowsAt(list, hi, availW);
    if (top.fits && top.height <= availH) best = hi;
    else
      for (let i = 0; i < 16 && hi - lo > 1; i++) {
        const mid = (lo + hi) / 2;
        const r = rowsAt(list, mid, availW);
        if (r.fits && r.height <= availH) {
          best = mid;
          lo = mid;
        } else hi = mid;
      }
    const h = Math.floor(best);
    const greedy = rowsAt(list, h, availW);
    const rows = balance(list, h, availW, greedy.rows.length) || greedy.rows;
    const height = greedy.height;
    let y = PAD + Math.max(0, (availH - height) / 2);
    for (const r of rows) {
      const widths = r.map((t) => size(t, h));
      for (const t of r) learnFrame(t, h);
      const rowW = widths.reduce((a, b) => a + b, 0) + GAP * (r.length - 1);
      let x = PAD + Math.max(0, (availW - rowW) / 2);
      r.forEach((t, i) => {
        t.el.style.left = Math.round(x) + "px";
        t.el.style.top = Math.round(y) + "px";
        x += widths[i]! + GAP;
      });
      y += h + Math.max(...r.map((t) => chrome(t, h).h)) + GAP;
    }
    // the rows' end, so a list taller than the area scrolls to its last row and a margin
    end.style.top = Math.round(y - GAP + PAD) + "px";
    onScreen();
  }
  /** The visitor followed: alone, as large as fits beside the panel (never more than a quarter over its own size). */
  function layoutSolo(t: Tile, w: number, hh: number): void {
    const panel = w >= 720 ? side.offsetWidth || SIDE_W : 0;
    // below the Everyone button
    const back = $("lw-all");
    const top = Math.max(PAD, back.offsetHeight ? back.offsetTop + back.offsetHeight + 10 : PAD + 44);
    const availW = w - panel - PAD * 2, availH = hh - top - PAD;
    let h = Math.min(availH - chrome(t, MAX_H).h, (availW - chrome(t, MAX_H).w) / aspect(t), t.screen.h * 1.25);
    h = Math.floor(Math.max(MIN_H, h));
    const tw = size(t, h);
    learnFrame(t, h);
    t.el.style.left = Math.round(PAD + Math.max(0, (availW - tw) / 2)) + "px";
    t.el.style.top = Math.round(top + Math.max(0, (availH - h - chrome(t, h).h) / 2)) + "px";
    end.style.top = "0px";
    world.scrollTop = 0;
    t.el.classList.remove("off");
  }
  /** Screens scrolled out of sight stop drawing their page. */
  function onScreen(): void {
    const top = world.scrollTop, bottom = top + H();
    for (const t of tiles.values()) {
      const y = parseFloat(t.el.style.top) || 0;
      const h = t.el.offsetHeight || 200;
      t.el.classList.toggle("off", y + h < top - 80 || y > bottom + 80);
    }
  }
  /** The next layout without sliding (entering or leaving the followed view). */
  function snapNext(): void {
    void_.classList.add("snap");
    setTimeout(() => void_.classList.remove("snap"), 60);
  }
  function makeTile(rec: string, dev: string, place: string, route: string): Tile {
    const el = mk("div", "lw-tile new nosnap");
    // never data-dev: src/mode.ts hides [data-dev] in Vibe Coder, and with it went every screen (2026-12-23)
    el.setAttribute("data-device", dev);
    el.setAttribute("role", "listitem");
    el.setAttribute("tabindex", "0");
    const devEl = mk("div", "lw-dev");
    const bar = mk("div", "lw-bar");
    const url = mk("div", "lw-url", route);
    bar.appendChild(url);
    const scr = mk("div", "lw-scr");
    const screen = new Screen("lw-screen");
    scr.appendChild(screen.wrap);
    const far = mk("div", "lw-far", route);
    scr.appendChild(far);
    devEl.appendChild(bar);
    devEl.appendChild(scr);
    const cap = mk("div", "lw-cap");
    cap.appendChild(mk("span", "st"));
    const kind = dev === "mobile" ? "Phone" : dev === "tablet" ? "Tablet" : "Desktop";
    const who = kind + (place ? " \u00b7 " + place : "");
    const whoEl = mk("span", "who", kind);
    if (place) whoEl.appendChild(mk("span", "pl", " \u00b7 " + place));
    cap.appendChild(whoEl);
    el.setAttribute("aria-label", who + ". Follow this visitor");
    const chip = mk("span", "flag", "");
    cap.appendChild(chip);
    cap.appendChild(mk("span", "sp"));
    const dur = mk("span", "dur", "0:00");
    cap.appendChild(dur);
    el.appendChild(devEl);
    el.appendChild(cap);
    world.appendChild(el);
    // until its first copy says its size, a screen of its kind
    if (dev === "mobile") screen.size(390, 844);
    else if (dev === "tablet") screen.size(820, 1180);
    else screen.size(1440, 900);
    const t: Tile = { rec, el, screen, order: arrivals++, dev, place, route, seq: -1, last: Date.now(), hotUntil: 0, flag: "", since: Date.now(), clicks: 0, pages: 1, feed: [], state: "on", width: 0 };
    screen.onSize = () => (dirty = true);
    (el as any)._t = t;
    (el as any)._url = url;
    (el as any)._far = far;
    (el as any)._dur = dur;
    (el as any)._chip = chip;
    tiles.set(rec, t);
    // placed before it fades in, so it does not slide in from a corner (not while a screen is pressed: then on release)
    if (pressed) dirty = true;
    else layout();
    setTimeout(() => el.classList.remove("new"), 40);
    return t;
  }
  function dropTile(t: Tile): void {
    t.el.classList.add("gone");
    tiles.delete(t.rec);
    if (follow === t) unfollow();
    else if (follow) renderSide();
    setTimeout(() => t.el.remove(), 700);
    dirty = true;
    count();
  }
  function feed(t: Tile, s: string | null, bad?: boolean): void {
    if (!s) return;
    const at = Date.now() - t.since;
    const lastF = t.feed[t.feed.length - 1];
    if (lastF && lastF.s === s && s === "Typed") return;
    t.feed.push({ t: at, s, bad });
    if (t.feed.length > 60) t.feed.shift();
    if (follow === t) renderSide();
  }
  function applyEvent(t: Tile, e: any[], quick: boolean): void {
    const said = t.screen.apply(e, quick);
    // a new page of the same visit: still here
    if (e[0] === "S") {
      // its first copy gives the screen its real size: fit the canvas to it (unless the viewer moved it)
      const first = t.el.classList.contains("nosnap");
      const back = t.state === "left";
      t.el.classList.remove("nosnap");
      t.state = "on";
      t.last = Date.now();
      if (first) dirty = true;
      // the next page of a visit that had just left: counted again at once
      if (back) count();
    }
    if (e[0] === "S" && e[2]) {
      if (e[2].route) setRoute(t, e[2].route);
      if (e[2].load) t.pages = Math.max(t.pages, e[2].load);
    }
    if (e[0] === "U") setRoute(t, e[2]);
    if (e[0] === "C") t.clicks++;
    if (e[0] === "F") {
      t.hotUntil = Date.now() + 20000;
      t.flag = flagText(e);
      (t.el as any)._chip.textContent = "\u00b7 " + t.flag;
    }
    if (e[0] === "H") t.state = e[2] ? "away" : "on";
    if (e[0] === "X") {
      t.state = "left";
      // the count and "n of N" say it at once
      count();
      if (follow) renderSide();
    }
    if (e[0] !== "P" && e[0] !== "M" && e[0] !== "W" && e[0] !== "Ri" && e[0] !== "Rd") t.last = Date.now();
    if (e[0] === "P" && t.state === "idle") t.state = "on";
    if (e[0] === "P") t.last = Math.max(t.last, Date.now() - 15000);
    if (!quick) feed(t, said, e[0] === "F");
  }
  function setRoute(t: Tile, r: string): void {
    t.route = r;
    (t.el as any)._url.textContent = r;
    (t.el as any)._far.textContent = r;
    if (follow === t) renderSide();
  }
  /**
   * A chunk's events at the pace they happened (live), or all at once (catching up). A screen's events always land in
   * order: what an earlier chunk still has waiting plays at once before the next chunk starts. A page's leave (X) went
   * out at the end of its chunk, the next page's copy came about 150 ms later in the next one and played first, and
   * the leave landing after it marked a visitor still browsing as gone: the count said 17 of 30, and quiet screens
   * were dropped and added again, so the rows moved under the pointer (30 visitors on genclass.dev, 2026-12-04).
   */
  function play(t: Tile, ev: any[][], quick: boolean): void {
    drain(t);
    if (quick || !ev.length) {
      for (const e of ev) applyEvent(t, e, true);
      return;
    }
    const t0 = ev[0]![1];
    const q = (t.queue = t.queue || []);
    for (const e of ev) {
      const d = Math.min(1500, Math.max(0, e[1] - t0));
      if (d < 8 && !q.length) {
        applyEvent(t, e, false);
        continue;
      }
      const item: { e: any[]; h: any } = { e, h: null };
      item.h = setTimeout(() => {
        // this one and any before it still waiting, in order
        const i = q.indexOf(item);
        if (i < 0) return;
        const due = q.splice(0, i + 1);
        for (const x of due) if (x !== item) clearTimeout(x.h);
        if (tiles.has(t.rec)) for (const x of due) applyEvent(t, x.e, false);
      }, d);
      q.push(item);
    }
  }
  /** A screen's waiting events, played at once in order (a later chunk is about to play). */
  function drain(t: Tile): void {
    const q = t.queue;
    if (!q || !q.length) return;
    const due = q.splice(0, q.length);
    for (const x of due) clearTimeout(x.h);
    if (tiles.has(t.rec)) for (const x of due) applyEvent(t, x.e, false);
  }
  /**
   * A screen's past from the store: from the last copy of the page on, what is on the screen now. Live chunks that
   * arrive meanwhile wait and play after it, in order (a live chunk played first would move the screen past the copy
   * and leave it blank: seen on genclass.dev, 2026-11-30). A screen with no copy yet reads from the first chunk.
   */
  function catchUp(rec: string, meta: any, upTo = 0): Promise<void> {
    const t = tiles.get(rec) || makeTile(rec, (meta && meta.device) || "desktop", placeOf(meta), (meta && meta.entry) || "/");
    if (t.catching) return t.catching;
    t.pending = t.pending || [];
    t.catching = (async () => {
      const fresh = t.el.classList.contains("nosnap");
      const total = Math.max(upTo, (meta && meta.chunks) || 0);
      let clicks = 0;
      const learn = (cs: { s: number; ev: any[][] }[]): void => {
        t.screen.mirror.learn(cs.flatMap((c) => c.ev));
        for (const c of cs) for (const e of c.ev) if (e[0] === "C") clicks++;
      };
      // chunks in order onto the screen: from the last copy of the page among them (or all of them, after an earlier
      // copy); the screen shows as soon as one copy has come and plays forward as later chunks do
      const show = (cs: { s: number; ev: any[][] }[]): void => {
        const list = cs.filter((c) => c.s > t.seq);
        if (!list.length) return;
        learn(list);
        let from = -1;
        for (let i = list.length - 1; i >= 0 && from < 0; i--) if (list[i]!.ev.some((e) => e[0] === "S")) from = i;
        if (from < 0 && t.el.classList.contains("nosnap")) return;
        if (from < 0) from = 0;
        for (let i = from; i < list.length; i++) {
          const c = list[i]!;
          let start = 0;
          if (i === from) for (let k = c.ev.length - 1; k >= 0; k--) if (c.ev[k]![0] === "S") { start = k; break; }
          play(t, c.ev.slice(start), true);
          t.seq = Math.max(t.seq, c.s);
        }
      };
      if (fresh && total > PAGE + TAIL) {
        // a long visit: its first page (where stylesheets are first sent) and its last TAIL chunks, side by side
        const [head, tail] = await Promise.all([loadRange(rec, 0, PAGE), loadChunks(rec, total - TAIL, total)]);
        if (tail.some((c) => c.ev.some((e) => e[0] === "S"))) {
          // a copy of the page in the tail: that is the screen now, and the middle is never read
          learn(head);
          show(tail);
        } else {
          // no copy in the tail: the visit's start on the screen now, then back from the tail BACK chunks at a time
          // for the latest copy (the recorder makes a fresh one every few minutes); from there forward, or from the
          // start when it is the only one (an older runtime on one long page)
          show(head);
          const back: { s: number; ev: any[][] }[][] = [];
          for (let b = total - TAIL; b > PAGE; b -= BACK) {
            const a = Math.max(PAGE, b - BACK);
            const cs = await loadChunks(rec, a, b, undefined, b);
            back.unshift(cs);
            if (cs.some((c) => c.ev.some((e) => e[0] === "S"))) break;
          }
          show(back.flat().concat(tail));
        }
      } else await loadChunks(rec, fresh ? 0 : t.seq + 1, total, show);
      // the visit's clicks: those read, or the row's when the middle was not read
      if (fresh) t.clicks = Math.max(clicks, Number(meta && meta.clicks) || 0);
    })()
      .catch(() => undefined)
      .then(() => {
        t.catching = undefined;
        // what came live meanwhile, in order, after what the store had
        const waiting = (t.pending || []).sort((a: any, b: any) => a.s - b.s);
        t.pending = [];
        for (const m of waiting) if (m.s > t.seq) {
          t.seq = m.s;
          play(t, m.ev, false);
        }
        count();
      });
    return t.catching;
  }
  function onChunk(m: any): void {
    if (!m || m.t !== "chunk" || typeof m.r !== "string") return;
    let t = tiles.get(m.r);
    if (!t) t = makeTile(m.r, m.dev || "desktop", placeOf(m), m.u || "/");
    // reading the store: this one waits its turn
    if (t.catching) {
      (t.pending = t.pending || []).push(m);
      return;
    }
    if (m.s <= t.seq) return;
    const hasCopy = m.ev && m.ev.some((e: any) => e && e[0] === "S");
    // joined late, a gap, or no copy of the page yet: read what came before from the store, then follow
    if (!hasCopy && (t.el.classList.contains("nosnap") || (m.s > t.seq + 1 && t.seq >= 0))) {
      (t.pending = t.pending || []).push(m);
      void catchUp(m.r, null, m.s);
      return;
    }
    t.seq = m.s;
    play(t, m.ev, false);
    count();
  }
  function connect(): void {
    if (sock || sampleMode || locked || typeof WebSocket !== "function") return;
    try {
      sock = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + API + "/live");
    } catch (e) {
      sock = null;
      return;
    }
    let ping: any = null;
    sock.onopen = () => {
      ping = setInterval(() => sock && sock.readyState === 1 && sock.send("ping"), 25000);
    };
    sock.onmessage = (ev) => {
      if (ev.data === "pong") return;
      try {
        onChunk(JSON.parse(String(ev.data)));
      } catch (e) {
        /* ignore */
      }
    };
    sock.onclose = () => {
      clearInterval(ping);
      sock = null;
      if (liveOn) setTimeout(connect, 3000);
    };
  }
  // the rail's count beside Live Watch: how many are on the site now ("3 live"), empty for none
  function liveCount(n: number): void {
    const c = document.getElementById("c-live");
    // the number alone, in the brand colour, so "Live Watch" and its tag still fit the rail
    if (c) {
      c.textContent = n > 0 ? String(n) : "";
      c.title = n > 0 ? n + (n === 1 ? " visitor" : " visitors") + " on the site now" : "";
    }
  }
  async function refreshLive(): Promise<void> {
    if (sampleMode || locked) return;
    const j = await getJSON(API);
    if (!j) return;
    liveCount(j.live ? j.live.length : 0);
    if (!j.plan || !j.plan.live_watch) return lock(j);
    const now = new Set<string>(j.live || []);
    const byRec: Record<string, any> = {};
    for (const r of j.recordings || []) byRec[r.rec] = r;
    for (const rec of now) if (!tiles.has(rec)) void catchUp(rec, byRec[rec]);
    for (const t of [...tiles.values()]) if (!now.has(t.rec) && Date.now() - t.last > 30000) dropTile(t);
    count();
  }
  function count(): void {
    const all = [...tiles.values()].filter((t) => t.state !== "left");
    $("lw-count").textContent = String(all.length);
    $("lw-subt").textContent = sampleMode || locked ? "sample visitors" : all.length === 1 ? "visitor on your site now" : "visitors on your site now";
    $("lw-dot").classList.toggle("off", !all.length);
    const by: Record<string, number> = {};
    for (const t of all) by[t.dev] = (by[t.dev] || 0) + 1;
    const parts: string[] = [];
    for (const [k, label] of [["desktop", "desktop"], ["mobile", "phone"], ["tablet", "tablet"]]) if (by[k!]) parts.push(by[k!] + " " + label);
    $("lw-split").textContent = parts.length ? "\u00b7 " + parts.join(", ") : "";
    void_.classList.toggle("empty", all.length === 0 && !locked);
  }
  // following one visitor
  function focusTile(t: Tile): void {
    if (!tiles.has(t.rec)) return;
    follow = t;
    snapNext();
    void_.classList.add("following");
    for (const x of tiles.values()) x.el.classList.toggle("focus", x === t);
    side.classList.add("on");
    layout();
    renderSide();
  }
  function unfollow(): void {
    const was = follow;
    if (!was) return;
    follow = null;
    snapNext();
    void_.classList.remove("following");
    for (const x of tiles.values()) x.el.classList.remove("focus");
    side.classList.remove("on");
    layout();
    // back where they were: the screen they followed in sight, and the keyboard on it
    if (tiles.has(was.rec)) {
      const y = parseFloat(was.el.style.top) || 0;
      if (y < world.scrollTop || y + was.el.offsetHeight > world.scrollTop + H()) world.scrollTop = Math.max(0, y - PAD);
      try {
        was.el.focus({ preventScroll: true });
      } catch (e) {
        /* ignore */
      }
    }
  }
  /** The previous (-1) or next (1) visitor in the rows, while following. */
  function step(d: number): void {
    const list = visitors();
    if (!follow || list.length < 2) return;
    const i = list.indexOf(follow);
    focusTile(list[(i + d + list.length) % list.length]!);
  }
  function renderSide(): void {
    const t = follow;
    if (!t) return;
    const list = visitors();
    $("lw-pos").textContent = list.length > 1 ? (list.indexOf(t) + 1) + " of " + list.length : "";
    $("lw-prev").classList.toggle("hidden", list.length < 2);
    $("lw-next").classList.toggle("hidden", list.length < 2);
    $("lw-sroute").textContent = t.route;
    const dl = $("lw-sdl");
    dl.textContent = "";
    const rows: [string, string][] = [
      ["Device", (t.dev === "mobile" ? "Phone" : t.dev === "tablet" ? "Tablet" : "Desktop") + " " + t.screen.w + "×" + t.screen.h],
      ["Location", t.place || "-"],
      ["On the site", fmt(Date.now() - t.since)],
      ["Pages", String(t.pages)],
      ["Clicks", String(t.clicks)],
    ];
    for (const [k, v] of rows) {
      const row = mk("div");
      row.appendChild(mk("dt", "", k));
      row.appendChild(mk("dd", "", v));
      dl.appendChild(row);
    }
    const ul = $("lw-feed");
    ul.textContent = "";
    for (const f of t.feed.slice(-25).reverse()) {
      const li = mk("li", f.bad ? "bad" : "");
      li.appendChild(mk("span", "", fmt(f.t)));
      li.appendChild(document.createTextNode(f.s));
      ul.appendChild(li);
    }
    if (!t.feed.length) ul.appendChild(mk("li", "", "Waiting for their next move"));
  }
  // each frame: the screens' states, and the rows when something changed
  function frame(): void {
    requestAnimationFrame(frame);
    if (!started || !liveOn) return;
    const nowMs = Date.now();
    for (const t of tiles.values()) {
      const hot = t.hotUntil > nowMs;
      if (hot !== t.el.classList.contains("hot")) {
        t.el.classList.toggle("hot", hot);
        // Problems shows the screens with a problem now: one more, or one less
        if (troubleOnly) dirty = true;
      }
      const idle = t.state === "on" && nowMs - t.last > 20000;
      t.el.classList.toggle("idle", idle);
      t.el.classList.toggle("away", t.state === "away");
      // left (and no next page within 8 s): goes
      if (t.state === "left" && nowMs - t.last > 8000) dropTile(t);
    }
    if (dirty && !pressed) layout();
  }
  // input
  (function input(): void {
    // the screen under the pointer when it went down: the one a click follows, even if the rows moved before it came
    // up (a new visitor arriving between the press and the release moved the screen and the click was lost)
    let downOn: { t: Tile; at: number } | null = null;
    world.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      const el = (e.target as any).closest ? (e.target as any).closest(".lw-tile") : null;
      downOn = el && el._t ? { t: el._t, at: Date.now() } : null;
      if (downOn) pressed = true;
    });
    // the rows catch up on the next frame
    const release = (): void => {
      pressed = false;
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    world.addEventListener("click", (e: MouseEvent) => {
      const el = (e.target as any).closest ? (e.target as any).closest(".lw-tile") : null;
      let t: Tile | null = el && el._t ? el._t : null;
      if (downOn && Date.now() - downOn.at < 1200 && tiles.has(downOn.t.rec)) t = downOn.t;
      downOn = null;
      if (t && t !== follow) focusTile(t);
    });
    world.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const el = (e.target as any).closest ? (e.target as any).closest(".lw-tile") : null;
      if (!el || !el._t || el._t === follow) return;
      e.preventDefault();
      focusTile(el._t);
    });
    world.addEventListener("scroll", onScreen, { passive: true });
    // Esc and the arrows while following, wherever the focus is (not while typing, nor under the recording player)
    document.addEventListener("keydown", (e: KeyboardEvent) => {
      if (!follow || !liveOn || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (!$("live").getClientRects().length) return;
      const player = document.getElementById("rc-player");
      if (player && player.classList.contains("on")) return;
      const tg = e.target as any;
      if (tg && (tg.isContentEditable || /^(input|textarea|select)$/i.test(tg.tagName || ""))) return;
      if (e.key === "Escape") unfollow();
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") step(1);
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") step(-1);
      else return;
      e.preventDefault();
    });
    $("lw-back").addEventListener("click", unfollow);
    $("lw-all").addEventListener("click", unfollow);
    $("lw-prev").addEventListener("click", () => step(-1));
    $("lw-next").addEventListener("click", () => step(1));
    document.querySelectorAll("[data-lwf]").forEach((b: any) =>
      b.addEventListener("click", () => {
        troubleOnly = b.getAttribute("data-lwf") === "problems";
        document.querySelectorAll("[data-lwf]").forEach((x: any) => x.setAttribute("aria-pressed", String(x === b)));
        if (follow) unfollow();
        dirty = true;
      }),
    );
    $("lw-full").addEventListener("click", () => {
      try {
        if (document.fullscreenElement) void document.exitFullscreen();
        else void $("live").requestFullscreen();
      } catch (e) {
        /* ignore */
      }
    });
    window.addEventListener("resize", () => (dirty = true));
    try {
      new ResizeObserver(() => (dirty = true)).observe(void_);
    } catch (e) {
      /* ignore */
    }
    document.addEventListener("fullscreenchange", () => setTimeout(() => (dirty = true), 60));
  })();

  // samples: the sample dashboard, and behind Free's lock
  let sampleTimer: any = null;
  function startSamples(n: number, tag: string): void {
    sampleMode = true;
    $("lw-sample").textContent = tag;
    $("lw-sample").classList.remove("hidden");
    let made = 0;
    const add = (): void => {
      const mobile = made % 3 === 1;
      const s = sampleSession(made + 1, mobile);
      const rec = "sample" + made;
      const t = makeTile(rec, mobile ? "mobile" : "desktop", s.place, s.route);
      t.sample = s.script;
      applyEvent(t, ["S", 0, s.meta, s.recs, [0, 0]], true);
      made++;
      count();
    };
    for (let i = 0; i < n; i++) add();
    let tick = 0;
    sampleTimer = setInterval(() => {
      // only while Live Watch is the open view
      if (!liveOn) return;
      tick++;
      for (const t of tiles.values()) if (t.sample) for (const e of t.sample(tick * 60)) applyEvent(t, e, false);
      // a visitor leaves and another arrives now and then
      if (!locked && tick % 400 === 0 && tiles.size > 3) {
        const first = [...tiles.values()][0]!;
        applyEvent(first, ["X", tick * 60], false);
      }
      if (!locked && tick % 400 === 200 && tiles.size < 12) add();
    }, 60);
  }
  function lock(j: any): void {
    if (locked) return;
    locked = true;
    const up = (j && j.upgrade) || {};
    const lockEl = mk("div", "lw-lock");
    const card = mk("div", "lw-card");
    card.appendChild(mk("div", "k", (up.plan || "Solo Dev") + " feature"));
    card.appendChild(mk("h2", "", "See every visitor's screen, live"));
    card.appendChild(mk("p", "", "Follow anyone on your site as they browse, and spot where they get stuck."));
    const acts = mk("div", "acts");
    const go = mk("a", "btn", up.trial_days ? "Start " + up.trial_days + "-day free trial" : "See plans");
    go.href = up.url || "/account/billing";
    acts.appendChild(go);
    card.appendChild(acts);
    card.appendChild(mk("p", "fine", "The screens behind this card are samples."));
    lockEl.appendChild(card);
    void_.appendChild(lockEl);
    void_.classList.add("locked");
    if (!sampleMode) startSamples(7, "Sample screens");
  }
  async function startLive(): Promise<void> {
    liveOn = true;
    if (started) {
      if (!sampleMode && !locked) {
        connect();
        void refreshLive();
      }
      dirty = true;
      return;
    }
    started = true;
    requestAnimationFrame(frame);
    const j = await getJSON(API);
    if (j && j.sample) {
      startSamples(9, "Sample visitors");
    } else if (!j || !j.plan || !j.plan.live_watch) lock(j);
    else {
      if (!(j.recordings || []).length && !j.plan.used_here) {
        $("lw-emptyt").textContent = "No visits recorded yet";
        $("lw-emptys").textContent = "Visitors appear here live once people open your site with recording on. Visits from the EU, the EEA, the UK, Switzerland and Quebec are never recorded, yours included.";
        $("lw-setup").classList.remove("hidden");
      }
      await refreshLive();
      connect();
      setInterval(() => liveOn && refreshLive(), 15000);
    }
    count();
    dirty = true;
  }
  function stopLive(): void {
    liveOn = false;
    if (sock) {
      try {
        sock.close();
      } catch (e) {
        /* ignore */
      }
      sock = null;
    }
  }
  setInterval(() => {
    for (const t of tiles.values()) (t.el as any)._dur.textContent = fmt(Date.now() - t.since);
    if (follow) renderSide();
  }, 1000);
  void sampleTimer;

  // ------------------------------------------------------------------ Recordings
  const body = $("rc-body");
  let list: any = null;
  async function loadRecordings(): Promise<void> {
    const j = await getJSON(API);
    list = j;
    body.textContent = "";
    if (!j) {
      body.appendChild(mk("p", "quiet", "Recordings could not be loaded. Try again in a minute."));
      return;
    }
    if (j.sample) return renderSampleList();
    const plan = j.plan || {};
    const recs = j.recordings || [];
    if (!recs.length && !plan.used_here) return renderSetup(j);
    if (j.upgrade) {
      const full = plan.limit !== null && plan.used >= plan.limit;
      const n = mk("div", "rc-note" + (full ? " warn" : ""));
      // the month is counted in UTC
      const resets = new Date(plan.resets).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
      const more = (j.upgrade.limit || 5000).toLocaleString();
      n.appendChild(mk("span", "", full ? "This month's " + plan.limit + " recordings are used. Recording starts again on " + resets + "." : (j.upgrade.plan || "Solo Dev") + " records " + more + " visits a month and adds Live Watch."));
      const a = mk("a", "btn sm" + (full ? "" : " ghost"), j.upgrade.trial_days ? "Start " + j.upgrade.trial_days + "-day free trial" : "See plans");
      a.href = j.upgrade.url;
      n.appendChild(a);
      body.appendChild(n);
    }
    const blk = mk("section", "blk first");
    const h = mk("div", "blk-h");
    const meter = mk("div", "rc-meter");
    if (plan.limit !== null && plan.limit !== undefined) {
      const bar = mk("div", "bar");
      const fill = mk("i", plan.used >= plan.limit ? "full" : "");
      fill.style.width = Math.min(100, (plan.used / Math.max(1, plan.limit)) * 100) + "%";
      bar.appendChild(fill);
      meter.appendChild(mk("span", "", Math.min(plan.used, plan.limit) + " of " + plan.limit.toLocaleString() + " this month" + (plan.used > plan.used_here ? ", all your apps" : "")));
      meter.appendChild(bar);
    } else meter.appendChild(mk("span", "", plan.used + (plan.used === 1 ? " recording" : " recordings") + " this month"));
    h.appendChild(meter);
    h.appendChild(mk("span", "aside", "Kept 30 days. Typed text is never recorded."));
    blk.appendChild(h);
    blk.appendChild(renderList(recs, (r: any) => openPlayer(r, null)));
    body.appendChild(blk);
  }
  const playIcon = '<svg viewBox="0 0 24 24" width="12" height="12" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>';
  function renderList(recs: any[], open: (r: any) => void): any {
    const wrap = mk("div", "tablewrap");
    const table = mk("table", "dt");
    const thead = mk("thead");
    const hr = mk("tr");
    for (const [t, c] of [["When", ""], ["First page", ""], ["Device", ""], ["Location", ""], ["Pages", "num"], ["Length", "num"], ["", ""]]) hr.appendChild(mk("th", c, t));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tb = mk("tbody");
    for (const r of recs) {
      const row = mk("tr", "rc-r");
      row.tabIndex = 0;
      row.setAttribute("aria-label", "Play the visit that started on " + (r.entry || "/"));
      row.appendChild(mk("td", "", ago(r.started)));
      const first = mk("td", "rc-route", r.entry || "/");
      // what its problems were, the most frequent first
      if (r.flags && r.problems && r.problems.length) {
        const what = mk("ul", "rc-what");
        for (const p of r.problems.slice(0, 3)) {
          const li = mk("li", "k-" + p.kind, problemText(p));
          li.title = problemText(p);
          what.appendChild(li);
        }
        if (r.problems.length > 3) what.appendChild(mk("li", "more", "and " + (r.problems.length - 3) + " more"));
        first.appendChild(what);
      }
      row.appendChild(first);
      row.appendChild(mk("td", "", r.device === "mobile" ? "Phone" : r.device === "tablet" ? "Tablet" : "Desktop"));
      row.appendChild(mk("td", "", placeOf(r) || "-"));
      row.appendChild(mk("td", "num", String(r.pages || 1)));
      row.appendChild(mk("td", "num", fmt(r.dur_ms || 0)));
      const last = mk("td", "rc-go");
      if (r.flags) last.appendChild(mk("span", "bdg destructive", r.flags + (r.flags === 1 ? " problem" : " problems")));
      const pl = mk("span", "rc-play-l");
      pl.innerHTML = playIcon;
      pl.appendChild(document.createTextNode("Play"));
      last.appendChild(pl);
      row.appendChild(last);
      row.addEventListener("click", () => open(r));
      row.addEventListener("keydown", (e: KeyboardEvent) => e.key === "Enter" && open(r));
      tb.appendChild(row);
    }
    table.appendChild(tb);
    wrap.appendChild(table);
    return wrap;
  }
  /** What to paste into a coding agent to turn recording on (the copy button gives it). */
  function setupPrompt(runtime: string): string {
    return (
      "Turn on GenClass Live Watch in this app. Where GenClass starts (GenClass.init, the script tag, or window.GENCLASS_CONFIG), add watch: true next to the project key " +
      (P.token || "") +
      " (on a script tag: data-watch=\"on\"). It needs @genclass/runtime " +
      runtime +
      " or later: npm install @genclass/runtime. GenClass records no visitor in the EU, the EEA, the UK, Switzerland or Quebec. If the app asks visitors for consent anywhere else, leave watch off and call GenClass.runtime.watch.start() once they agree. Mark anything private with data-genclass-mask. Change nothing else."
    );
  }
  function renderSetup(j: any): void {
    const runtime = j.runtime || "0.3.0";
    const box = mk("section", "blk first rc-setup");
    // inside the Shopify app: its Settings have the switch, and there is no code to paste
    if (/[?&]embed=shopify(&|$)/.test(location.search)) {
      const sh = mk("div", "blk-h");
      sh.appendChild(mk("h2", "", "No visits recorded yet"));
      box.appendChild(sh);
      box.appendChild(mk("p", "", "Recordings start once a shopper allows analytics in your store's cookie banner. Typed text is hidden. Visits from the EU, the UK, Switzerland and Quebec are never recorded, yours included."));
      const go = mk("button", "btn sm", "Recording settings");
      go.type = "button";
      go.setAttribute("data-shop", "settings");
      const row = mk("div", "acts");
      row.appendChild(go);
      box.appendChild(row);
      body.appendChild(box);
      return;
    }
    const h = mk("div", "blk-h");
    h.appendChild(mk("h2", "", "No visits recorded yet"));
    h.appendChild(mk("span", "aside", "One line in your app"));
    box.appendChild(h);
    box.appendChild(mk("p", "", "Setup turns recording on, so visits show here once people open your live site (localhost only with telemetry: true). Nothing after a visit? Add watch: true next to your project key. Typed text is hidden."));
    const acts = mk("div", "acts");
    // the prompt and the line carry the app's key: a box in a recording of this page (src/self.ts)
    acts.setAttribute("data-genclass-block", "");
    const copy = mk("button", "btn sm", "Copy prompt for your coding agent");
    copy.type = "button";
    copy.setAttribute("data-copy", setupPrompt(runtime));
    acts.appendChild(copy);
    const code = 'GenClass.init({ token: "' + (P.token || "gc_...") + '", watch: true })';
    const copy2 = mk("button", "btn sm ghost", "Copy code");
    copy2.type = "button";
    copy2.setAttribute("data-copy", code);
    acts.appendChild(copy2);
    box.appendChild(acts);
    const line = mk("pre", "", code + "\n\n<!-- or on the script tag -->\ndata-watch=\"on\"");
    line.setAttribute("data-genclass-block", "");
    box.appendChild(line);
    box.appendChild(mk("p", "fine", "Needs @genclass/runtime " + runtime + " or later. Visits from the EU, the EEA, the UK, Switzerland and Quebec are never recorded, yours included."));
    body.appendChild(box);
  }
  function renderSampleList(): void {
    body.appendChild(mk("div", "rc-note", "Sample recordings, made up to show the player."));
    const recs = [0, 1, 2, 3, 4].map((i) => ({ rec: "s" + i, started: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(), entry: ["/", "/winter", "/products/:id", "/sale", "/"][i], device: i % 3 === 1 ? "mobile" : "desktop", country: ["CA", "US", "US", "CA", "US"][i], city: ["Toronto", "Chicago", "Denver", "Halifax", "Portland"][i], pages: 1 + (i % 3), dur_ms: 60000 + i * 17000, flags: i === 2 ? 1 : 0 }));
    const blk = mk("section", "blk first");
    blk.appendChild(renderList(recs, (r: any) => openPlayer(r, Number(r.rec.slice(1)))));
    body.appendChild(blk);
  }

  // the player
  const player = $("rc-player");
  const stage = $("rc-stage");
  let pl: { ev: any[][]; dur: number; cur: number; idx: number; playing: boolean; screen: Screen; speed: number; skip: boolean; last: number; loading: boolean } | null = null;
  function sampleEvents(i: number): any[][] {
    const s = sampleSession(i + 2, i % 3 === 1);
    const ev: any[][] = [["S", 0, s.meta, s.recs, [0, 0]]];
    for (let k = 1; k <= 1200; k++) for (const e of s.script(k * 60)) ev.push(e);
    if (i === 2) ev.push(["F", 30000, "rage"]);
    ev.sort((a, b) => a[1] - b[1]);
    return ev;
  }
  // the recording open in the player (null for a sample), for Delete
  let openRec: string | null = null;
  /** Which opening of the player is current: a page that arrives for an earlier one is dropped. */
  let opened = 0;
  async function openPlayer(r: any, sample: number | null, at = 0): Promise<void> {
    closePlayer();
    const mine = ++opened;
    // a moment to open at (a problem's, from another view): three seconds before it, once that part has loaded
    let want = at > 3000 ? at - 3000 : 0;
    player.classList.add("on");
    openRec = sample === null ? r.rec : null;
    const del = $("rc-del");
    del.classList.toggle("hidden", openRec === null);
    // making a public link is the app's owner's (src/share.ts)
    $("rc-share").classList.toggle("hidden", openRec === null || !P.account || !!P.member);
    del.removeAttribute("data-armed");
    del.textContent = "Delete";
    $("rc-title").textContent = r.entry || "/";
    $("rc-meta").textContent = (r.device === "mobile" ? "Phone" : r.device === "tablet" ? "Tablet" : "Desktop") + (placeOf(r) ? " · " + placeOf(r) : "") + " · " + ago(r.started) + (sample !== null ? " · Sample" : "");
    const screen = new Screen("lw-screen");
    const dev = mk("div", "lw-dev");
    const scr = mk("div", "lw-scr");
    scr.appendChild(screen.wrap);
    dev.appendChild(scr);
    const holder = mk("div", "lw-tile");
    holder.setAttribute("data-device", r.device || "desktop");
    holder.style.position = "relative";
    holder.appendChild(dev);
    stage.appendChild(holder);
    $("rc-time").textContent = "Loading\u2026";
    // plays from the first page of chunks; the rest come in while it plays (a long visit no longer waits for all)
    const start = (ev: any[][], loading: boolean): void => {
      // every stylesheet the recording sent, so a jump to a later page still has the ones it names by key
      screen.mirror.learn(ev);
      if (mine !== opened || !player.classList.contains("on") || pl) return;
      begin(ev, loading);
    };
    if (sample !== null) {
      start(sampleEvents(sample), false);
      return;
    }
    let first = true;
    void loadChunks(r.rec, 0, r.chunks || 0, (got) => {
      const ev: any[][] = [];
      for (const c of got) for (const e of c.ev) ev.push(e);
      if (first) {
        first = false;
        start(ev, true);
        return;
      }
      // a later page: on the end of the timeline, if this recording is still the one open
      if (mine !== opened || !pl || pl.screen !== screen) return;
      screen.mirror.learn(ev);
      for (const e of ev) pl.ev.push(e);
      pl.dur = pl.ev.length ? pl.ev[pl.ev.length - 1]![1] : 0;
      marks();
      if (want && pl.dur >= want) {
        const to = want;
        want = 0;
        seek(to);
      }
      ui();
    }).then(() => {
      if (first) start([], false);
      else if (mine === opened && pl && pl.screen === screen) {
        pl.loading = false;
        ui();
      }
    });
    function begin(ev: any[][], loading: boolean): void {
    const dur = ev.length ? ev[ev.length - 1]![1] : 0;
    const sp = document.querySelector('#rc-speed [aria-pressed="true"]') as any;
    pl = { ev, dur, cur: 0, idx: 0, playing: true, screen, speed: Number(sp && sp.getAttribute("data-sp")) || 2, skip: $("rc-idle").getAttribute("aria-pressed") === "true", last: performance.now(), loading };
    const fitP = (): void => {
      const sw = stage.clientWidth - 48, sh = stage.clientHeight - 48;
      const s = Math.min(sw / screen.w, sh / screen.h, 1.2);
      screen.fit(Math.max(120, screen.w * s));
    };
    screen.onSize = fitP;
    (pl as any).fit = fitP;
    marks();
    if (want && dur >= want) {
      seek(want);
      want = 0;
    } else seek(0);
    fitP();
    playBtn(true);
    requestAnimationFrame(tickPlayer);
    }
  }
  function marks(): void {
    const box = $("rc-mks");
    box.textContent = "";
    if (!pl || !pl.dur) return;
    for (const e of pl.ev) {
      const cls = e[0] === "C" ? "c" : e[0] === "S" ? (e[2] && e[2].again ? "" : "s") : e[0] === "F" ? "f" : e[0] === "G" ? "g" : "";
      if (!cls) continue;
      const m = mk("div", "mk " + cls);
      m.style.left = (e[1] / pl.dur) * 100 + "%";
      if (cls === "f") m.title = flagText(e);
      if (cls === "g") m.title = fixText(e);
      box.appendChild(m);
    }
  }
  function seek(to: number): void {
    if (!pl) return;
    to = Math.max(0, Math.min(pl.dur, to));
    // from the last copy of the page before `to`
    let s = 0;
    for (let i = 0; i < pl.ev.length && pl.ev[i]![1] <= to; i++) if (pl.ev[i]![0] === "S") s = i;
    for (let i = s; i < pl.ev.length && pl.ev[i]![1] <= to; i++) {
      pl.screen.apply(pl.ev[i]!, true);
      pl.idx = i + 1;
    }
    pl.cur = to;
    ui();
  }
  function ui(): void {
    if (!pl) return;
    const k = pl.dur ? pl.cur / pl.dur : 0;
    $("rc-done").style.width = k * 100 + "%";
    $("rc-knob").style.left = k * 100 + "%";
    $("rc-time").textContent = fmt(pl.cur) + " / " + fmt(pl.dur) + (pl.loading ? " +" : "");
  }
  function tickPlayer(now: number): void {
    if (!pl || !player.classList.contains("on")) return;
    const dt = now - pl.last;
    pl.last = now;
    if (pl.playing) {
      let next = pl.cur + dt * pl.speed;
      const nextEv = pl.ev[pl.idx];
      let skipping = false;
      if (pl.skip && nextEv && nextEv[1] - pl.cur > 2500) {
        next = nextEv[1] - 300;
        skipping = true;
      }
      $("rc-skip").classList.toggle("on", skipping);
      // at most 400 events a frame, so a burst (a long idle skipped at 8x) never freezes the page
      let n = 0;
      while (pl.idx < pl.ev.length && pl.ev[pl.idx]![1] <= next && n++ < 400) pl.screen.apply(pl.ev[pl.idx++]!, false);
      if (n > 400 && pl.idx < pl.ev.length) next = pl.ev[pl.idx]![1];
      pl.cur = Math.min(next, pl.dur);
      // the end of what has come so far: waits for the next page instead of stopping
      if (pl.cur >= pl.dur && !pl.loading) {
        pl.playing = false;
        playBtn(false);
      }
      ui();
    }
    requestAnimationFrame(tickPlayer);
  }
  function closePlayer(): void {
    document.dispatchEvent(new (window as any).CustomEvent("gc:player-closed"));
    opened++;
    player.classList.remove("on", "miss");
    stage.querySelectorAll(".lw-tile").forEach((n: any) => n.remove());
    pl = null;
  }
  $("rc-close").addEventListener("click", closePlayer);
  // Delete: the first click asks, the second (within 6 s) deletes the recording for good (its chunks and its row)
  $("rc-del").addEventListener("click", () => {
    const b = $("rc-del");
    const rec = openRec;
    if (!rec) return;
    if (b.getAttribute("data-armed") !== "1") {
      b.setAttribute("data-armed", "1");
      b.textContent = "Delete for good?";
      setTimeout(() => {
        if (b.getAttribute("data-armed") === "1") {
          b.removeAttribute("data-armed");
          b.textContent = "Delete";
        }
      }, 6000);
      return;
    }
    b.disabled = true;
    fetch(API + "/" + encodeURIComponent(rec), { method: "DELETE", credentials: "same-origin", headers: { accept: "application/json" } })
      .then((res) => {
        if (res.status !== 204) return res.json().catch(() => ({})).then((j: any) => { throw new Error((j && j.error) || "HTTP " + res.status); });
        closePlayer();
        void loadRecordings();
      })
      .catch((x: any) => {
        $("rc-meta").textContent = "Not deleted: " + x.message + ".";
      })
      .then(() => {
        b.disabled = false;
        b.removeAttribute("data-armed");
        b.textContent = "Delete";
      });
  });
  $("rc-play").addEventListener("click", () => {
    if (!pl) return;
    if (pl.cur >= pl.dur) seek(0);
    pl.playing = !pl.playing;
    pl.last = performance.now();
    playBtn(pl.playing);
  });
  function playBtn(playing: boolean): void {
    const b = $("rc-play");
    b.setAttribute("aria-label", playing ? "Pause" : "Play");
    b.innerHTML = playing ? '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>' : '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>';
  }
  document.querySelectorAll("#rc-speed [data-sp]").forEach((b: any) =>
    b.addEventListener("click", () => {
      document.querySelectorAll("#rc-speed [data-sp]").forEach((x: any) => x.setAttribute("aria-pressed", String(x === b)));
      if (pl) pl.speed = Number(b.getAttribute("data-sp")) || 1;
    }),
  );
  $("rc-idle").addEventListener("click", (e: any) => {
    const on = e.currentTarget.getAttribute("aria-pressed") !== "true";
    e.currentTarget.setAttribute("aria-pressed", String(on));
    if (pl) pl.skip = on;
  });
  $("rc-tl").addEventListener("pointerdown", (e: PointerEvent) => {
    if (!pl) return;
    const r = $("rc-tl").getBoundingClientRect();
    seek(((e.clientX - r.left) / r.width) * pl.dur);
  });
  document.addEventListener("keydown", (e: KeyboardEvent) => {
    // while its Share panel is open the keys are the panel's (src/share-ui.ts)
    if (!player.classList.contains("on") || player.classList.contains("sharing")) return;
    if (e.key === "Escape") closePlayer();
    else if (e.key === " " && pl) {
      e.preventDefault();
      $("rc-play").click();
    } else if (e.key === "ArrowRight" && pl) seek(pl.cur + 5000);
    else if (e.key === "ArrowLeft" && pl) seek(pl.cur - 5000);
  });
  window.addEventListener("resize", () => pl && (pl as any).fit && (pl as any).fit());

  // ------------------------------------------------------------------ the views
  let recLoaded = false;
  function onView(v: string): void {
    if (v === "live") void startLive();
    else stopLive();
    if (v === "recordings" && !recLoaded) {
      recLoaded = true;
      void loadRecordings();
    }
  }
  document.addEventListener("gc:view", (e: any) => onView(e.detail));
  const h = location.hash.slice(1);
  if (h === "live" || h === "recordings") onView(h);
  // once per dashboard load, after the page settles: who is on the site now, for the rail's count beside Live Watch
  setTimeout(() => {
    if (h === "live") return;
    void getJSON(API).then((j: any) => {
      if (j && !j.sample && j.plan && j.plan.live_watch) liveCount(j.live ? j.live.length : 0);
    });
  }, 1500);
  void list;
  // what the heatmap's client (src/heat-ui.ts, the next script) uses of this one: the same reads, the same script-free screen
  // another view asks for one visit at a moment (ms from its start): a problem on Overview, Health, the Heatmap or an
  // issue (src/platform/ui.ts, which passes the list it has just read as `given`). The recording is looked up in that
  // list and in the one this page has (the Recordings view's); one missing from both (made after they were read, or
  // older than the list goes) is asked for by name. Still missing, the player says so instead of doing nothing.
  // `share` opens the Share window at that moment. true when it plays.
  async function playAt(rec: string, at: number, share = false, given?: any): Promise<boolean> {
    const has = (j: any): any => (j && !j.sample && Array.isArray(j.recordings) ? j.recordings.find((x: any) => x && x.rec === rec) : null);
    let r = has(given) || has(list);
    if (!r) {
      const fresh = await getJSON(API + "?rec=" + encodeURIComponent(rec));
      r = has(fresh);
      if (!r) {
        // a sample's answer ({ sample: true }, the sample dashboard) was read too: it holds no such recording
        missing(fresh && (fresh.sample || Array.isArray(fresh.recordings)) ? "This recording is not in Live Watch's list." : "Could not read Live Watch's list of recordings. Try again.");
        return false;
      }
    }
    await openPlayer(r, null, Number(at) || 0);
    if (share) document.dispatchEvent(new (window as any).CustomEvent("gc:share", { detail: Number(at) || 0 }));
    return true;
  }
  /** The player, open with a note in place of a recording (playAt found none to play). */
  function missing(text: string): void {
    closePlayer();
    openRec = null;
    $("rc-del").classList.add("hidden");
    $("rc-title").textContent = "Recording";
    $("rc-meta").textContent = "";
    $("rc-miss").textContent = text;
    player.classList.add("on", "miss");
  }
  /** The recording in the player and the moment to share: the nearest live fix or problem to where it stands, else there. */
  function current(): { rec: string; at: number } | null {
    if (!openRec) return null;
    const at = pl ? pl.cur : 0;
    let best: any[] | null = null;
    for (const kind of ["G", "F"]) for (const e of pl ? pl.ev : []) if (!best || best[0] === kind) if (e[0] === kind && (!best || Math.abs(e[1] - at) < Math.abs(best[1] - at))) best = e;
    return { rec: openRec, at: Math.round(best && Math.abs(best[1] - at) < 60000 ? best[1] : at) };
  }
  const pause = (): void => {
    if (pl && pl.playing) $("rc-play").click();
  };
  (window as any).__gcWatch = { P, API, mk, getJSON, loadChunks, Screen, sampleSession, play: playAt, ClipShow, current, pause };
  // a link to one recording: <the app's dashboard>?rec=<id>#recordings opens it from its start, &at=<ms> at a moment
  const asked = new URLSearchParams(location.search);
  const linked = asked.get("rec");
  if (linked && /^[0-9a-f]{16}$/.test(linked)) void playAt(linked, /^\d{1,8}$/.test(asked.get("at") || "") ? Number(asked.get("at")) : 0, asked.get("share") === "1");
}

/**
 * The client as the page runs it. Wrangler bundles with esbuild's keepNames, which wraps named functions and classes
 * in a module-level __name() helper (test/bundle.test.ts): inside the serialised source that helper is this local one,
 * which leaves every function as it is.
 */
export const WATCH_JS = `(function(__name){(${source(watchClient)})();})(function(t){return t;});`;
