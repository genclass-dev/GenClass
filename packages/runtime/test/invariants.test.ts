import { describe, expect, it } from "vitest";
import { InvariantMiner } from "../src/state/invariants.js";
import { flatten } from "../src/state/fields.js";
import { defaultScript, ManualDecider, setup } from "./helpers.js";

type Item = { id: number; price: number; qty: number };

function leaves(stores: Record<string, unknown>) {
  const m = new Map();
  for (const [k, v] of Object.entries(stores)) for (const [p, l] of flatten(k, v)) m.set(p, l);
  return m;
}

describe("invariant miner (CONTRACT §4)", () => {
  it("learns len/sum/equality relations after 3 settled changes and drops falsified candidates", () => {
    const m = new InvariantMiner();
    const cart = (items: Item[], extra = 0) => ({
      items,
      count: items.length,
      total: items.reduce((s, i) => s + i.price * i.qty, 0) + extra,
      badgeCount: items.length,
    });
    const states = [
      cart([{ id: 1, price: 2, qty: 1 }]),
      cart([{ id: 1, price: 2, qty: 2 }]),
      cart([{ id: 1, price: 2, qty: 2 }, { id: 2, price: 5, qty: 1 }, { id: 5, price: 3, qty: 1 }]),
      cart([{ id: 2, price: 5, qty: 3 }, { id: 5, price: 3, qty: 1 }, { id: 6, price: 1, qty: 4 }]),
      cart([{ id: 2, price: 5, qty: 3 }, { id: 3, price: 1, qty: 1 }, { id: 6, price: 1, qty: 4 }]),
      cart([{ id: 2, price: 5, qty: 3 }, { id: 3, price: 1, qty: 1 }, { id: 4, price: 2, qty: 2 }]),
    ];
    for (const s of states) {
      m.noteChanged(["cart.items", "cart.count", "cart.total", "cart.badgeCount"]);
      expect(m.observe(leaves({ cart: s }), 0).violations).toEqual([]);
    }
    const learned = m.learned().map((x) => x.text);
    expect(learned).toContain("cart.count == len(cart.items)");
    expect(learned).toContain("cart.total == sum(cart.items[*].price * cart.items[*].qty)");
    expect(learned).toContain("cart.count == cart.badgeCount");
    expect(learned).toContain("cart.items[*].id unique");
    // a violation
    m.noteChanged(["cart.total"]);
    const bad = { ...cart([{ id: 2, price: 5, qty: 3 }]), total: 99 };
    const v = m.observe(leaves({ cart: bad }), 0).violations;
    expect(v.map((x) => x.text)).toContain("cart.total == sum(cart.items[*].price * cart.items[*].qty)");
    expect(v.find((x) => x.text.startsWith("cart.total"))!.values).toMatch(/cart\.total = 99, sum\(.*\) = 15/);
  });

  it("does not learn relations from fields that never changed together", () => {
    const m = new InvariantMiner();
    for (let i = 1; i <= 5; i++) {
      m.noteChanged(["a.x"]);
      m.observe(leaves({ a: { x: i, y: 7 } }), 0);
    }
    expect(m.learned().map((x) => x.text)).not.toContain("a.y >= 0");
    expect(m.learned().map((x) => x.text)).toContain("a.x >= 0");
  });

  it("skips fields under id-like keys (dynamic collections)", () => {
    const m = new InvariantMiner();
    for (let i = 1; i <= 4; i++) {
      m.noteChanged(["db.byId"]);
      m.observe(leaves({ db: { byId: { [String(100 + i)]: { title: "t" + i } } } }), 0);
    }
    expect(m.learned().some((x) => x.text.includes("byId"))).toBe(false);
  });
});

