// The account's side of `genclass` against the real collector, in process (telemetry-worker/src/cli.ts, the routes a
// newer approval lists): plan, team, connections, export, funnels, the agent link and ask. What src/api.mjs asks is
// what the server answers, and each command says the next step when the answer is no.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../../../telemetry-worker/src/collector.js";
import { CLI_ACCOUNT_FROM } from "../../../telemetry-worker/src/cli.js";
import { resetTokenCache } from "../../../telemetry-worker/src/dashboard.js";
import { resetOwnerCache } from "../../../telemetry-worker/src/paid.js";
import { resetStandIns } from "../../../telemetry-worker/src/suggest.js";
import { call, cliToken, createApp, detection, now, resetClock, sendBatch, setNow, setPlan, setup, signedIn } from "../../../telemetry-worker/test/account-helpers.js";
import { readCredentials, saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { answerLines, ask, forget, marks } from "../src/ask.mjs";
import { askModel, fetchAccount, fetchConnections, fetchOverview } from "../src/api.mjs";
import { signInAgain } from "../src/app.mjs";
import { agentLink, apps, claudeAdd, connections, exportEvents, freeLine, funnels, plan, profile, team, upgrade } from "../src/manage.mjs";
import { analytics } from "../src/views.mjs";
import { HOST, isolate, printed, tempDir, write } from "./helpers.js";
import { plainLines, tooWide } from "./stats.js";

isolate();
beforeEach(() => {
  resetClock();
  resetStandIns();
  resetTokenCache();
  resetOwnerCache();
  forget();
  // every terminal here is approved after the approval page began to list these routes
  setNow(new Date(Date.parse(CLI_ACCOUNT_FROM) + 3_600_000));
});

type Env = Parameters<typeof handle>[1];
type Model = (url: string, init?: RequestInit) => Promise<Response>;
const SEAL = Buffer.from(new Uint8Array(32).map((_, i) => i * 7 + 1)).toString("base64");
const SLACK = "https://hooks.slack.com/services/T000/B000/XXXXXXXXXXXX";
const LIVE = { STRIPE_SECRET_KEY: "sk_live_fake", INTEGRATIONS_KEY: SEAL };

/** A fetch that reaches the collector in process; `outside` answers what the worker itself asks (the model, a destination). */
const through = (env: Env, outside?: Model) =>
  (async (input: string | URL, init?: RequestInit) => handle(new Request(String(input), { method: init?.method, headers: init?.headers, body: init?.body as never }), env, { now: () => now(), fetch: outside as never })) as unknown as typeof fetch;

/** An account with a CLI session and one app, as `genclass login` and the setup leave them. */
async function account(env: Env, outside?: Model) {
  const me = await signedIn(env);
  const creds = { host: HOST, access_token: await cliToken(env, me.cookie), account: { id: me.account.id, email: me.account.email, github_login: null } };
  saveCredentials(creds);
  const app = await createApp(env, me.cookie, "Shop");
  const dir = tempDir();
  const deps = { runGit: () => null, fetchFn: through(env, outside), now: now().getTime(), home: tempDir(), readPrefs: () => ({}), savePrefs: () => true };
  return { ...me, creds, app, dir, deps, o: { cwd: dir, app: "Shop" } };
}
const team3 = (sql: ReturnType<typeof setup>["sql"], id: string) => setPlan(sql, id, "team", { stripe_mode: "live", seats: 3, subscription_id: "sub_t000000001", subscription_status: "active", current_period_end: "2026-12-13T12:00:00.000Z" });
const older = (sql: ReturnType<typeof setup>["sql"]) => sql.db.exec(`UPDATE auth_sessions SET created = '${new Date(Date.parse(CLI_ACCOUNT_FROM) - 1000).toISOString()}' WHERE kind = 'cli'`);
/** The account's app on Pro, by GenClass's grant for that project (plans are per project). */
async function pro(sql: ReturnType<typeof setup>["sql"], me: Awaited<ReturnType<typeof account>>) {
  sql.db.prepare("UPDATE projects SET comp_until = '2027-12-31T00:00:00.000Z', comp_plan = 'team' WHERE id = ?").run(me.app.id);
  resetOwnerCache();
  return me;
}
const flat = (text: string) => plainLines(text).join(" ").replace(/\s+/g, " ");
/** What `fn` prints on a 58-column terminal, and its exit code. */
async function said(fn: () => Promise<number>): Promise<{ text: string; code: number }> {
  const before = process.stdout.columns;
  process.stdout.columns = 58;
  let code = -1;
  try {
    const text = await printed(async () => (code = await fn()));
    return { text, code };
  } finally {
    process.stdout.columns = before;
  }
}
/** Runs `fn` with someone at a terminal who types `lines`, one after the other. */
async function typing<T>(lines: string[], fn: () => Promise<T>): Promise<T> {
  const input = new PassThrough();
  (input as unknown as { isTTY: boolean }).isTTY = true;
  const real = Object.getOwnPropertyDescriptor(process, "stdin")!;
  Object.defineProperty(process, "stdin", { value: input, configurable: true });
  lines.forEach((l, i) => setTimeout(() => input.write(`${l}\n`), 40 * (i + 1)));
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, "stdin", real);
  }
}

