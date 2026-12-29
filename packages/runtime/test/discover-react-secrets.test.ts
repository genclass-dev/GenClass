// @vitest-environment happy-dom
// What a password, card or one-time-code input holds or held stays out of what automatic React discovery records
// (src/discover/react.ts), wherever the app copies it to in its state: each page runs in React's production build with
// a component that kept its name and with one that did not.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "./discover-register.js"; // registers autoState (the zero-code entries do this)
import { createRuntime } from "../src/index.js";
import type { RuntimeImpl } from "../src/runtime.js";
import { drain, FakeClock } from "./helpers.js";
import { loadReact, type ReactMods } from "./discover-react-load.js";

const G = globalThis as unknown as Record<string, unknown>;
const OFF = { fetch: false, xhr: false, user: false, errors: false, nav: false, storage: false, perf: false, websocket: false, eventsource: false, timers: false };
const CARD = "4242424242424242";
let rt: RuntimeImpl;
let R: ReactMods;
let unmount = () => {};

beforeEach(() => {
  delete G.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  rt = createRuntime({ clock: new FakeClock(), global: globalThis, decider: null, report: "silent", autoState: true, observe: OFF }) as RuntimeImpl;
  R = loadReact(true);
});

afterEach(async () => {
  unmount();
  rt.destroy();
  document.body.innerHTML = "";
  await drain();
});

const $ = (s: string, i = 0) => document.querySelectorAll(s)[i] as HTMLInputElement;
/** As a browser does: the input's value, then the event. */
const put = async (el: HTMLInputElement, v: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  await drain(6);
};
const type = async (el: HTMLInputElement, text: string) => {
  for (let i = 1; i <= text.length; i++) await put(el, text.slice(0, i));
};
const click = async (i = 0) => {
  $("button", i).click();
  await drain(8);
};
const mount = async (page: (props: object) => unknown, name: string) => {
  Object.defineProperty(page, "name", { value: name });
  const root = R.client.createRoot(document.body.appendChild(document.createElement("div")));
  unmount = () => root.unmount();
  root.render(R.React.createElement(page));
  await drain(8);
};
/** Everything that is kept of the page: values, leaves, field histories, events, names. */
const record = () => {
  const stores = [...rt.internals.hub.stores.values()].map((s) => [s.name, s.value, [...s.leaves.values()].map((l) => l.value), [...s.fields.values()].map((f) => f.hist)]);
  return JSON.stringify([stores, rt.history(), rt.stores()]);
};

type E = { target: { value: string } };
interface Page {
  secret: string | string[];
  /** Its last recorded state without the secret. */
  left: unknown;
  page(h: ReactMods["React"]["createElement"], React: ReactMods["React"]): (props: object) => unknown;
  use(): Promise<void>;
}

