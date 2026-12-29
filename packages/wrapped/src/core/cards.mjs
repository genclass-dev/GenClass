// Cards: the shareable images, as SVG strings, drawn only from a public artifact (share.mjs buildPublic). The studio's
// live preview, the downloaded PNG, the link preview image and the published page all come from the same object, so
// what the person sees before publishing is exactly what is shared, and nothing unselected can appear on a card.
//
// Every format is composed for its own shape (not one layout scaled): story 9:16, square 1:1, portrait 4:5, landscape
// (the link preview), a character poster, a printable report, and single cards for one roast, one achievement or one
// of the person's shared messages. Sections recompose around what was selected: a hidden character gives the number
// the room, fewer stats get bigger cells, a long roast gets more lines. The first message the person shared (and
// approved word for word) goes on the story, square, portrait and print cards; the share page lists all of them.
//
// Invariants: pure and deterministic; no external references, no scripts; system font stacks only, so a card
// rasterises the same way in a canvas; every string from the artifact is escaped.

import { characterSvg } from "./art/characters.mjs";
import { CHARACTER_BY_ID, RARITY } from "./characters.mjs";
import { fmtDuration, fmtHour, fmtMoney, fmtNum, fmtTokens } from "./format.mjs";

export const SIZES = {
  story: [1080, 1920],
  square: [1080, 1080],
  portrait: [1080, 1350],
  landscape: [1200, 630],
  poster: [1080, 1528],
  print: [1240, 1754],
  single: [1080, 1080],
};

export const FORMAT_LABELS = {
  story: "Story 9:16",
  square: "Square 1:1",
  portrait: "Portrait 4:5",
  landscape: "Link preview",
  poster: "Character poster",
  print: "Printable report",
};

const DISPLAY = "'Arial Black','Helvetica Neue',Impact,'Segoe UI Black',system-ui,sans-serif";
const BODY = "'Avenir Next','Helvetica Neue','Segoe UI',system-ui,-apple-system,Arial,sans-serif";
const MONO = "'SF Mono',Menlo,Consolas,'Courier New',monospace";
const TYPE = "'American Typewriter','Courier New',Courier,monospace";

/** Colourways. `dark` decides the printable report's paper. */
export const THEME_COLORS = {
  arcade: { bg: "#160B3A", bg2: "#2C1475", panel: "#22125A", ink: "#FFFFFF", sub: "#CFC4FF", a1: "#FF4D8D", a2: "#FFB627", a3: "#3FA9FF", a4: "#5BD46A", line: "#4A33A3", dark: true, body: BODY },
  tabloid: { bg: "#F6F0E1", bg2: "#E9DDBF", panel: "#FFFFFF", ink: "#111111", sub: "#45413A", a1: "#E3242B", a2: "#FFE14D", a3: "#111111", a4: "#E3242B", line: "#111111", dark: false, body: BODY },
  dossier: { bg: "#E9DDC0", bg2: "#D9C79E", panel: "#F5EDDA", ink: "#2A2118", sub: "#6B5B45", a1: "#B3261E", a2: "#2A2118", a3: "#56683A", a4: "#B3261E", line: "#9A8763", dark: false, body: TYPE },
  midnight: { bg: "#0A0E18", bg2: "#131D33", panel: "#111A2D", ink: "#E8EEF8", sub: "#93A3BF", a1: "#7CF5D8", a2: "#A78BFA", a3: "#60A5FA", a4: "#F472B6", line: "#26354F", dark: true, body: BODY },
  riso: { bg: "#FFF6E5", bg2: "#FFE2B8", panel: "#FFFFFF", ink: "#1B1B3A", sub: "#4C4C70", a1: "#FF48B0", a2: "#0078BF", a3: "#FFD500", a4: "#00A95C", line: "#1B1B3A", dark: false, body: BODY },
  paper: { bg: "#FAFAF7", bg2: "#EEEEE8", panel: "#FFFFFF", ink: "#14161A", sub: "#5B6170", a1: "#2F6BFF", a2: "#14161A", a3: "#2F6BFF", a4: "#0E9F6E", line: "#D9DBE1", dark: false, body: BODY },
};

/** How each shared stat is labelled and printed on a card. */
export const STAT_FORMAT = {
  tokens: ["Tokens", (v) => fmtTokens(v)],
  conversations: ["Conversations", (v) => fmtNum(v)],
  prompts: ["Messages typed", (v) => fmtNum(v)],
  favouriteProvider: ["Favourite tool", (v) => String(v)],
  favouriteModel: ["Favourite model", (v) => String(v)],
  peakHour: ["Peak hour", (v) => fmtHour(v)],
  mostActiveMonth: ["Most active month", (v) => String(v)],
  longestStreak: ["Longest streak", (v) => `${fmtNum(v)} days`],
  activeDays: ["Days with AI", (v) => fmtNum(v)],
  longestSession: ["Longest session", (v) => fmtDuration(v)],
  toolCalls: ["Tool calls", (v) => fmtTokens(v)],
  replies: ["AI replies", (v) => fmtTokens(v)],
  providerCount: ["AI tools used", (v) => fmtNum(v)],
  modelCount: ["Models used", (v) => fmtNum(v)],
  lateShare: ["After 10 PM", (v) => `${fmtNum(v)}%`],
  outputTokens: ["Tokens AI wrote", (v) => fmtTokens(v)],
};

const IMPACT_FORMAT = {
  cost: ["API-equivalent", (v) => fmtMoney(v), null],
  water: ["Water (est.)", (r) => `${short(r.mid)} L`, (r) => `${short(r.low)} to ${short(r.high)} L`],
  energy: ["Electricity (est.)", (r) => `${short(r.mid)} kWh`, (r) => `${short(r.low)} to ${short(r.high)} kWh`],
  carbon: ["Carbon (est.)", (r) => `${short(r.mid)} kg CO₂e`, (r) => `${short(r.low)} to ${short(r.high)} kg`],
};

