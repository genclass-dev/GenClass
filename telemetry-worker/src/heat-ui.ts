// The heatmap: the dashboard's third view of Live Watch and recordings (docs/runtime/LIVE-WATCH.md section 12), added
// to the app's dashboard by src/pages.ts dashboardPage next to src/watch-ui.ts.
//
//   Where visitors click   the chosen page, drawn again from one recording in watch-ui's script-free frame, with the
//                          clicks of every read visit over it; the most clicked elements, numbered, in a table.
//   How fast pages paint   every page's first and largest contentful paint: the 75th percentile in milliseconds, the
//                          shares of good and poor loads, the usual largest element and where its time goes.
//   What to fix            the measured findings and, on a plan with fix prompts, how to fix each one and one prompt
//                          for the developer's coding agent.
//
// Invariants:
// - Every number is the answer of GET <api>/watch/heat (src/watch-heat.ts): this client adds nothing up and judges
//   nothing. On the sample dashboard the numbers are made up here and the view says "Sample data".
// - The page behind the clicks is watch-ui's Screen (a sandboxed frame, no script). The clicks are drawn on a canvas
//   of this page above that frame, never inside it, and the frame takes no pointer: nothing in a recorded page can
//   be clicked or run. Text a visitor's page held is only ever set as text.
// - Colour: clicks are one blue from light to dark (more clicks, darker), never a rainbow. A rating is always a word
//   ("Good", "Needs work", "Poor"); the table beside the page says everything the colours do.
// - The view stays as it is unless the developer changes it. It is drawn from the visits already read (read=0, an
//   answer that comes at once); visits not read yet are read in the background (part=read) with only the line that
//   counts them changing, and the view is drawn once more when they are in, without dimming and with the same page
//   behind the clicks. Only a period, page or device the developer picks dims it, and only when its answer takes
//   longer than DIM_MS: an answer that comes at once changes the view without a flash.
// - The client is one self-contained function (heatClient), serialised like watch-ui's: it reads watch-ui's helpers
//   from window.__gcWatch and no module-level value.

/** A function's own source for a page script, safe inside its <script> element. */
const source = (fn: () => void): string => fn.toString().replace(/<\/(script)/gi, "<\\/$1");

export const HEAT_CSS = `
:root{--hm-mid:#F2C879}
:root[data-theme="light"]{--hm-mid:#E3A008}
#hm-body.hm-busy{opacity:.55;transition:opacity .15s}
.hm-top{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin:4px 0 14px}
.hm-sum{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13px;color:var(--ink2)}
.hm-sum b{font:600 15px/1 var(--num);color:var(--ink)}
.hm-sum .more{color:var(--ink3)}
.hm-ctl{display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;margin:0 0 14px}
.hm-ctl .sp{flex:1}
.hm-pick{display:inline-flex;align-items:center;gap:8px;font-size:12.5px;color:var(--ink2)}
.hm-pick select{height:28px;max-width:300px;padding:0 6px;border:1px solid var(--ctl-b);border-radius:0;background:var(--s75);color:var(--ink);font:12.5px var(--mono)}
.hm-grid{display:grid;grid-template-columns:minmax(0,1.75fr) minmax(290px,1fr);gap:20px;align-items:start}
@media (max-width:1180px){.hm-grid{grid-template-columns:minmax(0,1fr)}}
.hm-holder{display:flex;justify-content:center;padding:12px;border:1px solid var(--rule);background:var(--s75);min-height:160px}
.hm-port{position:relative;overflow:hidden;flex:none;background:#fff;box-shadow:0 0 0 1px var(--rule2)}
.hm-port .lw-scr{border-radius:0}
.hm-port .lw-cur{display:none}
.hm-heat{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}
.hm-hit{position:absolute;inset:0;outline:none;touch-action:none;cursor:crosshair}
.hm-hit:focus-visible{box-shadow:inset 0 0 0 2px var(--accent)}
.hm-bar{position:absolute;right:0;top:0;bottom:0;width:12px;cursor:pointer;z-index:2}
.hm-bar i{position:absolute;right:3px;width:5px;min-height:16px;border-radius:3px;background:rgba(21,23,31,.6);box-shadow:0 0 0 1px rgba(255,255,255,.75)}
.hm-bar.off{display:none}
.hm-tip{position:absolute;z-index:3;max-width:260px;padding:8px 10px;background:#15171F;color:#fff;font-size:12px;line-height:1.45;pointer-events:none;display:none}
.hm-tip b{display:block;font-weight:600;overflow-wrap:anywhere}
.hm-tip span{color:#C9CDD8}
.hm-msg{position:absolute;left:0;right:0;top:0;padding:8px 12px;background:rgba(21,23,31,.86);color:#fff;font-size:12px;line-height:1.45;z-index:1;pointer-events:none}
.hm-msg.hidden{display:none}
.hm-legend{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap;margin-top:10px;font-size:12px;color:var(--ink3)}
.hm-ramp{display:inline-flex;gap:2px}
.hm-ramp i{display:block;width:16px;height:10px}
.hm-els{max-height:640px;overflow-x:hidden;overflow-y:auto;border:1px solid var(--rule)}
.hm-els table.dt{table-layout:fixed}
.hm-els table.dt th,.hm-els table.dt td{padding-left:10px!important;padding-right:10px!important}
.hm-els table.dt td{white-space:normal;vertical-align:top}
.hm-els th.c1{width:38px}
.hm-els th.c3{width:74px}
.hm-els th.c4{width:62px}
.hm-els td small{display:block;margin-top:2px;font-size:11.5px;color:var(--ink3)}
.hm-els table.dt th{position:sticky;top:0;z-index:1}
.hm-els tr.hm-r{cursor:pointer}
.hm-els tr.hm-r.on td,.hm-els tr.hm-r:focus-visible td{background:var(--s75)}
.hm-els tr.hm-r.away .hm-nm{color:var(--ink3)}
.hm-nm{display:block;color:var(--ink);overflow-wrap:anywhere}
.hm-key{display:block;margin-top:2px;font:11.5px/1.4 var(--mono);color:var(--ink3);overflow-wrap:anywhere}
.hm-tags{display:flex;gap:6px;flex-wrap:wrap;margin-top:5px}
.hm-tags .bdg{margin-left:0!important}
.hm-vt td{white-space:normal!important;vertical-align:top!important}
.hm-vt td.hm-pg{min-width:120px;max-width:240px}
.hm-vt th,.hm-vt td{padding-left:10px!important;padding-right:10px!important}
.hm-vt th:first-child,.hm-vt td:first-child{padding-left:20px!important}
.hm-vt th:last-child,.hm-vt td:last-child{padding-right:20px!important}
.hm-vt .hm-route{display:block;font:12.5px var(--mono);color:var(--ink);overflow-wrap:anywhere}
.hm-vt small{display:block;margin-top:3px;font-size:11.5px;line-height:1.45;color:var(--ink3)}
.hm-vt tr.hm-main td{border-bottom:0}
.hm-vt tr.hm-sub td{padding-top:0;font-size:12px;line-height:1.5;color:var(--ink3);overflow-wrap:anywhere}
.hm-vt tr.hm-sub code{font:11.5px var(--mono);color:var(--ink2)}
.hm-vt tr.hm-sub b{font-weight:600;color:var(--ink)}
.hm-vt tbody tr.hm-main:hover td,.hm-vt tbody tr.hm-sub:hover td{background:transparent}
.hm-m{display:flex;flex-direction:column;gap:4px;min-width:128px}
.hm-m .v{display:flex;align-items:center;gap:0;white-space:nowrap}
.hm-m .v b{font:600 13px var(--num);color:var(--ink)}
.hm-dist{display:flex;gap:2px;width:120px;height:6px}
.hm-dist i{display:block;height:100%;min-width:2px}
.hm-dist .g{background:var(--accent)}
.hm-dist .m{background:var(--hm-mid)}
.hm-dist .p{background:var(--warn-f)}
.hm-none{color:var(--ink3)}
.hm-fixbar{display:flex;align-items:center;gap:10px 14px;flex-wrap:wrap;margin:0 0 6px;font-size:13px;color:var(--ink2)}
.hm-fs{list-style:none;margin:0;padding:0}
table.hm-pt td.hm-pc{max-width:560px}
.hm-pw{display:flex;align-items:center;gap:8px;min-width:0}
.hm-pw .bdg{margin-left:0!important;flex:none}
.hm-pwt{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
table.hm-pt td.hm-pr{font:12.5px var(--mono);color:var(--ink2);max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hm-f{padding:14px 0;border-top:1px solid var(--rule)}
.hm-f:first-child{border-top:0}
.hm-fh{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.hm-fh b{font-size:14px;font-weight:600;color:var(--ink);overflow-wrap:anywhere}
.hm-fh .bdg{margin-left:0}
.hm-f p{margin:6px 0 0;max-width:96ch;font-size:13px;line-height:1.55;color:var(--ink2);overflow-wrap:anywhere}
.hm-f p.hm-fix{color:var(--ink)}
.hm-f p.hm-fix b{font-weight:600}
.hm-f .btn{margin-top:10px}
`;

