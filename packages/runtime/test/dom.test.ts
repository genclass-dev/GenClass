// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { createRuntime } from "../src/index.js";
import { describeElement } from "../src/observe/dom-user.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { FakeClock, ManualDecider, ScriptedDecider } from "./helpers.js";

const OFF = { fetch: false, xhr: false, errors: false, nav: false, storage: false, perf: false, websocket: false, timers: false };

function page(html: string) {
  document.body.innerHTML = html;
}

describe("element descriptions", () => {
  it("uses aria-label, labels, text, placeholder, name, id", () => {
    page(`
      <button id="b1" aria-label="Place order"><span>Buy</span></button>
      <label for="q">Search</label><input id="q">
      <label>Email <input id="e" type="email"></label>
      <input id="p" placeholder="Your city">
      <a href="/home">Home</a>
      <input type="checkbox" id="c" name="remember">
      <div role="button" id="d">Open menu</div>
      <select id="s" aria-label="Size"><option>M</option></select>
    `);
    const $ = (id: string) => document.getElementById(id);
    expect(describeElement($("b1"))).toBe('button "Place order"');
    expect(describeElement($("q"))).toBe('input "Search"');
    expect(describeElement($("e"))).toBe('input "Email"');
    expect(describeElement($("p"))).toBe('input "Your city"');
    expect(describeElement(document.querySelector("a"))).toBe('link "Home"');
    expect(describeElement($("c"))).toBe('checkbox "remember"');
    expect(describeElement($("d"))).toBe('button "Open menu"');
    expect(describeElement($("s"))).toBe('select "Size"');
  });
});

