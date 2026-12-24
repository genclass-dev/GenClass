// The hourly run's good news (src/report-sweep.ts): the short email for a first or a round number, who gets it and when,
// what a report already told, the day's cap, and the setting that covers it. Real rows, the real collector, no network.
import { beforeEach, describe, expect, it } from "vitest";
import type { Env } from "../src/collector.js";
import { nextSlot, REPORT_DAILY_CAP, type EmailMessage } from "../src/report.js";
import { reportSweep } from "../src/report-sweep.js";
import { call, confirmMailbox, createApp, detection, resetClock, sendBatch, setNow, setup, signedIn } from "./account-helpers.js";

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 1)));
const T = new Date("2026-10-13T15:00:00Z");
/** `h` hours after T, at the cron's minute. */
const at = (h: number): Date => new Date(T.getTime() + h * 3_600_000 + 7 * 60_000);
const noModel = (async () => new Response("{}", { status: 500 })) as typeof fetch;
const page = (route: string): Record<string, unknown> => ({ t: "session", seq: 0, at: 0, host: "shop.example", route, effectiveMode: "observe" });
const failing = () => [...detection("failing", "/api/items"), ...detection("failing", "/api/items"), ...detection("failing", "/api/items")];

async function world(over: Partial<Env> = {}, apps = ["Shop"]) {
  setNow(T);
  const sent: EmailMessage[] = [];
  const w = setup({ EMAIL: { async send(m: EmailMessage) { sent.push(m); return { messageId: `m${sent.length}` }; } }, INTEGRATIONS_KEY: KEY, ...over } as Partial<Env>);
  const { cookie, account } = await signedIn(w.env);
  // the address is confirmed unless a test says otherwise (src/report-confirm.ts)
  confirmMailbox(w.sql, account.id);
  // what the account was sent on its way here (the email that asks to confirm the address) is not looked at
  sent.length = 0;
  const made = [];
  for (const name of apps) {
    const app = await createApp(w.env, cookie, name);
    await sendBatch(w.env, app.token, [page("/")]);
    w.sql.db.prepare("UPDATE projects SET wins = ? WHERE id = ?").run(JSON.stringify({ pages: [{ kind: "purchase", step: "/thank-you" }], no: [] }), app.id);
    made.push(app);
  }
  let n = 0;
  /** Visits to an app: `routes` as the collector keeps them. */
  const visit = (token: string, k = 1, bought = true, when = T) => {
    for (let i = 0; i < k; i++) w.sql.db.prepare("INSERT INTO visits (token, visit_hash, started, updated, entry, exit, pages, routes, source, country, again) VALUES (?, ?, ?, ?, '/', '/', 2, ?, ?, 'CA', 0)").run(token, String(++n).padStart(16, "0"), when.toISOString(), when.toISOString(), bought ? "\t/\t\t/thank-you\t" : "\t/\t", bought ? "chatgpt.com" : null);
  };
  const set = (cols: Record<string, unknown>) => w.sql.db.prepare(`UPDATE accounts SET ${Object.keys(cols).map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...(Object.values(cols) as never[]), account.id);
  // no report is due unless a test says so
  set({ report_next: "2026-10-20T13:00:00.000Z" });
  const live = (h: number) => w.sql.db.prepare("UPDATE projects SET last_event = ?").run(at(h).toISOString());
  const sweep = (h: number) => (live(h), reportSweep(w.env, at(h), noModel));
  return { ...w, sent, cookie, account, apps: made, app: made[0]!, visit, set, sweep };
}

beforeEach(() => resetClock());

describe("good news by email", () => {
  it("a first purchase: one email with all that is new, sent like any other, and never again", async () => {
    const w = await world();
    w.visit(w.app.token);
    expect(await w.sweep(0)).toEqual({ reports: 0, alerts: 0, good: 1 });
    expect(w.sent).toHaveLength(1);
    const m = w.sent[0]!;
    expect(m.subject).toBe("Shop: your first purchase and 1 more");
    expect(m).toMatchObject({ to: "ada@example.com", from: { email: "report@genclass.dev", name: "GenClass" } });
    expect(m.headers?.["X-GenClass-Report"]).toBe("good");
    expect(m.headers?.["List-Unsubscribe"]).toMatch(/^<https:\/\/genclass\.dev\/api\/report\/unsubscribe\?a=/);
    expect(m.text).toContain("Your first purchase\nA new visitor from ChatGPT, in Canada.");
    expect(m.text).toContain("- Your first visit from ChatGPT");
    expect(m.text).toContain("/account/report/email?a=");
    expect(await w.sweep(1)).toEqual({ reports: 0, alerts: 0 });
    // the second purchase is no news, the tenth is, a day later at the soonest
    w.visit(w.app.token, 1);
    expect(await w.sweep(2)).toEqual({ reports: 0, alerts: 0 });
    w.visit(w.app.token, 8);
    expect(await w.sweep(3)).toEqual({ reports: 0, alerts: 0 });
    expect(await w.sweep(25)).toMatchObject({ good: 1 });
    expect(w.sent.map((x) => x.subject)).toEqual(["Shop: your first purchase and 1 more", "Shop: 10 purchases and 1 more"]);
  });

  it("nobody confirmed the address: nothing is sent and nothing is taken as told, so it is told once the address is", async () => {
    const w = await world();
    w.set({ report_address: null });
    w.visit(w.app.token);
    expect(await w.sweep(0)).toEqual({ reports: 0, alerts: 0 });
    expect(w.sent).toEqual([]);
    expect(w.sql.rows("SELECT rule FROM milestones WHERE rule = 'purchase:1' AND sent IS NULL")).toHaveLength(1);
    confirmMailbox(w.sql, w.account.id);
    expect(await w.sweep(1)).toEqual({ reports: 0, alerts: 0, good: 1 });
    expect(w.sent.map((x) => x.subject)).toEqual(["Shop: your first purchase and 1 more"]);
    // and its mailbox may stop them again
    w.set({ report_stopped: at(2).toISOString() });
    w.visit(w.app.token, 9);
    expect(await w.sweep(26)).toEqual({ reports: 0, alerts: 0 });
  });

  it("two runs at once send it once", async () => {
    const w = await world();
    w.visit(w.app.token);
    await Promise.all([w.sweep(0), w.sweep(0)]);
    expect(w.sent).toHaveLength(1);
  });

  it("one email for all of an account's apps, the most important first", async () => {
    const w = await world({ PLAN_GATES: "open" } as Partial<Env>, ["Shop", "Blog"]);
    w.visit(w.apps[1]!.token);
    w.visit(w.apps[0]!.token, 12, false);
    expect(await w.sweep(0)).toMatchObject({ good: 1 });
    expect(w.sent.map((m) => m.subject)).toEqual(["Blog: your first purchase and 2 more"]);
    expect(w.sent[0]!.text).toContain("- 10 visits (Shop)");
  });

  it("a report that went out has told it: no email of its own, that run or after", async () => {
    const w = await world();
    w.visit(w.app.token);
    w.set({ report_next: "2026-10-13T15:00:00.000Z" });
    expect(await w.sweep(0)).toEqual({ reports: 1, alerts: 0 });
    expect(w.sent[0]!.subject).toBe("GenClass daily report, Shop: first purchase, all clear");
    expect(w.sent[0]!.text).toContain("GOING WELL\n- Your first purchase\n  Latest: a new visitor from ChatGPT, in Canada,");
    expect(await w.sweep(1)).toEqual({ reports: 0, alerts: 0 });
    expect(w.sent).toHaveLength(1);
  });

  it("an alert goes first, alone; the good news follows in the next run", async () => {
    const w = await world();
    w.visit(w.app.token);
    await sendBatch(w.env, w.app.token, failing());
    expect(await w.sweep(0)).toEqual({ reports: 0, alerts: 1 });
    expect(await w.sweep(1)).toEqual({ reports: 0, alerts: 0, good: 1 });
    expect(w.sent.map((m) => m.headers?.["X-GenClass-Report"])).toEqual(["alert", "good"]);
  });

  it("hourly reports: an hour with nothing wrong sends no report, so the first purchase still arrives", async () => {
    const w = await world();
    w.set({ report_every: "hourly", report_next: "2026-10-13T15:00:00.000Z" });
    w.visit(w.app.token);
    expect(await w.sweep(3)).toEqual({ reports: 0, alerts: 0, good: 1 });
  });

  it("only to an account that has it on, and nothing once it is off", async () => {
    for (const cols of [{ report_alerts: 0 }, { report_every: "off" }]) {
      const w = await world();
      w.set(cols);
      w.visit(w.app.token);
      expect(await w.sweep(0), JSON.stringify(cols)).toEqual({ reports: 0, alerts: 0 });
      expect(w.sent).toEqual([]);
    }
  });

  it("an app past the plan's apps (Free covers three) is left out, and stays untold", async () => {
    const w = await world({}, ["One", "Two", "Three"]);
    // a fourth app made while the account had a grant, which then ended
    const grant = (until: string | null) => w.sql.db.prepare("UPDATE projects SET comp_until = ?, comp_plan = ? WHERE id = ?").run(until, until ? "team" : null, w.app.id);
    grant("2027-06-01T00:00:00.000Z");
    const past = await createApp(w.env, w.cookie, "Four");
    await sendBatch(w.env, past.token, [page("/")]);
    grant(null);
    w.visit(past.token, 12, false);
    w.visit(w.app.token);
    expect(await w.sweep(0)).toMatchObject({ good: 1 });
    expect(w.sent.map((m) => m.subject)).toEqual(["One: your first purchase and 1 more"]);
    expect(w.sent[0]!.text).not.toContain("Four");
    expect(w.sql.rows("SELECT project_id, rule FROM milestones WHERE sent IS NULL")).toEqual([{ project_id: past.id, rule: "visits:10" }]);
  });

  it("past the day's cap it is not sent, and not kept for later", async () => {
    const w = await world();
    w.visit(w.app.token);
    w.sql.db.prepare("INSERT INTO report_sends (account_id, day, n) VALUES (?, '2026-10-13', ?)").run(w.account.id, REPORT_DAILY_CAP);
    expect(await w.sweep(0)).toEqual({ reports: 0, alerts: 0 });
    expect(await w.sweep(24)).toEqual({ reports: 0, alerts: 0 });
    expect(w.sent).toEqual([]);
  });

  it("the look runs without the EMAIL binding, and a failure in it stops no report", async () => {
    const w = await world({ EMAIL: undefined });
    w.visit(w.app.token);
    expect(await w.sweep(0)).toEqual({ reports: 0, alerts: 0 });
    expect(w.sql.rows("SELECT rule FROM milestones WHERE sent IS NULL ORDER BY rule").map((r) => r.rule)).toEqual(["purchase:1", "source:ChatGPT"]);

    const b = await world();
    b.set({ report_next: "2026-10-13T15:00:00.000Z" });
    b.sql.db.exec("DROP TABLE milestones");
    expect(await b.sweep(0)).toEqual({ reports: 1, alerts: 0 });
  });
});

describe("the setting", () => {
  it("one box covers critical problems and good news, in the account and in the email's page", async () => {
    const w = await world();
    const html = await (await call(w.env, "GET", "/account/report", { cookie: w.cookie })).text();
    expect(html).toContain("and about good news (a first purchase or sign-up, then 10, 100 and 1,000). The same critical problem at most once a day per app, good news at most once a day.");
    expect(html).toContain("No reports, alerts or good news.");
    expect(nextSlot(T, "off")).toBeNull();
  });

  it("two critical problems of one app can come on one day, and the same one does not", async () => {
    const w = await world();
    await sendBatch(w.env, w.app.token, failing());
    expect(await w.sweep(0)).toMatchObject({ alerts: 1 });
    expect(await w.sweep(1)).toMatchObject({ alerts: 0 });
    await sendBatch(w.env, w.app.token, detection("duplicate", "/checkout"), { sid: "second000001" });
    expect(await w.sweep(2)).toMatchObject({ alerts: 1 });
    expect(w.sent.map((m) => m.subject)).toEqual(["[P0] Shop: Failing endpoints", "[P0] Shop: Double submits on a payment page"]);
  });

  it("with the box off, the report does not promise what will not come", async () => {
    const promise = "You also get an email as soon as";
    for (const on of [1, 0]) {
      const w = await world();
      w.set({ report_next: "2026-10-13T15:00:00.000Z", report_alerts: on });
      expect(await w.sweep(0)).toMatchObject({ reports: 1 });
      expect(w.sent[0]!.html.includes(promise)).toBe(!!on);
    }
  });
});
