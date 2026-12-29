// @vitest-environment happy-dom
// Correct apps on which the visitor means both presses, and writes of one press that must all go out. Each runs twice: in
// observe mode, which changes nothing (so the app itself is right), and in guard mode with a decider that takes every
// `skip` and every `coalesce` it is offered. Both have to end the same. In a real Chromium: test/browser/harm/cases/meant.mjs.
import { createElement as h, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { $, at, done, on, page } from "./reflex-press-page.js";

type S = ReturnType<typeof page>;
type Send = (method?: string, body?: unknown) => void;
/** Puts the app on the page; what it gives back says how things stand. */
type App = (s: S, send: Send) => () => unknown;
let roots: { unmount(): void }[] = [];
afterEach(() => {
  done();
  for (const r of roots) r.unmount();
  roots = [];
  document.documentElement.removeAttribute("style");
});

interface How {
  /** Between two presses, and until the server answers. By default he looks for 0.9 s, and the server takes as long. */
  gap?: number;
  latency?: number;
  presses?: number;
  /** What the i-th press is on, and where. */
  on?: (i: number) => [Element, number?, number?];
  key?: string;
}
/** How the app ends: [without GenClass's doing, with it]. */
async function both(app: App, o: How = {}): Promise<[unknown, unknown]> {
  const { gap = 900, latency = 900, presses = 2 } = o;
  const out: unknown[] = [];
  for (const mode of ["observe", "guard"] as const) {
    const s = page("<main></main>", { mode, latency } as never);
    const state = app(s, (method = "POST", body = {}) => void s.fetch("/api/x", method === "GET" ? {} : { method, body: JSON.stringify(body) }).catch(() => undefined));
    await s.clock.advance(100);
    for (let i = 0; i < presses; i++) {
      const [el, x, y] = o.on?.(i) ?? [$("#b")];
      if (o.key) {
        const e = { bubbles: true, cancelable: true, composed: true };
        el.dispatchEvent(new KeyboardEvent("keydown", { ...e, key: o.key }));
        el.dispatchEvent(new MouseEvent("click", { ...e, detail: 0 }));
      } else at(el, x, y);
      await s.clock.advance(gap);
    }
    await s.clock.advance(2000);
    out.push(state());
    done();
    document.documentElement.removeAttribute("style");
  }
  return out as [unknown, unknown];
}
const html = (x: string) => void ($("main").innerHTML = x);
const twice = <T>(x: T): [T, T] => [x, x];
/** An app in React; `now` tells what it holds. */
const react = (C: (p: { now: (x: unknown) => void; send: Send }) => unknown): App => (_s, send) => {
  let last: unknown;
  const r = createRoot($("main"));
  roots.push(r);
  flushSync(() => r.render(h(C as never, { now: (x: unknown) => (last = x), send } as never)));
  return () => last;
};
/** A page in plain JavaScript: a value, and what each press does to it and to the page. */
const plain = <T>(first: T, page: string, step: (x: T) => T, show: (x: T) => void, method = "PUT"): App => (_s, send) => {
  let x = first;
  html(page);
  on("#b", "click", () => (show((x = step(x))), send(method, { x })));
  return () => x;
};
const not = (x: boolean) => !x;
const more = (x: number) => x + 1;

describe("a toggle that is pressed again ends as it was", () => {
  const TOGGLES: [string, App][] = [
    ["a tick box", (_s, send) => (html(`<ul><li><label><input type="checkbox" id="b"> Buy milk</label></li><li><label><input type="checkbox"> Call Ana</label></li></ul>`), on("#b", "change", () => send("PATCH", { done: ($("#b") as HTMLInputElement).checked })), () => ($("#b") as HTMLInputElement).checked)],
    ["aria-pressed (React)", react(({ now, send }) => {
      const [is, set] = useState(false);
      now(is);
      return h("article", null, h("h1", null, "Rice"), h("button", { id: "b", "aria-pressed": is, onClick: () => (set(!is), send("PUT", { is: !is })) }, "Bookmark"));
    })],
    ["a chip with a class", plain(false, `<h1>Recipes</h1><button id="b" class="chip">Vegan</button><button class="chip">Quick</button>`, not, (x) => $("#b").classList.toggle("on", x))],
    ["Follow, and then Following", plain(false, `<h1>Ana</h1><button id="b">Follow</button>`, not, (x) => ($("#b").textContent = x ? "Following" : "Follow"))],
    ["Mute, and then Unmute", plain(false, `<h1>Ana</h1><button id="b">Mute</button>`, not, (x) => ($("#b").textContent = x ? "Unmute" : "Mute"))],
    ["a part of the page that opens (aria-expanded)", plain(false, `<h1>Help</h1><h2><button id="b" aria-expanded="false">Delivery</button></h2><p id="p" hidden>We deliver on Mondays</p>`, not, (x) => ($("#b").setAttribute("aria-expanded", `${x}`), ($("#p").hidden = !x)), "GET")],
  ];
  it.each(TOGGLES)("0.9 s later, when it shows for long that it is on: %s", async (_name, app) => expect(await both(app)).toEqual(twice(false)));
  it.each(TOGGLES)("0.3 s later, and the server answers at once: %s", async (_name, app) => expect(await both(app, { gap: 300, latency: 40 })).toEqual(twice(false)));

  it("Speak, and 2 s later Listening… to stop it", async () => {
    const app: App = (s) => {
      html(`<h1>Note</h1><button id="b">Speak</button>`);
      let c: AbortController | null = null;
      on("#b", "click", () => {
        if (c) return void (c.abort(), (c = null), ($("#b").textContent = "Speak"));
        c = new AbortController();
        $("#b").textContent = "Listening…";
        s.fetch("/api/x", { method: "POST", body: "{}", signal: c.signal }).catch(() => undefined);
      });
      return () => $("#b").textContent;
    };
    expect(await both(app, { gap: 2000, latency: 9000 })).toEqual(twice("Speak"));
  });
});

describe("a button that counts, or goes on by one, does so at each press", () => {
  it.each<[string, App, number]>([
    ["count is 1 (React, the Vite template)", react(({ now, send }) => {
      const [n, set] = useState(0);
      now(n);
      return h("div", null, h("h1", null, "Vite + React"), h("button", { id: "b", onClick: () => (set((x) => x + 1), send()) }, "count is ", n), h("p", null, "Edit src/App.jsx"));
    }), 2],
    ["claps", plain(12, `<article><h1>A story</h1><p>Words</p><button id="b" aria-label="Clap">👏 <b>12</b></button></article>`, more, (x) => ($("b").textContent = `${x}`)), 14],
  ])("the number stands on the button itself: %s", async (_name, app, right) => expect(await both(app)).toEqual(twice(right)));

  it.each<[string, App, number]>([
    ["a till, its ticket at the side", plain(1, `<section><h2>Coffee</h2><div><button id="b">Espresso</button><button>Latte</button></div></section><aside><h2>Ticket</h2><p>Espresso <b>1</b></p></aside>`, more, (x) => ($("b").textContent = `${x}`)), 3],
    ["the next order to approve, a hint beside the button", plain(1001, `<section><h1>Order <b>1001</b></h1><p>Paid, to be sent</p></section><footer><p>Press A to approve</p><button id="b">Approve</button></footer>`, more, (x) => ($("b").textContent = `${x}`)), 1003],
    ["the next week, its days stand in the table", plain(2, `<header><h1>Team calendar</h1><button>‹</button><button id="b" aria-label="Next week">›</button></header><table><tr><th>Mon <b>2</b></th></tr></table>`, (x) => x + 7, (x) => ($("b").textContent = `${x}`), "GET"), 16],
  ])("the number stands further away than some words do: %s", async (_name, app, right) => expect(await both(app)).toEqual(twice(right)));

  const add = (page: string, list: string, item: string): App => plain(0, page, more, () => $(list).insertAdjacentHTML("beforeend", item));
  it.each<[string, App]>([
    ["undo, and a row comes back", add(`<div><button id="b">Undo</button><button>Redo</button></div><ul><li>Tea</li></ul>`, "ul", "<li>Milk</li>")],
    ["Add a guest, and a field comes", add(`<h1>Who comes?</h1><div id="l"><input placeholder="Name"></div><button id="b">Add a guest</button>`, "#l", `<input placeholder="Name">`)],
    ["Load more, and more comes", add(`<h1>News</h1><ul><li>One</li></ul><button id="b">Load more</button>`, "ul", "<li>Another</li>")],
  ])("one more comes at each press, and nothing goes: %s", async (_name, app) => expect(await both(app)).toEqual(twice(2)));

  it.each<[string, App]>([
    ["an SVG's <g> is transformed (d3-zoom)", plain(0, `<h1>Hall</h1><div><button id="b">Zoom in</button></div><svg><g transform="scale(1)"><path d="M0 0h9"/></g></svg>`, more, (x) => $("g").setAttribute("transform", `scale(${1 + x})`))],
    ["an SVG's viewBox", plain(0, `<h1>Hall</h1><div><button id="b">To the right</button></div><svg viewBox="0 0 9 9"><path d="M0 0h9"/></svg>`, more, (x) => $("svg").setAttribute("viewBox", `${x} 0 9 9`))],
    ["<progress>", plain(0, `<h1>Kitchen</h1><div><button id="b">Louder</button></div><progress max="9" value="0"></progress>`, more, (x) => $("progress").setAttribute("value", `${x}`))],
    ["the size of the letters, on <html>", plain(0, `<div><button>A−</button><button id="b">A+</button></div><p>Words to read</p>`, more, (x) => (document.documentElement.style.fontSize = `${100 + x * 15}%`))],
    ["a column sorted up, then down (aria-sort)", plain(0, `<h1>People</h1><table><thead><tr><th aria-sort="none"><button id="b">Name</button></th></tr></thead><tbody><tr><td>Ana</td></tr></tbody></table>`, more, (x) => $("th").setAttribute("aria-sort", ["none", "ascending", "descending"][x]), "GET")],
  ])("the page shows it without a word: %s", async (_name, app) => expect(await both(app)).toEqual(twice(2)));

  const plus = plain(1, `<h1>Tea</h1><button>−</button><b>1</b><button id="b">+</button>`, more, (x) => ($("b").textContent = `${x}`));
  const month = plain(0, `<h1>March</h1><button id="b" aria-label="Next month">›</button>`, more, (x) => ($("h1").textContent = ["March", "April", "May"][x]), "GET");
  it.each<[string, App, number]>([["+", plus, 3], ["Next month", month, 2]])("0.3 s apart, and the server answers at once: %s", async (_name, app, right) => {
    expect(await both(app, { gap: 300, latency: 40 })).toEqual(twice(right));
    expect(await both(app, { gap: 300, latency: 40, key: "Enter" })).toEqual(twice(right));
  });
});

describe("keys that say more than one letter or digit", () => {
  const typed = (rows: string[], sel: string): App => (_s, send) => {
    html(`<h1>Call</h1><output></output><div id="pad">${rows.join("")}</div>`);
    let all = "";
    on("#pad", "click", (e) => {
      const k = (e.target as Element).closest(sel);
      if (k) (all += k.textContent!.trim()[0]), send("POST", { k: k.textContent });
    });
    return () => all;
  };
  const five = (sel: string) => (): [Element] => [Array.from(document.querySelectorAll(sel)).find((x) => x.textContent!.startsWith("5"))!];
  const quick = { gap: 250, latency: 40, presses: 3 };
  it("555 on a dial pad: 2 ABC, 3 DEF, 4 GHI, 5 JKL", async () => {
    const pad = ["1", "2 ABC", "3 DEF", "4 GHI", "5 JKL", "6 MNO", "7 PQRS", "8 TUV", "9 WXYZ", "*", "0 +", "#"].map((k) => `<button><b>${k[0]}</b> <small>${k.slice(2)}</small></button>`);
    expect(await both(typed(pad, "button"), { ...quick, on: five("button") })).toEqual(twice("555"));
  });
  it("555 on a pad of <div role=button>, each with its digit in a <div> of its own (React Native Web)", async () => {
    const pad = ["123", "456", "789", "*0#"].map((r) => `<div>${[...r].map((k) => `<div role="button" tabindex="0"><div dir="auto">${k}</div></div>`).join("")}</div>`);
    expect(await both(typed(pad, "[role=button]"), { ...quick, on: five("[role=button]") })).toEqual(twice("555"));
  });
});

describe("another control is another control, also on a page that is drawn anew", () => {
  /** `n` things that he can take; the page draws all of them anew. */
  const things = (draw: (mine: Set<number>) => string): App => (_s, send) => {
    const mine = new Set<number>();
    html(draw(mine));
    on("main", "click", (e) => {
      const k = (e.target as HTMLElement).closest("button")?.dataset.k;
      if (k) mine.add(+k), html(draw(mine)), send("POST", { k });
    });
    return () => [...mine];
  };
  const quick = (a: number, b: number): How => ({ gap: 350, latency: 40, on: (i) => [$(`[data-k="${[a, b][i]}"]`), 80, 60 + i * 36] });
  const N = (n: number) => Array.from({ length: n }, (_, i) => i);
  it("a seat, and 0.35 s later the one behind it, 36 px further down (seats without a label)", async () => {
    const hall = things((mine) => `<h1>Hall 4</h1>${N(4).map((r) => `<div class="row">${N(5).map((c) => `<button class="seat${mine.has(r * 5 + c) ? " on" : ""}" data-k="${r * 5 + c}"></button>`).join("")}</div>`).join("")}`);
    expect(await both(hall, quick(7, 12))).toEqual(twice([7, 12]));
  });
  it("two rows that say the same", async () => {
    const list = things((mine) => `<h1>Lockers</h1><ul>${N(4).map((i) => `<li>${mine.has(i) ? "Yours" : "Free"} <button data-k="${i}">Take</button></li>`).join("")}</ul>`);
    expect(await both(list, quick(0, 1))).toEqual(twice([0, 1]));
  });
  it("two squares of a board of 100, one beside the other", async () => {
    const board = things((mine) => `<h1>Fire at a square</h1><div>${N(100).map((i) => `<button class="${mine.has(i) ? "hit" : ""}" data-k="${i}"></button>`).join("")}</div>`);
    expect(await both(board, quick(64, 65))).toEqual(twice([64, 65]));
  });
  it("invoice 1060 and invoice 1061, in a list of 130", async () => {
    const list = things(() => `<h1>Invoices</h1><ul>${N(130).map((i) => `<li>Invoice ${1000 + i} from Acme <button data-k="${i}">Approve</button></li>`).join("")}</ul>`);
    expect(await both(list, quick(60, 61))).toEqual(twice([60, 61]));
  });
});

it("Pay again, 1.4 s after the page said that it was refused, while a tracker still does not answer", async () => {
  const app: App = (s) => {
    s.server.on("POST", "/api/pay", { body: { error: "Your bank did not answer. Please try again." }, latency: 60 });
    s.server.on("POST", "/api/track", { body: {}, latency: 6000 });
    html(`<h1>Tea, 9 euro</h1><button id="b">Pay</button><p role="alert"></p>`);
    let n = 0;
    on("#b", "click", () => {
      n++;
      $("p").textContent = "";
      s.fetch("/api/track", { method: "POST", body: "{}" }).catch(() => undefined);
      s.fetch("/api/pay", { method: "POST", body: "{}" }).then((r) => r.json()).then((x) => ($("p").textContent = (x as { error: string }).error), () => undefined);
    });
    return () => n;
  };
  expect(await both(app, { gap: 1500 })).toEqual(twice(2));
});

describe("one press sends the same more than once, and means it (every `coalesce` that is offered is taken)", () => {
  type Get = (path: string) => Promise<{ balance: number }>;
  type Post = (path: string, body?: unknown) => Promise<unknown>;
  type Later = (f: () => void, ms: number) => void;
  /** What the server got of one press (or what `state` says), [in observe mode, in guard mode]. */
  async function got(press: (post: Post, later: Later, get: Get) => unknown, serve?: (s: S) => () => unknown): Promise<[unknown, unknown]> {
    const out: unknown[] = [];
    for (const mode of ["observe", "guard"] as const) {
      const s: S = page(`<main><button id="b">Go</button><p></p></main>`, { mode, observe: { timers: true }, extraGlobal: { setTimeout: (f: () => void, ms: number) => s.clock.setTimeout(f, ms) } } as never);
      s.d.merge = true;
      const log: string[] = [];
      for (const p of ["rows", "lamp/on", "lamp/off", "watched"]) s.server.on("POST", `/api/${p}`, ({ body }) => (log.push(`${p} ${body ?? ""}`.trim()), { body: { id: log.length }, latency: 60 }));
      const state = serve?.(s) ?? (() => log);
      const go = (path: string, init?: RequestInit) => s.fetch(path, init).then((r) => r.json());
      on("#b", "click", () => void press((path, body) => go(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }) }), (f, ms) => (s.g.setTimeout as Later)(f, ms), go));
      await s.clock.advance(100);
      at("#b");
      await s.clock.advance(9000);
      out.push(state());
      done();
    }
    return out as [unknown, unknown];
  }

  const sum = (rows: string[]) => twice(rows.map((r) => `rows "${r}"`));
  it("an import, two rows at a time: two rows are equal", async () => {
    const rows = ["Bus", "Lunch", "Coffee", "Coffee"];
    const press = async (post: Post) => {
      const todo = [...rows];
      const work = async () => {
        for (let r; (r = todo.shift()); ) await post("/api/rows", r);
      };
      await Promise.all([work(), work()]);
    };
    expect(await got(press)).toEqual(sum(rows));
  });
  it("an import, a row each 100 ms: two rows are equal", async () => {
    const rows = ["Bus", "Coffee", "Coffee"];
    expect(await got((post, later) => rows.forEach((r, i) => later(() => void post("/api/rows", r), i * 100)))).toEqual(sum(rows));
  });
  it("on, off, on, off: a lamp that blinks, an address for each", async () => {
    const all = ["lamp/on", "lamp/off", "lamp/on", "lamp/off"];
    expect(await got((post, later) => all.forEach((x, i) => later(() => void post(`/api/${x}`), i * 300)))).toEqual(twice(all));
  });
  it("one more second watched, each second", async () => {
    expect(await got((post, later) => [1, 2, 3, 4, 5].forEach((i) => later(() => void post("/api/watched", { seconds: 1 }), i * 1000)))).toEqual(twice(Array(5).fill(`watched {"seconds":1}`)));
  });
  it("the balance, read before a payment and again after it", async () => {
    const press = async (post: Post, later: Later, get: Get) => {
      const load = async () => {
        const { balance } = await get("/api/balance");
        $("p").textContent = `${balance}`;
        return balance;
      };
      later(() => void load(), 800);
      if ((await load()) >= 30) await post("/api/pay", { sum: 30 });
    };
    const serve = (s: S) => {
      let balance = 100;
      s.server.on("GET", "/api/balance", () => ({ body: { balance }, latency: 40 }));
      s.server.on("POST", "/api/pay", () => ((balance -= 30), { body: {}, latency: 60 }));
      return () => $("p").textContent;
    };
    expect(await got(press, serve)).toEqual(twice("70"));
  });
});
