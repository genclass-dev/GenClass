// What the guided setup writes and how it looks (src/actions.mjs, src/tui.mjs, src/git.mjs, src/cli.mjs): the
// workflow file, the agent configuration, cleaned text, git remotes and the command line.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { WORKFLOW_FILE as COLLECTOR_WORKFLOW } from "../../../telemetry-worker/src/github/workflow-file.js";
import { plainText } from "../../../telemetry-worker/src/names.mjs";
import { addWorkflow, connectAgent, connectGithubApp, mcpServer, openBrowser, planAgentConfig, runtimeArgs, SKILL_PATH, skillText, workflowFor, writeSkill } from "../src/actions.mjs";
import { BUILD, SKILL_FILE, WORKFLOW_FILE } from "../src/assets.mjs";
import { parseArgs, run, usage, USAGE } from "../src/cli.mjs";
import { githubName, gitInfo } from "../src/git.mjs";
import { readState, WORKFLOW_PATH } from "../src/state.mjs";
import { ago, checklist, clean, summary, visible, wrap } from "../src/tui.mjs";
import { saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { ACCOUNT, fakeServer, HOST, isolate, printed, SESSION, tempDir, viteApp, write } from "./helpers.js";

isolate();

const repo = (rel: string) => fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
const ESC = String.fromCharCode(27);

describe("genclass: the one workflow file (src/assets.mjs, src/actions.mjs workflowFor)", () => {
  it("is the docs file, character for character, and the same text the GitHub App links to", () => {
    expect(WORKFLOW_FILE).toBe(readFileSync(repo("docs/github-app/workflows/genclass.yml"), "utf8"));
    expect(WORKFLOW_FILE).toBe(COLLECTOR_WORKFLOW);
    expect(WORKFLOW_PATH).toBe(".github/workflows/genclass.yml");
    expect(workflowFor("")).toBe(WORKFLOW_FILE);
  });

  it("for an app below the repository's root, the job runs in its folder and uploads from it; a folder name it cannot use gives no file", () => {
    const sub = workflowFor("apps/web")!;
    expect(sub).toContain("    timeout-minutes: 45\n    defaults:\n      run:\n        working-directory: apps/web\n    steps:\n");
    expect(sub).toContain("          path: apps/web/test-results/genclass\n");
    expect(sub.split("\n").length).toBe(WORKFLOW_FILE.split("\n").length + 3);
    // nothing else changed
    expect(sub.replace("    defaults:\n      run:\n        working-directory: apps/web\n", "").replace("apps/web/test-results", "test-results")).toBe(WORKFLOW_FILE);
    for (const bad of ["../x", "a/../b", "a b", "a\nb: c", "a/./b", "a//b", "$(rm -rf)", "x".repeat(201)]) expect(workflowFor(bad), bad).toBeNull();
  });

  it("is written at the repository's root with --yes, never over a file that is there, and nothing is committed", async () => {
    const dir = tempDir();
    viteApp(dir);
    const state = { cwd: dir, git: { root: dir, github: null }, workflows: [] } as never;
    const out = await printed(async () => expect(await addWorkflow(state, { yes: true })).toBe("done"));
    expect(readFileSync(join(dir, WORKFLOW_PATH), "utf8")).toBe(WORKFLOW_FILE);
    expect(out).toContain("new file");
    // one command a line, each short enough for a narrow terminal
    expect(out).toContain(`git add ${WORKFLOW_PATH}\n`);
    expect(out).toContain('git commit -m "Add GenClass to pull requests"\n');
    expect(out).toContain("git push");
    expect(existsSync(join(dir, ".git"))).toBe(false);
    // a second time the file is there: it is left alone
    write(dir, { [WORKFLOW_PATH]: "mine\n" });
    const again = await printed(async () => expect(await addWorkflow(state, { yes: true })).toBe("skipped"));
    expect(again).toContain("already there");
    expect(readFileSync(join(dir, WORKFLOW_PATH), "utf8")).toBe("mine\n");
    // without a terminal and without --yes nothing is written
    const other = tempDir();
    viteApp(other);
    const st = { cwd: other, git: { root: other, github: null }, workflows: [] } as never;
    await printed(async () => expect(await addWorkflow(st, {})).toBe("skipped"));
    expect(existsSync(join(other, WORKFLOW_PATH))).toBe(false);
    // on a terminal the step's Enter is the yes: the walk passes it on, and the file is written without a second question
    await printed(async () => expect(await addWorkflow(st, { confirmed: true })).toBe("done"));
    expect(readFileSync(join(other, WORKFLOW_PATH), "utf8")).toBe(WORKFLOW_FILE);
  });

  it("the GitHub App: without a terminal nothing is opened or waited for, and the two links are printed", async () => {
    const dir = tempDir();
    viteApp(dir);
    const state = { cwd: dir, git: { root: dir, github: "acme/shop" } } as never;
    // signed out, or no GitHub repository: nothing to do
    expect(await connectGithubApp(state, {})).toBe("skipped");
    saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
    expect(await connectGithubApp({ cwd: dir, git: { root: dir, github: null } } as never, {})).toBe("skipped");
    const answer = (over: Record<string, unknown>) => ({ "GET /api/cli/github": { json: { repo: "acme/shop", known: true, installed: false, evidence: false, prs: 0, last: null, private: false, needs_plan: false, paused: false, connect_url: `${HOST}/github/connect`, install_url: `${HOST}/github/install`, ...over } } });
    const ask = async (routes: Parameters<typeof fakeServer>[0], o = {}) => {
      const server = fakeServer(routes);
      vi.stubGlobal("fetch", server.fetchFn);
      try {
        let result = "";
        const said = await printed(async () => (result = await connectGithubApp(state, o)));
        return { result, said, calls: server.calls };
      } finally {
        vi.unstubAllGlobals();
      }
    };
    const not = await ask(answer({}));
    expect(not.result).toBe("skipped");
    expect(not.said).toContain(`${HOST}/github/install`);
    expect(not.said).toContain("Continue with GitHub");
    expect(not.calls.map((c) => `${c.path}${c.query}`)).toEqual(["/api/cli/github?repo=acme%2Fshop"]);
    // already on the repository: done, with one request
    const on = await ask(answer({ installed: true }), { yes: true });
    expect([on.result, on.calls.length]).toEqual(["done", 1]);
    expect(on.said).toContain("The GenClass GitHub App is on acme/shop.");
    // a genclass.dev without the route says where to look in the browser
    const older = await ask({});
    expect(older.result).toBe("skipped");
    expect(older.said).toContain(`${HOST}/account/github`);
    // a genclass.dev with no GitHub App: nothing is asked of it and nothing is waited for
    const none = fakeServer({});
    vi.stubGlobal("fetch", none.fetchFn);
    try {
      const said = await printed(async () => expect(await connectGithubApp({ cwd: dir, git: { root: dir, github: "acme/shop" }, account: { github: { app: false } } } as never, {})).toBe("skipped"));
      expect(said).toContain("has no GitHub App");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("genclass: nothing is drawn on a page (src/actions.mjs runtimeArgs)", () => {
  it("the runtime is added without the developer overlay, and what init then writes has no overlay line", async () => {
    const dir = tempDir();
    viteApp(dir);
    const fresh = { cwd: dir, signedIn: true, steps: [{ id: "runtime", run: "npx genclass init" }] } as never;
    expect(runtimeArgs(fresh, { yes: true })).toEqual({ cmd: "init", args: ["--cwd", dir, "--yes", "--in-account", "--no-devtools", "--analytics", "--brief"] });
    expect(runtimeArgs({ cwd: dir, signedIn: false, steps: [{ id: "runtime", run: "npx genclass init" }] } as never, {})).toEqual({ cmd: "init", args: ["--cwd", dir, "--no-devtools", "--analytics", "--brief"] });
    // setup --no-analytics: the app is added without visitor analytics
    expect(runtimeArgs(fresh, { yes: true, noAnalytics: true })).toEqual({ cmd: "init", args: ["--cwd", dir, "--yes", "--in-account", "--no-devtools", "--brief"] });
    // setup --no-watch: without Live Watch, which init turns on by itself; connect takes the flag too
    expect(runtimeArgs(fresh, { noWatch: true })).toEqual({ cmd: "init", args: ["--cwd", dir, "--no-watch", "--in-account", "--no-devtools", "--analytics", "--brief"] });
    expect(runtimeArgs({ cwd: dir, signedIn: true, steps: [{ id: "runtime", run: "npx genclass connect" }] } as never, { noWatch: true })).toEqual({ cmd: "connect", args: ["--cwd", dir, "--no-watch"] });
    // an app that already has the runtime is only put in the account: nothing in its code is touched
    // connect takes only its own options: it asks which app of the signed-in account this is
    expect(runtimeArgs({ cwd: dir, signedIn: true, steps: [{ id: "runtime", run: "npx genclass connect" }] } as never, {})).toEqual({ cmd: "connect", args: ["--cwd", dir] });
    expect(runtimeArgs({ cwd: dir, signedIn: true, steps: [{ id: "runtime", run: "npx genclass connect" }] } as never, { yes: true })).toEqual({ cmd: "connect", args: ["--cwd", dir, "--yes"] });
    // init with those arguments: one import, and no line that mounts anything
    const { run: runInit } = await import("../../runtime/bin/lib/init.mjs");
    const said = await printed(async () => expect(await runInit("init", ["--cwd", dir, "--yes", "--no-install", "--no-network", "--no-devtools", "--brief"])).toBe(0));
    // --brief: the same facts in a few lines, and the telemetry disclosure with its switch and its link is still there
    expect(said).toContain("Vite + React");
    expect(said).toMatch(/Adds @genclass\/runtime \S+ in observe mode: it reports and never changes anything\./);
    expect(said).toContain("Anonymous diagnostics are on");
    expect(said).toContain("init --no-telemetry");
    // the address on a line of its own, so it is never broken by the line before it
    expect(said).toMatch(/What is sent:\s*\n\s*https:\/\/\S+TELEMETRY\.md/);
    expect(said).not.toMatch(/✔ Version|✔ Packages|✔ Entry|GenClass • init/);
    const entry = readFileSync(join(dir, "src/main.jsx"), "utf8");
    expect(entry).toContain('import "@genclass/runtime/auto"');
    expect(entry).not.toMatch(/devtools|mountDevtools/);
    expect(readFileSync(join(dir, "index.html"), "utf8")).not.toMatch(/devtools|genclass/i);
  });
});

describe("genclass: the coding agent's configuration (src/actions.mjs planAgentConfig)", () => {
  it("adds GenClass's MCP server at the version this CLI was built with, and keeps what is there", async () => {
    expect(mcpServer()).toEqual({ command: "npx", args: ["-y", `@genclass/mcp@${JSON.parse(readFileSync(repo("packages/mcp/package.json"), "utf8")).version}`] });
    const dir = tempDir();
    viteApp(dir);
    const fresh = planAgentConfig(dir);
    expect(fresh.file).toBe(".mcp.json");
    expect(fresh.change).toMatchObject({ kind: "create", before: "" });
    expect(JSON.parse(fresh.change!.after)).toEqual({ mcpServers: { genclass: mcpServer() } });
    // an existing file keeps its servers and its other keys
    write(dir, { ".mcp.json": JSON.stringify({ mcpServers: { other: { command: "x" }, genclass: { command: "old" } }, extra: 1 }) });
    const merged = planAgentConfig(dir);
    expect(merged.change!.kind).toBe("modify");
    expect(JSON.parse(merged.change!.after)).toEqual({ mcpServers: { other: { command: "x" }, genclass: mcpServer() }, extra: 1 });
    // a project that uses Cursor and has no .mcp.json gets Cursor's file
    const cur = tempDir();
    write(cur, { ".cursor/rules.md": "x" });
    expect(planAgentConfig(cur).file).toBe(".cursor/mcp.json");
    // a file that is not a JSON object is left alone, and the person is told what to add
    for (const text of ["{ not json", "[1, 2]", '"text"']) {
      const d = tempDir();
      write(d, { ".mcp.json": text });
      expect(planAgentConfig(d)).toMatchObject({ change: null });
      const said = await printed(async () => expect(await connectAgent({ cwd: d } as never, { yes: true })).toBe("skipped"));
      expect(said).toContain('"genclass": {"command":"npx"');
      expect(readFileSync(join(d, ".mcp.json"), "utf8")).toBe(text);
    }
    // --yes writes it, and the skill next to it
    const w = tempDir();
    const wrote = await printed(async () => expect(await connectAgent({ cwd: w } as never, { yes: true })).toBe("done"));
    expect(JSON.parse(readFileSync(join(w, ".mcp.json"), "utf8"))).toEqual({ mcpServers: { genclass: mcpServer() } });
    expect(wrote).toContain(SKILL_PATH);
    // a folder with no app: nothing to connect yet, and what is left is said once
    expect(wrote.replace(/\s+/g, " ")).toContain("Left to do: reload your coding agent's MCP servers (Claude Code: /mcp) or start a new session in this folder.");
  });

  it("an app with GenClass gets the dev-only agent link in its entry, shown first; the step then only says what is left (owner, 2026-11-25)", async () => {
    const dir = tempDir();
    viteApp(dir, { dependencies: { react: "^19.0.0", "react-dom": "^19.0.0", "@genclass/runtime": "0.3.0-beta.7" } });
    write(dir, { "src/main.jsx": 'import "@genclass/runtime/auto";\nimport { createRoot } from "react-dom/client";\n' });
    const said = (await printed(async () => expect(await connectAgent({ cwd: dir } as never, { yes: true })).toBe("done"))).replace(/\s+/g, " ");
    expect(said).toContain("+ import { connectAgent } from \"@genclass/runtime/agent\"; // genclass:init");
    expect(readFileSync(join(dir, "src/main.jsx"), "utf8")).toContain("if (import.meta.env.DEV && GenClass.runtime) connectAgent(GenClass.runtime); // genclass:init\nimport { createRoot }");
    expect(said).toContain("Left to do: reload your coding agent's MCP servers (Claude Code: /mcp) or start a new session in this folder, and open your app's dev server.");
    expect(said).not.toContain("Restart your coding agent");
    // the configuration is there, the link is not: the step only adds the link, and once it is there the state is done
    write(dir, { "src/main.jsx": 'import "@genclass/runtime/auto";\n' });
    const before = readFileSync(join(dir, ".mcp.json"), "utf8");
    const state = await readState({ cwd: dir }, { runGit: () => null });
    expect(state.steps.find((x) => x.id === "agent")).toMatchObject({ state: "todo", doing: "Connect your running app to the agent", detail: ".mcp.json · your app is not connected yet" });
    await printed(async () => expect(await connectAgent({ cwd: dir } as never, { yes: true })).toBe("done"));
    expect(readFileSync(join(dir, ".mcp.json"), "utf8")).toBe(before);
    expect((await readState({ cwd: dir }, { runGit: () => null })).steps.find((x) => x.id === "agent")).toMatchObject({ state: "done" });
  });

  it("the skill is the MCP package's own, with the marker both commands go by; a file the person made their own is kept", () => {
    expect(SKILL_FILE).toBe(readFileSync(repo("packages/mcp/plugin/skills/genclass/SKILL.md"), "utf8"));
    expect(SKILL_PATH).toBe(".claude/skills/genclass/SKILL.md");
    const text = skillText();
    // the front matter stays first, the marker line right after it, the rest unchanged
    expect(text.startsWith("---\n")).toBe(true);
    const lines = text.split("\n");
    const mark = lines.findIndex((l) => l.includes("genclass:init"));
    expect(lines[mark - 1]).toBe("---");
    expect(lines[mark]).toContain("written by `npx genclass`");
    expect(text.replace(`${lines[mark]}\n`, "")).toBe(SKILL_FILE);
    const dir = tempDir();
    expect(writeSkill(dir)).toBe("written");
    expect(readFileSync(join(dir, SKILL_PATH), "utf8")).toBe(text);
    // a rerun replaces a file that still has the marker, and leaves one without it
    expect(writeSkill(dir)).toBe("written");
    write(dir, { [SKILL_PATH]: "my own skill\n" });
    expect(writeSkill(dir)).toBe("kept");
    expect(readFileSync(join(dir, SKILL_PATH), "utf8")).toBe("my own skill\n");
  });
});

describe("genclass: text and git helpers (src/tui.mjs, src/git.mjs)", () => {
  it("clean() takes escape sequences and control characters out of text that came from elsewhere", () => {
    expect(clean(`ok${ESC}[31m red${ESC}[0m ${ESC}]0;title\u0007 a\r\nb\tc ${String.fromCharCode(0x9b)}2J`)).toBe("ok red 0;title a b c");
    expect(clean(`line${String.fromCharCode(0x2028)}two${String.fromCharCode(0)}`)).toBe("line two");
    expect(clean("x".repeat(500), 20)).toBe(`${"x".repeat(19)}…`);
    expect(clean(null)).toBe("");
    expect(clean(42)).toBe("42");
    expect(visible(`${ESC}[1mbold${ESC}[22m`)).toBe(4);
  });

  it("clean() takes out what nobody sees (bidi, zero-width, tag characters), as the collector's plainText does", () => {
    const tags = [..."run this"].map((ch) => String.fromCodePoint(0xe0000 + ch.charCodeAt(0))).join("");
    expect(clean(`pay\u202elatot\u2066 \u200b\u00ad\ufeffnow${tags}\ue000`)).toBe("paylatot now");
    expect(clean("half \ud83d a pair")).toBe("half a pair");
    // the joiners of an emoji and of a script that needs them stay; a run of them can spell text
    expect(clean("👩\u200d💻 ❤\ufe0f می\u200cخواهم")).toBe("👩\u200d💻 ❤\ufe0f می\u200cخواهم");
    expect(clean(`a${"\u200c\u200d".repeat(8)}b`)).toBe("ab");
    // one definition in two places (src/tui.mjs HIDDEN, names.mjs plainText): every BMP character and the tag block
    const differs: string[] = [];
    for (let cp = 0; cp <= 0xe0fff; cp = cp === 0xffff ? 0xe0000 : cp + 1) {
      const s = `a${String.fromCodePoint(cp)}b`;
      if (clean(s) !== plainText(s).replace(/\s+/g, " ")) differs.push(cp.toString(16));
    }
    // the one-byte CSI and the letter after it are an escape sequence to clean(), a control character to plainText
    expect(differs).toEqual(["9b"]);
  });

  it("the short view is at most one line per kind of thing; the full list has one line per part", async () => {
    const steps = [
      { title: "Account", doing: "Sign in", state: "done", detail: "ada@example.com" },
      { title: "Runtime", doing: "Add GenClass to this app", state: "done", detail: "added" },
      { title: "Dashboard", doing: "See your first page", state: "waiting", detail: "deploy, then open your site once" },
      { title: "Test workflow", doing: "Add the test workflow", state: "next", detail: "Playwright found" },
      { title: "GitHub App", doing: "Connect the GitHub App", state: "todo", detail: "after the test workflow" },
      { title: "Coding agent", doing: "Connect your coding agent", state: "todo", detail: "" },
      { title: "Suggestions", doing: "See what your app is missing", state: "optional", detail: "" },
    ];
    const short = (await printed(() => summary(steps))).trimEnd().split("\n");
    expect(short.map((l) => l.replace(/\s+/g, " ").trim().split(" ").slice(1).join(" "))).toEqual(["Done Account • Runtime", "Next Add the test workflow", "Waiting Dashboard: deploy, then open your site once", "Later GitHub App • Coding agent"]);
    const full = (await printed(() => checklist(steps))).trimEnd().split("\n");
    expect(full).toHaveLength(7);
    expect(full[3]).toContain("Test workflow");
    // nothing done, nothing waiting: two lines
    expect((await printed(() => summary([{ title: "Account", doing: "Sign in", state: "next" }, { title: "Runtime", state: "todo" }]))).trimEnd().split("\n")).toHaveLength(2);
  });

  it("wrap() and ago() are plain", () => {
    expect(wrap("one two three four five", 9)).toEqual(["one two", "three", "four five"]);
    expect(wrap("a\nb", 20)).toEqual(["a", "b"]);
    const now = Date.parse("2026-11-12T12:00:00Z");
    expect([ago("2026-11-12T11:59:30Z", now), ago("2026-11-12T11:50:00Z", now), ago("2026-11-12T09:00:00Z", now), ago("2026-11-11T12:00:00Z", now), ago("2026-09-01T00:00:00Z", now), ago("nope", now)]).toEqual(["just now", "10 minutes ago", "3 hours ago", "1 day ago", "2 months ago", ""]);
  });

  it("a GitHub remote gives owner/name in every form git writes it; anything else gives none", () => {
    for (const r of ["https://github.com/acme/shop.git", "https://github.com/acme/shop", "https://user@github.com/acme/shop.git", "git@github.com:acme/shop.git", "ssh://git@github.com/acme/shop", "git://github.com/acme/shop.git", "https://GitHub.com/acme/shop/"]) expect(githubName(r), r).toBe("acme/shop");
    expect(githubName("git@github.com:Acme-Inc/web.app.git")).toBe("Acme-Inc/web.app");
    for (const r of ["", null, "https://gitlab.com/acme/shop.git", "https://github.com/acme", "https://github.com/acme/shop/extra", "git@github.com:acme/..", "https://evil.example/github.com/acme/shop", "https://github.com.evil.example/acme/shop"]) expect(githubName(r as never), String(r)).toBeNull();
    const dir = tempDir();
    expect(gitInfo(dir, () => null)).toEqual({ repo: false, root: null, remote: null, github: null, branch: null });
    expect(gitInfo(dir, (a) => (a[1] === "--show-toplevel" ? dir : a[0] === "remote" ? "git@github.com:acme/shop.git" : "HEAD"))).toEqual({ repo: true, root: dir, remote: "git@github.com:acme/shop.git", github: "acme/shop", branch: null });
  });
});

describe("genclass: the command line (src/cli.mjs, src/main.mjs)", () => {
  it("parses its own flags and leaves the rest for the command", () => {
    expect(parseArgs(["--yes", "--cwd", "/x", "--json", "https://a.example", "--other"])).toEqual({ o: { yes: true, cwd: "/x", json: true }, rest: ["https://a.example", "--other"] });
    expect(parseArgs(["--cwd=/y", "-y", "--no-browser", "--no-model", "--all"])).toEqual({ o: { cwd: "/y", yes: true, noBrowser: true, noModel: true, all: true }, rest: [] });
    expect(parseArgs(["--cwd"]).error).toBe("--cwd needs a value");
  });

  it("one command's help is that command's part, and a wrong option prints no more than it", async () => {
    const all = await printed(async () => expect(await run(["help"])).toBe(0));
    const one = await printed(async () => expect(await run(["brief", "--help"])).toBe(0));
    expect(one).toContain("the file and");
    expect(one).not.toContain("heatmap");
    expect(await printed(async () => expect(await run(["help", "brief"])).toBe(0))).toBe(one);
    expect(await printed(async () => expect(await run(["help", "nonsense"])).toBe(0))).toBe(all);
    const err = vi.spyOn(process.stderr, "write").mockImplementation((() => true) as never);
    expect(await run(["events", "--bogus"])).toBe(2);
    expect(err.mock.calls.join("").length).toBeLessThan(500);
    err.mockRestore();
  });

  it("help, the version and an unknown command", async () => {
    expect(await printed(async () => expect(await run(["--help"])).toBe(0))).toContain(USAGE);
    expect(await printed(async () => expect(await run(["version"])).toBe(0))).toBe(`genclass ${BUILD.version}\ninstalls @genclass/runtime ${BUILD.runtimeVersion}, @genclass/mcp ${BUILD.mcpVersion}\n`);
    expect(await run(["frobnicate"])).toBe(2);
    // the form that runs without installing, everywhere a command is named
    expect(USAGE).toContain("npx genclass dashboard");
    expect(USAGE).not.toMatch(/^ {2}genclass /m);
    expect(await run(["status", "--frob"])).toBe(2);
    expect(USAGE).not.toMatch(/[—–]/);
    // within the window it is read in (the 0.3.7 walk: lines of 118 at 58 columns): side by side when wide, stacked
    // when narrow, never wider than the terminal less 2
    for (const [cols, max] of [[60, 58], [80, 78], [96, 94]] as const) {
      const lines = usage(cols).split("\n");
      expect(lines.filter((l) => l.length > max), String(cols)).toEqual([]);
      expect(lines.join("\n")).toContain("npx genclass dashboard");
    }
    // no price, seat or plan count is written in the command: the price is genclass.dev's (plans.json changes it)
    expect(usage(60).replace(/\s+/g, " ")).toContain("https://genclass.dev/pricing");
    // plans.json version 10: every command works with a free account, and the help says so, never a paid plan's name
    expect(usage(60).replace(/\s+/g, " ")).toContain("Every command works with a free genclass.dev account; scan <url> and fix <url> need none. Plans differ in apps, history, model runs and team");
    expect(usage(80).replace(/\s+/g, " ")).toContain("the three worst in full (signed in: all of them)");
    expect(USAGE).not.toMatch(/Solo Dev|free trial|comes with Pro/);
    expect(USAGE).not.toMatch(/\$\d|developer \/ month|per developer/);
    // the browser opens only for someone at a terminal (none here: a coding agent, CI, a pipe), never with --no-browser
    expect(openBrowser("https://genclass.dev/account", {})).toBe(false);
    expect(openBrowser("https://genclass.dev/account", { noBrowser: true })).toBe(false);
  });

  it("the real entry names itself to the runtime CLI's modules: its commands say genclass, not the runtime package", () => {
    const dir = tempDir();
    viteApp(dir);
    // a machine with genclass installed would print the short name: the PATH here has none
    const PATH = String(process.env.PATH ?? "").split(delimiter).filter((d) => d && !existsSync(join(d, "genclass"))).join(delimiter);
    const env = { ...process.env, PATH, NO_COLOR: "1", GENCLASS_HOST: "" };
    const main = fileURLToPath(new URL("../src/main.mjs", import.meta.url));
    const status = execFileSync(process.execPath, [main, "status", "--cwd", dir], { env, encoding: "utf8" });
    expect(status).toContain("GenClass");
    expect(status).toContain("shop");
    expect(status).toContain("Next  Sign in");
    // signed out the plan is no step to do (plans.json version 10: the account is free, every command works on it)
    expect(status).toContain("Later    Runtime • Dashboard • Coding agent • Suggestions");
    expect(status).not.toContain("Solo Dev");
    expect(status).toContain("Every part: npx genclass status --all");
    // the full list on request: every part of GenClass by name
    const all = execFileSync(process.execPath, [main, "status", "--all", "--cwd", dir], { env, encoding: "utf8" });
    for (const part of ["Account", "Runtime", "Dashboard", "Test workflow", "GitHub App", "Coding agent", "Suggestions"]) expect(all, part).toContain(part);
    expect(all).not.toContain("Every part:");
    expect(status).toContain("Run npx genclass login");
    // a command handed to the runtime CLI's own code prints this command's name
    // (signed out, whoami says how to sign in and exits 1)
    const ran = spawnSync(process.execPath, [main, "whoami"], { env, encoding: "utf8" });
    const who = `${ran.stdout}${ran.stderr}`;
    expect(ran.status).toBe(1);
    expect(who).toContain("npx genclass login");
    expect(who).not.toContain("@genclass/runtime");
    const json = JSON.parse(execFileSync(process.execPath, [main, "status", "--json", "--cwd", dir], { env, encoding: "utf8" }));
    expect(json.next).toMatchObject({ id: "account", run: "npx genclass login" });
    // without a terminal, `genclass` alone changes nothing and prints the checklist
    const bare = execFileSync(process.execPath, [main, "--cwd", dir], { env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    expect(bare).toContain("Next  Sign in");
    // the art is for a terminal only: nothing piped holds it
    expect(bare).not.toContain("█");
    expect(existsSync(join(dir, ".mcp.json"))).toBe(false);
  });
});

describe("genclass: the setup turns visitor analytics on, says so first, and one command turns them off (src/actions.mjs runtimeArgs, switchAnalytics)", () => {
  const TOKEN = "gc_Mine0123456789abcdefgh";
  it("init with the step's arguments writes analytics: true next to the token and says what is counted, the consent advice and the switch", async () => {
    const dir = tempDir();
    viteApp(dir);
    const { args } = runtimeArgs({ cwd: dir, signedIn: false, steps: [{ id: "runtime", run: "npx genclass init --analytics" }] } as never, { yes: true });
    const { run: runInit, inspectProject } = await import("../../runtime/bin/lib/init.mjs");
    const said = await printed(async () => expect(await runInit("init", [...args, "--no-install", "--no-network", "--token", TOKEN])).toBe(0));
    const flat = said.replace(/\s+/g, " ");
    expect(flat).toContain("Visitor analytics are on: page views, time on a page, scroll depth, clicks per element (never its text)");
    expect(flat).toContain("No cookies; one localStorage entry holds the visit. Never from localhost.");
    expect(flat).toMatch(/consent to analytics \(the EU, EEA and UK\), turn them off and call runtime\.analytics\.start\(\)/);
    // the switch, as this command names it (run by the runtime CLI itself it is init's own flag)
    expect(said).toMatch(/Off: \S.* (?:analytics off|init --no-analytics)/);
    expect(readFileSync(join(dir, "src/genclass.config.js"), "utf8")).toContain(`globalThis.GENCLASS_CONFIG = { token: "${TOKEN}", analytics: true, watch: true };`);
    expect(inspectProject({ cwd: dir }).analytics).toBe(true);
    // without the flag (setup --no-analytics) nothing of it is said or written
    const plain = tempDir();
    viteApp(plain);
    const quiet = await printed(async () => expect(await runInit("init", [...runtimeArgs({ cwd: plain, signedIn: false, steps: [{ id: "runtime", run: "npx genclass init" }] } as never, { yes: true, noAnalytics: true }).args, "--no-install", "--no-network", "--token", TOKEN])).toBe(0));
    expect(quiet).not.toMatch(/analytics/i);
    expect(readFileSync(join(plain, "src/genclass.config.js"), "utf8")).not.toContain("analytics");
    expect(inspectProject({ cwd: plain }).analytics).toBe(false);
  });

  it("analytics off and on change that one option in what the setup added; an app without GenClass is pointed at the setup", async () => {
    const { switchAnalytics } = await import("../src/actions.mjs");
    const { run: runInit } = await import("../../runtime/bin/lib/init.mjs");
    const dir = tempDir();
    viteApp(dir);
    await printed(async () => expect(await runInit("init", ["--cwd", dir, "--yes", "--no-install", "--no-network", "--token", TOKEN, "--analytics", "--no-watch"])).toBe(0));
    const config = () => readFileSync(join(dir, "src/genclass.config.js"), "utf8");
    const entry = readFileSync(join(dir, "src/main.jsx"), "utf8");
    const already = await printed(async () => expect(await switchAnalytics(true, { cwd: dir, yes: true })).toBe(0));
    expect(already).toContain("Visitor analytics are already on in this app.");
    await printed(async () => expect(await switchAnalytics(false, { cwd: dir, yes: true })).toBe(0));
    expect(config()).toContain(`GENCLASS_CONFIG = { token: "${TOKEN}" };`);
    await printed(async () => expect(await switchAnalytics(true, { cwd: dir, yes: true })).toBe(0));
    expect(config()).toContain(`GENCLASS_CONFIG = { token: "${TOKEN}", analytics: true };`);
    // only the options file changed
    expect(readFileSync(join(dir, "src/main.jsx"), "utf8")).toBe(entry);
    const fresh = tempDir();
    viteApp(fresh);
    const none = await printed(async () => expect(await switchAnalytics(true, { cwd: fresh, yes: true })).toBe(1));
    expect(none.replace(/\s+/g, " ")).toContain("GenClass is not in this app yet. npx genclass setup adds it, with visitor analytics on.");
    expect(existsSync(join(fresh, "src/genclass.config.js"))).toBe(false);
  });
});

describe("genclass: the setup turns Live Watch on, says so first, and one command turns it off (the owner, 2026-12-23; src/actions.mjs runtimeArgs, switchWatch)", () => {
  const TOKEN = "gc_Mine0123456789abcdefgh";
  const step = (dir: string) => ({ cwd: dir, signedIn: false, steps: [{ id: "runtime", run: "npx genclass init --analytics" }] }) as never;
  it("init with the step's arguments writes watch: true next to the token and says what is recorded and never read, where not, and the switch", async () => {
    const dir = tempDir();
    viteApp(dir);
    const { run: runInit, inspectProject } = await import("../../runtime/bin/lib/init.mjs");
    const said = await printed(async () => expect(await runInit("init", [...runtimeArgs(step(dir), { yes: true }).args, "--no-install", "--no-network", "--token", TOKEN])).toBe(0));
    const flat = said.replace(/\s+/g, " ");
    expect(flat).toContain("Live Watch is on: you can watch and replay each visit to your live site on this app's dashboard.");
    expect(flat).toContain("What people type is dots, and passwords and card fields are never read. Kept 30 days. Never from localhost.");
    expect(flat).toContain("Say in your privacy page that visits are recorded. Visits from the EU, the EEA, the UK, Switzerland and Quebec are not.");
    expect(said).toMatch(/Off: \S.* (?:live off|init --no-watch)/);
    expect(inspectProject({ cwd: dir }).watch).toBe(true);
    // setup --no-watch: nothing of it is said or written
    const plain = tempDir();
    viteApp(plain);
    const quiet = await printed(async () => expect(await runInit("init", [...runtimeArgs(step(plain), { yes: true, noWatch: true }).args, "--no-install", "--no-network", "--token", TOKEN])).toBe(0));
    expect(quiet).not.toMatch(/Live Watch|recorded/);
    expect(readFileSync(join(plain, "src/genclass.config.js"), "utf8")).toContain(`GENCLASS_CONFIG = { token: "${TOKEN}", analytics: true };`);
    expect(inspectProject({ cwd: plain }).watch).toBe(false);
  });

  it("live off and live on change that one option in what the setup added; an app without GenClass is pointed at the setup", async () => {
    const { switchWatch } = await import("../src/actions.mjs");
    const { run: runInit } = await import("../../runtime/bin/lib/init.mjs");
    const dir = tempDir();
    viteApp(dir);
    await printed(async () => expect(await runInit("init", ["--cwd", dir, "--yes", "--no-install", "--no-network", "--token", TOKEN])).toBe(0));
    const config = () => readFileSync(join(dir, "src/genclass.config.js"), "utf8");
    const entry = readFileSync(join(dir, "src/main.jsx"), "utf8");
    expect(await printed(async () => expect(await switchWatch(true, { cwd: dir, yes: true })).toBe(0))).toContain("Live Watch is already on in this app.");
    await printed(async () => expect(await switchWatch(false, { cwd: dir, yes: true })).toBe(0));
    expect(config()).toContain(`GENCLASS_CONFIG = { token: "${TOKEN}" };`);
    await printed(async () => expect(await switchWatch(true, { cwd: dir, yes: true })).toBe(0));
    expect(config()).toContain(`GENCLASS_CONFIG = { token: "${TOKEN}", watch: true };`);
    expect(readFileSync(join(dir, "src/main.jsx"), "utf8")).toBe(entry);
    const fresh = tempDir();
    viteApp(fresh);
    const none = await printed(async () => expect(await switchWatch(true, { cwd: fresh, yes: true })).toBe(1));
    expect(none.replace(/\s+/g, " ")).toContain("GenClass is not in this app yet. npx genclass setup adds it, with Live Watch on.");
  });
});

describe("genclass: the runtime step hands the runtime CLI only options it takes (src/actions.mjs runtimeArgs)", () => {
  // genclass 0.2.x to 0.3.2 passed --in-account to connect, which refused it, printed its usage, and the walk went
  // on: a project already set up but not in the account could never be put there (seen on a real project,
  // 2026-11-12). Each command is run with exactly what the step would pass, signed out: it must get past its own
  // option parser (signed out it stops at "not signed in" or does its local part, never at "unknown option").
  it("for init and for connect, signed in or not, with --yes or not", async () => {
    const { run: runLogin } = await import("../../runtime/bin/lib/login.mjs");
    const { run: runInit } = await import("../../runtime/bin/lib/init.mjs");
    const dir = tempDir();
    const errs: string[] = [];
    const spy = vi.spyOn(process.stderr, "write").mockImplementation(((s: unknown) => (errs.push(String(s)), true)) as never);
    try {
      for (const run of ["npx genclass connect", "npx genclass init"])
        for (const signedIn of [true, false])
          for (const yes of [true, false]) {
            const { cmd, args } = runtimeArgs({ cwd: dir, signedIn, steps: [{ id: "runtime", run }] } as never, { yes, noWatch: yes });
            errs.length = 0;
            const said = await printed(async () => {
              const code = cmd === "connect" ? await runLogin("connect", args) : await runInit("init", [...args, "--no-install", "--no-network", "--dry-run"]);
              expect([cmd, signedIn, yes, code]).not.toEqual([cmd, signedIn, yes, 2]);
            });
            expect(`${said}${errs.join("")}`).not.toMatch(/unknown option/);
          }
    } finally {
      spy.mockRestore();
    }
  });
});
