// `genclass cyber`: holes in GitHub workflows, the marks a package worm leaves (src/cyber/workflows.mjs) and keys in
// the code (src/cyber/secrets.mjs).
import { describe, expect, it } from "vitest";
import * as secrets from "../src/cyber/secrets.mjs";
import * as workflows from "../src/cyber/workflows.mjs";
import { readRepo } from "../src/cyber/repo.mjs";
import { collectRepoFacts } from "../src/suggest/repo.mjs";
import { isolate, tempDir, write } from "./helpers.js";
import { named } from "./cyber-repo.js";

isolate();
const flow = (body: string, on = "pull_request_target", top = "permissions:\n  contents: read\n") => named(workflows, { ".github/workflows/a.yml": `name: a\non:\n  ${on}:\n${top}jobs:\n  x:\n    runs-on: ubuntu-latest\n    steps:\n${body}` }, "acme");

describe("genclass cyber: workflows", () => {
  it("a stranger's words in a command, not the same words in env", () => {
    const run = "      - run: |\n          echo \"${{ github.event.pull_request.title }}\"\n";
    expect(flow(run)).toEqual({ "workflow-inject": [".github/workflows/a.yml:11"] });
    expect(flow('      - env:\n          TITLE: ${{ github.event.pull_request.title }}\n        run: echo "$TITLE"\n')).toEqual({});
    // a fork's pull request gets no secrets
    expect(flow(run, "pull_request")).toEqual({ "workflow-inject-fork": [".github/workflows/a.yml:11"] });
    // GitHub's own script action runs what is pasted in too
    expect(flow("      - uses: actions/github-script@v7\n        with:\n          script: |\n            console.log(`${{ github.event.comment.body }}`)\n", "issue_comment")).toEqual({ "workflow-inject": [".github/workflows/a.yml:13"] });
    // a number and a commit id are GitHub's, not the stranger's
    expect(flow('      - run: echo "${{ github.event.pull_request.number }} ${{ github.sha }}"\n')).toEqual({});
  });

  it("a stranger's code with the repository's secrets", () => {
    const checkout = "      - uses: actions/checkout@v4\n        with:\n          ref: ${{ github.event.pull_request.head.sha }}\n";
    expect(Object.keys(flow(checkout))).toEqual(["workflow-target"]);
    expect(flow(checkout, "pull_request")).toEqual({});
    expect(flow("      - uses: actions/checkout@v4\n")).toEqual({});
  });

  it("actions somebody else can change; its own, GitHub's and pinned ones are left alone", () => {
    expect(flow("      - uses: someone/thing@main\n      - uses: someone/other@v3\n      - uses: acme/own@main\n      - uses: actions/setup-node@v4\n      - uses: someone/pinned@0123456789abcdef0123456789abcdef01234567 # v3.1.0\n      - uses: ./local\n")).toEqual({ "workflow-branch": [".github/workflows/a.yml:10"], "workflow-tag": [".github/workflows/a.yml:11"] });
    expect(Object.keys(flow("      - run: npm test\n", "push", ""))).toEqual(["workflow-open"]);
    // GitHub's own lockfile holds the actions in place
    const uses = "on: push\npermissions: {}\njobs:\n  a:\n    steps:\n      - uses: someone/other@v3\n";
    expect(Object.keys(named(workflows, { ".github/workflows/a.yml": uses }))).toEqual(["workflow-tag"]);
    expect(named(workflows, { ".github/workflows/a.yml": uses, ".github/workflows/actions.lock": "{}" })).toEqual({});
  });

  it("the actions in use, with the release a commit's comment names", () => {
    const used = workflows.actionsUsed(new Map([["a.yml", "  - uses: a/b@v1\n  - uses: c/d/sub@0123456789abcdef0123456789abcdef01234567 # v2.3.4\n  - uses: e/f@0123456789abcdef0123456789abcdef01234567\n"]]));
    expect(used.unknown).toEqual(["e/f"]);
    expect([...used]).toEqual([{ name: "a/b", version: "v1", pinned: false, file: "a.yml", line: 1 }, { name: "c/d", version: "v2.3.4", pinned: true, file: "a.yml", line: 2 }]);
  });

  it("the marks a package worm leaves, and not ordinary files", () => {
    const far = `export default {};${" ".repeat(260)}fetch("x")\n`;
    const files = new Map([["postcss.config.mjs", far], ["package.json", '{ "scripts": { "preinstall": "node setup_bun.js" } }'], [".github/workflows/x.yml", "jobs:\n  a:\n    runs-on: SHA1HULUD\n"]]);
    expect(workflows.intruders(files, ["setup_bun.js", "src/a.ts"]).map((x) => x.file)).toEqual(["setup_bun.js", "postcss.config.mjs", "package.json", ".github/workflows/x.yml"]);
    expect(workflows.intruders(new Map([["next.config.ts", "export default { images: {} };\n"], ["package.json", '{ "scripts": { "postinstall": "prisma generate", "dev": "curl x" } }']]), ["bun.lock", "src/bun.ts"])).toEqual([]);
  });
});

