// Shared clips on the page (src/share.ts has the routes): the Share panel in the dashboard's recording player, the
// app's list of links, and the public page of one link.
//
// Invariants:
// - The panel's preview is what the link will show: the server cuts it with the same options, and the same player shows
//   both (src/watch-ui.ts ClipShow). Nothing is public until "Create link" is pressed.
// - Nothing is posted anywhere by a press here except to the owner's own Slack or Discord channel: X and GitHub open
//   their own form, filled in.
// - The public page says only what its row holds, all of it escaped, and loads nothing from another site: no font, no
//   script, no counter. Its one link to genclass.dev says where the visitor came from (?src=share).
// - The clients are self-contained functions put in the page as text, after WATCH_JS (as src/heat-ui.ts).

import { embed, esc } from "./escape.js";
import type { SharePage } from "./share-store.js";
import { markSvg } from "./mark.js";
import { ICON_LINKS } from "./studio.js";
import { WATCH_CSS, WATCH_JS } from "./watch-ui.js";

const source = (fn: () => void): string => fn.toString().replace(/<\/(script)/gi, "<\\/$1");
const wrap = (fn: () => void): string => `(function(__name){(${source(fn)})();})(function(t){return t;});`;

/** The brand's line under a clip. */
export const sharedBy = (fix: boolean): string => (fix ? "Fixed live by GenClass" : "Caught by GenClass");

// ------------------------------------------------------------------------------------------------- the public page

const PAGE_CSS = `
:root{color-scheme:dark;--accent:#3DDC97;--warn-f:#FF6A4D;--panel:#14171D;--ink:#E9EBF1;--ink2:#AEB4C2;--ink3:#8B92A2;--sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--num:ui-monospace,SFMono-Regular,Menlo,monospace;--mono:var(--num)}
:root,:root[data-theme="light"]{--lw-bg:#0B0D11;--lw-frame:#14171D;--lw-frame-b:#262B35;--lw-bar:#0E1116;--lw-shadow:0 18px 44px rgba(0,0,0,.5)}
*{box-sizing:border-box;margin:0}
html,body{height:100%}
body{background:#0B0D11;color:var(--ink);font:16px/1.5 var(--sans);-webkit-font-smoothing:antialiased}
main{min-height:100%;display:flex;flex-direction:column;max-width:1240px;margin:0 auto;padding:clamp(20px,4vh,44px) 20px 20px}
h1{font-size:clamp(22px,3vw,32px);line-height:1.15;font-weight:600;letter-spacing:-.02em;text-align:center;text-wrap:balance;overflow-wrap:anywhere}
.sub{margin:8px auto 0;color:var(--ink3);font-size:15px;text-align:center}
#clips{flex:1;margin-top:clamp(18px,3vh,32px)}
.bar{display:flex;align-items:center;gap:14px;max-width:560px;width:100%;margin:18px auto 0}
.bar button{width:34px;height:34px;flex:none;display:inline-flex;align-items:center;justify-content:center;border:0;background:#E9EBF1;color:#0B0D11;cursor:pointer}
.bar button svg{width:14px;height:14px}
.bar i{flex:1;height:4px;background:#232832;position:relative;overflow:hidden}
.bar i b{position:absolute;left:0;top:0;bottom:0;width:0;background:var(--accent)}
footer{display:flex;justify-content:center;margin-top:26px;font-size:14px;color:var(--ink3)}
footer a{display:inline-flex;align-items:center;gap:8px;color:var(--ink2);text-decoration:none}
footer a:hover{color:var(--ink)}
:is(a,button):focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.end{margin:auto;text-align:center;display:grid;gap:10px;justify-items:center}
.end p{color:var(--ink3)}
`;

const footer = (line: string): string => `<footer><a href="https://genclass.dev/?src=share">${markSvg(18)}${esc(line)}</a></footer>`;

