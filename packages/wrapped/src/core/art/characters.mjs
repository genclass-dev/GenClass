// Character art: an original poster-style cartoon portrait for every character id, as an SVG string, built from one
// shared kit (thick ink outlines, cel shading with one shadow tone per material, one face style, tube limbs, bold
// geometric backdrops) so the whole cast reads as one roster.
//
// Invariants:
// - Pure: the same id and options give the same string. No scripts, no external references, no fonts, no filters.
// - Every id in CHARACTERS has art; an unknown id draws The Suspiciously Normal Human.
// - Ids inside an SVG are prefixed per (character, kind, mode, uid) so many SVGs can sit inline in one page. Pass a
//   distinct `uid` if the same character is inlined twice with the same kind and mode.
// - Animation hooks the web app targets: cg-bg, cg-body, cg-head, cg-eyes, cg-arm-l, cg-arm-r, cg-prop, cg-cape,
//   cg-fx. Each group carries its own transform-box and transform-origin inline (arms pivot at the shoulder, the head
//   at the neck, the body at the feet), so CSS only has to add the animation.
// - "silhouette" mode draws the same shapes filled solid dark over a dimmed backdrop (the reveal's suspense phase).

import { hashStr } from "../format.mjs";
import { CHARACTER_BY_ID } from "../characters.mjs";

const OUT = 7;
const SIL = "#07060C";
const r1 = (v) => Math.round(v * 10) / 10;

/** "#rrggbb" mixed toward `b` by t (0..1). */
export function mix(a, b, t) {
  const pa = parseInt(a.slice(1), 16);
  const pb = parseInt(b.slice(1), 16);
  let out = "#";
  for (const sh of [16, 8, 0]) {
    const x = (pa >> sh) & 255;
    const y = (pb >> sh) & 255;
    out += Math.round(x + (y - x) * t).toString(16).padStart(2, "0");
  }
  return out;
}

// ---- path helpers -------------------------------------------------------------------------------------------------

/** A circle as a path. */
export const circ = (cx, cy, r) => `M${r1(cx - r)} ${r1(cy)}a${r1(r)} ${r1(r)} 0 1 0 ${r1(2 * r)} 0a${r1(r)} ${r1(r)} 0 1 0 ${r1(-2 * r)} 0z`;
/** An ellipse as a path. */
export const ell = (cx, cy, rx, ry) => `M${r1(cx - rx)} ${r1(cy)}a${r1(rx)} ${r1(ry)} 0 1 0 ${r1(2 * rx)} 0a${r1(rx)} ${r1(ry)} 0 1 0 ${r1(-2 * rx)} 0z`;
/** A rounded rectangle as a path. */
export function rr(x, y, w, h, r = 8) {
  r = Math.min(r, w / 2, h / 2);
  return `M${r1(x + r)} ${r1(y)}h${r1(w - 2 * r)}q${r1(r)} 0 ${r1(r)} ${r1(r)}v${r1(h - 2 * r)}q0 ${r1(r)} ${r1(-r)} ${r1(r)}h${r1(-(w - 2 * r))}q${r1(-r)} 0 ${r1(-r)} ${r1(-r)}v${r1(-(h - 2 * r))}q0 ${r1(-r)} ${r1(r)} ${r1(-r)}z`;
}
/** A closed polygon. */
export const poly = (pts) => `M${pts.map(([a, b]) => `${r1(a)} ${r1(b)}`).join("L")}Z`;
/** An open polyline. */
export const pl = (pts) => `M${pts.map(([a, b]) => `${r1(a)} ${r1(b)}`).join("L")}`;
/** A regular star / burst polygon. */
export function star(cx, cy, n, ro, ri, rot = -90) {
  const pts = [];
  for (let i = 0; i < n * 2; i++) {
    const a = ((rot + (i * 180) / n) * Math.PI) / 180;
    const r = i % 2 ? ri : ro;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return poly(pts);
}

// ---- drawing context ----------------------------------------------------------------------------------------------

/**
 * A drawing context: palette, mode, id prefix and the defs collected while drawing.
 * @param {object} pal palette { bg, bg2, primary, secondary, accent, skin, ink, glow }
 * @param {"full"|"silhouette"} mode
 * @param {string} prefix id prefix, unique per SVG
 */
export function makeCtx(pal, mode, prefix) {
  let n = 0;
  const sil = mode === "silhouette";
  const ink = sil ? SIL : pal.ink;
  return {
    pal,
    sil,
    ink,
    defs: [],
    id: () => `${prefix}${(n++).toString(36)}`,
    /** Shadow tone of a colour. */
    dk: (c, t = 0.3) => mix(c, pal.ink, t),
    /** Highlight tone of a colour. */
    lt: (c, t = 0.35) => mix(c, "#FFFFFF", t),
  };
}

/** A cel-shaded, ink-outlined shape: base colour with a shadow crescent on the lower right (light from top left). */
export function shape(x, d, fill, o = {}) {
  const sw = o.sw ?? OUT;
  if (x.sil) return `<path d="${d}" fill="${SIL}" stroke="${SIL}" stroke-width="${sw}"/>`;
  if (o.flat) return `<path d="${d}" fill="${fill}" stroke="${x.ink}" stroke-width="${sw}"/>`;
  const id = x.id();
  x.defs.push(`<path id="${id}" d="${d}"/><clipPath id="${id}c"><use href="#${id}"/></clipPath>`);
  const [dx, dy] = o.sh ?? [-11, -8];
  const hl = o.hl ? `<use href="#${id}" fill="none" stroke="${x.lt(fill, 0.45)}" stroke-width="${o.hl}" transform="translate(${o.hl * 0.5} ${o.hl * 0.5})"/>` : "";
  return `<g clip-path="url(#${id}c)"><use href="#${id}" fill="${o.shade ?? x.dk(fill)}"/><use href="#${id}" fill="${fill}" transform="translate(${dx} ${dy})"/>${o.inner ?? ""}${hl}</g><use href="#${id}" fill="none" stroke="${x.ink}" stroke-width="${sw}"/>`;
}

/** An ink-outlined shape with one flat colour (small parts). */
export function flat(x, d, fill, o = {}) {
  const sw = o.sw ?? OUT - 1;
  const f = x.sil ? SIL : fill;
  return `<path d="${d}" fill="${f}" stroke="${x.ink}" stroke-width="${sw}"${o.attr ?? ""}/>`;
}

/** A fill with no outline (details, shadows, highlights). Skipped in silhouette mode unless `keep`. */
export function paint(x, d, fill, o = {}) {
  if (x.sil && !o.keep) return "";
  return `<path d="${d}" fill="${x.sil ? SIL : fill}"${o.op ? ` opacity="${o.op}"` : ""}${o.attr ?? ""}/>`;
}

/** A stroked line (details). Skipped in silhouette mode unless `keep`. */
export function line(x, d, col, w = 5, o = {}) {
  if (x.sil && !o.keep) return "";
  return `<path d="${d}" fill="none" stroke="${x.sil ? SIL : col}" stroke-width="${w}"${o.op ? ` opacity="${o.op}"` : ""}${o.attr ?? ""}/>`;
}

/** An outlined, shaded tube along a path: limbs, poles, cables. */
export function tube(x, d, col, w = 30, ow = OUT) {
  const base = `fill="none"`;
  if (x.sil) return `<path d="${d}" ${base} stroke="${SIL}" stroke-width="${w + 2 * ow}"/>`;
  return `<path d="${d}" ${base} stroke="${x.ink}" stroke-width="${w + 2 * ow}"/><path d="${d}" ${base} stroke="${x.dk(col)}" stroke-width="${w}"/><path d="${d}" ${base} stroke="${col}" stroke-width="${r1(w * 0.55)}" transform="translate(${r1(-w * 0.16)} ${r1(-w * 0.12)})"/>`;
}

/** A group with an animation class and its own pivot. `origin` is "50% 100%" (fill-box) or [x, y] in px (view-box). */
export function grp(cls, inner, origin = "50% 50%") {
  const st = Array.isArray(origin) ? `transform-box:view-box;transform-origin:${r1(origin[0])}px ${r1(origin[1])}px` : `transform-box:fill-box;transform-origin:${origin}`;
  return `<g class="${cls}" style="${st}">${inner}</g>`;
}

/** A radial glow (one gradient def), used for auras and light. */
export function glow(x, cx, cy, r, col, op = 0.85) {
  if (x.sil) return "";
  const id = x.id();
  x.defs.push(`<radialGradient id="${id}"><stop offset="0" stop-color="${col}" stop-opacity="${op}"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></radialGradient>`);
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${id})"/>`;
}

/** A pattern def (stripes, dots, pinstripes) and its fill reference. */
export function pattern(x, kind, col, size = 16, w = 6, rot = 0, op = 1) {
  const id = x.id();
  let body;
  if (kind === "dots") body = `<circle cx="${size / 2}" cy="${size / 2}" r="${w / 2}" fill="${col}"/>`;
  else if (kind === "grid") body = `<path d="M0 0H${size}V${size}" fill="none" stroke="${col}" stroke-width="${w}"/>`;
  else body = `<rect width="${w}" height="${size}" fill="${col}"/>`;
  x.defs.push(`<pattern id="${id}" width="${size}" height="${size}" patternUnits="userSpaceOnUse"${rot ? ` patternTransform="rotate(${rot})"` : ""}><g opacity="${op}">${body}</g></pattern>`);
  return `url(#${id})`;
}

// ---- body kit -----------------------------------------------------------------------------------------------------

/** Head geometry shared by most of the cast. */
export const HEAD = { cx: 200, cy: 152, w: 122, h: 128 };

/** A head outline: an egg with a jaw. */
export function headPath(cx, cy, w, h, jaw = 0.8) {
  const hw = w / 2;
  const t = cy - h / 2;
  const b = cy + h / 2;
  const jw = hw * jaw;
  const m = cy - h * 0.04;
  return `M${r1(cx - hw)} ${r1(m)}C${r1(cx - hw)} ${r1(t + h * 0.02)} ${r1(cx - hw * 0.55)} ${r1(t)} ${r1(cx)} ${r1(t)}C${r1(cx + hw * 0.55)} ${r1(t)} ${r1(cx + hw)} ${r1(t + h * 0.02)} ${r1(cx + hw)} ${r1(m)}C${r1(cx + hw)} ${r1(cy + h * 0.3)} ${r1(cx + jw)} ${r1(b)} ${r1(cx)} ${r1(b)}C${r1(cx - jw)} ${r1(b)} ${r1(cx - hw)} ${r1(cy + h * 0.3)} ${r1(cx - hw)} ${r1(m)}Z`;
}

/** Ears and head, shaded. */
export function head(x, o = {}) {
  const { cx = HEAD.cx, cy = HEAD.cy, w = HEAD.w, h = HEAD.h, jaw = 0.8, skin = x.pal.skin, ears = true, sw = OUT, er = 13 } = o;
  let s = "";
  if (ears) {
    s += flat(x, circ(cx - w / 2 + 2, cy + 8, er), skin, { sw: sw - 1 });
    s += flat(x, circ(cx + w / 2 - 2, cy + 8, er), x.dk(skin, 0.18), { sw: sw - 1 });
  }
  s += shape(x, headPath(cx, cy, w, h, jaw), skin, { sh: o.sh ?? [-13, -6], hl: o.hl ?? 5, sw });
  return s;
}

/** The neck. */
export const neck = (x, skin = x.pal.skin, y0 = 206, y1 = 238, w = 34) => tube(x, `M200 ${y0}L200 ${y1}`, skin, w);

/** A torso outline: rounded shoulders down to a waist. */
export function torsoPath(top = 226, bot = 392, sw = 176, ww = 130, cx = 200, r = 28) {
  const a = sw / 2;
  const b = ww / 2;
  return `M${cx - a} ${top + r}Q${cx - a} ${top} ${cx - a + r} ${top}L${cx + a - r} ${top}Q${cx + a} ${top} ${cx + a} ${top + r}L${cx + b} ${bot - 10}Q${cx + b} ${bot} ${cx + b - 10} ${bot}L${cx - b + 10} ${bot}Q${cx - b} ${bot} ${cx - b} ${bot - 10}Z`;
}

/** Two legs with shoes. `stance`: "stand", "wide" or "run". */
export function legs(x, pants, shoes, o = {}) {
  const { stance = "stand", w = 34, top = 382, foot = 448 } = o;
  let L;
  let R;
  if (stance === "wide") {
    L = `M184 ${top}L162 ${foot}`;
    R = `M216 ${top}L238 ${foot}`;
  } else if (stance === "run") {
    L = `M186 ${top}L150 418L112 430`;
    R = `M214 ${top}L232 424L224 ${foot + 2}`;
  } else {
    L = `M184 ${top}L178 ${foot}`;
    R = `M216 ${top}L222 ${foot}`;
  }
  let s = tube(x, L, pants, w) + tube(x, R, pants, w);
  if (o.noShoes) return s;
  if (stance === "run") {
    s += shape(x, `M88 440Q84 414 108 414Q128 414 132 440Z`, shoes, { sh: [-5, -4] });
    s += shape(x, `M200 470Q200 446 224 446Q250 446 252 470Z`, shoes, { sh: [-5, -4] });
  } else {
    const lx = stance === "wide" ? 162 : 178;
    const rx = stance === "wide" ? 238 : 222;
    s += shape(x, `M${lx - 30} 470Q${lx - 30} 442 ${lx} 442Q${lx + 22} 442 ${lx + 22} 470Z`, shoes, { sh: [-5, -4] });
    s += shape(x, `M${rx - 22} 470Q${rx - 22} 442 ${rx} 442Q${rx + 30} 442 ${rx + 30} 470Z`, shoes, { sh: [-5, -4] });
  }
  return s;
}

/**
 * An arm: an outlined sleeve tube through `pts` (shoulder first), a hand at the end, and an optional held prop drawn
 * between the sleeve and the hand. Pivots at the shoulder.
 */
export function arm(x, side, pts, sleeve, o = {}) {
  const { w = 30, hr = 14, skin = x.pal.skin, prop = "", over = "", hand = true, cuff = null } = o;
  const d = pl(pts);
  const [hx, hy] = pts[pts.length - 1];
  let s = tube(x, d, sleeve, w);
  if (cuff) {
    const [px, py] = pts[pts.length - 2];
    const len = Math.hypot(hx - px, hy - py) || 1;
    const k = Math.max(0, 1 - 16 / len);
    s += tube(x, `M${r1(px + (hx - px) * (k - 0.12))} ${r1(py + (hy - py) * (k - 0.12))}L${r1(px + (hx - px) * k)} ${r1(py + (hy - py) * k)}`, cuff, w + 2);
  }
  if (prop) s += grp("cg-prop", prop);
  if (hand) s += flat(x, circ(hx, hy, hr), skin);
  s += over;
  return grp(`cg-arm-${side}`, s, pts[0]);
}

/** Eyes, brows, nose and mouth in one consistent style. */
export function face(x, o = {}) {
  if (x.sil) return "";
  const { cx = HEAD.cx, cy = HEAD.cy, gap = 25, ey = cy + 4, eyes = "almond", brows = "flat", mouth = "smile", my = cy + 38, nose = true, skin = x.pal.skin, look = 0, glowCol = x.pal.glow, cheeks = null, lid = null, bags = false } = o;
  const ink = x.ink;
  const E = [cx - gap, cx + gap];
  let e = "";
  E.forEach((ex, i) => {
    const sgn = i === 0 ? 1 : -1; // +1 left eye (inner corner on the right)
    if (eyes === "almond" || eyes === "wide") {
      const hgt = eyes === "wide" ? 13 : 10;
      e += `<path d="M${ex - 10} ${ey}Q${ex} ${ey - hgt - 1} ${ex + 10} ${ey}Q${ex} ${ey + hgt - 2} ${ex - 10} ${ey}Z" fill="${ink}"/>`;
      e += `<circle cx="${ex + 3 + look}" cy="${ey - 2.5}" r="2.6" fill="#fff"/>`;
    } else if (eyes === "half" || eyes === "tired") {
      e += `<path d="M${ex - 10} ${ey}L${ex + 10} ${ey}Q${ex} ${ey + 9} ${ex - 10} ${ey}Z" fill="${ink}"/>`;
      e += `<path d="M${ex - 12} ${ey - 1}L${ex + 12} ${ey - 1}" stroke="${lid ?? ink}" stroke-width="4.5"/>`;
      e += `<circle cx="${ex + 3 + look}" cy="${ey + 2.5}" r="2" fill="#fff"/>`;
    } else if (eyes === "angry") {
      e += `<path d="M${ex - 10} ${ey - 3 * sgn}L${ex + 10} ${ey + 3 * sgn}Q${ex + 2} ${ey + 11} ${ex - 10} ${ey - 3 * sgn}Z" fill="${ink}"/>`;
      e += `<circle cx="${ex + look}" cy="${ey + 3}" r="2.2" fill="#fff"/>`;
    } else if (eyes === "closed") {
      e += `<path d="M${ex - 10} ${ey + 2}Q${ex} ${ey - 9} ${ex + 10} ${ey + 2}" fill="none" stroke="${ink}" stroke-width="5"/>`;
    } else if (eyes === "calm") {
      e += `<path d="M${ex - 10} ${ey - 1}Q${ex} ${ey + 8} ${ex + 10} ${ey - 1}" fill="none" stroke="${ink}" stroke-width="5"/>`;
    } else if (eyes === "glow") {
      e += `<path d="M${ex - 11} ${ey - 3 * sgn}L${ex + 11} ${ey + 3 * sgn}Q${ex + 2} ${ey + 12} ${ex - 11} ${ey - 3 * sgn}Z" fill="${glowCol}" stroke="${ink}" stroke-width="3"/>`;
    } else if (eyes === "dot") {
      e += `<circle cx="${ex}" cy="${ey}" r="5.5" fill="${ink}"/><circle cx="${ex + 2}" cy="${ey - 2}" r="1.8" fill="#fff"/>`;
    }
    if (bags) e += `<path d="M${ex - 10} ${ey + 9}Q${ex} ${ey + 15} ${ex + 10} ${ey + 9}" fill="none" stroke="${mix(skin, ink, 0.45)}" stroke-width="3"/>`;
  });
  let b = "";
  const by = ey - 17;
  E.forEach((ex, i) => {
    const s = i === 0 ? 1 : -1;
    const inner = ex + 11 * s;
    const outer = ex - 12 * s;
    let d = "";
    if (brows === "flat") d = `M${outer} ${by}L${inner} ${by}`;
    else if (brows === "angry") d = `M${outer} ${by - 5}L${inner} ${by + 4}`;
    else if (brows === "worried") d = `M${outer} ${by + 3}L${inner} ${by - 5}`;
    else if (brows === "raised") d = `M${outer} ${by - 1}Q${ex} ${by - 11} ${inner} ${by - 2}`;
    else if (brows === "smug") d = i === 0 ? `M${outer} ${by - 1}L${inner} ${by + 2}` : `M${outer} ${by - 3}Q${ex} ${by - 13} ${inner} ${by - 6}`;
    else if (brows === "thick") d = `M${outer} ${by - 2}L${inner} ${by + 1}`;
    if (d) b += `<path d="${d}" fill="none" stroke="${o.browCol ?? ink}" stroke-width="${brows === "thick" ? 9 : 6}"/>`;
  });
  let m = "";
  const st = `fill="none" stroke="${ink}" stroke-width="5"`;
  if (mouth === "smile") m = `<path d="M${cx - 11} ${my}Q${cx} ${my + 9} ${cx + 11} ${my}" ${st}/>`;
  else if (mouth === "smirk") m = `<path d="M${cx - 10} ${my + 2}Q${cx + 2} ${my + 6} ${cx + 12} ${my - 4}" ${st}/>`;
  else if (mouth === "flat") m = `<path d="M${cx - 9} ${my + 2}L${cx + 9} ${my + 2}" ${st}/>`;
  else if (mouth === "frown") m = `<path d="M${cx - 10} ${my + 5}Q${cx} ${my - 3} ${cx + 10} ${my + 5}" ${st}/>`;
  else if (mouth === "o") m = `<ellipse cx="${cx}" cy="${my + 3}" rx="6" ry="7.5" fill="${ink}"/>`;
  else if (mouth === "grin" || mouth === "fangs" || mouth === "teeth") {
    const wv = mouth === "teeth" ? 20 : 16;
    m = `<path d="M${cx - wv} ${my - 2}Q${cx} ${my + 4} ${cx + wv} ${my - 2}Q${cx + wv - 2} ${my + 20} ${cx} ${my + 20}Q${cx - wv + 2} ${my + 20} ${cx - wv} ${my - 2}Z" fill="#fff" stroke="${ink}" stroke-width="4.5"/>`;
    if (mouth === "fangs") m += `<path d="M${cx - 10} ${my + 1}l4 9l4 -8M${cx + 2} ${my + 2}l4 8l4 -9" fill="#fff" stroke="${ink}" stroke-width="3"/>`;
    else m += `<path d="M${cx - wv + 3} ${my + 7}Q${cx} ${my + 11} ${cx + wv - 3} ${my + 7}" fill="none" stroke="${ink}" stroke-width="3"/>`;
  } else if (mouth === "shout") {
    m = `<path d="M${cx - 17} ${my - 4}Q${cx} ${my - 9} ${cx + 17} ${my - 4}Q${cx + 15} ${my + 26} ${cx} ${my + 26}Q${cx - 15} ${my + 26} ${cx - 17} ${my - 4}Z" fill="${ink}"/><path d="M${cx - 9} ${my + 20}Q${cx} ${my + 9} ${cx + 9} ${my + 20}Q${cx} ${my + 25} ${cx - 9} ${my + 20}Z" fill="#E5484D"/><path d="M${cx - 13} ${my - 3}H${cx + 13}V${my + 2}H${cx - 13}Z" fill="#fff"/>`;
  }
  let n = "";
  if (nose) n = `<path d="M${cx + 1} ${cy + 12}Q${cx + 9} ${cy + 23} ${cx - 3} ${cy + 25}" fill="none" stroke="${mix(skin, ink, 0.45)}" stroke-width="4.5"/>`;
  let ch = "";
  if (cheeks) ch = `<ellipse cx="${E[0] - 6}" cy="${ey + 17}" rx="10" ry="6" fill="${cheeks}" opacity=".45"/><ellipse cx="${E[1] + 6}" cy="${ey + 17}" rx="10" ry="6" fill="${cheeks}" opacity=".45"/>`;
  return `${ch}${grp("cg-eyes", e)}${b}${n}${m}`;
}

