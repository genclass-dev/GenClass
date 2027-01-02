// The Live view of the GenClass app in a Shopify store's admin (the owner's request, 2026-12-18): the store's Live Watch
// screens fill the page (the dashboard's own view, framed at /dashboard/<secret>?embed=shopify&focus=watch#live), and
// Cluks sits beside them as a layer. Cluks has already gone through the store's recordings (src/cluks-insights.ts): it
// walks the owner through one fix at a time, plays the one or two visits that show it right there at the moment it
// happens, says the fix in Shopify's terms with a button to the right place, and answers questions about whatever is on
// screen (src/shopify/cluks-ui.ts, docked).
//
// Invariants:
// - Text from the server and the model goes in with textContent only; every element is built here.
// - The frame is this site's own dashboard (same origin): the layer only sets its address's hash to a fixed view name
//   and asks its player to open a recording id that matches /^[0-9a-f]{16}$/ (window.__gcWatch, src/watch-ui.ts); when
//   that is not there yet it loads the dashboard's own ?rec= link instead.
// - The theme editor opens only at https://<this store>/admin/themes/current/editor with a template from a fixed list.
// - What the owner marked fixed or skipped lives in this browser's localStorage, per store and per set of suggestions.
// - Never throws into the page. Needs API_JS and STORE_CLUKS_JS before it. Imports nothing.

const CLOSE = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M5.3 4.2 10 8.9l4.7-4.7 1.1 1.1-4.7 4.7 4.7 4.7-1.1 1.1-4.7-4.7-4.7 4.7-1.1-1.1 4.7-4.7-4.7-4.7z"/></svg>`;
const ICON = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 3h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9.4l-3.7 3.1A.6.6 0 0 1 4.7 16.6V14H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 1.5a.5.5 0 0 0-.5.5v7c0 .3.2.5.5.5h2.2v2.2l2.6-2.2H16a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5z"/></svg>`;

/** The stage and the layer (Cluks docked), as HTML. `src`: the framed dashboard's address, or null when it moved. */
export function liveHtml(mark: string, src: string | null, name: string): string {
  const stage = src
    ? `<div class="lv-load" aria-hidden="true"><span class="lv-ring"></span>Opening your live screens</div><iframe class="lv-frame" id="dash" title="Live Watch for ${name}" data-src="${src}" allow="clipboard-write"></iframe>`
    : `<div class="lv-gone"><p><b>This dashboard moved</b></p><p>This store's private dashboard link was replaced outside Shopify, so it no longer opens here. Write to support@genclass.dev from your store's email address and we will put it back.</p></div>`;
  return `<div class="lv-stage" id="lv-stage">${stage}</div>
<button class="ck-b lv-pill" type="button" id="ck-b" aria-expanded="true" aria-controls="ck">${ICON}<span>Cluks</span><span class="lv-pc" id="lv-pc"></span></button>
<section class="ck dock" id="ck" role="complementary" aria-labelledby="ck-h">
<header class="ck-h"><span class="ck-av">${mark}</span><div class="ck-t"><h2 id="ck-h">Cluks</h2><p id="lv-sub">Watching your store with you</p></div><button class="ck-tx" type="button" id="ck-new" hidden>New chat</button><button class="ck-x" type="button" id="ck-x" aria-label="Hide Cluks">${CLOSE}</button></header>
<div class="lv-now" id="lv-now"></div>
<div class="ck-body" id="ck-body"><div class="lv-flow" id="lv-flow" aria-live="polite"></div><div class="ck-log" id="ck-log" aria-live="polite" data-genclass-mask></div></div>
<form class="ck-f" id="ck-f"><textarea id="ck-q" rows="2" maxlength="800" aria-label="Ask Cluks" placeholder="Ask about what you see"></textarea><div class="ck-row"><p>Cluks asks before it changes anything.</p><button class="gc-btn" type="submit" id="ck-send">Send</button></div></form>
</section>`;
}