describe("genclass plan, team and apps (src/manage.mjs)", () => {
  it("Free (plans.json version 10): the limits and what is used, everything included, its app on Free, and the plan it can move to in one line", async () => {
    const { env } = setup(LIVE);
    const me = await account(env);
    expect(await fetchAccount(me.creds, me.deps)).toMatchObject({ ok: true, plan: { id: "free", name: "Free", price: null }, limits: { apps: 3, historyDays: 90, seats: 1, suggestionsPerDay: 30 }, used: { apps: 1, seats: 1 }, includes: { analytics: true, forwarding: true, export: true, privateRepositories: true } });
    const { text, code } = await said(() => plan(me.o, me.deps));
    expect(code).toBe(0);
    expect(tooWide(text)).toEqual([]);
    const f = flat(text);
    expect(f).toContain("Plan Free");
    expect(f).toContain("Apps 1 of 3");
    expect(f).toContain("History 90 days");
    // the command runs on Free, and so do its model runs
    expect(f).toContain("Model runs 0 of 30 used today");
    expect(f).toContain("Includes visitor analytics, alerts to Slack, Sentry and others, the stored events as a file, private repositories");
    expect(f).not.toContain("Not included");
    // its app is on Free (within Free's apps), never "no plan chosen", and no card or checkout is forced on it
    expect(f).toContain("Apps and their plans Shop Free");
    expect(f).not.toMatch(/no plan chosen|S O L O\s+D E V|The genclass command comes with|free trial at|\(limited\)/);
    // the plan it can move to, in the server's words, in one line
    expect(f).toContain("Solo Dev, $250/year or $25/month: npx genclass upgrade");
    expect(JSON.parse((await said(() => plan({ ...me.o, json: true }, me.deps))).text)).toMatchObject({ ok: true, plan: { id: "free" }, limits: { apps: 3, historyDays: 90, suggestionsPerDay: 30 }, offer: { plan: { id: "team", name: "Solo Dev" } }, cli: { paid: true, via: "plan" }, apps: [{ name: "Shop", plan: { id: "free" }, needs_plan: false }] });
  });

  it("Free says nothing after a command until an app is past Free's apps; profile and upgrade offer Solo Dev for the app (plans.json version 10)", async () => {
    const { env, sql } = setup(LIVE);
    const me = await account(env);
    // every command works on Free: no line after a command, no 402, no plan page
    const line = await said(async () => ((await freeLine(me.o, me.deps)) ? 0 : 1));
    expect(line.code).toBe(1);
    expect(line.text.trim()).toBe("");
    // profile: who, the plan, each app's plan, and the choices (nobody at a terminal: as commands)
    const p = await said(() => profile(me.o, me.deps));
    expect(p.code).toBe(0);
    expect(tooWide(p.text)).toEqual([]);
    const f = flat(p.text);
    expect(f).toContain("Profile");
    expect(f).toContain("Signed in as ada@example.com");
    expect(f).toContain("Plan Free");
    expect(f).not.toMatch(/website only|\(limited\)|no plan chosen|free trial/);
    expect(f).toContain("Apps and their plans Shop Free");
    expect(f).toContain("Upgrade Shop to Solo Dev $250/year or $25/month npx genclass upgrade");
    expect(f).toContain("Sign out npx genclass logout");
    expect(JSON.parse((await said(() => profile({ ...me.o, json: true }, me.deps))).text)).toMatchObject({ ok: true, plan: { id: "free" }, apps: [{ name: "Shop", plan: { id: "free" }, needs_plan: false }], upgrade_url: `${HOST}/account/billing?project=${me.app.id}&from=cli`, cli: { paid: true } });
    // upgrade: Solo Dev for the app, on its plan page; nobody at a terminal, so the page is named and nothing waits.
    // Never needs_pro, never "You are on Solo Dev"
    const u = await said(() => upgrade(me.o, me.deps));
    expect(u.code).toBe(0);
    expect(tooWide(u.text)).toEqual([]);
    expect(flat(u.text)).toMatch(/S O L O\s+D E V/);
    expect(flat(u.text)).toContain("Solo Dev is $250/year or $25/month, on the plan page. Shop stays on Free until then.");
    expect(flat(u.text)).toContain(`${HOST}/account/billing?project=${me.app.id}&from=cli`);
    expect(flat(u.text)).not.toMatch(/nothing to upgrade|needs_pro|\(limited\)/);
    const uj = await said(() => upgrade({ ...me.o, json: true }, me.deps));
    expect(uj.code).toBe(0);
    expect(JSON.parse(uj.text)).toMatchObject({ ok: true, app: "Shop", plan: { id: "team", name: "Solo Dev" }, price: "$250/year or $25/month", url: `${HOST}/account/billing?project=${me.app.id}&from=cli` });
    // an app past Free's 3 (the server's needs_plan): the line after a command names it, with Free's own number
    for (const name of ["Blog", "Docs", "Fourth"]) await createApp(env, me.cookie, name);
    const over = await said(async () => ((await freeLine(me.o, me.deps)) ? 0 : 1));
    expect(over.code).toBe(0);
    expect(tooWide(over.text)).toEqual([]);
    expect(flat(over.text)).toContain("Free covers 3 apps, and Fourth is past them: Solo Dev, $250/year or $25/month. npx genclass upgrade");
    // on Solo Dev (bought for the app, per project): no line, and upgrade names no other plan
    sql.db.prepare("DELETE FROM projects WHERE name IN ('Blog', 'Docs', 'Fourth')").run();
    sql.db.prepare("UPDATE projects SET plan = 'team', stripe_mode = 'live', subscription_id = 'sub_s', subscription_status = 'active' WHERE id = ?").run(me.app.id);
    resetOwnerCache();
    expect(await freeLine(me.o, me.deps)).toBe(false);
    expect(flat((await said(() => upgrade(me.o, me.deps))).text)).not.toMatch(/S O L O\s+D E V|needs_pro/);
  });

  it("Team: the price, when it renews, the seats; a sign-in from before still gets the plan's name and what to do", async () => {
    const { env, sql } = setup(LIVE);
    const me = await account(env);
    team3(sql, me.account.id);
    const f = flat((await said(() => plan(me.o, me.deps))).text);
    expect(f).toContain("Plan Solo Dev $25 / month");
    expect(f).toContain("Renews 2026-12-13");
    // 3 seats paid here (a subscription from when it was sold per developer); since plans.json version 10 it covers
    // up to 10 apps with 180 days of history
    expect(f).toContain("People 1 of 3");
    expect(f).toContain("Apps and their plans Shop Solo Dev");
    expect(f).toContain("Apps 1 of 10");
    expect(f).toContain("History 180 days");
    expect(f).toContain("Includes visitor analytics, alerts to Slack, Sentry and others, the stored events as a file, private repositories");
    expect(f).not.toMatch(/S O L O\s+D E V/);
    // a sign-in the real server calls current is left alone by `genclass login`
    expect(await signInAgain({}, { ...me.deps, signIn: async () => "done" })).toBeNull();
    older(sql);
    const old = flat((await said(() => plan(me.o, me.deps))).text);
    expect(old).toContain("Plan Solo Dev");
    expect(old).toContain("npx genclass login");
    // and the command that line names does sign in again, instead of answering "already signed in"
    let signed = 0;
    await printed(async () => expect(await signInAgain({}, { ...me.deps, signIn: async () => (signed++, "done") })).toBe(0));
    expect(signed).toBe(1);
  });

  it("team: Free is one person and says which plan holds a team (Startup); Team lists its people and makes an invite link once", async () => {
    const { env, sql } = setup(LIVE);
    const me = await account(env);
    const free = flat((await said(() => team(me.o, me.deps))).text);
    expect(free).toContain("Team 1 of 1 seat used");
    expect(free).toContain("Free is for one person.");
    // Solo Dev holds one developer too: a team comes with Startup (plans.json version 10)
    expect(free).toContain("A team comes with Startup: everyone you invite opens the same dashboards. Plans: genclass.dev/pricing");
    expect(free).not.toContain("Solo Dev");
    const no = await said(() => team({ ...me.o, args: ["invite"] }, me.deps));
    expect(no.code).toBe(1);
    // the invite runs on Free (no 402) and genclass.dev refuses it for the plan: the same lines, never a trial
    expect(flat(no.text)).toContain("Free is for one person. A team comes with Startup");
    expect(flat(no.text)).not.toMatch(/The genclass command comes with|free trial|Solo Dev/);
    expect(JSON.parse((await said(() => team({ ...me.o, args: ["invite"], json: true }, me.deps))).text)).toMatchObject({ ok: false, error: "a team comes with Startup", pricing_url: "https://genclass.dev/pricing" });
    team3(sql, me.account.id);
    const made = await said(() => team({ ...me.o, args: ["invite"] }, me.deps));
    expect(made.code).toBe(0);
    expect(tooWide(made.text)).toEqual([]);
    const link = /https:\/\/genclass\.dev\/account\/join\/[A-Za-z0-9]{32}/.exec(made.text)?.[0];
    expect(link).toBeTruthy();
    expect(flat(made.text)).toContain("It works once");
    const list = flat((await said(() => team(me.o, me.deps))).text);
    expect(list).toContain("Team 1 of 3 seats used");
    expect(list).toContain("ada@example.com owner");
    expect(list).toContain("an invite link is open until");
    expect(list).toContain("npx genclass team invite");
    // removing someone stays in the browser, and the screen says where
    expect(list).toContain(`${HOST}/account/billing`);
  });

  it("Solo Dev with its one seat: a team comes with Startup, never more seats of Solo Dev (plans.json version 10)", async () => {
    const { env, sql } = setup(LIVE);
    const me = await account(env);
    setPlan(sql, me.account.id, "team", { stripe_mode: "live", seats: 1, subscription_id: "sub_t000000002", subscription_status: "active", current_period_end: "2026-12-13T12:00:00.000Z" });
    const t = flat((await said(() => team(me.o, me.deps))).text);
    expect(t).toContain("Team 1 of 1 seat used");
    expect(t).toContain("Solo Dev is for one person.");
    expect(t).toContain("A team comes with Startup");
    expect(t).not.toMatch(/Add seats in Manage billing|A team comes with Solo Dev/);
    // the invite genclass.dev refuses (members come with a plan that has seats) says the same
    const no = await said(() => team({ ...me.o, args: ["invite"] }, me.deps));
    expect(no.code).toBe(1);
    expect(flat(no.text)).toContain("Solo Dev is for one person. A team comes with Startup");
    expect(flat(no.text)).not.toContain("A team comes with Solo Dev");
    const nj = JSON.parse((await said(() => team({ ...me.o, args: ["invite"], json: true }, me.deps))).text);
    expect(nj).toMatchObject({ ok: false, error: "a team comes with Startup" });
    expect(nj.needs_pro).toBeUndefined();
    // upgrade: the plan it is on, and where the bigger ones are; no seats to add to a plan for one developer
    const u = flat((await said(() => upgrade(me.o, me.deps))).text);
    expect(u).toContain("You are on Solo Dev.");
    expect(u).toContain("Bigger plans, with more apps and a team: genclass.dev/pricing");
    expect(u).not.toMatch(/nothing to upgrade|add seats in Manage billing/);
    // in its trial, plan says it is a trial and when the first charge is
    sql.db.prepare("UPDATE accounts SET subscription_status = 'trialing' WHERE id = ?").run(me.account.id);
    resetOwnerCache();
    const p = flat((await said(() => plan(me.o, me.deps))).text);
    expect(p).toContain("Trial until 2026-12-13. Then the first charge, $25 / month, unless you cancel before.");
    expect(p).not.toContain("Renews");
  });

  it("apps: the account's apps, a new one by name, and the plan's limit said with what starts more", async () => {
    const { env } = setup(LIVE);
    const me = await account(env);
    const list = await said(() => apps({ cwd: me.dir }, me.deps));
    expect(flat(list.text)).toContain("1 app on Free");
    expect(flat(list.text)).toContain("Shop nothing received yet");
    expect(list.text).toContain('npx genclass dashboard --app "Shop"');
    const made = await said(() => apps({ cwd: me.dir, args: ["new", "Blog", "two"] }, me.deps));
    expect(made.code).toBe(0);
    expect(flat(made.text)).toMatch(/Made Blog two\. Project key gc_[A-Za-z0-9]{22}/);
    // within Free's 3 apps: no plan page, no "(limited)", nothing to choose
    expect(made.text).not.toMatch(/account\/billing\?project=|limited|no plan yet/);
    await said(() => apps({ cwd: me.dir, args: ["new", "Third"] }, me.deps));
    const over = await said(() => apps({ cwd: me.dir, args: ["new", "Fourth"] }, me.deps));
    // a fourth app is made, and needs Solo Dev: Free covers 3 (the server's number, never written in the command)
    expect(over.code).toBe(0);
    expect(flat(over.text)).toContain("Free covers 3 apps: this one needs Solo Dev.");
    expect(over.text).toMatch(/account\/billing\?project=[0-9a-f]+/);
    expect((await said(() => apps({ cwd: me.dir, args: ["new"] }, me.deps))).code).toBe(2);
    expect(JSON.parse((await said(() => apps({ cwd: me.dir, json: true }, me.deps))).text).apps.map((a: any) => a.name)).toEqual(["Blog two", "Fourth", "Shop", "Third"]);
  });
});

