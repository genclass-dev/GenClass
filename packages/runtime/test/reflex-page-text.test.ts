// What is on the page (src/reflex/late.ts pageText): the evidence whether a late answer was shown.
// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { allText } from "../src/observe/page.js";
import { pageText } from "../src/reflex/late.js";

const text = () => pageText(globalThis as unknown as Record<string, unknown>);
const el = (html: string, name = "div") => {
  const x = document.createElement(name);
  x.innerHTML = html;
  return x;
};

describe("page text", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("words without scripts, styles and templates; whitespace collapsed", () => {
    document.body.append(el("<p>Rome\n   Street</p><script>var a = 1</script><style>p { color: red }</style><noscript>no</noscript>"));
    expect(text()!.trim()).toBe("Rome Street");
  });

  it("an app of web components: its words are in open shadow roots, also nested ones", () => {
    const outer = el("", "inbox-app");
    const list = el("<ul><li>Rome</li></ul><style>li { color: red }</style>");
    outer.attachShadow({ mode: "open" }).append(list);
    const row = el("", "inbox-row");
    row.attachShadow({ mode: "open" }).append(el("Oslo"));
    list.append(row);
    document.body.append(el("Title"), outer);
    expect(text()!.trim().split(" ").sort()).toEqual(["Oslo", "Rome", "Title"]);
  });

  it("the same text as reading element by element gives, whatever the page is made of", () => {
    const INERT = ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"];
    const plain = (root: Node): string => {
      let out = "";
      const roots: Node[] = [root];
      for (const r of roots) {
        const w = document.createTreeWalker(r, 4);
        for (let n = w.nextNode(); n; n = w.nextNode()) if ((n as Text).data.trim() && !INERT.includes(n.parentNode!.nodeName)) out += `${(n as Text).data} `;
        for (const e of (r as Element).querySelectorAll("*")) if (e.localName.includes("-") && e.shadowRoot) roots.push(e.shadowRoot);
      }
      return out.replace(/\s+/g, " ");
    };
    const tags = ["div", "p", "td", "script", "style", "noscript", "template", "x-row", "x-cell", "marquee", "svg", "blockquote", "dialog"];
    const words = ["Rome", " Oslo ", "a\n  b", "\t", " ", "1\u00a0200", "c \n", ""];
    let seed = 7;
    const pick = <T>(l: T[]): T => l[(seed = (seed * 48271) % 2147483647) % l.length];
    const grow = (to: ParentNode, depth: number): void => {
      for (let i = pick([1, 2, 3, 4]); i > 0; i--) {
        to.append(document.createTextNode(pick(words)));
        const e = document.createElement(pick(tags));
        to.append(e);
        if (e.localName.includes("-") && pick([true, false])) grow(e.attachShadow({ mode: "open" }), depth - 1);
        if (depth > 0) grow(e, depth - 1);
      }
    };
    for (let i = 0; i < 40; i++) {
      document.body.innerHTML = "";
      grow(document.body, 3);
      expect(text()).toBe(plain(document.body));
    }
  });

  it("all of the text at once, to compare two moments: open shadow roots count, too much or no page is unknown", () => {
    const all = () => allText(globalThis as unknown as Record<string, unknown>);
    const outer = el("", "order-app");
    const row = el("", "order-row");
    row.attachShadow({ mode: "open" }).append(el("2 pieces"));
    outer.attachShadow({ mode: "open" }).append(row);
    document.body.append(el("Total $58"), outer);
    expect(all()!.match(/\d+/g)).toEqual(["58", "2"]);
    document.body.append("x".repeat(200_001));
    expect(all()).toBeNull();
    expect(allText({})).toBeNull();
  });

  it("a closed root stays unknown, and no document gives null", () => {
    const x = el("", "secret-box");
    x.attachShadow({ mode: "closed" }).append(el("hidden"));
    document.body.append(x);
    expect(text()!.trim()).toBe("");
    expect(pageText({})).toBeNull();
  });
});