function short(v) {
  if (!Number.isFinite(v)) return "?";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}K`;
  if (v >= 100) return fmtNum(Math.round(v));
  if (v >= 1) return fmtNum(v, 1);
  if (v > 0 && v < 0.01) return "<0.01";
  return fmtNum(v, 2);
}

export const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * The personal picks of a public artifact (`insights`: the person's own approved messages, conversation awards, the
 * Wall of Shame, topics, phrases, project names) as HTML for the share page and the studio's preview: the cards carry
 * at most the first message, so all of them are shown next to the card. Every string escaped; "" when there are none.
 */
export function insightsHtml(pub) {
  const ins = pub?.insights;
  if (!ins || typeof ins !== "object") return "";
  const parts = [];
  if (ins.quotes?.length) parts.push(`<h2>In their own words</h2>${ins.quotes.map((q) => `<blockquote>${esc(q.text)}</blockquote>`).join("")}`);
  for (const [k, title] of [["awards", "Conversation awards"], ["shame", "Wall of Shame"]]) {
    if (ins[k]?.length) parts.push(`<h2>${title}</h2><ul>${ins[k].map((x) => `<li>${x.title ? `<b>${esc(x.title)}</b> ` : ""}${esc(x.text)}</li>`).join("")}</ul>`);
  }
  for (const [k, title] of [["topics", "What they talked about"], ["phrases", "Favourite phrases"], ["projects", "Projects"]]) {
    if (ins[k]?.length) parts.push(`<h2>${title}</h2><ul class="tags">${ins[k].map((x) => `<li>${esc(x)}</li>`).join("")}</ul>`);
  }
  return parts.length ? `<section class="said">${parts.join("")}</section>` : "";
}

/** Approximate advance width of `text` at `size` px: wide for the display face, narrower for body text. */
export function textWidth(text, size, face = "body") {
  const k = face === "display" ? 0.68 : face === "mono" ? 0.6 : 0.53;
  let w = 0;
  // body faces set capitals much wider than lower case (and the cards set them heavy)
  const caps = face === "body" ? 1.3 : 1.12;
  for (const ch of String(text)) w += /[ilI.,:;'|!]/.test(ch) ? 0.45 : /[mwMW@%]/.test(ch) ? 1.35 : /[A-Z]/.test(ch) ? caps : /[0-9$]/.test(ch) ? 1.12 : ch === " " ? 0.55 : 1;
  return w * size * k;
}

/** `text` broken into lines no wider than `max` px; the last line is cut with … beyond `maxLines`. */
export function wrapText(text, size, max, maxLines = 99, face = "body") {
  const words = String(text ?? "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? `${cur} ${w}` : w;
    if (textWidth(t, size, face) <= max || !cur) cur = t;
    else {
      lines.push(cur);
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && textWidth(`${last}…`, size, face) > max) last = last.slice(0, -1);
    kept[maxLines - 1] = `${last.trimEnd()}…`;
    return kept;
  }
  return lines;
}

/** The largest size (≤ max) at which `text` fits in `width` px on one line. */
export function fitSize(text, width, max, face = "display", min = 20) {
  let s = max;
  while (s > min && textWidth(text, s, face) > width) s -= 2;
  return s;
}

const lines = (arr, x, y, size, lh, attrs) => arr.map((l, i) => `<text x="${x}" y="${y + i * lh}" ${attrs} font-size="${size}">${esc(l)}</text>`).join("");

/**
 * A character portrait in a w x h box (portraits are 4:5), bottom-aligned and centred. `frame`: draw it as a framed
 * tile with an offset ink shadow and rounded corners (its own backdrop is part of the art).
 */
function portrait(id, x, y, w, h, uid, { frame = false, ink = "#000", align = "center" } = {}) {
  const svg = characterSvg(id, { size: 400, uid });
  const inner = svg.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  const pw = Math.min(w, h * 0.8);
  const ph = pw * 1.25;
  const px = align === "start" ? x : align === "end" ? x + w - pw : x + (w - pw) / 2;
  const py = y + (h - ph);
  const art = `<svg x="${r(px)}" y="${r(py)}" width="${r(pw)}" height="${r(ph)}" viewBox="0 0 400 500" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`;
  if (!frame) return art;
  const rad = r(pw * 0.06);
  const off = r(Math.max(8, pw * 0.03));
  const cid = `fr-${uid}`;
  return `<rect x="${r(px + off)}" y="${r(py + off)}" width="${r(pw)}" height="${r(ph)}" rx="${rad}" fill="${ink}"/><clipPath id="${cid}"><rect x="${r(px)}" y="${r(py)}" width="${r(pw)}" height="${r(ph)}" rx="${rad}"/></clipPath><g clip-path="url(#${cid})">${art}</g><rect x="${r(px)}" y="${r(py)}" width="${r(pw)}" height="${r(ph)}" rx="${rad}" fill="none" stroke="${ink}" stroke-width="${r(Math.max(4, pw * 0.012))}"/>`;
}

/** Where the art box of a w-wide portrait of height h ends up: { x, y, w, h } (for overlays such as the rarity chip). */
function artBox(x, y, w, h, align = "center") {
  const pw = Math.min(w, h * 0.8);
  const ph = pw * 1.25;
  return { x: align === "start" ? x : align === "end" ? x + w - pw : x + (w - pw) / 2, y: y + h - ph, w: pw, h: ph };
}

const r = (v) => Math.round(v * 10) / 10;

/** The background: base, a second tone and a pattern. Deterministic per seed. */
function background(T, bg, W, H, seed, cx = W / 2, cy = H * 0.32) {
  const parts = [`<rect width="${W}" height="${H}" fill="${T.bg}"/>`];
  const id = `p${seed}`;
  if (bg === "burst") {
    const n = 28;
    const R = Math.hypot(W, H);
    for (let i = 0; i < n; i += 2) {
      const a0 = (i / n) * Math.PI * 2;
      const a1 = ((i + 1) / n) * Math.PI * 2;
      parts.push(`<path d="M${r(cx)} ${r(cy)}L${r(cx + R * Math.cos(a0))} ${r(cy + R * Math.sin(a0))}L${r(cx + R * Math.cos(a1))} ${r(cy + R * Math.sin(a1))}Z" fill="${T.bg2}" opacity="${T.dark ? 0.55 : 0.6}"/>`);
    }
  } else if (bg === "grid") {
    parts.push(`<defs><pattern id="${id}" width="60" height="60" patternUnits="userSpaceOnUse"><path d="M60 0H0V60" fill="none" stroke="${T.line}" stroke-width="2" opacity=".55"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#${id})"/>`);
  } else if (bg === "halftone") {
    parts.push(`<defs><pattern id="${id}" width="26" height="26" patternUnits="userSpaceOnUse"><circle cx="13" cy="13" r="5" fill="${T.bg2}"/></pattern></defs><rect width="${W}" height="${H}" fill="url(#${id})"/>`);
  } else if (bg === "stars") {
    let s = seed >>> 0 || 7;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < Math.round((W * H) / 9000); i++) {
      const x = rnd() * W;
      const y = rnd() * H;
      const rr = rnd() < 0.08 ? 4 + rnd() * 3 : 1 + rnd() * 2;
      parts.push(`<circle cx="${r(x)}" cy="${r(y)}" r="${r(rr)}" fill="${i % 7 === 0 ? T.a2 : T.ink}" opacity="${r(0.35 + rnd() * 0.5)}"/>`);
    }
  }
  return parts.join("");
}