describe("genclass on Free runs every view (plans.json version 10); a server that still refuses with 402 says where its plan starts (src/app.mjs, src/session.mjs refused)", () => {
  it("Free: the dashboard's views run with no paywall line; a 402 needs_pro from a server that still sells the command prints its line, and --json says needs_pro", async () => {
    const { env } = setup(LIVE);
    const me = await account(env);
    const v = await said(() => analytics(me.o, me.deps));
    expect(v.code).toBe(0);
    expect(tooWide(v.text)).toEqual([]);
    expect(flat(v.text)).not.toMatch(/The genclass command comes with|free trial|needs_pro|Could not read the dashboard/);
    expect(JSON.parse((await said(() => analytics({ ...me.o, json: true }, me.deps))).text)).toMatchObject({ ok: true, app: "Shop" });
    // a server whose plan file still sells the command answers its routes with 402 needs_pro: the same line as the gate
    const NEEDS = { ok: false, error: "the genclass command comes with Solo Dev", needs_pro: true, plan: "Solo Dev", price: "$25 / month", trial_days: 7, checkout_url: `${HOST}/account/billing?plan=solo-dev&start=1` };
    const real = me.deps.fetchFn;
    const selling = (async (input: string | URL, init?: RequestInit) => (new URL(String(input)).pathname === "/api/cli/app" ? new Response(JSON.stringify(NEEDS), { status: 402, headers: { "content-type": "application/json" } }) : real(input, init))) as unknown as typeof fetch;
    const old = await said(() => analytics(me.o, { ...me.deps, fetchFn: selling }));
    expect(old.code).toBe(1);
    expect(flat(old.text)).toContain(`The genclass command comes with Solo Dev ($25 / month): start your 7-day free trial at ${HOST}/account/billing?plan=solo-dev&start=1`);
    expect(flat(old.text)).toContain("npx genclass upgrade");
    // the same needs_pro shape as the gate's (src/paywall.mjs needsProJson)
    expect(JSON.parse((await said(() => analytics({ ...me.o, json: true }, { ...me.deps, fetchFn: selling }))).text)).toMatchObject({ ok: false, error: "the genclass command comes with Solo Dev", needs_pro: true, signed_in: true, plan: "Solo Dev", checkout_url: `${HOST}/account/billing?plan=solo-dev&start=1`, trial_days: 7, run: "npx genclass upgrade" });
  });
});

