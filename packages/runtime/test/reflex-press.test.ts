// @vitest-environment happy-dom
// Changes shown before they are saved (src/reflex/press.ts), end to end on the real runtime: a real (happy-dom) page
// drawn in several ways, a scripted decider that wants the app to read again whenever that is offered, a fake server.
import { afterEach, describe, expect, it } from "vitest";
import type { Answer, EvaluateRequest } from "../src/types.js";
import { reflexFeatures } from "../src/reflex/features.js";
import type { SubjectSpec } from "../src/situation/env.js";
import { paid } from "../src/reflex/look.js";
import type { Press } from "../src/reflex/press.js";
import { SENSES } from "../src/reflex/senses.js";
import { choice, FakeServer, setup, type Setup } from "./helpers.js";

interface Asked {
  offered: string[];
  /** Why the app is not asked to read again (null: it can be). */
  why: string | null | undefined;
  x: Record<string, number>;
}
interface Page extends Setup {
  asked: Asked[];
  /** When the app was asked to read again. */
  heard: number[];
}

let open: Page | undefined;
let undo: (() => void)[] = [];
afterEach(() => {
  open?.rt.destroy();
  for (const f of undo) f();
  undo = [];
});
const listen = (t: EventTarget, type: string, f: (e: Event) => void) => {
  t.addEventListener(type, f);
  undo.push(() => t.removeEventListener(type, f));
};

/**
 * A page with GenClass in heal mode. It keeps what was pressed in a store whose own handler reads it again (`again`);
 * `store: false`: it told GenClass of none.
 */
function page(html: string, o: { again?: (s: Page) => void; store?: boolean; setup?: Parameters<typeof setup>[0] } = {}): Page {
  document.body.innerHTML = html;
  // (a document of its own: what looking cost is kept by document)
  const doc = new Proxy(document, {
    get: (t, k) => {
      const v = (t as unknown as Record<PropertyKey, unknown>)[k];
      return typeof v === "function" ? (v as () => void).bind(t) : v;
    },
  });
  const asked: Asked[] = [];
  const script = (r: EvaluateRequest): Record<string, Answer> => {
    const live = s.rt as unknown as { env: never; lastBuilt: Record<string, { spec: SubjectSpec }> };
    const offered = Object.keys((r.questions.action as { criteria: Record<string, string> } | undefined)?.criteria ?? {});
    const spec = live.lastBuilt[r.trigger]?.spec as Extract<SubjectSpec, { trigger: "inconsistency" }>;
    if (r.trigger === "inconsistency") asked.push({ offered, why: spec.can?.resync, x: reflexFeatures(live.env, spec) });
    const diagnoses = Object.keys((r.questions.diagnosis as { criteria: Record<string, string> }).criteria);
    const diagnosis = choice(r.trigger === "inconsistency" ? "inconsistent" : "expected", diagnoses);
    if (!offered.length) return { diagnosis };
    const want = r.trigger === "inconsistency" ? "resync" : offered[0];
    return { diagnosis, action: choice(offered.includes(want) ? want : offered[0], offered) };
  };
  const s = setup({
    script,
    mode: "heal",
    observe: { fetch: true, xhr: false, user: true, untrustedEvents: true, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false },
    ...o.setup,
    extraGlobal: {
      document: doc,
      MutationObserver,
      Event,
      navigator: { onLine: true },
      addEventListener: window.addEventListener.bind(window),
      removeEventListener: window.removeEventListener.bind(window),
      ...o.setup?.extraGlobal,
    },
  });
  s.rt.useSenses(SENSES);
  const heard: number[] = [];
  const p: Page = { ...s, asked, heard };
  if (o.store !== false) {
    const presses = s.rt.atom("presses", 0, { resync: () => (heard.push(s.clock.now()), o.again?.(p)) });
    for (const type of ["click", "submit"]) listen(document, type, () => presses.set(presses.get() + 1));
  }
  return (open = p);
}

const $ = (sel: string) => document.querySelector(sel) as HTMLElement;
const press = (el: Element | string, type = "click") => (typeof el === "string" ? $(el) : el).dispatchEvent(type === "click" ? new MouseEvent("click", { bubbles: true, composed: true, detail: 1 }) : new Event(type, { bubbles: true, composed: true }));
const text = (tag: string, t: string) => Object.assign(document.createElement(tag), { textContent: t });
const post = (s: Page, path: string, body: unknown = {}) => s.fetch(path, { method: "POST", body: JSON.stringify(body) });

/** A button that shows `on` at once and sends a write; `off` is what the app does when it hears that this failed. */
function optimistic(s: Page, on: () => void, off: ((s: Page) => void) | null, sel = "button", path = "/api/like"): void {
  listen($(sel), "click", () => {
    on();
    void post(s, path).then(
      (r) => r.ok || off?.(s),
      () => off?.(s),
    );
  });
}

const LIKE = `<main><button aria-pressed="false" class="like"><svg fill="none"></svg> Like</button><b id="n">12</b><ul id="l"><li>one</li><li>two</li><li>three</li></ul><ul id="m"></ul></main>`;

