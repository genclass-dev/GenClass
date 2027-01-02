// Every command in this repository that downloads a package and runs it (npx, npm exec, bunx, pnpm dlx, yarn dlx,
// npm create) names a package that is ours or a tool we know. npx takes a package's name, so a command that
// sits inside one of our packages under another name (genclass-playwright-run in @genclass/playwright) is written with
// its package. A copy installed in the project still answers this form without the network:
//
//   npx -p @genclass/playwright genclass-playwright-run ...
//
// It reads text, so it does not see everything. Arguments that sit in a variable (spawn("npx", args)) are not read. And
// in running prose, outside backticks, a tool it does not know whose name is one lowercase word is taken for the
// sentence's verb unless a flag follows; a name that starts like ours never is.
//
// The guard reads every tracked text file: code, tests, docs, YAML, JSON, TOML. It lives here because ci.yml runs this
// folder on every push and pull request whatever changed; the other packages' workflows run only for their own paths.

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const HERE = "packages/runtime/test/npx-names.test.ts";
// by variable in this file's messages and samples, so that the sweep does not read them as commands
const NPX = "npx";
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The names on npm that are ours. Add one only after it is registered from the owner's account. */
const OURS = ["@genclass/runtime", "@genclass/runtime-model", "@genclass/mcp", "@genclass/playwright", "genclass", "genclass-runtime"];

/** Other people's tools this repository runs or names. Add one only when the npm package of that name is the tool's own. */
const TOOLS = [
  "@angular/cli", "@anthropic-ai/claude-code", "@modelcontextprotocol/server-postgres", "@shopify/cli", "astro", "create-astro",
  "create-next-app", "create-react-app", "create-react-router", "create-strapi", "create-vite", "degit", "next", "nuxi", "nuxt",
  "playwright", "react-router", "react-scripts", "skills", "sv", "tsup", "vite", "vite-node", "vitest", "wait-on", "wrangler",
  "vercel", // Vercel's own command (github.com/vercel/vercel): the firewall rules `genclass cyber` gives as shields
];

/** Words of a sentence, never a command's name: right after "npx" ("npx would") or after its verb ("npx hands the arguments"). */
const PROSE = new Set(
  ("a an and are as at both but by can cannot command commands could did does everywhere for from had has have in into is it its itself " +
    "launcher launchers lines may must never no not npm nothing of on only or should that the them then these this those to up was what when " +
    "where which will with without would " +
    // what npx does
    "asks caches downloads fails fetches finds installs keeps looks prints ran reads resolves runs starts uses").split(" "),
);

/**
 * What an expression in a command stands for, when the file that prints it does not say `const NAME = "..."` itself.
 * null: a file on this machine, so npm is asked for nothing by name.
 */
const EXPRESSIONS: Record<string, string | null> = {
  RUNTIME_PKG: "@genclass/runtime",
  "esc(RUNTIME_PKG)": "@genclass/runtime",
  MCP_PKG: "@genclass/mcp",
  MCP: "@genclass/mcp",
  "n.pkg": "@genclass/runtime",
  "n.mcp": "@genclass/mcp",
  PKG: "@genclass/runtime",
  "pinnedRuntime()": "@genclass/runtime",
  "pinnedRuntime(pinnedVersion)": "@genclass/runtime",
  "pinned(v)": "@genclass/mcp",
  "pinned(version)": "@genclass/mcp",
  "pinned(VERSION)": "@genclass/mcp",
  'args.join(" ")': "@genclass/runtime", // packages/mcp/src/cli.ts: the arguments it runs npx with, printed first
  'HOST_CLI.name ?? "genclass"': "genclass",
  "JSON.stringify(`file:${RUN_TGZ}`)": null,
};

/** Names in one file that are no command: a test's own words, a list that has "npx" in it. */
const NOT_COMMANDS: Record<string, string[]> = {
  "packages/cli/test/fix.test.ts": ["${expect.stringMatching}"],
  "packages/cli/test/home.test.ts": ["genclassic"],
  "packages/mcp/test/fixtures/mcp-registry.server.schema.2025-12-11.json": ["uvx"],
};