function seedOf(pub) {
  let h = 2166136261;
  const s = `${pub.character?.id ?? ""}|${pub.stats?.tokens ?? ""}|${pub.name ?? ""}`;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** "AI WRAPPED 2026" with the letters in the theme's accents. */
function wordmark(T, x, y, size, year, anchor = "start") {
  const word = `AI WRAPPED ${year ?? ""}`.trim();
  const cols = [T.a1, T.a2, T.a3, T.a4];
  const spans = [...word].map((ch, i) => (ch === " " ? " " : `<tspan ${accentText(T, cols[i % cols.length], size)}>${esc(ch)}</tspan>`)).join("");
  return `<text x="${x}" y="${y}" font-family="${DISPLAY}" font-weight="900" font-size="${size}" letter-spacing="${r(size * 0.04)}" text-anchor="${anchor}">${spans}</text>`;
}

function footer(T, W, H, P, size = 26) {
  const y = H - P * 0.55;
  return `<g font-family="${BODY}" font-size="${size}" fill="${T.sub}"><rect x="${P}" y="${y - size * 0.9}" width="${size * 1.1}" height="${size * 1.1}" rx="${size * 0.25}" fill="${T.ink}"/><text x="${P + size * 0.55}" y="${y - size * 0.08}" text-anchor="middle" font-family="${DISPLAY}" font-size="${size * 0.8}" fill="${T.bg}">G</text><text x="${P + size * 1.5}" y="${y}" font-weight="700" fill="${T.ink}">GenClass</text><text x="${W - P}" y="${y}" text-anchor="end">genclass.dev/wrapped</text></g>`;
}

function chip(T, x, y, text, col, size = 26, anchor = "start") {
  const w = textWidth(text.toUpperCase(), size, "body") * 1.08 + size * 1.2;
  const x0 = anchor === "middle" ? x - w / 2 : anchor === "end" ? x - w : x;
  return { w, svg: `<g><rect x="${r(x0)}" y="${r(y - size * 1.05)}" width="${r(w)}" height="${r(size * 1.5)}" rx="${r(size * 0.75)}" fill="${col}"/><text x="${r(x0 + w / 2)}" y="${r(y)}" text-anchor="middle" font-family="${BODY}" font-weight="800" font-size="${size}" letter-spacing="2" fill="${contrast(col)}">${esc(text.toUpperCase())}</text></g>` };
}

/** WCAG contrast ratio of two #RRGGBB colours. */
function ratio(a, b) {
  const lum = (hex) => {
    const n = parseInt(String(hex).slice(1), 16);
    const [R, G, B] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * R + 0.7152 * G + 0.0722 * B;
  };
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** Fill attributes for accent-coloured display text: an ink outline when the accent alone is too faint on the page. */
const accentText = (T, col, size) => `fill="${col}"${ratio(col, T.bg) < 2 ? ` stroke="${T.ink}" stroke-width="${r(Math.max(2, size * 0.05))}" paint-order="stroke"` : ""}`;

/** Black or white text for a fill. */
function contrast(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  const L = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return L > 150 ? "#111111" : "#FFFFFF";
}

const statsOf = (pub) => Object.entries(pub.stats ?? {}).filter(([k]) => STAT_FORMAT[k] && k !== "tokens").map(([k, v]) => ({ k, label: STAT_FORMAT[k][0], value: STAT_FORMAT[k][1](v) }));
const impactOf = (pub) => Object.entries(pub.impact ?? {}).filter(([k]) => IMPACT_FORMAT[k]).map(([k, v]) => ({ k, label: IMPACT_FORMAT[k][0], value: IMPACT_FORMAT[k][1](v), range: IMPACT_FORMAT[k][2]?.(v) ?? null }));

/** Stats as a plain list in `cols` columns: a small label over a big value, no boxes. Returns { svg, h }. */
function statList(T, items, x, y, w, cols, { label = 24, value = 54, gapY = 26 } = {}) {
  if (!items.length) return { svg: "", h: 0 };
  const gapX = Math.round(label * 1.4);
  const cw = (w - gapX * (cols - 1)) / cols;
  const rowH = label * 1.15 + value * 1.02 + gapY;
  let svg = "";
  items.forEach((it, i) => {
    const cx = x + (i % cols) * (cw + gapX);
    const cy = y + Math.floor(i / cols) * rowH;
    const vs = fitSize(it.value, cw - 4, value, "display", Math.round(value * 0.5));
    svg += `<text x="${r(cx)}" y="${r(cy + label)}" font-family="${T.body}" font-weight="800" font-size="${label}" letter-spacing="${r(label * 0.08)}" fill="${T.sub}">${esc(it.label.toUpperCase())}</text>`;
    svg += `<text x="${r(cx)}" y="${r(cy + label * 1.15 + value * 0.92)}" font-family="${DISPLAY}" font-weight="900" font-size="${vs}" fill="${T.ink}">${esc(it.value)}</text>`;
  });
  const rows = Math.ceil(items.length / cols);
  return { svg, h: rows * rowH - gapY };
}

/** The roast as a sticker: rounded box in an accent colour, marker-ish weight. Returns { svg, h }. */
function quoteBox(T, text, x, y, w, size, maxLines, accent) {
  const ls = wrapText(text, size, (w - size * 2.2) * 0.94, maxLines, "body");
  const h = ls.length * size * 1.28 + size * 1.3;
  const fg = contrast(accent);
  const svg = `<rect x="${r(x + 8)}" y="${r(y + 8)}" width="${w}" height="${r(h)}" rx="${r(size * 0.6)}" fill="#000" opacity=".35"/><rect x="${x}" y="${y}" width="${w}" height="${r(h)}" rx="${r(size * 0.6)}" fill="${accent}"/>${lines(ls, x + size * 1.1, y + size * 1.55, size, size * 1.28, `font-family="${T.body}" font-weight="800" fill="${fg}"`)}`;
  return { svg, h };
}

/**
 * Money and the planet as one row: big value, small label and range under it, thin dividers. Returns { svg, h }.
 * When a label and its range would run past their column, every column puts the range on a line of its own under the
 * label (the strip keeps its height), and each small line shrinks if it still would not fit.
 */
function impactStrip(T, items, x, y, w, size) {
  if (!items.length) return { svg: "", h: 0 };
  const cw = w / items.length;
  const h = size * 2.9;
  const ls = Math.max(16, size * 0.56);
  const face = T.body === TYPE ? "mono" : "body";
  const room = (i) => cw - (i ? size * 0.7 : 0) - (i < items.length - 1 ? size * 0.5 : 0);
  // heavy capitals with 1px letter spacing set wider than textWidth's estimate
  const wide = (s, sz) => textWidth(s, sz, face) / 0.85 + [...s].length;
  const one = (it) => `${it.label.toUpperCase()}${it.range ? `  ${it.range}` : ""}`;
  const split = items.some((it, i) => wide(one(it), ls) > room(i));
  const small = (s, i, sy) => {
    let sz = ls;
    while (sz > 12 && wide(s, sz) > room(i)) sz -= 1;
    return `<text x="${r(x + i * cw + (i ? size * 0.7 : 0))}" y="${r(sy)}" font-family="${T.body}" font-weight="700" font-size="${r(sz)}" letter-spacing="1" fill="${T.sub}">${esc(s)}</text>`;
  };
  let svg = `<line x1="${x}" y1="${y}" x2="${x + w}" y2="${y}" stroke="${T.line}" stroke-width="3"/>`;
  items.forEach((it, i) => {
    const cx = x + i * cw;
    if (i) svg += `<line x1="${r(cx)}" y1="${r(y + size * 0.5)}" x2="${r(cx)}" y2="${r(y + h - size * 0.2)}" stroke="${T.line}" stroke-width="2"/>`;
    const px = cx + (i ? size * 0.7 : 0);
    const vs = fitSize(it.value, cw - size * 1.2, size * 1.25, "display", size * 0.6);
    svg += `<text x="${r(px)}" y="${r(y + size * (split ? 1.45 : 1.55))}" font-family="${DISPLAY}" font-weight="900" font-size="${r(vs)}" fill="${ratio(T.a2, T.bg) < 2 ? T.ink : T.a2}">${esc(it.value)}</text>`;
    if (!split) {
      svg += `<text x="${r(px)}" y="${r(y + size * 2.3)}" font-family="${T.body}" font-weight="700" font-size="${r(ls)}" letter-spacing="1" fill="${T.sub}">${esc(one(it))}</text>`;
      return;
    }
    svg += small(it.label.toUpperCase(), i, y + size * 2.1);
    if (it.range) svg += small(it.range, i, y + size * 2.1 + ls * 1.15);
  });
  return { svg, h };
}

function rarityColor(pub) {
  const key = String(pub.character?.rarity ?? "").toLowerCase();
  return RARITY[key]?.color ?? null;
}

function headline(pub) {
  return pub.name ? `${pub.name}'s year in AI` : "A year in AI";
}

/**
 * A card for a public artifact in `format` (SIZES keys). Returns an SVG string.
 * @param {object} pub validated public artifact
 * @param {string} [format]
 */
export function renderCard(pub, format = pub.format ?? "story") {
  const T = THEME_COLORS[pub.theme] ?? THEME_COLORS.arcade;
  const fn = { story: storyCard, square: squareCard, portrait: portraitCard, landscape: landscapeCard, poster: posterCard, print: printCard }[format] ?? storyCard;
  return fn(pub, T);
}

/**
 * The made-up sample year's mark: a band across any card, so a picture of the sample can never pass for a real
 * person's year (the app adds it to every preview and download of the sample, which cannot be published).
 * @param {string} svg a card from renderCard, renderSingle or renderVersus
 */
export function stampSample(svg) {
  const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
  if (!m) return svg;
  const W = +m[1];
  const H = +m[2];
  const bh = r(Math.max(48, Math.min(W, H) * 0.075));
  const y = r(H * 0.5 - bh / 2);
  const band = `<g transform="rotate(-8 ${r(W / 2)} ${r(H / 2)})"><rect x="${r(-W * 0.2)}" y="${y}" width="${r(W * 1.4)}" height="${bh}" fill="#FFB627" stroke="#000000" stroke-width="4"/><text x="${r(W / 2)}" y="${r(y + bh * 0.67)}" text-anchor="middle" font-family="${DISPLAY}" font-weight="900" font-size="${r(bh * 0.44)}" letter-spacing="3" fill="#000000">SAMPLE DATA · NOT A REAL YEAR · SAMPLE DATA</text></g>`;
  return svg.replace(/<\/svg>\s*$/, `${band}</svg>`);
}

function wrapSvg(W, H, body, label) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(label)}">${body}</svg>`;
}