// ---- backdrops ----------------------------------------------------------------------------------------------------

/** The backdrop behind a character: a full-bleed background and one bold geometric shape. */
export function backdrop(x, kind, o = {}) {
  const p = x.pal;
  const bg = x.sil ? mix(p.bg, "#000000", 0.5) : p.bg;
  const b2 = x.sil ? mix(p.bg2, "#FFFFFF", 0.06) : p.bg2;
  const disc = x.sil ? mix(p.bg2, "#FFFFFF", 0.22) : o.disc ?? mix(p.bg2, p.glow, 0.22);
  const cy = o.cy ?? 205;
  let s = `<rect width="400" height="500" fill="${bg}"/>`;
  const discEl = (r = o.r ?? 152) => `<circle cx="200" cy="${cy}" r="${r}" fill="${disc}"/>`;
  if (kind === "burst") {
    let d = "";
    const n = o.n ?? 18;
    for (let i = 0; i < n; i++) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = a0 + Math.PI / n;
      d += `M200 ${cy}L${r1(200 + 520 * Math.cos(a0))} ${r1(cy + 520 * Math.sin(a0))}L${r1(200 + 520 * Math.cos(a1))} ${r1(cy + 520 * Math.sin(a1))}Z`;
    }
    s += `<path d="${d}" fill="${b2}"/>` + discEl();
  } else if (kind === "dots") {
    s += `<rect width="400" height="500" fill="${pattern(x, "dots", b2, 18, 7)}"/>` + discEl();
  } else if (kind === "stripes") {
    s += `<rect width="400" height="500" fill="${pattern(x, "stripes", b2, 28, 14, 35)}"/>` + discEl();
  } else if (kind === "grid") {
    s += `<rect width="400" height="500" fill="${pattern(x, "grid", b2, 40, 5)}"/>` + discEl();
  } else if (kind === "rings") {
    for (let r = 330; r > 40; r -= 44) s += `<circle cx="200" cy="${cy}" r="${r}" fill="none" stroke="${b2}" stroke-width="20"/>`;
    s += discEl(o.r ?? 120);
  } else if (kind === "moon") {
    s += `<circle cx="${o.mx ?? 282}" cy="${o.my ?? 128}" r="${o.mr ?? 96}" fill="${x.sil ? disc : p.glow}"/>`;
    if (!x.sil) {
      const m2 = mix(p.glow, p.bg, 0.18);
      s += `<circle cx="${(o.mx ?? 282) + 30}" cy="${(o.my ?? 128) - 26}" r="16" fill="${m2}"/><circle cx="${(o.mx ?? 282) - 34}" cy="${(o.my ?? 128) + 30}" r="11" fill="${m2}"/><circle cx="${(o.mx ?? 282) + 40}" cy="${(o.my ?? 128) + 40}" r="8" fill="${m2}"/>`;
      s += `<path d="${circ(62, 70, 3)}${circ(110, 150, 2.5)}${circ(48, 250, 2.5)}${circ(352, 300, 3)}" fill="${p.glow}" opacity=".8"/>`;
    }
  } else if (kind === "sun") {
    s += `<circle cx="200" cy="${o.sy ?? 250}" r="${o.sr ?? 160}" fill="${disc}"/>`;
    for (let i = 0; i < 4; i++) s += `<rect x="0" y="${330 + i * 34}" width="400" height="${10 + i * 5}" fill="${bg}"/>`;
  } else if (kind === "spot") {
    s += `<path d="M150 -10L250 -10L360 500L40 500Z" fill="${disc}" opacity="${x.sil ? 1 : 0.55}"/><ellipse cx="200" cy="468" rx="160" ry="26" fill="${disc}"/>`;
  } else if (kind === "arch") {
    s += `<path d="M40 500V230C40 120 110 60 200 60C290 60 360 120 360 230V500Z" fill="${disc}"/>`;
  } else if (kind === "halo") {
    s += discEl(o.r ?? 160) + `<circle cx="200" cy="${cy}" r="${(o.r ?? 160) - 24}" fill="none" stroke="${b2}" stroke-width="10"/>`;
  } else if (kind === "pitch") {
    for (let i = 0; i < 400; i += 80) s += `<rect x="${i}" width="40" height="500" fill="${b2}"/>`;
    s += discEl();
  } else if (kind === "speed") {
    s += discEl(o.r ?? 150);
    for (let i = 0; i < 7; i++) s += `<rect x="${i % 2 ? 230 : 250}" y="${80 + i * 52}" width="${170}" height="12" rx="6" fill="${b2}"/>`;
  } else {
    s += discEl();
  }
  if (o.extra) s += o.extra;
  return grp("cg-bg", s);
}

/** The soft shadow on the ground under a character. */
export const ground = (x, rx = 118, cx = 200, cy = 470) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="13" fill="${x.sil ? "#000" : x.pal.ink}" opacity=".3"/>`;

// ---- props --------------------------------------------------------------------------------------------------------

/** A token coin: gold disc, rim and a hexagon mark. */
export function coin(x, cx, cy, r = 15, col = "#F2B632") {
  let s = flat(x, circ(cx, cy, r), col, { sw: 5 });
  if (!x.sil) {
    s += `<path d="${circ(cx, cy, r * 0.62)}" fill="none" stroke="${x.dk(col, 0.35)}" stroke-width="3"/>`;
    const h = [];
    for (let i = 0; i < 6; i++) h.push([cx + r * 0.32 * Math.cos((i * Math.PI) / 3), cy + r * 0.32 * Math.sin((i * Math.PI) / 3)]);
    s += paint(x, poly(h), x.dk(col, 0.35));
  }
  return s;
}

/** A graphics card: dark shroud, an accent stripe, two fans and a bracket. */
export function gpu(x, gx, gy, w = 120, h = 58, board = "#2FBF71", rot = 0, fans = true) {
  let s = shape(x, rr(gx, gy, w, h, 8), "#30343F", { sh: [-6, -5] });
  s += paint(x, rr(gx + 8, gy + h - 11, w - 24, 6, 3), board);
  if (fans) {
    const fr = h * 0.31;
    for (const fx of [gx + w * 0.3, gx + w * 0.7]) {
      const fy = gy + h * 0.44;
      s += flat(x, circ(fx, fy, fr), "#171A21", { sw: 4 });
      s += line(x, `M${r1(fx - fr * 0.72)} ${r1(fy - fr * 0.3)}Q${r1(fx)} ${r1(fy - fr * 0.2)} ${r1(fx + fr * 0.72)} ${r1(fy + fr * 0.3)}M${r1(fx - fr * 0.3)} ${r1(fy + fr * 0.72)}Q${r1(fx - fr * 0.2)} ${r1(fy)} ${r1(fx + fr * 0.3)} ${r1(fy - fr * 0.72)}`, "#9AA3B5", 3.5);
      s += paint(x, circ(fx, fy, fr * 0.28), board);
    }
  }
  s += flat(x, rr(gx - 8, gy - 4, 10, h + 8, 3), "#B8BEC9", { sw: 4 });
  return rot ? `<g transform="rotate(${rot} ${gx + w / 2} ${gy + h / 2})">${s}</g>` : s;
}

/** A scalloped circle (curly hair, fur, clouds, smoke): `n` bumps around a circle of radius r. */
export function cloud(cx, cy, r, n = 12, bump = 0.62, ry = r) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 - Math.PI / 2;
    pts.push([cx + r * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  let d = `M${r1(pts[0][0])} ${r1(pts[0][1])}`;
  for (let i = 0; i < n; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % n];
    const b = Math.hypot(bx - ax, by - ay) * bump;
    d += `A${r1(b)} ${r1(b)} 0 0 1 ${r1(bx)} ${r1(by)}`;
  }
  return `${d}Z`;
}

/** A small robot (agents, aides, the therapist bot): box head, screen face, antenna. */
export function bot(x, bx, by, s = 1, col = "#DDE3EA", screen = "#1B2A3A", eye = "#7FFFD4") {
  const k = (v) => r1(v * s);
  let o = line(x, `M${bx} ${by - k(30)}V${by - k(44)}`, x.ink, k(5), { keep: true }) + flat(x, circ(bx, by - k(46), k(6)), eye, { sw: 4 });
  o += shape(x, rr(bx - k(30), by - k(32), k(60), k(46), k(12)), col, { sh: [-5, -4] });
  o += flat(x, rr(bx - k(21), by - k(24), k(42), k(28), k(8)), screen, { sw: 4 });
  if (!x.sil) o += `<path d="${circ(bx - k(9), by - k(11), k(4))}${circ(bx + k(9), by - k(11), k(4))}" fill="${eye}"/>`;
  o += shape(x, rr(bx - k(22), by + k(16), k(44), k(34), k(10)), col, { sh: [-4, -3] });
  return o;
}

// ---- the cast -----------------------------------------------------------------------------------------------------