const pages: Record<string, Page> = {
  "copied and cleared in one go": {
    secret: "hunter2",
    left: { state0: "", state1: "[redacted]" }, // an emptied field is recorded as empty
    page: (h, { useState }) => () => {
      const [pw, setPw] = useState("");
      const [sent, setSent] = useState("");
      return h("form", null, h("input", { type: "password", value: pw, onChange: (e: E) => setPw(e.target.value) }), h("button", { type: "button", onClick: () => (setSent(pw), setPw("")) }, sent.length));
    },
    use: async () => (await type($("input"), "hunter2"), await click()),
  },
  "handed to the parent, and the form is gone": {
    secret: "hunter2",
    left: { state0: 2, state1: "[redacted]" },
    page: (h, { useState }) => {
      function Form({ done }: { done(v: string): void }) {
        const [pw, setPw] = useState("");
        return h("form", null, h("input", { type: "password", value: pw, onChange: (e: E) => setPw(e.target.value) }), h("button", { type: "button", onClick: () => done(pw) }));
      }
      return () => {
        const [step, setStep] = useState(1);
        const [, setFirst] = useState("");
        return h("main", null, step === 1 ? h(Form, { done: (v: string) => (setFirst(v), setStep(2)) }) : "Check your email");
      };
    },
    use: async () => (await type($("input"), "hunter2"), await click()),
  },
  "in the form's object, one step on": {
    secret: CARD,
    left: { state0: { step: 2, number: "[redacted]", city: "Oslo" } },
    page: (h, { useState }) => () => {
      const [f, setF] = useState({ step: 1, number: "", city: "" });
      const field = (k: "number" | "city", props: object) => h("input", { key: k, ...props, value: f[k], onChange: (e: E) => setF({ ...f, [k]: e.target.value }) });
      return h("main", null, f.step === 1 ? field("number", { autoComplete: "cc-number" }) : field("city", {}), h("button", { onClick: () => setF({ ...f, step: 2 }) }));
    },
    use: async () => (await type($("input"), CARD), await click(), await type($("input"), "Oslo")),
  },
  "a code in six inputs": {
    secret: ["483920", JSON.stringify([..."483920"])],
    left: { state0: Array(6).fill("[redacted]") },
    page: (h, { useState }) => () => {
      const [code, setCode] = useState(["", "", "", "", "", ""]);
      return h("main", null, code.map((x: string, i: number) => h("input", { key: i, autoComplete: "one-time-code", value: x, onChange: (e: E) => setCode(code.map((y: string, j: number) => (j === i ? e.target.value : y))) })));
    },
    use: async () => {
      for (const [i, x] of [..."483920"].entries()) await put($("input", i), x);
    },
  },
  "a card number shown in groups, kept as digits and as a number": {
    secret: [CARD, "4242 4242 4242 4242"],
    left: { state0: "[redacted]", state1: { last: "[redacted]", n: "[redacted]" } },
    page: (h, { useState }) => () => {
      const [number, setNumber] = useState("");
      const [, setSeen] = useState({ last: "", n: 0 });
      const shown = number.replace(/(.{4})(?=.)/g, "$1 ");
      return h("input", { autoComplete: "cc-number", value: shown, onChange: (e: E) => (setNumber(e.target.value.replace(/\D/g, "")), setSeen({ last: e.target.value, n: Number(e.target.value.replace(/\D/g, "")) })) });
    },
    use: () => type($("input"), CARD),
  },
  "deep in a form library's state": {
    secret: CARD,
    left: { state0: { values: { number: "[redacted]", name: "Ann" }, touched: { number: true }, steps: [{ number: "[redacted]" }] } },
    page: (h, { useReducer }) => () => {
      const [s, d] = useReducer((st: { values: object }, a: { number?: string; name?: string }) => ({ values: { ...st.values, ...a }, touched: { number: true }, steps: [{ number: a.number ?? CARD }] }), { values: { number: "", name: "" }, touched: {}, steps: [] });
      return h("main", null, h("input", { autoComplete: "cc-number", value: s.values.number, onChange: (e: E) => d({ number: e.target.value }) }), h("input", { value: s.values.name, onChange: (e: E) => d({ name: e.target.value }) }));
    },
    use: async () => (await type($("input"), CARD), await type($("input", 1), "Ann")),
  },
  "typed twice, beside the countries of a select": {
    secret: "hunter2",
    left: { state0: expect.objectContaining({ email: "", password: "[redacted]", confirm: "[redacted]", next: { again: "[redacted]" } }) },
    page: (h, { useState }) => () => {
      const [f, setF] = useState({ countries: Array.from({ length: 249 }, (_, i) => ({ code: `C${i}`, name: `Country ${i}` })), email: "", password: "", confirm: "", next: { again: "" } });
      const field = (k: "password" | "confirm") => h("input", { key: k, type: "password", value: f[k], onChange: (e: E) => setF({ ...f, [k]: e.target.value, next: { again: e.target.value } }) });
      return h("form", null, h("select", null, f.countries.map((c: { code: string; name: string }) => h("option", { key: c.code }, c.name))), field("password"), field("confirm"));
    },
    use: async () => (await type($("input"), "hunter2"), await type($("input", 1), "hunter2")),
  },
  "beside many products kept by their id": {
    secret: "hunter2",
    left: { state0: expect.objectContaining({ password: "[redacted]", confirm: "[redacted]" }) },
    page: (h, { useState }) => () => {
      const [f, setF] = useState({ byId: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`p${i}`, { name: `Product ${i}` }])), password: "", confirm: "" });
      return h("form", null, h("input", { type: "password", value: f.password, onChange: (e: E) => setF({ ...f, password: e.target.value, confirm: e.target.value }) }));
    },
    use: () => type($("input"), "hunter2"),
  },
  "a code in six inputs, handed over whole as they go": {
    secret: ["483920", JSON.stringify([..."483920"])],
    left: { state0: Array(6).fill("[redacted]"), state1: "[redacted]" },
    page: (h, { useState }) => () => {
      const [boxes, setBoxes] = useState(["", "", "", "", "", ""]);
      const [code, setCode] = useState("");
      const typed = (i: number, x: string) => {
        const next = boxes.map((y: string, j: number) => (j === i ? x : y));
        setBoxes(next);
        if (next.every(Boolean)) setCode(next.join(""));
      };
      return code ? h("p", null, "One moment") : h("main", null, boxes.map((x: string, i: number) => h("input", { key: i, autoComplete: "one-time-code", value: x, onChange: (e: E) => typed(i, e.target.value) })));
    },
    use: async () => {
      for (const [i, x] of [..."483920"].entries()) await put($("input", i), x);
    },
  },
  "a new PIN after the old one, four inputs each": {
    secret: ["1974", "8036"],
    left: { state0: { old: "[redacted]", next: "[redacted]" } },
    page: (h, { useState }) => () => {
      const [, setPins] = useState({ old: "", next: "" });
      const pin = (at: number) => [0, 1, 2, 3].map((i) => $("input", at + i).value).join("");
      const boxes = (at: number) => [0, 1, 2, 3].map((i) => h("input", { key: at + i, "aria-label": "PIN", defaultValue: "", onChange: () => setPins({ old: pin(0), next: pin(4) }) }));
      return h("form", null, boxes(0), boxes(4));
    },
    use: async () => {
      for (const [i, x] of [..."19748036"].entries()) await put($("input", i), x);
    },
  },
  "a card number in four inputs, sent as text and as a number": {
    secret: CARD,
    left: { state0: { number: "[redacted]", n: "[redacted]" } },
    page: (h, { useState }) => () => {
      const [, setSent] = useState({ number: "", n: 0 });
      const all = () => [0, 1, 2, 3].map((i) => $("input", i).value).join("");
      return h("main", null, ...[0, 1, 2, 3].map((i) => h("input", { key: i, autoComplete: "cc-number", defaultValue: "" })), h("button", { onClick: () => setSent({ number: all(), n: Number(all()) }) }));
    },
    use: async () => {
      for (let i = 0; i < 4; i++) await type($("input", i), CARD.slice(0, 4));
      await click();
    },
  },
  "a card number behind a mask, kept as digits": {
    secret: CARD.slice(0, 4),
    left: { state0: "[redacted]" },
    page: (h, { useState }) => () => {
      const [, setDigits] = useState("");
      return h("input", { autoComplete: "cc-number", defaultValue: "", onChange: (e: E) => setDigits(e.target.value.replace(/\D/g, "")) });
    },
    use: async () => {
      for (let i = 3; i <= 16; i++) await put($("input"), CARD.slice(0, i).padEnd(16, "_").replace(/(.{4})(?=.)/g, "$1 "));
    },
  },
  "there when the page came, and cleared by the first change": {
    secret: "hunter2",
    left: { state0: { code: "" } },
    page: (h, { useState }) => () => {
      const [form, setForm] = useState({ code: "hunter2" });
      return h("main", null, h("input", { type: "password", value: form.code, onChange: () => {} }), h("button", { onClick: () => setForm({ code: "" }) }));
    },
    use: () => click(),
  },
  "a field whose label comes after it": {
    secret: CARD,
    left: { state0: "Card number", state1: { field: "[redacted]", city: "Oslo" } },
    page: (h, { useState }) => () => {
      const [text, setText] = useState("");
      const [f, setF] = useState({ field: "", city: "" });
      const field = (k: "field" | "city") => h("input", { id: k, value: f[k], onChange: (e: E) => setF({ ...f, [k]: e.target.value }) });
      return h("main", null, h("label", { htmlFor: "field" }, text), field("field"), field("city"), h("button", { onClick: () => setText("Card number") }));
    },
    use: async () => (await type($("input", 1), "Oslo"), await click(), await type($("input"), CARD)),
  },
  "a field whose hint comes after it": {
    secret: CARD,
    left: { state0: "cc-number", state1: { field: "[redacted]" } },
    page: (h, { useState }) => () => {
      const [hint, setHint] = useState("");
      const [f, setF] = useState({ field: "" });
      return h("main", null, h("input", { autoComplete: hint, value: f.field, onChange: (e: E) => setF({ field: e.target.value }) }), h("button", { onClick: () => setHint("cc-number") }));
    },
    use: async () => (await type($("input"), "4"), await click(), await type($("input"), CARD)),
  },
  "filled in by the page itself, and marked by its label only": {
    secret: CARD,
    left: { state0: { field: "[redacted]", again: "[redacted]" } },
    page: (h, { useState }) => () => {
      const [f, setF] = useState({ field: "", again: "" });
      return h("main", null, h("label", null, "Card number", h("input", { value: f.field, onChange: () => {} })), h("button", { onClick: () => setF(f.field ? { ...f, again: f.field } : { field: CARD, again: "" }) }));
    },
    use: async () => (await click(), await click()),
  },
  "one input for all steps: the e-mail address, then the password": {
    secret: "hunter2",
    left: { state0: { step: 2, email: "ann@example.com", secret: "[redacted]" } },
    page: (h, { useState }) => () => {
      const [f, setF] = useState({ step: 1, email: "", secret: "" });
      const k = f.step === 1 ? "email" : "secret";
      return h("form", null, h("input", { type: f.step === 1 ? "text" : "password", value: f[k], onChange: (e: E) => setF({ ...f, [k]: e.target.value }) }), h("button", { type: "button", onClick: () => setF({ ...f, step: 2 }) }));
    },
    use: async () => (await type($("input"), "ann@example.com"), await click(), await type($("input"), "hunter2")),
  },
  "one input for all steps: the city, then the card": {
    secret: CARD,
    left: { state0: { step: 2, city: "Oslo", number: "[redacted]" } },
    page: (h, { useState }) => () => {
      const [f, setF] = useState({ step: 1, city: "", number: "" });
      const k = f.step === 1 ? "city" : "number";
      return h("form", null, h("input", { name: f.step === 1 ? "city" : "cardNumber", value: f[k], onChange: (e: E) => setF({ ...f, [k]: e.target.value }) }), h("button", { type: "button", onClick: () => setF({ ...f, step: 2 }) }));
    },
    use: async () => (await type($("input"), "Oslo"), await click(), await type($("input"), CARD)),
  },
  "a password shown before it is typed": {
    secret: "hunter2",
    left: { state0: true, state1: "[redacted]" },
    page: (h, { useState }) => () => {
      const [shown, setShown] = useState(false);
      const [text, setText] = useState("");
      return h("main", null, h("input", { type: shown ? "text" : "password", value: text, onChange: (e: E) => setText(e.target.value) }), h("button", { onClick: () => setShown(true) }));
    },
    use: async () => (await click(), await type($("input"), "hunter2")),
  },
};

