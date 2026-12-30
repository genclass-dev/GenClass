// `genclass cyber` in the hands of somebody who has never seen it: what the screen and the prompt say leads to the end.
// Each case here is one a first-time user ran into on 2026-12-29.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { itemsOf, runCheck, upgradeCommands } from "../src/cyber/check.mjs";
import { doors, reviewOf } from "../src/cyber/doors.mjs";
import { cyber } from "../src/cyber/index.mjs";
import { allHoles } from "../src/cyber/packs.mjs";
import { command } from "../src/cyber/program.mjs";
import { fixPrompt } from "../src/cyber/prompt.mjs";
import { printReport } from "../src/cyber/report.mjs";
import { shields } from "../src/cyber/shields.mjs";
import { repoOf } from "./cyber-repo.js";
import { ACCOUNT, isolate, printed, SESSION, tempDir, write } from "./helpers.js";

isolate();
const NOW = new Date("2026-12-29T12:00:00Z");
const asked: string[] = [];
const deps = {
  fetchFn: async (url: string) => {
    asked.push(new URL(String(url)).host);
    return String(url).endsWith("/querybatch") ? Response.json({ results: [] }) : Response.json({ dateReleased: "2026-12-28T00:00:00Z", vulnerabilities: [] });
  },
  now: NOW,
} as Record<string, unknown>;
const folder = (files: Record<string, string>) => {
  const dir = tempDir("genclass-cyber-use-");
  write(dir, files);
  return dir;
};
const PKG = JSON.stringify({ name: "a", dependencies: { express: "5.1.0", pg: "8.0.0" } });
const SQL = (note = "") => `import express from "express";\nimport { pool } from "./db.js";\nconst app = express();\n${note}app.get("/items", async (req, res) => res.json(await pool.query("SELECT * FROM items WHERE category = '" + req.query.category + "'")));\napp.listen(3000);\n`;
const holes = (files: Record<string, string>) => allHoles(repoOf({ "package.json": PKG, ...files }), null) as unknown as { found: Map<string, { file: string; line: number }[]>; aside: number; nameless: string[] };
const on = (r: ReturnType<typeof holes>, file: string) => [...r.found].filter(([, l]) => l.some((p) => p.file === file)).map(([id]) => id);

describe("genclass cyber: a line somebody set aside", () => {
  it("stays aside, also where a second rule says the same of it", () => {
    expect(on(holes({ "app.js": SQL() }), "app.js")).toContain("sql-visitor");
    const r = holes({ "app.js": SQL("// genclass-ignore sql-visitor: internal\n") });
    expect(on(r, "app.js").filter((id) => /^sql-/.test(id))).toEqual([]);
    expect(r.aside).toBe(1);
  });
  it("in a file only one set of rules reads, too", () => {
    const open = "management.endpoints.web.exposure.include=*\n";
    const dir = (text: string) => ({ ...repoOf({ "pom.xml": "<project><artifactId>spring-boot-starter-actuator</artifactId></project>", "src/main/resources/application.properties": text }), cwd: folder({ "src/main/resources/application.properties": text }) });
    const run = (text: string) => allHoles(dir(text), null) as unknown as { found: Map<string, unknown>; aside: number };
    expect([...run(open).found.keys()]).toContain("actuator-open");
    const r = run(`# genclass-ignore actuator-open: on a private port\n${open}`);
    expect([[...r.found.keys()].includes("actuator-open"), r.aside]).toEqual([false, 1]);
  });
  it("a comment that names no rule sets nothing aside, and that is said", async () => {
    for (const note of ["// genclass-ignore sql: internal\n", "// genclass-ignore\n", "// genclass-ignore: internal\n"]) {
      const r = holes({ "app.js": SQL(note) });
      expect([on(r, "app.js").includes("sql-visitor"), r.aside, r.nameless], note).toEqual([true, 0, ["app.js:5"]]);
    }
    const r = await runCheck(folder({ "package.json": PKG, "app.js": SQL("// genclass-ignore sql: internal\n") }), { deps });
    expect(r.gaps.join(" ")).toContain("names no rule sets nothing aside: app.js:5");
  });
  it("the rule's name is on the screen with --all", async () => {
    const r = await runCheck(folder({ "package.json": PKG, "app.js": SQL() }), { deps });
    expect(await printed(() => printReport(r, { all: true }))).toContain("rule sql-visitor");
  });
});