describe("inconsistency trigger and rollback", () => {
  it("raises once per violation episode at a settled point; rollback restores the last consistent state", async () => {
    const { rt, clock, decider } = setup({ mode: "heal", script: defaultScript({ inconsistency: { diagnosis: "inconsistent", action: "rollback" } }) });
    const cart = rt.atom("cart", { items: [] as Item[], count: 0, total: 0 });
    const add = (it: Item) =>
      rt.user({ kind: "click", target: 'button "Add"' }, () => {
        const items = [...cart.get().items, it];
        cart.set({ items, count: items.length, total: items.reduce((s, i) => s + i.price * i.qty, 0) });
      });
    for (let i = 1; i <= 4; i++) {
      add({ id: i, price: i, qty: 1 });
      await clock.advance(200);
    }
    expect(rt.miner.learned().map((x) => x.text)).toContain("cart.count == len(cart.items)");
    // an inconsistent write (a buggy code path forgets count and total)
    rt.user({ kind: "click", target: 'button "Quick add"' }, () => cart.set({ ...cart.get(), items: [...cart.get().items, { id: 9, price: 9, qty: 1 }] }));
    await clock.advance(200);
    const calls = decider.calls.filter((c) => c.trigger === "inconsistency");
    expect(calls.length).toBe(1);
    const facts = (calls[0].state.facts as string[]).join("\n");
    expect(facts).toMatch(/cart\.count == len\(cart\.items\) no longer holds: cart\.count = 4, len\(cart\.items\) = 5/);
    // rollback ran (heal mode): back to 4 items
    expect(cart.get().items.length).toBe(4);
    expect(cart.get().count).toBe(4);
    const rec = rt.interventions()[0];
    expect(rec.action).toBe("rollback");
    rec.undo!();
    expect(cart.get().items.length).toBe(5);
    // the episode continues (still violated): no second trigger
    await clock.advance(500);
    expect(decider.calls.filter((c) => c.trigger === "inconsistency").length).toBe(1);
  });

  it("ignores transient states between writes that are not settled", async () => {
    const { rt, clock, decider } = setup();
    const s = rt.atom("s", { items: [] as number[], count: 0 });
    for (let i = 1; i <= 6; i++) {
      // two separate writes 10 ms apart: the intermediate state violates count == len(items), but is never settled
      rt.user({ kind: "click", target: "button" }, () => s.set({ ...s.get(), items: [...s.get().items, i] }));
      await clock.advance(10);
      rt.user({ kind: "click", target: "button" }, () => s.set({ ...s.get(), count: s.get().items.length }));
      await clock.advance(200);
    }
    expect(rt.miner.learned().map((x) => x.text)).toContain("s.count == len(s.items)");
    expect(decider.calls.filter((c) => c.trigger === "inconsistency").length).toBe(0);
  });

  it("expect() predicates are checked from the start", async () => {
    const { rt, clock, decider } = setup();
    const a = rt.atom("a", 1);
    rt.expect("a stays positive", () => a.get() > 0);
    rt.user({ kind: "click", target: "button" }, () => a.set(-1));
    await clock.advance(200);
    const call = decider.calls.find((c) => c.trigger === "inconsistency")!;
    expect((call.state.facts as string[])[0]).toBe('The developer invariant "a stays positive" no longer holds.');
  });
});

