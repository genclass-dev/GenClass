// @vitest-environment happy-dom
// Which second presses are "one more" (late.ts, writes.ts): their writes are no repeat of the one before, so that no
// finding says so.
import { afterEach, describe, expect, it } from "vitest";
import { $, at, done, on, page } from "./reflex-press-page.js";

afterEach(done);

/** Two presses 100 ms apart, faster than any answer: whether the second write is a repeat of the first. */
async function repeats(html: string, o: { path?: string; body?: object; form?: boolean } = {}): Promise<boolean> {
  const { path = "/api/basket", body = { id: 7 }, form } = o;
  const s = page(html);
  s.d.press = false; // (each press is heard)
  s.server.on("POST", path, { body: { ok: true }, latency: 400 });
  const send = () => void s.fetch(path, { method: "POST", body: JSON.stringify(body) });
  if (form) on("form", "submit", (e) => (e.preventDefault(), send()));
  else on("#b", "click", send);
  await s.clock.advance(100);
  at("#b");
  await s.clock.advance(100);
  at("#b");
  await s.clock.advance(2000);
  expect(s.server.hits.get(`POST ${path}`)).toBe(2); // (both are sent)
  expect(s.d.repeats).toHaveLength(1); // (nothing is asked about the first one)
  done();
  return s.d.repeats[0];
}

describe("a button that says +", () => {
  it("each press counts", async () => expect(await repeats(`<p>Tea <b>1</b> <button id="b">+</button></p>`)).toBe(false));
  it("also with a name for screen readers", async () => expect(await repeats(`<p>Tea <b>1</b> <button id="b" aria-label="Increase quantity">+</button></p>`)).toBe(false));
  it("also when it sends a form", async () => expect(await repeats(`<form><b>1</b> <button id="b">+</button></form>`, { form: true })).toBe(false));
});

describe("a double click that says nothing of one more", () => {
  it("one entry too many", async () => expect(await repeats(`<button id="b">Save</button>`, { path: "/api/todos", body: { text: "Milk" } })).toBe(true));
  it("one too many, where the address ends in /add", async () => expect(await repeats(`<button id="b">Save</button>`, { path: "/api/todos/add", body: { text: "Milk" } })).toBe(true));
  it("also with what it stands in, and with words that only end like an id", async () => {
    for (const body of [{ text: "Milk", listId: 3 }, { text: "Milk", list_id: 3 }, { text: "Milk", paid: false, valid: true }]) expect([body, await repeats(`<button id="b">Save</button>`, { path: "/api/todos/add", body })]).toEqual([body, true]);
  });
  it("but one more of what is there already: an id, a number of pieces", async () => {
    for (const [path, body] of [["/api/cart/add", { id: 7 }], ["/api/cart/add", { id: 7, name: "Tea" }], ["/api/cart/add", { product: "tea" }], ["/api/cart/add", { productId: 7, name: "Tea" }], ["/api/cart/add", { listId: 7 }], ["/api/cart", { add: 1 }], ["/api/cart", { id: 7, delta: "1" }], ["/api/lamps/4/toggle", {}]] as const)
      expect([path, body, await repeats(`<button id="b">Save</button>`, { path, body })]).toEqual([path, body, false]);
  });
  it("one too many, where a field is called `by` and holds a name", async () => expect(await repeats(`<button id="b">Save</button>`, { path: "/api/notes", body: { text: "Milk", by: "Ana" } })).toBe(true));
});