/** What became of asking the app to read again. */
const result = (s: Page) => s.rt.interventions().filter((a) => a.trigger === "inconsistency").map((a) => a.error ?? a.changed);

/** One change, as several kinds of apps make it and take it back. */
const WAYS: Record<string, { on(): void; off(): void }> = {
  "a class (React, Vue, Svelte)": { on: () => $("button").classList.add("on"), off: () => $("button").classList.remove("on") },
  "a class name that is another one": { on: () => ($("button").className = "css-1x like"), off: () => ($("button").className = "like") },
  "aria-pressed": { on: () => $("button").setAttribute("aria-pressed", "true"), off: () => $("button").setAttribute("aria-pressed", "false") },
  "the fill of an icon": { on: () => $("svg").setAttribute("fill", "red"), off: () => $("svg").setAttribute("fill", "none") },
  "a counter, its text node kept (React, Svelte)": { on: () => (($("#n").firstChild as Text).data = "13"), off: () => (($("#n").firstChild as Text).data = "12") },
  "a counter, a new text node (Vue, plain)": { on: () => ($("#n").textContent = "13"), off: () => ($("#n").textContent = "12") },
  "a row added": { on: () => $("#l").append(text("li", "four")), off: () => $("#l").lastElementChild!.remove() },
  "a row removed": { on: () => $("#l").children[1].remove(), off: () => $("#l").children[0].after(text("li", "two")) },
  "a row moved to another list, the same node": { on: () => $("#m").append($("#l").children[0]), off: () => $("#l").prepend($("#m").children[0]) },
  "a row moved up, the same node": { on: () => $("#l").prepend($("#l").children[2]), off: () => $("#l").append($("#l").children[0]) },
  "a row added, the list drawn anew": { on: () => ($("#l").innerHTML += "<li>four</li>"), off: () => ($("#l").innerHTML = "<li>one</li><li>two</li><li>three</li>") },
  "a row removed, the list drawn anew": { on: () => ($("#l").innerHTML = "<li>one</li><li>three</li>"), off: () => ($("#l").innerHTML = "<li>one</li><li>two</li><li>three</li>") },
  "a class in a row, the list drawn anew": { on: () => ($("#l").innerHTML = `<li>one</li><li class="done">two</li><li>three</li>`), off: () => ($("#l").innerHTML = "<li>one</li><li>two</li><li>three</li>") },
};

