// The sharing studio: checkboxes on one side, the live card on the other. The preview is drawn from the exact public
// artifact that Publish would send (buildPublic -> validatePublic -> renderCard), so what you see is what is shared.
//
// Invariants:
// - Personal insights (quotes, topics, phrases, project names, conversation awards, Wall of Shame items) start off and
//   are only ever on because the person ticked them; a quote is selectable only after its exact text was approved.
// - Download never publishes. Publish, Update and Revoke are the only network calls, each on a press.
// - No ranking or percentile is offered: comparisons are only with a friend's own published card.

import { h, toast, download, copyText } from "./dom.mjs";
import { svgToPng } from "./raster.mjs";
import { sfx } from "./sound.mjs";
import { myShares, publish, update, revoke, forget, fetchShare } from "./publish.mjs";
import * as F from "../core/format.mjs";
import { renderCard as drawCard, renderSingle, renderVersus, stampSample, insightsHtml, THEME_COLORS, FORMAT_LABELS } from "../core/cards.mjs";
import { STATS, IMPACT, CHARACTER_PARTS, PRESETS, THEMES, BACKGROUNDS, FORMATS, CHAR_POSITIONS, buildPublic, validatePublic, defaultSelection, describePublic } from "../core/share.mjs";

const THEME_LABEL = { arcade: "Arcade", tabloid: "Tabloid", dossier: "Dossier", midnight: "Midnight", riso: "Riso", paper: "Paper" };
const BG_LABEL = { burst: "Burst", grid: "Grid", halftone: "Halftone", stars: "Stars", plain: "Plain" };
const POS_LABEL = { hero: "Centre stage", left: "Left", right: "Right", hidden: "Hidden" };

const clone = (x) => JSON.parse(JSON.stringify(x));

/**
 * Open the studio over the story. ctx: { view, approved: Set, favs: Set, vs?: string (a friend's link id), close() }.
 */
