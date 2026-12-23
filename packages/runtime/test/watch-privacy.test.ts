// @vitest-environment happy-dom
// What a recording never holds (InitOptions.watch, docs/runtime/LIVE-WATCH.md section 1, TELEMETRY.md "Live Watch"):
// what someone types, wherever the page shows it (a field, a rich-text editor, a copy the app makes of it), and the
// secrets a page keeps in its addresses, <meta> elements and attributes. And what it still holds, so that the replay
// looks like the page: text, layout, state that styles select on, images with the query their service reads.

import { gunzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { watchRegistry } from "../src/watch/start.js";
import { blot, cleanCss, cleanLink, cleanPath, cleanSource, elementName, hideTokens, HIDDEN, looksSecret, MASK, record, sheetKey, typedTexts, COPY_AFTER, COPY_EVERY_MS, FLUSH_MS, type WatchEvent } from "../src/watch/index.js";
import type { TelemetryTransport } from "../src/types.js";
import { FakeClock, ScriptedDecider } from "./helpers.js";

const OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false };
const w = window as unknown as { crypto?: { getRandomValues?: unknown } };
if (typeof w.crypto?.getRandomValues !== "function") Object.defineProperty(window, "crypto", { value: globalThis.crypto, configurable: true });
// nothing here may ask the network for a stylesheet
(window as unknown as { happyDOM: { settings: { disableCSSFileLoading: boolean } } }).happyDOM.settings.disableCSSFileLoading = true;
Object.defineProperty(window, "requestIdleCallback", { value: undefined, configurable: true, writable: true });

const TYPED = "my test came back positive, do not send";
const JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
const UUID = "3f2b8c1e-9a4d-4c7b-8e21-5f6a7b8c9d0e";
const HEX = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822c";
const D = (n: number) => MASK.repeat(n);

type Chunk = { url: URL; events: WatchEvent[] };
let rt: RuntimeImpl | null = null;
async function start(watch: unknown = true) {
  const clock = new FakeClock();
  const sent: Chunk[] = [];
  const fetch = async (u: string, init?: RequestInit) => {
    const url = new URL(u);
    if (url.pathname.endsWith("/ok")) return new Response(JSON.stringify({ rec: true, live: false }), { status: 200 });
    const b = init?.body;
    sent.push({ url, events: JSON.parse(typeof b === "string" ? b : gunzipSync(Buffer.from(b as Uint8Array)).toString("utf8")) as WatchEvent[] });
    return new Response(JSON.stringify({ ok: true, live: false }), { status: 202 });
  };
  watchRegistry.senders = { fetch: fetch as unknown as typeof globalThis.fetch, beacon: undefined as never };
  const quiet: TelemetryTransport = { send: () => Promise.resolve() };
  rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF }, telemetry: { transport: quiet }, token: "gc_abcdefghijklmnopqrstuv", watch: watch as boolean }) as RuntimeImpl;
  const a = { clock, sent, rt };
  await until(a, () => sent.length > 0);
  return a;
}
type Run = { clock: FakeClock; sent: Chunk[]; rt: RuntimeImpl };
async function until(a: { clock: FakeClock }, ok: () => boolean) {
  for (let i = 0; i < 60 && !ok(); i++) {
    await new Promise((r) => setTimeout(r, 5));
    await a.clock.advance(i < 20 ? 20 : 5_000);
  }
  expect(ok()).toBe(true);
}
const all = (a: Run) => a.sent.flatMap((s) => s.events);
const json = (a: Run) => JSON.stringify(a.sent.map((s) => [decodeURIComponent(s.url.search), s.events]));
/** Every change so far is sent: a last one is waited for. */
async function flushed(a: Run) {
  const mark = document.createElement("i");
  mark.className = "mark" + a.sent.length;
  document.body.appendChild(mark);
  await until(a, () => json(a).includes(mark.className));
}
const nodes = (a: Run) => (all(a).find((e) => e[0] === "S") as unknown[])[3] as [number, number, number, string, Record<string, unknown>][];
const attrs = (a: Run, id: string) => nodes(a).find((n) => n[2] !== 3 && n[4].id === id)![4];
const texts = (a: Run) => nodes(a).filter((n) => n[2] === 3).map((n) => n[3]);
const fire = (a: Run, type: string, v: unknown) => (a.rt as unknown as { fire(t: string, v: unknown): void }).fire(type, v);
/** The user types in a field: its value changes, then the browser says so. */
function type(el: HTMLInputElement | HTMLTextAreaElement, v: string) {
  el.value = v;
  el.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}
/** The same one key at a time, as a person does: the app reads the field and draws after each. */
function keys(el: HTMLInputElement | HTMLTextAreaElement, v: string, draw?: () => void) {
  for (const c of v) {
    type(el, el.value + c);
    draw?.();
  }
}
/** The recorder's own next copy of the page (COPY_AFTER): what it holds, when the app has done nothing. */
async function freshCopy(a: Run) {
  const copies = () => all(a).filter((e) => e[0] === "S");
  const had = copies().length;
  await a.clock.advance(COPY_EVERY_MS);
  for (let i = 0; i < 4 * COPY_AFTER && copies().length === had; i++) {
    const n = a.sent.length;
    document.documentElement.setAttribute("data-n", String(i));
    await a.clock.advance(FLUSH_MS);
    for (let k = 0; k < 20 && a.sent.length === n; k++) await new Promise((r) => setTimeout(r, 1));
  }
  expect(copies().length).toBeGreaterThan(had);
  return JSON.stringify(copies()[copies().length - 1]);
}
/** Every text node the recording holds, as first sent and as changed, without dots and white space. */
const left = (a: Run) => {
  const recs = (l: unknown) => (l as unknown[][]).filter((n) => n[2] === 3).map((n) => n[3]);
  const ops = (l: unknown) => (l as unknown[][]).flatMap((o) => (o[0] === "+" ? recs(o[3]) : o[0] === "t" ? [o[2]] : []));
  return all(a).flatMap((e) => (e[0] === "S" ? recs(e[3]) : e[0] === "M" ? ops(e[2]) : [])).map((x) => String(x).replace(/[\u2022\s]/g, "")).filter((x) => x);
};