/** Every character's drawing: returns { bg, fig } markup for a context. */
const ART = {
  "token-cartel-boss"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst");
    const stripes = x.sil ? "" : `<rect width="400" height="500" fill="${pattern(x, "stripes", p.secondary, 14, 2, 0, 0.45)}"/>`;
    let f = ground(x, 150);
    f += legs(x, p.primary, "#15151B", { w: 36 });
    // jacket
    f += shape(x, torsoPath(226, 404, 192, 146), p.primary, { inner: stripes });
    f += shape(x, `M176 226L224 226L200 306Z`, "#16161D", { flat: true, sw: 5 });
    f += flat(x, `M196 236L204 236L210 296L200 312L190 296Z`, p.accent, { sw: 4 });
    f += shape(x, `M172 226L200 310L158 262L166 238Z`, x.dk(p.primary, 0.2), { flat: true, sw: 5 });
    f += shape(x, `M228 226L200 310L242 262L234 238Z`, x.dk(p.primary, 0.2), { flat: true, sw: 5 });
    f += flat(x, `M240 280L264 280L258 268L250 274L244 266Z`, p.accent, { sw: 4 });
    f += flat(x, circ(200, 334, 5), p.secondary, { sw: 3 }) + flat(x, circ(200, 362, 5), p.secondary, { sw: 3 });
    f += neck(x, p.skin, 206, 232, 32);
    // head
    let h = head(x, { jaw: 0.9, w: 126 });
    h += face(x, { eyes: "half", brows: "smug", mouth: "smirk", my: 194 });
    h += x.sil ? "" : flat(x, `M168 182Q184 172 200 180Q216 172 232 182Q236 194 224 192Q212 188 200 192Q188 188 176 192Q164 194 168 182Z`, "#2A1A14", { sw: 4 });
    // fedora
    h += shape(x, `M144 116C140 70 154 50 178 48Q200 62 222 48C246 50 260 70 256 116Z`, "#E6D7B3", { sh: [-9, -6] });
    h += shape(x, `M146 98H254V116H146Z`, "#1E1E26", { flat: true, sw: 6 });
    h += shape(x, `M108 118Q200 94 292 118Q300 132 278 130Q200 112 122 130Q100 132 108 118Z`, "#E6D7B3", { sh: [-5, -4] });
    f += grp("cg-head", h, "50% 92%");
    // left arm with briefcase overflowing with token coins
    let coins = "";
    for (const [cx, cy, r] of [[86, 382, 15], [112, 372, 15], [140, 380, 14], [98, 360, 13], [128, 352, 13], [70, 404, 13]]) coins += coin(x, cx, cy, r, p.secondary);
    const brief = glow(x, 110, 380, 70, p.glow, 0.7) + coins + shape(x, rr(56, 392, 124, 74, 9), "#7A4A2B") + paint(x, rr(60, 410, 116, 6, 3), "#5E3820") + flat(x, rr(108, 400, 20, 12, 3), p.secondary, { sw: 4 }) + coin(x, 54, 440, 12, p.secondary);
    f += arm(x, "l", [[128, 254], [108, 322], [118, 384]], p.primary, { w: 32, prop: grp("cg-fx", brief) });
    // right arm flipping a coin
    const flip = coin(x, 314, 196, 16, p.secondary) + line(x, `M296 222Q292 206 300 194M334 222Q338 206 330 194`, p.glow, 4, { op: 0.8 });
    f += arm(x, "r", [[272, 254], [318, 316], [300, 270]], p.primary, { w: 32, prop: flip });
    return { bg, fig: f };
  },

  "midnight-menace"(x) {
    const p = x.pal;
    const bg = backdrop(x, "moon");
    let f = ground(x, 150);
    // IV pole with a bag of coffee
    let iv = tube(x, `M322 160L322 452`, "#C9CED8", 8);
    iv += tube(x, `M296 458L322 448L348 458`, "#C9CED8", 7);
    iv += line(x, `M322 160Q322 146 336 146`, "#C9CED8", 5, { keep: true });
    iv += shape(x, rr(296, 166, 52, 74, 16), mix(p.bg2, "#FFFFFF", 0.6), { sh: [-5, -4] });
    iv += paint(x, `M300 196H344V222Q344 236 330 236H314Q300 236 300 222Z`, p.accent);
    iv += paint(x, ell(322, 214, 6, 9), mix(p.accent, "#000", 0.3));
    iv += line(x, `M322 240Q322 262 308 270Q290 282 296 300`, mix(p.accent, "#fff", 0.2), 4, { keep: true });
    f += grp("cg-prop", iv);
    f += legs(x, p.secondary, mix(p.primary, "#FFFFFF", 0.35), { w: 34 });
    // hoodie
    f += shape(x, torsoPath(226, 396, 176, 146), p.primary);
    f += shape(x, `M156 336H244L252 386H148Z`, x.dk(p.primary, 0.12), { flat: true, sw: 5 });
    f += line(x, `M186 236L184 286M214 236L216 286`, p.secondary, 4);
    f += paint(x, circ(184, 290, 4) + circ(216, 290, 4), p.secondary);
    // left hand in the pocket
    f += arm(x, "l", [[130, 254], [140, 324], [166, 352]], p.primary, { w: 30, hand: false });
    // hood, head, hood rim
    let h = shape(x, `M200 66C272 66 296 128 288 186C284 226 252 240 200 240C148 240 116 226 112 186C104 128 128 66 200 66Z`, p.primary, { sh: [-12, -8] });
    h += head(x, { ears: false, w: 118, cy: 160, h: 122 });
    h += face(x, { cy: 160, eyes: "tired", brows: "angry", mouth: "grin", my: 196, bags: true, look: 2 });
    h += x.sil ? "" : tube(x, `M138 196C128 128 162 98 200 98C238 98 272 128 262 196`, mix(p.primary, "#FFFFFF", 0.15), 14);
    f += grp("cg-head", h, "50% 92%");
    // right hand holds the pole
    f += arm(x, "r", [[270, 254], [302, 306], [320, 272]], p.primary, { w: 30 });
    return { bg, fig: f };
  },

  "prompt-goblin"(x) {
    const p = x.pal;
    const bg = backdrop(x, "stripes", { cy: 230 });
    let f = ground(x, 120);
    f += legs(x, p.skin, p.skin, { w: 22, top: 392, foot: 450, noShoes: true });
    f += shape(x, `M144 470Q146 446 176 444Q190 444 190 470ZM210 470Q210 444 224 444Q254 446 256 470Z`, p.skin, { sh: [-4, -4] });
    // tunic with a ragged hem and a rope belt
    f += shape(x, `M150 296Q150 270 176 268H224Q250 270 250 296L262 404L244 394L228 408L212 394L196 408L180 394L164 408L140 404Z`, p.primary);
    f += flat(x, rr(150, 346, 104, 12, 6), p.secondary, { sw: 5 });
    // right arm on the hip
    f += arm(x, "r", [[246, 290], [282, 330], [254, 350]], p.skin, { w: 22, hr: 12 });
    // head with huge ears
    let h = shape(x, `M138 214Q90 176 30 150Q72 214 140 238Z`, p.skin, { sh: [-6, -6] });
    h += shape(x, `M262 214Q310 176 370 150Q328 214 260 238Z`, p.skin, { sh: [-6, -6] });
    h += paint(x, `M126 214Q96 194 64 178Q92 212 130 228Z`, x.dk(p.skin, 0.25));
    h += paint(x, `M274 214Q304 194 336 178Q308 212 270 228Z`, x.dk(p.skin, 0.25));
    h += shape(x, headPath(200, 206, 150, 124, 0.7), p.skin, { sh: [-14, -8] });
    h += line(x, `M186 146Q182 124 168 116M200 144Q202 120 214 110M214 148Q224 132 240 130`, p.ink, 6, { keep: true });
    h += face(x, { cy: 206, eyes: "angry", brows: "angry", mouth: "fangs", my: 238, gap: 30, nose: false, skin: p.skin, cheeks: p.accent });
    h += x.sil ? "" : flat(x, `M196 210Q204 206 210 212Q214 232 202 236Q194 236 196 226Z`, x.dk(p.skin, 0.1), { sw: 4 });
    f += grp("cg-head", h, "50% 92%");
    // left arm raised with a scrap of paper
    const note = `<g transform="rotate(-12 96 150)">${shape(x, rr(70, 120, 52, 60, 4), "#F3ECD6", { sh: [-5, -4] })}${line(x, "M80 142Q90 136 100 144T112 142", p.ink, 4)}</g>`;
    f += arm(x, "l", [[154, 290], [116, 262], [104, 198]], p.skin, { w: 22, hr: 12, prop: note });
    return { bg, fig: f };
  },

  "suspiciously-normal-human"(x) {
    const p = x.pal;
    const grass = x.sil ? "" : `<path d="M0 500V430Q30 418 50 432Q80 414 110 430Q150 416 180 432Q220 414 250 430Q290 416 320 432Q360 414 400 430V500Z" fill="${p.bg2}"/>`;
    const bg = backdrop(x, "sun", { sy: 230, sr: 150, extra: grass });
    let f = ground(x, 130, 200, 468);
    f += legs(x, p.secondary, "#6B4A33");
    f += shape(x, torsoPath(226, 396, 172, 138), p.primary);
    f += line(x, `M150 384H250`, x.dk(p.primary, 0.2), 6);
    f += neck(x);
    let h = head(x);
    h += shape(x, `M138 140C134 96 162 80 200 80C244 80 268 100 264 140C252 118 232 110 212 112C204 122 186 124 170 118C158 124 146 130 138 140Z`, "#6B4A33", { sh: [-8, -6] });
    h += face(x, { eyes: "almond", brows: "raised", mouth: "smile", look: 3 });
    f += grp("cg-head", h, "50% 92%");
    // waving right hand
    f += arm(x, "r", [[270, 254], [314, 236], [320, 182]], p.primary, { w: 30 });
    // left arm holds a potted plant
    const plant = shape(x, `M196 260Q170 230 182 206Q204 222 200 260Z`, p.accent, { sh: [-5, -4] }) + shape(x, `M204 264Q224 228 252 230Q244 262 206 268Z`, p.accent, { sh: [-5, -4] }) + shape(x, `M196 268Q160 256 148 232Q178 230 198 262Z`, mix(p.accent, "#9BD06B", 0.4), { sh: [-5, -4] }) + shape(x, `M166 268H234L226 330H174Z`, "#C8673D", { sh: [-7, -5] }) + flat(x, rr(160, 262, 80, 16, 4), "#D97A4E", { sw: 5 });
    f += arm(x, "l", [[130, 254], [128, 318], [176, 310]], p.primary, { w: 30, prop: plant });
    return { bg, fig: f };
  },

  "silicon-emperor"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 24 });
    const robe = mix(p.secondary, "#FFFFFF", 0.62);
    let f = grp("cg-fx", glow(x, 200, 250, 210, p.glow, 0.45));
    f += ground(x, 170);
    f += grp("cg-cape", shape(x, `M126 236Q78 340 48 470H352Q322 340 274 236Z`, p.primary, { sh: [-16, -6] }) + paint(x, `M48 470L56 454H344L352 470Z`, p.secondary), "50% 0%");
    f += flat(x, ell(172, 466, 20, 9) + ell(228, 466, 20, 9), x.dk(p.primary, 0.3));
    f += shape(x, `M134 252Q132 232 154 228H246Q268 232 266 252L290 460H110Z`, robe);
    f += flat(x, `M190 230H210L218 460H182Z`, p.secondary, { sw: 5 }) + flat(x, `M110 444H290L292 462H108Z`, p.secondary, { sw: 5 });
    f += paint(x, circ(200, 300, 7) + circ(200, 340, 7) + circ(200, 380, 7), p.accent);
    f += neck(x, p.skin, 206, 232, 32);
    f += shape(x, `M120 248Q118 220 150 218Q200 238 250 218Q282 220 280 248Q250 274 200 264Q150 274 120 248Z`, "#F5F1E8", { sh: [-6, -5] });
    f += paint(x, rr(142, 236, 6, 12, 3) + rr(172, 248, 6, 12, 3) + rr(222, 248, 6, 12, 3) + rr(252, 236, 6, 12, 3), p.ink);
    let h = head(x, { jaw: 0.82 });
    h += shape(x, `M140 146C136 104 160 90 200 90C240 90 264 104 260 146C250 128 234 120 200 120C166 120 150 128 140 146Z`, "#2A1B12", { sh: [-6, -5] });
    h += face(x, { eyes: "half", brows: "smug", mouth: "smirk", my: 188 });
    h += x.sil ? "" : flat(x, `M188 208Q200 236 212 208Q200 214 188 208Z`, "#2A1B12", { sw: 4 });
    // crown of keyboard keys
    let crown = "";
    const keys = [[142, 30], [166, 40], [190, 50], [214, 40], [238, 30]];
    for (const [kx, kh] of keys) {
      crown += shape(x, rr(kx - 2, 100 - kh, 24, kh + 8, 6), mix(p.secondary, "#FFFFFF", 0.2), { sh: [-4, -3] });
      crown += paint(x, rr(kx + 3, 104 - kh, 14, kh - 10, 4), kx === 190 ? p.accent : mix(p.secondary, "#FFFFFF", 0.55));
    }
    crown += shape(x, rr(138, 96, 124, 22, 6), p.secondary, { sh: [-5, -4] });
    crown += paint(x, circ(160, 107, 4.5) + circ(200, 107, 5.5) + circ(240, 107, 4.5), p.accent);
    h += grp("cg-prop", crown);
    f += grp("cg-head", h, "50% 92%");
    // scepter with a glowing chip
    const chip = glow(x, 300, 96, 56, p.glow, 0.8) + line(x, `M276 82H284M276 96H284M276 110H284M316 82H324M316 96H324M316 110H324M286 72V64M300 72V64M314 72V64M286 120V128M300 120V128M314 120V128`, p.secondary, 5) + shape(x, rr(282, 74, 36, 44, 7), "#1E2140", { sh: [-4, -3] }) + paint(x, rr(290, 84, 20, 24, 4), p.accent);
    const scepter = tube(x, `M300 128L300 452`, p.secondary, 10) + grp("cg-fx", chip);
    f += arm(x, "r", [[272, 254], [292, 302], [300, 340]], p.primary, { w: 32, prop: scepter, cuff: "#F5F1E8" });
    // orb
    const orb = shape(x, circ(116, 326, 22), p.secondary, { sh: [-6, -5] }) + paint(x, `M94 326H138V332H94Z`, p.accent) + flat(x, rr(112, 296, 8, 10, 2), p.secondary, { sw: 4 });
    f += arm(x, "l", [[128, 254], [102, 312], [118, 350]], p.primary, { w: 32, prop: orb, cuff: "#F5F1E8" });
    return { bg, fig: f };
  },

  "gpu-landlord"(x) {
    const p = x.pal;
    const bg = backdrop(x, "dots");
    let f = ground(x, 160);
    f += shape(x, `M150 372L132 452L178 428ZM250 372L268 452L222 428Z`, p.primary, { sh: [-5, -4] });
    f += legs(x, "#5E5868", "#1A1220");
    f += flat(x, rr(156, 440, 40, 14, 5) + rr(204, 440, 40, 14, 5), "#EDE3CC", { sw: 4 });
    f += shape(x, torsoPath(226, 396, 184, 150), p.primary);
    f += shape(x, `M170 228H230L236 364L200 384L164 364Z`, p.secondary, { sh: [-6, -5] });
    f += paint(x, circ(200, 292, 4) + circ(200, 318, 4) + circ(200, 344, 4), p.primary);
    f += line(x, `M176 322Q200 342 226 318`, "#E8B931", 3.5);
    f += flat(x, circ(226, 318, 6), "#E8B931", { sw: 3 });
    f += flat(x, `M168 228L190 304L150 262L158 236ZM232 228L210 304L250 262L242 236Z`, x.dk(p.primary, 0.25), { sw: 5 });
    f += flat(x, `M178 230L200 240L222 230L222 252L200 244L178 252Z`, p.accent, { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x, { jaw: 0.84 });
    h += shape(x, `M138 140Q134 200 170 216Q166 188 166 160Z`, "#E9E6E0", { sh: [-4, -3] }) + shape(x, `M262 140Q266 200 230 216Q234 188 234 160Z`, "#E9E6E0", { sh: [-4, -3] });
    h += face(x, { eyes: "half", brows: "raised", mouth: "flat", my: 196, look: -1 });
    h += x.sil ? "" : flat(x, `M200 184Q184 176 168 186Q160 192 156 184Q164 196 180 194Q192 192 200 188Q208 192 220 194Q236 196 244 184Q240 192 232 186Q216 176 200 184Z`, "#E9E6E0", { sw: 3.5 });
    h += x.sil ? "" : `<circle cx="225" cy="156" r="16" fill="#FFFFFF" fill-opacity=".25" stroke="#E8B931" stroke-width="5"/>` + line(x, `M240 162Q252 210 238 246`, "#E8B931", 2.5);
    h += shape(x, `M156 108L150 30Q200 20 250 30L244 108Z`, "#22182C", { sh: [-8, -4] });
    h += flat(x, `M153 86H247L246 104H154Z`, p.accent, { sw: 5 });
    h += shape(x, `M112 112Q200 94 288 112Q296 126 276 126Q200 114 124 126Q104 126 112 112Z`, "#22182C", { sh: [-4, -3] });
    f += grp("cg-head", h, "50% 92%");
    // key ring
    let keys = line(x, circ(80, 226, 17), "#E8B931", 6, { keep: true });
    for (const [kx, ky, rot] of [[64, 250, 20], [82, 256, 0], [100, 250, -20]]) {
      keys += `<g transform="rotate(${rot} ${kx} ${ky - 10})">${flat(x, `M${kx - 3} ${ky - 6}H${kx + 3}V${ky + 22}H${kx + 9}V${ky + 27}H${kx + 3}V${ky + 32}H${kx - 3}Z`, "#E8B931", { sw: 3 })}${flat(x, circ(kx, ky - 8, 7), "#E8B931", { sw: 3 })}</g>`;
    }
    f += arm(x, "l", [[128, 254], [92, 300], [80, 252]], p.primary, { w: 30, prop: keys, cuff: "#F4EEDC" });
    // GPU under the arm
    f += grp("cg-prop", gpu(x, 236, 300, 132, 62, p.accent, -14));
    f += arm(x, "r", [[272, 254], [304, 316], [262, 344]], p.primary, { w: 30, cuff: "#F4EEDC" });
    return { bg, fig: f };
  },

  "context-window-criminal"(x) {
    const p = x.pal;
    const bg = backdrop(x, "spot");
    let f = ground(x, 150);
    // sack bursting with text scraps
    let sack = "";
    for (const [sx, sy, rot] of [[262, 70, -18], [306, 58, 6], [338, 80, 24]]) sack += `<g transform="rotate(${rot} ${sx + 20} ${sy + 26})">${shape(x, rr(sx, sy, 40, 52, 4), "#F7F3E8", { sh: [-4, -3] })}${line(x, `M${sx + 8} ${sy + 14}H${sx + 32}M${sx + 8} ${sy + 24}H${sx + 28}M${sx + 8} ${sy + 34}H${sx + 32}`, "#8C8AA0", 3.5)}</g>`;
    sack += shape(x, `M240 252Q206 160 262 112Q330 86 370 144Q396 214 346 266Q296 300 240 252Z`, p.secondary, { sh: [-14, -8] });
    sack += line(x, `M282 150Q306 170 326 150M300 210Q320 226 344 204`, x.dk(p.secondary, 0.25), 4);
    f += grp("cg-prop", sack);
    f += legs(x, "#221D2C", "#120E18");
    const hstripes = x.sil ? "" : `<rect width="400" height="500" fill="${pattern(x, "stripes", "#25202E", 26, 13, 90)}"/>`;
    f += shape(x, torsoPath(226, 394, 176, 136), p.primary, { inner: hstripes });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, `M138 124C134 76 164 62 200 62C236 62 266 76 262 124Z`, "#25202E", { sh: [-8, -5] });
    h += shape(x, rr(132, 108, 136, 24, 10), "#35303F", { sh: [-4, -3] });
    if (!x.sil) {
      h += flat(x, `M134 152Q138 134 160 136Q200 146 240 136Q262 134 266 152Q262 176 240 176Q220 174 200 164Q180 174 160 176Q138 176 134 152Z`, "#15121B", { sw: 4 });
      h += `<path d="M164 156Q176 146 188 156Q176 164 164 156ZM212 156Q224 146 236 156Q224 164 212 156Z" fill="#FFFFFF"/>`;
      h += grp("cg-eyes", `<circle cx="180" cy="156" r="4" fill="${p.ink}"/><circle cx="228" cy="156" r="4" fill="${p.ink}"/>`);
      h += face(x, { eyes: "none", brows: "angry", mouth: "smirk", my: 194 });
      h += `<path d="${circ(178, 206, 1.6)}${circ(190, 210, 1.6)}${circ(214, 210, 1.6)}${circ(226, 206, 1.6)}" fill="${x.dk(p.skin, 0.4)}"/>`;
    }
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "r", [[272, 254], [302, 226], [270, 206]], "#F4F1E8", { w: 30, over: flat(x, rr(256, 196, 30, 12, 5), "#8A6B3E", { sw: 4 }) });
    const torch = grp("cg-fx", paint(x, `M70 344L-10 470L120 500Z`, p.glow, { op: 0.35 })) + `<g transform="rotate(30 80 334)">${shape(x, rr(66, 312, 26, 46, 6), "#3C3A48", { sh: [-4, -3] })}${flat(x, rr(62, 352, 34, 12, 4), "#C9CCD8", { sw: 4 })}</g>`;
    f += arm(x, "l", [[128, 254], [104, 304], [88, 328]], "#F4F1E8", { w: 30, prop: torch });
    f += grp("cg-fx", `<g transform="rotate(-22 64 160)">${shape(x, rr(46, 140, 34, 42, 4), "#F7F3E8", { sh: [-3, -3] })}${line(x, "M53 152H73M53 162H70M53 172H73", "#8C8AA0", 3)}</g>`);
    return { bg, fig: f };
  },

  "billion-token-bandit"(x) {
    const p = x.pal;
    const mesas = x.sil ? "" : `<path d="M0 360H60L72 330H130L142 360H260L276 318H340L352 360H400V500H0Z" fill="${mix(p.bg, p.ink, 0.35)}"/>`;
    const bg = backdrop(x, "sun", { sy: 250, extra: mesas });
    const sackCol = "#C8A46B";
    let f = ground(x, 160);
    // sack over the left shoulder
    let sackL = glow(x, 92, 150, 70, p.glow, 0.7) + coin(x, 74, 134, 13, p.accent) + coin(x, 98, 124, 13, p.accent) + coin(x, 120, 134, 12, p.accent);
    sackL += shape(x, `M44 236Q24 160 80 134Q134 122 146 178Q156 248 108 264Q64 270 44 236Z`, sackCol, { sh: [-12, -7] });
    sackL += coin(x, 88, 210, 18, p.accent);
    f += grp("cg-prop", sackL);
    f += legs(x, "#3E5277", p.primary);
    f += line(x, `M158 462L144 470M242 462L256 470`, p.accent, 4);
    f += shape(x, torsoPath(226, 432, 188, 200), p.primary);
    f += flat(x, `M176 228H224L228 420H172Z`, "#EADFC8", { sw: 5 });
    f += flat(x, rr(168, 356, 64, 16, 4), "#2A1A10", { sw: 4 }) + flat(x, rr(188, 352, 24, 24, 5), p.accent, { sw: 4 });
    f += flat(x, `M172 228L190 296L150 258L160 234ZM228 228L210 296L250 258L240 234Z`, x.dk(p.primary, 0.25), { sw: 5 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += face(x, { eyes: "angry", brows: "angry", mouth: "none", nose: false });
    h += shape(x, `M136 166Q200 176 264 166Q254 214 200 232Q146 214 136 166Z`, p.secondary, { sh: [-6, -5] });
    h += paint(x, circ(166, 186, 3.5) + circ(190, 200, 3.5) + circ(214, 196, 3.5) + circ(236, 184, 3.5) + circ(200, 218, 3.5), "#FFFFFF");
    h += shape(x, `M146 132C142 86 160 62 178 62Q200 76 222 62C240 62 258 86 254 132Z`, "#8C5A32", { sh: [-8, -5] });
    h += flat(x, `M148 116H252L253 132H147Z`, "#2A1A10", { sw: 5 });
    h += shape(x, `M88 116Q118 138 200 134Q282 138 312 116Q308 146 274 150Q200 160 126 150Q92 146 88 116Z`, "#8C5A32", { sh: [-5, -4] });
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "l", [[128, 254], [104, 222], [116, 186]], p.primary, { w: 32, over: line(x, "M100 176Q116 190 132 178", "#7A5A2E", 5) });
    let sackR = glow(x, 296, 382, 64, p.glow, 0.7) + coin(x, 280, 374, 12, p.accent) + coin(x, 306, 368, 12, p.accent);
    sackR += shape(x, `M262 386Q238 448 296 456Q352 452 342 392Q330 370 296 374Q270 372 262 386Z`, sackCol, { sh: [-10, -6] });
    sackR += coin(x, 300, 420, 16, p.accent) + coin(x, 352, 448, 10, p.accent);
    f += arm(x, "r", [[272, 254], [294, 320], [294, 370]], p.primary, { w: 32, prop: sackR });
    return { bg, fig: f };
  },

  "compute-overlord"(x) {
    const p = x.pal;
    const bg = backdrop(x, "rings");
    let f = ground(x, 170);
    f += grp("cg-cape", shape(x, `M124 236Q86 340 62 470H338Q314 340 276 236Z`, x.dk(p.primary, 0.1), { sh: [-14, -6] }), "50% 0%");
    f += shape(x, `M116 254L90 86Q150 150 200 200Q250 150 310 86L284 254Z`, p.secondary, { sh: [-10, -6] });
    f += paint(x, `M126 244L106 116Q156 168 200 210Q244 168 294 116L274 244Z`, x.dk(p.secondary, 0.45));
    f += legs(x, p.primary, "#0B0612");
    f += shape(x, torsoPath(226, 396, 180, 140), p.primary);
    f += flat(x, `M200 262L222 275V301L200 314L178 301V275Z`, p.accent, { sw: 5 });
    f += paint(x, `M200 276L210 282V294L200 300L190 294V282Z`, "#FFFFFF");
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x, { w: 124, h: 132 });
    h += line(x, `M170 104Q176 120 166 132M214 96V118L230 126`, x.dk(p.skin, 0.3), 4);
    h += face(x, { eyes: "none", brows: "angry", mouth: "frown", ey: 158, my: 190 });
    h += flat(x, rr(140, 146, 120, 26, 13), "#120A1C", { sw: 5 });
    h += x.sil ? "" : grp("cg-eyes", `<rect x="150" y="153" width="100" height="12" rx="6" fill="${p.accent}"/><rect x="156" y="155" width="40" height="4" rx="2" fill="#FFFFFF" opacity=".8"/>`);
    f += grp("cg-head", h, "50% 92%");
    const orb = glow(x, 200, 330, 78, p.glow, 0.9) + flat(x, circ(200, 330, 30), mix(p.accent, "#FFFFFF", 0.55), { sw: 5 }) + line(x, `M186 318Q200 330 190 342M206 316Q220 326 212 344`, p.accent, 4) + line(x, `M160 300L150 286L160 280L148 266M240 300L250 286L240 280L252 266M200 288V270`, p.accent, 4);
    f += grp("cg-fx", orb);
    f += arm(x, "l", [[130, 254], [100, 318], [166, 336]], p.primary, { w: 30 });
    f += arm(x, "r", [[270, 254], [300, 318], [234, 336]], p.primary, { w: 30 });
    return { bg, fig: f };
  },

  "architectural-arsonist"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 14, disc: mix(p.bg2, p.primary, 0.35) });
    let f = ground(x, 150);
    f += legs(x, "#2E4A7A", "#5A3A1E");
    f += shape(x, torsoPath(226, 394, 176, 136), "#3E6FB0");
    f += shape(x, `M128 260Q128 228 158 228H176L200 300L224 228H242Q272 228 272 260L262 394H138Z`, p.primary, { sh: [-9, -6] });
    f += paint(x, `M132 316H268V330H132ZM136 350H266V364H136Z`, "#E4E7EE");
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += face(x, { eyes: "wide", brows: "raised", mouth: "teeth", my: 192, cheeks: "#E86A3A" });
    h += shape(x, `M134 128C132 82 162 62 200 62C238 62 268 82 266 128Z`, p.secondary, { sh: [-9, -5], hl: 5 });
    h += line(x, `M200 64V126`, x.dk(p.secondary, 0.3), 6);
    h += shape(x, `M114 128H286Q294 144 278 146H122Q106 144 114 128Z`, p.secondary, { sh: [-4, -3] });
    f += grp("cg-head", h, "50% 92%");
    // burning blueprint
    const flames = glow(x, 318, 96, 80, p.glow, 0.8) + shape(x, `M276 112Q270 72 296 50Q294 74 310 82Q308 44 334 24Q332 60 350 70Q362 54 360 36Q382 70 372 112Z`, "#FF5A1F", { sh: [-6, -4] }) + paint(x, `M298 112Q294 86 310 72Q312 92 326 96Q328 70 342 58Q344 86 354 96Q362 104 356 112Z`, p.secondary);
    const print = `<g transform="rotate(8 316 140)">${grp("cg-fx", flames)}${shape(x, rr(266, 106, 100, 72, 4), p.accent, { sh: [-6, -4] })}${line(x, "M276 124H356M276 142H356M276 160H356M296 112V172M326 112V172", mix(p.accent, "#FFFFFF", 0.5), 2.5)}${line(x, "M284 120H310V150H340", "#FFFFFF", 3)}</g>`;
    f += arm(x, "r", [[272, 254], [314, 230], [316, 182]], "#3E6FB0", { w: 30, prop: print });
    const match = tube(x, `M120 364L102 298`, "#E9D3A6", 8) + flat(x, ell(100, 292, 9, 11), "#D62828", { sw: 4 }) + grp("cg-fx", paint(x, `M100 282Q88 266 100 248Q104 264 112 268Q114 278 100 282Z`, "#FFB703", { keep: true }));
    f += arm(x, "l", [[128, 254], [98, 316], [116, 352]], "#3E6FB0", { w: 30, prop: match });
    return { bg, fig: f };
  },

  "vibe-coding-warlord"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 16 });
    let f = ground(x, 160);
    // cursor battle axe
    const axe = tube(x, `M318 448L304 96`, "#6B4A2E", 12) + grp("cg-fx", glow(x, 300, 92, 64, p.glow, 0.8)) + shape(x, `M290 40L290 132L310 112L326 144L342 136L326 104L354 104Z`, p.accent, { sh: [-6, -4] }) + paint(x, `M296 56L296 112L304 104Z`, "#FFFFFF", { op: 0.6 });
    f += legs(x, "#5A3A26", "#3A2518");
    f += shape(x, `M146 440Q146 424 176 424Q200 424 200 440ZM200 440Q200 424 224 424Q254 424 254 440Z`, p.secondary, { sh: [-4, -3] });
    f += shape(x, torsoPath(228, 394, 172, 138), "#4A3A3A");
    f += shape(x, `M150 250H250L244 356Q200 378 156 356Z`, p.primary, { sh: [-8, -6] });
    f += line(x, `M168 276Q200 290 232 276M170 312Q200 326 230 312`, x.dk(p.primary, 0.3), 5);
    f += flat(x, rr(150, 366, 100, 18, 5), "#2A1C12", { sw: 5 }) + flat(x, circ(200, 375, 11), p.accent, { sw: 4 });
    f += neck(x, p.skin, 206, 232, 34);
    // fur mantle
    f += shape(x, `M112 268Q104 232 132 222Q160 214 200 226Q240 214 268 222Q296 232 288 268Q276 284 262 270Q250 288 236 272Q222 288 208 272Q200 284 192 272Q178 288 164 272Q150 288 138 270Q124 284 112 268Z`, p.secondary, { sh: [-6, -6] });
    let h = head(x, { jaw: 0.86 });
    h += shape(x, `M152 188Q152 230 176 240Q200 262 224 240Q248 230 248 188Q232 206 200 204Q168 206 152 188Z`, "#2A1A12", { sh: [-5, -4] });
    h += face(x, { eyes: "none", brows: "angry", mouth: "grin", my: 194, nose: false });
    h += flat(x, `M150 146H190Q194 166 180 174Q160 178 152 166ZM210 146H250Q248 166 240 174Q220 178 206 166Z`, "#1A1424", { sw: 4 }) + line(x, "M190 150H210", x.ink, 4) + paint(x, `M158 152H172L160 166Z M216 152H230L218 166Z`, p.accent, { op: 0.8 });
    // horned helmet
    h += shape(x, `M146 112Q100 104 84 52Q120 74 154 84Z`, "#F1E6CC", { sh: [-5, -4] }) + shape(x, `M254 112Q300 104 316 52Q280 74 246 84Z`, "#F1E6CC", { sh: [-5, -4] });
    h += shape(x, `M138 134C134 86 164 66 200 66C236 66 266 86 262 134Z`, p.primary, { sh: [-9, -5], hl: 5 });
    h += flat(x, rr(132, 120, 136, 20, 6), x.dk(p.primary, 0.2), { sw: 5 }) + flat(x, `M194 70H206V122H194Z`, x.dk(p.primary, 0.2), { sw: 4 });
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "r", [[270, 256], [320, 300], [310, 266]], "#4A3A3A", { w: 32, prop: axe });
    f += shape(x, `M250 238Q296 222 302 262L314 248L310 276Q290 290 262 276Z`, p.primary, { sh: [-5, -4] });
    f += arm(x, "l", [[130, 256], [96, 212], [104, 160]], "#4A3A3A", { w: 32, hr: 16 });
    return { bg, fig: f };
  },

  "api-bankruptcy-speedrunner"(x) {
    const p = x.pal;
    const bg = backdrop(x, "speed", { cy: 220 });
    let f = ground(x, 150);
    // the receipt flying behind
    const receipt = shape(x, `M300 300Q330 250 360 270Q384 286 400 240L408 260Q392 306 362 290Q332 272 312 316Z`, "#FFFFFF", { sh: [-4, -4] }) + line(x, `M322 290Q338 272 352 280M364 284Q380 284 392 262`, "#9AA0AC", 3);
    let body = legs(x, "#2B2D42", p.secondary, { stance: "run", w: 32 });
    body += line(x, `M92 428H128M204 462H248`, p.accent, 5);
    body += shape(x, torsoPath(226, 390, 172, 134), p.primary);
    body += flat(x, `M196 226H204V390H196Z`, "#FFFFFF", { sw: 3 });
    body += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, `M138 140C126 112 140 82 170 76L176 56L196 74L214 52L222 76L246 64L246 88Q270 104 262 140C248 120 230 112 200 112C170 112 152 120 138 140Z`, "#3A2414", { sh: [-6, -5] });
    h += flat(x, `M138 126Q200 108 262 126L262 140Q200 122 138 140Z`, "#FFFFFF", { sw: 5 }) + paint(x, `M140 132Q200 116 260 132V134Q200 118 140 136Z`, p.primary);
    h += face(x, { eyes: "angry", brows: "angry", mouth: "teeth", my: 192, look: -3 });
    h += grp("cg-fx", paint(x, `M268 140Q276 154 270 160Q262 160 264 150Z`, "#7FD3FF", { keep: false }));
    body += grp("cg-head", h, "50% 92%");
    body += arm(x, "r", [[270, 254], [300, 300], [304, 322]], p.primary, { w: 30, prop: receipt });
    const watch = flat(x, rr(84, 182, 12, 12, 3), "#C9CED8", { sw: 4 }) + shape(x, circ(90, 214, 24), "#F4F6FA", { sh: [-5, -4] }) + line(x, `M90 214V198M90 214L100 220`, p.ink, 4) + paint(x, circ(90, 214, 3), p.primary);
    body += arm(x, "l", [[130, 254], [100, 270], [92, 238]], p.primary, { w: 30, prop: watch });
    body += line(x, `M118 236L82 270M144 228L136 210`, "#FFFFFF", 4);
    f += `<g transform="rotate(-6 200 420)">${body}</g>`;
    return { bg, fig: f };
  },

  "unpaid-data-center-employee"(x) {
    const p = x.pal;
    const bg = backdrop(x, "grid");
    let f = ground(x, 150);
    f += legs(x, p.primary, "#3A2A1E");
    f += shape(x, torsoPath(226, 392, 172, 134), p.secondary);
    f += shape(x, `M152 268H248L254 392H146Z`, p.primary, { sh: [-8, -6] });
    f += flat(x, `M156 226L170 226L172 272H156ZM244 226L230 226L228 272H244Z`, p.primary, { sw: 4 });
    f += paint(x, circ(162, 272, 5) + circ(238, 272, 5), "#E9D9A8");
    f += line(x, `M186 228L194 304M214 228L206 304`, p.accent, 4);
    f += flat(x, rr(182, 300, 36, 44, 5), "#FFFFFF", { sw: 4 }) + paint(x, rr(190, 308, 20, 16, 3), "#9DB4CF") + paint(x, rr(188, 330, 24, 4, 2), "#C8CCD4");
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += face(x, { eyes: "tired", brows: "worried", mouth: "smile", bags: true, look: 1 });
    h += grp("cg-fx", paint(x, `M262 128Q272 144 266 150Q256 150 258 140Z`, "#7FD3FF"));
    h += shape(x, `M232 80Q290 72 296 98Q270 100 244 102Z`, p.accent, { sh: [-4, -3] });
    h += shape(x, `M138 132C136 88 164 72 200 72C236 72 264 88 262 132Z`, p.accent, { sh: [-8, -5], hl: 4 });
    h += flat(x, `M184 132Q184 116 200 116Q216 116 216 132Z`, p.skin, { sw: 4 }) + paint(x, rr(182, 122, 36, 6, 3), x.dk(p.accent, 0.3));
    f += grp("cg-head", h, "50% 92%");
    const server = shape(x, rr(108, 318, 184, 40, 6), "#3B4150", { sh: [-6, -4] }) + line(x, "M124 330H180M124 338H180M124 346H180", "#596173", 3) + paint(x, circ(246, 338, 4) + circ(260, 338, 4) + circ(274, 338, 4), p.glow) + paint(x, circ(232, 338, 4), p.accent);
    f += grp("cg-prop", server);
    f += arm(x, "l", [[130, 254], [116, 314], [138, 340]], p.secondary, { w: 28, skin: p.skin });
    f += arm(x, "r", [[270, 254], [284, 314], [262, 340]], p.secondary, { w: 28, skin: p.skin });
    return { bg, fig: f };
  },

  "human-ddos"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 12, disc: mix(p.bg2, p.primary, 0.3) });
    const phone = (px, py, rot) => `<g transform="rotate(${rot} ${px} ${py})">${shape(x, rr(px - 14, py - 24, 28, 48, 6), "#1E1E28", { sh: [-3, -3] })}${paint(x, rr(px - 9, py - 18, 18, 34, 3), p.accent)}${line(x, `M${px - 5} ${py - 10}H${px + 5}M${px - 5} ${py - 2}H${px + 3}`, "#FFFFFF", 2.5)}</g>`;
    let f = grp("cg-fx", glow(x, 200, 240, 190, p.glow, 0.35));
    f += ground(x, 150);
    f += arm(x, "l", [[140, 300], [96, 334], [74, 300]], p.primary, { w: 26, hr: 12, prop: phone(70, 282, -20) });
    f += arm(x, "r", [[260, 300], [304, 334], [326, 300]], p.primary, { w: 26, hr: 12, prop: phone(330, 282, 20) });
    f += legs(x, "#26222E", "#F2F2F2");
    f += shape(x, torsoPath(226, 392, 174, 136), p.primary);
    f += line(x, `M150 300H250`, x.dk(p.primary, 0.3), 5) + line(x, `M200 228V392`, x.dk(p.primary, 0.3), 4);
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, `M136 142C128 100 150 76 176 80Q186 62 204 74Q222 60 236 78Q270 84 264 142C254 120 236 114 200 116C166 114 146 120 136 142Z`, "#2B1B14", { sh: [-6, -5] });
    h += face(x, { eyes: "wide", brows: "raised", mouth: "teeth", my: 190, look: 2 });
    h += line(x, `M128 152Q128 92 200 88Q272 92 272 152`, "#2A2A36", 9, { keep: true }) + flat(x, rr(118, 136, 22, 40, 9) + rr(260, 136, 22, 40, 9), "#2A2A36", { sw: 5 }) + line(x, `M272 170Q270 206 230 210`, "#2A2A36", 5) + flat(x, circ(226, 210, 6), p.accent, { sw: 3 });
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "l", [[130, 254], [92, 224], [86, 172]], p.primary, { w: 28, prop: phone(84, 150, -12) });
    f += arm(x, "r", [[270, 254], [308, 224], [314, 172]], p.primary, { w: 28, prop: phone(316, 150, 12) });
    f += grp("cg-fx", flat(x, rr(30, 64, 46, 26, 8), "#FFFFFF", { sw: 4 }) + paint(x, circ(44, 77, 4) + circ(56, 77, 4) + circ(68, 77, 4), p.primary) + flat(x, rr(320, 70, 46, 26, 8), "#FFFFFF", { sw: 4 }) + paint(x, circ(334, 83, 4) + circ(346, 83, 4) + circ(358, 83, 4), p.primary));
    return { bg, fig: f };
  },

  "industrial-prompt-engineer"(x) {
    const p = x.pal;
    let gear = "";
    for (let i = 0; i < 12; i++) gear += `<rect x="184" y="4" width="32" height="40" rx="5" fill="${x.sil ? mix(p.bg2, "#FFFFFF", 0.1) : p.bg2}" transform="rotate(${i * 30} 200 210)"/>`;
    const bg = backdrop(x, "stripes", { cy: 210, extra: `<g opacity=".7">${gear}<circle cx="200" cy="210" r="178" fill="none" stroke="${x.sil ? mix(p.bg2, "#FFFFFF", 0.1) : p.bg2}" stroke-width="30"/></g>` });
    let f = ground(x, 150);
    f += legs(x, "#3A4650", "#2A1E14");
    f += shape(x, torsoPath(226, 392, 174, 134), p.secondary);
    f += shape(x, `M146 262Q146 246 162 246H238Q254 246 254 262L262 420H138Z`, p.primary, { sh: [-9, -6] });
    f += line(x, `M162 246L150 226M238 246L250 226`, x.dk(p.primary, 0.3), 6) + flat(x, rr(170, 280, 60, 34, 6), x.dk(p.primary, 0.12), { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += face(x, { eyes: "half", brows: "flat", mouth: "flat", my: 194 });
    h += grp("cg-fx", paint(x, `M262 126Q272 142 266 148Q256 148 258 138Z`, "#7FD3FF"));
    h += line(x, `M126 150Q126 84 200 82Q274 84 274 150`, x.dk(p.secondary, 0.2), 10, { keep: true });
    h += shape(x, rr(114, 132, 28, 50, 12), p.accent, { sh: [-4, -3] }) + shape(x, rr(258, 132, 28, 50, 12), p.accent, { sh: [-4, -3] });
    // welding mask flipped up
    h += shape(x, `M142 98Q140 52 200 48Q260 52 258 98L250 112H150Z`, "#4A5560", { sh: [-8, -5], hl: 4 });
    h += flat(x, rr(170, 64, 60, 22, 6), "#1F4D3A", { sw: 4 }) + paint(x, rr(176, 68, 18, 6, 3), "#6FCF97", { op: 0.8 });
    f += grp("cg-head", h, "50% 92%");
    const pen = tube(x, `M306 120L262 400`, "#1D2A44", 30) + flat(x, rr(290, 170, 34, 12, 4), p.accent, { sw: 4, attr: ` transform="rotate(9 307 176)"` }) + flat(x, `M250 398L276 402L258 452Z`, p.accent, { sw: 5 }) + line(x, `M262 410L259 436`, p.ink, 3) + line(x, `M318 128L326 180`, "#C9CED8", 5) + grp("cg-fx", paint(x, ell(252, 462, 30, 8), "#1D2A44", { op: 0.7 }));
    f += grp("cg-prop", pen);
    f += arm(x, "l", [[130, 254], [170, 322], [272, 330]], p.secondary, { w: 30, hr: 17, skin: "#5A3A22" });
    f += arm(x, "r", [[270, 254], [318, 296], [296, 246]], p.secondary, { w: 30, hr: 17, skin: "#5A3A22" });
    return { bg, fig: f };
  },

  "context-window-dictator"(x) {
    const p = x.pal;
    const win = x.sil ? `<rect x="64" y="40" width="272" height="230" rx="14" fill="${mix(p.bg2, "#FFFFFF", 0.22)}"/>` : `<rect x="64" y="40" width="272" height="230" rx="14" fill="${mix(p.bg2, p.glow, 0.25)}" stroke="${p.ink}" stroke-width="7"/><path d="M64 80H336" stroke="${p.ink}" stroke-width="7"/><rect x="64" y="40" width="272" height="40" rx="14" fill="${p.accent}" opacity=".9"/><path d="${circ(88, 60, 7)}${circ(110, 60, 7)}${circ(132, 60, 7)}" fill="${p.bg}"/>`;
    const bg = backdrop(x, "burst", { n: 20, extra: win, r: 1 });
    let f = ground(x, 160);
    f += shape(x, torsoPath(226, 396, 186, 140), p.primary);
    f += paint(x, `M196 228H204V396H196Z`, x.dk(p.primary, 0.3));
    f += paint(x, circ(212, 262, 4.5) + circ(212, 296, 4.5) + circ(212, 330, 4.5), p.secondary);
    for (let i = 0; i < 3; i++) f += flat(x, rr(146, 262 + i * 18, 14, 12, 2), ["#C1121F", "#3A86FF", "#E6B325"][i], { sw: 3 }) + flat(x, rr(164, 262 + i * 18, 14, 12, 2), ["#2A9D8F", "#E6B325", "#C1121F"][i], { sw: 3 });
    f += flat(x, circ(156, 326, 9), p.secondary, { sw: 4 }) + flat(x, circ(176, 330, 9), p.secondary, { sw: 4 });
    // epaulettes
    f += shape(x, `M110 236Q112 220 150 220L156 248Q130 254 110 252Z`, p.secondary, { sh: [-4, -3] }) + line(x, `M114 252V264M124 252V266M134 252V266M144 252V264`, p.secondary, 4, { keep: true });
    f += shape(x, `M290 236Q288 220 250 220L244 248Q270 254 290 252Z`, p.secondary, { sh: [-4, -3] }) + line(x, `M286 252V264M276 252V266M266 252V266M256 252V264`, p.secondary, 4, { keep: true });
    // podium
    f += shape(x, `M122 384H278L266 472H134Z`, p.bg2 === p.primary ? p.accent : mix(p.bg2, p.ink, 0.2), { sh: [-8, -5] });
    f += flat(x, rr(170, 404, 60, 44, 6), p.accent, { sw: 4 }) + paint(x, rr(170, 404, 60, 12, 6), p.secondary);
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x, { jaw: 0.88 });
    h += face(x, { eyes: "half", brows: "thick", mouth: "frown", my: 198, browCol: "#2A1A10" });
    h += x.sil ? "" : flat(x, `M162 186Q180 172 200 182Q220 172 238 186Q240 198 224 194Q212 190 200 194Q188 190 176 194Q160 198 162 186Z`, "#2A1A10", { sw: 4 });
    h += shape(x, `M104 106Q100 76 200 70Q300 76 296 106Q290 122 200 122Q110 122 104 106Z`, p.primary, { sh: [-8, -5], hl: 4 });
    h += flat(x, `M146 114H254L250 134H150Z`, x.dk(p.primary, 0.15), { sw: 5 });
    h += shape(x, `M140 132Q200 120 260 132Q264 150 248 148Q200 140 152 148Q136 150 140 132Z`, "#1A1A1A", { sh: [-3, -3] });
    h += flat(x, rr(184, 90, 32, 24, 4), p.secondary, { sw: 4 }) + paint(x, rr(184, 90, 32, 8, 3), p.secondary === p.accent ? p.bg : p.accent);
    f += grp("cg-head", h, "50% 92%");
    const horn = shape(x, `M304 222L372 186L376 282L304 250Z`, p.accent, { sh: [-5, -4] }) + flat(x, `M298 220H310V252H298Z`, p.secondary, { sw: 4 }) + flat(x, rr(352, 188, 14, 90, 6), "#C1121F", { sw: 4 }) + grp("cg-fx", line(x, `M386 210Q396 234 386 258M396 196Q412 234 396 272`, p.glow, 5));
    f += arm(x, "r", [[274, 256], [304, 294], [306, 252]], p.primary, { w: 32, prop: horn });
    f += arm(x, "l", [[126, 256], [96, 310], [128, 348]], p.primary, { w: 32 });
    return { bg, fig: f };
  },

  "digital-frankenstein"(x) {
    const p = x.pal;
    const bolt = `<path d="M262 10L176 206H226L150 420L300 170H244L310 10Z" fill="${x.sil ? mix(p.bg2, "#FFFFFF", 0.22) : p.secondary}" opacity="${x.sil ? 1 : 0.9}"/>`;
    const bg = backdrop(x, "dots", { extra: bolt });
    let f = ground(x, 150);
    f += legs(x, "#2A2A30", "#1A1A1E", { w: 38 });
    f += shape(x, `M114 262Q114 226 150 226H250Q286 226 286 262L280 392L262 404L250 390L236 404L222 390L208 404L194 390L180 404L166 390L152 404L138 390L120 398Z`, p.primary);
    f += flat(x, rr(222, 300, 40, 34, 4), "#5A4A3A", { sw: 4 }) + line(x, `M222 306H214M222 318H214M222 330H214M262 306H270M262 318H270`, x.ink, 3);
    f += neck(x, p.skin, 206, 236, 38);
    f += shape(x, rr(130, 212, 26, 18, 4), "#B8BEC9", { sh: [-3, -3] }) + paint(x, rr(120, 216, 10, 10, 2), p.secondary) + shape(x, rr(244, 212, 26, 18, 4), "#B8BEC9", { sh: [-3, -3] }) + paint(x, rr(270, 216, 10, 10, 2), p.secondary);
    let h = shape(x, `M136 100H264V178Q264 226 200 230Q136 226 136 178Z`, p.skin, { sh: [-13, -6], hl: 5 });
    h += shape(x, `M130 82H270V112L258 106L246 118L232 106L218 118L204 106L190 118L176 106L162 118L148 106L130 116Z`, "#16161A", { sh: [-4, -3] });
    h += face(x, { eyes: "half", brows: "worried", mouth: "flat", my: 196, cy: 154, skin: p.skin });
    h += line(x, `M156 126H214M164 120V132M176 120V132M188 120V132M200 120V132M226 176Q238 188 236 202M228 186H240M226 196H238`, mix(p.skin, p.ink, 0.5), 3.5);
    f += grp("cg-head", h, "50% 92%");
    const cable = (d, col, px, py, rot) => tube(x, d, col, 9) + `<g transform="rotate(${rot} ${px} ${py})">${shape(x, rr(px - 10, py - 14, 20, 28, 4), col, { sh: [-3, -3] })}${flat(x, rr(px - 6, py - 26, 12, 12, 2), "#C9CED8", { sw: 3 })}</g>`;
    const sparks = (cx, cy) => grp("cg-fx", line(x, `M${cx - 14} ${cy - 10}L${cx - 4} ${cy - 2}M${cx + 2} ${cy - 18}V${cy - 6}M${cx + 16} ${cy - 10}L${cx + 6} ${cy - 2}`, p.glow, 5, { keep: true }));
    f += arm(x, "l", [[124, 254], [82, 236], [70, 186]], p.primary, { w: 32, hr: 16, prop: cable("M70 190Q40 260 60 340Q70 400 40 470", "#E5484D", 70, 160, -8) + sparks(70, 136) });
    f += arm(x, "r", [[276, 254], [318, 236], [330, 186]], p.primary, { w: 32, hr: 16, prop: cable("M330 190Q360 260 340 340Q330 400 360 470", "#3A86FF", 330, 160, 8) + sparks(330, 136) });
    return { bg, fig: f };
  },

  "keyboard-oligarch"(x) {
    const p = x.pal;
    const bg = backdrop(x, "rings", { r: 140 });
    let f = ground(x, 170);
    f += legs(x, "#222634", "#141720");
    f += shape(x, torsoPath(230, 400, 160, 124), "#2A2F42");
    f += line(x, `M168 250Q200 300 232 250`, p.secondary, 5, { keep: false }) + flat(x, rr(188, 292, 24, 22, 5), p.secondary, { sw: 4 }) + paint(x, rr(193, 296, 14, 10, 3), mix(p.secondary, "#FFFFFF", 0.5));
    // fur coat, wide and scalloped
    f += shape(x, `M120 236Q78 300 72 448Q100 462 124 446Q140 462 164 446L176 260Z`, p.primary, { sh: [-9, -6] });
    f += shape(x, `M280 236Q322 300 328 448Q300 462 276 446Q260 462 236 446L224 260Z`, p.primary, { sh: [-9, -6] });
    f += neck(x, p.skin, 206, 232, 32);
    f += shape(x, cloud(200, 236, 84, 16, 0.6, 30), p.primary, { sh: [-6, -5] });
    let h = head(x, { jaw: 0.92, w: 126 });
    h += face(x, { eyes: "none", brows: "smug", mouth: "smirk", my: 194 });
    h += line(x, `M150 154H250`, p.secondary, 4) + flat(x, circ(172, 158, 15), mix(p.accent, "#2A1A10", 0.55), { sw: 4 }) + flat(x, circ(228, 158, 15), mix(p.accent, "#2A1A10", 0.55), { sw: 4 }) + paint(x, `M164 152Q170 146 178 148Q172 152 168 158Z M220 152Q226 146 234 148Q228 152 224 158Z`, "#FFFFFF", { op: 0.7 });
    h += shape(x, `M140 114C140 70 166 58 200 58C234 58 260 70 260 114Z`, "#15151C", { sh: [-8, -5], hl: 4 });
    h += flat(x, `M142 100H258V114H142Z`, "#3A3A48", { sw: 4 });
    h += shape(x, `M116 116Q200 102 284 116Q292 128 274 130Q200 120 126 130Q108 128 116 116Z`, "#15151C", { sh: [-4, -3] });
    f += grp("cg-head", h, "50% 92%");
    // the golden keyboard under the left arm
    let kb = shape(x, rr(52, 300, 148, 52, 8), p.secondary, { sh: [-6, -5], hl: 3 });
    if (!x.sil) {
      const kid = x.id();
      x.defs.push(`<pattern id="${kid}" x="61" y="307" width="16.5" height="13" patternUnits="userSpaceOnUse"><rect x="1" y="1" width="12" height="9" rx="2" fill="${mix(p.secondary, "#FFFFFF", 0.45)}" stroke="${x.dk(p.secondary, 0.4)}" stroke-width="2"/></pattern>`);
      kb += `<rect x="61" y="307" width="132" height="39" fill="url(#${kid})"/>`;
    }
    f += grp("cg-prop", `<g transform="rotate(-14 126 326)">${kb}</g>`);
    f += arm(x, "l", [[126, 256], [104, 316], [150, 334]], p.primary, { w: 36, hr: 15, over: flat(x, circ(156, 330, 5), p.secondary, { sw: 3 }) });
    const cap = grp("cg-fx", glow(x, 314, 172, 46, p.glow, 0.85)) + shape(x, rr(298, 152, 32, 32, 7), p.secondary, { sh: [-4, -3] }) + paint(x, rr(304, 156, 20, 18, 4), mix(p.secondary, "#FFFFFF", 0.55));
    f += arm(x, "r", [[274, 256], [312, 300], [312, 204]], p.primary, { w: 36, hr: 15, prop: cap, over: flat(x, circ(304, 210, 5), p.secondary, { sw: 3 }) + flat(x, circ(318, 212, 5), p.accent, { sw: 3 }) });
    return { bg, fig: f };
  },

  "certified-scope-creep"(x) {
    const p = x.pal;
    const bg = backdrop(x, "halo", { cy: 190, r: 150 });
    const vine = mix(p.secondary, "#7FC97F", 0.5);
    let f = ground(x, 140);
    f += legs(x, "#2C2C3A", "#1C1C26", { w: 24, top: 400 });
    f += shape(x, `M146 214Q146 196 168 196H232Q254 196 254 214L274 452H230L216 420L200 452L184 420L170 452H126Z`, p.primary, { sh: [-10, -6] });
    f += line(x, `M200 200V420`, x.dk(p.primary, 0.3), 5) + paint(x, circ(212, 250, 5) + circ(212, 290, 5) + circ(212, 330, 5), x.dk(p.primary, 0.4));
    // rosette
    f += flat(x, `M168 262L160 296L170 290L176 300L182 264Z`, p.accent, { sw: 4 }) + flat(x, cloud(172, 252, 14, 10, 0.7), p.accent, { sw: 4 }) + paint(x, circ(172, 252, 7), mix(p.accent, "#FFFFFF", 0.5));
    // creeping vines
    f += line(x, `M132 460Q110 400 140 360Q162 330 150 300M268 460Q292 400 262 350Q244 322 258 286`, vine, 6, { keep: true }) + paint(x, ell(128, 392, 10, 6) + ell(150 , 330, 10, 6) + ell(280, 400, 10, 6) + ell(256, 316, 10, 6), vine, { keep: true });
    f += neck(x, p.skin, 168, 200, 26);
    let h = head(x, { cy: 116, w: 108, h: 132, jaw: 0.6 });
    h += shape(x, `M152 74C150 40 182 28 210 40Q236 18 262 36Q238 44 246 70Q226 56 200 58Q172 58 152 74Z`, "#4A3A5A", { sh: [-5, -4] });
    h += face(x, { cy: 116, gap: 22, eyes: "half", brows: "raised", mouth: "smirk", my: 156, look: 2 });
    f += grp("cg-head", h, "50% 92%");
    const scope = `<g transform="rotate(-20 228 124)">${shape(x, `M222 112H330L340 104V146L330 138H222Z`, "#C99A3C", { sh: [-5, -4], hl: 3 })}${flat(x, rr(256, 108, 10, 34, 3), x.dk("#C99A3C", 0.3), { sw: 3 })}${flat(x, rr(296, 106, 10, 38, 3), x.dk("#C99A3C", 0.3), { sw: 3 })}</g>`;
    f += arm(x, "r", [[246, 212], [292, 230], [270, 150]], p.primary, { w: 22, hr: 12, prop: scope });
    const cert = `<g transform="rotate(10 104 310)">${shape(x, rr(74, 276, 64, 50, 4), "#FFF6DE", { sh: [-4, -3] })}${line(x, "M84 290H128M84 302H120", "#B9A784", 3)}${flat(x, circ(122, 316, 7), p.accent, { sw: 3 })}</g>`;
    f += arm(x, "l", [[154, 212], [116, 270], [104, 312]], p.primary, { w: 22, hr: 12, prop: cert });
    return { bg, fig: f };
  },

  "minister-of-artificial-intelligence"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 20 });
    let f = ground(x, 175);
    f += legs(x, p.primary, "#121A28");
    f += shape(x, torsoPath(226, 396, 180, 140), p.primary);
    f += flat(x, `M178 226H222L200 290Z`, "#FFFFFF", { sw: 4 });
    f += flat(x, `M188 228L200 238L212 228L212 246L200 240L188 246Z`, p.accent, { sw: 3 });
    f += flat(x, `M232 230L256 230L170 392L146 392Z`, p.accent, { sw: 5 });
    f += flat(x, `M196 302L203 316L218 318L207 328L210 344L196 336L182 344L185 328L174 318L189 316Z`, "#F2C14E", { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    // powdered wig
    let h = "";
    for (const [cx, cy] of [[136, 206], [264, 206]]) h += shape(x, rr(cx - 20, cy - 54, 40, 88, 18), p.secondary, { sh: [-5, -4] });
    h += head(x, { ears: false });
    for (const y of [124, 150, 176]) h += flat(x, rr(122, y, 36, 24, 12), p.secondary, { sw: 5 }) + flat(x, rr(242, y, 36, 24, 12), p.secondary, { sw: 5 });
    h += shape(x, `M140 124C136 86 166 70 200 70C234 70 264 86 260 124Q232 106 200 108Q168 106 140 124Z`, p.secondary, { sh: [-6, -4], hl: 4 });
    h += line(x, `M166 84Q176 100 168 112M200 78V104M234 84Q224 100 232 112`, mix(p.secondary, p.ink, 0.2), 3.5);
    h += face(x, { eyes: "half", brows: "raised", mouth: "smile", my: 192 });
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "r", [[270, 254], [318, 230], [326, 178]], p.primary, { w: 30, cuff: "#FFFFFF" });
    const papers = `<g transform="rotate(-8 96 330)">${shape(x, rr(66, 306, 56, 46, 3), "#FFFFFF", { sh: [-3, -3] })}${shape(x, rr(72, 296, 56, 46, 3), "#FFFFFF", { sh: [-3, -3] })}${line(x, "M80 310H118M80 320H110M80 330H118", "#9AA5B8", 3)}${flat(x, circ(116, 332, 6), p.accent, { sw: 3 })}</g>`;
    f += arm(x, "l", [[130, 254], [104, 314], [112, 338]], p.primary, { w: 30, prop: papers, cuff: "#FFFFFF" });
    f += grp("cg-prop", bot(x, 70, 430, 0.8, "#E9EEF2", "#1D3557", p.glow === "#FFFFFF" ? "#7FFFD4" : p.glow) + bot(x, 330, 432, 0.8, "#E9EEF2", "#1D3557", "#7FFFD4"));
    return { bg, fig: f };
  },

  "gpu-whisperer"(x) {
    const p = x.pal;
    const bg = backdrop(x, "halo", { r: 156 });
    let f = ground(x, 150);
    f += legs(x, p.secondary, "#F4F1EA");
    f += shape(x, torsoPath(228, 394, 176, 140), p.primary);
    f += line(x, `M150 300Q200 320 250 300M152 340Q200 360 248 340`, x.dk(p.primary, 0.15), 5);
    f += neck(x, p.skin, 206, 232, 30);
    f += line(x, `M150 236Q200 270 250 236`, "#2E3440", 8, { keep: true }) + shape(x, rr(132, 222, 26, 36, 10), "#2E3440", { sh: [-3, -3] }) + shape(x, rr(242, 222, 26, 36, 10), "#2E3440", { sh: [-3, -3] });
    let h = shape(x, cloud(200, 136, 92, 16, 0.6, 82), "#24150E", { sh: [-8, -6] });
    h += head(x, { cy: 158, h: 122 });
    h += shape(x, `M144 134Q150 100 200 98Q250 100 256 134Q232 118 200 120Q168 118 144 134Z`, "#24150E", { sh: [-4, -3] });
    h += flat(x, rr(132, 118, 136, 14, 7), p.accent, { sw: 4 });
    h += face(x, { cy: 158, eyes: "calm", brows: "flat", mouth: "smile", my: 194 });
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "l", [[130, 256], [114, 330], [150, 370]], p.primary, { w: 30 });
    f += arm(x, "r", [[270, 256], [286, 330], [250, 370]], p.primary, { w: 30 });
    f += grp("cg-prop", grp("cg-fx", glow(x, 204, 330, 100, p.glow, 0.5)) + gpu(x, 140, 296, 128, 62, p.secondary, -4));
    f += grp("cg-fx", flat(x, `M300 140Q300 128 312 128Q322 128 322 140Q322 128 332 128Q344 128 344 140Q344 156 322 170Q300 156 300 140Z`, p.accent, { sw: 4 }) + line(x, `M96 160Q86 172 96 184M80 150Q64 172 80 194`, p.glow, 4));
    return { bg, fig: f };
  },

  "hallucination-hunter"(x) {
    const p = x.pal;
    const bg = backdrop(x, "rings", { r: 130 });
    const ghost = (gx, gy, s) => flat(x, `M${gx - 18 * s} ${gy + 16 * s}V${gy}Q${gx - 18 * s} ${gy - 20 * s} ${gx} ${gy - 20 * s}Q${gx + 18 * s} ${gy - 20 * s} ${gx + 18 * s} ${gy}V${gy + 16 * s}L${gx + 9 * s} ${gy + 10 * s}L${gx} ${gy + 16 * s}L${gx - 9 * s} ${gy + 10 * s}Z`, p.accent, { sw: 4 }) + (x.sil ? "" : `<circle cx="${gx}" cy="${gy - 3 * s}" r="${7 * s}" fill="#FFFFFF"/><circle cx="${gx + 2 * s}" cy="${gy - 3 * s}" r="${3.5 * s}" fill="${p.ink}"/>`);
    let f = ground(x, 150);
    f += legs(x, p.skin, "#4A3524", { w: 28, top: 400 });
    f += flat(x, rr(160, 412, 36, 22, 5) + rr(204, 412, 36, 22, 5), "#F4F1EA", { sw: 4 });
    f += shape(x, `M148 360H252L258 410H210L200 396L190 410H142Z`, p.primary, { sh: [-6, -4] });
    f += shape(x, torsoPath(226, 372, 174, 134), p.primary);
    f += flat(x, rr(150, 268, 34, 30, 4) + rr(216, 268, 34, 30, 4), x.dk(p.primary, 0.12), { sw: 4 }) + flat(x, rr(144, 350, 112, 16, 4), "#5A3A24", { sw: 4 });
    f += flat(x, `M178 226L200 256L222 226Z`, x.dk(p.primary, 0.2), { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += face(x, { eyes: "almond", brows: "angry", mouth: "smirk", my: 194, look: 3 });
    h += shape(x, `M136 126C134 76 164 58 200 58C236 58 266 76 264 126Z`, mix(p.primary, "#FFFFFF", 0.2), { sh: [-8, -5], hl: 4 });
    h += flat(x, `M138 108H262V122H138Z`, p.secondary, { sw: 5 });
    h += shape(x, `M106 128Q200 106 294 128Q302 144 282 144Q200 128 118 144Q98 144 106 128Z`, mix(p.primary, "#FFFFFF", 0.2), { sh: [-4, -3] });
    f += grp("cg-head", h, "50% 92%");
    const net = tube(x, `M300 330L330 96`, "#8C5A32", 9) + grp("cg-fx", glow(x, 336, 62, 60, p.glow, 0.8) + ghost(336, 66, 0.9)) + (x.sil ? flat(x, ell(336, 62, 44, 38), "#000") : `<ellipse cx="336" cy="62" rx="44" ry="38" fill="#FFFFFF" fill-opacity=".28" stroke="${p.ink}" stroke-width="6"/><path d="M300 50L372 74M296 66L366 96M306 32L376 56M318 26L340 98M346 24L360 96" stroke="#FFFFFF" stroke-width="2" opacity=".7"/>`);
    f += arm(x, "r", [[272, 254], [312, 300], [306, 270]], p.primary, { w: 30, prop: net });
    const jar = shape(x, rr(90, 336, 46, 56, 10), mix(p.bg2, "#FFFFFF", 0.65), { sh: [-4, -3] }) + flat(x, rr(88, 328, 50, 12, 4), p.secondary, { sw: 4 }) + grp("cg-fx", ghost(113, 368, 0.6));
    f += arm(x, "l", [[128, 254], [108, 312], [120, 340]], p.primary, { w: 30, prop: jar });
    return { bg, fig: f };
  },

  "lord-of-infinite-revisions"(x) {
    const p = x.pal;
    const bg = backdrop(x, "dots");
    let f = ground(x, 160);
    // the endless scroll, unrolling to the floor
    let scroll = shape(x, `M92 330Q70 400 96 440Q120 470 70 476H230Q260 470 246 452Q222 446 214 466Q170 470 150 440Q124 400 132 334Z`, p.secondary, { sh: [-6, -4] });
    scroll += line(x, `M104 356H124M100 376H128M106 396H132M112 416H140M124 436H150`, "#9A8F70", 3) + line(x, `M100 366L130 362M104 406L136 402M118 446L156 442`, "#C1121F", 3);
    f += grp("cg-prop", scroll);
    f += legs(x, "#2A2418", "#1A140C", { w: 24, top: 404 });
    f += shape(x, cloud(176, 396, 30, 8, 0.7, 22) + cloud(224, 396, 30, 8, 0.7, 22), p.primary, { sh: [-6, -4] });
    f += shape(x, torsoPath(232, 384, 156, 120), p.primary);
    f += line(x, `M200 236V380`, p.accent, 5) + paint(x, circ(212, 270, 4.5) + circ(212, 300, 4.5) + circ(212, 330, 4.5) + circ(212, 360, 4.5), p.accent);
    f += shape(x, cloud(130, 248, 26, 8, 0.7) + cloud(270, 248, 26, 8, 0.7), p.primary, { sh: [-5, -4] });
    f += neck(x, p.skin, 206, 232, 28);
    f += shape(x, cloud(200, 230, 76, 20, 0.55, 24), p.secondary, { sh: [-5, -4] });
    f += line(x, `M150 222L156 238M172 214L174 242M200 210V246M228 214L226 242M250 222L244 238`, x.dk(p.secondary, 0.25), 3);
    let h = head(x, { cy: 148, jaw: 0.72 });
    h += face(x, { cy: 148, eyes: "half", brows: "raised", mouth: "flat", my: 184 });
    h += x.sil ? "" : flat(x, `M176 180Q188 172 200 178Q212 172 224 180Q234 176 238 168Q236 186 222 186Q210 184 200 182Q190 184 178 186Q164 186 162 168Q166 176 176 180Z`, "#6B4A2A", { sw: 3.5 }) + flat(x, `M190 196Q200 222 210 196Z`, "#6B4A2A", { sw: 3.5 });
    h += shape(x, `M128 106Q132 80 200 78Q268 80 272 106Q260 118 200 116Q140 118 128 106Z`, p.primary, { sh: [-6, -4] });
    h += grp("cg-fx", shape(x, `M244 96Q280 40 330 34Q306 58 296 92Q276 82 256 104Z`, "#FFFFFF", { sh: [-4, -3] }), "0% 100%");
    f += grp("cg-head", h, "50% 92%");
    const quill = shape(x, `M296 240Q290 150 344 86Q338 160 304 244Z`, "#FFFFFF", { sh: [-5, -4] }) + line(x, `M300 244L320 116`, "#C9C3B0", 3) + flat(x, `M296 238L306 240L300 268Z`, "#1A140C", { sw: 3 });
    f += arm(x, "r", [[268, 254], [312, 292], [302, 250]], p.primary, { w: 28, prop: quill, cuff: p.secondary });
    f += arm(x, "l", [[132, 254], [104, 300], [112, 332]], p.primary, { w: 28, cuff: p.secondary });
    return { bg, fig: f };
  },

  "last-documentation-reader"(x) {
    const p = x.pal;
    const bg = backdrop(x, "halo", { r: 150 });
    let f = ground(x, 150);
    f += legs(x, "#5A4636", "#7A2E2E");
    f += shape(x, torsoPath(226, 396, 172, 140), p.primary);
    f += flat(x, `M178 226H222L200 270Z`, "#F4EEDC", { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x, { jaw: 0.78 });
    h += shape(x, `M136 160Q130 118 150 106Q144 130 150 160ZM264 160Q270 118 250 106Q256 130 250 160Z`, "#ECEAE4", { sh: [-3, -3] });
    h += shape(x, `M150 176Q150 270 200 296Q250 270 250 176Q232 196 200 196Q168 196 150 176Z`, "#ECEAE4", { sh: [-8, -6] });
    h += face(x, { eyes: "half", brows: "raised", mouth: "o", my: 186, look: -2, browCol: "#B9B4AA" });
    h += x.sil ? "" : `<path d="M160 162Q170 176 186 164M214 164Q230 176 240 162" fill="none" stroke="${p.ink}" stroke-width="4"/><path d="M160 162H186M214 162H240M186 164Q200 156 214 164" fill="none" stroke="${p.ink}" stroke-width="4"/>`;
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "l", [[130, 256], [94, 300], [74, 338]], p.primary, { w: 30, hand: false });
    f += arm(x, "r", [[270, 256], [306, 300], [326, 338]], p.primary, { w: 30, hand: false });
    // the giant manual
    let book = shape(x, `M70 300L200 314L330 300L334 400L200 412L66 400Z`, p.accent, { sh: [-6, -4] });
    book += shape(x, `M82 292Q140 282 200 302V398Q140 380 80 390Z`, "#FFF8E6", { sh: [-4, -3] }) + shape(x, `M318 292Q260 282 200 302V398Q260 380 320 390Z`, "#FFF8E6", { sh: [-4, -3] });
    book += line(x, `M96 312Q140 304 186 318M96 330Q140 322 186 336M96 348Q140 340 186 354M96 366Q140 358 186 372M214 318Q260 304 304 312M214 336Q260 322 304 330M214 354Q260 340 304 348M214 372Q260 358 304 366`, "#B5AC94", 3);
    book += flat(x, `M250 396H262V436L256 428L250 436Z`, "#C1121F", { sw: 3 });
    f += grp("cg-prop", book);
    f += flat(x, circ(72, 346, 14), p.skin) + flat(x, circ(328, 346, 14), p.skin);
    return { bg, fig: f };
  },

  "professional-goalpost-mover"(x) {
    const p = x.pal;
    const bg = backdrop(x, "pitch");
    let f = ground(x, 160);
    // the goal, carried on the shoulder
    const goal = (x.sil ? "" : `<path d="M70 214L60 440M110 220L104 446M150 226L146 452M250 238L254 458M290 244L296 462M330 250L338 464M66 290L384 320M62 370L388 396" stroke="#FFFFFF" stroke-width="2.5" opacity=".55"/>`) + tube(x, `M58 448L66 206`, "#F8F9FA", 12) + tube(x, `M392 470L384 256`, "#F8F9FA", 12);
    f += grp("cg-prop", goal);
    f += legs(x, p.primary, "#F2F2F2");
    f += shape(x, torsoPath(226, 394, 174, 136), p.primary);
    f += line(x, `M138 260V390M262 260V390`, p.secondary, 5);
    f += line(x, `M178 230Q200 290 222 230`, p.accent, 4) + flat(x, rr(190, 284, 22, 14, 5), "#C9CED8", { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += face(x, { eyes: "half", brows: "smug", mouth: "smirk", my: 194 });
    h += grp("cg-fx", paint(x, `M262 140Q272 156 266 162Q256 162 258 152Z`, "#7FD3FF"));
    h += shape(x, `M138 128C136 86 164 70 200 70C236 70 264 86 262 128Z`, p.accent, { sh: [-8, -5], hl: 4 });
    h += shape(x, `M150 120Q200 112 262 122Q258 140 230 140Q190 140 150 132Z`, x.dk(p.accent, 0.1), { sh: [-3, -3] });
    f += grp("cg-head", h, "50% 92%");
    f += tube(x, `M66 206L384 256`, "#F8F9FA", 12);
    f += arm(x, "r", [[270, 254], [304, 284], [300, 238]], p.primary, { w: 30 });
    const board = `<g transform="rotate(-10 104 330)">${shape(x, rr(74, 296, 60, 76, 5), "#C89B62", { sh: [-4, -3] })}${flat(x, rr(80, 304, 48, 62, 3), "#FFFFFF", { sw: 3 })}${line(x, "M88 316L98 326M98 316L88 326M112 346Q120 330 112 320", p.primary, 3)}${line(x, circ(114, 350, 5), p.secondary === "#F8F9FA" ? "#C1121F" : p.accent, 3)}</g>`;
    f += arm(x, "l", [[130, 254], [104, 312], [118, 342]], p.primary, { w: 30, prop: board });
    return { bg, fig: f };
  },

  "subscription-maximalist"(x) {
    const p = x.pal;
    const bg = backdrop(x, "dots");
    const bag = (bx, by, col, rot) => `<g transform="rotate(${rot} ${bx} ${by})">${line(x, `M${bx - 12} ${by}Q${bx - 12} ${by - 22} ${bx} ${by - 22}Q${bx + 12} ${by - 22} ${bx + 12} ${by}`, x.ink, 5, { keep: true })}${shape(x, `M${bx - 26} ${by}H${bx + 26}L${bx + 30} ${by + 54}H${bx - 30}Z`, col, { sh: [-5, -4] })}</g>`;
    let f = ground(x, 160);
    f += shape(x, `M228 120Q268 120 278 170Q286 230 262 270Q256 220 236 180Z`, p.secondary, { sh: [-6, -4] });
    f += legs(x, "#26214A", "#FFFFFF");
    f += shape(x, torsoPath(226, 392, 168, 130), p.primary);
    f += flat(x, `M178 226H222L200 262Z`, "#FFFFFF", { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, `M138 150C130 98 160 76 200 76C240 76 270 98 262 150C250 120 232 108 214 106C196 118 166 124 146 128Z`, p.secondary, { sh: [-7, -5] });
    h += face(x, { eyes: "closed", brows: "raised", mouth: "grin", my: 190, cheeks: "#FF6B9A" });
    h += flat(x, `M146 96Q172 86 192 96Q194 110 172 112Q148 112 146 96ZM208 96Q228 86 254 96Q252 112 228 112Q206 110 208 96Z`, "#1D0730", { sw: 4 }) + line(x, `M192 98H208`, x.ink, 4) + paint(x, `M156 98L170 98L158 108Z M218 98L232 98L220 108Z`, p.accent, { op: 0.8 });
    f += grp("cg-head", h, "50% 92%");
    const bags = bag(92, 330, p.accent, -6) + bag(128, 344, "#FFD23F", 4) + bag(64, 362, "#FF5D8F", -10);
    f += arm(x, "l", [[130, 256], [102, 300], [132, 312]], p.primary, { w: 30, prop: bags });
    let cards = "";
    const cc = [p.accent, "#FFD23F", "#FF5D8F", "#2BD9A4", p.secondary];
    cc.forEach((col, i) => {
      cards += `<g transform="rotate(${-40 + i * 18} 310 236)">${shape(x, rr(292, 166, 36, 56, 5), col, { sh: [-3, -3] })}${paint(x, rr(298, 176, 10, 8, 2), "#F2D16B")}</g>`;
    });
    f += arm(x, "r", [[270, 256], [312, 288], [310, 238]], p.primary, { w: 30, prop: cards });
    return { bg, fig: f };
  },

  "emperor-of-unfinished-projects"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 14, cy: 190 });
    const box = (bx, by, w, h, rot = 0) => `<g transform="rotate(${rot} ${bx + w / 2} ${by + h / 2})">${shape(x, rr(bx, by, w, h, 3), p.secondary, { sh: [-7, -5] })}${paint(x, rr(bx + w / 2 - 8, by, 16, h, 1), mix(p.secondary, "#FFFFFF", 0.35), { op: 0.8 })}${line(x, `M${bx + 8} ${by + 10}L${bx + 22} ${by + 10}`, x.dk(p.secondary, 0.4), 3)}</g>`;
    let f = ground(x, 175);
    // throne of cardboard boxes
    f += box(106, 196, 92, 90, -6) + box(202, 190, 96, 96, 5) + box(150, 128, 100, 74, -2);
    f += box(78, 352, 120, 116) + box(202, 348, 122, 120, 2) + box(60, 290, 70, 66, -8) + box(272, 286, 72, 66, 6);
    f += flat(x, rr(222, 380, 34, 30, 2), "#FFE066", { sw: 3, attr: ` transform="rotate(8 239 395)"` });
    f += legs(x, "#2A2E45", "#2A1A20", { top: 392, foot: 450 });
    f += grp("cg-cape", shape(x, `M126 248Q100 330 96 396H304Q300 330 274 248Z`, p.primary, { sh: [-10, -6] }), "50% 0%");
    f += shape(x, torsoPath(232, 394, 162, 148), mix(p.primary, "#FFFFFF", 0.15));
    f += flat(x, `M120 252Q120 228 152 226Q200 240 248 226Q280 228 280 252Q250 272 200 266Q150 272 120 252Z`, "#F4EFE6", { sw: 5 });
    f += neck(x, p.skin, 206, 234, 30);
    let h = head(x, { cy: 156 });
    h += face(x, { cy: 156, eyes: "half", brows: "flat", mouth: "flat", my: 192 });
    // a crown that was never finished
    const crown = `<g transform="rotate(-10 200 100)">${shape(x, `M146 118L144 76L168 96L184 66L200 94L216 66L232 96H256V118Z`, "#F2C14E", { sh: [-5, -4], hl: 3 })}${x.sil ? "" : `<path d="M232 96L246 70L256 96" fill="none" stroke="${p.ink}" stroke-width="4" stroke-dasharray="6 6"/>`}${paint(x, circ(184, 106, 4) + circ(206, 106, 4), p.accent)}</g>`;
    h += grp("cg-prop", crown);
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "l", [[134, 256], [126, 310], [168, 214]], mix(p.primary, "#FFFFFF", 0.15), { w: 28 });
    const scepter = tube(x, `M300 350L352 300`, "#C99A3C", 8) + (x.sil ? "" : `<path d="M342 294L362 314M352 284L372 304" stroke="${p.ink}" stroke-width="3" stroke-dasharray="4 5"/>`) + flat(x, circ(354, 296, 10), "#F2C14E", { sw: 4 });
    f += arm(x, "r", [[266, 256], [300, 310], [300, 350]], mix(p.primary, "#FFFFFF", 0.15), { w: 28, prop: scepter });
    f += grp("cg-fx", flat(x, rr(40, 120, 30, 30, 2), "#FFE066", { sw: 3, attr: ` transform="rotate(-14 55 135)"` }) + flat(x, rr(330, 140, 30, 30, 2), "#9EE6B8", { sw: 3, attr: ` transform="rotate(12 345 155)"` }));
    return { bg, fig: f };
  },

  "polite-hostage-negotiator"(x) {
    const p = x.pal;
    const bg = backdrop(x, "rings", { r: 136 });
    let f = ground(x, 150);
    f += legs(x, "#2B3245", "#14161E");
    f += shape(x, torsoPath(226, 394, 172, 136), "#F4F1EA");
    f += shape(x, `M134 258Q134 230 162 230H176L200 270L224 230H238Q266 230 266 258L262 394H138Z`, p.primary, { sh: [-9, -6] });
    f += flat(x, rr(146, 300, 40, 34, 5) + rr(214, 300, 40, 34, 5) + rr(146, 344, 40, 30, 5) + rr(214, 344, 40, 30, 5), x.dk(p.primary, 0.15), { sw: 4 });
    f += flat(x, `M180 236L200 246L220 236V258L200 250L180 258Z`, p.accent, { sw: 4 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, `M138 142C132 96 160 78 200 78C240 78 268 96 262 142C254 120 236 108 200 110C178 116 156 124 138 142Z`, "#2A2522", { sh: [-6, -5] }) + paint(x, `M138 142Q138 128 144 120V150Z M262 142Q262 128 256 120V150Z`, "#B8B2A8");
    h += face(x, { eyes: "calm", brows: "worried", mouth: "smile", my: 192, cheeks: "#E07A5F" });
    f += grp("cg-head", h, "50% 92%");
    const flag = tube(x, `M312 400L320 60`, "#C9A46A", 8) + grp("cg-fx", shape(x, `M320 66Q350 52 372 70Q394 86 396 72V138Q376 152 352 136Q336 124 318 134Z`, p.secondary, { sh: [-6, -4] }), "0% 50%");
    f += arm(x, "r", [[270, 254], [312, 300], [314, 250]], "#F4F1EA", { w: 30, prop: flag });
    const tea = grp("cg-fx", line(x, `M118 268Q110 256 118 244Q126 232 118 220M134 268Q126 256 134 244`, "#FFFFFF", 4, { op: 0.8 })) + flat(x, ell(126, 312, 34, 9), "#FFFFFF", { sw: 4 }) + shape(x, `M102 278H150Q150 308 126 308Q102 308 102 278Z`, "#FFFFFF", { sh: [-4, -3] }) + line(x, `M150 284Q164 286 158 298Q154 302 148 300`, x.ink, 4, { keep: true }) + paint(x, `M108 284H144`, p.accent);
    f += arm(x, "l", [[130, 254], [110, 318], [126, 318]], "#F4F1EA", { w: 30, prop: tea });
    return { bg, fig: f };
  },

  "terminal-goblin"(x) {
    const p = x.pal;
    const bg = backdrop(x, "grid");
    let f = ground(x, 130);
    f += shape(x, `M138 470Q140 452 164 450Q180 450 180 470ZM220 470Q220 450 236 450Q260 452 262 470Z`, p.skin, { sh: [-4, -3] });
    f += shape(x, `M152 268Q150 244 176 240H224Q250 244 248 268L276 462H124Z`, p.primary, { sh: [-12, -7] });
    f += line(x, `M200 250V456`, x.dk(p.primary, 0.3), 5);
    f += grp("cg-prop", shape(x, rr(276, 418, 26, 46, 6), p.accent, { sh: [-4, -3] }) + paint(x, rr(280, 430, 18, 10, 2), "#FFFFFF", { op: 0.8 }));
    // hood, ears through it, head
    let h = shape(x, `M200 92C262 92 288 150 282 206C278 244 250 258 200 258C150 258 122 244 118 206C112 150 138 92 200 92Z`, p.primary, { sh: [-12, -8] });
    h += shape(x, `M138 150Q96 112 86 60Q126 90 150 120Z`, p.skin, { sh: [-5, -4] }) + shape(x, `M262 150Q304 112 314 60Q274 90 250 120Z`, p.skin, { sh: [-5, -4] });
    h += head(x, { ears: false, cy: 192, w: 120, h: 112, jaw: 0.7 });
    h += x.sil ? "" : tube(x, `M140 222C130 152 162 122 200 122C238 122 270 152 260 222`, mix(p.primary, "#FFFFFF", 0.12), 12);
    h += face(x, { cy: 192, eyes: "none", brows: "angry", mouth: "fangs", my: 222, nose: false });
    h += flat(x, circ(176, 190, 17), "#0E1A10", { sw: 5 }) + flat(x, circ(224, 190, 17), "#0E1A10", { sw: 5 }) + line(x, `M193 190H207`, x.ink, 4);
    h += x.sil ? "" : grp("cg-eyes", `<path d="${circ(176, 190, 11)}${circ(224, 190, 11)}" fill="${p.secondary}" opacity=".9"/><path d="M168 186L176 180M216 186L224 180" stroke="#FFFFFF" stroke-width="3"/>`);
    f += grp("cg-head", h, "50% 92%");
    const laptop = grp("cg-fx", glow(x, 200, 320, 90, p.glow, 0.45)) + shape(x, rr(140, 286, 120, 74, 8), "#20262A", { sh: [-5, -4] }) + paint(x, rr(150, 296, 100, 54, 4), "#08130B") + line(x, `M166 312L178 322L166 332M186 334H206`, p.secondary, 5) + flat(x, `M132 360H268L276 372H124Z`, "#3A4248", { sw: 5 });
    f += arm(x, "l", [[154, 270], [128, 330], [142, 352]], p.primary, { w: 24, hr: 12 });
    f += arm(x, "r", [[246, 270], [272, 330], [258, 352]], p.primary, { w: 24, hr: 12 });
    f += grp("cg-prop", laptop);
    f += flat(x, circ(140, 352, 12), p.skin) + flat(x, circ(260, 352, 12), p.skin);
    return { bg, fig: f };
  },

  "weekend-warlock"(x) {
    const p = x.pal;
    const bg = backdrop(x, "halo", { r: 156 });
    let f = ground(x, 150);
    f += legs(x, p.skin, "#8C5A32", { w: 24, top: 410, foot: 452 });
    f += flat(x, rr(150, 452, 50, 10, 4) + rr(200, 452, 50, 10, 4), "#2BD9A4", { sw: 4 });
    f += shape(x, `M150 384H250L254 418H146Z`, "#3E8CC9", { sh: [-5, -4] });
    const flowers = x.sil ? "" : `<rect width="400" height="500" fill="${pattern(x, "dots", p.accent, 26, 10, 20)}"/>`;
    f += shape(x, torsoPath(226, 392, 168, 130), p.primary, { inner: flowers });
    f += grp("cg-cape", shape(x, `M128 236Q112 330 96 452L150 440L162 260ZM272 236Q288 330 304 452L250 440L238 260Z`, p.secondary, { sh: [-8, -5] }), "50% 0%");
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += face(x, { eyes: "none", brows: "smug", mouth: "smirk", my: 192 });
    h += flat(x, `M146 148H192Q192 170 172 172Q150 172 146 148ZM208 148H254Q250 172 228 172Q208 170 208 148Z`, "#10071C", { sw: 4 }) + line(x, `M192 152H208`, x.ink, 4) + paint(x, `M154 152H168L156 164Z M216 152H230L218 164Z`, p.accent, { op: 0.75 });
    h += flat(x, `M188 210Q200 236 212 210Q200 216 188 210Z`, "#2A1A12", { sw: 4 });
    h += shape(x, `M128 120L196 20Q214 4 236 10Q214 24 220 44L272 120Z`, p.secondary, { sh: [-9, -5], hl: 4 });
    h += flat(x, `M128 112H272L280 130H120Z`, mix(p.secondary, "#FFFFFF", 0.15), { sw: 5 });
    h += flat(x, cloud(200, 80, 12, 8, 0.8), "#FFD23F", { sw: 3 });
    f += grp("cg-head", h, "50% 92%");
    const staff = tube(x, `M314 456L318 120`, "#7A4B2A", 10) + grp("cg-fx", glow(x, 318, 98, 56, p.glow, 0.9) + flat(x, circ(318, 98, 18), mix(p.glow, "#FFFFFF", 0.4), { sw: 5 }));
    f += arm(x, "r", [[270, 254], [304, 300], [314, 270]], p.secondary, { w: 30, prop: staff });
    const drink = line(x, `M110 280L124 244`, "#FF5D8F", 4, { keep: true }) + shape(x, `M90 286H136L128 340H98Z`, "#FFB703", { sh: [-4, -3] }) + paint(x, `M94 290H132V298H94Z`, "#FF5D8F") + flat(x, `M120 252Q134 236 148 252Z`, "#2BD9A4", { sw: 3 });
    f += arm(x, "l", [[130, 254], [102, 310], [114, 326]], p.secondary, { w: 30, prop: drink });
    return { bg, fig: f };
  },

  "interrupter"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 16 });
    let f = ground(x, 150);
    f += shape(x, torsoPath(226, 392, 176, 136), p.primary);
    f += flat(x, `M176 226H224L200 272Z`, "#FFFFFF", { sw: 4 }) + flat(x, `M184 232L200 242L216 232V250L200 244L184 250Z`, p.secondary, { sw: 3 });
    f += flat(x, rr(214, 270, 38, 22, 4), "#FFFFFF", { sw: 4 }) + paint(x, rr(220, 278, 26, 4, 2), p.accent);
    // podium with a giant buzzer
    f += shape(x, `M112 352H288L276 472H124Z`, p.secondary, { sh: [-9, -5] });
    f += flat(x, rr(150, 386, 100, 40, 6), p.accent, { sw: 5 }) + paint(x, `M164 396H236V404H164Z`, mix(p.accent, "#FFFFFF", 0.5));
    f += flat(x, rr(150, 338, 100, 18, 6), "#2A2A36", { sw: 5 });
    f += grp("cg-prop", shape(x, `M162 340Q162 296 200 296Q238 296 238 340Z`, "#E5242B", { sh: [-7, -5], hl: 4 }));
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, `M138 136C128 92 154 64 190 60Q222 40 254 64Q276 84 262 136C252 112 234 102 214 102Q206 116 186 112Q160 108 138 136Z`, "#5A2E1A", { sh: [-6, -5] });
    h += face(x, { eyes: "wide", brows: "raised", mouth: "shout", my: 188 });
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "r", [[270, 254], [262, 306], [222, 298]], p.primary, { w: 30, hr: 16 });
    f += grp("cg-fx", line(x, `M232 270L248 252M214 262V242M250 290L272 284`, "#FFFFFF", 5, { keep: true }));
    f += arm(x, "l", [[130, 254], [96, 220], [100, 166]], p.primary, { w: 30, hr: 15, over: tube(x, `M100 156L100 138`, p.skin, 9) });
    return { bg, fig: f };
  },

  "caps-lock-tyrant"(x) {
    const p = x.pal;
    const bg = backdrop(x, "burst", { n: 12, disc: mix(p.bg2, "#FFFFFF", 0.25) });
    let f = ground(x, 160);
    // the giant Caps Lock key
    f += grp("cg-prop", shape(x, rr(70, 408, 120, 64, 12), "#F4F1EA", { sh: [-7, -5] }) + paint(x, rr(80, 414, 100, 44, 9), "#FFFFFF") + flat(x, `M106 446L120 426L134 446H126V454H114V446Z`, p.primary, { sw: 3 }) + flat(x, circ(166, 428, 6), "#39FF7A", { sw: 3 }));
    f += tube(x, `M216 382L222 446`, p.primary === "#2B0A12" ? "#3A3A48" : p.primary, 34) + shape(x, `M200 470Q200 442 222 442Q252 442 252 470Z`, "#1A1A1A", { sh: [-5, -4] });
    f += tube(x, `M184 382L150 404`, "#3A3A48", 34) + shape(x, `M118 412Q118 386 144 386Q168 386 168 412Z`, "#1A1A1A", { sh: [-5, -4] });
    f += shape(x, torsoPath(234, 392, 150, 124), p.primary);
    f += neck(x, p.skin, 206, 238, 34);
    let h = grp("cg-fx", shape(x, cloud(104, 140, 26, 8, 0.7), "#FFFFFF", { sh: [-4, -3] }) + shape(x, cloud(296, 140, 26, 8, 0.7), "#FFFFFF", { sh: [-4, -3] }) + shape(x, cloud(78, 112, 16, 7, 0.7), "#FFFFFF", { sh: [-3, -3] }) + shape(x, cloud(322, 112, 16, 7, 0.7), "#FFFFFF", { sh: [-3, -3] }));
    h += head(x, { skin: mix(p.skin, "#E5242B", 0.18) });
    h += shape(x, `M136 140L120 96L150 108L148 64L178 90L194 46L210 88L236 56L240 100L272 86L262 140C250 118 232 110 200 112C168 110 150 118 136 140Z`, "#3A1A10", { sh: [-6, -5] });
    h += face(x, { eyes: "angry", brows: "angry", mouth: "shout", my: 184, skin: mix(p.skin, "#E5242B", 0.18), cheeks: "#E5242B" });
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "l", [[140, 256], [96, 230], [92, 170]], p.skin, { w: 32, hr: 17 });
    f += arm(x, "r", [[260, 256], [304, 230], [308, 170]], p.skin, { w: 32, hr: 17 });
    f += grp("cg-fx", shape(x, star(330, 300, 9, 56, 34, -80), "#FFFFFF", { sh: [-4, -3] }) + paint(x, rr(312, 276, 8, 26, 3) + rr(326, 276, 8, 26, 3) + rr(340, 276, 8, 26, 3) + circ(316, 312, 4.5) + circ(330, 312, 4.5) + circ(344, 312, 4.5), p.primary));
    return { bg, fig: f };
  },

  "knight-of-one-tool"(x) {
    const p = x.pal;
    const steel = p.primary;
    const bg = backdrop(x, "burst", { n: 20 });
    const emblem = (cx, cy, k) => flat(x, `M${cx - 10 * k} ${cy - 14 * k}L${cx + 8 * k} ${cy}L${cx - 10 * k} ${cy + 14 * k}`, "none", { sw: 6 * k }) + flat(x, `M${cx + 2 * k} ${cy + 16 * k}H${cx + 16 * k}`, "none", { sw: 6 * k });
    let f = ground(x, 160);
    f += legs(x, steel, x.dk(steel, 0.3), { w: 36 });
    f += shape(x, torsoPath(226, 394, 176, 136), steel);
    f += shape(x, `M156 240H244L238 412L200 428L162 412Z`, p.secondary, { sh: [-8, -6] });
    f += x.sil ? "" : `<g stroke="${p.accent}" stroke-linecap="round" stroke-linejoin="round">${emblem(198, 322, 1.4).replace(/stroke="[^"]*"/g, "")}</g>`;
    f += shape(x, cloud(128, 252, 30, 7, 0.75), steel, { sh: [-6, -5] }) + shape(x, cloud(272, 252, 30, 7, 0.75), steel, { sh: [-6, -5] });
    // great helm with the visor up and a plume
    let h = grp("cg-fx", shape(x, `M200 68Q206 22 246 8Q236 30 252 40Q228 44 222 76Z`, p.secondary, { sh: [-5, -4] }), "0% 100%");
    h += shape(x, `M136 220V122Q136 74 200 72Q264 74 264 122V220Z`, steel, { sh: [-12, -6], hl: 5 });
    h += flat(x, `M156 116H244V200Q200 214 156 200Z`, p.skin, { sw: 5 });
    h += face(x, { cy: 150, eyes: "almond", brows: "thick", mouth: "flat", my: 182, gap: 22 });
    h += shape(x, `M146 100Q200 84 254 100V118H146Z`, x.lt(steel, 0.15), { sh: [-4, -3] }) + line(x, `M160 110H240`, x.dk(steel, 0.4), 4);
    f += grp("cg-head", h, "50% 92%");
    const sword = tube(x, `M308 236L344 40`, "#E8EDF4", 14) + tube(x, `M286 236L332 246`, p.accent, 10) + tube(x, `M306 250L302 274`, "#5A3A26", 10) + flat(x, circ(301, 282, 7), p.accent, { sw: 4 });
    f += arm(x, "r", [[272, 256], [318, 296], [306, 252]], steel, { w: 30, hr: 16, skin: x.dk(steel, 0.15), prop: sword });
    const shield = shape(x, `M60 270H160V330Q160 386 110 408Q60 386 60 330Z`, p.secondary, { sh: [-8, -6] }) + flat(x, `M74 284H146V328Q146 372 110 390Q74 372 74 328Z`, x.dk(p.secondary, 0.15), { sw: 4 }) + (x.sil ? "" : `<g stroke="${p.accent}" stroke-linecap="round" stroke-linejoin="round">${emblem(108, 330, 1.5).replace(/stroke="[^"]*"/g, "")}</g>`);
    f += arm(x, "l", [[128, 256], [104, 316], [124, 330]], steel, { w: 30, hr: 16, skin: x.dk(steel, 0.15), over: grp("cg-prop", shield) });
    return { bg, fig: f };
  },

  "local-model-hermit"(x) {
    const p = x.pal;
    const bg = backdrop(x, "arch");
    let f = grp("cg-fx", glow(x, 108, 330, 120, p.glow, 0.55));
    f += ground(x, 150);
    f += shape(x, `M138 470Q140 452 164 450Q180 450 180 470ZM220 470Q220 450 236 450Q260 452 262 470Z`, p.skin, { sh: [-4, -3] });
    f += shape(x, `M146 250Q144 228 172 226H228Q256 228 254 250L284 462L250 452L232 466L214 452L196 466L178 452L160 466L116 462Z`, p.primary, { sh: [-12, -7] });
    f += flat(x, rr(150, 340, 100, 14, 6), "#6B4A2E", { sw: 4 });
    let h = shape(x, `M200 72C268 72 294 134 286 196C282 236 250 252 200 252C150 252 118 236 114 196C106 134 132 72 200 72Z`, p.primary, { sh: [-12, -8] });
    h += head(x, { ears: false, cy: 166, w: 112, h: 118 });
    h += paint(x, `M144 140Q150 108 200 106Q250 108 256 140Q232 124 200 126Q168 124 144 140Z`, x.dk(p.skin, 0.35), { op: 0.6 });
    h += face(x, { cy: 166, eyes: "half", brows: "thick", mouth: "none", browCol: "#E5E1D6", look: -2 });
    h += shape(x, `M150 186Q156 196 176 194Q200 204 224 194Q244 196 250 186Q262 250 236 318Q220 352 200 380Q180 352 164 318Q138 250 150 186Z`, "#E5E1D6", { sh: [-8, -6] });
    h += line(x, `M186 214Q182 270 196 330M212 214Q220 266 206 330`, "#B9B4A8", 3.5);
    h += x.sil ? "" : tube(x, `M140 204C130 140 162 110 200 110C238 110 270 140 260 204`, mix(p.primary, "#FFFFFF", 0.12), 12);
    f += grp("cg-head", h, "50% 92%");
    const staff = tube(x, `M310 462L318 160Q318 130 300 118Q292 104 306 96`, "#6B4A2E", 11);
    f += arm(x, "r", [[262, 262], [300, 306], [316, 276]], p.primary, { w: 28, prop: staff });
    const lantern = glow(x, 106, 348, 54, p.glow, 0.85) + line(x, `M106 306V318`, x.ink, 4, { keep: true }) + shape(x, rr(82, 318, 48, 62, 8), mix(p.glow, "#FFFFFF", 0.45), { sh: [-5, -4] }) + flat(x, rr(78, 312, 56, 10, 4), "#3A3A44", { sw: 4 }) + flat(x, rr(78, 378, 56, 10, 4), "#3A3A44", { sw: 4 }) + flat(x, rr(92, 334, 28, 30, 4), "#2A2A34", { sw: 3 }) + paint(x, circ(100, 344, 2.5) + circ(108, 344, 2.5) + circ(116, 344, 2.5), "#7FFFB2") + line(x, `M98 354H114`, "#5A5A66", 2.5);
    f += arm(x, "l", [[138, 262], [104, 300], [106, 306]], p.primary, { w: 28, prop: grp("cg-fx", lantern) });
    return { bg, fig: f };
  },

  "chat-window-philosopher"(x) {
    const p = x.pal;
    const bg = backdrop(x, "halo", { r: 150 });
    let f = ground(x, 150);
    f += legs(x, p.skin, "#8C5A32", { w: 26, top: 404, foot: 450 });
    f += line(x, `M160 444L186 432M218 432L244 444`, "#8C5A32", 5);
    f += shape(x, `M146 244Q142 228 166 226H234Q258 228 254 244L270 430L234 418L200 432L166 418L130 430Z`, p.primary, { sh: [-10, -6] });
    f += flat(x, `M234 228L262 236L166 418L140 410Z`, x.dk(p.primary, 0.08), { sw: 5 });
    f += line(x, `M178 300Q196 340 190 400M222 290Q240 340 236 404`, x.dk(p.primary, 0.2), 4);
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, cloud(200, 110, 66, 14, 0.62, 40), "#3A2618", { sh: [-6, -5] });
    h += shape(x, `M150 176Q150 236 200 244Q250 236 250 176Q238 200 200 200Q162 200 150 176Z`, "#3A2618", { sh: [-5, -4] });
    h += face(x, { eyes: "half", brows: "raised", mouth: "flat", my: 188, look: 3 });
    for (let i = 0; i < 6; i++) h += flat(x, ell(142 + i * 23, 98 - Math.sin((i / 5) * Math.PI) * 14, 11, 6), p.secondary, { sw: 3.5, attr: ` transform="rotate(${-30 + i * 12} ${142 + i * 23} ${98 - Math.sin((i / 5) * Math.PI) * 14})"` });
    f += grp("cg-head", h, "50% 92%");
    // chin on fist, the other arm across the body
    f += arm(x, "r", [[262, 256], [278, 320], [218, 318]], p.skin, { w: 28 });
    f += arm(x, "l", [[138, 256], [128, 320], [176, 232]], p.skin, { w: 28, hr: 15 });
    // speech bubble with a typing indicator
    f += grp("cg-fx", shape(x, `M262 40H362Q378 40 378 56V98Q378 114 362 114H310L292 132L294 114H262Q246 114 246 98V56Q246 40 262 40Z`, "#FFFFFF", { sh: [-5, -4] }) + paint(x, circ(286, 77, 7) + circ(312, 77, 7) + circ(338, 77, 7), p.accent));
    return { bg, fig: f };
  },

  "infinite-loop-prisoner"(x) {
    const p = x.pal;
    const bg = backdrop(x, "none", { r: 1 });
    let wheel = `<circle cx="200" cy="270" r="186" fill="none" stroke="${x.sil ? mix(p.bg2, "#FFFFFF", 0.22) : p.ink}" stroke-width="36"/>`;
    if (!x.sil) wheel += `<circle cx="200" cy="270" r="186" fill="none" stroke="${p.accent}" stroke-width="22"/><circle cx="200" cy="270" r="186" fill="none" stroke="${x.dk(p.accent, 0.4)}" stroke-width="6" stroke-dasharray="6 26"/>`;
    for (let i = 0; i < 8; i++) wheel += `<path d="M200 270L${r1(200 + 170 * Math.cos((i * Math.PI) / 4))} ${r1(270 + 170 * Math.sin((i * Math.PI) / 4))}" stroke="${x.sil ? mix(p.bg2, "#FFFFFF", 0.22) : p.bg2}" stroke-width="8"/>`;
    wheel += `<circle cx="200" cy="270" r="20" fill="${x.sil ? mix(p.bg2, "#FFFFFF", 0.22) : p.accent}" stroke="${x.sil ? "none" : p.ink}" stroke-width="6"/>`;
    let f = grp("cg-fx", wheel);
    f += ground(x, 120, 200, 466);
    // ball and chain with a loop arrow
    f += line(x, `M232 452Q262 470 286 456`, "#8A8F99", 6, { keep: true });
    f += grp("cg-prop", shape(x, circ(312, 446, 26), "#3A3F4A", { sh: [-6, -5], hl: 3 }) + line(x, `M300 438A13 13 0 1 1 304 456`, p.accent, 4) + paint(x, `M296 430L300 442L310 436Z`, p.accent));
    let body = legs(x, p.primary, "#2A2A2A", { stance: "run", w: 32 });
    body += shape(x, torsoPath(226, 390, 170, 132), p.primary);
    body += flat(x, rr(216, 262, 40, 26, 3), "#FFFFFF", { sw: 4 }) + line(x, `M222 272H250M222 280H242`, p.secondary, 3);
    body += neck(x, p.skin, 206, 232, 30);
    let h = head(x);
    h += shape(x, `M140 130C138 92 164 78 200 78C236 78 262 92 260 130C246 112 226 106 200 106C174 106 154 112 140 130Z`, "#3A2A1E", { sh: [-5, -4] });
    h += face(x, { eyes: "tired", brows: "worried", mouth: "grin", my: 190, bags: true });
    h += grp("cg-fx", paint(x, `M264 132Q274 148 268 154Q258 154 260 144Z M134 150Q142 162 138 168Q130 168 130 160Z`, "#7FD3FF"));
    body += grp("cg-head", h, "50% 92%");
    const wrench = `<g transform="rotate(20 96 176)">${tube(x, `M96 230L96 160`, "#AEB6C2", 12)}${shape(x, `M80 160Q76 132 96 128Q116 132 112 160L104 152V140H88V152Z`, "#AEB6C2", { sh: [-4, -3] })}</g>`;
    body += arm(x, "l", [[130, 254], [96, 260], [92, 222]], p.primary, { w: 30, prop: wrench });
    body += arm(x, "r", [[270, 254], [300, 300], [290, 330]], p.primary, { w: 30 });
    f += `<g transform="rotate(-5 200 420)">${body}</g>`;
    return { bg, fig: f };
  },

  "streak-monk"(x) {
    const p = x.pal;
    const bg = backdrop(x, "halo", { r: 160, cy: 214 });
    let f = ground(x, 96, 200, 476);
    // prayer-bead halo: one bead per day kept
    let beads = "";
    for (let i = 0; i < 18; i++) {
      const a = (i / 18) * Math.PI * 2;
      beads += flat(x, circ(200 + 118 * Math.cos(a), 168 + 118 * Math.sin(a), i % 6 === 0 ? 11 : 8), i % 6 === 0 ? p.secondary : p.glow, { sw: 4 });
    }
    f += grp("cg-fx", beads);
    // seated, levitating
    f += shape(x, `M96 410Q96 372 150 366H250Q304 372 304 410Q304 436 260 438H140Q96 436 96 410Z`, p.primary, { sh: [-10, -6] });
    f += shape(x, ell(146, 420, 22, 12) + ell(254, 420, 22, 12), p.skin, { sh: [-4, -3] });
    f += shape(x, torsoPath(226, 386, 160, 150), p.primary);
    f += flat(x, `M232 228L262 240L170 386L140 380Z`, p.secondary, { sw: 5 });
    f += neck(x, p.skin, 206, 232, 30);
    let h = head(x, { jaw: 0.76 });
    h += paint(x, ell(176, 104, 16, 8), "#FFFFFF", { op: 0.35 });
    h += face(x, { eyes: "calm", brows: "flat", mouth: "smile", my: 190 });
    h += paint(x, circ(200, 120, 4), p.secondary);
    f += grp("cg-head", h, "50% 92%");
    f += arm(x, "l", [[132, 256], [112, 330], [186, 300]], p.primary, { w: 30 });
    f += arm(x, "r", [[268, 256], [288, 330], [214, 300]], p.primary, { w: 30 });
    f += line(x, `M200 262V292`, x.ink, 5);
    return { bg, fig: f };
  },

  "marathon-lich"(x) {
    const p = x.pal;
    const bg = backdrop(x, "rings", { r: 130 });
    const bone = p.skin;
    let f = ground(x, 150);
    f += shape(x, `M146 250Q144 228 172 226H228Q256 228 254 250L286 462L262 448L250 466L232 450L214 468L196 450L178 468L162 450L148 466L136 448L114 462Z`, p.primary, { sh: [-12, -7] });
    f += line(x, `M200 236V440`, x.dk(p.primary, 0.3), 5) + line(x, `M164 300Q200 316 236 300`, x.dk(p.primary, 0.3), 4);
    let h = shape(x, `M200 70C266 70 292 132 284 194C280 234 250 250 200 250C150 250 120 234 116 194C108 132 134 70 200 70Z`, p.primary, { sh: [-12, -8] });
    h += shape(x, `M146 156C146 116 170 102 200 102C230 102 254 116 254 156C254 186 240 196 236 210H164C160 196 146 186 146 156Z`, bone, { sh: [-9, -6], hl: 4 });
    h += flat(x, `M168 208H232V232Q200 242 168 232Z`, bone, { sw: 5 }) + line(x, `M180 210V234M192 210V238M204 210V238M216 210V236`, x.ink, 3);
    h += flat(x, `M162 148Q176 134 192 150Q190 168 174 168Q160 164 162 148ZM208 150Q224 134 238 148Q240 164 226 168Q210 168 208 150Z`, "#0A0E10", { sw: 4 });
    h += x.sil ? "" : grp("cg-eyes", `<circle cx="178" cy="154" r="6" fill="${p.glow}"/><circle cx="222" cy="154" r="6" fill="${p.glow}"/>`) + `<path d="M200 172L194 188H206Z" fill="#0A0E10"/>`;
    h += line(x, `M124 150Q124 84 200 82Q276 84 276 150`, "#20262A", 9, { keep: true }) + flat(x, rr(110, 136, 26, 44, 10) + rr(264, 136, 26, 44, 10), "#20262A", { sw: 5 }) + line(x, `M124 176Q130 212 168 220`, "#20262A", 5) + flat(x, circ(170, 220, 6), p.glow, { sw: 3 });
    f += grp("cg-head", h, "50% 92%");
    const flame = grp("cg-fx", glow(x, 316, 196, 56, p.glow, 0.85) + shape(x, `M316 222Q290 210 300 180Q306 194 314 192Q306 166 326 150Q324 174 336 182Q344 200 330 218Z`, p.glow, { sh: [-4, -3] }));
    f += arm(x, "r", [[262, 262], [306, 290], [314, 240]], p.primary, { w: 28, hr: 12, skin: bone, prop: flame });
    const glass = shape(x, rr(56, 286, 84, 12, 4), "#6B4A2E", { sh: [-3, -3] }) + shape(x, rr(56, 404, 84, 12, 4), "#6B4A2E", { sh: [-3, -3] }) + shape(x, `M68 298H128Q128 336 102 351Q128 366 128 404H68Q68 366 94 351Q68 336 68 298Z`, mix(p.secondary, "#FFFFFF", 0.55), { sh: [-5, -4] }) + paint(x, `M80 320H116Q112 338 98 344Z M74 400Q86 374 98 368Q110 374 122 400Z`, "#E9C46A") + line(x, `M98 344V396`, "#E9C46A", 2.5) + tube(x, `M62 296V408M134 296V408`, "#6B4A2E", 6);
    f += arm(x, "l", [[138, 262], [104, 314], [118, 352]], p.primary, { w: 28, hr: 12, skin: bone, prop: grp("cg-prop", glass) });
    return { bg, fig: f };
  },

  "final-boss-of-saas"(x) {
    const p = x.pal;
    const hp = x.sil ? "" : `<rect x="40" y="22" width="320" height="22" rx="6" fill="${p.ink}" stroke="${p.secondary}" stroke-width="3"/><rect x="45" y="27" width="${310 * 0.94}" height="12" rx="3" fill="${p.secondary}"/><rect x="45" y="27" width="${310 * 0.94}" height="4" rx="2" fill="${p.accent}"/>`;
    const bg = backdrop(x, "rings", { r: 130, extra: hp });
    let f = grp("cg-fx", glow(x, 200, 260, 200, p.glow, 0.3));
    f += ground(x, 180);
    f += grp("cg-cape", shape(x, `M120 236Q70 340 40 470H360Q330 340 280 236Z`, p.secondary, { sh: [-16, -6] }), "50% 0%");
    f += legs(x, p.primary, "#0B0B12", { stance: "wide", w: 38 });
    f += shape(x, torsoPath(226, 396, 180, 140), p.primary);
    f += flat(x, `M200 262L224 290L200 330L176 290Z`, p.secondary, { sw: 5 }) + paint(x, `M200 276L212 290L200 312L188 290Z`, p.glow);
    f += line(x, `M150 350H250M156 372H244`, x.dk(p.primary, 0.4), 5);
    // spiked pauldrons
    f += shape(x, `M88 270Q80 222 130 216Q168 214 172 250Q150 270 120 272L100 300L104 268Z`, x.lt(p.primary, 0.1), { sh: [-6, -5] }) + shape(x, `M106 222L84 178L126 212Z M136 214L130 170L156 214Z`, "#DDD6CC", { sh: [-3, -3] });
    f += shape(x, `M312 270Q320 222 270 216Q232 214 228 250Q250 270 280 272L300 300L296 268Z`, x.lt(p.primary, 0.1), { sh: [-6, -5] }) + shape(x, `M294 222L316 178L274 212Z M264 214L270 170L244 214Z`, "#DDD6CC", { sh: [-3, -3] });
    f += neck(x, p.skin, 206, 232, 34);
    let h = shape(x, `M150 120Q100 104 80 40Q108 58 134 64Q118 40 124 20Q144 70 166 96Z`, "#E8E0D2", { sh: [-5, -4] }) + shape(x, `M250 120Q300 104 320 40Q292 58 266 64Q282 40 276 20Q256 70 234 96Z`, "#E8E0D2", { sh: [-5, -4] });
    h += head(x, { jaw: 0.9 });
    h += face(x, { eyes: "glow", brows: "angry", mouth: "fangs", my: 190, glowCol: p.glow, nose: false });
    h += shape(x, `M138 132C134 86 164 66 200 66C236 66 266 86 262 132L240 124L230 140L200 128L170 140L160 124Z`, p.primary, { sh: [-8, -5], hl: 4 });
    h += flat(x, `M190 70L200 96L210 70`, p.secondary, { sw: 4 });
    f += grp("cg-head", h, "50% 92%");
    const chart = tube(x, `M316 452L330 112`, "#2B2D42", 12) + grp("cg-fx", glow(x, 330, 90, 66, p.glow, 0.7)) + shape(x, `M276 150L304 118L322 136L352 86L340 80L372 66L368 100L358 92L324 150L304 132L288 160Z`, p.secondary, { sh: [-5, -4] });
    f += arm(x, "r", [[272, 256], [312, 300], [322, 270]], p.primary, { w: 34, hr: 16, prop: chart });
    f += arm(x, "l", [[128, 256], [92, 318], [112, 350]], p.primary, { w: 34, hr: 16 });
    return { bg, fig: f };
  },
};

