// What an app says of itself while the visitor types ("Edited", a count of words) is not text the visitor typed.
import { describe, expect, it } from "vitest";
import { holdsTyped } from "../src/situation/content.js";
import type { OpRec } from "../src/trace/ops.js";

const by = (value: string | undefined, kind = "type"): OpRec => ({ meta: { action: { kind, target: 'input "Note"', value } } }) as unknown as OpRec;

describe("a value written while the visitor types", () => {
  it.each([
    ["Milk and eggs", "Milk and eggs"],
    ["  lamp ", "lamp"],
    ["ab 12 cd", "AB12CD"],
    ["1234.5", "1,234.50"],
    ["Bread", "<p>Bread</p>"],
    ["", ""],
    ["Zürich", "zürich"],
  ])("typed %j, kept as %j: that is what was typed", (typed, kept) => expect(holdsTyped(by(typed), kept)).toBe(true));

  it.each([
    ["Milk", "Edited"],
    ["Milk and", "2 words"],
    ["", "Edited"],
    ["e", "Edited"],
    ["Milk", ""],
  ])("typed %j, %j is said beside it: nobody typed that", (typed, said) => expect(holdsTyped(by(typed), said)).toBe(false));

  it("what is not known counts as typed, as before: a redacted field, a press, a value that is no text", () => {
    expect(holdsTyped(by("[redacted]"), "Edited")).toBe(true);
    expect(holdsTyped(by(undefined), "Edited")).toBe(true);
    expect(holdsTyped(by(undefined, "click"), "blue")).toBe(true);
    expect(holdsTyped(undefined, "x")).toBe(true);
    expect(holdsTyped(by("4"), 4)).toBe(true);
  });
});