describe("genclass: the setup needs no paid plan, and on Free (plans.json version 10) nothing after it asks for one (src/state.mjs, src/setup.mjs, src/paywall.mjs requireSignIn)", () => {
  it("a Free account walks setup --yes on the real routes: the app in the account, the agent connected, no plan step and no trial; every command runs after it", async () => {
    const { env } = setup(LIVE);
    const me = await signedIn(env);
    saveCredentials({ host: HOST, access_token: await cliToken(env, me.cookie), account: { id: me.account.id, email: me.account.email, github_login: null } });
    const dir = tempDir();
    // the package is in package.json already, so init installs nothing (no network here)
    const runtime = JSON.parse(readFileSync(new URL("../../runtime/package.json", import.meta.url), "utf8")).version;
    write(dir, {
      "package.json": JSON.stringify({ name: "shop", private: true, type: "module", dependencies: { react: "^19.0.0", "react-dom": "^19.0.0", "@genclass/runtime": runtime }, devDependencies: { vite: "^8.0.0", "@vitejs/plugin-react": "^5.0.0" } }),
      "index.html": '<!doctype html>\n<html lang="en"><head><title>Shop</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>\n',
      "src/main.jsx": 'import { createRoot } from "react-dom/client";\n\ncreateRoot(document.getElementById("root")).render(<h1>Shop</h1>);\n',
    });
    const tags = process.env.GENCLASS_TEST_DIST_TAGS;
    process.env.GENCLASS_TEST_DIST_TAGS = "fail";
    vi.stubGlobal("fetch", through(env));
    const { run } = await import("../src/cli.mjs");
    const { forgetPro } = await import("../src/paywall.mjs");
    try {
      forgetPro();
      let code = -1;
      const walked = flat(await printed(async () => (code = await run(["setup", "--yes", "--cwd", dir]))));
      // the setup ran to its end: exit code 0, and no trial, card or paid plan on the way
      expect(code).toBe(0);
      expect(walked).toContain("Connect your coding agent");
      expect(walked).not.toMatch(/free trial|Start your|Solo Dev|\(limited\)|no plan yet/);
      // the app's plan is Free, done, never "left out" or waiting on its page
      expect(walked).toMatch(/Done Account • Runtime • App plan/);
      expect(walked).not.toMatch(/Left out here: App plan/);
      // what it set up: GenClass in the code, the app in the account (no plan page opened), the agent's files
      expect(readFileSync(join(dir, "src/main.jsx"), "utf8")).toContain("genclass:init");
      const ov = await fetchOverview({ host: HOST, access_token: readCredentials()!.access_token }, { fetchFn: through(env) });
      expect(ov.ok && ov.projects.map((p: { name: string }) => p.name)).toEqual(["shop"]);
      expect(ov.ok && ov.projects[0]).toMatchObject({ plan: { id: "free", source: null }, needsPlan: false });
      expect(readFileSync(join(dir, "src/genclass.config.js"), "utf8")).toContain(ov.ok ? ov.projects[0].token : "-");
      expect(existsSync(join(dir, ".mcp.json"))).toBe(true);
      expect(existsSync(join(dir, ".claude/skills/genclass/SKILL.md"))).toBe(true);
      // where it stands: no plan step to do; the suggestions are next, for a coding agent to run
      const st = JSON.parse(await printed(async () => expect(await run(["status", "--json", "--cwd", dir])).toBe(0)));
      expect(st.steps.find((x: { id: string }) => x.id === "plan")).toMatchObject({ title: "Free", state: "optional", run: null });
      expect(st.steps.find((x: { id: string }) => x.id === "app-plan")).toMatchObject({ state: "done", detail: "Free" });
      expect(st.next).toMatchObject({ id: "suggestions", run: "npx genclass suggest" });
      // a command after the setup runs, with no gate line and no 402
      forgetPro();
      const dash = flat(await printed(async () => expect(await run(["dashboard", "--yes", "--cwd", dir])).toBe(0)));
      expect(dash).not.toMatch(/free trial|The genclass command comes with|needs_pro/);
    } finally {
      vi.unstubAllGlobals();
      if (tags === undefined) delete process.env.GENCLASS_TEST_DIST_TAGS;
      else process.env.GENCLASS_TEST_DIST_TAGS = tags;
    }
  });
});

