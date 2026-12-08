// Pictures for genclass.dev/wrapped (the landing page): the sample year's story card and a row of characters, as SVG
// files. Everything comes from the made-up sample year (web/data.mjs sampleData), never from a real person's data.
//
// Usage: node scripts/site-assets.mjs <output dir>   (genclass-site: site/scripts/wrapped.sh writes public/wrapped/art)

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sampleData } from "../src/web/data.mjs";
import { buildWrapped } from "../src/core/index.mjs";
import { buildPublic, defaultSelection, validatePublic } from "../src/core/share.mjs";
import { renderCard } from "../src/core/cards.mjs";
import { characterSvg } from "../src/core/art/characters.mjs";
import { CHARACTER_BY_ID, RARITY } from "../src/core/characters.mjs";

const out = process.argv[2];
if (!out) {
  console.error("usage: node scripts/site-assets.mjs <output dir>");
  process.exit(1);
}
mkdirSync(out, { recursive: true });

const view = buildWrapped(sampleData(2026), { intensity: "cook" });
const pub = validatePublic(buildPublic(view, defaultSelection(view))).value;
writeFileSync(join(out, "sample-story.svg"), renderCard(pub, "story"));
writeFileSync(join(out, "sample-square.svg"), renderCard({ ...pub, theme: "tabloid" }, "square"));

// one character per rarity and a few more, so the row shows the range
const ROW = ["prompt-goblin", "midnight-menace", "caps-lock-tyrant", "hallucination-hunter", "streak-monk", "gpu-whisperer", "token-cartel-boss", "silicon-emperor"];
const meta = [];
for (const id of ROW) {
  const c = CHARACTER_BY_ID[id];
  if (!c) throw new Error(`no character ${id}`);
  writeFileSync(join(out, `char-${id}.svg`), characterSvg(id, { size: 400, uid: id }));
  meta.push({ id, name: c.name, rarity: RARITY[c.rarity]?.label ?? c.rarity });
}
writeFileSync(join(out, "characters.json"), `${JSON.stringify(meta, null, 2)}\n`);
writeFileSync(join(out, "promo.svg"), promo());
console.log(`${ROW.length + 3} pictures in ${out}`);

/** The landing page's link preview (1200 x 630): three characters, the name and the command. No numbers. */
function promo() {
  const W = 1200;
  const H = 630;
  const DISPLAY = "'Arial Black','Helvetica Neue',Impact,system-ui,sans-serif";
  const MONO = "'SF Mono',Menlo,Consolas,monospace";
  let burst = "";
  for (let i = 0; i < 28; i += 2) {
    const a0 = (i / 28) * Math.PI * 2;
    const a1 = ((i + 1) / 28) * Math.PI * 2;
    const R = 1400;
    burst += `<path d="M900 330L${(900 + R * Math.cos(a0)).toFixed(1)} ${(330 + R * Math.sin(a0)).toFixed(1)}L${(900 + R * Math.cos(a1)).toFixed(1)} ${(330 + R * Math.sin(a1)).toFixed(1)}Z" fill="#2C1475" opacity=".6"/>`;
  }
  const art = (id, x, y, w) => {
    const inner = characterSvg(id, { size: 400, uid: `p-${id}` }).replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
    const h = w * 1.25;
    return `<rect x="${x + 10}" y="${y + 10}" width="${w}" height="${h}" rx="${w * 0.06}" fill="#000"/><clipPath id="c-${id}"><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${w * 0.06}"/></clipPath><g clip-path="url(#c-${id})"><svg x="${x}" y="${y}" width="${w}" height="${h}" viewBox="0 0 400 500">${inner}</svg></g><rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${w * 0.06}" fill="none" stroke="#000" stroke-width="5"/>`;
  };
  const word = "AI WRAPPED 2026";
  const cols = ["#FF4D8D", "#FFB627", "#3FA9FF", "#5BD46A"];
  const spans = [...word].map((ch, i) => (ch === " " ? " " : `<tspan fill="${cols[i % 4]}">${ch}</tspan>`)).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="GenClass AI Wrapped 2026">
<rect width="${W}" height="${H}" fill="#160B3A"/>${burst}
<g transform="rotate(-6 760 330)">${art("midnight-menace", 640, 120, 230)}</g>
<g transform="rotate(5 1040 330)">${art("token-cartel-boss", 930, 110, 230)}</g>
<g>${art("vibe-coding-warlord", 780, 90, 270)}</g>
<text x="64" y="128" font-family="${DISPLAY}" font-weight="900" font-size="64" letter-spacing="2">${spans}</text>
<text font-family="${DISPLAY}" font-weight="900" font-size="54" fill="#FFFFFF"><tspan x="64" y="232">YOUR AI ADDICTION,</tspan><tspan x="64" y="296">PROFESSIONALLY</tspan><tspan x="64" y="360">DOCUMENTED.</tspan></text>
<rect x="64" y="420" width="500" height="76" rx="14" fill="#000" opacity=".55"/><rect x="64" y="420" width="500" height="76" rx="14" fill="none" stroke="#FFB627" stroke-width="3"/>
<text x="92" y="470" font-family="${MONO}" font-size="34" fill="#FFFFFF"><tspan fill="#FFB627">$ </tspan>npx genclass wrapped</text>
<text x="64" y="572" font-family="'Avenir Next','Helvetica Neue',system-ui,sans-serif" font-weight="600" font-size="26" fill="#CFC4FF">genclass.dev/wrapped</text>
</svg>`;
}
