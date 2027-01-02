// The commands `genclass cyber` gives for the packages (src/cyber/check.mjs): one that works in the folder and with the
// package manager it is for, and what is in none of them is named with the reason. And what a folder, a copy of a
// repository or a settings file does to what the check may say.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { leftOut, readLocks, runCheck, upgradeCommands } from "../src/cyber/check.mjs";
import { hide } from "../src/cyber/hide.mjs";
import { lockHistory } from "../src/cyber/history.mjs";
import { cyber } from "../src/cyber/index.mjs";
import { cpu } from "./cyber-repo.js";
import { isolate, printed, tempDir, write } from "./helpers.js";

isolate();
const NOW = new Date("2026-12-29T12:00:00Z");
const down = { fetchFn: async () => new Response("", { status: 503 }), now: NOW } as Record<string, unknown>;
const p = (name: string, o: object = {}) => ({ eco: "npm", name, version: "1.0.0", to: "1.2.0", kind: "known", direct: true, jump: "minor", ...o });
const runs = (list: object[], manager: string, spaces: string[] = []) => upgradeCommands(list, manager, [], spaces).map((x: { run: string }) => x.run);
/** A package two folders of one workspace name, and one they only bring in. */
const space = (file: string, manager: string) => [
  p("a", { locks: [file], at: { [file]: { direct: true, manager, dirs: ["apps/web", "packages/ui"], held: false } } }),
  p("b", { direct: false, locks: [file], at: { [file]: { direct: false, manager, dirs: [], held: false } } }),
];

describe("genclass cyber: the commands", () => {
  it("in a workspace goes to the folder that names the package", () => {
    expect(runs(space("package-lock.json", "npm"), "npm")).toEqual(["npm install a@1.2.0 -w apps/web", "npm install a@1.2.0 -w packages/ui", "npm update b"]);
    expect(runs(space("pnpm-lock.yaml", "pnpm"), "pnpm", [""])).toEqual(["pnpm -r update a@1.2.0", "pnpm -r update --depth Infinity b"]);
    expect(runs(space("yarn.lock", "yarn"), "yarn")).toEqual(["yarn up a@1.2.0", "yarn up -R b"]);
    expect(runs(space("bun.lock", "bun"), "bun").slice(0, 2)).toEqual(["(cd apps/web && bun add a@1.2.0)", "(cd packages/ui && bun add a@1.2.0)"]);
  });

  it("yarn 1 has no command for what a package brings in: it gets the line that does it", () => {
    const [own, , brought] = upgradeCommands(space("yarn.lock", "yarn-classic"), "yarn-classic");
    expect(own!.run).toBe("(cd apps/web && yarn upgrade a@1.2.0)");
    expect(brought!.run).toBe('"resolutions": { "b": "1.2.0" }');
    expect(brought!.what).toContain("package.json");
  });

  it("gives no command that would do nothing, and names what it left out with the reason", () => {
    const lock = "package-lock.json";
    const list = [p("held", { direct: false, locks: [lock], at: { [lock]: { direct: false, held: true, dirs: [] } } }), p("major", { jump: "major", to: "2.0.0" }), p("django", { eco: "PyPI" }), p("guess", { unsure: true }), p("none", { to: null })];
    expect(runs(list, "npm")).toEqual([]);
    expect(Object.fromEntries(leftOut(list).map((x: { why: string; names: string[] }) => [x.why, x.names]))).toEqual({
      "held back by what brings it in": ["held"], "the step may break something, read its notes first": ["major"], "write the version in requirements.txt or pyproject.toml, then install again": ["django"], "the registry did not confirm the version": ["guess"],
    });
    // (the version it would go to stands beside each: a smaller step to the same package can be in a command)
    expect(leftOut(list).flatMap((x: { steps: string[] }) => x.steps)).toEqual(["held 1.2.0", "major 2.0.0", "django 1.2.0", "guess 1.2.0"]);
  });

  it("installs no package twice: one that holds another back and has a step of its own is in one command", () => {
    const lock = "package-lock.json";
    const held = p("uuid", { direct: false, locks: [lock], at: { [lock]: { direct: false, dirs: [], held: { by: "pears-auth", range: "^8", top: { name: "pears-auth", line: "4", dirs: [""] } } } } });
    const top = (o: object) => p("pears-auth", { version: "4.20.0", to: "4.24.15", ...o });
    expect(runs([held], "npm")).toEqual(["npm install pears-auth@4"]);
    // (to the newest 4.x and not to 4.24.15: that one ends its own flaws, and still asks for the old uuid)
    expect(runs([top({}), held], "npm")).toEqual(["npm install pears-auth@4"]);
    // one that holds nobody back goes to the version it needs
    expect(runs([top({})], "npm")).toEqual(["npm install pears-auth@4.24.15"]);
    // a big step of its own is in no command, so the small one still is
    expect(runs([top({ to: "5.0.0", jump: "major" }), held], "npm")).toEqual(["npm install pears-auth@4"]);
  });
});

describe("genclass cyber: the commands for one that holds another back", () => {
  const lock = "package-lock.json";
  const held = (dirs: string[]) => p("uuid", { direct: false, locks: [lock], at: { [lock]: { direct: false, manager: "npm", dirs: [], held: { by: "pears-auth", range: "^8", top: { name: "pears-auth", line: "4", dirs } } } } });
  const own = (dirs: string[], o: object = {}) => p("pears-auth", { version: "4.20.0", to: "4.24.15", locks: [lock], at: { [lock]: { direct: true, manager: "npm", dirs, held: false } }, ...o });
  it("a folder of a workspace that only holds it back gets a command too, one that has its step none twice", () => {
    expect(runs([own(["apps/a"]), held(["apps/b"])], "npm")).toEqual(["npm install pears-auth@4 -w apps/a", "npm install pears-auth@4 -w apps/b"]);
    expect(runs([own(["apps/a"]), held(["apps/a"])], "npm")).toEqual(["npm install pears-auth@4 -w apps/a"]);
  });
});

