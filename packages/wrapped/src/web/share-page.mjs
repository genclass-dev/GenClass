// genclass.dev/wrapped/s/<id>: a published card. The server already drew it (SVG in the HTML, from the validated
// public artifact); this script adds the format switch, the download, the share sheet and "compare with mine". It
// reads only the public artifact embedded in the page, which is everything the page knows.

import { h, toast, download, copyText } from "./dom.mjs";
import { svgToPng } from "./raster.mjs";
import { renderCard, renderSingle, FORMAT_LABELS } from "../core/cards.mjs";
import { validatePublic } from "../core/share.mjs";

const el = document.getElementById("gw-pub");
const holder = document.getElementById("gw-card");
const tools = document.getElementById("gw-tools");
const id = document.body.dataset.share;

if (el && holder && tools) {
  const v = validatePublic(JSON.parse(el.textContent || "null"));
  if (v.ok) init(v.value);
}

function init(pub) {
  let fmt = pub.format;
  const formats = ["story", "square", "portrait", "landscape", ...(pub.character?.art ? ["poster"] : []), "print"];
  const sel = h("div.fmt", { role: "radiogroup", "aria-label": "Card format" }, formats.map((f) => h("button.mini", { type: "button", role: "radio", "aria-checked": String(f === fmt), onclick: (e) => {
    fmt = f;
    holder.innerHTML = renderCard(pub, fmt);
    sel.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b === e.currentTarget)));
  } }, FORMAT_LABELS[f] ?? f)));
  const name = () => `ai-wrapped-${pub.year}-${fmt}.png`;
  const dl = h("button.big-btn", { type: "button", onclick: async (e) => {
    e.currentTarget.disabled = true;
    try {
      download(await svgToPng(renderCard(pub, fmt)), name());
    } catch (err) {
      toast(err.message);
    }
    e.currentTarget.disabled = false;
  } }, "Download");
  const share = h("button.ghost", { type: "button", onclick: async () => {
    const url = location.href.split("#")[0];
    try {
      if (navigator.share) await navigator.share({ url, title: document.title });
      else toast((await copyText(url)) ? "Link copied." : "Could not copy.");
    } catch {}
  } }, "Share link");
  const singles = [...(pub.insights?.quotes ?? []).map((q, i) => ["quote", i, q.text]), ...(pub.roasts ?? []).map((r, i) => ["roast", i, r.text]), ...(pub.achievements ?? []).map((a, i) => ["achievement", i, a.title])];
  tools.replaceChildren(
    sel,
    h("div.actions", dl, share, h("a.ghost", { href: `/wrapped/me?vs=${encodeURIComponent(id)}` }, "Compare with mine")),
    singles.length ? h("details.singles", h("summary", "Single cards"), h("ul", singles.map(([k, i, t]) => h("li", h("span", t), h("button.mini", { type: "button", onclick: async () => {
      try {
        download(await svgToPng(renderSingle(pub, k, i)), `ai-wrapped-${k}-${i + 1}.png`);
      } catch (err) {
        toast(err.message);
      }
    } }, "Download"))))) : null,
  );
}
