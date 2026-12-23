// Vibe Coder's dashboard (src/mode.ts): the same stats as the Dev views, said in one line each, with one thing to do.
//
// Invariants:
// - Every number, order and prompt comes from the Dev view's own functions (src/pages.ts DASH_JS, whose closure VIBE_JS
//   runs in): problemList, whereFor, problemBtn, fixAllPrompt, verdictOf, goodItem. Nothing is computed a second way here.
// - Nothing is hidden that changes what a reader would do: a plan's lock is said (the #prolock box stays), a fix a plan
//   does not have says so on its button, cosmetic problems are counted and one press away, and "Show me everything"
//   on every view opens Dev.
// - Text from the network is set with textContent only.
// - Drawn only in Vibe Coder: in Dev these parts are empty, so no number is on the page twice.
import { PLAIN, OTHER } from "./plain.js";

/** One link of the simple top bar. `views` are the views it stands for ("#top" pages only). */
export interface SimpleLink { label: string; href: string; current?: boolean; id?: string }

/** The simple top bar (src/studio.ts puts it in the header; Dev never shows it). */
export function simpleNav(links: SimpleLink[], esc: (s: string) => string): string {
  return `<nav class="vb-nav" data-vibe aria-label="Main">${links
    .map((l) => `<a href="${esc(l.href)}"${l.current ? ' aria-current="page"' : ""}>${esc(l.label)}${l.id ? `<b id="${esc(l.id)}"></b>` : ""}</a>`)
    .join("")}</nav>`;
}

/** The dashboard's links. */
export const DASH_NAV: SimpleLink[] = [
  { label: "Home", href: "#top" },
  { label: "Watch", href: "#live" },
  { label: "Fix", href: "#found", id: "vb-n" },
  { label: "Visitors", href: "#visits" },
  { label: "Settings", href: "#settings" },
];

const head = (views: string, title: string, line: string, extra = ""): string =>
  `<header class="vb-head" data-v="${views}" data-vibe><h1>${title}</h1><p>${line}</p>${extra}</header>`;
const tabs = `<nav class="vb-tabs" aria-label="Watch"><a href="#live" data-goto="live">Right now</a><a href="#recordings" data-goto="recordings">Earlier visits</a><a href="#heat" data-goto="heat">Where they click</a></nav>`;

/** What a view says until its numbers are here; the page script empties it, or says they could not be had. */
const WAIT = '<p class="vb-wait" role="status">Getting your numbers.</p>';

/** The simple views, at the top of the dashboard's page. `cyber`: the app has Cyber Safe (an app in an account). */
export function vibeSections(o: { cyber: boolean }): string {
  return `<div id="vb-home" data-v="overview" data-vibe>${WAIT}</div>
<div id="vb-fix" data-v="problems" data-vibe>${WAIT}</div>
<div id="vb-pages" data-v="pages" data-vibe>${WAIT}</div>
<div id="vb-visits" data-v="visitors" data-vibe>${WAIT}</div>
<div id="vb-health" data-v="health" data-vibe>${WAIT}</div>
${head("live", "Who is here now.", "Every screen open on your site, as it happens.", tabs)}
${head("recordings", "Watch a visit.", "Every page, click and scroll. What people type stays hidden.", tabs)}
${head("heat", "Where people click.", "The darker the spot, the more clicks.", tabs)}
${o.cyber ? head("cyber", "Is your app safe?", "Known holes in the things your app is built with.") : ""}
${head("mcp", "Connect your AI.", "It can read what broke, and check its own fix.")}
${head("settings", "Settings.", "Your app's key, and the way out.")}
${head("activity", "What just happened.", "The latest 50 things GenClass saw.")}
${head("loop", "What your AI fixed.", "Each problem, from found to closed.")}
${head("forwarding", "Send it elsewhere.", "Get told in the tools you already use.")}
${head("export", "Take your data.", "Download everything GenClass kept.")}`;
}

/** Under every view: the way to the whole thing. */
export const VIBE_FOOT = '<p class="vb-foot" data-vibe><button type="button" data-mode-set="dev">Show me everything</button></p>';

/**
 * The drawings, one per Art (src/plain.ts), in a 240 by 140 window: [shape, numbers..., class]. r: rect, l: line,
 * p: path, c: circle, t: text. Classes: k ink line, s soft fill, x the wrong thing (red line), xf red fill, xt red text,
 * kt ink text, d dashed, g grey line.
 */