/** The page's own styles; Cluks's panel styles (STORE_CLUKS_CSS) come with every admin page. */
export const LIVE_CSS = `
html,body{height:100%;overflow:hidden}
body{background:#0b0d11}
.lv-stage{position:fixed;top:0;left:0;bottom:0;right:424px;transition:right .25s ease}
.lv-frame{position:absolute;inset:0;width:100%;height:100%;border:0;display:block;opacity:0;transition:opacity .2s ease}
.lv-frame.in{opacity:1}
.lv-load{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:10px;color:#616161;font-weight:550}
.lv-ring{width:16px;height:16px;border-radius:50%;border:2px solid #d4d4d4;border-top-color:#303030;animation:lvr .8s linear infinite}
@keyframes lvr{to{transform:rotate(360deg)}}
.lv-gone{color:#e9ebf1;max-width:420px;margin:80px auto;padding:0 16px}.lv-gone p{margin:0 0 6px}
body.lv-shut .lv-stage{right:0}
.ck.dock{top:12px;right:12px;bottom:12px;width:400px;z-index:30}
.ck.dock .ck-body{flex:1;overflow-y:auto;overscroll-behavior:contain;display:flex;flex-direction:column}
.ck.dock .ck-log{flex:none;overflow:visible;padding-top:4px}
.ck.dock .ck-log:empty{display:none}
.ck.dock .ck-t p{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lv-pill{display:none}
body.lv-shut .lv-pill{display:inline-flex}
.lv-pc{font-weight:550;opacity:.75}
.lv-now{display:flex;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--line);background:#f7f7f7;font-size:12px;color:var(--sub);min-height:20px}
.lv-now b{color:var(--ink);font-weight:650}
.lv-now .dot{width:7px;height:7px;border-radius:50%;background:#29845a;flex:none;box-shadow:0 0 0 3px rgba(41,132,90,.18)}
.lv-now .dot.rec{background:#c70a24;box-shadow:0 0 0 3px rgba(199,10,36,.15)}
.lv-now .sp{flex:1}
.lv-now button{border:0;background:none;font:inherit;font-weight:550;color:#005bd3;cursor:pointer;padding:2px 4px;border-radius:6px}.lv-now button:hover{background:#ebebeb}
.lv-flow{padding:14px;display:flex;flex-direction:column;gap:12px}
.lv-k{margin:0;font-size:12px;color:var(--sub)}
.lv-head{margin:0;font-size:15px;font-weight:650;line-height:22px}
.lv-steps{display:flex;align-items:center;gap:6px}
.lv-steps .n{font-size:12px;font-weight:650;color:var(--ink);margin-right:4px}
.lv-steps button{width:22px;height:22px;border-radius:50%;border:1px solid #c9c9c9;background:#fff;font:600 11px/1 inherit;color:var(--sub);cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}
.lv-steps button.on{border-color:#303030;background:#303030;color:#fff}
.lv-steps button.done{border-color:#29845a;background:#cdfee1;color:#0c5132}
.lv-steps button.skip{border-style:dashed}
.lv-card{border:1px solid var(--line);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px;background:#fff;box-shadow:0 1px 0 rgba(0,0,0,.04)}
.lv-t{display:flex;gap:8px;align-items:flex-start}.lv-t b{flex:1;font-size:14px;line-height:20px}
.lv-sec{display:flex;flex-direction:column;gap:4px}
.lv-sec>span{font-size:12px;font-weight:650;color:var(--sub)}
.lv-sec p{margin:0}
.lv-ex{display:flex;flex-direction:column;gap:6px}
.lv-x{display:flex;gap:10px;align-items:flex-start;width:100%;text-align:left;border:1px solid var(--line);border-radius:10px;background:#fff;padding:8px 10px;font:inherit;color:var(--ink);cursor:pointer}
.lv-x:hover{background:#f7f7f7}
.lv-x.on{border-color:#303030;box-shadow:0 0 0 1px #303030 inset}
.lv-x i{flex:none;width:28px;height:28px;border-radius:50%;background:#303030;color:#fff;display:inline-flex;align-items:center;justify-content:center;font-style:normal}
.lv-x.on i{background:#c70a24}
.lv-x .w{display:block;font-weight:650}.lv-x .d{display:block;color:var(--sub)}
.lv-acts{display:flex;gap:8px;flex-wrap:wrap}
.lv-ev{margin:0;font-size:12px;color:var(--sub)}
.lv-foot{display:flex;gap:8px;align-items:center;border-top:1px solid var(--line);padding-top:10px}
.lv-foot .sp{flex:1}
.lv-msg{border:1px solid var(--line);border-radius:12px;padding:14px;background:#fff}
.lv-msg p{margin:0}.lv-msg p+p{margin-top:6px}.lv-msg .gc-btn{margin-top:10px}
.lv-wait{display:flex;gap:10px;align-items:center;color:var(--sub)}
.lv-spin{width:14px;height:14px;border-radius:50%;border:2px solid #d4d4d4;border-top-color:#303030;animation:lvs 1s linear infinite;flex:none}
@keyframes lvs{to{transform:rotate(360deg)}}
.lv-hint{margin:0;color:var(--sub);font-size:12px}
@media (max-width:900px){.lv-stage{right:0}.ck.dock{top:auto;left:8px;right:8px;bottom:8px;width:auto;height:62vh}}
@media (prefers-reduced-motion:reduce){.lv-stage{transition:none}.lv-spin,.lv-ring{animation:none}.lv-frame{transition:none}}
`;