describe("press: a change that stands after its write failed", () => {
  for (const [name, w] of Object.entries(WAYS))
    it(`is seen: ${name}`, async () => {
      const s = page(LIKE);
      s.server.on("POST", "/api/like", { status: 403, latency: 200 });
      optimistic(s, w.on, null);
      await s.clock.advance(100);
      press("button");
      await s.clock.advance(1000);
      expect(s.asked).toHaveLength(1);
      expect(s.asked[0].x).toMatchObject({ "j.n": Math.log1p(1), "j.stand": 1, "j.before": 1, "f.status": 403, "f.auth": 1 });
      expect(s.asked[0].offered).toContain("resync");
      expect(s.asked[0].offered).not.toContain("rollback");
    });

  it("the pressed button is known again on a page that draws itself anew", async () => {
    const s = page(`<main><button>Like</button></main>`);
    s.server.on("POST", "/api/like", { status: 403, latency: 200 });
    optimistic(s, () => ($("main").innerHTML = `<button class="on">Liked</button>`), null);
    press("button");
    await s.clock.advance(1000);
    expect(s.asked[0].x).toMatchObject({ "j.own": 1, "j.stand": 1, "j.n": Math.log1p(2) });
  });

  // the study's lookalike 1: the app takes it back by itself
  for (const [name, w] of Object.entries(WAYS))
    it(`taken back is no subject: ${name}`, async () => {
      for (const how of [(f: () => void) => f(), (f: () => void) => void Promise.resolve().then(f), (f: () => void, s: Page) => void s.clock.setTimeout(f, 50)]) {
        const s = page(LIKE);
        s.server.on("POST", "/api/like", { status: 403, latency: 200 });
        optimistic(s, w.on, () => how(w.off, s));
        await s.clock.advance(100);
        press("button");
        await s.clock.advance(8000);
        expect([s.asked.length, s.heard.length]).toEqual([0, 0]);
        s.rt.destroy();
      }
    });

  it("a checkbox and a select, whose state no attribute tells", async () => {
    for (const [html, set] of [
      ["<input type=checkbox>", (e: HTMLInputElement) => (e.checked = true)],
      ["<select><option>a</option><option>b</option></select>", (e: HTMLInputElement) => (e.value = "b")],
    ] as const)
      for (const back of [false, true]) {
        const s = page(html);
        s.server.on("POST", "/api/done", { status: 409, latency: 100 });
        const el = document.body.firstElementChild as HTMLInputElement;
        const was = el.type === "checkbox" ? false : "a";
        listen(el, "change", () => void post(s, "/api/done").then((r) => !r.ok && back && (el.type === "checkbox" ? (el.checked = false) : (el.value = was as string))));
        set(el);
        press(el, "change");
        await s.clock.advance(500);
        expect(s.asked.length).toBe(back ? 0 : 1);
        if (!back) expect(s.asked[0].x).toMatchObject({ "j.own": 1, "j.stand": 1 });
        s.rt.destroy();
      }
  });

  // (a closed one says nothing: checked in Chromium, happy-dom shows its inside in composedPath())
  it("inside an open shadow root", async () => {
    const s = page("<x-like></x-like>");
    s.server.on("POST", "/api/like", { status: 403, latency: 100 });
    const root = $("x-like").attachShadow({ mode: "open" });
    root.innerHTML = "<button>Like</button>";
    const b = root.querySelector("button")!;
    listen(b, "click", () => (b.classList.add("on"), void post(s, "/api/like")));
    press(b);
    await s.clock.advance(500);
    expect(s.asked[0].x).toMatchObject({ "j.own": 1, "j.stand": 1 });
  });

  it("a card dragged to another list; a tap that only scrolled is no press", async () => {
    for (const far of [100, 3]) {
      const s = page(LIKE);
      s.server.on("POST", "/api/move", { status: 500, latency: 100 });
      const at = (type: string, x: number) => $("#l li").dispatchEvent(Object.assign(new Event(type, { bubbles: true, composed: true }), { clientX: x, clientY: 0 }));
      listen(document, "pointerup", () => ($("#m").append($("#l").children[0]), void post(s, "/api/move")));
      at("pointerdown", 0);
      await s.clock.advance(400);
      at("pointerup", far);
      await s.clock.advance(400);
      expect(s.asked.length).toBe(far > 8 ? 1 : 0);
      s.rt.destroy();
    }
  });

  it("network, 5xx, 408, 429 and 4xx count; answers that are good, given up or for a read do not", async () => {
    for (const [r, n] of [[{ error: "network" }, 1], [{ status: 500 }, 1], [{ status: 408 }, 1], [{ status: 429 }, 1], [{ status: 404 }, 1], [{ status: 200, body: {} }, 0], [{ status: 204 }, 0]] as const) {
      const s = page(LIKE);
      s.server.on("POST", "/api/like", { latency: 100, ...r });
      optimistic(s, WAYS["aria-pressed"].on, null);
      press("button");
      await s.clock.advance(500);
      expect([r, s.asked.length]).toEqual([r, n]);
      s.rt.destroy();
    }
    const s = page(LIKE);
    s.server.on("GET", "/api/like", { status: 500, latency: 100 });
    s.server.on("PUT", "/api/like", { status: 500, latency: 100 });
    const c = new AbortController();
    listen($("button"), "click", () => {
      $("button").classList.add("on");
      s.fetch("/api/like").catch(() => undefined);
      s.fetch("/api/like", { method: "PUT", signal: c.signal }).catch(() => undefined);
      s.clock.setTimeout(() => c.abort(), 60);
    });
    press("button");
    await s.clock.advance(500);
    expect(s.asked).toHaveLength(0);
  });

  for (const [status, seen] of [[403, 403], [503, 503], [0, "network"], [200, null]] as const)
    it(`the same for a write with XMLHttpRequest (axios): ${status}`, async () => {
      let clock: Setup["clock"];
      class XHR extends EventTarget {
        readyState = 0;
        status = 0;
        statusText = "";
        responseText = "{}";
        response = "{}";
        responseType = "";
        timeout = 0;
        open() {
          this.readyState = 1;
        }
        send() {
          clock.setTimeout(() => {
            this.readyState = 4;
            this.status = status;
            for (const t of ["readystatechange", status ? "load" : "error", "loadend"]) this.dispatchEvent(new Event(t));
          }, 100);
        }
        setRequestHeader() {}
        getResponseHeader = () => null;
        getAllResponseHeaders = () => "";
        abort() {}
      }
      const s = page(LIKE, { setup: { observe: { fetch: true, xhr: true, user: true, untrustedEvents: true, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false }, extraGlobal: { XMLHttpRequest: XHR } } });
      clock = s.clock;
      let ended = 0;
      listen($("button"), "click", () => {
        WAYS["aria-pressed"].on();
        const x = new (s.g.XMLHttpRequest as typeof XMLHttpRequest)();
        x.open("POST", "/api/like");
        x.onloadend = () => ended++;
        x.addEventListener("loadend", () => ended++);
        x.send("{}");
      });
      press("button");
      await s.clock.advance(1000);
      expect(ended).toBeGreaterThan(0);
      expect(s.asked).toHaveLength(seen ? 1 : 0);
      if (seen) expect(s.asked[0].x).toMatchObject(seen === "network" ? { "f.network": 1 } : { "f.status": seen });
    });

  it("the report and the subject name the write and need no relation", async () => {
    const lines: string[] = [];
    const s = page(LIKE, { setup: { report: (r) => void lines.push(r.message) } });
    s.server.on("POST", "/api/like", { status: 403, latency: 100 }).on("GET", "/api/post", { body: {}, latency: 50 });
    optimistic(s, WAYS["aria-pressed"].on, null);
    press("button");
    await s.clock.advance(9000);
    const d = s.rt.decisions().find((x) => x.trigger === "inconsistency")!;
    expect(d.subject).toBe("a change shown before it was saved");
    expect(lines.filter((l) => /shown before/.test(l))).toEqual([
      expect.stringMatching(/^\[GenClass\] Repaired a change shown before it was saved: The page still shows a change whose save failed: POST \/api\/like \{\} \(#\d+\) \(403\)\. Reloaded presses from its source \(resync handler\)\./),
    ]);
    const call = s.decider.calls.find((c) => c.trigger === "inconsistency")!;
    expect(call.subject).toEqual({ kind: "inconsistency", op: expect.any(Number) });
    expect(JSON.stringify(call.state)).not.toContain("undefined");
  });
});

describe("press: healthy lookalikes are no subject, or the page stays as it is", () => {
  it("2: the app takes it back by reading again: it is not asked to", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/api/like", { status: 500, latency: 100 }).on("GET", "/api/post", { body: {}, latency: 400 });
    optimistic(s, WAYS["aria-pressed"].on, (p) => void p.fetch("/api/post").then(WAYS["aria-pressed"].off));
    press("button");
    await s.clock.advance(9000);
    expect(s.asked.map((a) => a.why)).toEqual(["the app is reading again already"]);
    expect(s.heard).toHaveLength(0);
    expect($("button").getAttribute("aria-pressed")).toBe("false");
  });

  it("a row whose words changed since is taken back when it goes; one of two rows that read the same can go", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/api/like", { status: 409, latency: 200 });
    optimistic(
      s,
      () => {
        $("#m").append($("#l").children[0]);
        s.clock.setTimeout(() => ($("#m").children[0].textContent = "uno"), 100);
      },
      () => ($("#m").innerHTML = "", $("#l").prepend(text("li", "one"))),
    );
    press("button");
    await s.clock.advance(1000);
    expect(s.asked).toHaveLength(0);
    s.rt.destroy();
    const t = page(LIKE.replace("<li>two", "<li>one"));
    t.server.on("POST", "/api/like", { status: 409, latency: 200 });
    let undone = false;
    optimistic(t, () => $("#l").append(text("li", "one")), () => undone && $("#l").lastElementChild!.remove());
    press("button");
    await t.clock.advance(6000);
    expect(t.asked[0].x).toMatchObject({ "j.stand": 1 });
    undone = true;
    press("button");
    await t.clock.advance(1000);
    expect(t.asked).toHaveLength(1);
  });

  it("what was typed stays: a field left by the press itself, a form that could not be saved", async () => {
    const s = page(`${LIKE}<form><input id="f"></form>`, { again: (p) => void p.fetch("/api/me").then(() => (($("#f") as HTMLInputElement).value = "")) });
    s.server.on("POST", "/api/like", { status: 403, latency: 100 }).on("GET", "/api/me", { body: {}, latency: 50 });
    optimistic(s, WAYS["aria-pressed"].on, null);
    ($("#f") as HTMLInputElement).value = "Hello";
    press("#f", "input");
    $("#f").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, composed: true }));
    press("button");
    await s.clock.advance(1000);
    expect(s.asked[0].x).toMatchObject({ "j.own": 1 });
    listen($("form"), "submit", () => ($("#n").textContent = "13", void post(s, "/api/like")));
    s.clock.setTimeout(() => (press("#f", "change"), press("form", "submit")), 0);
    await s.clock.advance(9000);
    expect(s.asked.map((a) => a.why)).toEqual(["the user is typing", "the user is typing"]);
    expect(($("#f") as HTMLInputElement).value).toBe("Hello");
  });

  it("3: an outbox that keeps it for later says so, and is left alone while the server does not answer", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/api/like", { error: "network", latency: 100 });
    optimistic(s, WAYS["a row added"].on, () => $("#l").lastElementChild!.append(text("i", "will be sent")));
    press("button");
    await s.clock.advance(20_000);
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0].x["j.told"]).toBe(Math.log1p(1));
    expect(s.heard).toHaveLength(0);
    expect(result(s)).toEqual(["Did not have the app read again: the server has not answered since."]);
  });

  it("4: the app sends it again by itself after 1 s, and from what was learned also after 5 s", async () => {
    for (const again of [1000, 5000]) {
      const s = page(LIKE);
      let n = 0;
      s.server.on("POST", "/api/like", () => ({ status: ++n % 3 ? 503 : 200, body: {}, latency: 100 }));
      listen($("button"), "click", () => {
        $("button").classList.add("on");
        const go = async () => (await post(s, "/api/like")).ok || s.clock.setTimeout(() => void go(), again);
        void go();
      });
      await s.clock.advance(6000);
      press("button");
      await s.clock.advance(30_000);
      expect(n).toBe(3);
      if (again === 1000) expect(s.heard).toHaveLength(0);
      // the first time a pause of 5 s cannot be known; the second press waits longer than that
      const before = s.heard.length;
      $("button").classList.remove("on");
      press("button");
      await s.clock.advance(30_000);
      expect([again, n, s.heard.length - before]).toEqual([again, 6, 0]);
      s.rt.destroy();
    }
  });

  it("5: refused fields: what was typed stays and is not a change; nothing is read over it", async () => {
    const s = page(`<form><input id="t" value=""><button>Save</button><p id="e"></p></form>`);
    s.server.on("POST", "/api/save", { status: 422, latency: 100 });
    listen($("form"), "submit", (e) => {
      e.preventDefault();
      $("button").textContent = "Saving…";
      void post(s, "/api/save").then(() => (($("button").textContent = "Save"), $("#e").append(text("b", "too short"))));
    });
    const t = $("#t") as HTMLInputElement;
    t.value = "ab";
    t.dispatchEvent(new Event("input", { bubbles: true }));
    t.setAttribute("value", "ab"); // (React writes it back)
    await s.clock.advance(100);
    press("form", "submit");
    await s.clock.advance(9000);
    expect(s.asked).toHaveLength(0);
    expect(t.value).toBe("ab");
  });

  it("10: a spinner, a disabled button, a menu that closes, a dialog that opens", async () => {
    const s = page(`<button>Go</button><div id="menu" role="menu"><button id="i">Archive</button></div>`);
    s.server.on("POST", "/api/like", { status: 500, latency: 300 });
    listen($("#i"), "click", () => {
      const b = document.body.firstElementChild as HTMLButtonElement;
      b.disabled = true;
      b.setAttribute("aria-expanded", "false");
      b.setAttribute("data-state", "closed");
      const spin = text("i", "");
      b.append(spin);
      $("#menu").remove();
      document.body.append(Object.assign(document.createElement("div"), { innerHTML: "<p role=dialog>Working</p>" }));
      void post(s, "/api/like").then(() => (spin.remove(), (b.disabled = false)));
    });
    press("#i");
    await s.clock.advance(3000);
    expect(s.asked).toHaveLength(0);
  });

  it("10: a message that goes, one that says it is being saved", async () => {
    const s = page(`<main><p>Saving failed.</p><p>Go on</p><div class="note">Hint</div><button>Go</button><div class="card">A</div><div class="card">B</div><div class="one"><a href="#">x</a></div></main>`);
    s.server.on("POST", "/api/like", { status: 500, latency: 200 });
    let go = () => $("p").remove();
    listen($("button"), "click", () => (go(), void post(s, "/api/like")));
    press("button");
    await s.clock.advance(2000);
    go = () => ($(".note").remove(), $("main").append(text("p", "Saving…")));
    press("button");
    await s.clock.advance(2000);
    expect(s.asked).toHaveLength(0);
    go = () => $(".card").remove();
    press("button");
    await s.clock.advance(2000);
    expect(s.asked[0].x).toMatchObject({ "j.n": Math.log1p(1), "j.rows": 1, "j.stand": 1 });
    go = () => $(".one").remove();
    press("button");
    await s.clock.advance(2000);
    expect(s.asked).toHaveLength(2);
    go = () => $("button").remove(); // ("Go on" is not "Go")
    press("button");
    await s.clock.advance(2000);
    expect(s.asked[2].x).toMatchObject({ "j.n": Math.log1p(1), "j.stand": 1 });
  });

  it("what another press changes 40 ms later is not its own", async () => {
    const s = page(LIKE + `<a href="#">more</a>`);
    s.server.on("POST", "/api/like", { status: 500, latency: 200 });
    optimistic(s, WAYS["aria-pressed"].on, WAYS["aria-pressed"].off);
    listen($("a"), "click", (e) => (e.preventDefault(), $("#m").append(text("li", "a"), text("li", "b"), text("li", "c"))));
    press("button");
    await s.clock.advance(40);
    press("a");
    await s.clock.advance(2000);
    expect(s.asked).toHaveLength(0);
  });

  it("10: a mark that goes away when a save is done is learned as no change", async () => {
    const s = page(LIKE);
    let status = 200;
    s.server.on("POST", "/api/like", () => ({ status, body: {}, latency: 100 }));
    // "busy" goes away 40 ms after the answer when all is well, and stays when it fails: nothing was claimed by it
    listen($("button"), "click", () => {
      $("#n").classList.add("busy");
      void post(s, "/api/like").then((r) => r.ok && s.clock.setTimeout(() => $("#n").classList.remove("busy"), 40));
    });
    press("button");
    await s.clock.advance(1000);
    status = 500;
    press("button");
    await s.clock.advance(1000);
    expect(s.asked).toHaveLength(0);
  });

  it("11: a list drawn anew with the same words is no change; a live row elsewhere takes nothing back", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/api/like", { status: 500, latency: 200 });
    optimistic(s, () => ($("#l").innerHTML = $("#l").innerHTML), null);
    press("button");
    await s.clock.advance(1000);
    expect(s.asked).toHaveLength(0);
    s.rt.destroy();
    const t = page(LIKE);
    t.server.on("POST", "/api/like", { status: 500, latency: 200 });
    optimistic(t, () => $("#l").children[1].classList.add("done"), null);
    press("button");
    t.clock.setTimeout(() => $("#l").prepend($("#l").children[1]), 250);
    await t.clock.advance(1000);
    expect(t.asked[0].x).toMatchObject({ "j.stand": 1 });
  });

  it("14: pressed again before the answer: the later press decides", async () => {
    const s = page(LIKE);
    let n = 0;
    s.server.on("POST", "/api/like", () => (++n === 1 ? { status: 500, latency: 300 } : { status: 200, body: {}, latency: 100 }));
    optimistic(s, WAYS["a row added"].on, null);
    await s.clock.advance(6000);
    press("button");
    await s.clock.advance(100);
    press("button");
    await s.clock.advance(9000);
    expect(s.asked.map((a) => a.why)).toEqual(["it was pressed again"]);
    expect(s.heard).toHaveLength(0);
  });

  it("16: a page of thousands of rows drawn anew by a press is looked at once", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/api/like", { status: 500, latency: 100 });
    let watched = 0;
    const real = MutationObserver.prototype.observe;
    MutationObserver.prototype.observe = function (...a) {
      if (a[1]?.attributeFilter?.includes("fill")) watched++; // (other senses watch the page too)
      return real.apply(this, a);
    };
    undo.push(() => (MutationObserver.prototype.observe = real));
    optimistic(s, () => ($("#l").innerHTML = "<li>x</li>".repeat(1200)), null);
    for (let i = 0; i < 3; i++) {
      press("button");
      await s.clock.advance(1000);
    }
    expect(s.asked).toHaveLength(0);
    expect(watched).toBe(1);
  });

  it("no looking while what it cost so far is not made up for", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/api/like", { status: 500, latency: 100 });
    optimistic(s, WAYS["aria-pressed"].on, null);
    const { host } = (s.rt as unknown as { press: Press }).press;
    paid(host, () => (s.clock.t += 50));
    press("button");
    await s.clock.advance(3000);
    expect(s.asked).toHaveLength(0);
    WAYS["aria-pressed"].off();
    press("button");
    await s.clock.advance(1000);
    expect(s.asked).toHaveLength(1);
  });

  it("protected and foreign addresses are never acted on", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/collect", { error: "network", latency: 50 });
    listen($("button"), "click", () => {
      $("button").classList.add("on");
      s.fetch("https://metrics.example.com/collect", { method: "POST", body: "{}" }).catch(() => undefined);
    });
    press("button");
    await s.clock.advance(9000);
    expect([s.asked.length, s.asked[0].why, s.asked[0].x["q.cross"]]).toEqual([1, null, 1]);
    expect(s.heard).toHaveLength(0);
    expect(result(s)).toEqual([]);
  });
});

