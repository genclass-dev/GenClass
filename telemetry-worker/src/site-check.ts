// The site check inside a new app (the owner, 2026-12-21: "type in your website, and instead of scanning it you end
// up making a GenClass app for it, and put the scan inside of the app"). genclass.dev's hero sends the address to
// /account/new?site=; the app is named after it, and its first page runs the page check on it here, under the ways
// to add GenClass (over them until 2026-12-29: it pushed the setup's Copy button off the first screen).
//
// Invariants:
// - The check is genclass.dev's own page check (genclass-site's scan worker, same origin): POST /api/scan starts one,
//   GET /api/scan/report?url= reads the last one. This module only shows what those answer; it sends nothing else.
// - It runs by itself once, when the app was just made from an address (?check= on the app's address, dropped from
//   the address bar right away); otherwise the page shows the last report, or a button.
// - Everything shown is set with textContent: nothing from the report becomes markup.

import { esc } from "./escape.js";

/** The card, for an app whose site is `host` (a public host name, cyber-detect.ts publicHost); `glass`: a pane (src/glass.ts). */
export function siteCheckCard(host: string, glass = false): string {
  const h = esc(host);
  return `<section class="sck${glass ? " gl" : ""}" id="sitecheck" data-site="${h}" aria-labelledby="sck-h">
<div class="sck-top"><h2 id="sck-h">Site check <span>${h}</span></h2><a class="sck-full" id="sck-full" href="/scan?url=${encodeURIComponent(host)}" target="_blank" rel="noopener">Full report</a></div>
<div class="sck-b" id="sck-b" aria-live="polite"><p class="sck-line">Load your site on a desktop and a phone, and score what a visitor gets.</p><button class="btn sm" type="button" id="sck-go">Check ${h}</button></div>
</section>`;
}

export const SITE_CHECK_CSS = `
.sck{border:1px solid var(--rule);background:var(--panel);padding:22px 24px}
.sck-top{display:flex;align-items:baseline;justify-content:space-between;gap:16px}
.sck-top h2{font-size:15px;font-weight:600;letter-spacing:0}
.sck-top h2 span{margin-left:8px;color:var(--ink3);font:400 13px/1 var(--mono)}
.sck-full{color:var(--ink2);font-size:13px;text-decoration:underline;text-underline-offset:3px;white-space:nowrap}
.sck-b{margin-top:14px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.sck-line{color:var(--ink2);font-size:14px}
.sck-run{display:grid;gap:10px;width:100%}
.sck-bar{height:2px;background:var(--rule2);overflow:hidden;position:relative}
.sck-bar i{position:absolute;inset:0 auto 0 0;width:30%;background:var(--accent);animation:sck-go 1.4s ease-in-out infinite}
@keyframes sck-go{from{transform:translateX(-100%)}to{transform:translateX(340%)}}
.sck-res{display:grid;grid-template-columns:auto 1fr;gap:6px 28px;width:100%;align-items:start}
.sck-score{padding-right:28px;border-right:1px solid var(--rule)}
.sck-num{display:flex;align-items:baseline;gap:4px}
.sck-score b{font:600 44px/1 var(--sans);letter-spacing:-.02em}
.sck-score span{color:var(--ink3);font-size:14px}
.sck-score small{display:block;margin-top:6px;color:var(--ink3);font-size:12px}
.sck-list{display:grid;gap:8px;margin:0;padding:0;list-style:none;min-width:0}
.sck-list li{display:grid;grid-template-columns:auto 1fr;gap:10px;align-items:baseline;font-size:14px;min-width:0}
.sck-sev{font:500 11px/1 var(--mono);text-transform:uppercase;letter-spacing:.04em;color:var(--ink3);min-width:64px}
.sck-sev.critical,.sck-sev.serious{color:var(--bad)}
.sck-list li span:last-child{overflow-wrap:anywhere}
.sck-note{grid-column:1/-1;color:var(--ink3);font-size:13px;margin-top:6px}
@media (max-width:560px){.sck{padding:18px}.sck-res{grid-template-columns:1fr}.sck-score{border-right:0;padding-right:0}}
@media (prefers-reduced-motion:reduce){.sck-bar i{animation:none;width:100%;opacity:.5}}
`;

