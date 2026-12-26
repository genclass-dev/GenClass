// @vitest-environment happy-dom
// Correct apps that the rule for second steps harms (src/observe/cache.ts: step, alike, same, leads; fetch.ts: outcome).
// Each visit is right in observe. The same in a real browser, with the network that ships: test/browser/harm/cases/shared.mjs.
import { afterEach, describe, expect, it } from "vitest";
import { $, click, close, get, lost, ok, page, post, type Mode, type Page } from "./answer-page.js";

afterEach(close);
const MODES: Mode[] = ["observe", "guard", "heal"];
/** What the visit gives in observe, guard and heal: it must be right in all three. */
const all = async <T>(run: (m: Mode) => Promise<T>, right: T): Promise<void> => {
  const r: T[] = [];
  for (const m of MODES) {
    r.push(await run(m));
    await close();
  }
  expect(Object.fromEntries(MODES.map((m, i) => [m, r[i]]))).toEqual({ observe: right, guard: right, heal: right });
};
const press = async (p: Page, ids: string[], gap: number): Promise<void> => {
  for (const id of ids) {
    click(id);
    await p.clock.advance(gap);
  }
  await p.clock.advance(6000);
};
const sha = (n: number) => Array.from({ length: 8 }, (_, i) => ((n + 1) * 0x9e3779b1 * (i + 3) >>> 0).toString(16).padStart(8, "0")).join("");

describe("1 and 2. steps whose cause is lost: what one caller sends at once is taken for the other caller's", () => {
  it("a file in three parts, each told by its digest: all three reach the server", async () => {
    await all(async (m) => {
      const p = await page(`<button id="b">Upload</button><p id="m"></p>`, m);
      p.server.on("POST", "/api/uploads", { status: 201, body: { id: 9 }, latency: 400 });
      p.server.on("POST", "/api/uploads/9/parts", { status: 201, body: { ok: true }, latency: 150 });
      $("b").addEventListener("click", async () => {
        const { id } = await ok(post("/api/uploads", { name: "film.mp4" }));
        await Promise.all([0, 1, 2].map(async (n) => (await lost(p, 8), ok(post(`/api/uploads/${id}/parts`, { sha256: sha(n) })))));
        $("m").textContent = "Uploaded";
      });
      await press(p, ["b", "b"], 70);
      return { page: $("m").textContent, parts: new Set(p.got("POST /api/uploads/9/parts").map((x) => x.body)).size };
    }, { page: "Uploaded", parts: 3 });
  });

  it("one press adds three rows, five minutes after a double click on another button was merged", async () => {
    await all(async (m) => {
      const p = await page(`<button id="s">Send invite</button><button id="b">Add three rows</button>`, m);
      let n = 0;
      p.server.on("POST", "/api/invites", { status: 201, body: { ok: true }, latency: 400 });
      p.server.on("POST", "/api/rows", () => ({ status: 201, body: { n: ++n }, latency: 150 }));
      const got: number[] = [];
      $("s").addEventListener("click", () => void ok(post("/api/invites", { to: 7 })));
      $("b").addEventListener("click", async () => {
        await lost(p); // (IndexedDB)
        for (const r of await Promise.all([1, 2, 3].map(() => ok(post("/api/rows", { id: crypto.randomUUID() }))))) got.push(r.n);
      });
      await press(p, ["s", "s"], 70);
      await p.clock.advance(5 * 60_000);
      await press(p, ["b"], 0);
      return got;
    }, [1, 2, 3]);
  });
});

it("5. two presses, two cards: the one that is cancelled does not take the other one with it", async () => {
  await all(async (m) => {
    const p = await page(`<button id="b">Upload notes.txt</button><ul id="l"></ul>`, m);
    p.server.on("POST", "/api/files", { status: 201, body: { id: 9 }, latency: 400 });
    p.server.on("POST", "/api/files/9/content", { body: { ok: true }, latency: 3000 });
    $("b").addEventListener("click", async () => {
      const c = new AbortController();
      const li = document.createElement("li");
      li.innerHTML = "<b>Uploading</b><button>Cancel</button>";
      li.lastElementChild!.addEventListener("click", () => c.abort());
      $("l").append(li);
      try {
        const { id } = await ok(post("/api/files", { name: "notes.txt" }));
        await ok(post(`/api/files/${id}/content`, { text: "Hi" }, { signal: c.signal }));
        li.firstElementChild!.textContent = "Done";
      } catch (e) {
        li.firstElementChild!.textContent = (e as Error).name === "AbortError" ? "Cancelled" : "Failed";
      }
    });
    click("b");
    await p.clock.advance(70);
    click("b");
    await p.clock.advance(1500);
    click($("l").children[0].lastElementChild!);
    await p.clock.advance(8000);
    return [...$("l").children].map((x) => x.firstElementChild!.textContent);
  }, ["Cancelled", "Done"]);
});

