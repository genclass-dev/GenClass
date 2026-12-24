// The story: thirteen full-screen chapters built from the view (core/index.mjs buildWrapped). Swipe, arrow keys, the
// on-screen buttons or the chapter dots move between them; each chapter scrolls on its own when it is taller than the
// screen.
//
// Invariants:
// - Every number shown is from the view. Where the data cannot support a chapter (no hours, no quotes, no estimate)
//   the chapter says so plainly instead of drawing something.
// - Quotes are the collector's redacted candidates and stay on this device; approving one only makes it selectable
//   in the studio.
// - Motion is decoration: with prefers-reduced-motion everything is shown at once.

import { h, put, esc, countUp, reduced, toast, download } from "./dom.mjs";
import { calendar, hourClock, monthBars, providerShare, tokenKinds, meter } from "./charts.mjs";
import { sfx } from "./sound.mjs";
import { svgToPng } from "./raster.mjs";
import * as F from "../core/format.mjs";
import { CHAPTERS, INTENSITIES } from "../core/index.mjs";
import { characterSvg } from "../core/art/characters.mjs";
import { witnessSvg } from "../core/art/witnesses.mjs";
import { modelName, providerInfo } from "../core/providers.mjs";
import { renderCard, renderSingle, stampSample } from "../core/cards.mjs";
import { buildPublic, defaultSelection, validatePublic } from "../core/share.mjs";
import { RARITY } from "../core/characters.mjs";

const QUOTE_LABEL = {
  first: "The prompt that started it all",
  unhinged: "Unhinged",
  ambitious: "Ambition, unlimited",
  tinyBig: "Big plans, few words",
  correction: "The corrections",
  threat: "Empty threats",
  doubt: "A moment of doubt",
  late: "Typed after midnight",
  longest: "The long one",
  yolo: "No review, no regrets",
  polite: "Painfully polite",
  chaos: "Chaos",
  question: "Questions for the ages",
};

/** Reveal helper: the element fades and rises in after `d` seconds. */
const rv = (el, d = 0) => {
  el.classList.add("rv");
  el.style.setProperty("--d", `${d}s`);
  return el;
};

const big = (text, cls = "") => h(`div.big${cls}`, text);
const stat = (label, value, sub) => h("div.stat", h("span.k", label), h("b.v", value), sub ? h("small", sub) : null);
const roastLine = (r) => (r ? h("p.roast-line", { title: r.stat ?? "" }, h("span.q", "“"), r.text, r.stat ? h("small.ev", r.stat) : null) : null);
const ROAST_CATS = {
  damage: ["tokens", "cost", "cache"],
  coworker: ["loyalty", "tools"],
  night: ["night", "morning", "weekend", "streaks"],
  chaos: ["coding", "errors", "streaks"],
  invoice: ["environment", "cost"],
  personality: ["prompting", "founder", "topics"],
};

/** One roast per chapter, chosen once per view so no chapter repeats another's and going back shows the same one. */
function planRoasts(view) {
  const used = new Set();
  const plan = {};
  for (const [ch, cats0] of Object.entries(ROAST_CATS)) {
    const cats = ch === "night" && !(view.s.lateShare >= 0.15) ? ["morning", "weekend", "streaks"] : cats0;
    const ok = (x) => cats.includes(x.cat) && !used.has(x.id);
    const r = view.roasts.find((x) => ok(x) && !x.personal) ?? view.roasts.find((x) => ok(x) && x.cat !== "night") ?? view.roasts.find((x) => !used.has(x.id) && !x.personal && ["general", "tokens", "lowusage"].includes(x.cat)) ?? null;
    if (r) used.add(r.id);
    plan[ch] = r;
  }
  return plan;
}
const plans = new WeakMap();
const pickRoast = (view, ch) => {
  if (!plans.has(view)) plans.set(view, planRoasts(view));
  return plans.get(view)[ch] ?? null;
};

/**
 * Mount the story into `root`. ctx: { view, approved: Set<quoteId>, favs: Set<shameId>, setIntensity(id),
 * openStudio(), start?: number }.
 */
