// What the visits say about why (src/evidence.mjs), and the guard that keeps one visitor's own words out (src/people.mjs).
import { describe, expect, it } from "vitest";
import { began, byChance, justBefore, liesOver, oneMoment, onlyThere, othersPressed, outcome, pressedInIt, whoMet } from "../src/evidence.mjs";
import { withoutPeople } from "../src/people.mjs";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const T0 = Date.parse("2026-12-20T12:00:00.000Z");
const HOUR = 3_600_000;
/** A visit that opens `/` and then /checkout at 10 s, where it stays 20 s. */
function visit(i: number, o: { device?: string; city?: string; at?: number; soft?: boolean; then?: string; ms?: number; label?: string; error?: string } = {}): Any {
  const pages = [{ i: 0, t: 0, ms: 10_000, route: "/" }, { i: 1, t: 10_000, ms: 20_000, route: "/checkout", ...(o.soft ? { soft: 1 } : {}) }, ...(o.then ? [{ i: 2, t: 30_000, ms: 5000, route: o.then }] : [])];
  const label = o.label ?? "Place order";
  const ms = o.ms ?? (o.then ? 35_000 : 30_000);
  const at = o.at ?? T0 + i * HOUR;
  const problems = o.error ? [{ t: 15_200, p: 1, r: "/checkout", k: "error", s: o.error, n: 1 }] : [];
  const steps = [{ t: 0, k: "open", s: "Opened /" }, { t: 10_000, k: "go", s: "Went to /checkout" }, { t: 15_000, k: "click", s: `Clicked “${label}” (button)` }, ...problems.map((p) => ({ t: p.t, k: "error", s: `JavaScript error: ${p.s}` }))];
  return { rec: String(i).padStart(16, "0"), started: new Date(at).toISOString(), lastAt: new Date(at + ms).toISOString(), ended: true, device: o.device ?? "desktop", country: "CA", city: o.city ?? "Toronto", story: { ms, pages, clicks: [{ t: 15_000, p: 1, l: label, g: "button", k: "form > button" }], steps, problems } };
}
const many = (n: number, from: number, o: (i: number) => Any = () => ({})) => Array.from({ length: n }, (_, i) => visit(from + i, o(i)));
/** An item that the visits of `met` had at 15 s. */
const item = (met: Any[], all: Any[], more: Any = {}): Any => ({ title: "x", kind: "failing", tier: "stops", pages: ["/checkout"], look: {}, hit: new Map(met.map((v) => [v.rec, Date.parse(v.started) + 15_000])), open: new Set(all.map((v) => v.rec)), ...more });

