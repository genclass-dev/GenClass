// Cluks's button and panel on the GenClass app's pages in the Shopify admin (src/shopify/pages.ts puts them on Home,
// Dashboard and Settings): "Ask Cluks" at the bottom right opens a side panel where the store's owner asks about their
// store (POST /shopify/api/cluks, src/shopify/cluks.ts). Above the chat it shows what Cluks found in the store's
// recordings (GET /shopify/api/cluks/insights); Home shows the same cards in its own section (ckInsights).
//
// Invariants:
// - Text from the server and the model goes in with textContent only; every element is built here.
// - An action is a card with Approve and Cancel; nothing runs before Approve. Approve does only its kind's one thing:
//   change_settings sends PUT /shopify/api/settings with the checked settings; open_dashboard goes to this app's own
//   Dashboard page with a view name and a recording id that match fixed patterns; open_shopify opens only an address on
//   this store's own admin (https://<shop>/admin/...) at the top of the admin; developer_prompt copies text;
//   security_check and add_to_account call this app's own routes. Every call carries a fresh session token (gcApi).
// - The conversation lives in this tab's sessionStorage, per store. Storage that throws is not used.
// - Never throws into the page. Needs API_JS (gcApi, gcToast, gcEl, CFG) before it. Imports nothing.

const ICON = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M4 3h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H9.4l-3.7 3.1A.6.6 0 0 1 4.7 16.6V14H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm0 1.5a.5.5 0 0 0-.5.5v7c0 .3.2.5.5.5h2.2v2.2l2.6-2.2H16a.5.5 0 0 0 .5-.5V5a.5.5 0 0 0-.5-.5z"/></svg>`;
const CLOSE = `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M5.3 4.2 10 8.9l4.7-4.7 1.1 1.1-4.7 4.7 4.7 4.7-1.1 1.1-4.7-4.7-4.7 4.7-1.1-1.1 4.7-4.7-4.7-4.7z"/></svg>`;

/** The button and the panel, as HTML. `mark`: GenClass's mark, for the panel's header. */
export function storeCluksHtml(mark: string): string {
  return `<button class="ck-b" type="button" id="ck-b" aria-expanded="false" aria-controls="ck">${ICON}<span>Ask Cluks</span></button>
<section class="ck" id="ck" role="dialog" aria-modal="false" aria-labelledby="ck-h" hidden>
<header class="ck-h"><span class="ck-av">${mark}</span><div class="ck-t"><h2 id="ck-h">Cluks</h2><p>Knows your store, your shoppers and Shopify</p></div><button class="ck-tx" type="button" id="ck-new" hidden>New chat</button><button class="ck-x" type="button" id="ck-x" aria-label="Close Cluks">${CLOSE}</button></header>
<div class="ck-log" id="ck-log" aria-live="polite" data-genclass-mask></div>
<form class="ck-f" id="ck-f"><textarea id="ck-q" rows="2" maxlength="800" aria-label="Ask Cluks" placeholder="Ask about your store"></textarea><div class="ck-row"><p>Cluks asks before it changes anything.</p><button class="gc-btn" type="submit" id="ck-send">Send</button></div></form>
</section>`;
}

