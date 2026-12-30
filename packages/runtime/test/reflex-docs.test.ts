// The texts against the code: what each sense of the Reflex chunk listens to stands in INTERCEPTION.md in the row of its
// file, and the tables of actions name what there is.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { SENSES } from "../src/reflex/senses.js";
import { BUILTIN_ACTIONS, REFLEX_ACTIONS, TRIGGER_ACTIONS } from "../src/situation/questions.js";
import type { TriggerKind } from "../src/types.js";
import { setup } from "./helpers.js";

it("INTERCEPTION.md names every event the senses listen to on window, in the row of the file that does", () => {
  const by = new Map<string, string[]>();
  const s = setup({
    mode: "heal",
    extraGlobal: {
      MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
      document: { body: null, addEventListener() {}, removeEventListener() {}, visibilityState: "visible" },
      addEventListener(t: string) {
        const file = /src\/reflex\/(\w+\.ts)/.exec(new Error().stack ?? "")?.[1];
        if (file) by.set(file, [...(by.get(file) ?? []), t]);
      },
      removeEventListener() {},
    },
  });
  s.rt.useSenses(SENSES);
  s.rt.destroy();
  expect([...by.keys()].sort()).toEqual(["late.ts", "press.ts", "second.ts", "writes.ts"]);
  const doc = readFileSync(join(__dirname, "../INTERCEPTION.md"), "utf8").split("\n");
  const rows = Object.fromEntries([...by].map(([file]) => [file, (doc.find((l) => l.startsWith("|") && l.includes(`src/reflex/${file}`) && l.includes("addEventListener")) ?? "").split("|")[2] ?? ""]));
  const named = Object.fromEntries(Object.entries(rows).map(([file, cell]) => [file, [...cell.replace(/\(.*/, "").matchAll(/`(\w+)`/g)].map((m) => m[1]).sort()]));
  expect(named).toEqual(Object.fromEntries([...by].map(([file, types]) => [file, [...types].sort()])));
});

const text = (path: string) => readFileSync(join(__dirname, "../../..", path), "utf8");
/** The rows of the table whose head is `head`, as cells. */
const table = (doc: string, head: RegExp): string[][] => {
  const lines = doc.split("\n");
  const at = lines.findIndex((l) => head.test(l));
  expect(at, String(head)).toBeGreaterThan(0);
  const rows: string[][] = [];
  for (let i = at + 2; lines[i]?.trim().startsWith("|"); i++) rows.push(lines[i].trim().slice(1, -1).split(/(?<!\\)\|/).map((c) => c.trim()));
  return rows;
};
const names = (cell: string): string[] => [...cell.replace(/\([^)]*\)/g, "").matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
const every = (t: string): string[] => [...(TRIGGER_ACTIONS[t as TriggerKind] ?? []), ...(REFLEX_ACTIONS[t as TriggerKind] ?? [])].sort();

it("the tables of triggers name the built-in actions of each, those only Reflex can choose too", () => {
  for (const [path, head] of [["docs/runtime/API.md", /^\| trigger \| when/], ["docs/runtime/CONTRACT.md", /^\| trigger \| subject/]] as const) {
    const rows = table(text(path), head);
    expect(Object.fromEntries(rows.map((r) => [names(r[0])[0], names(r[2]).sort()])), path).toEqual(Object.fromEntries(Object.keys(TRIGGER_ACTIONS).filter((t) => path.includes("CONTRACT") || t !== "ask").map((t) => [t, every(t)])));
  }
});

it("no text names an action that is not there, and the lists of the modes name every one", () => {
  const all = Object.values(BUILTIN_ACTIONS);
  for (const [path, head] of [["docs/runtime/API.md", /^\| action \| tier/], ["docs/runtime/CONTRACT.md", /^\| action \| tier/]] as const)
    for (const [name, tier] of table(text(path), head)) expect(all.find((a) => a.name === names(name)[0])?.tier, `${path}: ${name}`).toBe(tier);
  for (const [trigger, action] of table(text("packages/runtime/INTERCEPTION.md"), /^\| Trigger \| Action/)) if (names(action).length) for (const t of trigger.replace(/\(.*/, "").split(", ")) expect(every(t.trim()), `INTERCEPTION.md: ${trigger}`).toContain(names(action)[0]);
  const tier = (t: string) => all.filter((a) => a.tier === t).map((a) => a.name).sort();
  const cell = (path: string, line: RegExp) => names(text(path).split("\n").find((l) => line.test(l)) ?? "").filter((n) => all.some((a) => a.name === n) || /^(park|probe|check)$/.test(n)).sort();
  expect(cell("packages/runtime/INTERCEPTION.md", /^\| `guard` \(opt-in\)/)).toEqual(tier("guard"));
  expect(cell("packages/runtime/INTERCEPTION.md", /^\| `heal` \(experimental\)/)).toEqual(tier("heal"));
  for (const path of ["docs/runtime/OVERVIEW.md", "packages/runtime/README.md"]) {
    expect(cell(path, /^ *\| `guard` \(opt-in\)/), path).toEqual(tier("guard"));
    expect(cell(path, /^ *\| `heal` \(.*experimental/), path).toEqual(tier("heal"));
  }
});