describe("what the visits say about why (src/evidence.mjs)", () => {
  it("Fisher's exact test, against values worked out by hand", () => {
    // 3 of 3 against 0 of 3: one way in 20
    expect(byChance(3, 3, 0, 3)).toBeCloseTo(0.05, 10);
    expect(byChance(0, 5, 5, 5)).toBeCloseTo(1, 10);
    // 2 of 2 against 1 of 4: C(3,2)/C(6,2)
    expect(byChance(2, 2, 1, 4)).toBeCloseTo(3 / 15, 10);
  });

  it("who met it is said with the others' number, and only when it is no chance", () => {
    const bad = many(9, 0, () => ({ device: "mobile" }));
    const good = [...many(26, 20), ...many(4, 60, () => ({ device: "mobile" }))];
    expect(whoMet(item(bad, [...bad, ...good]), [...bad, ...good])).toEqual(["all 9 on phones; of the 30 who did not meet it, 4"]);
    // everybody is on a phone: nothing to say
    const phones = many(12, 80, () => ({ device: "mobile" }));
    expect(whoMet(item(bad, [...bad, ...phones]), [...bad, ...phones])).toEqual([]);
    // two people are no pattern
    expect(whoMet(item(bad.slice(0, 2), [...bad.slice(0, 2), ...good]), [...bad.slice(0, 2), ...good])).toEqual([]);
  });

  it("how the page was opened, when both ways are there to compare", () => {
    const bad = many(8, 0);
    const good = many(12, 20, () => ({ soft: true }));
    expect(whoMet(item(bad, [...bad, ...good]), [...bad, ...good])[0]).toBe("all 8 loaded the page itself (its address, a reload or a link); of the 12 who did not meet it, 0");
  });

  it("on some pages of a kind and never on the others: their data decides", () => {
    const at = (i: number, route: string): Any => ({ rec: String(i), started: new Date(T0).toISOString(), story: { pages: [{ t: 0, ms: 5000, route }], clicks: [], steps: [], problems: [] } });
    const bad = [at(1, "/p/oak"), at(2, "/p/elm"), at(3, "/p/oak"), at(4, "/p/elm"), at(5, "/p/oak"), at(6, "/p/elm"), at(7, "/p/oak"), at(8, "/p/elm")];
    const good = Array.from({ length: 18 }, (_, i) => at(20 + i, `/p/lamp-${i % 4}`));
    const x = (pages: string[]) => ({ ...item(bad, bad), pages });
    expect(onlyThere(x(["/p/oak", "/p/elm"]), [...bad, ...good])).toBe("only on 2 pages under /p (oak, elm), to 8 of 8 who opened them, and never on the 4 others there (18 visits): compare their data");
    // nobody opened another one, or it is no page of a kind
    expect(onlyThere(x(["/p/oak", "/p/elm"]), bad)).toBeNull();
    expect(onlyThere(x(["/oak"]), [...bad, ...good])).toBeNull();
    // one in five visits goes wrong, whatever page it is on: the pages it happened on prove nothing
    const luck = Array.from({ length: 40 }, (_, i) => at(100 + i, `/p/lamp-${i % 21}`));
    const unlucky = luck.filter((_, i) => i % 5 === 0);
    expect(onlyThere({ ...item(unlucky, luck), pages: [...new Set(unlucky.map((v: Any) => v.story.pages[0].route))] }, luck)).toBeNull();
  });

  it("what the others pressed there and these never could; not what they had pressed before it", () => {
    const at = (i: number, labels: string[]): Any => ({ rec: String(i), started: new Date(T0).toISOString(), story: { pages: [{ t: 0, ms: 9000, route: "/checkout" }], clicks: labels.map((l, k) => ({ t: 1000 + k * 500, p: 0, g: "button", l })), steps: [], problems: [] } });
    const x = (bad: Any[], all: Any[]) => ({ pages: ["/checkout"], hit: new Map(bad.map((v) => [v.rec, T0 + 3000])), open: new Set(all.map((v) => v.rec)) });
    const good = Array.from({ length: 8 }, (_, i) => at(20 + i, ["Email", "Place order"]));
    const stuck = Array.from({ length: 6 }, (_, i) => at(i, ["Email"]));
    expect(othersPressed(x(stuck, [...stuck, ...good]), [...stuck, ...good])).toEqual({ words: "Place order", met: 0, of: 6, others: 8, all: 8 });
    const sent = Array.from({ length: 6 }, (_, i) => at(i, ["Email", "Place order"]));
    expect(othersPressed(x(sent, [...sent, ...good]), [...sent, ...good])).toBeNull();
  });

  it("a notice they had closed, or thought so", () => {
    const at = (i: number, closed: boolean): Any => ({ rec: String(i), started: new Date(T0).toISOString(), story: { pages: [{ t: 0, ms: 9000, route: "/a" }], clicks: [...(closed ? [{ t: 1000, p: 0, g: "button", l: "Got it", k: "div#notice > button" }] : []), { t: 3000, p: 0, g: "div", l: "", k: "div#notice", d: 1 }], steps: [], problems: [] } });
    const x = (l: Any[]) => ({ look: { key: "div#notice" }, pages: ["/a"], hit: new Map(l.map((v) => [v.rec, T0 + 3000])), open: new Set(l.map((v) => v.rec)) });
    const closed = [at(1, true), at(2, true), at(3, false)];
    expect(pressedInIt(x(closed), closed)).toEqual({ words: "Got it", met: 2, of: 3 });
    const open = [at(1, false), at(2, false), at(3, true)];
    expect(pressedInIt(x(open), open)).toBeNull();
  });

  it("a control pressed where others pressed another one lies over it; one beside it does not", () => {
    const at = (i: number, l: string, k: string, x: number, y: number, w = 390): Any => ({ rec: String(i), started: new Date(T0).toISOString(), story: { pages: [{ t: 0, ms: 9000, route: "/checkout" }], clicks: [{ t: 3000, p: 0, g: "button", l, k, x, y, w }], steps: [], problems: [] } });
    const x = (bad: Any[], all: Any[]) => ({ pages: ["/checkout"], hit: new Map(bad.map((v) => [v.rec, T0 + 3000])), open: new Set(all.map((v) => v.rec)) });
    const order = Array.from({ length: 4 }, (_, i) => at(20 + i, "Place order", "form > button", 90 + i * 50, 1210 + i * 5));
    const bar = (y: number, w = 390) => Array.from({ length: 5 }, (_, i) => at(i, "2 pieces View basket", "body > a", 100 + i * 30, y, w));
    const over = (bad: Any[]) => liesOver(x(bad, [...bad, ...order]), [...bad, ...order]);
    expect(over(bar(1218))).toEqual({ words: "Place order", met: 5, of: 5 });
    // a line under it, and a page of another width
    expect(over(bar(1290))).toBeNull();
    expect(over(bar(1218, 1280))).toBeNull();
  });

  it("what most of them did just before", () => {
    const bad = [...many(4, 0), visit(9, { label: "Other" })];
    expect(justBefore(item(bad, bad), bad)).toEqual({ words: "Clicked “Place order” (button)", count: 4, of: 5, press: { label: "Place order", key: "form > button" } });
    const mixed = [visit(1, { label: "One" }), visit(2, { label: "Two" }), visit(3, { label: "Three" })];
    expect(justBefore(item(mixed, mixed), mixed)).toBeNull();
  });

  it("whether they got any further than the others", () => {
    const bad = [...many(3, 0), visit(5, { then: "/thanks" })];
    const good = [...many(6, 20, () => ({ then: "/thanks" })), visit(40)];
    expect(outcome(item(bad, [...bad, ...good]), [...bad, ...good])).toEqual({ left: 3, met: 4, others: 7, othersLeft: 1, again: 0 });
    // who is still there is not counted
    expect(outcome(item(bad, bad), bad, () => true)).toMatchObject({ met: 0, left: 0 });
  });

  it("when it began: only after enough visits that went well", () => {
    const good = many(12, 0);
    const bad = many(5, 20);
    expect(began(item(bad, [...good, ...bad]), [...good, ...bad])).toMatchObject({ at: T0 + 20 * HOUR + 15_000, before: 12, since: [5, 5] });
    const mixed = [bad[0], ...good, ...bad.slice(1)].map((v, i) => ({ ...v, started: new Date(T0 + i * HOUR).toISOString() }));
    expect(began(item([mixed[0], ...mixed.slice(13)], mixed), mixed)).toBeNull();
  });

  it("one moment seen in several ways is one item, told by the error", () => {
    const l = many(4, 0);
    const error = item(l, l, { kind: "js-error", title: "JavaScript error: x", look: { error: "x" } });
    const dead = item(l, l, { kind: "dead-click", title: '"Place order" does nothing when clicked', look: { label: "Place order" } });
    const other = item(many(4, 50), l, { kind: "dead-click", title: '"Help" does nothing when clicked', look: { label: "Help" } });
    const left = oneMoment([dead, error, other]);
    expect(left.map((x: Any) => x.title)).toEqual(["JavaScript error: x", '"Help" does nothing when clicked']);
    expect(error.same).toMatchObject([{ title: '"Place order" does nothing when clicked', visits: 4 }]);
    // two requests at the same time are two things, and so is a click on plain text
    const ask = (path: string, kind: string) => item(l, l, { kind, title: `${kind} ${path}`, look: { request: { method: "GET", path } } });
    const text = item(l, l, { kind: "dead-click", tier: "looks", title: "text", look: { label: "Free returns" } });
    expect(oneMoment([ask("/api/a", "failing"), ask("/api/b", "slow"), text])).toHaveLength(3);
    expect(oneMoment([ask("/api/a", "failing"), ask("/api/a", "slow")])).toHaveLength(1);
  });
});