/** /s/<id>. `s` null: a link that never was or has ended. */
export function sharePage(nonce: string, s: { id: string; url: string; title: string; expires: string; page: SharePage } | null): string {
  const title = s ? s.title : "This link has ended";
  const line = s ? sharedBy(s.page.fix) : "GenClass finds and fixes bugs while your app runs";
  const about = s ? `${s.page.clip.says[0]?.s ?? "A few seconds of a real visit."} ${line}.` : "";
  const og = s
    ? `<meta name="description" content="${esc(about)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="GenClass"><meta property="og:url" content="${esc(s.url)}">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(about)}">
<meta property="og:image" content="https://genclass.dev/og.png"><meta name="twitter:card" content="summary_large_image">
`
    : "";
  const head = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#0B0D11">
<title>${esc(title)}</title>
${og}${ICON_LINKS}
<style nonce="${nonce}">${WATCH_CSS}${PAGE_CSS}</style>
</head>`;
  if (!s) return `${head}<body><main><div class="end"><h1>${esc(title)}</h1><p>Whoever made it deleted it, or its 30 days are over.</p></div>${footer(line)}</main></body></html>`;
  const p = s.page;
  const sub = [p.app, p.counts ?? (p.before ? "A few seconds of two real visits." : "A few seconds of a real visit.")].filter(Boolean).join(" \u00b7 ");
  const data = { share: true, id: s.id, clip: p.clip, before: p.before ?? null };
  return `${head}
<body><main>
<h1>${esc(title)}</h1>
<p class="sub">${esc(sub)}</p>
<div id="clips" aria-label="${esc(about)}"></div>
<p class="sub" id="note" role="status"></p>
<div class="bar"><button type="button" id="pp" aria-label="Pause"></button><i aria-hidden="true"><b id="at"></b></i></div>
${footer(line)}
</main>
<script type="application/json" id="project">${embed(data)}</script>
<script nonce="${nonce}">${WATCH_JS}${SHARE_PAGE_JS}</script>
</body></html>`;
}

/* eslint-disable */
function sharePageClient(): void {
  const W = (window as any).__gcWatch;
  const P = W.P;
  const $ = (id: string): any => document.getElementById(id);
  const get = (part: string): Promise<any> => fetch("/s/" + P.id + "/" + part + ".json", { credentials: "omit" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const ICON: Record<string, string> = { pause: "M6 4h4v16H6zM14 4h4v16h-4z", play: "M7 4.5v15l13-7.5z" };
  const pp = $("pp");
  const button = (on: boolean): void => {
    pp.setAttribute("aria-label", on ? "Pause" : "Play");
    pp.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="' + (on ? ICON.pause : ICON.play) + '"/></svg>';
  };
  button(true);
  void Promise.all([P.before ? get("before") : null, get("clip")]).then(([before, clip]) => {
    if (!clip) {
      $("note").textContent = "This clip did not load. Reload the page to try again.";
      return;
    }
    const list: any[] = [];
    if (before) list.push({ label: P.before.label, clip: before, says: P.before.says });
    list.push({ label: before ? P.clip.label : "", clip, says: P.clip.says });
    const top = $("clips");
    // what is left of the window under the title, for the bar and the line at the end
    const room = (): number => Math.max(300, window.innerHeight - top.getBoundingClientRect().top - window.scrollY - 140);
    const show = new W.ClipShow(top, list, room);
    show.tick = (t: number, ms: number) => ($("at").style.width = Math.min(100, ms ? (t / ms) * 100 : 0) + "%");
    const set = (on: boolean): void => {
      show.playing = on;
      button(on);
    };
    // whoever asked their system for less motion starts it themself
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) set(false);
    pp.addEventListener("click", () => set(!show.playing));
  });
}
const SHARE_PAGE_JS = wrap(sharePageClient);

// ------------------------------------------------------------------------------------------------- the dashboard

export const SHARE_CSS = `
.shr{position:absolute;top:0;right:0;bottom:0;width:348px;max-width:100%;display:none;flex-direction:column;background:#0E1116;border-left:1px solid #1C2028;color:#E9EBF1;overflow:auto;z-index:4;font-size:13.5px}
.rc-player.sharing .shr{display:flex}
.rc-player.sharing :is(.rc-ctl,#rc-share,#rc-del,#rc-close){display:none!important}
.rc-player.sharing .rc-stage>.lw-tile{display:none}
.rc-player.sharing :is(.rc-top,.rc-stage){margin-right:348px}
.shr-h{display:flex;align-items:center;justify-content:space-between;padding:12px 12px 12px 18px;border-bottom:1px solid #1C2028;font-weight:600;font-size:14px}
.shr-b{padding:18px;display:grid;gap:18px}
.shr label.t,.shr .t{display:block;font-size:12.5px;color:#8B92A2;margin-bottom:7px}
.shr input[type=text]{width:100%;height:36px;padding:0 10px;border:1px solid #2C323D;border-radius:0;background:#0B0D11;color:#E9EBF1;font:14px var(--sans)}
.shr :is(input,button,a):focus-visible{outline:2px solid #3DDC97;outline-offset:1px}
.shr-seg{display:grid;grid-template-columns:1fr 1fr 1fr;border:1px solid #2C323D}
.shr-seg button{height:32px;border:0;background:transparent;color:#AEB4C2;font:13px var(--sans);cursor:pointer}
.shr-seg button+button{border-left:1px solid #2C323D}
.shr-seg button[aria-pressed="true"]{background:#232832;color:#E9EBF1}
.shr-sw{display:grid;gap:2px}
.shr-sw button{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;min-height:34px;padding:0;border:0;background:transparent;color:#E9EBF1;font:13.5px var(--sans);text-align:left;cursor:pointer}
.shr-sw i{width:28px;height:16px;border-radius:8px;background:#2C323D;position:relative;flex:none;transition:background .2s}
.shr-sw i::after{content:"";position:absolute;left:2px;top:2px;width:12px;height:12px;border-radius:50%;background:#E9EBF1;transition:transform .2s}
.shr-sw [aria-pressed="true"] i{background:#3DDC97}
.shr-sw [aria-pressed="true"] i::after{transform:translateX(12px)}
.shr-cut{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.shr-step{display:flex;align-items:center;border:1px solid #2C323D}
.shr-step button{width:30px;height:32px;border:0;background:transparent;color:#AEB4C2;font:16px/1 var(--sans);cursor:pointer}
.shr-step button:hover{color:#E9EBF1}
.shr-step b{flex:1;text-align:center;font:12.5px var(--num)}
.shr .go{height:40px;border:0;background:#3DDC97;color:#07130D;font:600 14px var(--sans);cursor:pointer;width:100%}
.shr .go:disabled{opacity:.55;cursor:default}
.shr .n{color:#8B92A2;font-size:12.5px;line-height:1.45}
.shr .bad{color:#FF8E77;font-size:13px;line-height:1.45}
.shr .bad a,.shr .n a{color:inherit;text-decoration:underline;text-underline-offset:3px}
.shr-l{display:grid;grid-template-columns:1fr auto}
.shr-l button{height:36px;padding:0 14px;border:0;background:#E9EBF1;color:#0B0D11;font:600 13px var(--sans);cursor:pointer}
.shr-acts{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.shr-acts :is(button,a){display:flex;align-items:center;justify-content:center;height:36px;padding:0 8px;border:1px solid #2C323D;background:transparent;color:#E9EBF1;font:13px var(--sans);text-decoration:none;cursor:pointer;text-align:center}
.shr-acts :is(button,a):hover{border-color:#5E6576}
.shr-acts :disabled{opacity:.55;cursor:default}
.shr .txt{border:0;background:transparent;padding:0;color:#AEB4C2;font:13px var(--sans);text-decoration:underline;text-underline-offset:3px;cursor:pointer;justify-self:start}
.shr .txt:hover{color:#E9EBF1}
.shr hr{border:0;border-top:1px solid #1C2028;width:100%;margin:0}
.shr-film{display:none;width:100%;max-width:1100px;padding:18px 18px 12px;background:#0B0D11}
.rc-player.sharing .shr-film{display:block}
.shr-by{margin:8px 0 0;text-align:center;font:13px var(--sans);color:#8B92A2}
@media (max-width:860px){.rc-player.sharing :is(.rc-top,.rc-stage){margin-right:0}.rc-player.sharing .rc-stage{flex:0 0 42%;padding:8px}.shr{position:static;width:auto;flex:1;border-left:0;border-top:1px solid #1C2028}}
`;

/** The Share panel and the preview it plays in; put inside the player's dialog by the client. */
function shareClient(): void {
  const W = (window as any).__gcWatch;
  if (!W || !W.P || !W.P.account || W.P.member || W.P.locked || !W.P.id) return;
  const P = W.P, mk = W.mk;
  const API = "/api/account/projects/" + encodeURIComponent(P.id) + "/shares";
  const $ = (id: string): any => document.getElementById(id);
  const player = $("rc-player"), stage = $("rc-stage"), views = $("recordings");
  if (!player || !stage || !views) return;
  const day = (iso: string): string => new Date(iso).toLocaleDateString("en", { month: "short", day: "numeric" });
  const clock = (ms: number): string => Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  const call = (method: string, path: string, body?: any): Promise<any> =>
    fetch(path, { method, credentials: "same-origin", headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }).then((r) =>
      r.status === 204 ? {} : r.json().catch(() => ({})).then((j: any) => {
        if (r.ok) return j;
        const e: any = new Error((j && j.error) || "the server answered " + r.status);
        e.up = j && j.upgrade_url;
        throw e;
      }),
    );
  const say = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? "" : ".");

  // ---- the preview, and the panel beside it
  const film = mk("div", "shr-film");
  const clips = mk("div");
  const by = mk("p", "shr-by");
  film.appendChild(clips);
  film.appendChild(by);
  stage.appendChild(film);
  const panel = mk("aside", "shr");
  panel.setAttribute("aria-label", "Share this moment");
  player.appendChild(panel);

  interface State {
    rec: string;
    at: number;
    words: string;
    images: boolean;
    name: boolean;
    counts: boolean;
    before: boolean;
    before_rec: string | null;
    from: number | null;
    to: number | null;
    title: string;
    typed: boolean;
  }
  let st: State | null = null;
  let view: any = null; // the last preview's answer
  let link: any = null; // the link made here
  let show: any = null;
  let asked = 0;
  let wait: any = null;
  // a link is made only from settings whose preview is on the screen, one press at a time
  let seen = false;
  let busy = false;
  const gate = (): void => {
    ui.go.disabled = !seen || busy;
  };
  const ui: Record<string, any> = {};

  const head = mk("div", "shr-h");
  head.appendChild(mk("span", "", "Share this moment"));
  const x = mk("button", "rc-x", "\u00d7");
  x.type = "button";
  x.setAttribute("aria-label", "Back to the recording (Esc)");
  x.addEventListener("click", close);
  head.appendChild(x);
  panel.appendChild(head);
  const body = mk("div", "shr-b");
  panel.appendChild(body);

  const titleBox = mk("div");
  const tl = mk("label", "t", "Title");
  tl.htmlFor = "sh-title";
  ui.title = mk("input");
  ui.title.type = "text";
  ui.title.id = "sh-title";
  ui.title.maxLength = 90;
  ui.title.autocomplete = "off";
  ui.title.addEventListener("input", () => {
    if (!st) return;
    st.title = ui.title.value;
    st.typed = true;
    changed(false);
  });
  titleBox.appendChild(tl);
  titleBox.appendChild(ui.title);
  body.appendChild(titleBox);

  const wordsBox = mk("div");
  wordsBox.appendChild(mk("span", "t", "Words on the page"));
  const seg = mk("div", "shr-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Words on the page");
  for (const [k, l] of [["none", "Hidden"], ["buttons", "Buttons only"], ["all", "Shown"]]) {
    const b = mk("button", "", l);
    b.type = "button";
    b.setAttribute("data-w", k);
    b.addEventListener("click", () => {
      if (st) st.words = k!;
      changed(true);
    });
    seg.appendChild(b);
  }
  wordsBox.appendChild(seg);
  body.appendChild(wordsBox);

  const sw = mk("div", "shr-sw");
  const toggle = (k: "images" | "name" | "counts" | "before", label: string): any => {
    const b = mk("button");
    b.type = "button";
    b.appendChild(mk("span", "", label));
    b.appendChild(mk("i"));
    b.addEventListener("click", () => {
      if (st) st[k] = !st[k];
      changed(true);
    });
    sw.appendChild(b);
    return (ui[k] = b);
  };
  toggle("before", "Next to a visit where it was not fixed");
  toggle("images", "Images and fonts");
  toggle("name", "App name");
  toggle("counts", "How often it happened");
  body.appendChild(sw);
  ui.other = mk("button", "txt", "Use another visit");
  ui.other.type = "button";
  ui.other.addEventListener("click", () => {
    if (!st || !view || view.befores.length < 2) return;
    const i = view.befores.findIndex((b: any) => b.rec === view.before_rec);
    st.before_rec = view.befores[(i + 1) % view.befores.length].rec;
    changed(true);
  });
  body.appendChild(ui.other);

  const cut = mk("div", "shr-cut");
  const step = (k: "from" | "to", label: string): void => {
    const box = mk("div");
    box.appendChild(mk("span", "t", label));
    const row = mk("div", "shr-step");
    const less = mk("button", "", "\u2212"), at = mk("b"), more = mk("button", "", "+");
    less.type = more.type = "button";
    less.setAttribute("aria-label", label + " a second earlier");
    more.setAttribute("aria-label", label + " a second later");
    const move = (d: number) => () => {
      if (!st || !view) return;
      let a = st.from ?? view.from, b = st.to ?? view.to;
      if (k === "from") a = Math.max(0, Math.min(a + d, b - 2000));
      else b = Math.min(view.ms, Math.max(b + d, a + 2000));
      // a clip is a minute at most: the other end follows
      if (b - a > 60000) k === "from" ? (b = a + 60000) : (a = b - 60000);
      st.from = a;
      st.to = b;
      changed(true);
    };
    less.addEventListener("click", move(-1000));
    more.addEventListener("click", move(1000));
    row.appendChild(less);
    row.appendChild(at);
    row.appendChild(more);
    box.appendChild(row);
    cut.appendChild(box);
    ui[k] = at;
  };
  step("from", "Starts");
  step("to", "Ends");
  body.appendChild(cut);

  ui.go = mk("button", "go", "Create link");
  ui.go.type = "button";
  ui.go.addEventListener("click", create);
  body.appendChild(ui.go);
  ui.note = mk("p", "n");
  body.appendChild(ui.note);
  ui.err = mk("p", "bad");
  ui.err.setAttribute("role", "alert");
  body.appendChild(ui.err);

  const after = mk("div", "shr-b");
  after.style.padding = "0";
  after.style.gap = "12px";
  body.appendChild(after);
  body.appendChild(mk("hr"));
  ui.invite = mk("button", "txt", "Copy an invite for a teammate to this moment");
  ui.invite.type = "button";
  ui.invite.addEventListener("click", invite);
  body.appendChild(ui.invite);
  ui.invited = mk("p", "n");
  ui.invited.setAttribute("role", "status");
  body.appendChild(ui.invited);

  const fail = (box: any, e: any): void => {
    box.textContent = say(e.message);
    if (e.up) {
      const a = mk("a", "", "See the plans");
      a.href = e.up;
      box.appendChild(document.createTextNode(" "));
      box.appendChild(a);
    }
  };
  /** Copy, and say so on the button that did it. */
  function copy(b: any, text: string, done: string): void {
    const was = b.textContent;
    const ok = () => {
      b.textContent = done;
      setTimeout(() => (b.textContent = was), 1600);
    };
    const old = () => {
      const t = mk("textarea");
      t.value = text;
      panel.appendChild(t);
      t.select();
      const did = document.execCommand("copy");
      t.remove();
      if (did) ok();
      else ui.err.textContent = "The link was not copied: select it and copy it.";
    };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(ok, old);
    else old();
  }

  const ask = (): any => {
    const { typed, title, ...o } = st as State;
    void typed;
    void title;
    return o;
  };
  function paint(): void {
    if (!st) return;
    seg.querySelectorAll("button").forEach((b: any) => b.setAttribute("aria-pressed", String(b.getAttribute("data-w") === st!.words)));
    for (const k of ["images", "name", "counts", "before"] as const) ui[k].setAttribute("aria-pressed", String(st[k]));
    const many = view ? view.befores.length : 0;
    ui.before.style.display = many ? "" : "none";
    ui.other.style.display = many > 1 && st.before ? "" : "none";
    ui.from.textContent = view ? clock(st.from ?? view.from) : "";
    ui.to.textContent = view ? clock(st.to ?? view.to) : "";
    if (!st.typed && view) ui.title.value = view.title;
    ui.note.textContent = view ? "Anyone with the link can watch this clip until " + day(view.expires) + "." + (st.words === "all" ? " Names and other text on the page are shown: check the preview." : "") : "";
  }
  /** A setting changed: the preview follows, and a link already made waits for "Update link". */
  function changed(cutAgain: boolean): void {
    paint();
    if (link) {
      ui.go.style.display = "";
      ui.go.textContent = "Update link";
    }
    if (!cutAgain) return;
    seen = false;
    gate();
    clearTimeout(wait);
    wait = setTimeout(preview, 250);
  }
  function preview(): void {
    if (!st) return;
    const mine = ++asked;
    seen = false;
    gate();
    call("POST", API + "/preview", ask())
      .then((j) => {
        if (mine !== asked || !st) return;
        view = j;
        ui.err.textContent = "";
        seen = true;
        gate();
        by.textContent = (j.page.fix ? "Fixed live by GenClass" : "Caught by GenClass") + " \u00b7 genclass.dev";
        const list: any[] = [];
        if (j.before) list.push({ label: j.page.before.label, clip: j.before, says: j.page.before.says });
        list.push({ label: j.before ? j.page.clip.label : "", clip: j.clip, says: j.page.clip.says });
        if (show) show.close();
        show = new W.ClipShow(clips, list, () => Math.max(200, stage.clientHeight - 72));
        paint();
      })
      .catch((e) => {
        if (mine === asked) fail(ui.err, e);
      });
  }
  function create(): void {
    if (!st || !seen || busy) return;
    busy = true;
    gate();
    const from = st;
    ui.err.textContent = "";
    call("POST", API, { ...ask(), title: ui.title.value, ...(link ? { id: link.id } : {}) })
      .then((j) => {
        void links();
        // the panel was closed, or opened on another moment, meanwhile
        if (st !== from) return;
        link = j;
        if (seen) ui.go.style.display = "none";
        else ui.go.textContent = "Update link";
        made();
      })
      .catch((e) => {
        // the link was deleted elsewhere: the next press makes a new one
        if (link && /does not exist/.test(e.message)) {
          link = null;
          after.textContent = "";
          ui.go.textContent = "Create link";
        }
        fail(ui.err, e);
      })
      .then(() => {
        busy = false;
        gate();
      });
  }
  /** What can be done with the link. */
  function made(): void {
    after.textContent = "";
    const l = mk("div", "shr-l"), f = mk("input"), c = mk("button", "", "Copy link");
    f.type = "text";
    f.readOnly = true;
    f.value = link.url;
    f.setAttribute("aria-label", "Link");
    f.addEventListener("focus", () => f.select());
    c.type = "button";
    c.addEventListener("click", () => copy(c, link.url, "Copied"));
    l.appendChild(f);
    l.appendChild(c);
    after.appendChild(l);
    const acts = mk("div", "shr-acts");
    const out = (label: string, href: string): void => {
      const a = mk("a", "", label);
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      acts.appendChild(a);
    };
    out("Post on X", link.post_url);
    if (canFilm()) {
      const v = mk("button", "", "Save video");
      v.type = "button";
      v.addEventListener("click", () => void record(v));
      acts.appendChild(v);
    }
    out(link.issue_url ? "GitHub issue" : "Connect GitHub", link.issue_url || "/account/github");
    for (const k of link.send) {
      const name = k === "slack" ? "Slack" : "Discord";
      const b = mk("button", "", "Send to " + name);
      b.type = "button";
      b.addEventListener("click", () => {
        b.disabled = true;
        ui.err.textContent = "";
        call("POST", API + "/" + link.id + "/send", { kind: k })
          .then(() => (b.textContent = "Sent to " + name))
          .catch((e) => {
            b.disabled = false;
            fail(ui.err, e);
          });
      });
      acts.appendChild(b);
    }
    if (!link.send.length) out("Connect Slack or Discord", "/account/apps/" + P.id + "#forwarding");
    after.appendChild(acts);
    const d = mk("button", "txt", "Delete this link");
    d.type = "button";
    d.addEventListener("click", () => {
      d.disabled = true;
      call("DELETE", API + "/" + link.id)
        .then(() => {
          link = null;
          after.textContent = "";
          ui.go.style.display = "";
          ui.go.textContent = "Create link";
          void links();
        })
        .catch((e) => {
          d.disabled = false;
          fail(ui.err, e);
        });
    });
    after.appendChild(d);
    c.focus();
  }

  // ---- a video of the preview, as the browser draws it: the person picks this tab, and only the clip is in the picture
  const VIDEO = ["video/mp4;codecs=avc1.640028", "video/mp4;codecs=avc1.42E01E", "video/mp4"];
  function canFilm(): boolean {
    const w: any = window;
    const media = w.navigator.mediaDevices;
    return !!(w.CropTarget && w.MediaRecorder && media && media.getDisplayMedia && VIDEO.some((t) => w.MediaRecorder.isTypeSupported(t)));
  }
  async function record(b: any): Promise<void> {
    const was = b.textContent;
    const w: any = window;
    let stream: MediaStream | null = null;
    b.disabled = true;
    ui.err.textContent = "";
    try {
      const target = await w.CropTarget.fromElement(film);
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: false, preferCurrentTab: true } as any);
      const track: any = stream.getVideoTracks()[0];
      try {
        await track.cropTo(target);
      } catch (e) {
        throw new Error("pick this tab in the browser's question, so that only the clip is in the video");
      }
      if (!show) throw new Error("the clip is not ready yet; try again");
      const type = VIDEO.find((t) => w.MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size && parts.push(e.data);
      const stopped = new Promise((r) => (rec.onstop = r));
      const s = show;
      s.playing = true;
      s.restart();
      rec.start(500);
      let whole = false;
      await new Promise<void>((r) => {
        s.ended = () => {
          whole = true;
          r();
        };
        // the person stopped sharing the tab, or changed a setting meanwhile
        track.addEventListener("ended", () => r());
        const look = setInterval(() => {
          if (s.gone) r();
          if (whole || s.gone) clearInterval(look);
          else b.textContent = "Recording " + clock(Math.min(s.t, s.ms));
        }, 250);
      });
      s.ended = null;
      if (rec.state !== "inactive") rec.stop();
      await stopped;
      if (!whole) throw new Error("the video was stopped before the clip ended");
      const a = mk("a");
      a.href = URL.createObjectURL(new Blob(parts, { type: "video/mp4" }));
      a.download = "genclass-clip.mp4";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } catch (e: any) {
      // saying no to the browser's question is an answer, not an error
      if (!e || e.name !== "NotAllowedError") ui.err.textContent = say((e && e.message) || "the video could not be recorded");
    }
    if (stream) for (const t of stream.getTracks()) t.stop();
    b.textContent = was;
    b.disabled = false;
  }

  function invite(): void {
    if (!st) return;
    const q = "?app=" + P.id + "&rec=" + st.rec + "&at=" + st.at;
    ui.invite.disabled = true;
    ui.invited.textContent = "";
    call("POST", "/api/team/invites", {})
      .then((j) => {
        copy(ui.invite, j.url + q, "Copied");
        ui.invited.textContent = "Send it to one person. It adds them to your team and opens this visit. Works once, until " + day(j.expires) + ".";
      })
      .catch((e) => fail(ui.invited, e))
      .then(() => (ui.invite.disabled = false));
  }

  // ---- opening and closing
  function open(at?: number): void {
    const c = W.current();
    if (!c) return;
    W.pause();
    st = { rec: c.rec, at: typeof at === "number" ? at : c.at, words: "buttons", images: false, name: false, counts: false, before: true, before_rec: null, from: null, to: null, title: "", typed: false };
    view = null;
    link = null;
    after.textContent = "";
    ui.title.value = "";
    ui.err.textContent = "";
    ui.invited.textContent = "";
    by.textContent = "";
    ui.go.style.display = "";
    ui.go.textContent = "Create link";
    player.classList.add("sharing");
    paint();
    preview();
    ui.title.focus();
  }
  function close(): void {
    asked++;
    clearTimeout(wait);
    st = null;
    if (show) show.close();
    show = null;
    if (!player.classList.contains("sharing")) return;
    player.classList.remove("sharing");
    window.dispatchEvent(new (window as any).Event("resize"));
    $("rc-share").focus();
  }
  $("rc-share").addEventListener("click", () => open());
  document.addEventListener("gc:share", (e: any) => open(e.detail));
  document.addEventListener("gc:player-closed", close);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && player.classList.contains("sharing")) {
      e.stopPropagation();
      close();
    }
  }, true);

  // ---- the app's links, under its recordings
  const box = mk("section", "blk hidden");
  box.id = "sh-links";
  views.appendChild(box);
  async function links(): Promise<void> {
    const j = await W.getJSON(API);
    if (!j) return;
    box.textContent = "";
    box.classList.toggle("hidden", !j.shares.length);
    if (!j.shares.length) return;
    const h = mk("div", "blk-h");
    h.appendChild(mk("h2", "", "Shared links"));
    box.appendChild(h);
    const wrap = mk("div", "tablewrap"), t = mk("table", "dt"), hr = mk("tr"), tb = mk("tbody"), th = mk("thead");
    for (const s of ["Clip", "Opened", "Ends", ""]) hr.appendChild(mk("th", "", s));
    th.appendChild(hr);
    t.appendChild(th);
    t.appendChild(tb);
    for (const s of j.shares) {
      const r = mk("tr"), a = mk("a", "lnk", s.title), c1 = mk("td"), c4 = mk("td", "rc-go"), d = mk("button", "btn sm ghost", "Delete");
      a.href = s.url;
      a.target = "_blank";
      a.rel = "noopener";
      c1.appendChild(a);
      r.appendChild(c1);
      r.appendChild(mk("td", "", s.views === 1 ? "once" : s.views + " times"));
      r.appendChild(mk("td", "", day(s.expires)));
      d.type = "button";
      d.setAttribute("aria-label", "Delete the link " + s.title);
      d.addEventListener("click", () => {
        d.disabled = true;
        call("DELETE", API + "/" + s.id)
          .then(() => {
            r.remove();
            if (!tb.children.length) box.classList.add("hidden");
          })
          .catch(() => {
            d.disabled = false;
            d.textContent = "Not deleted";
          });
      });
      c4.appendChild(d);
      r.appendChild(c4);
      tb.appendChild(r);
    }
    wrap.appendChild(t);
    box.appendChild(wrap);
  }
  let read = false;
  const onView = (v: string): void => {
    if (v !== "recordings" || read) return;
    read = true;
    void links();
  };
  document.addEventListener("gc:view", (e: any) => onView(e.detail));
  onView(location.hash.slice(1));
}
/** The panel as the dashboard runs it, after WATCH_JS. */
export const SHARE_JS = wrap(shareClient);