interface Command {
  /** The text as it was read, shortened. */
  text: string;
  line: number;
  /** What npm is asked for, without versions; an expression that could not be read stays as "${...}". */
  packages: string[];
  /** The packages were given with -p; otherwise the first word is the package. */
  withP: boolean;
  /** The command run from the -p packages, when the text names one. */
  bin: string | null;
  /** --no-install and its spellings: an installed copy or nothing. */
  localOnly: boolean;
}

// npm, pnpm and yarn take flags before their verb, each with or without a value: npm --prefix web exec, pnpm -C web dlx
const FLAGS = String.raw`(?: -\S{1,80}(?: [\w@./][\w@./-]{0,79})??){0,4}`;
// not "pnpm exec" and "yarn exec": they run the installed copy or nothing
const RUNNER = new RegExp(
  String.raw`(?<![\w@.$-])(?:npx(?:\.cmd)?|bunx|pnpx|npm${FLAGS} (?:exec|x|create|init)|(?:pnpm|yarn)${FLAGS} (?:dlx|create)|bun (?:x|create))(?![\w-])`,
  "g",
);
const INSTALL = /(?<![\w@.$-])(?:(?:npm|pnpm|bun) (?:i|install|add)|yarn add)(?![\w-])/g;
const NAME = /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/i;
const EXPRESSION = /^\s*\+\s*([\w.]+(?:\([\w., ]*\))?)/;
const PACKAGE_FLAG = /^(?:-p|--package)(?:=(.*))?$/s;
const WITH_VALUE = new Set(["-w", "--workspace", "--prefix", "--cache", "--registry", "--userconfig", "--script-shell"]);
const LOCAL_ONLY = new Set(["--no-install", "--no", "--no-yes", "--yes=false"]);

