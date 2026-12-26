// The shape of dist/agent.js. @genclass/playwright puts the agent entry into the start script of every page a test
// opens, where no module can be loaded: it reads the file as text, turns its one export statement into a return
// (packages/playwright/src/install.ts, recorderBody) and refuses a file of another shape, so every test run would stop
// there. Published versions of that package take any later runtime. Needs a build (`npx tsup`): skipped without dist/.
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const FILE = join(resolve(__dirname, ".."), "dist", "agent.js");

describe.skipIf(!existsSync(FILE))("dist/agent.js is one file that can run without a module loader", () => {
  const source = existsSync(FILE) ? readFileSync(FILE, "utf8") : "";

  it("ends in its one export statement, which names connectAgent", () => {
    const at = source.lastIndexOf("export");
    const names = /^export\s*\{([\w$,\s]+)\}\s*;?\s*(?:\/\/.*\s*)*$/.exec(source.slice(at));
    expect(names, "the last statement of dist/agent.js").not.toBeNull();
    expect(names![1]!.split(",").map((x) => x.trim())).toContain("connectAgent");
  });

  it("imports nothing, and is no module without that statement", () => {
    const body = source.slice(0, source.lastIndexOf("export"));
    // a static import, a second export and import.meta do not parse in a function body
    expect(() => new Script(`(function () {\n"use strict";\n${body}\n})`)).not.toThrow();
    expect(body).not.toMatch(/\bimport\s*\(/);
  });
});
