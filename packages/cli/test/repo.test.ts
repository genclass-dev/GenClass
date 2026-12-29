// The command kept in the project (src/repo.mjs): a fresh app gets it with the runtime, an older one is offered it,
// status says whether it is there, a newer version is one line to run, and remove takes out what was added.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handle } from "../../../telemetry-worker/src/collector.js";
import { CLI_ACCOUNT_FROM } from "../../../telemetry-worker/src/cli.js";
import { cliToken, now as clock, resetClock, setNow, setup as collector, signedIn } from "../../../telemetry-worker/test/account-helpers.js";
import { saveCredentials } from "../../runtime/bin/lib/account.mjs";
import { run as runInit } from "../../runtime/bin/lib/init.mjs";
import { addRuntime } from "../src/actions.mjs";
import { forgetKeptCurrent, keepCurrent } from "../src/home.mjs";
import { planLeftovers, remove } from "../src/remove.mjs";
import { addArgs, asTyped, dropArgs, keepCommand, offerCommand, ownRange, planRemoval, reason, repoCommand, repoCopy, runScript } from "../src/repo.mjs";
import { commandLines, setup, status } from "../src/setup.mjs";
import { readState, stateJson } from "../src/state.mjs";
import { ACCOUNT, fakeServer, HOST, isolate, overview, printed, project, SESSION, tempDir, TOKEN, viteApp, write } from "./helpers.js";

isolate();
beforeEach(() => {
  delete process.env.GENCLASS_NO_INSTALL;
  // no test here reaches genclass.dev or npm: a request nobody stands in for fails at once
  vi.stubGlobal("fetch", fakeServer({}).fetchFn);
});
afterEach(() => void vi.unstubAllGlobals());

/** Signed in, with this folder's app in the account: setup has nothing to sign in to or connect. */
const inAccount = () => {
  saveCredentials({ host: HOST, access_token: SESSION, account: ACCOUNT });
  vi.stubGlobal("fetch", fakeServer({ "GET /api/cli/overview": { json: overview({ projects: [project()] }) } }).fetchFn);
};

const VERSION = JSON.parse(readFileSync(resolve(fileURLToPath(new URL(".", import.meta.url)), "../package.json"), "utf8")).version as string;
const pkgOf = (dir: string) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const flat = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\s+/g, " ");
const noGit = () => null;
type Command = [string, string[]];

/** A package manager that does to package.json what the real ones do, and records what it was asked. */
function manager() {
  const ran: { line: string; cwd: string }[] = [];
  const install = async ([cmd, args]: Command, cwd: string) => {
    ran.push({ line: [cmd, ...args].join(" "), cwd });
    const pkg = pkgOf(cwd);
    const spec = args.find((a) => a.startsWith("genclass"))!;
    if (["remove", "uninstall"].includes(args[0]!)) {
      delete pkg.devDependencies.genclass;
      if (!Object.keys(pkg.devDependencies).length) delete pkg.devDependencies;
    } else pkg.devDependencies = { ...pkg.devDependencies, genclass: spec.split("@")[1] };
    write(cwd, { "package.json": `${JSON.stringify(pkg, null, 2)}\n` });
    return { ok: true, text: "" };
  };
  return { ran, install };
}

/** GenClass in the app's code, as init writes it, and nothing installed. */
const withRuntime = (dir: string) => printed(async () => expect(await runInit("init", ["--cwd", dir, "--yes", "--no-install", "--no-network", "--token", TOKEN])).toBe(0));