describe("inconsistency rollback and protected writers (CONTRACT §8, OPTIONS-SPEC §4.4)", () => {
  // A protected request's chain (its response handler) breaks a learned relation: heal's rollback would restore the
  // whole store to the snapshot before it, undoing the protected chain's writes. Ops under a protected op inherit the
  // protection, so those writes are never acted on: the inconsistency is decided (detection) but rollback and resync
  // are not offered.
  async function checkout(protect: string[]) {
    const s = setup({ mode: "heal", requests: { protect }, script: defaultScript({ inconsistency: { diagnosis: "inconsistent", action: "rollback" } }) });
    s.server.on("POST", "/api/checkout", { body: { ok: true }, latency: 20 });
    const cart = s.rt.atom("cart", { items: [] as number[], count: 0 });
    for (let i = 1; i <= 4; i++) {
      s.rt.user({ kind: "click", target: 'button "Add"' }, () => {
        const items = [...cart.get().items, i];
        cart.set({ items, count: items.length });
      });
      await s.clock.advance(200);
    }
    expect(s.rt.miner.learned().map((x) => x.text)).toContain("cart.count == len(cart.items)");
    void s.fetch("/api/checkout", { method: "POST" }).then(() => cart.set({ ...cart.get(), items: [] }));
    await s.clock.advance(500);
    return { ...s, cart };
  }

  it("a protected chain's writes are not rolled back; the inconsistency is still decided", async () => {
    const { cart, decider, rt } = await checkout(["/api/checkout"]);
    expect(decider.calls.filter((c) => c.trigger === "inconsistency").length).toBe(1);
    expect(cart.get().items).toEqual([]);
    expect(rt.interventions().filter((r) => r.action === "rollback")).toEqual([]);
    const d = rt.decisions().find((x) => x.trigger === "inconsistency")!;
    expect(d.executed).toBe(false);
    expect(d.reason).toBe("protected");
  });

  it("control: the same chain without protect is rolled back in heal", async () => {
    const { cart, rt } = await checkout([]);
    expect(cart.get().items).toEqual([1, 2, 3, 4]);
    expect(rt.interventions().filter((r) => r.action === "rollback").length).toBe(1);
  });

  // The decision is made in the background: a protected chain can write the stores after the inconsistency was
  // raised and before the answer. The block is checked again when the action runs, over every write since the
  // snapshot (not only each field's last writer), and recorded at write time so a pruned op still counts.
  async function pending(protect: string[], between?: (s: Awaited<ReturnType<typeof learnCart>>) => Promise<void>) {
    const s = await learnCart(protect);
    const { cart, rt, clock } = s;
    // an unprotected click breaks the relation; the settled point raises the inconsistency, its answer is pending
    rt.user({ kind: "click", target: 'button "Add"' }, () => cart.set({ ...cart.get(), items: [...cart.get().items, 5] }));
    await clock.advance(100);
    expect(s.manual.pending.filter((p) => p.req.trigger === "inconsistency").length).toBe(1);
    if (between) await between(s);
    else {
      // the protected checkout answers: its handler empties the cart and starts a slow follow-up (the page stays busy)
      void s.fetch("/api/checkout", { method: "POST" }).then(() => {
        cart.set({ items: [], count: 0 });
        void s.fetch("/api/orders");
      });
      await clock.advance(30);
    }
    const i = s.manual.pending.findIndex((p) => p.req.trigger === "inconsistency");
    const [p] = s.manual.pending.splice(i, 1);
    p.resolve(defaultScript({ inconsistency: { diagnosis: "inconsistent", action: "rollback" } })(p.req) as never);
    await clock.advance(200);
    return s;
  }
  async function learnCart(protect: string[]) {
    const manual = new ManualDecider();
    const s = setup({ mode: "heal", requests: { protect }, decider: manual });
    s.server.on("POST", "/api/checkout", { body: { ok: true }, latency: 20 });
    s.server.on("GET", "/api/orders", { body: [], latency: 400 });
    const cart = s.rt.atom("cart", { items: [] as number[], count: 0 });
    for (let i = 1; i <= 4; i++) {
      s.rt.user({ kind: "click", target: 'button "Add"' }, () => {
        const items = [...cart.get().items, i];
        cart.set({ items, count: items.length });
      });
      await s.clock.advance(200);
    }
    expect(s.rt.miner.learned().map((x) => x.text)).toContain("cart.count == len(cart.items)");
    return { ...s, cart, manual };
  }

  it("a protected chain's writes made while the decision is pending are not rolled back", async () => {
    const { cart, rt } = await pending(["/api/checkout"]);
    expect(cart.get()).toEqual({ items: [], count: 0 });
    expect(rt.interventions().filter((r) => r.action === "rollback")).toEqual([]);
    const d = rt.decisions().find((x) => x.trigger === "inconsistency")!;
    expect(d.executed).toBe(false);
    expect(d.reason).toBe("protected");
  });

  it("control: the same pending chain without protect is rolled back", async () => {
    const { cart, rt } = await pending([]);
    expect(cart.get()).toEqual({ items: [1, 2, 3, 4], count: 4 });
    expect(rt.interventions().filter((r) => r.action === "rollback").length).toBe(1);
  });

  it("a protected write that a later unprotected write replaced still blocks the rollback", async () => {
    const { cart, rt } = await pending(["/api/checkout"], async ({ cart, fetch, clock, rt }) => {
      void fetch("/api/checkout", { method: "POST" }).then(() => cart.set({ ...cart.get(), count: 0 }));
      await clock.advance(30);
      rt.user({ kind: "click", target: 'button "Edit"' }, () => cart.set({ ...cart.get(), count: 7 }));
      await clock.advance(10);
    });
    expect(cart.get().count).toBe(7);
    expect(rt.interventions().filter((r) => r.action === "rollback")).toEqual([]);
    expect(rt.decisions().find((x) => x.trigger === "inconsistency")!.reason).toBe("protected");
  });

  it("a protected write still blocks the rollback after its op left the op registry", async () => {
    const { cart, rt } = await pending(["/api/checkout"], async ({ cart, fetch, clock, rt }) => {
      void fetch("/api/checkout", { method: "POST" }).then(() => cart.set({ items: [], count: 0 }));
      await clock.advance(30);
      for (let i = 0; i < 2100; i++) rt.op("tick", () => undefined);
    });
    expect(cart.get()).toEqual({ items: [], count: 0 });
    expect(rt.interventions().filter((r) => r.action === "rollback")).toEqual([]);
  });
});

