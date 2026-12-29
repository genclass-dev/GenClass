// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { $, done, on, press, says, type, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

const val = (q: string) => $<HTMLInputElement>(q).value;
interface Page {
  html: string;
  /** What the visitor types, by field, before they press `#go`. */
  fill: Record<string, string>;
  /** What the app sends then. */
  body: (s: VisitPage) => unknown;
  /** What else goes on: before the typing, and after the press. */
  first?: (s: VisitPage) => unknown;
  then?: (s: VisitPage) => unknown;
}
const post = (s: VisitPage, body: unknown, url = "/api/save") => s.fetch(url, { method: "POST", body: body instanceof URLSearchParams ? body : JSON.stringify(body) });
async function run(p: Page): Promise<VisitPage> {
  const s = visit(`${p.html}<button id="go">Send</button><p id="out"></p>`);
  s.server.on("POST", "/api/save", { body: { ok: true } }).on("PUT", "/api/save", { body: { ok: true } });
  on("#go", "click", () => void (async () => post(s, await p.body(s)))());
  await p.first?.(s);
  for (const [q, text] of Object.entries(p.fill)) {
    // (a date is picked as a whole)
    if ($<HTMLInputElement>(q).type === "date") ($(q).focus(), ($<HTMLInputElement>(q).value = text), $(q).dispatchEvent(new Event("input", { bubbles: true })));
    else type(q, text);
    await s.clock.advance(300);
  }
  await s.clock.advance(2000);
  press("#go");
  await p.then?.(s);
  await s.clock.advance(8000);
  return s;
}
const bug = async (p: Page, what: string, ...typed: string[]) => {
  const s = await run(p);
  expect(s.kinds()).toEqual(["value-changed"]);
  expect(s.found[0].message).toContain(what);
  expect(says(s, ...typed, ...Object.values(p.fill))).toEqual([]);
  done();
};
const input = (name: string, label: string, more = "") => `<label>${label} <input name="${name}" id="${name}" ${more}></label>`;