describe("genclass cyber: what it may not call fine", () => {
  const check = async (dir: string) => runCheck(dir, { deps: down });
  it("a folder that is not there, and one with nothing in it", async () => {
    const said = async (cwd: string) => {
      let code = 0;
      const text = await printed(async () => {
        code = await cyber({ cwd }, down);
      });
      return { code, text };
    };
    const dir = tempDir("genclass-cyber-empty-");
    const gone = await said(join(dir, "not-here"));
    expect(gone.code).toBe(2);
    const empty = await said(dir);
    expect(empty.code).toBe(2);
    expect(empty.text).not.toMatch(/nothing to fix|all clear/i);
  });

  it("a copy with only the newest part of the history", async () => {
    const from = tempDir("genclass-cyber-full-");
    const git = (args: string[], cwd: string) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, stdio: "pipe" });
    const lock = (v: string) => JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { a: "*" } }, "node_modules/a": { version: v } } });
    git(["init", "-q"], from);
    for (const v of ["1.0.0", "1.1.0"]) {
      write(from, { "package-lock.json": lock(v) });
      git(["add", "-A"], from);
      git(["commit", "-qm", v], from);
    }
    const to = join(tempDir("genclass-cyber-shallow-"), "copy");
    git(["clone", "-q", "--depth", "1", `file://${from}`, to], from);
    expect((await lockHistory(to, ["package-lock.json"])).shallow).toBe(true);
    expect((await lockHistory(from, ["package-lock.json"])).shallow).toBeUndefined();
    expect(JSON.stringify(await check(to))).toContain("only the newest part of the history");
  });

  it("reads what a lockfile that is gone since had held, and joins the times of two that hold the same", async () => {
    const dir = tempDir("genclass-cyber-two-");
    const lock = (v: string) => JSON.stringify({ lockfileVersion: 3, packages: { "": { dependencies: { a: "*" } }, "node_modules/a": { version: v } } });
    const step = (day: string, act: () => void) => {
      act();
      const env = { ...process.env, GIT_AUTHOR_DATE: `${day}T12:00:00Z`, GIT_COMMITTER_DATE: `${day}T12:00:00Z` };
      for (const args of [["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-qm", day]]) execFileSync("git", args, { cwd: dir, stdio: "pipe", env });
    };
    execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "pipe" });
    step("2026-03-01", () => write(dir, { "package-lock.json": lock("1.0.0"), "old/package-lock.json": lock("0.9.0") }));
    step("2026-04-01", () => {
      write(dir, { "web/package-lock.json": lock("1.0.0") });
      execFileSync("git", ["rm", "-q", "-r", "old"], { cwd: dir, stdio: "pipe" });
    });
    step("2026-05-01", () => write(dir, { "package-lock.json": lock("1.1.0") }));
    const h = await lockHistory(dir, ["package-lock.json", "web/package-lock.json"]);
    const of = Object.fromEntries(h.past.map((x: { version: string; first: string; last: string | null }) => [x.version, [x.first.slice(0, 10), x.last?.slice(0, 10) ?? null]]));
    // 1.0.0 is still in the second lockfile, 0.9.0 went with the folder
    expect(of).toEqual({ "0.9.0": ["2026-03-01", "2026-04-01"], "1.0.0": ["2026-03-01", null], "1.1.0": ["2026-05-01", null] });
  });

  it("keeps a private name to itself when only a settings file git leaves out says it is private", async () => {
    const dir = tempDir("genclass-cyber-npmrc-");
    execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "pipe" });
    write(dir, { ".gitignore": ".npmrc\n", ".npmrc": "@acme-quiet:registry=https://npm.acme.example/\n", "package.json": JSON.stringify({ dependencies: { "@acme-quiet/ledger": "^1.0.0", zod: "^4.0.0" } }) });
    const sent: string[] = [];
    await runCheck(dir, { deps: { ...down, fetchFn: async (u: string, init?: RequestInit) => (sent.push(`${u} ${String(init?.body ?? "")}`), new Response("", { status: 503 })) } });
    expect(sent.join("\n")).toContain("zod");
    expect(sent.join("\n")).not.toContain("acme-quiet");
  });

  describe("a Python package from a private index", () => {
    const INDEX = "https://pypi.pears.example/simple";
    const LIST = "requests==2.32.3\npears-billing==1.0.0\n";
    const HELD = "1 Python package may come from an index this check does not know as a public one (pypi.pears.example), so it was not looked up and its name stays on this machine. Only packages everybody knows, like requests, were.";
    const look = async (files: Record<string, string>) => {
      const dir = tempDir("genclass-cyber-pip-");
      write(dir, files);
      const sent: string[] = [];
      const r = await runCheck(dir, { deps: { ...down, fetchFn: async (u: string, init?: RequestInit) => (sent.push(`${u} ${String(init?.body ?? "")}`), new Response("", { status: 503 })) } });
      return { all: sent.join("\n"), said: r.gaps.join(" "), whole: r.whole };
    };
    it.each<[string, Record<string, string>]>([
      ["the list itself", { "requirements.txt": `--index-url ${INDEX}\n${LIST}` }],
      ["pip.conf", { "pip.conf": `[global]\nindex-url = ${INDEX}\n`, "requirements.txt": LIST }],
      ["the list that takes this one in", { "requirements.txt": `-i ${INDEX}\n-r requirements/base.txt\n`, "requirements/base.txt": LIST }],
    ])("named by %s as the only one: no name leaves that not everybody knows", async (_, files) => {
      const r = await look(files);
      expect(r.all).not.toContain("pears");
      expect(r.all).toContain('"requests"');
      expect(r.said).toContain(HELD);
      expect(r.whole).toBe(false);
    });
    it.each<[string, Record<string, string>]>([
      ["the list itself", { "requirements.txt": `--extra-index-url ${INDEX}\n${LIST}` }],
      ["pip.conf", { "pip.conf": `[global]\nextra-index-url =\n    ${INDEX}\n`, "api/requirements.txt": LIST }],
      ["a Dockerfile", { Dockerfile: `FROM python:3.12\nRUN pip install -r requirements.txt --extra-index-url ${INDEX}\n`, "requirements.txt": LIST }],
      ["a workflow", { ".github/workflows/a.yml": "on: push\npermissions: {}\nenv:\n  PIP_INDEX_URL: ${{ secrets.PEARS }}\njobs: {}\n", "requirements.txt": LIST }],
    ])("named by %s beside the public one: only what everybody knows leaves", async (_, files) => {
      const r = await look(files);
      expect(r.all).not.toContain("pears");
      expect(r.all).toContain('"requests"');
      // (where the address is a secret, no host is named)
      expect(r.said).toContain(files[".github/workflows/a.yml"] ? HELD.replace(" (pypi.pears.example)", "") : HELD);
      expect(r.whole).toBe(false);
    });
    it.each<[string, string]>([
      ["api.Dockerfile", `FROM python:3.12\nRUN pip install -r requirements.txt -i ${INDEX}\n`],
      ["install.sh", `pip install -r requirements.txt --extra-index-url ${INDEX}\n`],
      [".github/actions/setup/action.yml", `runs:\n  using: composite\n  steps:\n    - run: pip install -r requirements.txt -i ${INDEX}\n      shell: bash\n`],
      [".circleci/config.yml", `jobs:\n  a:\n    steps:\n      - run: pip install -r requirements.txt -i ${INDEX}\n`],
      ["azure-pipelines.yml", `steps:\n  - script: pip install -r requirements.txt -i ${INDEX}\n`],
      ["bitbucket-pipelines.yml", `pipelines:\n  default:\n    - step:\n        script:\n          - pip install -r requirements.txt -i ${INDEX}\n`],
      ["Jenkinsfile", `node { sh 'pip install -r requirements.txt -i ${INDEX}' }\n`],
      ["buildspec.yml", `phases:\n  build:\n    commands:\n      - pip install -r requirements.txt -i ${INDEX}\n`],
      ["cloudbuild.yaml", `steps:\n  - name: python\n    args: ["pip", "install", "-i", "${INDEX}", "-r", "requirements.txt"]\n`],
      ["pyproject.toml", `[[tool.pdm.source]]\nname = "pears"\nurl = "${INDEX}"\n`],
      ["uv.toml", `[[index]]\nname = "pears"\nurl = "${INDEX}"\n`],
    ])("%s can name it, and with PyPI's address there every name is looked up", async (file, text) => {
      const own = await look({ [file]: text, "requirements.txt": LIST });
      expect([own.all.includes("pears"), own.said.includes(HELD)]).toEqual([false, true]);
      const open = await look({ [file]: text.replace(INDEX, "https://pypi.org/simple"), "requirements.txt": LIST });
      expect([open.all.includes("pears-billing"), /does not know as a public one/.test(open.said)]).toEqual([true, false]);
    });
    it("a login to CodeArtifact for pip is one too, a login for npm is not", async () => {
      const at = (tool: string) => look({ "deploy.sh": `aws codeartifact login --tool ${tool} --repository pears --domain pears\n`, "requirements.txt": LIST });
      const pip = await at("pip");
      expect([pip.all.includes("pears"), pip.said.includes("(AWS CodeArtifact)")]).toEqual([false, true]);
      expect((await at("npm")).all).toContain("pears-billing");
    });
    it.each<[string, Record<string, string>]>([
      ["wheels made a step before", { Dockerfile: "FROM python:3.12\nRUN pip install --no-index --find-links=/wheels -r requirements.txt\n" }],
      ["curl -f behind an install", { Dockerfile: "FROM python:3.12\nRUN apt-get install -y curl && curl -f https://pears.example/setup.sh\n" }],
      ["npm install -f", { Dockerfile: "FROM node:24\nRUN npm install -f https://registry.npmjs.org/crates/-/crates-1.0.0.tgz\n" }],
      ["PyTorch in a list of [tool.uv.pip]", { "pyproject.toml": '[tool.uv.pip]\nextra-index-url = ["https://download.pytorch.org/whl/cpu"]\n' }],
      ["ARG with PyPI's address", { Dockerfile: "FROM python:3.12\nARG PIP_INDEX_URL=https://pypi.org/simple\nRUN pip install --index-url $PIP_INDEX_URL -r requirements.txt\n" }],
      ["piwheels", { "pip.conf": "[global]\nextra-index-url = https://www.piwheels.org/simple\n" }],
    ])("%s is no private index: every name is looked up, and nothing is said of one", async (_, files) => {
      const r = await look({ ...files, "requirements.txt": LIST });
      expect(r.all).toContain("pears-billing");
      expect(r.said).not.toMatch(/private|public one/);
    });
    it("one that uv.lock shows to be private is private in the list beside it too", async () => {
      const r = await look({ "uv.lock": `[[package]]\nname = "requests"\nversion = "2.32.3"\nsource = { registry = "https://pypi.org/simple" }\n\n[[package]]\nname = "pears-billing"\nversion = "1.0.0"\nsource = { registry = "${INDEX}" }\n`, "requirements.txt": LIST.replace("-", "_") });
      expect(r.all).not.toContain("pears");
      expect(r.all).toContain('"requests"');
    });
    it("in what the project ran before, too", async () => {
      const dir = tempDir("genclass-cyber-pip-");
      const git = (...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: dir, stdio: "pipe" });
      git("init", "-q");
      for (const v of ["0.9.0", "1.0.0"]) {
        write(dir, { "requirements.txt": `pears-billing==${v}\nrequests==2.32.3\n` });
        git("add", "-A");
        git("commit", "-qm", v);
      }
      const sent = async () => {
        const all: string[] = [];
        await runCheck(dir, { deps: { ...down, fetchFn: async (u: string, init?: RequestInit) => (all.push(`${u} ${String(init?.body ?? "")}`), new Response("", { status: 503 })) } });
        return all.join("\n");
      };
      expect(await sent()).toContain("pears-billing");
      write(dir, { "pip.conf": `[global]\nindex-url = ${INDEX}\n` });
      expect(await sent()).not.toContain("pears");
    });
    it("with only public ones named, every name is looked up", async () => {
      const r = await look({ "pip.conf": "[global]\nindex-url = https://pypi.org/simple\n", "requirements.txt": `--extra-index-url https://download.pytorch.org/whl/cpu\n${LIST}` });
      expect(r.all).toContain("pears-billing");
      expect(r.said).not.toMatch(/private|public one/);
    });
  });

  it("a developer's list of Python packages is the developer's, a newest one is not", () => {
    const dir = tempDir("genclass-cyber-req-");
    write(dir, { "requirements.txt": "flask==3.0.0\n", "requirements-dev.txt": "pytest==8.0.0\n", "requirements-latest.txt": "django==5.0.0\n", "test-requirements.txt": "tox==4.0.0\n" });
    const components = readLocks(dir, ["requirements.txt", "requirements-dev.txt", "requirements-latest.txt", "test-requirements.txt"]).flatMap((l: { components: { name: string; dev?: boolean }[] }) => l.components);
    expect(components.filter((c) => c.dev).map((c) => c.name).sort()).toEqual(["pytest", "tox"]);
  });

  it("hides what a key or a code is compared with or set to, in every form, and leaves code and plain words as they are", () => {
    // (words, not only what looks like a key; made of parts, so that this file holds none)
    for (const word of [["blue", "pear", "summer"].join(""), ["BluePear", "2024!"].join(""), ["zQ8v", "N3kLm2", "Xp7Rt4"].join("")]) for (const line of [
      `const { key } = req.query; if (key !== "${word}") return`, `if (String(req.query.key) !== "${word}")`, `if ("${word}" !== req.headers["x-key"]) return`, `if "${word}" == request.args.get("key"):`, `if params[:key] != "${word}"`, `if (key.equals("${word}"))`, `if (!"${word}".equals(request.getParameter("key")))`,
      `if (!hash_equals("${word}", $_GET["k"]))`, `subtle.ConstantTimeCompare([]byte(key), []byte("${word}")) != 1`, `crypto.timingSafeEqual(Buffer.from(k), Buffer.from("${word}"))`, `if hmac.compare_digest(request.args.get("k"), b"${word}"):`, `ActiveSupport::SecurityUtils.secure_compare(params[:k], "${word}")`,
      `if (code !== "${word}")`, `if c.Query("key") != "${word}" {`, `if (inviteCode === "${word}")`, `if pw == "${word}":`, `ENV API_TOKEN ${word}`, `ENV API_TOKEN=${word}`, `  JWT_SECRET: ${word}`, `auth=("admin", "${word}")`, `users: { admin: "${word}" }`, `req.SetBasicAuth("admin", "${word}")`,
      `JWT::decode($t, "${word}", ["HS256"])`, `jwt.encode({"id": id}, "${word}", algorithm="HS256")`, `"Authorization": "Bearer ${word}"`, `key := "${word}"`, `docker login --password ${word}`, `fetch("https://pears.example/x?key=${word}&y=1")`,
    ]) expect(hide(line), line).not.toContain(word);
    for (const line of [
      'if (event.key === "Enter") go();', 'if (e.key === "ArrowDown" || e.key === "k")', '<Tab key="title" label="Pears" />', '{ key: "title", label: "Pears" }', 'if (err.code === "ENOENT") return null', 'if (e.code == "23505")', 'if (typeof key === "string")', 'columns.find((c) => c.key === "createdAt")',
      'passport.authenticate("google", { successRedirect: "/home" })', "const key = `${id}:${n}`", "const code = req.query.code", 'jwt.verify(token, process.env.KEY, { algorithms: ["HS256"] })', 'hmac.compare_digest(request.headers.get("x-signature"), digest)', "API_KEY: string;", "CACHE_KEY: true", "API_KEY=settings.API_KEY",
      'db.query("SELECT * FROM pears WHERE key = $1", [key])', "if (env.HAS_KEY == 'true')", "login(user, password)", 'Object.keys(x).filter((k) => k !== "password")',
    ]) expect(hide(line)).toBe(line);
    const from = cpu();
    for (const unit of ["login(", '"aaaa" == ', "jwt.decode(", "users: { ", "key", 'key == "', "ENV ", "--token ", "compare(", 'timingSafeEqual(a, "bbbb", ', "a.key "]) hide(unit.repeat(Math.ceil(200_000 / unit.length)));
    expect(cpu() - from).toBeLessThan(4000);
  });
  it("hides a password compared with one, a pin, and what signs", () => {
    // (made of parts, so that this file holds no key)
    const word = ["hunter2", "Correct", "Horse"].join("");
    for (const line of [`if (pass === "${word}") go();`, `if ("${word}" == password) go();`, `const pin = "${word}";`, `jwt.verify(token, "${word}")`, `createHmac("sha256", "${word}")`, `const s = process.env.JWT_SECRET || "${word}";`, `key = os.environ.get("API_KEY") or "${word}"`]) expect(hide(line), line).not.toContain(word);
  });
});