const hasArt = (pub) => !!pub.character?.art && !!pub.character?.id && pub.charPos !== "hidden";

function bigTokens(T, pub, x, y, w, maxSize, anchor = "start") {
  const t = pub.stats?.tokens;
  if (typeof t !== "number") return { svg: "", h: 0 };
  const val = fmtTokens(t);
  const size = fitSize(val, w, maxSize, "display", 60);
  const label = `<text x="${anchor === "middle" ? x + w / 2 : x}" y="${r(y + maxSize * 0.16)}" text-anchor="${anchor}" font-family="${T.body}" font-weight="800" font-size="${r(Math.max(22, maxSize * 0.13))}" letter-spacing="4" fill="${T.sub}">TOTAL TOKENS</text>`;
  const num = `<text x="${anchor === "middle" ? x + w / 2 : x}" y="${r(y + maxSize * 0.16 + size * 0.92)}" text-anchor="${anchor}" font-family="${DISPLAY}" font-weight="900" font-size="${size}" fill="${T.ink}" letter-spacing="-2">${esc(val)}</text>`;
  const shadow = `<text x="${(anchor === "middle" ? x + w / 2 : x) + size * 0.035}" y="${r(y + maxSize * 0.16 + size * 0.92 + size * 0.035)}" text-anchor="${anchor}" font-family="${DISPLAY}" font-weight="900" font-size="${size}" fill="${T.a1}" letter-spacing="-2">${esc(val)}</text>`;
  return { svg: shadow + num + label, h: maxSize * 0.16 + size * 1.02 };
}

function characterLines(T, pub, x, y, w, nameSize, anchor = "middle", { rarity = true, titleLines = 2, nameLines = 1 } = {}) {
  const c = pub.character ?? {};
  let svg = "";
  let h = 0;
  const ax = anchor === "middle" ? x + w / 2 : x;
  const rc = rarityColor(pub);
  if (rarity && c.rarity && rc) {
    const ch = chip(T, ax, y + nameSize * 0.6, c.rarity, rc, Math.round(nameSize * 0.42), anchor);
    svg += ch.svg;
    h += nameSize * 1.05;
  }
  if (c.name) {
    const name = c.name.toUpperCase();
    if (nameLines > 1) {
      // a narrow column: wrap the name, and shrink only until its longest word fits
      const longest = name.split(/\s+/).reduce((a, b) => (textWidth(b, 10, "display") > textWidth(a, 10, "display") ? b : a), "");
      const s = Math.min(nameSize, fitSize(longest, w, nameSize, "display", nameSize * 0.5));
      const ls = wrapText(name, s, w, nameLines, "display");
      svg += lines(ls, ax, r(y + h + s), s, r(s * 1.05), `text-anchor="${anchor}" font-family="${DISPLAY}" font-weight="900" ${accentText(T, T.a2, s)}`);
      h += ls.length * s * 1.05 + s * 0.25;
    } else {
      const s = fitSize(name, w, nameSize, "display", nameSize * 0.5);
      svg += `<text x="${ax}" y="${r(y + h + s)}" text-anchor="${anchor}" font-family="${DISPLAY}" font-weight="900" font-size="${s}" ${accentText(T, T.a2, s)}>${esc(name)}</text>`;
      h += s * 1.25;
    }
  }
  if (c.title) {
    const ts = Math.round(nameSize * 0.5);
    const ls = wrapText(c.title, ts, w, titleLines);
    svg += lines(ls, ax, y + h + ts, ts, ts * 1.3, `text-anchor="${anchor}" font-family="${T.body}" font-weight="600" fill="${T.ink}"`);
    h += ls.length * ts * 1.3 + ts * 0.3;
  }
  return { svg, h };
}

/** "start" | "end" | "center": where the art goes for this artifact; `def` when the person left it on centre stage. */
const sideOf = (pub, def) => (pub.charPos === "left" ? "start" : pub.charPos === "right" ? "end" : def);
const frameInk = (T) => (T.dark ? "#000000" : T.ink);

/** The rarity chip on the art's top-left corner. */
function artChip(T, pub, box, size) {
  const rc = rarityColor(pub);
  if (!pub.character?.rarity || !rc) return "";
  const pad = Math.max(14, size * 0.7);
  return chip(T, box.x + pad, box.y + pad + size * 1.05, pub.character.rarity, rc, size).svg;
}

/** The framed character with its chip; returns { svg, box }. */
function hero(T, pub, x, y, w, h, uid, align) {
  const box = artBox(x, y, w, h, align);
  const svg = portrait(pub.character.id, x, y, w, h, uid, { frame: true, ink: frameInk(T), align }) + artChip(T, pub, box, Math.round(Math.max(18, box.w * 0.045)));
  return { svg, box };
}

/** Height of a statList for n items. */
const listH = (n, cols, o) => (n ? Math.ceil(n / cols) * (o.label * 1.15 + o.value * 1.02 + o.gapY) - o.gapY : 0);

/** A thin rule across the card. */
const rule = (T, x, y, w) => `<line x1="${r(x)}" y1="${r(y)}" x2="${r(x + w)}" y2="${r(y)}" stroke="${T.line}" stroke-width="3"/>`;

/** The first message the person shared (pub.insights.quotes, approved word for word), or null. */
const firstMessage = (pub) => pub.insights?.quotes?.[0]?.text || null;

/**
 * One of the person's own messages as a chat bubble: the card's panel colour inside an accent border, the words in
 * quotes, an "ACTUAL MESSAGE" tab on the top edge. `y` is the tab's top. Returns { svg, h } (the tab included).
 */
function messageBubble(T, text, x, y, w, size, maxLines) {
  const tab = Math.round(size * 0.62);
  const top = y + tab * 0.75;
  // weight 700 runs wider than textWidth guesses: wrap with room to spare
  const ls = wrapText(`“${text}”`, size, (w - size * 2.2) * 0.88, maxLines, "body");
  const boxH = ls.length * size * 1.3 + size * 1.05;
  const edge = ratio(T.a2, T.panel) >= 2 ? T.a2 : T.ink;
  let svg = `<rect x="${r(x)}" y="${r(top)}" width="${r(w)}" height="${r(boxH)}" rx="${r(size * 0.6)}" fill="${T.panel}" stroke="${edge}" stroke-width="3"/>`;
  svg += chip(T, x + size * 0.8, top + tab * 0.3, "Actual message", edge, tab).svg;
  svg += lines(ls, r(x + size * 1.1), r(top + size * 1.55), size, size * 1.3, `font-family="${T.body}" font-weight="700" fill="${T.ink}"`);
  return { svg: `<g class="msg">${svg}</g>`, h: top - y + boxH };
}