export function openStudio(root, ctx) {
  const view = ctx.view;
  // the made-up sample year: every picture carries a SAMPLE DATA band and nothing can be published
  const isSample = !!view.data?.sample;
  const renderCard = (pub, f) => (isSample ? stampSample(drawCard(pub, f)) : drawCard(pub, f));
  let sel = clone(ctx.sel ?? defaultSelection(view));
  let editing = null; // a published entry being edited
  let pending = 0;
  let uid = 0;

  const preview = h("div.pv-card", { role: "img", "aria-label": "Card preview" });
  const sizeNote = h("p.pv-note");
  // the personal picks: the cards leave them out, the published page shows them next to the card
  const said = h("div.pv-said");
  const presetRow = h("div.presets", { role: "radiogroup", "aria-label": "Presets" });
  const form = h("div.ctl-body");
  const versions = h("div.versions");
  const status = h("p.pub-status", { role: "status" });
  const vsBox = h("div.vs");

  const pubNow = () => {
    const raw = buildPublic(view, sel, { approvedQuotes: [...ctx.approved] });
    const v = validatePublic(raw);
    return v.ok ? v.value : null;
  };

  function draw() {
    const pub = pubNow();
    if (!pub) {
      preview.textContent = "This selection is too large to share. Turn something off.";
      said.replaceChildren();
      return;
    }
    preview.innerHTML = renderCard(pub, sel.format);
    const picks = insightsHtml(pub);
    said.innerHTML = picks ? `<p class="pv-note">Shown on your page next to the card:</p>${picks}` : "";
    const bytes = JSON.stringify(pub).length;
    sizeNote.textContent = `${FORMAT_LABELS[sel.format] ?? sel.format} · ${Object.keys(pub.stats ?? {}).length} stats · ${bytes.toLocaleString("en-US")} bytes would be public`;
    presetRow.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.p === sel.preset)));
    if (ctx.vsPub) drawVs(pub);
  }

  const changed = () => {
    sel.preset = "custom";
    draw();
  };

  // ---------- controls ----------
  const check = (label, on, set, extra) => {
    const id = `c${++uid}`;
    return h("label.chk", { for: id }, h("input", { id, type: "checkbox", checked: on, onchange: (e) => (set(e.target.checked), changed()) }), h("span.cl", label), extra ? h("span.cv", extra) : null);
  };
  const toggleIn = (list, key, on) => {
    const s = new Set(list);
    if (on) s.add(key);
    else s.delete(key);
    return [...s];
  };
  const group = (title, kids, { note, open = true, cls = "" } = {}) => h(`details.grp${cls}`, { open }, h("summary", title), note ? h("p.grp-note", note) : null, kids);

  function build() {
    const sv = (st) => {
      const v = st.get(view);
      if (v === null || v === undefined) return null;
      if (typeof v === "number") return st.key === "peakHour" ? F.fmtHour(v) : st.key === "lateShare" ? `${v}%` : st.key === "longestSession" ? F.fmtDuration(v) : F.fmtTokens(v);
      return String(v);
    };
    const statRows = STATS.filter((st) => sv(st) !== null).map((st) => check(st.label, sel.stats.includes(st.key), (on) => (sel.stats = toggleIn(sel.stats, st.key, on)), sv(st)));
    const impactRows = IMPACT.map((st) => {
      const v = st.get(view);
      if (v === null || v === undefined) return h("p.chk.off", `${st.label}: not enough data to estimate`);
      const txt = st.key === "cost" ? F.fmtMoney(v) : st.key === "water" ? `${F.fmtNum(Math.round(v.mid))} L` : st.key === "energy" ? `${F.fmtNum(Math.round(v.mid))} kWh` : `${F.fmtNum(Math.round(v.mid))} kg`;
      return check(st.label, sel.impact.includes(st.key), (on) => (sel.impact = toggleIn(sel.impact, st.key, on)), txt);
    });
    const charRows = CHARACTER_PARTS.map((p) => check(p.label, sel.character.includes(p.key), (on) => (sel.character = toggleIn(sel.character, p.key, on))));
    const achRows = view.achievements.map((a) => check(a.title, sel.achievements.includes(a.id), (on) => (sel.achievements = toggleIn(sel.achievements, a.id, on)), a.text));
    const safeRoasts = view.roasts.filter((r) => !r.personal).slice(0, 14);
    const roastRows = safeRoasts.map((r) => check(r.text, sel.roasts.includes(r.id), (on) => (sel.roasts = toggleIn(sel.roasts, r.id, on))));
    const verdictRow = view.verdict ? check(`The verdict: ${view.verdict}`, !!sel.verdict, (on) => (sel.verdict = on)) : null;

    // personal insights
    const ins = sel.insights;
    const approvedQuotes = view.quotes.filter((q) => ctx.approved.has(q.id));
    const quoteRows = view.quotes.slice(0, 12).map((q) => {
      if (!ctx.approved.has(q.id)) {
        return h("div.chk.q-unapproved", h("span.cl", `“${q.text}”`), h("button.mini", { type: "button", onclick: () => {
          ctx.approved.add(q.id);
          rebuild();
          toast("Approved. Tick it to share it on your page.");
        } }, "Approve this exact text"));
      }
      return check(`“${q.text}”`, ins.quotes.includes(q.id), (on) => (ins.quotes = toggleIn(ins.quotes, q.id, on)));
    });
    const persRoasts = view.roasts.filter((r) => r.personal).slice(0, 6).map((r) => check(r.text, sel.roasts.includes(r.id), (on) => (sel.roasts = toggleIn(sel.roasts, r.id, on))));
    const s = view.s;
    const insightRows = [
      view.quotes.length ? h("div.sub", h("b", "Your messages"), approvedQuotes.length ? null : h("p.grp-note", "Approve a message's exact text before it can be shared."), quoteRows) : null,
      s.topics?.length ? check("What you talked about", ins.topics, (on) => (ins.topics = on), s.topics.slice(0, 4).map((t) => t.k).join(", ")) : null,
      s.topPhrases?.length ? check("Your favourite phrases", ins.phrases, (on) => (ins.phrases = on), s.topPhrases.slice(0, 3).map((p) => (Array.isArray(p) ? p[0] : p)).join(", ")) : null,
      s.projects?.length ? check("Project names", ins.projects, (on) => (ins.projects = on), s.projects.slice(0, 3).map((p) => p.name).join(", ")) : null,
      view.awards.length ? h("div.sub", h("b", "Awards"), view.awards.slice(0, 10).map((a) => check(`${a.title}: ${a.text}`, ins.awards.includes(a.id), (on) => (ins.awards = toggleIn(ins.awards, a.id, on))))) : null,
      view.shame.length ? h("div.sub", h("b", "Wall of Shame"), [...view.shame].sort((a, b) => Number(ctx.favs.has(b.id)) - Number(ctx.favs.has(a.id))).slice(0, 12).map((x) => check(`${ctx.favs.has(x.id) ? "★ " : ""}${x.text}`, ins.shame.includes(x.id), (on) => (ins.shame = toggleIn(ins.shame, x.id, on))))) : null,
      persRoasts.length ? h("div.sub", h("b", "Roasts that repeat your words"), persRoasts) : null,
    ].filter(Boolean);

    // look
    const radios = (name, list, labels, cur, set, swatch) => h("div.radios", { role: "radiogroup", "aria-label": name }, list.map((k) => h("label.radio", { class: cur === k ? "on" : "" }, h("input", { type: "radio", name, value: k, checked: cur === k, onchange: () => (set(k), rebuildLook(true)) }), swatch ? swatch(k) : null, h("span", labels[k] ?? k))));
    const look = h("div.look");
    function rebuildLook(touched = false) {
      if (touched) changed();
      look.replaceChildren(
        h("b", "Format"), radios("format", FORMATS, FORMAT_LABELS, sel.format, (k) => (sel.format = k)),
        h("b", "Theme"), radios("theme", THEMES, THEME_LABEL, sel.theme, (k) => (sel.theme = k), (k) => h("i.swatch", { style: { background: `linear-gradient(135deg, ${THEME_COLORS[k].bg} 50%, ${THEME_COLORS[k].a1} 50%)` } })),
        h("b", "Background"), radios("bg", BACKGROUNDS, BG_LABEL, sel.bg, (k) => (sel.bg = k)),
        h("b", "Character position"), radios("charPos", CHAR_POSITIONS, POS_LABEL, sel.charPos, (k) => (sel.charPos = k)),
      );
    }
    rebuildLook();

    const nameIn = h("input.name", { type: "text", maxlength: "40", placeholder: "Your name or handle", value: sel.name ?? "", disabled: sel.anonymous, "aria-label": "Display name", oninput: (e) => ((sel.name = e.target.value), draw()) });
    const anon = h("input", { id: "c-anon", type: "checkbox", checked: sel.anonymous, onchange: (e) => ((sel.anonymous = e.target.checked), (nameIn.disabled = e.target.checked), draw()) });
    const who = h("div.who", nameIn, h("label.chk", { for: "c-anon" }, anon, h("span.cl", "Anonymous")));

    form.replaceChildren(
      group("Who is this", who),
      group("Usage stats", statRows),
      group("Money and the planet", impactRows, { note: "Estimates with ranges; the method is on the page people see." }),
      group("Character", charRows),
      achRows.length ? group("Achievements", achRows, { open: false }) : null,
      roastRows.length || verdictRow ? group("Roasts", [roastRows, verdictRow], { open: false }) : null,
      insightRows.length ? group("Personal insights (off by default)", insightRows, { open: false, cls: ".personal", note: "These come from what you typed. Each one is shown publicly only if you tick it here." }) : null,
      group("Look", look),
    );
  }

  function rebuild() {
    build();
    draw();
  }

  for (const [k, p] of Object.entries(PRESETS)) {
    presetRow.append(h("button.preset", { type: "button", role: "radio", "data-p": k, "aria-checked": "false", title: p.blurb, onclick: () => {
      const keepName = { name: sel.name, anonymous: sel.anonymous };
      sel = { ...clone(p.make(view)), ...keepName };
      sel.preset = k;
      sfx("pop");
      rebuild();
    } }, h("b", p.label), h("small", p.blurb)));
  }
  presetRow.append(h("button.preset.custom", { type: "button", role: "radio", "data-p": "custom", "aria-checked": "false", onclick: () => toast("Custom is whatever you tick on the left.") }, h("b", "Custom"), h("small", "Your own mix")));

  // ---------- actions ----------
  const busy = async (btn, fn) => {
    if (pending) return;
    pending++;
    btn.disabled = true;
    try {
      await fn();
    } catch (e) {
      if (e?.name !== "AbortError") toast(e.message || "Something went wrong.");
    } finally {
      pending--;
      btn.disabled = false;
    }
  };
  const fileName = () => `ai-wrapped-${view.year}-${sel.format}.png`;
  const pngs = async (pub) => [await svgToPng(renderCard(pub, sel.format)), await svgToPng(renderCard(pub, "landscape"))];

  const dl = h("button.big-btn", { type: "button", onclick: (e) => busy(e.currentTarget, async () => {
    const pub = pubNow();
    download(await svgToPng(renderCard(pub, sel.format)), fileName());
    sfx("pop");
  }) }, "Download PNG");
  const shareBtn = h("button.ghost", { type: "button", onclick: (e) => busy(e.currentTarget, async () => {
    const pub = pubNow();
    const file = new File([await svgToPng(renderCard(pub, sel.format))], fileName(), { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: view.captions?.[0]?.text ?? "My year in AI." });
    else download(file, fileName()), toast("Your browser cannot share files, so it was downloaded instead.");
  }) }, "Share image");
  const pubBtn = h("button.big-btn.pub", { type: "button", onclick: (e) => busy(e.currentTarget, async () => {
    const pub = pubNow();
    status.textContent = editing ? "Updating your link..." : "Publishing...";
    const [card, og] = await pngs(pub);
    const label = `${PRESETS[sel.preset]?.label ?? "Custom"}, ${FORMAT_LABELS[sel.format]}`;
    const entry = editing ? await update(editing, pub, card, og, { label, sel: clone(sel) }) : await publish(pub, card, og, { label, sel: clone(sel) });
    editing = entry;
    pubBtn.textContent = "Update link";
    status.replaceChildren("Live at ", h("a", { href: entry.url, target: "_blank", rel: "noopener" }, entry.url.replace(/^https?:\/\//, "")), " ", h("button.mini", { type: "button", onclick: async () => toast((await copyText(entry.url)) ? "Link copied." : "Could not copy.") }, "Copy"));
    sfx("fanfare");
    drawVersions();
  }) }, "Publish link");
  if (isSample) {
    pubBtn.disabled = true;
    pubBtn.classList.add("never");
    pubBtn.title = "The sample year is made up, so it cannot be published";
    status.textContent = "This is the made-up sample year: its pictures say so, and it cannot be published. Run npx genclass wrapped for your own.";
  }
  const showJson = h("details.json", h("summary", "See exactly what is public"), h("pre"));
  showJson.addEventListener("toggle", () => {
    if (showJson.open) showJson.querySelector("pre").textContent = JSON.stringify(pubNow(), null, 2);
  });

  function drawVersions() {
    const list = myShares();
    if (!list.length) return versions.replaceChildren();
    versions.replaceChildren(h("h3", "Your links"), h("ul", list.map((e) => h("li",
      h("a", { href: e.url, target: "_blank", rel: "noopener" }, e.url.replace(/^https?:\/\/[^/]+/, "")),
      h("small", `${e.label ?? ""} · ${new Date(e.updated ?? e.created).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`),
      h("span.vbtns",
        h("button.mini", { type: "button", onclick: async () => toast((await copyText(e.url)) ? "Link copied." : "Could not copy.") }, "Copy"),
        h("button.mini", { type: "button", onclick: () => {
          if (e.sel) sel = clone(e.sel);
          editing = e;
          pubBtn.textContent = "Update link";
          rebuild();
          toast("Editing this link. Press Update link to replace what it shows.");
        } }, "Edit"),
        h("button.mini.danger", { type: "button", onclick: (ev) => busy(ev.currentTarget, async () => {
          try {
            await revoke(e);
          } catch (err) {
            if (/not found/i.test(err.message)) forget(e.id);
            else throw err;
          }
          if (editing?.id === e.id) {
            editing = null;
            pubBtn.textContent = "Publish link";
          }
          toast("Link taken down. The page and its image are gone.");
          drawVersions();
        }) }, "Revoke"),
      ),
    ))), h("button.mini", { type: "button", onclick: () => {
      editing = null;
      pubBtn.textContent = "Publish link";
      toast("The next publish makes a new link.");
    } }, "New link instead"));
  }

  // ---------- versus ----------
  function drawVs(mine) {
    const theirs = ctx.vsPub;
    const svg = isSample ? stampSample(renderVersus(mine, theirs, { format: "landscape" })) : renderVersus(mine, theirs, { format: "landscape" });
    vsBox.replaceChildren(h("h3", "Versus"), h("p.grp-note", "Only the stats you both chose to share are compared. No rankings against anyone else."), h("div.vs-card", { html: svg }), h("button.ghost", { type: "button", onclick: (e) => busy(e.currentTarget, async () => download(await svgToPng(svg), `ai-wrapped-versus-${view.year}.png`)) }, "Download versus card"));
  }

  const captions = (view.captions ?? []).length
    ? h("details.captions", h("summary", "Caption ideas"), h("ul", view.captions.map((c) => h("li", h("span", c.text), h("button.mini", { type: "button", onclick: async () => toast((await copyText(`${c.text} genclass.dev/wrapped`)) ? "Caption copied." : "Could not copy.") }, "Copy")))))
    : null;

  const shell = h("div.studio", { role: "dialog", "aria-modal": "true", "aria-label": "Sharing studio" },
    h("aside.controls",
      h("div.ctl-head", h("h2", "Sharing studio"), h("button.ghost", { type: "button", onclick: () => close() }, "Back to the story")),
      h("p.grp-note", "Pick what goes on your card. Only what you tick is ever published; download works without publishing."),
      presetRow,
      form,
    ),
    h("section.preview", h("div.pv-wrap", preview), sizeNote, said, h("div.actions", dl, shareBtn, pubBtn), status, showJson, captions, vsBox, versions),
  );

  function close() {
    ctx.sel = clone(sel);
    shell.remove();
    document.removeEventListener("keydown", onEsc);
    ctx.close?.();
  }
  const onEsc = (e) => {
    if (e.key === "Escape") close();
  };
  document.addEventListener("keydown", onEsc);

  root.append(shell);
  rebuild();
  drawVersions();
  if (ctx.vs && !ctx.vsPub) {
    fetchShare(ctx.vs).then((r) => {
      const v = r?.pub ? validatePublic(r.pub) : null;
      if (v?.ok) {
        ctx.vsPub = v.value;
        draw();
      } else vsBox.replaceChildren(h("p.grp-note", "That friend's link is no longer available, so there is nothing to compare with."));
    });
  }
  shell.querySelector(".preset")?.focus();
  return { close };
}

export { describePublic, renderSingle };