describe("3. an id that the page has from elsewhere than a GET that fetch read is not made up", () => {
  const IDS = ["3f1c2a44-9b1d-4c5e-8f00-0a1b2c3d4e5f", "7d9e8b11-2c3d-4e5f-9a1b-5f4e3d2c1b0a"];
  const run = (ids: unknown[], read: (p: Page) => Promise<unknown[]>) => async (m: Mode) => {
    const p = await page(`<button id="b">Approve</button><ul>${ids.map((x) => `<li data-id="${x}">Post</li>`).join("")}</ul>`, m);
    p.server.on("GET", "/api/queue", { body: ids.map((id) => ({ id })), latency: 50 });
    p.server.on("POST", "/graphql", { body: { data: { queue: ids.map((id) => ({ id })) } }, latency: 50 });
    p.server.on("POST", "/api/reviews", { body: { ok: true }, latency: 400 });
    p.server.on("POST", "/api/approved", { body: { ok: true }, latency: 150 });
    const reading = read(p);
    await p.clock.advance(1000);
    const list = await reading;
    $("b").addEventListener("click", async () => {
      const next = list.shift();
      await ok(post("/api/reviews", { for: "queue" }));
      await ok(post("/api/approved", { post: next }));
    });
    await press(p, ["b", "b"], 150);
    return p.got("POST /api/approved").map((x) => JSON.parse(x.body).post);
  };
  it("(read with GET it is known)", () => all(run(IDS, async () => (await ok(get("/api/queue"))).map((x: { id: string }) => x.id)), IDS));
  it("it stands in the page", () => all(run(IDS, async () => [...document.querySelectorAll("li")].map((x) => x.dataset.id)), IDS));
  it("it came with a GraphQL query (a POST)", () => all(run(IDS, async () => (await ok(post("/graphql", { query: "query Queue { queue { id } }" }))).data.queue.map((x: { id: string }) => x.id)), IDS));
  it("4. read with GET, but it is the time the entry was made", () => {
    const times = [1766700000123, 1766700000456];
    return all(run(times, async () => (await ok(get("/api/queue"))).map((x: { id: number }) => x.id)), times);
  });
});

describe("6. a write that only renews the pass, at the usual addresses", () => {
  it.each(["/api/token/refresh/", "/api/token/", "/api/auth/refresh", "/api/uploads/sign"])("%s, then {add: 1}: each press of More counts", (url) =>
    all(async (m) => {
      const p = await page(`<button id="b">More</button><b id="n">0</b>`, m);
      let server = 0;
      p.server.on("POST", url, { body: { access: "k1" }, latency: 400 });
      p.server.on("POST", "/api/cart/lamp", ({ body }) => ((server += JSON.parse(body!).add), { body: { ok: true }, latency: 150 }));
      $("b").addEventListener("click", async () => {
        await ok(post(url, { refresh: "r1" }));
        await ok(post("/api/cart/lamp", { add: 1 }));
        $("n").textContent = `${+$("n").textContent! + 1}`;
      });
      await press(p, ["b", "b"], 130);
      return { shown: +$("n").textContent!, server };
    }, { shown: 2, server: 2 }),
  );
});

it("8. nine seats of a plan that is one element: the first press is forgotten, and a seat is lost", async () => {
  await all(async (m) => {
    const p = await page(`<div id="b" role="img" aria-label="Hall">plan</div>`, m);
    p.server.on("POST", "/api/start", { body: { ok: true }, latency: 2500 });
    p.server.on("POST", "/api/picks", { status: 201, body: { ok: true }, latency: 150 });
    $("b").addEventListener("click", async (e) => {
      const seat = `3f1c2a44-9b1d-4c5e-8f00-0a1b2c3d${(e as MouseEvent).clientX}`;
      await ok(post("/api/start", { for: "hall" }));
      await ok(post("/api/picks", { seat }));
    });
    for (let i = 0; i < 9; i++) {
      click("b", { clientX: 1040 + 50 * i, clientY: 40 });
      await p.clock.advance(i ? 250 : 120);
    }
    await p.clock.advance(9000);
    return new Set(p.got("POST /api/picks").map((x) => x.body)).size;
  }, 9);
});

it("10. an import of 200 rows with ids of their own: the app's call of fetch() returns at once", async () => {
  const run = async (m: Mode) => {
    const p = await page(`<button id="b">Import</button>`, m);
    for (let i = 0; i < 40; i++) {
      p.server.on("GET", `/api/list/${i}`, { body: { rows: Array.from({ length: 2500 }, () => crypto.randomUUID()) }, latency: 10 }); // 100 KB
      void get(`/api/list/${i}`);
      await p.clock.advance(50);
    }
    p.server.on("POST", "/api/imports", { body: { ok: true }, latency: 400 });
    p.server.on("POST", "/api/rows", { status: 201, body: { ok: true }, latency: 150 });
    let most = 0;
    $("b").addEventListener("click", async () => {
      await ok(post("/api/imports", { from: "csv" }));
      const rows = Array.from({ length: 200 }, (_, n) => ({ id: crypto.randomUUID(), n }));
      const t = performance.now();
      const r = post("/api/rows", { rows });
      most = Math.max(most, performance.now() - t);
      await ok(r);
    });
    await press(p, ["b", "b"], 70);
    await close();
    return most;
  };
  expect(await run("observe")).toBeLessThan(100);
  expect(await run("guard")).toBeLessThan(100);
}, 60_000);