const ART: Record<string, (string | number)[][]> = {
  twice: [["r", 58, 48, 52, 70, "k"], ["l", 68, 64, 100, 64, "g"], ["l", 68, 76, 100, 76, "g"], ["l", 68, 102, 86, 102, "k"], ["r", 130, 48, 52, 70, "x"], ["l", 140, 64, 172, 64, "x"], ["l", 140, 76, 172, 76, "x"], ["l", 140, 102, 158, 102, "x"]],
  old: [["r", 40, 44, 160, 24, "k"], ["t", 50, 61, "Paris", "kt"], ["l", 88, 50, 88, 62, "k"], ["t", 50, 91, "Panama City", "xt"], ["l", 40, 100, 200, 100, "g"], ["t", 50, 119, "Panama hats", "xt"]],
  broken: [["r", 62, 62, 116, 38, "k"], ["l", 92, 81, 148, 81, "g"], ["p", "M166 50l22 22M188 50l-22 22", "x"]],
  slow: [["c", 120, 82, 34, "k"], ["l", 120, 82, 120, 60, "x"], ["l", 120, 82, 138, 92, "x"], ["l", 120, 42, 120, 48, "k"]],
  conflict: [["r", 98, 66, 44, 32, "k"], ["p", "M38 82h48M78 74l8 8-8 8", "k"], ["p", "M202 82h-48M162 74l-8 8 8 8", "x"]],
  blank: [["r", 32, 44, 176, 74, "x d"]],
  stuck: [["l", 40, 50, 150, 50, "g"], ["l", 40, 66, 150, 66, "g"], ["l", 40, 82, 150, 82, "g"], ["l", 40, 98, 120, 98, "g"], ["r", 174, 74, 26, 22, "x"], ["p", "M179 74v-7a8 8 0 0 1 16 0v7", "x"]],
  covered: [["r", 62, 74, 92, 30, "k"], ["l", 80, 89, 136, 89, "g"], ["r", 96, 50, 98, 44, "x d sf"]],
  unread: [["l", 40, 54, 200, 54, "f"], ["l", 40, 70, 184, 70, "f"], ["l", 40, 86, 200, 86, "f"], ["l", 40, 102, 140, 102, "f"], ["c", 160, 80, 20, "x"], ["l", 175, 95, 188, 108, "x"]],
  image: [["r", 74, 46, 92, 70, "x d"], ["c", 98, 68, 7, "g"], ["p", "M80 108l26-24 16 14 14-12 24 22", "g"], ["p", "M150 38l24 24M174 38l-24 24", "x"]],
  plain: [["l", 24, 48, 96, 48, "k"], ["l", 24, 62, 150, 62, "g"], ["l", 24, 74, 132, 74, "g"], ["l", 24, 92, 70, 92, "x"], ["l", 24, 104, 82, 104, "x"], ["l", 24, 116, 62, 116, "x"]],
  jump: [["r", 62, 44, 116, 20, "g d"], ["p", "M120 68v18M113 79l7 7 7-7", "x"], ["r", 62, 94, 116, 20, "x"]],
  sideways: [["r", 82, 40, 58, 82, "k"], ["r", 90, 66, 98, 24, "x"], ["p", "M196 78h18M207 71l7 7-7 7", "x"]],
  dead: [["r", 66, 54, 108, 36, "k"], ["l", 90, 72, 150, 72, "g"], ["p", "M140 80l6 24 6-8 9-2z", "xf"], ["p", "M132 74l-5-4M140 69v-7M149 73l5-5", "x"]],
  spin: [["c", 120, 80, 24, "g"], ["p", "M120 56a24 24 0 0 1 24 24", "x"]],
  code: [["l", 40, 52, 120, 52, "g"], ["t", 40, 88, "{{name}}", "xt big"], ["l", 40, 108, 160, 108, "g"]],
  crash: [["l", 40, 52, 110, 52, "g"], ["l", 40, 66, 92, 66, "g"], ["p", "M132 44l-22 36h22l-10 34 34-44h-22l12-26z", "x"]],
  letters: [["l", 40, 52, 120, 52, "g"], ["t", 40, 90, "Caf\u00c3\u00a9", "xt big"], ["l", 40, 108, 160, 108, "g"]],
  change: [["l", 40, 104, 200, 104, "g"], ["p", "M40 92h42l14-6 16 6h30l12-42 14 42h32", "k"], ["c", 154, 50, 7, "x"]],
};

/**
 * Runs inside DASH_JS's closure. vbRender(S, live) draws the simple views from the same stats; vbHead marks the tabs of
 * the view that is open.
 */
