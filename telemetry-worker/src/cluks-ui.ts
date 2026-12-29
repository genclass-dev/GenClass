// Cluks's button and panel on every signed-in page of the Studio frame (src/studio.ts puts them in when the page has
// an organization and a person): "Ask Cluks", fixed at the bottom right in the dashboard's own button style, opens a
// full-height side panel where a person asks about GenClass or their account (POST /api/cluks, src/cluks.ts). On an
// app's dashboard the panel also shows what Cluks found in the app's recordings (src/cluks-insights.ts), and opens by
// itself once per page on Recordings, Live Watch or the Heatmap when it found something.
//
// Invariants:
// - Text from the server and the model is inserted with textContent only; the panel builds every element itself.
// - An action is a card with Approve and Cancel; nothing runs before Approve. Approve sends exactly the request the
//   server proposed, and only when its kind, method and address match the fixed list here (KINDS), to the route the
//   dashboard uses for it, with the page's own session (same origin: the browser adds the Origin the route checks).
//   Opening a page goes only to a path on this site under /account.
// - The conversation lives in this tab's sessionStorage (it survives opening a page Cluks proposed, and goes when the
//   tab closes), never an agent link: that is shown once and kept nowhere. Storage that throws is simply not used.
// - Never throws into the page: every lookup is null-checked and every handler runs in try/catch.
// Imports nothing: src/studio.ts imports it.

/** The button and the panel, as HTML. `ic` draws one of the frame's icons. */
export function cluksHtml(ic: (name: "message" | "x", size: number) => string): string {
  return `<button class="btn ck-b" type="button" id="ck-b" aria-expanded="false" aria-controls="ck" data-tour="60|Cluks|Ask anything about GenClass or your apps. Cluks can also set things up for you, and nothing changes until you approve it.">${ic("message", 15)}<span>Ask Cluks</span></button>
<section class="ck" id="ck" role="dialog" aria-modal="false" aria-labelledby="ck-h" hidden>
<header class="ck-h"><div class="ck-t"><h2 id="ck-h">Cluks</h2><p>Your GenClass helper</p></div><button class="btn sm text" type="button" id="ck-new" hidden>New chat</button><button class="sb-x" type="button" id="ck-x" aria-label="Close Cluks">${ic("x", 16)}</button></header>
<div class="ck-log" id="ck-log" aria-live="polite" data-genclass-mask></div>
<form class="ck-f" id="ck-f"><textarea id="ck-q" rows="2" maxlength="800" aria-label="Ask Cluks" placeholder="Ask about GenClass or your apps"></textarea><div class="ck-row"><p>Cluks asks before it changes anything.</p><button class="btn sm" type="submit" id="ck-send">Send</button></div></form>
</section>`;
}

