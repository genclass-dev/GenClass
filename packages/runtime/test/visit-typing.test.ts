// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { $, done, keys, on, press, says, type, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

const field = (q = "input") => $<HTMLInputElement>(q);

describe("focus-lost: the field is made anew while they type", () => {
  const html = `<form id="f"><label>Name <input name="name"></label><label>Note <textarea name="note"></textarea></label></form><p id="p"></p>`;
  /** Draws the field again with each letter, as a component does that is defined inside another one. */
  const redraw = (q: string, after?: (now: HTMLInputElement) => void) => {
    const draw = () => {
      const old = field(q);
      const now = old.cloneNode() as HTMLInputElement;
      now.value = old.value;
      old.replaceWith(now);
      now.addEventListener("input", draw);
      after?.(now);
    };
    field(q).addEventListener("input", draw);
  };
  const write = async (s: VisitPage, q: string, text: string) => {
    field(q).focus();
    await keys(text, () => s.clock.advance(120));
    await s.clock.advance(1000);
  };
  it("is told when the next letter goes nowhere: an input, a textarea, a whole form", async () => {
    const a = visit(html);
    redraw("input");
    await write(a, "input", "Bea");
    expect(a.kinds()).toEqual(["focus-lost"]);
    expect(a.found[0].message).toContain(`A letter typed in input "Name" replaced the field: the focus and the next letters are lost`);
    done();
    const b = visit(html);
    redraw("textarea");
    await write(b, "textarea", "Bea");
    expect(b.kinds()).toEqual(["focus-lost"]);
    done();
    const c = visit(html);
    on(document, "input", () => { const v = field().value; $("#f").innerHTML = $("#f").innerHTML; field().value = v; });
    await write(c, "input", "Bea");
    expect(c.kinds()).toEqual(["focus-lost"]);
    expect(says(c, "Bea")).toEqual([]);
  });

  const fine: [string, () => void, string?][] = [
    ["the app gives the focus back", () => redraw("input", (now) => now.focus())],
    ["it gives it back a moment later", () => redraw("input", (now) => queueMicrotask(() => now.focus()))],
    ["the field is gone for good (a tag was made of it)", () => on("input", "input", () => field().remove())],
    ["another field takes its place", () => on("input", "input", () => { field().outerHTML = `<input name="code" value="">`; })],
    ["the next step has a field that holds something else", () => on("input", "input", () => { field().outerHTML = `<input name="name" value="Bea Holt">`; })],
    ["it is locked while it is saved", () => on("input", "input", () => { field().outerHTML = `<input name="name" value="${field().value}" disabled>`; })],
    ["the focus goes to the next field (a one-time code)", () => on("input", "input", () => { field().replaceWith(field().cloneNode()); field("textarea").focus(); })],
    ["the field stays, and is only left", () => on("input", "input", () => field().blur())],
  ];
  it.each(fine)("is quiet: %s", async (_, wire) => {
    const s = visit(html);
    wire();
    await write(s, "input", "Bea");
    expect(s.found.map((f) => f.message)).toEqual([]);
  });
  it("is quiet: shortcuts, and a press in between", async () => {
    const s = visit(html);
    redraw("input");
    field().focus();
    await keys("B", () => s.clock.advance(100));
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true }));
    press("#p");
    await keys("j", () => s.clock.advance(100));
    await s.clock.advance(500);
    expect(s.kinds()).toEqual([]);
  });
});

