// Liquid Glass (the owner, 2026-12-22): clear panels over one of genclass.dev's own paintings, for a page with a few
// big things on it (Get started). The home page's hero is the same painting in the same theme, so the two read as one.
//
// Invariants:
// - The words come first: every panel carries a tint of the theme's ground, so text keeps 4.5:1 over any part of the
//   painting, and a browser without backdrop-filter, or a reader who asked for less transparency, gets a solid panel.
// - The bend at a panel's edge (GLASS_JS) is Chromium's only, drawn once per size, never per frame. Elsewhere the panel
//   is the same without it.
// - The painting is decoration: aria-hidden, no text on it, the plain ground when it does not load.

const ART = "https://genclass.dev/media/art/";

/** The painting behind the page. It stays put while the page scrolls over it. */
export const GLASS_BACK = `<div class="gl-bg" aria-hidden="true"><i></i></div>`;

/** Put class "gl" on a panel; "gl-btn" is the one main button, "gl-in" a field or a line set into a panel. */
export const GLASS_CSS = `
:root{--gl-t:rgba(9,14,22,.56);--gl-t2:rgba(255,255,255,.09);--gl-hi:rgba(255,255,255,.42);--gl-lo:rgba(255,255,255,.12);--gl-in:rgba(4,8,14,.46);--gl-ink:#FFFFFF;--gl-ink2:#D5DAE4;--gl-line:rgba(255,255,255,.13);--gl-sh:0 30px 70px -26px rgba(0,0,0,.75),0 4px 18px rgba(0,0,0,.22);--gl-ok:#6FEBB4;--gl-btn:#FFFFFF;--gl-btn-t:#0C0E12;--gl-solid:#141922;--gl-shade:linear-gradient(rgba(8,12,20,.5),rgba(8,12,20,.26) 46%,rgba(8,12,20,.5))}
:root[data-theme="light"]{--gl-t:rgba(255,255,255,.66);--gl-t2:rgba(255,255,255,.62);--gl-hi:rgba(255,255,255,.98);--gl-lo:rgba(255,255,255,.55);--gl-in:rgba(255,255,255,.66);--gl-ink:#15171F;--gl-ink2:#3A3E4A;--gl-line:rgba(21,23,31,.11);--gl-sh:0 30px 70px -30px rgba(38,46,44,.5),0 3px 14px rgba(38,46,44,.10);--gl-ok:#0A6A49;--gl-btn:#15171F;--gl-btn-t:#FFFFFF;--gl-solid:#FFFFFF;--gl-shade:linear-gradient(rgba(255,255,255,.38),rgba(255,255,255,.1) 46%,rgba(255,255,255,.2))}
.gl-main{position:relative}
.gl-bg{position:absolute;inset:0;z-index:0;overflow:clip}
.gl-bg i{position:sticky;top:0;display:block;height:100vh;background:var(--gl-shade),url("${ART}night-rhone-1600.webp") center 40%/cover no-repeat #14304A}
:root[data-theme="light"] .gl-bg i{background:var(--gl-shade),url("${ART}seine-giverny-1600.webp") center 46%/cover no-repeat #D9D6C4}
.gl-bg~*{position:relative;z-index:1}
.gl{position:relative;border:0;border-radius:20px;color:var(--gl-ink);background:linear-gradient(140deg,var(--gl-t2),transparent 44%),var(--gl-t);-webkit-backdrop-filter:blur(14px) saturate(1.7);backdrop-filter:blur(14px) saturate(1.7);box-shadow:var(--gl-sh)}
/* the rim: bright where the light falls, top left and bottom right, as on the edge of a real pane */
.gl::before{content:"";position:absolute;inset:0;border-radius:inherit;padding:1px;pointer-events:none;background:linear-gradient(135deg,var(--gl-hi),var(--gl-lo) 26%,transparent 50%,var(--gl-lo) 74%,var(--gl-hi));-webkit-mask:linear-gradient(#000 0 0) content-box,linear-gradient(#000 0 0);-webkit-mask-composite:xor;mask:linear-gradient(#000 0 0) content-box exclude,linear-gradient(#000 0 0)}
.gl.pill{border-radius:999px}
.gl-in{border:0;border-radius:12px;background:var(--gl-in);color:var(--gl-ink);box-shadow:inset 0 1px 2px rgba(0,0,0,.16),inset 0 0 0 1px var(--gl-line)}
.gl-btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:42px;padding:0 20px;border:0;border-radius:999px;background:var(--gl-btn);color:var(--gl-btn-t);font:600 15px/1 var(--sans);letter-spacing:-.01em;cursor:pointer;white-space:nowrap;text-decoration:none;box-shadow:inset 0 1px 0 rgba(255,255,255,.5),0 10px 26px -12px rgba(0,0,0,.6);transition:transform .18s cubic-bezier(.2,.8,.2,1),box-shadow .18s}
.gl-btn:hover{color:var(--gl-btn-t);transform:translateY(-1px);box-shadow:inset 0 1px 0 rgba(255,255,255,.5),0 16px 30px -12px rgba(0,0,0,.6)}
.gl-btn:active{transform:scale(.98)}
.gl-btn:disabled{opacity:.6;cursor:progress;transform:none}
.gl-btn:focus-visible{outline:2px solid var(--gl-ink);outline-offset:3px}
@supports not ((backdrop-filter:blur(1px)) or (-webkit-backdrop-filter:blur(1px))){.gl{background:var(--gl-solid)}}
@media (prefers-reduced-transparency:reduce),(prefers-contrast:more){.gl{background:var(--gl-solid);-webkit-backdrop-filter:none;backdrop-filter:none}.gl-bg i{opacity:.35}}
@media (prefers-reduced-motion:reduce){.gl-btn,.gl-btn:hover{transition:none;transform:none}}
@media (max-width:767px){.gl{border-radius:18px}.gl-bg i,:root[data-theme="light"] .gl-bg i{background-size:auto,cover}.gl-bg i{background-image:var(--gl-shade),url("${ART}night-rhone-1000.webp")}:root[data-theme="light"] .gl-bg i{background-image:var(--gl-shade),url("${ART}seine-giverny-1000.webp")}}
`;

