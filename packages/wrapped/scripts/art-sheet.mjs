// Art sheet: one HTML page with every character (full, silhouette, two badge sizes) and every witness, with names,
// rarities and unlock rules, so a person can review the whole cast in a browser.
//
// Usage: node packages/wrapped/scripts/art-sheet.mjs [outDir]   (writes <outDir>/art-sheet.html; default: cwd)
// Invariants: reads only the core modules; writes one file; no network.

import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CHARACTERS, RARITY } from "../src/core/characters.mjs";
import { characterBadge, characterSvg } from "../src/core/art/characters.mjs";
import { WITNESSES, witnessSvg } from "../src/core/art/witnesses.mjs";

const outDir = resolve(process.argv[2] ?? process.cwd());
mkdirSync(outDir, { recursive: true });

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const kb = (s) => `${(s.length / 1024).toFixed(1)} KB`;
const order = Object.keys(RARITY);
const cast = [...CHARACTERS].sort((a, b) => order.indexOf(b.rarity) - order.indexOf(a.rarity));

let total = 0;
const cards = cast
  .map((c) => {
    const full = characterSvg(c.id, { size: 300 });
    const sil = characterSvg(c.id, { size: 120, mode: "silhouette" });
    const b96 = characterBadge(c.id, { size: 96 });
    const b48 = characterBadge(c.id, { size: 48, uid: "small" });
    total += full.length + sil.length + b96.length;
    const r = RARITY[c.rarity];
    return `<article class="card" style="--r:${r.color};--bg:${c.palette.bg}">
  <div class="art">${full}<div class="side">${sil}${b96}${b48}</div></div>
  <h2>${esc(c.name)}</h2>
  <p class="meta"><b style="color:${r.color}">${esc(r.label)}</b> · ${esc(c.class)} · entrance: ${esc(c.entrance)} · ${kb(full)}</p>
  <p class="rule">${esc(c.rarityRule)}</p>
  <p class="quote">"${esc(c.catchphrase)}"</p>
</article>`;
  })
  .join("\n");

const witnesses = WITNESSES.map((w) => {
  const s = witnessSvg(w.id, { size: 200 });
  total += s.length;
  return `<article class="wit">${s}<h3>${esc(w.name)}</h3><p>${esc(w.role)}</p><p class="meta">${esc(w.id)} · ${kb(s)}</p></article>`;
}).join("\n");

const legend = order.map((k) => `<span style="color:${RARITY[k].color}">${RARITY[k].label}: ${CHARACTERS.filter((c) => c.rarity === k).length}</span>`).join(" · ");

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>GenClass AI Wrapped: the cast</title>
<style>
body{margin:0;background:#0E0D14;color:#ECEAF4;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
header{padding:28px 32px 8px}h1{margin:0 0 6px;font-size:26px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(460px,1fr));gap:18px;padding:18px 32px}
.card{background:#17151F;border:2px solid #24212F;border-top:4px solid var(--r);padding:14px}
.art{display:flex;gap:10px;align-items:flex-start}.side{display:flex;flex-direction:column;gap:8px;align-items:flex-start}
h2{margin:10px 0 2px;font-size:18px}.meta{margin:0;color:#A7A3B8;font-size:12px}.rule{margin:6px 0 2px}.quote{margin:0;color:#C9C5DA;font-style:italic}
.wits{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:18px;padding:18px 32px 40px}
.wit{background:#17151F;border:2px solid #24212F;padding:12px}.wit h3{margin:8px 0 2px;font-size:15px}.wit p{margin:0 0 4px;font-size:12px;color:#C9C5DA}
</style></head><body>
<header><h1>GenClass AI Wrapped: the cast</h1><p>${CHARACTERS.length} characters (${legend}) and ${WITNESSES.length} witnesses. Total SVG on this page: ${(total / 1024).toFixed(0)} KB.</p></header>
<section class="grid">
${cards}
</section>
<header><h1>Witnesses for the Wall of Shame</h1></header>
<section class="wits">
${witnesses}
</section>
</body></html>
`;

const file = join(outDir, "art-sheet.html");
writeFileSync(file, html);
console.log(`wrote ${file} (${CHARACTERS.length} characters, ${WITNESSES.length} witnesses, ${(html.length / 1024).toFixed(0)} KB)`);
