// genclass.dev/wrapped/me: the story, the studio and the file drop. Data arrives in the address fragment from
// `npx genclass wrapped`, from a file the person drops, or as the labelled sample; it is read here and never sent
// anywhere (publishing a card sends only what the studio selects).
//
// Invariants: the fragment is removed from the address bar and history as soon as it is read. The data is kept in
// sessionStorage (this tab only) so a reload does not lose it; "Forget this data" clears it.

import { h, toast, reduced } from "./dom.mjs";
import { unpack, readFile, sampleData } from "./data.mjs";
import { mountStory } from "./story.mjs";
import { openStudio } from "./studio.mjs";
import { setSound, soundOn, sfx } from "./sound.mjs";
import { buildWrapped, loadingLine, concernLevel, fmtTokens, fmtNum } from "../core/index.mjs";

const root = document.getElementById("wrapped-app") ?? document.body.appendChild(h("div#wrapped-app"));
const params = new URLSearchParams(location.search);
const SS = "gw-data";

const state = { data: null, view: null, intensity: "cook", approved: new Set(), favs: new Set(), sel: null, story: null, vs: params.get("vs"), vsPub: null };

function remember() {
  try {
    sessionStorage.setItem(SS, JSON.stringify({ data: state.data, intensity: state.intensity, approved: [...state.approved], favs: [...state.favs] }));
  } catch {
    // too large for sessionStorage: the story still works until the tab is reloaded
  }
}

function forget() {
  try {
    sessionStorage.removeItem(SS);
  } catch {}
  location.replace("/wrapped/me");
}

const soundButton = h("button.ghost.sound", { type: "button", "aria-pressed": String(soundOn()), title: "Sound", onclick: () => {
  setSound(!soundOn());
  soundButton.setAttribute("aria-pressed", String(soundOn()));
  soundButton.textContent = soundOn() ? "Sound on" : "Sound off";
  sfx("pop");
} }, soundOn() ? "Sound on" : "Sound off");

async function boot() {
  let data = null;
  try {
    if (location.hash.length > 3) {
      data = await unpack(location.hash.slice(1));
      history.replaceState(null, "", location.pathname + location.search);
      if (data) state.approved = new Set();
    }
  } catch (e) {
    history.replaceState(null, "", location.pathname + location.search);
    return showDrop(`That link could not be read (${e.message}). Run npx genclass wrapped again, or drop the saved file here.`);
  }
  if (!data) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SS) ?? "null");
      if (saved?.data) {
        data = saved.data;
        state.intensity = saved.intensity ?? "cook";
        state.approved = new Set(saved.approved ?? []);
        state.favs = new Set(saved.favs ?? []);
      }
    } catch {}
  }
  if (!data && params.has("sample")) data = sampleData();
  if (!data) return showDrop();
  start(data, { intro: true });
}

function start(data, { intro = false } = {}) {
  state.data = data;
  state.view = buildWrapped(data, { intensity: state.intensity });
  if (!data.sample) remember();
  if (intro) briefing(() => story());
  else story();
}

/** The opening: what was really received, then the story. Skippable; instant with reduced motion. */
function briefing(done) {
  const s = state.view.s;
  const p = { provider: null, files: 0, bytes: 0, tokens: s.tokens, prompts: s.prompts, replies: s.replies, elapsedMs: 0, phase: "done" };
  const level = concernLevel(p);
  const lines = [
    state.data.sample ? "Opening the sample case file (a made-up year)..." : "Case file received from your computer. Nothing was uploaded.",
    s.tokens ? `${fmtTokens(s.tokens)} tokens on record.` : "No token counts on record.",
    `${fmtNum(s.prompts)} messages typed. ${fmtNum(s.conversations)} conversations.`,
    loadingLine(p, state.view.seed),
  ];
  const list = h("ol.brief-lines");
  const meter = h("div.concern", { "aria-label": `Concern level ${level} of 5` }, [0, 1, 2, 3, 4].map((k) => h("i", { class: k < level ? "on" : "" })));
  const skip = h("button.ghost", { type: "button", onclick: () => finish() }, "Skip");
  root.replaceChildren(h("section.briefing", h("p.eyebrow", "GenClass AI Wrapped"), h("h1", `Your ${s.year}, in AI`), list, h("div.concern-wrap", h("span", "Concern level"), meter), skip));
  let k = 0;
  let timer = null;
  const step = () => {
    if (k >= lines.length) {
      timer = setTimeout(finish, 900);
      return;
    }
    list.append(h("li", lines[k++]));
    sfx("tick");
    timer = setTimeout(step, 650);
  };
  let ended = false;
  function finish() {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    done();
  }
  if (reduced()) {
    lines.forEach((l) => list.append(h("li", l)));
    timer = setTimeout(finish, 1500);
  } else step();
}