describe("genclass in the project: adding it (src/repo.mjs keepCommand)", () => {
  it("adds the dev dependency at this version and the script, and says to commit them; a second run changes nothing", async () => {
    const dir = tempDir();
    viteApp(dir, { scripts: { dev: "vite" } });
    const m = manager();
    const said = flat(await printed(async () => expect(await keepCommand(dir, m)).toBe("done")));
    expect(m.ran).toEqual([{ line: `npm install -D genclass@^${VERSION} --no-audit --no-fund`, cwd: dir }]);
    expect(pkgOf(dir).devDependencies).toMatchObject({ genclass: `^${VERSION}`, vite: "^8.0.0" });
    expect(pkgOf(dir).dependencies.genclass).toBeUndefined();
    expect(pkgOf(dir).scripts).toEqual({ dev: "vite", genclass: "genclass" });
    expect(said).toContain("genclass is in this project: npm run genclass");
    expect(said).toContain("Commit package.json and your lockfile");
    const after = readFileSync(join(dir, "package.json"), "utf8");
    expect(await printed(async () => expect(await keepCommand(dir, m)).toBe("done"))).toBe("");
    expect(m.ran).toHaveLength(1);
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(after);
  });

  it("each package manager's own command, found from its lockfile", async () => {
    const want: Record<string, [string, string, string, string]> = {
      npm: ["package-lock.json", `npm install -D genclass@${ownRange()} --no-audit --no-fund`, "npm uninstall genclass --no-audit --no-fund", "npm run genclass"],
      pnpm: ["pnpm-lock.yaml", `pnpm add -D genclass@${ownRange()}`, "pnpm remove genclass", "pnpm genclass"],
      yarn: ["yarn.lock", `yarn add -D genclass@${ownRange()}`, "yarn remove genclass", "yarn genclass"],
      bun: ["bun.lock", `bun add -d genclass@${ownRange()}`, "bun remove genclass", "bun run genclass"],
    };
    for (const [pm, [lock, add, drop, script]] of Object.entries(want)) {
      const dir = tempDir();
      viteApp(dir);
      write(dir, { [lock]: "" });
      const m = manager();
      expect(flat(await printed(() => keepCommand(dir, m)))).toContain(`in this project: ${script}`);
      expect(m.ran[0]!.line).toBe(add);
      expect(planRemoval(dir).command!.flat().join(" ")).toBe(drop);
      expect([addArgs(pm, ownRange()).flat().join(" "), dropArgs(pm).flat().join(" "), runScript(pm)]).toEqual([add, drop, script]);
    }
    // what a person is told to type has no quiet flags, and no ^ for a shell to read
    expect(asTyped(addArgs("npm") as Command)).toBe("npm install -D genclass");
  });

  it("never replaces what is there: a version of the person's, a script of theirs", async () => {
    const named = tempDir();
    viteApp(named, { dependencies: { genclass: "0.3.1" } });
    const before = readFileSync(join(named, "package.json"), "utf8");
    const m = manager();
    await printed(async () => expect(await keepCommand(named, m)).toBe("done"));
    expect(m.ran).toEqual([]);
    expect(readFileSync(join(named, "package.json"), "utf8")).toBe(before);

    const scripted = tempDir();
    viteApp(scripted, { scripts: { genclass: "genclass status --all" } });
    const said = flat(await printed(() => keepCommand(scripted, m)));
    expect(pkgOf(scripted).scripts).toEqual({ genclass: "genclass status --all" });
    expect(pkgOf(scripted).devDependencies.genclass).toBe(`^${VERSION}`);
    expect(said).not.toContain("npm run genclass");
  });

  it("keeps the file's own indent and its missing final newline", async () => {
    const dir = tempDir();
    write(dir, { "package.json": '{\n\t"name": "shop",\n\t"scripts": {\n\t\t"dev": "vite"\n\t}\n}' });
    const install = async (_c: Command, cwd: string) => {
      write(cwd, { "package.json": `${JSON.stringify({ ...pkgOf(cwd), devDependencies: { genclass: "^0.3.1" } }, null, "\t")}\n` });
      return { ok: true, text: "" };
    };
    await printed(() => keepCommand(dir, { install }));
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe('{\n\t"name": "shop",\n\t"scripts": {\n\t\t"dev": "vite",\n\t\t"genclass": "genclass"\n\t},\n\t"devDependencies": {\n\t\t"genclass": "^0.3.1"\n\t}\n}');
  });

  it("no package.json: one plain line, nothing written; GENCLASS_NO_INSTALL=1: nothing at all", async () => {
    const dir = tempDir();
    write(dir, { "index.html": "<!doctype html><title>Shop</title>" });
    const m = manager();
    const said = flat(await printed(async () => expect(await keepCommand(dir, m)).toBe("skipped")));
    expect(said.trim()).toBe("No package.json here, so the genclass command is not kept in the project.");
    expect(existsSync(join(dir, "package.json"))).toBe(false);
    const app = tempDir();
    viteApp(app);
    process.env.GENCLASS_NO_INSTALL = "1";
    expect(await printed(async () => expect(await keepCommand(app, m)).toBe("skipped"))).toBe("");
    expect(m.ran).toEqual([]);
  });

  it("an install that fails is a warning with the command to run, and package.json is as it was", async () => {
    const dir = tempDir();
    viteApp(dir);
    const before = readFileSync(join(dir, "package.json"), "utf8");
    const install = async (_c: Command, cwd: string) => {
      write(cwd, { "package.json": "{}" });
      return { ok: false, text: "npm error code E404" };
    };
    const said = flat(await printed(async () => expect(await keepCommand(dir, { install })).toBe("skipped")));
    expect(said).toContain("Could not add the genclass command to this project. The rest of the setup goes on.");
    expect(said).toContain("npm error code E404");
    expect(said).toContain("By hand: npm install -D genclass");
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(before);
  });

  it("says what went wrong in one line of the package manager's own words", () => {
    expect(reason("npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/genclass - Not found\nnpm error 404\nnpm error A complete log of this run can be found in: /x.log")).toBe("404 Not Found - GET https://registry.npmjs.org/genclass - Not found");
    expect(reason("Progress: resolved 0\n\u001b[31mERR_PNPM_NO_MATCHING_VERSION\u001b[39m  No matching version found for genclass@^9.0.0\nhelp: x")).toBe("ERR_PNPM_NO_MATCHING_VERSION  No matching version found for genclass@^9.0.0");
    expect(reason("spawn npm ENOENT")).toBe("spawn npm ENOENT");
    expect(reason("")).toBe("");
  });

  it("a package manager that added it and still ends with an error (pnpm, an install script to approve): it is there", async () => {
    const dir = tempDir();
    viteApp(dir);
    write(dir, { "pnpm-lock.yaml": "" });
    const m = manager();
    const install = async (c: Command, cwd: string) => {
      await m.install(c, cwd);
      write(cwd, { "node_modules/genclass/package.json": JSON.stringify({ name: "genclass", version: VERSION }) });
      return { ok: false, text: "Error: ERR_PNPM_IGNORED_BUILDS" };
    };
    const said = flat(await printed(async () => expect(await keepCommand(dir, { install })).toBe("done")));
    expect(said).toContain("genclass is in this project: pnpm genclass");
    expect(pkgOf(dir).scripts).toEqual({ genclass: "genclass" });
    // and taking it out is done when it is out
    expect(flat(await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runtime: async () => 0, runGit: noGit, install })).toBe(0)))).toContain("Removed.");
  });

  it("a workspace: the app's own folder gets it; a root that has it serves the app", async () => {
    const root = tempDir();
    const app = join(root, "apps", "web");
    write(root, { "package.json": JSON.stringify({ name: "mono", workspaces: ["apps/*"] }), "package-lock.json": "{}", ".git/HEAD": "" });
    viteApp(app);
    const m = manager();
    await printed(() => keepCommand(app, m));
    expect(m.ran[0]!.cwd).toBe(app);
    expect(pkgOf(app).devDependencies.genclass).toBe(`^${VERSION}`);
    expect(pkgOf(root).devDependencies).toBeUndefined();

    const other = join(root, "apps", "admin");
    viteApp(other);
    write(root, { "package.json": JSON.stringify({ name: "mono", devDependencies: { genclass: "^0.3.1" } }) });
    expect(repoCommand(other)).toMatchObject({ possible: true, version: "^0.3.1", dir: root });
    expect(m.ran).toHaveLength(1);
    // what the root has is not this app's to take out
    expect(planRemoval(other)).toMatchObject({ after: null, command: null, kept: [] });
  });
});

