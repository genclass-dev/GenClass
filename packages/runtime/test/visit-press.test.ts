// @vitest-environment happy-dom
// The checks of a visit that are about a press (src/visit/covered.ts, enter.ts, twice.ts, undone.ts): pages where the
// bug is, and pages that look like it and are right.
import { afterEach, describe, expect, it } from "vitest";
import { $, done, on, press, type, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

/** A page whose timers run on the test's clock. */
function page(html: string, o: Parameters<typeof visit>[1] = {}): VisitPage & { later: (f: () => void, ms: number) => unknown; stop: (t: unknown) => void } {
  let s: VisitPage | undefined;
  s = visit(html, { ...o, observe: { timers: true, ...o?.observe } as never, extraGlobal: { setTimeout: (f: () => void, ms: number) => s!.clock.setTimeout(f, ms), clearTimeout: (t: never) => s!.clock.clearTimeout(t), ...o?.extraGlobal } });
  const { clock } = s;
  return Object.assign(s, { later: (f: () => void, ms: number) => (s!.g.setTimeout as (f: () => void, ms: number) => unknown)(f, ms), stop: (t: unknown) => clock.clearTimeout(t as never) });
}
const send = (s: VisitPage, method: string, url: string, body?: unknown, headers?: Record<string, string>, signal?: AbortSignal) =>
  s.fetch(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(headers ? { headers } : {}), ...(signal ? { signal } : {}) } as never).catch(() => undefined);

describe("something nobody can see lies over a button", () => {
  /** What lies at every point, from the top down. */
  const at = (...sel: string[]) => {
    (document as unknown as { elementsFromPoint: unknown }).elementsFromPoint = () => [...sel.map((q) => $(q)), document.body, document.documentElement];
  };
  const go = async (html: string, stack: string[], wire?: (s: VisitPage) => void, on_ = stack[0]) => {
    const s = page(html);
    at(...stack);
    wire?.(s);
    await s.clock.advance(100);
    press(on_, { clientX: 5, clientY: 5 });
    await s.clock.advance(1500);
    return s;
  };
  const NOTE = `<div class="note" style="opacity:0">Tulips are in your basket</div><div class="bar"><button id="b">Checkout</button></div>`;
  it.each<[string, string, string[]]>([
    ["a note that has faded out", NOTE, [".note", "#b", ".bar"]],
    ["an empty layer that was left behind", `<div class="layer"></div><main><button id="b">Checkout</button></main>`, [".layer", "#b", "main"]],
    ["a wide box around something else", `<main><button id="b">Checkout</button></main><div class="wide"><p>Help</p></div>`, [".wide", "#b", "main"]],
    ["what stands inside it is on top: a faded icon", `<div class="note" style="opacity:0"><i class="x"></i></div><a id="b" href="/x">Checkout</a>`, [".x", ".note", "#b"]],
  ])("is told: %s", async (_n, html, stack) => {
    const s = await go(html, stack);
    expect(s.kinds()).toEqual(["press-covered"]);
    expect(s.found[0].message).toContain(`"Checkout" did nothing: it landed on "`);
    expect(s.found[0].message).not.toContain("Tulips");
  });
  it("is told once, however often it is pressed", async () => {
    const s = await go(NOTE, [".note", "#b", ".bar"]);
    for (let i = 0; i < 3; i++) press(".note", { clientX: 5, clientY: 5 }), await s.clock.advance(1000);
    expect(s.kinds()).toEqual(["press-covered"]);
  });
  it.each<[string, string, string[], ((s: VisitPage) => void)?]>([
    ["the note can be seen", NOTE.replace("opacity:0", "background:#fff"), [".note", "#b"]],
    ["a file field, laid over the button that stands for it", `<input type="file" id="f" style="opacity:0"><button id="b">Choose a file</button>`, ["#f", "#b"]],
    ["the label over it presses it", `<label class="l" style="opacity:0" for="b"></label><button id="b">Go</button>`, [".l", "#b"]],
    ["a layer that closes a menu", `<div class="layer"></div><button id="b">Checkout</button>`, [".layer", "#b"], () => on(".layer", "click", () => $(".layer").remove())],
    ["a layer that asks the server", `<div class="layer"></div><button id="b">Checkout</button>`, [".layer", "#b"], (s) => on(".layer", "click", () => void send(s, "POST", "/api/x", {}))],
    ["a dialog is open: what is behind it is out of reach", `<div class="layer"></div><button id="b">Checkout</button><div role="dialog">Sure?</div>`, [".layer", "#b"]],
    ["the page is busy: nothing may be pressed", `<div class="layer"></div><button id="b">Checkout</button>`, [".layer", "#b"], (s) => (s.server.on("POST", "/api/slow", { latency: 9000 }), void send(s, "POST", "/api/slow", {}))],
    ["the button is off", `<div class="layer"></div><button id="b" disabled>Checkout</button>`, [".layer", "#b"]],
    ["the button is dimmed: a part that is locked", `<div class="layer"></div><section style="opacity:.4"><button id="b">Checkout</button></section>`, [".layer", "#b"]],
    ["a handle to drag", `<div class="layer" style="cursor:col-resize"></div><button id="b">Checkout</button>`, [".layer", "#b"]],
    ["a picture in between hides the button", `<div class="layer"></div><img class="p"><button id="b">Checkout</button>`, [".layer", ".p", "#b"]],
    ["the button's own box", `<button id="b"><span class="s"></span></button>`, [".s", "#b"]],
    ["nothing to press there", `<div class="layer"></div><p>Words</p>`, [".layer", "p"]],
  ])("is not told: %s", async (_n, html, stack, wire) => expect((await go(html, stack, wire)).kinds()).toEqual([]));
});