describe("genclass cyber: a package another one holds back", () => {
  const lock = {
    file: "package-lock.json",
    components: [
      { eco: "npm", name: "express", version: "4.17.1", direct: true },
      { eco: "npm", name: "body-parser", version: "1.19.0", direct: false, via: "express", asks: [["express", "1.19.0"]] },
      { eco: "npm", name: "qs", version: "6.7.0", direct: false, via: "express", asks: [["body-parser", "6.7.0"]] },
    ],
  };
  const qs = { eco: "npm", name: "qs", version: "6.7.0", to: "6.16.1", jump: "minor", kind: "known", direct: false, via: "express", score: 65, band: "Today", counts: { high: 1 }, steps: ["Upgrade qs to 6.16.1 or later (express brings it in) and deploy."], flaws: [{ id: "GHSA-q", cves: [], title: "qs flaw", severity: "HIGH", kind: "known" }] };
  const items = () => itemsOf({ found: new Map(), packages: [qs], marks: [], uses: new Map(), kev: [], now: NOW, stack: [], host: null, locks: [lock], repo: repoOf({ "package.json": JSON.stringify({ dependencies: { express: "4.17.1" } }), "package-lock.json": "{}" }) } as never);
  it("says what to upgrade first, on the screen and to the agent, and gives the command", async () => {
    const list = items();
    const first = "Upgrade what brings it in first: express, to its newest 4.x.";
    expect(list[0]!.fix).toContain(first);
    const r = { ...(await runCheck(folder({ "package.json": PKG }), { deps })), items: list };
    expect((await printed(() => printReport(r))).replace(/\s+/g, " ")).toContain(first);
    const text = fixPrompt(r)!;
    expect(text).toContain(`Do: ${first}`);
    expect(text).not.toContain("Do: Upgrade qs to 6.16.1 or later");
    expect(upgradeCommands([list[0]!.package], "npm").map((x: { run: string }) => x.run)).toEqual(["npm install express@4"]);
    expect(upgradeCommands([list[0]!.package], "pnpm").map((x: { run: string }) => x.run)).toEqual(["pnpm update express@4"]);
  });
  it("sends nobody to two versions of what brings it in", () => {
    const express = (o: object) => ({ ...qs, name: "express", version: "4.17.1", direct: true, via: undefined, flaws: [{ ...qs.flaws[0], id: "GHSA-e" }], ...o });
    const fix = (o: object) => itemsOf({ found: new Map(), packages: [express(o), qs], marks: [], uses: new Map(), kev: [], now: NOW, stack: [], host: null, locks: [lock], repo: repoOf({ "package.json": JSON.stringify({ dependencies: { express: "4.17.1" } }), "package-lock.json": "{}" }) } as never).find((x: { id: string }) => x.id === "qs@6.7.0")!.fix;
    // (4.21.2 can be the very version that asks for the old one, so nobody is sent there)
    expect(fix({ to: "4.21.2", jump: "minor" })).toContain("Upgrade what brings it in first: express, to its newest 4.x. Then check again.");
    expect(fix({ to: "5.1.0", jump: "major" })).toContain("Upgrade what brings it in first: express, to 5.1.0, or for now to its newest 4.x. Then check again.");
    // (one with no step of its own in the list)
    expect(fix({ to: null })).toContain("express, to its newest 4.x. Then");
  });
});

describe("genclass cyber: what the app ran before", () => {
  it("names every flaw attackers use, not only the first", async () => {
    const r = await runCheck(folder({ "package.json": PKG }), { deps });
    const x = (cve: string, days: number) => ({ what: "exploited", name: "next", version: "15.0.0", id: cve, cves: [cve], days, first: "2025-01-10", last: "2026-12-20", title: "t" });
    const text = (await printed(() => printReport({ ...r, ran: { from: "2025-01-10", versions: 1, commits: 2, cut: false, exposures: [x("CVE-2025-29927", 638), x("CVE-2025-55182", 381)] } }))).replace(/\s+/g, " ");
    expect(text).toContain("for 638 days after CVE-2025-29927 was known, and 381 days after CVE-2025-55182 was known. Attackers use those flaws.");
  });
});