describe("error and transition rollback and a protected request of the same user action (CONTRACT §8, OPTIONS-SPEC §4.4)", () => {
  // rollback for the error and transition triggers restores what the subject's root chain wrote: a protected request
  // started by the same click shares that root, and its response handler's writes are never acted on. The decision is
  // still made (detection); rollback is refused like any action over a protected op's writes.
  async function pay(protect: string[]) {
    const s = setup({ mode: "heal", requests: { protect }, script: defaultScript({ error: { diagnosis: "inconsistent", action: "rollback" } }) });
    s.server.on("POST", "/api/checkout", { body: { ok: true }, latency: 30 });
    s.server.on("GET", "/api/recs", { body: [1, 2], latency: 100 });
    const order = s.rt.atom("order", { status: "new" });
    const recs = s.rt.atom("recs", { items: [] as number[] });
    await s.clock.advance(200);
    s.rt.user({ kind: "click", target: 'button "Pay"' }, () => {
      void s.fetch("/api/checkout", { method: "POST", body: "{}" }).then(() => order.set({ status: "paid" }));
      void (async () => {
        const r = await s.fetch("/api/recs");
        recs.set({ items: (await r.json()) as number[] });
        s.rt.reportError(new TypeError("Cannot read properties of undefined (reading 'x')"));
      })();
    });
    await s.clock.advance(2000);
    return { ...s, order, recs };
  }

  it("error: the protected request's writes are not rolled back; the error is still decided", async () => {
    const { order, recs, rt } = await pay(["/api/checkout"]);
    expect(order.get().status).toBe("paid");
    expect(recs.get().items).toEqual([1, 2]);
    expect(rt.interventions()).toEqual([]);
    const d = rt.decisions().find((x) => x.trigger === "error")!;
    expect(d.executed).toBe(false);
    expect(d.reason).toBe("protected");
  });

  it("control: the same click without protect is rolled back in heal", async () => {
    const { order, recs, rt } = await pay([]);
    expect(order.get().status).toBe("new");
    expect(recs.get().items).toEqual([]);
    expect(rt.interventions().filter((r) => r.action === "rollback").length).toBe(1);
  });

  async function refresh(protect: string[]) {
    const s = setup({ mode: "heal", requests: { protect }, script: defaultScript({ transition: { diagnosis: "unusual", action: "rollback" } }) });
    let empty = false;
    s.server.on("GET", "/api/items", ({ n }) => ({ body: empty ? [] : [n, n + 1], latency: 40 }));
    s.server.on("POST", "/api/seen", ({ n }) => ({ body: { n }, latency: 20 }));
    const list = s.rt.atom("list", { items: [] as number[], loaded: false });
    const seen = s.rt.atom("seen", { n: 0 });
    const load = () =>
      s.rt.user({ kind: "click", target: 'button "Refresh"' }, () => {
        void s.fetch("/api/seen", { method: "POST", body: "{}" }).then(async (r) => seen.set((await r.json()) as { n: number }));
        void (async () => {
          const items = (await (await s.fetch("/api/items")).json()) as number[];
          list.set({ items, loaded: true });
        })();
      });
    for (let i = 0; i < 21; i++) {
      load();
      await s.clock.advance(1000);
    }
    empty = true;
    load();
    await s.clock.advance(1000);
    return { ...s, list, seen };
  }

  it("transition: the protected request's writes are not rolled back; the transition is still decided", async () => {
    const { list, seen, rt, decider } = await refresh(["/api/seen"]);
    expect(decider.calls.filter((c) => c.trigger === "transition").length).toBe(1);
    expect(list.get().items).toEqual([]);
    expect(seen.get().n).toBe(22);
    expect(rt.interventions()).toEqual([]);
    const d = rt.decisions().find((x) => x.trigger === "transition")!;
    expect(d.executed).toBe(false);
    expect(d.reason).toBe("protected");
  });

  it("control: the same transition without protect is rolled back in heal", async () => {
    const { list, seen, rt } = await refresh([]);
    expect(list.get().items).toEqual([21, 22]);
    expect(seen.get().n).toBe(21);
    expect(rt.interventions().filter((r) => r.action === "rollback").length).toBe(1);
  });
});
