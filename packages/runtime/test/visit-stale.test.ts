// @vitest-environment happy-dom
// old-choice-sent: the visitor picks one thing, then another of the same group, and the first one is sent.
import { afterEach, describe, expect, it } from "vitest";
import { $, done, on, press, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

const json = (s: VisitPage, url: string) => s.fetch(url).then((r) => r.json());
const post = (s: VisitPage, url: string, body: unknown = {}) => s.fetch(url, { method: "POST", body: JSON.stringify(body) }).catch(() => undefined);
const click = async (s: VisitPage, q: string | Element, ms = 1500) => (press(q), await s.clock.advance(ms));
const msgs = (s: VisitPage) => s.found.map((f) => f.message);

const ORDERS: Record<string, { id: number; who: string; items: string[] }> = {
  1042: { id: 1042, who: "Ana Lopez", items: ["Desk lamp", "Bulb E27"] },
  1038: { id: 1038, who: "Bo Winther", items: ["Garden hose", "Sprinkler"] },
};
/** A list of orders beside the one that is open. `act`: what the buttons of the open one send. */
function orders(act: (s: VisitPage, open: string, first: string) => unknown, more = "", o: { rows?: string } = {}): VisitPage {
  const s = visit(`<ul>${Object.keys(ORDERS).map((id) => `<li><button data-id="${id}">Order ${id}</button>${o.rows?.replace("ID", id) ?? ""}</li>`).join("")}</ul><section><h2></h2><p></p><button id="act">Return this order</button>${more}</section>`);
  let first = "";
  let open = "";
  for (const id of Object.keys(ORDERS)) {
    s.server.on("GET", `/api/orders/${id}`, { body: ORDERS[id] }).on("POST", `/api/orders/${id}/return`, { body: {} });
    on(`[data-id="${id}"]`, "click", () => {
      first ||= id;
      open = id;
      void json(s, `/api/orders/${id}`).then((x) => (($("h2").textContent = `Order ${x.id}, ${x.who}`), ($("section p").textContent = x.items.join(", "))));
    });
  }
  s.server.on("POST", "/api/returns", { body: {} });
  on("#act", "click", () => void act(s, open, first));
  return s;
}
const both = async (s: VisitPage) => {
  await click(s, `[data-id="1042"]`);
  await click(s, `[data-id="1038"]`);
};

describe("old-choice-sent: what is sent belongs to the entry that was picked before", () => {
  it("is told: the first order is returned, by a field, by the address, by a form", async () => {
    for (const act of [
      (s: VisitPage, _: string, first: string) => post(s, "/api/returns", { order: +first }),
      (s: VisitPage, _: string, first: string) => post(s, "/api/returns", { orderId: +first }),
      (s: VisitPage, _: string, first: string) => post(s, `/api/orders/${first}/return`),
      (s: VisitPage, _: string, first: string) => s.fetch("/api/returns", { method: "POST", body: new URLSearchParams({ order: first, why: "broken" }) }),
    ]) {
      const s = orders(act);
      await both(s);
      await click(s, "#act");
      expect(s.kinds()).toEqual(["old-choice-sent"]);
      expect(s.found[0].message).toMatch(/button "Return this order" sent POST \/api\/\S+ with the old choice: (order|orderId|address) is from before button "Order 1038"/);
      done();
    }
  });
  /** The list makes way for the order that is open; its details come out of a cache that knows only one. */
  const views = (more = "", wire?: (s: VisitPage, open: () => string) => void): VisitPage => {
    const list = Object.keys(ORDERS).map((id) => `<p>${id} <button data-id="${id}">Details</button></p>`).join("");
    const s = visit(`<header>Shop ${more}</header><main>${list}</main>`);
    let kept: (typeof ORDERS)[string] | undefined;
    let open = "";
    s.server.on("POST", "/api/returns", { body: {} });
    for (const id of Object.keys(ORDERS)) s.server.on("GET", `/api/orders/${id}`, { body: ORDERS[id] }).on("GET", `/api/orders/${id}/parcel`, { body: { where: id === "1042" ? "In the sorting centre" : "Left with a neighbour" } });
    on("main", "click", (e) => {
      const b = e.target as HTMLElement;
      if (b.id === "back") return void ($("main").innerHTML = list);
      if (b.id === "act") return void post(s, "/api/returns", { order: +b.dataset.n! });
      const { id } = b.dataset;
      if (!id) return;
      open = id;
      $("main").innerHTML = `<button id="back">All orders</button><h1></h1><p></p><section></section>`;
      void json(s, `/api/orders/${id}/parcel`).then((x) => ($("main p").textContent = x.where));
      const show = (x: (typeof ORDERS)[string]): void => void (($("h1").textContent = `Order ${x.id}`), ($("section").innerHTML = `<button id="act" data-n="${x.id}">Return this order</button>`));
      if (kept) show(kept);
      else void json(s, `/api/orders/${id}`).then((x) => show((kept = x)));
    });
    wire?.(s, () => open);
    return s;
  };
  it("is told: the first one was closed, the second one opened, and it shows and sends the first", async () => {
    const s = views();
    for (const q of [`[data-id="1042"]`, "#back", `[data-id="1038"]`, "#act"]) await click(s, q);
    expect(s.kinds()).toContain("old-choice-sent");
  });
  it("is quiet: the visitor did something with the first one before it was closed", async () => {
    let of = "";
    const s = views(`<button id="stop">Stop</button>`, (s, open) => {
      on("header", "click", () => void post(s, "/api/returns", { order: +of }));
      on("main", "click", (e) => { if ((e.target as Element).matches("h1")) of = open(); });
    });
    for (const q of [`[data-id="1042"]`, "h1", "#back", `[data-id="1038"]`, "#stop"]) await click(s, q);
    expect(s.kinds()).not.toContain("old-choice-sent");
  });
  /** The free times of a day; the picked one stays picked by its text. */
  const times = (body: (day: string, slot: { id: string; time: string }) => unknown, label = (t: string) => `Book ${t}`): VisitPage => {
    const s = visit(`<nav><button data-day="thu">Thursday</button><button data-day="fri">Friday</button></nav><div id="slots"></div><button id="book">Book</button>`);
    let day = "";
    let picked: { id: string; time: string };
    for (const d of ["thu", "fri"]) {
      s.server.on("GET", "/api/slots", ({ url }) => ({ body: ["10:30", "11:15"].map((time) => ({ id: `${url.searchParams.get("day")}-${time.replace(":", "")}`, time, free: true })) }));
      on(`[data-day=${d}]`, "click", () => {
        day = d;
        void json(s, `/api/slots?day=${d}`).then((l: { id: string; time: string }[]) => {
          $("#slots").innerHTML = l.map((x) => `<button data-t="${x.time}">${x.time}</button>`).join("");
          for (const x of l) $(`[data-t="${x.time}"]`).onclick = () => ((picked = x), ($("#book").textContent = label(x.time)));
        });
      });
    }
    s.server.on("POST", "/api/bookings", { body: {} });
    on("#book", "click", () => void post(s, "/api/bookings", body(day, picked)));
    return s;
  };
  const book = async (s: VisitPage, again = false) => {
    await click(s, "[data-day=thu]");
    await click(s, `[data-t="10:30"]`);
    await click(s, "[data-day=fri]");
    if (again) await click(s, `[data-t="10:30"]`);
    await click(s, "#book");
  };
  it("is told: the time of the day before is booked", async () => {
    const s = times((_, slot) => ({ slot: slot.id }));
    await book(s);
    expect(s.kinds()).toEqual(["old-choice-sent"]);
    expect(s.found[0].message).toContain(`button "Book 10:30" sent POST /api/bookings with the old choice: slot is from before button "Friday"`);
  });

  const fine: [string, () => Promise<VisitPage>][] = [
    ["the one that is open is sent", async () => { const s = orders((s, open) => post(s, "/api/returns", { order: +open })); await both(s); await click(s, "#act"); return s; }],
    ["both are sent (compare, merge, undo)", async () => { const s = orders((s, open, first) => post(s, "/api/returns", { from: +first, to: +open })); await both(s); await click(s, "#act"); return s; }],
    ["a list of all that were opened", async () => { const s = orders((s, _, first) => post(s, "/api/returns", { seen: [+first] })); await both(s); await click(s, "#act"); return s; }],
    ["back to the first one", async () => { const s = orders((s, open) => post(s, "/api/returns", { order: +open })); await both(s); await click(s, `[data-id="1042"]`); await click(s, "#act"); return s; }],
    ["a button of the first row itself", async () => {
      const s = orders(() => undefined, "", { rows: `<button data-pin="ID">Pin</button>` });
      on(`[data-pin="1042"]`, "click", () => void post(s, "/api/returns", { order: 1042 }));
      await both(s);
      await click(s, `[data-pin="1042"]`);
      return s;
    }],
    ["the first one stays open beside the second (two chats, two windows)", async () => {
      const s = orders(() => undefined);
      document.body.insertAdjacentHTML("beforeend", `<aside><h3>Order 1042</h3><input><button id="send">Send</button></aside>`);
      on("#send", "click", () => void post(s, "/api/returns", { order: 1042 }));
      await both(s);
      await click(s, "#send");
      return s;
    }],
    ["a button away from both, about something else", async () => {
      const s = orders(() => undefined);
      document.body.insertAdjacentHTML("beforeend", `<footer><button id="news">Subscribe</button></footer>`);
      on("#news", "click", () => void post(s, "/api/returns", { list: 7 }));
      await both(s);
      await click(s, "#news");
      return s;
    }],
    ["the thing that is left is saved by itself", async () => {
      const s = orders(() => undefined);
      on(`[data-id="1038"]`, "click", () => void post(s, "/api/returns", { order: 1042, note: "draft" }));
      await both(s);
      return s;
    }],
    ["an answer in a thread belongs to the message that began it", async () => {
      const s = visit(`<ul><li><a id="m1">First</a></li><li><a id="m2">Second</a></li></ul><section><p></p><button id="reply">Reply</button></section>`);
      const all: Record<string, object> = { 3101: { id: 3101, text: "Who has the key?" }, 3107: { id: 3107, thread: 3101, text: "Olaf has it." } };
      s.server.on("POST", "/api/replies", { body: {} });
      for (const [q, id] of [["#m1", "3101"], ["#m2", "3107"]]) {
        s.server.on("GET", `/api/messages/${id}`, { body: all[id] });
        on(q, "click", () => void json(s, `/api/messages/${id}`).then((x) => ($("section p").textContent = x.text)));
      }
      on("#reply", "click", () => void post(s, "/api/replies", { thread: 3101, text: "Thanks" }));
      for (const q of ["#m1", "#m2", "#reply"]) await click(s, q);
      return s;
    }],
    ["the page of a list is no choice", async () => {
      const s = visit(`<button id="next">Next</button><h2></h2><button id="fav">Save the search</button>`);
      let page = 1;
      s.server.on("GET", "/api/items", ({ url }) => ({ body: [{ name: `Item on page ${url.searchParams.get("page")}` }] })).on("POST", "/api/searches", { body: {} });
      on("#next", "click", () => void json(s, `/api/items?page=${++page}`).then((x) => ($("h2").textContent = x[0].name)));
      on("#fav", "click", () => void post(s, "/api/searches", { version: 2 }));
      await click(s, "#next");
      await click(s, "#next");
      await click(s, "#fav");
      return s;
    }],
    ["a new thing begins as the word that was picked before", async () => {
      const s = visit(`<nav><button id="open">Open</button><button id="closed">Closed</button></nav><main><p></p><button id="new">New ticket</button></main>`);
      s.server.on("GET", "/api/tickets", ({ url }) => ({ body: [{ title: `Printer is ${url.searchParams.get("status")}` }] })).on("POST", "/api/tickets", { body: {} });
      for (const q of ["open", "closed"]) on(`#${q}`, "click", () => void json(s, `/api/tickets?status=${q}`).then((x) => ($("p").textContent = x[0].title)));
      on("#new", "click", () => void post(s, "/api/tickets", { status: "open" }));
      for (const q of ["#open", "#closed", "#new"]) await click(s, q);
      return s;
    }],
    ["the appointment itself is moved to the new day", async () => { const s = times((day, slot) => ({ slot: slot.id, to: day }), (t) => `Move ${t}`); await book(s); return s; }],
    ["the time is picked again on the new day", async () => { const s = times((_, slot) => ({ slot: slot.id })); await book(s, true); return s; }],
    ["the time is the same thing on both days", async () => { const s = times((day, slot) => ({ day, time: slot.time })); await book(s); return s; }],
    ["moving an appointment sends the old one and the new day", async () => { const s = times((day, slot) => ({ move: slot.id, to: `${day}-${slot.time.replace(":", "")}` })); await book(s); return s; }],
  ];
  it.each(fine)("is quiet: %s", async (_, run) => {
    const s = await run();
    await s.clock.advance(4000);
    expect(msgs(s)).toEqual([]);
  });
});