export const VIBE_JS = `
  // ---------- Vibe Coder (src/vibe-ui.ts): the simple views, from the same functions as the ones above
  var PLAIN = ${JSON.stringify(PLAIN).replace(/</g, "\\u003c")}, PLAIN0 = ${JSON.stringify(OTHER)};
  var ART = ${JSON.stringify(ART)};
  function vibe(){ return document.documentElement.getAttribute("data-mode") === "vibe"; }
  function plain(k){ return Object.prototype.hasOwnProperty.call(PLAIN, k) ? PLAIN[k] : PLAIN0; }
  function art(name){
    var g = svg("svg", { viewBox: "0 0 240 140", "class": "vb-art", "aria-hidden": "true" });
    g.appendChild(svg("rect", { x: 9, y: 9, width: 222, height: 122, "class": "w" })); g.appendChild(svg("line", { x1: 9, y1: 30, x2: 231, y2: 30, "class": "w" })); g.appendChild(svg("line", { x1: 20, y1: 20, x2: 74, y2: 20, "class": "g" }));
    (ART[name] || ART.change).forEach(function(a){
      var e, t = a[0], c = a[a.length - 1];
      if (t === "r") e = svg("rect", { x: a[1], y: a[2], width: a[3], height: a[4] });
      else if (t === "l") e = svg("line", { x1: a[1], y1: a[2], x2: a[3], y2: a[4] });
      else if (t === "c") e = svg("circle", { cx: a[1], cy: a[2], r: a[3] });
      else if (t === "t") { e = svg("text", { x: a[1], y: a[2] }); e.textContent = a[3]; }
      else e = svg("path", { d: a[1] });
      e.setAttribute("class", c); g.appendChild(e);
    });
    return g;
  }
  function vbBtn(tag, cls, text){ var b = el(tag, "vb-btn" + (cls ? " " + cls : ""), text); if (tag === "button") b.type = "button"; return b; }
  function goTo(id, text, cls){ var a = vbBtn("a", cls, text); a.href = "#" + id; a.setAttribute("data-goto", id); return a; }
  // the Dev view's own button (its prompt, or the plan's lock), under this mode's words
  function vbFix(x, where){
    var b = problemBtn(x, where, "vb-btn"); b.textContent = FIXLOCK ? "Unlock the fix" : "Copy the fix for my AI";
    if (!FIXLOCK) b.setAttribute("aria-label", "Copy the fix for my AI: " + plain(x.key)[0]);
    return b;
  }
  function vbCard(S, x){
    var p = plain(x.key), c = el("article", "vb-card"), t = el("div", "vb-ct"), where = whereFor(S, x), ok = verified(x.rec);
    c.appendChild(art(p[2]));
    t.appendChild(el("h3", null, p[0]));
    t.appendChild(el("p", null, ok && ok.seen ? ok.seen : p[1]));
    var at = where.length ? "On " + where[0].route + (where.length > 1 ? " and " + plural(where.length - 1, "more page", "more pages") : "") + ", " : "", n = plural(x.count, "time", "times");
    var s = el("p", "vb-at", at + n + "." + (ok ? " Checked by Cluks." : "")); t.appendChild(s);
    var go = el("div", "vb-go"); go.appendChild(vbFix(x, where));
    var w = x.rec ? watchLink(x.rec) : null; if (w) { w.className = "vb-btn two"; w.textContent = "Watch it happen"; go.appendChild(w); }
    t.appendChild(go); c.appendChild(t); return c;
  }
  // an error from an app with no web page (src/sentry.ts): its own words, since only the app knows them
  function vbErr(e){
    var c = el("article", "vb-card"), t = el("div", "vb-ct"); c.appendChild(art("crash"));
    t.appendChild(el("h3", null, "Your app hit an error.")); t.appendChild(el("p", null, e.message || e.type));
    t.appendChild(el("p", "vb-at", (e.place ? "In " + e.place + ", " : "") + plural(e.count, "time", "times") + ".")); c.appendChild(t); return c;
  }
  // rage clicks no recording lists: the same words as for one that does
  function vbRage(S, n){
    var c = el("article", "vb-card"), t = el("div", "vb-ct"), p = plain("rage-click"), top = pairs(S.breakdowns.ix_rage)[0]; c.appendChild(art(p[2]));
    t.appendChild(el("h3", null, p[0])); t.appendChild(el("p", null, p[1]));
    t.appendChild(el("p", "vb-at", (top && top.route ? "Most on " + top.route + ", " : "") + plural(n, "time", "times") + (top && top.route ? " in all." : "."))); c.appendChild(t); return c;
  }
  function vbTop(title, line, go){
    var h = el("header", "vb-head"); h.appendChild(el("h1", null, title)); if (line) h.appendChild(el("p", null, line));
    if (go && go.length) { var g = el("div", "vb-go"); go.forEach(function(b){ if (b) g.appendChild(b); }); h.appendChild(g); }
    return h;
  }
  function vbH2(t){ return el("h2", "vb-h2", t); }
  // a list of names with a bar and a number: pages, sources, devices
  function vbBars(list, unit){
    var ul = el("ul", "vb-bars"), max = Math.max.apply(null, list.map(function(x){ return x.count; }).concat([1]));
    list.forEach(function(x){
      var li = el("li"); li.appendChild(el("span", null, x.name)); li.appendChild(el("b", null, fmt(x.count) + (unit ? " " + (x.count === 1 ? unit[0] : unit[1]) : "")));
      var i = el("i"); i.style.width = Math.max(1, 100 * x.count / max) + "%"; li.appendChild(i); ul.appendChild(li);
    });
    return ul;
  }
  function vbDays(S){
    var hourly = S.range === "24h", rows = (S.series || []).map(function(b){ return { b: b.bucket, n: (b.detections || 0) + (b.checks || 0) }; });
    if (rows.length < 2 || !rows.some(function(r){ return r.n; })) return null;
    var max = 0, top = null; rows.forEach(function(r){ if (r.n > max) { max = r.n; top = r; } });
    var f = el("figure", "vb-days"), bars = el("div", "vb-dl"); bars.setAttribute("role", "img");
    bars.setAttribute("aria-label", "Problems per " + (hourly ? "hour" : "day") + ", from " + label(rows[0].b, hourly) + " to " + label(rows[rows.length - 1].b, hourly) + ". Most: " + fmt(max) + " on " + label(top.b, hourly) + ".");
    rows.forEach(function(r){ var i = el("i", r === top ? "top" : null); i.style.height = (r.n ? Math.max(3, 100 * r.n / max) : 0) + "%"; i.title = label(r.b, hourly) + ": " + plural(r.n, "problem", "problems"); bars.appendChild(i); });
    f.appendChild(bars);
    var x = el("div", "vb-dx"); x.appendChild(el("span", null, label(rows[0].b, hourly))); x.appendChild(el("span", null, label(rows[rows.length - 1].b, hourly))); f.appendChild(x);
    f.appendChild(el("figcaption", null, "Problems each " + (hourly ? "hour" : "day") + ". The most was " + fmt(max) + ", " + (hourly ? "at " : "on ") + label(top.b, hourly) + "."));
    return f;
  }
  function vbMore(list){
    var n = el("nav", "vb-more"); n.setAttribute("aria-label", "More");
    list.forEach(function(x){ var a = el("a", null, x[1]); a.href = "#" + x[0]; a.setAttribute("data-goto", x[0]); var s = el("span", null, "\\u2192"); s.setAttribute("aria-hidden", "true"); a.appendChild(s); n.appendChild(a); });
    return n;
  }
  var VBTITLE = { "Healthy": "Your app is doing fine.", "Minor issues": "Your app works.", "Needs attention": "A few things need fixing.", "Serious": "People are hitting problems.", "Critical": "Many people are hitting problems." };
  function vbHome(S, host){
    var v = verdictOf(S), list = problemList(S), top3 = useful(list).slice(0, 3), cosm = cosmetic(list), errs = S.errors || [], T0 = S.totals, when = lower(RANGE[S.range] || RANGE[range]);
    var bugs = Math.max(0, (T0.detections || 0) - (T0.interventions || 0)), rage = rageOf(S), none0 = nothingCame(S), others = (T0.errors || 0) + (T0.checks || 0), line;
    if (none0) line = "";
    else if (v[1] === "Healthy") line = "Nothing broke " + when + ".";
    else if (rage && !bugs && !others && !(T0.interventions || 0) && !list.length) line = "People clicked the same thing again and again, " + plural(rage, "time", "times") + " " + when + ".";
    else if (list.length && cosm.length === list.length && !(T0.errors || 0)) line = "A few things look off. None of them stops your visitors.";
    else if (!bugs && !others && (T0.interventions || 0)) line = "GenClass fixed " + plural(T0.interventions, "problem", "problems") + " as they happened, " + when + ".";
    else line = "GenClass saw " + plural(bugs + others || useful(list).length, "problem", "problems") + " " + when + ".";
    var g = S.good; if (g && g.line) line = g.line + "." + (line ? " " + line : "");
    var go = [];
    if (list.length) {
      if (FIXLOCK) { var u = fixLink("vb-btn"); u.textContent = "Unlock the fixes"; go.push(u); }
      else { var b = vbBtn("button", "", "Copy the fixes for my AI"); b.setAttribute("data-copy", fixAllPrompt(S)); go.push(b); }
    }
    go.push(goTo("live", "Watch people use it", go.length ? "two" : ""));
    host.appendChild(vbTop(none0 ? "Nothing arrived " + when + "." : VBTITLE[v[1]] || v[1], line, go));
    // the numbers first, except when something is urgent: then what is wrong comes before them
    var first = fixFirst(S);
    var facts = g && g.tiles.length ? el("div", "vb-facts") : null;
    if (facts) g.tiles.forEach(function(t){ var d = el("div"); d.appendChild(el("b", null, fmt(t.value))); d.appendChild(el("span", null, t.label + (t.change ? ", " + t.change : ""))); facts.appendChild(d); });
    if (facts && !first) host.appendChild(facts);
    var some = top3.map(function(x){ return vbCard(S, x); }), errs3 = errs.slice(0, 3 - some.length);
    some = some.concat(errs3.map(vbErr)); if (rage && some.length < 3) some.push(vbRage(S, rage));
    if (some.length) {
      host.appendChild(vbH2("Fix these first."));
      var fx = el("div", "vb-cards n" + some.length); some.forEach(function(c){ fx.appendChild(c); });
      host.appendChild(fx);
      var rest = list.length - top3.length + errs.length - errs3.length;
      if (rest > 0) { var m = el("p", "vb-rest"); m.appendChild(goTo("found", "See " + plural(rest, "more", "more"), "two")); host.appendChild(m); }
    }
    if (g) {
      var gh = vbH2("Going well."); gh.id = "vb-goodn"; gh.tabIndex = -1; host.appendChild(gh); if (facts && first) host.appendChild(facts);
      var gd = el("div", "vb-good"), ask = askBox(S, function(t, two){ return vbBtn("button", two ? "two" : "", t); });
      g.items.forEach(function(x){ gd.appendChild(goodItem(x)); }); if (!g.items.length && g.counted) gd.appendChild(el("p", null, g.empty));
      if (!g.counted) { var no = el("div", "goodask"), na = el("div", "vb-go acts"); no.appendChild(el("p", null, g.empty)); na.appendChild(goTo("visits", S.locked && S.locked.analytics ? "See how" : "Count my visitors")); no.appendChild(na); gd.appendChild(no); }
      if (g.next) gd.appendChild(el("p", null, "Next: " + g.next)); if (ask) gd.appendChild(ask); host.appendChild(gd);
    }
    var d = vbDays(S); if (d) { host.appendChild(vbH2("Day by day.")); host.appendChild(d); }
    host.appendChild(vbMore([["where", "Which pages have problems"], ["visits", "Who visits"], ["mcp", "Connect your AI"]].concat(document.getElementById("cyber") ? [["cyber", "Is your app safe?"]] : []).concat([["health-s", "Is GenClass working?"]])));
  }
  function vbProblems(S, host){
    var list = problemList(S), good = useful(list), cosm = cosmetic(list), errs = S.errors || [], rage = rageOf(S), when = lower(RANGE[S.range] || RANGE[range]);
    var some = good.length || errs.length || rage, none = !list.length && !some, held = unlisted(S);
    if (none) { host.appendChild(nothingCame(S) ? vbTop("Nothing arrived " + when + ".", "") : vbTop(held ? "What to fix." : "Nothing to fix.", held ? "" : "Nothing broke " + when + ".")); return; }
    host.appendChild(vbTop(some ? "What to fix." : "Nothing is broken.", good.length ? (FIXLOCK ? "The most important first." : "The most important first. Copy one and paste it into your AI.") : some ? "" : "A few things look off. None of them stops your visitors."));
    if (some) { var g = el("div", "vb-list"); good.forEach(function(x){ g.appendChild(vbCard(S, x)); }); errs.slice(0, 10).forEach(function(e){ g.appendChild(vbErr(e)); }); if (rage) g.appendChild(vbRage(S, rage)); host.appendChild(g); }
    if (!cosm.length) return;
    if (!some) { var a = el("div", "vb-list"); cosm.forEach(function(x){ a.appendChild(vbCard(S, x)); }); host.appendChild(a); return; }
    var d = el("details", "vb-small"), s = el("summary", null, plural(cosm.length, "small thing", "small things") + " that only " + (cosm.length === 1 ? "looks" : "look") + " off"), l = el("div", "vb-list");
    d.open = !!FOLD.vibe; d.addEventListener("toggle", function(){ FOLD.vibe = d.open; });
    cosm.forEach(function(x){ l.appendChild(vbCard(S, x)); }); d.appendChild(s); d.appendChild(l); host.appendChild(d);
  }
  function vbPages(S, host){
    var by = {}; problemList(S).forEach(function(x){ whereFor(S, x).forEach(function(w){ if (w.route) by[w.route] = (by[w.route] || 0) + w.count; }); });
    var list = Object.keys(by).map(function(k){ return { name: k, count: by[k] }; }).sort(function(a, b){ return b.count - a.count; });
    host.appendChild(vbTop(list.length ? "Where it goes wrong." : "No page has problems.", list.length ? "Your pages, the worst first." : "Nothing broke " + lower(RANGE[S.range] || RANGE[range]) + ".", list.length ? [goTo("found", "See what to fix")] : null));
    if (list.length) host.appendChild(vbBars(list.slice(0, 10), ["problem", "problems"]));
  }
  function vbVisits(S, host){
    var B = S.breakdowns, T0 = S.totals, V = S.visits || { sessions: 0, pages: 0 }, views = T0.ix_views || 0, nv = V.sessions || T0.ix_sessions || 0, lock = S.locked && S.locked.analytics;
    if (lock) {
      var u = vbBtn("a", "", "See the plans"); u.href = typeof lock.upgrade_url === "string" && lock.upgrade_url.indexOf("https://") === 0 ? lock.upgrade_url : "/account/billing";
      host.appendChild(vbTop("Your visitors.", "How many came, from where, and what they looked at. " + (lock.plan ? "It comes with " + lock.plan + "." : "Your plan does not have it."), [u])); return;
    }
    if (!views && !(B.ix_click || []).length) {
      var src = document.querySelector("#ixsetup [data-copy]"), c = null;
      if (src) { c = vbBtn("button", "", "Copy this for my AI"); c.setAttribute("data-copy", src.getAttribute("data-copy")); }
      host.appendChild(vbTop("Not counting visitors yet.", "Paste one thing into your AI and it starts.", [c])); return;
    }
    var line = nv ? plural(views, "page", "pages") + " opened in " + plural(nv, "visit", "visits") + "." : plural(views, "page", "pages") + " opened " + lower(RANGE[S.range] || RANGE[range]) + ".";
    host.appendChild(vbTop(nv ? plural(nv, "visit", "visits") + "." : plural(views, "page view", "page views") + ".", nv ? line.replace(/\\.$/, "") + ", " + lower(RANGE[S.range] || RANGE[range]) + "." : line));
    var facts = [];
    if (views) facts.push([dur((T0.ix_engaged_ms || 0) / views), "on each page"]);
    if (V.kept || V.sessions) facts.push([String(Math.round(10 * V.pages / (V.kept || V.sessions)) / 10), "pages each visit"]);
    if (T0.ix_dead || T0.ix_rage) facts.push([fmt((T0.ix_dead || 0) + (T0.ix_rage || 0)), "clicks that did nothing"]);
    if (facts.length) { var f = el("div", "vb-facts"); facts.forEach(function(x){ var d = el("div"); d.appendChild(el("b", null, x[0])); d.appendChild(el("span", null, x[1])); f.appendChild(d); }); host.appendChild(f); }
    var DEV = { mobile: "Phone", tablet: "Tablet", desktop: "Computer" };
    [["What they look at.", (B.ix_views || []).slice().sort(function(a, b){ return b.count - a.count; }), function(k){ return k; }], ["Where they come from.", B.ix_ref || [], function(k){ return nice(k); }], ["What they use.", B.ix_device || [], function(k){ return DEV[k] || nice(k); }], ["Which country.", B.ix_country || [], function(k){ return nice(k, true).replace(/ \\([A-Z]{2}\\)$/, ""); }]].forEach(function(x){
      if (!x[1].length) return; host.appendChild(vbH2(x[0])); host.appendChild(vbBars(x[1].slice(0, 5).map(function(r){ return { name: x[2](r.key), count: r.count }; })));
    });
  }
  function vbHealth(S, host){
    var T0 = S.totals, ready = T0.model_ready || 0, failed = T0.model_load_failed || 0, bad = ready + failed > 0 && failed / (ready + failed) > 0.02, modes = map(S.breakdowns.mode), acting = (modes.guard || 0) + (modes.heal || 0) > 0;
    host.appendChild(vbTop(bad ? "GenClass needs a look." : "GenClass is working.", bad ? "It could not start on some page loads." : "It last heard from your app " + ago(S.lastEvent) + "."));
    var facts = [];
    if (ready + failed) facts.push([share(ready, ready + failed), "of the time it started"]);
    if (T0.latency_ms_n) facts.push([fmt(T0.latencyAvgMs) + " ms", "to make up its mind"]);
    facts.push([acting ? fmt(T0.interventions) : "Only watching", acting ? "problems fixed as they happened" : "it changes nothing on your site"]);
    var f = el("div", "vb-facts"); facts.forEach(function(x){ var d = el("div"); d.appendChild(el("b", null, x[0])); d.appendChild(el("span", null, x[1])); f.appendChild(d); }); host.appendChild(f);
  }
  function vbRender(S, live){
    var on = vibe(), n = document.getElementById("vb-n");
    [["vb-home", vbHome], ["vb-fix", vbProblems], ["vb-pages", vbPages], ["vb-visits", vbVisits], ["vb-health", vbHealth]].forEach(function(x){
      var host = document.getElementById(x[0]); if (!host) return; host.textContent = ""; host.classList.toggle("hidden", !live);
      if (on && live) x[1](S, host);
    });
    var k = on && live ? useful(problemList(S)).length : 0; if (n) n.textContent = k ? String(k) : "";
  }
  document.addEventListener("gc-mode", function(){ if (shownS) render(shownS); });
`;