describe("Enter in one row removes another", () => {
  const row = (n: string, more = "") => `<div class="row"><input value="${n}"><button${more}>Remove</button></div>`;
  const form = (rows: string) => `<form>${rows}<button id="save">Save</button></form>`;
  /** What a browser does with Enter: it presses the form's first submit button, and that one sends the form. */
  const enter = (field: Element) => {
    const o = { bubbles: true, cancelable: true, composed: true };
    field.dispatchEvent(new KeyboardEvent("keydown", { ...o, key: "Enter" }));
    const f = (field as HTMLInputElement).form!;
    const b = Array.from(f.querySelectorAll("button")).find((x) => (x.getAttribute("type") ?? "submit") === "submit");
    if (!b) return;
    if (b.dispatchEvent(new MouseEvent("click", { ...o, detail: 0 })) && b.isConnected) f.dispatchEvent(new Event("submit", { ...o }));
  };
  const removes = () => on("form", "click", (e) => { const b = e.target as Element; if (b.textContent === "Remove") b.closest(".row")!.remove(); });
  const last = (sel = ".row input") => Array.from(document.querySelectorAll(sel)).at(-1)!;
  it("is told", async () => {
    const s = page(form(row("Marta") + row("Henrik") + row("Jonas")));
    removes();
    enter(last());
    await s.clock.advance(1000);
    expect(s.kinds()).toEqual(["enter-removes"]);
    expect(s.found[0].message).toMatch(/Enter in input.* pressed button "Remove" of another row/);
  });
  it("is told where the list is drawn anew", async () => {
    const s = page(`<form><div id="l">${row("Marta") + row("Henrik")}</div><input id="new" value="Jonas"><button id="save">Add</button></form>`);
    on("form", "click", (e) => (e.target as Element).textContent === "Remove" && ($("#l").innerHTML = row("Henrik")));
    enter($("#new"));
    await s.clock.advance(1000);
    expect(s.kinds()).toEqual(["enter-removes"]);
  });
  it("is not told where Enter sends the form, in the row itself, or when a list of proposals takes the word", async () => {
    const all: string[][] = [];
    const go = async (html: string, wire: () => void, field: () => Element) => {
      const s = page(html);
      wire();
      enter(field());
      await s.clock.advance(1000);
      all.push(s.kinds());
      done();
    };
    const typed = ` type="button"`;
    await go(form(row("Marta", typed) + row("Henrik", typed)), () => (removes(), on("form", "submit", (e) => (e.preventDefault(), $("form").remove()))), last);
    await go(form(row("Marta") + row("Henrik")), removes, () => $(".row input"));
    await go(`<form><input id="q" value="an"><ul><li><button>Ana</button></li><li><button>Anton</button></li></ul></form>`, () => on("ul", "click", () => $("ul").remove()), () => $("#q"));
    await go(`<form><input id="q" value="an"><ul><li><button class="s">Ana</button></li><li><button class="s">Ana</button></li></ul></form>`, () => on("ul", "click", () => (($("#q") as HTMLInputElement).value = "", $("li").remove())), () => $("#q"));
    // (the row was given up by a press on its own button)
    const s = page(form(row("Marta") + row("Henrik")));
    removes();
    press(".row button");
    await s.clock.advance(1000);
    expect([...all, s.kinds()]).toEqual([[], [], [], [], []]);
  });
});