/** The view's markup (the client fills it). */
export function heatSections(): string {
  return `<section class="lw-view" id="heat" data-v="heat" data-both aria-label="Heatmap">
  <div id="hm-body"><p class="quiet">Loading the heatmap…</p></div>
</section>`;
}

/* eslint-disable */
// The client. Runs in the dashboard page after watch-ui's; nothing outside this function is in scope there.
function heatClient(): void {
  const W = (window as any).__gcWatch;
  const body = document.getElementById("hm-body") as any;
  if (!W || !body) return;
  const mk: (tag: string, cls?: string, text?: string) => any = W.mk;
  const HEAT = W.API + "/heat";
  // one blue, light to dark: more clicks, darker
  const RAMP = ["#cce3fd", "#b6d5f8", "#9dc8f7", "#84b9f3", "#6aabf1", "#519ced", "#338ced", "#257de0", "#2370cd", "#1b64be", "#1757ac", "#0f4a96", "#0e3d7e"];
  const RGB = RAMP.map((h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)]);
  const RATE: Record<string, string[]> = { good: ["Good", "brand"], "needs-improvement": ["Needs work", "warning"], poor: ["Poor", "destructive"] };
  const DEV: Record<string, string> = { desktop: "Desktop", mobile: "Phone", tablet: "Tablet" };
  const PERIOD: Record<string, string> = { 1: "the last 24 hours", 7: "the last 7 days", 30: "the last 30 days" };
  /** Page loads before a rating is shown (the server's MIN_VIEWS). */
  const MIN = 5;
  /** Elements outlined and numbered on the page without hovering. */
  const NUMS = 12;
  const INK = "#15171F";
  const n = (v: number): string => Math.round(v || 0).toLocaleString("en-US");
  const ms = (v: number): string => n(v) + " ms";
  const many = (v: number, one: string, more?: string): string => n(v) + " " + (v === 1 ? one : more || one + "s");
  /** A click on the page itself (no element under it). */
  const isPage = (e: any): boolean => e.tag === "html" || e.tag === "body";
  const nameOf = (e: any): string => (isPage(e) ? "An empty part of the page" : e.label ? "“" + e.label + "”" : e.tag || "element");
  const st: any = { days: 7, route: null, dev: null, heat: true, nums: true, reach: true, seq: 0, sample: false, on: false, reading: false, quiet: false };
  /** Background reads in a row while the view is open (each reads a few visits; about four minutes). */
  const ROUNDS = 60;
  /** How long a picked period, page or device may take before the view dims. */
  const DIM_MS = 250;
  let dim: any = 0;
  let data: any = null;
  let stage: any = null;

  function seg(label: string, items: any[][], pick: (id: string, b: any, g: any) => void): any {
    const g = mk("div", "seg");
    g.setAttribute("role", "group");
    g.setAttribute("aria-label", label);
    for (const it of items) {
      const b = mk("button", "", it[1]);
      b.type = "button";
      b.setAttribute("aria-pressed", String(!!it[2]));
      b.addEventListener("click", () => pick(it[0], b, g));
      g.appendChild(b);
    }
    return g;
  }

  // ------------------------------------------------------------------ the page behind the clicks
  /** The element a key names in a page drawn again (src/watch-story.ts keyOf: a name, an id, or a path of tags). */
  function resolve(d: Document, key: string): Element | null {
    // the frame holds a recorded <iframe> as a marked <div>
    const tagOf = (el: Element): string => (el.hasAttribute("data-gc-frame") ? "iframe" : (el.localName || "").toLowerCase());
    const parts = String(key).split(" > ");
    const first = parts[0] || "";
    let cur: Element | null = null;
    try {
      if (first === "body") cur = d.body;
      else if (first === "html") cur = d.documentElement;
      else if (first.charAt(0) === "[") cur = d.querySelector(first) || (first.indexOf("[data-testid=") === 0 ? d.querySelector("[data-test-id=" + first.slice(13)) : null);
      else {
        const m = /^[a-z][a-z0-9-]*#(.+)$/.exec(first);
        cur = m ? d.getElementById(m[1]!) : null;
      }
    } catch (e) {
      return null;
    }
    for (let i = 1; cur && i < parts.length; i++) {
      const m = /^([a-z][a-z0-9-]*)(?::nth\((\d+)\))?$/.exec(parts[i]!);
      if (!m) return null;
      const want = m[2] ? Number(m[2]) : 1;
      const kids: any = cur.children;
      let seen = 0;
      let hit: Element | null = null;
      for (let k = 0; k < kids.length; k++) {
        if (tagOf(kids[k]) === m[1] && ++seen === want) {
          hit = kids[k];
          break;
        }
      }
      cur = hit;
    }
    return cur;
  }

  /** Where a click is drawn, in the page's own px: inside its element as that element is now, else where it was. */
  function place(s: any, p: number[]): number[] {
    const r = p[3]! >= 0 ? s.rects[p[3]!] : null;
    if (r) return [r[0] + (p[4]! >= 0 ? (p[4]! / 1000) * r[2] : r[2] / 2), r[1] + (p[5]! >= 0 ? (p[5]! / 1000) * r[3] : r[3] / 2)];
    const k = p[2]! > 0 && s.scr.w > 0 ? s.scr.w / p[2]! : 1;
    return [p[0]! * k, p[1]!];
  }

  /** The clicks as one picture of the whole page, a fraction of its size: each click adds a soft dot, the sum is coloured. */
  function renderHeat(s: any): void {
    s.heat = null;
    const pts: number[][] = (s.page && s.page.points) || [];
    if (!pts.length) return;
    const dw = Math.max(1, s.scr.w);
    const dh = Math.max(1, Math.min(s.docH, 40000));
    const hs = Math.min(0.5, Math.sqrt(900000 / (dw * dh)));
    const gw = Math.max(1, Math.ceil(dw * hs));
    const gh = Math.max(1, Math.ceil(dh * hs));
    const grid = new Float32Array(gw * gh);
    const R = Math.max(3, Math.round(Math.max(22, dw * 0.028) * hs));
    const K = 2 * R + 1;
    const dot = new Float32Array(K * K);
    for (let j = 0; j < K; j++) {
      for (let i = 0; i < K; i++) {
        const d = Math.sqrt((i - R) * (i - R) + (j - R) * (j - R)) / R;
        dot[j * K + i] = d >= 1 ? 0 : (1 - d * d) * (1 - d * d);
      }
    }
    for (const p of pts) {
      const at = place(s, p);
      const cx = Math.round(at[0]! * hs);
      const cy = Math.round(at[1]! * hs);
      for (let j = 0; j < K; j++) {
        const y = cy + j - R;
        if (y < 0 || y >= gh) continue;
        for (let i = 0; i < K; i++) {
          const x = cx + i - R;
          if (x >= 0 && x < gw) grid[y * gw + x] += dot[j * K + i]!;
        }
      }
    }
    let max = 0;
    for (let i = 0; i < grid.length; i++) if (grid[i]! > max) max = grid[i]!;
    if (!max) return;
    const c = document.createElement("canvas");
    c.width = gw;
    c.height = gh;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    const img = ctx.createImageData(gw, gh);
    const last = RGB.length - 1;
    for (let i = 0; i < grid.length; i++) {
      const v = grid[i]!;
      if (v <= 0) continue;
      // the square root, so a place with a tenth of the most clicks still shows
      const t = Math.sqrt(v / max);
      if (t < 0.05) continue;
      const f = t * last;
      const a = Math.floor(f);
      const b = Math.min(last, a + 1);
      const m = f - a;
      const o = i * 4;
      img.data[o] = RGB[a]![0]! + (RGB[b]![0]! - RGB[a]![0]!) * m;
      img.data[o + 1] = RGB[a]![1]! + (RGB[b]![1]! - RGB[a]![1]!) * m;
      img.data[o + 2] = RGB[a]![2]! + (RGB[b]![2]! - RGB[a]![2]!) * m;
      img.data[o + 3] = Math.round(255 * Math.min(0.92, 0.3 + 0.62 * t));
    }
    ctx.putImageData(img, 0, 0);
    s.heat = c;
    s.hs = hs;
  }

  function draw(s: any): void {
    const c: HTMLCanvasElement = s.canvas;
    const ctx = c.getContext("2d");
    if (!ctx || !s.pw) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const pw = s.pw;
    const ph = s.ph;
    if (c.width !== Math.round(pw * dpr) || c.height !== Math.round(ph * dpr)) {
      c.width = Math.round(pw * dpr);
      c.height = Math.round(ph * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, pw, ph);
    const k = s.scale;
    if (st.heat && s.heat) {
      // the page fades back a little so the blue reads on any page
      ctx.fillStyle = "rgba(255,255,255,.4)";
      ctx.fillRect(0, 0, pw, ph);
      const top = s.sy * s.hs;
      const sh = Math.min(s.heat.height - top, s.scr.h * s.hs);
      if (sh > 0) ctx.drawImage(s.heat, 0, top, s.heat.width, sh, 0, 0, pw, (sh / s.hs) * k);
    }
    ctx.font = "600 11px ui-sans-serif,system-ui,-apple-system,Segoe UI,sans-serif";
    ctx.textBaseline = "middle";
    const tag = (text: string, x: number, y: number, right: boolean): void => {
      const tw = Math.max(16, Math.ceil(ctx.measureText(text).width) + 8);
      const tx = right ? x - tw : x;
      ctx.fillStyle = INK;
      ctx.fillRect(tx, y, tw, 16);
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.fillText(text, tx + tw / 2, y + 8.5);
    };
    if (st.reach) {
      // lines that fall together on screen are one line, named for the larger share
      let lastY = -1e9;
      for (const r of s.page.reach || []) {
        const y = Math.round((r.px - s.sy) * k) - 0.5;
        if (y - lastY < 22) continue;
        if (y < 18 || y > ph) continue;
        lastY = y;
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255,255,255,.85)";
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(pw, y);
        ctx.stroke();
        ctx.lineWidth = 1;
        ctx.strokeStyle = INK;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(pw, y);
        ctx.stroke();
        ctx.setLineDash([]);
        tag(r.share + "% of views saw this far", pw - 14, y - 17, true);
      }
    }
    const els: any[] = s.page.elements || [];
    for (let i = els.length - 1; i >= 0; i--) {
      const r = s.rects[i];
      const hot = i === s.hover;
      if (!r || (!hot && (!st.nums || i >= NUMS))) continue;
      const x = r[0] * k;
      const y = (r[1] - s.sy) * k;
      const w = r[2] * k;
      const h = r[3] * k;
      if (y + h < 0 || y > ph) continue;
      ctx.lineWidth = hot ? 5 : 3;
      ctx.strokeStyle = "rgba(255,255,255,.9)";
      ctx.strokeRect(x, y, w, h);
      ctx.lineWidth = hot ? 2.5 : 1;
      ctx.strokeStyle = INK;
      ctx.strokeRect(x, y, w, h);
      tag(String(i + 1), Math.max(0, x - 1), y >= 16 ? y - 16 : Math.max(0, y), false);
    }
  }

  function thumb(s: any): void {
    const max = Math.max(0, s.docH - s.scr.h);
    s.bar.classList.toggle("off", max <= 0);
    if (max <= 0) return;
    const hgt = Math.max(16, (s.scr.h / s.docH) * s.ph);
    s.thumb.style.height = Math.round(hgt) + "px";
    s.thumb.style.top = Math.round((s.sy / max) * (s.ph - hgt)) + "px";
  }

  function scrollStage(s: any, y: number): void {
    const to = Math.max(0, Math.min(Math.max(0, s.docH - s.scr.h), y));
    s.sy = to;
    if (!s.blank) {
      try {
        const win = s.scr.frame.contentWindow;
        if (win) {
          win.scrollTo(0, to);
          s.sy = win.scrollY || 0;
        }
      } catch (e) {
        /* the frame is not ready */
      }
    }
    thumb(s);
    draw(s);
  }

  /** The page's size on screen: as wide as its column, a phone never larger than it is. */
  function layout(s: any): void {
    const avail = Math.max(240, (s.holder.clientWidth || 0) - 26);
    const pw = Math.round(Math.min(avail, s.scr.w > 700 ? 900 : s.scr.w));
    s.scr.fit(pw);
    s.scale = s.scr.scale || 1;
    s.pw = pw;
    s.ph = Math.round(s.scr.h * s.scale);
    s.port.style.width = pw + "px";
    s.port.style.height = s.ph + "px";
    thumb(s);
    draw(s);
  }

  /** Where each listed element is on the page now, and the page's height; the picture again when either changed. */
  function measure(s: any): void {
    if (s.dead) return;
    const els: any[] = s.page.elements || [];
    let rects: any[] = els.map(() => null);
    let docH = s.scr.h;
    if (s.blank) {
      for (const p of s.page.points || []) docH = Math.max(docH, p[1] + 160);
    } else {
      const d = s.scr.mirror.doc;
      const win = s.scr.frame.contentWindow;
      if (!d || !win || !d.documentElement) return;
      const sx = win.scrollX || 0;
      const sy = win.scrollY || 0;
      rects = els.map((e) => {
        // the page itself is no box to draw: its clicks stay where they were
        if (isPage(e)) return null;
        const el = resolve(d, e.key);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 ? [Math.round(r.left + sx), Math.round(r.top + sy), Math.round(r.width), Math.round(r.height)] : null;
      });
      docH = Math.max(docH, d.documentElement.scrollHeight || 0, d.body ? d.body.scrollHeight || 0 : 0);
    }
    const sig = docH + "|" + s.scr.w + "|" + (s.page.points || []).length + "|" + JSON.stringify(rects);
    if (sig === s.sig) return;
    s.sig = sig;
    s.rects = rects;
    s.docH = docH;
    renderHeat(s);
    s.rows.forEach((row: any, i: number) => row && row.classList.toggle("away", !rects[i] && !isPage(els[i])));
    thumb(s);
    draw(s);
  }

  function setHover(s: any, i: number, at: number[] | null): void {
    if (s.hover !== i) {
      if (s.rows[s.hover]) s.rows[s.hover].classList.remove("on");
      s.hover = i;
      if (s.rows[i]) s.rows[i].classList.add("on");
      draw(s);
    }
    const tip = s.tip;
    const e = i >= 0 ? (s.page.elements || [])[i] : null;
    if (!e || !at) {
      tip.style.display = "none";
      return;
    }
    tip.textContent = "";
    tip.appendChild(mk("b", "", "#" + (i + 1) + " " + nameOf(e)));
    tip.appendChild(mk("span", "", many(e.clicks, "click") + ", " + e.share + "% of this page's clicks, in " + many(e.visits, "visit") + (e.rage ? ". " + many(e.rage, "rage click") : "") + (e.dead ? ". " + n(e.dead) + " changed nothing" : "")));
    tip.style.display = "block";
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(s.pw - tw - 4, at[0]! + 14)) + "px";
    tip.style.top = (at[1]! + 18 + th > s.ph ? Math.max(4, at[1]! - th - 10) : at[1]! + 18) + "px";
  }

  function hoverAt(s: any, e: PointerEvent): void {
    const r = s.hit.getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const x = px / s.scale;
    const y = py / s.scale + s.sy;
    let best = -1;
    let area = Infinity;
    for (let i = 0; i < s.rects.length; i++) {
      const q = s.rects[i];
      if (q && x >= q[0] && x <= q[0] + q[2] && y >= q[1] && y <= q[1] + q[3] && q[2] * q[3] < area) {
        best = i;
        area = q[2] * q[3];
      }
    }
    setHover(s, best, [px, py]);
  }

  /** The page could not be drawn again: the clicks on an empty page, where each was. */
  function blank(s: any, why: string): void {
    s.blank = true;
    s.msg.textContent = why;
    s.msg.classList.remove("hidden");
    const first = (s.page.points || [])[0];
    s.scr.size((s.page.backdrop && s.page.backdrop.w) || (first && first[2]) || 1280, (s.page.backdrop && s.page.backdrop.h) || 800);
    scrollStage(s, 0);
    layout(s);
    measure(s);
  }

  function settle(s: any): void {
    s.scr.mirror.run(() => {
      if (s.dead) return;
      s.msg.classList.add("hidden");
      scrollStage(s, 0);
      layout(s);
      measure(s);
    });
    // styles, fonts and images of the page arrive after it is built and move things
    for (const t of [300, 1000, 2500, 5000]) s.timers.push(setTimeout(() => measure(s), t));
  }

  /** Draws the page as one recorded visit saw it a few seconds after it opened. */
  async function backdrop(s: any): Promise<void> {
    if (st.sample) {
      const ss = W.sampleSession(s.page.seed || 0, s.page.device === "mobile");
      s.scr.apply(["S", 0, ss.meta, ss.recs, [0, 0]], true);
      return settle(s);
    }
    const b = s.page.backdrop;
    if (!b) return blank(s, "No recording of this page could be drawn, so the clicks are on an empty page. The table lists every element.");
    const end = Math.min(Math.max(b.chunks || 0, b.to + 1), b.to + 4);
    const chunks: any[] = await W.loadChunks(b.rec, b.from, end, undefined, end);
    if (s.dead) return;
    const ev: any[][] = [];
    for (const c of chunks) for (const e of c.ev || []) if (e) ev.push(e);
    // the page's own copy: the last one made up to the moment the page opened
    let start = -1;
    for (let i = 0; i < ev.length; i++) {
      if (ev[i]![0] !== "S") continue;
      if (start < 0 || ev[i]![1] <= b.t + 50) start = i;
      else break;
    }
    if (start < 0) return blank(s, "The recording of this page could not be read just now, so the clicks are on an empty page. The table lists every element.");
    const m = s.scr.mirror;
    m.learn(ev);
    // a stylesheet an earlier page of the visit sent as text
    const lacks = (ev[start]![3] || []).some((r: any) => r && r[4] && typeof r[4][":cssref"] === "string" && !m.sheets.has(r[4][":cssref"]));
    if (lacks && b.from > 0) {
      const before: any[] = await W.loadChunks(b.rec, Math.max(0, b.from - 120), b.from, undefined, b.from);
      if (s.dead) return;
      const old: any[][] = [];
      for (const c of before) for (const e of c.ev || []) if (e) old.push(e);
      m.learn(old);
    }
    const stop = Math.min(b.t + 5000, b.until > b.t ? b.until - 1 : Infinity);
    for (let i = start; i < ev.length; i++) {
      const e = ev[i]!;
      if (i > start && e[1] > stop) break;
      if (e[0] === "P" || e[0] === "X" || e[0] === "H" || e[0] === "F") continue;
      s.scr.apply(e, true);
    }
    settle(s);
  }

  const stageKey = (pg: any): string => [pg.route, pg.device, st.sample ? "sample" : pg.backdrop ? pg.backdrop.rec + ":" + pg.backdrop.from + ":" + pg.backdrop.t : "none"].join("|");

  function dropStage(): void {
    if (!stage) return;
    stage.dead = true;
    for (const t of stage.timers) clearTimeout(t);
    if (stage.port.parentNode) stage.port.parentNode.removeChild(stage.port);
    stage = null;
  }

  function makeStage(pg: any, holder: any): any {
    const s: any = { key: stageKey(pg), page: pg, holder, rects: [], rows: [], heat: null, hs: 1, docH: 0, sy: 0, scale: 1, pw: 0, ph: 0, hover: -1, sig: "", dead: false, blank: false, timers: [] };
    s.port = mk("div", "hm-port");
    s.scr = new W.Screen("lw-scr");
    s.canvas = document.createElement("canvas");
    s.canvas.className = "hm-heat";
    s.canvas.setAttribute("aria-hidden", "true");
    s.hit = mk("div", "hm-hit");
    s.hit.tabIndex = 0;
    s.hit.setAttribute("role", "img");
    s.bar = mk("div", "hm-bar off");
    s.thumb = mk("i");
    s.bar.appendChild(s.thumb);
    s.tip = mk("div", "hm-tip");
    s.msg = mk("div", "hm-msg", "Drawing the page…");
    for (const el of [s.scr.wrap, s.canvas, s.hit, s.bar, s.tip, s.msg]) s.port.appendChild(el);
    if (pg.backdrop) s.scr.size(pg.backdrop.w, pg.backdrop.h);
    holder.appendChild(s.port);
    s.hit.addEventListener(
      "wheel",
      (e: WheelEvent) => {
        const before = s.sy;
        scrollStage(s, s.sy + (e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY) / (s.scale || 1));
        // at the page's top or bottom the dashboard scrolls on
        if (s.sy !== before) {
          e.preventDefault();
          hoverAt(s, e as any);
        }
      },
      { passive: false },
    );
    let drag: { y: number; sy: number } | null = null;
    s.hit.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.pointerType === "mouse") return;
      drag = { y: e.clientY, sy: s.sy };
      try {
        s.hit.setPointerCapture(e.pointerId);
      } catch (x) {
        /* ignore */
      }
    });
    s.hit.addEventListener("pointermove", (e: PointerEvent) => {
      if (drag) scrollStage(s, drag.sy - (e.clientY - drag.y) / (s.scale || 1));
      else hoverAt(s, e);
    });
    const up = (): void => {
      drag = null;
    };
    s.hit.addEventListener("pointerup", up);
    s.hit.addEventListener("pointercancel", up);
    s.hit.addEventListener("pointerleave", () => {
      if (!drag) setHover(s, -1, null);
    });
    s.hit.addEventListener("keydown", (e: KeyboardEvent) => {
      const step: any = { ArrowDown: 80, ArrowUp: -80, PageDown: s.scr.h * 0.9, PageUp: -s.scr.h * 0.9, Home: -1e9, End: 1e9 }[e.key];
      if (!step) return;
      scrollStage(s, s.sy + step);
      e.preventDefault();
    });
    let held = false;
    const barTo = (e: PointerEvent): void => {
      const r = s.bar.getBoundingClientRect();
      scrollStage(s, ((e.clientY - r.top) / Math.max(1, r.height)) * s.docH - s.scr.h / 2);
    };
    s.bar.addEventListener("pointerdown", (e: PointerEvent) => {
      held = true;
      try {
        s.bar.setPointerCapture(e.pointerId);
      } catch (x) {
        /* ignore */
      }
      barTo(e);
      e.preventDefault();
    });
    s.bar.addEventListener("pointermove", (e: PointerEvent) => {
      if (held) barTo(e);
    });
    const letGo = (): void => {
      held = false;
    };
    s.bar.addEventListener("pointerup", letGo);
    s.bar.addEventListener("pointercancel", letGo);
    layout(s);
    backdrop(s).catch(() => {
      if (!s.dead) blank(s, "The recording of this page could not be read just now, so the clicks are on an empty page. The table lists every element.");
    });
    return s;
  }

  // ------------------------------------------------------------------ the view
  body.textContent = "";
  const elTop = mk("div", "hm-top");
  const elNote = mk("div");
  const elClicks = mk("section", "blk first hidden");
  const cHead = mk("div", "blk-h");
  const cCtl = mk("div", "hm-ctl");
  const cEmpty = mk("p", "quiet hidden");
  const cGrid = mk("div", "hm-grid");
  const cLeft = mk("div");
  const cHolder = mk("div", "hm-holder");
  const cLegend = mk("div", "hm-legend");
  const cRight = mk("div", "hm-els");
  cLegend.appendChild(mk("span", "", "Fewer clicks"));
  const ramp = mk("span", "hm-ramp");
  ramp.setAttribute("aria-hidden", "true");
  for (const i of [0, 2, 4, 6, 8, 10, 12]) {
    const sw = mk("i");
    sw.style.background = RAMP[i]!;
    ramp.appendChild(sw);
  }
  cLegend.appendChild(ramp);
  cLegend.appendChild(mk("span", "", "More clicks"));
  const cLegendMore = mk("span", "");
  cLegend.appendChild(cLegendMore);
  cLeft.appendChild(cHolder);
  cLeft.appendChild(cLegend);
  cGrid.appendChild(cLeft);
  cGrid.appendChild(cRight);
  for (const el of [cHead, cCtl, cEmpty, cGrid]) elClicks.appendChild(el);
  const elPaint = mk("section", "blk hidden");
  const elProb = mk("section", "blk hidden");
  const elFix = mk("section", "blk hidden");
  elNote.appendChild(mk("p", "quiet", "Loading the heatmap…"));
  for (const el of [elTop, elNote, elClicks, elPaint, elProb, elFix]) body.appendChild(el);

  function pick(route: string | null, dev: string | null): void {
    st.route = route;
    st.dev = dev;
    void load();
  }

  /** The one line that changes while visits are read in the background. */
  let elMore: any = null;
  function sayMore(left: number): void {
    if (!elMore) return;
    elMore.textContent = left > 0 ? (st.reading ? "Reading " + n(left) + " more in the background." : n(left) + " more not read yet.") : "Every visit is read.";
  }

  function renderTop(j: any): void {
    elTop.textContent = "";
    const sum = mk("div", "hm-sum");
    if (j && j.visits) {
      sum.appendChild(mk("b", "", n(j.visits.read)));
      sum.appendChild(mk("span", "", (j.visits.read === 1 ? "visit" : "visits") + " read, " + (PERIOD[j.days] || "the last 7 days")));
      elMore = null;
      if (j.visits.pending) {
        elMore = mk("span", "more");
        elMore.setAttribute("aria-live", "polite");
        sum.appendChild(elMore);
        sayMore(j.visits.pending);
      } else if (j.visits.total > j.visits.read) sum.appendChild(mk("span", "more", "The newest " + n(j.visits.read) + " of " + n(j.visits.total) + "."));
      if (st.sample) sum.appendChild(mk("span", "bdg warning", "Sample data"));
    }
    elTop.appendChild(sum);
    elTop.appendChild(
      seg("Period", [["1", "24 hours", st.days === 1], ["7", "7 days", st.days === 7], ["30", "30 days", st.days === 30]], (id) => {
        st.days = Number(id);
        void load();
      }),
    );
  }

  function renderClicks(j: any): void {
    const pg = j.page;
    cHead.textContent = "";
    cHead.appendChild(mk("h2", "", "Where visitors click"));
    cCtl.textContent = "";
    cRight.textContent = "";
    if (!pg) {
      dropStage();
      cGrid.classList.add("hidden");
      cEmpty.classList.remove("hidden");
      cEmpty.textContent = j.visits.pending ? "Reading the first visits…" : "No page was opened in these visits.";
      return;
    }
    cEmpty.classList.add("hidden");
    cGrid.classList.remove("hidden");
    cHead.appendChild(mk("span", "aside", many(pg.clicks, "click") + " in " + many(pg.views, "view") + " of this page on " + (DEV[pg.device] || pg.device).toLowerCase()));
    // the page, the device, what is drawn
    const lab = mk("label", "hm-pick", "Page");
    const sel = mk("select");
    for (const p of j.pages || []) {
      if (!p.views) continue;
      const o = mk("option", "", p.route + "   " + many(p.clicks, "click"));
      o.value = p.route;
      if (p.route === pg.route) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", () => pick(sel.value, null));
    lab.appendChild(sel);
    cCtl.appendChild(lab);
    const devs = ["desktop", "mobile", "tablet"].filter((d) => pg.devices && pg.devices[d]);
    if (devs.length > 1) cCtl.appendChild(seg("Device", devs.map((d) => [d, DEV[d], d === pg.device]), (id) => pick(pg.route, id)));
    cCtl.appendChild(mk("span", "sp"));
    cCtl.appendChild(
      seg("Show on the page", [["heat", "Heat", st.heat], ["nums", "Numbers", st.nums], ["reach", "Scroll reach", st.reach]], (id, b) => {
        st[id] = !st[id];
        b.setAttribute("aria-pressed", String(st[id]));
        if (stage) draw(stage);
      }),
    );
    cLegendMore.textContent = "Numbered boxes are the most clicked elements. Dashed lines show how far down views got." + ((pg.points || []).length >= 5000 ? " The newest 5,000 clicks are drawn." : "");
    // the page with its clicks: kept while the same page of the same recording is shown, and through a refresh nobody
    // asked for (the newest visit of the page may be another by then; the page drawn stays)
    if (stage && !stage.dead && (stage.key === stageKey(pg) || (st.quiet && stage.page.route === pg.route && stage.page.device === pg.device))) {
      stage.page = pg;
      stage.sig = "";
    } else {
      dropStage();
      stage = makeStage(pg, cHolder);
    }
    const s = stage;
    s.hit.setAttribute("aria-label", "Clicks on " + pg.route + " (" + (DEV[pg.device] || pg.device) + "), drawn over the page. The table lists the same elements with their numbers.");
    s.rows = [];
    s.hover = -1;
    const els: any[] = pg.elements || [];
    if (!els.length) cRight.appendChild(mk("p", "quiet", "No click on this page in these visits."));
    else {
      const table = mk("table", "dt");
      const thead = mk("thead");
      const hr = mk("tr");
      for (const h of [["#", "num c1"], ["Element", ""], ["Clicks", "num c3"], ["Visits", "num c4"]]) hr.appendChild(mk("th", h[1], h[0]));
      thead.appendChild(hr);
      table.appendChild(thead);
      const tb = mk("tbody");
      els.forEach((e, i) => {
        const row = mk("tr", "hm-r");
        row.tabIndex = 0;
        row.setAttribute("aria-label", "Element " + (i + 1) + ", " + nameOf(e) + ": show it on the page");
        row.appendChild(mk("td", "num", String(i + 1)));
        const td = mk("td");
        td.appendChild(mk("span", "hm-nm", nameOf(e)));
        td.appendChild(mk("code", "hm-key", e.key));
        if (e.rage || e.dead) {
          const tags = mk("div", "hm-tags");
          if (e.rage) tags.appendChild(mk("span", "bdg destructive", many(e.rage, "rage click")));
          if (e.dead) tags.appendChild(mk("span", "bdg warning", n(e.dead) + " changed nothing"));
          td.appendChild(tags);
        }
        row.appendChild(td);
        const ck = mk("td", "num", n(e.clicks));
        ck.appendChild(mk("small", "", e.share + "%"));
        row.appendChild(ck);
        row.appendChild(mk("td", "num", n(e.visits)));
        const show = (): void => {
          const r = s.rects[i];
          if (r) scrollStage(s, r[1] - s.scr.h / 3);
          setHover(s, i, null);
        };
        row.addEventListener("mouseenter", () => setHover(s, i, null));
        row.addEventListener("mouseleave", () => setHover(s, -1, null));
        row.addEventListener("focus", () => setHover(s, i, null));
        row.addEventListener("click", show);
        row.addEventListener("keydown", (ev: KeyboardEvent) => ev.key === "Enter" && show());
        tb.appendChild(row);
        s.rows.push(row);
      });
      table.appendChild(tb);
      cRight.appendChild(table);
    }
    layout(s);
    measure(s);
  }

  function metricCell(m: any): any {
    const td = mk("td");
    if (!m) {
      td.appendChild(mk("span", "hm-none", "Not measured"));
      return td;
    }
    const box = mk("div", "hm-m");
    const v = mk("div", "v");
    v.appendChild(mk("b", "", ms(m.p75)));
    const r = RATE[m.rating];
    if (m.n >= MIN && r) v.appendChild(mk("span", "bdg " + r[1], r[0]));
    box.appendChild(v);
    if (m.n >= MIN) {
      const dist = mk("div", "hm-dist");
      dist.setAttribute("role", "img");
      dist.setAttribute("aria-label", m.good + "% of loads good, " + m.mid + "% need work, " + m.poor + "% poor");
      for (const part of [["g", m.good], ["m", m.mid], ["p", m.poor]]) {
        if (!(part[1] > 0)) continue;
        const i = mk("i", part[0]);
        i.style.flex = part[1] + " 1 0";
        dist.appendChild(i);
      }
      box.appendChild(dist);
    }
    box.appendChild(mk("small", "", m.n >= MIN ? m.good + "% good, " + m.mid + "% need work, " + m.poor + "% poor" : many(m.n, "load") + " so far, 5 for a rating"));
    td.appendChild(box);
    return td;
  }

  function renderPaint(j: any): void {
    elPaint.textContent = "";
    const h = mk("div", "blk-h");
    h.appendChild(mk("h2", "", "How fast each page paints"));
    h.appendChild(mk("span", "aside", "75th percentile of real page loads, in milliseconds"));
    elPaint.appendChild(h);
    if (!j.measured) {
      const note = mk("div", "rc-note");
      note.appendChild(mk("span", "", "No paint timing yet. Every page load is measured once your app runs @genclass/runtime " + (j.runtime || "") + " or later: npm install @genclass/runtime"));
      elPaint.appendChild(note);
    }
    const pages: any[] = j.pages || [];
    if (!pages.length) {
      elPaint.appendChild(mk("p", "quiet", "No page was opened in these visits."));
      return;
    }
    const wrap = mk("div", "tablewrap");
    const table = mk("table", "dt hm-vt");
    const thead = mk("thead");
    const hr = mk("tr");
    for (const t of [["Page", ""], ["Loads", "num"], ["First contentful paint", ""], ["Largest contentful paint", ""], ["Server's first byte", ""], ["", ""]]) hr.appendChild(mk("th", t[1], t[0]));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tb = mk("tbody");
    for (const p of pages) {
      const row = mk("tr", p.largest ? "hm-main" : "");
      const pgc = mk("td", "hm-pg");
      pgc.appendChild(mk("span", "hm-route", p.route));
      pgc.appendChild(mk("small", "", many(p.views, "view") + ", " + many(p.clicks, "click")));
      if (p.soft && (p.soft.fcp || p.soft.lcp)) {
        const bits: string[] = [];
        if (p.soft.fcp) bits.push("first paint " + ms(p.soft.fcp.p75));
        if (p.soft.lcp) bits.push("largest " + ms(p.soft.lcp.p75));
        pgc.appendChild(mk("small", "", "Opened without a reload: " + bits.join(", ") + " (" + many((p.soft.lcp || p.soft.fcp).n, "time") + ")"));
      }
      row.appendChild(pgc);
      row.appendChild(mk("td", "num", n(p.lcp ? p.lcp.n : p.fcp ? p.fcp.n : 0)));
      row.appendChild(metricCell(p.fcp));
      row.appendChild(metricCell(p.lcp));
      row.appendChild(metricCell(p.ttfb));
      const go = mk("td", "num");
      if (p.views) {
        const b = mk("button", "btn sm ghost", "Show clicks");
        b.type = "button";
        b.addEventListener("click", () => {
          pick(p.route, null);
          if (elClicks.scrollIntoView) elClicks.scrollIntoView({ block: "start" });
        });
        go.appendChild(b);
      }
      row.appendChild(go);
      tb.appendChild(row);
      if (p.largest) {
        // what the largest paint usually is, and where a middle load's time goes
        const sub = mk("tr", "hm-sub");
        const td = mk("td");
        td.colSpan = 6;
        td.appendChild(document.createTextNode("Largest element: "));
        td.appendChild(mk("code", "", p.largest.key));
        td.appendChild(document.createTextNode(" in " + p.largest.share + "% of loads" + (p.largest.url ? ", the image " + p.largest.url : "") + "."));
        if (p.parts) {
          // a largest element that is text has no image to ask for: its two image parts are left out
          const image = !!p.largest.url || p.parts.delay > 0 || p.parts.load > 0;
          const parts: any[][] = image
            ? [["first byte", p.parts.ttfb], ["wait before the image was requested", p.parts.delay], ["image download", p.parts.load], ["wait until drawn", p.parts.render]]
            : [["first byte", p.parts.ttfb], ["wait until drawn", p.parts.render]];
          const most = parts.slice().sort((a, b) => b[1] - a[1])[0]!;
          td.appendChild(document.createTextNode(" A middle load: "));
          parts.forEach((part, i) => {
            if (i) td.appendChild(document.createTextNode(", "));
            td.appendChild(part === most ? mk("b", "", part[0] + " " + ms(part[1])) : document.createTextNode(part[0] + " " + ms(part[1])));
          });
          td.appendChild(document.createTextNode("."));
        }
        sub.appendChild(td);
        tb.appendChild(sub);
      }
    }
    table.appendChild(tb);
    wrap.appendChild(table);
    elPaint.appendChild(wrap);
    elPaint.appendChild(
      mk(
        "p",
        "fine",
        "Each number is the 75th percentile: three of four loads were at least this fast. First contentful paint: good is 1,800 ms or less, poor is over 3,000 ms. Largest contentful paint: good is 2,500 ms or less, poor is over 4,000 ms. Server's first byte: good is 800 ms or less, poor is over 1,800 ms. A page opened inside the app without a reload is measured where the browser reports it (recent Chrome and Edge).",
      ),
    );
  }

  // ------------------------------------------------------------------ what visitors ran into
  const KIND: Record<string, string[]> = { error: ["Error", "destructive"], finding: ["Finding", "warning"], rage: ["Rage click", ""] };
  const UNNAMED: Record<string, string> = { error: "JavaScript errors", finding: "GenClass findings", rage: "Rage clicks" };
  /** The problems as a table: what it was, its page, in how many visits, how often, and the visit to watch it in. */
  function problemsTable(list: any[], sample: boolean): any {
    const wrap = mk("div", "tablewrap");
    const table = mk("table", "dt hm-pt");
    const thead = mk("thead");
    const hr = mk("tr");
    for (const [t, c] of [["What happened", ""], ["Page", ""], ["Visits", "num"], ["Times", "num"], ["", ""]]) hr.appendChild(mk("th", c, t));
    thead.appendChild(hr);
    table.appendChild(thead);
    const tb = mk("tbody");
    for (const p of list) {
      const tr = mk("tr");
      const cell = mk("td", "hm-pc");
      const what = mk("div", "hm-pw");
      cell.appendChild(what);
      const k = KIND[p.kind] || ["Problem", ""];
      what.appendChild(mk("span", "bdg" + (k[1] ? " " + k[1] : ""), k[0]));
      const text = p.named ? p.what : p.kind === "rage" ? "On an element with no words" : UNNAMED[p.kind] || "Problems";
      const b = mk("span", "hm-pwt", text);
      b.title = text;
      what.appendChild(b);
      tr.appendChild(cell);
      tr.appendChild(mk("td", "hm-pr", p.route));
      tr.appendChild(mk("td", "num", n(p.visits)));
      tr.appendChild(mk("td", "num", n(p.count)));
      const go = mk("td", "rc-go");
      if (!sample && W.play && p.rec) {
        const a = mk("button", "btn sm ghost", "Watch");
        a.type = "button";
        a.setAttribute("aria-label", "Watch the newest visit this happened in");
        a.addEventListener("click", () => void W.play(p.rec, p.t));
        go.appendChild(a);
      }
      tr.appendChild(go);
      tb.appendChild(tr);
    }
    table.appendChild(tb);
    wrap.appendChild(table);
    return wrap;
  }
  /** One block of problems: its heading, the table or the reason there is none, and the note on older recorders. */
  function problemsBlock(host: any, j: any, o: { title: string; sample: boolean; most: number; more?: boolean }): void {
    host.textContent = "";
    const list: any[] = (j && j.problems) || [];
    const v = (j && j.visits) || {};
    const h = mk("div", "blk-h");
    h.appendChild(mk("h2", "", o.title));
    const days = PERIOD[String((j && j.days) || 7)] || "the last 7 days";
    h.appendChild(mk("span", "aside", o.sample ? "Sample" : many(v.flagged != null ? v.flagged : list.reduce((a: number, p: any) => Math.max(a, p.visits), 0), "visit") + " with a problem, " + days));
    host.appendChild(h);
    if (!list.length) {
      host.appendChild(mk("p", "quiet", v.pending ? "Reading the visits…" : "No rage click, JavaScript error or GenClass finding in the visits recorded in " + days + "."));
      return;
    }
    host.appendChild(problemsTable(list.slice(0, o.most), o.sample));
    const notes: string[] = [];
    if (list.length > o.most && o.more) notes.push(n(list.length - o.most) + " more on the Heatmap page.");
    if (v.pending) notes.push("Reading " + n(v.pending) + " more " + (v.pending === 1 ? "visit" : "visits") + " now.");
    if (list.some((p: any) => !p.named && p.kind !== "rage")) notes.push("Which error or finding it was is recorded from @genclass/runtime " + ((j && j.runtime) || "0.3.0-beta.11") + " on. Older visits say only that one happened: watch the visit to see it.");
    if (notes.length) host.appendChild(mk("p", "fine", notes.join(" ")));
  }
  function renderProblems(j: any): void {
    problemsBlock(elProb, j, { title: "Problems visitors ran into", sample: st.sample, most: 50 });
  }

  // the same list on Overview and Health, of the last 7 days: read once when the dashboard opens, again while visits
  // are still being read
  const elsewhere = ["rp-overview", "rp-health"].map((id) => document.getElementById(id)).filter((e) => e) as any[];
  let rpTries = 0;
  let rpSig = "";
  // Overview's "Nothing broke" speaks of GenClass's own findings: while the recordings hold problems it says so
  // (the line is written again on every refresh and change of period, so it is watched)
  // and the line on top (src/good-ui.ts ovLine) no longer says that there is nothing to fix; no count in its place, since
  // the seven days may not be the period on screen
  const advisor = document.getElementById("advisor") as any;
  const topLine = document.getElementById("ovline") as any;
  // the simple views say it in their own words (src/vibe-ui.ts vbHome, vbProblems)
  const simple = ["vb-home", "vb-fix"].map((id) => document.getElementById(id) as any).filter((e) => e);
  let recorded = 0;
  const soften = (): void => {
    if (recorded && topLine && / ?Nothing to fix\.$/.test(topLine.textContent || "")) topLine.textContent = topLine.textContent.replace(/ ?Nothing to fix\.$/, "");
    for (const box of recorded ? simple : []) {
      const line = box.querySelector(".vb-head p");
      const title = box.querySelector(".vb-head h1");
      if (!line || !title || !/Nothing broke [^.]*\.$/.test(line.textContent || "")) continue;
      line.textContent = line.textContent.replace(/Nothing broke [^.]*\.$/, "Recordings of the last 7 days show " + many(recorded, "problem") + ".");
      title.textContent = box.id === "vb-fix" ? "What to fix." : "Your app works.";
    }
    const p = advisor && advisor.querySelector(".none p");
    if (!p || !recorded || !/^Nothing broke/.test(p.textContent || "")) return;
    p.textContent = p.textContent.replace(/^Nothing broke/, "GenClass reported nothing") + " Recordings of the last 7 days show " + many(recorded, "problem") + ", listed below.";
  };
  const Watcher = (window as any).MutationObserver;
  if (typeof Watcher === "function") for (const e of [advisor, topLine, ...simple]) if (e) new Watcher(soften).observe(e, { childList: true, subtree: true });
  async function loadElsewhere(): Promise<void> {
    if (!elsewhere.length) return;
    const j: any = await W.getJSON(HEAT + "?part=problems&days=7");
    if (!j) return;
    const sample = !!j.sample;
    const ans = sample ? { days: 7, visits: { total: 214, flagged: 23, pending: 0 }, problems: sampleProblems() } : j;
    // drawn again only when the answer says something else: the block stays as it is while more visits are read
    const sig = JSON.stringify([ans.visits && ans.visits.total, ans.problems]);
    const same = sig === rpSig;
    rpSig = sig;
    for (const host of same ? [] : elsewhere) {
      // nothing recorded: the block stays away
      host.classList.toggle("hidden", !sample && !(ans.visits && ans.visits.total));
      problemsBlock(host, ans, { title: "Problems in recordings", sample, most: 6, more: true });
    }
    recorded = sample ? 0 : (ans.problems || []).length;
    soften();
    if (!sample && ans.visits && ans.visits.pending > 0 && rpTries++ < 8) setTimeout(() => void loadElsewhere(), 6000);
  }
  function sampleProblems(): any[] {
    return [
      { kind: "error", what: "TypeError: Cannot read properties of undefined (reading 'price') (cart-4f2a.js:118)", named: true, route: "/cart", count: 19, visits: 11, rec: "", t: 0 },
      { kind: "rage", what: "Rage click on “Add to cart”", named: true, route: "/", count: 4, visits: 4, rec: "", t: 0 },
      { kind: "finding", what: "Double submit: POST /api/orders is about to be sent.", named: true, route: "/checkout", count: 3, visits: 3, rec: "", t: 0, diagnosis: "duplicate" },
      { kind: "finding", what: "Stale response: GET /api/search was answered.", named: true, route: "/search", count: 5, visits: 2, rec: "", t: 0, diagnosis: "stale" },
    ];
  }

  function renderFix(j: any): void {
    elFix.textContent = "";
    const h = mk("div", "blk-h");
    h.appendChild(mk("h2", "", "What to fix"));
    h.appendChild(mk("span", "aside", "Measured in these visits"));
    elFix.appendChild(h);
    const list: any[] = j.findings || [];
    if (!list.length) {
      elFix.appendChild(mk("p", "quiet", j.visits.pending ? "Reading the visits…" : "No slow paint, rage click, dead click, error or finding was measured in these visits."));
      return;
    }
    const bar = mk("div", "hm-fixbar");
    const L = j.locked && j.locked.prompts;
    if (st.sample) {
      const b = mk("button", "btn sm", "Copy prompt for your coding agent");
      b.type = "button";
      b.disabled = true;
      bar.appendChild(b);
      bar.appendChild(mk("span", "", "Sample data. The prompt is written from your own visits."));
    } else if (j.prompt) {
      const b = mk("button", "btn sm", "Copy prompt for your coding agent");
      b.type = "button";
      b.setAttribute("data-copy", j.prompt);
      bar.appendChild(b);
      bar.appendChild(mk("span", "", "Every item below with its numbers and what to do. Paste it into your coding agent in this app's code."));
    } else if (L) {
      const plan = L.plan || "a paid plan";
      bar.appendChild(mk("span", "", "How to fix each one, with a prompt for your coding agent, comes with " + plan + "." + (L.trial_days ? " " + L.trial_days + " days free, then " + (L.price || "the monthly price") + ". Cancel any time." : "")));
      const a = mk("a", "btn sm", L.trial_days ? "Start your " + L.trial_days + "-day free trial" : "Upgrade to " + plan);
      if (typeof L.upgrade_url === "string" && (L.upgrade_url.indexOf("https://") === 0 || L.upgrade_url.charAt(0) === "/")) a.href = L.upgrade_url;
      bar.appendChild(a);
    }
    if (bar.firstChild) elFix.appendChild(bar);
    const ul = mk("ul", "hm-fs");
    for (const f of list) {
      const li = mk("li", "hm-f");
      const fh = mk("div", "hm-fh");
      fh.appendChild(mk("span", "bdg " + (f.severity === "poor" ? "destructive" : "warning"), f.severity === "poor" ? "Poor" : "Needs work"));
      fh.appendChild(mk("b", "", f.title));
      li.appendChild(fh);
      for (const d of f.detail || []) li.appendChild(mk("p", "", d));
      for (const x of f.fix || []) {
        const p = mk("p", "hm-fix");
        p.appendChild(mk("b", "", "Fix: "));
        p.appendChild(document.createTextNode(x));
        li.appendChild(p);
      }
      const seen = (f.kind === "error" || f.kind === "finding") && !st.sample ? (j.problems || []).find((p: any) => p.kind === f.kind && p.route === f.route && p.what === f.what) : null;
      if (seen && W.play) {
        const b = mk("button", "btn sm ghost", "Watch the visit");
        b.type = "button";
        b.addEventListener("click", () => void W.play(seen.rec, seen.t));
        li.appendChild(b);
      }
      if (f.route && (j.pages || []).some((p: any) => p.route === f.route && p.views) && (f.kind === "rage" || f.kind === "dead")) {
        const b = mk("button", "btn sm ghost", "Show on the page");
        b.type = "button";
        b.addEventListener("click", () => {
          pick(f.route, null);
          if (elClicks.scrollIntoView) elClicks.scrollIntoView({ block: "start" });
        });
        li.appendChild(b);
      }
      ul.appendChild(li);
    }
    elFix.appendChild(ul);
  }

  function render(): void {
    const j = data;
    body.classList.remove("hm-busy");
    elNote.textContent = "";
    renderTop(j);
    const none = !j || !j.visits;
    const empty = none || !j.visits.total;
    for (const el of [elClicks, elPaint, elProb, elFix]) el.classList.toggle("hidden", empty);
    if (none) {
      dropStage();
      elNote.appendChild(mk("p", "quiet", "The heatmap could not be loaded. Try again in a minute."));
      return;
    }
    if (st.sample) elNote.appendChild(mk("div", "rc-note", "Sample numbers on a sample store, made up to show the heatmap."));
    if (empty) {
      dropStage();
      const note = mk("div", "rc-note");
      note.appendChild(mk("span", "", "No recorded visit in " + (PERIOD[j.days] || "these days") + ". The heatmap is made from recordings."));
      const a = mk("a", "btn sm ghost", "Open Recordings");
      a.href = "#recordings";
      a.setAttribute("data-goto", "recordings");
      note.appendChild(a);
      elNote.appendChild(note);
      return;
    }
    renderClicks(j);
    renderPaint(j);
    renderProblems(j);
    renderFix(j);
  }

  // ------------------------------------------------------------------ the sample dashboard's numbers
  function sampleAnswer(): any {
    const th: Record<string, number[]> = { fcp: [1800, 3000], lcp: [2500, 4000], ttfb: [800, 1800] };
    const m = (k: string, p75: number, good: number, poor: number, count: number): any => ({ n: count, p50: Math.round(p75 * 0.7), p75, good, mid: 100 - good - poor, poor, rating: p75 <= th[k]![0]! ? "good" : p75 <= th[k]![1]! ? "needs-improvement" : "poor" });
    const routes = ["/", "/winter", "/products/:id", "/sale"];
    const route = routes.indexOf(st.route) >= 0 ? st.route : "/";
    const seed = routes.indexOf(route);
    const mobile = st.dev === "mobile";
    const hero = ["Ready for the first snow", "Winter tires, fitted", "Free shipping this week"][seed % 3]!;
    const pages = [
      { route: "/", visits: 148, views: 173, measured: 161, clicks: 412, rage: 4, dead: 71, stay_ms: 41000, depth: 1180, devices: { desktop: 104, mobile: 69 }, fcp: m("fcp", 1240, 86, 4, 161), lcp: m("lcp", 3820, 41, 22, 158), ttfb: m("ttfb", 410, 91, 2, 161), soft: null, largest: { key: "body > section > h1", tag: "h1", url: null, n: 131, share: 83, lcp: 3310 }, parts: { n: 150, ttfb: 390, delay: 0, load: 0, render: 2920 } },
      { route: "/products/:id", visits: 96, views: 214, measured: 88, clicks: 371, rage: 0, dead: 12, stay_ms: 52000, depth: 1460, devices: { desktop: 131, mobile: 83 }, fcp: m("fcp", 1420, 81, 5, 88), lcp: m("lcp", 2890, 62, 9, 86), ttfb: m("ttfb", 300, 95, 1, 88), soft: { fcp: m("fcp", 310, 99, 0, 126), lcp: m("lcp", 640, 98, 0, 126) }, largest: { key: "img.product-photo", tag: "img", url: "https://store.example/img/tire-205.jpg", n: 81, share: 94, lcp: 2610 }, parts: { n: 80, ttfb: 300, delay: 1150, load: 980, render: 120 } },
      { route: "/winter", visits: 71, views: 84, measured: 79, clicks: 190, rage: 0, dead: 6, stay_ms: 36000, depth: 1020, devices: { desktop: 52, mobile: 32 }, fcp: m("fcp", 980, 94, 1, 79), lcp: m("lcp", 2140, 82, 3, 79), ttfb: m("ttfb", 280, 96, 1, 79), soft: null, largest: { key: "body > section > h1", tag: "h1", url: null, n: 70, share: 89, lcp: 1890 }, parts: { n: 75, ttfb: 270, delay: 0, load: 0, render: 1620 } },
      { route: "/sale", visits: 38, views: 41, measured: 4, clicks: 77, rage: 0, dead: 2, stay_ms: 22000, depth: 900, devices: { desktop: 27, mobile: 14 }, fcp: m("fcp", 2260, 50, 0, 4), lcp: m("lcp", 2480, 75, 0, 4), ttfb: m("ttfb", 520, 100, 0, 4), soft: null, largest: null, parts: null },
    ];
    const me = pages.filter((p) => p.route === route)[0]!;
    const defs: any[][] = [
      ["body > div > div:nth(1) > button", "button", "Add to cart", 96, 0, 0],
      ["body > div > div:nth(2) > button", "button", "Add to cart", 71, 0, 0],
      ["body > section > h1", "h1", hero, 58, 0, 41],
      ["body > header > span", "span", "Cart 0", 49, 0, 0],
      ["body > div > div:nth(3) > button", "button", "Add to cart", 44, 4, 6],
      ["body > div > div:nth(1) > div:nth(1)", "div", "", 37, 0, 30],
      ["body > header > nav > span:nth(3)", "span", "Winter", 26, 0, 0],
      ["body > div > div:nth(4) > button", "button", "Add to cart", 18, 0, 0],
      ["body > div > div:nth(5) > button", "button", "Add to cart", 12, 0, 0],
      ["body > header > nav > span:nth(4)", "span", "Sale", 9, 0, 0],
    ].filter((d) => !mobile || String(d[0]).indexOf("nav") < 0);
    const w = mobile ? 390 : 1280;
    let k = 0;
    const rnd = (): number => {
      const v = Math.sin(seed * 131 + ++k * 77.7) * 10000;
      return v - Math.floor(v);
    };
    const total = defs.reduce((a, d) => a + d[3], 0) + 20;
    const points: number[][] = [];
    defs.forEach((d, i) => {
      for (let c = 0; c < d[3]; c++) points.push([Math.round(rnd() * w), Math.round(rnd() * 700), w, i, Math.round((rnd() + rnd()) * 400 + 100), Math.round((rnd() + rnd()) * 400 + 100)]);
    });
    for (let c = 0; c < 20; c++) points.push([Math.round(40 + rnd() * (w - 80)), Math.round(80 + rnd() * 600), w, -1, -1, -1]);
    const findings = [
      { kind: "rage", route: "/", severity: "poor", title: "/: visitors rage-click “Add to cart”", detail: ["4 clicks on it ended a run of three or more quick clicks in one place (44 clicks in 31 visits in all).", 'Element: "body > div > div:nth(3) > button" (button).'], fix: ["Find what this control does when clicked and why a visitor sees no result: a handler that fails, a slow request with no loading state, a control that looks enabled and is not. Make every click show a result within a second."] },
      { kind: "lcp", route: "/", severity: "needs-improvement", title: "/: the largest element paints slowly", detail: ["75% of 158 page loads showed their largest element within 3,820 ms (good is 2,500 ms or less). 22% of loads took over 4,000 ms.", 'The largest element is usually "body > section > h1" (83% of loads).', "Where the time goes on a middle load: first byte from the server 390 ms, wait before the image was requested 0 ms, the image's download 0 ms, wait until it was drawn 2,920 ms."], fix: ["The largest part is the wait until the element was drawn. The element is ready before the page draws it. Take render-blocking stylesheets and scripts out of the head, render the element on the server instead of after JavaScript runs, and use font-display: swap when it is text."] },
      { kind: "dead", route: "/", severity: "needs-improvement", title: "/: clicks on “Ready for the first snow” change nothing", detail: ["41 of 58 clicks on it changed nothing on the page within a second, in 37 visits.", 'Element: "body > section > h1" (h1).'], fix: ["If it is meant to do something, wire it up and show the result at once. If it is not, stop it from looking clickable (cursor, underline, button styling), or make it a link to what visitors expect there."] },
      { kind: "lcp", route: "/products/:id", severity: "needs-improvement", title: "/products/:id: the largest element paints slowly", detail: ["75% of 86 page loads showed their largest element within 2,890 ms (good is 2,500 ms or less). 9% of loads took over 4,000 ms.", 'The largest element is usually "img.product-photo" (94% of loads), the image "https://store.example/img/tire-205.jpg".', "Where the time goes on a middle load: first byte from the server 300 ms, wait before the image was requested 1,150 ms, the image's download 980 ms, wait until it was drawn 120 ms."], fix: ['The largest part is the wait before the image was requested. The browser finds the image late. Put it in the HTML as an <img> (not a CSS background, not added by a script), give it fetchpriority="high", preload it, and never loading="lazy" on it.'] },
    ];
    return {
      sample: true,
      days: st.days,
      runtime: "",
      visits: { total: 214, read: 200, pending: 0 },
      measured: 332,
      pages,
      page: {
        seed,
        route,
        device: mobile ? "mobile" : "desktop",
        devices: me.devices,
        views: mobile ? (me.devices as any).mobile : (me.devices as any).desktop,
        clicks: points.length,
        points,
        elements: defs.map((d) => ({ key: d[0], tag: d[1], label: d[2], clicks: d[3], visits: Math.max(1, Math.round(d[3] * 0.7)), rage: d[4], dead: d[5], share: Math.round((d[3] / total) * 100) })),
        reach: mobile ? [{ share: 75, px: 844 }, { share: 50, px: 930 }, { share: 25, px: 1010 }] : [{ share: 75, px: 640 }, { share: 50, px: 800 }],
        backdrop: null,
      },
      problems: sampleProblems(),
      findings,
      prompt: null,
    };
  }

  // ------------------------------------------------------------------ reading
  const ask = (more: string): Promise<any> => W.getJSON(HEAT + "?days=" + st.days + more);

  /**
   * Reads the answer and draws it, from the visits already read (read=0: it comes at once). `quiet`: a refresh nobody
   * picked (the view opened again, visits were read in the background), so the view is never dimmed and keeps the page
   * it has drawn. `more`: read the visits not read yet after it.
   */
  async function load(quiet?: boolean, more = !quiet): Promise<void> {
    const seq = ++st.seq;
    clearTimeout(dim);
    if (data && !quiet) dim = setTimeout(() => body.classList.add("hm-busy"), DIM_MS);
    const j: any = await ask((st.route ? "&route=" + encodeURIComponent(st.route) : "") + (st.dev ? "&dev=" + st.dev : "") + "&read=0");
    if (seq !== st.seq) return;
    clearTimeout(dim);
    st.sample = !!(j && j.sample);
    data = st.sample ? sampleAnswer() : j;
    st.quiet = !!quiet;
    render();
    st.quiet = false;
    if (more) void readMore();
  }

  /**
   * Visits not read yet are read in the background, a few at a time. Only the line that counts them changes; the view
   * is drawn once more when they are in (and once at the start when no visit was read before, so there is something to
   * see).
   */
  async function readMore(): Promise<void> {
    const left = (v: any): number => (v ? (v.pending || 0) + (v.behind || 0) : 0);
    if (st.reading || st.sample || !st.on || !data || !left(data.visits)) return;
    const days = st.days;
    const same = (): boolean => st.on && st.days === days;
    let todo = left(data.visits);
    let none = !data.visits.read;
    let stuck = 0;
    st.reading = true;
    sayMore(data.visits.pending || 0);
    for (let i = 0; i < ROUNDS && todo > 0 && same(); i++) {
      const r: any = await ask("&part=read");
      if (!r || !r.visits || !same()) break;
      const now = left(r.visits);
      // two reads that brought nothing in: the storage does not answer, the next visit to this view tries again
      if (now >= todo && ++stuck > 1) break;
      if (now < todo) stuck = 0;
      todo = now;
      sayMore(r.visits.pending || 0);
      if (none && r.visits.read > 0) {
        none = false;
        await load(true);
        if (same()) sayMore(r.visits.pending || 0);
      }
    }
    st.reading = false;
    if (same()) await load(true);
    // the period changed while this ran: its visits are read now
    else if (st.on) void readMore();
  }

  function onView(v: string): void {
    const on = v === "heat";
    if (on === st.on) return;
    st.on = on;
    // opened again: what was drawn stays until the answer is in
    if (on) void load(!!data, true);
  }
  document.addEventListener("gc:view", (e: any) => onView(e.detail));
  if (location.hash.slice(1) === "heat") onView("heat");
  void loadElsewhere();
  window.addEventListener("resize", () => {
    if (stage && st.on) layout(stage);
  });
}

/** The client as the page runs it (after WATCH_JS; the __name shim as there, test/bundle.test.ts). */
export const HEAT_JS = `(function(__name){(${source(heatClient)})();})(function(t){return t;});`;