/** How many lines of a message bubble at `size` fit in `room` px, at most `max`. */
const bubbleLines = (room, size, max) => Math.max(1, Math.min(max, Math.floor((room - size * 1.52) / (size * 1.3))));

function storyCard(pub, T) {
  const [W, H] = SIZES.story;
  const P = 72;
  const IW = W - 2 * P;
  const seed = seedOf(pub);
  const stats = statsOf(pub).slice(0, 8);
  const impact = impactOf(pub).slice(0, 3);
  const roast = pub.roasts?.[0]?.text ?? pub.verdict ?? null;
  const msg = firstMessage(pub);
  const art = hasArt(pub);
  const c = pub.character ?? {};
  const side = art ? sideOf(pub, "center") : null;
  const hasTokens = typeof pub.stats?.tokens === "number";
  const bottom = H - 118;
  const gap = 34;
  // the parts under the character, measured first; the character gets the rest
  // many stats go three to a row so the character keeps its room
  const cols = stats.length > 6 ? 3 : 2;
  const ST = { label: cols === 3 ? 20 : 22, value: cols === 3 ? 46 : 54, gapY: 22 };
  const statsH = listH(stats.length, cols, ST);
  const impSize = 30;
  const impH = impact.length ? impSize * 2.9 : 0;
  const rs = 32;
  const roastLines = wrapText(roast ?? "", rs, (IW - rs * 2.2) * 0.94, 3).length;
  const roastH = roast ? roastLines * rs * 1.28 + rs * 1.3 : 0;
  const ms = msg && msg.length > 160 ? 28 : 32;
  const msgH = msg ? messageBubble(T, msg, P, 0, IW, ms, 6).h : 0;
  const tokMax = art ? (stats.length || impact.length || roast || msg ? 190 : 230) : 300;
  const tokH = hasTokens ? tokMax * 0.16 + tokMax * 1.02 : 0;
  const parts = [tokH, statsH, impH, msgH, roastH].filter(Boolean);
  const belowH = parts.reduce((a, b) => a + b, 0) + gap * parts.length;
  const headerH = 128;
  const named = !!(c.name || c.title);
  let y = P;
  let body = "";
  const top = P + headerH;
  let artSvg = "";
  let cx = W / 2;
  let cy = top + 300;
  if (art && side === "center") {
    const textH = named ? (c.name ? 80 : 0) + (c.title ? 48 : 0) + 18 : 0;
    const artH = Math.max(360, Math.min(940, bottom - top - textH - belowH - 10));
    const hb = hero(T, pub, P, top, IW, artH, "story", "center");
    artSvg += hb.svg;
    cy = hb.box.y + hb.box.h / 2;
    y = top + artH + 26;
    if (named) {
      const cl = characterLines(T, pub, P, y, IW, 64, "middle", { rarity: false, titleLines: 1 });
      artSvg += cl.svg;
      y += cl.h;
    }
  } else if (art) {
    // the character on one side, its name and title on the other
    const aw = 500;
    const artH = Math.max(440, Math.min(625, bottom - top - belowH - 10));
    const align = side;
    const ax = align === "start" ? P : W - P - aw;
    const hb = hero(T, pub, ax, top, aw, artH, "story", align);
    artSvg += hb.svg;
    cx = hb.box.x + hb.box.w / 2;
    cy = hb.box.y + hb.box.h / 2;
    const tx = align === "start" ? hb.box.x + hb.box.w + 40 : P;
    const tw = align === "start" ? W - P - tx : hb.box.x - 40 - P;
    const cl = characterLines(T, pub, tx, hb.box.y + 20, tw, 62, "start", { rarity: false, titleLines: 4, nameLines: 4 });
    artSvg += cl.svg;
    y = top + artH + 30;
  } else {
    y = top + 20;
    if (named) {
      const cl = characterLines(T, pub, P, y, IW, 72, "middle", { titleLines: 2 });
      artSvg += cl.svg;
      y += cl.h + 20;
    }
    cy = y + tokH / 2;
  }
  body += background(T, pub.bg, W, H, seed, cx, cy);
  body += wordmark(T, P, P + 56, 64, pub.year);
  body += `<text x="${P}" y="${P + 104}" font-family="${T.body}" font-weight="700" font-size="32" fill="${T.sub}">${esc(headline(pub))}</text>`;
  body += artSvg;
  // spread what is left over evenly between the parts below
  const spare = Math.max(0, bottom - y - belowH);
  const g = gap + (parts.length ? Math.min(60, spare / parts.length) : 0);
  if (hasTokens) {
    y += g * 0.6;
    const b = bigTokens(T, pub, P, y, IW, tokMax, "middle");
    body += b.svg;
    y += b.h;
  }
  if (stats.length) {
    y += g * 0.7;
    body += rule(T, P, y, IW);
    y += g * 0.7;
    const s = statList(T, stats, P, y, IW, cols, ST);
    body += s.svg;
    y += s.h;
  }
  if (impact.length) {
    y += g;
    const s = impactStrip(T, impact, P, y, IW, impSize);
    body += s.svg;
    y += s.h;
  }
  if (msg) {
    y += g * 0.8;
    const m = messageBubble(T, msg, P, y, IW, ms, 6);
    body += m.svg;
    y += m.h;
  }
  if (roast) {
    y += g * 0.8;
    body += quoteBox(T, roast, P, y, IW, rs, 3, T.a1).svg;
  }
  body += footer(T, W, H, P, 30);
  return wrapSvg(W, H, body, `AI Wrapped ${pub.year}`);
}

function portraitCard(pub, T) {
  const [W, H] = SIZES.portrait;
  const P = 64;
  const IW = W - 2 * P;
  const seed = seedOf(pub);
  const stats = statsOf(pub).slice(0, 6);
  const impact = impactOf(pub).slice(0, 3);
  const roast = pub.roasts?.[0]?.text ?? null;
  const art = hasArt(pub);
  const top = P + 124;
  const ST = { label: 20, value: 44, gapY: 20 };
  let y = top;
  let head = "";
  let cx = W / 2;
  let cy = H * 0.3;
  if (art) {
    const align = sideOf(pub, "end");
    const aw = 440;
    const ah = 550;
    const ax = align === "start" ? P : W - P - aw;
    const hb = hero(T, pub, ax, top, aw, ah, "portrait", align);
    head += hb.svg;
    cx = hb.box.x + hb.box.w / 2;
    cy = hb.box.y + hb.box.h / 2;
    const tx = align === "start" ? hb.box.x + hb.box.w + 36 : P;
    const tw = align === "start" ? W - P - tx : hb.box.x - 36 - P;
    const cl = characterLines(T, pub, tx, top + 16, tw, 54, "start", { rarity: false, titleLines: 3, nameLines: 3 });
    head += cl.svg;
    const b = bigTokens(T, pub, tx, top + 16 + cl.h + 30, tw, 150, "start");
    head += b.svg;
    y = top + Math.max(hb.box.h, cl.h + b.h + 60) + 34;
  } else {
    if (pub.character && (pub.character.name || pub.character.title)) {
      const cl = characterLines(T, pub, P, y, IW, 60, "middle", { titleLines: 2 });
      head += cl.svg;
      y += cl.h + 24;
    }
    const b = bigTokens(T, pub, P, y, IW, 280, "middle");
    head += b.svg;
    cy = y + b.h / 2;
    y += b.h + 34;
  }
  let body = background(T, pub.bg, W, H, seed, cx, cy) + wordmark(T, P, P + 50, 56, pub.year);
  body += `<text x="${P}" y="${P + 94}" font-family="${T.body}" font-weight="700" font-size="30" fill="${T.sub}">${esc(headline(pub))}</text>`;
  body += head;
  if (stats.length) {
    body += rule(T, P, y, IW);
    y += 28;
    const s = statList(T, stats, P, y, IW, 3, ST);
    body += s.svg;
    y += s.h + 30;
  }
  // the person's message comes before the impact strip (shown only when the whole message still fits under it) and the roast
  const msg = firstMessage(pub);
  const ms = msg && msg.length > 220 ? 22 : 24;
  const msgFull = msg ? messageBubble(T, msg, P, 0, IW, ms, 5).h : 0;
  const impH = 28 * 2.9 + 22;
  if (impact.length && y < H - 200 && (!msg || H - 108 - y - impH >= msgFull)) {
    const s = impactStrip(T, impact, P, y, IW, 28);
    body += s.svg;
    y += s.h + 22;
  }
  let room = H - 108 - y;
  if (msg && room > 70) {
    const m = messageBubble(T, msg, P, y, IW, ms, bubbleLines(room, ms, 5));
    body += m.svg;
    y += m.h + 22;
    room = H - 108 - y;
  }
  if (roast && room > 90) body += quoteBox(T, roast, P, y, IW, 28, Math.max(1, Math.min(3, Math.floor((room - 36) / 36))), T.a1).svg;
  body += footer(T, W, H, P, 26);
  return wrapSvg(W, H, body, `AI Wrapped ${pub.year}`);
}

