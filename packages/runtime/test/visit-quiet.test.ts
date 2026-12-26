// @vitest-environment happy-dom
// Correct pages that come as near as they can to what a check of a visit looks for (src/visit): nothing may be told of
// them. Each says which real product or library behaves this way. A case that fails here is a false alarm of the check, not
// a mistake of the page. (The products are named from memory, none was looked up.) What needs a layout, a real focus or a
// real form is in test/browser/harm/cases/quiet.mjs.
import { afterEach, describe, expect, it } from "vitest";
import { $, done, keys, on, press, type, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

/** A page whose timers run on the test's clock, and whose requests are remembered. */
type P = VisitPage & { later: (f: () => void, ms: number) => unknown; stop: (t: unknown) => void };
function page(html: string): P {
  let s: VisitPage | undefined;
  s = visit(html, { observe: { timers: true } as never, extraGlobal: { setTimeout: (f: () => void, ms: number) => s!.clock.setTimeout(f, ms), clearTimeout: (t: never) => s!.clock.clearTimeout(t) } });
  const { clock } = s;
  return Object.assign(s, { later: (f: () => void, ms: number) => (s!.g.setTimeout as (f: () => void, ms: number) => unknown)(f, ms), stop: (t: unknown) => clock.clearTimeout(t as never) });
}
const send = (s: VisitPage, method: string, url: string, body?: unknown, headers?: Record<string, string>, signal?: AbortSignal): Promise<Response | undefined> =>
  s.fetch(url, { method, ...(body === undefined ? {} : { body: body instanceof URLSearchParams ? (body as never) : JSON.stringify(body) }), ...(headers ? { headers } : {}), ...(signal ? { signal } : {}) } as never).catch(() => undefined);
const get = (s: VisitPage, url: string) => s.fetch(url).then((r) => r.json());
const click = async (s: VisitPage, q: string | Element, ms = 1500) => (press(q), await s.clock.advance(ms));
const val = (q: string) => $<HTMLInputElement>(q).value;
const set = (q: string, v: string) => void ($<HTMLInputElement>(q).value = v);
const o = { bubbles: true, cancelable: true, composed: true };
/** Enter in a field: the form is sent. */
const enter = (q: string) => {
  $(q).dispatchEvent(new KeyboardEvent("keydown", { ...o, key: "Enter" }));
  $<HTMLInputElement>(q).form?.dispatchEvent(new Event("submit", o));
};
const key = (q: string, k: string, more = {}) => $(q).dispatchEvent(new KeyboardEvent("keydown", { ...o, key: k, ...more }));
const sent = (s: VisitPage) => s.server.log.filter((x) => x.method !== "GET").map((x) => `${x.method} ${x.path}`);
type Case = [name: string, visit: () => Promise<P>];
const quiet = (kind: string, cases: Case[]) =>
  describe(kind, () => {
    it.each(cases)("%s", async (_, run) => {
      const s = await run();
      await s.clock.advance(6000);
      const told = s.found.map((f) => `${f.kind}: ${f.message}`).join("\n");
      expect(told, told).toBe("");
    });
  });

// ------------------------------------------------------------------------------------------------------- undo-ignored

const row = ([id, t]: string[]) => `<li data-id="${id}"><b>${t}</b> <button class="d">Delete</button></li>`;
/** A list whose rows are deleted at the server five seconds after the press; Undo stops the timer of the last one. */
const links = (): P => {
  const all = [["1", "Benefits overview"], ["2", "Competitor teardown"], ["3", "Expense policy"]];
  const s = page(`<ul id="l">${all.map(row).join("")}</ul><p id="t"></p><button id="more">Show more</button>`);
  for (const [id] of all) s.server.on("DELETE", `/api/links/${id}`, { status: 204 });
  on("#l", "click", (e) => {
    const li = (e.target as Element).closest(".d")?.closest("li") as HTMLElement | null;
    if (!li) return;
    const next = li.nextElementSibling;
    li.remove();
    const t = s.later(() => void send(s, "DELETE", `/api/links/${li.dataset.id}`), 5000);
    $("#t").innerHTML = `Deleted. <button id="u">Undo</button>`;
    on("#u", "click", () => (s.stop(t), $("#l").insertBefore(li, next), ($("#t").innerHTML = "")));
  });
  return s;
};
quiet("undo-ignored: what goes out later is not what was taken back", [
  // Outlook, Discourse: what was opened is marked as read a second later, also when the reader is back in the list by then
  ["mail: opened, back in the list, and it is marked as read", async () => {
    const list = `<ul><li><button id="m7">Rent for May</button></li><li><button>Choir on Friday</button></li></ul>`;
    const s = page(`<main>${list}</main>`);
    s.server.on("POST", "/api/messages/7/read", { status: 204, latency: 80 });
    on("main", "click", (e) => {
      const id = (e.target as Element).id;
      if (id === "m7") ($("main").innerHTML = `<button id="back">Back</button><p>The rent is due on the 3rd.</p>`), s.later(() => void send(s, "POST", "/api/messages/7/read"), 1000);
      if (id === "back") $("main").innerHTML = list;
    });
    await click(s, "#m7", 850);
    await click(s, "#back", 4000);
    expect(sent(s)).toEqual(["POST /api/messages/7/read"]);
    return s;
  }],
  // Ghost, WordPress: the page made for a preview is thrown away after a while, whether it is still looked at or not
  ["editor: preview, back to writing, and the preview is thrown away at the server", async () => {
    const s = page(`<main><p id="d">Our garden in spring</p></main><button id="pre">Preview</button><button id="back">Back to writing</button>`);
    s.server.on("POST", "/api/previews", { status: 201, body: { id: 9 } }).on("DELETE", "/api/previews/9", { status: 204 });
    on("#pre", "click", () => {
      $("main").innerHTML = `<article>As readers will see it</article>`;
      void send(s, "POST", "/api/previews", { doc: 7 });
      s.later(() => void send(s, "DELETE", "/api/previews/9"), 8000);
    });
    on("#back", "click", () => ($("main").innerHTML = `<p id="d">Our garden in spring</p>`));
    await click(s, "#pre", 3000);
    await click(s, "#back", 9000);
    return s;
  }],
  // shop start pages with their own counting (Segment, PostHog: a batch a few seconds after the first event)
  ["slides: next, back, the counting goes out, and the slides move on by themselves", async () => {
    const slides = ["Two for one on tulips", "Free delivery in June"];
    const s = page(`<section><h2>${slides[0]}</h2><button id="prev">Previous</button><button id="next">Next</button></section>`);
    s.server.on("POST", "/api/events", { status: 202, body: {} });
    let i = 0;
    let t: unknown;
    let batch: string[] | undefined;
    const go = (by: number) => {
      i = (i + by + 2) % 2;
      $("h2").innerHTML = slides[i];
      s.stop(t);
      t = s.later(() => go(1), 5000);
    };
    const count = (x: string) => {
      if (!batch) (batch = []), s.later(() => (void send(s, "POST", "/api/events", { batch }), (batch = undefined)), 5000);
      batch!.push(x);
    };
    on("#next", "click", () => (go(1), count("next")));
    on("#prev", "click", () => (go(-1), count("prev")));
    await click(s, "#next", 1500);
    await click(s, "#prev", 9000);
    return s;
  }],
  // apps that send their changes one after the other (Linear, Replicache): Undo waits until the first one is through
  ["list: the row goes, Undo, and both are sent in their order", async () => {
    const s = page(`<ul><li>Proofs</li><li id="c">Contract <button id="del">Delete</button></li></ul><div id="t"></div>`);
    s.server.on("DELETE", "/api/files/2", { status: 204, latency: 100 }).on("POST", "/api/files/2/restore", { body: {}, latency: 100 });
    on("#del", "click", () => {
      const row = $("#c");
      row.remove();
      const gone = new Promise((f) => s.later(() => void send(s, "DELETE", "/api/files/2").then(f), 1200));
      $("#t").innerHTML = `Deleted <button id="u">Undo</button>`;
      on("#u", "click", () => ($("ul").append(row), ($("#t").innerHTML = ""), void gone.then(() => send(s, "POST", "/api/files/2/restore"))));
    });
    await click(s, "#del", 900);
    await click(s, "#u", 5000);
    expect(sent(s)).toEqual(["DELETE /api/files/2", "POST /api/files/2/restore"]);
    return s;
  }],
  // Gmail with the API behind it: deleted at once, Undo gives it back
  ["list: deleted at once, given back by Undo", async () => {
    const s = page(`<ul><li id="c">Contract <button id="del">Delete</button></li></ul><div id="t"></div>`);
    s.server.on("DELETE", "/api/files/2", { status: 204, latency: 900 }).on("POST", "/api/files/2/restore", { body: {} });
    on("#del", "click", () => {
      const row = $("#c");
      row.remove();
      void send(s, "DELETE", "/api/files/2");
      $("#t").innerHTML = `Deleted <button id="u">Undo</button>`;
      on("#u", "click", () => ($("ul").append(row), void send(s, "POST", "/api/files/2/restore")));
    });
    await click(s, "#del", 1200);
    await click(s, "#u", 5000);
    return s;
  }],
  // X, Instagram: Follow and Following
  ["follow: pressed on and off", async () => {
    const s = page(`<button id="f">Follow</button>`);
    s.server.on("POST", "/api/follows/7", { status: 201, body: {} }).on("DELETE", "/api/follows/7", { status: 204 });
    let is = false;
    on("#f", "click", () => ((is = !is), ($("#f").innerHTML = is ? "Following" : "Follow"), void send(s, is ? "POST" : "DELETE", "/api/follows/7")));
    await click(s, "#f", 1200);
    await click(s, "#f", 5000);
    return s;
  }],
  // Todoist-like: how things are is saved a while after the last change
  ["tasks: done, not done, and the state is saved once", async () => {
    const s = page(`<ul id="open"><li id="x"><button id="b">Water the plants</button></li></ul><ul id="ready"></ul>`);
    s.server.on("PATCH", "/api/tasks/3", { body: {} });
    let t: unknown;
    on("#b", "click", () => {
      const to = $("#x").parentElement!.id === "open" ? "#ready" : "#open";
      const li = $("#x");
      li.remove();
      $(to).append(li);
      s.stop(t);
      t = s.later(() => void send(s, "PATCH", "/api/tasks/3", { done: !!$("#ready #x") }), 2000);
    });
    await click(s, "#b", 900);
    await click(s, "#b", 6000);
    return s;
  }],
  // Confluence: a page is locked for as long as somebody writes in it
  ["wiki: Edit locks the page and says so every few seconds, Cancel lets go", async () => {
    const view = `<p>Opening hours: 9 to 5</p>`;
    const s = page(`<main>${view}</main><button id="e">Edit</button><button id="c">Cancel</button>`);
    s.server.on("POST", "/api/pages/7/lock", { status: 204 }).on("DELETE", "/api/pages/7/lock", { status: 204 });
    let t: unknown;
    const hold = () => (void send(s, "POST", "/api/pages/7/lock"), (t = s.later(hold, 2000)));
    on("#e", "click", () => (($("main").innerHTML = `<textarea>9 to 5</textarea>`), hold()));
    on("#c", "click", () => (s.stop(t), ($("main").innerHTML = view), void send(s, "DELETE", "/api/pages/7/lock")));
    await click(s, "#e", 5000);
    await click(s, "#c", 5000);
    return s;
  }],
  // links, mails (Linkwarden, Zimbra): each deletion waits for its own five seconds; Undo is for the last one
  ...[200, 2000].map((gap): Case => [`list: two are deleted, ${gap} ms apart, and the last one is given back`, async () => {
    const s = links();
    await click(s, "[data-id='1'] .d", gap);
    await click(s, "[data-id='2'] .d");
    await click(s, "#u", 9000);
    expect(sent(s)).toEqual(["DELETE /api/links/1"]);
    return s;
  }]),
  ["list: one is deleted, and the next press shows more rows", async () => {
    const s = links();
    on("#more", "click", () => $("#l").insertAdjacentHTML("beforeend", row(["9", "Team directory"])));
    await click(s, "[data-id='1'] .d");
    await click(s, "#more", 9000);
    expect(sent(s)).toEqual(["DELETE /api/links/1"]);
    return s;
  }],
  // a tool library: the second step of a cancellation follows a slow answer, and the week that is looked at names the thing too
  ["booking: cancelled at once in two steps, and the week shows the same words", async () => {
    const s = page(`<ul id="mine"><li><b>Bed frame</b> <button id="c">Cancel</button></li></ul><button id="w">Next week</button><ul id="week"></ul>`);
    s.server.on("DELETE", "/api/bookings/7", { status: 204, latency: 3000 }).on("POST", "/api/dates/905/giveback", { body: { id: 905 } });
    on("#c", "click", () => (($("#mine").innerHTML = ""), void send(s, "DELETE", "/api/bookings/7").then(() => send(s, "POST", "/api/dates/905/giveback"))));
    on("#w", "click", () => ($("#week").innerHTML = `<li><b>Bed frame</b> can be booked</li>`));
    await click(s, "#c");
    await click(s, "#w", 9000);
    return s;
  }],
  // Slack, GitHub: what is muted goes, a line says how many are hidden, and it is sent a while later
  ["threads: muted, looked at again with Show, and it stays muted", async () => {
    const li = (n: number, b: string) => `<li><span>${["Lunch on Friday", "Broken lamp in room 4"][n]}</span> <button class="btn" data-n="${n}">${b}</button></li>`;
    const s = page(`<ul>${li(0, "Mute")}${li(1, "Mute")}</ul><p id="t"></p>`);
    s.server.on("POST", "/api/threads/0/mute", { status: 204 });
    on("ul", "click", (e) => { const t = e.target as HTMLElement; if (t.dataset.n) (t.closest("li")!.remove(), ($("#t").innerHTML = `<button id="u" class="btn">Show 1 muted</button>`), s.later(() => void send(s, "POST", `/api/threads/${t.dataset.n}/mute`), 3000), on("#u", "click", () => ($("ul").innerHTML = `${li(0, "Unmute")}${li(1, "Mute")}`))); });
    await click(s, ".btn");
    await click(s, "#u", 8000);
    expect(sent(s)).toEqual(["POST /api/threads/0/mute"]);
    return s;
  }],
  // Todoist: a task that is done leaves the list of open ones and is sent a while later; "All" shows it again
  ["tasks: done, and then the list of all of them is looked at", async () => {
    const li = (n: number) => `<li><span>Water plant no. ${n}</span> <button class="x" data-n="${n}">Done</button></li>`;
    const s = page(`<button id="all">All tasks</button><ul>${li(1)}${li(2)}</ul>`);
    s.server.on("POST", "/api/tasks/1/done", { status: 204 });
    on("ul", "click", (e) => { const t = e.target as HTMLElement; if (t.dataset.n) (t.closest("li")!.remove(), s.later(() => void send(s, "POST", `/api/tasks/${t.dataset.n}/done`), 3000)); });
    on("#all", "click", () => ($("ul").innerHTML = `${li(1)}${li(2)}`));
    await click(s, ".x");
    await click(s, "#all", 8000);
    expect(sent(s)).toEqual(["POST /api/tasks/1/done"]);
    return s;
  }],
]);

// -------------------------------------------------------------------------------------------------------- write-twice

/** One press of #b; what the server makes of a POST. */
const once = async (html: string, wire: (s: P) => void, status = 201): Promise<P> => {
  const s = page(html);
  for (const u of ["tickets", "uploads", "visits", "blocks", "rolls", "gift-cards", "labels", "events", "session/touch"]) s.server.on("POST", `/api/${u}`, ({ n }) => ({ status, body: status === 204 ? undefined : { id: n }, latency: 120 }));
  wire(s);
  press("#b"); // (happy-dom sends the form then, as a browser does)
  await s.clock.advance(6000);
  return s;
};
quiet("write-twice: two equal requests, both meant", [
  // Eventbrite-like: one ticket is one thing at the server; how many is a number between two buttons, no field
  ["tickets: two of a kind, the count stands between − and +", () =>
    once(`<h1>Jazz on the roof</h1><p>Adults <button>−</button> <output>2</output> <button>+</button></p><button id="b">Get tickets</button>`, (s) => on("#b", "click", () => { for (let i = 0; i < +$("output").textContent!; i++) void send(s, "POST", "/api/tickets", { show: 7, kind: "adult" }); }))],
  // uploads to S3 (Uppy, UploadThing): each photo first gets an address of its own
  ["photos: an upload address for each of two photos", () =>
    once(`<ul><li>lake.jpg</li><li>pier.jpg</li></ul><button id="b">Upload 2 photos</button>`, (s) => on("#b", "click", () => { for (const _ of ["lake.jpg", "pier.jpg"]) void send(s, "POST", "/api/uploads", { type: "image/jpeg" }).then((r) => r?.json()); }))],
  // React in development: StrictMode runs an effect twice, and its docs say to leave the counting of visits as it is
  ["React StrictMode in development: a page view is counted in an effect", () =>
    once(`<nav><button id="b">Pricing</button></nav><main>Home</main>`, (s) => {
      const mount = (effect: () => void) => (effect(), effect());
      on("#b", "click", () => (($("main").innerHTML = "<h1>Pricing</h1>"), mount(() => void send(s, "POST", "/api/visits", { path: "/pricing" }))));
    })],
  // banks: whatever the visitor does keeps the session; a press on a form's button is a click and a submit
  ["bank: a click and a sent form each say that somebody is there", () =>
    once(`<form><input name="to" value="Ana"><button id="b">Next</button></form>`, (s) => { for (const t of ["click", "submit"]) on(document, t, (e) => (t === "submit" && e.preventDefault(), void send(s, "POST", "/api/session/touch"))); }, 204)],
  // Notion "2 columns", Miro: two new things that are empty
  ["page: Two columns makes two empty columns", () =>
    once(`<main></main><button id="b">Two columns</button>`, (s) => on("#b", "click", () => { for (let i = 0; i < 2; i++) void send(s, "POST", "/api/blocks", { type: "column", parent: 9 }).then(() => $("main").append(document.createElement("div"))); }))],
  // board games online
  ["game: two dice are thrown at the server", () =>
    once(`<p id="d"></p><button id="b">Roll the dice</button>`, (s) => on("#b", "click", () => { for (let i = 0; i < 2; i++) void send(s, "POST", "/api/rolls", { sides: 6 }).then((r) => r?.json()).then((x) => ($("#d").textContent += `${x.id} `)); }))],
  // gift cards: each its own order line with its own key, so that a repeat of one of them is known
  ["gift cards: two equal ones, each with a key of its own", () =>
    once(`<h1>Gift card, 25 €</h1><p>2 cards, 50 €</p><button id="b">Pay 50 €</button>`, (s) => on("#b", "click", () => { for (const k of ["9f1c", "2ab7"]) void send(s, "POST", "/api/gift-cards", { value: 25 }, { "Idempotency-Key": k }); }))],
  // label printers (Zebra Browser Print): so many copies
  ["labels: three copies", () => once(`<button id="b">Print 3 labels</button>`, (s) => on("#b", "click", () => { for (let i = 0; i < 3; i++) void send(s, "POST", "/api/labels", { sku: "A-1" }); }))],
  // Matomo beside an own counter
  ["counting: two parts of the page count the same press", () => once(`<button id="b">Watch the film</button>`, (s) => { for (let i = 0; i < 2; i++) on("#b", "click", () => void send(s, "POST", "/api/events", { name: "film" })); }, 202)],
  // Apollo without batching: the same question from two parts of the page, by POST
  ["GraphQL: two parts of the page ask the same", async () => {
    const s = page(`<button id="b">Open the cart</button>`);
    s.server.on("POST", "/graphql", { body: { data: { cart: { n: 2 } } } });
    on("#b", "click", () => { for (let i = 0; i < 2; i++) void send(s, "POST", "/graphql", { query: "query Cart { cart { n } }" }); });
    await click(s, "#b", 6000);
    return s;
  }],
  // Auth0, Firebase: the token was too old, the request is made again with a new one
  ["login: refused for an old token, sent again with a new one", async () => {
    const s = page(`<button id="b">Send</button><p></p>`);
    s.server.on("POST", "/api/orders", ({ n }) => ({ status: n === 1 ? 401 : 201, body: {}, latency: 20 }));
    on("#b", "click", () => void send(s, "POST", "/api/orders", { dish: "Rice" }).then((r) => r?.status === 401 && send(s, "POST", "/api/orders", { dish: "Rice" })));
    await click(s, "#b", 6000);
    return s;
  }],
  // forms that save themselves (Notion, Airtable): two new rows, each saved by a timer of its own
  ["family: Add twins makes two children without a name, each saves itself", () =>
    once(`<ul></ul><button id="b">Add twins</button>`, (s) => on("#b", "click", () => { for (let i = 0; i < 2; i++) s.later(() => void send(s, "POST", "/api/blocks", { name: "" }), 200); }))],
  // a tracker that listens twice: what it counts is no thing the visitor made
  ["counting: two listeners say the same of a press, and each count is kept", () =>
    once(`<form><input name="q" value="Rice"><button id="b">Watch the film</button></form>`, (s) => { for (const wait of [0, 5]) on("#b", "click", () => void (async () => { for (let i = 0; i < wait; i++) await null; void send(s, "POST", "/api/events", { name: "film" }); })()); })],
]);

// ------------------------------------------------------------------------------------------------------ retry-new-key

/** An API client that gives every POST a key of its own (an axios interceptor, stripe-node). */
const client = (s: VisitPage) => { let n = 0; return (url: string, body?: unknown, signal?: AbortSignal) => send(s, "POST", url, body, { "Idempotency-Key": `req-${++n}` }, signal); };
quiet("retry-new-key: nothing is done twice by it", [
  // Figma, Google Docs: "I am here" every few seconds; one of them finds the gateway busy, the next one is a new one
  ["board: a sign of life every five seconds, one gets lost", async () => {
    const s = page(`<button id="b">Open the board</button><main></main>`);
    s.server.on("POST", "/api/presence", ({ n }) => ({ status: n === 2 ? 504 : 200, body: {} }));
    const post = client(s);
    const here = () => (void post("/api/presence", { board: 7 }), s.later(here, 5000));
    on("#b", "click", () => (($("main").innerHTML = "<h1>Plans for the summer</h1>"), here()));
    await click(s, "#b", 18_000);
    return s;
  }],
  // Stripe's confirm, Shopify's complete: the address names the thing, and confirming it twice is confirming it once
  ["booking: confirming one booking is repeated after the line broke", async () => {
    const s = page(`<h1>Booking 1042</h1><button id="b">Confirm</button><p></p>`);
    s.server.on("POST", "/api/bookings/1042/confirm", ({ n }) => (n === 1 ? { error: "network" } : { body: { status: "confirmed" } }));
    const post = client(s);
    const go = (left: number): void => void post("/api/bookings/1042/confirm").then((r) => (r?.ok ? ($("p").textContent = "Confirmed") : left && s.later(() => go(left - 1), 1000)));
    on("#b", "click", () => go(2));
    await click(s, "#b", 6000);
    expect($("p").textContent).toBe("Confirmed");
    return s;
  }],
  // Alpaca, Binance: the body carries the app's own number of the order; the header is only the client's, one for each try
  ["shares: the body has the app's own number of the order, the same in both", async () => {
    const s = page(`<button id="b">Buy 3 shares</button><p></p>`);
    s.server.on("POST", "/api/orders", ({ n }) => ({ status: n === 1 ? 502 : 201, body: {} }));
    const post = client(s);
    const body = { client_order_id: "c-7781", symbol: "ACME", qty: 3 };
    on("#b", "click", () => void post("/api/orders", body).then((r) => r?.ok || s.later(() => void post("/api/orders", body), 800)));
    await click(s, "#b", 6000);
    return s;
  }],
  // field apps: offline the browser sends nothing at all; once it is online again, the report goes out
  ["report: written without a network, sent when it is back", async () => {
    const s = page(`<button id="b">Hand in the report</button><p></p>`);
    let online = false;
    s.g.navigator = { get onLine() { return online; } };
    s.server.on("POST", "/api/reports", () => (online ? { status: 201, body: {} } : { error: "network", latency: 0 }));
    const post = client(s);
    const go = () => post("/api/reports", { site: 12 }).then((r) => ($("p").textContent = r ? "Handed in" : "No network: it goes out as soon as there is one"));
    on("#b", "click", () => void go());
    s.clock.setTimeout(() => ((online = true), window.dispatchEvent(new Event("online"))), 4000);
    on(window, "online", () => void go());
    await click(s, "#b", 9000);
    expect($("p").textContent).toBe("Handed in");
    return s;
  }],
  // Stripe's docs: another basket, another key
  ["basket: it was changed, and the order goes out with another key", async () => {
    const s = page(`<input id="n" type="number" value="1"><button id="b">Order</button>`);
    s.server.on("POST", "/api/orders", { status: 201, body: {}, latency: 2500 });
    const post = client(s);
    let a: AbortController | undefined;
    const go = () => (a?.abort(), (a = new AbortController()), void post("/api/orders", { n: +val("#n") }, a.signal));
    on("#b", "click", go);
    on("#n", "input", () => a && go());
    await click(s, "#b", 1000);
    set("#n", "");
    type("#n", "3");
    await s.clock.advance(6000);
    return s;
  }],
  // TanStack Query's retry around one mutation: the key is made where the visitor pressed
  ["order: three tries with one key", async () => {
    const s = page(`<button id="b">Order</button>`);
    s.server.on("POST", "/api/orders", ({ n }) => (n < 3 ? { error: "network" } : { status: 201, body: {} }));
    const go = (k: string, i = 0): void => void send(s, "POST", "/api/orders", { dish: "Rice" }, { "Idempotency-Key": k }).then((r) => r ?? (i < 3 && s.later(() => go(k, i + 1), 1000 * 2 ** i)));
    on("#b", "click", () => go("k1"));
    await click(s, "#b", 9000);
    return s;
  }],
  // travel: the price had changed (409), it is asked for again and booked with a new key
  ["flight: refused with 409, the price is asked for again", async () => {
    const s = page(`<button id="b">Book</button>`);
    s.server.on("POST", "/api/flights", ({ n }) => ({ status: n === 1 ? 409 : 201, body: {} })).on("GET", "/api/price", { body: { eur: 80 } });
    const post = client(s);
    on("#b", "click", () => void post("/api/flights", { offer: 12 }).then((r) => r?.status === 409 && get(s, "/api/price").then(() => s.later(() => void post("/api/flights", { offer: 12 }), 600))));
    await click(s, "#b", 6000);
    return s;
  }],
]);

// -------------------------------------------------------------------------------------------------- request-malformed

const asks = async (html: string, wire: (s: P) => void, visitor: (s: P) => unknown = (s) => click(s, "#b")): Promise<P> => {
  const s = page(html);
  wire(s);
  await visitor(s);
  return s;
};
const saves = (body: () => unknown, url = "/api/save", method = "POST") => (s: P) => (s.server.on(method, url, { body: { ok: true } }), on("#b", "click", () => void send(s, method, url, body())));
quiet("request-malformed: the word is meant", [
  // GitHub Gist, CodePen: a file with the oldest test for a list there is
  ["code: a file is saved that tests for [object Array]", async () => {
    const code = `var list=function(x){return Object.prototype.toString.call(x)==='[object Array]'?x:[x]};`;
    return asks(`<h1>list.js</h1><textarea>${code}</textarea><button id="b">Save</button>`, saves(() => ({ file: "list.js", text: val("textarea") })));
  }],
  ["code: the same in a form (jsFiddle's Run)", async () => {
    const code = `if (toString.call(x)==="[object Array]") each(x);`;
    return asks(`<h1>Try it</h1><textarea></textarea><button id="b">Run</button>`, (s) => (($<HTMLTextAreaElement>("textarea").value = code), saves(() => new URLSearchParams({ js: val("textarea") }), "/api/run")(s)));
  }],
  // MDN and other references: the page after isNaN() is the one about NaN
  ["reference: the next page is the one about NaN", () =>
    asks(`<h1>Math.max()</h1><p>The largest of several numbers.</p><button id="b">Next page</button>`, (s) => (s.server.on("GET", "/api/docs/NaN", { body: { title: "NaN", text: "Not a number" } }), on("#b", "click", () => void get(s, "/api/docs/NaN").then((x) => ($("h1").textContent = x.title)))))],
  // pandas: to_csv(na_rep="NaN")
  ["data: a table is saved with NaN where a value is missing", () =>
    asks(`<h1>Weather, 1901 to 2025</h1><label><input type="checkbox" checked> Mark missing values</label><button id="b">Download CSV</button>`, (s) => (s.server.on("GET", "/api/export", { body: "ok" }), on("#b", "click", () => void get(s, "/api/export?format=csv&na_rep=NaN"))))],
  ["data: empty cells are filled with NaN", () =>
    asks(`<h1>Clean the table</h1><p>Column price: 12 empty cells become NaN.</p><button id="b">Apply</button>`, saves(() => ({ column: "price", fill: "NaN" }), "/api/steps"))],
  // Protobuf's JSON (Connect, gRPC-web, Google's APIs): a number that is not set is written "NaN"
  ["alarm: no upper limit, as Protobuf writes it in JSON", () =>
    asks(`<h1>Boiler</h1><label>At least <input value="40"></label><label><input type="checkbox" checked> No upper limit</label><button id="b">Save alarm</button>`, saves(() => ({ sensor: "boiler", min: 40, max: "NaN" }), "/api/alarms", "PUT"))],
  // Userback, Marker.io, own feedback windows: the last lines of the console go with it
  ["feedback: the last lines of the console go with the words", () =>
    asks(`<h1>Tell us what went wrong</h1><textarea>The basket is empty</textarea><button id="b">Send feedback</button>`, saves(() => ({ text: val("textarea"), console: ["ready in 812 ms", "cart:[object Object]"] }), "/api/feedback"))],
  // GitHub has a user who is called "undefined", npm a package
  ["a user who is called undefined", () => asks(`<h1>Una Defner</h1><p>@undefined</p><button id="b">Message</button>`, saves(() => ({ to: "undefined" }), "/api/chats"))],
  // WordPress, Rails: the choice "none" of a list has the value "null"
  ["folder: no folder above it", () => asks(`<select><option value="null">None</option><option value="7">Work</option></select><button id="b">Make folder</button>`, saves(() => ({ name: "Taxes", parent: val("select") }), "/api/folders"))],
  // Stack Overflow: the visitor looks for what they saw
  ["search for [object Object]", () =>
    asks(`<input id="q" placeholder="Search"><button id="b">Search</button><ul></ul>`, (s) => (s.server.on("GET", "/api/search", { body: ["Why do I see it?"] }), on("#b", "click", () => void get(s, `/api/search?q=${encodeURIComponent(val("#q"))}`))), async (s) => { type("#q", "[object Object] in alert"); await click(s, "#b"); })],
]);

// ------------------------------------------------------------------------------------------------------ value-changed

interface Form {
  html: string;
  fill: Record<string, string>;
  body: () => unknown;
  /** "enter": the visitor is done with a key, right after the last letter. */
  by?: "enter";
  url?: string;
  first?: (s: P) => unknown;
  say?: () => string;
}
const field = (name: string, label: string, more = "") => `<label>${label} <input name="${name}" id="${name}" ${more}></label>`;
/** A form with one button; `say`: what the page tells the visitor after it was sent. */
const form = async (f: Form): Promise<P> => {
  const s = page(`<form>${f.html}<button id="b">Send</button></form><p id="out"></p>`);
  const url = f.url ?? "/api/save";
  s.server.on("POST", url, { status: 201, body: { ok: true } });
  on("form", "submit", (e) => (e.preventDefault(), void send(s, "POST", url, f.body()).then(() => ($("#out").textContent = f.say?.() ?? "Saved"))));
  await f.first?.(s);
  for (const [q, text] of Object.entries(f.fill)) {
    if ($<HTMLInputElement>(q).type === "date") ($(q).focus(), set(q, text), $(q).dispatchEvent(new Event("input", o)));
    else {
      $(q).focus();
      await keys(text, () => s.clock.advance(90));
    }
    await s.clock.advance(150);
  }
  if (f.by === "enter") enter(Object.keys(f.fill).at(-1)!);
  else {
    await s.clock.advance(1500);
    press("#b");
  }
  await s.clock.advance(8000);
  expect([sent(s).length, $("#out").textContent !== ""]).toEqual([1, true]);
  return s;
};
quiet("value-changed: what is sent is what the visitor meant", [
  // ELSTER, IRS e-file: only whole euros or dollars, as the form says
  ["taxes: only whole euros count, and the page says so", () =>
    form({ html: `${field("amount", "Travel costs", `inputmode="decimal"`)}<small>Whole euros only, cents are left out.</small>`, fill: { "#amount": "640,50" }, body: () => ({ amount: parseInt(val("#amount")) }), say: () => "640 € noted" })],
  // Jira, Personio: 2.25 days are 2 days and 2 hours
  ["time off: days and hours", () => form({ html: field("days", "Days"), fill: { "#days": "2.25" }, body: () => ({ days: 2, hours: 2 }), say: () => "2 days, 2 hours" })],
  // loan and insurance calculators: rates are looked up for whole amounts, the exact one goes into the contract later
  ["loan: rates are asked for with a round amount", () =>
    form({ html: field("amount", "Amount"), fill: { "#amount": "12,500.50" }, body: () => ({ amount: 12500, months: 48 }), url: "/api/rates", say: () => "From 3.9 % for 12,500.50 €" })],
  // Spanish forms: the first three digits say where
  ["phone: prefix and number (912.345.678)", () =>
    form({ html: field("phone", "Teléfono", `type="tel"`), fill: { "#phone": "912.345.678" }, body: () => { const d = val("#phone").replace(/\D/g, ""); return { phone: { prefix: d.slice(0, 3), number: d.slice(3) } }; } })],
  // car insurers and parking apps in Germany: the E of an electric car is not a part of the number
  ["number plate: the E of an electric car is kept apart", () =>
    form({ html: field("plate", "Kennzeichen"), fill: { "#plate": "B-MA 1234E" }, body: () => ({ plate: "B-MA 1234", electric: true }), say: () => "B-MA 1234, electric" })],
  // Spanish authorities: the last letter of the NIE is a check of the number, and has a field of its own
  ["NIE: number and letter", () => form({ html: field("nie", "NIE"), fill: { "#nie": "X1234567L" }, body: () => ({ nie: { number: "X1234567", letter: "L" } }) })],
  // Flighty, TripIt: LH1234 is flight 1234 of LH
  ["flight: airline and number, sent with Enter", () =>
    form({ html: field("flight", "Flight number"), fill: { "#flight": "LH1234" }, by: "enter", body: () => ({ flight: { carrier: "LH", number: 1234 } }), say: () => "LH 1234, Munich to Oslo" })],
  // Deliveroo, Royal Mail: the first half of a post code is the district
  ["delivery: the district of a UK post code, sent with Enter", () =>
    form({ html: field("postcode", "Postcode"), fill: { "#postcode": "SW1A1AA" }, by: "enter", body: () => ({ district: "SW1A" }), url: "/api/delivery-areas", say: () => "We deliver to SW1A 1AA" })],
  // print shops: 40x60
  ["poster: width and height, sent with Enter", () =>
    form({ html: field("size", "Size in cm"), fill: { "#size": "40x60" }, by: "enter", body: () => ({ size: { width: 40, height: 60 } }), say: () => "40 × 60 cm, 19 €" })],
  // Calendly, Fantastical: 9:30pm
  ["event: time and pm, sent with Enter", () =>
    form({ html: field("time", "Start time"), fill: { "#time": "9:30pm" }, by: "enter", body: () => ({ time: { clock: "9:30", half: "pm" } }), say: () => "Starts at 9:30 pm" })],
  // Stripe: 22 letters fit on a bank statement, and the page shows which
  ["shop: the name on the bank statement has 22 letters", () =>
    form({ html: `${field("statement", "Name on the statement")}<p>Your customers will see: <b id="see"></b></p>`, fill: { "#statement": "HARBOUR BAKERY AND CAFE" }, first: () => on("#statement", "input", () => ($("#see").textContent = val("#statement").slice(0, 22))), body: () => ({ statement: val("#statement").slice(0, 22) }) })],
  // Bring!, Paprika: carrots and carrot are one thing
  ["shopping list: the plural is kept as the singular", () => form({ html: field("item", "Add"), fill: { "#item": "carrots" }, body: () => ({ item: "carrot" }), say: () => "🥕 carrot" })],
  // doctors: a message the day before
  ["appointment: a reminder for the day before", () =>
    form({ html: `${field("day", "Appointment", `type="date"`)}<label><input type="checkbox" checked> Remind me the day before</label>`, fill: { "#day": "2026-03-05" }, body: () => ({ date: "2026-03-04", text: "See the dentist tomorrow" }), url: "/api/reminders" })],
  // flower shops: what is to arrive on Thursday leaves on Wednesday
  ["flowers: sent off the day before they arrive", () =>
    form({ html: field("arrives", "Delivery date", `type="date"`), fill: { "#arrives": "2026-03-05" }, body: () => ({ dispatchDate: "2026-03-04" }), say: () => "Arrives on Thursday" })],
  // hotels: the nights from the 2nd to the 5th, away on the 6th
  ["hotel: the last night is the one before the day they leave", () =>
    form({ html: field("out", "Check-out date", `type="date"`), fill: { "#out": "2026-03-06" }, body: () => ({ nights: { last: { date: "2026-03-05" } } }) })],
  // a deadline in Auckland is the day before in UTC
  ["deadline: midnight in Auckland, sent as day and time in UTC", () =>
    form({ html: `${field("due", "Due date", `type="date"`)}<small>Midnight, Auckland</small>`, fill: { "#due": "2026-03-05" }, body: () => ({ due: { date: "2026-03-04", time: "11:00", zone: "UTC" } }) })],
  // Nubank: a comma for the cents, points between the thousands
  ["Brazilian money, sent as a number", () => form({ html: field("valor", "Valor"), fill: { "#valor": "1.234,56" }, body: () => ({ valor: 1234.56 }) })],
  // India: 1,25,000
  ["lakhs, sent as a number", () => form({ html: field("income", "Income"), fill: { "#income": "1,25,000" }, body: () => ({ income: 125000 }) })],
  // Finnish and German time: 14.30
  ["time with a point", () => form({ html: field("time", "Uhrzeit"), fill: { "#time": "14.30" }, body: () => ({ time: { hour: 14, minute: 30 } }) })],
  // libphonenumber: E.164
  ["phone: with the code of the country", () => form({ html: field("phone", "Phone", `type="tel"`), fill: { "#phone": "(030) 123 45 67" }, body: () => ({ phone: "+49301234567" }) })],
  // names in NFC, whatever the keyboard makes
  ["name: composed letters", () => form({ html: field("name", "Name"), fill: { "#name": "Zoe\u0308 Muller" }, body: () => ({ name: val("#name").normalize("NFC") }) })],
  // Google Japanese Input: what stood in the field on the way is not what was meant
  ["Japanese: written with an IME, and with a suggestion", async () => {
    const s = page(`<form>${field("city", "市区町村")}<button id="b">次へ</button></form>`);
    s.server.on("POST", "/api/save", { body: {} });
    on("form", "submit", (e) => (e.preventDefault(), void send(s, "POST", "/api/save", { city: val("#city") })));
    $("#city").focus();
    $("#city").dispatchEvent(new Event("compositionstart", o));
    for (const v of ["ｋ", "きょ", "きょうｔ", "きょうと", "京都", "京都市"]) (set("#city", v), $("#city").dispatchEvent(new Event("input", o)), await s.clock.advance(120));
    $("#city").dispatchEvent(new Event("compositionend", o));
    await s.clock.advance(300);
    enter("#city");
    return s;
  }],
]);

// --------------------------------------------------------------------------------------- typing-undone and focus-lost

const NOTE = `<label>Note <textarea id="n"></textarea></label>`;
/** Saved by itself, `wait` after the last letter. */
const autosave = (s: P, latency: number, wait = 250, after: (x: { text: string }) => void = () => undefined) => {
  let t: unknown;
  s.server.on("PUT", "/api/note", ({ body }) => ({ latency, body: JSON.parse(body!) }));
  const save = () => (s.stop(t), (t = s.later(() => void s.fetch("/api/note", { method: "PUT", body: JSON.stringify({ text: val("#n") }) }).then((r) => r.json()).then(after), wait)));
  on("#n", "input", save);
  return save;
};
const write = async (s: P, q: string, text: string, ms = 90) => ($(q).focus(), await keys(text, () => s.clock.advance(ms)));
quiet("typing-undone: the visitor, or somebody who may, put the older text there", [
  // Excalidraw, tldraw, editors with a history of their own: Ctrl+Z goes back to the last pause
  ["Ctrl+Z goes back to the last pause, and the save of that text ends just then", async () => {
    const s = page(NOTE);
    const save = autosave(s, 900);
    const past: string[] = [];
    let t: unknown;
    on("#n", "input", () => (s.stop(t), (t = s.later(() => past.push(val("#n")), 200))));
    on("#n", "keydown", (e) => { const k = e as KeyboardEvent; if (k.key === "z" && k.ctrlKey) (e.preventDefault(), set("#n", past.at(-1)!), save()); });
    await write(s, "#n", "Milk and");
    await s.clock.advance(300);
    await write(s, "#n", " bread", 80);
    key("#n", "z", { ctrlKey: true });
    await s.clock.advance(3000);
    expect(val("#n")).toBe("Milk and");
    return s;
  }],
  // web terminals, chat windows: arrow up brings back what was sent before
  ["arrow up brings the last command back while it still runs", async () => {
    const s = page(`<pre></pre><form><input id="n" aria-label="Command"></form>`);
    s.server.on("POST", "/api/run", { latency: 1800, body: { out: "42 passed" } });
    const past: string[] = [];
    on("form", "submit", (e) => { e.preventDefault(); past.push(val("#n")); void send(s, "POST", "/api/run", { cmd: val("#n") }).then(() => $("pre").append("42 passed")); set("#n", ""); });
    on("#n", "keydown", (e) => (e as KeyboardEvent).key === "ArrowUp" && set("#n", past.at(-1)!));
    await write(s, "#n", "npm test");
    enter("#n");
    await s.clock.advance(300);
    await write(s, "#n", "npm run build");
    await s.clock.advance(200);
    key("#n", "ArrowUp");
    await s.clock.advance(3000);
    expect(val("#n")).toBe("npm test");
    return s;
  }],
  // Etherpad, shared lists: somebody else takes the last words away
  ["a shared list: somebody else takes the last words away", async () => {
    const s = page(`${NOTE}<p>Bo is here too</p>`);
    s.server.on("GET", "/api/note", { latency: 100, body: { text: "Milk", by: "Bo" } }).on("PUT", "/api/note", { body: {} });
    on("#n", "input", () => void send(s, "PUT", "/api/note", { text: val("#n") }));
    await write(s, "#n", "Milk and bread");
    await s.clock.advance(1200);
    void get(s, "/api/note").then((x) => set("#n", x.text));
    return s;
  }],
  // Gmail's Smart Compose in a field, address bars: the rest of the word is put behind what was typed
  ["the rest of the word is proposed in the field itself", async () => {
    const s = page(`<input id="n" aria-label="City">`);
    s.server.on("GET", "/api/complete", ({ url }) => ({ latency: 60, body: { word: "berlin".startsWith(url.searchParams.get("q")!) ? "berlin" : url.searchParams.get("q") } }));
    on("#n", "input", () => { const q = val("#n"); void get(s, `/api/complete?q=${q}`).then((x) => val("#n") === q && set("#n", x.word)); });
    $("#n").focus();
    for (const v of ["b", "be", "ber", "berg"]) (set("#n", v), $("#n").dispatchEvent(new Event("input", o)), await s.clock.advance(140));
    return s;
  }],
  // Slack, Notion: a command at the start of the line becomes something else
  ["a command turns into a heading, the line is empty again", async () => {
    const s = page(`<h2></h2>${NOTE}`);
    autosave(s, 200, 100);
    on("#n", "input", () => val("#n") === "/heading " && (set("#n", ""), ($("h2").textContent = "Heading")));
    await write(s, "#n", "/heading ", 120);
    return s;
  }],
  // tag fields: a comma ends the word, the word goes to the server
  ["a comma makes a tag of the word, the field is empty for the next", async () => {
    const s = page(`<ul></ul><input id="n" aria-label="Tags">`);
    s.server.on("POST", "/api/tags", { status: 201, latency: 200, body: {} });
    on("#n", "input", () => { const w = val("#n"); if (w.endsWith(",")) ($("ul").insertAdjacentHTML("beforeend", `<li>${w.slice(0, -1)}</li>`), set("#n", ""), void send(s, "POST", "/api/tags", { name: w.slice(0, -1) })); });
    await write(s, "#n", "garden,tools,roses", 70);
    return s;
  }],
  // Zimbra, Outlook on the web with Korean: the field changes under way, the saves go on
  ["Korean, written with an IME while it is saved", async () => {
    const s = page(NOTE);
    autosave(s, 150, 60);
    $("#n").focus();
    for (const v of ["ㅇ", "아", "안", "안ㄴ", "안녀", "안녕"]) (set("#n", v), $("#n").dispatchEvent(new Event("input", o)), await s.clock.advance(200));
    return s;
  }],
]);

quiet("focus-lost: the next letter is not lost", [
  // Wise, banks: six fields for a code
  ["a code in six fields", async () => {
    const s = page(`<form>${`<input name="d" maxlength="1" aria-label="Digit">`.repeat(6)}</form>`);
    on("form", "input", (e) => void ((e.target as Element).nextElementSibling as HTMLElement | null)?.focus());
    await write(s, "input", "481920");
    return s;
  }],
  // Algolia DocSearch: the small field makes way for the large one, which has the letter and the focus
  ["search: the first letter opens the large search", async () => {
    const s = page(`<header><input name="q" placeholder="Search"></header><main></main>`);
    on("header input", "input", () => { const v = val("header input"); $("header").innerHTML = ""; $("main").innerHTML = `<input name="q" placeholder="Search">`; set("main input", v); $("main input").focus(); });
    await write(s, "header input", "lamp");
    expect(val("main input")).toBe("lamp");
    return s;
  }],
  // htmx and Turbo put a part of the page in anew and give the focus back to the field with the same id
  ["htmx: the form comes anew from the server, the focus is given back", async () => {
    const s = page(`<div id="f"><input id="q" name="q"></div>`);
    s.server.on("GET", "/form", { latency: 20, body: "ok" });
    on("#f", "input", () => void s.fetch("/form").then(() => { const v = val("#q"); $("#f").innerHTML = `<input id="q" name="q">`; set("#q", v); $("#q").focus(); }));
    await write(s, "#q", "tulips", 120);
    expect(val("#q")).toBe("tulips");
    return s;
  }],
  // Duolingo, quizzes: the right word closes the question
  ["quiz: the right word is locked, and one letter too many is typed", async () => {
    const s = page(`<p>la cerise</p><div id="a"><input name="answer" aria-label="Answer"></div>`);
    on("#a", "input", () => val("#a input") === "cherry" && ($("#a").innerHTML = `<input name="answer" aria-label="Answer" value="cherry" readonly>`));
    await write(s, "#a input", "cherryy", 100);
    return s;
  }],
  // point-of-sale screens, Netflix on a television: the page itself listens to the keys
  ["till: the page takes the letters wherever the focus is", async () => {
    const s = page(`<div id="a"><input name="find" aria-label="Find"></div>`);
    let text = "";
    const draw = () => (($("#a").innerHTML = `<input name="find" aria-label="Find">`), set("#a input", text));
    on("#a", "input", () => ((text = val("#a input")), draw()));
    on(document, "keydown", (e) => { const k = (e as KeyboardEvent).key; if (document.activeElement === document.body && k.length === 1) ((text += k), draw()); });
    await write(s, "#a input", "coffee", 120);
    expect(val("#a input")).toBe("coffee");
    return s;
  }],
  // Trello: a card is made, the field goes; then a key for the page (N, new card)
  ["the field closes when the word is known, then a key for the page", async () => {
    const s = page(`<div id="a"><input name="label" aria-label="Label"></div><p></p>`);
    on("#a", "input", () => val("#a input") === "urg" && (($("p").textContent = "urgent"), $("#a input").remove()));
    await write(s, "#a input", "urgn", 100);
    return s;
  }],
]);

// ------------------------------------------------------------------------------------------------------ fields-linked

/** Types behind what the field holds. */
const add = (s: P, q: string | Element, text: string) => {
  const el = (typeof q === "string" ? $(q) : q) as HTMLInputElement;
  el.focus();
  return keys(text, () => s.clock.advance(90));
};
const inputs = () => Array.from(document.querySelectorAll<HTMLInputElement>("input,textarea"));
quiet("fields-linked: two fields for one thing", [
  // Airtable, Notion: a row of the table and the same record opened beside it
  ["table: the record is opened from its row, both show one name", async () => {
    const s = page(`<table><tr><td><input class="n" name="name" aria-label="Name"></td><td><button id="open">Open</button></td></tr></table>`);
    on("#open", "click", () => {
      document.body.insertAdjacentHTML("beforeend", `<div role="dialog"><h2>Contact</h2><input class="n" name="name" aria-label="Name"><input name="phone" aria-label="Phone"></div>`);
      set("[role=dialog] .n", val("table .n"));
    });
    on(document, "input", (e) => { const t = e.target as HTMLInputElement; if (t.matches(".n")) for (const x of Array.from(document.querySelectorAll<HTMLInputElement>(".n"))) if (x !== t) x.value = t.value; });
    await add(s, "table .n", "Bea");
    await click(s, "#open");
    await add(s, "[role=dialog] .n", " Holt");
    expect(val("table .n")).toBe("Bea Holt");
    return s;
  }],
  // eBay, Booking: the search in the head of the page and the one above the results
  ["search: the field in the header and the one above the results", async () => {
    const box = `<input type="search" name="q" placeholder="Search">`;
    const s = page(`<header><form>${box}</form></header><main><h1>Welcome</h1></main>`);
    on("header form", "submit", (e) => { e.preventDefault(); $("main").innerHTML = `<h1>Results</h1>${box}<ul><li>Lamp</li></ul>`; set("main input", val("header input")); });
    on(document, "input", (e) => { for (const x of inputs()) x.value = (e.target as HTMLInputElement).value; });
    await add(s, "header input", "lamp");
    enter("header input");
    await s.clock.advance(1000);
    await add(s, "main input", " oak");
    expect(val("header input")).toBe("lamp oak");
    return s;
  }],
  // DocuSign templates, Juro: one name of the contract stands in every clause that needs it
  ["contract: a clause is added that has the tenant's name as well", async () => {
    const name = `<input data-v="tenant" name="tenant" aria-label="Tenant">`;
    const s = page(`<article><p>Between the owner and ${name}</p></article><button id="add">Add clause: pets</button>`);
    on("#add", "click", () => ($("article").insertAdjacentHTML("beforeend", `<p>The dog of ${name} may stay.</p>`), set("p:last-child input", val("p input"))));
    on("article", "input", (e) => { for (const x of inputs()) x.value = (e.target as HTMLInputElement).value; });
    await add(s, "p input", "Ana");
    await click(s, "#add");
    await add(s, "p:last-child input", " Lopez");
    return s;
  }],
  // Google Docs, Canva: what is written at the top of a page stands on all of them
  ["document: the line at the top of each page is the same on all", async () => {
    const top = `<textarea name="header" aria-label="Header"></textarea>`;
    const s = page(`<div class="page">${top}</div><button id="add">New page</button>`);
    on("#add", "click", () => ($("#add").insertAdjacentHTML("beforebegin", `<div class="page">${top}</div>`), (inputs()[1].value = inputs()[0].value)));
    on(document, "input", (e) => { for (const x of inputs()) x.value = (e.target as HTMLInputElement).value; });
    await add(s, inputs()[0], "Report");
    await click(s, "#add");
    await add(s, inputs()[1], " 2026");
    return s;
  }],
  // react-hook-form's useFieldArray: each row has its own
  ["guests: every row has its own name", async () => {
    const row = `<fieldset><input name="name" aria-label="Name"></fieldset>`;
    const s = page(`<form>${row}<button type="button" id="add">Add guest</button></form>`);
    on("#add", "click", () => $("#add").insertAdjacentHTML("beforebegin", row));
    await add(s, inputs()[0], "Marta");
    await click(s, "#add");
    await add(s, inputs()[1], "Henrik");
    return s;
  }],
  // checkouts: the billing address follows for as long as the box is ticked
  ["address: the same for the bill, as the box says", async () => {
    const s = page(`<form><section><input name="street" aria-label="Street"></section><label><input type="checkbox" id="same" checked> Use it for the bill too</label></form>`);
    on("#same", "click", () => $("form").insertAdjacentHTML("beforeend", `<section id="bill"><input name="street" aria-label="Street"></section>`));
    await add(s, "section input", "Hill 3");
    press("#same");
    $<HTMLInputElement>("#same").checked = false;
    await s.clock.advance(800);
    await add(s, "#bill input", "Dock 12");
    return s;
  }],
  // Contentful: a second language begins as a copy
  ["two languages: the German title begins as the English one", async () => {
    const s = page(`<div><input name="title" aria-label="Title"></div><button id="de">Add German</button>`);
    on("#de", "click", () => ($("#de").insertAdjacentHTML("beforebegin", `<div id="d"><input name="title" aria-label="Title"></div>`), set("#d input", val("input"))));
    await add(s, "input", "Garden");
    await click(s, "#de");
    await add(s, "#d input", " im Mai");
    return s;
  }],
]);

// ---------------------------------------------------------------------------------------------------- old-choice-sent

/** Pages of things that are opened one after the other; the list makes way for the one that is open. */
const things = (kind: string, all: Record<string, object>, show: (x: any) => string, frame: (main: string) => string): P => {
  const list = `<ul>${Object.entries(all).map(([id, x]) => `<li><button data-id="${id}">${(x as { title: string }).title}</button></li>`).join("")}</ul>`;
  const s = page(frame(list));
  for (const [id, x] of Object.entries(all)) s.server.on("GET", `/api/${kind}/${id}`, { body: x });
  on("main", "click", (e) => {
    const b = (e.target as Element).closest<HTMLElement>("[data-id]");
    if (b) void get(s, `/api/${kind}/${b.dataset.id}`).then((x) => ($("main").innerHTML = `<button id="back">All</button>${show(x)}`));
    if ((e.target as Element).id === "back") $("main").innerHTML = list;
  });
  return s;
};
quiet("old-choice-sent: the first one is meant", [
  // Calendly, Treatwell: the pick stands beside the days, and stays while the visitor looks at another day
  ["hairdresser: Thursday 10:30 is picked, Friday is only looked at", async () => {
    const s = page(`<nav><button id="thu">Thursday</button><button id="fri">Friday</button></nav><div id="slots"></div><aside><p id="pick"></p><button id="book">Book</button></aside>`);
    s.server.on("GET", "/api/slots", ({ url }) => ({ body: ["10:30", "11:15"].map((time) => ({ id: `${url.searchParams.get("day")}-${time.replace(":", "")}`, time, free: true })) })).on("POST", "/api/bookings", { status: 201, body: {} });
    let pick: { id: string };
    for (const [d, name] of [["thu", "Thursday"], ["fri", "Friday"]]) on(`#${d}`, "click", () => void get(s, `/api/slots?day=${d}`).then((l: { id: string; time: string }[]) => {
      $("#slots").innerHTML = l.map((x) => `<button data-t="${x.time}">${x.time}</button>`).join("");
      for (const x of l) $(`[data-t="${x.time}"]`).onclick = () => ((pick = x), ($("#pick").textContent = `Your pick: ${name}, 4 June, ${x.time}`), ($("#book").textContent = `Book ${x.time}`));
    }));
    on("#book", "click", () => void send(s, "POST", "/api/bookings", { slot: pick.id }));
    for (const q of ["#thu", `[data-t="10:30"]`, "#fri", "#book"]) await click(s, q);
    return s;
  }],
  // Slack, Discourse: an answer belongs to the first message of its thread; the second answer does not say which that is
  ["thread: an answer goes to the message that began it", async () => {
    const s = page(`<ol><li><a id="m1">Who has the key?</a></li><li><a id="m2">Re: Who has the key?</a></li></ol><section><p></p><button id="reply">Reply</button></section>`);
    const all: Record<string, object> = { 3101: { id: 3101, text: "Ana needs the key today" }, 3107: { id: 3107, text: "Olaf put it on the shelf" } };
    s.server.on("POST", "/api/replies", { status: 201, body: {} });
    for (const [q, id] of [["#m1", "3101"], ["#m2", "3107"]]) (s.server.on("GET", `/api/messages/${id}`, { body: all[id] }), on(q, "click", () => void get(s, `/api/messages/${id}`).then((x) => ($("section p").textContent = x.text))));
    on("#reply", "click", () => void send(s, "POST", "/api/replies", { thread: 3101, text: "Thanks" }));
    for (const q of ["#m1", "#m2", "#reply"]) await click(s, q);
    return s;
  }],
  // Harvest, Toggl: the clock in the head of the page goes on while another task is read
  ["clock: it runs for the first task while the second one is read", async () => {
    const s = things("tasks", { 1042: { id: 1042, title: "Paint the fence", text: "Two coats of green" }, 1038: { id: 1038, title: "Mow the lawn", text: "Mind the hedgehog" } }, (x) => `<h1>${x.title}</h1><p>${x.text}</p><button id="start" data-n="${x.id}">Start the clock</button>`, (m) => `<header><span id="c"></span><button id="stop" hidden>Stop</button></header><main>${m}</main>`);
    s.server.on("POST", "/api/clock", { status: 201, body: {} }).on("POST", "/api/clock/stop", { body: {} });
    let task = 0;
    on("main", "click", (e) => { const t = e.target as HTMLElement; if (t.id === "start") ((task = +t.dataset.n!), ($("#c").textContent = "0:00"), ($("#stop").hidden = false), void send(s, "POST", "/api/clock", { task })); });
    on("#stop", "click", () => void send(s, "POST", "/api/clock/stop", { task }));
    for (const q of [`[data-id="1042"]`, "#start", "#back", `[data-id="1038"]`, "#stop"]) await click(s, q);
    return s;
  }],
  // Gmail: an answer in a window of its own, while another mail is read
  ["mail: the answer to the first one is sent while the second one is open", async () => {
    const s = things("mails", { 1042: { id: 1042, title: "Key", text: "Who has the key?" }, 1038: { id: 1038, title: "Rent", text: "Due on the 3rd" } }, (x) => `<h1>${x.title}</h1><p>${x.text}</p><button id="re" data-n="${x.id}">Reply</button>`, (m) => `<main>${m}</main><aside hidden><b>Your answer</b><input id="to" aria-label="To"><textarea aria-label="Text"></textarea><button id="send">Send</button></aside>`);
    s.server.on("POST", "/api/answers", { status: 201, body: {} });
    let mail = 0;
    on("main", "click", (e) => { const t = e.target as HTMLElement; if (t.id === "re") ((mail = +t.dataset.n!), ($("aside").hidden = false), set("#to", "ana@post.example")); });
    on("#send", "click", () => void send(s, "POST", "/api/answers", { mail, text: val("textarea") }));
    await click(s, `[data-id="1042"]`);
    await click(s, "#re");
    await add(s, "textarea", "I have it");
    for (const q of ["#back", `[data-id="1038"]`, "#send"]) await click(s, q);
    return s;
  }],
  // Pocket Casts, Spotify on a phone: the small player shows the picture only
  ["podcast: the first one plays while the second one is looked at", async () => {
    const s = things("episodes", { 101: { id: 101, title: "The lighthouse", text: "A keeper and his cat" }, 102: { id: 102, title: "The ferry", text: "Forty years on deck" } }, (x) => `<h1>${x.title}</h1><p>${x.text}</p><button id="play" data-n="${x.id}">Play</button>`, (m) => `<main>${m}</main><footer hidden><img alt="The lighthouse"><button id="pause" aria-label="Pause"></button></footer>`);
    s.server.on("PUT", "/api/progress", { body: {} });
    let now = 0;
    on("main", "click", (e) => { const t = e.target as HTMLElement; if (t.id === "play") ((now = +t.dataset.n!), ($("footer").hidden = false)); });
    on("#pause", "click", () => void send(s, "PUT", "/api/progress", { episode: now, at: 63 }));
    for (const q of [`[data-id="101"]`, "#play", "#back", `[data-id="102"]`, "#pause"]) await click(s, q);
    return s;
  }],
  // Finder, Google Drive: cut in one folder, pasted in the next
  ["files: cut in one folder, pasted in another", async () => {
    const s = things("folders", { 12: { id: 12, title: "Taxes", text: "receipt-7781.pdf" }, 31: { id: 31, title: "Done", text: "nothing in here" } }, (x) => `<h1>${x.title}</h1><p>${x.text}</p><button id="cut">Cut</button><button id="paste" data-n="${x.id}">Paste</button>`, (m) => `<main>${m}</main>`);
    s.server.on("POST", "/api/files/7781/move", { body: {} });
    on("main", "click", (e) => { const t = e.target as HTMLElement; if (t.id === "paste") void send(s, "POST", "/api/files/7781/move", { from: 12, to: +t.dataset.n! }); });
    for (const q of [`[data-id="12"]`, "#cut", "#back", `[data-id="31"]`, "#paste"]) await click(s, q);
    return s;
  }],
  // Shopify's admin: the order that is open is the one that is paid back
  ["orders: the one that is open is meant", async () => {
    const s = things("orders", { 1042: { id: 1042, title: "Order 1042", text: "Desk lamp" }, 1038: { id: 1038, title: "Order 1038", text: "Garden hose" } }, (x) => `<h1>${x.title}</h1><p>${x.text}</p><button id="r" data-n="${x.id}">Refund</button>`, (m) => `<main>${m}</main>`);
    s.server.on("POST", "/api/refunds", { status: 201, body: {} });
    on("main", "click", (e) => { const t = e.target as HTMLElement; if (t.id === "r") void send(s, "POST", "/api/refunds", { order: +t.dataset.n! }); });
    for (const q of [`[data-id="1042"]`, "#back", `[data-id="1038"]`, "#r"]) await click(s, q);
    return s;
  }],
  // LaunchDarkly, Growthbook: every row has a Pause of its own
  ...["the list is drawn anew at every poll", "the last read of one row failed"].map((how): Case => [`experiments: Pause in a row is about that row; ${how}`, async () => {
    const rows = [{ id: 62, name: "Annual plan preselected" }, { id: 61, name: "Checkout button colour" }];
    const s = page(`<ul id="l"></ul><section id="d"></section>`);
    const redraw = how.startsWith("the list");
    const draw = () => ($("#l").innerHTML = rows.map((r) => `<li><button class="n" data-id="${r.id}">${r.name}</button> <button class="p" data-id="${r.id}">Pause</button></li>`).join(""));
    let down = false;
    for (const r of rows) s.server.on("GET", `/api/experiments/${r.id}`, () => (down ? { status: 503, body: {} } : { body: { ...r, metric: `Metric of ${r.name}` } })).on("PATCH", `/api/experiments/${r.id}`, { body: r });
    on("#l", "click", (e) => {
      const b = (e.target as Element).closest("button") as HTMLElement;
      const url = `/api/experiments/${b.dataset.id}`;
      if (b.className === "p") void send(s, "PATCH", url, { status: "paused" });
      else void s.fetch(url).then((r) => r.ok && r.json().then((x) => ($("#d").textContent = x.metric)));
    });
    draw();
    await s.clock.advance(500);
    down = !redraw;
    await click(s, `.n[data-id="62"]`);
    down = false;
    await click(s, `.n[data-id="61"]`);
    if (redraw) draw();
    await click(s, `.p[data-id="62"]`, 3000);
    expect(sent(s)).toEqual(["PATCH /api/experiments/62"]);
    return s;
  }]),
  // Fastmail, a shop on a phone: one view at a time, and a button above it that is about what was done in the one before
  ...[["mail: a draft of the first one is gone on with", "back", "All mails", "Go on with your draft"], ["shop: the first one is in the basket", "add", "Add to basket", "Check out"]].map(([name, id, close, above]): Case => [`${name}, while the second one is open`, async () => {
    const list = `<p><button data-id="1042">Look</button></p><p><button data-id="1038">Look</button></p>`;
    const s = page(`<header><button id="above">${above}</button></header><main>${list}</main>`);
    for (const n of ["1042", "1038"]) s.server.on("GET", `/api/things/${n}`, { body: { id: +n, text: n === "1042" ? "Desk lamp" : "Garden hose" } });
    s.server.on("POST", "/api/next", { status: 201, body: {} });
    on("main", "click", (e) => { const b = e.target as HTMLElement; if (b.id === id) $("main").innerHTML = list; else if (b.dataset.id) void get(s, `/api/things/${b.dataset.id}`).then((x) => ($("main").innerHTML = `<button id="${id}">${close}</button><p>${x.text}</p>`)); });
    on("#above", "click", () => void send(s, "POST", "/api/next", { thing: 1042 }));
    for (const q of [`[data-id="1042"]`, `#${id}`, `[data-id="1038"]`, "#above"]) await click(s, q);
    expect(sent(s)).toEqual(["POST /api/next"]);
    return s;
  }]),
]);

// ----------------------------------------------------------------------------------------------------- choice-ignored

const items = (l: string[]) => l.map((x) => `<li>${x}</li>`).join("");
/** Two entries in a list, and what the page shows of the one that is picked. */
const picks = async (names: [string, string], load: (s: P, id: string, first: boolean) => unknown, main: string, tabs = false): Promise<P> => {
  const s = page(`<nav ${tabs ? `role="tablist"` : ""}>${names.map((n, i) => `<button ${tabs ? `role="tab" aria-selected="${!i}"` : ""} id="${n.toLowerCase()}">${n}</button>`).join("")}</nav><main>${main}</main>`);
  for (const n of names) on(`#${n.toLowerCase()}`, "click", () => { if (tabs) for (const t of Array.from(document.querySelectorAll("[role=tab]"))) t.setAttribute("aria-selected", String(t.textContent === n)); load(s, n.toLowerCase(), false); });
  load(s, names[0].toLowerCase(), true);
  await s.clock.advance(3000);
  await click(s, `#${names[1].toLowerCase()}`, 8000);
  return s;
};
quiet("choice-ignored: what stays on the page is right for the new one as well", [
  // weather services: pollen is measured for a whole region, and both towns are in it
  ["weather: two towns of one region, its pollen stay", () =>
    picks(["Leeds", "Bradford"], (s, id) => {
      s.server.on("GET", "/api/weather", ({ url }) => ({ body: { region: "north", text: url.searchParams.get("city") === "leeds" ? "Rain until noon" : "Dry, some wind", degrees: url.searchParams.get("city") === "leeds" ? 11 : 13 } }));
      s.server.on("GET", "/api/pollen", { body: { region: "north", list: ["Birch: high", "Alder: low"] } });
      void get(s, `/api/weather?city=${id}`).then((x) => {
        $("#w").textContent = x.text;
        if ($("#p").dataset.region !== x.region) void get(s, `/api/pollen?city=${id}`).then((p) => (($("#p").innerHTML = items(p.list)), ($("#p").dataset.region = p.region)));
      });
    }, `<h2 id="w"></h2><ul id="p"></ul>`)],
  // Zalando, Nike: the colours of one shoe share their reviews
  ["shoe: another colour, the same reviews", () =>
    picks(["Navy", "Rust"], (s, id) => {
      const no = id === "navy" ? 2201 : 2202;
      s.server.on("GET", `/api/variants/${no}`, { body: { shoe: "runner", name: `Runner, ${id}`, stock: id === "navy" ? "12 pairs left" : "Only 3 pairs left" } }).on("GET", "/api/variants/2201/reviews", { body: [{ text: "Light and quick" }, { text: "Runs a bit small" }] });
      void get(s, `/api/variants/${no}`).then((x) => {
        $("h2").textContent = x.name;
        $("#stock").textContent = x.stock;
        if ($("#r").dataset.shoe !== x.shoe) void get(s, `/api/variants/${no}/reviews`).then((l: { text: string }[]) => (($("#r").innerHTML = items(l.map((y) => y.text))), ($("#r").dataset.shoe = x.shoe)));
      });
    }, `<h2></h2><p id="stock"></p><ul id="r"></ul>`)],
  // Uber Eats: everything came with the first answer, the tab filters it
  ["menu: all of it was there, the tab shows a part", () =>
    picks(["Starters", "Desserts"], (s, id, first) => {
      const menu = { starters: ["Tomato soup", "Green salad"], desserts: ["Lemon tart", "Plum cake"] } as Record<string, string[]>;
      s.server.on("GET", "/api/menu", { body: menu });
      if (first) void get(s, "/api/menu?open=starters").then((m) => ($("ul").innerHTML = items(m[id])));
      else $("ul").innerHTML = items(menu[id]);
    }, `<ul></ul>`, true)],
  // Revolut: another account, the same news from the bank
  ["bank: another account, the same news", () =>
    picks(["Savings", "Joint"], (s, id, first) => {
      s.server.on("GET", "/api/balance", ({ url }) => ({ body: { text: url.searchParams.get("account") === "savings" ? "1,204.50 € on savings" : "311.20 € for both of you" } })).on("GET", "/api/news", { body: [{ text: "Cards work in Norway again" }, { text: "New rates from June" }] });
      void get(s, `/api/balance?account=${id}`).then((x) => ($("h2").textContent = x.text));
      if (first) void get(s, "/api/news").then((l: { text: string }[]) => ($("ul").innerHTML = items(l.map((x) => x.text))));
    }, `<h2></h2><ul></ul>`)],
  // SWR and TanStack Query: what is in the cache is shown at once, and asked for again in the back
  ["teams: the second one comes from the cache at once", () => {
    const team = { blue: ["Ana Lopez", "Bo Winther"], green: ["Marta Holt", "Henrik Lund"] } as Record<string, string[]>;
    return picks(["Blue", "Green"], (s, id, first) => {
      for (const t of ["blue", "green"]) s.server.on("GET", `/api/teams/${t}`, { latency: 900, body: team[t].map((name) => ({ name })) });
      const show = (x: string) => void get(s, `/api/teams/${x}`).then((l: { name: string }[]) => ($("ul").innerHTML = items(l.map((p) => p.name))));
      if (first) void get(s, "/api/teams/green");
      else $("ul").innerHTML = items(team[id]);
      show(id);
    }, `<ul></ul>`);
  }],
  // comparison sites: the first one stays on purpose, beside the second
  ["compare: the first phone stays beside the second", () =>
    picks(["Alpha", "Omega"], (s, id) => {
      const about = { alpha: ["6.1 inch screen", "Lasts 21 hours"], omega: ["6.7 inch screen", "Lasts 26 hours"] } as Record<string, string[]>;
      s.server.on("GET", `/api/phones/${id}`, { body: about[id] }).on("GET", `/api/phones/${id}/price`, { body: { text: id === "alpha" ? "from 499 €" : "from 649 €" } });
      const box = document.createElement("section");
      $("main").append(box);
      void get(s, `/api/phones/${id}`).then((l) => box.insertAdjacentHTML("beforeend", `<ul>${items(l)}</ul>`));
      void get(s, `/api/phones/${id}/price`).then((x) => box.insertAdjacentHTML("beforeend", `<b>${x.text}</b>`));
    }, "")],
  // TanStack Query: the open tab is pressed again, and the next one comes out of the cache
  ["walks: the open tab is pressed again, and the next one comes out of the cache", async () => {
    const s = page(`<section><nav role="tablist"><button role="tab" id="about">About</button><button role="tab" id="trips">Trips</button></nav><div id="p"></div></section>`);
    s.server.on("GET", "/api/trips", { body: [{ name: "Sunday walk" }, { name: "Dog group" }] });
    let kept: { name: string }[] = [];
    const show = (t: string) => {
      const d = document.createElement("div");
      d.id = "p";
      d.innerHTML = t === "trips" ? kept.map((x) => `<p>${x.name}</p>`).join("") : `<p>Four miles, mostly flat</p>`;
      $("#p").replaceWith(d);
    };
    void get(s, "/api/trips?of=trips").then((x) => ((kept = x), show("trips")));
    for (const t of ["about", "trips"]) on(`#${t}`, "click", () => show(t));
    await s.clock.advance(3000);
    await click(s, "#about");
    await click(s, "#trips", 6000);
    return s;
  }],
  // dashboards (Linear, Harvest): three panels are asked for again, the token had run out for one
  ["dashboard: Refresh all asks for three panels again, one of them twice", async () => {
    const all: Record<string, string[]> = { projects: ["Harbour bridge", "Town hall"], invoices: ["Invoice for March", "Invoice for April"], notifications: ["Ana left a comment", "Bo joined the team"] };
    const s = page(`<button id="r">Refresh all</button>${Object.keys(all).map((k) => `<ul id="${k}"></ul>`).join("")}`);
    let old = false;
    for (const k of Object.keys(all)) s.server.on("GET", `/api/${k}`, () => (old ? { status: 401, body: {} } : { body: all[k].map((name) => ({ name })) }));
    const load = (k: string): Promise<unknown> => s.fetch(`/api/${k}`).then((r) => (r.status === 401 ? ((old = false), load(k)) : r.json().then((x: { name: string }[]) => ($(`#${k}`).innerHTML = items(x.map((n) => n.name))))));
    const go = () => Object.keys(all).forEach((k) => void load(k));
    on("#r", "click", go);
    go();
    await s.clock.advance(4000);
    old = true;
    await click(s, "#r", 8000);
    return s;
  }],
  // Fastmail, Reddit, Linear: everything was fetched with the first tab's name, the others filter or sort it where it is
  ...([["All and Unread, and all are unread", "All", "Unread", "filter=all"], ["Newest and Oldest, and there is one", "Newest", "Oldest", "sort=newest"], ["Everybody and Mine, and all are mine", "Everybody", "Mine", "of=everybody"]] as const).map(([name, a, b, q], i): Case => [`mail: ${name}`, () => {
    const mails = [{ id: 1, title: "Rent for May", text: "It is due on the third", read: false }, { id: 2, title: "Choir on Friday", text: "Bring the blue book", read: false }].slice(0, i === 1 ? 1 : 2);
    let all: typeof mails = [];
    const draw = (l: typeof mails) => { const html = items(l.map((x) => `<b>${x.title}</b><p>${x.text}</p>`)); if ($("ul").innerHTML !== html) $("ul").innerHTML = html; };
    return picks([a, b], (s, id, first) => {
      s.server.on("GET", "/api/mails", { body: mails });
      if (first) void get(s, `/api/mails?${q}`).then((l) => draw((all = l)));
      else draw(id === "unread" ? all.filter((x) => !x.read) : id === "oldest" ? [...all].reverse() : all);
    }, `<ul></ul>`, true);
  }]),
]);
