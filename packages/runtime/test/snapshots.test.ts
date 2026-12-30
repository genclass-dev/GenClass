// Snapshots of store values (CONTRACT §4: the hub keeps the last consistent snapshot for `rollback`) and the copies
// GenClass hands back to the app (§7 `rollback` and its undo, a deferred write's re-run, a held in-place update).
import { describe, expect, it } from "vitest";
import { cloneValue } from "../src/state/fields.js";
import { ManualDecider, defaultScript, setup } from "./helpers.js";

class Line {
  constructor(
    public sku: string,
    public qty: number,
  ) {}
  total(): number {
    return this.qty * 2;
  }
}

class Money {
  #cents: number;
  constructor(cents: number) {
    this.#cents = cents;
  }
  add(c: number): Money {
    return new Money(this.#cents + c);
  }
  get cents(): number {
    return this.#cents;
  }
}

type Node = { id: string; parent?: Node; children: Node[] };

/** A tree whose children point back to their parent (a cyclic plain-object graph). */
function tree(children: number): Node {
  const root: Node = { id: "root", children: [] };
  for (let i = 0; i < children; i++) root.children.push({ id: `c${i}`, parent: root, children: [] });
  return root;
}

const snaps = (rt: unknown) => (rt as { snaps: { values: Map<string, unknown> }[] }).snaps;

describe("snapshot copies (CONTRACT §4 State)", () => {
  it("cloneValue copies each object once: cycles and shared references keep their shape", () => {
    const shared = { x: 1 };
    const t = tree(2);
    const c = cloneValue({ t, a: shared, b: [shared], f() {} });
    expect(c.t).not.toBe(t);
    expect(c.t.children[0].parent).toBe(c.t);
    expect(c.t.children[1].parent).toBe(c.t);
    expect(c.a).not.toBe(shared);
    expect(c.b[0]).toBe(c.a);
    expect(c.a).toEqual({ x: 1 });
  });

  it("cloneValue keeps class instances (prototype, methods, #private fields) and copies plain data, Map, Set and Date", () => {
    const line = new Line("a", 1);
    const when = new Date(5);
    const v = { lines: [line], money: new Money(100), m: new Map([["k", { n: 1 }]]), s: new Set([1]), when };
    const c = cloneValue(v);
    expect(c.lines[0]).toBe(line);
    expect(c.lines[0].total()).toBe(2);
    expect(c.money.add(5).cents).toBe(105);
    expect(c.lines).not.toBe(v.lines);
    expect(c.m).not.toBe(v.m);
    expect(c.m.get("k")).toEqual({ n: 1 });
    expect(c.m.get("k")).not.toBe(v.m.get("k"));
    expect([...c.s]).toEqual([1]);
    expect(c.when).not.toBe(when);
    expect(c.when.getTime()).toBe(5);
  });

  it("observe: the settled point's snapshot of a cyclic tree in a store that also holds a function takes linear time", async () => {
    const { rt, clock } = setup({ mode: undefined });
    const outline = rt.atom("outline", { tree: tree(3), selected: "", select() {} });
    rt.user({ kind: "click", target: 'button "c1"' }, () => outline.set({ ...outline.get(), selected: "c1" }));
    const t0 = performance.now();
    await clock.advance(200);
    const ms = performance.now() - t0;
    const last = snaps(rt).at(-1)!.values.get("outline") as { tree: Node; selected: string };
    expect(last.selected).toBe("c1");
    expect(last.tree.children[2].parent).toBe(last.tree);
    expect(ms).toBeLessThan(1000); // (far more than it needs: the machine may be busy)
  });

  it("stores GenClass cannot write (observed, discovered) are not copied: rollback never restores them", () => {
    const { rt } = setup({ mode: undefined });
    rt.atom("a", { n: 1 });
    rt.hub.register("seen", "observed", { tree: tree(3), f() {} }, {});
    expect([...rt.hub.snapshot().keys()]).toEqual(["a"]);
  });

  it("a store whose root is one collection field (more than 32 keys): each snapshot holds the current values", async () => {
    const { rt, clock } = setup({ mode: "heal" });
    const init: Record<string, number> = {};
    for (let i = 0; i < 40; i++) init[`k${i}`] = 0;
    const users = rt.atom("users", init);
    users.set({ ...users.get(), k1: 1 });
    await clock.advance(200);
    users.set({ ...users.get(), k1: 2, k2: 7 });
    await clock.advance(200);
    const last = snaps(rt).at(-1)!.values.get("users") as Record<string, number>;
    expect({ k1: last.k1, k2: last.k2 }).toEqual({ k1: 2, k2: 7 });
    users.set({ ...users.get(), k1: 99 });
    rt.rollback(["users"]);
    expect({ k1: users.get().k1, k2: users.get().k2 }).toEqual({ k1: 2, k2: 7 });
  });

  it("a store with a dot in its name: each snapshot holds the current values, with more than 32 keys or fewer", async () => {
    const { rt, clock } = setup({ mode: "heal" });
    const init: Record<string, number> = {};
    for (let i = 0; i < 40; i++) init[`k${i}`] = 0;
    const users = rt.atom("app.users", init);
    const form = rt.atom("checkout.form", { a: 0, b: 0 });
    users.set({ ...users.get(), k1: 1 });
    form.set({ a: 1, b: 0 });
    await clock.advance(200);
    users.set({ ...users.get(), k1: 2, k2: 7 });
    form.set({ a: 2, b: 7 });
    await clock.advance(200);
    const last = snaps(rt).at(-1)!.values;
    const u = last.get("app.users") as Record<string, number>;
    expect({ k1: u.k1, k2: u.k2 }).toEqual({ k1: 2, k2: 7 });
    expect(last.get("checkout.form")).toEqual({ a: 2, b: 7 });
    users.set({ ...users.get(), k1: 99 });
    form.set({ a: 99, b: 99 });
    rt.rollback(["app.users", "checkout.form"]);
    expect({ k1: users.get().k1, k2: users.get().k2 }).toEqual({ k1: 2, k2: 7 });
    expect(form.get()).toEqual({ a: 2, b: 7 });
  });

  it("a top-level key with a dot in it (\"editor.fontSize\"): each snapshot holds its current value", async () => {
    const { rt, clock } = setup({ mode: "heal" });
    const settings = rt.atom("settings", { "editor.fontSize": 10, theme: "light" });
    settings.set({ "editor.fontSize": 11, theme: "light" });
    await clock.advance(200);
    settings.set({ "editor.fontSize": 12, theme: "light" });
    await clock.advance(200);
    expect(snaps(rt).at(-1)!.values.get("settings")).toEqual({ "editor.fontSize": 12, theme: "light" });
    settings.set({ "editor.fontSize": 30, theme: "dark" });
    rt.rollback(["settings"]);
    expect(settings.get()).toEqual({ "editor.fontSize": 12, theme: "light" });
  });

  it("observe: a root collection whose entries point at each other is copied once per snapshot and keeps its shared references", async () => {
    const { rt, clock } = setup({ mode: undefined });
    const root: Node = { id: "r", children: [] };
    const byId: Record<string, Node> = { r: root };
    for (let i = 0; i < 2000; i++) root.children.push((byId[`c${i}`] = { id: `c${i}`, parent: root, children: [] }));
    const nodes = rt.atom("nodes", byId);
    nodes.set({ ...nodes.get(), c0: { ...byId.c0 } });
    await clock.advance(200);
    nodes.set({ ...nodes.get(), extra: { id: "x", parent: root, children: [] } });
    const t0 = performance.now();
    await clock.advance(200);
    const ms = performance.now() - t0;
    const last = snaps(rt).at(-1)!.values.get("nodes") as Record<string, Node>;
    expect(last.extra.id).toBe("x");
    expect(last.c1.parent).toBe(last.r);
    expect(last.extra.parent).toBe(last.r);
    expect(last.r.children[1]).toBe(last.c1);
    expect(ms).toBeLessThan(1000); // (far more than it needs: the machine may be busy)
  });
});

describe("copies written back into the app (CONTRACT §7 rollback, §4 deferred and held writes)", () => {
  it("rollback and its undo keep class instances working", async () => {
    const { rt, clock } = setup({ mode: "heal" });
    const line = new Line("a", 1);
    const cart = rt.atom("cart", { lines: [line], money: new Money(100), count: 0 });
    cart.set({ ...cart.get(), count: 1 });
    await clock.advance(200);
    const live = cart.get();
    cart.set({ ...live, count: 99 });
    const before = cart.get();
    const effect = rt.rollback(["cart"]);
    expect(cart.get().count).toBe(1);
    expect(cart.get().lines[0]).toBeInstanceOf(Line);
    expect(cart.get().lines[0].total()).toBe(2);
    expect(cart.get().money.add(1).cents).toBe(101);
    effect.undo!();
    expect(cart.get()).toEqual(before);
    expect(cart.get().count).toBe(99);
    expect(cart.get().lines[0]).toBeInstanceOf(Line);
    expect(cart.get().lines[0].total()).toBe(2);
    expect(cart.get().money.add(1).cents).toBe(101);
  });

  it("undo restores the replaced values when the store's setter changes its object in place (Object.assign)", async () => {
    const { rt, clock } = setup({ mode: "heal" });
    const state = { count: 0, name: "a" };
    const form = rt.guard("form", { get: () => state, set: (v) => void Object.assign(state, v) });
    form.set({ ...form.get(), count: 1 });
    await clock.advance(200);
    form.set({ ...form.get(), count: 99 });
    const effect = rt.rollback(["form"]);
    expect(state.count).toBe(1);
    effect.undo!();
    expect(state.count).toBe(99);
    expect(form.get()).toEqual({ count: 99, name: "a" });
  });

  it("a deferred write re-runs its updater on a copy that keeps class instances", async () => {
    const { rt, clock } = setup({ triage: "always", policy: { holdWrites: true }, script: defaultScript({ mutation: { diagnosis: "conflict", action: "defer" } }) });
    const w = rt.atom("wallet", { money: new Money(100), n: 0 });
    let finish!: () => void;
    void rt.op("load", () => new Promise<void>((r) => (finish = r)));
    void rt.op("load", () => w.set((s) => ({ ...s, n: s.n + 1 })));
    await clock.flush();
    expect(w.get().n).toBe(0);
    finish();
    await clock.advance(100);
    expect(w.get().n).toBe(1);
    expect(w.get().money).toBeInstanceOf(Money);
    expect(w.get().money.add(5).cents).toBe(105);
  });

  it("a held in-place update is detached into a copy that keeps class instances", async () => {
    const manual = new ManualDecider();
    const { rt, clock } = setup({ decider: manual, triage: "always", policy: { holdWrites: true } });
    const cart = rt.atom("cart", { items: [1] as number[], money: new Money(100) });
    cart.set((c) => {
      c.items.push(2);
      return c;
    });
    expect(cart.get().items.length).toBe(1);
    manual.answer(defaultScript({ mutation: { diagnosis: "expected", action: "apply" } }));
    await clock.flush();
    expect(cart.get().items).toEqual([1, 2]);
    expect(cart.get().money).toBeInstanceOf(Money);
    expect(cart.get().money.add(1).cents).toBe(101);
  });
});