/** The button's and the panel's styles (square, the frame's tokens, no gradient). */
export const CLUKS_CSS = `
/* room under the page's last line for the button */
#main{padding-bottom:64px}
.ck-b{position:fixed;right:20px;bottom:20px;z-index:75;min-height:40px;padding:0 16px;box-shadow:var(--shadow-m)}
.ck-b[aria-expanded=true]{display:none}
.ck{position:fixed;right:20px;bottom:20px;z-index:76;width:400px;max-width:calc(100vw - 32px);height:min(620px,calc(100vh - 96px));display:flex;flex-direction:column;background:var(--ovl);border:1px solid var(--ovl-b);box-shadow:var(--shadow-l)}
.ck[hidden],.ck [hidden]{display:none}
.ck-h{display:flex;align-items:center;gap:8px;padding:14px 12px 12px 18px;border-bottom:1px solid var(--rule)}
.ck-t{flex:1;min-width:0}
.ck-t h2{font-family:var(--display);font-weight:var(--hw);letter-spacing:var(--htrack);font-size:19px;line-height:1.2}
.ck-t p{font-size:12.5px;color:var(--ink3)}
.ck-log{flex:1;overflow-y:auto;padding:16px 18px;display:flex;flex-direction:column;gap:14px;overscroll-behavior:contain}
.ck-hi p{font-size:14px;color:var(--ink2);line-height:1.55}
.ck-hi p+p{margin-top:6px}
.ck-sug{display:flex;flex-direction:column;align-items:flex-start;gap:6px;margin-top:14px}
.ck-sug .btn{white-space:normal;text-align:left;justify-content:flex-start;line-height:1.35;padding-top:6px;padding-bottom:6px}
.ck-m{font-size:14px;line-height:1.55;overflow-wrap:anywhere}
.ck-m p+p,.ck-m p+ul,.ck-m ul+p{margin-top:8px}
.ck-m ul{padding-left:18px}
.ck-m li+li{margin-top:3px}
.ck-m code{font:12.5px var(--mono);background:var(--code);border:1px solid var(--rule);padding:0 4px}
.ck-m.you{align-self:flex-end;max-width:86%;background:var(--s200);border:1px solid var(--rule2);padding:8px 12px;white-space:pre-wrap}
.ck-m.wait{color:var(--ink3)}
.ck-m.err{color:var(--warn)}
.ck-a{border:1px solid var(--rule2);background:var(--panel);padding:12px 14px}
.ck-a b{display:block;font-size:13.5px;font-weight:600;line-height:1.4}
.ck-a p{font-size:13px;color:var(--ink2);margin-top:3px;line-height:1.5}
.ck-a .row{margin-top:10px}
.ck-a .st{font-size:13px;margin-top:8px;color:var(--ink2)}
.ck-a .st.ok{color:var(--accent);background:none;border:0}
.ck-a .st.no{color:var(--warn)}
.ck-a pre{margin-top:8px;font:12px/1.5 var(--mono);background:var(--code);border:1px solid var(--rule);padding:8px 10px;white-space:pre-wrap;word-break:break-all}
.ck-f{border-top:1px solid var(--rule);padding:12px 14px 12px}
.ck-f textarea{min-height:44px;max-height:140px;resize:none;font-size:14px}
.ck-row{display:flex;align-items:center;gap:10px;margin-top:8px}
.ck-row p{flex:1;font-size:12px;color:var(--ink3)}
@media (max-width:560px){
  .ck-b{right:16px;bottom:16px}
  .ck{right:16px;left:16px;bottom:16px;width:auto;max-width:none;height:calc(100dvh - 88px)}
  .ck-f textarea{font-size:16px}
}
/* the side panel: full height on the right, the page moves over (narrow windows: over the page) */
body.ck-side .ck{top:0;right:0;bottom:0;left:auto;height:100vh;height:100dvh;width:420px;max-width:100vw;border-width:0 0 0 1px;box-shadow:none;z-index:70}
body.ck-side.ck-on .sb-shell{margin-right:420px}
@media (max-width:1100px){body.ck-side.ck-on .sb-shell{margin-right:0}body.ck-side .ck{box-shadow:var(--shadow-l)}}
.ck-ins{display:flex;flex-direction:column;gap:12px;padding-bottom:6px;border-bottom:1px solid var(--rule)}
.ck-ins-k{font-size:12px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--accent)}
.ck-ins-h{font-family:var(--display);font-weight:var(--hw);font-size:18px;line-height:1.3}
.ck-ins-i{font-size:13.5px;color:var(--ink2);line-height:1.55}
.ck-ic{border:1px solid var(--rule2);background:var(--panel);padding:12px 14px;display:flex;flex-direction:column;gap:7px}
.ck-ic-t{display:flex;gap:8px;align-items:flex-start}.ck-ic-t b{flex:1;font-size:14px;line-height:1.4}
.ck-tag{font-size:11px;font-weight:600;padding:1px 6px;border:1px solid currentColor;white-space:nowrap}
.ck-tag.high{color:var(--warn)}.ck-tag.medium{color:var(--ink2)}.ck-tag.low{color:var(--ink3)}
.ck-ic p{font-size:13px;line-height:1.55;color:var(--ink2)}.ck-ic .ck-pg{font:12px var(--mono);color:var(--ink3)}
.ck-l{display:block;font-size:11.5px;font-weight:600;color:var(--ink);margin-bottom:1px}
.ck-ev{font-size:12.5px!important;color:var(--ink3)!important}
.ck-w{display:flex;flex-wrap:wrap;gap:6px 12px;font-size:13px}.ck-w a{color:var(--accent)}
.ck-ins-f{font-size:12px;color:var(--ink3);display:flex;gap:8px;align-items:center;flex-wrap:wrap}
@media print{.ck-b,.ck{display:none!important}}
`;

