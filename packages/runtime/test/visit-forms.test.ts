// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { $, done, on, press, says, type, visit } from "./visit-page.js";

afterEach(done);

/** What a browser does with a form that may not be sent: `invalid` at each field that is wrong. */
const refuse = () => {
  for (const e of Array.from(document.querySelectorAll("input"))) if (!e.checkValidity()) return;
};

describe("a form that the browser refuses to send", () => {
  const form = (field: string) => `<form><label>Name <input name="name" value="Ana"></label>${field}<button id="b">Send</button></form><p id="p"></p>`;
  it("is told when the field is hidden: nobody can see why nothing happens", async () => {
    const s = visit(form(`<div hidden><input name="employer" required></div>`));
    on("#b", "click", refuse);
    press("#b");
    await s.clock.advance(1000);
    expect(s.kinds()).toEqual(["form-refused"]);
    expect(s.found[0].message).toContain(`button "Send" did nothing: the browser refused to send the form because the field "employer" is required and empty`);
    expect(s.found[0].selector).toContain("input");
    expect(s.rt.checks()).toHaveLength(1);
  });
  it("is not told when the field is there to see, or the app says it itself", async () => {
    const s = visit(form(`<div><input name="employer" required></div>`));
    on("#b", "click", refuse);
    press("#b");
    await s.clock.advance(1000);
    done();
    const q = visit(form(`<div hidden><input name="employer" required></div>`));
    on("#b", "click", () => (refuse(), ($("#p").textContent = "Something is missing")));
    press("#b");
    await q.clock.advance(1000);
    expect([s.kinds(), q.kinds()]).toEqual([[], []]);
  });
  it("says nothing of what was typed, also where the app wrote it on the button", async () => {
    const s = visit(form(`<div hidden><input name="employer" required></div>`));
    on("input[name=name]", "input", (e) => ($("#b").textContent = `Send as ${(e.target as HTMLInputElement).value}`));
    on("#b", "click", refuse);
    type("input[name=name]", "bel Lee");
    press("#b");
    await s.clock.advance(1000);
    expect($("#b").textContent).toBe("Send as Anabel Lee");
    expect(s.kinds()).toEqual(["form-refused"]);
    expect(s.found[0].message).toContain('button "Send as …" did nothing');
    expect(says(s, "Ana", "bel", "Lee")).toEqual([]);
  });
  it("is not told where the checks are off", async () => {
    for (const visual of [false, { on: "local", checks: { "form-refused": false } }] as const) {
      const s = visit(form(`<div hidden><input name="employer" required></div>`), { visual } as never);
      on("#b", "click", refuse);
      press("#b");
      await s.clock.advance(1000);
      expect(s.kinds()).toEqual([]);
      done();
    }
  });
});