const FALLBACK = "suspiciously-normal-human";

function prefixFor(id, kind, mode, uid) {
  return `g${hashStr(`${id}|${kind}|${mode}|${uid ?? ""}`).toString(36).slice(0, 5)}`;
}

function draw(id, kind, mode, uid) {
  const c = CHARACTER_BY_ID[id] ?? CHARACTER_BY_ID[FALLBACK];
  const fn = ART[c.id] ?? ART[FALLBACK];
  const x = makeCtx(c.palette, mode === "silhouette" ? "silhouette" : "full", prefixFor(c.id, kind, mode, uid));
  const { bg, fig } = fn(x);
  return { c, x, bg, fig };
}

/**
 * A character portrait, viewBox 0 0 400 500.
 * @param {string} id character id
 * @param {{ size?: number, mode?: "full"|"silhouette", uid?: string }} [opts]
 */
export function characterSvg(id, { size = 400, mode = "full", uid } = {}) {
  const { c, x, bg, fig } = draw(id, "full", mode, uid);
  const defs = x.defs.length ? `<defs>${x.defs.join("")}</defs>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 500" width="${size}" height="${Math.round(size * 1.25)}" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${c.name}">${defs}${bg}${grp("cg-body", fig, "50% 100%")}</svg>`;
}

/**
 * A round avatar: head and shoulders over the character's background colour, viewBox 0 0 200 200.
 * @param {string} id character id
 * @param {{ size?: number, mode?: "full"|"silhouette", uid?: string }} [opts]
 */