describe("genclass cyber: what is private stays here, and what was not checked is said", () => {
  const OWN = "https://npm.pears.example/";
  const NPM = "https://registry.npmjs.org/";
  const git = (dir: string, ...a: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...a], { cwd: dir, stdio: "pipe" });
  /** What was asked of others ("Go|name@version"), what is said, and whether "no known flaw" may be. `before`: what was committed first (null: taken away again); `from`: the folder it is run in. */
  const look = async (files: Record<string, string>, o: { remote?: string; before?: Record<string, string>[]; gone?: string[]; from?: string } = {}) => {
    const dir = tempDir("genclass-cyber-names-");
    if (o.remote || o.before || o.from) git(dir, "init", "-q");
    if (o.remote) git(dir, "remote", "add", "origin", o.remote);
    for (const step of o.before ?? []) {
      write(dir, step);
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "before");
    }
    for (const f of o.gone ?? []) git(dir, "rm", "-q", f);
    write(dir, files);
    if (o.before) {
      git(dir, "add", "-A");
      git(dir, "commit", "-qm", "now");
    }
    const sent: string[] = [];
    const fetchFn = async (u: string, init?: RequestInit) => {
      sent.push(`${u} ${String(init?.body ?? "")}`);
      return String(u).endsWith("/querybatch") ? Response.json({ results: JSON.parse(String(init!.body)).queries.map(() => ({})) }) : Response.json({ dateReleased: "2026-12-28", vulnerabilities: [{ cveID: "CVE-1999-0001" }] });
    };
    const r = await runCheck(join(dir, o.from ?? ""), { deps: { fetchFn, now: NOW } });
    const asked = sent.filter((x) => x.includes("/querybatch")).flatMap((x) => JSON.parse(x.slice(x.indexOf(" ") + 1)).queries.map((q: { package: { ecosystem: string; name: string }; version: string }) => `${q.package.ecosystem}|${q.package.name}@${q.version}`)).sort();
    return { all: sent.join("\n"), asked, said: r.gaps.join(" "), whole: r.whole, done: r.done, r };
  };
  const lock = (packages: Record<string, object>, root: object = {}) => JSON.stringify({ lockfileVersion: 3, packages: { "": root, ...packages } });
  const at = (name: string, host = NPM, version = "1.0.0") => ({ [`node_modules/${name}`]: { version, resolved: `${host}${name}/-/x-${version}.tgz` } });
  const PNPM = "lockfileVersion: '9.0'\n\npackages:\n\n  '@pears/pay@1.0.0':\n    resolution: {integrity: sha512-aa==}\n\n  plums@4.21.2:\n    resolution: {integrity: sha512-aa==}\n";
  const APP = { "package.json": JSON.stringify({ name: "shop" }), "pnpm-lock.yaml": PNPM };

  it.each<[string, (host: string) => Record<string, string>]>([
    ["registries of pnpm-workspace.yaml", (host) => ({ "pnpm-workspace.yaml": `packages:\n  - .\nregistries:\n  '@pears': ${host}\n` })],
    ["pnpm config set in a Dockerfile", (host) => ({ Dockerfile: `FROM node:24\nRUN pnpm config set @pears:registry ${host}\nUSER node\n` })],
    ["a line written into .npmrc", (host) => ({ "build.sh": `echo "@pears:registry=${host}" >> .npmrc\n` })],
    ["setup-node in a workflow", (host) => ({ ".github/workflows/a.yml": `on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          registry-url: ${host}\n          scope: '@pears'\n` })],
    ["dependabot.yml", (host) => ({ ".github/dependabot.yml": `version: 2\nregistries:\n  own:\n    type: npm-registry\n    url: ${host}\n    token: \${{secrets.PEARS}}\nupdates:\n  - package-ecosystem: npm\n    directory: /\n    registries: [own]\n` })],
  ])("a scope of npm's whose registry is named by %s", async (_, files) => {
    const own = await look({ ...APP, ...files(OWN) });
    // (dependabot.yml names a registry and no scope: what may be from there is held, and is not said to be private)
    expect([own.all.includes("pears"), own.asked.filter((x) => x.startsWith("npm|")), /1 package (?:from|may come from) a private place/.test(own.said)]).toEqual([false, ["npm|plums@4.21.2"], true]);
    const open = await look({ ...APP, ...files(NPM) });
    expect([open.asked.filter((x) => x.startsWith("npm|")), /private place/.test(open.said)]).toEqual([["npm|@pears/pay@1.0.0", "npm|plums@4.21.2"], false]);
  });

  it.each<[string, Record<string, string>, Record<string, string>]>([
    ["a secret of the build", { Dockerfile: "FROM node:24\nRUN --mount=type=secret,id=npmrc,target=/root/.npmrc pnpm i\nUSER node\n" }, { Dockerfile: "FROM node:24\nRUN --mount=type=cache,target=/root/.npm pnpm i\nUSER node\n" }],
    ["an .npmrc that git leaves out", { Dockerfile: "FROM node:24\nCOPY .npmrc package.json ./\nRUN pnpm i\nUSER node\n" }, { Dockerfile: "FROM node:24\nCOPY .npmrc package.json ./\nRUN pnpm i\nUSER node\n", ".npmrc": "save-exact=true\n" }],
    ["one that is there under another name", { ".npmrc.docker": "@pears:registry=https://npm.pears.example/\n" }, { ".npmrc.docker": "@pears:registry=https://registry.npmjs.org/\n" }],
    ["one in a folder for the build", { "ci/npmrc": "@pears:registry=https://npm.pears.example/\n" }, { "ci/npmrc": "save-exact=true\n" }],
    ["a variable of a workflow", { ".github/workflows/a.yml": 'on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo "$NPMRC" > ~/.npmrc\n' }, { ".github/workflows/a.yml": "on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo 'save-exact=true' > ~/.npmrc\n" }],
    ["a registry of dependabot's, with no scope", { ".github/dependabot.yml": "version: 2\nregistries:\n  own:\n    type: npm-registry\n    url: https://npm.pears.example/\nupdates: []\n" }, { ".github/dependabot.yml": "version: 2\nupdates: []\n" }],
  ])("an .npmrc that a build is handed holds the scopes nobody knows, and says what that leaves out: %s", async (_, files, twin) => {
    const own = await look({ ...APP, ...files });
    expect([own.all.includes("pears"), own.asked]).toEqual([false, ["npm|plums@4.21.2"]]);
    // (where the scope itself is named it is private; where it is not, it may be public, and then nothing was checked)
    if (!Object.values(files).join().includes("@pears")) expect([own.said.includes("1 package may come from a private place: the settings here name one, and not which packages are from there."), own.said.includes("from a private place was not"), own.whole]).toEqual([true, false, false]);
    const open = await look({ ...APP, ...twin });
    expect([open.asked, open.whole, /private place/.test(open.said)]).toEqual([["npm|@pears/pay@1.0.0", "npm|plums@4.21.2"], true, false]);
  });

  it.each<[string, (set: string) => string]>([
    ["package.json", (set) => JSON.stringify({ name: "shop", scripts: { preinstall: set } })], ["serverless.yml", (set) => `custom:\n  scripts:\n    hooks:\n      'before:package': ${set}\n`], ["amplify.yml", (set) => `frontend:\n  phases:\n    preBuild:\n      commands:\n        - ${set}\n`],
    ["Earthfile", (set) => `VERSION 0.8\ndeps:\n  RUN ${set}\n`], [".goreleaser.yaml", (set) => `before:\n  hooks:\n    - ${set}\n`], ["mise.toml", (set) => `[tasks.install]\nrun = "${set}"\n`], [".envrc", (set) => `${set}\n`], [".vscode/settings.json", (set) => `{ "pears.setup": "${set}" }\n`],
    ["fly.toml", (set) => `[deploy]\nrelease_command = "${set}"\n`], ["skaffold.yaml", (set) => `build:\n  artifacts:\n    - custom:\n        buildCommand: ${set}\n`], ["docker-bake.hcl", (set) => `target "app" {\n  dockerfile-inline = "RUN ${set}"\n}\n`], ["ansible/site.yml", (set) => `- hosts: all\n  tasks:\n    - shell: ${set}\n`],
    ["charts/shop/values.yaml", (set) => `init:\n  command: ${set}\n`], ["scripts/build.py", (set) => `import os\nos.system("${set}")\n`], ["bin/setup", (set) => `#!/bin/sh\n${set}\n`], [".woodpecker.yml", (set) => `steps:\n  a:\n    commands:\n      - ${set}\n`],
  ])("a private registry is found whatever the file is called: %s", async (file, text) => {
    const at = (host: string) => look({ ...APP, [file]: text(`npm config set @pears:registry ${host}`) });
    const own = await at(OWN);
    expect([own.all.includes("pears"), own.asked]).toEqual([false, ["npm|plums@4.21.2"]]);
    expect((await at(NPM)).asked).toEqual(["npm|@pears/pay@1.0.0", "npm|plums@4.21.2"]);
  });
  it.each<[string, (index: string) => string]>([
    ["pants.toml", (index) => `[python-repos]\nindexes = ["${index}"]\n`], ["databricks.yml", (index) => `libraries:\n  - pypi:\n      package: requests\n      repo: ${index}\n`], ["MODULE.bazel", (index) => `pip.parse(\n    hub_name = "pip",\n    extra_pip_args = ["--index-url=${index}"],\n)\n`], ["renovate.json", (index) => `{ "pip_requirements": { "registryUrls": ["${index}"] } }\n`], ["mise.toml", (index) => `[env]\nPIP_INDEX_URL = "${index}"\n`],
  ])("and an index for Python: %s", async (file, text) => {
    const at = (index: string) => look({ "requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\n", [file]: text(index) });
    const own = await at("https://pypi.pears.example/simple");
    expect([own.all.includes("crates-pay"), own.asked]).toEqual([false, ["PyPI|requests@2.32.3"]]);
    expect((await at("https://pypi.org/simple")).asked).toEqual(["PyPI|crates-pay@1.0.0", "PyPI|requests@2.32.3"]);
  });
  it("a folder called build that git keeps is the project's own, one of examples is not", async () => {
    const at = (folder: string) => look({ ...APP, [`${folder}/steps.hcl`]: `run = "npm config set @pears:registry ${OWN}"\n` }, { remote: "git@github.com:quinces/shop.git" });
    expect((await at("build")).asked).toEqual(["npm|plums@4.21.2"]);
    expect((await at("examples")).asked).toEqual(["npm|@pears/pay@1.0.0", "npm|plums@4.21.2"]);
  });
  it("but what a program or a page says of one is no setting", async () => {
    const line = `npm config set @pears:registry ${OWN}`;
    const r = await look({ ...APP, "src/help.ts": `export const HELP = "${line}";\n`, "README.md": `Run ${line}\n`, "locales/en.yml": `help: ${line}\n` });
    expect(r.asked).toEqual(["npm|@pears/pay@1.0.0", "npm|plums@4.21.2"]);
  });
  it("when there is too much of them to read, that is said, and what may be private stays here", async () => {
    const long = `${"a: 1 # pears\n".repeat(70_000)}`;
    const r = await look({ ...APP, ...Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`k8s/part${i}.yaml`, long])) });
    expect([r.asked, r.whole, r.said.includes("Not every settings file here could be read, and one of them could name a private registry.")]).toEqual([["npm|plums@4.21.2"], false, true]);
    expect((await look({ ...APP, "k8s/part.yaml": long })).whole).toBe(true);
  }, 30_000);

  it("a registry a scope is tied to says nothing of the other scopes when a bot or a step names it too", async () => {
    const lockfile = `${PNPM}\n  '@quinces/ui@2.0.0':\n    resolution: {integrity: sha512-aa==}\n`;
    const files = (npmrc: string) => ({ ...APP, "pnpm-lock.yaml": lockfile, ".npmrc": npmrc, ".github/dependabot.yml": `version: 2\nregistries:\n  own:\n    type: npm-registry\n    url: ${OWN}\nupdates: []\n`, ".github/workflows/a.yml": `on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          registry-url: ${OWN}\n` });
    const tied = await look(files(`@pears:registry=${OWN}\n`));
    expect([tied.all.includes("pears"), tied.asked.filter((x) => x.startsWith("npm|")), tied.whole, tied.said.includes("1 package from a private place was not looked up")]).toEqual([false, ["npm|@quinces/ui@2.0.0", "npm|plums@4.21.2"], true, true]);
    // with no scope named for that host, which ones are from there is not told
    const loose = await look(files("save-exact=true\n"));
    expect([/pears|quinces/.test(loose.all), loose.whole]).toEqual([false, false]);
  });

  it.each<[string, string, string]>([
    ["GitLab, by ssh", "git@gitlab.com:pears/shop.git", "gitlab.com"], ["GitLab, by https", "https://gitlab.com/pears/shop.git", "gitlab.com"], ["Bitbucket", "git@bitbucket.org:pears/shop.git", "bitbucket.org"], ["a name of ssh's own", "git@github.com-work:pears/shop.git", "github.com"], ["a name that says no host", "work:pears/shop.git", "gitlab.com"],
  ])("the owner's own Go modules stay here, on %s", async (_, remote, host) => {
    const files = { "main.go": "package main\n\nfunc main() {}\n", "go.mod": `module shop\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n\t${host}/pears/pay v1.2.0\n)\n` };
    const own = await look(files, { remote });
    expect([own.all.includes("pears"), own.asked]).toEqual([false, ["Go|github.com/gin-gonic/gin@1.9.1"]]);
    const other = await look(files, { remote: remote.replace("pears", "plums") });
    expect(other.asked).toEqual(["Go|github.com/gin-gonic/gin@1.9.1", `Go|${host}/pears/pay@1.2.0`].sort());
  });
  it.each<[string, string]>([["Dockerfile", "FROM golang:1.22\nENV GOPRIVATE=github.com/pears/*\nUSER app\n"], ["Makefile", "export GOPRIVATE=github.com/pears\n"], [".github/workflows/a.yml", "on: push\npermissions: {}\nenv:\n  GOPRIVATE: github.com/pears/*\njobs: {}\n"]])("GOPRIVATE in a %s is read", async (file, text) => {
    const r = await look({ [file]: text, "main.go": "package main\n\nfunc main() {}\n", "go.mod": "module shop\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n\tgithub.com/pears/pay v1.2.0\n\tgithub.com/plums/lib v1.0.0\n)\n" });
    expect([r.all.includes("pears"), r.asked]).toEqual([false, ["Go|github.com/gin-gonic/gin@1.9.1", "Go|github.com/plums/lib@1.0.0"]]);
  });

  it("a key for all of GitHub, or a proxy of the company's, holds the modules whose owner nobody knows, and says so", async () => {
    const files = { "main.go": "package main\n\nfunc main() {}\n", "go.mod": "module shop\n\ngo 1.22\n\nrequire (\n\tgithub.com/gin-gonic/gin v1.9.1\n\tgithub.com/pears/pay v1.2.0\n)\n" };
    const at = (line: string) => look({ ...files, Dockerfile: `FROM golang:1.22\n${line}\nUSER app\n` });
    for (const line of ['RUN git config --global url."https://${GH_TOKEN}@github.com/".insteadOf "https://github.com/"', "ENV GOPROXY=https://goproxy.crates.example,direct"]) {
      const own = await at(line);
      expect([own.all.includes("pears"), own.asked, own.whole], line).toEqual([false, ["Go|github.com/gin-gonic/gin@1.9.1"], false]);
      expect(own.said).toContain("1 package may come from a private place");
    }
    for (const line of ['RUN git config --global url."https://github.com/".insteadOf "git@github.com:"', "ENV GOPROXY=https://proxy.golang.org,direct"]) expect((await at(line)).asked, line).toEqual(["Go|github.com/gin-gonic/gin@1.9.1", "Go|github.com/pears/pay@1.2.0"]);
  });
  it.each<[string, string]>([["GitHub, by ssh", "git@github.com:pears/shop.git"], ["a name of ssh's own", "git@github.com-work:pears/shop.git"], ["a server of the company's own", "https://github.pears-corp.example/pears/shop.git"]])("the owner's own GitHub Actions stay here, on %s", async (_, remote) => {
    const flow = (own: string) => ({ ...APP, ".github/workflows/a.yml": `on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: ${own}/ship@v1\n` });
    const own = await look(flow("pears"), { remote });
    expect([own.all.includes("pears/ship"), own.all.includes("actions/checkout")]).toEqual([false, true]);
  });
  it("on a server of the company's own, an Action of an owner nobody knows stays here and is said; on GitHub it is looked up", async () => {
    const files = { "package-lock.json": lock(at("plums")), ".github/workflows/a.yml": "on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: quinces/ship@v1\n" };
    const own = await look(files, { remote: "git@github.pears.example:pears/shop.git" });
    expect([own.all.includes("quinces"), own.all.includes("actions/checkout"), own.whole, own.said.includes("1 GitHub Action may be your company's own, since this repository is on a server of its own.")]).toEqual([false, true, false, true]);
    const open = await look(files, { remote: "git@github.com:pears/shop.git" });
    expect([open.all.includes("quinces/ship"), /company's own/.test(open.said)]).toEqual([true, false]);
  });

  it.each<[string, Record<string, string>]>([
    ["ARG with no value", { Dockerfile: "FROM python:3.12-slim\nARG PIP_EXTRA_INDEX_URL\nRUN pip install -r requirements.txt\nUSER app\n" }],
    ["the build args of compose", { "docker-compose.yml": "services:\n  api:\n    build:\n      context: .\n      args:\n        - PIP_EXTRA_INDEX_URL\n" }],
    ["dependabot.yml", { ".github/dependabot.yml": "version: 2\nregistries:\n  own:\n    type: python-index\n    url: https://pypi.pears.example/simple\nupdates: []\n" }],
    ["a pip.conf that git leaves out", { Dockerfile: "FROM python:3.12-slim\nCOPY pip.conf /etc/pip.conf\nRUN pip install -r requirements.txt\nUSER app\n" }],
  ])("a Python package whose index is only handed in: %s", async (_, files) => {
    const list = { "requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\n" };
    const own = await look({ ...files, ...list });
    expect([own.all.includes("crates-pay"), own.asked, own.whole]).toEqual([false, ["PyPI|requests@2.32.3"], false]);
    expect((await look({ Dockerfile: "FROM python:3.12-slim\nARG PIP_NO_CACHE_DIR\nRUN pip install -r requirements.txt\nUSER app\n", ...list })).all).toContain("crates-pay");
  });

  it("one entry from a repository hides nothing of the same name in another list", async () => {
    const uv = (source: string) => `[[package]]\nname = "crates"\nversion = "1.0"\nsource = { ${source} }\n`;
    const list = { "app/requirements.txt": "crates==0.9\nrequests==2.32.3\n" };
    expect((await look({ "uv.lock": uv('git = "https://github.com/a/crates?rev=1#1"'), ...list })).asked).toEqual(["PyPI|crates@0.9", "PyPI|requests@2.32.3"]);
    const own = await look({ "uv.lock": uv('registry = "https://pypi.pears.example/simple"'), ...list });
    expect([own.asked, own.all.includes("crates"), own.whole]).toEqual([["PyPI|requests@2.32.3"], false, false]);
  });
  it("a name one lockfile shows to be private is private in the other one, and in what was there before", async () => {
    const own = lock({ ...at("plums", NPM, "4.21.2"), ...at("@pears/pay", OWN) });
    const two = await look({ ...APP, "package-lock.json": own });
    expect([two.all.includes("pears"), two.asked, two.said.includes("1 package from a private place was not looked up")]).toEqual([false, ["npm|plums@4.21.2"], true]);
    const past = await look({ "package-lock.json": own }, { before: [APP], gone: ["pnpm-lock.yaml"] });
    expect([past.all.includes("pears"), past.asked.includes("npm|plums@4.21.2")]).toEqual([false, true]);
    // the settings of then said it, and are gone
    const gone = await look({ "pnpm-lock.yaml": PNPM.replace(/ {2}'@pears[\s\S]*?\n\n/, "") }, { before: [{ ...APP, ".npmrc": `@pears:registry=${OWN}\n` }], gone: [".npmrc"] });
    expect([gone.all.includes("pears"), gone.said.includes("Packages from a private place that this project had before were not looked up")]).toEqual([false, true]);
    // and where nothing says so, both are asked about
    const open = await look({ ...APP, "package-lock.json": lock({ ...at("plums", NPM, "4.21.2"), ...at("@pears/pay") }) });
    expect(open.asked).toEqual(["npm|@pears/pay@1.0.0", "npm|plums@4.21.2"]);
  });

  it("what was private before stays here: a scope the project itself was called by, and an index in pyproject.toml", async () => {
    const names = (list: string[]) => PNPM.replace(/ {2}'@pears[\s\S]*?\n\n/, "") + list.map((n) => `\n  '${n}@1.0.0':\n    resolution: {integrity: sha512-aa==}\n`).join("");
    const then = (name: string, isPrivate = true) => ({ "package.json": JSON.stringify({ name, private: isPrivate }), "pnpm-lock.yaml": names(["@pears/pay"]) });
    const now = { "package.json": JSON.stringify({ name: "shop" }), "pnpm-lock.yaml": names([]) };
    const own = await look(now, { before: [then("@pears/shop")] });
    // (a version of today is asked about for today and for before)
    expect([own.all.includes("pears"), [...new Set(own.asked)], own.said.includes("this project had before")]).toEqual([false, ["npm|plums@4.21.2"], true]);
    // (one that is published under its name is a public one's)
    for (const files of [then("shop"), then("@pears/shop", false)]) expect((await look(now, { before: [files] })).asked).toContain("npm|@pears/pay@1.0.0");
    const py = (index: string) => look({ "requirements.txt": "requests==2.32.3\n", "pyproject.toml": "[tool.ruff]\n" }, { before: [{ "requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\n", "pyproject.toml": `[[tool.uv.index]]\nname = "pears"\nurl = "${index}"\n` }] });
    expect((await py("https://pypi.pears.example/simple")).all).not.toContain("crates-pay");
    expect((await py("https://pypi.org/simple")).asked).toContain("PyPI|crates-pay@1.0.0");
  });
  it("when the settings of before cannot all be read, only names of today's lists are looked up, and it is said", async () => {
    const list = (names: string[]) => ({ "package-lock.json": lock(Object.assign({}, ...names.map((n) => at(n)))) });
    const long = (n: number) => ({ ".npmrc": `#${"a".repeat(n)}\nsave-exact=true\n` });
    const steps = (n: number) => [{ ...list(["plums", "quinces"]), ...long(n) }, long(n + 1), long(n + 2)];
    const cut = await look(list(["plums"]), { before: steps(13_000_000), gone: [".npmrc"] });
    expect([[...new Set(cut.asked)], cut.whole, cut.said.includes("The settings this project had before could not all be read, so packages that only its older lists hold were not looked up")]).toEqual([["npm|plums@1.0.0"], false, true]);
    const whole = await look(list(["plums"]), { before: steps(100), gone: [".npmrc"] });
    expect([[...new Set(whole.asked)], /could not all be read/.test(whole.said)]).toEqual([["npm|plums@1.0.0", "npm|quinces@1.0.0"], false]);
  }, 30_000);

  it("a folder's packages that the lockfile above does not hold are looked up, and it is said", async () => {
    const pkg = (dependencies: object, o: object = {}) => JSON.stringify({ name: "a", dependencies, ...o });
    const root = { "package.json": pkg({ plums: "^1.0.0", crates: "^1.0.0" }), "package-lock.json": lock({ ...at("plums"), ...at("crates") }, { dependencies: { plums: "^1.0.0", crates: "^1.0.0" } }) };
    const own = await look({ ...root, "functions/package.json": pkg({ plums: "^1.0.0", crates: "^1.0.0", quinces: "^8.0.0", medlars: "^3.0.0" }) });
    expect([own.asked, own.whole]).toEqual([["npm|crates@1.0.0", "npm|medlars@3.0.0", "npm|plums@1.0.0", "npm|quinces@8.0.0"], false]);
    expect(own.said).toContain("functions/package.json has no lockfile: the lowest versions allowed there were checked");
    const stale = await look({ ...root, "package.json": pkg({ plums: "^1.0.0", crates: "^1.0.0", quinces: "^2.6.0" }) });
    expect([stale.asked.includes("npm|quinces@2.6.0"), stale.whole]).toEqual([true, false]);
    expect(stale.said).toContain("package.json asks for quinces, which package-lock.json does not hold: the lowest version allowed was checked, not the one installed.");
    // a workspace whose lockfile holds all of it, and one folder of it that names another, says nothing
    const whole = await look({ "package.json": pkg({ plums: "^1.0.0" }, { workspaces: ["apps/*"] }), "apps/web/package.json": JSON.stringify({ name: "web", dependencies: { crates: "^1.0.0", ui: "*" } }), "apps/ui/package.json": JSON.stringify({ name: "ui" }), "package-lock.json": lock({ ...at("plums"), ...at("crates"), "apps/web": { name: "web" }, "apps/ui": { name: "ui" }, "node_modules/ui": { link: true, resolved: "apps/ui" }, "node_modules/web": { link: true, resolved: "apps/web" } }) });
    expect([whole.asked, whole.whole, /lockfile/.test(whole.said)]).toEqual([["npm|crates@1.0.0", "npm|plums@1.0.0"], true, false]);
  });

  it("a library whose packages the lockfile above holds, at versions it allows, is covered by it", async () => {
    const pkg = (name: string, o: object) => JSON.stringify({ name, ...o });
    const root = { "package.json": pkg("shop", { dependencies: { plums: "^4.0.0", crates: "2.1.0" } }), "package-lock.json": lock({ ...at("plums", NPM, "4.21.2"), ...at("crates", NPM, "2.1.0") }, { dependencies: { plums: "^4.0.0", crates: "2.1.0" } }) };
    const lib = (o: object) => look({ ...root, "libs/ui/package.json": pkg("ui", o) });
    for (const o of [{ peerDependencies: { plums: ">=4" }, dependencies: { crates: "^2.0.0" } }, { dependencies: { plums: "^4.0.0", crates: "^2.0.0" } }]) {
      const own = await lib(o);
      expect([own.asked, own.whole, /lockfile/.test(own.said)]).toEqual([["npm|crates@2.1.0", "npm|plums@4.21.2"], true, false]);
    }
    // another version, and a package that is not there, are installed by that folder itself
    for (const [o, more] of [[{ dependencies: { crates: "^3.0.0" } }, "npm|crates@3.0.0"], [{ dependencies: { crates: "^2.0.0", quinces: "^1.0.0" } }, "npm|quinces@1.0.0"]] as const) {
      const own = await lib(o);
      expect([own.asked.includes(more), own.whole]).toEqual([true, false]);
      expect(own.said).toContain("libs/ui/package.json");
    }
  });

  it("an index that one lockfile names counts for the lists beside it, and a wheel that lies in the project is no sign of one", async () => {
    const lists = (index: string) => ({ "uv.lock": `[[package]]\nname = "pears-lib"\nversion = "1.0"\nsource = { registry = "${index}" }\n`, "jobs/requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\n" });
    const own = await look(lists("https://pypi.pears.example/simple"));
    expect([/pears|crates-pay/.test(own.all), own.asked, own.whole]).toEqual([false, ["PyPI|requests@2.32.3"], false]);
    expect((await look(lists("https://pypi.org/simple"))).asked).toContain("PyPI|crates-pay@1.0.0");
    // (public wheels are kept in many projects, for an install without a network or for Windows)
    const wheel = { "requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\nplums==1.0.0\n", "wheels/crates_pay-1.0.0-py3-none-any.whl": "x" };
    const kept = await look(wheel);
    expect([kept.asked, /not looked up, so|private/.test(kept.said)]).toEqual([["PyPI|crates-pay@1.0.0", "PyPI|plums@1.0.0", "PyPI|requests@2.32.3"], false]);
    const both = await look({ ...wheel, "pip.conf": "[global]\nextra-index-url = https://pypi.pears.example/simple\n" });
    expect([both.asked, both.whole, both.said.includes("2 Python packages may come from an index this check does not know as a public one")]).toEqual([["PyPI|requests@2.32.3"], false, true]);
  });

  it("a package.json that is broken is said, and nothing passes for checked", async () => {
    const torn = '<<<<<<< HEAD\n{ "dependencies": { "plums": "1.0.0" } }\n=======\n{}\n>>>>>>> pears\n';
    const r = await look({ "package.json": torn, "a.js": "1;\n" });
    expect([r.asked, r.whole, r.said.includes("1 list of packages could not be read, so what it installs was not checked: package.json.")]).toEqual([[], false, true]);
    // (with a lockfile it is the lockfile that says what is installed)
    expect((await look({ "package.json": torn, "yarn.lock": yarn("plums") })).said).not.toContain("could not be read, so what it installs");
    expect((await look({ "package.json": "{}", "a.js": "1;\n" })).said).not.toContain("could not be read, so what it installs");
  });
  const pkg = (name: string, o: object = {}) => JSON.stringify({ name, version: "1.0.0", ...o });
  const yarn = (...names: string[]) => `# yarn lockfile v1\n\n\n${names.map((n) => `${n}@^1.0.0:\n  version "1.0.0"\n  resolved "https://registry.yarnpkg.com/${n}/-/${n}-1.0.0.tgz#aa"\n`).join("\n")}`;
  it.each<[string, string, object, Record<string, string>]>([
    ["apps/api", "packages/pay", { workspaces: ["apps/*", "packages/*"] }, { "yarn.lock": yarn("plums") }],
    ["apps/api", "packages/deep/pay", { workspaces: { packages: ["./apps/api", "packages/**"] } }, { "yarn.lock": yarn("plums") }],
    ["", "packages/test", { workspaces: ["apps/*", "packages/*"] }, { "yarn.lock": yarn("plums") }],
    ["", "packages/build", { workspaces: ["apps/*", "packages/*"] }, { "yarn.lock": yarn("plums") }],
    ["apps/api", "packages/pay", {}, { "lerna.json": '{ "packages": ["apps/*", "packages/*"] }', "apps/api/yarn.lock": yarn("plums") }],
    ...['packages: ["packages/*", "apps/*"]\n', "\"packages\": # ours\n  [\n    'packages/*', # it's ] \"all\"\n    apps/*,\n  ]\ncatalog:\n  plums: 1.0.0\n", "'packages':\n- packages/*\n- apps/*\n", '{ "minimumReleaseAge": 1440, "packages": ["packages/*", "apps/*"] }\n'].map((text): [string, string, object, Record<string, string>] => ["apps/api", "packages/pay", {}, { "pnpm-workspace.yaml": text, "yarn.lock": yarn("plums") }]),
    ["apps/api", "our packages/pay", {}, { "pnpm-workspace.yaml": "packages:\n  - apps/*\n  - 'our packages/*' # ours\n", "yarn.lock": yarn("plums") }],
    ["apps/api", "packages/pay", { workspaces: [...Array.from({ length: 300 }, (_, i) => `libs/l${i}`), "apps/api", "packages/pay"] }, { "yarn.lock": yarn("plums") }],
    ["apps/api", "packages/pay", {}, { "package.json": `\uFEFF${pkg("mono", { workspaces: ["apps/*", "packages/*"] })}`, "yarn.lock": yarn("plums") }],
    ["apps/api", "packages/pay", {}, { "apps/package.json": pkg("apps", { workspaces: ["*", "../packages/*"] }), "apps/yarn.lock": yarn("plums") }],
    ["apps/api", "packages/pay", {}, { "pnpm-workspace.yaml": "packages:\n  # ours\n  - 'apps/*'\n  - packages/*\ncatalog:\n  plums: 1.0.0\n", "pnpm-lock.yaml": "lockfileVersion: '9.0'\n\nimporters:\n\n  apps/api:\n    dependencies:\n      plums:\n        specifier: ^1.0.0\n        version: 1.0.0\n\npackages:\n\n  plums@1.0.0:\n    resolution: {integrity: sha512-aa==}\n" }],
  ])("a package of the project's own workspace stays here, and the lockfile above is the folder's: run in '%s', %s", async (from, folder, root, files) => {
    const at = (more: object = {}, name = "@pears/pay") => look({ "package.json": pkg("mono", { private: true, ...root }), [`${folder}/package.json`]: pkg(name, { private: true }), "apps/api/package.json": pkg("api", { dependencies: { plums: "^1.0.0", "@pears/pay": "^1.0.0", ...more } }), ...files }, { from });
    const own = await at();
    expect([own.all.includes("pears"), own.asked, own.whole, /lockfile/.test(own.said)]).toEqual([false, ["npm|plums@1.0.0"], true, false]);
    // a package that is in no folder of it and in no lockfile is looked up, and it is said why
    const more = await at({ quinces: "^2.0.0" });
    expect([more.asked, more.whole, more.said.includes("apps/api/package.json asks for quinces, which") || more.said.includes("package.json asks for quinces, which")]).toEqual([["npm|plums@1.0.0", "npm|quinces@2.0.0"], false, true]);
    expect((await at({}, "@pears/other")).asked).toEqual(["npm|@pears/pay@1.0.0", "npm|plums@1.0.0"]);
  });
  it("where not every folder of a workspace could be looked through, a name that no lockfile holds stays here and is counted", async () => {
    const at = (root: object, files: Record<string, string> = {}, from = "apps/api", folder = "packages/pay") => look({ "package.json": pkg("mono", root), [`${folder}/package.json`]: pkg("@pears/pay", { private: true }), "apps/api/package.json": pkg("api", { dependencies: { plums: "^1.0.0", quinces: "^2.0.0", "@pears/pay": "^1.0.0" } }), "yarn.lock": yarn("plums"), ...files }, { from });
    const HELD = "not every folder of the workspace could be looked through, and no lockfile here holds";
    const many = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`apps/api/src/f${i}/a.txt`, ""]));
    const deep = { workspaces: ["apps/**", "packages/**"] };
    const brace = { workspaces: ["{apps/*,packages/*}"] };
    for (const [root, files] of [[deep, many(5001)], [brace, {}], [{}, { "pnpm-workspace.yaml": "packages: !!seq [packages/*, apps/*]\n" }], [{}, { "pnpm-workspace.yaml": "packages:\n  - 'our packages/*'\n" }]] as [object, Record<string, string>][]) {
      const own = await at(root, files);
      expect([own.all.includes("pears"), own.asked, own.whole, own.said.includes(`2 packages may be your own: ${HELD} them.`)]).toEqual([false, ["npm|plums@1.0.0"], false, true]);
      // (with a lockfile that holds them all there is nothing to hold back)
      const held = await at(root, { ...files, "yarn.lock": yarn("plums", "quinces", "@pears/pay") });
      expect([held.asked.length, held.whole, held.said.includes(HELD)]).toEqual([3, true, false]);
    }
    const all = await at(deep, many(50));
    expect([all.asked, all.said.includes(HELD)]).toEqual([["npm|plums@1.0.0", "npm|quinces@2.0.0"], false]);
    // at the top git names every folder: only one that is called like a folder for tests is counted
    for (const [folder, said] of [["packages/pay", false], ["packages/test", true]] as const) {
      const top = await at(brace, {}, ".", folder);
      expect([top.all.includes("pears"), top.asked, top.said.includes(`1 package may be your own: ${HELD} it.`)]).toEqual([false, ["npm|plums@1.0.0", "npm|quinces@2.0.0"], said]);
    }
    const bare = await at(brace, {}, "", "packages/test");
    expect([bare.all.includes("pears"), bare.asked, bare.said.includes(`2 packages may be your own: ${HELD} them.`)]).toEqual([false, ["npm|plums@1.0.0"], true]);
    // a file for pnpm that names no folder, only settings, keeps nothing back
    for (const text of ["onlyBuiltDependencies:\n  - medlars\n# packages: [a]\n", "packages: []\n", "packages:\n  # - apps/*\nsavePrefix: ''\n", "packages:\n  - .\n"]) expect((await at({}, { "pnpm-workspace.yaml": text, "apps/api/package.json": pkg("api", { dependencies: { plums: "^1.0.0", quinces: "^2.0.0" } }) })).asked).toEqual(["npm|plums@1.0.0", "npm|quinces@2.0.0"]);
  }, 60_000);
  it("the folders of a workspace are looked for in the project and nowhere else", async () => {
    // (a test folder that is no part of it is called like a public package, and says nothing of that one)
    const r = await look({ "package.json": pkg("mono", { workspaces: ["apps/*", "../*", "/", "", "!tests/*", 7] }), "tests/plums/package.json": pkg("plums"), "apps/api/package.json": pkg("api", { dependencies: { plums: "^1.0.0" } }), "yarn.lock": yarn("plums") }, { from: "apps/api" });
    expect([r.asked, r.whole]).toEqual([["npm|plums@1.0.0"], true]);
  });

  it.each<[string, Record<string, string>, Record<string, string>, string]>([
    ["a scope in .npmrc", { ".npmrc": `@pears:registry=${OWN}\n` }, { ".npmrc": `@pears:registry=${NPM}\n` }, "npm|@pears/pay@1.0.0"],
    ["a lockfile with addresses", { "package-lock.json": lock(at("@pears/pay", OWN)) }, { "package-lock.json": lock(at("@pears/pay")) }, "npm|@pears/pay@1.0.0"],
    ["a step of a build, far below what it is set to", { Dockerfile: `FROM node:24\nARG FROM_HERE=${OWN}\n${"# a line\n".repeat(60)}RUN pnpm config set @pears:registry $FROM_HERE\nUSER node\n` }, { Dockerfile: `FROM node:24\nARG FROM_HERE=${NPM}\n${"# a line\n".repeat(60)}RUN pnpm config set @pears:registry $FROM_HERE\nUSER node\n` }, "npm|@pears/pay@1.0.0"],
    ["pip.conf", { "pip.conf": "[global]\nindex-url = https://pypi.pears.example/simple\n" }, { "pip.conf": "[global]\nindex-url = https://pypi.org/simple\n", Dockerfile: "FROM python:3.12\nCOPY pip.conf /etc/pip.conf\nRUN pip install -r requirements.txt\nUSER app\n" }, "PyPI|crates-pay@1.0.0"],
    ["the list itself", { "requirements.txt": "--extra-index-url https://pypi.pears.example/simple\nrequests==2.32.3\n" }, { "requirements.txt": "--extra-index-url https://pypi.org/simple\nrequests==2.32.3\n" }, "PyPI|crates-pay@1.0.0"],
    ["poetry.lock", { "poetry.lock": '[[package]]\nname = "crates-pay"\nversion = "1.0.0"\n\n[package.source]\ntype = "legacy"\nurl = "https://pypi.pears.example/simple"\nreference = "pears"\n' }, { "poetry.lock": '[[package]]\nname = "crates-pay"\nversion = "1.0.0"\n' }, "PyPI|crates-pay@1.0.0"],
    ["GOPRIVATE", { Dockerfile: "FROM golang:1.24\nENV GOPRIVATE=github.com/quinces\nUSER app\n" }, { Dockerfile: "FROM golang:1.24\nENV GOPRIVATE=\nUSER app\n" }, "Go|github.com/quinces/pay@1.0.0"],
  ])("what only the history shows to be private holds the name in today's lists too: %s", async (_, then, twin, name) => {
    const today = { ...APP, "requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\n", "go.mod": "module shop\n\ngo 1.24\n\nrequire github.com/quinces/pay v1.0.0\n" };
    const at = (files: Record<string, string>) => look(today, { before: [{ ...today, ...files }], gone: Object.keys(files).filter((f) => !(f in today)) });
    const own = await at(then);
    expect([own.asked.includes(name), new Set(own.asked).size, own.whole]).toEqual([false, 4, false]);
    expect(decodeURIComponent(own.all)).not.toContain(name.slice(name.indexOf("|") + 1, name.lastIndexOf("@")));
    expect(own.said).toMatch(/1 (?:Python )?package (?:from a private place was not looked up|may come from)/);
    expect(own.said).not.toContain("this project had before");
    const open = await at(twin);
    expect([open.asked.includes(name), /private place|public one/.test(open.said)]).toEqual([true, false]);
  });
  it("but the public address in today's lockfile counts for more, and then it is not said that the name stays here", async () => {
    const own = { ".npmrc": `@pears:registry=${OWN}\n`, "package-lock.json": lock({ ...at("plums"), ...at("@pears/pay", OWN) }) };
    const r = await look({ "package-lock.json": lock({ ...at("plums"), ...at("@pears/pay", NPM, "1.1.0") }) }, { before: [own], gone: [".npmrc"] });
    expect([[...new Set(r.asked)], r.whole]).toEqual([["npm|@pears/pay@1.1.0", "npm|plums@1.0.0"], true]);
    expect(r.said).toContain("Packages from a private place that this project had before were not looked up.");
    expect(r.said).not.toContain("on this machine");
    // (where the name is in no list of today, it does)
    const gone = await look({ "package-lock.json": lock(at("plums")) }, { before: [own], gone: [".npmrc"] });
    expect([gone.all.includes("pears"), gone.said.includes("this project had before were not looked up, so that their names stay on this machine.")]).toEqual([false, true]);
  });
  it("a registry for all of them that only the history names holds what no address is given for, and the words say where it was named", async () => {
    const at = (host: string) => look(APP, { before: [{ ...APP, ".npmrc": `registry=${host}\n` }], gone: [".npmrc"] });
    const own = await at(OWN);
    expect([own.asked, own.whole, own.said.includes("2 packages may come from a private place: the settings this project had before name one, and not which packages are from there.")]).toEqual([[], false, true]);
    expect((await at(NPM)).asked).toContain("npm|@pears/pay@1.0.0");
  });

  it("a model or another large file that is no text is no settings file", async () => {
    const list = { "requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\n" };
    // (what a private index looks like, in the middle of numbers)
    const bytes = (n: number) => `\u0000\u0001${"\u0002".repeat(n)}\npip install -i https://pypi.pears.example/simple\n`;
    for (const [file, text] of [["models/a.pth", bytes(100)], ["models/a.safetensors", bytes(100)], ["models/weights", bytes(100)], ["models/a.unknown", bytes(100)], ["models/long.unknown", "a: 1\n".repeat(500_000)]] as const) {
      const r = await look({ ...list, [file]: text });
      expect([r.asked, /settings file|public one/.test(r.said)], file).toEqual([["PyPI|crates-pay@1.0.0", "PyPI|requests@2.32.3"], false]);
    }
    expect((await look({ ...list, "models/steps.unknown": "pip install -i https://pypi.pears.example/simple\n" })).asked).toEqual(["PyPI|requests@2.32.3"]);
  });
  it("no .env file is opened for it, whatever its name says, now or in the history", async () => {
    const list = { "requirements.txt": "requests==2.32.3\ncrates-pay==1.0.0\n" };
    const line = "PIP_INDEX_URL=https://pypi.pears.example/simple\n";
    const all = ["PyPI|crates-pay@1.0.0", "PyPI|requests@2.32.3"];
    for (const file of ["deploy/prod.env", "deploy/prod.env.local", "compose.env", "Dockerfile.env", ".env", ".env.docker"]) {
      const now = await look({ ...list, [file]: line });
      expect([now.asked, now.all.includes("pears"), now.said.includes("pears")], file).toEqual([all, false, false]);
      expect([...new Set((await look(list, { before: [{ ...list, [file]: line }], gone: [file] })).asked)], file).toEqual(all);
    }
    // (.envrc is a script, and web.env.yml a list of settings)
    for (const file of [".envrc", "deploy/web.env.yml"]) expect((await look({ ...list, [file]: file === ".envrc" ? `export ${line}` : line.replace("=", ": ") })).asked, file).toEqual(["PyPI|requests@2.32.3"]);
    expect((await look(list, { before: [{ ...list, ".envrc": `export ${line}` }], gone: [".envrc"] })).all).not.toContain("crates-pay");
  }, 30_000);
  it("a gem that Gemfile.lock holds is not said to be in no list", async () => {
    const at = (name: string) => look({ "Gemfile.lock": "GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (7.1.3)\n\nDEPENDENCIES\n  rails\n\nBUNDLED WITH\n   2.5.6\n", Dockerfile: `FROM ruby:3.3\nRUN gem install ${name}\nUSER app\n` });
    const own = await at("rails -v 7.1.3");
    expect([own.asked, own.whole, /by name/.test(own.said)]).toEqual([["RubyGems|rails@7.1.3"], true, false]);
    const other = await at("sinatra");
    expect([other.whole, other.said.includes("Dockerfile installs sinatra by name, and no list here holds it")]).toEqual([false, true]);
  });

  it("where a good part of a list was left out, no flaw is not said to be known", async () => {
    const names = ["a1", "b2", "c3", "d4", "e5", "f6", "g7", "h8", "i9", "j10", "k11", "l12"].map((n) => `plum-${n}`);
    const some = (own: number, name = (n: string) => n) => ({ "package-lock.json": lock(Object.assign({}, ...names.map((n, i) => (i < own ? at(name(n), OWN) : at(n))))) });
    const mirror = await look(some(9));
    expect([mirror.asked.length, mirror.whole, mirror.said.includes("9 packages from a private place were not looked up")]).toEqual([3, false, true]);
    // one or two of a scope of the company's own beside the public ones is what an ordinary project has
    const own = await look(some(1, (n) => `@pears/${n}`));
    expect([own.asked.length, own.whole, own.said.includes("1 package from a private place was not looked up")]).toEqual([11, true, true]);
  });

  it("a list for pip that is kept elsewhere is said by its host, and one that is here is read whatever its name", async () => {
    const pw = ["zQ8v", "N3kLm2", "Xp7Rt4"].join("");
    for (const url of [`https://ann:${pw}@files.pears.example/base.txt`, `https://${pw}@files.pears.example/base.txt`, `https://files.pears.example/base.txt?token=${pw}`]) for (const flag of ["-r", "-c"]) {
      const r = await look({ "requirements.txt": `${flag} ${url}\nrequests==2.32.3\n` });
      expect(r.said, url).toContain("requirements.txt takes in a list that is kept elsewhere (files.pears.example), so what that one names was not checked.");
      expect([JSON.stringify(r.r).includes(pw), r.whole, r.done, r.asked]).toEqual([false, false, true, ["PyPI|requests@2.32.3"]]);
    }
    const here = await look({ "requirements.txt": "-r deps/base.list\n-c constraints.txt\nrequests==2.32.3\n", "deps/base.list": "crates==1.0.0\n", "constraints.txt": "plums==2.0.0\n" });
    expect(here.asked).toEqual(["PyPI|crates@1.0.0", "PyPI|plums@2.0.0", "PyPI|requests@2.32.3"]);
    expect(here.said).not.toMatch(/kept elsewhere|could not be read, so/);
    const away = await look({ "requirements.txt": "-r base.txt\nrequests==2.32.3\n" });
    expect([away.said.includes("1 lockfile could not be read, so what it installs was not checked: base.txt."), away.done]).toEqual([true, false]);
    // nothing outside the project is opened, and no file of keys
    for (const to of ["../../secrets.txt", ".env"]) expect((await look({ ".env": "crates==1.0.0\n", "requirements.txt": `-r ${to}\nrequests==2.32.3\n` })).asked).toEqual(["PyPI|requests@2.32.3"]);
  });

  it("a long list says its private index to the lists that take it in", async () => {
    const hash = "a".repeat(64);
    const many = (first: string) => `${first}\n${Array.from({ length: 12_000 }, (_, i) => `requests==2.32.3 --hash=sha256:${hash} --hash=sha256:${hash} # ${i}`).join("\n")}\n`;
    const files = (index: string) => ({ "requirements/base.txt": many(`--extra-index-url ${index}`), "requirements/prod.txt": "-r base.txt\ncrates-pay==1.0.0\n" });
    const own = await look(files("https://pypi.pears.example/simple"));
    expect([own.all.includes("crates-pay"), own.said.includes("(pypi.pears.example)")]).toEqual([false, true]);
    expect((await look(files("https://pypi.org/simple"))).asked).toContain("PyPI|crates-pay@1.0.0");
  });

  it("packages no list holds are said, by name and in one sentence, and an ordinary project hears none of it", async () => {
    const docker = await look({ Dockerfile: "FROM python:3.12-slim\nRUN pip install flask crates-pay\nUSER app\n" });
    expect(docker.said).toContain("Dockerfile installs flask, crates-pay by name, and no list here holds them, so they were not checked.");
    expect([docker.whole, docker.all.includes("crates-pay")]).toEqual([false, false]);
    const none = await look({ "app.py": "from flask import Flask\napp = Flask(__name__)\n", "package-lock.json": lock(at("plums")) });
    expect(none.said).toContain("app.py uses flask, and no list of packages for Python was found here, so none of them was checked.");
    expect(none.whole).toBe(false);
    const FREEZE = "blinker==1.8.2\nclick==8.1.7\nFlask==3.0.0\nitsdangerous==2.2.0\nJinja2==3.1.4\nMarkupSafe==2.1.5\nWerkzeug==3.0.3\n";
    const own = await look({
      "app.py": "from flask import Flask\napp = Flask(__name__)\n", "requirements.txt": FREEZE, "package-lock.json": lock({ ...at("plums"), ...at("@crates/ui") }, { dependencies: { plums: "^1.0.0", "@crates/ui": "^1.0.0" } }), "package.json": JSON.stringify({ name: "shop", dependencies: { plums: "^1.0.0", "@crates/ui": "^1.0.0" } }),
      ".npmrc": "save-exact=true\nregistry=https://registry.npmjs.org/\n", Dockerfile: "FROM python:3.12-slim\nRUN pip install --upgrade pip && pip install -r requirements.txt\nUSER app\n",
      ".github/dependabot.yml": "version: 2\nupdates:\n  - package-ecosystem: npm\n    directory: /\n", ".github/workflows/a.yml": "on: push\npermissions: {}\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm publish --registry https://npm.pkg.github.com\n",
    }, { remote: "git@gitlab.com:pears/shop.git" });
    expect([own.asked.length, own.whole, own.done]).toEqual([9, true, true]);
    expect(own.said).not.toMatch(/private|not looked up, so|lockfile|kept elsewhere|by name|no list|public one/);
  });
});