beforeEach(() => {
  Object.defineProperty(window.navigator, "webdriver", { value: false, configurable: true });
});
afterEach(() => {
  rt?.destroy();
  rt = null;
  watchRegistry.senders = undefined;
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  window.sessionStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("recordings: text typed in an editor is dots (LIVE-WATCH.md section 1)", () => {
  const hosts = [`contenteditable="true"`, `contenteditable`, `contenteditable="plaintext-only"`, `role="textbox"`, `role="searchbox" contenteditable="false"`, `class="monaco-editor"`, `class="CodeMirror cm-s-default"`];
  for (const host of hosts) {
    it(`<div ${host}>: in the first copy, while typing, and in what Enter, a paste and a mention add`, async () => {
      document.body.innerHTML = `<h1>Notes</h1><div id="ed" ${host}><p>first draft</p></div>`;
      const a = await start();
      const ed = document.getElementById("ed")!;
      const p = ed.querySelector("p")!;
      // each key changes the text node, as ProseMirror, Lexical, Slate and the browser itself do
      for (const n of [10, 20, TYPED.length]) p.firstChild!.nodeValue = TYPED.slice(0, n);
      // Enter
      const next = document.createElement("p");
      next.textContent = "second line about hunter2";
      ed.appendChild(next);
      // a paste with markup, and a mention chip that is not editable itself
      const pasted = document.createElement("blockquote");
      pasted.innerHTML = `<b>pasted words</b> <a href="https://bank.example/transfer/42?to=ada" title="pasted title">pasted link</a><span contenteditable="false" data-id="ada-lovelace" data-type="mention" data-label="Ada Lovelace">@Ada Lovelace</span><img src="data:image/png;base64,cGFzdGVk" alt="pasted picture">`;
      ed.appendChild(pasted);
      document.querySelector("h1")!.textContent = "Notes, saved";
      await flushed(a);
      const out = json(a);
      for (const s of ["first draft", "came back", "positive", "second line", "hunter2", "pasted", "Lovelace", "ada-", "to=ada", "transfer", "cGFzdGVk"]) expect(out, s).not.toContain(s);
      // what the page itself says is still there, and the replay sees that something was typed
      expect(out).toContain("Notes, saved");
      expect(texts(a)).toContain(D(11));
      expect(all(a).some((e) => e[0] === "M" && (e[2] as unknown[][]).some((o) => o[0] === "t" && o[2] === D(24)))).toBe(true);
      // the state a style selects on stays
      expect(out).toContain('"data-type":"mention"');
    });
  }

  it("designMode makes the whole page one", async () => {
    document.body.innerHTML = `<p>${TYPED}</p>`;
    Object.defineProperty(document, "designMode", { value: "on", configurable: true });
    try {
      expect(json(await start())).not.toContain("positive");
    } finally {
      Object.defineProperty(document, "designMode", { value: "off", configurable: true });
    }
  });

  it("white space between an editor's blocks is no text: it stays, so the replay has no dots of its own there", async () => {
    document.body.innerHTML = `<div contenteditable="true">\n  <p>a b</p>\n  <p>\u200b</p></div>`;
    expect(texts(await start())).toEqual(["\n  ", D(3), "\n  ", "\u200b"]);
  });

  it("data-genclass-unmask on the editor or around it shows its text, as it does a field's; e-mail addresses stay dots", async () => {
    document.body.innerHTML = `<div data-genclass-unmask><div contenteditable="true">Title of the poll, ask bob@example.com</div></div><div contenteditable="true"><p data-genclass-unmask>not the field</p></div>`;
    const a = await start();
    expect(texts(a)[0]).toBe(`Title of the poll, ask ${D(15)}`);
    // on something in the editor it means nothing: "the field or an ancestor"
    expect(texts(a)[1]).toBe(D(13));
  });

  it("an editor with a secret name keeps not even the length, nor does a one-time code drawn as boxes", async () => {
    document.body.innerHTML = `<div contenteditable="true" aria-label="Password">hunter2</div><div data-input-otp-container><div><div>4</div><div>8</div><div>3</div></div><input autocomplete="one-time-code" value="483"></div>`;
    const a = await start();
    expect(texts(a)).toEqual(["", "", "", ""]);
  });

  it("what was typed stays typed when the editor is closed: on a later copy of the page and in what the app then shows", async () => {
    document.body.innerHTML = `<h2 id="t" contenteditable="true">Untitled</h2><p id="other">Page text</p>`;
    const a = await start();
    const t = document.getElementById("t")!;
    t.firstChild!.nodeValue = "Divorce papers";
    await flushed(a);
    t.removeAttribute("contenteditable");
    t.firstChild!.nodeValue = "Divorce papers 2";
    const crumb = document.createElement("nav");
    crumb.innerHTML = "<a href='/d/1'>Divorce papers</a>";
    document.body.appendChild(crumb);
    await flushed(a);
    expect(json(a)).not.toContain("Divorce");
    expect(json(a)).toContain("Page text");
  });

  it("with maskText an editor's own name and hint are dots, as every text is", async () => {
    document.body.innerHTML = `<div id="a" contenteditable="true" aria-label="Note on Ada" title="Ada">Ada</div>`;
    expect(json(await start({ maskText: true }))).not.toContain("Ada");
  });

  it("an editor's own name and hint are the app's words, unless they repeat what is written in it", async () => {
    document.body.innerHTML = `<div id="a" contenteditable="true" aria-label="Write a message" data-placeholder="Say hi">secret words</div><div id="b" contenteditable="true" title="secret words">secret words</div>`;
    const a = await start();
    expect(attrs(a, "a")).toMatchObject({ "aria-label": "Write a message", "data-placeholder": "Say hi" });
    expect(attrs(a, "b").title).toBe(D(12));
  });
});

describe("recordings: copies the app makes of typed text are dots too", () => {
  it("in an attribute on, around or next to the field: the auto-growing textarea, a title, a custom element's value", async () => {
    document.body.innerHTML = `<div id="grow" data-replicated-value="${TYPED}"><textarea>${TYPED}</textarea></div><label id="lab" data-value="winter tires"><input value="winter tires"></label><input id="own" value="winter tires" title="winter tires" data-last="winter tires"><my-field id="cu" value="winter tires" label="Search"></my-field>`;
    const a = await start();
    expect(json(a)).not.toMatch(/positive|winter/);
    expect(attrs(a, "grow")["data-replicated-value"]).toBe(D(24));
    expect(attrs(a, "lab")["data-value"]).toBe(D(12));
    expect(attrs(a, "own")).toMatchObject({ title: D(12), "data-last": D(12) });
    expect(attrs(a, "cu")).toMatchObject({ value: D(12), label: "Search" });
  });

  it("as text or in an attribute anywhere, once it was typed on this page: a preview, an <output>, the sent message", async () => {
    document.body.innerHTML = `<input id="q"><output id="o">0</output><p id="p">Nothing yet</p><ul id="ul"></ul>`;
    const a = await start();
    const q = document.getElementById("q") as HTMLInputElement;
    for (const v of ["win", "winter", "winter tires"]) {
      type(q, v);
      document.getElementById("o")!.textContent = v;
      document.getElementById("p")!.setAttribute("data-query", v);
    }
    q.value = "";
    document.getElementById("ul")!.innerHTML = `<li title="winter tires">winter tires</li><li>Winter tires, 4 for $400</li>`;
    await flushed(a);
    const out = json(a);
    expect(out).not.toContain("winter");
    // page text that is not what was typed stays readable
    expect(out).toContain("Winter tires, 4 for $400");
    expect(out).toContain("Nothing yet");
  });

  it("a long text also inside a longer one, line by line, and while the copy lags behind the field; a short one is a word of the page's", async () => {
    document.body.innerHTML = `<textarea id="t"></textarea><div id="b" data-v="0"></div>`;
    const a = await start();
    const t = document.getElementById("t") as HTMLTextAreaElement;
    for (let i = 10; i <= TYPED.length; i++) type(t, TYPED.slice(0, i));
    type(t, `${TYPED}\nand a second line`);
    type(t, "tires");
    const b = document.getElementById("b")!;
    b.setAttribute("data-v", TYPED.slice(0, 25));
    b.innerHTML = `<p title="Edit: ${TYPED}">Saved "${TYPED}" just now</p><p>and a second line</p><p>${TYPED.slice(0, 20)}</p><p>Winter tires</p>`;
    await flushed(a);
    const out = json(a);
    expect(out).not.toMatch(/my test|positive|second line/);
    expect(out).toContain(`Saved \\"${D(24)}\\" just now`);
    expect(out).toContain("Winter tires");
  });

  it("in an error's text and a finding's subject, as typed and as an address has it", async () => {
    document.body.innerHTML = `<input id="q"><textarea id="t"></textarea>`;
    const a = await start();
    type(document.getElementById("q") as HTMLInputElement, "ada");
    type(document.getElementById("q") as HTMLInputElement, "ada lovelace");
    type(document.getElementById("t") as HTMLTextAreaElement, "half a character \ud800");
    type(document.getElementById("t") as HTMLTextAreaElement, TYPED.repeat(3));
    a.rt.reportError(new TypeError(`no user called ada lovelace, token ${JWT}`), { source: "app.js:12" });
    // the message is cut in the middle of what was typed
    a.rt.reportError(new TypeError(`cannot save ${TYPED.repeat(3)}`), { source: "app.js:13" });
    fire(a, "detect", { diagnosis: "failing", detection: "likely", subject: "GET /api/users/ada%20lovelace" });
    await flushed(a);
    const flags = all(a).filter((e) => e[0] === "F").map((e) => e[3]);
    expect(flags).toEqual([
      { m: expect.stringContaining(`TypeError: no user called ${D(12)}, token ${HIDDEN}`), s: "app.js:12" },
      { m: expect.stringContaining(`TypeError: cannot save ${D(24)}`), s: "app.js:13" },
      { d: "failing", w: `GET /api/users/${D(14)}` },
    ]);
    expect(json(a)).not.toMatch(/lovelace|positive|eyJ/);
  });

  it("a password is never read, and choices, short texts and unmasked fields are not taken for typed text", async () => {
    document.body.innerHTML = `<input id="pw" type="password"><input id="c" type="checkbox" value="premium"><input id="u" data-genclass-unmask><ul id="ul"></ul>`;
    const pw = document.getElementById("pw") as HTMLInputElement;
    let read = 0;
    const a = await start();
    Object.defineProperty(pw, "value", { get: () => (read++, "hunter22"), configurable: true });
    pw.dispatchEvent(new Event("input", { bubbles: true }));
    document.getElementById("c")!.dispatchEvent(new Event("change", { bubbles: true }));
    type(document.getElementById("u") as HTMLInputElement, "public poll");
    document.getElementById("ul")!.innerHTML = `<li>premium</li><li>public poll</li>`;
    await flushed(a);
    expect(read).toBe(0);
    for (const s of ["premium", "public poll"]) expect(json(a)).toContain(`"${s}"`);
    expect(json(a)).not.toContain("hunter");
  });
});

describe("recordings: typed text stays known, however much was typed and however the app shows it (LIVE-WATCH.md section 1)", () => {
  const WORDS = "I you he she they have had was not very sick alone afraid tired angry home work doctor money pills night kids".split(" ");
  const message = (i: number) => Array.from({ length: 3 + (i % 6) }, (_, k) => WORDS[(i * 7 + k * 5 + i * k) % WORDS.length]).join(" ");
  const chat = `<ul id="log"></ul><textarea id="m"></textarea>`;
  const send = (m: HTMLTextAreaElement) => {
    const li = document.createElement("li");
    li.textContent = m.value;
    document.getElementById("log")!.append(li);
    type(m, "");
  };

  it("60 messages typed key by key: dots when sent, when the app draws its list again and in the recorder's own next copy", async () => {
    document.body.innerHTML = chat;
    const a = await start();
    const m = document.getElementById("m") as HTMLTextAreaElement;
    const said = ["I am pregnant", "please help me", "he hits me", ...Array.from({ length: 57 }, (_, i) => message(i))];
    for (const x of said) {
      keys(m, x);
      send(m);
    }
    await flushed(a);
    const log = document.getElementById("log")!;
    log.innerHTML = String(log.innerHTML);
    await flushed(a);
    const copy = await freshCopy(a);
    for (const x of said) expect(json(a).includes(x) || copy.includes(x), x).toBe(false);
    expect((copy.match(/\["?\d+,\d+,3,"\u2022+/g) ?? []).length).toBe(60);
  });

  it("a form of 16 fields, then a review step on the same page", async () => {
    const answers = Array.from({ length: 16 }, (_, i) => (i % 2 ? message(i) + " and nobody knows it" : message(i)));
    document.body.innerHTML = answers.map((_, i) => `<input id="f${i}">`).join("");
    const a = await start();
    answers.forEach((x, i) => keys(document.getElementById(`f${i}`) as HTMLInputElement, x));
    document.body.innerHTML = `<dl>${answers.map((x) => `<dd>${x}</dd>`).join("")}</dl>`;
    await flushed(a);
    for (const x of answers) expect(json(a), x).not.toContain(x);
  });

  it("an editor and its HTML preview drawn in one task: no text goes key by key, in the first line or the next", async () => {
    document.body.innerHTML = `<div id="pv"></div><div id="ed" contenteditable="true"><p></p></div>`;
    const a = await start();
    const ed = document.getElementById("ed")!;
    const pv = document.getElementById("pv")!;
    for (const line of ["I have HIV", "my husband does not know about it yet"]) {
      const p = document.createElement("p");
      p.append("");
      ed.append(p);
      for (let i = 1; i <= line.length; i++) {
        // the preview first: the order of the observer's records is not the order that counts
        const html = ed.innerHTML.replace(/<p>[^<]*<\/p>$/, `<p>${line.slice(0, i)}</p>`);
        pv.innerHTML = html;
        p.firstChild!.nodeValue = line.slice(0, i);
        await Promise.resolve();
      }
    }
    await flushed(a);
    // a line's first two characters are no text yet
    expect([...new Set(left(a))].sort()).toEqual(["I", "m", "my"]);
    expect(json(a)).not.toMatch(/HIV|husband|yet/);
  });

  it("an editor's lines shown as one text: innerText, textContent, with a space between, in an attribute further out and in the title", async () => {
    document.body.innerHTML = `<div id="w"><div><div id="ed" contenteditable="true"><div>I have HIV</div><div>tell nobody</div></div></div></div>`;
    const a = await start();
    const shows = ["I have HIV\ntell nobody", "I have HIV\n\ntell nobody", "I have HIVtell nobody", "You: I have HIV tell nobody"];
    for (const x of shows) document.body.append(Object.assign(document.createElement("pre"), { textContent: x }));
    document.getElementById("w")!.setAttribute("data-value", shows[0]!);
    document.title = `Draft: ${shows[0]}`;
    await flushed(a);
    expect(json(a)).not.toMatch(/HIV|nobody/);
    // the line break stays, so the replay's text has as many lines
    expect(json(a)).toContain(`${D(10)}\\n${D(11)}`);
  });

  it("a textarea of 40 lines with empty ones between, with a preview of one <p> a line", async () => {
    document.body.innerHTML = `<textarea id="t"></textarea><div id="pv"></div>`;
    const a = await start();
    const t = document.getElementById("t") as HTMLTextAreaElement;
    const pv = document.getElementById("pv")!;
    const lines = Array.from({ length: 40 }, (_, i) => (i % 3 ? message(i) : `Entry ${i}: the pain in my chest is back again`));
    const draw = () => void (pv.innerHTML = t.value.split(/\n+/).map((l) => `<p>${l}</p>`).join(""));
    for (const l of lines) {
      type(t, t.value + l.slice(0, -1));
      keys(t, l.slice(-1) + "\n\n", draw);
    }
    await flushed(a);
    for (const l of lines) expect(json(a), l).not.toContain(l);
    expect(json(a)).not.toMatch(/Entry|chest/);
  });

  it("two texts with one beginning, a piece from the middle of one, and one that a list cuts short", async () => {
    document.body.innerHTML = chat;
    const a = await start();
    const m = document.getElementById("m") as HTMLTextAreaElement;
    for (const x of ["My test result for HIV came back positive", "My test result for sugar was fine", "I have a lump and told no one"]) {
      keys(m, x);
      type(m, "");
    }
    document.getElementById("log")!.innerHTML = `<li>My test result for HIV came back positive</li><li>... for HIV came back positive, she wrote</li><li>My test result for sugar was fine</li><li title="You said: I have a lump and told no one">You: I have a lum\u2026</li>`;
    await flushed(a);
    expect(json(a)).not.toMatch(/HIV|sugar|positive|lum/);
    expect(json(a)).toContain(", she wrote");
  });

  it("the text as an app formats it: Markdown, a list, curly quotes, one word in bold", async () => {
    document.body.innerHTML = `<textarea id="t"></textarea><div id="pv"></div>`;
    const a = await start();
    keys(document.getElementById("t") as HTMLTextAreaElement, "# My diary\n- buy pills\nI have **HIV** and can't tell -- not even Mark...");
    document.getElementById("pv")!.innerHTML = "<h2>My diary</h2><ul><li>buy pills</li></ul><p>I have <b>HIV</b> and <i>can\u2019t</i> tell \u2014 not even <a href='/u/7'>Mark</a>\u2026</p>";
    await flushed(a);
    expect(json(a)).not.toMatch(/diary|pills|HIV|have|tell|even|Mark/);
  });

  it("typed before the recording began (consent given later), in a field, an editor and a shadow root", async () => {
    document.body.innerHTML = `<h2>${TYPED}</h2><p>secret plan</p><p>he hits me</p><textarea id="t"></textarea><div contenteditable="true">secret plan</div><div id="host"></div>`;
    (document.getElementById("t") as HTMLTextAreaElement).value = TYPED;
    document.getElementById("host")!.attachShadow({ mode: "open" }).innerHTML = `<input value="he hits me">`;
    const a = await start();
    expect(json(a)).not.toMatch(/positive|secret|hits/);
  });

  it("on a page nobody has touched, what the page put in a field is the page's", async () => {
    document.body.innerHTML = `<h1>Winter tires 205</h1><input value="Winter tires 205"><p>restored draft</p><textarea id="t"></textarea>`;
    (document.getElementById("t") as HTMLTextAreaElement).value = "restored draft";
    Object.defineProperty(window.navigator, "userActivation", { value: { hasBeenActive: false }, configurable: true });
    try {
      const a = await start();
      expect(texts(a)).toContain("Winter tires 205");
      // but not what the browser filled in again
      expect(json(a)).not.toContain("restored draft");
    } finally {
      Object.defineProperty(window.navigator, "userActivation", { value: undefined, configurable: true });
    }
  });

  it("a value that a script writes on a key press, with no input event, and one a password manager's event brings", async () => {
    document.body.innerHTML = `<input id="q"><p id="p"></p><input id="r">`;
    const a = await start();
    const q = document.getElementById("q") as HTMLInputElement;
    q.focus();
    q.value = "he hits me";
    document.getElementById("p")!.textContent = "he hits me";
    await flushed(a);
    const r = document.getElementById("r") as HTMLInputElement;
    r.value = "12 Byron Road";
    const e = new Event("input", { bubbles: true, composed: true });
    Object.defineProperty(e, "isTrusted", { value: false });
    r.dispatchEvent(e);
    document.getElementById("p")!.textContent = "12 Byron Road";
    await flushed(a);
    expect(json(a)).not.toMatch(/hits|Byron/);
  });

  it("in an address: a map's or a QR code's parameter, a part of a path, the page's own path, a drawn picture", async () => {
    document.body.innerHTML = `<input id="q"><img id="i"><img id="n"><img id="d"><img id="s"><a id="a">x</a>`;
    const a = await start();
    const q = document.getElementById("q") as HTMLInputElement;
    keys(q, "12 Byron Road, Peterborough");
    const enc = encodeURIComponent(q.value);
    document.getElementById("i")!.setAttribute("src", `https://maps.example/staticmap?zoom=9&center=${enc}`);
    document.getElementById("n")!.setAttribute("src", `https://qr.example/make/${enc.replace(/%20/g, "+")}.png`);
    document.getElementById("d")!.setAttribute("src", `data:image/svg+xml,%3Csvg%3E%3Ctext%3E${enc}%3C/text%3E%3C/svg%3E`);
    document.getElementById("a")!.setAttribute("href", `/search/${enc}`);
    // a file that is named as people type is the shop's: the replay needs it
    type(q, "winter tires");
    document.getElementById("s")!.setAttribute("src", "/_next/image?url=%2Fimg%2Fwinter-tires.jpg&w=640");
    window.history.replaceState(null, "", `/find/${enc}`);
    fire(a, "event", { kind: "nav" });
    await flushed(a);
    expect(json(a)).not.toMatch(/Byron|Peterborough/);
    expect(json(a)).toContain('"https://maps.example/staticmap?zoom=9"');
    expect(json(a)).toContain(`"https://qr.example/make/${HIDDEN}"`);
    expect(json(a)).toContain(`"/search/${HIDDEN}"`);
    expect(json(a)).toContain('"/_next/image?url=%2Fimg%2Fwinter-tires.jpg&w=640"');
    expect(all(a).find((e) => e[0] === "U")![2]).toBe("/find/:id");
  });

  it("the page's own words stay: one typed word in them, the beginning of a typed line a while later, other capitals", async () => {
    document.body.innerHTML = `<nav><a>Home</a><a>Help</a></nav><p>Results for tires</p><p>Winter Tires, 4 for $400</p><textarea id="m"></textarea>`;
    const a = await start();
    const m = document.getElementById("m") as HTMLTextAreaElement;
    keys(m, "tires");
    type(m, "");
    keys(m, "Home is where I want to go now, and nobody in this house listens to me or asks how I am, not even when I say it out loud. ".repeat(2));
    type(m, "");
    keys(m, "winter tires, 4 for the car");
    const copy = await freshCopy(a);
    for (const x of ["Home", "Help", "Results for tires", "Winter Tires, 4 for $400"]) expect(copy).toContain(`"${x}"`);
  });

  it("data-genclass-unmask on the field shows its text everywhere; around a copy it shows nothing of another field's", async () => {
    document.body.innerHTML = `<input id="q" data-genclass-unmask><input id="r"><p id="p"></p><div data-genclass-unmask><p id="s"></p></div>`;
    const a = await start();
    type(document.getElementById("q") as HTMLInputElement, "public poll title");
    type(document.getElementById("r") as HTMLInputElement, "nobody may know this");
    document.getElementById("p")!.textContent = "public poll title";
    document.getElementById("s")!.textContent = "nobody may know this";
    await flushed(a);
    expect(json(a)).toContain('"public poll title"');
    expect(json(a)).not.toContain("nobody");
  });
});

describe("typedTexts: what is remembered of typed text", () => {
  const known = (...v: string[]) => {
    const t = typedTexts();
    for (const x of v) t.saw({}, x);
    return t;
  };
  const hide = (t: ReturnType<typeof typedTexts>, s: string, how?: 0 | 1 | 2) => blot(s, t.at(s, how));

  it("finds a run of 12 letters and digits anywhere, a shorter line only as a line, one of two words inside a text too", () => {
    const t = known("my test came back positive", "HIV", "he hits me", "tires");
    expect(hide(t, "see: test came back p.")).toBe(`see: ${D(16)}.`);
    expect(hide(t, "HIV")).toBe(D(3));
    expect(hide(t, "HIV clinic")).toBe("HIV clinic");
    expect(hide(t, "Winter tires")).toBe("Winter tires");
    expect(hide(t, "Winter tires", 1)).toBe(`Winter ${D(5)}`);
    expect(hide(t, "You: he hits me!")).toBe(`You: ${D(10)}!`);
    expect(hide(t, "My Test Came Back")).toBe("My Test Came Back");
    expect(t.all("he+hits+me")).toBe(true);
    expect(t.all("he hits me not")).toBe(false);
  });

  it("a letter that the app shows before the field has it goes with the rest of its line", () => {
    const t = known("my husband does not know");
    expect(hide(t, "my husband does not know a")).toBe(D(24));
    expect(hide(known("he hits m"), "he hits me")).toBe(D(10));
  });

  it("a field that two texts pass through forgets neither, and forgets the beginnings that nobody showed", () => {
    const t = typedTexts();
    const one = {};
    const two = {};
    const write = (f: object, v: string) => {
      for (let i = 1; i <= v.length; i++) t.saw(f, v.slice(0, i));
    };
    write(one, "Adam");
    write(two, "Adam Lovelace");
    write({}, "something long and different, typed over two hundred keys ".repeat(5));
    expect(t.at("Adam")).toHaveLength(2);
    expect(t.at("Adam Lo")).toHaveLength(0);
    expect(t.at("Adam Lovelace")).toHaveLength(2);
  });

  it("holds a bounded amount, the newest, and a pass over any text is linear", () => {
    const t = typedTexts();
    const field = {};
    let long = "";
    for (let i = 0; i < 3_000; i++) long += `line ${i} of a very long paste ${(i * 7919) % 9973}\n`;
    t.saw(field, long);
    expect(t.at("line 7 of a very long paste")).toHaveLength(2);
    // one key more in a long text reads the text around it
    const began = performance.now();
    for (let i = 0; i < 200; i++) t.saw(field, (long += "x"));
    expect(performance.now() - began).toBeLessThan(500);
    for (const s of ["a", "a ", " ", "ab\n", "\n", "A1", "\u2022", "line 7 of a very long paste ", "li ne ", "\ud800", "%", "\0"]) {
      const text = s.repeat(Math.ceil(200_000 / s.length));
      const b = performance.now();
      blot(text, t.at(text, 1));
      typedTexts().saw({}, text);
      expect(performance.now() - b, JSON.stringify(s)).toBeLessThan(1_500);
    }
  });
});

describe("recordings: addresses (LIVE-WATCH.md section 1)", () => {
  it("a link or a form says where it leads: no query, no fragment, and of an address that is no page only the scheme", () => {
    const want: Record<string, string> = {
      "/magic?token=abc#x": "/magic", "https://shop.example/a/b?c=1": "https://shop.example/a/b", "?token=abc": "#", "#section": "#", "": "",
      "cart": "cart", "../up?x=1": "../up", "//cdn.example/x?y": "//cdn.example/x", "https://user:pw@shop.example/x": "https://shop.example/x",
      "mailto:ada@example.com?subject=Hi": "mailto:", "tel:+14165550199": "tel:", "SMS:+14165550199?body=x": "sms:", " whatsapp://send?text=hi": "whatsapp:", "data:text/html,hi": "data:",
      // the parts of a path that are secrets, wherever they stand
      [`/reset/${JWT}`]: `/reset/${HIDDEN}`, [`/verify/${HEX}/done`]: `/verify/${HIDDEN}/done`, [`/orders/${UUID}`]: `/orders/${HIDDEN}`, "/u/ada%40example.com/x": `/u/${HIDDEN}/x`,
      "/unsubscribe/YWRhQGV4YW1wbGUuY29tOjQyMTc=": `/unsubscribe/${HIDDEN}`, "/invite/Ab3xY9": `/invite/${HIDDEN}`, "/cart;jsessionid=1A2B3C": "/cart", "/call/4165550199": `/call/${HIDDEN}`,
      "/s/InR5cCI6.IkpXVCJ9x8.Zjg0YmQ1": `/s/${HIDDEN}`,
      // and names, numbers and dates are not
      "/products/winter-tires-205-55r16-91h": "/products/winter-tires-205-55r16-91h", "/p/iPhone-15-Pro-Max-256GB": "/p/iPhone-15-Pro-Max-256GB", "/blog/2026/12/23/what-we-learned": "/blog/2026/12/23/what-we-learned",
      "/invite/accept": "/invite/accept", "/orders/42817": "/orders/42817", "/docs/getStartedWithRecordingsAndHeatmaps": "/docs/getStartedWithRecordingsAndHeatmaps",
    };
    for (const [from, to] of Object.entries(want)) expect(cleanLink(from), from).toBe(to);
    expect(cleanLink("/patients/ada-lovelace?x=1", true)).toBe(`/${HIDDEN}/${HIDDEN}`);
  });

  it("an image keeps the query its service reads, and loses what looks secret in it, by name, by value and in an address inside", () => {
    const same = [
      "/_next/image?url=%2Fimg%2Fhero.jpg&w=640&q=75", "/_next/image?url=https%3A%2F%2Fcdn.sanity.io%2Fimages%2Fabc%2Fproduction%2F9f86d081884c7d659a2feaa0c55ad015-800x600.png%3Fw%3D800&w=640&q=75",
      "https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=800&q=80", "https://cdn.shopify.com/s/files/1/0533/x.png?v=1690000000&width=600",
      "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;700&family=Roboto+Mono&display=swap", "https://cdn.jsdelivr.net/npm/bootstrap@5.3.0/dist/css/bootstrap.min.css", "/img/logo@2x.png",
      "https://res.cloudinary.com/demo/image/upload/c_fill,w_400/v1/sample.jpg", "/icons.svg#cart", "/font.eot?#iefix", "/a.png?", "/img/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b.webp", "data:image/svg+xml,%3Csvg token=1 a?b=c&token=x",
      "https://ui-avatars.com/api/?name=A+L&size=64", "/keyboard.png?keyword=tires&author=x&monkey=1",
    ];
    for (const u of same) expect(cleanSource(u), u).toBe(u);
    const want: Record<string, string> = {
      "/avatar.png?token=abc&w=64": "/avatar.png?w=64", "/x.png?access_token=abc": "/x.png", "/x.png?w=1&sig=q&sv=2024&se=2026-12-23": "/x.png?w=1&sv=2024&se=2026-12-23",
      "https://b.s3.amazonaws.com/a.png?X-Amz-Algorithm=AWS4&X-Amz-Credential=AKIA&X-Amz-Date=1&X-Amz-Signature=ab&w=1": "https://b.s3.amazonaws.com/a.png?w=1",
      "https://d1.cloudfront.net/a.png?Expires=1&Signature=ab&Key-Pair-Id=APK&Policy=x": "https://d1.cloudfront.net/a.png?Expires=1",
      "https://maps.googleapis.com/maps/api/staticmap?center=Toronto&zoom=9&key=AIza": "https://maps.googleapis.com/maps/api/staticmap?center=Toronto&zoom=9",
      "/x.png?authCode=1&user%5Bpassword%5D=2&jwt=3&w=4": "/x.png?w=4", [`/x.png?a=${JWT}&b=${HEX}&w=4`]: "/x.png?w=4", "/x.png?who=ada%40example.com&w=4": "/x.png?w=4",
      "/_next/image?url=%2Fapi%2Ffile%3Fid%3D7%26token%3Dabc&w=640": "/_next/image?url=%2Fapi%2Ffile%3Fid%3D7&w=640",
      "https://qr.example/?size=200&data=otpauth%3A%2F%2Ftotp%2FShop%3Fsecret%3DABC": "https://qr.example/?size=200",
      [`/files/${JWT}/a.png`]: `/files/${HIDDEN}/a.png`, "https://u:p@cdn.example/a.png": "https://cdn.example/a.png", "/a.png#access_token=abc": "/a.png",
    };
    for (const [from, to] of Object.entries(want)) expect(cleanSource(from), from).toBe(to);
  });

  it("url()s in styles, whole sheets and added rules are cleaned as images are; other CSS is not touched", () => {
    for (const css of [`.a{color:red}`, `.a::after{content:"Sure? yes/no #1 & more"}`, `@font-face{src:url("x.woff2?v=4.7.0") format("woff2"),url(x.eot?#iefix)}`, `a[href="/x"]{background:url(data:image/svg+xml;utf8,<svg?token=1>)}`, `.b{content:'it''s?'}`]) expect(cleanCss(css), css).toBe(css);
    expect(cleanCss(`.a{background:url(/a.png?token=abc&w=1),url( "/b.png?sig=x" )}@import '/c.css?key=abc';.d{background:image-set("d.png?token=abc" 1x, 'e.png?w=2' 2x)}`)).toBe(
      `.a{background:url(/a.png?w=1),url( "/b.png" )}@import '/c.css';.d{background:image-set("d.png" 1x, 'e.png?w=2' 2x)}`,
    );
  });

  it("parameters after a ';', an address encoded as one part of a path or twice, and a one-time link's part by any name", () => {
    const want: Record<string, string> = {
      "/a.png?a=1;token=abc123;w=2": "/a.png?a=1;w=2", "/fetch/w_400/https%3A%2F%2Fx.example%2Fa.png%3Ftoken%3Dabc123%26w%3D1": "/fetch/w_400/https%3A%2F%2Fx.example%2Fa.png%3Fw%3D1",
      "/a.png?u=https%253A%252F%252Fx.example%252Fa.png%253Ftoken%253Dabc123&w=1": "/a.png?w=1", "/a.png?u=https%253A%252F%252Fx.example%252Fa.png&w=1": "/a.png?u=https%253A%252F%252Fx.example%252Fa.png&w=1",
    };
    for (const [from, to] of Object.entries(want)) expect(cleanSource(from), from).toBe(to);
    for (const p of ["verify-email", "accept-invite", "email-confirmation"]) expect(cleanLink(`/${p}/Ab3xY9`)).toBe(`/${p}/${HIDDEN}`);
    expect(cleanLink("/login/https%3A%2F%2Fx.example%3Ftoken%3Dabc123")).toBe(`/login/${HIDDEN}`);
  });

  it("a comment, an escape or a line end in the CSS does not stop the cleaning of what comes after it", () => {
    const u = "/a.png?token=abc123&w=1";
    const c = "/a.png?w=1";
    const want: Record<string, string> = {
      [`/* the hero's photo */ .b{background-image:url('${u}')}`]: `/* the hero's photo */ .b{background-image:url('${c}')}`,
      [`.q::before{content:"\\""}.c{background-image:url("${u}")}`]: `.q::before{content:"\\""}.c{background-image:url("${c}")}`,
      [`.content-\\[\\'\\]{color:red}.b{background:url('${u}')}`]: `.content-\\[\\'\\]{color:red}.b{background:url('${c}')}`,
      [`.a{content:"x\n}.b{background:url("${u}")}`]: `.a{content:"x\n}.b{background:url("${c}")}`,
      [`.b{background:url("/a b.png?token=abc123")}`]: `.b{background:url("/a b.png")}`,
      [`.b{background:url(/a\\(1\\).png?tok\\65n=abc123)}`]: `.b{background:url(/a\\28 1\\29 .png)}`,
      [`/* from https://x.example${u} */.a{}`]: `/**/.a{}`,
      [`.a{background:url(${u}`]: `.a{background:url(${c}`,
    };
    for (const [from, to] of Object.entries(want)) expect(cleanCss(from), from).toBe(to);
    for (const same of [`.a::after{content:"\\201C Why? \\201D"}`, `.md\\:w-1\\/2{width:50%}/* it's fine */`]) expect(cleanCss(same)).toBe(same);
  });

  it("in a page: every attribute that holds one, the page's own address and the route", async () => {
    window.history.replaceState(null, "", `/reset/${JWT}/step?token=abc#frag`);
    document.head.innerHTML = `<style>.a{background:url("/a.png?token=abc123&w=1")}</style><link rel="icon" href="/i.png?sig=abc123&v=2">`;
    document.body.innerHTML = `<a id="a" href="/magic?token=abc123">x</a><a id="m" href="mailto:ada@example.com">x</a><a id="js" href="java&#10;script:alert(1)">x</a><form id="f" action="/login?next=/x&csrf=abc123"><button id="b" formaction="/go?key=abc123" value="${HEX}">Go</button></form><img id="i" src="/a.png?token=abc123&w=64" srcset="/a.png?token=abc123&w=64 1x, /a.png?token=abc123&w=128, /b.png 2x"><video id="v" poster="/p.jpg?signature=abc123"></video><div id="s" style="background-image:url('/bg.png?token=abc123')"></div><div id="d" data-href="https://shop.example/x?token=abc123" data-src="/lazy.png?token=abc123"></div><blockquote id="q" cite="https://news.example/a?token=abc123">q</blockquote><svg><a id="sa" xlink:href="/x?token=abc123"></a><use id="u" href="/icons.svg?token=abc123#cart"></use></svg>`;
    const a = await start();
    const out = json(a);
    for (const s of ["abc123", "eyJ", "ada@", "alert", HEX]) expect(out, s).not.toContain(s);
    expect((all(a)[0] as unknown[])[2]).toMatchObject({ url: `http://localhost:3000/reset/${HIDDEN}/step`, route: "/reset/:id/step" });
    expect(a.sent[0]!.url.searchParams.get("u")).toBe("/reset/:id/step");
    expect(attrs(a, "a").href).toBe("/magic");
    expect(attrs(a, "m").href).toBe("mailto:");
    expect(attrs(a, "js").href).toBeUndefined();
    expect(attrs(a, "f").action).toBe("/login");
    expect(attrs(a, "b")).toMatchObject({ formaction: "/go", value: HIDDEN });
    expect(attrs(a, "i")).toMatchObject({ src: "/a.png?w=64", srcset: "/a.png?w=64 1x, /a.png?w=128, /b.png 2x" });
    expect(attrs(a, "v").poster).toBe("/p.jpg");
    expect(attrs(a, "s").style).toContain("/bg.png");
    expect(attrs(a, "d")).toMatchObject({ "data-href": "https://shop.example/x", "data-src": "/lazy.png" });
    expect(attrs(a, "q").cite).toBe("https://news.example/a");
    expect(attrs(a, "sa")["xlink:href"]).toBe("/x");
    expect(attrs(a, "u").href).toBe("/icons.svg#cart");
    expect(texts(a)).toContain(`.a{background:url("/a.png?w=1")}`);
    // and when one changes later, or the app goes to another page
    document.getElementById("a")!.setAttribute("href", "/again?token=abc123");
    document.getElementById("i")!.setAttribute("src", "/c.png?token=abc123&w=64");
    window.history.replaceState(null, "", `/share/${JWT}`);
    fire(a, "event", { kind: "nav" });
    await flushed(a);
    expect(json(a)).not.toMatch(/abc123|eyJ/);
    expect(json(a)).toContain('"/c.png?w=64"');
    expect(all(a).find((e) => e[0] === "U")![2]).toBe("/share/:id");
  });

  it("a linked sheet sent as its text: its url()s and its own address, and the key is of what was sent", async () => {
    document.head.innerHTML = `<link id="l" rel="stylesheet" href="https://shop.example/a.css?token=abc123">`;
    const css = `.a { background: url("/a.png?token=abc123&w=1"); }`;
    Object.defineProperty(document.getElementById("l")!, "sheet", { value: { href: "https://shop.example/a.css?token=abc123", cssRules: [{ cssText: css }] }, configurable: true });
    const a = await start();
    const clean = `.a { background: url("/a.png?w=1"); }`;
    expect(attrs(a, "l")).toMatchObject({ href: "https://shop.example/a.css", ":cssbase": "https://shop.example/a.css", ":css": clean, ":csskey": sheetKey("https://shop.example/a.css", clean) });
    expect(json(a)).not.toContain("abc123");
  });
});

describe("recordings: <meta> elements and other attributes (LIVE-WATCH.md section 1)", () => {
  it("only the <meta> contents a replay needs, in the copy and when one changes", async () => {
    document.head.innerHTML = `<meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><meta name="theme-color" content="#fff"><meta id="c" name="csrf-token" content="tok_e3b0"><meta property="og:url" content="https://shop.example/?ref=tok_e3b0"><meta name="user-id" content="tok_e3b0">`;
    const a = await start();
    document.getElementById("c")!.setAttribute("content", "tok_e3b0_2");
    await flushed(a);
    expect(json(a)).not.toContain("tok_e3b0");
    const metas = nodes(a).filter((n) => n[3] === "meta").map((n) => n[4]);
    expect(metas.slice(0, 4)).toEqual([{ charset: "utf-8" }, { name: "viewport", content: "width=device-width" }, { name: "color-scheme", content: "light dark" }, { name: "theme-color", content: "#fff" }]);
    expect(metas[4]).toEqual({ id: "c", name: "csrf-token" });
  });

  it("tokens, long texts and state a framework keeps in the markup are dots; what styles select on is not", async () => {
    document.body.innerHTML = `<div id="x" data-session="s3cr3t" data-csrf="q" data-key="${HEX}" data-row="row-${UUID}" data-note="Called on Monday, wants a refund and a callback" data-copy="// the app's entry
const key = 'Ada'" data-props='{"user":{"name":"Ada"}}' wire:snapshot='{"data":"Ada"}' hx-headers='{"X-CSRF":"q9"}' x-data="{ name: 'Ada' }" @click="save('Ada')" x-on:click="save('Ada')" api-key="q9" data-mail="ada@example.com"></div>
<div id="y" class="btn btn--${"x".repeat(40)}" data-state="open" data-orientation="horizontal" data-theme="dark" data-testid="add-to-cart" data-index="12" data-active data-side="bottom" aria-expanded="true" aria-controls="menu-1 menu-2" aria-valuenow="3500" role="button" tabindex="0" lang="en" data-price="129.99" data-framer-name="Hero" width="640" data-date="2026-12-23"></div>
<svg id="z" viewBox="0 0 24 24" preserveAspectRatio="xMidYMid meet"><path id="pa" d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z" fill="url(#grad)"></path></svg>`;
    const y = document.getElementById("y")!;
    const want = Object.fromEntries([...y.attributes].map((t) => [t.name, t.value]));
    const a = await start();
    const out = json(a);
    for (const s of ["Ada", "s3cr3t", "q9", HEX, UUID, "refund", "ada@"]) expect(out, s).not.toContain(s);
    const x = attrs(a, "x");
    expect(x).toMatchObject({ "data-session": D(6), "data-csrf": D(1), "data-key": HIDDEN, "data-row": `row-${HIDDEN}`, "data-note": D(24), "data-copy": D(24), "data-props": D(23) });
    expect(Object.keys(x).filter((k) => k.includes("click"))).toEqual([]);
    expect(attrs(a, "y")).toEqual(want);
    expect(attrs(a, "z")).toMatchObject({ preserveAspectRatio: "xMidYMid meet" });
    expect(attrs(a, "pa")).toMatchObject({ d: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2z", fill: "url(#grad)" });
  });

  it("an SVG's paint, a title or an alt that holds an address or a token, and pairs in an attribute", async () => {
    window.history.replaceState(null, "", "/reset?token=PAGETOKEN&uid=1");
    document.body.innerHTML = `<svg><path id="p1" fill="url(${window.location.href}#g)"></path><rect id="p2" fill="url(https://cdn.example/i.svg?token=SVGTOKEN&v=2#grad)"></rect><g id="p3" clip-path="url('/reset?token=SVGTOKEN#clip')" mask="url(#m)"></g></svg>
<a id="t1" title="http://localhost:3000/magic?token=TITLETOKEN">x</a><a id="t2" title="Open /magic?token=TITLETOKEN now">x</a><img id="t3" alt="${JWT}"><i id="t4" title="?" aria-label="Open the menu"></i>
<div id="d1" data-url="reset.php?token=RELTOKEN" data-params="a=1&token=PARAMTOKEN" data-bg="url('/a.png?token=DATABG')" data-config="token: CONFTOKEN; id: 7"></div><label id="user-ada@example.com" for="ada@example.com">x</label>`;
    const a = await start();
    expect(json(a)).not.toMatch(/PAGETOKEN|SVGTOKEN|TITLETOKEN|RELTOKEN|PARAMTOKEN|DATABG|CONFTOKEN|eyJ|ada@/);
    expect(attrs(a, "p1").fill).toBe("url(#g)");
    expect(attrs(a, "p2").fill).toBe("url(https://cdn.example/i.svg?v=2#grad)");
    expect(attrs(a, "p3")).toMatchObject({ "clip-path": "url('#clip')", mask: "url(#m)" });
    expect(attrs(a, "t1").title).toBe("http://localhost:3000/magic");
    expect(attrs(a, "t2").title).toBe("Open /magic now");
    expect(attrs(a, "t4")).toMatchObject({ title: "?", "aria-label": "Open the menu" });
    expect(attrs(a, "d1")).toMatchObject({ "data-url": "reset.php", "data-params": `a=1&token=${HIDDEN}`, "data-bg": "url('/a.png')", "data-config": `token: ${HIDDEN}; id: 7` });
  });

  it("a test id with a token in it has one name, in the node record and in a paint timing's key", async () => {
    document.body.innerHTML = `<div id="t" data-testid="row-${UUID}">x</div>`;
    const el = document.getElementById("t")!;
    expect(hideTokens(elementName(el))).toBe(`[data-testid="row-${HIDDEN}"]`);
    expect(attrs(await start(), "t")["data-testid"]).toBe(`row-${HIDDEN}`);
  });

  for (const how of ["maskText", "data-genclass-mask"]) {
    it(`${how}: attributes that hold words, values and where links lead are masked with the text; states and images stay`, async () => {
      document.body.innerHTML = `<section ${how === "maskText" ? "" : how}><a id="a" href="/patients/ada-lovelace">Ada Lovelace</a><button id="b" value="ada" data-name="Ada" data-state="open" aria-valuetext="Ada, 41" label="Ada"></button><img id="i" src="/img/7.png?w=1" alt="Ada"></section>`;
      const a = await start(how === "maskText" ? { maskText: true } : true);
      expect(JSON.stringify(nodes(a))).not.toMatch(/ada/i);
      expect(attrs(a, "a").href).toBe(`/${HIDDEN}/${HIDDEN}`);
      expect(attrs(a, "b")).toMatchObject({ value: D(3), "data-name": D(3), "data-state": "open", "aria-valuetext": `${D(4)} ${D(2)}` });
      expect(attrs(a, "i").src).toBe("/img/7.png?w=1");
    });
  }
});

describe("recordings: one odd node does not end a recording, and nothing reaches the page (LIVE-WATCH.md section 3)", () => {
  const odd = (el: object, name: string, get: () => unknown) => Object.defineProperty(el, name, { get, configurable: true });
  const no = () => {
    throw new Error("not for you");
  };

  it("a value that is no string or cannot be read, a form with a field named like a method, a text that cannot be read", async () => {
    document.body.innerHTML = `<input id="n"><input id="t"><textarea id="u"></textarea><form id="f1"><b>in a form</b></form><form id="f2"><b>in a form</b></form><p id="x">odd words</p><p id="last">Last words</p>`;
    odd(document.getElementById("n")!, "value", () => 1234.5);
    odd(document.getElementById("t")!, "value", no);
    odd(document.getElementById("u")!, "value", () => null);
    // as <input name="hasAttribute"> and <input name="localName"> in a form make them
    odd(document.getElementById("f1")!, "hasAttribute", () => document.createElement("input"));
    odd(document.getElementById("f2")!, "localName", () => document.createElement("input"));
    odd(document.getElementById("x")!.firstChild!, "nodeValue", no);
    const a = await start();
    expect(texts(a)).toContain("Last words");
    expect(attrs(a, "t")).toMatchObject({ id: "t", ":value": "" });
    expect(json(a)).not.toMatch(/odd words|1234/);
    // and the changes that name such a node are sent with the rest
    document.getElementById("f2")!.setAttribute("class", "open");
    document.getElementById("f1")!.append("more");
    document.getElementById("n")!.setAttribute("value", "1234.5");
    document.getElementById("last")!.firstChild!.nodeValue = "changed later";
    await flushed(a);
    expect(json(a)).toContain("changed later");
    expect(json(a)).not.toContain("1234");
    expect(a.rt.watch!.enabled).toBe(true);
  });

  it("an error nobody expected ends the recording with a reason, and the page gets none", async () => {
    document.body.innerHTML = `<p>x</p>`;
    odd(document, "querySelectorAll", () => no);
    try {
      const a = await start().catch(() => null);
      expect(a).toBeNull();
      expect([rt!.watch!.enabled, rt!.watch!.reason]).toEqual([false, "error"]);
    } finally {
      delete (document as unknown as Record<string, unknown>).querySelectorAll;
    }
  });

  it("the focused field's value is a number: the page's changes are still sent, and what it holds is known", async () => {
    document.body.innerHTML = `<input id="n"><p id="p">Price</p><p id="q">x</p>`;
    const a = await start();
    const n = document.getElementById("n") as HTMLInputElement;
    odd(n, "value", () => 98765.4321);
    n.focus();
    document.getElementById("p")!.firstChild!.nodeValue = "Price changed";
    document.getElementById("q")!.firstChild!.nodeValue = "98765.4321";
    await flushed(a);
    expect(json(a)).toContain("Price changed");
    expect(json(a)).not.toContain("98765");
  });

  it("half an emoji in an address that has to be cleaned: no error, and never the address as it was", async () => {
    const half = "\ud83d";
    const inQuery = `/i?url=https://c.example/a.jpg?token=abc123%26t=${half}`;
    const inPath = `/fetch/https%3A%2F%2Fc.example%2Fa.jpg%3Ftoken%3Dabc123%26t%3D${half}/x.png`;
    for (const v of [inQuery, inPath]) expect(cleanSource(v)).not.toContain("abc123");
    document.body.innerHTML = `<img id="i"><img id="j"><p>Last words</p>`;
    document.getElementById("i")!.setAttribute("src", inQuery);
    document.getElementById("j")!.setAttribute("src", inPath);
    const a = await start();
    expect(texts(a)).toContain("Last words");
    expect(json(a)).not.toContain("abc123");
  });

  it("a very long line of small inline elements (highlighted code) is read in parts: the copy ends, and typed text in it is found", async () => {
    const tokens = 3_000;
    const typed = "he hits me every night";
    const letters = [...typed].map((c) => `<span>${c}</span>`).join("");
    const code = Array.from({ length: tokens }, (_, i) => `<span>const</span> v${i}; `);
    // one copy of it where the first part of 200 texts ends
    code[95] += letters;
    document.body.innerHTML = `<input id="q"><pre><code>${code.join("")}${letters}<span>end</span></code></pre>`;
    (document.getElementById("q") as HTMLInputElement).value = typed;
    // a clock that moves with the work done: every read of a text takes 10 µs
    const proto = Object.getPrototypeOf(document.createTextNode("")) as object;
    let at: object = proto;
    while (!Object.getOwnPropertyDescriptor(at, "nodeValue")) at = Object.getPrototypeOf(at) as object;
    const own = Object.getOwnPropertyDescriptor(at, "nodeValue")!;
    let clock: FakeClock | undefined;
    let slices = 0;
    Object.defineProperty(at, "nodeValue", {
      ...own,
      get(this: Node) {
        if (clock) clock.t += 0.01;
        return own.get!.call(this) as string;
      },
    });
    const create = FakeClock.prototype.setTimeout;
    FakeClock.prototype.setTimeout = function (this: FakeClock, fn: () => void, ms: number) {
      clock = this;
      if (ms === 0) slices++;
      return create.call(this, fn, ms);
    };
    try {
      const a = await start();
      expect(texts(a).filter((x) => x === "const")).toHaveLength(tokens);
      // 6,000 texts: a few reads each, in slices of 8 ms
      expect(slices).toBeLessThan(100);
      const dotted = typed.replace(/\S/g, MASK);
      expect(texts(a).slice(-typed.length - 1).join("")).toBe(dotted + "end");
      expect(texts(a).join("")).toContain(`const v95; ${dotted}const v96; `);
    } finally {
      Object.defineProperty(at, "nodeValue", own);
      FakeClock.prototype.setTimeout = create;
    }
  });
});

describe("recordings: secrets stay out where typed text is shown, and typed text is known in more ways (LIVE-WATCH.md section 1)", () => {
  afterEach(() => document.body.removeAttribute("data-genclass-unmask"));

  it("data-genclass-unmask on <body>: typed text is readable, a password, a code and what is named like one are not", async () => {
    document.body.setAttribute("data-genclass-unmask", "");
    document.body.innerHTML = `<div contenteditable="true" aria-label="Password">editorsecret</div><div data-input-otp-container><div>boxfour</div></div><x-pass id="xp" type="password" value="customsecret"></x-pass><x-pass id="xn" name="password" value="customsecret"></x-pass><input id="pw" type="password" value="shownsecret"><input id="q" value="winter tires"><div contenteditable="true">my own note</div><x-text id="xt" value="plain words"></x-text><div id="host"></div><p id="p"></p>`;
    const inner = document.getElementById("host")!.attachShadow({ mode: "open" });
    inner.innerHTML = `<input>`;
    const a = await start();
    // "show password" makes it a text field
    const pw = document.getElementById("pw") as HTMLInputElement;
    pw.type = "text";
    type(pw, "shownsecret2");
    type(inner.querySelector("input")!, "typed in a web component");
    document.getElementById("p")!.textContent = "typed in a web component";
    await flushed(a);
    expect(json(a)).not.toMatch(/editorsecret|boxfour|customsecret|shownsecret/);
    expect(attrs(a, "xp").value).toBe("");
    expect(attrs(a, "xn").value).toBe("");
    expect(attrs(a, "q")[":value"]).toBe("winter tires");
    expect(attrs(a, "xt").value).toBe("plain words");
    expect(texts(a)).toContain("my own note");
    expect(json(a)).toContain('"typed in a web component"');
  });

  it("a paste or a drop that the app handles itself is known; one into a secret or unmasked field, or a card dragged on the page, is not taken in", async () => {
    document.body.innerHTML = `<input id="q"><input id="pw" type="password"><input id="u" data-genclass-unmask><my-field id="closed"></my-field><div id="col">column</div><p id="p1"></p><p id="p2"></p><p id="p3"></p><p id="p4"></p>`;
    const a = await start();
    let read = 0;
    const give = (id: string, kind: "paste" | "drop", text: string, into: string) => {
      const e = new Event(kind, { bubbles: true, cancelable: true, composed: true });
      const data = { getData: (t: string) => (read++, t === "text/plain" ? text : "") };
      Object.defineProperty(e, kind === "paste" ? "clipboardData" : "dataTransfer", { value: data });
      const el = document.getElementById(id)!;
      const own = (x: Event) => {
        x.preventDefault();
        document.getElementById(into)!.textContent = text;
      };
      el.addEventListener(kind, own);
      el.dispatchEvent(e);
      el.removeEventListener(kind, own);
    };
    give("q", "paste", "he hits me when drunk", "p1");
    give("q", "drop", "my own diary page", "p2");
    give("u", "paste", "public poll title", "p3");
    give("col", "drop", "Fix the header", "p4");
    expect(read).toBe(2);
    give("pw", "paste", "", "p4");
    // nobody outside can tell what the field in a closed shadow root is for: it may be a password's
    document.getElementById("closed")!.attachShadow({ mode: "closed" }).innerHTML = `<input type="password">`;
    give("closed", "paste", "", "p4");
    expect(read).toBe(2);
    await flushed(a);
    expect(json(a)).not.toMatch(/hits|diary/);
    expect(json(a)).toContain('"public poll title"');
  });

  it("what a script puts in a field that has not the focus is the page's: a picked option, a stepper's number, a form's values", async () => {
    document.body.innerHTML = `<button id="b">Vancouver Island</button><input id="c" readonly><input id="n" type="number"><textarea id="t"></textarea><p id="p1"></p><p id="p2"></p><p id="p3"></p>`;
    const a = await start();
    document.getElementById("b")!.focus();
    for (const [id, v] of [["c", "Vancouver Island"], ["n", "150"], ["t", "Ships within two days"]] as const) {
      const f = document.getElementById(id) as HTMLInputElement;
      f.value = f.defaultValue = v;
      f.setAttribute("value", v);
    }
    document.getElementById("p1")!.textContent = "Vancouver Island";
    document.getElementById("p2")!.textContent = "150";
    document.getElementById("p3")!.textContent = "Ships within two days";
    await flushed(a);
    const out = json(a);
    for (const s of ["Vancouver Island", '"150"', "Ships within two days"]) expect(out, s).toContain(s);
    // the fields themselves are dots, as every field: each text is there once more, in the paragraph (and the button)
    expect(out.split("Vancouver Island")).toHaveLength(3);
    expect(out.split("Ships within two days")).toHaveLength(2);
  });

  it("an editor in a shadow root that draws what is typed itself, with no input event", async () => {
    document.body.innerHTML = `<div id="host"></div><p id="p"></p>`;
    const root = document.getElementById("host")!.attachShadow({ mode: "open" });
    root.innerHTML = `<div contenteditable="true" tabindex="0"><p>x</p></div>`;
    const a = await start();
    const ed = root.querySelector("div") as HTMLElement;
    ed.focus();
    expect(root.activeElement).toBe(ed);
    root.querySelector("p")!.firstChild!.nodeValue = "he hits me when drunk";
    document.getElementById("p")!.textContent = "he hits me when drunk";
    await flushed(a);
    expect(json(a)).not.toContain("hits");
  });

  it("an element made an editor, then changed and closed in one task", async () => {
    document.body.innerHTML = `<h1 id="t">Untitled</h1><p id="p"></p>`;
    const a = await start();
    const t = document.getElementById("t")!;
    t.setAttribute("contenteditable", "true");
    await flushed(a);
    t.firstChild!.nodeValue = "Divorce papers";
    t.setAttribute("contenteditable", "false");
    document.getElementById("p")!.textContent = "Divorce papers";
    await flushed(a);
    expect(json(a)).not.toContain("Divorce");
  });

  it("names an editor makes from what is typed: a heading's id, an anchor's name, a label's for; the editor's own stay", async () => {
    document.body.innerHTML = `<div id="ed" contenteditable="true" aria-controls="menu"><h2 id="i-have-hiv" class="title" role="heading">I have HIV</h2><a name="i-have-hiv">x</a><label for="i-have-hiv" aria-labelledby="i-have-hiv">x</label><svg><linearGradient id="g1"></linearGradient></svg></div><h2 id="page-title">Page</h2>`;
    const a = await start();
    const ed = document.getElementById("ed")!;
    ed.querySelector("h2")!.id = "i-have-cancer";
    const h3 = document.createElement("h3");
    h3.id = "divorce-lawyer";
    ed.append(h3);
    await flushed(a);
    expect(json(a)).not.toMatch(/hiv|cancer|divorce/i);
    expect(attrs(a, "ed")).toMatchObject({ "aria-controls": "menu" });
    expect(nodes(a).find((n) => n[3] === "h2")![4]).toEqual({ id: D(10), class: "title", role: "heading" });
    for (const id of ["g1", "page-title"]) expect(attrs(a, id).id).toBe(id);
  });
});

describe("recordings: secrets in more places (LIVE-WATCH.md section 1)", () => {
  it("a session id after a ';' in the path of what the replay loads, and a style whose address has no query", async () => {
    const id = "aB3dE5fG7hJ9kL2mN4pQ6rS8";
    const want: Record<string, string> = {
      [`https://a.example/p;jsessionid=${id}/i.png`]: "https://a.example/p/i.png", "/i.png;jsessionid=1A2B?w=1": "/i.png?w=1", "/p;v=2;sid=q1/i.png": "/p;v=2/i.png", "/css;a;b/x.css": "/css;a;b/x.css",
      "/get/https%3A%2F%2Fa.example%2Fi.png%3Bjsessionid%3D1A2B": "/get/https%3A%2F%2Fa.example%2Fi.png",
    };
    for (const [from, to] of Object.entries(want)) {
      expect(cleanSource(from), from).toBe(to);
      expect(cleanCss(`.a{background:url(${from})}`), from).toBe(`.a{background:url(${to})}`);
    }
    expect(cleanCss(`.a{background:url(https://bob:pw@a.example/i.png)}.b{background:url(/i.png#access_token=${id})}.c{background:url("/u/bob@x.com/i.png")}@import "https://bob:pw@a.example/c.css";`)).toBe(
      `.a{background:url(https://a.example/i.png)}.b{background:url(/i.png)}.c{background:url("/u/${HIDDEN}/i.png")}@import "https://a.example/c.css";`,
    );
    for (const css of [`@namespace svg url("http://www.w3.org/2000/svg");`, `.a::after{content:"//"}`, `.a{background:url(#g)}`]) expect(cleanCss(css)).toBe(css);
    document.body.innerHTML = `<img id="i" src="/p;jsessionid=${id}/i.png">`;
    expect(attrs(await start(), "i").src).toBe("/p/i.png");
  });

  it("an image addressed by a UUID or a 24-digit id keeps it under a name that is an id's; a file named like an e-mail address is a file", () => {
    const mongo = "507f1f77bcf86cd799439011";
    const same = [
      `/api/files?id=${UUID}`, `/api/image?id=${mongo}&w=64`, `/i?fileId=${UUID.toUpperCase()}`, `/i?image_id=${mongo}`, `/_next/image?url=${encodeURIComponent(`/api/files?id=${UUID}`)}&w=640`,
      "/img/logo@dark.png", "/img/hero@1500w.jpg", "https://cdn.example/logo@dark.svg?v=2",
    ];
    for (const u of same) {
      expect(cleanSource(u), u).toBe(u);
      expect(cleanCss(`.a{background:url(${u})}`), u).toBe(`.a{background:url(${u})}`);
    }
    const want: Record<string, string> = {
      [`/i?sessionId=${UUID}`]: "/i", [`/i?token_id=${mongo}`]: "/i", [`/i?auth_id=${mongo}`]: "/i", [`/i?u=${UUID}&w=1`]: "/i?w=1", [`/i?valid=${UUID}`]: "/i", [`/i?id=${HEX}`]: "/i", [`/i?id=${UUID}.${HEX}`]: "/i", [`/i?id=${JWT}`]: "/i",
      "/u/bob@example.com.png": `/u/${HIDDEN}`, "/u/bob@example.com": `/u/${HIDDEN}`,
    };
    for (const [from, to] of Object.entries(want)) expect(cleanSource(from), from).toBe(to);
  });

  it("tokens in an error's text and place: in a path, after a name, on their own, and an inline script on a page with a secret address", async () => {
    window.history.replaceState(null, "", "/reset/Ab3xY9");
    document.body.innerHTML = `<p>x</p>`;
    const a = await start();
    const token = "Zk8qLmP2vTr5XwN1bC";
    const say = (message: string, source: string) => a.rt.reportError(new TypeError(message), { source });
    say(`Request failed: https://a.example/reset/${token}?token=abc123`, "Ab3xY9:12");
    say(`Invalid token ${token}`, `${token}:12`);
    say(`bad login token=q7Zk2p, api_key: "k9x2", ${UUID}`, "app.js?v=3:12");
    say(`400 {"user":"ada","password":"hunter2","pin": "4821"} ${JSON.stringify(JSON.stringify({ secret: "s3same" }))}`, "app.js:12");
    say("Cannot read properties of undefined (reading 'getStartedWithRecordingsAndHeatmaps')", "index-BkQz3x9aL2.js:120");
    say("x", "unhandledrejection");
    a.rt.reportError(Object.assign(new Error("failed to load"), { name: "AuthError" }), { source: "checkout" });
    fire(a, "detect", { diagnosis: "stale", detection: "likely", subject: `GET /api/files/${token} was answered.` });
    await flushed(a);
    const flags = all(a).filter((e) => e[0] === "F").map((e) => e[3] as Record<string, string>);
    expect(json(a)).not.toMatch(new RegExp(`${token}|abc123|Ab3xY9|q7Zk2p|k9x2|hunter2|4821|s3same|${UUID}`));
    expect(flags.map((f) => f.s)).toEqual([`${HIDDEN}:12`, `${HIDDEN}:12`, "app.js?v=…", "app.js:12", "index-BkQz3x9aL2.js:120", "unhandledrejection", "checkout", undefined]);
    expect(flags[0]!.m).toContain(`https://a.example/reset/${HIDDEN}?token=…`);
    expect(flags[3]!.m).toContain('400 {"user":"ada","password":');
    expect(flags[4]!.m).toContain("getStartedWithRecordingsAndHeatmaps");
    expect(flags[6]!.m).toContain("AuthError: failed to load");
    expect(flags[7]!.w).toBe(`GET /api/files/${HIDDEN} was answered.`);
  });

  it("a short value under a secret's name in an attribute; a word under data-key or data-code and a state stay", async () => {
    document.body.innerHTML = `<div id="x" data-otp="482913" data-code="AB12CD" data-auth="s3cretval" data-sid="k9x2m4" data-pin="4821" data-key="short1" data-invite-code="Zed19Q" data-nonce="n0nce" data-pass="letmein" authorization="Bearer s3cr"></div>
<div id="y" data-key="Enter" data-code="CA" data-auth-state="signed-in" data-code-lang="ts" data-keyboard="1st" data-design="v2" data-monkey="m1"></div>
<svg id="z" user="ada@example.com" token="foo14" fill="red"></svg><input id="h" type="hidden" name="${HEX}" value="1"><i id="n" aria-controls="p-${JWT}"></i>`;
    const y = Object.fromEntries([...document.getElementById("y")!.attributes].map((t) => [t.name, t.value]));
    const a = await start();
    expect(json(a)).not.toMatch(/482913|AB12CD|s3cret|k9x2m4|4821|short1|Zed19Q|n0nce|letmein|s3cr|ada@|foo14|eyJ/);
    expect(json(a)).not.toContain(HEX);
    expect(attrs(a, "y")).toEqual(y);
    expect(attrs(a, "z").fill).toBe("red");
  });
});

describe("recordings: the work on a page's own strings stays linear", () => {
  it("no string makes an address, a query, a style or an attribute take longer than its length", () => {
    const n = 200_000;
    const fill = (s: string) => s.repeat(Math.ceil(n / s.length));
    const worst = ["a", "A1", "eyJ", "eyJa.", "/", "?", "&", "=", "%", "%25", "a=1&", "a@", "@1x", "1.", "a-1-", "url(", "url( ", 'url("', "\"'", "@import '", "//", "http://", "http:", ";", "token/", "key", "key-", "a1b2-", " ", "•", "\\", "#", "x-amz-", "0a0a0a0a-", ", ", "/*", "/* ", "/* *", "\\'", "url(\"\\", ";", "a;", "%2525", "?a", "?a=", "url('"];
    for (const s of worst) {
      for (const text of [fill(s), "?" + fill(s), `url(x?${fill(s)}`, `/x?a=${fill(s)}`, `/x?a=%2Fy%3F${encodeURIComponent(fill(s).slice(0, n / 4))}`]) {
        for (const [name, fn] of Object.entries({ cleanLink, cleanPath, cleanSource, cleanCss, hideTokens, looksSecret })) {
          const t = performance.now();
          (fn as (v: string) => unknown)(text);
          expect(performance.now() - t, `${name} on ${text.slice(0, 20)}`).toBeLessThan(1_000);
        }
      }
    }
  });

  it("a page of 6,000 elements is still copied in slices, with the same nodes", async () => {
    document.body.innerHTML = Array.from({ length: 1500 }, (_, i) => `<div data-state="open" data-id="${i}"><a href="/p/${i}?x=1" title="Product ${i}">Product ${i}</a><input data-value="v${i}"></div>`).join("");
    const a = await start();
    expect(nodes(a).length).toBeGreaterThan(5_900);
    expect(texts(a)).toContain("Product 1499");
  });
});

it("record() reads nothing of a page's typed text into what the runtime can see (the event log, the situation)", () => {
  expect(String(record)).not.toMatch(/rt\.(?:user|emit|op)\(/);
});