/** The layer's workflow and the frame's control. */
export const LIVE_JS = `
(function(){
  var flow = document.getElementById("lv-flow"), now = document.getElementById("lv-now"), sub = document.getElementById("lv-sub"), pc = document.getElementById("lv-pc"), f = document.getElementById("dash");
  if (!flow) return;
  var el = gcEl, base = f ? (f.getAttribute("data-src") || f.getAttribute("src") || "").split("#")[0] : "", KEY = "gc-live:" + CFG.shop;
  var data = null, st = { made: "", i: 0, done: {}, skip: {} }, playing = null, view = "live", busy = false;
  function load(made){ try { var s = JSON.parse(localStorage.getItem(KEY) || "null"); if (s && s.made === made) st = { made: made, i: Number(s.i) || 0, done: s.done || {}, skip: s.skip || {} }; else st = { made: made, i: 0, done: {}, skip: {} }; } catch (e) { st = { made: made, i: 0, done: {}, skip: {} }; } }
  function save(){ try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} }
  function clock(ms){ var s = Math.max(0, Math.round((ms || 0) / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); }
  function day(iso){ try { return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" }); } catch (e) { return String(iso || "").slice(0, 10); } }

  // ---- the frame: Live Watch, or one visit playing
  function win(){ try { return f && f.contentWindow; } catch (e) { return null; } }
  // the dashboard's player is a layer of its own (src/watch-ui.ts): closed with its own close button
  function closePlayer(){ try { var w = win(), x = w && w.document.getElementById("rc-close"), p = w && w.document.getElementById("rc-player"); if (x && p && p.classList.contains("on")) x.click(); } catch (e) {} }
  function show(v){
    if (!/^[a-z-]{1,20}$/.test(v || "")) return;
    view = v; if (v !== "recordings") { playing = null; closePlayer(); }
    try { var w = win(); if (w && w.location && w.location.pathname.indexOf("/dashboard/") === 0) w.location.hash = v; else if (f) f.src = base + "#" + v; } catch (e) { if (f) f.src = base + "#" + v; }
    bar(); draw();
  }
  function play(rec, at, label){
    if (!f || !/^[0-9a-f]{16}$/.test(rec || "")) return false;
    playing = { rec: rec, at: Math.max(0, Number(at) || 0), label: label || "" }; view = "recordings";
    try {
      var w = win();
      if (w && w.__gcWatch && typeof w.__gcWatch.play === "function") { w.location.hash = "recordings"; w.__gcWatch.play(rec, playing.at); }
      else f.src = base + "&rec=" + rec + "#recordings";
    } catch (e) { f.src = base + "&rec=" + rec + "#recordings"; }
    bar(); draw();
    return true;
  }
  function bar(){
    now.textContent = "";
    if (playing) {
      now.appendChild(el("span", "dot rec")); var t = el("span"); t.appendChild(el("b", null, "Playing " + (playing.label || "a visit"))); t.appendChild(document.createTextNode(playing.at ? " from " + clock(Math.max(0, playing.at - 3000)) : "")); now.appendChild(t);
    } else if (view === "live") { now.appendChild(el("span", "dot")); var l = el("span"); l.appendChild(el("b", null, "Live")); l.appendChild(document.createTextNode(": your shoppers' screens right now")); now.appendChild(l); }
    else { now.appendChild(el("span", "dot")); now.appendChild(el("span", null, view === "recordings" ? "Recordings" : view === "heat" ? "Heatmap" : view)); }
    now.appendChild(el("span", "sp"));
    if (view !== "live") { var b = el("button", null, "Back to live screens"); b.type = "button"; b.addEventListener("click", function(){ show("live"); }); now.appendChild(b); }
    else { var r = el("button", null, "All recordings"); r.type = "button"; r.addEventListener("click", function(){ show("recordings"); }); now.appendChild(r); }
  }
  // follow the dashboard when the owner moves around in it
  if (f) f.addEventListener("load", function(){
    try {
      var w = win();
      w.addEventListener("hashchange", function(){ var h = w.location.hash.slice(1); if (h && h !== view) { view = h; if (h !== "recordings") playing = null; bar(); draw(); } });
      // the owner closed the visit in the frame: the layer stops saying it plays
      var x = w.document.getElementById("rc-close"); if (x) x.addEventListener("click", function(){ if (playing) { playing = null; bar(); draw(); } });
    } catch (e) {}
  });

  // ---- the theme editor at the suggestion's page
  var TPL = [[/^\\/$/, "index", "home page"], [/^\\/(collections\\/[^/]+\\/)?products?\\//, "product", "product page"], [/^\\/collections\\/?$/, "list-collections", "collections list"], [/^\\/collections\\//, "collection", "collection page"], [/^\\/cart\\b/, "cart", "cart page"], [/^\\/search\\b/, "search", "search page"], [/^\\/pages\\//, "page", "page"], [/^\\/blogs\\/[^/]+\\/[^/]+/, "article", "blog post"], [/^\\/blogs\\//, "blog", "blog"]];
  function template(route){
    var r = String(route || "").toLowerCase().split(/[?#]/)[0].replace(/^\\/[a-z]{2}(-[a-z]{2})?(?=\\/|$)/, "") || "/";
    for (var i = 0; i < TPL.length; i++) if (TPL[i][0].test(r)) return { t: TPL[i][1], w: TPL[i][2] };
    return null;
  }
  function editor(t){ return "https://" + CFG.shop + "/admin/themes/current/editor" + (t ? "?template=" + t : ""); }

  // ---- the workflow
  function list(){ return (data && data.suggestions) || []; }
  function nextOpen(from){ var l = list(); for (var k = 1; k <= l.length; k++) { var j = (from + k) % l.length; if (!st.done[j] && !st.skip[j]) return j; } return -1; }
  function counts(){ var l = list(), d = 0; for (var i = 0; i < l.length; i++) if (st.done[i]) d++; return { all: l.length, done: d }; }
  function pill(){ var c = counts(); if (pc) pc.textContent = c.all ? c.done + " of " + c.all + " fixed" : ""; }
  function btn(text, cls, fn){ var b = el("button", "gc-btn" + (cls ? " " + cls : ""), text); b.type = "button"; b.addEventListener("click", function(){ try { fn(); } catch (e) {} }); return b; }
  function msg(lines, button){ var m = el("div", "lv-msg"); lines.forEach(function(t, i){ m.appendChild(el("p", i ? "gc-sub" : null, t)); }); if (button) m.appendChild(button); return m; }

  function draw(){
    flow.textContent = ""; pill();
    if (!CFG.firstEvent) {
      flow.appendChild(msg(["Turn on GenClass to see your shoppers here.", "Your theme needs the GenClass app embed switched on. One click opens your theme editor with it on. Press Save there, then open your store once."], btn("Turn on GenClass", "", function(){ window.open(CFG.activateUrl, "_top"); })));
      return;
    }
    if (busy || !data) { var w = el("div", "lv-msg"); var r = el("div", "lv-wait"); r.appendChild(el("span", "lv-spin")); r.appendChild(el("span", null, "Going through your store's recordings to find what gets in your shoppers' way. The first time takes about a minute.")); w.appendChild(r); flow.appendChild(w); flow.appendChild(el("p", "lv-hint", "Meanwhile, your shoppers are on the left, live.")); return; }
    if (!data.ok) { flow.appendChild(msg([data.error || "Cluks could not read your recordings this time.", "Try again in a moment."], btn("Try again", "sec", function(){ fetchIns(true); }))); return; }
    if (!data.visits) { flow.appendChild(msg(["No recordings yet.", "Once shoppers come, Cluks goes through their visits and walks you through what to fix, with the visits that show it. Recordings start for shoppers who allow analytics in your cookie banner."])); return; }
    if (data.few) { flow.appendChild(msg(["Cluks needs 10 recorded visits to find patterns. Your store has " + data.visits + " so far.", "Watch your shoppers live on the left in the meantime, or ask Cluks about any visit."])); return; }
    var l = list();
    if (sub) sub.textContent = "Went through " + data.visits + " visits" + (data.from ? ", " + day(data.from) + " to " + day(data.to) : "");
    if (!l.length) { flow.appendChild(msg(["Cluks found nothing to change in your recent visits.", "It looks again every day."], btn("Look again now", "sec", function(){ fetchIns(true); }))); return; }
    if (data.headline) flow.appendChild(el("p", "lv-head", data.headline));
    if (st.i >= l.length) st.i = 0;
    var c = counts();
    if (c.done === l.length) {
      flow.appendChild(msg(["You went through every fix Cluks found. " + c.done + " of " + l.length + " fixed.", "Cluks goes through new visits every day and tells you when it sees something new."], btn("Look again now", "sec", function(){ fetchIns(true); })));
    }
    // the steps
    var steps = el("div", "lv-steps"); steps.appendChild(el("span", "n", "Fix " + (st.i + 1) + " of " + l.length));
    l.forEach(function(x, i){ var b = el("button", (i === st.i ? "on " : "") + (st.done[i] ? "done" : st.skip[i] ? "skip" : ""), st.done[i] ? "\\u2713" : String(i + 1)); b.type = "button"; b.title = x.title; b.setAttribute("aria-label", "Fix " + (i + 1) + ": " + x.title + (st.done[i] ? " (fixed)" : "")); b.addEventListener("click", function(){ st.i = i; save(); draw(); }); steps.appendChild(b); });
    flow.appendChild(steps);
    var x = l[st.i], card = el("div", "lv-card");
    var t = el("div", "lv-t"); t.appendChild(el("b", null, x.title)); t.appendChild(el("span", "ck-tag " + x.impact, x.impact + " impact")); card.appendChild(t);
    if (x.page) card.appendChild(el("p", "ck-pg", x.page));
    var s1 = el("div", "lv-sec"); s1.appendChild(el("span", null, "What shoppers do now")); s1.appendChild(el("p", null, x.now)); card.appendChild(s1);
    var ex = (x.examples && x.examples.length ? x.examples : (x.recordings || []).map(function(r){ return { rec: r, at: 0, what: "" }; })).slice(0, 2);
    if (ex.length) {
      var s2 = el("div", "lv-sec"); s2.appendChild(el("span", null, ex.length === 1 ? "See it happen" : "See it happen in " + ex.length + " visits"));
      var box = el("div", "lv-ex");
      ex.forEach(function(e, i){
        var on = playing && playing.rec === e.rec;
        var b = el("button", "lv-x" + (on ? " on" : "")); b.type = "button";
        b.appendChild(el("i", null, on ? "\\u25A0" : "\\u25B6"));
        var tx = el("span"); tx.appendChild(el("span", "w", "Visit " + (i + 1) + (e.at ? " at " + clock(e.at) : "") + (on ? ", playing" : ""))); if (e.what) tx.appendChild(el("span", "d", e.what)); b.appendChild(tx);
        b.addEventListener("click", function(){ if (on) show("live"); else play(e.rec, e.at, "visit " + (i + 1) + " of fix " + (st.i + 1)); });
        box.appendChild(b);
      });
      s2.appendChild(box); card.appendChild(s2);
    }
    var s3 = el("div", "lv-sec"); s3.appendChild(el("span", null, "The fix in Shopify")); s3.appendChild(el("p", null, x.fix)); card.appendChild(s3);
    var acts = el("div", "lv-acts"), tp = template(x.page);
    acts.appendChild(btn(tp ? "Open the " + tp.w + " in the theme editor" : "Open the theme editor", "", function(){ window.open(editor(tp && tp.t), "_blank", "noopener"); }));
    acts.appendChild(btn("Write it up for my developer", "sec", function(){ if (window.gcCluks) gcCluks.ask("Write a note for my theme developer to fix this: " + x.title + (x.page ? " (on " + x.page + ")" : "") + "."); }));
    card.appendChild(acts);
    if (x.evidence) card.appendChild(el("p", "lv-ev", x.evidence));
    var foot = el("div", "lv-foot");
    foot.appendChild(btn(st.done[st.i] ? "Fixed" : "Mark as fixed", st.done[st.i] ? "sec" : "", function(){ st.done[st.i] = 1; delete st.skip[st.i]; var n = nextOpen(st.i); if (n >= 0) st.i = n; save(); if (playing) show("live"); else draw(); }));
    if (!st.done[st.i]) foot.appendChild(btn("Skip for now", "sec", function(){ st.skip[st.i] = 1; var n = nextOpen(st.i); if (n >= 0) st.i = n; save(); if (playing) show("live"); else draw(); }));
    foot.appendChild(el("span", "sp"));
    var ask = el("button", "ck-tx", "Ask about this"); ask.type = "button"; ask.addEventListener("click", function(){ var q = document.getElementById("ck-q"); if (q) { q.value = "About \\u201c" + x.title + "\\u201d: "; q.focus(); } }); foot.appendChild(ask);
    card.appendChild(foot);
    flow.appendChild(card);
  }

  function fetchIns(refresh){
    if (!CFG.firstEvent) { draw(); return; }
    busy = true; draw();
    gcApi("/shopify/api/cluks/insights" + (refresh ? "?refresh=1" : ""), "GET").then(function(j){
      busy = false; data = j; load(String(j.made || ""));
      // a link from Home: that fix, and its visit playing
      var fx = Number(asked.get("fix"));
      if (!refresh && asked.has("fix") && fx >= 0 && fx < list().length) { st.i = fx; save(); }
      draw();
    }, function(e){ busy = false; data = { ok: false, error: e && e.message }; draw(); });
  }
  var asked = new URLSearchParams(location.search), want = asked.get("rec");
  if (want && /^[0-9a-f]{16}$/.test(want) && f) {
    var at = Math.max(0, Number(asked.get("at")) || 0), go = function(){ try { if (win().__gcWatch) { play(want, at, asked.has("fix") ? "a visit of fix " + (Number(asked.get("fix")) + 1) : "a visit"); return true; } } catch (e) {} return false; };
    var started = false;
    f.addEventListener("load", function(){ if (started || !f.getAttribute("src")) return; started = true; var tries = 0, t = setInterval(function(){ if (go() || ++tries > 40) clearInterval(t); }, 250); });
  }

  window.gcLive = {
    play: play, show: show,
    context: function(){ var l = list(); return { rec: playing ? playing.rec : null, fix: l[st.i] ? l[st.i].title : null }; },
    view: function(){ return view; }
  };
  bar(); fetchIns(false);
})();
`;