export const SITE_CHECK_JS = `
(function(){
  var box = document.getElementById("sitecheck"); if (!box) return;
  var host = box.getAttribute("data-site"), body = document.getElementById("sck-b");
  function el(tag, cls, text){ var n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function clear(){ while (body.firstChild) body.removeChild(body.firstChild); }
  function button(label){ var b = el("button", "btn sm", label); b.type = "button"; b.addEventListener("click", run); return b; }
  function running(){
    clear();
    var r = el("div", "sck-run");
    r.appendChild(el("p", "sck-line", "Checking " + host + " on a desktop and a phone. This takes about a minute."));
    var bar = el("div", "sck-bar"); bar.appendChild(el("i")); r.appendChild(bar);
    body.appendChild(r);
  }
  function problem(msg){
    clear();
    body.appendChild(el("p", "sck-line", msg || "The check did not finish."));
    body.appendChild(button("Try again"));
  }
  function show(rep){
    clear();
    var res = el("div", "sck-res"), sc = el("div", "sck-score"), v = rep && rep.score ? rep.score.value : null;
    if (v == null) {
      body.appendChild(el("p", "sck-line", (rep && rep.incomplete && rep.incomplete.message) || "This check has no score."));
      body.appendChild(button("Check again"));
      return;
    }
    var wrap = el("div"), num = el("div", "sck-num");
    num.appendChild(el("b", null, String(v))); num.appendChild(el("span", null, "/100"));
    wrap.appendChild(num); wrap.appendChild(el("small", null, "Site score")); sc.appendChild(wrap); res.appendChild(sc);
    var top = (rep.top || []).slice(0, 3), list = el("ul", "sck-list");
    top.forEach(function(t){
      var li = el("li"); li.appendChild(el("span", "sck-sev " + String(t.severity || ""), String(t.severity || "")));
      li.appendChild(el("span", null, String(t.what || t.rule || "") + (t.count > 1 ? " (" + t.count + ")" : ""))); list.appendChild(li);
    });
    if (!top.length) list.appendChild(el("li", null, "Nothing cost this page points on its first load."));
    res.appendChild(list);
    var when = rep.scannedAt ? new Date(rep.scannedAt) : null;
    res.appendChild(el("p", "sck-note", (when && !isNaN(when) ? "Checked " + when.toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + ". " : "") + "Add GenClass to see what real visitors run into."));
    body.appendChild(res);
  }
  function cached(){
    return fetch("/api/scan/report?url=" + encodeURIComponent(host), { credentials: "same-origin", cache: "no-store" })
      .then(function(r){ return r.ok ? r.json() : null; }).then(function(j){ return (j && j.report) || null; }, function(){ return null; });
  }
  function run(){
    running();
    fetch("/api/scan", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: host, live: false, from: "app" }) })
      .then(function(res){
        var ct = res.headers.get("content-type") || "";
        if (ct.indexOf("ndjson") < 0) return res.json().then(function(j){ throw new Error((j && j.message) || "The check could not start."); }, function(){ throw new Error("The check could not start."); });
        return res.text();
      })
      .then(function(t){
        var rep = null, err = null;
        t.split("\\n").forEach(function(l){ if (!l.trim()) return; var m; try { m = JSON.parse(l); } catch (e) { return; } if (m.type === "done") rep = m.report; else if (m.type === "error") err = m.message; });
        if (rep) return show(rep);
        return cached().then(function(r){ if (r) show(r); else problem(err || "The check ended without a report."); });
      })
      .catch(function(e){ problem(e && e.message); });
  }
  var go = document.getElementById("sck-go"); if (go) go.addEventListener("click", run);
  var auto = /[?&]check=/.test(location.search);
  if (auto) { try { history.replaceState(null, "", location.pathname + location.hash); } catch (e) {} }
  cached().then(function(r){ if (r) show(r); else if (auto) run(); });
})();`;
