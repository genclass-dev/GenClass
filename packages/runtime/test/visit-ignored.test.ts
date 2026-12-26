// @vitest-environment happy-dom
// choice-ignored: the visitor picks one thing, then another of the same group, and the page shows the first one.
import { afterEach, describe, expect, it } from "vitest";
import { SENSES } from "../src/reflex/senses.js";
import { $, done, on, press, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

const json = (s: VisitPage, url: string) => s.fetch(url).then((r) => r.json());
const click = async (s: VisitPage, q: string | Element, ms = 1500) => (press(q), await s.clock.advance(ms));
const msgs = (s: VisitPage) => s.found.map((f) => f.message);

const STOCK: Record<string, string[]> = { leeds: ["Copper pipe", "Brass valve", "Steel elbow"], bristol: ["Oak board", "Pine board", "Birch ply"] };
const TRUCKS: Record<string, string[]> = { leeds: ["Truck 114 at noon"], bristol: ["Truck 207 at four"] };
const NAMES: Record<string, string> = { leeds: "Leeds", bristol: "Bristol" };
/** Tabs of two warehouses; `load` says what a tab asks for (the first time, and when it is picked). */
function sites(load: (s: VisitPage, site: string, show: (part: string, l: string[]) => void, first: boolean) => unknown, o: { more?: string; answer?: (site: string) => unknown; head?: boolean; mark?: boolean; late?: boolean } = {}): VisitPage {
  const s = visit(`<div role="tablist">${Object.keys(NAMES).map((k) => `<button role="tab" id="tab-${k}" aria-selected="${k === "leeds"}">${NAMES[k]}</button>`).join("")}</div><main><h2>Warehouse Leeds</h2><ul id="stock"></ul><ul id="trucks"></ul></main>${o.more ?? ""}`, {}, o.late);
  s.server.on("GET", "/api/stock", ({ url }) => ({ body: o.answer?.(url.searchParams.get("site")!) ?? STOCK[url.searchParams.get("site")!].map((name) => ({ name })) }));
  s.server.on("GET", "/api/trucks", ({ url }) => ({ body: TRUCKS[url.searchParams.get("site")!].map((name) => ({ name })) }));
  const show = (part: string, l: string[]) => ($(`#${part}`).innerHTML = l.map((x) => `<li>${x}</li>`).join(""));
  const pick = (site: string, first = false) => {
    if (o.mark !== false) for (const t of Array.from(document.querySelectorAll("[role=tab]"))) t.setAttribute("aria-selected", String(t.id === `tab-${site}`));
    if (o.head !== false && !first) $("h2").textContent = `Warehouse ${NAMES[site]}`;
    void load(s, site, show, first);
  };
  for (const k of Object.keys(NAMES)) on(`#tab-${k}`, "click", () => pick(k));
  pick("leeds", true);
  return s;
}
const names = (l: { name: string }[]) => l.map((x) => x.name);
const stock = (s: VisitPage, site: string, show: (p: string, l: string[]) => void) => json(s, `/api/stock?site=${site}`).then((x) => show("stock", names(x)));
const trucks = (s: VisitPage, site: string, show: (p: string, l: string[]) => void) => json(s, `/api/trucks?site=${site}`).then((x) => show("trucks", names(x)));

describe("choice-ignored: the page shows for one choice what was fetched for another", () => {
  it("is told: only half of it was asked for again", async () => {
    const s = sites((s, site, show, first) => [first && stock(s, site, show), trucks(s, site, show)]);
    await s.clock.advance(3000);
    await click(s, "#tab-bristol", 6000);
    expect(s.kinds()).toEqual(["choice-ignored"]);
    expect(s.found[0].message).toContain(`tab "Bristol" was picked, but the page still shows the answer of GET /api/stock for the one before`);
    done();
    // rows that open a page of their own, one after the other
    const t = visit(`<ul><li><button data-o="1042">Details</button></li><li><button data-o="1038">Details</button></li></ul><section><h2></h2><p></p></section>`);
    let kept = false;
    const order: Record<string, object> = { 1042: { id: 1042, who: "Ana Lopez", items: ["Desk lamp", "Bulb E27"] }, 1038: { id: 1038, who: "Bo Winther", items: ["Garden hose", "Sprinkler"] } };
    for (const id of ["1042", "1038"]) {
      t.server.on("GET", `/api/orders/${id}`, { body: order[id] }).on("GET", `/api/orders/${id}/tracking`, { body: [{ at: `Depot ${id === "1042" ? "Hamburg" : "Aarhus"}` }] });
      on(`[data-o="${id}"]`, "click", () => {
        if (!kept) void json(t, `/api/orders/${id}`).then((x) => ($("h2").textContent = `${x.who}: ${x.items.join(", ")}`));
        kept = true;
        void json(t, `/api/orders/${id}/tracking`).then((x) => ($("section p").textContent = x[0].at));
      });
    }
    await click(t, `[data-o="1042"]`, 3000);
    await click(t, `[data-o="1038"]`, 6000);
    expect(t.kinds()).toEqual(["choice-ignored"]);
  });
  // (Nothing is asked for and nothing changes but the tab: that may be a filter, see visit-quiet.test.ts.)

  it("is told: what the page showed was asked for before the checks were there", async () => {
    const s = sites((s, site, show, first) => [first && stock(s, site, show), trucks(s, site, show)], { late: true });
    await s.clock.advance(3000);
    s.rt.useSenses(SENSES);
    await s.clock.advance(1000);
    await click(s, "#tab-bristol", 6000);
    expect(s.kinds()).toEqual(["choice-ignored"]);
  });
  it("is told: the tabs stand in the same part of the page, each part has a frame of its own", async () => {
    const s = sites((s, site, show, first) => [first && stock(s, site, show), trucks(s, site, show)]);
    $("main").prepend($("[role=tablist]"));
    $("main").insertAdjacentHTML("beforeend", `<div class="grid"></div>`);
    $(".grid").append($("#stock"), $("#trucks"));
    await s.clock.advance(3000);
    await click(s, "#tab-bristol", 6000);
    expect(s.kinds()).toEqual(["choice-ignored"]);
  });
  it("is told: one name and the numbers of the old answer tell it from the others", async () => {
    const s = sites((s, site, show, first) => [first && json(s, `/api/stock?site=${site}`).then((x) => ($("#stock").innerHTML = x.map((i: { name: string; count: number }) => `<li>${i.name}: ${i.count}</li>`).join(""))), trucks(s, site, show)], { answer: () => [{ sku: 1, name: "Truck", count: 1 }, { sku: 2, name: "Brass valve", count: 214 }] });
    await s.clock.advance(3000);
    await click(s, "#tab-bristol", 6000);
    expect(s.kinds()).toEqual(["choice-ignored"]);
  });
  it("is told: the other question was asked again in between", async () => {
    const s = sites((s, site, show, first) => [first && stock(s, site, show), trucks(s, site, show)]);
    await s.clock.advance(3000);
    void trucks(s, "leeds", (part, l) => ($(`#${part}`).innerHTML = l.map((x) => `<li>${x}</li>`).join("")));
    await s.clock.advance(2000);
    await click(s, "#tab-bristol", 6000);
    expect(s.kinds()).toEqual(["choice-ignored"]);
  });

  const fine: [string, () => VisitPage, ((s: VisitPage) => unknown)?][] = [
    ["all of it is asked for again", () => sites((s, site, show) => [stock(s, site, show), trucks(s, site, show)])],
    ["one of them takes long", () => sites((s, site, show, first) => [first ? stock(s, site, show) : s.clock.setTimeout(() => void stock(s, site, show), 900), trucks(s, site, show)])],
    ["the answer covers both", () => sites((s, site, show, first) => [first && stock(s, site, show), trucks(s, site, show)], { answer: () => [{ name: "Copper pipe", site: "leeds" }, { name: "Brass valve", site: "bristol" }] })],
    ["all was loaded at once, and the tab filters it", () => sites((s, site, show, first) => (first ? stock(s, site, show) : show("stock", STOCK[site])))],
    ["the visitor's own shop is shown whichever is looked at", () => sites((s, site, show, first) => [first && json(s, `/api/stock?site=${site}`).then((x) => ($("#own").textContent = names(x).join(", "))), trucks(s, site, show)], { more: `<aside><h3>Your shop: Leeds</h3><p id="own"></p></aside>` })],
    ["numbers that stand there for something else", () => sites((s, site, show, first) => [first && json(s, `/api/stock?site=${site}`), trucks(s, site, (part, l) => show(part, [...l, "214 kg on board", "1900 kg at most"]))], { answer: () => [{ sku: 1, count: 214 }, { sku: 2, count: 1900 }] })],
    ["what belongs to the visitor's own account, asked for as the first entry was", () => sites((s, site, show, first) => [first && json(s, `/api/stock?site=${site}`).then((x) => ($("#own").textContent = names(x).join(", "))), trucks(s, site, show)], { more: `<header><p id="own"></p></header>` })],
    ["the old panel is hidden, the new one has nothing of the kind", () => sites((s, site, show, first) => [first ? stock(s, site, show) : ($("#stock").hidden = true), trucks(s, site, show)])],
    ["it is emptied: there is nothing for the new one", () => sites((s, site, show, first) => [first ? stock(s, site, show) : show("stock", []), trucks(s, site, show)])],
    ["it was asked for before (a preview when the pointer comes near)", () => sites((s, site, show, first) => (first ? [stock(s, site, show), stock(s, "bristol", () => undefined)] : trucks(s, site, show)))],
    ["both warehouses are open side by side", () => sites((s, site, show, first) => (first ? [stock(s, site, show), trucks(s, site, show)] : json(s, `/api/trucks?site=${site}`).then((x) => $("#trucks").insertAdjacentHTML("beforeend", names(x).map((n) => `<li>${n}</li>`).join("")))))],
    ["the tab is taken back at once", () => sites((s, site, show, first) => [first && stock(s, site, show), trucks(s, site, show)]), async (s) => { await click(s, "#tab-bristol", 400); await click(s, "#tab-leeds", 6000); }],
    ["a tab that shows something else: a panel that was there", () => sites((s, site, show, first) => (first ? stock(s, site, show) : (($("main").hidden = true), ($("aside").hidden = false))), { more: `<aside hidden><h3>About us</h3></aside>`, head: false })],
    ["the tab only goes to a part of the page that is there", () => sites((s, site, show, first) => first && [stock(s, "leeds", show), s.fetch("/api/notes/bristol")], { head: false })],
    ["the network is slow", () => sites((s, site, show) => (s.server.on("GET", "/api/stock", ({ url }) => ({ latency: url.searchParams.get("site") === "bristol" ? 5000 : 50, body: STOCK[url.searchParams.get("site")!].map((name) => ({ name })) })), stock(s, site, show)))],
  ];
  it.each(fine)("is quiet: %s", async (_, make, act) => {
    const s = make();
    await s.clock.advance(3000);
    await (act ?? ((s) => click(s, "#tab-bristol", 9000)))(s);
    expect(msgs(s)).toEqual([]);
  });
  it("is quiet: the radio buttons and the filters of a form", async () => {
    const s = visit(`<form><label><input type="radio" name="size" value="leeds"> Leeds</label><label><input type="radio" name="size" value="bristol"> Bristol</label></form><p></p>`);
    s.server.on("GET", "/api/stock", { body: STOCK.leeds.map((name) => ({ name })) });
    void json(s, "/api/stock?site=leeds").then((x) => ($("p").textContent = names(x).join()));
    await s.clock.advance(1000);
    await click(s, "[value=bristol]", 6000);
    expect(msgs(s)).toEqual([]);
  });
});