describe("genclass in the project: setup and status (src/actions.mjs, src/setup.mjs, src/state.mjs)", () => {
  it("a fresh app: the step says it, and does it once GenClass is in the code", async () => {
    const dir = tempDir();
    viteApp(dir);
    // the runtime is there already, so init has nothing to install
    write(dir, { "node_modules/@genclass/runtime/package.json": JSON.stringify({ name: "@genclass/runtime", version: "99.0.0" }) });
    const state = await readState({ cwd: dir, offline: true }, { runGit: noGit });
    const step = state.steps.find((s) => s.id === "runtime")!;
    expect(step.why).toContain("the package and the genclass command");
    expect(step.more).toContain("The genclass command goes into package.json as a dev dependency");
    expect(state.command.offer).toBe(false);
    expect(commandLines(state)).toEqual([]);
    process.env.GENCLASS_NO_INSTALL = "1";
    expect((await readState({ cwd: dir, offline: true }, { runGit: noGit })).steps.find((s) => s.id === "runtime")!.why).not.toContain("genclass command");
  });

  it("an app set up earlier: setup --yes adds it, the app stays complete, and status and --json say so", async () => {
    const dir = tempDir();
    viteApp(dir);
    await withRuntime(dir);
    inAccount();
    const before = await readState({ cwd: dir, offline: true }, { runGit: noGit });
    expect(before.steps.find((s) => s.id === "runtime")!.state).toBe("done");
    expect(before.steps.map((s) => s.id)).not.toContain("command");
    expect(stateJson(before).command).toEqual({ in_project: false, version: null, installed: null, script: false, add: "npx genclass setup --yes" });
    expect(flat(await printed(() => status({ cwd: dir })))).toContain("The genclass command is not in this project yet. npx genclass setup adds it.");

    const m = manager();
    const said = flat(await printed(() => setup({ cwd: dir, yes: true, deps: m } as never)));
    expect(m.ran.map((r) => r.line)).toEqual([`npm install -D genclass@^${VERSION} --no-audit --no-fund`]);
    expect(said).toContain("genclass is in this project: npm run genclass");
    const after = await readState({ cwd: dir, offline: true }, { runGit: noGit });
    expect(after.complete).toBe(before.complete);
    expect(stateJson(after).command).toMatchObject({ in_project: true, version: `^${VERSION}`, script: true, add: null });
    expect(flat(await printed(() => status({ cwd: dir })))).toContain("genclass is in this project: npm run genclass. Everyone who installs the project has it.");
  });

  it("a failed install does not fail the setup, and is not tried twice in one run", async () => {
    const dir = tempDir();
    viteApp(dir);
    await withRuntime(dir);
    inAccount();
    let tries = 0;
    const install = async () => (tries++, { ok: false, text: "offline" });
    const base = await printed(async () => {
      process.env.GENCLASS_NO_INSTALL = "1";
      await setup({ cwd: dir, yes: true });
      delete process.env.GENCLASS_NO_INSTALL;
    });
    const said = flat(await printed(() => setup({ cwd: dir, yes: true, deps: { install } } as never)));
    expect(tries).toBe(1);
    expect(said).toContain("Could not add the genclass command");
    // everything the setup says without it, it still says after it
    expect(said).toContain(flat(base).trim().slice(-120));
  });

  it("on a terminal it is one question, Enter is yes and n leaves the project as it is; without a terminal nothing is written", async () => {
    const dir = tempDir();
    viteApp(dir);
    const m = manager();
    expect(await offerCommand(dir, {}, m)).toBe("skipped");
    const real = Object.getOwnPropertyDescriptor(process, "stdin")!;
    const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
    const input = new PassThrough();
    (input as unknown as { isTTY: boolean }).isTTY = true;
    Object.defineProperty(process, "stdin", { value: input, configurable: true });
    Object.defineProperty(process.stdout, "isTTY", { value: true, configurable: true });
    try {
      setTimeout(() => input.write("n\n"), 30);
      const no = flat(await printed(async () => expect(await offerCommand(dir, {}, m)).toBe("skipped")));
      expect(no).toContain("Keep the genclass command in this project?");
      expect(no).toContain("a dev dependency and a script");
      expect(no).toContain("By hand: npm install -D genclass");
      expect(m.ran).toEqual([]);
      setTimeout(() => input.write("\n"), 30);
      await printed(async () => expect(await offerCommand(dir, {}, m)).toBe("done"));
      expect(m.ran).toHaveLength(1);
    } finally {
      Object.defineProperty(process, "stdin", real);
      if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
      else delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
  });
});

describe("genclass in the project: an older copy and a newer version (src/repo.mjs repoCopy, src/home.mjs keepCurrent)", () => {
  it("knows the project's own copy from npx's download, the installed command and a copy somewhere else", () => {
    const dir = tempDir();
    write(dir, { "package.json": "{}", "apps/web/package.json": "{}", "_npx/abc/package.json": "{}" });
    const bin = join(dir, "node_modules", ".bin", "genclass");
    expect(repoCopy(bin, dir)).toBe(dir);
    expect(repoCopy(bin, join(dir, "apps", "web"))).toBe(dir);
    // pnpm's and Windows's shims start the package's own file
    expect(repoCopy(join(dir, "node_modules", "genclass", "bin", "genclass.mjs"), dir)).toBe(dir);
    expect(repoCopy(join(dir, "node_modules", ".pnpm", "genclass@0.3.26", "node_modules", "genclass", "bin", "genclass.mjs"), join(dir, "apps", "web"))).toBe(dir);
    expect(repoCopy(bin, tempDir())).toBeNull();
    expect(repoCopy(join(dir, "_npx", "abc", "node_modules", ".bin", "genclass"), dir)).toBeNull();
    expect(repoCopy("/usr/local/bin/genclass", dir)).toBeNull();
    expect(repoCopy(join(dir, "packages", "cli", "bin", "genclass.mjs"), dir)).toBeNull();
  });

  it("the project's copy leaves the installed one alone and says once a day how to update itself", async () => {
    delete process.env.CI;
    const dir = tempDir();
    viteApp(dir, { devDependencies: { genclass: "^0.3.1" } });
    write(dir, { "pnpm-lock.yaml": "" });
    const now = Date.parse("2026-12-22T12:00:00Z");
    let installs = 0;
    const deps = { interactive: () => true, repoCopy: () => dir, cwd: dir, install: async () => (installs++, { ok: true, text: "" }), installedVersion: () => "0.3.1", latest: async () => "99.0.0" };
    const again = async (at: number, over = {}) => {
      forgetKeptCurrent();
      let r = "";
      const said = flat(await printed(async () => (r = await keepCurrent({ ...deps, now: at, ...over }))));
      return { r, said };
    };
    const first = await again(now);
    expect(first.r).toBe("told");
    expect(first.said).toContain(`genclass 99.0.0 is out, and this project's copy is ${VERSION}. To update it: pnpm add -D genclass@latest`);
    expect((await again(now + 3_600_000)).r).toBe("skipped");
    expect((await again(now + 25 * 3_600_000)).r).toBe("told");
    // the newest already, or npm did not answer: nothing is said
    expect(await again(now + 75 * 3_600_000, { latest: async () => VERSION })).toEqual({ r: "skipped", said: "" });
    expect(await again(now + 125 * 3_600_000, { latest: async () => null })).toEqual({ r: "skipped", said: "" });
    expect(installs).toBe(0);
    forgetKeptCurrent();
  });

  it("status from a newer genclass says that npx runs the project's older copy, and the line that updates it", async () => {
    const dir = tempDir();
    viteApp(dir, { devDependencies: { genclass: "^0.3.1" }, scripts: { genclass: "genclass" } });
    write(dir, { "node_modules/genclass/package.json": JSON.stringify({ name: "genclass", version: "0.3.1" }) });
    const lines = flat(commandLines(await readState({ cwd: dir, offline: true }, { runGit: noGit })).join(" "));
    expect(lines).toContain(`Its copy is 0.3.1, this one is ${VERSION}. To update it: npm install -D genclass@latest`);
    write(dir, { "node_modules/genclass/package.json": JSON.stringify({ name: "genclass", version: VERSION }) });
    expect(commandLines(await readState({ cwd: dir, offline: true }, { runGit: noGit })).join(" ")).not.toContain("To update it");
  });
});

describe("genclass remove: the command in the project (src/remove.mjs, src/repo.mjs planRemoval)", () => {
  const ok = async () => 0;

  it("shows both, then takes both out: package.json is what it was before setup", async () => {
    const dir = tempDir();
    viteApp(dir, { scripts: { dev: "vite" } });
    const before = readFileSync(join(dir, "package.json"), "utf8");
    const m = manager();
    await printed(() => keepCommand(dir, m));
    const dry = flat(await printed(async () => expect(await remove(["--cwd", dir, "--dry-run"], { runtime: ok, runGit: noGit, ...m })).toBe(0)));
    expect(dry).toContain("package.json the genclass command: its dev dependency and its script");
    expect(m.ran).toHaveLength(1);
    // --no-install keeps packages, so the command stays whole
    expect(planLeftovers(dir, { runGit: noGit, keepPackage: true }).changes).toEqual([]);
    await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runtime: ok, runGit: noGit, ...m })).toBe(0));
    expect(m.ran.at(-1)!.line).toBe("npm uninstall genclass --no-audit --no-fund");
    expect(readFileSync(join(dir, "package.json"), "utf8")).toBe(before);
    expect(planLeftovers(dir, { runGit: noGit })).toEqual({ changes: [], kept: [] });
  });

  it("a script that was the only one takes the empty scripts with it", async () => {
    const dir = tempDir();
    viteApp(dir);
    await printed(() => keepCommand(dir, manager()));
    expect(JSON.parse(planRemoval(dir).after!).scripts).toBeUndefined();
  });

  it("what the person wrote stays and is named: their script, a version in dependencies", async () => {
    const dir = tempDir();
    viteApp(dir, { dependencies: { genclass: "^0.3.1" }, scripts: { genclass: "genclass status" } });
    const plan = planLeftovers(dir, { runGit: noGit });
    expect(plan.changes).toEqual([]);
    expect(plan.kept.map((k) => k.why)).toEqual(['its "genclass" script is your own', "you added genclass ^0.3.1 yourself"]);
    for (const own of ["latest", "workspace:*", "file:../cli"]) {
      viteApp(dir, { devDependencies: { genclass: own } });
      expect(planRemoval(dir).command).toBeNull();
    }
  });

  it("an uninstall that fails is said with the command to run, and the exit code is 1", async () => {
    const dir = tempDir();
    viteApp(dir);
    await printed(() => keepCommand(dir, manager()));
    const install = async () => ({ ok: false, text: "npm error EACCES" });
    const said = flat(await printed(async () => expect(await remove(["--cwd", dir, "--yes"], { runtime: ok, runGit: noGit, install })).toBe(1)));
    expect(said).toContain("Could not uninstall genclass. By hand: npm uninstall genclass");
    expect(said).not.toContain("Removed.");
  });
});

