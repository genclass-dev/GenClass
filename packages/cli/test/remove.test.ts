// `genclass remove` (src/remove.mjs): after the runtime is out, what this command's other steps wrote goes too, and
// nothing a person made their own.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { skillText, SKILL_PATH, workflowFor, writeSkill } from "../src/actions.mjs";
import { migrate, SENTRY_END, SENTRY_START } from "../src/migrate.mjs";
import { planLeftovers, remove } from "../src/remove.mjs";
import { WORKFLOW_PATH } from "../src/state.mjs";
import { ACCOUNT, fakeServer, HOST, isolate, overview, printed, project, SESSION, tempDir, TOKEN, viteApp, whileAsked, write } from "./helpers.js";

isolate();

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
const flat = (text: string) => text.replace(/\u001b\[[0-9;]*m/g, "").replace(/\s+/g, " ");

const MCP = { command: "npx", args: ["-y", "@genclass/mcp@0.2.2"] };
const atRoot = (dir: string) => (args: string[]) => (args[0] === "rev-parse" && args[1] === "--show-toplevel" ? dir : null);
const ok = async () => 0;

describe("genclass remove: what this command set up (src/remove.mjs)", () => {
  it("a project with nothing of it has nothing to remove, and the runtime's own answer is the exit code", async () => {
    const dir = tempDir();
    viteApp(dir);
    expect(planLeftovers(dir, { runGit: atRoot(dir) })).toEqual({ changes: [], kept: [] });
    expect(await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runtime: ok, runGit: atRoot(dir) })).toBe(0))).toBe("");
    // the runtime's remove said no: nothing else is looked at
    write(dir, { ".mcp.json": JSON.stringify({ mcpServers: { genclass: MCP } }) });
    expect(await remove(["--cwd", dir, "--yes"], { runtime: async () => 1, runGit: atRoot(dir) })).toBe(1);
    expect(existsSync(join(dir, ".mcp.json"))).toBe(true);
  });

  it("takes out the agent entry, the skill and the workflow it wrote, and leaves the folders it emptied", async () => {
    const dir = tempDir();
    viteApp(dir);
    write(dir, { ".mcp.json": `${JSON.stringify({ mcpServers: { genclass: MCP } }, null, 2)}\n`, [WORKFLOW_PATH]: workflowFor("")!, ".github/workflows/ci.yml": "name: ci\n" });
    expect(writeSkill(dir)).toBe("written");
    write(dir, { ".genclass/agent/runs.json": "[]" }); // what the coding agent's tools keep in the project
    const plan = planLeftovers(dir, { runGit: atRoot(dir) });
    expect(plan.kept).toEqual([]);
    expect(plan.changes.map((ch) => `${ch.kind} ${ch.file}`)).toEqual(["delete .mcp.json", `delete ${SKILL_PATH}`, "delete .genclass/", `delete ${WORKFLOW_PATH}`]);
    // a dry run names them and writes nothing
    const dry = await printed(async () => expect(await remove(["--cwd", dir, "--dry-run"], { runtime: ok, runGit: atRoot(dir) })).toBe(0));
    expect(dry).toContain("Also set up by this command");
    expect(dry).toContain("Dry run: nothing was written.");
    expect(existsSync(join(dir, ".mcp.json"))).toBe(true);
    // without a terminal and without --yes: nothing is written, and the exit code says so
    expect(await printed(async () => expect(await remove(["--cwd", dir], { runtime: ok, runGit: atRoot(dir) })).toBe(1))).toContain("Re-run with --yes");
    expect(existsSync(join(dir, SKILL_PATH))).toBe(true);
    const said = await printed(async () => expect(await remove([`--cwd=${dir}`, "-y"], { runtime: ok, runGit: atRoot(dir) })).toBe(0));
    expect(said).toContain("Removed.");
    expect(said.replace(/\s+/g, " ")).toContain("Your app stays in your account");
    expect(existsSync(join(dir, ".mcp.json"))).toBe(false);
    expect(existsSync(join(dir, ".claude"))).toBe(false); // the folders the skill was alone in
    expect(existsSync(join(dir, ".genclass"))).toBe(false);
    expect(existsSync(join(dir, WORKFLOW_PATH))).toBe(false);
    expect(existsSync(join(dir, ".github/workflows/ci.yml"))).toBe(true); // the person's own workflow
    expect(planLeftovers(dir, { runGit: atRoot(dir) })).toEqual({ changes: [], kept: [] });
  });

  it("keeps what is not its own: other servers and keys, an edited skill, an edited workflow, a foreign entry", async () => {
    const dir = tempDir();
    viteApp(dir);
    write(dir, {
      ".mcp.json": JSON.stringify({ mcpServers: { genclass: MCP, other: { command: "node", args: ["x.js"] } }, note: "mine" }),
      ".cursor/mcp.json": JSON.stringify({ mcpServers: { genclass: { command: "my-own-tool" } } }),
      [SKILL_PATH]: skillText().replace(/<!-- genclass:init[^\n]*\n/, ""),
      [WORKFLOW_PATH]: `${workflowFor("")!}# my own step\n`,
      ".claude/settings.json": "{}",
    });
    const plan = planLeftovers(dir, { runGit: atRoot(dir) });
    expect(plan.changes.map((ch) => `${ch.kind} ${ch.file}`)).toEqual(["modify .mcp.json"]);
    expect(plan.kept.map((k) => k.file).sort()).toEqual([".cursor/mcp.json", SKILL_PATH, WORKFLOW_PATH].sort());
    const said = await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runtime: ok, runGit: atRoot(dir) })).toBe(0));
    expect(said).toContain("keep");
    expect(JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"))).toEqual({ mcpServers: { other: { command: "node", args: ["x.js"] } }, note: "mine" });
    expect(existsSync(join(dir, SKILL_PATH))).toBe(true);
    expect(existsSync(join(dir, WORKFLOW_PATH))).toBe(true);
    expect(existsSync(join(dir, ".cursor/mcp.json"))).toBe(true);
    // a file that is not JSON is not touched or reported
    write(dir, { ".mcp.json": "{ not json" });
    expect(planLeftovers(dir, { runGit: atRoot(dir) }).changes).toEqual([]);
  });

  it("what changed while the question waited stays, and only what was shown is done", async () => {
    const dir = tempDir();
    viteApp(dir);
    const servers = (o: object) => `${JSON.stringify({ mcpServers: o }, null, 2)}\n`;
    const other = { command: "node", args: ["x.js"] };
    write(dir, { ".mcp.json": servers({ genclass: MCP, other }), ".cursor/mcp.json": servers({ genclass: MCP }), [WORKFLOW_PATH]: workflowFor("")! });
    const added = { command: "node", args: ["added-while-it-waited.js"] };
    const change = () => write(dir, { ".mcp.json": servers({ genclass: MCP, other, added }), ".cursor/mcp.json": servers({ genclass: MCP, added }), [WORKFLOW_PATH]: `${workflowFor("")!}# my own step\n` });
    let code = -1;
    const said = await printed(() => whileAsked("Remove these too?", change, "y", async () => (code = await remove(["--cwd", dir], { runtime: ok, runGit: atRoot(dir) }))));
    expect(JSON.parse(readFileSync(join(dir, ".mcp.json"), "utf8"))).toEqual({ mcpServers: { other, added } });
    // both were shown as files to delete: they hold something of the person's now
    expect(JSON.parse(readFileSync(join(dir, ".cursor/mcp.json"), "utf8"))).toEqual({ mcpServers: { genclass: MCP, added } });
    expect(readFileSync(join(dir, WORKFLOW_PATH), "utf8")).toContain("# my own step");
    expect(flat(said)).toContain(".cursor/mcp.json changed while this waited, so it was left as it is. Run this again.");
    expect(flat(said)).toContain(`${WORKFLOW_PATH} changed while this waited`);
    expect(flat(said)).toContain("Removed. (.mcp.json)");
    expect(code).toBe(1);
  });

  it("an app below the repository's root: its workflow is the one written for that folder, at the root", async () => {
    const root = tempDir();
    const app = join(root, "apps", "web");
    viteApp(app);
    write(root, { [WORKFLOW_PATH]: workflowFor("apps/web")! });
    const plan = planLeftovers(app, { runGit: atRoot(root) });
    expect(plan.changes.map((ch) => `${ch.kind} ${ch.file}`)).toEqual([`delete ../../${WORKFLOW_PATH}`]);
    // the root's own workflow text is not this folder's: kept, and said
    write(root, { [WORKFLOW_PATH]: workflowFor("")! });
    expect(planLeftovers(app, { runGit: atRoot(root) })).toMatchObject({ changes: [], kept: [{ file: `../../${WORKFLOW_PATH}` }] });
  });
});

