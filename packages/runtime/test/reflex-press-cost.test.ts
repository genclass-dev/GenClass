// @vitest-environment happy-dom
// What a press costs, and what it leaves behind (src/reflex/control.ts, second.ts).
import { afterEach, describe, expect, it } from "vitest";
import { $, at, done, on, page, why } from "./reflex-press-page.js";

afterEach(done);
type S = ReturnType<typeof page>;
const saves = (s: S) => on("main", "click", () => void s.fetch("/api/x", { method: "POST", body: "{}" }));

describe("a page with an element whose name is host", () => {
  it("is not walked round and round: document.host is that element, as in every browser", async () => {
    // (<img name>, <form name>: the DOM of this test does not do it by itself. In Chromium the tab hangs at the first press.)
    const s = page(`<main><form name="host"></form><p>text</p><button id="b">Save</button></main>`);
    saves(s);
    let asked = 0;
    Object.defineProperty(document, "host", {
      configurable: true,
      get: () => {
        if (++asked > 50_000) throw new Error("it goes round for ever");
        return $("form");
      },
    });
    try {
      await s.clock.advance(100);
      at("#b");
      await s.clock.advance(140);
      at("#b");
      expect([asked < 50_000, why(s)]).toEqual([true, [null]]);
    } finally {
      delete (document as unknown as { host?: unknown }).host;
    }
  });
});

describe("a second press", () => {
  it("reads the control alone: as many texts on a page of 2,000 rows as on one of 20", async () => {
    let owner: object = $("body");
    while (!Object.getOwnPropertyDescriptor(owner, "textContent")) owner = Object.getPrototypeOf(owner);
    const own = Object.getOwnPropertyDescriptor(owner, "textContent")!;
    const reads: string[][] = [];
    try {
      for (const rows of [20, 2000]) {
        const s = page(`<main><h1>Tea</h1><button id="b">Save</button><ul>${"<li>Milk <button>Add</button></li>".repeat(rows)}</ul></main>`);
        saves(s);
        const read: string[] = []; // (by this sense: others look at the page after a press)
        for (const g of [100, 140]) {
          await s.clock.advance(g);
          Object.defineProperty(owner, "textContent", { ...own, get(this: Element) { return /reflex.(second|control)\.ts/.test(new Error().stack!) && read.push(this.nodeName), own.get!.call(this) as string; } });
          at("#b");
          Object.defineProperty(owner, "textContent", own);
        }
        expect(why(s)).toEqual([null]);
        reads.push(read);
        done();
      }
    } finally {
      Object.defineProperty(owner, "textContent", own);
    }
    expect(new Set(reads.flat())).toEqual(new Set(["BUTTON"]));
    expect(reads[1].length).toBe(reads[0].length);
  });
});

describe("a list that was scrolled, in a dialog that is closed", () => {
  it("is not kept", async () => {
    const s = page(`<main><button id="b">Save</button><div role="dialog"><ul><li>Tea</li></ul></div></main>`);
    saves(s);
    const list = $("ul");
    list.dispatchEvent(new Event("scroll"));
    $("[role=dialog]").remove();
    await s.clock.advance(100);
    at("#b");
    await s.clock.advance(60_000);
    const { second } = s.rt as unknown as { second: Record<string, unknown> };
    expect(Object.entries(second).filter(([, x]) => x === list || (x as Event | null)?.target === list).map(([k]) => k)).toEqual([]);
  });
});