export function characterBadge(id, { size = 200, mode = "full", uid } = {}) {
  const { c, x, fig } = draw(id, "badge", mode, uid);
  const p = c.palette;
  const clip = x.id();
  const bg = x.sil ? mix(p.bg, "#000000", 0.55) : p.bg;
  const b2 = x.sil ? mix(p.bg2, "#FFFFFF", 0.12) : p.bg2;
  const defs = `<defs>${x.defs.join("")}<clipPath id="${clip}"><circle cx="100" cy="100" r="96"/></clipPath></defs>`;
  const s = BADGE[c.id] ?? { s: 0.74, y: 158 };
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="${size}" height="${size}" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${c.name}">${defs}<g clip-path="url(#${clip})"><circle cx="100" cy="100" r="96" fill="${bg}"/><circle cx="100" cy="112" r="74" fill="${b2}"/><g transform="translate(100 104) scale(${s.s}) translate(-200 -${s.y})">${grp("cg-body", fig, "50% 100%")}</g></g><circle cx="100" cy="100" r="96" fill="none" stroke="${x.sil ? SIL : p.ink}" stroke-width="6"/></svg>`;
}

/** Per-character badge framing where the default (head centred) needs help: scale and the y the badge centres on. */
const BADGE = {
  "prompt-goblin": { s: 0.6, y: 200 },
};

/** Ids that have hand-drawn art (all of CHARACTERS when the cast is complete). */
export const ART_IDS = Object.keys(ART);