describe("genclass remove after genclass migrate sentry (src/remove.mjs, src/migrate.mjs planSentryRemoval)", () => {
  // an app with Sentry and no GenClass runtime: its DSN in three .env files, LF without a last line break, CRLF with
  // one and CRLF without one
  const SENTRY = "https://abc123def456@o1.ingest.sentry.io/42";
  const FILES = {
    "package.json": JSON.stringify({ name: "api", dependencies: { "@sentry/node": "^11.0.0" } }),
    "src/instrument.ts": 'import * as Sentry from "@sentry/node";\nSentry.init({ dsn: process.env.SENTRY_DSN });\n',
    ".env": `PORT=3000\nSENTRY_DSN=${SENTRY}`,
    ".env.local": `SENTRY_DSN=${SENTRY}\r\nLOG=1`,
    ".env.production": `SENTRY_DSN="${SENTRY}"\r\nDEBUG=0\r\n`,
  };
  const ENVS = [".env", ".env.local", ".env.production"] as const;

  it("migrate writes its block, remove gives every .env file back byte for byte (the runtime's own remove included)", async () => {
    saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
    const s = fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project()] }) } });
    const dir = tempDir();
    write(dir, FILES);
    const deps = { runGit: () => null, fetchFn: s.fetchFn, home: tempDir(), readPrefs: () => ({}), savePrefs: () => true };
    // at a terminal, step 1 said to be done: the block goes into each file
    const said = await typing(["1"], () => printed(async () => expect(await migrate({ cwd: dir, app: "shop" }, deps)).toBe(0)));
    expect(flat(said)).toContain("now points at GenClass");
    const dsn = `https://${TOKEN}@genclass.dev/1`;
    for (const f of ENVS) {
      const text = readFileSync(join(dir, f), "utf8");
      expect(text, f).toContain(`${SENTRY_START} (npx genclass remove takes this block out)`);
      expect(text, f).toContain(`SENTRY_DSN=${dsn}`);
      expect(text, f).toContain(SENTRY_END);
    }
    // remove lists them with the rest of what this command set up
    const plan = planLeftovers(dir, { runGit: atRoot(dir) });
    expect(plan.kept).toEqual([]);
    expect(plan.changes.map((ch) => `${ch.kind} ${ch.file}`)).toEqual(ENVS.map((f) => `modify ${f}`));
    const dry = await printed(async () => expect(await remove(["--cwd", dir, "--dry-run"], { runGit: atRoot(dir) })).toBe(0));
    expect(flat(dry)).toContain(".env the Sentry DSN lines genclass migrate sentry wrote; the rest of the file stays");
    expect(readFileSync(join(dir, ".env"), "utf8")).toContain(SENTRY_START);
    // the real runtime remove first (nothing of it here), then the blocks
    const out = await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runGit: atRoot(dir) })).toBe(0));
    expect(flat(out)).toContain("Removed.");
    expect(flat(out)).toContain("Where your host or CI sets it, set it back to Sentry's there too.");
    for (const f of ENVS) expect(readFileSync(join(dir, f), "utf8"), f).toBe(FILES[f]);
    expect(planLeftovers(dir, { runGit: atRoot(dir) })).toEqual({ changes: [], kept: [] });
  });

  it("a secret rotated while remove's question waited stays; only the block goes", async () => {
    const dir = tempDir();
    const block = `${SENTRY_START} (npx genclass remove takes this block out)\nSENTRY_DSN=https://${TOKEN}@genclass.dev/1\n${SENTRY_END}\n`;
    // a byte that is not UTF-8 beside it goes back as it was
    const bytes = (key: string) => Buffer.from(`NAME=caf\xe9\nSENTRY_DSN=${SENTRY}\nSTRIPE_KEY=${key}\n`, "latin1");
    write(dir, { "package.json": FILES["package.json"] });
    const put = (key: string) => writeFileSync(join(dir, ".env"), Buffer.concat([bytes(key), Buffer.from(block)]));
    put("old");
    await printed(() => whileAsked("Remove these too?", () => put("rotated"), "y", async () => expect(await remove(["--cwd", dir], { runtime: ok, runGit: atRoot(dir) })).toBe(0)));
    expect(readFileSync(join(dir, ".env"))).toEqual(bytes("rotated"));
  });

  it("a block someone edited stays, and is named; the files beside it still go back", async () => {
    const dir = tempDir();
    const block = (eol: string, value: string) => `${SENTRY_START} (npx genclass remove takes this block out)${eol}SENTRY_DSN=${value}${eol}${SENTRY_END}`;
    write(dir, {
      ...FILES,
      ".env": `${FILES[".env"]}\n${block("\n", "https://mine@o1.ingest.sentry.io/42")}`,
      ".env.local": `${FILES[".env.local"]}\r\n${block("\r\n", `https://${TOKEN}@genclass.dev/1`)}`,
    });
    const plan = planLeftovers(dir, { runGit: atRoot(dir) });
    expect(plan.changes.map((ch) => `${ch.kind} ${ch.file}`)).toEqual(["modify .env.local"]);
    expect(plan.kept).toEqual([{ file: ".env", why: "its genclass block was edited; take it out by hand" }]);
    const said = await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runtime: ok, runGit: atRoot(dir) })).toBe(0));
    expect(flat(said)).toContain("keep .env its genclass block was edited; take it out by hand");
    expect(readFileSync(join(dir, ".env.local"), "utf8")).toBe(FILES[".env.local"]);
    expect(readFileSync(join(dir, ".env"), "utf8")).toContain("https://mine@o1.ingest.sentry.io/42");
  });

  it("run where migrate ran, in a folder with no package.json under the app's (a Python service in a monorepo), it takes that folder's block out too", async () => {
    saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
    const s = fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project()] }) } });
    // the repository's root is a JavaScript app (package.json, .git); the service below it has neither
    const root = tempDir();
    write(root, { "package.json": JSON.stringify({ name: "mono", private: true }), ".git/HEAD": "ref: refs/heads/main\n" });
    const svc = join(root, "services", "api");
    const env = `PORT=8000\nSENTRY_DSN=${SENTRY}\n`;
    write(svc, { "requirements.txt": "sentry-sdk==2.0.0\n", "main.py": "import os, sentry_sdk\nsentry_sdk.init(dsn=os.environ['SENTRY_DSN'])\n", ".env": env });
    // `cd services/api`, then migrate (step 1 said to be done), then remove, as a person types them
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(svc);
    const deps = { runGit: () => null, fetchFn: s.fetchFn, home: tempDir(), readPrefs: () => ({}), savePrefs: () => true };
    await typing(["1"], () => printed(async () => expect(await migrate({ app: "shop" }, deps)).toBe(0)));
    expect(readFileSync(join(svc, ".env"), "utf8")).toContain(SENTRY_START);
    // the app's folder is the root (the runtime's projectDir walks up to the package.json): its own .env files hold nothing
    expect(planLeftovers(root, { runGit: atRoot(root) })).toEqual({ changes: [], kept: [] });
    expect(planLeftovers(root, { runGit: atRoot(root), here: svc }).changes.map((ch) => ch.file)).toEqual(["services/api/.env"]);
    const said = await printed(async () => expect(await remove(["--yes"], { runGit: atRoot(root) })).toBe(0));
    cwd.mockRestore();
    expect(flat(said)).toContain("services/api/.env the Sentry DSN lines genclass migrate sentry wrote");
    expect(readFileSync(join(svc, ".env"), "utf8")).toBe(env);
    // a folder outside the app's is never looked at, and the app's own is looked at once
    write(root, { ".env": `SENTRY_DSN=${SENTRY}\n${SENTRY_START} (npx genclass remove takes this block out)\nSENTRY_DSN=https://${TOKEN}@genclass.dev/1\n${SENTRY_END}\n` });
    expect(planLeftovers(svc, { runGit: () => null, here: root })).toEqual({ changes: [], kept: [] });
    expect(planLeftovers(root, { runGit: () => null, here: root }).changes.map((ch) => ch.file)).toEqual([".env"]);
  });
});