/** The panel's behaviour. Runs after the frame's script (COPY_JS's copyBtn and el are defined). */
export const CLUKS_JS = `
(function(){
  var b = document.getElementById("ck-b"), box = document.getElementById("ck"), log = document.getElementById("ck-log"), form = document.getElementById("ck-f"), q = document.getElementById("ck-q");
  if (!b || !box || !log || !form || !q) return;
  var send = document.getElementById("ck-send"), fresh = document.getElementById("ck-new"), KEY = "gc-cluks";
  // what Approve may send: the kind, its method and the address of the route the dashboard uses for it
  var KINDS = {
    create_app: { m: "POST", re: /^\\/api\\/account\\/projects$/ },
    rename_app: { m: "PATCH", re: /^\\/api\\/account\\/projects\\/[0-9a-f]{16}$/ },
    make_agent_link: { m: "POST", re: /^\\/api\\/account\\/projects\\/[0-9a-f]{16}\\/link$/ },
    start_move: { m: "POST", re: /^\\/api\\/account\\/projects\\/[0-9a-f]{16}\\/move$/ },
    set_email_reports: { m: "POST", re: /^\\/api\\/account\\/report$/ },
    open_page: { go: /^\\/account(?:[\\/?#][A-Za-z0-9\\/_?=&#.%-]*)?$/ }
  };
  var S = { open: false, turns: [] }, ready = null, busy = false;
  try { var saved = JSON.parse(sessionStorage.getItem(KEY) || "null"); if (saved && Array.isArray(saved.turns)) S = { open: !!saved.open, turns: saved.turns.slice(-30) }; } catch (e) {}
  // an agent link is never written down: it is shown once, from memory
  function save(){ try { sessionStorage.setItem(KEY, JSON.stringify({ open: S.open, turns: S.turns.slice(-30) }, function(k, v){ return k === "link" ? undefined : v; })); } catch (e) {} }
  function appId(){ var m = /^\\/account\\/apps\\/([0-9a-f]{16})$/.exec(location.pathname); return m ? m[1] : null; }

  // the answer's text: paragraphs, lines that start with "- " as a list, \`code\` as code; all by textContent
  function inline(p, text){
    String(text).split("\`").forEach(function(part, i){ if (!part) return; if (i % 2) p.appendChild(el("code", "", part)); else p.appendChild(document.createTextNode(part)); });
  }
  function rich(node, text){
    var ul = null;
    String(text || "").split("\\n").forEach(function(l){
      if (/^\\s*[-*] /.test(l)) { if (!ul) { ul = el("ul"); node.appendChild(ul); } var li = el("li"); inline(li, l.replace(/^\\s*[-*] /, "")); ul.appendChild(li); return; }
      ul = null; if (!l.trim()) return; var p = el("p"); inline(p, l); node.appendChild(p);
    });
  }
  function status(a){ return a.state === "done" ? "Done" : a.state === "cancelled" ? "Cancelled" : a.state === "failed" ? "Not done" : ""; }

  function card(a){
    var c = el("div", "ck-a"); c.appendChild(el("b", "", a.title)); if (a.detail) c.appendChild(el("p", "", a.detail));
    if (!a.state) {
      var row = el("div", "row"), yes = el("button", "btn sm", a.approve || "Approve"), no = el("button", "btn sm ghost", "Cancel");
      yes.type = no.type = "button";
      yes.addEventListener("click", function(){ approve(a, c, yes, no); });
      no.addEventListener("click", function(){ a.state = "cancelled"; save(); draw(); });
      row.appendChild(yes); row.appendChild(no); c.appendChild(row);
    } else {
      var note = a.kind === "make_agent_link" && a.state === "done" && !a.link ? "the link was shown once, when it was made" : a.note;
      c.appendChild(el("p", "st " + (a.state === "done" ? "ok" : a.state === "failed" ? "no" : ""), status(a) + (note ? ": " + note : ".")));
      if (a.link) { var pre = el("pre", "", a.link); c.appendChild(pre); var r2 = el("div", "row"); r2.appendChild(copyBtn(function(){ return a.link; }, "the agent link", function(){ return pre; })); c.appendChild(r2); }
      if (a.open) { var r3 = el("div", "row"), o = el("a", "btn sm ghost", "Open it"); o.href = a.open; r3.appendChild(o); c.appendChild(r3); }
    }
    return c;
  }

  function hello(){
    var h = el("div", "ck-hi");
    h.appendChild(el("p", "", "Ask me about GenClass, your dashboard or your apps."));
    h.appendChild(el("p", "", "I can also set things up for you, like a new app or a coding agent link. Nothing changes until you approve it."));
    var sug = el("div", "ck-sug");
    (appId() ? ["How is this app doing?", "What should I fix first?", "What does Live Watch show?"] : ["What does GenClass do?", "How do I add GenClass to my app?", "Send my reports every week"]).forEach(function(t){
      var s = el("button", "btn sm ghost", t); s.type = "button"; s.addEventListener("click", function(){ ask(t); }); sug.appendChild(s);
    });
    h.appendChild(sug); return h;
  }

  var ins = null;
  function draw(){
    log.textContent = "";
    if (ins) log.appendChild(ins);
    if (ready === false) { log.appendChild(el("p", "ck-m wait", "Cluks is not set up on this server.")); q.disabled = true; if (send) send.disabled = true; if (fresh) fresh.hidden = true; return; }
    if (!S.turns.length && !ins) log.appendChild(hello());
    S.turns.forEach(function(t){
      if (t.r === "you") { log.appendChild(el("div", "ck-m you", t.t)); return; }
      var m = el("div", "ck-m" + (t.err ? " err" : "")); rich(m, t.t); log.appendChild(m);
      (t.actions || []).forEach(function(a){ log.appendChild(card(a)); });
    });
    if (busy) log.appendChild(el("p", "ck-m wait", "Thinking..."));
    if (fresh) fresh.hidden = !S.turns.length;
    log.scrollTop = ins && !S.turns.length ? 0 : log.scrollHeight;
  }

  // what the server gets of the conversation: the person's words, and Cluks's with what became of each card
  function history(){
    var out = [];
    S.turns.forEach(function(t){
      if (t.err) return;
      if (t.r === "you") { out.push({ role: "user", content: t.t }); return; }
      var notes = (t.actions || []).map(function(a){ return "(" + (a.state === "done" ? "Approved and done" : a.state === "cancelled" ? "The person cancelled" : a.state === "failed" ? "Approved, but it failed" : "Not answered yet") + ": " + a.title + ")"; });
      out.push({ role: "assistant", content: [t.t].concat(notes).join("\\n") });
    });
    return out.slice(-10);
  }

  function post(url, method, body){
    return fetch(url, { method: method, credentials: "same-origin", headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(body || {}) }).then(function(r){
      if (r.status === 204) return {};
      return r.json().catch(function(){ return {}; }).then(function(j){ if (!r.ok) { var e = new Error((j && j.error) || ("HTTP " + r.status)); e.status = r.status; throw e; } return j; });
    });
  }

  function ask(text){
    text = String(text || "").trim(); if (!text || busy || ready === false) return;
    var past = history();
    S.turns.push({ r: "you", t: text.slice(0, 800) }); busy = true; save(); draw(); q.value = "";
    post("/api/cluks", "POST", { question: text.slice(0, 800), history: past, page: { path: location.pathname, view: location.hash.slice(1) || null } }).then(function(j){
      busy = false;
      if (j.ready === false) { ready = false; S.turns.pop(); save(); draw(); return; }
      if (!j.reply) { S.turns.push({ r: "cluks", err: true, t: j.why === "limit" ? "You have asked Cluks a lot today. Ask again tomorrow." : j.why === "busy" ? "Cluks is busy today. Ask again tomorrow." : "Cluks could not answer that. Try again in a moment." }); save(); draw(); return; }
      S.turns.push({ r: "cluks", t: j.reply, actions: (j.actions || []).slice(0, 3) }); save(); draw();
    }, function(e){
      busy = false;
      S.turns.push({ r: "cluks", err: true, t: e && e.status === 429 ? "That was a lot of questions in a minute. Wait a moment, then ask again." : e && e.status === 401 ? "You were signed out. Sign in again, then ask." : "Cluks could not answer that. Try again in a moment." });
      save(); draw();
    });
  }

  function approve(a, c, yes, no){
    try {
      var k = KINDS[a.kind]; if (!k) return;
      if (k.go) {
        if (typeof a.go !== "string" || !k.go.test(a.go)) return;
        a.state = "done"; save();
        var u = new URL(a.go, location.origin);
        if (u.pathname === location.pathname && u.search === location.search && u.hash) { location.hash = u.hash; draw(); } else location.href = u.pathname + u.search + u.hash;
        return;
      }
      var rq = a.request; if (!rq || rq.method !== k.m || !k.re.test(rq.url)) return;
      yes.disabled = no.disabled = true; yes.textContent = "Working...";
      post(rq.url, rq.method, rq.body).then(function(j){
        a.state = "done";
        if (a.kind === "create_app" && j.project) { a.note = "the app is in your account"; a.open = "/account/apps/" + j.project.id + "#connect"; }
        else if (a.kind === "rename_app" && j.project) { a.note = "it is called " + j.project.name + " now"; if (appId() === j.project.id) ["hname", "pname"].forEach(function(id){ var n = document.getElementById(id); if (n) n.textContent = j.project.name; }); }
        else if (a.kind === "make_agent_link" && j.dashboardUrl) { a.note = "copy the link now. It is shown once and should stay out of your code"; a.link = j.dashboardUrl; }
        else if (a.kind === "start_move" && j.pending) { a.note = "GenClass emailed " + j.pending.to + ". The app moves when they accept"; }
        else if (a.kind === "set_email_reports") { a.note = j.next ? "the next report goes out " + String(j.next).slice(0, 16).replace("T", " ") + " UTC" : "saved"; }
        save(); draw();
      }, function(e){ a.state = "failed"; a.note = (e && e.message) || "it did not work"; save(); draw(); });
    } catch (e) {}
  }

  function show(on){
    S.open = !!on; save(); box.hidden = !on; b.setAttribute("aria-expanded", on ? "true" : "false");
    document.body.classList.toggle("ck-on", !!on);
    if (on) {
      draw();
      if (ready === null) fetch("/api/cluks", { credentials: "same-origin", headers: { accept: "application/json" } }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){ if (j) { ready = !!j.ready; draw(); } }, function(){});
      try { q.focus({ preventScroll: true }); } catch (e) {}
    } else { try { b.focus({ preventScroll: true }); } catch (e) {} }
  }
  b.addEventListener("click", function(){ show(true); });
  var x = document.getElementById("ck-x"); if (x) x.addEventListener("click", function(){ show(false); });
  if (fresh) fresh.addEventListener("click", function(){ S.turns = []; save(); draw(); try { q.focus(); } catch (e) {} });
  box.addEventListener("keydown", function(e){ if (e.key === "Escape") { e.stopPropagation(); show(false); } });
  form.addEventListener("submit", function(e){ e.preventDefault(); ask(q.value); });
  q.addEventListener("keydown", function(e){ if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(q.value); } });
  // close: the tour hides the panel for its walk; resume: the side panel it hid comes back when the walk ends
  var held = false;
  window.gcCluks = { open: function(){ show(true); }, close: function(){ held = S.open && document.body.classList.contains("ck-side"); show(false); }, resume: function(){ if (held) { held = false; show(true); } } };
  if (S.open) show(true);
  // suggestions from recordings: the side panel opens by itself the first time the person opens Recordings, Live Watch
  // or the Heatmap, and Cluks says what it found in the project's recordings (src/cluks-insights.ts)
  var insUrl = document.body.getAttribute("data-ck-ins");
  document.body.classList.add("ck-side");
  if (insUrl) {
    var asked = false, opened = false, view = location.hash.slice(1), WATCH = /^(recordings|live|heat)$/;
    var setIns = function(node){ ins = node; draw(); log.scrollTop = 0; };
    var note = function(t){ var d = el("div", "ck-ins"); d.appendChild(el("p", "ck-ins-k", "Cluks")); d.appendChild(el("p", "ck-m wait", t)); return d; };
    var render = function(j){
      if (!j || !j.ok) { setIns(note((j && j.error) || "Cluks could not read your recordings this time.")); return; }
      var list = j.suggestions || [], d = el("div", "ck-ins");
      if (!j.visits) { setIns(note("No recordings yet. Once visitors come, Cluks goes through them and tells you what to fix.")); return; }
      if (j.few) { setIns(note("Cluks looks for patterns once an app has 10 recordings from the last 30 days. This one has " + j.visits + " so far.")); return; }
      d.appendChild(el("p", "ck-ins-k", list.length ? "Cluks found " + list.length + " suggestion" + (list.length === 1 ? "" : "s") : "Cluks found nothing to change"));
      if (j.headline) d.appendChild(el("p", "ck-ins-h", j.headline));
      if (j.intro) d.appendChild(el("p", "ck-ins-i", j.intro));
      list.forEach(function(x){
        var c = el("div", "ck-ic"), t = el("div", "ck-ic-t");
        t.appendChild(el("b", null, x.title)); t.appendChild(el("span", "ck-tag " + x.impact, x.impact + " impact")); c.appendChild(t);
        if (x.page) c.appendChild(el("p", "ck-pg", x.page));
        var now = el("p"); now.appendChild(el("span", "ck-l", "What visitors do now")); now.appendChild(document.createTextNode(x.now)); c.appendChild(now);
        var fix = el("p"); fix.appendChild(el("span", "ck-l", "The fix")); fix.appendChild(document.createTextNode(x.fix)); c.appendChild(fix);
        if (x.evidence) c.appendChild(el("p", "ck-ev", x.evidence));
        if (x.recordings && x.recordings.length) {
          var w = el("p", "ck-w"); w.appendChild(el("span", null, "Watch it happen:"));
          x.recordings.forEach(function(r, i){ var a = el("a", null, "Recording " + (i + 1)); a.href = location.pathname + "?rec=" + encodeURIComponent(r) + "#recordings"; w.appendChild(a); });
          c.appendChild(w);
        }
        d.appendChild(c);
      });
      var f = el("p", "ck-ins-f", "From " + j.visits + " recordings" + (j.from ? ", " + j.from + " to " + j.to : "") + ".");
      var again = el("button", "btn sm text", "Run again"); again.type = "button";
      again.addEventListener("click", function(){ load(true); }); f.appendChild(again); d.appendChild(f);
      setIns(d);
      // it opens by itself once per page, only with something to show, and only while the person is on those views
      if (list.length && !opened && WATCH.test(view)) { opened = true; show(true); }
    };
    var load = function(refresh){
      asked = true;
      setIns(note("Going through your recordings to find what gets in your visitors' way. The first time takes about a minute."));
      fetch(insUrl + (refresh ? "?refresh=1" : ""), { credentials: "same-origin", headers: { accept: "application/json" } })
        .then(function(r){ return r.json(); }).then(render, function(){ render(null); });
    };
    // the dashboard says which view it shows (gc:view, src/pages.ts); the address's hash covers the first load
    var onView = function(v){
      try { view = String(v || ""); if (WATCH.test(view) && !asked) load(false); } catch (e) {}
    };
    document.addEventListener("gc:view", function(e){ onView(e && e.detail); });
    window.addEventListener("hashchange", function(){ onView(location.hash.slice(1)); }); onView(location.hash.slice(1));
    b.addEventListener("click", function(){ if (!asked) load(false); });
  }
})();
`;
