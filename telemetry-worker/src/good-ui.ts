// The good half of the dashboard's overview (the owner's request, 2026-12-23: about 60% what to fix, 40% what goes
// well), the question about a page that looks like a win, and "Good events" in the Visitors view.
//
// Invariants:
// - Every number and every sentence about visits comes from the server (S.good, src/wins.ts goodNews), as it is. What
//   there is to fix is counted with the Dev view's own functions (problemList, useful), whose closure GOOD_JS runs in.
// - Never padded: at most three problems and two good things; an empty side says so in one line.
// - What is urgent comes first of all (a critical app's problems, and what the report email calls critical: src/impact.ts
//   urgent): the numbers go under it.
// - Without S.good (the recorded demo, an older answer) the overview is the problems alone, across the page.
// - A guess is only ever a question, shown to who can answer it: never to a member of the app's team, never over sample
//   data. Yes, No and "Something else" save at once; what is saved can be changed under Good events.
// - Text from the network is set with textContent only.

/** The top of the overview: the numbers, then "To fix" next to "Going well". `advisor` is the problems' own part. */
export function goodSections(advisor: string): string {
  return `<div class="ov-num hidden" id="ovnum" data-v="overview"><p class="ov-line" id="ovline"></p><div class="statrow four" id="goodtiles"></div></div>
<div class="ov-two solo" id="ovtwo" data-v="overview">
<section class="ov-fix" id="ov-fix" aria-labelledby="advn">
${advisor}
</section>
<section class="ov-good" id="ov-good" aria-labelledby="goodn">
<div class="uh"><h2 id="goodn" tabindex="-1">Going well</h2><div class="acts"><a class="btn sm ghost" id="goodedit" href="#ix-wins" data-goto="ix-wins">Good events</a></div></div>
<div class="goodl" id="goodl"></div>
</section>
</div>`;
}

/** The Visitors view's part: the pages that mean something good happened, and the latest visits that reached one. */
export const GOOD_EVENTS = `<section class="blk hidden" id="ix-wins" data-v="visitors">
  <div class="blk-h"><h2>Good events</h2><span class="aside" id="ixwinsof">Visits that reached a page you named</span></div>
  <div id="ixwins"></div>
  <div id="ixwinsedit"></div>
</section>`;