describe("genclass apps and team: the small words (src/manage.mjs)", () => {
  it("the hint names the app that heard from its site last; a plan with no seat count says person or people", async () => {
    const { env, sql } = setup(LIVE);
    const me = await account(env);
    await createApp(env, me.cookie, "Another");
    await createApp(env, me.cookie, "Aaa first by name");
    await sendBatch(env, me.app.token, [{ t: "session", host: "shop.example", route: "/" }]);
    expect((await said(() => apps({ cwd: me.dir }, me.deps))).text).toContain('npx genclass dashboard --app "Shop"');
    // a plan GenClass granted has no seat count: one person is "1 person"
    setPlan(sql, me.account.id, "free", { comp_until: new Date(now().getTime() + 86_400_000).toISOString(), comp_plan: "team" });
    const one = flat((await said(() => team(me.o, me.deps))).text);
    expect(one).toContain("Team 1 person");
    expect(one).not.toContain("1 people");
  });
});

describe("genclass connections (src/manage.mjs connections)", () => {
  it("Free sends alerts (plans.json version 10): the destinations and the way to set one up, never a paywall", async () => {
    const { env } = setup(LIVE);
    const me = await account(env);
    const { text, code } = await said(() => connections(me.o, me.deps));
    expect(code).toBe(0);
    expect(tooWide(text)).toEqual([]);
    const f = flat(text);
    expect(f).toContain("npx genclass connections add slack");
    expect(f).not.toMatch(/The genclass command comes with|Alerts come with|free trial/);
    expect(await fetchConnections(me.creds, me.app.id, me.deps)).toMatchObject({ ok: true, forwarding: true, list: [] });
    // setting one up with nobody at a terminal: nothing is asked and nothing is set, for that reason only
    const piped = await said(() => connections({ ...me.o, args: ["add", "sentry"] }, me.deps));
    expect(piped.code).toBe(1);
    expect(flat(piped.text)).toContain("needs a terminal");
    expect(flat(piped.text)).not.toContain("comes with");
  });

  it("Team: add one (what is typed is never shown), test it, turn it off, remove it", async () => {
    const { env, sql } = setup(LIVE);
    const sent: string[] = [];
    const me = await account(env, async (url) => (sent.push(url), new Response("ok", { status: 200 })));
    team3(sql, me.account.id);
    // a destination that was never set up cannot be turned on: the server's own sentence
    const never = await said(() => connections({ ...me.o, args: ["on", "slack"] }, me.deps));
    expect(never.code).toBe(1);
    expect(flat(never.text)).toContain("slack is not set up for this app");
    // the address is typed at a hidden prompt, then Enter says yes to the test record
    const add = await typing([SLACK, ""], () => said(() => connections({ ...me.o, args: ["add", "slack"] }, me.deps)));
    expect(add.code).toBe(0);
    expect(add.text).not.toContain("XXXXXXXXXXXX");
    expect(add.text).not.toContain("hooks.slack.com/services");
    const f = flat(add.text);
    expect(f).toContain("Send Shop's new problems to Slack");
    expect(f).toContain("is not shown");
    expect(f).toContain("Slack is set up: hooks.slack.com, webhook ...XXXXXX.");
    expect(f).toContain("A test record reached Slack.");
    expect(sent).toEqual([SLACK]);
    expect(await fetchConnections(me.creds, me.app.id, me.deps)).toMatchObject({ ok: true, forwarding: true, list: [{ kind: "slack", enabled: true, summary: "hooks.slack.com, webhook ...XXXXXX" }] });
    const list = await said(() => connections(me.o, me.deps));
    expect(tooWide(list.text)).toEqual([]);
    expect(flat(list.text)).toMatch(/Slack on hooks\.slack\.com, webhook \.\.\.XXXXXX last sent/);
    expect(flat(list.text)).toContain("npx genclass connections add slack");
    expect(flat((await said(() => connections({ ...me.o, args: ["test", "slack"] }, me.deps))).text)).toContain("A test record reached Slack.");
    expect(flat((await said(() => connections({ ...me.o, args: ["off", "slack"] }, me.deps))).text)).toContain("Slack is off. Its settings are kept.");
    expect(flat((await said(() => connections(me.o, me.deps))).text)).toMatch(/Slack off/);
    expect(flat((await said(() => connections({ ...me.o, args: ["remove", "slack"], yes: true }, me.deps))).text)).toContain("Slack is removed.");
    expect((await fetchConnections(me.creds, me.app.id, me.deps) as any).list).toEqual([]);
    // a wrong address is the server's sentence; an unknown destination or change lists what there is
    const bad = await typing(["https://example.com/hook"], () => said(() => connections({ ...me.o, args: ["add", "slack"] }, me.deps)));
    expect(bad.code).toBe(1);
    expect(flat(bad.text)).toContain("paste a Slack incoming webhook URL");
    const which = await said(() => connections({ ...me.o, args: ["add", "pagerduty"] }, me.deps));
    expect(which.code).toBe(2);
    expect(flat(which.text)).toContain("slack, sentry, posthog, datadog, webhook");
    // with nobody at a terminal nothing is asked and nothing is set
    const piped = await said(() => connections({ ...me.o, args: ["add", "sentry"] }, me.deps));
    expect(piped.code).toBe(1);
    expect(flat(piped.text)).toContain("needs a terminal");
  });
});