/**
 * The bend at the edge of every .gl panel: a displacement map of the panel's own size (each edge pixel looks a little
 * further in, more the nearer it is to the rim, as through a rounded pane) used by its backdrop filter. Chromium only
 * (others take no SVG filter there); redrawn when the panel changes size. Does nothing without a canvas.
 */
export const GLASS_JS = `
(function(){
  if (!window.ResizeObserver || !navigator.userAgentData || !window.matchMedia || matchMedia("(prefers-reduced-transparency:reduce)").matches || matchMedia("(prefers-contrast:more)").matches) return;
  var NS = "http://www.w3.org/2000/svg", EDGE = 22, PULL = 34, K = 2, svg = null, n = 0;
  function make(tag, at, into){ var e = document.createElementNS(NS, tag); for (var k in at) e.setAttribute(k, at[k]); if (into) into.appendChild(e); return e; }
  function map(w, h, r){
    var c = document.createElement("canvas"), W = c.width = Math.ceil(w / K), H = c.height = Math.ceil(h / K), g = c.getContext && c.getContext("2d");
    if (!g) return null;
    var im = g.createImageData(W, H), d = im.data, hw = w / 2, hh = h / 2;
    r = Math.min(r, hw, hh);
    for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) {
      var px = (x + .5) * K - hw, py = (y + .5) * K - hh, qx = Math.abs(px) - (hw - r), qy = Math.abs(py) - (hh - r), nx = 0, ny = 0, inn;
      if (qx > 0 && qy > 0) { var l = Math.sqrt(qx * qx + qy * qy) || 1; inn = r - l; nx = qx / l; ny = qy / l; }
      else if (qx > qy) { inn = r - qx; nx = 1; } else { inn = r - qy; ny = 1; }
      var t = inn >= EDGE ? 0 : 1 - Math.max(0, inn) / EDGE, m = t * t * t, i = (y * W + x) * 4;
      d[i] = 128 - 127 * m * nx * (px < 0 ? -1 : 1); d[i + 1] = 128 - 127 * m * ny * (py < 0 ? -1 : 1); d[i + 2] = 128; d[i + 3] = 255;
    }
    g.putImageData(im, 0, 0);
    try { return c.toDataURL(); } catch (e) { return null; }
  }
  function lens(el){
    var w = Math.round(el.offsetWidth), h = Math.round(el.offsetHeight); if (!w || !h || el.gcGl === w + "x" + h) return;
    el.gcGl = w + "x" + h;
    var url = map(w, h, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0); if (!url) return;
    if (!svg) { svg = make("svg", { width: 0, height: 0, "aria-hidden": "true" }, document.body); svg.style.position = "absolute"; }
    var id = el.gcId || (el.gcId = "gl-f" + ++n), old = document.getElementById(id); if (old) old.parentNode.removeChild(old);
    var f = make("filter", { id: id, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", x: 0, y: 0, width: w, height: h, "color-interpolation-filters": "sRGB" }, svg);
    make("feImage", { href: url, x: 0, y: 0, width: w, height: h, preserveAspectRatio: "none", result: "m" }, f);
    make("feDisplacementMap", { "in": "SourceGraphic", in2: "m", scale: PULL * 2, xChannelSelector: "R", yChannelSelector: "G" }, f);
    el.style.backdropFilter = "blur(5px) url(#" + id + ") blur(3px) saturate(1.7)";
  }
  var ro = new ResizeObserver(function(es){ requestAnimationFrame(function(){ es.forEach(function(e){ lens(e.target); }); }); });
  [].slice.call(document.querySelectorAll(".gl")).forEach(function(e){ ro.observe(e); });
})();`;