export function mountStory(root, ctx) {
  let i = Math.max(0, Math.min(CHAPTERS.length - 1, ctx.start ?? 0));
  const used = new Set();
  const live = h("div.sr", { "aria-live": "polite" });
  const dots = h("nav.dots", { "aria-label": "Chapters" }, CHAPTERS.map((c, n) => h("button.dot", { type: "button", "aria-label": `Chapter ${n + 1}: ${c.title}`, onclick: () => go(n) }, h("i"))));
  const label = h("div.chlabel");
  const intensity = h("select.intensity", { "aria-label": "Roast intensity", onchange: (e) => ctx.setIntensity(e.target.value) }, INTENSITIES.map((x) => h("option", { value: x.id, selected: x.id === ctx.view.intensity }, x.label)));
  const stage = h("main.stage", { tabindex: "-1" });
  const prev = h("button.navbtn.prev", { type: "button", "aria-label": "Previous chapter", onclick: () => go(i - 1) }, "‹");
  const next = h("button.navbtn.next", { type: "button", "aria-label": "Next chapter", onclick: () => go(i + 1) }, "›");
  const bar = h("header.storybar", dots, h("div.row", label, h("div.tools", h("label.int", h("span", "Roast"), intensity), ctx.soundButton, h("button.ghost", { type: "button", onclick: () => go(CHAPTERS.length - 1) }, "Skip to card"))));
  root.replaceChildren(bar, stage, prev, next, live);

  function render() {
    used.clear();
    const ch = CHAPTERS[i];
    const view = ctx.view;
    stage.className = `stage ch-${ch.id}`;
    stage.scrollTop = 0;
    let body;
    try {
      body = RENDER[ch.id](view, ctx, used);
    } catch (e) {
      console.error(e);
      body = h("section.chapter", h("h2", ch.title), h("p.muted", "This chapter could not be drawn from your data."));
    }
    // a chapter can colour its own backdrop (the reveal takes the character's palette)
    for (const k of ["--cbg", "--cbg2"]) {
      const v = body?.style?.getPropertyValue(k);
      if (v) stage.style.setProperty(k, v);
      else stage.style.removeProperty(k);
    }
    stage.replaceChildren(h("div.chnum", `${String(i + 1).padStart(2, "0")} / ${CHAPTERS.length}`), body);
    label.textContent = ch.title;
    dots.querySelectorAll(".dot").forEach((d, n) => {
      d.classList.toggle("on", n === i);
      d.classList.toggle("seen", n < i);
      d.setAttribute("aria-current", n === i ? "step" : "false");
    });
    prev.disabled = i === 0;
    next.disabled = i === CHAPTERS.length - 1;
    live.textContent = `Chapter ${i + 1} of ${CHAPTERS.length}: ${ch.title}`;
    stage.focus({ preventScroll: true });
    ctx.onChapter?.(i);
  }

  function go(n) {
    if (n < 0 || n >= CHAPTERS.length || n === i) return;
    const dir = n > i ? 1 : -1;
    i = n;
    sfx("swipe");
    if (!reduced()) {
      stage.classList.add(dir > 0 ? "out-l" : "out-r");
      setTimeout(render, 160);
    } else render();
  }

  const onKey = (e) => {
    if (!root.isConnected) return document.removeEventListener("keydown", onKey);
    if (e.target.closest?.("input, select, textarea, [contenteditable]")) return;
    if (e.key === "ArrowRight" || e.key === "PageDown") go(i + 1);
    else if (e.key === "ArrowLeft" || e.key === "PageUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(CHAPTERS.length - 1);
    else return;
    e.preventDefault();
  };
  document.addEventListener("keydown", onKey);

  // horizontal swipes on the stage; vertical movement scrolls the chapter
  let sx = null;
  let sy = 0;
  stage.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" || e.target.closest("button, a, input, select, label, .wall-item")) return;
    sx = e.clientX;
    sy = e.clientY;
  });
  stage.addEventListener("pointerup", (e) => {
    if (sx === null) return;
    const dx = e.clientX - sx;
    const dy = e.clientY - sy;
    sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.4) go(i + (dx < 0 ? 1 : -1));
  });
  stage.addEventListener("pointercancel", () => (sx = null));

  render();
  return { go, rerender: render, get index() { return i; } };
}

// ---------- chapters ----------

