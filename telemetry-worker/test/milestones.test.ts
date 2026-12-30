// Firsts and round numbers (src/milestones.ts): found once, told once, never for what was reached before GenClass looked.
import { describe, expect, it } from "vitest";
import { d1 } from "./d1.js";
import { setup, call, signedIn } from "./account-helpers.js";
import { createProject, stats } from "../src/dashboard.js";
import { claimMoments, dueMoments, forgetMilestones, milestoneRetention, milestoneSweep, momentWords, NEVER, reachedBy, recordMilestones, reportTold, lookAround } from "../src/milestones.js";

const NOW = new Date("2026-12-23T12:00:00Z");
const H = 3_600_000;
const at = (h: number) => new Date(NOW.getTime() + h * H);

async function app(o: { firstDaysAgo?: number; email?: string | null } = {}) {
  const sql = d1();
  const made = await createProject(sql.api, "Shop", at(-24 * 60));
  const id = String(sql.rows("SELECT id FROM projects")[0]!.id);
  const first = at(-24 * (o.firstDaysAgo ?? 30)).toISOString();
  sql.db.prepare("UPDATE projects SET first_event = ?, last_event = ?, account_id = 'acc' WHERE id = ?").run(first, NOW.toISOString(), id);
  sql.db.prepare("INSERT INTO accounts (id, created, email, email_verified) VALUES ('acc', ?, ?, 1)").run(first, o.email === undefined ? "owner@example.com" : o.email);
  let n = 0;
  const visits = (k: number, routes = "\t/\t", source: string | null = null, when = NOW, extra: { country?: string; again?: number } = {}) => {
    for (let i = 0; i < k; i++) sql.db.prepare("INSERT INTO visits (token, visit_hash, started, updated, entry, exit, pages, routes, source, country, again) VALUES (?, ?, ?, ?, '/', '/', 2, ?, ?, ?, ?)").run(made.token, String(++n).padStart(16, "0"), when.toISOString(), when.toISOString(), routes, source, extra.country ?? null, extra.again ?? null);
  };
  const wins = (pages: unknown[]) => sql.db.prepare("UPDATE projects SET wins = ? WHERE id = ?").run(JSON.stringify({ pages, no: [] }), id);
  const look = (now = NOW) => recordMilestones(sql.api, { id, token: made.token, ...(sql.rows("SELECT first_event, wins FROM projects WHERE id = ?", id)[0] as { first_event: string; wins: string | null }) }, now);
  const rows = () => Object.fromEntries(sql.rows("SELECT rule, at, sent FROM milestones").map((r) => [r.rule, { at: r.at, sent: r.sent }]));
  /** Save the pages as the dashboard does. */
  const save = async (pages: unknown[], now = NOW) => {
    const k = lookAround(sql.api, made.token, now);
    await k.before();
    wins(pages);
    await k.saved();
  };
  return { sql, id, token: made.token, visits, wins, look, rows, save };
}
const BUY = "\t/\t\t/thank-you\t";
const PAGE = [{ kind: "purchase", step: "/thank-you" }];