describe("what is about one visitor stays out of a brief (src/people.mjs)", () => {
  const code: Any = { files: new Map([["app.tsx", '<p>Signed in as {user.name}</p> <button>Place order</button> throw new Error(`No delivery address for ${name}`)']]) };
  const said = (v: Any) => withoutPeople([v], code)[0].story;

  it("a name on a button goes, the words of the code stay", () => {
    const s = said(visit(1, { label: "Signed in as Ada Lovelace" }));
    expect(s.clicks[0].l).toBe("Signed in as …");
    expect(s.steps[2].s).toBe("Clicked “Signed in as …” (button)");
    // nothing left: the control goes by its place in the page
    expect(said(visit(1, { label: "Ada Lovelace" })).clicks[0]).toMatchObject({ l: "", k: "form > button" });
    expect(said(visit(1)).clicks[0].l).toBe("Place order");
  });

  it("the page's own data stays when people in different places saw it, and one person coming back is not that", () => {
    const labels = (cities: string[]) => withoutPeople(cities.map((city, i) => visit(i, { label: "Blue mug", city })), null).map((v: Any) => v.story.clicks[0].l);
    expect(labels(["Toronto", "Austin", "Boston"])).toEqual(["Blue mug", "Blue mug", "Blue mug"]);
    expect(labels(["Toronto", "Toronto", "Toronto", "Toronto"])).toEqual(["", "", "", ""]);
    // home, and the phone's network two towns further
    expect(labels(["Toronto", "Montreal", "Toronto"])).toEqual(["", "", ""]);
  });

  it("an error keeps what the browser says and what the code says, not what it quotes of a visitor", () => {
    const error = (e: string) => said(visit(1, { error: e })).problems[0].s;
    expect(error(`SyntaxError: Unexpected token 'A', "Ada Lovela"... is not valid JSON (a-B.js:1:9)`)).toBe(`SyntaxError: Unexpected token 'A', "…"... is not valid JSON (a-B.js:1:9)`);
    expect(error("Error: No delivery address for Ada Lovelace (a.js:3:1)")).toBe("Error: No delivery address for … (a.js:3:1)");
    expect(error("Error: ada@example.com is taken, call +1 416 555 0123")).not.toMatch(/ada|416/);
    for (const kept of [`SyntaxError: Unexpected token '<', "<!doctype "... is not valid JSON (a.js:1:2)`, "TypeError: Cannot read properties of undefined (reading 'amount') (a.js:1:2)", "NotFoundError: Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node. (v.js:1:2)"]) expect(error(kept)).toBe(kept);
  });

  it("an app's own message that the code does not have goes, whatever type of error it is thrown as", () => {
    const error = (e: string, c: Any = code) => withoutPeople([visit(1, { error: e })], c)[0].story.problems[0].s;
    for (const e of ["Error: User Ada Lovelace already exists", "TypeError: No account for Ada Lovelace at 12 Main St", "Error: Can't find customer 'Ada Lovelace'", "TypeError: Failed to load Ada Lovelace's chart", "Error: The user Ada Lovelace was not found", "SyntaxError: Invalid regular expression: /ada love(/i: Unterminated group", "TypeError: Cannot use 'in' operator to search for 'x' in Ada Lovelace"]) for (const c of [code, null]) expect(error(e, c)).not.toMatch(/ada|love|main st/i);
    expect(error("TypeError: Cannot read properties of null (reading 'number') (unhandledrejection)")).toBe("TypeError: Cannot read properties of null (reading 'number') (unhandledrejection)");
  });

  it("nor behind the first words of a browser's own message, or quoted out of an answer", () => {
    const error = (e: string) => said(visit(1, { error: e })).problems[0].s;
    for (const e of ["Error: Cannot access account for Ada Lovelace at 12 Main St", "Error: Unexpected token for customer Ada Lovelace, 12 Main St", "Error: The operation failed for a customer, Ada Lovelace", "Error: ada.lovelace is not a valid username", "Error: Could not load /data/patients/ada-lovelace.json", "Error: Hydration failed because Ada Lovelace", "Error: Objects are not valid as a React child (found: Ada Lovelace)", "TypeError: Failed to execute 'fetch' on 'Window': Failed to parse URL from /api/find/Ada Lovelace, 12 Main St", `SyntaxError: Unexpected token 'L', "Lovelace" is not valid JSON`, `SyntaxError: Unexpected token '}', ..."e":"Lovelace",}"... is not valid JSON`, `SyntaxError: JSON Parse error: Unexpected identifier "Lovelace"`]) expect(error(e)).not.toMatch(/ada|lovelace|main st|12/i);
    for (const kept of ["ReferenceError: gtag is not defined", "ReferenceError: Can't find variable: gtag", `TypeError: can't access property "state", availability is undefined`, "TypeError: x.map is not a function", "TypeError: undefined is not an object (evaluating 'a.b.c')", "Uncaught TypeError: Cannot destructure property 'name' of 'e.user' as it is null.", "SyntaxError: Expected double-quoted property name in JSON at position 62 (line 1 column 63)", "TypeError: Failed to fetch dynamically imported module: https://shop.example/assets/cart-B1x.js", "AbortError: signal is aborted without reason", "ChunkLoadError: Loading chunk 42 failed.", "TypeError: Importing a module script failed."]) expect(error(kept)).toBe(kept);
  });

  it("a finding keeps its name and its request, and says no more of an error than the error itself", () => {
    const of = (s: string) => {
      const v = visit(1);
      return said({ ...v, story: { ...v.story, problems: [{ t: 1, p: 0, k: "finding", d: "failing", s, r: "/a", n: 1 }] } }).problems[0].s;
    };
    expect(of("Failing endpoint: Error: No account for Ada Lovelace at 12 Main St")).not.toMatch(/ada|lovelace|main/i);
    expect(of("Inconsistent state: relation header.name = Ada Lovelace")).not.toMatch(/ada|lovelace/i);
    expect(of("Slow operation: GET /api/patients/ada-lovelace (#2), waiting 3 s")).toBe("Slow operation: GET /api/patients/… (#2), waiting 3 s");
    expect(of("Slow operation: GET /api/find?q=ada+lovelace (#2), waiting 3 s")).toBe("Slow operation: GET /api/find?… (#2), waiting 3 s");
    expect(of("Failing endpoint: PaymentDeclined: No card on file for Ada Lovelace's account")).not.toMatch(/ada|lovelace/i);
    for (const kept of ["Failing endpoint: POST /api/pay (#4) (HTTP 500)", "Stale response: response to GET /api/x (#1)", 'Double submit: second press of button "Place order"']) expect(of(kept)).toBe(kept);
  });

  it("an error made to be slow to read is read as fast as any other", () => {
    const from = performance.now();
    for (const e of [`Error: Cannot access ${"it in ".repeat(400)},`, `Error: ${"'a".repeat(800)}`, `Error: ${"/a ".repeat(800)}`, `Error: ${"((((".repeat(500)}`]) said(visit(1, { error: e }));
    expect(performance.now() - from).toBeLessThan(2000);
  });

  it("nor what a second press, an address or an element's key says of a person", () => {
    const of = (p: Any) => ({ ...visit(1), story: { ...visit(1).story, ...p } });
    const s = said(of({ problems: [{ t: 1, p: 0, k: "finding", d: "duplicate", s: 'Double submit: second press of button "Message Ada Lovelace"', r: "/patients/ada-lovelace", n: 1 }, { t: 1, p: 0, k: "finding", d: "failing", s: "Failing endpoint: GET /api/patients/ada-lovelace (#3) (HTTP 500)", r: "/u/ada@example.com", n: 1 }], clicks: [{ t: 1, p: 0, g: "button", l: "Ada Lovelace", k: '[data-testid="chat-ada@example.com"]' }] }));
    expect(JSON.stringify([s.problems, s.clicks])).not.toMatch(/ada|lovelace/i);
    expect(s.problems.map((p: Any) => [p.r, p.s])).toEqual([["/patients/…", 'Double submit: second press of button "…"'], ["/u/…", "Failing endpoint: GET /api/patients/… (#3) (HTTP 500)"]]);
    const keys = (k: string) => said(of({ clicks: [{ t: 1, p: 0, g: "button", l: "Ada Lovelace", k }] })).clicks[0].k;
    expect([keys('[data-testid="chat-ada-lovelace"]'), keys("li#patient-ada-lovelace > button"), keys("form > button:nth(2)")]).toEqual(['[data-testid="…a"]', "li#…a > button", "form > button:nth(2)"]);
    // two controls stay two, and one stays one
    expect(said(of({ clicks: ["button#close", "button#menu", "button#close", `[data-testid="row-Ada O'Brien"]`].map((k) => ({ t: 1, p: 0, g: "button", l: "", k })) })).clicks.map((k: Any) => k.k)).toEqual(["button#…a", "button#…b", "button#…a", '[data-testid="…c"]']);
    const route = (r: string) => said(of({ pages: [{ t: 0, ms: 1, route: r }] })).pages[0].route;
    expect(["/users/edit/ada-lovelace", "/users/by-name/ada-lovelace", "/doctors/ada-lovelace", "/customer/search/ada"].map(route)).toEqual(["/users/edit/…", "/users/by-name/…", "/doctors/…", "/customer/search/…"]);
    // an id, an app's own page and a product keep their address
    for (const r of ["/customers/c10", "/customers/new", "/users/42/edit", "/p/blue-mug"]) expect(said(of({ pages: [{ t: 0, ms: 1, route: r }] })).pages[0].route).toBe(r);
  });

  it("one person on two devices is no crowd, and a word that is a name is no button's because the code has it somewhere", () => {
    const labels = (o: Any[]) => withoutPeople(o.map((x, i) => ({ ...visit(i, { label: x.l, city: "Toronto" }), device: x.d })), { files: new Map([["a.ts", 'const max = 1; <a>Save</a>']]), words: new Map([["en.json", '{ "go": "Track parcel" }']]) } as Any).map((v: Any) => v.story.clicks[0].l);
    expect(labels([{ l: "Ada Lovelace", d: "mobile" }, { l: "Ada Lovelace", d: "desktop" }, { l: "Ada Lovelace", d: "mobile" }])).toEqual(["", "", ""]);
    expect(labels([{ l: "Max" }, { l: "Save" }, { l: "Track parcel" }])).toEqual(["", "Save", "Track parcel"]);
  });

  it("changes nothing in what it was given", () => {
    const v = visit(1, { label: "Ada Lovelace", error: "Error: No delivery address for Ada Lovelace" });
    const before = JSON.stringify(v);
    withoutPeople([v], code);
    expect(JSON.stringify(v)).toBe(before);
  });
});