/** Styles in the admin's look (Polaris's spacing, radius and type). */
export const STORE_CLUKS_CSS = `
.ck-b{position:fixed;right:16px;bottom:16px;z-index:40;display:inline-flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:10px 16px;font:inherit;font-weight:650;background:#303030;color:#fff;cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,.18),inset 0 1px 0 rgba(255,255,255,.2)}
.ck-b:hover{background:#1a1a1a}
.ck-b[aria-expanded=true]{display:none}
.ck{position:fixed;top:12px;right:12px;bottom:12px;z-index:41;width:400px;max-width:calc(100vw - 24px);display:flex;flex-direction:column;background:#fff;border-radius:12px;box-shadow:0 8px 28px rgba(0,0,0,.2),0 0 0 1px rgba(0,0,0,.06);overflow:hidden}
.ck[hidden],.ck [hidden]{display:none!important}
@media (min-width:1100px){body.ck-on{padding-right:424px}body.ck-on .gc-frame{width:calc(100% - 424px)}body.ck-on .gc-load{right:424px}}
.ck-h{display:flex;align-items:center;gap:10px;padding:12px 10px 12px 14px;border-bottom:1px solid var(--line)}
.ck-av{display:inline-flex;align-items:center;justify-content:center;width:32px;height:32px;border-radius:8px;background:#0c0e12;color:#fff;flex:none}
.ck-t{flex:1;min-width:0}.ck-t h2{margin:0;font-size:14px;font-weight:650;line-height:20px}.ck-t p{margin:0;color:var(--sub);font-size:12px}
.ck-tx{border:0;background:none;font:inherit;color:#005bd3;cursor:pointer;padding:4px 6px;border-radius:6px}.ck-tx:hover{background:#f1f1f1}
.ck-x{border:0;background:none;color:var(--sub);cursor:pointer;padding:6px;border-radius:8px;display:inline-flex}.ck-x:hover{background:#f1f1f1;color:var(--ink)}
.ck-log{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:12px;overscroll-behavior:contain}
.ck-hi p{margin:0;color:var(--sub);line-height:20px}.ck-hi p+p{margin-top:6px}
.ck-sug{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin-top:12px}
.ck-sug button{border:1px solid var(--line);background:#fff;border-radius:8px;padding:6px 10px;font:inherit;text-align:left;cursor:pointer;color:var(--ink)}.ck-sug button:hover{background:#f7f7f7}
.ck-m{line-height:20px;overflow-wrap:anywhere}.ck-m p{margin:0}.ck-m p+p,.ck-m p+ul,.ck-m ul+p{margin-top:8px}.ck-m ul{margin:0;padding-left:18px}.ck-m li+li{margin-top:3px}
.ck-m code{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;background:#f1f1f1;border-radius:4px;padding:1px 4px}
.ck-m.you{align-self:flex-end;max-width:86%;background:#f1f1f1;border-radius:12px 12px 4px 12px;padding:8px 12px;white-space:pre-wrap}
.ck-m.wait{color:var(--sub)}.ck-m.err{color:var(--bad)}
.ck-a{border:1px solid var(--line);border-radius:10px;padding:12px}
.ck-a b{display:block;font-weight:650}.ck-a p{margin:4px 0 0;color:var(--sub)}
.ck-a .row{display:flex;gap:8px;margin-top:10px}.ck-a .st{margin-top:8px;color:var(--sub)}.ck-a .st.ok{color:#0c5132}.ck-a .st.no{color:var(--bad)}
.ck-a pre{margin:8px 0 0;font:12px/18px ui-monospace,SFMono-Regular,Menlo,monospace;background:#f7f7f7;border-radius:8px;padding:8px 10px;white-space:pre-wrap;max-height:220px;overflow:auto}
.ck-f{border-top:1px solid var(--line);padding:10px 12px}
.ck-f textarea{width:100%;box-sizing:border-box;min-height:44px;max-height:140px;resize:none;font:inherit;font-size:14px;border:1px solid #8a8a8a;border-radius:8px;padding:8px 10px}
.ck-f textarea:focus{outline:2px solid #005bd3;outline-offset:-1px;border-color:transparent}
.ck-row{display:flex;align-items:center;gap:10px;margin-top:8px}.ck-row p{flex:1;margin:0;font-size:12px;color:var(--sub)}
.ck-ins{display:flex;flex-direction:column;gap:10px}
.ck-ins-k{margin:0;font-size:12px;font-weight:650;color:#0c5132}
.ck-ins-h{margin:0;font-size:15px;font-weight:650;line-height:22px}
.ck-ins-i{margin:0;color:var(--sub)}
.ck-ic{border:1px solid var(--line);border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:6px;background:#fff}
.ck-ic-t{display:flex;gap:8px;align-items:flex-start}.ck-ic-t b{flex:1;line-height:20px}
.ck-tag{font-size:11px;font-weight:650;border-radius:6px;padding:1px 6px;white-space:nowrap;background:#ebebeb}
.ck-tag.high{background:var(--badbg);color:var(--bad)}.ck-tag.medium{background:var(--warnbg);color:var(--warn)}
.ck-ic p{margin:0}.ck-l{display:block;font-size:12px;font-weight:650;color:var(--sub)}
.ck-pg{font:12px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--sub)}
.ck-ev{color:var(--sub);font-size:12px}
.ck-w{display:flex;gap:10px;flex-wrap:wrap;font-size:12px}.ck-w a{color:#005bd3}
.ck-ins-f{margin:0;font-size:12px;color:var(--sub);display:flex;gap:8px;align-items:center}
.ck-sep{border:0;border-top:1px solid var(--line);margin:2px 0}
@media (max-width:560px){.ck{top:0;right:0;bottom:0;left:0;width:auto;max-width:none;border-radius:0}.ck-f textarea{font-size:16px}}
`;