describe("what is reached", () => {
  it("1, 10, 100, 1,000; visits start at 10", () => {
    expect(reachedBy("purchase", 0)).toEqual([]);
    expect(reachedBy("purchase", 12)).toEqual(["purchase:1", "purchase:10"]);
    expect(reachedBy("visits", 1500)).toEqual(["visits:10", "visits:100", "visits:1000"]);
  });

  it("the first look at an app that already ran sends nothing, whatever it had reached; what comes after is news", async () => {
    const { visits, wins, look, rows } = await app();
    wins(PAGE);
    visits(120);
    visits(3, BUY, "chatgpt.com");
    expect(await look()).toEqual([]);
    expect(rows()["purchase:1"]).toEqual({ at: "", sent: NEVER });
    expect(rows()["source:ChatGPT"]).toEqual({ at: "", sent: NEVER });
    expect(await look()).toEqual([]);
    visits(8, BUY, "perplexity.ai");
    expect((await look(at(1))).sort()).toEqual(["purchase:10", "source:Perplexity"]);
    expect(rows()["purchase:10"]).toEqual({ at: at(1).toISOString(), sent: null });
    expect(await look(at(2))).toEqual([]);
  });

  it("a new app: everything is news, but of several steps reached at once only the last", async () => {
    const { visits, look, rows } = await app({ firstDaysAgo: 0 });
    visits(130, "\t/\t", "google.com");
    expect(await look()).toEqual(["visits:100"]);
    expect(rows()["visits:10"]!.sent).toBe(NEVER);
  });

  it("naming the pages later: what they already reached is not news, the next step is; other counts are not touched", async () => {
    const { visits, look, rows, save } = await app();
    await look();
    visits(5, "\t/\t\t/welcome\t");
    await save([{ kind: "signup", step: "/welcome" }]);
    expect(rows()["signup:1"]).toEqual({ at: "", sent: NEVER });
    expect(rows()["visits:10"]).toBeUndefined();
    visits(5, "\t/\t\t/welcome\t");
    expect((await look()).sort()).toEqual(["signup:10", "visits:10"]);
    // a second page of a kind that was looked at: its old visits are not news either
    visits(200, "\t/\t\t/joined\t", null, at(-48));
    await save([{ kind: "signup", step: "/welcome" }, { kind: "signup", step: "/joined" }]);
    expect(rows()["signup:100"]).toEqual({ at: "", sent: NEVER });
  });

  it("an answer about another page, given before the hourly look, does not silence a first that just happened", async () => {
    const { visits, look, rows, save } = await app();
    await save(PAGE);
    await look();
    visits(1, BUY, null, at(0.8));
    await save([...PAGE, { kind: "signup", step: "/welcome" }], at(1));
    expect(rows()["purchase:1"]).toEqual({ at: at(0.8).toISOString(), sent: null });
  });

  it("a first is dated by its visit, so the second is not called the first in a period that starts between them", async () => {
    const { sql, id, visits, wins, look, rows, token } = await app();
    wins(PAGE);
    await look(at(-30));
    visits(1, BUY, "chatgpt.com", at(-24.4), { country: "FR" });
    await look(at(-23.9));
    expect([rows()["purchase:1"]!.at, rows()["source:ChatGPT"]!.at]).toEqual([at(-24.4).toISOString(), at(-24.4).toISOString()]);
    visits(1, BUY, "chatgpt.com", at(-4), { country: "DE" });
    const s = await stats(sql.api, { id, token, name: "Shop", created: at(-999).toISOString(), last_event: NOW.toISOString() } as never, "24h", NOW);
    expect(s.good!.items.map((i) => i.title)).toEqual(["1 purchase", "1 visit came from ChatGPT"]);
  });

  it("a script that came through a link of ChatGPT is not the first visit from there", async () => {
    const { sql, token, visits, look } = await app();
    await look();
    // counted like any other, and its visit is marked as automated (src/dashboard.ts)
    sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, ?, 'ix_ref', 'chatgpt.com', 1)").run(token, NOW.toISOString().slice(0, 10));
    visits(1, "\t/\t", "(automated)");
    expect(await look(at(1))).toEqual([]);
    visits(1, "\t/\t", "chatgpt.com", at(1));
    expect(await look(at(2))).toEqual(["source:ChatGPT"]);
  });

  it("more sources than are read at once: the newest are the ones read", async () => {
    const { visits, look } = await app();
    for (let i = 0; i < 520; i++) visits(1, "\t/\t", `site-${i}.example`, at(-100 + i / 100));
    await look();
    visits(1, "\t/\t", "chatgpt.com");
    expect(await look(at(1))).toEqual(["source:ChatGPT"]);
  });

  it("the hourly look: apps that sent something lately, one failing alone", async () => {
    const { sql, visits, id, rows } = await app({ firstDaysAgo: 0 });
    visits(12);
    sql.db.prepare("UPDATE projects SET last_event = ? WHERE id = ?").run(at(-5).toISOString(), id);
    await milestoneSweep(sql.api, NOW);
    expect(rows()).toEqual({});
    sql.db.prepare("UPDATE projects SET last_event = ?, wins = '{broken' WHERE id = ?").run(at(-1).toISOString(), id);
    await milestoneSweep(sql.api, NOW);
    expect(rows()["visits:10"]).toEqual({ at: NOW.toISOString(), sent: null });
    sql.db.exec("DROP TABLE milestones");
    await milestoneSweep(sql.api, NOW);
  });
});