describe("genclass in the project: a fresh app from start to end, against the collector in process (src/setup.mjs, src/actions.mjs addRuntime)", () => {
  /** A Vite app with the runtime installed already, so init runs no package manager. */
  const fresh = () => {
    const dir = tempDir();
    const version = JSON.parse(readFileSync(resolve(fileURLToPath(new URL(".", import.meta.url)), "../../runtime/package.json"), "utf8")).version as string;
    viteApp(dir, { dependencies: { react: "^19.0.0", "react-dom": "^19.0.0", "@genclass/runtime": `^${version}` } });
    write(dir, { "node_modules/@genclass/runtime/package.json": JSON.stringify({ name: "@genclass/runtime", version }) });
    return dir;
  };

  it("setup --yes adds GenClass and then the command, once", async () => {
    resetClock();
    setNow(new Date(Date.parse(CLI_ACCOUNT_FROM) + 3_600_000));
    const { env } = collector();
    const me = await signedIn(env);
    saveCredentials({ host: HOST, access_token: await cliToken(env, me.cookie), account: { id: me.account.id, email: me.account.email, github_login: null } });
    vi.stubGlobal("fetch", (async (input: string | URL, init?: RequestInit) => handle(new Request(String(input), { method: init?.method, headers: init?.headers, body: init?.body as never }), env, { now: () => clock() })) as never);
    const dir = fresh();
    const m = manager();
    let exit = -1;
    const said = flat(await printed(async () => (exit = await setup({ cwd: dir, yes: true, deps: m } as never))));
    expect(exit, said).toBe(0);
    expect(readFileSync(join(dir, "src/main.jsx"), "utf8")).toContain("genclass:init");
    expect(m.ran.map((r) => r.line)).toEqual([`npm install -D genclass@^${VERSION} --no-audit --no-fund`]);
    expect(pkgOf(dir).scripts).toEqual({ genclass: "genclass" });
    expect(said.indexOf("One import, the package and the genclass command")).toBeLessThan(said.indexOf("genclass is in this project"));
    expect(stateJson(await readState({ cwd: dir })).command).toMatchObject({ in_project: true, add: null });
  });

  it("init that wrote nothing (no terminal, no --yes) keeps no command either", async () => {
    const dir = fresh();
    const m = manager();
    const state = { cwd: dir, signedIn: false, steps: [{ id: "runtime", run: "npx genclass init" }] };
    await printed(async () => expect(await addRuntime(state as never, { deps: m, noAnalytics: true } as never)).not.toBe("done"));
    expect(m.ran).toEqual([]);
    expect(pkgOf(dir).scripts).toBeUndefined();
  });
});