describe("element descriptions: nested labels and shadow DOM (batch 5)", () => {
  it("a control inside its <label>: the label's own text, without options, values or captions", () => {
    page(`
      <label>Stops <select id="s"><option>Any</option><option>Nonstop</option><option>1 stop</option></select></label>
      <label>Remember me <input type="checkbox" id="c"></label>
      <label for="q2">Quantity</label><input id="q2" value="3">
      <label>Note <textarea id="t">hello</textarea> <button>Clear</button></label>
    `);
    const $ = (id: string) => document.getElementById(id);
    expect(describeElement($("s"))).toBe('select "Stops"');
    expect(describeElement($("c"))).toBe('checkbox "Remember me"');
    expect(describeElement($("q2"))).toBe('input "Quantity"');
    expect(describeElement($("t"))).toBe('textarea "Note"');
    expect(describeElement(document.querySelector("label"))).toBe('label "Stops"');
  });

  it("a click on a big part of the page: its first words, and nobody has the browser put all its text together", () => {
    page(`<section id="big"><h2>Orders today</h2>${"<p>Ada <b>12</b></p>".repeat(40)}</section><p id="small">Two <b>pieces</b></p>`);
    const read: string[] = [];
    for (const id of ["big", "small"]) {
      const el = document.getElementById(id)!;
      const text = el.textContent!;
      Object.defineProperty(el, "innerText", { get: () => (read.push(id), text) });
    }
    expect(describeElement(document.getElementById("big"))).toMatch(/"Orders today Ada 12 /);
    expect(describeElement(document.getElementById("small"))).toMatch(/"Two pieces"/);
    expect(read).toEqual(["small"]);
  });

  it("elements inside open shadow roots: labels, aria-labelledby and slotted text resolve in their own tree", () => {
    page(`<inbox-app id="app"></inbox-app><x-field id="xf" label="Email"></x-field><fancy-button id="fb">Save draft</fancy-button>`);
    const app = document.getElementById("app")!.attachShadow({ mode: "open" });
    app.innerHTML = `<ul><li id="conv"><b>Sofia</b> · Size exchange</li></ul>
      <span id="lbl">Reply text</span><textarea id="reply" aria-labelledby="lbl"></textarea>
      <label>Status <select id="st"><option>Open</option><option>Closed</option></select></label>`;
    const xf = document.getElementById("xf")!.attachShadow({ mode: "open" });
    xf.innerHTML = `<input id="inner">`;
    const fb = document.getElementById("fb")!.attachShadow({ mode: "open" });
    fb.innerHTML = `<button id="btn"><slot></slot></button>`;
    expect(describeElement(app.getElementById("conv"))).toBe('li "Sofia · Size exchange"');
    expect(describeElement(app.getElementById("reply"))).toBe('textarea "Reply text"');
    expect(describeElement(app.getElementById("st"))).toBe('select "Status"');
    expect(describeElement(xf.getElementById("inner"))).toBe('input "Email"'); // named by its host
    expect(describeElement(fb.getElementById("btn"))).toBe('button "Save draft"'); // slotted text
  });
});

describe("DOM user-action observer", () => {
  let rt: RuntimeImpl | null = null;
  afterEach(() => {
    rt?.destroy();
    rt = null;
  });

  it("records clicks with element descriptions; the app's handler writes are user writes (never held)", async () => {
    page(`<button id="add">Add to cart</button>`);
    const clock = new FakeClock();
    const manual = new ManualDecider();
    rt = createRuntime({ clock, global: window, decider: manual, triage: "always", report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    const cart = rt.atom("cart", 0);
    document.getElementById("add")!.addEventListener("click", () => cart.set((n) => n + 1));
    (document.getElementById("add") as HTMLButtonElement).click();
    expect(cart.get()).toBe(1);
    expect(manual.pending.length).toBe(0);
    const u = rt.history().find((e) => e.kind === "user")!;
    expect(u.name).toBe('click button "Add to cart"');
    const w = rt.history().find((e) => e.kind === "state")!;
    expect(rt.ops.get(w.op)!.kind).toBe("user");
    await clock.flush();
  });

  it("typing is one event per burst with the latest value; passwords are never recorded", async () => {
    page(`<label for="q">Search</label><input id="q"><input id="pw" type="password" placeholder="Password">`);
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    const q = document.getElementById("q") as HTMLInputElement;
    for (const v of ["r", "re", "rea"]) {
      q.value = v;
      q.dispatchEvent(new Event("input", { bubbles: true }));
      await clock.advance(120);
    }
    const typed = rt.history().filter((e) => e.kind === "user");
    expect(typed.length).toBe(1);
    expect(typed[0].data).toMatchObject({ kind: "type", target: 'input "Search"', value: '"rea"', count: 3 });
    expect([...rt.ops.byId.values()].filter((o) => o.kind === "user").length).toBe(3);
    const pw = document.getElementById("pw") as HTMLInputElement;
    pw.value = "hunter2";
    pw.dispatchEvent(new Event("input", { bubbles: true }));
    const all = JSON.stringify(rt.history()) + JSON.stringify([...rt.ops.byId.values()].map((o) => ({ d: o.detail, m: o.meta })));
    expect(all).not.toContain("hunter2");
  });

  it("a password input stays one when its text is shown, whatever its label says", async () => {
    const actions = async (html: string, use: (pw: HTMLInputElement, type: (v: string) => void) => void) => {
      page(html);
      const clock = new FakeClock();
      rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
      const pw = document.getElementById("pw") as HTMLInputElement;
      const type = (v: string) => {
        pw.value = v;
        pw.dispatchEvent(new Event("input", { bubbles: true }));
      };
      document.getElementById("eye")?.addEventListener(pw.dataset.on ?? "click", () => (pw.type = "text"));
      use(pw, type);
      await clock.flush();
      const all = JSON.stringify(rt.history()) + JSON.stringify([...rt.ops.byId.values()].map((o) => ({ d: o.detail, m: o.meta })));
      expect(all).toContain('type input');
      rt.destroy();
      return all;
    };
    const eye = document.createElement("div");
    const press = (...on: string[]) => {
      for (const t of on) document.getElementById("eye")!.dispatchEvent(new Event(t, { bubbles: true, composed: true }));
    };
    eye.innerHTML = `<label for="pw">Passwort</label><input id="pw" type="password"><button id="eye">Anzeigen</button>`;
    // shown first, by a mouse or by the keyboard, then typed
    expect(await actions(eye.innerHTML, (_pw, type) => (press("pointerdown", "click"), type("hunter2")))).not.toContain("hunter2");
    expect(await actions(eye.innerHTML, (_pw, type) => (press("click"), type("hunter2")))).not.toContain("hunter2");
    // a kit that shows it as the mouse goes down
    expect(await actions(eye.innerHTML.replace("<input", '<input data-on="mousedown"'), (_pw, type) => (press("pointerdown", "mousedown", "click"), type("hunter2")))).not.toContain("hunter2");
    // typed, shown by the app itself, typed on
    expect(await actions(eye.innerHTML, (pw, type) => (type("hunt"), (pw.type = "text"), type("hunter2")))).not.toContain("hunter2");
    // two tokens (a passkey can fill it too)
    expect(await actions(`<input id="pw" autocomplete="current-password webauthn" aria-label="Kennwort">`, (_pw, type) => type("hunter2"))).not.toContain("hunter2");
    // a field for something else is recorded
    expect(await actions(`<input id="pw" autocomplete="section-cc-blue street-address" aria-label="Adresse"><button id="eye">OK</button>`, (_pw, type) => (press("pointerdown", "click"), type("Main St 1")))).toContain("Main St 1");
  });

  it("records submit, change and Enter", async () => {
    page(`<form aria-label="Checkout"><select id="s" aria-label="Size"><option>S</option><option>M</option></select><input id="t"><button>Pay</button></form>`);
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    const s = document.getElementById("s") as HTMLSelectElement;
    s.selectedIndex = 1;
    s.dispatchEvent(new Event("change", { bubbles: true }));
    const t = document.getElementById("t")!;
    t.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    const names = rt.history().filter((e) => e.kind === "user").map((e) => e.name);
    expect(names).toEqual(['change select "Size"', 'key input "t"', 'submit form "Checkout"']);
    await clock.flush();
  });

  it("a form with a control named id: the submit is recorded and nothing is thrown into the page", async () => {
    // A form's named controls shadow its own properties: with <input name="id">, form.id is that input and not a
    // string. An edit form's hidden id field does this (seen on a public React Router app, where the submit listener
    // threw a TypeError into the page on every save).
    page(`<form><legend>Edit note</legend><input type="hidden" name="id" value="42"><button>Save</button></form>`);
    const form = document.querySelector("form")!;
    const idInput = form.querySelector('[name="id"]')!;
    // as a browser does it, where this DOM does not
    if (typeof (form as unknown as { id: unknown }).id === "string") Object.defineProperty(form, "id", { configurable: true, get: () => idInput });
    expect(typeof (form as unknown as { id: unknown }).id).toBe("object");
    const errors: unknown[] = [];
    const onError = (e: Event) => errors.push((e as ErrorEvent).error ?? e);
    window.addEventListener("error", onError);
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    let threw: unknown = null;
    try {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    } catch (e) {
      threw = e;
    }
    window.removeEventListener("error", onError);
    expect(threw).toBeNull();
    expect(errors).toEqual([]);
    expect(rt.history().filter((e) => e.kind === "user").map((e) => e.name)).toEqual(['submit form "Edit note"']);
    // a form whose id attribute is set keeps it as its name, with or without such a control
    form.setAttribute("id", "note-editor");
    form.querySelector("legend")!.remove();
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(rt.history().filter((e) => e.kind === "user").map((e) => e.name)).toEqual(['submit form "Edit note"', 'submit form "note-editor"']);
    expect(describeElement(form)).toBe('form "note-editor"');
    await clock.flush();
  });

  it("an element the observer cannot describe is not recorded, and its event reaches the app as it was", async () => {
    page(`<button id="odd">Go</button>`);
    const b = document.getElementById("odd")!;
    // only the observer reads a button's rendered text when it names it
    Object.defineProperty(b, "innerText", {
      configurable: true,
      get() {
        throw new Error("boom");
      },
    });
    const errors: unknown[] = [];
    const onError = (e: Event) => errors.push((e as ErrorEvent).error ?? e);
    window.addEventListener("error", onError);
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    let handled = 0;
    b.addEventListener("click", () => handled++);
    let threw: unknown = null;
    try {
      (b as HTMLButtonElement).click();
    } catch (e) {
      threw = e;
    }
    window.removeEventListener("error", onError);
    expect(threw).toBeNull();
    expect(errors).toEqual([]);
    expect(handled).toBe(1);
    expect(rt.history().filter((e) => e.kind === "user")).toEqual([]);
    await clock.flush();
  });

  it("ignores events from inside [data-genclass-ignore] (devtools overlay, app debug UI)", async () => {
    page(`<div data-genclass-ignore><button id="dbg">Debug</button></div><button id="app">App</button>`);
    const host = document.createElement("genclass-devtools");
    host.setAttribute("data-genclass-ignore", "");
    document.body.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button id="inner">Clear</button>`;
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    (document.getElementById("dbg") as HTMLButtonElement).click();
    (root.getElementById("inner") as HTMLButtonElement).click();
    (document.getElementById("app") as HTMLButtonElement).click();
    const names = rt.history().filter((e) => e.kind === "user").map((e) => e.name);
    expect(names).toEqual(['click button "App"']);
    await clock.flush();
  });

  it("shadow DOM: clicks, typing and changes inside a custom element describe the real target, not the host", async () => {
    page(`<inbox-app id="app"></inbox-app>`);
    const sr = document.getElementById("app")!.attachShadow({ mode: "open" });
    sr.innerHTML = `<button id="send">Send reply</button><label>Reply <input id="msg"></label>
      <label>Status <select id="st"><option>Open</option><option>Closed</option></select></label>`;
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true, untrustedEvents: true } }) as RuntimeImpl;
    (sr.getElementById("send") as HTMLButtonElement).click();
    const msg = sr.getElementById("msg") as HTMLInputElement;
    msg.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    msg.value = "On its way";
    msg.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    const st = sr.getElementById("st") as HTMLSelectElement;
    st.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    st.selectedIndex = 1;
    st.dispatchEvent(new Event("change", { bubbles: true })); // not composed: stays inside the shadow root
    const users = rt.history().filter((e) => e.kind === "user");
    expect(users.map((e) => e.name)).toEqual(['click button "Send reply"', 'type input "Reply"', 'change select "Status"']);
    expect(users.map((e) => e.data?.value)).toEqual([undefined, '"On its way"', '"Closed"']);
    await clock.flush();
  });

  it("synthetic (isTrusted false) events are user actions only with observe.untrustedEvents (test harnesses)", async () => {
    page(`<button id="go">Go</button>`);
    const synthetic = () => {
      const ev = new MouseEvent("click", { bubbles: true });
      Object.defineProperty(ev, "isTrusted", { value: false });
      document.getElementById("go")!.dispatchEvent(ev);
    };
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    synthetic();
    expect(rt.history().filter((e) => e.kind === "user")).toHaveLength(0);
    rt.destroy();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true, untrustedEvents: true } }) as RuntimeImpl;
    synthetic();
    expect(rt.history().filter((e) => e.kind === "user").map((e) => e.name)).toEqual(['click button "Go"']);
    // never while an app operation's code is running (the app dispatched it)
    await rt.op("task", () => synthetic());
    expect(rt.history().filter((e) => e.kind === "user")).toHaveLength(1);
    await clock.flush();
  });

  it("destroy() removes the listeners", () => {
    page(`<button id="b">B</button>`);
    rt = createRuntime({ clock: new FakeClock(), global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    rt.destroy();
    (document.getElementById("b") as HTMLButtonElement).click();
    expect(rt.history().filter((e) => e.kind === "user").length).toBe(0);
  });
});

describe("context propagation ends where a new input task begins (CONTRACT §3)", () => {
  let rt: RuntimeImpl | null = null;
  afterEach(() => {
    rt?.destroy();
    rt = null;
  });
  const fire = (type: string, init: Record<string, unknown>, trusted: boolean) => {
    const ev = type.startsWith("key") ? new KeyboardEvent(type, { bubbles: true, ...init }) : type === "scroll" ? new Event(type) : new MouseEvent(type, { bubbles: true, ...init });
    Object.defineProperty(ev, "isTrusted", { value: trusted });
    document.body.dispatchEvent(ev);
  };

  it("a trusted input event the observer does not record drops the op the last task left ambient; app-dispatched ones keep it", async () => {
    page(`<input id="q">`);
    const clock = new FakeClock();
    rt = createRuntime({ clock, global: window, decider: new ScriptedDecider(), report: "silent", observe: { ...OFF, user: true } }) as RuntimeImpl;
    const ui = rt.atom("ui", 0);
    let n = 0;
    const types = ["pointerdown", "pointermove", "pointerup", "wheel", "scroll", "keydown", "keyup"];
    for (const t of types) document.body.addEventListener(t, () => ui.set(++n), { capture: false });
    const writer = () => rt!.history().filter((e) => e.kind === "state" && e.name === "ui").at(-1)!.op;
    for (const t of types) {
      // a response settled (here: runtime.op): its op stays ambient until the clock's afterTask flush, which in a
      // browser is a later task, so input tasks can come first
      await rt.op("load", () => undefined);
      fire(t, { key: "a" }, false); // dispatched by the app's continuation: same task, same chain
      expect(rt.ops.get(writer()!)?.name, t).toBe("load");
      fire(t, { key: "a" }, true); // the visitor's input: a new task, no cause
      expect(writer(), t).toBeUndefined();
      await clock.flush();
    }
    // a recorded key still makes its own user op the cause
    await rt.op("load", () => undefined);
    fire("keydown", { key: "Enter" }, true);
    expect(rt.ops.get(writer()!)?.kind).toBe("user");
    await clock.flush();
  });
});

describe("browser globals are restored by destroy()", () => {
  it("fetch, XMLHttpRequest, history, Storage, WebSocket, timers", () => {
    const w = window as unknown as Record<string, unknown>;
    const before = {
      fetch: w.fetch,
      open: (w.XMLHttpRequest as { prototype: XMLHttpRequest }).prototype.open,
      push: history.pushState,
      setItem: Storage.prototype.setItem,
      ws: w.WebSocket,
      st: w.setTimeout,
    };
    const r = createRuntime({ clock: new FakeClock(), global: window, decider: new ScriptedDecider(), report: "silent" }) as RuntimeImpl;
    expect(w.fetch).not.toBe(before.fetch);
    expect(history.pushState).not.toBe(before.push);
    expect(Storage.prototype.setItem).not.toBe(before.setItem);
    expect(w.setTimeout).not.toBe(before.st);
    if (before.ws) expect(w.WebSocket).not.toBe(before.ws);
    history.pushState({}, "", "/checkout");
    localStorage.setItem("k", "v");
    const kinds = r.history().map((e) => `${e.kind}:${e.name}`);
    expect(kinds).toContain("nav:/checkout");
    expect(kinds.some((k) => /^storage:(localStorage|storage)\.setItem$/.test(k))).toBe(true);
    r.destroy();
    expect(w.fetch).toBe(before.fetch);
    expect((w.XMLHttpRequest as { prototype: XMLHttpRequest }).prototype.open).toBe(before.open);
    expect(history.pushState).toBe(before.push);
    expect(Storage.prototype.setItem).toBe(before.setItem);
    expect(w.WebSocket).toBe(before.ws);
    expect(w.setTimeout).toBe(before.st);
  });

  it("uncaught errors and unhandled rejections become error triggers", async () => {
    const clock = new FakeClock();
    const d = new ScriptedDecider();
    const r = createRuntime({ clock, global: window, decider: d, report: "silent", observe: { ...OFF, errors: true } }) as RuntimeImpl;
    window.dispatchEvent(new ErrorEvent("error", { message: "boom", error: new TypeError("boom"), filename: "http://x/app.js", lineno: 12 }));
    await clock.flush();
    const e = d.calls.find((c) => c.trigger === "error")!;
    expect((e.state.facts as string[])[0]).toBe("Uncaught TypeError: boom (at app.js:12).");
    r.destroy();
  });
});