describe("value-changed: what was sent is not what stood in the field", () => {
  it("digits after a decimal comma or point are gone", async () => {
    const money = input("amount", "Betrag", `inputmode="decimal" placeholder="0,00"`);
    await bug({ html: money, fill: { "#amount": "640,50" }, body: () => ({ amount: parseFloat(val("#amount")) }) }, `button "Send" sent POST /api/save with "amount" cut at the comma or point: not what stood in input "Betrag"`, "640");
    // in cents, in a list, under another name
    await bug({ html: money, fill: { "#amount": "1280,75" }, body: () => ({ lines: [{ cent: parseInt(val("#amount")) * 100 }] }) }, `"lines.0.cent"`, "1280");
    // a form, with a point
    await bug({ html: input("price", "Price"), fill: { "#price": "12.75" }, body: () => new URLSearchParams({ price: String(parseInt(val("#price"))) }) }, `"price"`);
    // the field is emptied before it is sent (rows are added to a list first)
    const s = visit(`${money}<button id="add">Add</button><button id="go">Send</button>`);
    s.server.on("POST", "/api/save", { body: {} });
    const rows: number[] = [];
    on("#add", "click", () => (rows.push(parseInt(val("#amount")) * 100), ($<HTMLInputElement>("#amount").value = "")));
    on("#go", "click", () => void post(s, { rows }));
    for (const x of ["128,50", "36,10"]) (type("#amount", x), press("#add"), await s.clock.advance(500));
    press("#go");
    await s.clock.advance(6000);
    expect(s.found.map((f) => f.kind)).toContain("value-changed");
    expect(says(s, "128", "36,", "3600")).toEqual([]);
  });
  it("a comma or point that groups the digits cut the number", async () => {
    await bug({ html: input("budget", "Budget"), fill: { "#budget": "1,200" }, body: () => ({ budget: parseInt(val("#budget")) }) }, `"budget" cut at the comma or point`);
    await bug({ html: input("budget", "Budget"), fill: { "#budget": "1.250.000" }, body: () => ({ budget: Number.parseInt(val("#budget"), 10) }) }, `"budget" cut at the comma or point`);
    await bug({ html: input("menge", "Menge"), fill: { "#menge": "12.500,25" }, body: () => ({ menge: parseInt(val("#menge")) }) }, `"menge"`);
    await bug({ html: input("summe", "Summe"), fill: { "#summe": "1.240,50" }, body: () => ({ summe: parseFloat(val("#summe")) }) }, `"summe" cut at the comma or point`);
  });
  it("a post code lost its zero", async () => {
    await bug({ html: input("zip", "ZIP code"), fill: { "#zip": "01234" }, body: () => ({ address: { zip: +val("#zip") } }) }, `"address.zip" without its first zero`, "1234");
    await bug({ html: input("f1", "Postleitzahl"), fill: { "#f1": "04109" }, body: () => ({ plz: parseInt(val("#f1")) }) }, `"plz"`, "4109");
    await bug({ html: input("cep", "CEP"), fill: { "#cep": "01310100" }, body: () => new URLSearchParams({ to: String(Number(val("#cep"))) }) }, `"to"`, "1310100");
  });
  it("the text is cut: what the page keeps is one letter behind", async () => {
    let kept = "";
    const behind = () => (kept = "", on("#name", "input", () => { kept = val("#name").slice(0, -1); }));
    await bug({ html: input("name", "Name"), fill: { "#name": "Marlene Otto" }, first: behind, body: () => ({ name: kept }) }, `"name" without its last letters`, "Marlene");
    await bug({ html: `<textarea id="name" aria-label="Message"></textarea>`, fill: { "#name": "See you at noon" }, first: behind, body: () => ({ text: kept }) }, `"text"`, "See you");
    // a pause that was not waited for
    const s = visit(`${input("title", "Title")}<button id="go">Send</button>`);
    s.server.on("POST", "/api/save", { body: {} });
    let t: unknown;
    on("#title", "input", () => (s.clock.clearTimeout(t), (t = s.clock.setTimeout(() => (kept = val("#title")), 300))));
    on("#go", "click", () => void post(s, { title: kept }));
    type("#title", "Summer");
    await s.clock.advance(400);
    type("#title", " party");
    await s.clock.advance(100);
    press("#go");
    await s.clock.advance(6000);
    // (a pause in the typing at the end of a word: what is missing begins with a space, and may be a word of its own)
    expect(s.kinds()).toEqual([]);
    type("#title", "s");
    await s.clock.advance(400);
    type("#title", "tent");
    await s.clock.advance(100);
    press("#go");
    await s.clock.advance(6000);
    expect(s.kinds()).toEqual(["value-changed"]);
  });
  it("a date moved by a day", async () => {
    await bug({ html: input("due", "Due date", `type="date"`), fill: { "#due": "2026-03-05" }, body: () => ({ due: new Date(Date.parse(val("#due")) - 864e5).toISOString().slice(0, 10) }) }, `"due" as the day before`, "2026-03-04");
    await bug({ html: input("d", "Day", `type="date"`), fill: { "#d": "2026-07-18" }, body: () => ({ booking: { day: "2026-07-17" } }) }, `"booking.day"`);
    await bug({ html: input("geburtstag", "Geburtstag"), fill: { "#geburtstag": "1990-05-20" }, body: () => new URLSearchParams({ geburtstag: "1990-05-19" }) }, `"geburtstag"`);
  });

  const money = input("amount", "Amount", `inputmode="decimal" placeholder="0.00"`);
  const fine: [string, Page][] = [
    ["cents as whole numbers", { html: money, fill: { "#amount": "640,50" }, body: () => ({ amount: 64050 }) }],
    ["the same number in another format", { html: money, fill: { "#amount": "1.234,50" }, body: () => ({ amount: "1234.50" }) }],
    ["units and nanos, each by itself", { html: money, fill: { "#amount": "12.75" }, body: () => ({ amount: { units: 12, nanos: 750000000 } }) }],
    ["hours and minutes", { html: input("hours", "Hours", `step="0.25"`), fill: { "#hours": "1.75" }, body: () => ({ hours: 1, minutes: 45 }) }],
    ["1.2 written with three decimals", { html: input("weight", "Weight"), fill: { "#weight": "1.200" }, body: () => ({ weight: 1.2 }) }],
    ["a grouped number that is read as it should be", { html: input("budget", "Budget"), fill: { "#budget": "1,200" }, body: () => ({ budget: 1200 }) }],
    ["a whole number of pieces, in a field that does not ask for decimals", { html: input("qty", "Quantity"), fill: { "#qty": "2.5" }, body: () => ({ qty: 2 }) }],
    ["another field holds the number", { html: money + input("nights", "Nights"), fill: { "#amount": "3.50", "#nights": "3" }, body: () => ({ total: { amountOfNights: 3 }, x: 1 }) }],
    ["the number is an id of something else", { html: money, fill: { "#amount": "12.50" }, body: () => ({ product: 12, note: "" }) }],
    ["a phone number without its zero after the code of the country", { html: input("phone", "Phone"), fill: { "#phone": "01712345678" }, body: () => ({ phone: "+491712345678", country: "DE" }) }],
    ["a phone number whose country the server knows", { html: input("phone", "Phone"), fill: { "#phone": "0171234567" }, body: () => ({ phone: 171234567 }) }],
    ["a quantity with a zero before it", { html: input("qty", "Quantity"), fill: { "#qty": "0150" }, body: () => ({ qty: 150 }) }],
    ["trimmed, in small letters", { html: input("email", "E-mail"), fill: { "#email": " Ana@Post.example " }, body: () => ({ email: "ana@post.example" }) }],
    ["a limit on the length", { html: input("bio", "About you"), fill: { "#bio": "I like long walks and short code" }, body: () => ({ bio: val("#bio").slice(0, 20) }) }],
    ["first and last name of one field", { html: input("name", "Name"), fill: { "#name": "Ana Lopez" }, body: () => ({ name: { first: "Ana", last: "Lopez" } }) }],
    ["the initial of a name", { html: input("name", "Name"), fill: { "#name": "Bo" }, body: () => ({ nameInitial: "B" }) }],
    ["a date as a moment in time", { html: input("due", "Due date", `type="date"`), fill: { "#due": "2026-03-05" }, body: () => ({ due: "2026-03-04T23:00:00.000Z" }) }],
    ["the last night of a stay", { html: input("checkout", "Check-out", `type="date"`), fill: { "#checkout": "2026-03-06" }, body: () => ({ lastNight: "2026-03-05" }) }],
    ["the app put it right in the field, and the visitor sent it again", { html: input("amount", "Amount"), fill: { "#amount": "12.75" }, body: () => ({ amount: +val("#amount") }), first: () => void on("#go", "click", () => (($("#amount") as HTMLInputElement).value = "12"), { capture: true }) }],
    ["the last day of a stay", { html: input("checkout", "Check-out", `type="date"`), fill: { "#checkout": "2026-03-06" }, body: () => ({ lastDay: "2026-03-05" }) }],
    ["the word that suggestions were asked for", { html: input("query", "Query"), fill: { "#query": "Marin" }, first: (s) => void s.fetch("/api/suggest?q=Mari"), body: () => ({ query: "Mari", picked: 7 }) }],
    ["the week of a day", { html: input("day", "Day", `type="date"`), fill: { "#day": "2026-03-03" }, body: () => ({ day: "2026-03-02" }) }],
    ["the whole text follows a moment later", { html: input("title", "Title"), fill: { "#title": "Harvest" }, body: () => ({ title: "Harves" }), then: async (s) => { await s.clock.advance(700); void s.fetch("/api/save", { method: "PUT", body: JSON.stringify({ title: "Harvest" }) }); } }],
    ["what the field held before is sent as well as what it holds", { html: input("name", "Name"), fill: { "#name": "Annika" }, body: () => ({ from: "Annik", to: "Annika" }) }],
    ["a secret is not looked at", { html: input("password", "Password", `type="password"`), fill: { "#password": "hunter22" }, body: () => ({ password: "hunter2" }) }],
  ];
  it.each(fine)("is quiet: %s", async (_, p) => {
    expect((await run(p)).found.map((f) => f.message)).toEqual([]);
  });
  it("is quiet: a letter was taken back before it was sent, and an autosave that is behind", async () => {
    const s = visit(`${input("name", "Name")}<button id="go">Send</button><button id="x">Preview</button>`);
    s.server.on("POST", "/api/save", { body: {} }).on("PUT", "/api/save", { latency: 300, body: {} });
    on("#go", "click", () => void post(s, { name: val("#name") }));
    // saves by itself: half a second after a letter, what stood there then
    on("#name", "input", () => { const name = val("#name"); s.clock.setTimeout(() => void s.fetch("/api/save", { method: "PUT", body: JSON.stringify({ name }) }), 500); });
    type("#name", "Marlenes");
    press("#x");
    await s.clock.advance(1000);
    $<HTMLInputElement>("#name").value = "Marlen";
    type("#name", "e");
    press("#go");
    await s.clock.advance(8000);
    expect(s.found.map((f) => f.message)).toEqual([]);
  });
});