const RENDER = {
  intro(view, ctx, used) {
    const s = view.s;
    const d = view.data;
    const file = String(view.seed % 100000).padStart(5, "0");
    const providers = (d.providers ?? []).slice(0, 8);
    const opening = view.opening ?? "We have been expecting you.";
    const words = opening.split(/\s+/);
    const line = h("p.opening", { "aria-label": opening }, words.map((w, n) => rv(h("span.w", { "aria-hidden": "true" }, `${w} `), 0.6 + n * 0.06)));
    return h("section.chapter.intro",
      d.sample ? h("div.sample-badge", "SAMPLE DATA: a made-up year, not a real person") : null,
      rv(h("div.stamp-top", `CASE FILE No. ${file} · ${s.year} · CONFIDENTIAL`), 0.0),
      rv(h("h1.kinetic", h("span", "We have"), h("span", "been expecting"), h("span.hl", "you.")), 0.1),
      line,
      rv(h("div.evidence-list",
        h("h3", "Evidence collected"),
        providers.length
          ? h("ul", providers.map((p) => h("li", h("i.sw", { style: { background: providerInfo(p.id).color } }), h("b", providerInfo(p.id).name), h("span", [p.prompts ? `${F.fmtNum(p.prompts)} messages` : null, p.tokens.total ? `${F.fmtTokens(p.tokens.total)} tokens` : null].filter(Boolean).join(" · ") || "activity only"))))
          : h("p.muted", "No AI tools were found on this computer for this year."),
        s.firstTs ? h("p.range", `${F.fmtDate(s.firstTs)} to ${F.fmtDate(s.lastTs)}, ${s.year}`) : null,
      ), 1.2),
      view.notes.length ? rv(h("details.notes", h("summary", "What we could and could not measure"), h("ul", view.notes.map((n) => h("li", n)))), 1.5) : null,
      rv(h("p.hint", "Swipe, use the arrow keys or the buttons. Everything here was computed on your device."), 1.19),
    );
  },

  damage(view, ctx, used) {
    const s = view.s;
    const sec = h("section.chapter.damage");
    if (s.tokensMissing || !s.tokens) {
      put(sec, h("h2.kinetic", "The Damage"), h("p.lede", "Your tools keep no token counts, so the damage is measured in messages instead."), h("div.grid", stat("Messages you typed", F.fmtNum(s.prompts)), stat("AI replies", F.fmtNum(s.replies)), stat("Conversations", F.fmtNum(s.conversations)), stat("Days with AI", F.fmtNum(s.activeDays))));
      put(sec, roastLine(pickRoast(view, "damage")));
      return sec;
    }
    const n = h("span.count", "0");
    const cmp = F.tokenComparison(s.tokens);
    const years = F.readingYears(s.tokens);
    const kinds = tokenKinds(s);
    put(sec, 
      rv(h("p.eyebrow", `In ${s.year} you and your AI went through`), 0.0),
      rv(h("div.mega", n), 0.07),
      rv(h("p.mega-sub", `${F.fmtNum(s.tokens)} tokens${s.tokensPartlyEstimated ? " (part estimated)" : ""}`), 0.21),
      cmp ? rv(h("p.lede", `That is about ${cmp.text}.${years >= 1 ? ` Reading it out loud, nonstop, would take ${F.fmtNum(Math.round(years))} years.` : ""}`), 0.42) : null,
      rv(h("div.kinds", h("div", { html: kinds.svg }), h("ul.legend", kinds.parts.map((p) => h("li", h("i.sw", { style: { background: p.c } }), `${p.label}: ${F.fmtTokens(p.v)} (${F.fmtPct(p.share)})`)))), 0.9),
      s.cacheShare >= 0.5 ? rv(h("p.small", `${F.fmtPct(s.cacheShare)} of it was the AI re-reading what it had already seen (cache reads): cheap, fast, and still counted.`), 0.7) : null,
      rv(h("div.grid", stat("Conversations", F.fmtNum(s.conversations)), stat("Messages you typed", F.fmtNum(s.prompts)), stat("AI replies", F.fmtNum(s.replies)), stat("Tool calls", F.fmtNum(s.toolCalls)), stat("Days with AI", F.fmtNum(s.activeDays)), view.money.ok ? stat("At API prices", F.fmtMoney(view.money.usd), "what pay-as-you-go would charge") : null), 0.77),
      rv(roastLine(pickRoast(view, "damage")) ?? h("span"), 0.98),
    );
    countUp(n, s.tokens, F.fmtTokens, 1600);
    return sec;
  },

  coworker(view, ctx, used) {
    const s = view.s;
    const d = view.data;
    const ps = providerShare(d);
    const top = d.providers?.[0];
    const sec = h("section.chapter.coworker");
    if (!top) return put(sec, h("p.lede", "No AI coworker on file. Either you work alone, or very quietly."));
    const color = providerInfo(top.id).color;
    sec.style.setProperty("--brand", color);
    const models = (d.models ?? []).slice(0, 6);
    const maxT = Math.max(1, ...models.map((m) => m.tokens.total || m.replies));
    put(sec, 
      rv(h("p.eyebrow", "Your favourite artificial coworker"), 0.0),
      rv(h("h2.kinetic.brand", s.topProviderName ?? providerInfo(top.id).name), 0.07),
      s.topProviderShare !== null ? rv(h("p.lede", `${F.fmtPct(s.topProviderShare)} of everything${s.topModelName ? `, mostly ${s.topModelName}` : ""}.`), 0.21) : null,
      rv(h("div.pshare", h("div", { html: ps.svg }), h("ul.legend", ps.legend.map((p) => h("li", h("i.sw", { style: { background: p.color } }), h("b", p.name), ` ${F.fmtPct(p.share)}${p.tokens ? ` · ${F.fmtTokens(p.tokens)} tokens` : ""}${p.prompts ? ` · ${F.fmtNum(p.prompts)} messages` : ""}`)))), 0.5),
      models.length ? rv(h("div.models", h("h3", "The models"), models.map((m) => {
        const v = m.tokens.total || m.replies;
        const price = view.money.byModel.find((b) => b.id === m.id && b.provider === m.provider);
        return h("div.mrow", h("span.mname", modelName(m.id)), h("span.mbar", h("i", { style: { width: `${Math.max(2, (100 * v) / maxT)}%`, background: providerInfo(m.provider).color } })), h("span.mval", m.tokens.total ? F.fmtTokens(m.tokens.total) : `${F.fmtNum(m.replies)} replies`), h("span.mcost", price ? F.fmtMoney(price.usd) : ""));
      })), 0.8) : null,
      s.modelSwitches > 0 ? rv(h("p.small", `You switched models mid-conversation ${F.plural(s.modelSwitches, "time")}.`), 0.7) : null,
      rv(roastLine(pickRoast(view, "coworker")) ?? h("span"), 0.84),
    );
    return sec;
  },

  night(view, ctx, used) {
    const s = view.s;
    const sec = h("section.chapter.night");
    if (s.peakHour === null) {
      put(sec, h("h2.kinetic", "The Night Shift"), h("p.lede", "No timestamps we could read, so your sleep schedule remains classified."));
      return sec;
    }
    const lateR = pickRoast(view, "night");
    put(sec, 
      rv(h("p.eyebrow", "The Night Shift"), 0.0),
      rv(h("h2.kinetic", `Peak hour: ${F.fmtHour(s.peakHour)}`), 0.07),
      rv(h("div.clockwrap", { html: hourClock(s.hours, s.peakHour) }), 0.21),
      rv(h("div.grid",
        s.lateShare !== null ? stat("After 10 PM", F.fmtPct(s.lateShare)) : null,
        s.nightShare !== null ? stat("Midnight to 5 AM", F.fmtPct(s.nightShare)) : null,
        s.peakDowName ? stat("Busiest weekday", s.peakDowName) : null,
        s.longestSessionMin ? stat("Longest session", F.fmtDuration(s.longestSessionMin), s.longestSession?.start ? F.fmtDate(s.longestSession.start) : null) : null,
        s.busiestDay ? stat("Busiest day", F.fmtShortDate(s.busiestDay.ts), s.busiestDay.prompts ? `${F.fmtNum(s.busiestDay.prompts)} messages` : `${F.fmtTokens(s.busiestDay.tokens)} tokens`) : null,
        s.marathons ? stat("3-hour sessions", F.fmtNum(s.marathons)) : null,
      ), 0.42),
      rv(roastLine(lateR) ?? h("span"), 0.63),
    );
    return sec;
  },

  chaos(view, ctx, used) {
    const s = view.s;
    const d = view.data;
    const months = s.months?.some((v) => v > 0) ? s.months : s.monthPrompts;
    const unit = s.months?.some((v) => v > 0) ? "tokens" : "messages";
    const chaos = [
      ["“Still broken”", s.stillBrokenCount],
      ["Corrections", s.correctionCount],
      ["“Again”", s.againCount],
      ["Rewrites asked for", s.rewriteCount],
      ["ALL CAPS", s.capsCount],
      ["Stopped the AI mid-answer", s.interrupts],
      ["Longest fix-the-fix chain", s.fixChainMax],
      ["API errors", d.errors?.api],
      ["Rate limits hit", d.errors?.rateLimit],
    ].filter(([, v]) => v > 0);
    return h("section.chapter.chaos",
      rv(h("p.eyebrow", "Your Year in Chaos"), 0.0),
      rv(h("h2.kinetic", s.peakMonthName ? `${s.peakMonthName} was a lot.` : "A year, allegedly."), 0.07),
      rv(h("div.calwrap", { html: calendar(d) }), 0.21),
      rv(h("div.monthwrap", { html: monthBars(months, s.peakMonth, { unit }) }), 0.35),
      rv(h("div.grid", s.longestStreak > 1 ? stat("Longest streak", `${F.fmtNum(s.longestStreak)} days`, s.streakStart ? `${F.fmtShortDate(s.streakStart)} to ${F.fmtShortDate(s.streakEnd)}` : null) : null, stat("Active days", F.fmtNum(s.activeDays)), s.activeMonths ? stat("Active months", F.fmtNum(s.activeMonths)) : null), 0.42),
      chaos.length ? rv(h("div.chaosboard", h("h3", "Incident log"), h("ul", chaos.map(([k, v]) => h("li", h("span", k), h("b", F.fmtNum(v)))))), 0.8) : rv(h("p.small", "No incidents on file. Suspicious, but not illegal."), 0.56),
      rv(roastLine(pickRoast(view, "chaos")) ?? h("span"), 0.7),
    );
  },

  invoice(view, ctx, used) {
    const env = view.env;
    const money = view.money;
    const no = String(view.seed % 1000000).padStart(6, "0");
    const rng = (r, u, f = short) => `${f(r.low)} to ${f(r.high)} ${u}`;
    const line = (item, mid, range, note) => h("tr", h("td", h("b", item), note ? h("small", note) : null), h("td.num", mid), h("td.num.range", range));
    const rows = [];
    if (money.ok) rows.push(line("API-equivalent cost", F.fmtMoney(money.usd), money.recordedUsd ? `${F.fmtMoney(money.recordedUsd)} recorded by your tools` : "list prices", `prices as of ${money.pricesAsOf}`));
    if (env.ok) {
      rows.push(line("Electricity", `${short(env.kWh.mid)} kWh`, rng(env.kWh, "kWh"), eq(env.equivalents?.energy)));
      rows.push(line("Water", `${short(env.waterL.mid)} L`, rng(env.waterL, "L"), eq(env.equivalents?.water)));
      rows.push(line("Carbon", `${short(env.co2Kg.mid)} kg CO₂e`, rng(env.co2Kg, "kg"), eq(env.equivalents?.carbon)));
    }
    return h("section.chapter.invoice",
      rv(h("p.eyebrow", "The Environmental Invoice"), 0.0),
      rv(h("div.paper",
        h("div.inv-head", h("div", h("b", "INVOICE"), h("span", `No. ${no}`)), h("div.inv-to", h("span", "Billed to"), h("b", "You, personally"), h("span", `For services rendered in ${view.year}`))),
        rows.length ? h("table.inv", h("thead", h("tr", h("th", "Item"), h("th.num", "Best guess"), h("th.num", "Range"))), h("tbody", rows)) : null,
        !env.ok ? h("div.insufficient", h("b", "INSUFFICIENT EVIDENCE"), h("p", env.reason)) : null,
        env.ok ? h("p.inv-eq", `Middle estimate, in household terms: about ${F.fmtNum(env.equivalents.phoneCharges)} phone charges, ${F.fmtNum(env.equivalents.showers)} showers of water, ${F.fmtNum(env.equivalents.carKm)} km in a petrol car.`) : null,
        money.localTokens > 0 ? h("p.small", `${F.fmtTokens(money.localTokens)} tokens ran on your own computer. That electricity is on your own bill, so it is not on ours.`) : null,
        h("details.method", h("summary", "How we got these numbers"), h("ul", [...(env.assumptions ?? []), ...(money.notes ?? [])].map((a) => h("li", a))), h("p.small", "Ranges, not facts: no provider publishes energy per token for these models."), h("ol.sources", [...(env.sources ?? []), ...(money.sources ?? []).map((x) => (typeof x === "string" ? { name: x, url: x } : x))].map((src) => h("li", h("a", { href: src.url, target: "_blank", rel: "noopener noreferrer" }, src.name ?? src.url))))),
        h("div.paid", { "aria-hidden": "true" }, env.ok ? "PAST DUE" : "VOID"),
      ), 0.2),
      rv(roastLine(pickRoast(view, "invoice")) ?? h("span"), 0.56),
    );
  },

  quotes(view, ctx) {
    const qs = view.quotes;
    const sec = h("section.chapter.quotes", rv(h("p.eyebrow", "You Actually Said This"), 0.0));
    if (!qs.length) {
      put(sec, rv(h("h2.kinetic", "Nothing quotable."), 0.07), rv(h("p.lede", "Either quotes were turned off, or every message was too short or too sensitive to show. We never make quotes up."), 0.21));
      return sec;
    }
    put(sec, 
      rv(h("h2.kinetic", "Your words. Verbatim."), 0.07),
      rv(h("p.small.privacy", "These stay on this device, with secrets and personal details removed. Approve a quote here and it becomes something you can add to a public card in the studio. Nothing is shared until you publish."), 0.14),
    );
    const list = h("div.quote-list");
    qs.slice(0, 18).forEach((q, n) => {
      const ok = ctx.approved.has(q.id);
      const btn = h("button.approve", { type: "button", "aria-pressed": String(ok), onclick: () => {
        const on = !ctx.approved.has(q.id);
        if (on) ctx.approved.add(q.id);
        else ctx.approved.delete(q.id);
        btn.setAttribute("aria-pressed", String(on));
        btn.textContent = on ? "Approved for sharing" : "Approve for sharing";
        sfx("pop");
      } }, ok ? "Approved for sharing" : "Approve for sharing");
      list.append(rv(h("figure.quote", h("figcaption", QUOTE_LABEL[q.cat] ?? q.cat), h("blockquote", q.text), h("div.qmeta", h("span", [q.ts ? F.fmtDate(q.ts) : null, q.provider ? providerInfo(q.provider).name : null].filter(Boolean).join(" · ")), btn)), 0.25 + Math.min(n, 8) * 0.07));
    });
    put(sec, list);
    return sec;
  },

  shame(view, ctx) {
    const sec = h("section.chapter.shame",
      rv(h("p.eyebrow", `${view.shame.length} exhibits entered into evidence`), 0.0),
      rv(h("h2.kinetic.wall-title", view.wallTitle), 0.07),
      rv(h("p.small", "Comedy, built from your real numbers. Nothing here is an accusation of actual misconduct. Star the ones that hurt; share any one on its own."), 0.14),
    );
    const wall = h("div.wall");
    view.shame.forEach((it, n) => {
      const fav = ctx.favs.has(it.id);
      const star = h("button.star", { type: "button", "aria-pressed": String(fav), "aria-label": fav ? "Unstar" : "Star", title: "Favourite", onclick: () => {
        const on = !ctx.favs.has(it.id);
        if (on) ctx.favs.add(it.id);
        else ctx.favs.delete(it.id);
        star.setAttribute("aria-pressed", String(on));
        star.setAttribute("aria-label", on ? "Unstar" : "Star");
        sfx("pop");
      } }, "★");
      const tip = it.personal ? "Make an image of this one (it repeats your own words; it goes only where you send it)" : "Share this one as an image";
      const share = h("button.share1", { type: "button", title: tip, "aria-label": tip, onclick: () => shareOne(view, it) }, "↗");
      wall.append(rv(h(`article.wall-item.f-${it.form}`, { tabindex: "0", style: { "--tilt": `${((n * 37) % 7) - 3}deg` } },
        h("div.wi-title", it.title),
        h("p.wi-text", it.text),
        it.stat ? h("div.wi-stat", it.stat) : null,
        it.personal ? h("div.wi-flag", { title: "Uses your own words" }, "your words") : null,
        h("div.wi-act", star, share),
      ), 0.25 + Math.min(n, 12) * 0.05));
    });
    put(sec, wall);
    // the witness stand
    const stand = h("div.witnesses", h("h3", "Witnesses for the prosecution"));
    const row = h("div.wrow");
    for (const w of view.witnesses ?? []) {
      const lines = w.lines ?? [];
      if (!lines.length) continue;
      const bubble = h("p.bubble", lines[0]);
      const card = h("figure.witness", h("div.wart", { html: witnessSvg(w.witness) }), h("figcaption", w.name ?? w.witness), bubble);
      if (lines.length > 1 && !reduced()) {
        let k = 0;
        const t = setInterval(() => {
          if (!card.isConnected) return clearInterval(t);
          k = (k + 1) % lines.length;
          bubble.classList.remove("pop");
          void bubble.offsetWidth;
          bubble.textContent = lines[k];
          bubble.classList.add("pop");
        }, 3800 + (row.children.length % 3) * 700);
      } else if (lines.length > 1) bubble.textContent = lines.join(" ");
      row.append(card);
    }
    if (row.children.length) stand.append(row), put(sec, rv(stand, 0.42));
    return sec;
  },

  awards(view, ctx) {
    const qById = new Map(view.quotes.map((q) => [q.id, q]));
    const sec = h("section.chapter.awards", rv(h("p.eyebrow", `The ${view.year} Annual Awards`), 0.0), rv(h("h2.kinetic", "And the award goes to..."), 0.07));
    if (!view.awards.length) {
      put(sec, h("p.lede", "The academy found nothing to award. It will try harder next year."));
      return sec;
    }
    const grid = h("div.award-grid");
    view.awards.forEach((a, n) => {
      const q = a.quoteId ? qById.get(a.quoteId) : null;
      grid.append(rv(h("article.award", h("div.trophy", { html: TROPHY }), h("h3", a.title), h("p.winner", a.winner), q ? h("blockquote", q.text) : null, a.blurb ? h("p.blurb", a.blurb) : null, a.stat ? h("small.ev", a.stat) : null), 0.2 + Math.min(n, 10) * 0.08));
    });
    put(sec, grid);
    return sec;
  },

  personality(view, ctx, used) {
    const s = view.s;
    const c = view.character;
    const style = [
      s.avgPromptChars ? ["Average message", F.fmtNum(Math.round(s.avgPromptChars)), "characters"] : null,
      s.prompts ? ["Four words or fewer", F.fmtPct(s.tinyShare)] : null,
      s.wallCount ? ["Walls of text (2,000+ characters)", F.fmtNum(s.wallCount)] : null,
      s.prompts ? ["Said please", F.fmtPct(s.pleaseShare)] : null,
      s.prompts ? ["Said thanks", F.fmtPct(s.thanksShare)] : null,
      s.prompts ? ["Asked a question", F.fmtPct(s.questionShare)] : null,
    ].filter(Boolean);
    return h("section.chapter.personality",
      rv(h("p.eyebrow", "Your AI Personality"), 0.0),
      rv(h("h2.kinetic", "The profile"), 0.07),
      rv(h("ul.traits", (c.traits ?? []).map((t) => h("li", t))), 0.14),
      rv(h("div.meters", h("h3", "Attributes"), c.stats.map((x) => h("div", { title: x.basis, html: meter(x.label, x.value, x.display) })), h("p.small", "Hover or tap an attribute to see exactly how it is computed.")), 0.4),
      style.length ? rv(h("div.grid.style", style.map(([k, v, sub]) => stat(k, v, sub))), 0.42) : null,
      s.topics?.length ? rv(h("div.chips", h("h3", "What you talked about"), h("div", s.topics.slice(0, 10).map((t) => h("span.chip", `${t.k} · ${F.fmtNum(t.n)}`)))), 0.7) : null,
      rv(roastLine(pickRoast(view, "personality")) ?? h("span"), 0.63),
    );
  },

  reveal(view, ctx) {
    const c = view.character;
    const rar = RARITY[c.rarity] ?? { label: c.rarity, color: "#999" };
    const art = h("div.reveal-art", { html: characterSvg(c.id, { mode: "silhouette", uid: "rv" }) });
    const info = h("div.reveal-info.hidden",
      h("div.rarity", { style: { "--rc": rar.color } }, rar.label),
      h("h2.cname", c.name),
      h("p.cclass", c.class),
      h("p.ctitle", c.title),
      h("p.lore", c.lore),
      h("dl.cfacts",
        h("dt", "Origin"), h("dd", c.origin),
        h("dt", "Catchphrase"), h("dd", `“${c.catchphrase}”`),
        c.special ? [h("dt", "Special attack"), h("dd", h("b", c.special.name), `: ${c.special.text}`)] : null,
        c.passive ? [h("dt", "Passive"), h("dd", h("b", c.passive.name), `: ${c.passive.text}`)] : null,
        h("dt", "Weakness"), h("dd", c.weakness),
        h("dt", "Habitat"), h("dd", c.habitat),
        h("dt", "Wanted for"), h("dd", c.wantedFor),
        h("dt", "Nemesis"), h("dd", c.nemesis),
      ),
      h("p.small.rule", h("b", `Why ${rar.label}: `), c.rarityRule, " Rarity is set by how extreme the unlock is, never by comparing you with anyone."),
      c.runnersUp?.length ? h("p.small", `Also unlocked this year: ${c.runnersUp.map((r) => r.name).join(", ")}.`) : null,
    );
    const btn = h("button.big-btn", { type: "button", onclick: reveal }, "Reveal my character");
    let done = false;
    function reveal() {
      if (done) return;
      done = true;
      btn.remove();
      sfx("drumroll");
      sfx("reveal");
      const go = () => {
        art.innerHTML = characterSvg(c.id, { mode: "full", uid: "rv" });
        art.className = `reveal-art enter-${c.entrance ?? "rise"} lit`;
        art.style.setProperty("--glow", c.palette?.glow ?? "#fff");
        info.classList.remove("hidden");
        info.classList.add("rv");
      };
      if (reduced()) go();
      else {
        art.classList.add("shake");
        setTimeout(go, 1300);
      }
    }
    return h("section.chapter.reveal", { style: { "--cbg": c.palette?.bg ?? "#222", "--cbg2": c.palette?.bg2 ?? "#333" } },
      h("p.eyebrow", "The Character Reveal"),
      h("p.lede", "Based on everything we found, you are..."),
      h("div.reveal-wrap", art, btn),
      info,
    );
  },

  verdict(view, ctx) {
    const v = view.verdictFull ?? {};
    const stampEl = h("div.verdict-stamp", v.verdict ?? "GUILTY");
    setTimeout(() => sfx("stamp"), reduced() ? 0 : 900);
    return h("section.chapter.verdict",
      rv(h("p.eyebrow", "The Final Verdict"), 0.0),
      rv(h("h2.kinetic", "The court finds you"), 0.07),
      rv(stampEl, 0.42),
      v.charges?.length ? rv(h("ol.charges", v.charges.map((c) => h("li", h("b", c.charge), c.evidence ? h("small.ev", c.evidence) : null))), 1.1) : null,
      v.sentence ? rv(h("p.sentence", h("b", "Sentence: "), v.sentence), 0.98) : null,
      v.closing ? rv(h("p.closing", v.closing), 1.19) : null,
    );
  },

  wrapped(view, ctx) {
    const sel = defaultSelection(view);
    const pub = validatePublic(buildPublic(view, sel)).value;
    const svg = view.data?.sample ? stampSample(renderCard(pub, "story")) : renderCard(pub, "story");
    const s = view.s;
    const full = [
      ["Total tokens", F.fmtNum(s.tokens)], ["Input", F.fmtNum(s.input)], ["Output", F.fmtNum(s.output)], ["Reasoning", F.fmtNum(s.reasoning)], ["Cache reads", F.fmtNum(s.cacheRead)], ["Cache writes", F.fmtNum(s.cacheWrite)],
      ["Conversations", F.fmtNum(s.conversations)], ["Messages typed", F.fmtNum(s.prompts)], ["AI replies", F.fmtNum(s.replies)], ["Tool calls", F.fmtNum(s.toolCalls)],
      ["AI tools", F.fmtNum(s.providerCount)], ["Models", F.fmtNum(s.modelCount)], ["Favourite tool", s.topProviderName ?? "?"], ["Favourite model", s.topModelName ?? "?"],
      ["Peak hour", F.fmtHour(s.peakHour)], ["Most active month", s.peakMonthName ?? "?"], ["Longest streak", `${F.fmtNum(s.longestStreak)} days`], ["Days with AI", F.fmtNum(s.activeDays)],
      ["Longest session", s.longestSessionMin ? F.fmtDuration(s.longestSessionMin) : "?"], ["After 10 PM", F.fmtPct(s.lateShare)],
      ["API-equivalent cost", view.money.ok ? F.fmtMoney(view.money.usd) : "not enough data"],
      ["Water (estimate)", view.env.ok ? `${short(view.env.waterL.mid)} L (${short(view.env.waterL.low)} to ${short(view.env.waterL.high)})` : "not enough data"],
      ["Electricity (estimate)", view.env.ok ? `${short(view.env.kWh.mid)} kWh` : "not enough data"],
      ["Character", view.character.name], ["Signature achievement", view.signature?.title ?? "?"],
    ];
    return h("section.chapter.wrapped",
      rv(h("p.eyebrow", "Your Entire Year, Wrapped"), 0.0),
      h("div.final",
        rv(h("div.final-card", { html: svg }), 0.07),
        rv(h("div.final-side",
          h("h2", "Your card"),
          h("p", "Make it yours: choose exactly what goes on it, pick a look, then download it or get a link. Nothing leaves this device until you publish."),
          h("div.btns",
            h("button.big-btn", { type: "button", onclick: () => ctx.openStudio() }, "Customize and share"),
            h("button.ghost", { type: "button", onclick: async (e) => {
              e.target.disabled = true;
              try {
                download(await svgToPng(svg), `ai-wrapped-${view.year}.png`);
              } catch (err) {
                toast(err.message);
              }
              e.target.disabled = false;
            } }, "Download this card"),
            h("button.ghost", { type: "button", onclick: () => ctx.restart() }, "Watch again"),
          ),
          // the one way on from the recap to GenClass itself (2026-12-23: every link here led back to /wrapped)
          h("p.next", "You built all that. See what breaks for the people using it: ", h("a", { href: "/scan?src=wrapped" }, "check your site free"), "."),
          h("details.allstats", h("summary", "All your numbers"), h("table", h("tbody", full.map(([k, v]) => h("tr", h("th", k), h("td", v)))))),
          view.funniest ? h("p.small", "Funniest roast: ", h("i", view.funniest.text)) : null,
        ), 0.3),
      ),
    );
  },
};