/** The panel's script, and ckInsights for Home's own section. */
export const STORE_CLUKS_JS = `
(function(){
  var b = document.getElementById("ck-b"), box = document.getElementById("ck"), log = document.getElementById("ck-log"), form = document.getElementById("ck-f"), q = document.getElementById("ck-q");
  if (!b || !box || !log || !form || !q) return;
  var send = document.getElementById("ck-send"), fresh = document.getElementById("ck-new"), KEY = "gc-cluks:" + CFG.shop;
  var KINDS = { change_settings: 1, open_dashboard: 1, open_shopify: 1, developer_prompt: 1, security_check: 1, add_to_account: 1 };
  var S = { open: false, dock: true, turns: [] }, ready = null, busy = false, ins = null, had = false;
  // docked: on the Live view the panel is a layer beside the screens, open unless the owner hid it (src/shopify/live-ui.ts)
  var dock = box.classList.contains("dock"), scroller = document.getElementById("ck-body") || log;
  try { var saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); if (saved && Array.isArray(saved.turns)) { S = { open: !!saved.open, dock: saved.dock !== false, turns: saved.turns.slice(-30) }; had = true; } } catch (e) {}
  function save(){ try { sessionStorage.setItem(KEY, JSON.stringify({ open: S.open, dock: S.dock, turns: S.turns.slice(-30) })); } catch (e) {} }
  var el = gcEl;
  function dashUrl(view, rec){
    if (!/^[a-z-]{1,20}$/.test(view || "")) return null;
    var u = "/shopify/dashboard" + CFG.query + "&view=" + view;
    if (rec) { if (!/^[A-Za-z0-9_-]{1,64}$/.test(rec)) return null; u += "&rec=" + encodeURIComponent(rec); }
    return u;
  }
  // the embed's state in the live theme, as App Bridge says it (no scope needed); null when it cannot tell
  function embedOn(){
    try {
      if (!(window.shopify && shopify.app && shopify.app.extensions)) return Promise.resolve(null);
      return shopify.app.extensions().then(function(list){
        var on = false, seen = false;
        (list || []).forEach(function(x){ if (x.type !== "theme_app_extension") return; seen = true; (x.activations || []).forEach(function(a){ if (a.handle === "genclass" && a.status === "active") on = true; }); });
        return seen ? on : null;
      }).catch(function(){ return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  function inline(p, text){ String(text).split("\`").forEach(function(part, i){ if (!part) return; if (i % 2) p.appendChild(el("code", null, part)); else p.appendChild(document.createTextNode(part)); }); }
  function rich(node, text){
    var ul = null;
    String(text || "").split("\\n").forEach(function(l){
      if (/^\\s*[-*] /.test(l)) { if (!ul) { ul = el("ul"); node.appendChild(ul); } var li = el("li"); inline(li, l.replace(/^\\s*[-*] /, "")); ul.appendChild(li); return; }
      ul = null; if (!l.trim()) return; var p = el("p"); inline(p, l); node.appendChild(p);
    });
  }
  function copy(text){
    try { if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(function(){ return true; }, function(){ return legacy(text); }); } catch (e) {}
    return Promise.resolve(legacy(text));
  }
  function legacy(text){ try { var t = el("textarea"); t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select(); var ok = document.execCommand("copy"); t.remove(); return ok; } catch (e) { return false; } }

  function card(a){
    var c = el("div", "ck-a"); c.appendChild(el("b", null, a.title)); if (a.detail) c.appendChild(el("p", null, a.detail));
    if (a.kind === "developer_prompt" && a.prompt) c.appendChild(el("pre", null, a.prompt));
    if (!a.state) {
      var row = el("div", "row"), yes = el("button", "gc-btn", a.approve || "Approve"), no = el("button", "gc-btn sec", "Cancel");
      yes.type = no.type = "button";
      yes.addEventListener("click", function(){ approve(a, yes, no); });
      no.addEventListener("click", function(){ a.state = "cancelled"; save(); draw(); });
      row.appendChild(yes); row.appendChild(no); c.appendChild(row);
    } else {
      var word = a.state === "done" ? "Done" : a.state === "cancelled" ? "Cancelled" : "Not done";
      c.appendChild(el("p", "st " + (a.state === "done" ? "ok" : a.state === "failed" ? "no" : ""), word + (a.note ? ": " + a.note : ".")));
    }
    return c;
  }

  function hello(){
    var h = el("div", "ck-hi");
    if (dock) {
      h.appendChild(el("p", null, "Ask about any shopper on the left, the visit that is playing, or a fix."));
      var dk = el("div", "ck-sug");
      ["What is this shopper doing?", "Why do shoppers leave without buying?", "What should I fix first?"].forEach(function(t){ var s = el("button", null, t); s.type = "button"; s.addEventListener("click", function(){ ask(t); }); dk.appendChild(s); });
      h.appendChild(dk); return h;
    }
    h.appendChild(el("p", null, "Hi, I'm Cluks. I know what GenClass saw on " + CFG.name + ", what your recordings show, and how Shopify works."));
    h.appendChild(el("p", null, "Ask me anything about your store. I can also change GenClass's settings or open the right place in Shopify, and nothing changes until you approve it."));
    var sug = el("div", "ck-sug");
    (CFG.firstEvent ? ["How is my store doing?", "What should I fix first?", "Why do shoppers leave without buying?", "Is my store fast on phones?"] : ["How do I turn GenClass on?", "What will GenClass find on my store?", "Will GenClass slow my store down?"]).forEach(function(t){
      var s = el("button", null, t); s.type = "button"; s.addEventListener("click", function(){ ask(t); }); sug.appendChild(s);
    });
    h.appendChild(sug); return h;
  }

  function draw(){
    log.textContent = "";
    if (ins) { log.appendChild(ins); log.appendChild(el("hr", "ck-sep")); }
    if (ready === false) { log.appendChild(el("p", "ck-m wait", "Cluks is not set up on this server yet.")); q.disabled = true; if (send) send.disabled = true; return; }
    if (!S.turns.length) log.appendChild(hello());
    S.turns.forEach(function(t){
      if (t.r === "you") { log.appendChild(el("div", "ck-m you", t.t)); return; }
      var m = el("div", "ck-m" + (t.err ? " err" : "")); rich(m, t.t); log.appendChild(m);
      (t.actions || []).forEach(function(a){ log.appendChild(card(a)); });
    });
    if (busy) log.appendChild(el("p", "ck-m wait", "Looking at your store..."));
    if (fresh) fresh.hidden = !S.turns.length;
    if (dock) { if (S.turns.length) scroller.scrollTop = scroller.scrollHeight; }
    else log.scrollTop = S.turns.length ? log.scrollHeight : 0;
  }

  function history(){
    var out = [];
    S.turns.forEach(function(t){
      if (t.err) return;
      if (t.r === "you") { out.push({ role: "user", content: t.t }); return; }
      var notes = (t.actions || []).map(function(a){ return "(" + (a.state === "done" ? "Approved and done" : a.state === "cancelled" ? "The owner cancelled" : a.state === "failed" ? "Approved, but it failed" : "Not answered yet") + ": " + a.title + ")"; });
      out.push({ role: "assistant", content: [t.t].concat(notes).join("\\n") });
    });
    return out.slice(-10);
  }

  function ask(text){
    text = String(text || "").trim(); if (!text || busy || ready === false) return;
    var past = history();
    S.turns.push({ r: "you", t: text.slice(0, 800) }); busy = true; save(); draw(); q.value = "";
    var live = window.gcLive, view = live ? live.view() : new URLSearchParams(location.search).get("view"), watching = live ? live.context() : null;
    embedOn().then(function(on){
      return gcApi("/shopify/api/cluks", "POST", { question: text.slice(0, 800), history: past, page: { kind: CFG.kind, view: view }, embed: on, watching: watching });
    }).then(function(j){
      busy = false;
      if (j.ready === false) { ready = false; S.turns.pop(); save(); draw(); return; }
      if (!j.reply) { S.turns.push({ r: "cluks", err: true, t: j.why === "limit" ? "Your store has used today's answers from Cluks. Ask again tomorrow, or get more a day on the Plan page." : j.why === "busy" ? "Cluks is busy today. Ask again tomorrow." : "Cluks could not answer that. Try again in a moment." }); save(); draw(); return; }
      S.turns.push({ r: "cluks", t: j.reply, actions: (j.actions || []).filter(function(a){ return KINDS[a.kind]; }).slice(0, 3) }); save(); draw();
    }, function(e){
      busy = false;
      S.turns.push({ r: "cluks", err: true, t: /too many/.test(String(e && e.message)) ? "That was a lot of questions in a minute. Wait a moment, then ask again." : "Cluks could not answer that. Try again in a moment." });
      save(); draw();
    });
  }

  function done(a, note){ a.state = "done"; a.note = note || ""; save(); draw(); }
  function failed(a, e){ a.state = "failed"; a.note = (e && e.message) || "it did not work"; save(); draw(); }
  function approve(a, yes, no){
    try {
      if (!KINDS[a.kind]) return;
      if (a.kind === "open_dashboard") {
        // on the Live view the visit plays right there, beside Cluks
        if (window.gcLive && a.rec) { if (gcLive.play(a.rec, a.at, "the visit Cluks picked")) done(a, "playing on the left"); return; }
        if (window.gcLive && /^(live|recordings|heat)$/.test(a.view || "")) { gcLive.show(a.view); done(a, "on the left"); return; }
        var u = dashUrl(a.view, a.rec); if (!u) return; a.state = "done"; save(); location.href = u; return;
      }
      if (a.kind === "open_shopify") {
        if (typeof a.url !== "string" || a.url.indexOf("https://" + CFG.shop + "/admin/") !== 0) return;
        a.state = "done"; save(); window.open(a.url, "_top"); return;
      }
      if (a.kind === "developer_prompt") { copy(String(a.prompt || "")).then(function(ok){ if (ok) { gcToast("Copied"); done(a, "copied. Send it to your developer"); } else done(a, "select the text above and copy it"); }); return; }
      yes.disabled = no.disabled = true; yes.textContent = "Working...";
      if (a.kind === "change_settings") {
        var s = a.settings || {}, body = {};
        ["mode", "visual", "watch", "analytics", "mask"].forEach(function(k){ if (k in s) body[k] = s[k]; });
        gcApi("/shopify/api/settings", "PUT", body).then(function(j){
          done(a, j.pushed ? "saved. Your store has it on its next page load" : "saved. It reaches your store the next time Shopify lets GenClass update it");
          if (CFG.kind === "settings") setTimeout(function(){ location.reload(); }, 900);
        }, function(e){ failed(a, e); });
        return;
      }
      if (a.kind === "security_check") {
        gcApi("/shopify/api/security", "POST").then(function(j){
          var f = j.findings || [], now = f.filter(function(x){ return x.band === "Act now"; });
          done(a, !f.length ? "no known security holes in what your store shows" : now.length ? now.length + " to fix now and " + (f.length - now.length) + " to watch. The list is on Home" : f.length + " to watch, none urgent. The list is on Home");
        }, function(e){ failed(a, e); });
        return;
      }
      if (a.kind === "add_to_account") {
        var w = window.open("about:blank", "_blank");
        gcApi("/shopify/api/connect", "POST").then(function(j){ if (w) w.location.href = j.url; else window.open(j.url, "_blank"); done(a, "finish on genclass.dev, in the new tab"); }, function(e){ if (w) w.close(); failed(a, e); });
      }
    } catch (e) {}
  }

  // what Cluks found in the store's recordings: the same cards in the panel and in Home's section
  var insP = null;
  function insights(refresh){
    if (!CFG.firstEvent) return Promise.resolve(null);
    if (!insP || refresh) insP = gcApi("/shopify/api/cluks/insights" + (refresh ? "?refresh=1" : ""), "GET").catch(function(e){ return { ok: false, error: e && e.message }; });
    return insP;
  }
  function cards(j, onAgain){
    var d = el("div", "ck-ins");
    if (!j || !j.ok) { d.appendChild(el("p", "ck-m wait", (j && j.error) || "Cluks could not read your recordings this time.")); return d; }
    var list = j.suggestions || [];
    if (!j.visits) { d.appendChild(el("p", "ck-m wait", "No recordings yet. Once shoppers come, Cluks goes through their visits and tells you what to fix.")); return d; }
    if (j.few) { d.appendChild(el("p", "ck-m wait", "Cluks looks for patterns once your store has 10 recorded visits from the last 30 days. It has " + j.visits + " so far.")); return d; }
    d.appendChild(el("p", "ck-ins-k", list.length ? "Cluks found " + list.length + " thing" + (list.length === 1 ? "" : "s") + " to change" : "Cluks found nothing to change"));
    if (j.headline) d.appendChild(el("p", "ck-ins-h", j.headline));
    if (j.intro) d.appendChild(el("p", "ck-ins-i", j.intro));
    list.forEach(function(x, n){
      var c = el("div", "ck-ic"), t = el("div", "ck-ic-t");
      t.appendChild(el("b", null, x.title)); t.appendChild(el("span", "ck-tag " + x.impact, x.impact + " impact")); c.appendChild(t);
      if (x.page) c.appendChild(el("p", "ck-pg", x.page));
      var now = el("p"); now.appendChild(el("span", "ck-l", "What shoppers do now")); now.appendChild(document.createTextNode(x.now)); c.appendChild(now);
      var fix = el("p"); fix.appendChild(el("span", "ck-l", "The fix in Shopify")); fix.appendChild(document.createTextNode(x.fix)); c.appendChild(fix);
      if (x.evidence) c.appendChild(el("p", "ck-ev", x.evidence));
      // at most two visits, each opening the Live view where it plays at its moment beside Cluks
      var ex = (x.examples && x.examples.length ? x.examples : (x.recordings || []).map(function(r){ return { rec: r, at: 0 }; })).slice(0, 2);
      if (ex.length) {
        var w = el("p", "ck-w"); w.appendChild(el("span", null, "Watch it happen:"));
        ex.forEach(function(e, i){ if (!/^[0-9a-f]{16}$/.test(e.rec || "")) return; var a = el("a", null, "Visit " + (i + 1) + (e.at ? " at " + Math.floor(e.at / 60000) + ":" + String(Math.floor(e.at / 1000) % 60).padStart(2, "0") : "")); a.href = "/shopify/live" + CFG.query + "&fix=" + n + "&rec=" + e.rec + "&at=" + Math.max(0, Math.round(Number(e.at) || 0)); w.appendChild(a); });
        c.appendChild(w);
      }
      d.appendChild(c);
    });
    var f = el("p", "ck-ins-f", "From " + j.visits + " recorded visits" + (j.from ? ", " + String(j.from).slice(0, 10) + " to " + String(j.to).slice(0, 10) : "") + ".");
    if (onAgain) { var again = el("button", "ck-tx", "Run again"); again.type = "button"; again.addEventListener("click", onAgain); f.appendChild(again); }
    d.appendChild(f);
    return d;
  }
  function loadIns(refresh){
    if (!CFG.firstEvent) return;
    var wait = el("div", "ck-ins"); wait.appendChild(el("p", "ck-m wait", "Going through your store's recordings. The first time takes about a minute."));
    ins = wait; draw();
    insights(refresh).then(function(j){ ins = j && j.ok && j.visits ? cards(j, function(){ loadIns(true); }) : null; draw(); });
  }
  window.ckInsights = { load: insights, cards: cards };

  function show(on, quiet){
    if (dock) S.dock = !!on; else S.open = !!on; save(); box.hidden = !on; b.setAttribute("aria-expanded", on ? "true" : "false");
    if (dock) document.body.classList.toggle("lv-shut", !on); else document.body.classList.toggle("ck-on", !!on);
    if (on) {
      draw();
      if (ready === null) gcApi("/shopify/api/cluks", "GET").then(function(j){ ready = !!j.ready; draw(); }, function(){});
      if (!ins && !dock && CFG.firstEvent && CFG.kind !== "home") loadIns(false);
      if (!quiet) try { q.focus({ preventScroll: true }); } catch (e) {}
    } else if (!quiet) { try { b.focus({ preventScroll: true }); } catch (e) {} }
  }
  b.addEventListener("click", function(){ show(true); });
  var x = document.getElementById("ck-x"); if (x) x.addEventListener("click", function(){ show(false); });
  if (fresh) fresh.addEventListener("click", function(){ S.turns = []; save(); draw(); try { q.focus(); } catch (e) {} });
  box.addEventListener("keydown", function(e){ if (e.key === "Escape") { e.stopPropagation(); show(false); } });
  form.addEventListener("submit", function(e){ e.preventDefault(); ask(q.value); });
  q.addEventListener("keydown", function(e){ if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(q.value); } });
  window.gcCluks = { open: function(){ show(true); }, ask: function(t){ show(true); ask(t); } };
  if (dock) show(S.dock, true); else if (S.open) show(true, true);
})();
`;