describe("typing-undone: an answer writes an older text over what was typed since", () => {
  const html = `<label>Note <textarea id="n"></textarea></label><button id="b">Revert</button>`;
  /** Saves by itself, some time after a letter; what the app does with the answer. */
  const autosave = (s: VisitPage, answer: (saved: string) => void, wait = 200) => {
    let t: unknown;
    s.server.on("PUT", "/api/note", ({ body }) => ({ latency: 400, body: JSON.parse(body!) }));
    on("#n", "input", () => {
      s.clock.clearTimeout(t);
      t = s.clock.setTimeout(() => void s.fetch("/api/note", { method: "PUT", body: JSON.stringify({ text: field("#n").value }) }).then((r) => r.json()).then((x) => answer(x.text)), wait);
    });
  };
  const write = async (s: VisitPage, text: string, ms = 90) => {
    field("#n").focus();
    await keys(text, () => s.clock.advance(ms));
  };
  it("is told: the answer of an autosave, of a poll, and of a message that was sent", async () => {
    const a = visit(html);
    autosave(a, (x) => (field("#n").value = x));
    await write(a, "Milk and");
    await a.clock.advance(250);
    await write(a, " bread");
    await a.clock.advance(2000);
    expect(a.kinds()).toEqual(["typing-undone"]);
    expect(a.found[0].message).toContain(`The answer of PUT /api/note put an older text back into textarea "Note" while the visitor was typing`);
    expect(says(a, "Milk", "bread")).toEqual([]);
    done();
    const b = visit(html.replace("></textarea>", ">Buy oats</textarea>"));
    b.server.on("GET", "/api/note", { latency: 100, body: { text: "Buy oats" } });
    b.clock.setTimeout(() => void b.fetch("/api/note").then((r) => r.json()).then((x) => (field("#n").value = x.text)), 800);
    await write(b, " and some milk", 70);
    await b.clock.advance(1000);
    expect(b.kinds()).toEqual(["typing-undone"]);
    done();
    const c = visit(html.replace("Revert", "Send"));
    c.server.on("POST", "/api/chat", { latency: 600, body: { ok: true } });
    on("#b", "click", () => void c.fetch("/api/chat", { method: "POST", body: JSON.stringify({ text: field("#n").value }) }).then(() => (field("#n").value = "")));
    await write(c, "Hello");
    press("#b");
    await write(c, " again", 60);
    await c.clock.advance(1500);
    expect(c.kinds()).toEqual(["typing-undone"]);
    expect(c.found[0].message).toContain(`emptied textarea "Note"`);
  });

  const fine: [string, (s: VisitPage) => unknown][] = [
    ["an autosave that leaves the field alone", async (s) => (autosave(s, () => undefined), await write(s, "Milk and bread", 260))],
    ["the answer is written back, but nobody typed since", async (s) => (autosave(s, (x) => (field("#n").value = x)), await write(s, "Milk and bread"))],
    ["the server's own form of it (trimmed, a capital letter)", async (s) => (autosave(s, (x) => (field("#n").value = x.trim().replace(/^./, (c) => c.toUpperCase()))), await write(s, "milk "), await s.clock.advance(1000))],
    ["the visitor reverts", async (s) => {
      autosave(s, () => undefined);
      on("#b", "click", () => (field("#n").value = "Milk"));
      await write(s, "Milk");
      await s.clock.advance(1000);
      await write(s, " and bread");
      press("#b");
      await s.clock.advance(1500);
    }],
    ["Escape puts the old text back", async (s) => {
      on("#n", "keydown", (e) => (e as KeyboardEvent).key === "Escape" && (field("#n").value = ""));
      autosave(s, () => undefined);
      await write(s, "Milk");
      field("#n").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await s.clock.advance(1500);
    }],
    ["it is emptied as it is sent, and the answer comes later", async (s) => {
      s.server.on("POST", "/api/chat", { latency: 500, body: {} });
      on("#n", "keydown", (e) => (e as KeyboardEvent).key === "Enter" && (void s.fetch("/api/chat", { method: "POST", body: JSON.stringify({ text: field("#n").value }) }), (field("#n").value = "")));
      await write(s, "Hello");
      field("#n").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await write(s, "And now");
      await s.clock.advance(1500);
    }],
    ["a mask takes letters out at once", async (s) => {
      on("#n", "input", () => (field("#n").value = field("#n").value.replace(/[^\d]/g, "")));
      autosave(s, () => undefined);
      await write(s, "12ab34cd");
      await s.clock.advance(1500);
    }],
    ["a suggestion is taken", async (s) => {
      s.server.on("GET", "/api/words", { body: ["Milk and honey"] });
      on("#n", "input", () => void s.fetch("/api/words"));
      on("#b", "click", () => (field("#n").value = "Milk and honey"));
      await write(s, "Mil");
      press("#b");
      await s.clock.advance(1500);
    }],
    ["somebody else's change arrives in another field", async (s) => {
      s.server.on("GET", "/api/other", { latency: 300, body: { text: "Oats" } });
      void s.fetch("/api/other").then((r) => r.json()).then((x) => ($("#b").textContent = x.text));
      await write(s, "Milk and bread");
    }],
    ["the old state is shown for a moment only", async (s) => {
      autosave(s, (x) => {
        const now = field("#n").value;
        field("#n").value = x;
        s.clock.setTimeout(() => (field("#n").value = now), 100);
      });
      await write(s, "Milk and");
      await s.clock.advance(250);
      await write(s, " bread");
      await s.clock.advance(1500);
    }],
  ];
  it.each(fine)("is quiet: %s", async (_, act) => {
    const s = visit(html);
    await act(s);
    await s.clock.advance(3000);
    expect(s.found.map((f) => f.message)).toEqual([]);
  });
});