/** "about 18 days of an average US home's electricity" from an equivalent() result. */
const eq = (e) => (e && Number.isFinite(e.n) ? `about ${e.n >= 10 ? F.fmtNum(Math.round(e.n)) : F.fmtNum(Math.round(e.n * 10) / 10)} ${e.label}` : null);

const TROPHY = '<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M18 6h28v14a14 14 0 0 1-28 0z" fill="currentColor"/><path d="M18 10H8v4a10 10 0 0 0 10 10M46 10h10v4a10 10 0 0 1-10 10" fill="none" stroke="currentColor" stroke-width="4"/><rect x="28" y="33" width="8" height="12" fill="currentColor"/><rect x="18" y="45" width="28" height="8" rx="2" fill="currentColor"/></svg>';

function short(v) {
  if (!Number.isFinite(v)) return "?";
  if (v >= 1e6) return `${(v / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
  if (v >= 10_000) return `${Math.round(v / 1000)}K`;
  if (v >= 100) return F.fmtNum(Math.round(v));
  if (v >= 1) return F.fmtNum(Math.round(v * 10) / 10);
  if (v > 0 && v < 0.01) return "<0.01";
  return String(Math.round(v * 100) / 100);
}

/** One Wall of Shame item as its own image: download it, or hand it to the system share sheet. */
async function shareOne(view, it) {
  const sel = { ...defaultSelection(view), stats: [], impact: [], character: ["art"], achievements: [], roasts: [it.roastId] };
  const pub = validatePublic(buildPublic(view, sel)).value;
  if (!pub.roasts?.length) pub.roasts = [{ id: it.roastId, text: it.text }];
  const svg = view.data?.sample ? stampSample(renderSingle(pub, "roast", 0)) : renderSingle(pub, "roast", 0);
  try {
    const blob = await svgToPng(svg);
    const file = new File([blob], "ai-wrapped-roast.png", { type: "image/png" });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], text: "From my AI Wrapped. genclass.dev/wrapped" });
    else download(blob, "ai-wrapped-roast.png");
  } catch (e) {
    if (e?.name !== "AbortError") toast(e.message || "Could not make the image.");
  }
}

export { esc };