function squareCard(pub, T) {
  const [W, H] = SIZES.square;
  const P = 60;
  const IW = W - 2 * P;
  const seed = seedOf(pub);
  const stats = statsOf(pub).slice(0, 4);
  const impact = impactOf(pub).slice(0, 2);
  const art = hasArt(pub);
  const roast = pub.roasts?.[0]?.text ?? null;
  const top = P + 112;
  const ST = { label: 19, value: 40, gapY: 18 };
  let head = "";
  let y = top;
  let cx = W / 2;
  let cy = H * 0.45;
  if (art) {
    const align = sideOf(pub, "start");
    const aw = 420;
    const ah = 525;
    const ax = align === "start" ? P : W - P - aw;
    const hb = hero(T, pub, ax, top, aw, ah, "square", align);
    head += hb.svg;
    cx = hb.box.x + hb.box.w / 2;
    cy = hb.box.y + hb.box.h / 2;
    const tx = align === "start" ? hb.box.x + hb.box.w + 36 : P;
    const tw = align === "start" ? W - P - tx : hb.box.x - 36 - P;
    let ty = top + 6;
    const cl = characterLines(T, pub, tx, ty, tw, 44, "start", { rarity: false, titleLines: 2, nameLines: 2 });
    head += cl.svg;
    ty += cl.h + 22;
    const b = bigTokens(T, pub, tx, ty, tw, 130, "start");
    head += b.svg;
    ty += b.h + (b.h ? 22 : 0);
    if (stats.length) {
      head += rule(T, tx, ty, tw);
      ty += 22;
      const fit = Math.max(1, Math.floor((top + ah - ty + ST.gapY) / (ST.label * 1.15 + ST.value * 1.02 + ST.gapY)) * 2);
      const s = statList(T, stats.slice(0, fit), tx, ty, tw, 2, ST);
      head += s.svg;
      ty += s.h;
    }
    y = Math.max(top + ah, ty) + 34;
  } else {
    if (pub.character && (pub.character.name || pub.character.title)) {
      const cl = characterLines(T, pub, P, y, IW, 56, "middle", { titleLines: 1 });
      head += cl.svg;
      y += cl.h + 18;
    }
    // a smaller number when the person's message needs the room below
    const b = bigTokens(T, pub, P, y, IW, firstMessage(pub) ? 180 : 250, "middle");
    head += b.svg;
    cy = y + b.h / 2;
    y += b.h + 30;
    if (stats.length) {
      head += rule(T, P, y, IW);
      y += 24;
      const s = statList(T, stats, P, y, IW, 2, { label: 21, value: 48, gapY: 22 });
      head += s.svg;
      y += s.h + 30;
    }
  }
  let body = background(T, pub.bg, W, H, seed, cx, cy) + wordmark(T, P, P + 46, 50, pub.year);
  body += `<text x="${P}" y="${P + 86}" font-family="${T.body}" font-weight="700" font-size="27" fill="${T.sub}">${esc(headline(pub))}</text>`;
  body += head;
  // the person's message comes before the impact strip (shown only when the whole message still fits under it) and the roast
  const msg = firstMessage(pub);
  const ms = msg && msg.length > 220 ? 22 : 24;
  const msgFull = msg ? messageBubble(T, msg, P, 0, IW, ms, 5).h : 0;
  const impH = 26 * 2.9 + 18;
  if (impact.length && y < H - 190 && (!msg || H - 100 - y - impH >= msgFull)) {
    const s = impactStrip(T, impact, P, y, IW, 26);
    body += s.svg;
    y += s.h + 18;
  }
  let room = H - 100 - y;
  if (msg && room > 70) {
    const m = messageBubble(T, msg, P, y, IW, ms, bubbleLines(room, ms, 5));
    body += m.svg;
    y += m.h + 18;
    room = H - 100 - y;
  }
  if (roast && room > 80) body += quoteBox(T, roast, P, y, IW, 27, Math.max(1, Math.min(3, Math.floor((room - 35) / 35))), T.a1).svg;
  body += footer(T, W, H, P, 24);
  return wrapSvg(W, H, body, `AI Wrapped ${pub.year}`);
}

function landscapeCard(pub, T) {
  const [W, H] = SIZES.landscape;
  const P = 44;
  const seed = seedOf(pub);
  const stats = statsOf(pub).slice(0, 3);
  const art = hasArt(pub);
  const align = art ? sideOf(pub, "start") : null;
  const aw = 400;
  const ah = H - 2 * P;
  let head = "";
  let left = P;
  let w = W - 2 * P;
  let cx = W / 2;
  if (art) {
    const ax = align === "start" ? P : W - P - aw;
    const hb = hero(T, pub, ax, P, aw, ah, "og", align);
    head += hb.svg;
    cx = hb.box.x + hb.box.w / 2;
    left = align === "start" ? hb.box.x + hb.box.w + 44 : P;
    w = align === "start" ? W - P - left : hb.box.x - 44 - P;
  }
  let body = background(T, pub.bg, W, H, seed, cx, H / 2) + head;
  body += wordmark(T, left, P + 38, 42, pub.year);
  body += `<text x="${left}" y="${P + 74}" font-family="${T.body}" font-weight="700" font-size="24" fill="${T.sub}">${esc(headline(pub))}</text>`;
  let y = P + 100;
  const c = pub.character ?? {};
  if (c.name) {
    const s = fitSize(c.name.toUpperCase(), w, 46, "display", 22);
    body += `<text x="${left}" y="${y + s}" font-family="${DISPLAY}" font-weight="900" font-size="${s}" ${accentText(T, T.a2, s)}>${esc(c.name.toUpperCase())}</text>`;
    y += s + 18;
  }
  const b = bigTokens(T, pub, left, y, w, art ? 150 : 180, "start");
  body += b.svg;
  y += b.h + 18;
  if (stats.length && y < H - 110) {
    body += rule(T, left, y, w);
    y += 18;
    body += statList(T, stats, left, y, w, stats.length, { label: 17, value: 36, gapY: 0 }).svg;
  }
  body += `<text x="${r(left + w)}" y="${H - 16}" text-anchor="end" font-family="${BODY}" font-size="20" fill="${T.sub}">genclass.dev/wrapped</text>`;
  return wrapSvg(W, H, body, `AI Wrapped ${pub.year}`);
}

