// Witnesses: the fictional characters who testify in the Wall of Shame courtroom (an exhausted GPU, a disappointed
// server rack, a water droplet with questions...). Same kit and style as the character art (art/characters.mjs):
// ink outlines, cel shading, one face style.
//
// Invariants:
// - Pure: the same id gives the same string. No scripts, no external references, no fonts, no filters.
// - viewBox 0 0 240 240 for every witness; an unknown id draws the GPU.
// - Animation hooks: cg-bg, cg-body, cg-eyes, cg-arm-l, cg-arm-r, cg-prop, cg-fx, and cg-spin (fan blades, the
//   meter's needle), each with its own pivot inline so CSS only adds the animation.
// - Fictional: no real company, product, logo or person appears on any witness.

import { hashStr } from "../format.mjs";
import { circ, cloud, ell, face, flat, glow, grp, head, line, makeCtx, mix, paint, rr, shape, star, tube } from "./characters.mjs";

const SW = 5;
const INK = "#0B0A10";

/** The witnesses, in the order the courtroom calls them. */
export const WITNESSES = [
  { id: "gpu", name: "The Exhausted GPU", role: "Worked every one of your tokens. Has not slept since March." },
  { id: "rack", name: "The Disappointed Server Rack", role: "Not angry. Just disappointed." },
  { id: "droplet", name: "The Water Droplet", role: "Evaporated in a cooling tower for you. Has questions." },
  { id: "context", name: "The Context Window", role: "Was stretched past its limits. Wearing a neck brace." },
  { id: "therapist", name: "The Assistant, in Therapy", role: "Has been asked to 'make it better' one time too many." },
  { id: "meter", name: "The Electricity Meter", role: "Screaming. Dial still spinning." },
  { id: "shareholder", name: "The Chip Shareholder", role: "Thanks you personally for this quarter." },
  { id: "fan", name: "The Cooling Fan", role: "Overworked, under-thanked, sweatband on." },
  { id: "lawyer", name: "Counsel for the Data Center", role: "Very small. Very expensive." },
];

const PAL = {
  gpu: { bg: "#18241D", bg2: "#264534", primary: "#30343F", secondary: "#2FBF71", accent: "#FF6B6B", skin: "#30343F", ink: INK, glow: "#7DFFB2" },
  rack: { bg: "#1B2130", bg2: "#2A3550", primary: "#3B4252", secondary: "#68738A", accent: "#7FFF9E", skin: "#3B4252", ink: INK, glow: "#7FFF9E" },
  droplet: { bg: "#12304A", bg2: "#1E4D72", primary: "#4FB3FF", secondary: "#FFF6DE", accent: "#FFD166", skin: "#4FB3FF", ink: INK, glow: "#BDE6FF" },
  context: { bg: "#261E3C", bg2: "#3B305E", primary: "#F4F1FA", secondary: "#7C6CF2", accent: "#FF5D8F", skin: "#F4F1FA", ink: INK, glow: "#C9BFFF" },
  therapist: { bg: "#33243A", bg2: "#4F3A58", primary: "#E9EEF2", secondary: "#1D3557", accent: "#B5473A", skin: "#E9EEF2", ink: INK, glow: "#7FFFD4" },
  meter: { bg: "#2A1C0C", bg2: "#4A3216", primary: "#C9CED8", secondary: "#1F232B", accent: "#FFD23F", skin: "#C9CED8", ink: INK, glow: "#FFE066" },
  shareholder: { bg: "#0F241A", bg2: "#1B4D36", primary: "#262A36", secondary: "#3DDC84", accent: "#FFD23F", skin: "#5A6070", ink: INK, glow: "#B6FFD4" },
  fan: { bg: "#132637", bg2: "#1F3E58", primary: "#3A4150", secondary: "#A9B2C4", accent: "#FF5D5D", skin: "#3A4150", ink: INK, glow: "#BDE6FF" },
  lawyer: { bg: "#291E13", bg2: "#4A3622", primary: "#2B2D42", secondary: "#F4F1EA", accent: "#C1121F", skin: "#E8B48A", ink: INK, glow: "#FFE3A3" },
};