describe("genclass export and funnels (src/manage.mjs)", () => {
  it("export: Free (plans.json version 10) gets every stored event into a file, or to a pipe", async () => {
    const { env } = setup(LIVE);
    const me = await account(env);
    await sendBatch(env, me.app.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("stale", "/search")]);
    const day = now().toISOString().slice(0, 10);
    const got = await said(() => exportEvents(me.o, me.deps));
    expect(got.code).toBe(0);
    expect(tooWide(got.text)).toEqual([]);
    const from = new Date(now().getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
    const name = `genclass-shop-${from}-${day}.jsonl`;
    expect(got.text).toContain(`Wrote ${name}`);
    expect(flat(got.text)).toContain("3 events");
    const lines = readFileSync(join(me.dir, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    expect(lines.map((l) => l.event.t)).toEqual(["session", "decision", "detect"]);
    // CSV to a pipe: the data and nothing else
    const csv = await said(() => exportEvents({ ...me.o, format: "csv", out: "-" }, me.deps));
    expect(csv.text.split(/\r?\n/)[0]).toBe("received_at,session,runtime,model,country,type,seq,route,trigger,diagnosis,event");
    expect(csv.text.split(/\r?\n/).filter(Boolean)).toHaveLength(4);
    // days with nothing stored write no file; days that are not days say how they are written
    const none = await said(() => exportEvents({ ...me.o, from: "2026-11-01", to: "2026-11-02", out: "none.jsonl" }, me.deps));
    expect(flat(none.text)).toContain("No events stored for 2026-11-01 to 2026-11-02.");
    expect(existsSync(join(me.dir, "none.jsonl"))).toBe(false);
    expect((await said(() => exportEvents({ ...me.o, from: "yesterday" }, me.deps))).code).toBe(2);
    expect(JSON.parse((await said(() => exportEvents({ ...me.o, json: true, out: "j.jsonl" }, me.deps))).text)).toMatchObject({ ok: true, events: 3, format: "jsonl" });
  });

  it("funnels on Free (plans.json version 10): add one, see it counted in analytics, remove it", async () => {
    const { env } = setup(LIVE);
    const me = await account(env);
    expect(flat((await said(() => funnels(me.o, me.deps))).text)).toContain("No funnel yet.");
    const add = await said(() => funnels({ ...me.o, args: ["add", "Checkout", "/cart", "/checkout", "/thanks"] }, me.deps));
    expect(add.code).toBe(0);
    expect(flat(add.text)).toContain("Saved the funnel Checkout: /cart → /checkout → /thanks");
    const view = await said(() => analytics({ ...me.o, section: "funnels" }, me.deps));
    expect(flat(view.text)).toContain("Checkout /cart 0 /checkout 0 /thanks 0");
    expect((await said(() => funnels({ ...me.o, args: ["add", "One"] }, me.deps))).code).toBe(2);
    expect((await said(() => funnels({ ...me.o, args: ["remove", "Nope"] }, me.deps))).code).toBe(2);
    expect(flat((await said(() => funnels({ ...me.o, args: ["remove", "checkout"] }, me.deps))).text)).toContain("Removed the funnel checkout.");
    expect(JSON.parse((await said(() => funnels({ ...me.o, json: true }, me.deps))).text).funnels).toEqual([]);
  });
});

describe("genclass agent link (src/manage.mjs agentLink)", () => {
  it("makes the app's private link once it is said yes to, and gives it to the agent in the person's own settings", async () => {
    const { env } = setup();
    const me = await account(env);
    // nobody at a terminal and no --yes: nothing is made
    const asked = await said(() => agentLink(me.o, me.deps));
    expect(asked.code).toBe(1);
    expect(flat(asked.text)).toContain("add --yes");
    const ran: { cmd: string; args: string[]; cwd: string }[] = [];
    const made = await said(() => agentLink({ ...me.o, yes: true }, { ...me.deps, find: () => null, copy: async () => true, run: async (cmd: string, args: string[], cwd: string) => (ran.push({ cmd, args, cwd }), 0) }));
    expect(made.code).toBe(0);
    const url = /https:\/\/genclass\.dev\/dashboard\/[A-Za-z0-9]{32}/.exec(made.text)![0];
    const f = flat(made.text);
    expect(f).toContain("Anyone with the link can read this app's numbers, so it goes into your own agent settings, not into the repository.");
    expect(f).toContain(`claude mcp add genclass -e GENCLASS_DASHBOARD=${url} -e GENCLASS_REPORT=on -- npx -y @genclass/mcp@`);
    expect(f).toContain("The command is on your clipboard.");
    expect(ran).toEqual([]);
    // the link reads the app's numbers without a sign-in, which is what the MCP server does with it
    expect((await handle(new Request(`${HOST}/api/projects/${url.split("/").pop()}?range=7d`), env, { now: () => now() })).status).toBe(200);
    expect(claudeAdd("U").slice(0, 8)).toEqual(["mcp", "add", "genclass", "-e", "GENCLASS_DASHBOARD=U", "-e", "GENCLASS_REPORT=on", "--"]);
    // with Claude Code on the machine and a yes, it is added there, in the folder
    const withClaude = await typing(["", ""], () => said(() => agentLink(me.o, { ...me.deps, find: () => "/bin/claude", copy: async () => true, run: async (cmd: string, args: string[], cwd: string) => (ran.push({ cmd, args, cwd }), 0) })));
    expect(withClaude.code).toBe(0);
    expect(ran).toHaveLength(1);
    expect(ran[0]).toMatchObject({ cmd: "/bin/claude", cwd: me.dir });
    expect(ran[0]!.args.slice(0, 3)).toEqual(["mcp", "add", "genclass"]);
    expect(flat(withClaude.text)).toContain("Claude Code has it for this folder.");
    // a second link replaced the first
    expect((await handle(new Request(`${HOST}/api/projects/${url.split("/").pop()}?range=7d`), env, { now: () => now() })).status).toBe(404);
  });
});

describe("genclass ask (src/ask.mjs)", () => {
  const model = (text: string, seen: any[] = []) => (async (_url: string, init?: RequestInit) => (seen.push(JSON.parse(String(init!.body))), new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 }))) as Model;

  it("a question is answered from the app's numbers; a follow-up carries the turn before it; what is sent is said first", async () => {
    const { env, sql } = setup({ OPENAI_API_KEY: "sk-test-0123456789abcdef0123" });
    const seen: any[] = [];
    const me = await pro(sql, await account(env, model("Two problems this week.\n\n- /checkout: the same request went out twice\n- /search: an older answer replaced a newer one, which is the kind of thing that happens when a slow response for an earlier query lands last", seen)));
    // Solo Dev has 60 model runs a day since plans.json version 10: 57 are used already
    sql.db.prepare("INSERT INTO suggest_usage (account_id, day, runs) VALUES (?, ?, 57)").run(me.account.id, now().toISOString().slice(0, 10));
    await sendBatch(env, me.app.token, [{ t: "session", host: "shop.example", route: "/" }, ...detection("duplicate", "/checkout"), ...detection("stale", "/search")]);
    const errs: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((s: unknown) => (errs.push(String(s)), true)) as never);
    const first = await said(() => ask({ ...me.o, question: "What is going wrong?" }, me.deps));
    spy.mockRestore();
    expect(first.code).toBe(0);
    expect(tooWide(first.text)).toEqual([]);
    // nobody at a terminal: what is sent is said, once, on the error stream
    expect(errs.join("")).toContain("Your question goes to GenClass's model on genclass.dev, with this app's dashboard numbers");
    expect(errs.join("")).toContain("No code leaves your machine");
    const f = flat(first.text);
    expect(f).toContain("▎ Two problems this week.");
    expect(f).toContain("▎ - /checkout: the same request went out twice");
    expect(f).toContain("From Shop's numbers, last 7 days • 2 questions left today");
    expect(f).toContain("npx genclass problems");
    // list lines keep their mark and wrap under their own text
    expect(plainLines(first.text).some((l) => /^ {2}▎ {3}\S/.test(l))).toBe(true);
    expect(seen[0].messages.at(-1)).toEqual({ role: "user", content: "What is going wrong?" });
    expect(JSON.parse(seen[0].messages[1].content.slice(seen[0].messages[1].content.indexOf("{"))).problems_by_kind_and_page).toHaveLength(2);
    // the follow-up: the first question and its answer go along
    await said(() => ask({ ...me.o, question: "And on which page?" }, me.deps));
    expect(seen[1].messages.slice(2).map((m: any) => [m.role, m.content.slice(0, 22)])).toEqual([["user", "What is going wrong?"], ["assistant", "Two problems this week"], ["user", "And on which page?"]]);
    // as data
    const j = JSON.parse((await said(() => ask({ ...me.o, json: true, question: "How many?" }, me.deps))).text);
    expect(j).toMatchObject({ ok: true, app: "Shop", question: "How many?", remaining_today: 0 });
    // the day's runs are used: said, with the plan that has more and the numbers themselves
    const over = await said(() => ask({ ...me.o, question: "Once more?" }, me.deps));
    expect(over.code).toBe(1);
    expect(flat(over.text)).toContain("Today's 60 model runs are used (ask and suggest share them).");
    // the plan with more a day is not named here: a bigger plan
    expect(flat(over.text)).toContain("More a day with a bigger plan: npx genclass upgrade");
    expect(flat(over.text)).not.toContain("with Solo Dev");
    expect(flat(over.text)).toContain("npx genclass problems");
    expect(seen).toHaveLength(3);
  });

  it("on a terminal the first question waits for Enter after saying what is sent, and q sends nothing", async () => {
    const { env, sql } = setup({ OPENAI_API_KEY: "sk-test-0123456789abcdef0123" });
    const seen: any[] = [];
    const me = await pro(sql, await account(env, model("Fine.", seen)));
    const saved: Record<string, unknown>[] = [];
    const deps = { ...me.deps, savePrefs: (p: Record<string, unknown>) => (saved.push(p), true) };
    const stopped = await typing(["q"], () => said(() => ask({ ...me.o, question: "How is it?" }, deps)));
    expect(stopped.code).toBe(1);
    expect(flat(stopped.text)).toContain("The model is OpenAI's.");
    expect(seen).toEqual([]);
    expect(saved).toEqual([]);
    const went = await typing([""], () => said(() => ask({ ...me.o, question: "How is it?" }, deps)));
    expect(went.code).toBe(0);
    expect(flat(went.text)).toContain("▎ Fine.");
    expect(saved).toEqual([{ askTold: true }]);
    // told once: the next question asks nothing
    const again = await said(() => ask({ ...me.o, question: "And now?" }, { ...deps, readPrefs: () => ({ askTold: true }) }));
    expect(again.text).not.toContain("OpenAI");
  });

  it("an answer's Markdown marks become the terminal's: no backticks or asterisks left on the screen", () => {
    expect(marks("Fix `/` first, then **the slow** page")).toBe("Fix / first, then the slow page");
    expect(answerLines("- Run `npx genclass fix` on **/checkout**, then look again", 40)).toEqual(["- Run npx genclass fix on /checkout,", "  then look again"]);
    expect(marks("a ` b and ** c")).toBe("a ` b and ** c");
  });

  it("the server's model calls for the day are used up: busy, said plainly, and the question is not counted", async () => {
    const { env, sql } = setup({ OPENAI_API_KEY: "sk-test-0123456789abcdef0123", MODEL_CALLS_PER_DAY: "0" });
    const seen: any[] = [];
    const me = await pro(sql, await account(env, model("Fine.", seen)));
    const deps = { ...me.deps, readPrefs: () => ({ askTold: true }) };
    const busy = await said(() => ask({ ...me.o, question: "How is it?" }, deps));
    expect(busy.code).toBe(1);
    expect(tooWide(busy.text)).toEqual([]);
    expect(flat(busy.text)).toContain("GenClass's model is busy today, so there is no answer in words. Ask again tomorrow; this question was not counted.");
    expect(flat(busy.text)).toContain("npx genclass problems");
    expect(JSON.parse((await said(() => ask({ ...me.o, json: true, question: "How is it?" }, deps))).text)).toMatchObject({ ok: false, answer: null, why: "busy", remaining_today: 60 });
    expect(seen).toEqual([]);
  });

  it("no model on the server, a sign-in from before, and no question each say the next step", async () => {
    const { env, sql } = setup();
    const free = await account(env);
    const deps = { ...free.deps, readPrefs: () => ({ askTold: true }) };
    // on Free, asking works (plans.json version 10): here the server has no model, and says so
    expect(await askModel(free.creds, { id: free.app.id, question: "How is it?" }, free.deps)).toMatchObject({ ok: true, answer: null, why: "no-model" });
    const onFree = await said(() => ask({ ...free.o, question: "How is it?" }, deps));
    expect(onFree.code).toBe(1);
    expect(tooWide(onFree.text)).toEqual([]);
    expect(flat(onFree.text)).toContain("This genclass.dev has no model to ask");
    expect(flat(onFree.text)).not.toMatch(/comes with Solo Dev|free trial|Start: npx genclass upgrade/);
    const me = await pro(sql, free);
    expect(await askModel(me.creds, { id: me.app.id, question: "How is it?" }, me.deps)).toMatchObject({ ok: true, answer: null, why: "no-model" });
    const none = await said(() => ask({ ...me.o, question: "How is it?" }, deps));
    expect(none.code).toBe(1);
    expect(flat(none.text)).toContain("This genclass.dev has no model to ask");
    expect(flat(none.text)).toContain("npx genclass problems");
    older(sql);
    const old = await said(() => ask({ ...me.o, question: "How is it?" }, deps));
    expect(old.code).toBe(1);
    expect(flat(old.text)).toContain("This sign-in is from before the command could do this. Run npx genclass login once");
    const empty = await said(() => ask({ ...me.o, question: "  " }, deps));
    expect(empty.code).toBe(2);
    expect(empty.text).toContain('npx genclass ask "what is going wrong on my site?"');
  });
});