function posterCard(pub, T) {
  const [W, H] = SIZES.poster;
  const P = 64;
  const seed = seedOf(pub);
  const c = pub.character ?? {};
  let body = background(T, pub.bg === "plain" ? "burst" : pub.bg, W, H, seed, W / 2, 520);
  body += `<rect x="24" y="24" width="${W - 48}" height="${H - 48}" fill="none" stroke="${T.ink}" stroke-width="6"/>`;
  body += wordmark(T, W / 2, P + 40, 44, pub.year, "middle");
  let y = P + 70;
  if (hasArt(pub)) {
    body += portrait(c.id, P, y, W - 2 * P, 800, "poster");
    y += 820;
  }
  if (c.name) {
    const s = fitSize(c.name.toUpperCase(), W - 2 * P, 96, "display", 40);
    body += `<text x="${W / 2}" y="${y + s}" text-anchor="middle" font-family="${DISPLAY}" font-weight="900" font-size="${s}" fill="${T.a2}" stroke="${T.ink}" stroke-width="3" paint-order="stroke">${esc(c.name.toUpperCase())}</text>`;
    y += s + 20;
  }
  const rc = rarityColor(pub);
  if (c.rarity && rc) {
    body += chip(T, W / 2, y + 26, c.rarity, rc, 26, "middle").svg;
    y += 56;
  }
  if (c.title) {
    const ls = wrapText(c.title, 32, W - 2 * P - 40, 2);
    body += lines(ls, W / 2, y + 30, 32, 42, `text-anchor="middle" font-family="${T.body}" font-weight="700" fill="${T.ink}"`);
    y += ls.length * 42 + 16;
  }
  if (c.catchphrase) {
    const ls = wrapText(`“${c.catchphrase}”`, 30, W - 2 * P - 80, 2);
    body += lines(ls, W / 2, y + 30, 30, 40, `text-anchor="middle" font-family="${T.body}" font-style="italic" fill="${T.sub}"`);
    y += ls.length * 40 + 16;
  }
  if (Array.isArray(c.stats) && c.stats.length && y < H - 260) {
    const st = c.stats.slice(0, 6);
    const cw = (W - 2 * P - 30) / 2;
    st.forEach((s, i) => {
      const x = P + (i % 2) * (cw + 30);
      const yy = y + 20 + Math.floor(i / 2) * 54;
      body += `<text x="${x}" y="${yy}" font-family="${T.body}" font-weight="800" font-size="22" letter-spacing="2" fill="${T.sub}">${esc(s.label.toUpperCase())}</text>`;
      body += `<rect x="${x}" y="${yy + 10}" width="${cw}" height="16" rx="8" fill="${T.panel}" stroke="${T.line}" stroke-width="2"/><rect x="${x}" y="${yy + 10}" width="${r((cw * s.value) / 100)}" height="16" rx="8" fill="${T.a1}"/>`;
    });
    y += 20 + Math.ceil(st.length / 2) * 54;
  }
  if (c.origin && y < H - 200) {
    const ls = wrapText(c.origin, 26, W - 2 * P, Math.max(1, Math.floor((H - 140 - y) / 36)));
    body += lines(ls, P, y + 36, 26, 36, `font-family="${T.body}" fill="${T.ink}"`);
  }
  body += footer(T, W, H, P, 26);
  return wrapSvg(W, H, body, c.name ?? `AI Wrapped ${pub.year}`);
}

function printCard(pub, T0) {
  // always on paper: a dark theme prints as the paper theme with the chosen accent
  const T = T0.dark ? { ...THEME_COLORS.paper, a1: T0.a1 === "#FFFFFF" ? THEME_COLORS.paper.a1 : T0.a1 } : T0;
  const [W, H] = SIZES.print;
  const P = 90;
  let body = `<rect width="${W}" height="${H}" fill="${T.bg === THEME_COLORS.dossier.bg ? T.bg : "#FFFFFF"}"/>`;
  body += `<text x="${P}" y="${P + 10}" font-family="${MONO}" font-size="20" letter-spacing="4" fill="${T.sub}">OFFICIAL RECORD · NOT ACTUAL MISCONDUCT · FOR ENTERTAINMENT</text>`;
  body += wordmark(T, P, P + 92, 64, pub.year);
  body += `<text x="${P}" y="${P + 142}" font-family="${T.body}" font-weight="700" font-size="32" fill="${T.ink}">${esc(headline(pub))}</text>`;
  body += `<line x1="${P}" y1="${P + 172}" x2="${W - P}" y2="${P + 172}" stroke="${T.ink}" stroke-width="4"/>`;
  let y = P + 220;
  const art = hasArt(pub);
  if (art) body += portrait(pub.character.id, W - P - 330, y - 30, 330, 410, "print");
  const colW = art ? W - 2 * P - 360 : W - 2 * P;
  if (pub.character) {
    const cl = characterLines(T, pub, P, y, colW, 48, "start");
    body += cl.svg;
    y += cl.h + 10;
  }
  if (typeof pub.stats?.tokens === "number") {
    const b = bigTokens(T, pub, P, y, colW, 170, "start");
    body += b.svg;
    y += b.h + 20;
  }
  y = Math.max(y, art ? P + 620 : y);
  const row = (k, v, yy) => `<text x="${P}" y="${yy}" font-family="${T.body}" font-size="28" fill="${T.sub}">${esc(k)}</text><text x="${W - P}" y="${yy}" text-anchor="end" font-family="${T.body}" font-weight="800" font-size="28" fill="${T.ink}">${esc(v)}</text><line x1="${P}" y1="${yy + 16}" x2="${W - P}" y2="${yy + 16}" stroke="${T.line}" stroke-width="2"/>`;
  const sect = (t, yy) => `<text x="${P}" y="${yy}" font-family="${MONO}" font-weight="700" font-size="22" letter-spacing="3" fill="${T.a1}">${esc(t)}</text>`;
  const stats = statsOf(pub);
  const impact = impactOf(pub);
  const msg = firstMessage(pub);
  const MSG = { size: 28, lh: 38, max: 4 };
  const msgLines = msg ? wrapText(`“${msg}”`, MSG.size, (W - 2 * P) * 0.92, MSG.max) : [];
  const msgH = msg ? 46 + msgLines.length * MSG.lh + 30 : 0;
  const invoiceH = impact.length ? 46 + impact.length * 50 + 50 : 0;
  const end = H - 150; // the last text line ends above the footer
  // a shared message makes room for itself: when one row per stat would leave it no room, the stats go in a grid
  const grid = !!msg && stats.length > 0 && y + 46 + stats.length * 50 + 20 + invoiceH + msgH > end;
  if (stats.length) {
    body += sect("USAGE", y);
    y += 46;
    if (grid) {
      const s = statList(T, stats, P, y, W - 2 * P, 3, { label: 18, value: 34, gapY: 18 });
      body += s.svg;
      y += s.h + 56;
    } else {
      for (const s of stats) {
        body += row(s.label, s.value, y);
        y += 50;
      }
      y += 20;
    }
  }
  if (impact.length) {
    body += sect("THE INVOICE (ESTIMATES)", y);
    y += 46;
    for (const s of impact) {
      body += row(s.label, s.range ? `${s.value} (${s.range})` : s.value, y);
      y += 50;
    }
    body += `<text x="${P}" y="${y + 4}" font-family="${T.body}" font-size="20" fill="${T.sub}">Ranges from published measurements; method and sources at genclass.dev/wrapped#method.</text>`;
    y += 50;
  }
  // as many lines as fit above the footer; a cut message ends with …
  const fit = msg ? Math.min(msgLines.length, Math.floor((end - 8 - y - 46) / MSG.lh) + 1) : 0;
  if (msg && fit >= Math.min(2, msgLines.length)) {
    body += sect("IN THEIR OWN WORDS", y);
    y += 46;
    const ls = fit < msgLines.length ? wrapText(`“${msg}”`, MSG.size, (W - 2 * P) * 0.92, fit) : msgLines;
    body += lines(ls, P, y, MSG.size, MSG.lh, `font-family="${T.body}" font-weight="700" fill="${T.ink}"`);
    y += ls.length * MSG.lh + 30;
  }
  const items = [...(pub.achievements ?? []).map((a) => `${a.title}: ${a.text}`), ...(pub.roasts ?? []).map((x) => x.text)];
  if (pub.verdict) items.push(`Verdict: ${pub.verdict}`);
  if (items.length && y < H - 220) {
    body += sect("FINDINGS", y);
    y += 44;
    for (const it of items) {
      const ls = wrapText(it, 26, W - 2 * P - 30, 3);
      if (y + ls.length * 36 > H - 140) break;
      body += `<text x="${P}" y="${y}" font-family="${T.body}" font-size="26" fill="${T.a1}">▪</text>${lines(ls, P + 30, y, 26, 36, `font-family="${T.body}" fill="${T.ink}"`)}`;
      y += ls.length * 36 + 14;
    }
  }
  body += footer(T, W, H, P, 26);
  return wrapSvg(W, H, body, `AI Wrapped ${pub.year} report`);
}

