// @vitest-environment happy-dom
// Reading the page, and the account of the time that takes (src/reflex/look.ts).
import { beforeEach, describe, expect, it } from "vitest";
import { debt, paid, texts } from "../src/reflex/look.js";
import type { SenseHost } from "../src/reflex/sense.js";
import { FakeClock } from "./helpers.js";

let clock: FakeClock;
let h: SenseHost;
beforeEach(() => {
  clock = new FakeClock();
  document.body.innerHTML = "<h1>Feed</h1><ul><li>ann: hello</li><li>bo: ok</li></ul><p id=n>2</p>";
  // (a document of its own per test: the account of looking belongs to the page)
  h = { clock, global: { document: new Proxy(document, { get: (t, k) => (typeof (t as never)[k] === "function" ? ((t as never)[k] as () => void).bind(t) : (t as never)[k]) }), MutationObserver }, env: {} as never };
});
const ul = () => document.querySelector("ul")!;
const li = (t: string) => Object.assign(document.createElement("li"), { textContent: t });

describe("texts and the account of time", () => {
  it("reads the page once per run of code, and not at all while time is owed", async () => {
    expect(texts(h, "learn")).toBe("Feed ann: hello bo: ok 2 ");
    ul().append(li("x"));
    expect(texts(h, "learn")).not.toContain("x");
    await clock.advance(0);
    expect(texts(h, "learn")).toContain("x");
    await clock.advance(0);
    paid(h, () => (clock.t += 10));
    expect(debt(h)).toBe(10);
    expect(texts(h, "learn")).toBeNull();
    expect(texts(h, "need")).not.toBeNull();
    await clock.advance(0);
    paid(h, () => (clock.t += 30));
    expect(texts(h, "need")).toBeNull();
    expect(texts(h, "go on")).not.toBeNull();
    await clock.advance(2000); // 40 ms at 2 %
    expect(texts(h, "learn")).not.toBeNull();
  });

  it("a page that is too much to read is tried again seldom, but at once when it says less", async () => {
    let walks = 0;
    const doc = h.global.document as Document;
    h.global.document = { body: document.body, createTreeWalker: (n: Node, w: number) => (walks++, document.createTreeWalker(n, w)) } as unknown as Document;
    expect(doc).toBeTruthy();
    const read = async (ms: number) => {
      await clock.advance(ms);
      return texts(h, "need");
    };
    const p = document.getElementById("n")!;
    p.textContent = "word ".repeat(50_000);
    expect(await read(1)).toBeNull();
    expect(walks).toBe(1);
    for (let i = 0; i < 20; i++) {
      p.textContent = "word ".repeat(50_000 - i); // (a clock on it, a row that goes)
      expect(await read(40)).toBeNull();
    }
    expect(walks).toBe(1);
    for (let i = 0; i < 100; i++) await read(1000);
    expect(walks).toBe(7); // after 1, 2, 4, 8, 16 and 32 s
    p.textContent = "2";
    expect(await read(1)).toContain("ann: hello");
    p.textContent = "word ".repeat(50_000);
    expect(await read(1)).toBeNull();
    expect(walks).toBe(9);
  });
});
