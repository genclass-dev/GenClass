// What `npx @genclass/runtime init` reports (POST /api/v1/installed, src/installs.ts) and the card both waiting pages
// show (src/connect-ways.ts): Get started's step 2 and an app's dashboard with no data yet. The Dec 10 recording that
// led to it: a new user sat 18 minutes on Get started's spinner and 20 on the dashboard's Connect block, which led
// with the bare command and never said that a page on localhost sends nothing.
import { describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import worker from "../src/index.js";
import { connectWays, WAIT_WHY_MS, WAYS_JS } from "../src/connect-ways.js";
import { agentPrompt, dashboardPage } from "../src/pages.js";
import { waitLine } from "../src/installs.js";
import { advance, call, cliToken, createApp, detection, ORIGIN, refusingLimiter, resetClock, sendBatch, setup, signedIn } from "./account-helpers.js";
import { d1 } from "./d1.js";
import type { Env } from "../src/collector.js";

const post = (env: Env, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
  call(env, "POST", "/api/v1/installed", { body: typeof body === "string" ? body : JSON.stringify(body), origin: null, headers });

describe("POST /api/v1/installed: what init reports once GenClass is in an app", () => {
  it("keeps one row per app under its own key: the framework, the runtime, the mode, the times and a count", async () => {
    resetClock();
    const { env, sql } = setup();
    const s = await signedIn(env);
    const app = await createApp(env, s.cookie, "Shop");
    expect((await post(env, { token: app.token, framework: "Vite + React", runtime: "0.3.1", mode: "heal" })).status).toBe(204);
    advance(60_000);
    expect((await post(env, { token: app.token, framework: "Vite + React\u0007", runtime: "0.3.1", mode: "nonsense" })).status).toBe(204);
    const rows = sql.rows("SELECT * FROM installs");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ token: app.token, framework: "Vite + React", runtime: "0.3.1", mode: null, n: 2, first_at: "2026-10-13T12:00:00.000Z", at: "2026-10-13T12:01:00.000Z" });
    // also under /api, as /v1/events is
    expect((await call(env, "POST", "/v1/installed", { body: { token: app.token }, origin: null })).status).toBe(204); // the worker's own address
  });

  it("refuses what is not a report: no app with that key, not JSON, the wrong method or type, too long, too many", async () => {
    const { env, sql } = setup();
    expect((await post(env, { token: "gc_Nobody0123456789abcdef" })).status).toBe(404);
    expect((await post(env, { token: "not a token" })).status).toBe(404);
    expect((await post(env, "{nope")).status).toBe(400);
    expect((await post(env, "[]")).status).toBe(400);
    expect((await post(env, { token: "x", pad: "y".repeat(2000) })).status).toBe(413);
    expect((await post(env, { token: "x" }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await call(env, "GET", "/api/v1/installed", { origin: null })).status).toBe(405);
    const limited = { ...env, LIMIT: refusingLimiter };
    expect((await post(limited, { token: "x" })).status).toBe(429);
    expect(sql.rows("SELECT * FROM installs")).toHaveLength(0);
  });

  it("a database without migration 0043 writes nothing and the pages wait as before", async () => {
    const sql = d1();
    sql.db.exec("DROP TABLE installs");
    const { env } = setup({ DB: sql.api });
    const s = await signedIn(env);
    const app = await createApp(env, s.cookie, "Shop");
    expect((await post(env, { token: app.token })).status).toBe(204);
    const list = (await (await call(env, "GET", "/api/account/projects", { cookie: s.cookie })).json()) as any;
    expect(list.projects[0].installed).toBeUndefined();
    const gs = await (await call(env, "GET", "/account/get-started", { cookie: s.cookie })).text();
    expect(gs).toContain("Waiting for the first visit");
    const dash = await call(env, "GET", `/account/apps/${app.id}`, { cookie: s.cookie });
    expect(dash.status).toBe(200);
  });

  it("goes with its app, and the daily sweep takes rows whose app is gone", async () => {
    const { env, sql } = setup();
    const s = await signedIn(env);
    const app = await createApp(env, s.cookie, "Shop");
    await post(env, { token: app.token });
    expect((await call(env, "DELETE", `/api/account/projects/${app.id}`, { body: { confirm: "delete" }, cookie: s.cookie })).status).toBe(204);
    expect(sql.rows("SELECT * FROM installs")).toHaveLength(0);
    sql.db.prepare("INSERT INTO installs (token, at, first_at) VALUES ('gc_Gone0123456789abcdefgh', 'x', 'x')").run();
    const waits: Promise<unknown>[] = [];
    await worker.scheduled({}, env, { waitUntil: (p) => waits.push(p) });
    await Promise.all(waits);
    expect(sql.rows("SELECT * FROM installs")).toHaveLength(0);
  });
});

describe("the waiting pages say what init reported", () => {
  it("the app list carries it for an app with no visit yet, and drops it once the first visit came", async () => {
    resetClock();
    const { env } = setup();
    const s = await signedIn(env);
    const app = await createApp(env, s.cookie, "Shop");
    const list = async () => ((await (await call(env, "GET", "/api/account/projects", { cookie: s.cookie })).json()) as any).projects[0];
    expect((await list()).installed).toBeUndefined();
    await post(env, { token: app.token, framework: "Next.js" });
    expect((await list()).installed).toEqual({ at: "2026-10-13T12:00:00.000Z", framework: "Next.js" });
    await sendBatch(env, app.token, detection());
    expect((await list()).first_event).not.toBeNull();
    expect((await list()).installed).toBeUndefined();
  });

  it("Get started's step 2 and the app's dashboard: the same card, then 'Installed. Now publish it' once init ran", async () => {
    const { env } = setup();
    const s = await signedIn(env);
    const app = await createApp(env, s.cookie, "Shop");
    // the rail over the card: signing in from a terminal is not GenClass in the app; init's report is
    const rail = (html: string) => [.../<ol class="wz-rail[\s\S]*?<\/ol>/.exec(html)![0].matchAll(/<li class="(\w+)"/g)].map((m) => m[1]);
    await cliToken(env, s.cookie);
    for (const path of ["/account/get-started", `/account/apps/${app.id}`]) {
      const before = await (await call(env, "GET", path, { cookie: s.cookie })).text();
      expect(before, path).toContain('id="wz-prompt"');
      expect(rail(before), path).toEqual(["done", "now", "todo"]);
      expect(before, path).toContain("Visits from localhost are not counted, so help me publish it");
      expect(before, path).toContain('id="wz-wh">Waiting for the first visit<');
    }
    await post(env, { token: app.token, framework: "Vite + React" });
    for (const path of ["/account/get-started", `/account/apps/${app.id}`]) {
      const after = await (await call(env, "GET", path, { cookie: s.cookie })).text();
      expect(after, path).toContain('id="wz-wh">Installed. Now publish it<');
      expect(rail(after), path).toEqual(["done", "done", "now"]);
      expect(after, path).toContain("GenClass is in your code (Vite + React). Visits from localhost are not sent");
    }
    // the dashboard keeps its way to the Connect dialog's other tabs and the agent's tools; setup names no other
    // vendor's SDK (the owner, 2026-12-29: no third party in onboarding), whose DSN stays under API keys
    const dash = await (await call(env, "GET", `/account/apps/${app.id}`, { cookie: s.cookie })).text();
    expect(dash).toContain('data-open="m-connect" data-tab="fw"');
    expect(dash).toContain('data-open="m-connect" data-tab="ana"');
    const setupCard = dash.slice(dash.indexOf('id="nodata"'), dash.indexOf('id="content"'));
    expect(setupCard).toContain('id="wz-prompt"');
    expect(setupCard).not.toContain("Sentry");
  });

  it("a self-hosted collector's dashboard keeps its own steps (no genclass.dev command or prompt there)", () => {
    const html = dashboardPage("n", { name: "a", token: "gc_TestToken0123456789abc", created: "", lastEvent: null }, { endpoint: "http://localhost:8787/v1/events" });
    expect(html).toContain("<b>Add the key</b>");
    expect(html).not.toContain('id="wz-prompt"');
  });

  it("in the browser: the tabs switch, and the poll's answer rewrites the wait line with the server's own words", async () => {
    const win = new Window({ url: `${ORIGIN}/account/get-started` });
    const doc = win.document;
    doc.body.innerHTML = connectWays({ token: "gc_TestToken0123456789abc", name: "Shop", appId: "0123456789abcdef", install: null });
    new Function("window", "document", WAYS_JS)(win, doc);
    const ways = [...doc.querySelectorAll<HTMLElement>(".wz-way")];
    expect(ways.map((b) => b.getAttribute("aria-selected"))).toEqual(["true", "false", "false", "false"]);
    ways[2]!.click();
    expect(doc.getElementById("wz-p-tag")!.hidden).toBe(false);
    expect(doc.getElementById("wz-p-agent")!.hidden).toBe(true);
    (win as unknown as { gcWaitInstalled: (i: unknown) => void }).gcWaitInstalled({ at: "2026-12-19T10:00:00.000Z", framework: "Astro" });
    const w = waitLine({ at: "x", framework: "Astro" });
    expect(doc.getElementById("wz-wh")!.textContent).toBe(w.title);
    expect(doc.getElementById("wz-wt")!.textContent).toBe(w.text);
    expect(doc.getElementById("wz-wait")!.classList.contains("inst")).toBe(true);
    await win.happyDOM.close();
  });

  it("two minutes into the wait the card says what may be in the way, and a reload does not start the wait again", async () => {
    vi.useFakeTimers();
    try {
      const open = (o: { gpc?: boolean; since?: number } = {}) => {
        const win = new Window({ url: `${ORIGIN}/account/get-started` });
        const doc = win.document;
        // the page's own clock: happy-dom keeps timers of its own
        Object.assign(win, { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) });
        if (o.gpc) Object.defineProperty(win.navigator, "globalPrivacyControl", { value: true });
        if (o.since) win.localStorage.setItem("gc-wait-0123456789abcdef", String(o.since));
        doc.body.innerHTML = connectWays({ token: "gc_TestToken0123456789abc", name: "Shop", appId: "0123456789abcdef", install: null });
        new Function("window", "document", WAYS_JS)(win, doc);
        return { win, why: doc.getElementById("wz-why")!, gpc: doc.getElementById("wz-gpc")! };
      };
      const first = open();
      expect(first.why.hidden).toBe(true);
      vi.advanceTimersByTime(WAIT_WHY_MS - 1);
      expect(first.why.hidden).toBe(true);
      vi.advanceTimersByTime(1);
      expect(first.why.hidden).toBe(false);
      expect(first.win.document.getElementById("wz-wt")!.hidden).toBe(true); // the list says the same in its own words
      expect(first.gpc.hidden).toBe(true); // this browser sends no Global Privacy Control
      expect(first.win.localStorage.getItem("gc-wait-0123456789abcdef")).toBe(String(Date.now() - WAIT_WHY_MS));
      // back the next day, in a browser that sends it: the reasons are there at once, that one among them
      const back = open({ gpc: true, since: Date.now() - 86_400_000 });
      vi.advanceTimersByTime(0);
      expect(back.why.hidden).toBe(false);
      expect(back.gpc.hidden).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the prompt asks the agent to help publish (localhost sends nothing), asking before it pushes or deploys", () => {
    const p = agentPrompt("gc_TestToken0123456789abc");
    expect(p).toContain("Visits from localhost are not counted, so help me publish it (ask before you push or deploy) and open the live site.");
    expect(p.length).toBeLessThan(620);
  });

  it("an app's name is text everywhere on the card", () => {
    const html = connectWays({ token: "gc_TestToken0123456789abc", name: '</script><img src=x onerror=alert(1)>"', appId: null, install: { at: "x", framework: "<b>" } });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>)");
  });
});

describe("Get started: the menu's count says what the page ticks", () => {
  const steps = async (env: Env, cookie: string) => {
    const g = (await (await call(env, "GET", "/api/account/glance", { cookie })).json()) as { steps: { key: string; done: boolean }[] };
    return g.steps.filter((x) => x.done).map((x) => x.key);
  };

  it("an app init reported counts \"Add GenClass\", with no terminal signed in; a signed-in terminal alone does not", async () => {
    resetClock();
    const { env } = setup();
    const s = await signedIn(env);
    const app = await createApp(env, s.cookie, "Shop");
    await cliToken(env, s.cookie);
    expect(await steps(env, s.cookie)).toEqual(["app"]);
    expect((await post(env, { token: app.token, framework: "Vite + React", runtime: "1.0.0", mode: "observe" })).status).toBe(204);
    expect(await steps(env, s.cookie)).toEqual(["app", "runtime"]);
  });
});