/**
 * One roast, one achievement or one of the person's approved messages on its own square card.
 * `kind`: "roast" | "achievement" | "quote" (pub.insights.quotes); `index` into that list.
 */
export function renderSingle(pub, kind, index = 0) {
  const T = THEME_COLORS[pub.theme] ?? THEME_COLORS.arcade;
  const [W, H] = SIZES.single;
  const P = 70;
  const item = kind === "achievement" ? pub.achievements?.[index] : kind === "quote" ? pub.insights?.quotes?.[index] : pub.roasts?.[index];
  if (!item) return null;
  let body = background(T, pub.bg, W, H, seedOf(pub) + index, W / 2, H / 2);
  body += wordmark(T, P, P + 44, 46, pub.year);
  const label = kind === "achievement" ? "ACHIEVEMENT UNLOCKED" : kind === "quote" ? "AN ACTUAL MESSAGE" : "FROM THE WALL OF SHAME";
  body += chip(T, P, P + 120, label, kind === "achievement" ? T.a4 : kind === "quote" ? T.a2 : T.a1, 24).svg;
  const text = kind === "quote" ? `“${item.text}”` : item.text;
  let y = P + 200;
  if (kind === "achievement" && item.title) {
    const ls = wrapText(item.title.toUpperCase(), 72, W - 2 * P, 3, "display");
    body += lines(ls, P, y + 64, 72, 82, `font-family="${DISPLAY}" font-weight="900" ${accentText(T, T.a2, 72)}`);
    y += ls.length * 82 + 40;
  }
  const size = text.length > 230 ? 40 : text.length > 180 ? 44 : text.length > 110 ? 52 : 62;
  const lh = size * 1.25;
  // the text ends above the character in the corner (or the footer); what does not fit is cut with …
  const limit = hasArt(pub) ? H - P - 340 : H - P - 70;
  const fit = Math.max(1, Math.min(8, Math.floor((limit - y - lh) / lh) + 1));
  // set at weight 800, which runs about an eighth wider than textWidth guesses: wrap with that room to spare
  const ls = wrapText(text, size, (W - 2 * P) * 0.85, fit);
  body += lines(ls, P, y + size, size, lh, `font-family="${T.body}" font-weight="800" fill="${T.ink}"`);
  if (hasArt(pub)) body += portrait(pub.character.id, W - P - 220, H - P - 330, 220, 275, `single${index}`);
  body += footer(T, W, H, P, 26);
  return wrapSvg(W, H, body, label);
}

/** A versus card for two public artifacts: both characters and the stats both people shared, side by side. */
export function renderVersus(a, b, { format = "landscape" } = {}) {
  const T = THEME_COLORS.arcade;
  const [W, H] = format === "square" ? SIZES.square : SIZES.landscape;
  const P = 40;
  const nameA = (a.character?.name ?? a.name ?? "Player one").replace(/^The /i, "THE ").toUpperCase();
  const nameB = (b.character?.name ?? b.name ?? "Player two").replace(/^The /i, "THE ").toUpperCase();
  let body = background(T, "burst", W, H, seedOf(a) ^ seedOf(b), W / 2, H / 2);
  const shared = Object.keys(STAT_FORMAT).filter((k) => a.stats?.[k] !== undefined && b.stats?.[k] !== undefined).slice(0, format === "square" ? 6 : 4);
  const artW = format === "square" ? 300 : 280;
  const artY = format === "square" ? 150 : 90;
  if (a.character?.id) body += portrait(a.character.id, P - 10, artY, artW, artW * 1.25, "va");
  if (b.character?.id) body += `<g transform="translate(${W} 0) scale(-1 1)">${portrait(b.character.id, P - 10, artY, artW, artW * 1.25, "vb")}</g>`;
  const title = `${nameA} VS. ${nameB}`;
  const ts = fitSize(title, W - 2 * P, 46, "display", 20);
  body += `<text x="${W / 2}" y="${P + ts}" text-anchor="middle" font-family="${DISPLAY}" font-weight="900" font-size="${ts}" fill="${T.a2}" stroke="#000" stroke-width="2" paint-order="stroke">${esc(title)}</text>`;
  const cx = W / 2;
  const cw = W - 2 * (artW + P);
  let y = P + ts + (format === "square" ? 80 : 40);
  for (const k of shared) {
    const [label, f] = STAT_FORMAT[k];
    const va = a.stats[k];
    const vb = b.stats[k];
    const numeric = typeof va === "number" && typeof vb === "number" && k !== "peakHour";
    const winA = numeric && va > vb;
    const winB = numeric && vb > va;
    body += `<text x="${cx}" y="${y}" text-anchor="middle" font-family="${BODY}" font-weight="800" font-size="18" letter-spacing="2" fill="${T.sub}">${esc(label.toUpperCase())}</text>`;
    body += `<text x="${cx - 24}" y="${y + 40}" text-anchor="end" font-family="${DISPLAY}" font-weight="900" font-size="32" fill="${winA ? T.a4 : T.ink}">${esc(f(va))}</text>`;
    body += `<text x="${cx + 24}" y="${y + 40}" font-family="${DISPLAY}" font-weight="900" font-size="32" fill="${winB ? T.a4 : T.ink}">${esc(f(vb))}</text>`;
    body += `<text x="${cx}" y="${y + 38}" text-anchor="middle" font-family="${DISPLAY}" font-size="20" fill="${T.a1}">vs</text>`;
    y += format === "square" ? 104 : 82;
    if (y > H - 60) break;
  }
  if (!shared.length) body += `<text x="${cx}" y="${H / 2}" text-anchor="middle" font-family="${BODY}" font-size="24" fill="${T.sub}">No stat that both of you shared.</text>`;
  void cw;
  body += `<text x="${W - P}" y="${H - 18}" text-anchor="end" font-family="${BODY}" font-size="20" fill="${T.sub}">genclass.dev/wrapped</text>`;
  return wrapSvg(W, H, body, title);
}

/** A character's display name and rarity colour, for places that only have its id. */
export function characterLabel(id) {
  const c = CHARACTER_BY_ID[id];
  return c ? { name: c.name, color: RARITY[c.rarity]?.color ?? "#999" } : null;
}