describe("what is told", () => {
  const ready = async (o: Parameters<typeof app>[0] = {}) => {
    const a = await app(o);
    a.wins(PAGE);
    await a.look();
    a.visits(1, BUY, "chatgpt.com", NOW, { country: "CA", again: 0 });
    await a.look();
    return a;
  };

  it("one email's worth per account, the purchase first, with the one visit behind it", async () => {
    const { sql } = await ready();
    const due = await dueMoments(sql.api, at(1), new Set());
    expect([...due.keys()]).toEqual(["acc"]);
    expect(due.get("acc")!.map((m) => [m.title, m.detail])).toEqual([
      ["Your first purchase", "A new visitor from ChatGPT, in Canada."],
      ["Your first visit from ChatGPT", "The first one GenClass has seen."],
    ]);
    expect(await dueMoments(sql.api, at(1), new Set(["acc"]))).toEqual(new Map());
  });

  it("the app's own other address is not where the first buyer came from", async () => {
    const a = await app();
    a.wins(PAGE);
    await a.look();
    a.sql.db.prepare("INSERT INTO daily (token, day, metric, key, count) VALUES (?, '2026-12-22', 'host', 'www.app.acme.example', 1)").run(a.token);
    a.visits(1, BUY, "acme.example", NOW, { country: "CA", again: 0 });
    await a.look();
    expect((await dueMoments(a.sql.api, at(1), new Set())).get("acc")![0]).toMatchObject({ title: "Your first purchase", detail: "A new visitor, in Canada." });
  });

  it("claimed before it is sent, so two runs never tell the same; then nothing more for a day", async () => {
    const { sql, visits, look } = await ready();
    const list = (await dueMoments(sql.api, at(1), new Set())).get("acc")!;
    const [a, b] = await Promise.all([claimMoments(sql.api, "acc", list, at(1)), claimMoments(sql.api, "acc", list, at(1))]);
    expect([a.length, b.length].sort()).toEqual([0, 2]);
    visits(10, BUY);
    await look(at(2));
    expect((await dueMoments(sql.api, at(3), new Set())).size).toBe(0);
    expect((await dueMoments(sql.api, at(26), new Set())).get("acc")!.map((m) => m.title)).toEqual(["10 purchases", "10 visits"]);
  });

  it("all at once or none: a second run finds the account told, whichever part of the list it holds", async () => {
    const { sql, id } = await ready();
    const list = (await dueMoments(sql.api, at(1), new Set())).get("acc")!;
    expect(list).toHaveLength(2);
    expect(await claimMoments(sql.api, "acc", [list[0]!], at(1))).toHaveLength(1);
    expect(await claimMoments(sql.api, "acc", [list[1]!], at(1))).toEqual([]);
    expect(sql.rows("SELECT rule FROM milestones WHERE project_id = ? AND sent IS NULL", id)).toEqual([{ rule: list[1]!.rule }]);
  });

  it("two steps of one count waiting: only the higher is said, and the lower is told with it", async () => {
    const { sql, visits, look } = await ready();
    visits(12, BUY);
    await look(at(1));
    const list = (await dueMoments(sql.api, at(2), new Set())).get("acc")!;
    expect(list.map((m) => m.title)).toEqual(["Your first purchase", "10 purchases", "Your first visit from ChatGPT", "10 visits"]);
    expect((await claimMoments(sql.api, "acc", list, at(2))).map((m) => m.title)).toEqual(["10 purchases", "Your first visit from ChatGPT", "10 visits"]);
    expect(sql.rows("SELECT rule FROM milestones WHERE sent IS NULL")).toEqual([]);
  });

  it("never late, never to an account that said no, never what a report just told", async () => {
    const { sql, id } = await ready();
    expect((await dueMoments(sql.api, at(49), new Set())).size).toBe(0);
    for (const [col, v] of [["report_alerts", 0], ["report_every", "off"], ["email", null]] as const) {
      const was = sql.rows(`SELECT ${col} AS v FROM accounts`)[0]!.v;
      sql.db.prepare(`UPDATE accounts SET ${col} = ?`).run(v);
      expect((await dueMoments(sql.api, at(1), new Set())).size, `${col} ${v}`).toBe(0);
      sql.db.prepare(`UPDATE accounts SET ${col} = ?`).run(was as never);
    }
    expect((await dueMoments(sql.api, at(1), new Set())).size).toBe(1);
    // an hourly report with nothing wrong in it is not sent (src/report-sweep.ts), so that account is told here too
    sql.db.prepare("UPDATE accounts SET report_every = 'hourly'").run();
    expect((await dueMoments(sql.api, at(1), new Set())).size).toBe(1);
    await reportTold(sql.api, [{ projectId: id, rules: ["purchase:1", "purchase:10"] }], NOW);
    expect((await dueMoments(sql.api, at(1), new Set())).get("acc")!.map((m) => m.rule)).toEqual(["source:ChatGPT"]);
    await reportTold(sql.api, [{ projectId: id, rules: ["source:ChatGPT"] }], NOW);
    expect((await dueMoments(sql.api, at(1), new Set())).size).toBe(0);
    // a report is not a good-news email: it does not start the day's wait
    expect(sql.rows("SELECT COUNT(*) AS n FROM milestones WHERE sent > '2'")[0]!.n).toBe(0);
  });

  it("the words, and none for a page the owner took off", () => {
    const groups = [{ kind: "key" as const, steps: ["/export"], name: "Export" }];
    expect(momentWords("key /export:1", groups, null)).toEqual({ title: "The first visit reached Export", detail: "" });
    expect(momentWords("key /export:1000", groups, null)).toEqual({ title: "1,000 visits reached Export", detail: "Passed for the first time, counting the last 90 days." });
    expect(momentWords("purchase:1", groups, null)).toBeNull();
    expect(momentWords("seen:visits", groups, null)).toBeNull();
    expect(momentWords("visits:100", [], null)).toEqual({ title: "100 visits", detail: "Passed for the first time, counting the last 90 days." });
  });
});