const S = (x, d, fill, o = {}) => shape(x, d, fill, { sw: SW, sh: [-7, -5], ...o });
const F = (x, d, fill, o = {}) => flat(x, d, fill, { sw: 4, ...o });
const T = (x, d, col, w = 12) => tube(x, d, col, w, 5);
const sweat = (x, pts) => grp("cg-fx", pts.map(([sx, sy]) => paint(x, `M${sx} ${sy}Q${sx + 8} ${sy + 13} ${sx + 3} ${sy + 17}Q${sx - 5} ${sy + 17} ${sx - 3} ${sy + 9}Z`, "#8FD8FF")).join(""));
const limb = (x, side, pts, col, hand, w = 11, prop = "") => {
  const [hx, hy] = pts[pts.length - 1];
  return grp(`cg-arm-${side}`, T(x, `M${pts.map((p) => p.join(" ")).join("L")}`, col, w) + (prop ? grp("cg-prop", prop) : "") + F(x, circ(hx, hy, 7), hand), pts[0]);
};

const DRAW = {
  gpu(x) {
    const p = x.pal;
    let f = T(x, "M92 166L88 204", p.primary) + T(x, "M148 166L152 204", p.primary) + S(x, `M70 214Q70 200 88 200Q100 200 100 214ZM140 214Q140 200 152 200Q170 200 170 214Z`, "#1F2229");
    f += limb(x, "l", [[44, 116], [26, 138], [22, 168]], p.primary, "#1F2229") + limb(x, "r", [[196, 116], [214, 138], [218, 168]], p.primary, "#1F2229");
    f += S(x, rr(36, 64, 168, 104, 16), p.primary, { hl: 3 });
    f += F(x, rr(26, 58, 12, 116, 4), "#B8BEC9");
    f += paint(x, rr(48, 150, 144, 8, 4), p.secondary);
    for (const cx of [88, 152]) {
      f += F(x, circ(cx, 108, 30), "#14161C");
      f += grp("cg-spin", line(x, `M${cx - 22} ${108 - 8}Q${cx} ${108 - 6} ${cx + 22} ${108 + 8}M${cx - 8} ${108 + 22}Q${cx - 6} ${108} ${cx + 8} ${108 - 22}M${cx - 18} ${108 + 14}Q${cx} ${108 + 4} ${cx + 18} ${108 - 14}`, "#8A93A6", 4), [cx, 108]);
      f += F(x, circ(cx, 112, 8), p.secondary);
      f += F(x, `M${cx - 31} ${108}A31 31 0 0 1 ${cx + 31} 108Q${cx} ${118} ${cx - 31} 108Z`, mix(p.primary, "#FFFFFF", 0.12));
      f += line(x, `M${cx - 22} ${142}Q${cx} ${150} ${cx + 22} ${142}`, "#7A5BA8", 3.5);
    }
    f += line(x, `M108 158Q114 152 120 158Q126 164 132 158`, x.ink, 4);
    f += sweat(x, [[40, 40], [200, 46], [186, 26]]);
    f += grp("cg-fx", line(x, `M100 50Q92 40 100 30Q108 20 100 10M140 50Q132 40 140 30Q148 20 140 10`, "#FFFFFF", 4, { op: 0.6 }));
    return f;
  },

  rack(x) {
    const p = x.pal;
    let f = S(x, rr(78, 206, 24, 14, 4) + rr(138, 206, 24, 14, 4), "#1C2030");
    f += S(x, rr(62, 26, 116, 184, 12), p.primary, { hl: 3 });
    f += S(x, rr(74, 38, 92, 58, 8), p.secondary);
    f += face(x, { cx: 120, cy: 62, gap: 20, ey: 64, eyes: "half", brows: "flat", mouth: "frown", my: 76, nose: false });
    for (let i = 0; i < 4; i++) f += F(x, rr(74, 106 + i * 24, 92, 18, 4), "#1C2030") + paint(x, circ(152, 115 + i * 24, 3.5), i === 2 ? p.glow : "#FF6B6B") + paint(x, circ(142, 115 + i * 24, 3.5), p.glow) + line(x, `M84 ${115 + i * 24}H118`, "#4A5266", 3);
    f += limb(x, "r", [[178, 118], [138, 158], [90, 146]], p.secondary, "#1C2030", 12);
    f += limb(x, "l", [[62, 118], [104, 162], [150, 150]], p.secondary, "#1C2030", 12);
    return f;
  },

  droplet(x) {
    const p = x.pal;
    let f = T(x, "M104 206L100 226", p.primary, 10) + T(x, "M136 206L140 226", p.primary, 10);
    const pad = `<g transform="rotate(-10 34 132)">${S(x, rr(12, 104, 44, 56, 4), p.secondary, { sh: [-4, -3] })}${line(x, "M20 122H48M20 132H44M20 142H48", "#B5AC94", 3)}${line(x, "M18 104V96M28 104V96M38 104V96M48 104V96", x.ink, 3)}</g>`;
    f += grp("cg-prop", pad);
    f += S(x, `M120 20C150 66 188 102 188 148C188 192 158 216 120 216C82 216 52 192 52 148C52 102 90 66 120 20Z`, p.primary, { hl: 5 });
    f += paint(x, ell(90, 118, 8, 16), "#FFFFFF", { op: 0.5, attr: ` transform="rotate(20 90 118)"` });
    f += face(x, { cx: 120, cy: 140, gap: 22, eyes: "angry", brows: "angry", mouth: "shout", my: 172, nose: false });
    f += limb(x, "l", [[56, 162], [42, 158], [36, 146]], p.primary, p.primary, 10);
    const pencil = `<g transform="rotate(30 206 140)">${S(x, rr(200, 104, 12, 56, 3), p.accent, { sh: [-3, -3] })}${F(x, `M200 160H212L206 174Z`, "#F2D5A8")}${F(x, rr(200, 96, 12, 10, 3), "#FF8FA3")}</g>`;
    f += limb(x, "r", [[184, 162], [200, 160], [204, 148]], p.primary, p.primary, 10, pencil);
    return f;
  },

  context(x) {
    const p = x.pal;
    let f = T(x, "M100 200L96 224", "#5A5070", 12) + T(x, "M140 200L144 224", "#5A5070", 12);
    f += limb(x, "l", [[44, 140], [28, 166], [30, 192]], "#5A5070", p.primary) + limb(x, "r", [[196, 140], [212, 166], [210, 192]], "#5A5070", p.primary);
    f += S(x, rr(76, 166, 88, 36, 14), "#F2E6D0");
    f += line(x, "M90 176V194M150 176V194", "#C9B79A", 3) + F(x, rr(110, 178, 20, 12, 3), "#C9B79A");
    f += S(x, rr(36, 34, 168, 136, 14), p.primary, { hl: 3 });
    f += F(x, `M36 48Q36 34 50 34H190Q204 34 204 48V62H36Z`, p.secondary);
    f += paint(x, circ(54, 48, 5), "#FF5D5D") + paint(x, circ(70, 48, 5), "#FFD23F") + paint(x, circ(86, 48, 5), "#3DDC84");
    f += F(x, rr(188, 70, 8, 90, 4), "#E3DDF0") + paint(x, rr(188, 154, 8, 5, 2), p.secondary);
    f += face(x, { cx: 112, cy: 104, gap: 24, eyes: "almond", brows: "worried", mouth: "o", my: 126, nose: false });
    f += `<g transform="rotate(35 176 76)">${F(x, rr(150, 68, 52, 18, 8), "#F5C9A0")}${paint(x, rr(168, 70, 16, 14, 3), "#E8B080")}</g>`;
    return f;
  },

  therapist(x) {
    const p = x.pal;
    let f = F(x, rr(34, 182, 10, 22, 3) + rr(196, 182, 10, 22, 3), "#5A2E22");
    f += S(x, `M20 132Q14 92 48 88Q70 90 70 120V150H20Z`, p.accent);
    f += S(x, rr(18, 146, 206, 42, 12), p.accent, { hl: 3 });
    f += line(x, "M70 166H210", x.dk(p.accent, 0.3), 3);
    // the assistant, lying down
    f += S(x, rr(80, 112, 118, 40, 20), p.primary);
    f += F(x, ell(206, 124, 12, 9), p.primary) + F(x, ell(204, 142, 12, 9), p.primary);
    f += `<g transform="rotate(-12 64 104)">${line(x, "M64 74V62", x.ink, 4, { keep: true })}${F(x, circ(64, 60, 5), p.glow)}${S(x, rr(32, 76, 64, 52, 16), p.primary)}${F(x, rr(40, 84, 48, 34, 10), p.secondary)}${x.sil ? "" : `<path d="M50 102Q56 96 62 102M68 102Q74 96 80 102M56 112Q64 108 72 112" fill="none" stroke="${p.glow}" stroke-width="3.5"/>`}</g>`;
    f += limb(x, "r", [[120, 120], [100, 98], [82, 86]], p.primary, p.primary, 10);
    f += grp("cg-fx", F(x, cloud(170, 54, 30, 10, 0.7, 22), "#FFFFFF") + line(x, "M156 52Q166 38 176 52Q186 66 172 64Q158 62 166 48Q174 36 186 50", x.ink, 3) + F(x, circ(132, 88, 6), "#FFFFFF") + F(x, circ(144, 76, 4), "#FFFFFF"));
    return f;
  },

  meter(x) {
    const p = x.pal;
    let f = T(x, "M96 208L92 226", "#3A3F4A", 12) + T(x, "M144 208L148 226", "#3A3F4A", 12);
    f += grp("cg-fx", S(x, `M30 60L50 36L44 58L62 54L36 86L42 64Z`, p.accent, { sh: [-3, -3] }) + S(x, `M208 66L190 40L196 62L178 58L204 90L198 68Z`, p.accent, { sh: [-3, -3] }));
    f += S(x, rr(54, 108, 132, 104, 14), p.primary, { hl: 3 });
    f += face(x, { cx: 120, cy: 138, gap: 24, eyes: "wide", brows: "worried", mouth: "shout", my: 166, nose: false });
    f += F(x, rr(66, 100, 108, 16, 6), "#3A3F4A");
    f += S(x, circ(120, 64, 52), mix(p.glow, "#FFFFFF", 0.7), { sh: [-5, -4], hl: 4 });
    f += F(x, circ(120, 64, 40), "#FFF8E6");
    f += line(x, "M120 30V38M150 40L144 46M90 40L96 46M156 70H148M84 70H92", x.ink, 3);
    f += paint(x, `M120 64L84 70A36 36 0 0 1 98 36Z`, "#FFD23F", { op: 0.35 });
    f += grp("cg-spin", line(x, "M120 64L146 40", "#E5242B", 5, { keep: true }) + F(x, circ(120, 64, 6), x.ink), [120, 64]);
    return f;
  },

  shareholder(x) {
    const p = x.pal;
    let f = grp("cg-fx", line(x, "M24 196L70 150L100 168L150 96L176 112L214 50", p.secondary, 10, { keep: true }) + F(x, `M200 40L226 34L222 62Z`, p.secondary));
    f += T(x, "M104 196L100 224", p.primary) + T(x, "M136 196L140 224", p.primary);
    f += S(x, `M88 150H152L160 202H80Z`, p.primary);
    f += F(x, `M110 150H130L120 172Z`, "#FFFFFF") + F(x, `M117 154H123L126 176L120 184L114 176Z`, p.secondary, { sw: 3 });
    f += limb(x, "l", [[86, 160], [60, 132], [54, 96]], p.primary, "#FFFFFF", 11) + limb(x, "r", [[154, 160], [180, 132], [186, 96]], p.primary, "#FFFFFF", 11);
    for (let i = 0; i < 5; i++) f += F(x, rr(80 + i * 18, 34, 8, 12, 2) + rr(80 + i * 18, 138, 8, 12, 2), "#C9CED8", { sw: 3 });
    for (let i = 0; i < 5; i++) f += F(x, rr(58, 56 + i * 18, 12, 8, 2) + rr(170, 56 + i * 18, 12, 8, 2), "#C9CED8", { sw: 3 });
    f += S(x, rr(66, 42, 108, 100, 14), p.skin, { hl: 3 });
    f += F(x, rr(80, 56, 80, 72, 8), mix(p.skin, "#000000", 0.25));
    f += face(x, { cx: 120, cy: 86, gap: 20, eyes: "closed", brows: "raised", mouth: "grin", my: 104, nose: false });
    let conf = "";
    const cols = [p.accent, "#FF5D8F", "#4CC9F0", p.secondary, "#FFFFFF"];
    [[30, 30, 20], [64, 20, -30], [176, 18, 40], [206, 92, -20], [22, 110, 50], [200, 150, 15], [44, 70, -45], [150, 22, 60]].forEach(([cx, cy, rot], i) => (conf += `<rect x="${cx}" y="${cy}" width="12" height="7" rx="2" fill="${x.sil ? INK : cols[i % cols.length]}" transform="rotate(${rot} ${cx + 6} ${cy + 3})"/>`));
    f += grp("cg-fx", conf);
    return f;
  },

  fan(x) {
    const p = x.pal;
    let f = T(x, "M96 200L92 224", p.primary) + T(x, "M144 200L148 224", p.primary);
    f += S(x, rr(36, 36, 168, 168, 30), p.primary, { hl: 3 });
    f += F(x, circ(120, 120, 70), "#10141C");
    let blades = "";
    for (let i = 0; i < 7; i++) blades += `<path d="M120 120Q136 72 174 74Q160 110 128 128Z" fill="${x.sil ? INK : p.secondary}" stroke="${x.ink}" stroke-width="3" transform="rotate(${i * (360 / 7)} 120 120)"/>`;
    f += grp("cg-spin", blades, [120, 120]);
    f += S(x, circ(120, 120, 36), mix(p.secondary, "#FFFFFF", 0.35), { sh: [-5, -4] });
    f += face(x, { cx: 120, cy: 112, gap: 12, ey: 114, eyes: "tired", brows: "worried", mouth: "o", my: 124, nose: false, bags: true });
    f += paint(x, circ(52, 52, 5) + circ(188, 52, 5) + circ(52, 188, 5) + circ(188, 188, 5), "#6A7386");
    f += `<g transform="rotate(-6 120 52)">${F(x, rr(30, 40, 180, 24, 10), p.accent)}${paint(x, rr(34, 49, 172, 5, 2), "#FFFFFF")}</g>`;
    f += sweat(x, [[26, 86], [208, 82], [220, 120], [18, 128]]);
    return f;
  },

  lawyer(x) {
    const p = x.pal;
    let f = T(x, "M108 194L106 220", p.primary, 14) + T(x, "M132 194L134 220", p.primary, 14) + S(x, `M90 230Q90 214 106 214Q118 214 118 230ZM122 230Q122 214 134 214Q150 214 150 230Z`, "#16161C", { sh: [-3, -3] });
    f += S(x, `M84 148Q84 132 104 132H136Q156 132 156 148L160 200H80Z`, p.primary);
    f += F(x, `M110 132H130L120 154Z`, p.secondary) + F(x, `M117 136H123L126 162L120 170L114 162Z`, p.accent, { sw: 3 });
    const brief = `${S(x, rr(150, 182, 62, 42, 6), "#7A4A2B", { sh: [-4, -3] })}${line(x, "M170 182V174H192V182", x.ink, 4, { keep: true })}${F(x, rr(170, 192, 22, 24, 3), "#30343F", { sw: 3 })}${paint(x, rr(174, 196, 14, 4, 1) + rr(174, 203, 14, 4, 1), "#7DFFB2")}`;
    f += grp("cg-arm-r", T(x, "M154 146L170 170L176 184", p.primary, 12) + grp("cg-prop", brief) + F(x, circ(176, 184, 7), p.skin), [154, 146]);
    f += head(x, { cx: 120, cy: 90, w: 92, h: 92, sw: SW, er: 9, sh: [-8, -4], hl: 4 });
    f += S(x, `M76 82C74 50 96 42 120 42C146 42 166 52 164 82C150 66 136 62 118 62C100 64 86 70 76 82Z`, "#2A1A10", { sh: [-4, -3] });
    f += face(x, { cx: 120, cy: 92, gap: 18, eyes: "half", brows: "raised", mouth: "smirk", my: 116, nose: false });
    f += line(x, `${circ(102, 96, 13)}${circ(138, 96, 13)}M115 96H125`, x.ink, 3.5);
    f += grp("cg-arm-l", T(x, "M86 146L66 128L60 104", p.primary, 12) + F(x, circ(60, 102, 7), p.skin) + T(x, "M60 96L60 84", p.skin, 4), [86, 146]);
    return f;
  },
};