describe("one press, sent twice", () => {
  const B = `<form><input name="n" value="Rice"><button id="b">Order</button></form>`;
  const go = async (send2: (s: ReturnType<typeof page>, n: number) => void, o: { status?: number; html?: string; latency?: number } = {}) => {
    const s = page(o.html ?? B);
    s.server.on("POST", "/api/orders", { status: o.status ?? 201, body: { id: 1 }, latency: o.latency ?? 200 });
    s.server.on("PUT", "/api/orders", { status: 200, body: {}, latency: 200 });
    let n = 0;
    on("#b", "click", () => send2(s, ++n));
    press("#b");
    await s.clock.advance(9000);
    return s;
  };
  const order = { dish: "Rice" };
  // (A browser empties the queue of microtasks between two listeners of a press; happy-dom does not, so the second one waits
  // for a moment. The browser's way is in test/browser/harm/cases/found.mjs.)
  it("is told when two listeners sent it and both were created", async () => {
    const s = await go((s) => { for (const wait of [0, 9]) void (async () => { for (let i = 0; i < wait; i++) await null; void send(s, "POST", "/api/orders", order); })(); });
    expect(s.kinds()).toEqual(["write-twice"]);
    expect(s.found[0].message).toContain("One press of button \"Order\" sent POST /api/orders twice");
  });
  it("is told when the click sends it, and the form too", async () => {
    const s = page(B);
    s.server.on("POST", "/api/orders", { status: 200, body: {}, latency: 200 });
    on("#b", "click", () => void send(s, "POST", "/api/orders", order));
    let n = 0;
    on("form", "submit", (e) => (n++, e.preventDefault(), void send(s, "POST", "/api/orders", order)));
    press("#b");
    if (!n) $("form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await s.clock.advance(3000);
    expect(s.kinds()).toEqual(["write-twice"]);
  });
  it.each<[string, (s: ReturnType<typeof page>) => void, object?]>([
    ["once", (s) => void send(s, "POST", "/api/orders", order)],
    ["with one key", (s) => { for (let i = 0; i < 2; i++) void send(s, "POST", "/api/orders", order, { "Idempotency-Key": "k1" }); }],
    ["two that differ", (s) => { for (let i = 0; i < 2; i++) void send(s, "POST", "/api/orders", { ...order, i }); }],
    ["a list, two rows of it the same", (s) => { for (const dish of ["Rice", "Rice", "Soup"]) void send(s, "POST", "/api/orders", { dish }); }],
    ["what only counts", (s) => { for (let i = 0; i < 2; i++) void send(s, "POST", "/api/orders", order); }, { status: 204 }],
    ["two were asked for", (s) => { for (let i = 0; i < 2; i++) void send(s, "POST", "/api/orders", order); }, { html: `<form><input type="number" value="2"><button id="b">Order</button></form>` }],
    ["a PUT, which says how things are", (s) => { for (let i = 0; i < 2; i++) void send(s, "PUT", "/api/orders", order); }],
    ["one after the other, on purpose", (s) => { void send(s, "POST", "/api/orders", order); s.later(() => void send(s, "POST", "/api/orders", order), 600); }],
  ])("is not told: %s", async (_n, f, o) => expect((await go(f, o)).kinds()).toEqual([]));

  describe("again after no answer came", () => {
    /** The app gives up after 2 s and sends it once more. */
    const twice = (one: (s: ReturnType<typeof page>, i: number, signal: AbortSignal) => void) => (s: ReturnType<typeof page>) => {
      const a = new AbortController();
      one(s, 1, a.signal);
      s.later(() => (a.abort(), one(s, 2, new AbortController().signal)), 2000);
    };
    it("is told when it has another key", async () => {
      const s = await go(twice((s, i, signal) => void send(s, "POST", "/api/orders", order, { "Idempotency-Key": `k${i}` }, signal)), { latency: 4500 });
      expect(s.kinds()).toEqual(["retry-new-key"]);
      const q = await go(twice((s, i, signal) => void send(s, "POST", "/api/orders", { ...order, idempotencyKey: `k${i}` }, undefined, signal)), { latency: 4500 });
      expect(q.kinds()).toEqual(["retry-new-key"]);
    });
    it("is not told with the same key, with no key, for something else, or after a clear refusal", async () => {
      const all = [];
      all.push(await go(twice((s, _i, signal) => void send(s, "POST", "/api/orders", order, { "Idempotency-Key": "k" }, signal)), { latency: 4500 }));
      all.push(await go(twice((s, _i, signal) => void send(s, "POST", "/api/orders", order, undefined, signal)), { latency: 4500 }));
      all.push(await go(twice((s, i, signal) => void send(s, "POST", "/api/orders", { ...order, i }, { "Idempotency-Key": `k${i}` }, signal)), { latency: 4500 }));
      all.push(await go(twice((s, i) => void send(s, "POST", "/api/orders", order, { "Idempotency-Key": `k${i}` })), { status: 422 }));
      expect(all.map((s) => s.kinds())).toEqual([[], [], [], []]);
    });
    it("is not told when the visitor pressed again: that may be another order", async () => {
      const s = page(B);
      s.server.on("POST", "/api/orders", { status: 201, body: {}, latency: 4500 });
      let n = 0;
      let a: AbortController | undefined;
      on("#b", "click", () => (a?.abort(), (a = new AbortController()), void send(s, "POST", "/api/orders", order, { "Idempotency-Key": `k${++n}` }, a.signal)));
      press("#b");
      await s.clock.advance(2000);
      press("#b");
      await s.clock.advance(6000);
      expect(s.kinds()).toEqual([]);
    });
  });
});

describe("what was taken back happens anyway", () => {
  const li = (id: number, n: string) => `<li data-id="${id}">${n} <button class="a">Archive</button></li>`;
  const LIST = `<ul>${li(1, "Proofs")}${li(2, "Contract")}</ul><div id="t"></div>`;
  interface How {
    /** The timer stops at Undo. */
    stops?: boolean;
    /** What is sent when the time is over. */
    sends?: (s: ReturnType<typeof page>, id: string, here: boolean) => void;
    /** The app takes the row away again. */
    takes?: boolean;
    undoSends?: boolean;
    undo?: boolean;
    hides?: boolean;
  }
  const go = async ({ stops, sends = (s, id) => void send(s, "POST", `/api/m/${id}/archive`), takes, undoSends, undo = true, hides }: How) => {
    const s = page(LIST);
    for (const id of ["2"]) for (const m of ["POST", "DELETE", "PATCH", "PUT"]) for (const u of [`/api/m/${id}/archive`, `/api/m/${id}`, `/api/m/${id}/back`, "/api/list"]) s.server.on(m, u, { body: {}, latency: 100 });
    on("ul", "click", (e) => {
      const row = (e.target as Element).closest("li")!;
      const next = row.nextElementSibling;
      if (hides) row.hidden = true;
      else row.remove();
      const t = s.later(() => {
        sends(s, row.dataset.id!, row.isConnected && !row.hidden);
        if (takes) row.remove();
        $("#t").innerHTML = "";
      }, 4000);
      $("#t").innerHTML = `Archived <button id="u">Undo</button>`;
      on("#u", "click", () => {
        if (stops) s.stop(t);
        row.hidden = false;
        if (!hides) $("ul").insertBefore(row, next);
        $("#t").innerHTML = "";
        if (undoSends) void send(s, "POST", "/api/m/2/back");
      });
    });
    press("[data-id='2'] .a");
    await s.clock.advance(1300);
    if (undo) press("#u");
    await s.clock.advance(9000);
    return s;
  };
  it("is told: the timer still runs", async () => {
    const s = await go({ takes: true });
    expect(s.kinds()).toEqual(["undo-ignored"]);
    expect(s.found[0].message).toContain(`was taken back with button "Undo", and POST /api/m/:id/archive went out all the same 2.7 s later, and what had come back went away again`);
    expect(s.found[0].message).not.toContain("Contract");
    expect((await go({})).kinds()).toEqual(["undo-ignored"]);
    expect((await go({ hides: true, sends: (s, id) => void send(s, "DELETE", `/api/m/${id}`) })).kinds()).toEqual(["undo-ignored"]);
  });
  it.each<[string, How]>([
    ["the timer stops", { stops: true }],
    ["nobody took it back", { undo: false, takes: true }],
    ["the app saves how things are now", { sends: (s, id, here) => void send(s, "PATCH", `/api/m/${id}`, { archived: !here }) }],
    ["the whole list is saved a while after each change", { sends: (s) => void send(s, "PUT", "/api/list", { ids: [1, 2] }) }],
    ["it is sent, and then taken back at the server", { undoSends: true }],
  ])("is not told: %s", async (_n, how) => expect((await go(how)).kinds()).toEqual([]));

  /** Archives "Contract", takes it back, and presses "Filter" (`filters`: another row takes its place) before the timer of the first press is over. */
  const filtered = async (filters: boolean) => {
    const s = page(`<button id="f">Filter</button>${LIST}`);
    s.server.on("POST", "/api/m/2/archive", { body: {}, latency: 100 });
    const row = $("[data-id='2']");
    on("[data-id='2'] .a", "click", () => {
      row.remove();
      s.later(() => void send(s, "POST", "/api/m/2/archive"), 6000);
      $("#t").innerHTML = `Archived <button id="u">Undo</button>`;
      on("#u", "click", () => ($("ul").append(row), ($("#t").innerHTML = "")));
    });
    on("#f", "click", () => ((filters ? row.remove() : undefined), $("ul").insertAdjacentHTML("beforeend", li(3, "Invoice"))));
    press("[data-id='2'] .a");
    await s.clock.advance(1300);
    press("#u");
    await s.clock.advance(1300);
    press("#f");
    await s.clock.advance(9000);
    return s;
  };
  it("what later presses take out still counts, also where their own button stays", async () => {
    expect((await filtered(false)).kinds()).toEqual(["undo-ignored"]);
    done();
    expect((await filtered(true)).kinds()).toEqual([]);
  });

  it("also when it was taken out again after ten more presses, while what became of the write is waited for", async () => {
    const s = page(`<button id="n">Next</button><button id="f">Filter</button><p id="m">Picture zero</p>${LIST}`);
    s.server.on("POST", "/api/m/2/archive", { body: {}, latency: 100 });
    const row = $("[data-id='2']");
    on("[data-id='2'] .a", "click", () => {
      row.remove();
      s.later(() => void send(s, "POST", "/api/m/2/archive"), 1650);
      $("#t").innerHTML = `Archived <button id="u">Undo</button>`;
      on("#u", "click", () => ($("ul").append(row), ($("#t").innerHTML = "")));
    });
    let i = 0;
    on("#n", "click", () => ($("#m").innerHTML = `Picture ${"abcdefghijkl"[i++].repeat(3)}`));
    on("#f", "click", () => row.remove());
    press("[data-id='2'] .a");
    await s.clock.advance(800);
    press("#u");
    await s.clock.advance(100);
    for (let k = 0; k < 9; k++) press("#n"), await s.clock.advance(100);
    await s.clock.advance(700);
    press("#f");
    await s.clock.advance(9000);
    expect(s.server.log.map((c) => c.method)).toEqual(["POST"]);
    expect(s.kinds()).toEqual([]);
  });

  it("a list that is drawn anew under a button that stays is not read, before a row was taken out", async () => {
    const s = page(`<button id="r">Reload</button>${LIST}`);
    let read = 0;
    const draw = () => {
      const t = document.createTextNode("Quarterly report");
      Object.defineProperty(t, "nodeValue", { get: () => (read++, "Quarterly report") });
      const row = document.createElement("li");
      row.append(t);
      $("ul").replaceChildren(row);
    };
    on("#r", "click", draw);
    for (let i = 0; i < 3; i++) {
      press("#r");
      await s.clock.advance(1000);
    }
    expect(read).toBe(0);
  });
});