describe("kept no longer than the app", () => {
  it("goes with the app, with the account, and in the daily sweep", async () => {
    const { sql, id } = await app();
    sql.db.prepare("INSERT INTO milestones VALUES (?, 'visits:10', '', '-'), ('gone', 'visits:10', '', '-')").run(id);
    await milestoneRetention(sql.api);
    expect(sql.rows("SELECT project_id FROM milestones")).toEqual([{ project_id: id }]);
    await forgetMilestones(sql.api, id);
    expect(sql.rows("SELECT project_id FROM milestones")).toEqual([]);

    const { env, sql: s2 } = setup({ PLAN_GATES: "open" });
    const { cookie } = await signedIn(env);
    const make = async (name: string) => ((await (await call(env, "POST", "/api/account/projects", { cookie, body: { name } })).json()) as { project?: { id: string }; id?: string });
    const a = await make("One"), b = await make("Two");
    const [ia, ib] = [a, b].map((x) => x.project?.id ?? x.id!);
    for (const i of [ia, ib]) s2.db.prepare("INSERT INTO milestones VALUES (?, 'visits:10', '', '-')").run(i!);
    // what Cyber Safe kept for an app goes the same way (src/cyber.ts)
    for (const i of [ia, ib]) s2.db.prepare("INSERT INTO cyber_stacks (project_id, stack, updated) VALUES (?, 'next 15.0.0', '2026-12-01')").run(i!);
    expect((await call(env, "PUT", `/api/account/projects/${ib}/wins`, { cookie, body: { wins: { pages: PAGE } } })).status).toBe(200);
    expect((await call(env, "PUT", `/api/account/projects/${ib}/wins`, { body: { wins: { pages: PAGE } } })).status).toBe(401);
    expect((await call(env, "DELETE", `/api/account/projects/${ia}`, { cookie, body: { confirm: "delete" } })).status).toBe(204);
    expect(s2.rows("SELECT DISTINCT project_id FROM milestones")).toEqual([{ project_id: ib }]);
    expect(s2.rows("SELECT project_id FROM cyber_stacks")).toEqual([{ project_id: ib }]);
    expect((await call(env, "DELETE", "/api/account", { cookie, body: { confirm: "delete" } })).status).toBeLessThan(300);
    expect(s2.rows("SELECT project_id FROM cyber_stacks")).toEqual([]);
    expect(s2.rows("SELECT * FROM milestones")).toEqual([]);
  });
});