/** Runs inside DASH_JS's closure. */
export const GOOD_JS = `
  // ---------- what goes well (src/good-ui.ts, src/wins.ts)
  var winsUrl = P.winsUrl || ("/api/projects/" + encodeURIComponent(secret) + "/wins"), winMore = false, winEditing = false, EDIT = "#ixwinsedit .mt-s button";
  var WINKIND = { purchase: "Purchase", signup: "Sign-up", form: "Form or booking", key: "Key feature" };
  function winConf(S){ var c = S.wins && S.wins.config; return { pages: (c && c.pages || []).slice(), no: (c && c.no || []).slice() }; }
  function canWin(S){ return !P.member && !sampling && !!S.wins && !(S.locked && S.locked.analytics); }
  function saveWins(next){
    return fetch(winsUrl, { method: "PUT", headers: { "content-type": "application/json", accept: "application/json" }, credentials: "same-origin", body: JSON.stringify({ wins: next }) })
      .then(function(r){ return r.json().then(function(j){ if (!r.ok) throw new Error(j && j.error || "HTTP " + r.status); return j; }); });
  }
  function visitLink(rec, text){
    if (!/^[0-9a-f]{16}$/.test(String(rec || ""))) return null;
    var a = watchLink({ recs: [{ rec: rec, at: 0 }] }); a.textContent = text; a.setAttribute("aria-label", "Watch this visit"); return a;
  }
  function listed(S){ return useful(problemList(S)).length + (S.errors || []).length; }
  function toFix(S){ return listed(S) + (rageOf(S) ? 1 : 0); }
  // problems first and the numbers under them: a critical app, or a problem that is urgent
  function fixFirst(S){ var l = useful(problemList(S)); return l.length > 0 && (verdictOf(S)[1] === "Critical" || l.some(function(x){ return x.urgent; })); }
  // problems in the totals and none to list: the plan leaves the lists out, or this month's limit holds them back. That is
  // never "nothing to fix" (the genclass command has the same rule: packages/cli/src/app.mjs whatToFix)
  function unlisted(S){
    var T0 = S.totals, L = S.locked || {};
    return !!L.problems || (!listed(S) && !!(T0.detections || T0.errors || (T0.checks && (L.limit || !problemList(S).length))));
  }
  // "412 visits, up 38%. 3 things to fix."
  function ovLine(S){
    var g = S.good, p = document.getElementById("ovline"); if (!g || !p) return;
    p.textContent = (g.line ? g.line + ". " : "") + (unlisted(S) || nothingCame(S) ? "" : toFix(S) ? plural(toFix(S), "thing", "things") + " to fix." : "Nothing to fix.");
  }
  // what was pressed is gone once its part is drawn again: the keyboard goes on from here, unless it is already elsewhere
  function refocus(sel){ var a = document.activeElement, n = document.querySelector(sel); if (n && (!a || a === document.body)) n.focus({ preventScroll: true }); }
  // one good thing: what, a detail, and the latest visit behind it
  function goodItem(x){
    var a = el("article"); a.appendChild(el("h3", null, x.title));
    if (x.detail) a.appendChild(el("p", null, x.detail));
    if (x.latest) {
      var p = el("p", "seen", "Latest: " + x.latest.who + ", " + ago(x.latest.at) + ". "), w = visitLink(x.latest.rec, "Watch");
      if (w) p.appendChild(w); a.appendChild(p);
    }
    return a;
  }
  // the question about a page: Yes, something else, No. The answer is saved at once and the page is read again.
  function askBox(S, mk){
    var q = S.good && S.good.ask; if (!q || !canWin(S)) return null;
    var box = el("div", "goodask"), err = el("p", "err"), acts = el("div", "acts"); err.setAttribute("role", "alert");
    box.appendChild(el("p", null, q.text)); box.appendChild(acts); box.appendChild(err);
    function put(kind){
      var next = winConf(S); if (kind) next.pages.push({ kind: kind, step: q.step }); else next.no.push(q.step);
      [].slice.call(acts.children).forEach(function(b){ b.disabled = true; }); err.textContent = "";
      saveWins(next).then(function(){ winMore = false; load().then(function(){ refocus("#goodn"); }); }).catch(function(x){
        // the question can have been drawn again while it was being saved: the one on screen says why
        [].slice.call(document.querySelectorAll(".goodask .err")).forEach(function(e){ e.textContent = "Not saved: " + x.message + "."; [].slice.call(e.parentNode.querySelectorAll("button")).forEach(function(b){ b.disabled = false; }); });
      });
    }
    function draw(pressed){
      acts.textContent = "";
      var list = winMore ? Object.keys(WINKIND).filter(function(k){ return k !== q.kind; }).map(function(k){ return [WINKIND[k], function(){ put(k); }]; }).concat([["Back", function(){ winMore = false; draw(true); }]])
        : [["Yes", function(){ put(q.kind); }], ["Something else", function(){ winMore = true; draw(true); }], ["No", function(){ put(null); }]];
      list.forEach(function(x, i){ var b = mk(x[0], i > 0); b.type = "button"; b.addEventListener("click", x[1]); acts.appendChild(b); });
      if (pressed) acts.firstChild.focus();
    }
    draw(); return box;
  }
  function good(S){
    var g = S.good, two = document.getElementById("ovtwo"), num = document.getElementById("ovnum"), host = document.getElementById("goodl"); if (!two || !num || !host) return;
    host.textContent = "";
    two.classList.toggle("solo", !g); two.classList.toggle("lone", !!g && !!(S.locked && S.locked.problems)); num.classList.toggle("hidden", !g);
    if (!g) return;
    var bad = fixFirst(S);
    if (bad !== (two.nextElementSibling === num)) two.parentNode.insertBefore(bad ? two : num, bad ? num : two);
    ovLine(S);
    var tl = document.getElementById("goodtiles"); tl.textContent = ""; tl.classList.toggle("hidden", !g.tiles.length);
    g.tiles.forEach(function(t){ var d = stat(t.label, fmt(t.value), t.change); if (/^up |more$/.test(t.change)) d.classList.add("up"); tl.appendChild(d); });
    g.items.forEach(function(x){ host.appendChild(goodItem(x)); });
    // nothing arrived at all: neither visitor counting nor a plan would help
    var gone = nothingCame(S);
    if (!g.items.length && (g.counted || gone)) host.appendChild(el("p", "none", g.empty));
    if (g.next) { var n = el("p", "goodnext"); n.appendChild(el("b", null, "Next: ")); n.appendChild(document.createTextNode(g.next)); host.appendChild(n); }
    var ask = askBox(S, function(t, ghost){ return el("button", "btn sm" + (ghost ? " ghost" : ""), t); }); if (ask) host.appendChild(ask);
    // not counted yet, or not in the plan: what it would show, and the one thing that starts it
    if (!g.counted && !gone) {
      var lock = S.locked && S.locked.analytics, o = el("div", "goodask"), a = el("div", "acts"), on = el(lock ? "a" : "button", "btn sm", lock ? "See the plans" : "Turn on visitor counting");
      if (lock) on.href = typeof lock.upgrade_url === "string" && lock.upgrade_url.indexOf("https://") === 0 ? lock.upgrade_url : "/account/billing";
      else { on.type = "button"; on.setAttribute("data-open", "m-connect"); on.setAttribute("data-tab", "ana"); }
      // inside the Shopify app counting is a switch in its Settings, on from the start
      var shop = !lock && /[?&]embed=shopify(&|$)/.test(location.search);
      if (shop) { on.textContent = "Visitor settings"; on.setAttribute("data-shop", "settings"); }
      o.appendChild(el("p", null, shop ? "No visits counted yet. Counting starts once a shopper allows analytics in your store's cookie banner." : g.empty)); a.appendChild(on); o.appendChild(a); host.appendChild(o);
    }
    // it opens a part of the Visitors view, which is there only with page views or clicks in the period (visits())
    var ed = document.getElementById("goodedit"); if (ed) ed.classList.toggle("hidden", !(S.totals.ix_views || (S.breakdowns.ix_click || []).length) || !S.wins || !!(S.locked && S.locked.analytics));
  }
  // Visitors: the pages the owner named, how many visits reached them, and the latest of those visits
  function goodEvents(S){
    var host = document.getElementById("ixwins"), ed = document.getElementById("ixwinsedit"), W = S.wins; if (!host || !ed) return;
    // no answer to draw: no heading over an empty box (visits() shows the section again); an open editor waits for the next one
    if (!W) { if (!winEditing) { host.textContent = ""; ed.textContent = ""; document.getElementById("ix-wins").classList.add("hidden"); } return; }
    host.textContent = "";
    document.getElementById("ixwinsof").textContent = "Visits that reached a page you named" + (W.capped ? ", in the last 90 days" : "");
    function table(heads, rows){
      var tb = el("table", "dt"), hd = el("thead"), hr = el("tr"), body = el("tbody"), wrap = el("div", "tablewrap");
      heads.forEach(function(h){ hr.appendChild(el("th", h[1] || null, h[0])); }); hd.appendChild(hr); tb.appendChild(hd);
      rows.forEach(function(r){ var tr = el("tr"); r.forEach(function(c, i){ var td = el("td", heads[i][1] || (heads[i][2] ? "route" : null), typeof c === "string" ? c : null); if (c && typeof c !== "string") td.appendChild(c); tr.appendChild(td); }); body.appendChild(tr); });
      tb.appendChild(body); wrap.appendChild(tb); host.appendChild(wrap);
    }
    if (!W.counts.length) host.appendChild(el("p", "quiet", "None yet. Name the page people see after they buy, sign up or book, such as /thank-you, and every visit that reaches it is counted."));
    else table([["What"], ["Pages", null, 1], ["Visits", "num"], ["Period before", "num"]], W.counts.map(function(c){ return [c.kind === "key" ? c.name || WINKIND.key : WINKIND[c.kind], c.steps.join(", "), fmt(c.count), c.previous == null ? "-" : fmt(c.previous)]; }));
    if (W.recent.length) {
      host.appendChild(el("h3", "wins-h", "Latest"));
      table([["When"], ["What"], ["Who"], [""]], W.recent.map(function(v){ return [ago(v.at), v.kind === "key" ? v.name || v.step : WINKIND[v.kind], v.who.charAt(0).toUpperCase() + v.who.slice(1), visitLink(v.rec, "Watch") || ""]; }));
    }
    // a member of the app's team reads them; the owner edits them, never over the sample a tour shows
    if (!canWin(S)) { ed.textContent = ""; return; }
    // an open editor stays as the owner left it, under a table that follows the period
    if (winEditing && ed.querySelector("form")) return;
    ed.textContent = "";
    if (!winEditing) {
      var b = el("button", "btn ghost sm", W.config.pages.length ? "Edit good events" : "Add a page"), acts = el("div", "mt-s"); b.type = "button";
      b.addEventListener("click", function(){ winEditing = true; goodEvents(S); var f0 = document.querySelector("#ixwinsedit input"); if (f0) f0.focus(); });
      acts.appendChild(b); ed.appendChild(acts); return;
    }
    var form = el("form", "funedit wins"), list = el("div", "stack"), pages = el("datalist"); form.setAttribute("novalidate", ""); pages.id = "winpages";
    (S.breakdowns.ix_views || []).slice(0, 50).forEach(function(x){ var o = el("option"); o.value = x.key; pages.appendChild(o); });
    function addRow(r){
      var fe = el("div", "fe"), kd = el("select"), pg = el("input"), nm = el("input"), rm = el("button", "btn ghost sm", "Remove");
      Object.keys(WINKIND).forEach(function(k){ var o = el("option", null, WINKIND[k]); o.value = k; kd.appendChild(o); }); kd.value = r.kind; kd.setAttribute("aria-label", "What it means");
      pg.type = "text"; pg.value = r.step; pg.placeholder = "/thank-you"; pg.setAttribute("list", "winpages"); pg.setAttribute("aria-label", "Page"); pg.spellcheck = false;
      nm.type = "text"; nm.value = r.name || ""; nm.maxLength = 40; nm.placeholder = "Name, such as Export"; nm.setAttribute("aria-label", "Name"); nm.setAttribute("data-n", "1");
      function sync(){ nm.classList.toggle("hidden", kd.value !== "key"); } kd.addEventListener("change", sync); sync();
      rm.type = "button"; rm.addEventListener("click", function(){ fe.remove(); });
      fe.appendChild(kd); fe.appendChild(pg); fe.appendChild(rm); fe.appendChild(nm); list.appendChild(fe);
    }
    form.appendChild(el("p", "muted small", "The page people see after it happens. End with * to match every page under it."));
    form.appendChild(pages); form.appendChild(list);
    // nothing named yet: the pages that look like one, to keep or take off before saving
    (W.config.pages.length ? W.config.pages : W.guesses.length ? W.guesses : [{ kind: "purchase", step: "" }]).forEach(addRow);
    var acts2 = el("div", "acts"), save = el("button", "btn green sm", "Save"), add = el("button", "btn ghost sm", "Add another"), cancel = el("button", "btn ghost sm", "Cancel"), err = el("p", "err");
    save.type = "submit"; add.type = "button"; cancel.type = "button"; err.setAttribute("role", "alert");
    add.addEventListener("click", function(){ if (list.children.length < 8) addRow({ kind: "purchase", step: "" }); else err.textContent = "At most 8 pages."; });
    cancel.addEventListener("click", function(){ winEditing = false; goodEvents(shownS); refocus(EDIT); });
    acts2.appendChild(save); acts2.appendChild(add); acts2.appendChild(cancel); form.appendChild(acts2); form.appendChild(err);
    form.addEventListener("submit", function(e){
      e.preventDefault();
      var out = [].slice.call(list.children).map(function(fe){
        var o = { kind: fe.querySelector("select").value, step: fe.querySelector("input").value.trim() }, n = fe.querySelector("[data-n]").value.trim(); if (o.kind === "key" && n) o.name = n; return o;
      }).filter(function(x){ return x.step; });
      // an answer given on the overview since the editor opened is kept: a page that was not in the list then, and every No
      var had = winConf(S).pages, now = winConf(shownS.wins ? shownS : S);
      function has(l, p){ return l.some(function(x){ return x.step === p.step; }); }
      now.pages.forEach(function(p){ if (!has(had, p) && !has(out, p)) out.push(p); });
      save.disabled = true; err.textContent = "";
      saveWins({ pages: out, no: now.no }).then(function(){ winEditing = false; load().then(function(){ refocus(EDIT); }); }).catch(function(x){ err.textContent = "Not saved: " + x.message + "."; }).then(function(){ save.disabled = false; });
    });
    ed.appendChild(form);
  }
`;