describe("press: having the app read again", () => {
  /** A liked post that the server refuses; the app reads it again when it is asked to. */
  function liked(o: Parameters<typeof page>[1] & { html?: string; status?: number } = {}): Page {
    const { html = "", status = 403, ...rest } = o;
    const s = page(LIKE + html, { again: (p) => void p.fetch("/api/post").then(() => WAYS["aria-pressed"].off()), ...rest });
    s.server.on("POST", "/api/like", { status, latency: 100 }).on("GET", "/api/post", { body: {}, latency: 50 });
    optimistic(s, WAYS["aria-pressed"].on, null);
    return s;
  }
  const on = () => $("button").getAttribute("aria-pressed");

  it("with the store's own handler, and the page tells the truth", async () => {
    const s = liked();
    press("button");
    await s.clock.advance(400);
    expect([on(), s.heard.length]).toEqual(["true", 0]);
    await s.clock.advance(300);
    expect([on(), s.heard.length]).toEqual(["false", 1]);
    expect(s.asked[0].x["h.n"]).toBe(1);
    expect((s.rt as unknown as { press: { waits: Set<unknown> } }).press.waits.size).toBe(0);
    const read = [...s.rt.ops.byId.values()].find((o) => o.method === "GET")!;
    expect(s.rt.ops.rootOf(read).kind).toBe("genclass");
  });

  it("never by an event: the page is not told that the visitor came back to the tab", async () => {
    let events = 0;
    for (const type of ["visibilitychange", "focus", "online", "pageshow"]) for (const t of [document, window]) listen(t, type, () => events++);
    for (const store of [true, false]) {
      const s = liked({ store });
      for (let i = 0; i < 3; i++) {
        press("button");
        await s.clock.advance(9000);
        WAYS["aria-pressed"].off();
      }
      if (!store) expect(new Set(s.asked.map((a) => a.why))).toEqual(new Set(["the app gave no way to read it again"]));
      expect([store, s.asked.length, s.heard.length]).toEqual([store, 3, store ? 3 : 0]);
      s.rt.destroy();
    }
    expect(events).toBe(0);
  });

  it("300 ms after a clear no, 1.5 s after a doubtful failure", async () => {
    const s = liked();
    for (const [status, wait] of [[500, 1500], [429, 1500], [409, 300]]) {
      s.server.on("POST", "/api/like", { status, latency: 100 });
      const t = s.clock.now();
      press("button");
      await s.clock.advance(3000);
      expect(s.heard.at(-1)! - t).toBe(100 + 120 + wait);
    }
  });

  const GUARDS: [string, string, (s: Page) => unknown, string?][] = [
    ["a form that is being filled in", "the user is typing", () => ((($("#f") as HTMLInputElement).value = "Hel"), press("#f", "input")), "<form><input id=f></form>"],
    ["a comment that is being typed", "the user is typing", () => ((($("#f") as HTMLTextAreaElement).value = "Hel"), press("#f", "input")), "<textarea id=f></textarea>"],
    ["a form half filled in, though a search and a comment that was sent came after", "the user is typing", () => {
      for (const id of ["f", "q", "c"]) (($(`#${id}`) as HTMLInputElement).value = "Hel"), press(`#${id}`, "input");
      ($("#c") as HTMLInputElement).value = "";
    }, "<form><input id=f></form><form><input id=c></form><input type=search id=q>"],
    ["a form that was half filled in long ago", "the user is typing", async (s) => ((($("#f") as HTMLInputElement).value = "Hel"), press("#f", "input"), await s.clock.advance(90_000)), "<form><input id=f></form>"],
    ["a box ticked in a form", "the user is typing", () => ((($("#f") as HTMLInputElement).checked = true), press("#f", "input")), "<form><input type=checkbox id=f></form>"],
    ["something held or dragged", "the user is dragging", () => press("li", "pointerdown")],
    ["a card dragged", "the user is dragging", () => press("li", "dragstart")],
  ];
  for (const [name, why, arrange, html] of GUARDS)
    for (const when of ["before the press", "while waiting"])
      it(`not with ${name} (${when})`, async () => {
        const s = liked({ status: 500, ...(html ? { html } : {}) });
        if (when === "before the press") {
          void arrange(s);
          await s.clock.advance(200);
        }
        press("button");
        await s.clock.advance(400);
        if (when === "while waiting") {
          expect(s.asked.map((a) => a.why)).toEqual([null]);
          void arrange(s);
        }
        await s.clock.advance(9000);
        expect(s.heard).toHaveLength(0);
        if (when === "before the press") expect(s.asked.map((a) => a.why)).toEqual([why]);
        else expect(result(s)).toEqual([`Did not have the app read again: ${why}.`]);
        expect(on()).toBe("true");
      });

  it("what is no unsaved text does not keep it from reading: a search, a box ticked by itself, a note of long ago", async () => {
    const s = liked({ html: `<input id="q" type="search"><input id="c" type="checkbox"><textarea id="t"></textarea>` });
    ($("#t") as HTMLInputElement).value = "Hel";
    press("#t", "input");
    await s.clock.advance(61_000);
    for (const id of ["q", "c"]) ((($(`#${id}`) as HTMLInputElement).value = "Hel"), press(`#${id}`, "input"));
    press("button");
    await s.clock.advance(6000);
    expect(s.asked.map((a) => a.why)).toEqual([null]);
    expect(s.heard).toHaveLength(1);
  });

  it("one failure asks four times at most", async () => {
    const t = page(LIKE);
    let n = 0;
    t.server.on("POST", "/api/like", { status: 500, latency: 100 });
    const send = (): void => void post(t, "/api/like").then(() => ++n < 9 && send()); // (as an app that never gives up)
    listen($("button"), "click", () => (WAYS["aria-pressed"].on(), send()));
    press("button");
    await t.clock.advance(9000);
    expect([n, t.asked.length]).toEqual([9, 4]);
  });

  it("nothing more once GenClass is taken away or paused while it waits, or while it looks", async () => {
    for (const off of [(s: Page) => s.rt.destroy(), (s: Page) => s.rt.pause(), (s: Page) => s.rt.setMode("observe")]) {
      const s = liked();
      press("button");
      await s.clock.advance(300);
      expect(s.asked).toHaveLength(1);
      off(s);
      await s.clock.advance(0);
      expect(result(s)).toEqual(["Did not have the app read again: GenClass was turned off."]);
      await s.clock.advance(9000);
      expect(s.heard).toHaveLength(0);
      s.rt.destroy();
    }
    let eyes = 0;
    const { observe, disconnect } = MutationObserver.prototype;
    const mine = new WeakSet<MutationObserver>();
    MutationObserver.prototype.observe = function (...a) {
      if (a[1]?.attributeFilter?.includes("aria-pressed") && !mine.has(this)) mine.add(this), eyes++; // (other senses watch the page too)
      return observe.apply(this, a);
    };
    MutationObserver.prototype.disconnect = function () {
      if (mine.delete(this)) eyes--;
      return disconnect.call(this);
    };
    undo.push(() => Object.assign(MutationObserver.prototype, { observe, disconnect }));
    const s = liked();
    press("button");
    await s.clock.advance(150); // (it failed 50 ms ago: the look at what the app does about it takes 120)
    expect(eyes).toBeGreaterThan(0); // (the look at a second press is one, too)
    s.rt.destroy();
    expect(eyes).toBe(0);
  });

  it("a field that was sent and emptied is not being typed in", async () => {
    const s = liked({ html: "<form><input id=f></form>" });
    const f = $("#f") as HTMLInputElement;
    await s.clock.advance(6000);
    f.value = "Hello";
    press(f, "input");
    f.value = "";
    await s.clock.advance(200);
    press("button");
    await s.clock.advance(1000);
    expect(s.heard).toHaveLength(1);
  });

  it("a rollback that takes 300 ms more is waited for", async () => {
    const s = liked();
    await s.clock.advance(6000);
    s.server.on("POST", "/api/like", { status: 403, latency: 100 });
    press("button");
    s.clock.setTimeout(WAYS["aria-pressed"].off, 100 + 300);
    await s.clock.advance(5000);
    expect(s.asked).toHaveLength(1);
    expect(s.heard).toHaveLength(0);
    expect(result(s)).toEqual(["Did not have the app read again: the change is gone."]);
  });

  it("only passive in observe mode; nothing at all once taken away; an error switches the sense off", async () => {
    const s = liked({ setup: { mode: "observe" } });
    await s.clock.advance(6000);
    press("button");
    await s.clock.advance(5000);
    expect([s.asked.length, s.heard.length]).toEqual([1, 0]);
    s.rt.destroy();
    const t = liked();
    const sense = (t.rt as unknown as { press: { close(): void; dead: boolean } }).press;
    sense.close = () => {
      throw new Error("bad");
    };
    press("button");
    await t.clock.advance(5000);
    expect([t.asked.length, t.heard.length, sense.dead, on()]).toEqual([0, 0, true, "true"]);
    press("button");
    await t.clock.advance(5000);
  });

  it("no page, no sense: everything passes", async () => {
    const s = setup({ mode: "heal" });
    s.rt.useSenses(SENSES);
    s.server.on("POST", "/api/like", { status: 500, latency: 10 });
    s.rt.user({ kind: "click", target: "button" }, () => void s.fetch("/api/like", { method: "POST" }));
    await s.clock.advance(1000);
    expect(s.rt.decisions().filter((d) => d.trigger === "inconsistency")).toHaveLength(0);
    s.rt.destroy();
    expect(FakeServer).toBeDefined();
  });
});

