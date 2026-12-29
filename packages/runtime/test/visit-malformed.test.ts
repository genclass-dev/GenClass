// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { $, done, on, press, says, type, visit, type VisitPage } from "./visit-page.js";

afterEach(done);

const post = (s: VisitPage, url: string, body: unknown) => s.fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);
const page = `<h1>Rooms</h1><button id="b">Show rooms</button><p id="p"></p>`;
/** A page with one button, and what it does. */
async function app(act: (s: VisitPage) => unknown, html = page, before?: (s: VisitPage) => unknown): Promise<VisitPage> {
  const s = visit(html);
  s.server.on("GET", "/api/rooms", ({ url }) => (/undefined|null|NaN|object/.test(url.search) ? { status: 400, body: { error: "bad" } } : { body: [1] }));
  s.server.on("POST", "/api/rooms", { body: { ok: true } });
  on("#b", "click", () => void act(s));
  await before?.(s);
  press("#b");
  await s.clock.advance(3000);
  return s;
}

describe("request-malformed: a request holds what no app means to send", () => {
  it("the event of the press is taken for the day (a handler that is passed on as it is)", async () => {
    const s = await app((s) => s.fetch("/api/rooms?day=[object MouseEvent]"));
    expect(s.kinds()).toEqual(["request-malformed"]);
    expect(s.found[0].message).toContain(`button "Show rooms" sent GET /api/rooms with "[object MouseEvent]" as "day"`);
  });
  it("an object in an address or a form, also when the server takes it", async () => {
    for (const act of [
      (s: VisitPage) => s.fetch(`/api/rooms/${encodeURIComponent(String({}))}`),
      (s: VisitPage) => s.fetch("/api/rooms", { method: "POST", body: new URLSearchParams({ room: String({}) }) }),
      (s: VisitPage) => post(s, "/api/rooms", { room: `room-${{}}` }),
    ]) {
      const s = await app(act);
      expect(s.kinds()).toEqual(["request-malformed"]);
      done();
    }
  });
  it("a value that is missing: refused by the server, or made of several in a body", async () => {
    const a = await app((s) => s.fetch(`/api/rooms?day=${undefined}`));
    expect(a.found.map((f) => f.message).join()).toContain(`with "undefined" as "day"`);
    done();
    const b = await app((s) => s.fetch(`/api/rooms/${undefined}/beds`));
    expect(b.kinds()).toEqual(["request-malformed"]);
    done();
    const d = await app((s) => (s.server.on("POST", "/api/form", { status: 422, body: {} }), s.fetch("/api/form", { method: "POST", body: new URLSearchParams({ price: String(NaN) }) })));
    expect(d.found[0].message).toContain(`with "NaN" as "price"`);
    done();
    const c = await app((s) => post(s, "/api/rooms", { until: null, from: `${NaN}-${NaN}-${NaN}`, name: "Ana Lopez" }));
    expect(c.found[0].message).toContain(`with "NaN" as "from"`);
    expect(says(c, "Ana Lopez")).toEqual([]);
    done();
    const e = await app((s) => (s.server.on("POST", "/api/refused", { status: 400, body: {} }), post(s, "/api/refused", { room: String(undefined) })));
    expect(e.found[0].message).toContain(`with "undefined" as "room"`);
    done();
    const f = await app((s) => post(s, "/api/rooms", { from: String(new Date("x")) }));
    expect(f.found[0].message).toContain(`with "Invalid Date" as "from"`);
  });

  const fine: [string, () => Promise<VisitPage>][] = [
    ["a parameter that is left out in a clumsy way, and the server knows", () => app((s) => (s.server.on("GET", "/api/list", { body: [1] }), s.fetch("/api/list?cursor=undefined&tag=null")))],
    ["a word in a form that is refused for something else", () => app((s) => (s.server.on("POST", "/api/form", { status: 422, body: { title: "is missing" } }), s.fetch("/api/form", { method: "POST", body: new URLSearchParams({ title: "", parent: "null", tag: "undefined" }) })))],
    ["a report about such a bug is saved again", () => app((s) => post(s, "/api/rooms", { title: "[object Object] in the cart", text: "It says [object Object] there", code: "let x=undefined" }))],
    ["one word in JSON that the server takes", () => app((s) => post(s, "/api/rooms", { max: "NaN", tag: "undefined" }))],
    ["null in JSON is a value", () => app((s) => post(s, "/api/rooms", { until: null, days: [null] }))],
    ["a word that only begins like one", () => app((s) => s.fetch("/api/rooms?q=nullable&r=NaNcy&s=undefined-behaviour"))],
    ["the visitor searched for it", () => app((s) => s.fetch(`/api/rooms?q=${($("#q") as HTMLInputElement).value}`), `<input id="q">${page}`, () => type("#q", "null"))],
    ["a quiz about the language: the answer is the word", () => app((s) => post(s, "/api/rooms", { answer: "undefined" }), `<h1>typeof x</h1><ul><li>number</li><li>undefined</li></ul>${page}`)],
    ["a button that names it", () => app((s) => s.fetch("/api/rooms?q=NaN"), `<button id="b">Search for "NaN"</button>`)],
    ["a counter of somebody else's", () => app((s) => s.fetch("https://stats.example.org/hit?ref=undefined&x=[object Object]"))],
    ["a report of an error", () => app((s) => (s.rt.env.events.push(s.clock.now(), "error", "TypeError"), post(s, "/api/rooms", { message: "undefined" })))],
    ["who asks is not known (401), or the server has too much to do (429)", async () => {
      for (const status of [401, 403, 429, 500]) {
        const s = await app((s) => (s.server.on("GET", "/api/me", { status, body: {} }), s.fetch("/api/me?team=undefined")));
        if (s.found.length || status === 500) return s;
        done();
      }
      throw new Error("never");
    }],
    ["a JSON body that nobody pressed for", async () => {
      const s = visit(page);
      s.server.on("POST", "/api/rooms", { body: {} });
      void post(s, "/api/rooms", { ref: "undefined" });
      await s.clock.advance(3000);
      return s;
    }],
  ];
  it.each(fine)("is quiet: %s", async (_, run) => {
    expect((await run()).found.map((f) => f.message)).toEqual([]);
  });
});
