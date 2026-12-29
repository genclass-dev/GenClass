// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { $, done, on, says, type, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

const all = (q: string) => Array.from(document.querySelectorAll<HTMLInputElement>(q));
/** Types over what the field holds, letter by letter. */
const over = async (s: VisitPage, el: HTMLInputElement, text: string) => {
  el.focus();
  el.value = "";
  for (const c of text) {
    type(el, c);
    await s.clock.advance(80);
  }
};
type Row = Record<string, string>;
/** A list of rows, each field bound to its row's object; drawn as `row` says. */
function rows(s: VisitPage, list: Row[], row: (r: Row, i: number) => string, more = ""): { add(r: Row): void } {
  document.body.innerHTML = `<form><div id="rows"></div>${more}<button type="button" id="add">Add</button></form>`;
  const box = $("#rows");
  const draw = () => {
    while (box.children.length < list.length) {
      const i = box.children.length;
      box.insertAdjacentHTML("beforeend", row(list[i], i));
      const own = Array.from(box.children[i].querySelectorAll<HTMLInputElement>("input,textarea"));
      for (const f of own) f.addEventListener("input", () => ((list[i][f.dataset.k!] = f.value), draw()));
    }
    for (const [i, el] of Array.from(box.children).entries()) for (const f of Array.from(el.querySelectorAll<HTMLInputElement>("input,textarea"))) if (f.value !== list[i][f.dataset.k!]) f.value = list[i][f.dataset.k!] ?? "";
  };
  draw();
  return { add: (r) => (list.push(r), draw()) };
}
const guest = (r: Row, i: number) => `<fieldset><legend>Guest ${i + 1}</legend><input data-k="name" name="name" aria-label="Name"><input data-k="diet" name="diet" aria-label="Diet"></fieldset>`;

describe("fields-linked: two rows share one object", () => {
  it("is told: the new row is the same object, in a form and in a table", async () => {
    const blank = { name: "", diet: "" };
    const a = visit("");
    const x = rows(a, [blank], guest);
    await over(a, all("input")[0], "Bea Holt");
    x.add(blank);
    await over(a, all("input")[2], "Ana");
    expect(a.kinds()).toEqual(["fields-linked"]);
    expect(a.found[0].message).toContain(`Typing in input "Name" also changed that field of another row: the rows share one object`);
    expect(says(a, "Bea", "Ana")).toEqual([]);
    done();
    const b = visit("");
    const line = { item: "", qty: "1" };
    const y = rows(b, [{ item: "", qty: "1" }, line], (r, i) => `<div role="row"><input data-k="item" name="lines[${i}].item"><input data-k="qty" name="lines[${i}].qty"></div>`);
    await over(b, all("input")[2], "Nails");
    y.add(line);
    await over(b, all("input")[4], "Screws");
    expect(b.kinds()).toEqual(["fields-linked"]);
    // (A list with one field in each row is not told: the head of every page and a name in every clause look the same.)
  });

  const own = () => ({ name: "", diet: "" });
  const fine: [string, (s: VisitPage) => unknown][] = [
    ["each row has an object of its own", async (s) => {
      const x = rows(s, [own()], guest);
      await over(s, all("input")[0], "Bea Holt");
      x.add(own());
      await over(s, all("input")[2], "Ana Lopez");
    }],
    ["the same is typed in both rows", async (s) => {
      const x = rows(s, [own()], guest);
      await over(s, all("input")[0], "Holt");
      x.add(own());
      await over(s, all("input")[2], "Holt");
    }],
    ["a copy of a row", async (s) => {
      const x = rows(s, [own()], guest);
      await over(s, all("input")[0], "Bea");
      x.add({ name: "Bea", diet: "" });
      await over(s, all("input")[2], "Beatrix");
    }],
    ["one name that stands twice in a contract", async (s) => {
      const party = own();
      rows(s, [party, party], guest);
      await over(s, all("input")[0], "Bea");
      await over(s, all("input")[2], "Beatrix");
    }],
    ["'the same for all' is on", async (s) => {
      const blank = own();
      const x = rows(s, [blank], guest, `<label><input type="checkbox" checked> Same for all</label>`);
      await over(s, all("input")[0], "Bea");
      x.add(blank);
      await over(s, all("input")[2], "Beatrix");
    }],
    ["linked margins", async (s) => {
      const m = { v: "" };
      rows(s, [m, m, m, m], (r, i) => `<label>${["Top", "Right", "Bottom", "Left"][i]} <input data-k="v" type="number"></label>`);
      await over(s, all("input")[0], "12");
      await over(s, all("input")[1], "1600");
    }],
    ["a title fills in the address of the page", async (s) => {
      document.body.innerHTML = `<input name="title"><input name="slug">`;
      on("[name=title]", "input", () => ($<HTMLInputElement>("[name=slug]").value = $<HTMLInputElement>("[name=title]").value.toLowerCase()));
      await over(s, all("input")[1], "old");
      await over(s, all("input")[0], "summer party");
    }],
    ["two views of one value (a list and its details)", async (s) => {
      const one = own();
      rows(s, [one, own()], guest);
      document.body.insertAdjacentHTML("beforeend", `<aside><input id="d" name="name" aria-label="Name"></aside>`);
      on("#d", "input", () => (all("input")[0].value = one.name = $<HTMLInputElement>("#d").value));
      on("form", "input", () => ($<HTMLInputElement>("#d").value = one.name));
      await over(s, all("input")[0], "Bea");
      await over(s, $<HTMLInputElement>("#d"), "Beatrix");
    }],
    ["a total that follows", async (s) => {
      document.body.innerHTML = `<input name="price"><input name="total" readonly>`;
      on("[name=price]", "input", () => (all("input")[1].value = all("input")[0].value));
      await over(s, all("input")[0], "12000");
    }],
    ["passwords", async (s) => {
      const p = { password: "" };
      const x = rows(s, [p], () => `<p><input data-k="password" type="password" name="password"></p>`);
      await over(s, all("input")[0], "secret");
      x.add(p);
      await over(s, all("input")[1], "another");
    }],
  ];
  it.each(fine)("is quiet: %s", async (_, act) => {
    const s = visit("");
    await act(s);
    await s.clock.advance(3000);
    expect(s.found.map((f) => f.message)).toEqual([]);
  });
});