describe("press: a page that stays open", () => {
  it("of what it presses and saves only numbers are kept, and of 200 addresses at most", async () => {
    const s = page(`<main><button>Like</button></main>`);
    const word = (i: number) => [...String(i)].map((c) => "abcdefghij"[+c]).join("");
    for (let i = 0; i < 250; i++) {
      s.server.on("POST", `/api/${word(i)}/like`, { status: 500, latency: 30 });
      $("main").innerHTML = "<button>Like</button>"; // (another post: the page before it is gone)
      optimistic(s, WAYS["aria-pressed"].on, WAYS["aria-pressed"].off, "button", `/api/${word(i)}/like`);
      press("button");
      await s.clock.advance(500);
    }
    await s.clock.advance(60_000);
    const { past, hits } = (s.rt as unknown as { press: { past: Map<string, object>; hits: unknown[] } }).press;
    expect(past.size).toBe(200);
    expect(hits).toEqual([]);
    const keeps = (x: unknown): boolean => x instanceof Node || (!!x && typeof x === "object" && [...(x instanceof Set ? x : Object.values(x))].some(keeps));
    expect([...past.values()].filter(keeps)).toEqual([]);
  });
});

describe("press: numbers", () => {
  it("another write of the same press was saved: the failed one may only have counted the visit", async () => {
    const s = page(LIKE);
    s.server.on("POST", "/api/like", { body: {}, latency: 50 }).on("POST", "/api/seen", { status: 500, latency: 200 });
    listen($("button"), "click", () => {
      WAYS["aria-pressed"].on();
      void post(s, "/api/like");
      void post(s, "/api/seen");
    });
    press("button");
    await s.clock.advance(1000);
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0].x).toMatchObject({ "j.saved": 1, "f.status": 500 });
  });

  it("what came of earlier presses, and what a failed write had already shown", async () => {
    const s = page(LIKE);
    let status = 200;
    let keep = false;
    s.server.on("POST", "/api/like", () => ({ status, body: {}, latency: 100 }));
    const failures: Record<string, number>[] = [];
    const live = s.rt as unknown as { env: never };
    const ask = s.decider.script;
    s.decider.script = (r) => {
      if (r.trigger === "failure") failures.push(reflexFeatures(live.env, (s.rt as unknown as { lastBuilt: { failure: { spec: never } } }).lastBuilt.failure.spec));
      return ask(r);
    };
    optimistic(s, () => (WAYS["aria-pressed"].on(), WAYS["a row added"].on()), () => keep || (WAYS["aria-pressed"].off(), WAYS["a row added"].off()));
    press("button");
    await s.clock.advance(1000);
    WAYS["aria-pressed"].off();
    status = 500;
    press("button");
    await s.clock.advance(1000);
    keep = true;
    press("button");
    await s.clock.advance(1000);
    expect(s.asked).toHaveLength(1);
    expect(s.asked[0].x).toMatchObject({ "j.good": Math.log1p(1), "j.took": Math.log1p(1), "j.rows": 0.5, "j.own": 0.5, "j.n": Math.log1p(2) });
    expect(failures).toHaveLength(2);
    expect(failures[1]).toMatchObject({ "j.n": Math.log1p(2), "j.took": Math.log1p(1) });
    expect(Object.keys(s.asked[0].x).filter((k) => k.startsWith("j.")).length).toBeLessThanOrEqual(20);
  });
});