export const GOOD_CSS = `
/* the overview's top: one sentence and four numbers, then what to fix (60%) next to what goes well (40%) */
.ov-num{margin-top:4px}
.ov-two+.ov-num{margin-top:32px}
.ov-line{font:500 20px/1.35 var(--sans);letter-spacing:-.015em;color:var(--ink);margin-bottom:16px;text-wrap:balance}
.statrow.four{grid-template-columns:repeat(auto-fit,minmax(130px,1fr))}
/* a line after and under each number, whatever the columns; the box cuts off the outer ones */
.statrow.four>div{border:0;box-shadow:1px 0 0 var(--rule),0 1px 0 var(--rule)}
.statrow.four .s{min-height:1.4em}
.statrow .up .s{color:var(--accent)}
.ov-two{display:grid;grid-template-columns:minmax(0,3fr) minmax(0,2fr);gap:0 28px;align-items:start}
.ov-two .uh{margin-top:28px}
.ov-two.solo,.ov-two.lone{grid-template-columns:minmax(0,1fr)}
.ov-two.solo .ov-good,.ov-two.lone .ov-fix{display:none}
.ov-two:not(.solo) .adv{grid-template-columns:minmax(0,1fr);gap:0;background:var(--panel);border:1px solid var(--rule);border-radius:6px}
.ov-two:not(.solo) .adv>*{border:0;border-radius:0;background:none}
.ov-two:not(.solo) .adv>*+*{border-top:1px solid var(--rule)}
.ov-two:not(.solo) .adv>details{margin:0;padding:12px 18px}
.ov-two:not(.solo) .adv .also{padding:12px 18px}
.ov-two:not(.solo) .adv .none{align-items:flex-start;padding:18px}
.ov-two:not(.solo) .adv article{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:6px 20px;align-items:center;padding:14px 18px}
.ov-two:not(.solo) .adv article>*{grid-column:1}
.ov-two:not(.solo) .adv article .top{grid-column:1/-1}
.ov-two:not(.solo) .adv article .acts{grid-column:2;grid-row:2/span 4;margin:0;padding:0}
.goodl{background:var(--panel);border:1px solid var(--rule);border-radius:6px}
.goodl>*{padding:16px 18px}
.goodl>*+*{border-top:1px solid var(--rule)}
.goodl h3{font-size:15px;line-height:1.4;overflow-wrap:anywhere}
.goodl p{font-size:13px;line-height:1.5;color:var(--ink3);overflow-wrap:anywhere}
.goodl h3+p,.goodl p+p{margin-top:6px}
.goodl b{font-weight:500;color:var(--ink)}
.goodask>p:first-child{color:var(--ink);font-size:13.5px}
.goodask .acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.goodask .err{color:var(--warn);margin-top:8px}
.goodask .err:empty{display:none}
.wins-h{font-size:13px;color:var(--ink2);margin:20px 0 8px}
#ixwins .lnk{color:var(--ink);text-decoration:underline;text-underline-offset:3px}
.funedit.wins .fe [data-n]{grid-column:2}
@media (max-width:900px){.ov-two{grid-template-columns:minmax(0,1fr)}}
@media (max-width:620px){.ov-two:not(.solo) .adv article .acts{grid-column:1/-1;grid-row:auto;padding-top:4px}.statrow.four{grid-template-columns:repeat(2,minmax(0,1fr))}.statrow.four>div{border:0!important}.funedit.wins .fe [data-n]{grid-column:auto}}
`;