/**
 * A witness portrait, viewBox 0 0 240 240.
 * @param {string} id one of WITNESSES' ids
 * @param {{ size?: number, mode?: "full"|"silhouette", uid?: string }} [opts]
 */
export function witnessSvg(id, { size = 240, mode = "full", uid } = {}) {
  const key = DRAW[id] ? id : "gpu";
  const pal = PAL[key];
  const sil = mode === "silhouette";
  const x = makeCtx(pal, sil ? "silhouette" : "full", `w${hashStr(`${key}|${mode}|${uid ?? ""}`).toString(36).slice(0, 5)}`);
  const fig = DRAW[key](x);
  const name = WITNESSES.find((w) => w.id === key)?.name ?? key;
  const bg = grp("cg-bg", `<circle cx="120" cy="124" r="112" fill="${sil ? mix(pal.bg2, "#000000", 0.4) : pal.bg2}"/><circle cx="120" cy="124" r="112" fill="none" stroke="${sil ? "#000" : pal.bg}" stroke-width="10" opacity=".6"/>`);
  const ground = `<ellipse cx="120" cy="226" rx="74" ry="8" fill="${INK}" opacity=".3"/>`;
  const defs = x.defs.length ? `<defs>${x.defs.join("")}</defs>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 240" width="${size}" height="${size}" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="${name}">${defs}${bg}${ground}${grp("cg-body", fig, "50% 100%")}</svg>`;
}
