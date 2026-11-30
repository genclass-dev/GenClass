// Live Watch and recordings: the dashboard's two views (docs/runtime/LIVE-WATCH.md section 7), added to the app's
// dashboard by src/pages.ts dashboardPage.
//
//   Live Watch   every screen on the site now, as rounded screens on a dark canvas you can drag and zoom; click one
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
.lw-void{position:relative;height:calc(100vh - 272px);min-height:460px;border:1px solid var(--rule);border-radius:8px;overflow:hidden;background:var(--lw-bg);user-select:none;-webkit-user-select:none;touch-action:none;cursor:grab;outline:none}
.lw-void:focus-visible{border-color:var(--line)}
.lw-void.drag{cursor:grabbing}
.lw-dots{position:absolute;inset:0;width:100%;height:100%;pointer-events:none}
.lw-world{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}
.lw-tile{position:absolute;transition:opacity .45s ease,transform .45s cubic-bezier(.2,.8,.2,1)}
.lw-tile.new,.lw-tile.gone{opacity:0;transform:scale(.96)}
.lw-dev{background:var(--lw-frame);border:1px solid var(--lw-frame-b);border-radius:12px;padding:6px;box-shadow:var(--lw-shadow);transition:box-shadow .3s ease,border-color .3s ease}
.lw-tile[data-dev="mobile"] .lw-dev{border-radius:30px;padding:9px 7px}
.lw-tile.hot .lw-dev{border-color:var(--warn-f);box-shadow:0 0 0 2px var(--warn-f),var(--lw-shadow)}
.lw-tile.focus .lw-dev{border-color:var(--accent);box-shadow:0 0 0 2px var(--accent),var(--lw-shadow)}
.lw-tile.idle .lw-scr,.lw-tile.away .lw-scr{opacity:.5}
.lw-bar{display:flex;justify-content:center;margin:0 0 6px}
.lw-url{max-width:86%;height:20px;display:flex;align-items:center;padding:0 10px;border-radius:5px;background:var(--lw-bar);color:var(--lw-cap);font:11px/1 var(--sans);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lw-tile[data-dev="mobile"] .lw-url{border-radius:10px;max-width:80%}
.lw-scr{position:relative;overflow:hidden;border-radius:7px;background:#fff;transition:opacity .3s ease}
.lw-tile[data-dev="mobile"] .lw-scr{border-radius:22px}
.lw-scr iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0;pointer-events:none;background:#fff}
.lw-tile.far .lw-scr iframe,.lw-tile.off .lw-scr iframe,.lw-tile.nosnap .lw-scr iframe{visibility:hidden}
.lw-tile.far .lw-scr,.lw-tile.nosnap .lw-scr{background:var(--lw-bar)}
.lw-far{position:absolute;inset:0;display:none;align-items:center;justify-content:center;padding:16px;text-align:center;font:500 30px/1.15 var(--sans);color:var(--lw-cap);word-break:break-all}
.lw-tile.far .lw-far{display:flex}
.lw-tile.nosnap .lw-far{display:flex;font-size:15px}
.lw-cur{position:absolute;left:0;top:0;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;background:var(--accent);border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35);transition:transform 90ms linear;z-index:2;pointer-events:none}
.lw-tile.far .lw-cur{width:24px;height:24px;margin:-12px 0 0 -12px}
.lw-ring{position:absolute;width:34px;height:34px;margin:-17px 0 0 -17px;border-radius:50%;border:2px solid var(--accent);pointer-events:none;z-index:2;animation:lw-ring .5s ease-out forwards}
.lw-ring.rage{border-color:var(--warn-f)}
@keyframes lw-ring{from{transform:scale(.4);opacity:.9}to{transform:scale(1.3);opacity:0}}
.lw-cap{display:flex;align-items:center;gap:6px;margin-top:10px;padding:0 4px;font:12px/1.2 var(--sans);color:var(--lw-cap);white-space:nowrap}
.lw-cap .st{width:6px;height:6px;border-radius:50%;background:var(--accent);flex:none}
.lw-tile.idle .lw-cap .st,.lw-tile.away .lw-cap .st{background:var(--lw-cap)}
.lw-cap .who{color:var(--lw-cap-b);font-weight:500}
.lw-cap .flag{display:none;color:var(--warn-f);font-weight:500}
.lw-tile.hot .lw-cap .flag{display:inline}
.lw-cap .sp{flex:1}
.lw-cap .dur{font-family:var(--num)}
.lw-mini{position:absolute;right:12px;bottom:12px;width:132px;height:88px;border:1px solid var(--lw-frame-b);background:var(--lw-bg);border-radius:6px;cursor:pointer;z-index:4;transition:opacity .3s ease}
.lw-void.following .lw-mini,.lw-void.locked .lw-mini{opacity:0;pointer-events:none}
@media (max-width:900px){.lw-mini{display:none}}
.lw-side{position:absolute;top:0;right:0;bottom:0;width:300px;max-width:88%;background:var(--panel);border-left:1px solid var(--rule);transform:translateX(102%);transition:transform .3s cubic-bezier(.2,.8,.2,1);z-index:6;overflow:auto;cursor:default;user-select:text;-webkit-user-select:text;color:var(--ink)}
.lw-side.on{transform:none}
.lw-side-h{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px 16px;border-bottom:1px solid var(--rule);font-size:12px;color:var(--ink3)}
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
@media (max-width:640px){.rc-time{min-width:0}.rc-idle span{display:none}}
`;

/** The two views' markup (the client fills them). */
export function watchSections(): string {
  const play = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15l13-7.5z"/></svg>';
  return `<section class="lw-view" id="live" data-v="live" aria-label="Live Watch">
  <div class="lw-top">
    <div class="lw-now" aria-live="polite"><span class="dot" id="lw-dot"></span><b id="lw-count">0</b><span id="lw-subt">on your site now</span><span class="lw-split" id="lw-split"></span><span class="bdg warning hidden" id="lw-sample">Sample data</span><span class="bdg">Beta</span></div>
    <div class="lw-tools">
      <div class="seg" role="group" aria-label="Show"><button type="button" data-lwf="all" aria-pressed="true">Everyone</button><button type="button" data-lwf="problems" aria-pressed="false">Problems</button></div>
      <div class="seg" role="group" aria-label="Zoom"><button type="button" id="lw-out" aria-label="Zoom out">&minus;</button><button type="button" id="lw-fit" title="See everyone (F)">Fit</button><button type="button" id="lw-in" aria-label="Zoom in">+</button></div>
      <button class="btn sm ghost ico" type="button" id="lw-full" aria-label="Full screen" title="Full screen">${icon("monitor", 14)}</button>
    </div>
  </div>
  <div class="lw-void" id="lw-void" tabindex="0" aria-label="Every screen on your site. Drag to move, scroll or pinch to zoom, click a screen to follow it.">
    <canvas class="lw-dots" id="lw-dots"></canvas>
    <div class="lw-world" id="lw-world"></div>
    <div class="lw-empty" id="lw-empty"><span class="ic-wrap">${icon("eye", 18)}</span><b id="lw-emptyt">No one is on your site right now</b><span id="lw-emptys">Visitors appear here as soon as they arrive.</span><a class="btn sm ghost hidden" id="lw-setup" href="#recordings" data-goto="recordings">Turn on recording</a></div>
    <canvas class="lw-mini" id="lw-mini" width="264" height="176" aria-label="Map of every screen"></canvas>
    <aside class="lw-side" id="lw-side" aria-label="The visitor you follow">
      <div class="lw-side-h"><span>Following</span><button class="btn sm text ico" type="button" id="lw-back" aria-label="Back to everyone" title="Back to everyone (Esc)">${icon("x", 14)}</button></div>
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
  <div class="rc-top"><b id="rc-title">Recording</b><span id="rc-meta"></span><span class="sp"></span><button class="btn sm ghost hidden" type="button" id="rc-del">Delete</button><button class="rc-x" type="button" id="rc-close" aria-label="Close (Esc)">${icon("x", 14)}</button></div>
  <div class="rc-stage" id="rc-stage"><div class="rc-skip" id="rc-skip">Skipping idle time</div></div>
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
    sheets = new Map<string, { css: string; base: string }>();
    /** Keep the stylesheet text the records carry (a recording's events, read before playing from anywhere in it). */
    learn(events: any[][]): void {
      const take = (recs: any) => {
        if (!Array.isArray(recs)) return;
        for (const r of recs) {
          const a = r && r[4];
          if (a && typeof a[":css"] === "string" && typeof a[":csskey"] === "string") this.sheets.set(a[":csskey"], { css: a[":css"], base: String(a[":cssbase"] || "") });
        }
      };
      for (const e of events) {
        if (!e) continue;
        if (e[0] === "S") take(e[3]);
        else if (e[0] === "M" && Array.isArray(e[2])) for (const op of e[2]) if (op && op[0] === "+") take(op[3]);
      }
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
    /** CSS text with every url(...) and @import "..." resolved, against `base` (a sheet's own address) or the page. */
    css(t: string, base?: string): string {
      if (!(base || this.url) || !t) return t;
      return t
        .replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (m: string, q: string, u: string) => "url(" + q + this.abs(u, base) + q + ")")
        .replace(/@import\s+(['"])([^'"]+)\1/gi, (m: string, q: string, u: string) => "@import " + q + this.abs(u, base) + q);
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
      if (r[2] === 3) return d.createTextNode(String(r[3]));
      let tag = String(r[3]).toLowerCase();
      if (!/^[a-z][a-z0-9-]*$/.test(tag)) return null;
      // a stylesheet the recording carries as text: played from that text, not loaded again from the app (a private
      // app, a deploy that removed it, a header that keeps it from other sites); its url()s against its own address
      const la = r[4] || {};
      if (tag === "link" && (typeof la[":css"] === "string" || typeof la[":cssref"] === "string")) {
        if (typeof la[":css"] === "string" && typeof la[":csskey"] === "string") this.sheets.set(la[":csskey"], { css: la[":css"], base: String(la[":cssbase"] || "") });
        const sheet = typeof la[":css"] === "string" ? { css: la[":css"], base: String(la[":cssbase"] || "") } : this.sheets.get(la[":cssref"]);
        if (sheet) {
          const st = d.createElement("style");
          st.setAttribute("data-gc-sheet", this.abs(String(la.href || "")));
          if (typeof la.media === "string") st.setAttribute("media", la.media);
          st.textContent = this.css(sheet.css, sheet.base || this.abs(String(la.href || "")));
          return st;
        }
      }
      if (tag === "script" || tag === "iframe" || tag === "object" || tag === "embed" || tag === "base" || tag === "frame" || tag === "frameset" || tag === "portal") tag = tag === "iframe" ? "div" : "gc-x";
      const el = r[2] === 2 ? d.createElementNS(SVG, tag) : d.createElement(tag);
      const a = r[4] || {};
      for (const k in a) {
        if (k.charAt(0) === ":") continue;
        if (BAD_ATTR.test(k)) continue;
        const v = String(a[k]);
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
            n.sheet.insertRule(this.css(String(rule)), n.sheet.cssRules.length);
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
              const k = String(op[2]);
              if (op[3] === null) n.removeAttribute(k);
              else if (!BAD_ATTR.test(k) && !(/^(href|src|action|formaction|xlink:href)$/i.test(k) && BAD_URL.test(String(op[3])))) n.setAttribute(k, this.value(k, String(op[3])));
            } else if (op[0] === "t") {
              const n = this.nodes.get(op[1]);
              if (n) n.nodeValue = n.parentNode && (n.parentNode as Element).localName === "style" ? this.css(String(op[2])) : String(op[2]);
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
        else n.value = String(v);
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
    constructor(cls: string) {
      this.wrap = mk("div", cls);
      this.frame = document.createElement("iframe");
      this.frame.setAttribute("sandbox", "allow-same-origin");
      this.frame.setAttribute("tabindex", "-1");
      this.frame.setAttribute("aria-hidden", "true");
      this.frame.setAttribute("referrerpolicy", "no-referrer");
      this.frame.src = FRAME;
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
        case "S":
          this.size(e[2] && e[2].w, e[2] && e[2].h);
          this.mirror.snapshot(e[2], e[3] || [], e[4] || [0, 0]);
          return "Opened " + ((e[2] && e[2].route) || "a page");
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
          this.mirror.rule(e[2], e[3], String(e[4]));
          return null;
        case "Rd":
          this.mirror.rule(e[2], e[3], null);
          return null;
        case "U":
          return "Went to " + e[2];
        case "F":
          if (!quick && e[2] === "rage") this.ring(this.px, this.py, true);
          return FLAG[e[2]] || "Flag";
        case "H":
          return e[2] ? "Switched to another tab" : "Came back";
        case "X":
          return "Left the page";
      }
      return null;
    }
  }

  // ------------------------------------------------------------------ data
  const getJSON = (u: string): Promise<any> => fetch(u, { headers: { accept: "application/json" }, credentials: "same-origin", cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  /** Every chunk of one recording from `from`, in order. */
  async function loadChunks(rec: string, from: number): Promise<{ s: number; ev: any[][] }[]> {
    const out: { s: number; ev: any[][] }[] = [];
    let next: number | null = from;
    for (let i = 0; next !== null && i < 60; i++) {
      const j: any = await getJSON(API + "/" + rec + "?from=" + next);
      if (!j) break;
      for (const c of j.chunks || []) out.push(c);
      next = j.next;
    }
    return out;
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
    return { meta, recs, script, route, place: ["Toronto, CA", "Seattle, US", "Vancouver, CA", "London, GB", "Berlin, DE", "Calgary, CA"][seed % 6]! };
  }

  // ------------------------------------------------------------------ Live Watch
  const SLOT_W = 600;
  const SLOT_H = 590;
  const spiral = (i: number): [number, number] => {
    if (i === 0) return [0, 0];
    let x = 0;
    let y = 0;
    let dx = 1;
    let dy = 0;
    let len = 1;
    let k = 0;
    for (;;) {
      for (let r = 0; r < 2; r++) {
        for (let s = 0; s < len; s++) {
          x += dx;
          y += dy;
          if (++k === i) return [x, y];
        }
        const t = dx;
        dx = -dy;
        dy = t;
      }
      len++;
    }
  };
  interface Tile {
    rec: string;
    el: any;
    screen: Screen;
    slot: number;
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
  }
  const void_ = $("lw-void");
  const world = $("lw-world");
  const dots = $("lw-dots") as HTMLCanvasElement;
  const mini = $("lw-mini") as HTMLCanvasElement;
  const side = $("lw-side");
  const tiles = new Map<string, Tile>();
  const slots: (string | null)[] = [];
  const cam = { x: 0, y: 0, z: 0.5 };
  let anim: { from: typeof cam; to: typeof cam; t0: number; ms: number } | null = null;
  let follow: Tile | null = null;
  let troubleOnly = false;
  let liveOn = false;
  let sock: WebSocket | null = null;
  let started = false;
  let sampleMode = false;
  let locked = false;
  let dirty = true;
  /** The viewer moved the camera: new screens no longer refit it (Fit does, and resets this). */
  let userMoved = false;

  const W = (): number => void_.clientWidth || 1;
  const H = (): number => void_.clientHeight || 1;
  function slotXY(i: number): [number, number] {
    const s = spiral(i);
    return [s[0] * SLOT_W, s[1] * SLOT_H];
  }
  function layoutTile(t: Tile): void {
    const phone = t.dev === "mobile";
    const width = phone ? 220 : t.dev === "tablet" ? 380 : 520;
    t.width = width;
    t.screen.fit(width);
    const [sx, sy] = slotXY(t.slot);
    const devH = t.screen.h * (width / t.screen.w) + 60;
    t.el.style.left = Math.round(sx - (width + 24) / 2) + "px";
    t.el.style.top = Math.round(sy - devH / 2) + "px";
    t.el.style.width = width + 24 + "px";
    dirty = true;
  }
  function makeTile(rec: string, dev: string, place: string, route: string): Tile {
    let slot = slots.indexOf(null);
    if (slot < 0) slot = slots.length;
    slots[slot] = rec;
    const el = mk("div", "lw-tile new nosnap");
    el.setAttribute("data-dev", dev);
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
    cap.appendChild(mk("span", "who", (dev === "mobile" ? "Phone" : dev === "tablet" ? "Tablet" : "Desktop") + (place ? " \u00b7 " + place : "")));
    const chip = mk("span", "flag", "");
    cap.appendChild(chip);
    cap.appendChild(mk("span", "sp"));
    const dur = mk("span", "dur", "0:00");
    cap.appendChild(dur);
    el.appendChild(devEl);
    el.appendChild(cap);
    world.appendChild(el);
    const t: Tile = { rec, el, screen, slot, dev, place, route, seq: -1, last: Date.now(), hotUntil: 0, flag: "", since: Date.now(), clicks: 0, pages: 1, feed: [], state: "on", width: 0 };
    screen.onSize = () => layoutTile(t);
    (el as any)._t = t;
    (el as any)._url = url;
    (el as any)._far = far;
    (el as any)._dur = dur;
    (el as any)._chip = chip;
    layoutTile(t);
    setTimeout(() => el.classList.remove("new"), 40);
    tiles.set(rec, t);
    return t;
  }
  function dropTile(t: Tile): void {
    t.el.classList.add("gone");
    tiles.delete(t.rec);
    slots[t.slot] = null;
    if (follow === t) unfollow();
    setTimeout(() => t.el.remove(), 700);
    dirty = true;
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
      t.el.classList.remove("nosnap");
      t.state = "on";
      t.last = Date.now();
      if (first && !t.sample) autoFit();
    }
    if (e[0] === "S" && e[2]) {
      if (e[2].route) setRoute(t, e[2].route);
      if (e[2].load) t.pages = Math.max(t.pages, e[2].load);
    }
    if (e[0] === "U") setRoute(t, e[2]);
    if (e[0] === "C") t.clicks++;
    if (e[0] === "F") {
      t.hotUntil = Date.now() + 20000;
      t.flag = FLAG[e[2]] || "Problem";
      (t.el as any)._chip.textContent = "\u00b7 " + t.flag;
    }
    if (e[0] === "H") t.state = e[2] ? "away" : "on";
    if (e[0] === "X") t.state = "left";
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
  /** A chunk's events at the pace they happened (live), or all at once (catching up). */
  function play(t: Tile, ev: any[][], quick: boolean): void {
    if (quick || !ev.length) {
      for (const e of ev) applyEvent(t, e, true);
      return;
    }
    const t0 = ev[0]![1];
    for (const e of ev) {
      const d = Math.min(1500, Math.max(0, e[1] - t0));
      if (d < 8) applyEvent(t, e, false);
      else setTimeout(() => tiles.has(t.rec) && applyEvent(t, e, false), d);
    }
  }
  /**
   * A screen's past from the store: from the last copy of the page on, what is on the screen now. Live chunks that
   * arrive meanwhile wait and play after it, in order (a live chunk played first would move the screen past the copy
   * and leave it blank: seen on genclass.dev, 2026-11-30). A screen with no copy yet reads from the first chunk.
   */
  function catchUp(rec: string, meta: any): Promise<void> {
    const t = tiles.get(rec) || makeTile(rec, (meta && meta.device) || "desktop", placeOf(meta), (meta && meta.entry) || "/");
    if (t.catching) return t.catching;
    t.pending = t.pending || [];
    t.catching = (async () => {
      const fresh = t.el.classList.contains("nosnap");
      const chunks = await loadChunks(rec, fresh ? 0 : t.seq + 1);
      // every stylesheet the recording sent, for the copy and the pages after it that name one by key
      t.screen.mirror.learn(chunks.flatMap((c) => c.ev));
      let from = -1;
      for (let i = chunks.length - 1; i >= 0 && from < 0; i--) if (chunks[i]!.ev.some((e) => e[0] === "S")) from = i;
      if (from < 0) from = fresh ? chunks.length : 0;
      for (let i = from; i < chunks.length; i++) {
        const c = chunks[i]!;
        if (!fresh && c.s <= t.seq) continue;
        let start = 0;
        if (i === from) for (let j = c.ev.length - 1; j >= 0; j--) if (c.ev[j]![0] === "S") { start = j; break; }
        play(t, c.ev.slice(start), true);
        t.seq = Math.max(t.seq, c.s);
      }
      if (fresh) for (const c of chunks) for (const e of c.ev) if (e[0] === "C") t.clicks++;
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
  let refit: any = null;
  function autoFit(): void {
    if (userMoved || follow) return;
    clearTimeout(refit);
    refit = setTimeout(() => fitAll(true), 400);
  }
  function onChunk(m: any): void {
    if (!m || m.t !== "chunk" || typeof m.r !== "string") return;
    let t = tiles.get(m.r);
    if (!t) {
      t = makeTile(m.r, m.dev || "desktop", placeOf(m), m.u || "/");
      autoFit();
    }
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
      void catchUp(m.r, null);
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
    let added = false;
    for (const rec of now) if (!tiles.has(rec)) {
      added = true;
      void catchUp(rec, byRec[rec]);
    }
    if (added) autoFit();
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
  // camera
  function fitAll(animate: boolean): void {
    // hidden (another view): fit when it shows again
    if (!void_.clientWidth) return;
    const list = [...tiles.values()].filter((t) => !troubleOnly || t.hotUntil > Date.now());
    if (!list.length) {
      setCam({ x: 0, y: 0, z: 0.6 }, animate);
      return;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const t of list) {
      const l = parseFloat(t.el.style.left) || 0, tp = parseFloat(t.el.style.top) || 0;
      x0 = Math.min(x0, l);
      x1 = Math.max(x1, l + (t.el.offsetWidth || t.width + 24));
      y0 = Math.min(y0, tp);
      y1 = Math.max(y1, tp + (t.el.offsetHeight || 400));
    }
    const pad = 36;
    const z = Math.max(0.06, Math.min(0.9, Math.min((W() - pad * 2) / (x1 - x0), (H() - pad * 2) / (y1 - y0))));
    setCam({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, z }, animate);
  }
  function setCam(to: typeof cam, animate: boolean): void {
    if (!animate) {
      cam.x = to.x;
      cam.y = to.y;
      cam.z = to.z;
      anim = null;
      dirty = true;
      return;
    }
    anim = { from: { ...cam }, to, t0: performance.now(), ms: 650 };
  }
  function zoomAt(f: number, px: number, py: number): void {
    userMoved = true;
    const z = Math.max(0.05, Math.min(3, cam.z * f));
    const wx = cam.x + (px - W() / 2) / cam.z;
    const wy = cam.y + (py - H() / 2) / cam.z;
    cam.x = wx - (px - W() / 2) / z;
    cam.y = wy - (py - H() / 2) / z;
    cam.z = z;
    anim = null;
    dirty = true;
  }
  function focusTile(t: Tile): void {
    follow = t;
    void_.classList.add("following");
    for (const x of tiles.values()) x.el.classList.toggle("focus", x === t);
    // the tile as laid out (frame, address bar, caption), beside the panel
    const l = parseFloat(t.el.style.left) || 0, tp = parseFloat(t.el.style.top) || 0;
    const tw = t.el.offsetWidth || t.width + 24, th = t.el.offsetHeight || 500;
    const z = Math.min(2.4, Math.min((W() - 400) / (tw + 40), (H() - 72) / (th + 40)));
    setCam({ x: l + tw / 2 + 160 / z, y: tp + th / 2 - 8 / z, z }, true);
    side.classList.add("on");
    renderSide();
  }
  function unfollow(): void {
    follow = null;
    void_.classList.remove("following");
    for (const x of tiles.values()) x.el.classList.remove("focus");
    side.classList.remove("on");
  }
  function renderSide(): void {
    const t = follow;
    if (!t) return;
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
  // drawing: the camera, the dot field, which tiles show their page, the map
  function frame(now: number): void {
    requestAnimationFrame(frame);
    if (!started || !liveOn) return;
    if (anim) {
      const k = Math.min(1, (now - anim.t0) / anim.ms);
      const e = 1 - Math.pow(1 - k, 3);
      cam.x = anim.from.x + (anim.to.x - anim.from.x) * e;
      cam.y = anim.from.y + (anim.to.y - anim.from.y) * e;
      cam.z = anim.from.z + (anim.to.z - anim.from.z) * e;
      if (k >= 1) anim = null;
      dirty = true;
    }
    const nowMs = Date.now();
    for (const t of tiles.values()) {
      const hot = t.hotUntil > nowMs;
      if (hot !== t.el.classList.contains("hot")) t.el.classList.toggle("hot", hot);
      const idle = t.state === "on" && nowMs - t.last > 20000;
      t.el.classList.toggle("idle", idle);
      t.el.classList.toggle("away", t.state === "away");
      const show = !troubleOnly || hot || t === follow;
      t.el.style.display = show ? "" : "none";
      // left (and no next page within 8 s): goes
      if (t.state === "left" && nowMs - t.last > 8000) dropTile(t);
    }
    if (!dirty) return;
    dirty = false;
    const w = W(), h = H();
    world.style.transform = "translate(" + (w / 2 - cam.x * cam.z) + "px," + (h / 2 - cam.y * cam.z) + "px) scale(" + cam.z + ")";
    for (const t of tiles.values()) {
      const [sx, sy] = slotXY(t.slot);
      const left = (sx - cam.x) * cam.z + w / 2;
      const top = (sy - cam.y) * cam.z + h / 2;
      const half = (SLOT_W / 2) * cam.z;
      const off = left + half < -50 || left - half > w + 50 || top + half < -50 || top - half > h + 50;
      t.el.classList.toggle("off", off);
      t.el.classList.toggle("far", Math.max(t.width, (t.screen.h * t.width) / t.screen.w) * cam.z < 90);
    }
    const css = window.getComputedStyle(void_);
    const tok = (k: string, d: string): string => (css.getPropertyValue(k) || d).trim() || d;
    // dots
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (dots.width !== Math.round(w * dpr)) {
      dots.width = Math.round(w * dpr);
      dots.height = Math.round(h * dpr);
    }
    const g = dots.getContext("2d");
    if (g) {
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      let step = 40 * cam.z;
      while (step < 14) step *= 2;
      const ox = ((w / 2 - cam.x * cam.z) % step + step) % step;
      const oy = ((h / 2 - cam.y * cam.z) % step + step) % step;
      g.fillStyle = tok("--lw-dot", "#1B2029");
      const r = Math.max(0.8, Math.min(1.6, cam.z * 1.6));
      for (let x = ox; x < w; x += step) for (let y = oy; y < h; y += step) g.fillRect(x - r / 2, y - r / 2, r, r);
    }
    // map
    const m = mini.getContext("2d");
    if (m) {
      const mw = mini.width, mh = mini.height;
      m.clearRect(0, 0, mw, mh);
      const list = [...tiles.values()];
      let x0 = -SLOT_W, y0 = -SLOT_H, x1 = SLOT_W, y1 = SLOT_H;
      for (const t of list) {
        const [sx, sy] = slotXY(t.slot);
        x0 = Math.min(x0, sx - SLOT_W);
        x1 = Math.max(x1, sx + SLOT_W);
        y0 = Math.min(y0, sy - SLOT_H);
        y1 = Math.max(y1, sy + SLOT_H);
      }
      const s = Math.min(mw / (x1 - x0), mh / (y1 - y0));
      const ox = (mw - (x1 - x0) * s) / 2 - x0 * s;
      const oy = (mh - (y1 - y0) * s) / 2 - y0 * s;
      (mini as any)._map = { s, ox, oy };
      for (const t of list) {
        const [sx, sy] = slotXY(t.slot);
        m.fillStyle = t.hotUntil > nowMs ? tok("--warn-f", "#FF6A4D") : t === follow ? tok("--accent", "#3DDC97") : tok("--lw-map", "#5E6576");
        const tw = (t.dev === "mobile" ? 230 : 540) * s;
        const th = (t.dev === "mobile" ? 480 : 380) * s;
        m.fillRect(ox + sx * s - tw / 2, oy + sy * s - th / 2, tw, th);
      }
      m.strokeStyle = tok("--ink3", "#8B92A2");
      m.lineWidth = 1.5;
      const vw = (w / cam.z) * s, vh = (h / cam.z) * s;
      m.strokeRect(ox + cam.x * s - vw / 2, oy + cam.y * s - vh / 2, vw, vh);
    }
  }
  // input
  (function input(): void {
    let down: { x: number; y: number; cx: number; cy: number; moved: boolean; tile: Tile | null } | null = null;
    void_.addEventListener("pointerdown", (e: PointerEvent) => {
      if ((e.target as any).closest && (e.target as any).closest(".lw-mini,.lw-side,.lw-lock,.lw-empty .btn")) return;
      const tileEl = (e.target as any).closest ? (e.target as any).closest(".lw-tile") : null;
      down = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, moved: false, tile: tileEl ? tileEl._t : null };
      void_.setPointerCapture(e.pointerId);
    });
    void_.addEventListener("pointermove", (e: PointerEvent) => {
      if (!down) return;
      const dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (!down.moved && Math.abs(dx) + Math.abs(dy) > 4) {
        down.moved = true;
        void_.classList.add("drag");
      }
      if (down.moved) {
        userMoved = true;
        cam.x = down.cx - dx / cam.z;
        cam.y = down.cy - dy / cam.z;
        anim = null;
        dirty = true;
      }
    });
    const up = (): void => {
      if (down && !down.moved && down.tile) focusTile(down.tile);
      down = null;
      void_.classList.remove("drag");
    };
    void_.addEventListener("pointerup", up);
    void_.addEventListener("pointercancel", up);
    void_.addEventListener(
      "wheel",
      (e: WheelEvent) => {
        if ((e.target as any).closest && (e.target as any).closest(".lw-side")) return;
        e.preventDefault();
        const r = void_.getBoundingClientRect();
        const mouse = e.deltaMode !== 0 || (Number.isInteger(e.deltaY) && Math.abs(e.deltaY) >= 50 && e.deltaX === 0);
        if (e.ctrlKey || e.metaKey || mouse) zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX - r.left, e.clientY - r.top);
        else {
          cam.x += e.deltaX / cam.z;
          cam.y += e.deltaY / cam.z;
          anim = null;
          dirty = true;
        }
      },
      { passive: false },
    );
    void_.addEventListener("keydown", (e: KeyboardEvent) => {
      const k = e.key;
      if (k === "f" || k === "F") fitAll(true);
      else if (k === "+" || k === "=") zoomAt(1.25, W() / 2, H() / 2);
      else if (k === "-") zoomAt(0.8, W() / 2, H() / 2);
      else if (k === "Escape") {
        unfollow();
        fitAll(true);
      } else if (k.indexOf("Arrow") === 0) {
        const d = 80 / cam.z;
        if (k === "ArrowLeft") cam.x -= d;
        if (k === "ArrowRight") cam.x += d;
        if (k === "ArrowUp") cam.y -= d;
        if (k === "ArrowDown") cam.y += d;
        dirty = true;
      } else return;
      e.preventDefault();
    });
    $("lw-in").addEventListener("click", () => zoomAt(1.3, W() / 2, H() / 2));
    $("lw-out").addEventListener("click", () => zoomAt(1 / 1.3, W() / 2, H() / 2));
    $("lw-fit").addEventListener("click", () => {
      unfollow();
      userMoved = false;
      fitAll(true);
    });
    $("lw-back").addEventListener("click", () => {
      unfollow();
      fitAll(true);
    });
    document.querySelectorAll("[data-lwf]").forEach((b: any) =>
      b.addEventListener("click", () => {
        troubleOnly = b.getAttribute("data-lwf") === "problems";
        document.querySelectorAll("[data-lwf]").forEach((x: any) => x.setAttribute("aria-pressed", String(x === b)));
        fitAll(true);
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
    mini.addEventListener("click", (e: MouseEvent) => {
      const map = (mini as any)._map;
      if (!map) return;
      const r = mini.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * mini.width;
      const y = ((e.clientY - r.top) / r.height) * mini.height;
      setCam({ x: (x - map.ox) / map.s, y: (y - map.oy) / map.s, z: cam.z }, true);
    });
    window.addEventListener("resize", () => (dirty = true));
    try {
      new MutationObserver(() => (dirty = true)).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    } catch (e) {
      /* ignore */
    }
    document.addEventListener("fullscreenchange", () => setTimeout(() => fitAll(false), 60));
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
    fitAll(false);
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
      if (!locked && tick % 400 === 200 && tiles.size < 12) {
        add();
        if (!userMoved && !follow) fitAll(true);
      }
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
      if (!userMoved && !follow) setTimeout(() => fitAll(false), 30);
      return;
    }
    started = true;
    requestAnimationFrame(frame);
    const j = await getJSON(API);
    if (j && j.sample) {
      startSamples(9, "Sample visitors");
    } else if (!j || !j.plan || !j.plan.live_watch) lock(j);
    else {
      if (!(j.recordings || []).length && !j.plan.used) {
        $("lw-emptyt").textContent = "Recording is not on yet";
        $("lw-emptys").textContent = "Turn it on in your app, then visitors appear here live.";
        $("lw-setup").classList.remove("hidden");
      }
      await refreshLive();
      fitAll(false);
      connect();
      setInterval(() => liveOn && refreshLive(), 15000);
    }
    count();
    setTimeout(() => fitAll(false), 50);
    void_.focus({ preventScroll: true });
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
    if (!recs.length && !plan.used) return renderSetup(j);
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
      meter.appendChild(mk("span", "", Math.min(plan.used, plan.limit) + " of " + plan.limit.toLocaleString() + " this month"));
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
      row.appendChild(mk("td", "rc-route", r.entry || "/"));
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
      " or later: npm install @genclass/runtime@beta. GenClass records no visitor in the EU, the UK, Switzerland or Quebec. If the app asks visitors for consent anywhere else, leave watch off and call GenClass.runtime.watch.start() once they agree. Mark anything private with data-genclass-mask. Change nothing else."
    );
  }
  function renderSetup(j: any): void {
    const runtime = j.runtime || "0.3.0-beta.9";
    const box = mk("section", "blk first rc-setup");
    const h = mk("div", "blk-h");
    h.appendChild(mk("h2", "", "Turn on recording"));
    h.appendChild(mk("span", "aside", "One line in your app"));
    box.appendChild(h);
    box.appendChild(mk("p", "", "Add watch: true next to your project key. Each visit is then recorded for Recordings and Live Watch, with typed text hidden."));
    const acts = mk("div", "acts");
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
    box.appendChild(mk("pre", "", code + "\n\n<!-- or on the script tag -->\ndata-watch=\"on\""));
    box.appendChild(mk("p", "fine", "Needs @genclass/runtime " + runtime + " or later. GenClass records no visitor in the EU, the UK, Switzerland or Quebec."));
    body.appendChild(box);
  }
  function renderSampleList(): void {
    body.appendChild(mk("div", "rc-note", "Sample recordings, made up to show the player."));
    const recs = [0, 1, 2, 3, 4].map((i) => ({ rec: "s" + i, started: new Date(Date.now() - (i + 1) * 3_600_000).toISOString(), entry: ["/", "/winter", "/products/:id", "/sale", "/"][i], device: i % 3 === 1 ? "mobile" : "desktop", country: ["CA", "US", "GB", "CA", "DE"][i], city: ["Toronto", "Chicago", "Manchester", "Montr\u00e9al", "Munich"][i], pages: 1 + (i % 3), dur_ms: 60000 + i * 17000, flags: i === 2 ? 1 : 0 }));
    const blk = mk("section", "blk first");
    blk.appendChild(renderList(recs, (r: any) => openPlayer(r, Number(r.rec.slice(1)))));
    body.appendChild(blk);
  }

  // the player
  const player = $("rc-player");
  const stage = $("rc-stage");
  let pl: { ev: any[][]; dur: number; cur: number; idx: number; playing: boolean; screen: Screen; speed: number; skip: boolean; last: number } | null = null;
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
  async function openPlayer(r: any, sample: number | null): Promise<void> {
    closePlayer();
    player.classList.add("on");
    openRec = sample === null ? r.rec : null;
    const del = $("rc-del");
    del.classList.toggle("hidden", openRec === null);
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
    holder.setAttribute("data-dev", r.device || "desktop");
    holder.style.position = "relative";
    holder.appendChild(dev);
    stage.appendChild(holder);
    let ev: any[][] = [];
    if (sample !== null) ev = sampleEvents(sample);
    else for (const c of await loadChunks(r.rec, 0)) for (const e of c.ev) ev.push(e);
    // every stylesheet the recording sent, so a jump to a later page still has the ones it names by key
    screen.mirror.learn(ev);
    if (!player.classList.contains("on")) return;
    const dur = ev.length ? ev[ev.length - 1]![1] : 0;
    const sp = document.querySelector('#rc-speed [aria-pressed="true"]') as any;
    pl = { ev, dur, cur: 0, idx: 0, playing: true, screen, speed: Number(sp && sp.getAttribute("data-sp")) || 2, skip: $("rc-idle").getAttribute("aria-pressed") === "true", last: performance.now() };
    const fitP = (): void => {
      const sw = stage.clientWidth - 48, sh = stage.clientHeight - 48;
      const s = Math.min(sw / screen.w, sh / screen.h, 1.2);
      screen.fit(Math.max(120, screen.w * s));
    };
    screen.onSize = fitP;
    (pl as any).fit = fitP;
    marks();
    seek(0);
    fitP();
    playBtn(true);
    requestAnimationFrame(tickPlayer);
  }
  function marks(): void {
    const box = $("rc-mks");
    box.textContent = "";
    if (!pl || !pl.dur) return;
    for (const e of pl.ev) {
      const cls = e[0] === "C" ? "c" : e[0] === "S" ? "s" : e[0] === "F" ? "f" : "";
      if (!cls) continue;
      const m = mk("div", "mk " + cls);
      m.style.left = (e[1] / pl.dur) * 100 + "%";
      if (cls === "f") m.title = FLAG[e[2]] || "Flag";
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
    $("rc-time").textContent = fmt(pl.cur) + " / " + fmt(pl.dur);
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
      while (pl.idx < pl.ev.length && pl.ev[pl.idx]![1] <= next) pl.screen.apply(pl.ev[pl.idx++]!, false);
      pl.cur = Math.min(next, pl.dur);
      if (pl.cur >= pl.dur) {
        pl.playing = false;
        playBtn(false);
      }
      ui();
    }
    requestAnimationFrame(tickPlayer);
  }
  function closePlayer(): void {
    player.classList.remove("on");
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
    if (!player.classList.contains("on")) return;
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
}

/**
 * The client as the page runs it. Wrangler bundles with esbuild's keepNames, which wraps named functions and classes
 * in a module-level __name() helper (test/bundle.test.ts): inside the serialised source that helper is this local one,
 * which leaves every function as it is.
 */
export const WATCH_JS = `(function(__name){(${source(watchClient)})();})(function(t){return t;});`;