function story() {
  const ctx = {
    view: state.view,
    approved: state.approved,
    favs: state.favs,
    soundButton,
    setIntensity: (id) => {
      state.intensity = id;
      const at = state.story?.index ?? 0;
      state.view = buildWrapped(state.data, { intensity: id });
      ctx.view = state.view;
      if (!state.data.sample) remember();
      state.story.rerender();
      toast(`Intensity: ${state.view.intensity === "nice" ? "Be Nice" : state.view.intensity === "cook" ? "Cook Me" : state.view.intensity === "destroy" ? "Absolutely Destroy Me" : "Classified"}`);
      void at;
    },
    openStudio: () => studio(),
    restart: () => state.story.go(0),
    onChapter: () => {
      if (!state.data.sample) remember();
    },
  };
  const shell = h("div.story-shell");
  root.replaceChildren(shell);
  state.story = mountStory(shell, ctx);
  // inside the shell, so the chapter buttons stay above it
  shell.append(footerBar());
  if (state.vs) studio();
}

function studio() {
  const sctx = { view: state.view, approved: state.approved, favs: state.favs, sel: state.sel, vs: state.vs, vsPub: state.vsPub, close: () => {
    state.sel = sctx.sel;
    state.vsPub = sctx.vsPub;
    document.querySelector(".story-shell .stage")?.focus();
  } };
  openStudio(root, sctx);
}

function footerBar() {
  return h("footer.appfoot",
    h("a", { href: "/wrapped" }, "GenClass AI Wrapped"),
    state.data?.sample ? h("span.sample-badge.small", "Sample data") : null,
    h("button.linkish", { type: "button", onclick: forget }, state.data?.sample ? "Close the sample" : "Forget this data"),
    h("a", { href: "/wrapped#privacy" }, "Privacy"),
  );
}

/** No data yet: how to get it, plus a drop zone for the saved file or a ChatGPT or Claude export. */
function showDrop(error) {
  const input = h("input", { type: "file", accept: ".json,.zip,application/json,application/zip", hidden: true, onchange: (e) => e.target.files[0] && load(e.target.files[0]) });
  const status = h("p.drop-status", { role: "status" }, error ?? "");
  const zone = h("div.dropzone", { tabindex: "0", role: "button", "aria-label": "Choose a file", onclick: () => input.click(), onkeydown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), input.click()) },
    h("b", "Drop your file here"),
    h("span", "wrapped-2026.json from the command, or a ChatGPT or Claude data export (.zip)"),
    h("small", "Read in this tab. Never uploaded."),
  );
  zone.addEventListener("dragover", (e) => (e.preventDefault(), zone.classList.add("over")));
  zone.addEventListener("dragleave", () => zone.classList.remove("over"));
  zone.addEventListener("drop", (e) => {
    e.preventDefault();
    zone.classList.remove("over");
    const f = e.dataTransfer.files?.[0];
    if (f) load(f);
  });
  async function load(file) {
    status.textContent = `Reading ${file.name}...`;
    try {
      const data = await readFile(file, (p) => (status.textContent = p.note ?? status.textContent));
      start(data, { intro: true });
    } catch (e) {
      status.textContent = e.message;
    }
  }
  root.replaceChildren(h("section.drop",
    h("p.eyebrow", "GenClass AI Wrapped"),
    h("h1", "Your year in AI, read on your own computer."),
    h("ol.steps",
      h("li", h("span", "Run this in a terminal. It asks before it reads anything, and opens your story here."), h("code.cmd", "npx genclass wrapped")),
      h("li", h("span", "Or open the file it saved, or your ChatGPT or Claude data export:"), zone, input),
    ),
    status,
    h("p", h("a.big-btn", { href: "/wrapped/me?sample=1" }, "See a sample year"), " ", h("a.ghost", { href: "/wrapped" }, "What is this?")),
  ));
}

boot().catch((e) => {
  console.error(e);
  showDrop("Something went wrong opening your Wrapped. Try the command again.");
});