/** Escapes that hide a command's edges, undone without adding or removing a line: \n and \" in a string, %22, &quot;. */
function plain(text: string): string {
  return text
    .replace(/\\{1,4}[nrt]/g, "  ")
    .replace(/\\{1,4}(["'`])/g, "$1")
    .replace(/&quot;/g, '"')
    .replace(/&(?:amp;)?arg=/g, " ") // goose://extension?cmd=npx&arg=-y&arg=...
    .replace(/%([2-7][0-9a-f])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/** The end of the `${...}` that starts at `i`. */
function expressionEnd(s: string, i: number): number {
  let depth = 0;
  for (let j = i + 1; j < s.length; j++) {
    if (s[j] === "{") depth++;
    else if (s[j] === "}" && --depth === 0) return j + 1;
  }
  return s.length;
}

/** The words of a command written as text, up to what ends it: a quote, a bracket, a pipe, the end of the line. */
function textWords(s: string): string[] {
  const words: string[] = [];
  let i = 0;
  while (i < s.length && words.length < 12) {
    // between words: spaces, a continued line, or (before the first word) a wrapped line with its comment or quote mark
    const gap = (words.length ? /^(?:[ \t]|\\\n)+/ : /^(?:[ \t]|\\\n)*(?:\n[ \t]*(?:\/\/|[#*>|])?[ \t]*)?/).exec(s.slice(i))?.[0] ?? "";
    if (words.length && !gap) break;
    i += gap.length;
    // a string that goes on with a constant: "... -y " + PKG
    const joined = /^["'`]/.test(s[i] ?? "") ? EXPRESSION.exec(s.slice(i + 1, i + 120)) : null;
    if (joined) {
      words.push(`\${${joined[1]}}`);
      break;
    }
    if (/^"\$/.test(s.slice(i, i + 2))) i++; // a shell's "$NAME"
    let word = "";
    while (i < s.length) {
      // a name in quotes of its own, as a word ("genclass") or after a flag's "=" (--package="genclass")
      const quoted = !word || word.endsWith("=") ? /^(["'])([\w@./~-]{1,120})\1/.exec(s.slice(i, i + 130)) : null;
      if (!quoted && /[\s`"'<>|;,()&\\]/.test(s[i])) break;
      const end = quoted ? i + quoted[0].length : s.startsWith("${", i) ? expressionEnd(s, i) : i + 1;
      word += quoted ? quoted[2] : s.slice(i, end);
      i = end;
    }
    if (!word) break;
    words.push(word);
  }
  return words;
}

/** The items of a YAML block list, one "- item" per line, up to the first line that is none. */
function blockWords(s: string): string[] {
  const words: string[] = [];
  for (const line of s.split("\n")) {
    const item = /^[ \t]*- (.+)$/.exec(line)?.[1].replace(/ #.*$/, "").trim();
    if (!item) break;
    words.push(item.replace(/^(["'])(.*)\1$/, "$2"));
  }
  return words;
}

/** The words of a command written as an argument list: `"npx", ["vite"]`, `"command": "npx", "args": ["vite"]`, TOML, YAML. */
function listWords(s: string): string[] | null {
  const block = /^["'`]?[^{}[\]]{0,200}?\bargs["']?:[ \t]*\n(?=[ \t]*- )/.exec(s);
  if (block) return blockWords(s.slice(block[0].length));
  const head = /^["'`]?[^{}[\]]{0,200}?\bargs["']?\s*[:=]\s*(?=\[)/.exec(s) ?? /^["']\s*,\s*(?=\[|["'])/.exec(s) ?? /^,\s*(?=\[)/.exec(s);
  if (!head) return null;
  let i = head[0].length;
  if (s[i] === "[") i++;
  const words: string[] = [];
  while (words.length < 12) {
    i += /^\s*,?\s*/.exec(s.slice(i))![0].length;
    const quoted = /^(["'`])((?:(?!\1)[^\n]){0,200})\1/.exec(s.slice(i, i + 210));
    if (quoted) {
      i += quoted[0].length;
      const joined = quoted[2] ? null : EXPRESSION.exec(s.slice(i, i + 120));
      words.push(joined ? `\${${joined[1]}}` : quoted[2]);
      if (joined) break;
      continue;
    }
    const expr = /^[\w.]+(?:\([\w., ]*\))?/.exec(s.slice(i, i + 120))?.[0];
    if (!expr || expr.startsWith("...")) break;
    words.push(`\${${expr}}`);
    i += expr.length;
  }
  return words;
}

/** The package a word names, without its version; null when it names none. `source` is its file, for the constants it declares. */
function packageOf(word: string, source: string): string | null {
  if (word.startsWith("${")) {
    const end = expressionEnd(word, 0);
    const expr = word.slice(2, end - 1);
    const declared = /^\w+$/.test(expr) ? new RegExp(`\\bconst ${expr}\\s*=\\s*["'\`]([^"'\`\\n]{1,120})["'\`]`).exec(source)?.[1] : undefined;
    if (declared) return packageOf(declared, "");
    return Object.hasOwn(EXPRESSIONS, expr) ? EXPRESSIONS[expr] : word.slice(0, end);
  }
  if (/^\$\w/.test(word)) return word;
  if (/^(?:file:|\.{0,2}\/|https?:|git\+)/.test(word)) return null;
  const name = word.replace(/(?!^)@.*$/s, "").replace(/[.:!?\]}*]+$/, "");
  return NAME.test(name) ? name : null;
}

/** Calls `each` for every match of `re` in a text whose escapes are undone, with what follows it, its line and what is before it there. */
function matches(source: string, re: RegExp, each: (runner: string, after: string, line: number, before: string) => void): void {
  const text = plain(source);
  let line = 1;
  let at = 0;
  for (const m of text.matchAll(re)) {
    for (; at < m.index; at++) if (text.charCodeAt(at) === 10) line++;
    const end = m.index + m[0].length;
    each(m[0], text.slice(end, end + 600), line, text.slice(Math.max(text.lastIndexOf("\n", m.index) + 1, m.index - 600), m.index));
  }
}

/**
 * Whether a plain word nobody here knows ("hands", never "left-pad" or a name that starts like ours) is the verb of a
 * sentence about npx: the next word or a comma says so, or the words before it do ("installed, npx asked"), unless they
 * say "run npx ...". Between backticks or quotes of its own it is a command, and so it is after a variable's value
 * (PORT=3000) and with a flag among its words (--noEmit).
 */
function isVerb(words: string[], before: string, after: string): boolean {
  const [word, ...rest] = words;
  if (!/^(?!genclass)[a-z]+$/.test(word) || TOOLS.includes(word) || rest.some((w) => w.startsWith("-"))) return false;
  if (/\b(?:exec|run|running|runs|sudo|try|type|use|using) $/i.test(before) || /(?:^|[\s"'`])[A-Za-z_]\w{0,80}=[^\s]{0,200} $/.test(before)) return false;
  return PROSE.has(rest[0] ?? "") || after.trimStart().startsWith(`${word},`) || /[\w,.)] $/.test(before);
}

/** Every command in a text that downloads a package and runs it. */
export function commandsIn(source: string): Command[] {
  const out: Command[] = [];
  matches(source, RUNNER, (runner, after, line, before) => {
    const words = /^(?:["'`,]|\s*args\s*[:=])/.test(after) ? listWords(after) ?? [] : textWords(after);
    // of the flags before the verb, those that say what is fetched, or that nothing is: pnpm --package=... dlx
    const flags = runner.split(" ").slice(1, -1);
    words.unshift(...flags.filter((w, i) => PACKAGE_FLAG.test(w) || LOCAL_ONLY.has(w) || /^(?:-p|--package)$/.test(flags[i - 1] ?? "")));
    const c: Command = { text: `${runner}${after.slice(0, 90)}`.replace(/\s+/g, " "), line, packages: [], withP: false, bin: null, localOnly: false };
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const p = PACKAGE_FLAG.exec(w);
      if (p) {
        c.withP = true;
        const name = packageOf(p[1] ?? words[++i] ?? "", source);
        if (name) c.packages.push(name);
      } else if (LOCAL_ONLY.has(w)) c.localOnly = true;
      else if (w === "-c" || w === "--call") break;
      else if (WITH_VALUE.has(w)) i++;
      else if (!w.startsWith("-")) {
        const word = w.replace(/[.:]+$/, "");
        const name = PROSE.has(word) || (i === 0 && isVerb([word, ...words.slice(1)], before, after)) ? null : packageOf(w, source);
        if (c.withP) c.bin = name;
        // npm runs create-vite for "create vite" and @a/create-b for "create @a/b"
        else if (name) c.packages.push(/ (?:create|init)$/.test(runner) ? name.replace(/^(@[^/]+\/)?/, "$1create-") : name);
        break;
      }
    }
    if (c.packages.length) out.push(c);
  });
  return out;
}

/** The bins of our packages, by package name, from their package.json files. */
const bins = new Map<string, string[]>();
for (const dir of readdirSync(join(root, "packages"))) {
  let pkg: { name: string; bin?: string | Record<string, string> };
  try {
    pkg = JSON.parse(readFileSync(join(root, "packages", dir, "package.json"), "utf8")) as typeof pkg;
  } catch {
    continue;
  }
  bins.set(pkg.name, typeof pkg.bin === "string" ? [pkg.name.replace(/^@[^/]+\//, "")] : Object.keys(pkg.bin ?? {}));
}

/** What is wrong with a command, in words that say what to write instead; null when nothing is. */
export function problemWith(c: Command, notCommands: readonly string[] = []): string | null {
  if (c.localOnly) return null;
  for (const name of c.packages) {
    if (OURS.includes(name) || TOOLS.includes(name) || notCommands.includes(name)) continue;
    const home = [...bins].find(([, b]) => b.includes(name))?.[0];
    if (home) return `asks npm for a package called "${name}", a name that is not ours: it is a command inside ${home}. Write: ${NPX} -p ${home} ${name}`;
    if (name.startsWith("$")) return `the guard cannot tell what ${name} is: add it to EXPRESSIONS in ${HERE}, with the package it stands for`;
    return `asks npm for a package called "${name}", which is not on the lists in ${HERE}. Add it to OURS if we registered it, to TOOLS if that npm package is the tool's own, to PROSE if it is a word of a sentence and no command. For a command that is always installed already, "npx --no-install" downloads nothing`;
  }
  if (!c.packages.every((p) => bins.has(p))) return null;
  // another program can run with a package at hand (npx -p <package> node ...); a name like ours has to be in it
  if (c.withP) return !c.bin?.startsWith("genclass") || c.packages.some((p) => bins.get(p)!.includes(c.bin!)) ? null : `${c.packages.join(" and ")} has no command called "${c.bin}"`;
  // it picks a package's only command, or the one named like the package
  const [name] = c.packages;
  const own = bins.get(name)!;
  return own.length === 1 || own.includes(name.replace(/^@[^/]+\//, "")) ? null : `npx cannot tell which command of ${name} to run (${own.join(", ") || "it has none"}): name it after -p ${name}`;
}

/** The unscoped names starting with "genclass" that a text tells people to install and that are not ours. */
export function strangersInstalledIn(source: string): string[] {
  const out: string[] = [];
  matches(source, INSTALL, (_, after, line) => {
    for (const w of textWords(after)) {
      const name = packageOf(w, source);
      if (name?.startsWith("genclass") && !OURS.includes(name)) out.push(`${line}  installs "${name}", a name on npm that is not ours`);
    }
  });
  return out;
}

/** The repository's files: git's list, or a walk where there is no git (an unpacked archive). */
function repositoryFiles(): string[] {
  try {
    return execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean);
  } catch {
    return walk("");
  }
}

function walk(dir: string): string[] {
  const skip = new Set([".git", "node_modules", "dist", "build", "coverage", "test-results", ".wrangler", ".next", ".nuxt", ".svelte-kit", ".angular", ".astro", ".output"]);
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const path = dir ? `${dir}/${e.name}` : e.name;
    return e.isDirectory() ? (skip.has(e.name) ? [] : walk(path)) : e.isFile() ? [path] : [];
  });
}

function readText(path: string): string | null {
  try {
    if (!statSync(join(root, path)).isFile()) return null; // a submodule, or a link to a folder
    const text = readFileSync(join(root, path), "utf8");
    return text.includes("\0") ? null : text;
  } catch {
    return null; // tracked, and gone from this working copy
  }
}

describe("commands that download and run a package name only ours and known tools", () => {
  it("every npx, npm exec, dlx, bunx and npm create command in the repository, and every install of a genclass name", { timeout: 60000 }, () => {
    const problems: string[] = [];
    let seen = 0;
    for (const file of repositoryFiles()) {
      const text = readText(file);
      if (!text) continue;
      for (const c of commandsIn(text)) {
        seen++;
        const p = problemWith(c, NOT_COMMANDS[file]);
        if (p) problems.push(`${file}:${c.line}  ${c.text}\n    ${p}.`);
      }
      problems.push(...strangersInstalledIn(text).map((s) => `${file}:${s}.`));
    }
    if (problems.length) expect.fail(`${problems.length} commands run or install a name on npm that is not ours or not known:\n${problems.join("\n")}\n`);
    // the guard still reads the repository: it held about 1,550 such commands when this was written
    expect(seen).toBeGreaterThan(500);
  });

  it("each command of our packages that is not itself a package of ours is known by name, so a bare one is caught", () => {
    const inside = [...bins].flatMap(([pkg, b]) => b.filter((name) => !OURS.includes(name)).map((name) => `${name} in ${pkg}`)).sort();
    expect(inside).toEqual(["genclass-mcp in @genclass/mcp", "genclass-playwright-report in @genclass/playwright", "genclass-playwright-run in @genclass/playwright"]);
  });
});

describe("the guard itself", () => {
  const said = (text: string): (string | null)[] => commandsIn(text).map((c) => problemWith(c));
  const RUN = "genclass-playwright-run";

  it("catches a bare command of ours however it is written", () => {
    for (const text of [
      `${NPX} ${RUN}`,
      `1. Run \`${NPX} ${RUN} --grep one\`, then`,
      `${NPX} -y ${RUN}@latest`,
      `${NPX} --yes -- ${RUN}`,
      `run it with ${NPX}\n   // ${RUN} --grep one`,
      `${NPX} \\\n  -y ${RUN}`,
      `"\\n${NPX} ${RUN}\\n"`,
      `<code>${NPX} ${RUN}</code>`,
      `spawn("${NPX}", ["-y", "${RUN}"])`,
      `spawn(${NPX}, ["${RUN}"])`,
      `{ "command": "${NPX}", "args": ["-y", "${RUN}"] }`,
      `{ \\"command\\": \\"${NPX}\\", \\"args\\": [\\"${RUN}\\"] }`,
      `command = "${NPX}"\nargs = ["${RUN}"]`,
      `cmd: ${NPX}\n    args: ["-y", "${RUN}"]`,
      `goose://extension?cmd=${NPX}&arg=-y&arg=${RUN}`,
      `vscode:mcp/install?%7B%22command%22%3A%22${NPX}%22%2C%22args%22%3A%5B%22${RUN}%22%5D%7D`,
      `const BIN = "${RUN}"; print(\`${NPX} \${BIN} --help\`)`,
      `const BIN = "${RUN}"; print("${NPX} -y " + BIN)`,
      `npm ${"exec"} ${RUN}`,
      `npm ${"exec"} -- ${RUN}`,
      `bun${"x"} ${RUN}`,
      `pnpm ${"dlx"} ${RUN}`,
      `yarn ${"dlx"} -q ${RUN}`,
      `pnpm --package=${RUN} ${"dlx"} ${RUN}`,
      `${NPX} "${RUN}"`,
      `${NPX} -y '${RUN}@latest' --grep one`,
      `"${NPX} \\"${RUN}\\""`,
      `${NPX} -p "${RUN}" ${RUN}`,
      `${NPX} --package='${RUN}' ${RUN}`,
      `npm --yes ${"exec"} ${RUN}`,
      `npm --prefix web ${"exec"} ${RUN}`,
      `npm -w web ${"exec"} -- ${RUN}`,
      `pnpm -C web ${"dlx"} ${RUN}`,
      `yarn --cwd web ${"dlx"} ${RUN}`,
      `command: ${NPX}\nargs:\n  - -y\n  - ${RUN}`,
      `- command: "${NPX}"\n  args:\n    - "-y" # no question\n    - '${RUN}@0.1.0'\n  env: {}`,
    ]) {
      expect(said(text), text).toHaveLength(1);
      expect(said(text)[0], text).toContain(`asks npm for a package called "${RUN}", a name that is not ours: it is a command inside @genclass/playwright. Write: ${NPX} -p @genclass/playwright ${RUN}`);
    }
    expect(commandsIn(`one\ntwo\n${NPX} ${RUN}`)[0].line).toBe(3);
  });

  it("catches a package nobody here knows, an expression it cannot read, and a package of ours npx cannot run that way", () => {
    expect(said(`\`${NPX} left-pad-cli\``)[0]).toContain('a package called "left-pad-cli", which is not on the lists');
    expect(said(`npm ${"create"} left-pad@latest`)[0]).toContain('"create-left-pad"');
    expect(said(`npm ${"create"} @left/pad`)[0]).toContain('"@left/create-pad"');
    for (const text of [`with \`${NPX} leftpad\` the`, `log("${NPX} leftpad")`, `run: ${NPX} leftpad`, `$ ${NPX} leftpad`, `or run ${NPX} leftpad and`, `not installed, ${NPX} left-pad`, `with ${NPX} genclassmcp and`, `PORT=3000 ${NPX} leftpad .`, `HOST=127.0.0.1 ${NPX} leftpad serve --port 4200`, `Then ${NPX} leftpad --noEmit`, `Then ${NPX} leftpad serve --port 4200`]) expect(said(text)[0], text).toContain("which is not on the lists");
    expect(said(`\`${NPX} \${name}\``)[0]).toContain("cannot tell what ${name} is");
    expect(said(`${NPX} "$NAME"`)[0]).toContain("cannot tell what $NAME is");
    expect(said(`${NPX} @genclass/playwright ${RUN}`)[0]).toBe("npx cannot tell which command of @genclass/playwright to run (genclass-playwright-report, genclass-playwright-run): name it after -p @genclass/playwright");
    expect(said(`${NPX} -p @genclass/playwright genclass-playwright-rnu`)[0]).toBe('@genclass/playwright has no command called "genclass-playwright-rnu"');
    expect(strangersInstalledIn(`npm ${"i"} -D genclass-playwright @genclass/runtime`)).toEqual(['1  installs "genclass-playwright", a name on npm that is not ours']);
    expect(strangersInstalledIn("npm install -g genclass@0.3.28 && pnpm add -D @genclass/playwright genclass")).toEqual([]);
  });

  it("lets through the right forms, known tools, local-only runs and sentences about npx", () => {
    for (const text of [
      `${NPX} -p @genclass/playwright ${RUN} --grep one`,
      `${NPX} -p @genclass/playwright -p @genclass/runtime ${RUN}`,
      `${NPX} --package=@genclass/playwright@0.1.0 -- genclass-playwright-report --max-chars 0`,
      `pnpm --package=@genclass/playwright ${"dlx"} ${RUN}`,
      `pnpm -C web --package @genclass/playwright ${"dlx"} ${RUN}`,
      `npm --prefix web ${"exec"} --package="@genclass/playwright" -- ${RUN}`,
      `${NPX} -p "@genclass/playwright" "${RUN}"`,
      `command: ${NPX}\nargs:\n  - -y\n  - "@genclass/mcp@0.2.5"`,
      `npm --no ${"exec"} ${RUN}`,
      `${NPX} genclass@latest onboard`,
      `${NPX} -y @genclass/mcp@0.2.5 init`,
      `${NPX} --yes wrangler@4 deploy`,
      `${NPX} --no-install ${RUN}`,
      `${NPX} playwright test --repeat-each 2`,
    ]) {
      expect(commandsIn(text), text).toHaveLength(1);
      expect(said(text), text).toEqual([null]);
    }
    expect(said(`${NPX} -y --package=@genclass/runtime@0.3.2 -- node -p "1"`)).toEqual([null]);
    for (const text of [`${NPX} asks npm for it`, `(${NPX} hands those to a shell)`, `\`${NPX} stopped with exit code 7\``, `// ${NPX} gave up, or its copy is gone`, `// ${NPX} stalls, or its copy is gone`, `it("what ${NPX} printed", () => {})`, `by ${NPX}. Then`, `\`${NPX}\` runs it`, `npm ${"init"} -y`, `${NPX} <package>`, `${NPX} file:./x.tgz init`, `my-${NPX} ${RUN}`, `// not installed, ${NPX} wanted it`, `pnpm exec ${RUN}`, `yarn -s exec ${RUN}`, `npm --prefix web run build`, `spawn("${NPX}", args)`]) expect(commandsIn(text), text).toEqual([]);
  });
});