/** The simple look: one centred column, big sans type, one ink button and one outline; every rule only in Vibe Coder. */
export const VIBE_CSS = `
.vb-wait{padding:clamp(80px,18vh,180px) 0;text-align:center;font-size:19px;color:var(--ink2)}
.vb-nav{display:flex;align-items:stretch;gap:2px;margin:0 auto}
.vb-nav a{display:inline-flex;align-items:center;gap:7px;padding:0 14px;height:100%;min-height:44px;font:500 15.5px var(--sans);color:var(--ink2);text-decoration:none;white-space:nowrap;box-shadow:inset 0 -2px 0 transparent}
.vb-nav a:hover{color:var(--ink)}
.vb-nav a[aria-current=page],.vb-nav a[aria-current=true]{color:var(--ink);box-shadow:inset 0 -2px 0 var(--ink)}
.vb-nav b{font:600 12.5px/20px var(--sans);min-width:20px;padding:0 5px;text-align:center;background:var(--ink);color:var(--paper)}
.vb-nav b:empty{display:none}
.sb-top .mode-t{display:none}
.sb-side .mode-t{margin:0 12px 10px}
@media (min-width:1240px){.sb-top .mode-t{display:inline-flex}.sb-side .mode-t{display:none}}
:root[data-mode="vibe"] .sb-rail,:root[data-mode="vibe"] .sb-menu,:root[data-mode="vibe"] .sb-mid,:root[data-mode="vibe"] .sb-ib.sb-burger,:root[data-mode="vibe"] .sb-right>span:empty,
:root[data-mode="vibe"] #hstatus,:root[data-mode="vibe"] #hconnect,:root[data-mode="vibe"] .sb-help,:root[data-mode="vibe"] .phead,:root[data-mode="vibe"] #mc [data-v]:not([data-vibe]):not([data-both]){display:none}
:root[data-mode="vibe"] .sb-th{display:none}
:root[data-mode="vibe"] .sb-top{height:auto;min-height:64px;flex-wrap:wrap;gap:0 8px;padding:0 24px;border-bottom-color:#E9E9E7}
:root[data-mode="vibe"] .sb-home{display:flex;justify-content:flex-start;height:62px}
:root[data-mode="vibe"] .sb-home svg,:root[data-mode="vibe"] .sb-home img{width:26px;height:26px}
:root[data-mode="vibe"] .sb-top .mode-t{display:inline-flex}
:root[data-mode="vibe"] .vb-nav{align-self:stretch}
:root[data-mode="vibe"] .sb-cr{font-size:15.5px}
:root[data-mode="vibe"] .sb-page{max-width:1120px;padding:clamp(40px,6.5vw,92px) 24px 96px}
.vb-head{text-align:center;margin:0 auto clamp(36px,4.5vw,64px)}
.vb-head h1{font-family:var(--sans);font-weight:600;font-size:clamp(38px,6.4vw,84px);line-height:1;letter-spacing:-.045em;text-wrap:balance}
.vb-head>p{margin:clamp(14px,1.5vw,22px) auto 0;font-size:clamp(18px,1.7vw,23px);line-height:1.4;letter-spacing:-.01em;color:var(--ink2);max-width:36ch;text-wrap:balance}
.vb-go{display:flex;flex-wrap:wrap;gap:10px}
.vb-head .vb-go{justify-content:center;margin-top:clamp(22px,2.4vw,34px)}
.vb-btn,a.vb-btn{all:unset;box-sizing:border-box;cursor:pointer;display:inline-grid;place-items:center;min-height:54px;padding:0 26px;background:var(--ink);color:var(--paper);border:2px solid var(--ink);font:600 17px/1.2 var(--sans);letter-spacing:-.01em;text-align:center}
.vb-btn:hover{background:var(--green-h);border-color:var(--green-h)}
.vb-btn.two,a.vb-btn.two{background:var(--paper);color:var(--ink)}
.vb-btn.two:hover{background:var(--s75);border-color:var(--ink)}
.vb-btn:focus-visible{outline:3px solid var(--accent);outline-offset:3px}
.vb-h2{font-family:var(--sans);font-weight:600;font-size:clamp(28px,3.6vw,46px);line-height:1.06;letter-spacing:-.04em;text-align:center;margin:clamp(56px,7.5vw,104px) 0 clamp(24px,2.8vw,38px)}
.vb-cards{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px;align-items:stretch}
.vb-cards.n2{grid-template-columns:repeat(2,minmax(0,1fr));max-width:800px;margin:0 auto}
.vb-cards.n1{grid-template-columns:minmax(0,480px);justify-content:center}
.vb-list{display:grid;gap:20px;max-width:900px;margin:0 auto}
.vb-card{display:flex;flex-direction:column;border:1px solid #DEDEDA;background:var(--paper);min-width:0}
.vb-art{display:block;width:100%;background:#F4F4F2;padding:18px 26px;aspect-ratio:240/140}
.vb-ct{display:flex;flex-direction:column;flex:1;gap:8px;padding:22px 22px 24px;min-width:0}
.vb-card h3{font-size:22px;line-height:1.16;letter-spacing:-.025em;font-weight:600}
.vb-card p{font-size:16.5px;line-height:1.45;color:var(--ink2);overflow-wrap:anywhere}
.vb-card .vb-at{font-size:14.5px;color:var(--ink3)}
.vb-card .vb-go{margin-top:auto;padding-top:12px}
.vb-card .vb-btn{min-height:46px;padding:0 18px;font-size:15.5px}
.vb-cards .vb-btn{width:100%}
@media (min-width:720px){.vb-list .vb-card{flex-direction:row}.vb-list .vb-art{width:272px;flex:none;aspect-ratio:auto}.vb-list .vb-ct{padding:26px 28px}}
@media (max-width:900px){.vb-cards,.vb-cards.n2,.vb-cards.n1{grid-template-columns:minmax(0,1fr);max-width:520px;margin:0 auto}}
.vb-art *{fill:none;stroke-width:2.4;stroke-linecap:square;stroke-linejoin:miter;vector-effect:none}
.vb-art .w{stroke:#BDBDB8;fill:none;stroke-width:1.6}.vb-art rect.w{fill:#fff}
.vb-art .g{stroke:#C9C9C4}.vb-art .f{stroke:#ECECE9}.vb-art .k{stroke:var(--ink)}.vb-art .x{stroke:var(--warn-f)}
.vb-art .d{stroke-dasharray:6 6}.vb-art .sf{fill:rgba(224,83,59,.10)}.vb-art .xf{fill:var(--warn-f);stroke:none}
.vb-art text{stroke:none;font:600 13px var(--sans)}.vb-art .kt{fill:var(--ink)}.vb-art .xt{fill:var(--warn-f)}.vb-art .big{font:600 26px var(--mono)}
.vb-rest{text-align:center;margin-top:24px}
.vb-small{max-width:900px;margin:28px auto 0}
.vb-small summary{cursor:pointer;font:500 17px var(--sans);color:var(--ink2);padding:12px 0;text-align:center;list-style:none;text-decoration:underline;text-underline-offset:4px}
.vb-small summary::-webkit-details-marker{display:none}
.vb-small .vb-list{margin-top:14px}
.vb-days{max-width:900px;margin:0 auto}
.vb-dl{display:flex;align-items:flex-end;gap:clamp(2px,.6vw,8px);height:180px;border-bottom:2px solid var(--ink)}
.vb-dl i{flex:1;min-width:0;background:#D9D9D5}.vb-dl i.top{background:var(--warn-f)}
.vb-dx{display:flex;justify-content:space-between;font-size:14px;color:var(--ink3);margin-top:8px}
.vb-days figcaption{text-align:center;font-size:17px;color:var(--ink2);margin-top:16px}
.vb-bars{list-style:none;max-width:820px;margin:0 auto;display:grid;gap:20px}
.vb-bars li{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 20px;align-items:baseline;font-size:18px}
.vb-bars span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;letter-spacing:-.01em}
.vb-bars b{font-weight:500;color:var(--ink2);font-variant-numeric:tabular-nums}
.vb-bars i{grid-column:1/-1;height:10px;background:var(--ink)}
.vb-facts{display:flex;flex-wrap:wrap;justify-content:center;gap:28px clamp(36px,6vw,88px);text-align:center}
.vb-facts b{display:block;font:600 clamp(30px,3.6vw,46px)/1.08 var(--sans);letter-spacing:-.04em}
.vb-facts span{display:block;margin-top:6px;font-size:16.5px;color:var(--ink2)}
/* what goes well (src/good-ui.ts), under what to fix */
.vb-good{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;max-width:900px;margin:0 auto}
.vb-good>:only-child,.vb-good>article:only-of-type,.vb-good>p,.vb-good>.goodask{grid-column:1/-1}
.vb-good>*{border:1px solid #DEDEDA;padding:26px 28px;background:var(--paper)}
.vb-good h3{font-size:24px;line-height:1.16;letter-spacing:-.025em;font-weight:600;overflow-wrap:anywhere}
.vb-good p{font-size:17px;line-height:1.45;color:var(--ink2);overflow-wrap:anywhere}
.vb-good h3+p,.vb-good p+p{margin-top:8px}
.vb-good .lnk{color:var(--ink);text-decoration:underline;text-underline-offset:4px}
.vb-good .goodask>p:first-child{color:var(--ink);font-size:19px}
.vb-good .goodask .vb-btn{min-height:46px;padding:0 20px;font-size:15.5px}
.vb-facts+.vb-good{margin-top:clamp(28px,3vw,44px)}
@media (max-width:720px){.vb-good{grid-template-columns:minmax(0,1fr)}}
.vb-more{max-width:820px;margin:clamp(56px,7.5vw,104px) auto 0;border-top:1px solid #DEDEDA}
.vb-more a{display:flex;justify-content:space-between;gap:16px;padding:20px 2px;border-bottom:1px solid #DEDEDA;font:500 20px/1.2 var(--sans);letter-spacing:-.02em;text-decoration:none}
.vb-more a:hover{background:var(--s75)}
.vb-tabs{display:inline-flex;flex-wrap:wrap;justify-content:center;gap:4px;margin-top:26px;border:1px solid #DEDEDA;padding:4px}
.vb-tabs a{padding:0 16px;height:40px;line-height:40px;font-size:15.5px;font-weight:500;color:var(--ink2);text-decoration:none}
.vb-tabs a:hover{color:var(--ink)}.vb-tabs a.on{background:var(--ink);color:var(--paper)}
.vb-foot{text-align:center;margin-top:clamp(56px,7vw,96px)}
.vb-foot button{all:unset;cursor:pointer;font-size:16px;color:var(--ink2);text-decoration:underline;text-underline-offset:4px;padding:10px}
.vb-foot button:hover{color:var(--ink)}.vb-foot button:focus-visible{outline:2px solid var(--accent)}
/* the Dev views this mode keeps: their own headings are quieter, and their labels go */
:root[data-mode="vibe"] #mc :is(.blk,.pnl,.wz:not(.gl),.pcard,.finds .find){border-color:#DEDEDA;border-radius:0}
:root[data-mode="vibe"] #cyber .blk-h,:root[data-mode="vibe"] #mcp .blk-h .aside,:root[data-mode="vibe"] #recent-s .blk-h,:root[data-mode="vibe"] #loop>.blk-h:first-child{display:none}
:root[data-mode="vibe"] :is(#settings,#mcp,#cyber,#forwarding,#export,#prolock,#nodata){max-width:820px;margin-inline:auto}
:root[data-mode="vibe"] :is(#settings,#mcp) .blk-h h2{font-size:22px;letter-spacing:-.025em}
:root[data-mode="vibe"] #mc .btn:not(.sm):not(.ico){min-height:46px;padding:0 20px;font-size:15.5px;font-weight:600}
/* the account's pages: Apps, New app, Settings, Plan, Email reports, GitHub */
:root[data-mode="vibe"] .sb-ph{display:block;text-align:center;margin-bottom:clamp(30px,4vw,56px)}
:root[data-mode="vibe"] .sb-ph>div{margin:0 auto}
:root[data-mode="vibe"] :is(.sb-ph,.newp .pnl-h,.pnl-h) h1{font-family:var(--sans);font-weight:600;font-size:clamp(38px,5.8vw,76px);line-height:1;letter-spacing:-.045em;text-wrap:balance}
:root[data-mode="vibe"] .sb-ph p{margin:16px auto 0;font-size:19px;color:var(--ink2);max-width:44ch;text-wrap:balance}
:root[data-mode="vibe"] #mc .pgrid{gap:20px}
:root[data-mode="vibe"] #mc :is(.pcard,.pnew,.empty-p){border-radius:0;min-height:190px;padding:26px}
:root[data-mode="vibe"] #mc .pcard h2{font-size:27px;letter-spacing:-.03em;font-weight:600}
:root[data-mode="vibe"] #mc .pcard .meta{font-size:16px;color:var(--ink2);gap:10px}
:root[data-mode="vibe"] #mc .pcard .acts{font-size:15px}
:root[data-mode="vibe"] #mc .pcard .bdg{all:unset;font:600 16px var(--sans);color:var(--ink)}
:root[data-mode="vibe"] #mc .pcard .bdg i{display:none}
:root[data-mode="vibe"] #mc .pnew{font-size:18px;border-style:solid;border-color:#DEDEDA}
:root[data-mode="vibe"] #mc .psearch:has(~*){display:none}
:root[data-mode="vibe"] #mc .ptool{display:none}
:root[data-mode="vibe"] #mc .newp{border:0;background:none;text-align:center}
:root[data-mode="vibe"] #mc .newp .pnl-h{border:0;padding-bottom:26px;background:none}
:root[data-mode="vibe"] #mc .newp .frow{display:block;border:0;padding:0 24px}
:root[data-mode="vibe"] #mc .newp .frow label{display:none}
:root[data-mode="vibe"] #mc .newp input{min-height:62px;font-size:20px;text-align:center}
:root[data-mode="vibe"] #mc .newp .pnl-f{display:block;border:0;background:none;padding:18px 24px}
:root[data-mode="vibe"] #mc .newp .pnl-f .row{justify-content:center}
:root[data-mode="vibe"] #mc :is(#security,#sessions,#delete,#manage){max-width:820px;margin-inline:auto}
:root[data-mode="vibe"] #mc :is(.blk-h,.pnl-h) h2{font-size:24px;letter-spacing:-.03em;font-weight:600;font-family:var(--sans)}
:root[data-mode="vibe"] #mc :is(p.intro,.rp-note,.gh-note){font-size:16.5px;color:var(--ink2)}
:root[data-mode="vibe"] #mc table.cmp tbody{display:none}
:root[data-mode="vibe"] #mc :is(.cmp-n,.cmp-pr){font-family:var(--sans)}
:root[data-mode="vibe"] #mc .cmp-n{font-size:22px;letter-spacing:-.03em}
:root[data-mode="vibe"] #mc table.cmp thead th:first-child{width:0;padding:0}
:root[data-mode="vibe"] #mc table.cmp col.k{width:0}
@media (max-width:760px){:root[data-mode="vibe"] #mc :is(table.cmp,table.cmp thead,table.cmp tr,table.cmp thead th:not(:first-child)){display:block;width:100%;min-width:0}:root[data-mode="vibe"] #mc table.cmp :is(colgroup,thead th:first-child){display:none}:root[data-mode="vibe"] #mc table.cmp thead th{padding:22px 18px}}
.vb-cmp{margin:18px 0 6px}
:root[data-mode="vibe"] :is(#settings,#projects){scroll-margin-top:140px}
:root[data-mode="vibe"] .planpage #plan{gap:20px}
:root[data-mode="vibe"] .planpage #plan .plan{width:100%;max-width:480px;border-radius:0;background:var(--panel);border:1px solid #DEDEDA;padding:28px}
:root[data-mode="vibe"] .planpage #plan .plan :is(h3){font-size:28px;letter-spacing:-.035em}
:root[data-mode="vibe"] .planpage #plan .plan .price{font-family:var(--sans);font-size:17px}
:root[data-mode="vibe"] .planpage #plan .plan li{font-size:15.5px}
:root[data-mode="vibe"] .planpage #plan .plan .act .btn{width:100%;justify-content:center;min-height:52px;font-size:16px}
/* adding GenClass: the prompt for an AI, and the other ways behind one press */
:root[data-mode="vibe"] .wz{text-align:center}
:root[data-mode="vibe"] .wz:not(.gl){border:0;padding:0;background:none}
:root[data-mode="vibe"] .wz h2{font-size:clamp(34px,5vw,64px);line-height:1.02;letter-spacing:-.045em;font-weight:600}
:root[data-mode="vibe"] .wz-sub,:root[data-mode="vibe"] .wz-panel>p{font-size:19px;max-width:34ch;margin-inline:auto;text-wrap:balance}
:root[data-mode="vibe"] .wz:not(.all) .wz-ways{display:none}
:root[data-mode="vibe"] .wz-ways{text-align:left}
:root[data-mode="vibe"] .wz-rec{margin-inline:auto}
:root[data-mode="vibe"] .wz.all .vb-ways{display:none}
:root[data-mode="vibe"] .wz-code{text-align:left;font:16px/1.55 var(--sans);padding:22px 24px;background:#F4F4F2;border:0;max-height:220px}
:root[data-mode="vibe"] .wz-go{background:var(--ink);color:var(--paper);min-height:58px;font-size:18px;font-weight:600;padding:0 34px}
:root[data-mode="vibe"] .wz-line,:root[data-mode="vibe"] .shp{text-align:left}
.vb-ways{all:unset;cursor:pointer;display:block;margin:18px auto 0;font-size:16px;color:var(--ink2);text-decoration:underline;text-underline-offset:4px;text-align:center}
.vb-ways:hover{color:var(--ink)}.vb-ways:focus-visible{outline:2px solid var(--accent);outline-offset:4px}
:root[data-mode="vibe"] .wz+.wz:not(.gl){margin-top:44px}
:root[data-mode="vibe"] .wz-wait{display:flex;justify-content:center;align-items:center;text-align:left}
:root[data-mode="vibe"] .wz-wait:not(.gl){border-top:1px solid #DEDEDA;padding-top:32px}
:root[data-mode="vibe"] .wz-wait h2{font-size:22px;letter-spacing:-.025em;line-height:1.2}
:root[data-mode="vibe"] .nd-also{display:none}
@media (max-width:1023px){
  :root[data-mode="vibe"] .vb-nav{order:9;flex:1 0 100%;margin:0 -12px;border-top:1px solid #E9E9E7;overflow-x:auto;scrollbar-width:none}
  :root[data-mode="vibe"] .vb-nav a{flex:1;justify-content:center;min-height:48px;padding:0 10px}
  :root[data-mode="vibe"] .sb-right{margin-left:auto}
  :root[data-mode="vibe"] .sb-top{padding:0 12px}
}
@media (min-width:1024px){:root[data-mode="vibe"] .sb-top{flex-wrap:nowrap}}
@media (max-width:560px){
  :root[data-mode="vibe"] .sb-home{width:32px}
  :root[data-mode="vibe"] .sb-cr .nm{max-width:86px}
  :root[data-mode="vibe"] .vb-nav a{padding:0 6px;font-size:14.5px;gap:5px}
  :root[data-mode="vibe"] .sb-page{padding-inline:16px}
  :root[data-mode="vibe"] .sb-top .mode-t button{padding:0 7px;font-size:12px}
  .vb-head .vb-btn{width:100%}
  .vb-tabs{display:flex}.vb-tabs a{flex:1;padding:0 6px;font-size:14.5px;white-space:nowrap}
  .vb-dl{height:130px}
}
`;