describe("genclass cyber: keys in the code", () => {
  // put together here, so that this file holds no key of any shape
  const live = ["sk", "live", "51Q8zKfWmT4vRb7NpXcY2hLs9"].join("_");
  const test = ["sk", "test", "51Q8zKfWmT4vRb7NpXcY2hLs9"].join("_");
  const none = ["sk", "live", "x".repeat(24)].join("_");
  it("a live key, a test key and a .env in git, by kind and line, never by value", () => {
    const dir = tempDir("genclass-cyber-keys-");
    write(dir, { "package.json": "{}", "src/pay.ts": `const a = 1;\nconst s = "${live}";\n`, "src/dev.ts": `const s = "${test}";\n`, "src/doc.ts": `const s = "${none}";\n` });
    const found = secrets.holes({ ...collectRepoFacts(dir), env: { tracked: [".env"] } });
    expect([...found].map(([id, l]) => [id, l.map((p: { file: string; line: number; text: string }) => `${p.file}:${p.line} ${p.text}`)])).toEqual([["env-committed", [".env:1 tracked by git"]], ["secret-test", ["src/dev.ts:1 a Stripe test key"]], ["secret-live", ["src/pay.ts:2 a Stripe live key"]]]);
    expect(JSON.stringify([...found])).not.toContain("51Q8");
  });
  it("a live key left in the example of a .env, where others copy it from", () => {
    const dir = tempDir("genclass-cyber-example-");
    write(dir, { "package.json": "{}", ".env": `STRIPE_SECRET_KEY=${live}\n`, ".env.example": `PORT=3000\nSTRIPE_SECRET_KEY=${live}\nOTHER_SECRET=put-yours-in-place\n`, "app/.env.sample": `STRIPE_SECRET_KEY=${none}\nSESSION_SECRET=keyboard-cat-of-the-house\n` });
    // (a folder without git: the .env itself is where the key belongs)
    expect(secrets.everyKey(readRepo(dir), collectRepoFacts(dir)).secrets).toEqual([{ file: ".env.example", line: 2, kind: "stripe-secret-live" }]);
  });
  it("a live key in a .env that git tracks is one finding, at the key", () => {
    const dir = tempDir("genclass-cyber-env-");
    write(dir, { "package.json": "{}", ".env": `PORT=3000\nSTRIPE_SECRET_KEY=${live}\n` });
    const found = secrets.holes({ ...collectRepoFacts(dir), env: { tracked: [".env"] }, secrets: [{ file: ".env", line: 2, kind: "stripe-secret-live" }] });
    expect([...found.keys()]).toEqual(["secret-live"]);
    expect(found.get("secret-live")).toMatchObject([{ file: ".env", line: 2, fix: expect.stringContaining("git rm --cached") }]);
    expect(JSON.stringify([...found])).not.toContain("51Q8");
  });
});