describe("autoState React: what an input for a secret held (CONTRACT §4)", () => {
  for (const [title, p] of Object.entries(pages))
    it.each(["Checkout", ""])(`${title} (component name: "%s")`, async (name) => {
      await mount(p.page(R.React.createElement, R.React), name);
      await p.use();
      expect(rt.discoveryStats()?.react?.errors).toBe(0);
      for (const secret of [p.secret].flat()) expect(record()).not.toContain(secret);
      const store = rt.stores().find((s) => s.name !== "Form")!.name;
      expect(rt.internals.hub.get(store)!.value).toEqual(p.left);
    });

  it("what is typed elsewhere is recorded, and so are short texts and numbers that a secret starts with", async () => {
    await mount(() => {
      const { createElement: h, useState } = R.React;
      const [f, setF] = useState({ pin: "", city: "", floor: "", size: 0 });
      return h("main", null, ...(["pin", "city", "floor"] as const).map((k) => h("input", { key: k, type: k === "pin" ? "password" : "text", value: f[k], onChange: (e: E) => setF({ ...f, [k]: e.target.value, size: e.target.value.length }) })));
    }, "Booking");
    await type($("input"), "12345");
    await type($("input", 1), "Bergen");
    await type($("input", 2), "12");
    expect(rt.internals.hub.get("Booking")!.value).toEqual({ state0: { pin: "[redacted]", city: "Bergen", floor: "12", size: 2 } });
  });

  it("asks no input for its labels but the one typed into: a browser searches the whole page for them", async () => {
    const real = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "labels")!;
    const asked = new Set<string>();
    Object.defineProperty(HTMLInputElement.prototype, "labels", {
      configurable: true,
      get(this: HTMLInputElement) {
        asked.add(this.id);
        return real.get!.call(this);
      },
    });
    try {
      await mount(() => {
        const { createElement: h, useState } = R.React;
        const [page, setPage] = useState(1);
        const rows = Array.from({ length: 50 }, (_, i) => h("label", { key: `${page} ${i}` }, `Row ${i}`, h("input", { id: `r${page}-${i}`, type: "checkbox" })));
        return h("main", null, h("input", { id: "search" }), rows, h("button", { onClick: () => setPage(page + 1) }));
      }, "Orders");
      await click();
      expect(rt.internals.hub.valueAt("Orders.state0")).toBe(2);
      expect([...asked]).toEqual([]);
      await type($("input"), "ann");
      expect([...asked]).toEqual(["search"]);
    } finally {
      Object.defineProperty(HTMLInputElement.prototype, "labels", real);
    }
  });

  it("a page without such an input costs no copy of its state", async () => {
    let set!: (v: unknown) => void;
    await mount(() => {
      const [v, s] = R.React.useState({ rows: [] as unknown[] });
      set = s;
      return R.React.createElement("p", null, (v as { rows: unknown[] }).rows.length);
    }, "Orders");
    const next = { rows: [{ id: 1, name: "Ann" }] };
    set(next);
    await drain(8);
    expect((rt.internals.hub.get("Orders")!.value as { state0: unknown }).state0).toBe(next);
  });
});