describe("a team's member (the 0.3.7 walk): the team's Pro, a seat its owner pays for, never Free", () => {
  it("plan, profile and team say the team's Pro and whose team it is; invites are the owner's", async () => {
    const { env, sql } = setup(LIVE);
    const ada = await account(env);
    team3(sql, ada.account.id);
    const inv = (await (await call(env, "POST", "/api/team/invites", { body: {}, cookie: ada.cookie })).json()) as { url: string };
    const bob = await signedIn(env, "bob@example.com");
    expect((await call(env, "POST", "/api/team/join", { body: { code: inv.url.split("/").pop() }, cookie: bob.cookie })).status).toBe(200);
    saveCredentials({ host: HOST, access_token: await cliToken(env, bob.cookie), account: { id: bob.account.id, email: bob.account.email, github_login: null } });
    const o = { cwd: tempDir() };
    const p = await said(() => plan(o, ada.deps));
    expect(p.code).toBe(0);
    expect(tooWide(p.text)).toEqual([]);
    expect(flat(p.text)).toContain("Solo Dev on ada@example.com's team");
    expect(flat(p.text)).toContain("Seat paid for by the team's owner");
    // Solo Dev's limits since plans.json version 10: 10 apps, 180 days
    expect(flat(p.text)).toContain("Team apps 1 of 10");
    expect(flat(p.text)).toContain("History 180 days");
    expect(flat(p.text)).not.toMatch(/Plan Free|History 7 days|Not included/);
    const pj = JSON.parse((await said(() => plan({ ...o, json: true }, ada.deps))).text);
    expect(pj.team_plan).toMatchObject({ id: "team", name: "Solo Dev", owner: "ada@example.com", apps: 10, usedApps: 1, historyDays: 180 });
    expect(pj.cli).toMatchObject({ paid: true, via: "team" });
    const pr = await said(() => profile({ ...o, yes: true }, ada.deps));
    expect(flat(pr.text)).toContain("Solo Dev on your team: a seat its owner pays for");
    expect(flat(pr.text)).not.toContain("Plan Free");
    const t = await said(() => team(o, ada.deps));
    expect(tooWide(t.text)).toEqual([]);
    expect(flat(t.text)).toContain("Solo Dev, on ada@example.com's team");
    expect(flat(t.text)).toContain("a seat the owner pays for");
    expect(flat(t.text)).not.toMatch(/is for one person|A team comes with/);
    const i = await said(() => team({ ...o, args: ["invite"] }, ada.deps));
    expect(i.code).toBe(1);
    expect(flat(i.text)).toContain("Invites come from the team's owner: ask them for a link.");
    expect(flat(i.text)).not.toContain("Every seat of your plan is taken");
  });

  it("a grant is set up by GenClass: no seats to add, and its app's Continue never blocks setup", async () => {
    const { env, sql } = setup(LIVE);
    const me = await account(env);
    setPlan(sql, me.account.id, "free", { comp_until: "9999-12-31T00:00:00.000Z", comp_plan: "team" });
    const u = flat((await said(() => upgrade(me.o, me.deps))).text);
    expect(u).toContain("Set up by GenClass: it covers every app, with no seats to add.");
    expect(u).not.toContain("add seats in Manage billing");
  });
});