describe("genclass cyber: what an upgrade ends, and what it does not", () => {
  const flaw = (id: string, title: string, severity: string, o: object = {}) => ({ id, cves: [], title, severity, kind: "known", ...o });
  const pack = (flaws: object[], o: object = {}) => ({ eco: "PyPI", name: "pears-token", version: "3.3.0", to: "3.4.0", jump: "minor", kind: "known", score: 80, band: "Act now", counts: {}, steps: ["Upgrade pears-token to 3.4.0."], left: 0, flaws, ...o });
  const told = async (p: object) => {
    const list = itemsOf({ found: new Map(), packages: [p], marks: [], uses: new Map(), kev: [], now: NOW, stack: [], host: null, locks: [{ file: "requirements.txt", components: [p] }], repo: repoOf({ "requirements.txt": "" }) } as never);
    const r = { ...(await runCheck(folder({ "package.json": PKG }), { deps })), items: list };
    return { why: list[0]!.why as string, screen: (await printed(() => printReport(r))).replace(/\s+/g, " "), prompt: fixPrompt(r)! };
  };
  const small = [flaw("GHSA-1", "slow with a long token", "MODERATE"), flaw("GHSA-2", "a key of the wrong kind", "MODERATE")];
  it("says how grave the one that stays is, and names the worst of those it ends as the worst it ends", async () => {
    const { why, screen, prompt } = await told(pack([flaw("GHSA-3", "a token anybody can sign", "CRITICAL", { stays: true, unfixed: true }), ...small], { ends: 2, left: 1 }));
    expect(why).toContain("Ends 2 of 3 known flaws (2 moderate). 1 stays (critical): it has no fixed version yet.");
    expect(screen).toContain("The worst it ends: slow with a long token What stays: a token anybody can sign");
    expect(prompt).toContain("a token anybody can sign (critical). 3.4.0 does not end this one");
    expect(prompt).not.toContain("long token (moderate). 3.4.0 does not end");
  });
  it("where all of them end, nothing is said to stay", async () => {
    const { why, screen, prompt } = await told(pack([flaw("GHSA-3", "a token anybody can sign", "CRITICAL"), ...small]));
    expect(why).toContain("Ends 3 known flaws (1 critical, 2 moderate).");
    expect(screen).toContain("The worst: a token anybody can sign");
    expect(`${why} ${screen} ${prompt}`).not.toMatch(/\bstays?\b \(|What stays|does not end/);
  });
  it("tells one that stays though a fix is out from one that has none, and what the new version has of its own", async () => {
    const stay = (o: object = {}) => [flaw("GHSA-3", "one", "HIGH", { stays: true, ...o }), flaw("GHSA-4", "two", "HIGH", { stays: true, ...o })];
    expect((await told(pack([...stay(), ...small], { ends: 2, left: 2 }))).why).toContain("Ends 2 of 4 known flaws (2 moderate). 2 stay (2 high).");
    expect((await told(pack([...stay({ unfixed: true }), ...small], { ends: 2, left: 2 }))).why).toContain("2 stay (2 high): they have no fixed version yet.");
    expect((await told(pack(small, { left: 1, own: [{ id: "GHSA-9", title: "x", severity: "HIGH" }] }))).why).toContain("Ends 2 known flaws (2 moderate). 3.4.0 has 1 known flaw of its own (high).");
  });
  it("says that a flaw is used in attacks, not the upgrade, and whether the step ends that one", async () => {
    const used = (o: object = {}) => flaw("GHSA-5", "in use", "HIGH", { kind: "exploited", ...o });
    expect((await told(pack([used(), ...small], { kind: "exploited" }))).why).toMatch(/^One of its flaws is used in real attacks\. Ends 3/);
    expect((await told(pack([used()], { kind: "exploited" }))).why).toMatch(/^Its known flaw is used in real attacks\. Ends 1 known flaw \(high\)\./);
    expect((await told(pack([used({ stays: true }), ...small], { kind: "exploited", ends: 2, left: 1 }))).why).toMatch(/^One of its flaws is used in real attacks, and this step does not end it\. Ends 2 of 3/);
    expect((await told(pack(small))).why).not.toContain("real attacks");
  });
  it("how to attack it is public: said of the one, or of one of them", async () => {
    const out = flaw("GHSA-6", "shown", "HIGH", { exploit: "public" });
    expect((await told(pack([out]))).why).toContain("How to attack it is public.");
    expect((await told(pack([out, ...small]))).why).toContain("How to attack one of them is public.");
    expect((await told(pack(small))).why).not.toContain("How to attack");
  });
});

describe("genclass cyber: the report, read by somebody in a hurry", () => {
  const item = (id: string, score: number, o: object = {}) => ({ type: "hole", id, title: `Hole ${id}`, band: score >= 60 ? "Today" : "Track", score, cwe: [], places: [{ file: `src/${id}.ts`, line: 3, text: "" }], why: "Why.", fix: "Fix it.", ...o });
  const door = (method: string, way: string, auth: string, by: string | null, does: string[] = []) => ({ method, way, auth, by, does, file: "src/app.ts", line: 7, kind: "route" });
  const show = async (o: object, all = false) => (await printed(async () => printReport({ ...(await runCheck(folder({ "package.json": PKG }), { deps })), doors: [], shields: [], ...o }, { all }))).replace(/[ \t]+/g, " ");
  const flat = async (o: object, all = false) => (await show(o, all)).replace(/\s+/g, " ");

  it("ends on what to do first", async () => {
    const lines = (await show({ items: [item("a", 90), item("b", 80), item("c", 70)] })).trim().split("\n").map((l) => l.trim());
    expect(lines.slice(-2).join(" ")).toContain("Fix first Hole a. Why and how, and 2 more to fix now: at the top.");
    expect((await flat({ items: [item("a", 90)] })).trim()).toMatch(/Fix first Hole a\. Why and how: at the top\.$/);
    expect(await flat({ items: [item("d", 20)] })).not.toMatch(/(?:Do|Fix) first/);
    expect(await flat({ items: [] })).not.toMatch(/(?:Do|Fix) first/);
  });
  it("a package is a step to do, and one with nowhere to go to is not named first", async () => {
    const pack = (to: string | null) => ({ type: "package", id: "pears@1.0.0", title: to ? `Upgrade pears 1.0.0 to ${to}` : "pears 1.0.0 has a known flaw", band: "Today", score: 95, cwe: [], places: [], why: "Why.", fix: to ? "Upgrade it." : "There is no fixed version yet.", package: { eco: "npm", name: "pears", version: "1.0.0", to, kind: "known", jump: "minor", direct: true, flaws: [], counts: {} } });
    expect(await flat({ items: [pack("1.1.0"), item("a", 90)] })).toContain("Do first Upgrade pears 1.0.0 to 1.1.0. Why and how, and 1 more to fix now: at the top.");
    expect(await flat({ items: [pack(null), item("a", 90)] })).toContain("Fix first Hole a. Why and how, and 1 more to fix now: at the top.");
    expect(await flat({ items: [pack(null)] })).not.toMatch(/(?:Do|Fix) first/);
  });
  it("says how to see what can wait, also when something cannot", async () => {
    expect(await flat({ items: [item("a", 90), item("d", 20), item("e", 20)] })).toContain("1 to fix now, 2 can wait (add --all to see)");
    const all = await flat({ items: [item("a", 90), item("d", 20)] }, true);
    expect(all).toContain("1 to fix now, 1 can wait");
    expect(all).not.toContain("add --all");
    expect(await flat({ items: [item("a", 90)] })).not.toContain("can wait");
  });
  const DOORS = [door("GET", "/pears", "none seen", null), door("DELETE", "/pears/:id", "none seen", "the check answers nobody", ["deletes"]), door("POST", "/notes", "checked", "requireUser", ["writes"]), door("POST", "/login", "secret", "the password or code that is sent"), door("POST", "/hook", "signature", "constructEvent", ["writes"])];
  it("with --all has a line for each way in, the riskiest first, with what was seen in it", async () => {
    const text = await flat({ items: [], doors: DOORS }, true);
    const at = ["DELETE /pears/:id src/app.ts:7, no check seen (the check answers nobody)", "GET /pears src/app.ts:7, no check seen", "POST /notes src/app.ts:7, check seen: requireUser", "POST /login src/app.ts:7, secret or password check seen: the password or code that is sent", "POST /hook src/app.ts:7, signature check seen: constructEvent"].map((l) => text.indexOf(l));
    expect(at.every((x, i) => x > 0 && (!i || x > at[i - 1]!)), at.join()).toBe(true);
    expect(text).not.toContain("add --all");
  });
  it("without it has the risky ones, and one line that says where the others are", async () => {
    const text = await flat({ items: [], doors: DOORS });
    expect(text).toContain("In 1 we saw a check of who is asking, in 2 a check of a password, a signature or a secret, in 2 no check.");
    expect(text).toContain("DELETE /pears/:id src/app.ts:7");
    expect(text).toContain("Each of them, with what was seen in it: add --all");
    expect(text).not.toContain("POST /notes");
  });
  it("never says that every way in is gone through", async () => {
    const text = await flat({ items: [], doors: DOORS, read: { source: 3, packages: 0 } });
    expect(text).toContain("Your coding agent can go through the ways in, the riskiest first, and look for those:");
    expect(text).not.toMatch(/every way in/);
  });
  const step = (name: string, to: string, o: object = {}) => ({ type: "package", id: `${name}@1.0.0`, title: `Upgrade ${name} 1.0.0 to ${to}`, band: "Today", score: 70, cwe: [], places: [], why: "Why.", fix: "f", package: { eco: "npm", name, version: "1.0.0", to, jump: "minor", kind: "known", direct: true, flaws: [], ...o } });
  it("names the version beside what is in no command, so that a small step to the same package does not deny it", async () => {
    const text = await flat({ items: [step("pears", "3.0.0", { jump: "major" }), step("crates", "1.2.0")] });
    expect(text).toContain("npm install crates@1.2.0");
    expect(text).toContain("Not in these commands: pears 3.0.0 (the step may break something, read its notes first).");
  });
  it("writes the files a package is in out in full, over as many lines as they need", async () => {
    const files = Array.from({ length: 8 }, (_, i) => `packages/a-rather-long-folder-name-${i}/package-lock.json`);
    const all = await flat({ items: [{ ...step("pears", "1.2.0"), in: files }] }, true);
    expect(all).toContain(`in ${files.join(", ")}`);
    const short = await flat({ items: [{ ...step("pears", "1.2.0"), in: files }] });
    expect(short).toContain(`in ${files.slice(0, 6).join(", ")} and 2 more`);
    expect(await flat({ items: [{ ...step("pears", "1.2.0"), in: files.slice(0, 2) }] })).toContain(`in ${files[0]}, ${files[1]} `);
  });
  it("sends to the access log only for a flaw such a log can show", async () => {
    const ran = (name: string, cve: string, o: object = {}) => ({ items: [], ran: { from: "2025-01-10", versions: 1, commits: 2, cut: false, exposures: [{ what: "exploited", name, version: "1.0.0", id: "GHSA-x", cves: [cve], days: 9, first: "2025-01-10", last: "2026-12-20", title: "t", ...o }] } });
    // (this one is tried in a header, which no access log holds)
    expect(await flat(ran("next", "CVE-2025-29927"))).not.toContain("access log");
    expect(await flat(ran("vite", "CVE-2025-30208"))).toContain("To see if somebody tried the vite flaw on you, run this on your server's access log: npx genclass cyber --logs <file>");
    expect(await flat(ran("vite", "CVE-2025-30208", { dev: true }))).not.toContain("access log");
  });
});

describe("genclass cyber --review: what it says it holds", () => {
  const files = {
    "package.json": PKG,
    "app.js": `import express from "express";\nimport _ from "lodash";\nimport { requireAuth } from "./auth.js";\nconst app = express();\napp.get("/", (req, res) => res.send("<h1>Hello</h1>"));\napp.get("/go", (req, res) => res.redirect(req.query.to));\napp.post("/settings", requireAuth, (req, res) => {\n  const s = _.merge({}, req.body);\n  res.json(s);\n});\n`,
    "auth.js": 'export function requireAuth(req, res, next) {\n  if (!req.session.user) return res.status(401).end();\n  next();\n}\n',
  };
  it("lists a way in that takes something, whatever the rules know of it", () => {
    const repo = repoOf(files);
    const map = doors(repo);
    const r = reviewOf(map, allHoles(repo, null).found);
    expect(r.text).toMatch(/\d+\. POST \/settings .*\n.*takes body\. check seen: .* C J$/m);
    // no way in without a question
    expect(r.text.match(/^\d+\. (?:GET|POST) .*\n.*$/gm)!.filter((x) => !/ [A-L]$/.test(x))).toEqual([]);
    expect([r.listed, r.left, r.listed + r.left + r.idle]).toEqual([r.text.match(/^\d+\. (?:GET|POST) /gm)!.length, 0, map.doors.length]);
  });
  it("puts a rule's name on the way in it is about", () => {
    const repo = repoOf(files);
    const row = (way: string) => new RegExp(`\\d+\\. GET ${way} .*\\n.*`).exec(reviewOf(doors(repo), allHoles(repo, null).found).text)?.[0] ?? "";
    expect(row("/go")).toContain("redirect-visitor");
    expect(row("/")).not.toContain("rules named");
  });
  it("exits 2 where there is nothing to review", async () => {
    expect(await cyber({ cwd: folder({}), review: true, print: true }, deps)).toBe(2);
  });
});

describe("genclass cyber: the shields' texts", () => {
  /** The object the texts for next.config make together, as somebody would paste them. */
  const NEXT = { "package.json": '{"dependencies":{"next":"16.4.5","react":"19.0.0"}}', "app/layout.tsx": "export default function L({ children }) {\n  return <html><body>{children}</body></html>;\n}\n" };
  it("two of them for one place do not replace each other", () => {
    const put = (shields(repoOf(NEXT), {}) as { id: string; how: string; put: { file: string; text: string } | null }[]).filter((s) => s.put && /next\.config/.test(s.put.file));
    expect(put.length).toBeGreaterThan(1);
    expect(put.filter((s) => /async headers\(\)/.test(s.put!.text)).length).toBe(1);
    const second = put.find((s) => !/async headers\(\)/.test(s.put!.text))!;
    expect(second.put!.text).toMatch(/^\{ key: "X-Content-Type-Options", value: "nosniff" \},/m);
    expect(second.how).toContain("a second one would take the first one's place");
  });
});

describe("genclass cyber: what it says it asked, and where", () => {
  it("does not claim to have asked OSV when there was no package to ask about", async () => {
    asked.length = 0;
    const r = await runCheck(folder({ "src/a.js": "export const a = 1;\n" }), { deps });
    expect([asked.includes("api.osv.dev"), r.sources.osv]).toEqual([false, null]);
    expect(await printed(() => printReport(r))).not.toContain("asked now");
  });
  it("with --cwd every printed command names the folder, and the agent's steps out of it first", async () => {
    saveCredentials(SESSION, ACCOUNT);
    const dir = folder({ "package.json": PKG, "app.js": SQL() });
    const text = await printed(async () => void (await cyber({ cwd: dir }, deps)));
    expect(text).toContain(`npx genclass cyber --cwd ${dir} --review`);
    expect(text).toContain(`npx genclass cyber --cwd ${dir} --print`);
    const prompt = await printed(async () => void (await cyber({ cwd: dir, print: true }, deps)));
    expect(prompt).toContain(`(cd ~ && npx genclass cyber --cwd ${dir} --review --print)`);
    expect(prompt).not.toMatch(/npx genclass cyber(?! --cwd)/);
  });
  it("quotes a folder that needs it", () => {
    expect(command("--print", "/a b/it's")).toBe("npx genclass cyber --cwd '/a b/it'\\''s' --print");
    expect(command("--print")).toBe("npx genclass cyber --print");
  });
  it("a log in which no request could be read is no log without attacks", async () => {
    const dir = folder({ "x.log": "hello\nthere\n" });
    let code = 0;
    const text = await printed(async () => void (code = await cyber({ cwd: dir, logs: "x.log", json: true }, deps)));
    expect([code, (JSON.parse(text) as { ok: boolean }).ok]).toEqual([2, false]);
  });
});

describe("genclass cyber: the prompt", () => {
  it("never says that nothing is to be fixed in a sentence that asks to fix it", () => {
    const shield = { id: "s", title: "A shield", stops: "x", how: "y", state: "off", score: 50, put: { file: "a.json", text: "{}" } };
    const item = { type: "hole", id: "sql-visitor", title: "A hole", band: "Act now", score: 90, cwe: ["CWE-89"], places: [], why: "w", fix: "f" };
    const text = (items: unknown[], up: unknown[]) => fixPrompt({ items, shields: up, checked: NOW.toISOString(), stack: { framework: "Next.js", host: null }, at: null } as never)?.split("\n")[0];
    expect(text([], [shield])).toBe("GenClass's Cyber Safe read this project on 2026-12-29 (Next.js) and found nothing to fix now. What is left is a shield to put up in this project.");
    expect(text([item, item], [shield])).toBe("GenClass's Cyber Safe read this project on 2026-12-29 (Next.js) and found 2 things to fix. Fix them in this project's code, the first ones first.");
    expect(text([], [])).toBeUndefined();
  });
});

describe("genclass: the output", () => {
  it("a reader that stops early ends no command with a stack trace", () => {
    const main = join(import.meta.dirname, "..", "src", "main.mjs");
    const r = execFileSync("bash", ["-c", 'set -o pipefail; node "$0" help | true; echo "code $?"', main], { encoding: "utf8", env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    expect(r).toBe("code 0\n");
  });
});
